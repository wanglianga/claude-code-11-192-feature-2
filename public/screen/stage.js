// 舞台渲染器：裁判预览窗与观众屏共用同一套确定性绘制。
//
// 画布逻辑分辨率 1280x720（16:9）：
//   两张 320x180 源帧各放大 2 倍绘制为 640x360，左右并排，纵向起点 y=70；
//   底部信息带绘制组标签与公布结论；
//   指示点是唯一的动态层——提交的底图（两张画面+文字）只在公布/遮屏时重建一次，
//   移动指示点只把缓存底图 drawImage 回来再画一个圆点，不解码图片、不触碰跨窗大消息。

export const STAGE_W = 1280;
export const STAGE_H = 720;

const FRAME_W = 640;
const FRAME_H = 360;
const FRAME_Y = 70;
const FRONT_X = 0;
const SIDE_X = STAGE_W / 2;

const FONT_CJK =
  '"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",system-ui,-apple-system,"Segoe UI",sans-serif';

function wrapLines(ctx, text, maxWidth) {
  const lines = [];
  for (const paragraph of String(text ?? '').split('\n')) {
    let line = '';
    for (const ch of paragraph) {
      if (line && ctx.measureText(line + ch).width > maxWidth) {
        lines.push(line);
        line = ch;
      } else {
        line += ch;
      }
    }
    lines.push(line);
  }
  return lines;
}

function drawIndicator(ctx, marker) {
  const x = marker.x * STAGE_W;
  const y = marker.y * STAGE_H;
  ctx.save();
  // 深色外描边 + 琥珀环 + 红色心 + 白点，保证在画面任意明暗位置都可辨。
  ctx.beginPath();
  ctx.arc(x, y, 17, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(0,0,0,0.65)';
  ctx.lineWidth = 8;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(x, y, 15, 0, Math.PI * 2);
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 4;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(x, y, 5, 0, Math.PI * 2);
  ctx.fillStyle = '#ff4d3d';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(x, y, 2, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.restore();
}

export class Stage {
  constructor(canvas) {
    this.canvas = canvas;
    canvas.width = STAGE_W;
    canvas.height = STAGE_H;
    this.ctx = canvas.getContext('2d', { alpha: false });

    // 离屏底图：一次公布重建一次；指示移动时只复用它。
    this.base = document.createElement('canvas');
    this.base.width = STAGE_W;
    this.base.height = STAGE_H;
    this.bctx = this.base.getContext('2d', { alpha: false });

    /** @type {Map<string, HTMLImageElement>} */
    this.imageCache = new Map();
    this.marker = null;
    this._afterPaint = null;
    // 渲染代际令牌：遮屏/新公布会使未完成的异步图片绘制作废，杜绝旧画面晚到覆盖黑屏。
    this.renderToken = 0;

    this.paintBlack();
  }

  async imageOf(src) {
    const cached = this.imageCache.get(src);
    if (cached) return cached;
    const img = new Image();
    img.decoding = 'async';
    img.src = src;
    try {
      await img.decode();
    } catch {
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error('画面解码失败'));
      });
    }
    this.imageCache.set(src, img);
    return img;
  }

  // 立即黑屏：同步填充，不等待任何图片；同时作废旧的异步提交绘制。
  paintBlack() {
    this.renderToken += 1;
    this.marker = null;
    this.bctx.fillStyle = '#000000';
    this.bctx.fillRect(0, 0, STAGE_W, STAGE_H);
    this.ctx.fillStyle = '#000000';
    this.ctx.fillRect(0, 0, STAGE_W, STAGE_H);
  }

  // 按一个已提交状态重建底图并绘制。返回 false 表示绘制前已被更新的提交/遮屏取代。
  async paintCommit(state) {
    const token = ++this.renderToken;
    const b = this.bctx;
    b.fillStyle = '#070a10';
    b.fillRect(0, 0, STAGE_W, STAGE_H);

    if (state?.mode === 'shown') {
      const [front, side] = await Promise.all(state.frames.map(f => this.imageOf(f.src)));
      // 图片解码期间可能已经遮屏或公布了新组：旧结果一律不得上屏。
      if (token !== this.renderToken) return false;

      b.imageSmoothingEnabled = true;
      b.imageSmoothingQuality = 'high';
      b.drawImage(front, FRONT_X, FRAME_Y, FRAME_W, FRAME_H);
      b.drawImage(side, SIDE_X, FRAME_Y, FRAME_W, FRAME_H);

      // 两机位之间的分隔线。
      b.fillStyle = 'rgba(255,255,255,0.18)';
      b.fillRect(SIDE_X - 1, FRAME_Y, 2, FRAME_H);

      // 底部信息带：组标签 + 裁判公布的结论（观众画面只含这两类文字与两张画面）。
      b.fillStyle = '#f4f7fc';
      b.font = `700 38px ${FONT_CJK}`;
      b.textBaseline = 'alphabetic';
      b.fillText(state.label, 36, 500);

      b.fillStyle = '#d7e0ee';
      b.font = `300 30px ${FONT_CJK}`;
      const lines = wrapLines(b, state.conclusion, STAGE_W - 72).slice(0, 4);
      lines.forEach((line, i) => b.fillText(line, 36, 552 + i * 42));
    }

    this.marker = state?.mode === 'shown' ? state.marker ?? null : null;
    this._draw();
    return token === this.renderToken;
  }

  // 仅更新指示点：同步把缓存底图 + 圆点画到画布（单次 drawImage + 几个圆弧，开销极小），
  // 不依赖 rAF——这样即使观众窗在后台/被节流，指示也能立即上屏，延迟可确定。
  setMarker(marker, afterPaint = null) {
    this.marker = marker;
    this._draw();
    if (afterPaint) afterPaint();
  }

  _draw() {
    const ctx = this.ctx;
    ctx.drawImage(this.base, 0, 0);
    if (this.marker) drawIndicator(ctx, this.marker);
  }
}

// 指针事件 → 舞台归一化坐标（画布 backing 与 CSS 盒比例始终一致）。
export function eventToNormalized(canvas, event) {
  const rect = canvas.getBoundingClientRect();
  const x = (event.clientX - rect.left) / rect.width;
  const y = (event.clientY - rect.top) / rect.height;
  return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
}
