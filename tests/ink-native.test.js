'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createNativeInk } = require('../desktop/ink-native');

const CHANNEL = '\\\\.\\pipe\\fiveg-ink-test';

function fakeClock() {
  let now = 0;
  let seq = 0;
  const jobs = new Map();
  return {
    setTimeout(fn, ms) {
      const id = ++seq;
      jobs.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(id) { jobs.delete(id); },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let next = null;
        for (const [id, job] of jobs) {
          if (job.at <= target && (!next || job.at < next.job.at)) next = { id, job };
        }
        if (!next) break;
        jobs.delete(next.id);
        now = next.job.at;
        next.job.fn();
      }
      now = target;
    },
    pending() { return jobs.size; },
  };
}

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.written = [];
  child.ended = false;
  child.killed = false;
  child.stdin = {
    destroyed: false,
    write(chunk) { child.written.push(String(chunk)); return true; },
    end() { child.ended = true; },
  };
  child.kill = () => { child.killed = true; child.emit('exit', null, 'SIGTERM'); };
  return child;
}

function sent(child) {
  return child.written.map(line => JSON.parse(line.trim()));
}

function setup(overrides = {}) {
  const clock = fakeClock();
  const child = fakeChild();
  const calls = [];
  const events = { ready: [], stroke: [], erase: [], failure: [], log: [] };
  const spawn = (helper, args, options) => {
    calls.push({ helper, args, options });
    if (overrides.spawnChild) return overrides.spawnChild;
    return child;
  };
  const ink = createNativeInk({
    helper: 'C:\\app\\native-ink\\bin\\NativeInk.exe',
    bounds: { x: 10, y: 20, width: 800, height: 600 },
    channel: CHANNEL,
    page: 2,
    spawn,
    clock,
    readyTimeout: 1000,
    heartbeatTimeout: 2000,
    killTimeout: 500,
    onReady: event => events.ready.push(event),
    onStroke: event => events.stroke.push(event),
    onErase: event => events.erase.push(event),
    onFailure: event => events.failure.push(event),
    onLog: event => events.log.push(event),
    ...overrides.options,
  });
  return { ink, clock, child, calls, events };
}

const ready = child => child.stdout.emit('data', '{"type":"ready"}\n');

test('launch passes slide bounds, page and the private channel', () => {
  const { ink, calls } = setup();
  ink.start();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.windowsHide, true);
  assert.deepEqual(calls[0].args, [
    '--channel', CHANNEL,
    '--x', '10', '--y', '20', '--width', '800', '--height', '600',
    '--page', '2',
  ]);
  assert.equal(ink.snapshot().channel, CHANNEL);
});

test('an omitted channel is a unique private named pipe per run', () => {
  const one = createNativeInk({ helper: 'x.exe', bounds: { x: 0, y: 0, width: 1, height: 1 }, spawn: () => fakeChild(), clock: fakeClock() });
  const two = createNativeInk({ helper: 'x.exe', bounds: { x: 0, y: 0, width: 1, height: 1 }, spawn: () => fakeChild(), clock: fakeClock() });
  assert.match(one.channel, /^\\\\\.\\pipe\\fiveg-ink-[0-9a-f-]{36}$/);
  assert.notEqual(one.channel, two.channel);
});

test('the helper must report ready before it is used', () => {
  const { ink, clock, events } = setup();
  ink.start();
  clock.advance(999);
  assert.equal(events.failure.length, 0);
  clock.advance(1);
  assert.equal(events.failure.length, 1);
  assert.equal(events.failure[0].reason, 'ready-timeout');
  assert.equal(events.ready.length, 0);
  assert.equal(ink.snapshot().ready, false);
});

test('ready flushes queued state and starts the heartbeat', () => {
  const { ink, clock, child, events } = setup();
  ink.start();
  ink.setActive(true);
  ink.setPage(3);
  ink.setConfig({ color: '#112233', width: 7, erasing: false });
  assert.equal(child.written.length, 0, 'nothing is written before ready');
  ready(child);
  assert.equal(events.ready.length, 1);
  assert.equal(events.ready[0].channel, CHANNEL);
  assert.deepEqual(sent(child), [
    { type: 'page', page: 3 },
    { type: 'config', color: '#112233', width: 7, erasing: false },
    { type: 'active', active: true },
    { type: 'active', active: true },
    { type: 'page', page: 3 },
    { type: 'config', color: '#112233', width: 7, erasing: false },
  ]);
  clock.advance(1999);
  assert.equal(events.failure.length, 0);
  clock.advance(1);
  assert.equal(events.failure[0].reason, 'native-heartbeat');
});

test('heartbeats keep the helper alive', () => {
  const { ink, clock, child, events } = setup();
  ink.start();
  ready(child);
  clock.advance(1500);
  child.stdout.emit('data', '{"type":"heartbeat"}\n');
  clock.advance(1999);
  assert.equal(events.failure.length, 0);
  clock.advance(1);
  assert.equal(events.failure[0].reason, 'native-heartbeat');
});

test('active, page, config, render, clear and undo serialize after ready', () => {
  const { ink, child } = setup();
  ink.start();
  ready(child);
  child.written = [];
  ink.setActive(false);
  ink.setPage(4);
  ink.setConfig({ color: '#123456', width: 8, erasing: true });
  ink.render(4, [{ id: 7, color: '#abcdef', width: 2, points: [{ x: 0.1, y: 0.2 }] }]);
  ink.clear(4);
  ink.undo();
  assert.deepEqual(sent(child), [
    { type: 'active', active: false },
    { type: 'page', page: 4 },
    { type: 'config', color: '#123456', width: 8, erasing: true },
    { type: 'render', page: 4, strokes: [{ id: -1, color: '#abcdef', width: 2, points: [{ x: 0.1, y: 0.2 }] }] },
    { type: 'clear', page: 4 },
    { type: 'undo' },
  ]);
});

test('incoming strokes and erases normalize at the process boundary', () => {
  const { ink, child, events } = setup();
  ink.start();
  ready(child);
  child.stdout.emit('data', JSON.stringify({
    type: 'stroke', page: 2, id: 9, color: '#00ff00', width: 3,
    size: { width: 1000, height: 500 },
    points: [{ x: 500, y: 250 }, { x: 1000, y: 500 }],
  }) + '\n');
  assert.deepEqual(events.stroke, [{
    type: 'stroke', page: 2, id: 9, color: '#00ff00', width: 3,
    points: [{ x: 0.5, y: 0.5 }, { x: 1, y: 1 }],
  }]);
  child.stdout.emit('data', '{"type":"erase","page":2,"ids":[9,9,4]}\n');
  assert.deepEqual(events.erase, [{ type: 'erase', page: 2, ids: [9, 4] }]);
});

test('exit, spawn error and helper error all count as native failures', () => {
  const exiting = setup();
  exiting.ink.start();
  ready(exiting.child);
  exiting.child.emit('exit', 1);
  assert.equal(exiting.events.failure[0].reason, 'native-exit');

  const crashing = setup({ options: {} });
  crashing.ink.start();
  crashing.child.emit('error', new Error('spawn failed'));
  assert.equal(crashing.events.failure[0].reason, 'native-spawn');

  const reporting = setup();
  reporting.ink.start();
  ready(reporting.child);
  reporting.child.stdout.emit('data', '{"type":"error","message":"boom"}\n');
  assert.equal(reporting.events.failure[0].reason, 'native-error');
});

test('a synchronous spawn throw becomes a native-spawn failure', () => {
  const clock = fakeClock();
  const failures = [];
  const ink = createNativeInk({
    helper: 'missing.exe',
    bounds: { x: 0, y: 0, width: 100, height: 100 },
    spawn: () => { throw new Error('ENOENT'); },
    clock,
    onFailure: event => failures.push(event),
  });
  ink.start();
  assert.equal(failures.length, 1);
  assert.equal(failures[0].reason, 'native-spawn');
  assert.equal(ink.snapshot().failed, true);
});

test('closing sends quit, ends the channel and kills after a grace period', () => {
  const { ink, clock, child, events } = setup();
  ink.start();
  ready(child);
  child.written = [];
  ink.close();
  assert.deepEqual(sent(child), [{ type: 'quit' }]);
  assert.equal(child.ended, true);
  assert.equal(child.killed, false);
  clock.advance(499);
  assert.equal(child.killed, false);
  clock.advance(1);
  assert.equal(child.killed, true);
  assert.equal(events.failure.length, 0, 'teardown is not a failure');
  assert.equal(ink.snapshot().stopping, true);
});

test('invalid bounds or helper are rejected up front', () => {
  assert.throws(() => createNativeInk({ bounds: { x: 0, y: 0, width: 1, height: 1 } }), /缺少原生批注程序/);
  assert.throws(() => createNativeInk({ helper: 'a.exe', bounds: { x: 0, y: 0, width: 0, height: 1 } }), /区域无效/);
  assert.throws(() => createNativeInk({ helper: 'a.exe', bounds: { x: 0, y: 0, width: 1 } }), /区域无效/);
});
