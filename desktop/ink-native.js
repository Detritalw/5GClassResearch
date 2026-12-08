// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { randomUUID } = require('node:crypto');
const { spawn: defaultSpawn } = require('node:child_process');
const { createLineDecoder, activeCommand, pageCommand, configCommand, renderCommand, undoCommand, clearCommand, quitCommand } = require('./ink-native-protocol');

const finite = value => Number.isFinite(Number(value));

function createNativeInk({
  helper,
  bounds,
  page = 1,
  channel,
  spawn = defaultSpawn,
  clock = globalThis,
  readyTimeout = 4000,
  heartbeatTimeout = 3500,
  killTimeout = 1500,
  onReady,
  onStroke,
  onErase,
  onFailure,
  onLog,
} = {}) {
  if (!helper || typeof helper !== 'string') throw new Error('缺少原生批注程序');
  if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(finite) || Number(bounds.width) <= 0 || Number(bounds.height) <= 0) throw new Error('原生批注区域无效');
  const pipe = channel || '\\\\.\\pipe\\fiveg-ink-' + randomUUID();
  const state = {
    page: Number.isSafeInteger(Number(page)) && Number(page) > 0 ? Number(page) : 1,
    color: '#e23b3b',
    width: 5,
    erasing: false,
    active: false,
  };
  let child = null;
  let ready = false;
  let stopping = false;
  let failed = false;
  let readyTimer = null;
  let heartbeatTimer = null;
  let killTimer = null;
  let queue = [];
  const timers = new Set();

  const later = (fn, ms) => {
    const id = clock.setTimeout(() => { timers.delete(id); fn(); }, ms);
    timers.add(id);
    return id;
  };
  const cancel = id => { if (id != null) { clock.clearTimeout(id); timers.delete(id); } };
  const clearTimers = () => { for (const id of timers) clock.clearTimeout(id); timers.clear(); readyTimer = null; heartbeatTimer = null; killTimer = null; };
  const write = message => {
    if (!child || !child.stdin || child.stdin.destroyed) return false;
    try { child.stdin.write(message); return true; } catch { return false; }
  };
  const send = message => {
    if (!ready) { queue.push(message); return; }
    if (!write(message)) fail('native-exit', new Error('原生批注通道已关闭'));
  };
  const flushQueue = () => {
    const pending = queue; queue = [];
    for (const message of pending) if (!write(message)) { fail('native-exit', new Error('原生批注通道已关闭')); break; }
  };
  const resetHeartbeat = () => {
    cancel(heartbeatTimer);
    heartbeatTimer = later(() => fail('native-heartbeat', new Error('原生批注层没有心跳')), heartbeatTimeout);
  };
  const stopChild = () => {
    if (!child) return;
    const target = child;
    child = null;
    try { target.stdin?.end(); } catch {}
    try { target.kill(); } catch {}
  };
  const fail = (reason, error) => {
    if (failed || stopping) return;
    failed = true;
    clearTimers();
    stopChild();
    if (onFailure) onFailure({ reason, error: error || new Error(reason) });
  };
  const receive = message => {
    if (message.type === 'ready') {
      if (ready) return;
      ready = true;
      cancel(readyTimer);
      write(pageCommand(state.page));
      write(configCommand(state));
      write(activeCommand(state.active));
      flushQueue();
      resetHeartbeat();
      if (onReady) onReady({ channel: pipe });
      return;
    }
    if (message.type === 'heartbeat') { resetHeartbeat(); return; }
    if (message.type === 'stroke') { if (onStroke) onStroke(message); return; }
    if (message.type === 'erase') { if (onErase) onErase(message); return; }
    if (message.type === 'error') fail('native-error', new Error(String(message.message || '原生批注层错误')));
  };
  const decoder = createLineDecoder(receive, error => { if (onLog) onLog(error.message); });

  const api = {
    channel: pipe,
    args: [],
    start() {
      if (child) return;
      const args = [
        '--channel', pipe,
        '--x', String(Math.round(Number(bounds.x))),
        '--y', String(Math.round(Number(bounds.y))),
        '--width', String(Math.round(Number(bounds.width))),
        '--height', String(Math.round(Number(bounds.height))),
        '--page', String(state.page),
      ];
      api.args = args;
      try { child = spawn(helper, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); }
      catch (error) { fail('native-spawn', error); return; }
      child.once('error', error => fail('native-spawn', error));
      child.once('exit', (code, signal) => { if (!stopping) fail('native-exit', new Error('原生批注层已退出 ' + (code ?? signal ?? ''))); });
      child.stdout.on('data', chunk => decoder.push(chunk));
      child.stderr.on('data', chunk => { if (onLog) onLog(String(chunk)); });
      readyTimer = later(() => { if (!ready) fail('ready-timeout', new Error('原生批注层未在时限内就绪')); }, readyTimeout);
    },
    setActive(active) { state.active = active === true; send(activeCommand(state.active)); },
    setPage(page) {
      const value = Number(page);
      if (!Number.isSafeInteger(value) || value < 1) return;
      state.page = value;
      send(pageCommand(value));
    },
    setConfig(config = {}) {
      if (typeof config.color === 'string' && /^#[0-9a-f]{6}$/i.test(config.color)) state.color = config.color;
      if (Number.isFinite(Number(config.width))) state.width = Math.min(20, Math.max(1, Number(config.width)));
      if (typeof config.erasing === 'boolean') state.erasing = config.erasing;
      send(configCommand(state));
    },
    render(page, strokes) { send(renderCommand(page, strokes)); },
    clear(page) { send(clearCommand(page)); },
    undo() { send(undoCommand()); },
    snapshot() { return { channel: pipe, ready, failed, stopping, state: { ...state }, args: [...api.args] }; },
    close() {
      if (stopping) return;
      stopping = true;
      clearTimers();
      if (!child) return;
      write(quitCommand());
      const target = child;
      child = null;
      try { target.stdin?.end(); } catch {}
      killTimer = later(() => { try { target.kill(); } catch {} }, killTimeout);
    },
  };
  return api;
}

module.exports = { createNativeInk };
