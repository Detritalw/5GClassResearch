'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { classroom } = require('../web/classroom');

const point = (x, y) => ({ c: '#ff0000', h: 1235, s: 5, w: 2195, x, y, t_1: 1, t_2: 1, t_3: 1, t_4: 1 });
const stroke = (x, y) => [point(x, y)];

function fake(current) {
  const calls = [];
  const features = {
    classroomWorkspace: { info: {} },
    classroomInfo: { lesson_id: 100, class_name: '一班', date: '2026-12-05' },
    classroomDate: '2026-12-05',
    classroomClosed: false,
    classroomContext: { classId: 20, subjectId: 3 },
    onlineStudents: [],
    classroomHandouts: [],
    classroomTasks: [],
    classroomExams: [],
    classroomPermissions: [],
    classroomLive: { active: null, aiActive: false, analysis: null, draw: null },
    async readClassroomDraw() { calls.push(['read']); return { draw_data: current }; },
    async loadClassroomDraw() { throw new Error('unexpected'); },
    async saveClassroomDraw(input) { calls.push(['save', input]); },
  };
  return { a: { features, materials: [{ key: 0, id: 900 }], handoutPublic: { id: 500 } }, calls };
}

test('draw-state returns the current school annotation snapshot', async () => {
  const base = { page_1: [stroke(10, 10)] };
  const { a, calls } = fake(base);
  const result = await classroom['draw-state'].run(a, { key: 0 });
  assert.deepEqual(result, { key: 0, draw_data: base });
  assert.deepEqual(calls, [['read']]);
});

test('draw-save merges local and remote strokes before the single school save', async () => {
  const base = { page_1: [stroke(10, 10)] };
  const next = { page_1: [stroke(10, 10), stroke(20, 20)] };
  const current = { page_1: [stroke(10, 10), stroke(30, 30)] };
  const { a, calls } = fake(current);
  const result = await classroom['draw-save'].run(a, { key: 0, base, draw_data: next });
  assert.equal(calls.filter(call => call[0] === 'save').length, 1);
  const saved = calls.find(call => call[0] === 'save')[1];
  assert.equal(saved.classId, 20);
  assert.equal(saved.objectId, 500);
  assert.equal(saved.materialId, 900);
  assert.ok(saved.drawData.page_1.some(item => JSON.stringify(item) === JSON.stringify(stroke(20, 20))));
  assert.ok(saved.drawData.page_1.some(item => JSON.stringify(item) === JSON.stringify(stroke(30, 30))));
  assert.deepEqual(result.draw_data, saved.drawData);
  assert.deepEqual(a.features.classroomLive.draw.draw_data, saved.drawData);
});

test('draw requests reject a stale lesson or material before any upstream operation', async () => {
  const { a, calls } = fake({});
  await assert.rejects(classroom['draw-state'].run(a, { key: 0, objectId: 501, materialId: 900, lessonId: 100 }), /已改变/);
  await assert.rejects(classroom['draw-save'].run(a, { key: 0, objectId: 500, materialId: 901, lessonId: 100, base: {}, draw_data: {} }), /已改变/);
  await assert.rejects(classroom['draw-save'].run(a, { key: 0, objectId: 500, materialId: 900, lessonId: 101, base: {}, draw_data: {} }), /已改变/);
  assert.deepEqual(calls, []);
});

test('draw-save rejects incomplete snapshots before reading or writing', async () => {
  const { a, calls } = fake({ page_1: [] });
  await assert.rejects(classroom['draw-save'].run(a, { key: 0, base: {}, draw_data: null }), /批注保存数据不完整/);
  assert.deepEqual(calls, []);
});