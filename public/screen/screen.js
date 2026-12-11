// 终点解释席入口：同一个 /screen/ 页面按查询参数分两种模式。
//   /screen/            → 裁判控制台（DeskController）
//   /screen/?audience   → 观众屏（AudienceController，全屏只显示已公布内容/黑屏）
//
// 同时挂载稳定的验收/自动化钩子：
//   window.__explain            状态、计量与操作 API
//   window.displayTraffic()     兼容旧页：{ bytes, ordinal, frames }

import { TrafficMeter, createBus } from './protocol.js';
import { demoPoint, loadGroups } from './groups.js';
import { DeskController } from './desk.js';
import { AudienceController } from './audience.js';

const params = new URLSearchParams(location.search);
const audienceMode = params.has('audience');

const deskEl = document.getElementById('desk');
const deskReadoutEl = document.getElementById('desk-readout');
const canvas = document.getElementById('stage');
const statusEl = document.getElementById('status');
const metaEl = document.getElementById('audience-meta');

document.body.classList.toggle('audience-mode', audienceMode);
document.documentElement.dataset.mode = audienceMode ? 'audience' : 'desk';

if (audienceMode) {
  // 观众模式下控制台容器由 CSS 隐藏；这里再显式标记，避免辅助技术读到操作区。
  deskEl?.setAttribute('hidden', '');
  deskReadoutEl?.setAttribute('hidden', '');
}

const meter = new TrafficMeter();
/** @type {DeskController|AudienceController|null} */
let active = null;

const bus = createBus((msg) => {
  try {
    active?.handleMessage(msg);
  } catch (err) {
    console.error('[explain] 分发消息失败', err);
  }
}, meter);

// 先挂上钩子对象，自动化脚本可以等待 whenReady。
const api = {
  mode: audienceMode ? 'audience' : 'desk',
  ready: false,
  preloaded: false,
  /** @type {Promise<void>|null} */
  whenPreloaded: null,
  /** @type {Promise<void>} */
  whenReady: Promise.resolve(),
  state: () => (active ? active.getState() : null),
  traffic: () => meter.summary(),
  resetTraffic: () => meter.reset(),
  // 裁判操作（观众模式下这些方法为无害空操作）。
  publish: (groupIndex) => (active instanceof DeskController ? active.publish(groupIndex) : null),
  mask: () => (active instanceof DeskController ? active.mask() : null),
  move: (x, y) => (active instanceof DeskController ? active.moveMarker(x, y) : null),
  point: () => {
    if (!(active instanceof DeskController)) return null;
    const p = demoPoint(active.markerSeq + 1);
    return active.moveMarker(p.x, p.y, { source: 'api' });
  },
  selectDraft: (i) => (active instanceof DeskController ? active.selectDraft(i) : null),
  openAudience: () => window.open('?audience', 'finish-audience'),
};

window.__explain = api;
// 兼容旧页 screen.js 的计量钩子。
window.displayTraffic = () => ({
  bytes: meter.txBytes,
  frames: meter.txFrames,
  ordinal: active?.rev ?? active?.appliedRev ?? 0,
});

const ready = (async () => {
  if (!canvas) throw new Error('缺少 #stage 画布');
  if (audienceMode) {
    active = new AudienceController({ bus, canvas, meta: metaEl, status: statusEl });
    api.whenPreloaded = active.preloadReady.then(() => {
      api.preloaded = true;
    });
  } else {
    const groups = await loadGroups();
    const els = {
      groupList: document.getElementById('group-list'),
      conclusionInput: document.getElementById('conclusion-input'),
      draftNote: document.getElementById('draft-note'),
      publishBtn: document.getElementById('publish'),
      maskBtn: document.getElementById('black'),
      pointBtn: document.getElementById('point'),
      commitStatus: document.getElementById('commit-status'),
      status: statusEl,
      revReadout: document.getElementById('rev-readout'),
      groupReadout: document.getElementById('group-readout'),
      markerReadout: document.getElementById('marker-readout'),
      trafficReadout: document.getElementById('traffic-readout'),
      latencyReadout: document.getElementById('latency-readout'),
      eventLog: document.getElementById('event-log'),
    };
    active = new DeskController({ groups, bus, canvas, els });
  }
  api.ready = true;
  return active.getState();
})();

api.whenReady = ready.then(() => undefined);
ready.catch((err) => {
  console.error('[explain] 启动失败', err);
  api.ready = false;
  if (statusEl) statusEl.textContent = `启动失败：${err instanceof Error ? err.message : String(err)}`;
});
