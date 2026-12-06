'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const { buildSync } = require('esbuild');
const { classroom } = require('../web/classroom');
const { ApiError } = require('../api');

const code = buildSync({ entryPoints: [path.join(__dirname, '../web/ink-sync-controller.ts')], bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0].text;
const loaded = { exports: {} };
new Function('module', 'exports', 'require', code)(loaded, loaded.exports, createRequire(__filename));
const { InkSyncController, inkDraftKey } = loaded.exports;
const point = (id, x, y) => ({ id, color: '#ff0000', width: 5, points: [{ x, y }] });

function fixture() {
  const calls = [], drafts = new Map(), data = new Map([[900, {}], [901, {}]]);
  const features = {
    classroomWorkspace: {}, classroomInfo: { lesson_id: 100, class_name: '一班', date: '2026-12-05' },
    classroomDate: '2026-12-05', classroomClosed: false, classroomContext: { classId: 20 },
    onlineStudents: [], classroomHandouts: [], classroomTasks: [], classroomExams: [], classroomPermissions: [],
    classroomLive: { active: null, aiActive: false, analysis: null },
    async readClassroomDraw(context) { calls.push(['upstream-read', context]); return { draw_data: structuredClone(data.get(context.materialId)) }; },
    async saveClassroomDraw(context) { calls.push(['upstream-save', context]); data.set(context.materialId, structuredClone(context.drawData)); },
  };
  const account = { features, materials: [{ key: 0, id: 900 }, { key: 2, id: 901 }], handoutPublic: { id: 500 } };
  const storage = { getItem: key => drafts.get(key) ?? null, setItem: (key, value) => drafts.set(key, value), removeItem: key => drafts.delete(key) };
  function controller(key, writable = true) {
    const materialId = key === 0 ? 900 : 901;
    const scope = `teacher/100/500/${materialId}`;
    const state = { pages: {}, statuses: [] };
    const instance = new InkSyncController({ key, scope, objectId: 500, materialId, lessonId: 100, writable, storage,
      request: async (path, body, options) => {
        calls.push(['request', path, structuredClone(body), options]);
        try { return await classroom[path.split('/')[1]].run(account, body); }
        catch (error) {
          if (error instanceof ApiError && !error.status) error.status = [8, 9].includes(Number(error.code)) ? 401 : 422;
          throw error;
        }
      },
      onPages: pages => { state.pages = pages; }, onStatus: status => state.statuses.push(status),
    });
    return { instance, scope, state };
  }
  return { account, calls, controller, data, drafts };
}

test('controller and actual classroom handlers load and save each material separately', async () => {
  const f = fixture();
  for (const [key, materialId, x] of [[0, 900, 0.1], [2, 901, 0.6]]) {
    const c = f.controller(key);
    await c.instance.start();
    assert.deepEqual(c.state.statuses, ['loading', 'synced']);
    c.instance.update({ 1: [point(key + 1, x, 0.2)] });
    assert.equal(c.state.statuses.at(-1), 'pending');
    await c.instance.save();
    assert.equal(c.state.statuses.at(-1), 'synced');
    assert.equal(f.data.get(materialId).page_1[0][0].x, x * 2195);
    assert.equal(f.data.get(materialId).page_1[0][0].y, 0.2 * 1235);
    assert.equal(f.drafts.has(inkDraftKey(c.scope, key)), false);
    const read = f.calls.find(call => call[0] === 'request' && call[1] === 'classroom/draw-state' && call[2].key === key);
    const save = f.calls.find(call => call[0] === 'request' && call[1] === 'classroom/draw-save' && call[2].key === key);
    assert.deepEqual(read[2], { key, objectId: 500, materialId, lessonId: 100 });
    assert.equal(save[3].confirmed, true);
    c.instance.close();
  }
  assert.equal(f.calls.filter(call => call[0] === 'upstream-save').length, 2);
  const reopened = f.controller(0); await reopened.instance.start();
  assert.equal(reopened.state.pages[1][0].points[0].x, 0.1);
  reopened.instance.close();
});

test('closed classroom rejects actual save and leaves a recoverable draft', async () => {
  const f = fixture(); const c = f.controller(0);
  await c.instance.start(); c.instance.update({ 1: [point(1, 0.2, 0.3)] });
  f.account.features.classroomClosed = true;
  await c.instance.save();
  assert.equal(c.state.statuses.at(-1), 'error');
  assert.ok(f.drafts.get(inkDraftKey(c.scope, 0)));
  assert.equal(f.calls.filter(call => call[0] === 'upstream-save').length, 0);
  c.instance.close();
});

test('switching the handout prevents the old controller writing to the new material', async () => {
  const f = fixture(); const c = f.controller(0);
  await c.instance.start(); c.instance.update({ 1: [point(1, 0.4, 0.5)] });
  f.account.handoutPublic = { id: 501 };
  await c.instance.save();
  assert.equal(c.state.statuses.at(-1), 'error');
  assert.ok(f.drafts.get(inkDraftKey(c.scope, 0)));
  assert.equal(f.calls.filter(call => call[0] === 'upstream-save').length, 0);
  c.instance.close();
});
