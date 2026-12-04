'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { modules } = require('../web/modules');

function fixture() {
  const calls = [];
  let fail = null;
  const features = {
    async loadCurrentCatalog() {
      calls.push(['catalog']);
      return { catalog_id: 7, catalog_name: '第一章', book_id: 3, subject_id: 3 };
    },
    async loadBooks() {
      calls.push(['books']);
      return [{ id: 3, name: '数学教材' }, { id: 4, name: '练习册' }];
    },
    async loadHandoutSendTargets(subjectId) {
      calls.push(['targets', subjectId]);
      return [{ id: 20, name: '一班', gradeName: '七年级', groups: [{ id: 5, name: '第一组', cls_id: 20 }], students: [{ id: 21, name: '陈同学', cls_id: 20 }] }];
    },
    async loadBookCatalog(bookId) {
      calls.push(['chapters', bookId]);
      return [{ id: 7, name: '第一章' }];
    },
    async loadQuestionAskLists(ids) {
      calls.push(['asks', ids]);
      return [{ id: ids[0], ask_list: [{ id: 31 }, { id: 32 }] }];
    },
    async saveTask(input) {
      calls.push(['task-save', input]);
      if (fail) throw fail;
      return { tea_task_id: 500001 };
    },
    async saveExam(input) {
      calls.push(['exam-save', input]);
      if (fail) throw fail;
      return {};
    },
  };
  return { account: { features }, calls, setFailure(value) { fail = value; } };
}

const task = {
  name: ' 单元练习 ',
  catalogId: 7,
  oldCatalogId: 7,
  teaRsId: 432510,
  startTime: '2026-12-04 08:00',
  endTime: '2026-12-04 20:00',
  shareType: 2,
  receiveType: 2,
  selectClassList: [{ id: 20, name: '一班', secret: 'not sent' }],
  clsIds: [20],
  groupList: [{ id: 5, cls_id: 20, type: 1, name: 'not sent' }],
  stuList: [],
  answerOpenType: 3,
  answerOpenTime: 30,
  scoreShowType: 2,
  standardSet: 1,
  standardValue: 80,
  standardReward: 5,
  correctType: 3,
  demand: '独立完成',
  scoreSet: 1,
  taskType: 1,
  resources: [{
    resource_id: 3301004,
    resource_type: 1,
    name: '选择题',
    ask_list: [{ ask_id: 31, score: 5, fill_score: [1, 2], score_status: true }],
  }],
};

test('task editor options use the current catalog and subject-scoped recipients', async () => {
  const f = fixture();
  const result = await modules['task-editor-options'].run(f.account, {});
  assert.deepEqual(result.catalog, { catalog_id: 7, catalog_name: '第一章', book_id: 3, subject_id: 3 });
  assert.equal(f.calls.filter(call => call[0] === 'catalog').length, 1);
  assert.deepEqual(f.calls.filter(call => call[0] !== 'catalog'), [['books'], ['targets', 3], ['chapters', 3]]);
  assert.equal(result.targets[0].gradeName, '七年级');
});

test('task question-ask lookup passes only validated positive ids', async () => {
  const f = fixture();
  await modules['task-editor-question-asks'].run(f.account, { ids: [3301004, -1, 0, 3301005] });
  assert.deepEqual(f.calls.find(call => call[0] === 'asks')[1], [3301004, 3301005]);
});

test('task editor save uses the captured payload projection and keeps edit identity', async () => {
  const f = fixture();
  await modules['task-editor-save'].run(f.account, task);
  const saved = f.calls.find(call => call[0] === 'task-save')[1];
  assert.equal(saved.teaRsId, 432510);
  assert.equal(saved.name, '单元练习');
  assert.equal(saved.catalogId, 7);
  assert.equal(saved.answerOpenTime, 30);
  assert.deepEqual(saved.selectClassList, [{ id: 20, name: '一班', secret: 'not sent' }]);
  assert.deepEqual(saved.groupList, [{ id: 5, cls_id: 20, type: 1 }]);
  assert.deepEqual(saved.resources, [{
    resource_id: 3301004,
    resource_type: 1,
    name: '选择题',
    ask_list: [{ ask_id: 31, score: 5, fill_score: [1, 2], score_status: true }],
  }]);
});

test('exam editor save projects groups, ask scores and edit identity', async () => {
  const f = fixture();
  await modules['exam-editor-save'].run(f.account, {
    name: '周测',
    teaExamId: 9001,
    examDate: '2026-12-04',
    startTime: '09:00',
    duration: 90,
    catalogIds: [7, 0],
    receiveClass: [20],
    shareType: 1,
    correctType: 1,
    answerOpenType: 4,
    answerOpenTime: -1,
    scoreShowType: 1,
    standardSet: 1,
    standardValue: 80,
    standardReward: 3,
    groups: [{
      name: '选择题',
      question_list: [{
        id: 3301004,
        name: '选择题',
        ask_list: [{ ask_id: 31, score: 2, fill_score: [], score_status: false }, { ask_id: 32, score: 3 }],
      }],
    }],
  });
  const saved = f.calls.find(call => call[0] === 'exam-save')[1];
  assert.equal(saved.teaExamId, 9001);
  assert.deepEqual(saved.catalogIds, [7]);
  assert.deepEqual(saved.receiveClass, [20]);
  assert.equal(saved.answerOpenTime, -1);
  assert.equal(saved.duration, 90);
  assert.deepEqual(saved.groups[0].question_list.map(ask => [ask.id, ask.ask_list.length]), [[3301004, 2]]);
  assert.deepEqual(saved.groups[0].question_list[0].ask_list.map(ask => [ask.ask_id, ask.score]), [[31, 2], [32, 3]]);
});

test('task and exam writes preserve uncertain errors for the server lock', async () => {
  const taskFailure = fixture();
  const taskError = new Error('unknown');
  taskError.uncertain = true;
  taskFailure.setFailure(taskError);
  await assert.rejects(modules['task-editor-save'].run(taskFailure.account, task), error => error.uncertain === true);

  const examFailure = fixture();
  const examError = new Error('unknown');
  examError.uncertain = true;
  examFailure.setFailure(examError);
  await assert.rejects(modules['exam-editor-save'].run(examFailure.account, {
    name: '周测', teaExamId: 9001, examDate: '2026-12-04', startTime: '09:00', duration: 60,
    catalogIds: [7], receiveClass: [20], groups: [{ name: '选择题', question_list: [{ id: 1, ask_list: [{ ask_id: 2, score: 1 }] }] }],
  }), error => error.uncertain === true);
});
