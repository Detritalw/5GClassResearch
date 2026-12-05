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
const model = loadTs(path.join(__dirname, '../web/draw-model.ts'));

const point = (x, y, extra = {}) => ({ c: '#ff0000', h: 1235, s: 5, w: 2195, x, y, t_1: 1, t_2: 1, t_3: 1, t_4: 1, ...extra });
const rawBase = { page_1: [[point(100, 100), { ...point(200, 200), c: '', s: 0, t_1: 0, t_2: 0, t_3: 0, t_4: 0 }]] };

test('server draw data is normalized for the canvas while preserving raw strokes', () => {
  const pages = model.deserializeDraw(rawBase);
  assert.equal(pages[1].length, 1);
  assert.deepEqual(pages[1][0].points, [{ x: 100 / 2195, y: 100 / 1235 }, { x: 200 / 2195, y: 200 / 1235 }]);
  assert.equal(pages[1][0].color, '#ff0000');
  assert.deepEqual(model.serializePages(pages), rawBase);
});

test('local strokes serialize into the 2195x1235 cumulative snapshot schema', () => {
  const pages = { 2: [{ id: 1, color: '#2f6fd0', width: 8, points: [{ x: 0, y: 0 }, { x: 1, y: 0.5 }, { x: 0.5, y: 1 }] }] };
  const raw = model.serializePages(pages);
  assert.deepEqual(Object.keys(raw), ['page_2']);
  const stroke = raw.page_2[0];
  assert.equal(stroke.length, 3);
  assert.deepEqual(stroke[0], { c: '#2f6fd0', h: 1235, s: 5, w: 2195, x: 0, y: 0, t_1: 1, t_2: 1, t_3: 0, t_4: 0 });
  assert.equal(stroke[1].c, '');
  assert.equal(stroke[1].s, 0);
  assert.equal(stroke[1].x, 2195);
  assert.equal(stroke[2].t_3, 0);
  assert.equal(stroke[2].t_4, 1);
});

test('an explicitly cleared page is sent as an empty page snapshot', () => {
  const raw = model.serializePages({ 3: [] });
  assert.deepEqual(raw, { page_3: [] });
});