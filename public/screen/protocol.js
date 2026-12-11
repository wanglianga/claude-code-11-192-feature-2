// 终点解释席 · 跨窗口协议层。
//
// 两个窗口（同一 Chromium、同一源）通过 BroadcastChannel 通信：
//   裁判控制台（desk，/screen/）是唯一权威发布者；
//   观众屏（audience，/screen/?audience）只渲染“已提交（committed）”状态。
//
// 流量纪律（本题硬性指标）：
//   - publish / snapshot 携带整组两张画面（dataURL）+ 结论，是该组唯一的大消息；
//   - marker 只携带 {rev, groupId, seq, x, y} 坐标，绝不重发画面；
//   - mask 只携带新版本号；
//   - 草稿组选择、结论文字编辑、草稿备注全部只存在于裁判窗口内存，
//     既不进入协议消息，也不写入 localStorage（共享存储里只有已公布/遮屏快照）。

export const CHANNEL_NAME = 'finish-explain-v2';
export const COMMITTED_KEY = 'finish-explain:committed:v2';

export const KIND = {
  HELLO: 'explain/hello', // 新打开的观众屏请求当前权威快照
  SNAPSHOT: 'explain/snapshot', // 裁判窗回复当前已提交状态
  PUBLISH: 'explain/publish', // 公布一组（全量，含两张画面与结论）
  MARKER: 'explain/marker', // 指示点移动（轻量坐标，属于某个 rev 的公布组）
  MASK: 'explain/mask', // 遮屏（立即黑屏，新版本）
};

// 与旧页 screen.js 一致的计量口径：JSON 序列化后的 UTF-8 字节数。
export function utf8Bytes(value) {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

export class TrafficMeter {
  constructor() {
    this.reset();
  }

  reset() {
    this.txBytes = 0;
    this.txFrames = 0;
    this.rxBytes = 0;
    this.rxFrames = 0;
    this.byKind = Object.create(null);
    /** @type {Array<{dir:string,kind:string,bytes:number,at:number,rev:number|null,seq:number|null}>} */
    this.frames = [];
  }

  _record(dir, msg, bytes) {
    if (dir === 'tx') {
      this.txBytes += bytes;
      this.txFrames += 1;
    } else {
      this.rxBytes += bytes;
      this.rxFrames += 1;
    }
    const kind = msg?.kind ?? 'unknown';
    this.byKind[kind] = (this.byKind[kind] || 0) + 1;
    this.frames.push({
      dir,
      kind,
      bytes,
      at: Date.now(),
      rev: msg?.rev ?? msg?.state?.rev ?? null,
      seq: msg?.seq ?? null,
    });
    if (this.frames.length > 500) this.frames.shift();
  }

  recordTx(msg) {
    this._record('tx', msg, utf8Bytes(msg));
  }

  recordRx(msg) {
    this._record('rx', msg, utf8Bytes(msg));
  }

  summary() {
    return {
      txBytes: this.txBytes,
      txFrames: this.txFrames,
      rxBytes: this.rxBytes,
      rxFrames: this.rxFrames,
      byKind: { ...this.byKind },
      frames: this.frames.slice(),
    };
  }
}

// 读取共享存储中的“最后已提交状态”。只接受合法的 black/shown 快照，
// 任何草稿形态的数据都不会被写入这里，因此重开观众屏不可能画出草稿。
export function readCommitted() {
  try {
    const raw = localStorage.getItem(COMMITTED_KEY);
    if (!raw) return null;
    const state = JSON.parse(raw);
    if (!state || typeof state !== 'object') return null;
    if (state.mode === 'black' && Number.isInteger(state.rev)) return state;
    if (
      state.mode === 'shown' &&
      Number.isInteger(state.rev) &&
      typeof state.groupId === 'string' &&
      Array.isArray(state.frames) &&
      state.frames.length === 2
    ) {
      return state;
    }
    return null;
  } catch {
    return null;
  }
}

export function writeCommitted(state) {
  try {
    localStorage.setItem(COMMITTED_KEY, JSON.stringify(state));
    return true;
  } catch {
    // 配额不足或存储不可用时，实时 BroadcastChannel 协议仍正常工作。
    return false;
  }
}

/**
 * 创建广播总线。onMessage 只处理通过校验的对象；meter 同时统计收发字节。
 */
export function createBus(onMessage, meter = new TrafficMeter()) {
  const channel = new BroadcastChannel(CHANNEL_NAME);
  channel.onmessage = (event) => {
    const msg = event?.data;
    if (!msg || typeof msg !== 'object') return;
    meter.recordRx(msg);
    try {
      onMessage(msg);
    } catch (err) {
      console.error('[explain] 消息处理异常', err);
    }
  };

  return {
    meter,
    channel,
    post(msg) {
      meter.recordTx(msg);
      channel.postMessage(msg);
    },
    close() {
      channel.close();
    },
  };
}
