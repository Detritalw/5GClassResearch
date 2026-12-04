'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { modules } = require('../web/modules');

const QUESTION = { q_id: 1, q_no: 1, ask_list: [{ ask_id: 11 }] };
const ASK = { ask_id: 11, ask_score: 5 };
const STUDENT = { stu_id: 101, stu_name: '李同学', task_detail_id: 87, result: 3, score: 4, answer_new: [] };

function fixture() {
  const calls = [];
  const features = {
    async loadObjectResultClasses(input) { calls.push(['classes', input]); return [{ id: 20, class_name: '一班' }]; },
    async loadExamCorrectionClasses(input) { calls.push(['exam-classes', input]); return [{ id: 20, class_name: '一班' }]; },
    async loadObjectResults(input) { calls.push(['results', input]); return { average_score: 80, stu_list: [STUDENT] }; },
    async loadObjectQuestions(input) { calls.push(['questions', input]); return { q_list: [QUESTION] }; },
    async loadTaskCorrection(input) { calls.push(['task-correction', input]); return { q_list: [QUESTION] }; },
    async loadExamCorrection(input) { calls.push(['exam-correction', input]); return { q_list: [QUESTION] }; },
    async loadCorrectionQuestion(input) { calls.push(['answers', input]); return { ask_list: [{ ...ASK, stu_list: [STUDENT] }] }; },
    async submitCorrection(input) { calls.push(['submit', input]); return { ok: true }; },
  };
  return { account: { features }, features, calls };
}

test('result and correction modules bind server identifiers and preserve request shape', async () => {
  const f = fixture();
  assert.deepEqual(await modules['object-result-classes'].run(f.account, { id: 42, objectType: 1 }), [{ id: 20, class_name: '一班' }]);
  assert.deepEqual(await modules['exam-correction-classes'].run(f.account, { id: 42 }), [{ id: 20, class_name: '一班' }]);
  const result = await modules['object-results'].run(f.account, { id: 42, objectType: 1, classId: 20 });
  assert.equal(result.stu_list[0].task_detail_id, 87);
  assert.equal(result.questions.q_list[0].q_id, 1);
  const correction = await modules['task-correction'].run(f.account, { id: 42, classId: 20, receiveType: 1 });
  assert.equal(correction.q_list[0].q_id, 1);
  const examCorrection = await modules['exam-correction'].run(f.account, { id: 42, classId: 20 });
  assert.equal(examCorrection.q_list[0].q_id, 1);
  const answers = await modules['correction-question'].run(f.account, { kind: 'task', id: 42, classId: 20, question: QUESTION, ask: ASK, answerType: 1 });
  assert.equal(answers.ask_list[0].stu_list[0].task_detail_id, 87);
  assert.deepEqual(f.calls.find(call => call[0] === 'results')[1], { objectId: 42, objectType: 1, classId: 20 });
  assert.deepEqual(f.calls.find(call => call[0] === 'answers')[1], {
    kind: 'task', taskId: 42, examId: 0, question: QUESTION, ask: ASK, classId: 20, receiveType: 1, type: 1,
  });
});

test('exam correction rejects a class outside the server returned exam scope', async () => {
  const f = fixture();
  await assert.rejects(modules['exam-correction'].run(f.account, { id: 42, classId: 21 }), /不在当前考试范围/);
  f.calls.length = 0;
  await assert.rejects(modules['correction-question'].run(f.account, { kind: 'exam', id: 42, classId: 20, ask: ASK }), /题目、小问或班级/);
  assert.equal(f.calls.some(call => call[0] === 'exam-correction' || call[0] === 'answers'), false);
});

test('correction submission uses FeatureStore identifiers and refuses missing detail ids', async () => {
  const f = fixture();
  const input = { kind: 'task', id: 42, classId: 20, question: QUESTION, ask: ASK, student: STUDENT, result: 3, score: 4, remark: '需要重看' };
  await modules['correction-submit'].run(f.account, input);
  assert.deepEqual(f.calls.find(call => call[0] === 'submit')[1], {
    kind: 'task', taskId: 42, examId: 0, question: QUESTION, ask: ASK, student: STUDENT, result: 3, score: 4, remark: '需要重看', imageUrl: '',
  });
  f.calls.length = 0;
  await assert.rejects(modules['correction-submit'].run(f.account, { ...input, student: { ...STUDENT, task_detail_id: 0 } }), /批改记录 ID/);
  assert.equal(f.calls.some(call => call[0] === 'submit'), false);
  await assert.rejects(modules['correction-submit'].run(f.account, { ...input, kind: 'other' }), /未知批改对象类型/);
});
