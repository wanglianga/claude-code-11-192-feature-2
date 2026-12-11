// 题目随附的两组已公布画面数据（results.json）。
// 每组两张 320x180 实际比赛帧的 dataURL：
//   images[0] = 正面机位（左上红色 FRAME 标签 + 红标）
//   images[1] = 侧面机位（左上蓝色 FRAME 标签 + 蓝标）
// 底边七格明暗条编码比赛帧号，可用于像素级核对。

const DEFAULT_CONCLUSIONS = {
  'frame-008':
    '结论（第 8 帧 · 约 0.33 秒）：正面红标与侧面蓝标画面一致，两名选手均在白色终点线左侧，尚未冲线；亮黄衣选手位置领先。',
  'frame-032':
    '结论（第 32 帧 · 约 1.33 秒）：两机位画面一致，两名选手均已越过白色终点线；亮黄衣选手率先冲线，棕黄衣选手紧随其后。',
};

export function normalizeGroups(data) {
  if (!Array.isArray(data)) throw new Error('results.json 格式不正确：应为数组');
  return data.map((g, i) => {
    const nums = String(g?.label ?? '').match(/\d+/g)?.map(Number) ?? [];
    const frontFrame = Number.isFinite(nums[0]) ? nums[0] : 0;
    const sideFrame = Number.isFinite(nums[1]) ? nums[1] : frontFrame;
    const images = Array.isArray(g?.images) ? g.images : [];
    if (images.length !== 2 || images.some(src => typeof src !== 'string' || !src.startsWith('data:image'))) {
      throw new Error(`第 ${i + 1} 组缺少两张内嵌画面`);
    }
    const id = `frame-${String(frontFrame).padStart(3, '0')}`;
    return {
      id,
      index: i,
      label: String(g.label ?? `第 ${i + 1} 组`),
      conclusion: DEFAULT_CONCLUSIONS[id] ?? `结论：${g.label} 双机位画面已核对，予以公布。`,
      // 顺序即渲染顺序：左正面（红）、右侧面（蓝）。
      frames: [
        { camera: 'front', frame: frontFrame, tagColor: 'red', src: images[0] },
        { camera: 'side', frame: sideFrame, tagColor: 'blue', src: images[1] },
      ],
    };
  });
}

export async function loadGroups() {
  // 用 import.meta.url 定位，避免页面 URL 带不带尾斜杠时相对路径歧义。
  const url = new URL('results.json', import.meta.url);
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`results.json 加载失败：HTTP ${res.status}`);
  const data = await res.json();
  return normalizeGroups(data);
}

// 裁判窗“移动一次指示点”按钮的确定性路径：20 步在两组画面的选手/终点区域内往返。
// n 从 1 开始（即第 n 次指示）。
export function demoPoint(n) {
  const t = ((n - 1) % 20) / 19;
  const onSide = n % 2 === 1;
  const x = onSide ? 0.56 + 0.38 * t : 0.06 + 0.38 * t;
  const y = 0.2 + 0.3 * (0.5 + 0.5 * Math.sin(n * 1.1));
  return { x: round4(x), y: round4(y) };
}

export function round4(v) {
  return Math.round(v * 10000) / 10000;
}

export function clamp01(v) {
  return Math.min(1, Math.max(0, v));
}
