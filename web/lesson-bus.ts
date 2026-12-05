/* 课堂状态总线：大屏主窗口、放映浮条、批注层之间同步课堂变化。
 * 任一窗口成功写入课堂（开课、下课、互动、下发……）后广播一次，其余窗口立即回读会话，
 * 不再各自等轮询——避免“浮条里下课了，客户端里还要再下一次”。
 * 同源窗口走 BroadcastChannel；Electron 下再经主进程转发一次，两路去抖合并。
 * SPDX-License-Identifier: GPL-3.0-or-later */

export type LessonChange = { reason: string; at: number };
type Listener = (change: LessonChange) => void;

const CHANNEL = 'fiveg-lesson';
const listeners = new Set<Listener>();
let channel: BroadcastChannel | null = null;
let bridgeOff: (() => void) | undefined;
let pending: ReturnType<typeof setTimeout> | null = null;
let last: LessonChange | null = null;

function deliver(change: LessonChange) {
  last = change;
  if (pending) return;
  pending = setTimeout(() => {
    pending = null;
    const current = last;
    if (!current) return;
    listeners.forEach(listener => { try { listener(current); } catch { /* 单个监听失败不影响其他窗口 */ } });
  }, 120);
}

function connect() {
  if (typeof window === 'undefined') return;
  if (!channel && typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(CHANNEL);
      channel.onmessage = event => {
        const data = event.data as Partial<LessonChange> | null;
        if (data && typeof data.reason === 'string') deliver({ reason: data.reason, at: Number(data.at) || Date.now() });
      };
    } catch { channel = null; }
  }
  if (!bridgeOff && window.fivegDesktop?.onLessonChanged) {
    bridgeOff = window.fivegDesktop.onLessonChanged(reason => deliver({ reason: String(reason || 'remote'), at: Date.now() }));
  }
}

/** 本窗口完成了课堂写入：通知其他窗口回读。 */
export function announceLessonChange(reason: string) {
  if (typeof window === 'undefined') return;
  connect();
  const change = { reason, at: Date.now() };
  try { channel?.postMessage(change); } catch { /* 通道关闭时忽略 */ }
  void window.fivegDesktop?.lessonChanged?.(reason)?.catch(() => undefined);
}

/** 订阅其他窗口的课堂变化；返回取消订阅函数。 */
export function onLessonChange(listener: Listener) {
  connect();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 哪些请求会改变课堂状态（其余窗口需要回读）。 */
export function changesLesson(path: string) {
  if (!path.startsWith('classroom/') && !path.startsWith('auth/')) return false;
  const action = path.slice(path.indexOf('/') + 1);
  return !['scan', 'scan-poll', 'scan-cancel', 'registration-options', 'draw-save', 'draw-state', 'subjects', 'handout', 'draw', 'rank', 'tools', 'messages', 'correction-status', 'tool-poll', 'students'].includes(action);
}
