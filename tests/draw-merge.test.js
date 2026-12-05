'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeDrawData, equal } = require('../web/draw-merge');

const point = (x, y) => ({ c: '#ff0000', h: 1235, s: 5, w: 2195, x, y, t_1: 1, t_2: 1, t_3: 1, t_4: 1 });
const stroke = (x, y) => [point(x, y)];
const base = { page_1: [stroke(10, 10), stroke(20, 20)] };
const added = stroke(30, 30);
const removed = stroke(10, 10);

test('draw merge applies local additions without dropping other-client additions', () => {
  const next = { page_1: [stroke(20, 20), added] };
  const current = { page_1: [stroke(20, 20), stroke(40, 40)] };
  const merged = mergeDrawData(base, next, current);
  assert.ok(merged.page_1.some(item => equal(item, added)));
  assert.ok(merged.page_1.some(item => equal(item, stroke(40, 40))));
  assert.ok(merged.page_1.some(item => equal(item, stroke(20, 20))));
  assert.ok(!merged.page_1.some(item => equal(item, removed)));
});

test('draw merge applies a local page clear while keeping remote additions', () => {
  const next = { page_1: [] };
  const current = { page_1: [stroke(20, 20), stroke(50, 50)] };
  const merged = mergeDrawData(base, next, current);
  assert.deepEqual(merged.page_1, [stroke(50, 50)]);
});

test('draw merge is idempotent after a successful save', () => {
  const next = { page_1: [stroke(20, 20), added] };
  const current = next;
  const merged = mergeDrawData(base, next, current);
  assert.deepEqual(merged.page_1, next.page_1);
});

test('draw merge does not duplicate a retried local stroke', () => {
  const next = { page_1: [stroke(20, 20), added] };
  const current = { page_1: [stroke(20, 20), added] };
  const merged = mergeDrawData(base, next, current);
  assert.equal(merged.page_1.length, 2);
});