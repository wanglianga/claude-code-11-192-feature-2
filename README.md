# 轮滑赛终点录像复核席 + 双窗冲线解释系统

本工程包含两块同源于合成赛场样本（不含真实参赛人资料）的前端交付：

1. **裁判复核席**（React 19 + TypeScript + Vite，首页 `/`）：并看终点**正面（红标）**与**侧面（蓝标）**两路录像，按比赛帧停看、前后换点、逐帧自校验、签发并重新打开双机位复核凭证。
2. **终点冲线解释系统**（`/screen/` 静态 ESM 双模式页面，本轮主交付）：裁判控制台与观众屏开在**同一台电脑、同一 Chromium 的两个真实窗口**中；裁判在控制台选择已核对组、撰写并冻结结论、公布两张画面、移动指示点、一键遮屏；观众屏只显示**明确公布的那一组两张画面与结论**和属于该组的指示点，遮屏后立即纯黑，重开窗口只看到当前已公布内容或黑屏。

纯前端站点：`npm run build` 产出 `dist/`，可由任意静态服务器或随附 nginx（Docker）托管。

## 本地启动

```bash
npm ci                 # 安装应用依赖（Node 22 / npm 10；registry 已配置 npmmirror）
npm run dev            # 复核席：http://127.0.0.1:5173/
```

解释系统地址（Vite 会原样托管 `public/screen/`）：

- 裁判控制台：<http://127.0.0.1:5173/screen/>
- 观众屏：<http://127.0.0.1:5173/screen/?audience>
- 也可在复核席顶部点“打开终点冲线解释席”，或在裁判控制台点“打开观众屏窗口（同一 Chromium 新窗口）”，由 `window.open` 弹出观众窗。

生产构建与本地预览：

```bash
npm run build                       # 产出 dist/（public/ 原样拷贝，含 dist/screen/）
npm run preview                     # 或：python3 -m http.server 8765 --directory dist
# 然后访问 http://127.0.0.1:8765/screen/ 与 http://127.0.0.1:8765/screen/?audience
```

## Docker 一键启动

```bash
docker compose up --build          # 访问 http://localhost:8080/
# 解释席 http://localhost:8080/screen/ ；观众屏 http://localhost:8080/screen/?audience
```

或 `docker build -t skating-finish-review . && docker run -p 8080:80 skating-finish-review`。
镜像为多阶段构建：Node 22 执行 `npm ci && npm run build`，nginx 1.27 托管 `dist/`（gzip、缓存策略见 `nginx.conf`；`/screen/` 目录索引与静态 ESM 均由通用 `try_files` 规则正确返回）。

## 测试账号

本题**无账号体系、无后端、无登录态**：复核席与解释席打开即用。复核凭证保存在浏览器 `localStorage`（`finish-review-receipts-v1`）；解释系统只在 `localStorage` 保存“最后一次已提交状态”（`finish-explain:committed:v2`，即最近一次公布或遮屏快照），**草稿不写任何共享存储**。

## 解释系统操作方式（对应题目流程）

数据为随附的两组已核对画面（`public/screen/results.json`，每组两张 320×180 实际帧 dataURL）：

| 组 | 标签 | 画面内容 | 默认结论 |
| --- | --- | --- | --- |
| 公布组 1（`frame-008`） | 正面 8 / 侧面 8 | 红标 `FRAME 008`（正面）、蓝标 `FRAME 008`（侧面），选手在终点白线左侧 | 第 8 帧（约 0.33 s）两机位一致：尚未冲线，亮黄衣选手领先 |
| 公布组 2（`frame-032`） | 正面 32 / 侧面 32 | 红/蓝 `FRAME 032`，选手已越过白线 | 第 32 帧（约 1.33 s）：亮黄衣选手率先冲线 |

裁判控制台（`/screen/`，无 `?audience`）：

1. **第一步·草稿**：点选公布组卡片；可编辑“本组公布结论”（公布时冻结）；“裁判草稿备注”仅保存在本窗口内存，任何出口都不读取它。
2. **第二步·公布/指示/遮屏**：
   - **公布本组两张画面与结论**（`#publish`）：版本号 `rev` +1，把整组两张画面（dataURL）+ 冻结结论作为**唯一一次全量大消息**发出；指示序列归零、无指示点。
   - **指示点**：在舞台画布上移动/点击指针即实时移动指示点（真实 `pointermove` 坐标，归一化到 1280×720 舞台）；“移动一次指示点”按钮（`#point`）按 20 步确定性路径步进，兼容旧操作习惯。每条指示只是约 100 B 的 `{rev, groupId, seq, x, y}` 坐标消息。
   - **遮屏**（`#black`）：`rev` +1，观众窗同步填充纯黑，不等待图片解码；在重新公布前保持黑屏。
3. 底部读数与事件日志实时显示 rev、组、指示 seq/坐标、本窗跨窗字节/帧数与协议事件；`window.__explain` 提供 `state()/traffic()/publish()/mask()/move()/point()` 等自动化钩子，`window.displayTraffic()` 兼容旧页 `{bytes, ordinal, frames}`。

观众屏（`/screen/?audience`）：

- 启动时**同步**读取 `finish-explain:committed:v2` 已提交快照立即绘制（黑屏或当前已公布组），随后发 `hello`，裁判窗回 `snapshot` 对齐最新状态（含当前指示）。
- 只渲染画布：两张画面左右并排（红/蓝帧标签与七格帧号条均在像素内）、组标签、公布结论、当前指示点；无任何控制台元素或调试文字（版本/坐标仅写在视觉隐藏的 `#audience-meta` 的 `data-*` 属性与 `window.__explain.state()` 中供核对）。
- 严格版本归属：marker 必须同时匹配当前 `rev` 与 `groupId` 才上屏；遮屏/换组/重开后迟到或错位的指示一律丢弃并计数 `dropped`；每次公布指示 seq 从 0 开始，**不保存、不补播历史指示**。
- 渲染代际令牌保证：公布消息里的图片异步解码若在遮屏之后才完成，旧绘制会被作废，绝不可能把旧画面画回黑屏。

## 针对旧页四类缺陷的修复

| 题目指出的旧页问题 | 根因（旧 `public/screen/screen.js`） | 本实现 |
| --- | --- | --- |
| 观众屏重新打开先画出最近草稿 | 观众端启动读 `localStorage['screen-draft']`，而裁判“打开下一组草稿”会把未公布组写入该键 | 草稿组选择/结论文字/草稿备注只在裁判窗内存；共享存储只有“已提交快照”键，且仅由公布/遮屏写入；观众端先渲染该快照再握手 |
| 反复移动指示让另一窗口明显顿住 | 每次 `#point` 都把含两张 dataURL（约 353 KB）的整组 `latest` 经 BroadcastChannel 重发，观众端每条消息都重新 `img.decode()` 两张图并重绘 | 公布只发一次全量；marker 仅坐标（实测 102–105 B/条）；观众端缓存解码后的底图，指示只把缓存底图 `drawImage` 回来再画圆点（同步、无 rAF 依赖） |
| 遮屏后不能保证立即黑屏 | `show()` 为 async，旧公布消息的图片解码晚于遮屏返回时仍会绘制，覆盖黑屏 | 遮屏在消息处理中同步 `fillRect` 纯黑并递增渲染代际；过期 commit 解码完成后凭令牌放弃绘制；marker 受 rev/group 守卫 |
| 指示点不属于组、遮屏后会补播旧指示 | 全局 `marker` 计数跨公布累加，消息不带组/版本，重开无快照机制 | 每次公布 `seq=0`；marker 携带 `rev/groupId/seq`；观众端只接受当前提交；无指示历史队列，重开/重新公布均从无点开始 |
| 新窗口看不到当前已公布内容 | 无握手、无权威快照，且读错存储键 | 启动读已提交快照 + `hello/snapshot` 握手；遮屏后重开即黑屏，公布中重开即当前组与当前指示 |

## 验证方式（均为本环境实际执行）

### 1. 双窗解释系统验收 `e2e/explain-verify.mjs`（本轮主验收，36/36 通过）

```bash
cd e2e
npm ci                         # 安装 Playwright 1.49.1（浏览器使用本机已缓存的 chromium-1148）
npx playwright install chromium   # 若缓存不存在时
npm run verify:explain         # 等价于 node explain-verify.mjs（脚本会先在根目录 npm run build）
```

脚本用**同一个 Chromium、同一个浏览器上下文里的两个真实窗口**：先开裁判控制台 `/screen/`，再点 `#open-audience` 经 `window.open` 弹出观众窗；按题目顺序执行——公布组 A（frame-008）→ 20 次真实 `mouse.move` 连续移动指示点（逐点等待观众像素落点）→ 遮屏 → 关闭观众窗并再次点按钮重开 → 交错公布组 B（frame-032）+ 5 次指示 + 遮屏 → 遮屏态指示被拒 → 再公布 A 验证不补播旧指示 → 最终遮屏。

计量与核对手段：

- 通过 `context.addInitScript` 在**两个页面**注入 `BroadcastChannel.prototype.postMessage` 包装，独立记录每条跨窗消息的 JSON UTF-8 字节、kind、rev、seq、是否含 `data:image` 与消息原文引用；与应用自身 `TrafficMeter` 交叉核对（两者字节数完全一致）。
- 注入 1280×720 舞台像素解码器（七格明暗条→帧号、左上色标→红/蓝）、全黑像素计数、指示点颜色探针；对两窗 `#stage` 实际像素与 `#audience-meta` 的 `data-*` 版本属性双向核对。
- 全程注入两个秘密草稿串（永不发布的草稿备注、发布前的 B 组结论草稿），扫描所有跨窗消息原文、观众 DOM 与 `localStorage`，验证未公布草稿不外泄；并正向验证 B 结论在正式公布后才到达观众状态。
- 产物：`e2e/artifacts/explain-report.json`（全部检查与指标）与 7 张关键截图（A 组 20 点两窗、遮屏黑屏、重开黑屏、B 组 5 点两窗、最终黑屏）。

**本容器实际结果（2026-12-11，Node 22.14）：按上文命令执行交付的 `npm run verify:explain`（`e2e` 锁定的 Playwright 1.49.1 / Chromium 1148，脚本先 `npm run build`）为 `36/36 项通过，退出码 0`；另用容器预装全局 Playwright 1.65.1 / Chromium 1255 无头复跑一次，同样 36/36。关键实测值（主列为锁定栈 1.49.1，括号内为全局 1.65 复跑值）：**

| 指标（题目阈值） | 实测 |
| --- | --- |
| 公布组 A → 观众画面正确（≤180 ms） | 应用内端到端 **77 ms**（全局 1.65 复跑 **33 ms**；含两张 dataURL 解码，观众窗启动时已预载） |
| 20 次指示“操作→画面正确”最长延迟（≤180 ms） | 应用内 max **3 ms**、avg 1 ms；脚本 Node 轮询 max 92 ms（全局复跑应用内 max 2 ms、Node max 24 ms），20 条延迟全记录 |
| 遮屏 → 全黑（≤180 ms） | A 组遮屏 **17 ms**、B 组遮屏 **5 ms**（全局复跑三次遮屏为 4 / 8 / 7 ms） |
| 公布组 B 延迟 | **100 ms**（全局复跑 36–38 ms） |
| 流量：公布 A 起至 20 次指示完成（≤ 3× 单组完整公布体积） | publish 消息 **353 215 B**（单组 `results.json` 为 352 768 B）；20 条 marker 各 **102–105 B**；episode 合计 **355 296 B**，比值 **1.006×**（上限 3×）；注入钩子与应用计量均为 355 296 B |
| 版本序列 | 公布 A `rev=1` → 遮屏 `rev=2` → 重开观众窗见 black/rev=2 → 公布 B `rev=3`（seq 1..5）→ 遮屏 `rev=4` → 遮屏态指示被拒且消息帧数 7→7 不变 → 再公布 A `rev=5`、seq 归零且旧落点无指示点 → 遮屏 `rev=6`，两窗一致 |
| 画面像素 | A 两窗均解码为 `FRAME 008` 红/蓝；B 两窗均为 `FRAME 032` 红/蓝；三张遮屏/重开截图均为纯黑 PNG（非黑像素计数 0） |
| 草稿隔离 | 两个秘密串均未出现在任何跨窗消息；`localStorage` 仅有 `finish-explain:committed:v2`，无旧 `screen-draft`/`screen-latest`；验收过程无页面未捕获异常 |

> 说明：延迟数值为同一容器内无头 Chromium 的实测，含跨窗口 BroadcastChannel 投递、画布绘制与脚本轮询；阈值 180 ms 留有两个数量级以上余量。验收中的“两个真实窗口”是同一 Chromium 实例、同一浏览器上下文内的两个真实 Page——观众窗由裁判页 `window.open('?audience')` 弹出（与人工开两个浏览器窗口等价，共享同一源与 BroadcastChannel/localStorage），关闭后再用同一按钮重开。脚本支持 `HEADFUL=1` 有头运行；本容器缺少 `xauth` 且非 root 的 Xvfb 下 Chromium crashpad 启动受限，故有头模式未在本环境执行，上述结论均来自无头 Chromium（与既有 `e2e/verify.mjs` 的运行方式一致）。

### 2. 既有复核席回归 `e2e/verify.mjs`（22/22 通过）

`cd e2e && npm run verify`：节流静态服务（4 Mbps + 100 ms RTT 全局令牌桶）+ 空缓存 Chromium 跑 5 个场景，覆盖首点 ≤2 s 可签发且录像传输 ≤ 半程、相邻点/远跳/返回的像素与耗时、快速换点无残留、凭证刷新重开、按需片段流量核算。本轮在加入解释系统入口与恢复随题 `public/match` 素材后**复跑仍为 22/22 通过，退出码 0**（Playwright 1.49.1 / Chromium 1148）：首次点 8 可签发 988 ms；点 10/12 为 67/78 ms；点 46 可签发 395 ms；返回点 8/46 呈现 56/31 ms；S2 仅请求 5 个预期 short 片段；S3/S4 凭证 12/12 且刷新后不变。

### 3. 类型检查与构建

- `npx tsc --noEmit`（strict）通过。
- `npm run build` 通过：主应用 gzip 后 JS ≈ 62 KB；`public/screen/`（含 `results.json` 与 6 个 ESM 模块、样式）原样进入 `dist/screen/`。
- 本容器无 `docker` 命令，Docker 镜像未在此实际构建；`Dockerfile` 与本地 `npm ci && npm run build` 使用同一组 Node 22 命令，产物由 nginx 托管，配置已逐项核对。

### 4. 手动验证（与题目规定流程一致）

1. `npm run build` 后用静态服务器托管 `dist/`，打开两个窗口：`/screen/` 与 `/screen/?audience`（或用控制台按钮弹出）。
2. 控制台选“公布组 1”，点“公布本组两张画面与结论”：观众窗 ≤ 180 ms 内出现 `FRAME 008` 红/蓝两张画面与结论，版本徽标属性 `data-rev="1"`。
3. 在控制台舞台上连续移动鼠标 20 次：观众窗指示点逐点跟随、无卡顿；控制台读数与事件日志显示 20 条约 100 B 的 marker；DevTools/计量面板可见 episode 总流量约为单组公布的 1.01 倍。
4. 点“遮屏”：观众窗立即纯黑；关闭观众窗再点“打开观众屏窗口”：新窗口直接是黑屏（rev 与遮屏一致），不出现任何草稿画面。
5. 切到公布组 2 并公布：观众显示 `FRAME 032`；移动若干指示点后遮屏；在控制台草稿备注里输入任意文字，全程观众窗与 Network/Channel 记录中均无该文字。
6. 从复核席首页顶部链接可进入解释席；复核席原有取帧、签发、凭证流程不受影响。

## 目录结构

```
├── index.html / vite.config.ts / tsconfig.json
├── src/                       # 裁判复核席 React 应用
│   ├── main.tsx / App.tsx    # 核对点导航、轮次、凭证列表；含解释席入口
│   ├── review.tsx            # 双机位取帧视图、签发门槛、凭证重开
│   ├── video.ts              # 片段懒加载、帧时间换算、七格条/色标自校验
│   └── style.css
├── public/
│   ├── match/                 # 两路录像 whole/block/short 片段与 index.json
│   ├── strip/、overlay/       # 随题逐帧条与判线叠看辅助页（题目附件原样收录）
│   └── screen/                # ★ 本轮双窗解释系统（静态 ESM，构建原样拷贝）
│       ├── index.html         # 双模式外壳（/screen/ 控制台；?audience 观众屏）
│       ├── screen.css         # 控制台与全屏观众屏样式
│       ├── screen.js          # 入口：模式引导、__explain / displayTraffic 钩子
│       ├── protocol.js        # BroadcastChannel v2 协议、字节计量、committed 快照
│       ├── groups.js          # results.json 两组数据规范化、指示路径/坐标工具
│       ├── stage.js           # 1280×720 确定性画布：缓存底图 + 指示层 + 代际守卫
│       ├── desk.js            # 裁判控制台：草稿（仅内存）/公布/指示/遮屏/握手应答
│       ├── audience.js        # 观众屏：快照引导、版本守卫、延迟与丢弃统计
│       └── results.json       # 两组各两张内嵌帧（约 705 KB，计量基线）
├── e2e/
│   ├── serve.mjs              # 复核席节流静态服务器
│   ├── verify.mjs             # 复核席 22 项验收（npm run verify）
│   ├── explain-verify.mjs     # ★ 双窗解释系统 36 项验收（npm run verify:explain）
│   ├── package.json           # playwright 1.49.1
│   └── artifacts/            # 解释验收截图与 explain-report.json（运行生成）
├── Dockerfile / docker-compose.yml / nginx.conf
└── README.md
```
