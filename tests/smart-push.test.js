'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient } = require('../api');
const { FeatureStore } = require('../features');
const { App } = require('../tui');
const { textWidth } = require('../ui');

// 智能推送：网页 SmartPush（/smart_push、/smart_push_record）。
// 证据等级：静态前端证据，无真实抓包样本；请求与判定逻辑取自 bundle module 95aa / 6037 / 53e4。
const CLASSES = [
  { cls_id: 39834, class_name: '17班', grade_id: 7, grade_name: '高二', subject_id: 20, class_type: 1, stage_id: 2, sequence: 2 },
  { cls_id: 39835, class_name: '18班', grade_id: 7, grade_name: '高二', subject_id: 20, class_type: 1, stage_id: 2, sequence: 1 },
  { cls_id: 39836, class_name: '虚拟一班', grade_id: 7, grade_name: '高二', subject_id: 20, class_type: 2, stage_id: 2, sequence: 1 },
];

const BOOKS = [
  { id: 501, book_name: '思想政治必修一', subject_id: 20, grade_id: 7, press_id: 3, volume_id: 1, stage_id: 2, press_name: '人教版', volume_name: '上册' },
  { id: 502, book_name: '思想政治必修二', subject_id: 20, grade_id: 7, press_id: 3, volume_id: 1, stage_id: 2, press_name: '人教版', volume_name: '下册' },
];

const KNOWLEDGE = {
  // 网页表格：知识点 + 每班得分率 + 年级得分率；score_list 末项无 class_id。
  k_list: [
    { id: 11, name: '第一单元', level: 1, type: 0, score_list: [
      { class_id: 39834, score: 82 }, { class_id: 39835, score: 80 }, { class_id: 39836, score: '' }, { score: 81 },
    ] },
    { id: 111, name: '国家性质', level: 2, type: 1, score_list: [
      { class_id: 39834, score: 95 }, { class_id: 39835, score: 91 }, { class_id: 39836, score: '' }, { score: 93 },
    ] },
    { id: 112, name: '民主制度', level: 2, type: 1, score_list: [
      { class_id: 39834, score: '' }, { class_id: 39835, score: 52 }, { class_id: 39836, score: '' }, { score: 52 },
    ] },
  ],
  cls_list: [
    { id: 39834, name: '17班', grade_name: '高二', type: 1 },
    { id: 39835, name: '18班', grade_name: '高二', type: 1 },
    { id: 39836, name: '虚拟一班', grade_name: '高二', type: 2 },
  ],
};

const PUSH_LIST = {
  count: 3, num_pages: 1, cur_page: 1, per_page: 5,
  push_list: [
    {
      id: 9001, object_id: 501, obj_name: '第一单元个性练习', push_type: 301,
      push_time: 1764201600, stu_num: 12, total_num: 20, can_remind: 1, correct_status: 0,
      push_stu_list: ['高二17班', '高二18班'],
    },
    {
      id: 9002, object_id: 4501, obj_name: '第二单元作业', push_type: 102,
      push_time: 1764115200, stu_num: 20, total_num: 20, can_remind: null, correct_status: 1,
      push_stu_list: ['高二17班'],
    },
    {
      id: 9003, object_id: 4601, obj_name: '第三单元讲义', push_type: 702,
      push_time: 1764028800, stu_num: 0, total_num: 20, can_remind: 0, correct_status: 2,
      push_stu_list: ['高二18班'],
    },
  ],
};

const PUSH_RESULT = {
  name: '第一单元个性练习', average_score: 86, average_time: 12,
  stu_list: [
    { stu_id: 7, stu_name: '林同学', status: 2, score: 92, q_all_num: 10, wrong_num: 1, half_num: 0, submit_time: 1764205200, use_time: 11, obj_id: 7001 },
    { stu_id: 8, stu_name: '周同学', status: 1, score: 0, q_all_num: 0, wrong_num: 0, half_num: 0, submit_time: 0, use_time: 0, obj_id: 7002 },
  ],
};

const STUDENT_DETAIL = {
  q_list: [{
    q_no: 1, q_type_name: '单选题', category: 1, ask_list: [{
      ask_no: 1, result: 2, correction_status: 2, rate: 40, display: 1,
      content: '<p>我国的国体是？</p>',
      option_list: [{ option: 'A', content: '人民民主专政', is_right: 0 }, { option: 'B', content: '君主立宪', is_right: 1 }],
      answer: ['B'], rightAnswer: ['A'], parse: '宪法第一条规定。',
    }],
  }],
};

const CORRECTION_LIST = {
  name: '第二单元作业', correct_status: 1,
  q_list: [{
    q_id: 88, q_no: 1, q_type_name: '简答题', correct_info: { complete_num: 1, all_num: 2 }, review_info: { complete_num: 0, all_num: 1 },
    ask_list: [{ ask_id: 881, ask_no: 1, correction_status: 0 }],
  }],
};

const CORRECTION_QUESTION = {
  name: '第二单元作业', subject_id: 20,
  q_no: 1, q_type_name: '简答题', content: '<p>为什么说实践是检验真理的唯一标准？</p>',
  ask_list: [{
    ask_id: 881, ask_no: 1, ask_score: 5, content: '请简要作答。',
    right_answer: ['实践是检验真理的唯一标准。'],
    stu_list: [
      { stu_id: 7, stu_name: '林同学', correct_status: 0, current_status: 1, result: 0, answer: ['实践是检验真理的唯一标准。'], answer_new: [], test_id: 11, test_detail_id: 12, task_detail_id: 13 },
      { stu_id: 8, stu_name: '周同学', correct_status: 2, current_status: 2, result: 1, answer: ['实践。'], answer_new: [], test_id: 21, test_detail_id: 22, task_detail_id: 23 },
    ],
  }],
};

function pushApp(overrides = {}) {
  const calls = [];
  const client = new ApiClient({ uid: '74099', sessionid: 'push-session', uuid: '1795833890', fetchImpl: async (url, options) => {
    const path = url.pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, path, options, body });
    let data;
    switch (path) {
      case '/tea/stage/': data = { stage_id: 2 }; break;
      case '/tea/study/new/class/list/v2/': data = { role: 1, duty: 1, class_list: CLASSES }; break;
      case '/tea/test/teaching/user/current/catalog/':
        data = {
          id: 501, catalog_id: 7, catalog_name: '第一章', book_id: 501, book_name: '思想政治必修一',
          subject_id: 20, grade_id: 7, press_id: 3, volume_id: 1,
        };
        break;
      case '/rs/get_book_knowledge_score/': data = overrides.knowledge || KNOWLEDGE; break;
      case '/rs/intel_push/': data = { push_id: 1 }; break;
      case '/tea/test/v2/push/list/': data = overrides.pushList || PUSH_LIST; break;
      case '/tea/test/teaching/object/class/list/': data = [
        { id: 39834, name: '17班', grade_name: '高二', class_type: 1, object_id: 9001 },
      ]; break;
      case '/tea/test/teaching/object/result/': data = overrides.pushResult || PUSH_RESULT; break;
      case '/tea/test/teaching/object/stu/detail/': data = STUDENT_DETAIL; break;
      case '/tea/test/v2/get_handout_cls/': data = { cls_info: [{ id: 39835, name: '18班', grade_name: '高二', class_type: 1 }] }; break;
      case '/tea/test/v2/handout/result/stu/': data = { average_score: 71, handout_q_num: 6, stu_list: [
        { stu_id: 9, stu_name: '陈同学', status: 2, score: 71, q_all_num: 6, wrong_num: 2, half_num: 0, use_time: 8 },
      ] }; break;
      case '/tea/test/personalise_reminder/': data = {}; break;
      case '/tea/test/v2/del/personalise/': data = {}; break;
      case '/tea/test/v2/push/correct/list/': data = overrides.correction || CORRECTION_LIST; break;
      case '/tea/test/v2/push/correct/question/': data = overrides.correctionQuestion || CORRECTION_QUESTION; break;
      case '/tea/test/v2/push/correct/submit/': data = {}; break;
      case '/tea/test/teaching/book_all/': data = BOOKS; break;
      default: throw new Error(`unknown request ${path}`);
    }
    // 真实接口每次返回新对象；深拷贝避免用例之间共享 fixture 引用。
    return { ok: true, json: async () => ({ response: 'ok', data: JSON.parse(JSON.stringify(data)) }) };
  } });
  client.schoolId = 110;
  const app = new App({ client, classes: new Map([['高二17班', []]]), subjects: ['思想政治'] });
  app.live = true;
  app.features = new FeatureStore(client);
  app.page = 'browse';
  app.browsePage = 'smart-push';
  app.onChange = () => {};
  return { app, calls, client };
}

const clean = (app, width = 120, height = 36) => app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');

test('P opens smart push and loads classes, book and knowledge matrix', async () => {
  const { app, calls } = pushApp();
  app.browsePage = 'handouts';
  await app.handle('P');
  assert.equal(app.browsePage, 'smart-push');
  assert.equal(app.smartPushTab, 'create');
  const classCall = calls.find(item => item.path === '/tea/study/new/class/list/v2/');
  assert.equal(classCall.url.searchParams.get('role'), '1');
  assert.equal(classCall.url.searchParams.get('query_book'), '1');
  assert.ok(calls.some(item => item.path === '/tea/test/teaching/user/current/catalog/'), '读取当前教材');
  const knowledgeCall = calls.find(item => item.path === '/rs/get_book_knowledge_score/');
  assert.equal(knowledgeCall.url.searchParams.get('book_id'), '501');
  assert.equal(knowledgeCall.url.searchParams.get('grade_id'), null, '学段 2 不带 grade_id');
  assert.equal(app.smartPushBook.bookId, 501);
  assert.equal(app.smartPushClasses.length, 3);
  assert.deepEqual(app.smartPushClasses.map(cls => cls.selected), [true, true, false], '行政班默认勾选，虚拟班不勾');
  // 年级得分率取 score_list 末项，班级列只保留与 cls_list 对齐的部分。
  assert.equal(app.smartPushKnowledge[1].gradeScore, 93);
  assert.equal(app.smartPushKnowledge[1].scoreList.length, 3);
  const frame = clean(app);
  assert.match(frame, /教材《思想政治必修一》/);
  assert.match(frame, /国家性质/);
  assert.match(frame, /95%/);
  assert.match(frame, /年级/);
  assert.match(frame, /\[立即推送\]/);
  assert.match(frame, /证据等级：静态前端证据，无真实抓包样本/);
});

test('smart push requires class, leaf knowledge and a scored intersection', async () => {
  const { app, calls } = pushApp();
  await app.loadSmartPushPage();
  const submitCalls = () => calls.filter(item => item.path === '/rs/intel_push/').length;
  // 没有勾选叶子知识点：网页 isNotGrey 为 false。
  let readiness = app.smartPushReadiness();
  assert.equal(readiness.ready, false);
  assert.match(readiness.reason, /知识点/);
  await app.handle('p');
  assert.equal(app.confirmAction, null);
  assert.equal(submitCalls(), 0);
  // 勾选父节点会级联后代（网页 handleKnow），叶子一旦命中得分率即可推送。
  app.smartPushCursor = 0;
  await app.handle(' ');
  assert.ok(app.smartPushChecked.has(11));
  assert.ok(app.smartPushChecked.has(111) && app.smartPushChecked.has(112), '父节点勾选级联叶子');
  assert.equal(app.smartPushReadiness().ready, true);
  // 取消父节点同样级联取消后代。
  await app.handle(' ');
  assert.equal(app.smartPushChecked.size, 0);
  // 只勾叶子 111 尚可推送；把班级收窄到无得分率的虚拟班后置灰。
  app.smartPushCursor = 1;
  await app.handle(' ');
  assert.equal(app.smartPushReadiness().ready, true);
  app.smartPushClasses.forEach(cls => { cls.selected = cls.type === 2; });
  assert.equal(app.smartPushReadiness().ready, false);
  assert.match(app.smartPushReadiness().reason, /得分率/);
  await app.handle('p');
  assert.equal(app.confirmAction, null, '不可推送时不弹确认');
  assert.equal(submitCalls(), 0);
});

test('push submit confirms then posts leaf kids and selected classes', async () => {
  const { app, calls } = pushApp();
  await app.loadSmartPushPage();
  // 勾选父节点 11 会级联后代 111/112；提交仍只发 type===1 的叶子。
  app.smartPushCursor = 0;
  await app.handle(' ');
  assert.equal(app.smartPushChecked.size, 3);
  app.smartPushClasses[2].selected = true;
  await app.handle('p');
  assert.ok(app.confirmAction, '提交前需要确认');
  assert.equal(app.confirmAction.type, 'push-submit');
  assert.match(app.message, /按 y 确认/);
  assert.equal(calls.filter(item => item.path === '/rs/intel_push/').length, 0, '确认前不发请求');
  await app.handle('y');
  const push = calls.filter(item => item.path === '/rs/intel_push/').at(-1);
  assert.equal(push.options.method, 'POST');
  assert.deepEqual(push.body, { book_id: 501, kids: [111, 112], cls_ids: [39834, 39835, 39836] });
  assert.equal(app.smartPushTab, 'records', '推送成功后回到推送记录');
  assert.ok(calls.some(item => item.path === '/tea/test/v2/push/list/'));
  assert.match(app.message, /推送成功/);
});

test('push submit can be cancelled with n', async () => {
  const { app, calls } = pushApp();
  await app.loadSmartPushPage();
  app.smartPushCursor = 1;
  await app.handle(' ');
  await app.handle('p');
  assert.ok(app.confirmAction);
  await app.handle('n');
  assert.equal(app.confirmAction, null);
  assert.equal(calls.filter(item => item.path === '/rs/intel_push/').length, 0);
});

test('push records default to 90 days, source filter and paging', async () => {
  const { app, calls } = pushApp();
  app.smartPushTab = 'records';
  await app.loadSmartPushRecords();
  const list = calls.filter(item => item.path === '/tea/test/v2/push/list/').at(-1);
  assert.equal(list.options.method, 'GET');
  assert.equal(list.url.searchParams.get('object_type'), '0');
  assert.equal(list.url.searchParams.get('per_page'), '5');
  assert.equal(list.url.searchParams.get('cur_page'), '1');
  const begin = Number(list.url.searchParams.get('begin_time'));
  const end = Number(list.url.searchParams.get('end_time'));
  assert.ok(end > begin, '时间窗为过去 90 天');
  assert.equal(end - begin, 90 * 86400 + 86399, '网页从 90 天前 00:00:00 到今天 23:59:59');
  // push_time 秒级时间戳归一化为 YYYY-MM-DD HH:mm。
  assert.match(app.features.pushHistory[0].pushTime, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.deepEqual(app.features.pushHistory[0].pushStudents, ['高二17班', '高二18班']);
  // v 循环来源：0 → 3 → 1 → 2 → 4。
  await app.handle('v');
  assert.equal(app.smartPushSource, 3);
  assert.equal(calls.filter(item => item.path === '/tea/test/v2/push/list/').at(-1).url.searchParams.get('object_type'), '3');
  await app.handle('v');
  await app.handle('v');
  await app.handle('v');
  assert.equal(app.smartPushSource, 4);
  await app.handle('v');
  assert.equal(app.smartPushSource, 0);
  // T 循环时间窗 7 → 30 → 90 → 180；默认 90 的下一档是 180。
  await app.handle('T');
  assert.equal(app.smartPushRange, 180);
  const half = calls.filter(item => item.path === '/tea/test/v2/push/list/').at(-1);
  assert.equal(Number(half.url.searchParams.get('end_time')) - Number(half.url.searchParams.get('begin_time')), 180 * 86400 + 86399);
  await app.handle('T');
  assert.equal(app.smartPushRange, 7);
  const week = calls.filter(item => item.path === '/tea/test/v2/push/list/').at(-1);
  assert.equal(Number(week.url.searchParams.get('end_time')) - Number(week.url.searchParams.get('begin_time')), 7 * 86400 + 86399);
});

test('custom date range is parsed and invalid text is rejected', async () => {
  const { app, calls } = pushApp();
  app.smartPushTab = 'records';
  await app.loadSmartPushRecords();
  await app.handle('D');
  assert.ok(app.smartPushDateInput !== null, '打开时间输入');
  app.smartPushDateInput = '2026-11-01~2026-11-30';
  await app.handle('', { name: 'return' });
  assert.equal(app.smartPushBegin, '2026-11-01');
  assert.equal(app.smartPushEnd, '2026-11-30');
  const list = calls.filter(item => item.path === '/tea/test/v2/push/list/').at(-1);
  const expectedBegin = Math.floor(new Date('2026-11-01T00:00:00').getTime() / 1000);
  const expectedEnd = Math.floor(new Date('2026-11-30T23:59:59').getTime() / 1000);
  assert.equal(list.url.searchParams.get('begin_time'), String(expectedBegin));
  assert.equal(list.url.searchParams.get('end_time'), String(expectedEnd));
  // 格式不对时不发请求、保留输入。
  await app.handle('D');
  app.smartPushDateInput = '2026/11/01';
  const before = calls.filter(item => item.path === '/tea/test/v2/push/list/').length;
  await app.handle('', { name: 'return' });
  assert.match(app.message, /YYYY-MM-DD/);
  assert.equal(calls.filter(item => item.path === '/tea/test/v2/push/list/').length, before);
  await app.handle('', { name: 'escape' });
  assert.equal(app.smartPushDateInput, null);
});

test('push record actions map to result, correction, reminder and delete rules', async () => {
  const { app, calls } = pushApp();
  app.smartPushTab = 'records';
  await app.loadSmartPushRecords();
  const [smart, task, handout] = app.smartPushRows;
  // 类型与 object_type 映射取自网页 get_objtype / get_push_type。
  assert.equal(app.pushTypeLabel(301), '智能推送');
  assert.equal(app.pushTypeLabel(102), '作业-老师推送');
  assert.equal(app.pushTypeLabel(702), '讲义-老师推送');
  assert.equal(app.pushObjectType(301), 6);
  assert.equal(app.pushObjectType(102), 3);
  assert.equal(app.pushObjectType(702), 5);
  // 批改入口只对老师/错题推送开放。
  assert.equal(app.pushSupportsCorrection(301), false);
  assert.equal(app.pushSupportsCorrection(102), true);
  assert.equal(app.pushSupportsCorrection(702), true);
  // 催交：can_remind 非空时以它为准，为空时按未交人数。
  assert.equal(app.pushCanRemind(smart), true);
  assert.equal(app.pushCanRemind(task), false);
  assert.equal(app.pushCanRemind(handout), false);
  assert.equal(app.pushCanRemind({ can_remind: null, stu_num: 3, total_num: 10 }), true);
  assert.equal(app.pushCanRemind({ can_remind: null, stu_num: 10, total_num: 10 }), false);
  // 智能推送记录走 object_type 6 结果。
  app.smartPushIndex = 0;
  await app.handle('', { name: 'return' });
  assert.ok(app.smartPushResult);
  const resultCall = calls.filter(item => item.path === '/tea/test/teaching/object/result/').at(-1);
  assert.equal(resultCall.url.searchParams.get('object_type'), '6');
  assert.equal(resultCall.url.searchParams.get('object_id'), '9001');
  assert.equal(resultCall.url.searchParams.get('class_id'), '39834');
  assert.equal(app.smartPushResult.classes[0].name, '高二17班', '班级名带年级');
  // 学生作答。
  await app.handle('', { name: 'return' });
  assert.ok(app.smartPushStudent, 'Enter 打开学生作答');
  const detail = calls.filter(item => item.path === '/tea/test/teaching/object/stu/detail/').at(-1);
  assert.equal(detail.url.searchParams.get('stu_id'), '7');
  assert.equal(detail.url.searchParams.get('object_type'), '6');
  assert.equal(app.smartPushStudent.rows.length, 1);
  assert.ok(calls.some(item => item.path === '/tea/test/teaching/object/stu/detail/'));
  await app.handle('', { name: 'escape' });
  await app.handle('', { name: 'escape' });
  assert.equal(app.smartPushResult, null);
  // 讲义推送走 handouts_result。
  app.smartPushIndex = 2;
  await app.handle('', { name: 'return' });
  assert.ok(calls.some(item => item.path === '/tea/test/v2/get_handout_cls/'));
  const handoutResult = calls.filter(item => item.path === '/tea/test/v2/handout/result/stu/').at(-1);
  assert.equal(handoutResult.url.searchParams.get('tea_handout_id'), '4601');
  assert.equal(handoutResult.url.searchParams.get('class_id'), '39835');
  await app.handle('', { name: 'escape' });
});

test('remind and delete require confirmation and hit their endpoints', async () => {
  const { app, calls } = pushApp();
  app.smartPushTab = 'records';
  await app.loadSmartPushRecords();
  app.smartPushIndex = 0;
  await app.handle('u');
  assert.equal(app.confirmAction.type, 'push-remind');
  assert.equal(calls.filter(item => item.path === '/tea/test/personalise_reminder/').length, 0);
  await app.handle('y');
  const remind = calls.filter(item => item.path === '/tea/test/personalise_reminder/').at(-1);
  assert.equal(remind.options.method, 'POST');
  assert.deepEqual(remind.body, { per_id: 9001 });
  assert.match(app.message, /催交/);
  // can_remind=0 的记录不弹催交。
  app.smartPushIndex = 2;
  await app.handle('u');
  assert.equal(app.confirmAction, null);
  assert.match(app.message, /催交/);
  // 删除：确认后 GET del/personalise。
  app.smartPushIndex = 1;
  await app.handle('d');
  assert.equal(app.confirmAction.type, 'push-delete');
  assert.match(app.message, /学生将无法查看/);
  const before = calls.filter(item => item.path === '/tea/test/v2/del/personalise/').length;
  await app.handle('y');
  const del = calls.filter(item => item.path === '/tea/test/v2/del/personalise/').at(-1);
  assert.equal(calls.filter(item => item.path === '/tea/test/v2/del/personalise/').length, before + 1);
  assert.equal(del.options.method, 'GET');
  assert.equal(del.url.searchParams.get('per_id'), '9002');
  assert.match(app.message, /已删除/);
});

test('correction view lists push questions and blocks unsupported types', async () => {
  const { app, calls } = pushApp();
  app.smartPushTab = 'records';
  await app.loadSmartPushRecords();
  app.smartPushIndex = 1;
  await app.handle('c');
  assert.ok(app.smartPushCorrection);
  const list = calls.filter(item => item.path === '/tea/test/v2/push/correct/list/').at(-1);
  assert.equal(list.url.searchParams.get('per_id'), '9002');
  assert.equal(app.smartPushCorrection.questions.length, 1);
  assert.equal(app.smartPushCorrection.pending, 1);
  assert.match(clean(app), /个性推送批改/);
  await app.handle('', { name: 'escape' });
  assert.equal(app.smartPushCorrection, null);
  // 智能推送（301）不在 support_correct_type 内。
  app.smartPushIndex = 0;
  await app.handle('c');
  assert.equal(app.smartPushCorrection, null);
  assert.match(app.message, /不提供批改/);
});

test('push grading loads the question, confirms and posts a verdict', async () => {
  const { app, calls } = pushApp();
  app.smartPushTab = 'records';
  await app.loadSmartPushRecords();
  app.smartPushIndex = 1;
  await app.handle('c');
  // Enter 从题目列表进入批改视图，按 q_id/ask_id 拉取学生作答。
  await app.handle('', { name: 'return' });
  const question = calls.filter(item => item.path === '/tea/test/v2/push/correct/question/').at(-1);
  assert.equal(question.url.searchParams.get('per_id'), '9002');
  assert.equal(question.url.searchParams.get('q_id'), '88');
  assert.equal(question.url.searchParams.get('ask_id'), '881');
  assert.equal(question.url.searchParams.get('type'), '0');
  const grading = app.smartPushCorrection.grading;
  assert.equal(grading.students.length, 2);
  assert.equal(grading.question.ask_score, 5);
  // 全部页签两人都在；未批页签只剩林同学（周同学处于 AI 待审）。
  assert.equal(app.pushGradingList(grading).length, 2);
  assert.equal(app.pushGraded(grading.students[1]), true, 'AI 待审视为已处理');
  // 先切到未批页签：Tab 只切分组，不再占用数字键。
  await app.handle('', { name: 'tab' });
  assert.equal(grading.tab, 1);
  assert.equal(app.pushGradingList(grading).length, 1);
  await app.handle(']');
  assert.equal(grading.tab, 2);
  await app.handle('[');
  assert.equal(grading.tab, 1);
  await app.handle('', { name: 'tab', shift: true });
  assert.equal(grading.tab, 0);
  // 判为答对：先弹确认，确认后才写回。
  await app.handle('1');
  assert.equal(app.confirmAction.type, 'push-grade');
  assert.ok(calls.every(item => item.path !== '/tea/test/v2/push/correct/submit/'), '确认前不发请求');
  assert.match(clean(app), /按 y 确认/);
  await app.handle('y');
  const submit = calls.filter(item => item.path === '/tea/test/v2/push/correct/submit/').at(-1);
  assert.equal(submit.options.method, 'POST');
  assert.deepEqual(submit.body, {
    per_id: 9002, test_id: 11, test_detail_id: 12, q_id: 88, ask_id: 881,
    result: 1, remake: '', image_url: '', task_detail_id: 13, answer_new: [],
    mark_review: 0, score: 5, origin_score: 5,
  });
  assert.match(app.message, /批改已保存/);
  assert.equal(grading.students[0].correct_status, 1, '批改后本地标记已处理');
});

test('push grading blocks AI-pending students and validates half scores', async () => {
  const { app, calls } = pushApp();
  app.smartPushTab = 'records';
  await app.loadSmartPushRecords();
  app.smartPushIndex = 1;
  await app.handle('c');
  await app.handle('', { name: 'return' });
  const grading = app.smartPushCorrection.grading;
  // 切到待审页签后只剩周同学，AI 待审不能人工改判。
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  assert.equal(grading.tab, 2);
  assert.equal(app.pushGradingList(grading).length, 1);
  await app.handle('1');
  assert.equal(app.confirmAction, null);
  assert.match(app.message, /不能重复批改/);
  // 回到全部页签，给林同学判半对：可选分值为 1-4。
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  assert.equal(grading.tab, 0);
  assert.deepEqual(app.pushHalfOptions(5), [1, 2, 3, 4]);
  assert.deepEqual(app.pushHalfOptions(1), []);
  await app.handle('3');
  assert.equal(grading.choosing, true);
  // 超范围的分值被拒绝，不发请求也不弹确认。
  grading.score = '9';
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction, null);
  assert.match(app.message, /1-4/);
  grading.score = '3';
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction.type, 'push-grade');
  await app.handle('y');
  const submit = calls.filter(item => item.path === '/tea/test/v2/push/correct/submit/').at(-1);
  assert.equal(submit.body.result, 3);
  assert.equal(submit.body.score, 3);
  assert.equal(submit.body.origin_score, 5);
  assert.equal(grading.choosing, false);
});

test('push grading without a score accepts a 1-99 percentage', async () => {
  const { app, calls } = pushApp({ correctionQuestion: { ...CORRECTION_QUESTION, ask_list: [{
    ...CORRECTION_QUESTION.ask_list[0], ask_score: 0,
  }] } });
  app.smartPushTab = 'records';
  await app.loadSmartPushRecords();
  app.smartPushIndex = 1;
  await app.handle('c');
  await app.handle('', { name: 'return' });
  const grading = app.smartPushCorrection.grading;
  assert.equal(grading.question.ask_score, 0);
  assert.deepEqual(app.pushHalfOptions(0), []);
  await app.handle('3');
  grading.score = '0';
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction, null, '0 不在 1-99 内');
  grading.score = '60';
  await app.handle('', { name: 'return' });
  await app.handle('y');
  const submit = calls.filter(item => item.path === '/tea/test/v2/push/correct/submit/').at(-1);
  assert.equal(submit.body.result, 3);
  assert.equal(submit.body.score, 60);
  assert.equal(submit.body.origin_score, 0);
});

test('push book picker reloads the knowledge matrix', async () => {
  const { app, calls } = pushApp();
  await app.loadSmartPushPage();
  await app.handle('B');
  assert.ok(app.smartPushBookPicker);
  assert.equal(app.smartPushBookPicker.items.length, 2);
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'return' });
  assert.equal(app.smartPushBookPicker, null);
  assert.equal(app.smartPushBook.bookId, 502);
  const reload = calls.filter(item => item.path === '/rs/get_book_knowledge_score/').at(-1);
  assert.equal(reload.url.searchParams.get('book_id'), '502');
});

test('smart push page stays within bounds at 64x20, 80x24, 100x30 and 120x36', async () => {
  const { app } = pushApp();
  await app.loadSmartPushPage();
  const check = label => {
    for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
      const lines = clean(app, width, height).split('\r\n');
      assert.equal(lines.length, height - 1, `${label} ${width}x${height} line count`);
      assert.ok(lines.every(line => textWidth(line) <= width - 1), `${label} ${width}x${height} width`);
    }
  };
  check('create');
  app.smartPushTab = 'records';
  await app.loadSmartPushRecords();
  check('records');
  await app.handle('', { name: 'return' });
  check('result');
  await app.handle('', { name: 'return' });
  check('student');
  await app.handle('', { name: 'escape' });
  await app.handle('', { name: 'escape' });
  app.smartPushIndex = 1;
  await app.handle('c');
  check('correction');
  // 进入批改视图后再检查一次，覆盖学生花名册与右侧题干。
  await app.handle('', { name: 'return' });
  check('grading');
  await app.handle('3');
  check('grading-half');
  await app.handle('', { name: 'escape' });
  await app.handle('', { name: 'escape' });
  await app.handle('', { name: 'escape' });
  await app.handle('B');
  check('books');
  await app.handle('', { name: 'escape' });
  await app.handle('D');
  check('date');
});

test('smart push rows, tabs and actions respond to mouse', async () => {
  const { app } = pushApp();
  await app.loadSmartPushPage();
  app.render(120, 36);
  const tab = app.hits.find(hit => hit.action === 'push-tab' && hit.data === 'records');
  assert.ok(tab, '页签可点击');
  await app.mouse({ action: 'click', x: tab.x, y: tab.y });
  assert.equal(app.smartPushTab, 'records');
  app.render(120, 36);
  const row = app.hits.find(hit => hit.action === 'push-row' && hit.data === 1);
  assert.ok(row, '记录行可点击');
  await app.mouse({ action: 'click', x: row.x, y: row.y });
  assert.equal(app.smartPushIndex, 1);
  assert.ok(app.smartPushResult, '点击记录行打开结果');
  await app.handle('', { name: 'escape' });
  assert.equal(app.smartPushResult, null);
  app.render(120, 36);
  const action = app.hits.find(hit => hit.action === 'push-action' && hit.data.action === 'correct');
  assert.ok(action, '批改按钮可点击');
  await app.mouse({ action: 'click', x: action.x, y: action.y });
  assert.ok(app.smartPushCorrection);
  // 点击题目行进入批改，再点分组页签与第二名学生。
  app.render(120, 36);
  const questionRow = app.hits.find(hit => hit.action === 'push-correct-row' && hit.data === 0);
  assert.ok(questionRow, '批改题目行可点击');
  await app.mouse({ action: 'click', x: questionRow.x, y: questionRow.y });
  assert.ok(app.smartPushCorrection.grading, '点击题目进入批改视图');
  app.render(120, 36);
  const pendingTab = app.hits.find(hit => hit.action === 'push-grade-tab' && hit.data === 2);
  assert.ok(pendingTab, '分组页签可点击');
  await app.mouse({ action: 'click', x: pendingTab.x, y: pendingTab.y });
  assert.equal(app.smartPushCorrection.grading.tab, 2);
  app.render(120, 36);
  const stuRow = app.hits.find(hit => hit.action === 'push-grade-row' && hit.data === 0);
  assert.ok(stuRow, '学生行可点击');
  await app.mouse({ action: 'click', x: stuRow.x, y: stuRow.y });
  assert.equal(app.smartPushCorrection.grading.index, 0);
});

test('smart push overlays clear on tab switch and block global keys', async () => {
  const { app } = pushApp();
  await app.loadSmartPushPage();
  app.smartPushBookPicker = { items: [], index: 0 };
  assert.equal(app.browseOverlayOpen, true);
  app.clearHandoutFlow();
  assert.equal(app.smartPushBookPicker, null);
  assert.equal(app.browseOverlayOpen, false);
  // 智能推送页面的 c/r/g 属于页面自身，开放层打开时 q 直接退出。
  app.smartPushTab = 'records';
  await app.loadSmartPushRecords();
  app.smartPushResult = { row: app.smartPushRows[0], classes: [], classIndex: 0, index: 0, result: { stu_list: [] }, kind: 'object' };
  assert.equal(app.handle('q'), false);
  assert.ok(app.smartPushResult, 'q 退出时不清空覆盖层状态');
  await app.handle('', { name: 'escape' });
  assert.equal(app.smartPushResult, null);
});

test('smart push refuses to open without a real session', async () => {
  const { app } = pushApp();
  app.live = false;
  app.browsePage = 'handouts';
  await app.handle('P');
  assert.equal(app.browsePage, 'handouts');
  assert.match(app.message, /仅能连接真实 API/);
});
