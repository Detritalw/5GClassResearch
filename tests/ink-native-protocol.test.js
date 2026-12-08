'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_COLOR, MAX_POINTS,
  normalizePoint, normalizeStroke, normalizeErase, parseMessage, createLineDecoder,
  activeCommand, pageCommand, configCommand, renderCommand, undoCommand, clearCommand, quitCommand,
} = require('../desktop/ink-native-protocol');

const json = line => JSON.parse(line.trim());

test('stroke points normalize from pixels to 0..1 and clamp', () => {
  assert.deepEqual(normalizePoint({ x: 960, y: 540 }, { width: 1920, height: 1080 }), { x: 0.5, y: 0.5 });
  assert.deepEqual(normalizePoint({ x: -10, y: 5000 }, { width: 1920, height: 1080 }), { x: 0, y: 1 });
  assert.deepEqual(normalizePoint({ x: 0.25, y: 0.75 }), { x: 0.25, y: 0.75 });
  assert.equal(normalizePoint({ x: 'a', y: 1 }), null);
  assert.equal(normalizePoint(null), null);
});

test('incoming strokes are validated, normalized and page-scoped', () => {
  const stroke = normalizeStroke({
    type: 'stroke',
    page: 3,
    id: 12,
    color: '#00ff00',
    width: 4,
    size: { width: 1000, height: 500 },
    points: [{ x: 500, y: 250 }, { x: 1000, y: 500 }],
  });
  assert.deepEqual(stroke, {
    page: 3,
    id: 12,
    color: '#00ff00',
    width: 4,
    points: [{ x: 0.5, y: 0.5 }, { x: 1, y: 1 }],
  });
  assert.equal(normalizeStroke({ page: 0, points: [{ x: 1, y: 1 }] }), null);
  assert.equal(normalizeStroke({ page: 1, points: [] }), null);
  assert.equal(normalizeStroke({ page: 1, points: [{ x: 'no', y: 0 }] }), null);
  const defaults = normalizeStroke({ page: 1, points: [{ x: 1, y: 1 }] });
  assert.equal(defaults.color, DEFAULT_COLOR);
  assert.equal(defaults.width, 5);
  const clamped = normalizeStroke({ page: 1, color: 'red', width: 99, points: [{ x: 1, y: 1 }] });
  assert.equal(clamped.color, DEFAULT_COLOR);
  assert.equal(clamped.width, 20);
  const many = normalizeStroke({ page: 1, points: Array.from({ length: MAX_POINTS + 50 }, () => ({ x: 0.5, y: 0.5 })) });
  assert.equal(many.points.length, MAX_POINTS);
});

test('erase messages deduplicate stroke ids and keep negative page positions', () => {
  assert.deepEqual(normalizeErase({ page: 2, ids: [3, 3, 5, 0, -1, '7'] }), { page: 2, ids: [3, 5, -1, 7] });
  assert.equal(normalizeErase({ page: 2, ids: [] }), null);
  assert.equal(normalizeErase({ page: 0, ids: [1] }), null);
});

test('commands serialize the documented JSON-lines shape', () => {
  assert.deepEqual(json(activeCommand(true)), { type: 'active', active: true });
  assert.deepEqual(json(activeCommand('yes')), { type: 'active', active: false });
  assert.deepEqual(json(pageCommand(4)), { type: 'page', page: 4 });
  assert.deepEqual(json(configCommand({ color: '#123456', width: 9, erasing: true })), {
    type: 'config', color: '#123456', width: 9, erasing: true,
  });
  assert.deepEqual(json(configCommand({})), { type: 'config' });
  assert.deepEqual(json(undoCommand()), { type: 'undo' });
  assert.deepEqual(json(clearCommand(2)), { type: 'clear', page: 2 });
  assert.deepEqual(json(quitCommand()), { type: 'quit' });
  assert.throws(() => pageCommand(0), /页码无效/);
  assert.throws(() => clearCommand('x'), /页码无效/);
  const render = json(renderCommand(2, [
    { id: 7, color: '#abcdef', width: 2, points: [{ x: 0.1, y: 0.2 }] },
    { id: -1, color: '#123456', width: 3, points: [{ x: 0.2, y: 0.3 }] },
    { id: 8, points: [] },
  ]));
  assert.deepEqual(render, {
    type: 'render',
    page: 2,
    strokes: [
      { id: -1, color: '#abcdef', width: 2, points: [{ x: 0.1, y: 0.2 }] },
      { id: -2, color: '#123456', width: 3, points: [{ x: 0.2, y: 0.3 }] },
    ],
  });
});

test('parseMessage accepts helper events and rejects malformed lines', () => {
  assert.deepEqual(parseMessage('{"type":"ready"}'), { type: 'ready' });
  assert.deepEqual(parseMessage('{"type":"heartbeat"}'), { type: 'heartbeat' });
  assert.deepEqual(parseMessage('{"type":"closed"}'), { type: 'closed' });
  assert.deepEqual(parseMessage('{"type":"error","message":"boom"}'), { type: 'error', message: 'boom' });
  assert.equal(parseMessage('not json'), null);
  assert.equal(parseMessage('{"type":"stroke","page":1,"points":[]}'), null);
  assert.deepEqual(parseMessage('{"type":"erase","page":2,"ids":[-1,-2]}'), { type: 'erase', page: 2, ids: [-1, -2] });
  assert.equal(parseMessage('{"type":"other"}'), null);
  assert.equal(parseMessage(''), null);
});

test('line decoder emits complete lines from partial chunks and handles CRLF', () => {
  const seen = [];
  const decoder = createLineDecoder(message => seen.push(message));
  decoder.push('{"type":"ready"}\n{"type":"heart');
  decoder.push('beat"}\r\n');
  assert.deepEqual(seen, [{ type: 'ready' }, { type: 'heartbeat' }]);
  decoder.push('{"type":"closed"}');
  decoder.flush();
  assert.deepEqual(seen, [{ type: 'ready' }, { type: 'heartbeat' }, { type: 'closed' }]);
});

test('line decoder reports malformed and oversized buffers', () => {
  const errors = [];
  const decoder = createLineDecoder(() => {}, error => errors.push(error.message));
  decoder.push('not-json\n');
  assert.equal(errors.length, 1);
  decoder.push('x'.repeat(1024 * 1024 + 10));
  assert.equal(errors.length, 2);
  assert.match(errors[1], /过长/);
});
