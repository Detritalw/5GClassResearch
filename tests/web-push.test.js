'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiError } = require('../api');
const { pushModules, canRemind, graded } = require('../web/push');

const KNOWLEDGE = { knowledge: [
  { id: 11, name: '第一单元', level: 1, type: 0, scoreList: [{ classId: 20, score: 82 }, { classId: 21, score: '' }], gradeScore: 82 },
  { id: 111, name: '国家性质', level: 2, type: 1, scoreList: [{ classId: 20, score: 95 }, { classId: 21, score: '' }], gradeScore: 95 },
  { id: 112, name: '民主制度', level: 2, type: 1, scoreList: [{ classId: 20, score: '' }, { classId: 21, score: '' }], gradeScore: '' },
], classes: [{ id: 20, name: '17班', gradeName: '高二', type: 1, selected: true }, { id: 21, name: '虚拟班', gradeName: '高二', type: 2, selected: false }] };

const ROW = { id: 9001, object_id: 501, obj_name: '第一单元个性练习', push_type: 301, push_time: 1764201600, stu_num: 1, total_num: 2, can_remind: 1, correct_status: 0, push_stu_list: ['高二17班'] };
const TEACHER_ROW = { ...ROW, id: 9002, obj_name: '第二单元作业', push_type: 102, can_remind: null, stu_num: 2, total_num: 2 };

function account(overrides = {}) {
  const calls = [];
  const state = { stage: 2, submitted: null, rows: [ROW, TEACHER_ROW], submit: { push_id: 9001 }, ...overrides };
  const features = {
    pushHistoryMeta: { count: 2, curPage: 1, numPages: 1 },
    async loadStage() { calls.push(['stage']); return state.stage; },
    async loadPushClasses() { return [{ cls_id: 20, class_name: '17班', grade_id: 7, grade_name: '高二', stage_id: 2 }, { cls_id: 30, class_name: '外校班', grade_id: 9, grade_name: '高三', stage_id: 3 }]; },
    async loadCurrentCatalog() { return { id: 501, book_id: 501, book_name: '思想政治必修一' }; },
    async loadBooks() { return [{ id: 501, book_name: '思想政治必修一', subject_name: '政治', grade_name: '高二' }, { id: 0, book_name: '无效' }]; },
    async loadBookKnowledgeScore(input) { calls.push(['knowledge', input]); return state.knowledge || KNOWLEDGE; },
    async submitIntelPush(input) { calls.push(['submit', input]); if (state.submitError) throw state.submitError; state.submitted = input; return state.submit; },
    async loadPushHistory(input) { calls.push(['history', input]); return state.rows; },
    async loadObjectResultClasses(input) { calls.push(['result-classes', input]); return [{ id: 20, name: '17班', grade_name: '高二', object_id: 700 }]; },
    async loadPushRecordResults(input) { calls.push(['results', input]); return { name: '练习', average_score: 86, stu_list: [{ stu_id: 7, stu_name: '林同学', score: 92, q_all_num: 10, wrong_num: 1, half_num: 0, obj_id: 7001 }, { stu_id: 8, stu_name: '周同学', score: 0, q_all_num: 0, obj_id: 0 }] }; },
    async loadPushStudentDetail(input) { calls.push(['student', input]); return { q_list: [{ q_no: 1, q_type_name: '单选题', content: '<p>我国的国体是？</p>', option_list: [{ option: 'A', content: '人民民主专政', is_right: 0 }], ask_list: [{ ask_no: 1, answer: ['B'], rightAnswer: ['A'], parse: '<i>解析</i>', result: 2, correction_status: 2, rate: 40, answer_new: [{ r_type: 2, preview_url: 'https://file.5gzhike.com/a.png?sig=1' }] }] }] }; },
    async loadHandoutResultClasses() { calls.push(['handout-classes']); return [{ id: 20, name: '17班', grade_name: '高二' }]; },
    async loadHandoutResults() { calls.push(['handout-results']); return { stu_list: [{ stu_id: 7, stu_name: '林同学', score: 60, q_all_num: 3, wrong_num: 1 }] }; },
    async loadPushCorrection(perId) { calls.push(['correction', perId]); return { name: '第二单元作业', q_list: [{ q_id: 88, q_no: 1, q_type_name: '简答题', ask_list: [{ ask_id: 881, ask_no: 1, correction_status: 0 }] }] }; },
    async loadPushCorrectionQuestion(input) { calls.push(['question', input]); return { q_no: 1, q_type_name: '简答题', content: '<p>题干</p>', ask_list: [{ ask_id: 881, ask_no: 1, ask_score: 5, right_answer: ['答案'], stu_list: state.students || [
      { stu_id: 7, stu_name: '林同学', correct_status: 0, current_status: 1, result: 0, answer: ['实践'], answer_new: [{ r_type: 2, preview_url: 'https://file.5gzhike.com/a.png' }], test_id: 11, test_detail_id: 12, task_detail_id: 13 },
      { stu_id: 8, stu_name: '周同学', correct_status: 1, current_status: 3, result: 1, answer: ['实践'], answer_new: [] },
    ] }] }; },
    async submitPushCorrection(input) { calls.push(['grade', input]); if (state.gradeError) throw state.gradeError; state.graded = input; if (state.gradeReadback !== false) state.students = [{ stu_id: 7, stu_name: '林同学', correct_status: 1, current_status: 3, result: input.result, answer: ['实践'], answer_new: [] }, { stu_id: 8, stu_name: '周同学', correct_status: 1, current_status: 3, result: 1, answer: ['实践'], answer_new: [] }]; return {}; },
    async remindPush(perId) { calls.push(['remind', perId]); return {}; },
    async deletePush(perId) { calls.push(['delete', perId]); state.rows = state.rows.filter(row => row.id !== perId); return {}; },
  };
  return { a: { key: '10:71', client: { uid: '71' }, features }, calls, state };
}

const last = (calls, name) => calls.filter(call => call[0] === name).at(-1)?.[1];

test('push creation options list stage grades, books and the current textbook', async () => {
  const { a } = account();
  const value = await pushModules().modules['push-options'].run(a, {});
  assert.equal(value.stageId, 2);
  assert.equal(value.currentBookId, 501);
  assert.deepEqual(value.grades, [{ id: 7, name: '高二' }]);
  assert.deepEqual(value.books, [{ id: 501, name: '政治 · 高二 · 思想政治必修一' }]);
});

test('push knowledge matrix sends the grade only for stage three', async () => {
  const { a, calls } = account();
  const push = pushModules();
  await push.modules['push-knowledge'].run(a, { bookId: 501, gradeId: 7 });
  assert.deepEqual(last(calls, 'knowledge'), { bookId: 501, gradeId: 0 });
  const high = account({ stage: 3 });
  await push.modules['push-knowledge'].run(high.a, { bookId: 501, gradeId: 7 });
  assert.deepEqual(last(high.calls, 'knowledge'), { bookId: 501, gradeId: 7 });
  await assert.rejects(push.modules['push-knowledge'].run(a, { bookId: 'x' }), /教材无效/);
});

test('push creation rechecks leaves, classes and scores, then reads the new record back', async () => {
  const { a, calls } = account();
  const push = pushModules();
  await assert.rejects(push.modules['push-create'].run(a, { bookId: 501, knowledgeIds: [11], classIds: [20] }), /知识点已变化/);
  await assert.rejects(push.modules['push-create'].run(a, { bookId: 501, knowledgeIds: [111], classIds: [21] }), /暂无得分率/);
  await assert.rejects(push.modules['push-create'].run(a, { bookId: 501, knowledgeIds: [111], classIds: [99] }), /班级已变化/);
  await assert.rejects(push.modules['push-create'].run(a, { bookId: 501, knowledgeIds: Array.from({ length: 501 }, (_, index) => index + 1), classIds: [20] }), /1～500/);
  assert.equal(calls.some(call => call[0] === 'submit'), false);
  const created = await push.modules['push-create'].run(a, { bookId: 501, gradeId: 7, knowledgeIds: [111], classIds: [20] });
  assert.deepEqual(created, { submitted: true, readback: true, message: '' });
  assert.deepEqual(last(calls, 'submit'), { bookId: 501, kids: [111], clsIds: [20] });
  assert.equal(last(calls, 'history').objectType, 0);
  assert.equal(calls.filter(call => call[0] === 'submit').length, 1);

  const unknown = account({ submit: {} });
  const pending = await push.modules['push-create'].run(unknown.a, { bookId: 501, knowledgeIds: [111], classIds: [20] });
  assert.equal(pending.readback, false);
  assert.match(pending.message, /未取得记录 ID/);
  assert.equal(unknown.calls.filter(call => call[0] === 'submit').length, 1);

  const broken = account();
  broken.state.rows = [];
  const missing = await push.modules['push-create'].run(broken.a, { bookId: 501, knowledgeIds: [111], classIds: [20] });
  assert.equal(missing.readback, false);
  assert.match(missing.message, /尚未回读到该推送/);

  const uncertain = account({ submitError: new ApiError('请求中断，结果未知', undefined, true) });
  await assert.rejects(push.modules['push-create'].run(uncertain.a, { bookId: 501, knowledgeIds: [111], classIds: [20] }), { uncertain: true });
});

test('push history converts the date range to local timestamps and never guesses a source filter', async () => {
  const { a, calls } = account();
  const push = pushModules();
  const value = await push.modules['push-history'].run(a, { startDate: '2026-11-01', endDate: '2026-11-30', page: 1 });
  assert.deepEqual(last(calls, 'history'), { beginTime: Math.floor(new Date('2026-11-01T00:00:00').getTime() / 1000), endTime: Math.floor(new Date('2026-11-30T23:59:59').getTime() / 1000), objectType: 0, curPage: 1, perPage: 5 });
  assert.deepEqual(value.rows[0], { id: 9001, name: '第一单元个性练习', pushType: 301, typeLabel: '智能推送', pushTime: value.rows[0].pushTime, done: 1, total: 2, canRemind: true, correctable: false, students: ['高二17班'] });
  assert.equal(value.rows[1].canRemind, false);
  assert.equal(value.rows[1].correctable, true);
  await assert.rejects(push.modules['push-history'].run(a, { startDate: '2026-12-01', endDate: '2026-11-30', page: 1 }), /起止日期/);
  await assert.rejects(push.modules['push-history'].run(a, { startDate: '2026-11-01', endDate: '2026-11-30', page: 0 }), /页码无效/);
});

test('push completion resolves classes, students and answers from the record instead of the browser', async () => {
  const { a, calls } = account();
  const push = pushModules();
  const scope = { startDate: '2026-11-01', endDate: '2026-11-30' };
  const classes = await push.modules['push-result-classes'].run(a, { ...scope, id: 9001 });
  assert.deepEqual(classes, { kind: 'object', name: '第一单元个性练习', classes: [{ id: 20, objectId: 700, name: '高二17班' }] });
  assert.deepEqual(last(calls, 'result-classes'), { objectId: 9001, objectType: 6 });
  const students = await push.modules['push-result-students'].run(a, { ...scope, id: 9001, classId: 20, objectId: 99999 });
  assert.deepEqual(last(calls, 'results'), { objectId: 700, objectType: 6, classId: 20 });
  assert.deepEqual(students.summary, { total: 2, done: 1 });
  assert.equal(students.students[0].objectId, 7001);
  await assert.rejects(push.modules['push-result-students'].run(a, { ...scope, id: 9001, classId: 99 }), /班级已变化/);
  const detail = await push.modules['push-student'].run(a, { ...scope, id: 9001, classId: 20, studentId: 7, objectId: 99999 });
  assert.deepEqual(last(calls, 'student'), { objectId: 7001, objectType: 6, stuId: 7 });
  assert.equal(detail.questions[0].stem, '我国的国体是？');
  assert.equal(detail.questions[0].asks[0].parse, '解析');
  assert.equal(detail.questions[0].asks[0].images, 1);
  assert.ok(!JSON.stringify(detail).includes('5gzhike.com'));
  await assert.rejects(push.modules['push-student'].run(a, { ...scope, id: 9001, classId: 20, studentId: 99 }), /学生作答已变化/);
  await assert.rejects(push.modules['push-result-classes'].run(a, { ...scope, id: 1234 }), /推送记录已变化/);
});

test('handout pushes use the handout result chain', async () => {
  const { a, calls } = account({ rows: [{ ...ROW, id: 9003, push_type: 702, object_id: 55 }] });
  const push = pushModules();
  const scope = { startDate: '2026-11-01', endDate: '2026-11-30' };
  const classes = await push.modules['push-result-classes'].run(a, { ...scope, id: 9003 });
  assert.deepEqual(classes, { kind: 'handout', name: '第一单元个性练习', classes: [{ id: 20, objectId: 55, name: '高二17班' }] });
  await push.modules['push-result-students'].run(a, { ...scope, id: 9003, classId: 20 });
  assert.equal(calls.some(call => call[0] === 'handout-results'), true);
  assert.equal(calls.some(call => call[0] === 'results'), false);
});

test('push correction only opens for teacher and wrong-question pushes and grades one student at a time', async () => {
  const { a, calls } = account();
  const push = pushModules();
  const scope = { startDate: '2026-11-01', endDate: '2026-11-30' };
  await assert.rejects(push.modules['push-correction'].run(a, { ...scope, id: 9001 }), /不提供批改/);
  const list = await push.modules['push-correction'].run(a, { ...scope, id: 9002 });
  assert.deepEqual(list.questions, [{ qId: 88, no: 1, type: '简答题', asks: [{ askId: 881, no: 1, status: 0 }] }]);
  await assert.rejects(push.modules['push-correction-question'].run(a, { ...scope, id: 9002, qId: 99, askId: 881 }), /不属于当前推送/);
  const question = await push.modules['push-correction-question'].run(a, { ...scope, id: 9002, qId: 88, askId: 881, type: 0 });
  assert.equal(question.askScore, 5);
  assert.deepEqual(question.students.map(student => [student.id, student.aiReview, student.graded, student.images]), [[7, false, false, 1], [8, false, true, 0]]);
  await assert.rejects(push.modules['push-grade'].run(a, { questionToken: question.questionToken, studentId: 8, result: 1 }), /不能重复批改/);
  await assert.rejects(push.modules['push-grade'].run(a, { questionToken: question.questionToken, studentId: 7, result: 4 }), /请先选择批改结论/);
  assert.equal(calls.some(call => call[0] === 'grade'), false);
  const saved = await push.modules['push-grade'].run(a, { questionToken: question.questionToken, studentId: 7, result: 3, score: 3, remark: ' 订正后正确 ' });
  assert.deepEqual(saved, { saved: true, readback: true, message: '' });
  const grade = last(calls, 'grade');
  assert.deepEqual([grade.perId, grade.question.q_id, grade.question.ask_score, grade.ask.ask_id, grade.student.stu_id, grade.student.test_id, grade.student.correct_status, grade.result, grade.score, grade.remark], [9002, 88, 5, 881, 7, 11, 0, 3, 3, '订正后正确']);
  assert.deepEqual(grade.student.answer_new, [{ r_type: 2, preview_url: 'https://file.5gzhike.com/a.png' }]);
  await assert.rejects(push.modules['push-grade'].run(a, { questionToken: question.questionToken, studentId: 7, result: 1 }), /批改上下文已失效/);
  await assert.rejects(push.modules['push-grade'].run(a, { questionToken: 'not-a-token', studentId: 7, result: 1 }), /批改上下文已失效/);
  assert.equal(calls.filter(call => call[0] === 'grade').length, 1);
});

test('push grading reports an unconfirmed readback without submitting again', async () => {
  const { a, calls } = account({ gradeReadback: false });
  const push = pushModules();
  const scope = { startDate: '2026-11-01', endDate: '2026-11-30' };
  const question = await push.modules['push-correction-question'].run(a, { ...scope, id: 9002, qId: 88, askId: 881 });
  const result = await push.modules['push-grade'].run(a, { questionToken: question.questionToken, studentId: 7, result: 1 });
  assert.equal(result.readback, false);
  assert.match(result.message, /回读未确认/);
  assert.equal(calls.filter(call => call[0] === 'grade').length, 1);
  const uncertain = account({ gradeError: new ApiError('请求中断，结果未知', undefined, true) });
  const other = pushModules();
  const pending = await other.modules['push-correction-question'].run(uncertain.a, { ...scope, id: 9002, qId: 88, askId: 881 });
  await assert.rejects(other.modules['push-grade'].run(uncertain.a, { questionToken: pending.questionToken, studentId: 7, result: 1 }), { uncertain: true });
});

test('push remind and delete recheck the record and read the list back', async () => {
  const { a, calls } = account();
  const push = pushModules();
  const scope = { startDate: '2026-11-01', endDate: '2026-11-30' };
  await assert.rejects(push.modules['push-remind'].run(a, { ...scope, id: 9002 }), /不提供催交/);
  assert.deepEqual(await push.modules['push-remind'].run(a, { ...scope, id: 9001 }), { reminded: true, message: '催交提醒已提交，记录已回读；完成情况请刷新后查看' });
  assert.equal(last(calls, 'remind'), 9001);
  const removed = await push.modules['push-delete'].run(a, { ...scope, id: 9001 });
  assert.deepEqual(removed, { deleted: true, readback: true, message: '' });
  await assert.rejects(push.modules['push-delete'].run(a, { ...scope, id: 9001 }), /推送记录已变化/);
  assert.equal(calls.filter(call => call[0] === 'delete').length, 1);
  assert.equal(canRemind({ can_remind: 0, stu_num: 1, total_num: 9 }), false);
  assert.equal(canRemind({ stu_num: 9, total_num: 9 }), false);
  assert.equal(graded({ correct_status: 2, current_status: 2 }), true);
  assert.equal(graded({ correct_status: 2, current_status: 1 }), false);
});
