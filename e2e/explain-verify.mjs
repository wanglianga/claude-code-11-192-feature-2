// 终点解释席 · 双窗口验收脚本（本题核心验收）。
//
// 用同一个 Chromium、同一个浏览器上下文里的两个真实窗口（裁判控制台 + 观众屏，
// 观众窗通过裁判页的“打开观众屏窗口”按钮 window.open 弹出，关闭后再同样重开）：
//   P1 公布组 A（frame-008，红/蓝）→ 连续 20 次真实指针移动指示；
//      - 每次指示“操作→观众画面正确”的应用内端到端延迟 ≤ 180 ms；
//      - 公布起至第 20 次指示，窗口间全部消息字节 ≤ 1 次完整公布体积 × 3；
//      - 20 条 marker 均为轻量坐标、不含画面；两窗像素解码均为 8/8 红/蓝、版本一致。
//   P2 遮屏 → 观众立即全黑（≤180 ms）；关闭观众窗 → 重开新窗，立即看到黑屏（rev 一致），
//      且不画任何草稿。
//   P3 交错公布组 B（frame-032）→ 核对 32/32 与版本；新组指示序列从 0 开始、不补播 A 的点；
//      移动 5 次指示后遮屏；遮屏状态下的指示被拒绝且不产生任何跨窗消息；
//      再公布 A 验证不补播先前 20 个指示，最后遮屏。
//   全程：草稿备注/未发布结论不出现在任何窗口间消息、观众 DOM 或共享存储中；
//      BroadcastChannel 字节由注入钩子独立计量（与应用自身计量交叉核对）。
//
// 运行：
//   cd e2e && npm ci && npx playwright install chromium && npm run verify:explain
// 本容器也可直接用全局 Playwright 1.65（脚本会自动回退到 /opt/node-22 下的全局安装）。
// 调试：SKIP_BUILD=1 node explain-verify.mjs；HEADFUL=1 用有头 Chromium（配合 xvfb-run）。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DIST = path.join(ROOT, 'dist');
const ART = path.join(HERE, 'artifacts');
const PORT = Number(process.env.EXPLAIN_PORT ?? 8912);
const BASE = `http://127.0.0.1:${PORT}`;

const LIMIT_LATENCY_MS = 180;
const BUDGET_RATIO = 3;
const MOVE_COUNT = 20;

fs.mkdirSync(ART, { recursive: true });

const results = [];
const metrics = { latenciesMarker: [], nodeMoveMs: [], phases: {} };
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  —— ' + detail : ''}`);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 把裁判窗舞台滚动到视口中央并返回其视口坐标盒；
// 舞台按宽度自适应后较高，不滚动时靠下的指示点会落到视口外导致指针事件命不中画布。
async function centeredStageBox(page) {
  await page.evaluate(() => document.getElementById('stage').scrollIntoView({ block: 'center' }));
  await sleep(80);
  return page.locator('#stage').boundingBox();
}

async function loadChromium() {
  try {
    const pw = await import('playwright');
    return pw.chromium;
  } catch {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    const pw = require('/opt/node-22/lib/node_modules/playwright/index.js');
    return pw.chromium;
  }
}

function startStatic(rootDir, port) {
  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.webm': 'video/webm',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = decodeURIComponent(url.pathname);
    let filePath = path.join(rootDir, pathname);
    if (!filePath.startsWith(rootDir)) {
      res.writeHead(403).end();
      return;
    }
    if (pathname.endsWith('/')) filePath = path.join(filePath, 'index.html');
    fs.stat(filePath, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end(`not found: ${pathname}`);
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(filePath).pipe(res);
    });
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve(server)));
}

// 注入每个页面（含弹出的观众窗）：
//  1) 独立包装 BroadcastChannel.prototype.postMessage，记录每条跨窗消息的 JSON 字节与内容引用；
//  2) 1280x720 舞台的像素解码器（两帧 640x360，源 320x180 放大 2 倍、y 偏移 70）；
//  3) 全黑像素计数与指示点颜色探针。
const INIT_SRC = `
(() => {
  window.__chan = [];
  window.__chanReset = () => { window.__chan.length = 0; };
  const enc = new TextEncoder();
  const origPost = BroadcastChannel.prototype.postMessage;
  BroadcastChannel.prototype.postMessage = function (msg) {
    let bytes = 0, hasImages = false;
    try {
      const s = JSON.stringify(msg);
      bytes = enc.encode(s).length;
      hasImages = s.indexOf('data:image') !== -1;
    } catch (e) { /* ignore */ }
    window.__chan.push({
      at: Date.now(),
      kind: msg && msg.kind,
      bytes,
      hasImages,
      rev: (msg && (msg.rev ?? (msg.state && msg.state.rev))) ?? null,
      seq: (msg && msg.seq) ?? null,
      raw: msg,
    });
    return origPost.call(this, msg);
  };

  window.__decodeStage = (canvas) => {
    const ctx = canvas.getContext('2d');
    const dec = (ox) => {
      let frame = 0;
      for (let k = 0; k < 7; k++) {
        const d = ctx.getImageData(ox + 2 * (13 + 16 * k - 2), 70 + 2 * 168, 10, 10).data;
        let s = 0;
        for (let i = 0; i < d.length; i += 4) s += (d[i] + d[i + 1] + d[i + 2]) / 3;
        if (s / (d.length / 4) > 128) frame += 1 << k;
      }
      const l = ctx.getImageData(ox + 2 * 6, 70 + 2 * 4, 16, 16).data;
      let r = 0, b = 0, n = 0;
      for (let i = 0; i < l.length; i += 4) { r += l[i]; b += l[i + 2]; n += 1; }
      r /= n; b /= n;
      return { frame, color: r > b + 40 ? 'red' : (b > r + 40 ? 'blue' : 'unknown') };
    };
    return { front: dec(0), side: dec(640) };
  };

  window.__nonBlackPixels = (canvas) => {
    const ctx = canvas.getContext('2d');
    const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] > 12 || d[i + 1] > 12 || d[i + 2] > 12) n++;
    }
    return n;
  };

  window.__markerPixels = (canvas, nx, ny) => {
    const cx = Math.round(nx * canvas.width);
    const cy = Math.round(ny * canvas.height);
    const ctx = canvas.getContext('2d');
    const x0 = Math.max(0, cx - 26), y0 = Math.max(0, cy - 26);
    const w = Math.min(canvas.width - x0, 52), h = Math.min(canvas.height - y0, 52);
    const d = ctx.getImageData(x0, y0, w, h).data;
    let amber = 0, red = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      if (r > 200 && g > 150 && b < 130) amber++;
      if (r > 210 && g < 100 && b < 90) red++;
    }
    return { amber, red, total: amber + red };
  };

  window.__chanHasSecret = (secret) =>
    (window.__chan || []).some(r => {
      try { return JSON.stringify(r.raw).indexOf(secret) !== -1; } catch (e) { return false; }
    });
})();
`;

// 20 个确定性指示点：在左右两幅画面的选手/终点区域内交错移动。
const MOVE_POINTS = Array.from({ length: MOVE_COUNT }, (_, i) => {
  const t = i / (MOVE_COUNT - 1);
  const onSide = i % 2 === 1;
  const x = onSide ? 0.56 + 0.38 * t : 0.06 + 0.38 * t;
  const y = 0.2 + 0.3 * (0.5 + 0.5 * Math.sin(i * 1.1));
  return { x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 };
});

const SECRET_NOTE = 'DRAFT-NOTE-SECRET-7Q2X-KEEP-LOCAL';
const SECRET_B_DRAFT = 'DRAFT-CONCLUSION-B-SECRET-9K4M';
const DEFAULT_B_CONCLUSION =
  '结论（第 32 帧 · 约 1.33 秒）：两机位画面一致，两名选手均已越过白色终点线；亮黄衣选手率先冲线，棕黄衣选手紧随其后。';

async function main() {
  if (!process.env.SKIP_BUILD) {
    console.log('构建应用（npm run build）…');
    execSync('npm run build', { cwd: ROOT, stdio: 'inherit' });
  }
  if (!fs.existsSync(path.join(DIST, 'screen', 'index.html'))) {
    throw new Error('dist/screen/index.html 不存在，请先构建');
  }
  const groupPayloadBytes = Buffer.byteLength(
    JSON.stringify(JSON.parse(fs.readFileSync(path.join(DIST, 'screen', 'results.json'), 'utf8'))[0]),
  );
  console.log(`参考：单组 results.json 序列化体积 ${groupPayloadBytes} B；流量上限 ${BUDGET_RATIO}× ≈ ${groupPayloadBytes * BUDGET_RATIO} B\n`);

  const chromium = await loadChromium();
  const server = await startStatic(DIST, PORT);
  const browser = await chromium.launch({
    headless: process.env.HEADFUL ? false : true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  await context.addInitScript(INIT_SRC);

  const pageErrors = [];
  const consoleErrors = [];
  context.on('page', p => {
    p.on('pageerror', e => pageErrors.push(`[popup] ${e.message}`));
    p.on('console', m => {
      if (m.type() === 'error') consoleErrors.push(`[popup] ${m.text()}`);
    });
  });

  let desk;
  let audience;
  let aud2;
  try {
    // ---------- 打开裁判控制台，并通过其按钮弹出第一个观众窗（真实第二窗口） ----------
    desk = await context.newPage();
    desk.on('pageerror', e => pageErrors.push(`[desk] ${e.message}`));
    desk.on('console', m => {
      if (m.type() === 'error') consoleErrors.push(`[desk] ${m.text()}`);
    });
    await desk.goto(`${BASE}/screen/`, { waitUntil: 'domcontentloaded' });
    await desk.waitForFunction(() => window.__explain && window.__explain.ready === true, null, { timeout: 15000 });
    await desk.waitForSelector('#group-list [data-group-index="0"]', { timeout: 5000 });

    const firstPopup = context.waitForEvent('page', { timeout: 10000 });
    await desk.click('#open-audience');
    audience = await firstPopup;
    audience.on('pageerror', e => pageErrors.push(`[audience] ${e.message}`));
    audience.on('console', m => {
      if (m.type() === 'error') consoleErrors.push(`[audience] ${m.text()}`);
    });
    await audience.waitForLoadState('domcontentloaded');
    await audience.waitForFunction(() => window.__explain && window.__explain.ready === true, null, { timeout: 15000 });
    await audience.evaluate(() => window.__explain.whenPreloaded ?? Promise.resolve());
    await audience.waitForSelector('#stage');
    await audience.waitForFunction(() => document.getElementById('audience-meta').dataset.state === 'black', null, { timeout: 5000 });
    check('初始观众屏为黑屏（未公布）', await audience.evaluate(() => window.__nonBlackPixels(document.getElementById('stage')) === 0));

    // ---------- 草稿隔离：写入永不发布的备注秘密 + 把 B 组结论改成密文草稿，再切回 A ----------
    await desk.fill('#draft-note', SECRET_NOTE);
    await desk.click('#group-list [data-group-index="1"]');
    await desk.waitForFunction(() => document.getElementById('conclusion-input').value.includes('第 32 帧'));
    await desk.fill('#conclusion-input', `${SECRET_B_DRAFT} 这是尚未公布的 B 组草稿结论`);
    await desk.click('#group-list [data-group-index="0"]');
    await desk.waitForFunction(() => document.getElementById('conclusion-input').value.includes('第 8 帧'));

    const secretOnAudienceDom = await audience.evaluate(
      secrets => secrets.some(s => document.body.innerText.includes(s) || document.getElementById('audience-meta').outerHTML.includes(s)),
      [SECRET_NOTE, SECRET_B_DRAFT],
    );
    check('公布前：草稿秘密不出现在观众屏 DOM', !secretOnAudienceDom);

    const committedBefore = await audience.evaluate(() => localStorage.getItem('finish-explain:committed:v2'));
    check('公布前：共享存储无已提交快照或旧草稿键', committedBefore === null &&
      !(await audience.evaluate(() => localStorage.getItem('screen-draft'))) &&
      !(await audience.evaluate(() => localStorage.getItem('screen-latest'))),
      `committed=${committedBefore}`);

    // 重置两窗的独立计量与应用计量，开始 P1 流量episode。
    await desk.evaluate(() => { window.__chanReset(); window.__explain.resetTraffic(); });
    await audience.evaluate(() => window.__chanReset());

    // ---------- P1：公布 A（frame-008） ----------
    const tPublish0 = Date.now();
    await desk.click('#publish');
    await audience.waitForFunction(
      () => {
        const m = document.getElementById('audience-meta');
        return m.dataset.state === 'shown' && m.dataset.rev === '1' && m.dataset.groupId === 'frame-008';
      },
      null,
      { timeout: 5000 },
    );
    await audience.waitForFunction(
      () => {
        const d = window.__decodeStage(document.getElementById('stage'));
        return d.front.frame === 8 && d.front.color === 'red' && d.side.frame === 8 && d.side.color === 'blue';
      },
      null,
      { timeout: 6000 },
    );
    const publishNodeMs = Date.now() - tPublish0;
    const aStateAfterPublish = await audience.evaluate(() => window.__explain.state());
    metrics.phases.publishA = { nodeMs: publishNodeMs, appMs: aStateAfterPublish.lastCommitLatencyMs };
    check('P1 公布 A：观众屏像素为 FRAME 008 红/蓝且 rev=1', true,
      `应用内公布到显示 ${aStateAfterPublish.lastCommitLatencyMs} ms，Node 轮询 ${publishNodeMs} ms`);
    check(`P1 公布延迟 ≤ ${LIMIT_LATENCY_MS} ms`, (aStateAfterPublish.lastCommitLatencyMs ?? 9999) <= LIMIT_LATENCY_MS,
      `${aStateAfterPublish.lastCommitLatencyMs} ms`);
    check('P1 公布瞬间指示序列为 0（不携带历史指示）', aStateAfterPublish.markerSeq === 0 && aStateAfterPublish.marker === null);

    const deskDecodeA = await desk.evaluate(() => window.__decodeStage(document.getElementById('stage')));
    check('P1 裁判预览窗同帧解码为 8/8 红/蓝（两窗画面一致）',
      deskDecodeA.front.frame === 8 && deskDecodeA.front.color === 'red' && deskDecodeA.side.frame === 8 && deskDecodeA.side.color === 'blue',
      JSON.stringify(deskDecodeA));

    // ---------- P1：连续 20 次真实指针移动 ----------
    const stageBox = await centeredStageBox(desk);
    for (let i = 0; i < MOVE_COUNT; i++) {
      const p = MOVE_POINTS[i];
      const cx = stageBox.x + p.x * stageBox.width;
      const cy = stageBox.y + p.y * stageBox.height;
      if (cx < 0 || cy < 0 || cx > 1600 || cy > 1000) {
        throw new Error(`第 ${i + 1} 个指示点坐标超出视口：(${cx.toFixed(0)}, ${cy.toFixed(0)}) box=${JSON.stringify(stageBox)}`);
      }
      const t0 = Date.now();
      await desk.mouse.move(cx, cy);
      await audience.waitForFunction(
        seq => {
          const m = document.getElementById('audience-meta');
          if (m.dataset.markerSeq !== String(seq)) return false;
          const x = parseFloat(m.dataset.markerX);
          const y = parseFloat(m.dataset.markerY);
          return window.__markerPixels(document.getElementById('stage'), x, y).total > 40;
        },
        i + 1,
        { timeout: 4000 },
      );
      metrics.nodeMoveMs.push(Date.now() - t0);
      if ((i + 1) % 5 === 0) console.log(`  …已完成 ${i + 1}/${MOVE_COUNT} 次指示（观众 seq 同步、像素落点正确）`);
    }

    await sleep(60); // 等最后一个 rAF 回调记录延迟
    const aState = await audience.evaluate(() => window.__explain.state());
    const dState = await desk.evaluate(() => window.__explain.state());
    metrics.latenciesMarker = aState.latencies.slice();
    const maxMarkerLat = aState.maxMarkerLatencyMs ?? Math.max(0, ...aState.latencies);
    metrics.phases.marker20 = {
      maxAppMs: maxMarkerLat,
      maxNodeMs: Math.max(...metrics.nodeMoveMs),
      avgAppMs: Math.round(aState.latencies.reduce((a, b) => a + b, 0) / Math.max(1, aState.latencies.length)),
    };
    check(`P1 20 次指示全部到达且像素落点正确（seq=1..20）`, aState.markerSeq === 20 && aState.dropped.length === 0,
      `audience seq=${aState.markerSeq} dropped=${aState.dropped.length}`);
    check('P1 裁判窗与观众窗版本/指示一致（rev=1, seq=20）',
      dState.rev === 1 && dState.markerSeq === 20 && aState.rev === 1 && aState.markerSeq === 20,
      `desk rev=${dState.rev} seq=${dState.markerSeq} / audience rev=${aState.rev} seq=${aState.markerSeq}`);
    check(`P1 每次指示“操作→显示”最长 ≤ ${LIMIT_LATENCY_MS} ms`, maxMarkerLat <= LIMIT_LATENCY_MS,
      `max=${maxMarkerLat} ms avg=${metrics.phases.marker20.avgAppMs} ms；Node 轮询 max=${metrics.phases.marker20.maxNodeMs} ms；样本=${aState.latencies.length}`);
    check('P1 裁判窗当前指示坐标与第 20 个目标一致',
      dState.marker && Math.abs(dState.marker.x - MOVE_POINTS[19].x) < 0.002 && Math.abs(dState.marker.y - MOVE_POINTS[19].y) < 0.002,
      JSON.stringify(dState.marker));

    // ---------- P1 流量核算（注入钩子独立计量 + 应用计量交叉核对） ----------
    const chanFrames = await desk.evaluate(() =>
      window.__chan.map(r => ({ kind: r.kind, bytes: r.bytes, hasImages: r.hasImages, rev: r.rev, seq: r.seq })),
    );
    const appTraffic = dState.traffic;
    const pubFrame = chanFrames.find(f => f.kind === 'explain/publish');
    const markerFrames = chanFrames.filter(f => f.kind === 'explain/marker');
    const totalBytes = chanFrames.reduce((s, f) => s + f.bytes, 0);
    const publishBytes = pubFrame?.bytes ?? 0;
    metrics.phases.trafficA = {
      publishBytes,
      groupPayloadBytes,
      markerFrames: markerFrames.length,
      markerMaxBytes: Math.max(0, ...markerFrames.map(f => f.bytes)),
      totalBytes,
      ratioToPublish: publishBytes ? Number((totalBytes / publishBytes).toFixed(4)) : null,
      ratioToGroupFile: Number((totalBytes / groupPayloadBytes).toFixed(4)),
      appTxBytes: appTraffic.txBytes,
      hookBytes: totalBytes,
    };
    check('P1 episode 恰好 1 条 publish + 20 条 marker',
      chanFrames.length === 21 && !!pubFrame && markerFrames.length === 20,
      `frames=${chanFrames.length} kinds=${JSON.stringify(chanFrames.map(f => f.kind))}`);
    check('P1 每条 marker 都是轻量坐标（<1 KB 且不含 data:image）',
      markerFrames.every(f => !f.hasImages && f.bytes < 1024),
      `marker bytes min/max=${Math.min(...markerFrames.map(f => f.bytes))}/${Math.max(...markerFrames.map(f => f.bytes))}`);
    check(`P1 窗口间总资料 ≤ ${BUDGET_RATIO}× 一次完整公布体积`,
      publishBytes > 0 && totalBytes <= BUDGET_RATIO * publishBytes,
      `total=${totalBytes} B publish=${publishBytes} B ratio=${(totalBytes / publishBytes).toFixed(3)}（组文件 ${groupPayloadBytes} B，对其 ratio=${(totalBytes / groupPayloadBytes).toFixed(3)}）`);
    check('P1 注入钩子与应用自身字节计量一致', appTraffic.txBytes === totalBytes,
      `app=${appTraffic.txBytes} hook=${totalBytes}`);
    check('P1 流量消息中不含任何草稿秘密',
      !(await desk.evaluate(s => window.__chanHasSecret(s), SECRET_NOTE)) &&
      !(await desk.evaluate(s => window.__chanHasSecret(s), SECRET_B_DRAFT)),
      'note-secret / b-draft-secret 均未出现在跨窗消息');

    await desk.screenshot({ path: path.join(ART, '01-desk-A-marker20.png'), fullPage: true });
    await audience.screenshot({ path: path.join(ART, '02-audience-A-marker20.png') });

    // ---------- P2：遮屏 → 立即黑屏 → 关闭并重开观众窗 ----------
    const tMask0 = Date.now();
    await desk.click('#black');
    await audience.waitForFunction(
      () => document.getElementById('audience-meta').dataset.state === 'black' &&
        document.getElementById('audience-meta').dataset.rev === '2',
      null,
      { timeout: 3000 },
    );
    await audience.waitForFunction(() => window.__nonBlackPixels(document.getElementById('stage')) === 0, null, { timeout: 3000 });
    const maskNodeMs = Date.now() - tMask0;
    const aStateMasked = await audience.evaluate(() => window.__explain.state());
    metrics.phases.maskA = { nodeMs: maskNodeMs, appMs: aStateMasked.lastMaskLatencyMs };
    check('P2 遮屏后观众画面全黑且 rev=2', true, `应用内遮屏到黑屏 ${aStateMasked.lastMaskLatencyMs} ms，Node ${maskNodeMs} ms`);
    check(`P2 遮屏延迟 ≤ ${LIMIT_LATENCY_MS} ms`, (aStateMasked.lastMaskLatencyMs ?? 9999) <= LIMIT_LATENCY_MS,
      `${aStateMasked.lastMaskLatencyMs} ms`);
    await audience.screenshot({ path: path.join(ART, '03-audience-A-masked-black.png') });

    await audience.close();
    const reopenPopup = context.waitForEvent('page', { timeout: 10000 });
    await desk.click('#open-audience');
    aud2 = await reopenPopup;
    aud2.on('pageerror', e => pageErrors.push(`[aud2] ${e.message}`));
    aud2.on('console', m => { if (m.type() === 'error') consoleErrors.push(`[aud2] ${m.text()}`); });
    await aud2.waitForLoadState('domcontentloaded');
    await aud2.waitForFunction(() => window.__explain && window.__explain.ready === true, null, { timeout: 15000 });
    await aud2.evaluate(() => window.__explain.whenPreloaded ?? Promise.resolve());
    // 重开窗口必须立刻看见当前已提交状态：此刻应为遮屏黑屏 rev=2。
    await aud2.waitForFunction(
      () => {
        const m = document.getElementById('audience-meta');
        return m.dataset.state === 'black' && m.dataset.rev === '2' &&
          window.__nonBlackPixels(document.getElementById('stage')) === 0;
      },
      null,
      { timeout: 5000 },
    );
    const a2Reopen = await aud2.evaluate(() => window.__explain.state());
    check('P2 关闭后重开观众窗：立即黑屏且版本 rev=2（不画最近草稿）',
      a2Reopen.mode === 'black' && a2Reopen.rev === 2 && a2Reopen.dropped.length === 0,
      JSON.stringify({ mode: a2Reopen.mode, rev: a2Reopen.rev, dropped: a2Reopen.dropped.length }));
    await aud2.screenshot({ path: path.join(ART, '04-audience-reopened-black.png') });

    // 重开后共享存储内容仍是遮屏快照，且不含草稿秘密。
    const committedAfterMask = await aud2.evaluate(() => localStorage.getItem('finish-explain:committed:v2'));
    check('P2 重开所依据的共享快照为 black/rev=2 且无草稿秘密',
      committedAfterMask && JSON.parse(committedAfterMask).mode === 'black' && JSON.parse(committedAfterMask).rev === 2 &&
        !committedAfterMask.includes(SECRET_NOTE) && !committedAfterMask.includes(SECRET_B_DRAFT),
      committedAfterMask);

    // ---------- P3：交错公布 B（frame-032） ----------
    await desk.evaluate(() => { window.__chanReset(); window.__explain.resetTraffic(); });
    await aud2.evaluate(() => window.__chanReset());
    await desk.click('#group-list [data-group-index="1"]');
    await desk.waitForFunction(s => document.getElementById('conclusion-input').value.includes(s), SECRET_B_DRAFT);
    const tPubB0 = Date.now();
    await desk.click('#publish');
    await aud2.waitForFunction(
      () => {
        const m = document.getElementById('audience-meta');
        return m.dataset.state === 'shown' && m.dataset.rev === '3' && m.dataset.groupId === 'frame-032';
      },
      null,
      { timeout: 5000 },
    );
    await aud2.waitForFunction(
      () => {
        const d = window.__decodeStage(document.getElementById('stage'));
        return d.front.frame === 32 && d.front.color === 'red' && d.side.frame === 32 && d.side.color === 'blue';
      },
      null,
      { timeout: 6000 },
    );
    const pubBNodeMs = Date.now() - tPubB0;
    const a2AfterB = await aud2.evaluate(() => window.__explain.state());
    metrics.phases.publishB = { nodeMs: pubBNodeMs, appMs: a2AfterB.lastCommitLatencyMs };
    check('P3 交错公布 B：观众像素为 FRAME 032 红/蓝、rev=3', true,
      `应用内 ${a2AfterB.lastCommitLatencyMs} ms / Node ${pubBNodeMs} ms`);
    check('P3 公布 B 延迟 ≤ 180 ms', (a2AfterB.lastCommitLatencyMs ?? 9999) <= LIMIT_LATENCY_MS,
      `${a2AfterB.lastCommitLatencyMs} ms`);
    check('P3 新组指示序列从 0 开始，不补播 A 的 20 个指示',
      a2AfterB.markerSeq === 0 && a2AfterB.marker === null && a2AfterB.rev === 3);

    const deskDecodeB = await desk.evaluate(() => window.__decodeStage(document.getElementById('stage')));
    const audDecodeB = await aud2.evaluate(() => window.__decodeStage(document.getElementById('stage')));
    check('P3 两窗实际画面均为 32/32 红/蓝',
      deskDecodeB.front.frame === 32 && deskDecodeB.side.frame === 32 &&
        audDecodeB.front.frame === 32 && audDecodeB.side.frame === 32,
      `desk=${JSON.stringify(deskDecodeB)} audience=${JSON.stringify(audDecodeB)}`);

    // B 组结论里的密文草稿此刻随正式公布到达观众屏（草稿→公布的边界正确）。
    // 结论是画在 canvas 上的，故通过“跨窗消息原文 + 观众已应用状态”双重核对。
    const bSecretInMessage = await desk.evaluate(s => window.__chanHasSecret(s), SECRET_B_DRAFT);
    const bConclusionApplied = (a2AfterB.conclusion ?? '').includes(SECRET_B_DRAFT);
    check('P3 B 组编辑过的结论在“公布”后才随消息发出并被观众屏应用（公布即授权）',
      bSecretInMessage && bConclusionApplied,
      `messageContainsSecret=${bSecretInMessage} audienceConclusion=${JSON.stringify((a2AfterB.conclusion ?? '').slice(0, 48))}`);
    const noteSecretStillAbsent = await aud2.evaluate(s => !document.body.innerText.includes(s), SECRET_NOTE);
    check('P3 永不公布的草稿备注始终不在观众屏 DOM', noteSecretStillAbsent);

    // B 组 5 次指示。
    const box2 = await centeredStageBox(desk);
    for (let i = 0; i < 5; i++) {
      const p = MOVE_POINTS[i + 5];
      await desk.mouse.move(box2.x + p.x * box2.width, box2.y + p.y * box2.height);
      await aud2.waitForFunction(
        seq => {
          const m = document.getElementById('audience-meta');
          if (m.dataset.markerSeq !== String(seq)) return false;
          return window.__markerPixels(document.getElementById('stage'),
            parseFloat(m.dataset.markerX), parseFloat(m.dataset.markerY)).total > 40;
        },
        i + 1,
        { timeout: 4000 },
      );
    }
    await sleep(60);
    const a2B = await aud2.evaluate(() => window.__explain.state());
    check('P3 B 组 5 次指示 seq=1..5 且归属 frame-032/rev=3',
      a2B.markerSeq === 5 && a2B.rev === 3 && a2B.groupId === 'frame-032' && a2B.dropped.length === 0,
      `seq=${a2B.markerSeq} dropped=${a2B.dropped.length}`);
    check('P3 B 组指示延迟同样 ≤ 180 ms', (Math.max(...a2B.latencies.slice(-5)) ?? 9999) <= LIMIT_LATENCY_MS,
      `last5 max=${Math.max(...a2B.latencies.slice(-5))} ms`);
    await desk.screenshot({ path: path.join(ART, '05-desk-B-m5.png'), fullPage: true });
    await aud2.screenshot({ path: path.join(ART, '06-audience-B-m5.png') });

    // 遮屏 B。
    await desk.click('#black');
    await aud2.waitForFunction(
      () => document.getElementById('audience-meta').dataset.state === 'black' &&
        document.getElementById('audience-meta').dataset.rev === '4' &&
        window.__nonBlackPixels(document.getElementById('stage')) === 0,
      null,
      { timeout: 3000 },
    );
    const a2MaskB = await aud2.evaluate(() => window.__explain.state());
    check('P3 交错遮屏 B：观众全黑 rev=4 且延迟 ≤180 ms',
      a2MaskB.mode === 'black' && a2MaskB.rev === 4 && (a2MaskB.lastMaskLatencyMs ?? 9999) <= LIMIT_LATENCY_MS,
      `maskAppMs=${a2MaskB.lastMaskLatencyMs}`);
    await aud2.screenshot({ path: path.join(ART, '07-audience-final-black.png') });

    // ---------- 遮屏状态下移动指示：被裁判端拒绝，不产生消息 ----------
    const framesBeforeGuard = await desk.evaluate(() => window.__chan.length);
    const blocked = await desk.evaluate(() => window.__explain.move(0.25, 0.4));
    await sleep(250);
    const framesAfterGuard = await desk.evaluate(() => window.__chan.length);
    const a2StillBlack = await aud2.evaluate(() => ({
      state: window.__explain.state().mode,
      rev: window.__explain.state().rev,
      nonBlack: window.__nonBlackPixels(document.getElementById('stage')),
    }));
    check('遮屏期间指示操作被拒绝且不跨窗传递', blocked === null && framesBeforeGuard === framesAfterGuard,
      `move返回=${blocked} 消息帧数 ${framesBeforeGuard}→${framesAfterGuard}`);
    check('遮屏期间观众保持黑屏 rev=4', a2StillBlack.state === 'black' && a2StillBlack.rev === 4 && a2StillBlack.nonBlack === 0,
      JSON.stringify(a2StillBlack));

    // ---------- 再公布 A：验证不会补播先前 20 个指示 ----------
    await desk.click('#group-list [data-group-index="0"]');
    await desk.click('#publish');
    await aud2.waitForFunction(
      () => {
        const m = document.getElementById('audience-meta');
        return m.dataset.state === 'shown' && m.dataset.rev === '5' && m.dataset.groupId === 'frame-008' &&
          m.dataset.markerSeq === '0';
      },
      null,
      { timeout: 5000 },
    );
    await sleep(120);
    const a2RepublishA = await aud2.evaluate(() => window.__explain.state());
    // A 组第 20 个旧指示的落点在该组侧画面右下空白区；重新公布后该处不应有指示点。
    const oldLast = MOVE_POINTS[MOVE_COUNT - 1];
    const markerAtOldPos = await aud2.evaluate(
      p => window.__markerPixels(document.getElementById('stage'), p.x, p.y).total,
      oldLast,
    );
    check('重新公布 A 后指示归零且不补播旧 20 个指示（旧落点无指示点）',
      a2RepublishA.markerSeq === 0 && a2RepublishA.marker === null && markerAtOldPos <= 40,
      `seq=${a2RepublishA.markerSeq} 旧落点彩色像素=${markerAtOldPos}`);

    // 最终遮屏，收尾状态一致。
    await desk.click('#black');
    await aud2.waitForFunction(
      () => document.getElementById('audience-meta').dataset.state === 'black' &&
        document.getElementById('audience-meta').dataset.rev === '6' &&
        window.__nonBlackPixels(document.getElementById('stage')) === 0,
      null,
      { timeout: 3000 },
    );
    const deskFinal = await desk.evaluate(() => window.__explain.state());
    const audFinal = await aud2.evaluate(() => window.__explain.state());
    check('收尾两窗版本一致：均为 black rev=6', deskFinal.rev === 6 && audFinal.rev === 6 && audFinal.mode === 'black',
      `desk=${deskFinal.mode}/rev${deskFinal.rev} audience=${audFinal.mode}/rev${audFinal.rev}`);

    // ---------- 全程草稿秘密最终扫描（所有裁判发出的跨窗消息） ----------
    const noteLeaked = await desk.evaluate(s => window.__chanHasSecret(s), SECRET_NOTE);
    check('全程：永不公布的草稿备注未进入任何窗口间消息', !noteLeaked);
    const lsAll = await desk.evaluate(() => {
      const out = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        out[k] = localStorage.getItem(k);
      }
      return JSON.stringify(out);
    });
    check('全程：localStorage 无草稿备注秘密、无旧版 screen-draft 键',
      !lsAll.includes(SECRET_NOTE) && !lsAll.includes('screen-draft') && !lsAll.includes('screen-latest'),
      `keys=${Object.keys(JSON.parse(lsAll)).join(',')}`);

    metrics.finalStates = { desk: { mode: deskFinal.mode, rev: deskFinal.rev }, audience: { mode: audFinal.mode, rev: audFinal.rev } };
  } finally {
    // 控制台错误汇总（favicon 404 之类不计入失败，但打印出来供人工判断）。
    if (pageErrors.length) console.log('\n页面未捕获异常：\n' + pageErrors.join('\n'));
    const relevantConsoleErrors = consoleErrors.filter(t => !/favicon|Failed to load resource/i.test(t));
    if (relevantConsoleErrors.length) console.log('\n控制台错误：\n' + relevantConsoleErrors.join('\n'));
    check('验收过程无页面未捕获异常', pageErrors.length === 0, pageErrors.join(' | '));
    await browser.close();
    await new Promise(r => server.close(r));
  }

  fs.writeFileSync(path.join(ART, 'explain-report.json'), JSON.stringify({
    at: new Date().toISOString(),
    checks: results,
    metrics,
  }, null, 2));

  console.log('\n关键指标：');
  console.log(`  P1 公布 A 到观众正确显示（应用内）：${metrics.phases.publishA?.appMs} ms`);
  console.log(`  P1 20 次指示端到端延迟：max=${metrics.phases.marker20?.maxAppMs} ms avg=${metrics.phases.marker20?.avgAppMs} ms（Node 轮询 max=${metrics.phases.marker20?.maxNodeMs} ms）`);
  console.log(`  P1 流量：publish=${metrics.phases.trafficA?.publishBytes} B，20 marker 合计后 total=${metrics.phases.trafficA?.totalBytes} B，比值=${metrics.phases.trafficA?.ratioToPublish}（上限 3）`);
  console.log(`  P2 遮屏：${metrics.phases.maskA?.appMs} ms；P3 公布 B：${metrics.phases.publishB?.appMs} ms`);
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过；报告与截图见 e2e/artifacts/`);
  if (failed.length) {
    console.log('失败项：\n' + failed.map(f => `  - ${f.name} :: ${f.detail}`).join('\n'));
    process.exit(1);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
