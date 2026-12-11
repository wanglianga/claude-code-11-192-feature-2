// 裁判控制台（/screen/ 默认模式）。
// 职责：维护本地草稿选择/结论文字/草稿备注（永不跨窗），执行公布、遮屏、指示，
// 并作为唯一权威方应答观众屏的 hello 快照请求。

import { KIND, readCommitted, writeCommitted } from './protocol.js';
import { Stage, eventToNormalized } from './stage.js';
import { clamp01, demoPoint, round4 } from './groups.js';

const MAX_LOG_LINES = 40;

export class DeskController {
  /**
   * @param {object} opts
   * @param {Array<import('./groups.js').Group>} opts.groups
   * @param {import('./protocol.js').createBus extends (...args:any[])=>infer B ? B : never} opts.bus
   * @param {HTMLCanvasElement} opts.canvas
   * @param {Record<string, HTMLElement>} opts.els
   */
  constructor({ groups, bus, canvas, els }) {
    this.groups = groups;
    this.bus = bus;
    this.els = els;
    this.stage = new Stage(canvas);

    // 草稿状态全部在内存：选择第几组、每组未公布的结论文字、草稿备注。
    this.draftIndex = 0;
    this.draftConclusions = new Map(groups.map(g => [g.id, g.conclusion]));
    this.draftNote = '';

    this.markerSeq = 0;
    const saved = readCommitted();
    this.rev = saved?.rev ?? 0;
    /** @type {any} */
    this.current = saved ?? { mode: 'black', rev: 0 };
    if (this.current.mode === 'shown') this.markerSeq = this.current.marker?.seq ?? 0;

    this._lastLocalPaintMs = null;
    this._bindEvents();
    this._renderGroupList();
    this._loadDraftIntoEditor();
    this._renderCurrentPreview();
    this._refreshReadouts();
    this._log('desk', `控制台就绪：已载入 ${groups.length} 组画面；当前 rev=${this.rev}（来自上次已提交快照）`);
  }

  // ---------- 事件绑定 ----------
  _bindEvents() {
    const { groupList, conclusionInput, draftNote, publishBtn, maskBtn, pointBtn } = this.els;
    const canvas = this.stage.canvas;

    groupList.addEventListener('click', (event) => {
      const card = event.target.closest('[data-group-index]');
      if (!card) return;
      this.selectDraft(Number(card.dataset.groupIndex));
    });

    conclusionInput.addEventListener('input', () => {
      const g = this.groups[this.draftIndex];
      this.draftConclusions.set(g.id, conclusionInput.value);
    });

    draftNote.addEventListener('input', () => {
      // 仅存内存；任何出口（协议/localStorage）都不读取它。
      this.draftNote = draftNote.value;
    });

    publishBtn.addEventListener('click', () => this.publish());
    maskBtn.addEventListener('click', () => this.mask());
    pointBtn.addEventListener('click', () => {
      const p = demoPoint(this.markerSeq + 1);
      this.moveMarker(p.x, p.y, { source: 'button' });
    });

    // 指针移动/点击都是指示操作；rAF 负责本窗预览的合并绘制。
    canvas.addEventListener('pointermove', (event) => {
      const p = eventToNormalized(canvas, event);
      this.moveMarker(p.x, p.y, { source: 'pointer', eventTs: performance.now() });
    });
    canvas.addEventListener('pointerdown', (event) => {
      const p = eventToNormalized(canvas, event);
      this.moveMarker(p.x, p.y, { source: 'pointer', eventTs: performance.now() });
    });
  }

  // 观众屏（含重开的新窗口）请求当前权威状态。
  handleMessage(msg) {
    if (msg?.kind === KIND.HELLO) {
      this.bus.post({ kind: KIND.SNAPSHOT, state: this.current });
      this._log('rx', `收到观众屏 hello → 回复 snapshot（${this.current.mode} rev=${this.current.rev}）`);
    }
  }

  // ---------- 草稿 ----------
  selectDraft(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.groups.length) return;
    this.draftIndex = index;
    this._renderGroupList();
    this._loadDraftIntoEditor();
    this._refreshReadouts();
    this._log('draft', `选择待公布草稿：${this.groups[index].label}（未发送，仅本窗可见）`);
  }

  _loadDraftIntoEditor() {
    const g = this.groups[this.draftIndex];
    this.els.conclusionInput.value = this.draftConclusions.get(g.id) ?? g.conclusion;
  }

  _renderGroupList() {
    const list = this.els.groupList;
    list.innerHTML = '';
    this.groups.forEach((g, i) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `group-card${i === this.draftIndex ? ' selected' : ''}`;
      card.setAttribute('role', 'radio');
      card.setAttribute('aria-checked', String(i === this.draftIndex));
      card.dataset.groupIndex = String(i);
      card.dataset.groupId = g.id;

      const thumbs = document.createElement('span');
      thumbs.className = 'group-thumbs';
      for (const frame of g.frames) {
        const img = document.createElement('img');
        img.src = frame.src;
        img.alt = `${frame.camera === 'front' ? '正面' : '侧面'} 比赛帧 ${frame.frame}`;
        img.loading = 'lazy';
        thumbs.appendChild(img);
      }

      const meta = document.createElement('span');
      meta.className = 'group-meta';
      const title = document.createElement('b');
      title.textContent = `公布组 ${i + 1} · ${g.label}`;
      const desc = document.createElement('small');
      desc.textContent = g.conclusion;
      const tag = document.createElement('span');
      tag.className = 'group-tag';
      tag.textContent = i === this.draftIndex ? '当前待公布草稿' : '点击选为草稿';
      meta.append(title, desc, tag);
      card.append(thumbs, meta);
      list.appendChild(card);
    });
  }

  // ---------- 公布 / 遮屏 / 指示 ----------
  publish(groupIndex = this.draftIndex) {
    if (typeof groupIndex === 'number' && groupIndex !== this.draftIndex) this.selectDraft(groupIndex);
    const g = this.groups[this.draftIndex];
    this.rev += 1;
    this.markerSeq = 0; // 每组每次公布，指示序列从 0 重新开始；不携带任何历史指示。
    const conclusion = (this.draftConclusions.get(g.id) ?? g.conclusion).trim() || g.conclusion;

    this.current = {
      mode: 'shown',
      rev: this.rev,
      groupId: g.id,
      groupIndex: g.index,
      label: g.label,
      conclusion,
      frames: g.frames.map(f => ({ ...f })),
      marker: null,
      publishedAt: Date.now(),
    };
    // 共享存储只写“已提交”快照；草稿备注/未发布编辑永不落盘。
    writeCommitted(this.current);
    this.bus.post({ kind: KIND.PUBLISH, state: this.current, opTs: Date.now() });

    void this.stage.paintCommit(this.current).catch(err => console.error('[desk] 公布画面绘制失败', err));
    this._setCommitPill('shown', `已公布：${g.label}（rev ${this.rev}）`);
    this._setStatus(`已公布 ${g.label} · rev ${this.rev} · 结论已冻结`);
    this._log('tx', `publish ${g.id} rev=${this.rev} 画面 ${g.frames.length} 张（全量一次）`);
    this._refreshReadouts();
    return this.current;
  }

  mask() {
    this.rev += 1;
    this.current = { mode: 'black', rev: this.rev, at: Date.now() };
    this.markerSeq = 0;
    writeCommitted(this.current);
    this.bus.post({ kind: KIND.MASK, rev: this.rev, opTs: Date.now() });
    // 同步黑屏，不等任何异步资源。
    this.stage.paintBlack();
    this._setCommitPill('black', `已遮屏（rev ${this.rev}）· 观众立即黑屏`);
    this._setStatus(`已遮屏 · rev ${this.rev} · 直到重新公布`);
    this._log('tx', `mask rev=${this.rev}`);
    this._refreshReadouts();
    return this.current;
  }

  moveMarker(x, y, { source = 'api', eventTs = null } = {}) {
    // 遮屏/未公布状态下的指示一律不产生消息（也不会在重新公布后补播）。
    if (this.current.mode !== 'shown') return null;
    const nx = round4(clamp01(x));
    const ny = round4(clamp01(y));
    this.markerSeq += 1;
    const marker = { seq: this.markerSeq, x: nx, y: ny };
    this.current = { ...this.current, marker };

    const opTs = Date.now();
    this.bus.post({
      kind: KIND.MARKER,
      rev: this.current.rev,
      groupId: this.current.groupId,
      seq: marker.seq,
      x: marker.x,
      y: marker.y,
      opTs,
    });

    const t0 = eventTs ?? performance.now();
    this.stage.setMarker(marker, () => {
      this._lastLocalPaintMs = Math.round(performance.now() - t0);
      this.els.latencyReadout.textContent = `${this._lastLocalPaintMs} ms（本窗绘制）`;
    });

    this.els.markerReadout.textContent = `seq=${marker.seq} (${marker.x.toFixed(3)}, ${marker.y.toFixed(3)})`;
    this._setStatus(`指示 #${marker.seq} → (${marker.x.toFixed(3)}, ${marker.y.toFixed(3)}) · ${this.current.label}`);
    if (source === 'button' || this.markerSeq % 5 === 0) {
      this._log('tx', `marker rev=${this.current.rev} ${this.current.groupId} seq=${marker.seq} (${nx},${ny})`);
    }
    this._refreshTraffic();
    return marker;
  }

  // ---------- 预览恢复 / 读数 ----------
  _renderCurrentPreview() {
    if (this.current.mode === 'shown') {
      void this.stage.paintCommit(this.current).catch(err => console.error('[desk] 预览绘制失败', err));
    } else {
      this.stage.paintBlack();
    }
  }

  _setCommitPill(state, text) {
    this.els.commitStatus.dataset.state = state;
    this.els.commitStatus.textContent = `当前：${text}`;
  }

  _setStatus(text) {
    this.els.status.textContent = text;
  }

  _refreshReadouts() {
    this.els.revReadout.textContent = `rev=${this.rev}`;
    if (this.current.mode === 'shown') {
      this.els.groupReadout.textContent = `${this.current.label}（${this.current.groupId}）`;
      this.els.markerReadout.textContent = `seq=${this.markerSeq}`;
      this.els.commitStatus.dataset.state = 'shown';
      this.els.commitStatus.textContent = `当前：已公布 ${this.current.label}（rev ${this.rev}）`;
    } else {
      this.els.groupReadout.textContent = '—（黑屏/未公布）';
      this.els.markerReadout.textContent = 'seq=0';
      this.els.commitStatus.dataset.state = 'black';
      this.els.commitStatus.textContent = `当前：未公布 · 黑屏（rev ${this.rev}）`;
    }
    this._refreshTraffic();
  }

  _refreshTraffic() {
    const s = this.bus.meter.summary();
    this.els.trafficReadout.textContent = `${s.txBytes} B / ${s.txFrames} 帧（收 ${s.rxFrames}）`;
  }

  _log(dir, line) {
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false }) + '.' + String(Date.now() % 1000).padStart(3, '0');
    const row = `[${time}] ${dir.padEnd(4)} ${line}`;
    const pre = this.els.eventLog;
    pre.textContent = (pre.textContent ? pre.textContent + '\n' : '') + row;
    const lines = pre.textContent.split('\n');
    if (lines.length > MAX_LOG_LINES) pre.textContent = lines.slice(-MAX_LOG_LINES).join('\n');
    pre.scrollTop = pre.scrollHeight;
    this._refreshTraffic();
  }

  // 验收/自动化读取的权威状态（裁判窗视角）。
  getState() {
    return {
      mode: this.current.mode,
      rev: this.rev,
      groupId: this.current.groupId ?? null,
      label: this.current.label ?? null,
      conclusion: this.current.conclusion ?? null,
      draftIndex: this.draftIndex,
      draftNoteLength: this.draftNote.length,
      markerSeq: this.markerSeq,
      marker: this.current.marker ?? null,
      lastLocalPaintMs: this._lastLocalPaintMs,
      traffic: this.bus.meter.summary(),
    };
  }
}
