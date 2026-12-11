// 观众屏（/screen/?audience）。
// 只渲染裁判窗明确提交的状态：启动时先读 localStorage 中最后一次已提交快照
// （保证重开窗口立刻看到“当前已公布内容或黑屏”，且绝不可能读到草稿），
// 再通过 hello/snapshot 与裁判窗对齐；运行期按 rev + groupId + 渲染代际严格防串。

import { KIND, readCommitted } from './protocol.js';
import { Stage } from './stage.js';
import { loadGroups } from './groups.js';

export class AudienceController {
  /**
   * @param {object} opts
   * @param {import('./protocol.js').createBus extends (...args:any[])=>infer B ? B : never} opts.bus
   * @param {HTMLCanvasElement} opts.canvas
   * @param {HTMLElement} opts.meta
   * @param {HTMLElement} opts.status
   */
  constructor({ bus, canvas, meta, status }) {
    this.bus = bus;
    this.stage = new Stage(canvas);
    this.meta = meta;
    this.statusEl = status;

    /** @type {any} */
    this.state = null;
    this.appliedRev = 0;
    this.markerSeq = 0;
    this.lastLatencyMs = null;
    this.lastCommitLatencyMs = null;
    this.lastMaskLatencyMs = null;
    /** @type {number[]} */
    this.latencies = [];
    /** @type {Array<{kind:string,reason:string,at:number}>} */
    this.dropped = [];

    // 1) 同步引导：共享存储里只有已提交快照。
    const saved = readCommitted();
    if (saved) {
      void this._applyState(saved, { source: 'localStorage' }).catch(err =>
        console.error('[audience] 快照渲染失败', err),
      );
    } else {
      this.stage.paintBlack();
      this._setMeta({ mode: 'black', rev: 0, groupId: '', seq: 0, x: '', y: '' });
      this._setStatus('观众屏待机：等待裁判公布');
    }

    // 2) 向裁判窗握手，索取当前权威状态（覆盖裁判窗在本窗打开期间的最新指示）。
    this.bus.post({ kind: KIND.HELLO, at: Date.now() });

    // 3) 预载并解码随附两组画面（与公布消息中的 dataURL 完全相同的字符串），
    //    使首次公布的绘制只剩 drawImage，保证 180ms 预算不受冷解码影响。
    this.preloadReady = this._preloadGroups();
  }

  async _preloadGroups() {
    try {
      const groups = await loadGroups();
      await Promise.all(groups.flatMap(g => g.frames.map(f => this.stage.imageOf(f.src))));
    } catch (err) {
      // 预载失败不致命：公布消息到达时仍会按需解码（协议自包含画面）。
      console.warn('[audience] 画面预载失败，将在公布时按需解码', err);
    }
  }

  handleMessage(msg) {
    switch (msg?.kind) {
      case KIND.PUBLISH:
        void this._applyState(msg.state, { source: 'publish', opTs: msg.opTs });
        break;
      case KIND.SNAPSHOT:
        void this._applyState(msg.state, { source: 'snapshot' });
        break;
      case KIND.MASK:
        this._applyBlack(msg.rev, msg.opTs);
        break;
      case KIND.MARKER:
        this._applyMarker(msg);
        break;
      default:
        break;
    }
  }

  _applyBlack(rev, opTs = null) {
    this.state = { mode: 'black', rev };
    this.appliedRev = rev;
    this.markerSeq = 0;
    // 同步黑屏并作废任何未完成的旧组图片绘制。
    this.stage.paintBlack();
    this._setMeta({ mode: 'black', rev, groupId: '', seq: 0, x: '', y: '' });
    this._setStatus(`遮屏 · rev ${rev} · 黑屏`);
    if (typeof opTs === 'number') {
      this.lastMaskLatencyMs = Date.now() - opTs;
    }
  }

  async _applyState(state, { source, opTs = null } = {}) {
    if (!state || typeof state !== 'object') return;
    if (state.mode === 'black') {
      this._applyBlack(state.rev, opTs);
      return;
    }
    if (state.mode !== 'shown') return;

    // 版本防乱序：更旧 rev 的整组状态（例如迟到的 snapshot）不得覆盖新状态。
    if (this.state?.mode === 'shown' && Number.isInteger(state.rev) && state.rev < this.state.rev) {
      this.dropped.push({ kind: 'state', reason: `stale rev ${state.rev} < ${this.state.rev}`, at: Date.now() });
      return;
    }

    this.state = state;
    this.appliedRev = state.rev;
    this.markerSeq = state.marker?.seq ?? 0;
    this._setMeta({
      mode: 'shown',
      rev: state.rev,
      groupId: state.groupId,
      seq: this.markerSeq,
      x: state.marker?.x ?? '',
      y: state.marker?.y ?? '',
    });
    this._setStatus(`${state.label} · rev ${state.rev} · 已公布（${source}）`);

    const ok = await this.stage.paintCommit(state);
    if (!ok) return; // 绘制期间已被遮屏或更新的公布取代
    if (typeof opTs === 'number') {
      this.lastCommitLatencyMs = Date.now() - opTs;
    }
  }

  _applyMarker(msg) {
    const s = this.state;
    // 指示点严格属于当前已公布的那一组与那个 rev：
    // 遮屏后、换组后、重开后迟到或错位的指示一律丢弃，绝不补画。
    if (!s || s.mode !== 'shown' || msg.rev !== s.rev || msg.groupId !== s.groupId) {
      this.dropped.push({
        kind: 'marker',
        reason: `drop marker rev=${msg.rev} group=${msg.groupId} seq=${msg.seq} current=${s?.mode}/${s?.rev}/${s?.groupId ?? '-'}`,
        at: Date.now(),
      });
      this._setMeta({ dropped: this.dropped.length });
      return;
    }

    const marker = { seq: msg.seq, x: msg.x, y: msg.y };
    s.marker = marker;
    this.markerSeq = msg.seq;
    this._setMeta({
      mode: 'shown',
      rev: s.rev,
      groupId: s.groupId,
      seq: msg.seq,
      x: msg.x,
      y: msg.y,
    });
    this._setStatus(`${s.label} · 指示 #${msg.seq} · rev ${s.rev}`);

    // 实际像素上屏后再记录端到端延迟（裁判窗盖章 opTs → 本窗 rAF 绘制完成）。
    this.stage.setMarker(marker, () => {
      if (typeof msg.opTs === 'number') {
        const lat = Date.now() - msg.opTs;
        this.lastLatencyMs = lat;
        this.latencies.push(lat);
        if (this.latencies.length > 200) this.latencies.shift();
      }
    });
  }

  _setMeta(attrs) {
    const el = this.meta;
    if (!el) return;
    for (const [key, value] of Object.entries(attrs)) {
      const attr =
        key === 'mode'
          ? 'data-state'
          : key === 'rev'
            ? 'data-rev'
            : key === 'groupId'
              ? 'data-group-id'
              : key === 'seq'
                ? 'data-marker-seq'
                : key === 'x'
                  ? 'data-marker-x'
                  : key === 'y'
                    ? 'data-marker-y'
                    : `data-${key}`;
      el.setAttribute(attr, String(value));
    }
    el.dataset.mode = 'audience';
  }

  _setStatus(text) {
    if (this.statusEl) this.statusEl.textContent = text;
  }

  getState() {
    return {
      mode: this.state?.mode ?? 'black',
      rev: this.appliedRev,
      groupId: this.state?.groupId ?? null,
      label: this.state?.label ?? null,
      conclusion: this.state?.conclusion ?? null,
      markerSeq: this.markerSeq,
      marker: this.state?.marker ?? null,
      lastLatencyMs: this.lastLatencyMs,
      lastCommitLatencyMs: this.lastCommitLatencyMs,
      lastMaskLatencyMs: this.lastMaskLatencyMs,
      maxMarkerLatencyMs: this.latencies.length ? Math.max(...this.latencies) : null,
      latencies: this.latencies.slice(),
      dropped: this.dropped.slice(),
      traffic: this.bus.meter.summary(),
    };
  }
}
