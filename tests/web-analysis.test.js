'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { modules } = require('../web/modules');

function fixture() {
  const calls = [];
  const features = {
    lessonAnalysisMeta: { count: 21, curPage: 2, perPage: 20, numPages: 2 },
    async loadTeacherId() { calls.push(['teacher-id']); return 74099; },
    async loadLessonAnalyses(input) { calls.push(['list', input]); return [{ lesson_analysis_id: 9001 }]; },
    async loadLessonAnalysisDetail(id) { calls.push(['detail', id]); return { base: { class_id: 39834, subject_id: 20, lesson_id: 1025465 } }; },
    async loadLessonAnalysisToolUse(id) { calls.push(['tools', id]); return { allTimes: 14, tools: [] }; },
    async loadLessonAnalysisRanks(input) { calls.push(['ranks', input]); return [{ id: 7, name: '林同学', score: 6 }]; },
    async loadLessonAnalysisScoreDetail(input) { calls.push(['timeline', input]); return [{ time: '08:10', name: '课堂答题', value: 2 }]; },
  };
  return { account: { features }, calls };
}

test('lesson analysis list derives the teacher id and returns paging metadata', async () => {
  const f = fixture();
  const result = await modules.lessons.run(f.account, { classId: 39834, subjectId: 20, startDate: '2026-11-01', endDate: '2026-11-30', page: 2 });
  assert.deepEqual(result.rows, [{ lesson_analysis_id: 9001 }]);
  assert.equal(result.meta.curPage, 2);
  assert.deepEqual(f.calls, [
    ['teacher-id'],
    ['list', { clsId: 39834, subjectId: 20, teaId: 74099, startDate: '2026-11-01', endDate: '2026-11-30', curPage: 2 }],
  ]);
});

test('lesson analysis detail, tool use, ranks and timeline use selected IDs', async () => {
  const f = fixture();
  assert.equal((await modules['lesson-detail'].run(f.account, { id: 9001 })).base.lesson_id, 1025465);
  assert.equal((await modules['lesson-tool-use'].run(f.account, { id: 9001 })).allTimes, 14);
  assert.equal((await modules['lesson-ranks'].run(f.account, { classId: 39834, subjectId: 20, lessonId: 1025465, type: 1 }))[0].score, 6);
  assert.equal((await modules['lesson-ranks'].run(f.account, { classId: 39834, subjectId: 20, lessonId: 1025465, type: 2 }))[0].name, '林同学');
  assert.equal((await modules['lesson-score-detail'].run(f.account, { lessonId: 1025465, objectId: 7, type: 1 }))[0].value, 2);
  assert.deepEqual(f.calls, [
    ['detail', 9001],
    ['tools', 9001],
    ['ranks', { classId: 39834, subjectId: 20, lessonId: 1025465, type: 1 }],
    ['ranks', { classId: 39834, subjectId: 20, lessonId: 1025465, type: 2 }],
    ['timeline', { lessonId: 1025465, objectId: 7, type: 1 }],
  ]);
});

test('lesson analysis rejects malformed identifiers before calling the feature layer', async () => {
  const f = fixture();
  assert.throws(() => modules['lesson-detail'].run(f.account, { id: 0 }), /有效的学校业务对象/);
  assert.throws(() => modules['lesson-ranks'].run(f.account, { classId: 0, lessonId: 1025465 }), /请选择有效的学校业务对象/);
  assert.throws(() => modules['lesson-score-detail'].run(f.account, { lessonId: 1025465, objectId: 0 }), /请选择有效的学校业务对象/);
  assert.deepEqual(f.calls, []);
});
