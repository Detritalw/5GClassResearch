'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { transformSync } = require('esbuild');

function loadTs(file) {
  const code = transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs', target: 'es2022' }).code;
  const module = { exports: {} };
  new Function('module', 'exports', 'require', code)(module, module.exports, require);
  return module.exports;
}

const ink = loadTs(path.join(__dirname, '../web/ink-model.ts'));
const stroke = (id, points) => ({ id, color: '#e23b3b', width: 5, points });

test('pointer coordinates are normalized and clamped to the slide', () => {
  assert.deepEqual(ink.normalizePoint(50, 25, { left: 0, top: 0, width: 100, height: 50 }), { x: 0.5, y: 0.5 });
  assert.deepEqual(ink.normalizePoint(-10, 100, { left: 0, top: 0, width: 100, height: 50 }), { x: 0, y: 1 });
  assert.deepEqual(ink.normalizePoint(10, 10, { left: 0, top: 0, width: 0, height: 0 }), { x: 0, y: 0 });
});

test('stroke points append only after the minimum distance', () => {
  const base = [stroke(1, [{ x: 0.1, y: 0.1 }])];
  assert.equal(ink.appendPoint(base, 1, { x: 0.1, y: 0.1 })[0].points.length, 1);
  assert.equal(ink.appendPoint(base, 1, { x: 0.2, y: 0.2 })[0].points.length, 2);
  assert.equal(ink.appendPoint(base, 2, { x: 0.2, y: 0.2 })[0].points.length, 1);
});

test('eraser removes only strokes near the pointer', () => {
  const strokes = [
    stroke(1, [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }]),
    stroke(2, [{ x: 0.8, y: 0.8 }]),
  ];
  assert.deepEqual(ink.eraseStrokes(strokes, { x: 0.19, y: 0.19 }).map(item => item.id), [2]);
  assert.deepEqual(ink.eraseStrokes(strokes, { x: 0.5, y: 0.5 }).map(item => item.id), [1, 2]);
});

test('shortcut handling leaves editing targets and composition alone', () => {
  const input = { closest: selector => selector.includes('input') ? {} : null };
  const slide = { closest: () => null };
  assert.equal(ink.isEditingTarget(input, false), true);
  assert.equal(ink.isEditingTarget(slide, true), true);
  assert.equal(ink.isEditingTarget(slide, false), false);
});

test('eraser hits the midpoint of long segments in canvas pixel coordinates', () => {
  const strokes = [stroke(1, [{ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5 }]), stroke(2, [{ x: 0.2, y: 0.9 }])];
  assert.deepEqual(ink.eraseStrokes(strokes, { x: 0.5, y: 0.51 }, 12, { width: 1600, height: 900 }).map(item => item.id), [2]);
  assert.deepEqual(ink.eraseStrokes(strokes, { x: 0.5, y: 0.54 }, 12, { width: 1600, height: 900 }).map(item => item.id), [1, 2]);
});

test('undo and clear stay per page', () => {
  const pages = { 1: [stroke(1, [{ x: 0.1, y: 0.1 }]), stroke(2, [{ x: 0.2, y: 0.2 }])], 2: [stroke(3, [{ x: 0.3, y: 0.3 }])] };
  const undone = ink.setPageStrokes(pages, 1, ink.undoLast(ink.pageStrokes(pages, 1)));
  assert.deepEqual(undone[1].map(item => item.id), [1]);
  assert.deepEqual(undone[2].map(item => item.id), [3]);
  const cleared = ink.clearPage(pages, 1);
  assert.deepEqual(cleared[1], []);
  assert.deepEqual(cleared[2].map(item => item.id), [3]);
  assert.equal(ink.strokeCount(pages), 3);
});