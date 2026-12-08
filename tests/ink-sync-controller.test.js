'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const path = require('node:path');
const { createRequire } = require('node:module');
const root = path.join(__dirname, '..');
const code = buildSync({ entryPoints: [path.join(root, 'web/ink-sync-controller.ts')], bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0].text;
const moduleObject = { exports: {} };
new Function('module', 'exports', 'require', code)(moduleObject, moduleObject.exports, createRequire(__filename));
const { InkSyncController, validMaterialKey, inkDraftKey } = moduleObject.exports;
const { mergeDrawData } = require('../web/draw-merge');
const point = (x, y) => ({ id: x, color: '#ff0000', width: 5, points: [{ x: x / 100, y: y / 100 }] });
const defer = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
function fixture({ key = 0, writable = true, read, save, store = new Map(), scope = 'teacher/lesson/handout/material' } = {}) {
  let pages = {}, status = 'off'; const calls = [];
  const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
  const request = async (path, body, options) => { calls.push({ path, body, options }); return path.endsWith('draw-state') ? (read ? read(body) : { draw_data: {} }) : (save ? save(body) : { draw_data: body.draw_data }); };
  const controller = new InkSyncController({ key, scope, objectId: 500, materialId: 900, lessonId: 100, writable, storage, request, onPages: p => { pages = p; }, onStatus: s => { status = s; } });
  return { controller, calls, store, get pages() { return pages; }, get status() { return status; } };
}
test('key zero and other keys load and save with stable identity', async () => {
  assert.equal(validMaterialKey(0), true); assert.equal(validMaterialKey(null), false); assert.equal(validMaterialKey(-1), false);
  for (const key of [0, 2]) {
    const f = fixture({ key }); await f.controller.start(); f.controller.update({ 1: [point(20, 30)] }); await f.controller.save();
    assert.equal(f.calls[0].body.key, key); assert.equal(f.calls[1].body.key, key); assert.equal(f.calls[1].body.objectId, 500); assert.equal(f.calls[1].body.materialId, 900); assert.equal(f.calls[1].body.lessonId, 100);
    assert.equal(f.calls[1].options.confirmed, true); assert.equal(f.status, 'synced'); f.controller.close();
  }
});
test('loading delay merges local edits with fetched baseline', async () => {
  const d = defer(); const f = fixture({ read: () => d.promise }); const loading = f.controller.start();
  f.controller.update({ 2: [point(20, 30)] }); d.resolve({ draw_data: { page_1: [[{ c: '#ff0000', x: 100, y: 100 }]] } }); await loading;
  assert.equal(f.pages[1].length, 1); assert.equal(f.pages[2].length, 1); assert.equal(f.status, 'pending'); await f.controller.save(); f.controller.close();
});
test('save response preserves additions, undo and clear performed while saving', async () => {
  const d = defer(); let count = 0; const f = fixture({ save: body => ++count === 1 ? d.promise : { draw_data: body.draw_data } });
  await f.controller.start(); f.controller.update({ 1: [point(10, 10), point(20, 20)], 2: [point(30, 30)] }); const pending = f.controller.save();
  f.controller.update({ 1: [point(10, 10), point(40, 40)], 2: [] });
  const first = f.calls[1].body; d.resolve({ draw_data: mergeDrawData(first.base, first.draw_data, { page_1: [] }) }); await pending;
  assert.equal(f.pages[1].length, 2); assert.equal((f.pages[2] || []).length, 0); await f.controller.save();
  assert.equal(f.calls[2].body.draw_data.page_1.length, 2); assert.deepEqual(f.calls[2].body.draw_data.page_2, []); assert.equal(f.status, 'synced'); f.controller.close();
});
test('unknown result remains blocked after reopen; independent scopes stay isolated', async () => {
  const store = new Map(); const f = fixture({ store, save: () => { throw { uncertain: true, status: 502 }; } });
  await f.controller.start(); f.controller.update({ 1: [point(20, 20)] }); await f.controller.save(); assert.equal(f.status, 'uncertain'); f.controller.close();
  const restored = fixture({ store }); await restored.controller.start(); await restored.controller.save(); assert.equal(restored.status, 'uncertain'); assert.equal(restored.calls.length, 1); assert.equal(restored.pages[1].length, 1);
  const other = fixture({ store, scope: 'another/lesson/handout/material' }); await other.controller.start(); assert.equal(Object.keys(other.pages).length, 0); assert.ok(store.has(inkDraftKey('teacher/lesson/handout/material', 0))); restored.controller.close(); other.controller.close();
});
test('failed baseline read keeps annotation local and never overwrites unseen server ink', async () => {
  const f = fixture({ read: () => { throw new Error('offline'); } }); await f.controller.start();
  assert.equal(f.status, 'error'); assert.equal(f.controller.canEdit(), true); assert.equal(f.calls.length, 1);
  f.controller.update({ 1: [point(20, 20)] });
  await f.controller.save();
  assert.equal(f.status, 'error'); assert.equal(f.calls.filter(c => c.path.endsWith('draw-save')).length, 0);
  const draftKey = inkDraftKey('teacher/lesson/handout/material', 0);
  assert.equal(JSON.parse(f.store.get(draftKey)).data.page_1.length, 1); assert.ok(f.store.has(draftKey));
  f.controller.close();
});

test('retry after a failed baseline merges the local draft with recovered server ink', async () => {
  let offline = true;
  const remote = { page_1: [[{ c: '#ff0000', h: 1235, s: 5, w: 2195, x: 100, y: 100, t_1: 1, t_2: 1, t_3: 0, t_4: 0 }]] };
  const f = fixture({ read: () => { if (offline) throw new Error('offline'); return { draw_data: remote }; } });
  await f.controller.start();
  f.controller.update({ 1: [point(20, 20)] });
  await f.controller.save();
  offline = false;
  await f.controller.start();
  assert.equal(f.status, 'pending'); assert.equal(f.controller.canEdit(), true);
  assert.equal(f.pages[1].length, 2);
  await f.controller.save();
  assert.equal(f.calls.filter(c => c.path.endsWith('draw-save')).length, 1);
  assert.equal(f.calls.at(-1).body.base.page_1.length, 1); assert.equal(f.calls.at(-1).body.draw_data.page_1.length, 2);
  f.controller.close();
});

test('known server failure displays error and does not retry until reopened', async () => {
  const f = fixture({ save: () => { throw { status: 422 }; } }); await f.controller.start(); f.controller.update({ 1: [point(10, 10)] });
  await f.controller.save(); f.controller.update({ 1: [point(20, 20)] }); await f.controller.save();
  assert.equal(f.status, 'error'); assert.equal(f.calls.filter(c => c.path.endsWith('draw-save')).length, 1); assert.equal(f.store.size, 1); f.controller.close();
});

test('no write permission retains a durable draft without sending a save', async () => {
  const f = fixture({ writable: false }); await f.controller.start(); f.controller.update({ 1: [point(20, 20)] }); await f.controller.save();
  assert.equal(f.status, 'draft'); assert.equal(f.calls.length, 1); assert.equal(f.store.size, 1); f.controller.close();
});
test('reopening while old save is pending retains newer draft ownership', async () => {
  const d = defer(), store = new Map(); const old = fixture({ store, save: () => d.promise });
  await old.controller.start(); old.controller.update({ 1: [point(10, 10)] }); const pending = old.controller.save(); old.controller.close();
  const reopened = fixture({ store }); await reopened.controller.start(); reopened.controller.update({ 1: [point(20, 20)] });
  d.resolve({ draw_data: old.calls[1].body.draw_data }); await pending;
  assert.equal(reopened.status, 'uncertain'); assert.equal(store.size, 2); assert.equal(JSON.parse(store.get(inkDraftKey('teacher/lesson/handout/material', 0))).data.page_1[0][0].x, 439);
  reopened.controller.close();
});

test('closing during a save preserves new edits in a recoverable local draft', async () => {
  const d = defer(); let count = 0; const f = fixture({ save: body => ++count === 1 ? d.promise : { draw_data: body.draw_data } });
  await f.controller.start(); f.controller.update({ 1: [point(10, 10)] }); const pending = f.controller.save(); f.controller.update({ 1: [point(20, 20)] }); f.controller.close();
  assert.equal(JSON.parse(f.store.get(inkDraftKey('teacher/lesson/handout/material', 0))).uncertain, true); d.resolve({ draw_data: f.calls[1].body.draw_data }); await pending; await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(f.calls.filter(c => c.path.endsWith('draw-save')).length, 1); assert.equal(f.store.size, 1);
  const reopened = fixture({ store: f.store }); await reopened.controller.start(); assert.equal(reopened.pages[1].length, 1); await reopened.controller.save(); assert.equal(reopened.status, 'synced'); reopened.controller.close();
});
