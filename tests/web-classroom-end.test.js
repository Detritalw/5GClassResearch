'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { classroom } = require('../web/classroom');

function fake({ active = null, closed = false, date = '2026-12-05' } = {}) {
  const calls = [];
  const features = {
    classroomWorkspace: { info: {} },
    classroomInfo: { lesson_id: 100, class_name: '一班', date: '2026-12-05' },
    classroomDate: date,
    classroomClosed: closed,
    onlineStudents: [],
    classroomHandouts: [],
    classroomTasks: [],
    classroomExams: [],
    classroomPermissions: [],
    classroomLive: { active, aiActive: true, analysis: null },
    async endClassroomTool(objectId, endType) { calls.push(['tool-end', objectId, endType]); },
    async setClassroomCorrection(input) { calls.push(['correction', input]); },
    async endClassroom(lessonId, userId, options) { calls.push(['end', lessonId, userId, options]); },
  };
  return { a: { features }, calls };
}

test('classroom end force ends an active photo interaction before the lesson', async () => {
  const { a, calls } = fake({ active: { kind: 'photo', objectId: 9, endType: 5, correcting: true } });
  const state = await classroom.end.run(a, { force: true });
  assert.equal(state.closed, true);
  assert.equal(state.active, null);
  assert.deepEqual(calls[0], ['correction', { active: false, objectType: 3, objectId: 9, correctType: 2 }]);
  assert.deepEqual(calls[1], ['tool-end', 9, 5]);
  assert.deepEqual(calls[2], ['end', 100, 0, { force: true }]);
});

test('classroom end is not blocked by a date-mismatched lesson', async () => {
  const { a, calls } = fake({ date: '2026-12-04' });
  const state = await classroom.end.run(a, { force: true });
  assert.equal(state.closed, true);
  assert.deepEqual(calls[0], ['end', 100, 0, { force: true }]);
});

test('classroom end is idempotent when the lesson is already closed', async () => {
  const { a, calls } = fake({ closed: true });
  const state = await classroom.end.run(a, { force: true });
  assert.equal(state.closed, true);
  assert.equal(calls.length, 0);
});

test('classroom end still tries to close the lesson when a tool end fails', async () => {
  const { a, calls } = fake({ active: { kind: 'quick', objectId: 9, endType: 6 } });
  a.features.endClassroomTool = async () => { calls.push(['tool-end-failed']); throw new Error('tool end failed'); };
  const state = await classroom.end.run(a, { force: true });
  assert.equal(state.closed, true);
  assert.deepEqual(calls, [['tool-end-failed'], ['end', 100, 0, { force: true }]]);
});