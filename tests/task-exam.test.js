'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { ApiClient, RealStore } = require('../api');
const { App } = require('../tui');
const { FeatureStore } = require('../features');
const { textWidth } = require('../ui');
const { entries: apiEntries } = require('../api-catalog.json');

// 作业 / 考试写功能回归：断言网页版 task_index / exam_index / publish-remind
// 的请求契约（object_type 1/2、4/5，send_type 1/2，移动 type 1）与卡片覆盖层渲染。
const TASK = {
  id: 428759, rs_id: 432510, name: '第二节 原子结构与元素的性质', subject_name: '化学',
  start_time: '2026-11-23 14:15', end_time: '2026-11-23 23:00', publish_status: 2, share_type: 1,
  receive_type: 1, class_id: 39834, class_name: '高二17班', cls_list: [], correction_status: 1,
  push_status: 0, stu_num: 38, total_num: 49, send_status: 1, task_type: 1,
};
const EXAM = {
  id: 9001, exam_id: 7001, name: '期中化学考试', subject_name: '化学', book_info: '必修一 · 第二章',
  send_status: 1, share_type: 1, correct_type: 1, correct_status: 1, push_status: 0,
  is_collection: 0, display_notice: 0, exam_time: '2026-11-30 09:00 ~ 10:00',
  correct_info: [{ cls_id: 39834, cls_name: '高二17班', teachers: ['张老师'] }],
  complete_info: { complete_num: 40, all_num: 49 },
};

// 表单字段变长后按名称跳转，避免测试依赖字段下标。
async function tabTo(app, owner, field) {
  const fields = owner === 'task' ? app.taskEditFields() : app.examEditFields();
  const edit = owner === 'task' ? app.taskEdit : app.examEdit;
  for (let i = 0; i < fields.length + 1 && edit.field !== field; i++) {
    await app.handle('', { name: 'tab' });
  }
  assert.equal(edit.field, field, `reached ${field}`);
}

function fixture() {
  const requests = [];
  let scanAnswers = [{ q_id: 8, q_no: 1, user_answer: '旧答案', ask_list: [{ ask_id: 88, user_score: 1 }], points: [{ page_id: 1 }] }];
  const client = new ApiClient({ uid: '71', sessionid: 'test-session', fetchImpl: async (url, options) => {
    requests.push({ url, options });
    let data;
    switch (url.pathname) {
      case '/tea/test/teaching/tea/info/': data = { id: 10, tea_name: '测试教师' }; break;
      case '/tea/test/common/class/list/': data = { class_list: [{ id: 20, grade_name: '七年级', name: '一班', subject_list: [{ id: 3, name: '数学' }] }] }; break;
      case '/tea/test/teaching/user/current/catalog/': data = { catalog_id: 7, catalog_name: '第一章', book_id: 3, subject_id: 3, grade_id: 7, press_id: 1 }; break;
      case '/tea/test/teaching/book/catalog/': data = { catalog_list: [{ id: 7, name: '第一章', is_node: 1 }, { id: 8, name: '第二章', is_node: 1 }] }; break;
      case '/tea/stage/': data = { stage_id: 2 }; break;
      case '/public/get_time/': data = { time_now_int: new Date('2026-11-28T10:00:00').getTime(), time_now_str: '2026-11-28 10:00:00' }; break;
      case '/tea/test/teaching/task/info/list/': data = { count: 1, num_pages: 1, cur_page: 1, per_page: 12, object_list: [TASK] }; break;
      case '/tea/test/v2/exam/index/': data = { num_pages: 1, cur_page: 1, per_page: 12, exam_list: [EXAM] }; break;
      case '/tea/test/common/school/tea/list/': data = { grade_list: [{ grade_id: 2, grade_name: '高二', tea_list: [{ tea_id: 71, tea_name: '当前教师' }, { tea_id: 72, tea_name: '李老师' }] }] }; break;
      case '/tea/test/v2/exam/info/': data = { begin_date: '2026-11-28', begin_time: '09:00', end_date: '2026-11-28', end_time: '20:00', name: EXAM.name, q_num: 12, score: 100, times: 60 }; break;
      case '/tea/test/common/task/info/': data = {
        id: 432510, tea_task_id: 428759, name: TASK.name, share_type: 1, receive_type: 1, correction_type: 1,
        start_time: '2026/11/23 14:15', end_time: '2026/11/23 23:00', send_status: 1,
        answer_open_type: 2, score_show_type: 2, standard_set: 1, standard_value: 85, standard_reward: 3,
        demand: '独立完成', score_set: 1,
        class_dict: { 39834: { id: 39834, name: '高二17班' } },
        group_list: [{ id: 1, cls_id: 39834, type: 1 }], stu_list: [{ id: 1, cls_id: 39834 }],
        resource_list: [{ id: 1, resource_id: 3301004, resource_type: 1, display_name: '单选题', content: '1. 价层电子排布为 5s2 5p1 的元素位于？<br />A. 第四周期' }],
      }; break;
      case '/tea/test/no_pad/get_task_stu/': data = { stu_list: [{ id: 101, user_id: 101, name: '陈雨菲', complete_num: 2, all_num: 5 }] }; break;
      case '/tea/test/no_pad/reviced_task_img/': data = {}; break;
      case '/tea/test/no_pad/get_stu_scan_detail/': data = { complete_num: 2, all_num: 5, img_info: [{ page: 1, image_url: 'https://example.invalid/scan.jpg' }], user_answer: scanAnswers }; break;
      case '/public/get_oss_token/': data = { endpoint: 'oss-cn-beijing.aliyuncs.com', accesskeyid: 'id', accesskeysecret: 'secret', securitytoken: 'token', bucket: 'gxketang', oss_cdn: 'https://file.5gzhike.com/' }; break;
      case '/tea/test/no_pad/resave_stu_answer/': scanAnswers = JSON.parse(options.body).q_list; data = {}; break;
      case '/tea/test/no_pad/reparse_answer/': data = { status: 1 }; break;
      case '/tea/test/no_pad/del_stu_answer/': data = {}; break;
      case '/tea/test/no_pad/get_scan_stu/': data = { parsed_num: 2, page_num: 5, identifyed_stu: [{ user_id: 101, user_name: '陈雨菲', user_img_correction: [{ page: 1 }] }], not_identifyed_stu: [{ user_id: 0, reason: '未匹配学生', user_img_correction: [{ img_url: 'https://scan.example.invalid/page.jpg?signature=hidden' }] }] }; break;
      case '/tea/test/no_pad/deal_not_stu_data/': data = {}; break;
      case '/tea/test/no_pad/refresh_parse_result/': data = [{ user_id: 101, user_name: '陈雨菲', status: '4' }, { user_id: 102, user_name: '周同学', status: '5' }]; break;
      case '/tea/test/no_pad/refresh_correct_result/': data = { complete_num: 1, all_num: 2, stu_data: [{ user_id: 101, complete_num: 3, all_num: 5 }, { user_id: 999, complete_num: 1, all_num: 1 }] }; break;
      case '/tea/test/common/exam/info/new/': data = {
        id: 9001, name: EXAM.name, exam_date: '2026-11-30', begin_time: '09:00', end_time: '10:00', duration: 60,
        receive_class: [{ id: 20, name: '高二17班' }],
        select_catalog_list: [{ name: '第二章 化学反应速率' }],
        group_list: [{ group_name: '第一组', q_list: [{ q_id: 1 }, { q_id: 2 }] }],
      }; break;
      case '/tea/test/common/send/teaching/object/info/': data = {}; break;
      case '/tea/test/teaching/create/update/task/info/': data = { tea_task_id: 500001 }; break;
      case '/tea/test/teaching/create/update/exam/info/': data = {}; break;
      case '/tea/test/teaching/class/group/stu/list/': data = { class_list: [
        { id: 39834, name: '高二17班', grade_name: '高二', group_list: [{ id: 1, name: '第一组', type: 1 }], stu_list: [{ id: 1, name: '陈雨菲' }] },
        { id: 39836, name: '高二19班', grade_name: '高二', group_list: [], stu_list: [{ id: 2, name: '江婉玗' }] },
      ] }; break;
      case '/rs/get_resource/': data = { count: 3, num_pages: 1, cur_page: 1, object_list: [
        { resource_id: 3301004, resource_type: 1, content: '单选题 价层电子排布', q_type_name: '选择题' },
        { resource_id: 3301005, resource_type: 1, content: '多选题 元素周期律', q_type_name: '选择题' },
        { resource_id: 4402001, resource_type: 2, name: '元素周期表素材', file_type: 3 },
      ] }; break;
      case '/rs/get_question/': {
        // 按请求的 ids 返回，与真实接口一致。
        const ids = JSON.parse(options?.body || '{}').ids || [];
        const bank = { 3301004: [3301, 3302], 3301005: [3303] };
        data = ids.map(id => ({ id, ask_list: (bank[id] || []).map(askId => ({ id: askId, ask_id: askId, type: 1 })) }));
        break;
      }
      case '/tea/test/no_pad/change_question_preview/': data = { resource_list: [{ id: 3301005, content: '替换题：元素周期律' }] }; break;
      case '/tea/test/homework_reminder/': data = {}; break;
      case '/tea/test/common/delete/resource/': data = {}; break;
      case '/tea/test/common/move/object/info/': data = {}; break;
      case '/tea/test/common/share/resource/': data = { exist_user_list: [] }; break;
      case '/tea/test/common/school/tea/list/': data = { grade_list: [{ grade_id: 7, grade_name: '七年级', tea_list: [{ tea_id: 11, tea_name: '张老师' }] }] }; break;
      case '/tea/test/common/collect/toggle/': data = {}; break;
      case '/tea/test/v2/send_message/': data = {}; break;
      case '/tea/test/teaching/object/class/list/': data = [
        { id: 39834, name: '高二17班', grade_name: '高二', object_id: 428759 },
        { id: 39836, name: '高二19班', grade_name: '高二', object_id: 428759 },
      ]; break;
      case '/tea/test/v2/get_exam_cls/': data = { cls_list: [{ id: 39834, name: '17班', grade_name: '高二', class_type: 1 }] }; break;
      case '/tea/test/teaching/object/result/': data = {
        average_score: 31.7, average_time: 54,
        stu_list: [
          { stu_id: 1, stu_name: '陈雨菲', status: 2, score: '36', submit_time: 1795420920, use_time: 4 },
          { stu_id: 2, stu_name: '江婉玗', status: 0, score: '-', submit_time: 0, use_time: 0 },
        ],
      }; break;
      case '/tea/test/teaching/object/question/list/': data = {
        average_score: 31.7, average_time: 54,
        q_list: [
          { q_id: 1, q_no: 1, q_type_name: '选择题', ask_list: [{ ask_id: 11, display_name: '单选题', stu_num: 38, stu_error_num: 0, stu_half_num: 0, rate: 100 }] },
          { q_id: 2, q_no: 2, q_type_name: '选择题', ask_list: [{ ask_id: 12, display_name: '单选题', stu_num: 20, stu_error_num: 18, stu_half_num: 0, rate: 52 }] },
        ],
      }; break;
      case '/tea/test/v2/object/graph/area/': data = { rate_list: [{ name: '低分段', count: 3, rate: 15 }] }; break;
      case '/tea/test/teaching/push/list/': data = { push_list: [
        { push_time: 1795420920, push_type: 1, class_name: '高二17班' },
        { push_time: '未知时间', record_id: 2 },
      ] }; break;
      case '/tea/test/teaching/task/correction/': data = {
        tea_task_id: 428759, name: TASK.name, correct_status: 1, wait_num: 3,
        receive_type: 1,
        q_list: [{ q_id: 1, q_no: 1, q_type_name: '选择题', ask_list: [{ ask_id: 11, ask_no: 1, display_name: '单选题', correct_type: 1 }] }],
      }; break;
      case '/tea/test/teaching/exam/correction/': data = {
        tea_exam_id: 7001, name: EXAM.name, correct_status: 1, q_list: [],
      }; break;
      case '/tea/test/teaching/correction/ai/record/': data = [{ task_detail_id: 902, title: '智能批改', status: 1, q_list: [{ q_id: 1 }] }]; break;
      case '/tea/test/teaching/correction/ai/detail/': data = { result: [{ title: '题目评分', eval_detail: [{ name: '准确性', value: 4 }] }] }; break;
      case '/tea/test/teaching/correction/ai/detail/save/': data = {}; break;
      case '/tea/test/teaching/correction/ai/standard/': data = { standard_list: [{ name: '选择题', model_list: [{ id: 31, name: '基础标准' }] }] }; break;
      case '/tea/test/teaching/correction/ai/q_list/': data = { subject_id: 3, q_list: [{ q_id: 1, q_no: 1, q_type_id: 8,  q_type_name: '选择题', ask_list: [{ ask_id: 11 }], correct_status: 0, correct_list: [{ correct_status: 0, type_name: '待批', stu_list: Array.from({ length: 30 }, (_, index) => ({ stu_id: 101 + index, detail_id: 87 + index, correct_status: 2, current_status: 2 })) }] }], standard_list: [{ name: '选择题', model_list: [{ id: 31, name: '基础标准' }] }] }; break;
      case '/tea/test/teaching/task/correction/question/': data = { ask_list: [{ ask_id: 11, ask_score: 5, stu_list: [{ stu_id: 101, stu_name: '李同学', result: 0, score: 0, current_status: 0, task_detail_id: 87, answer_new: [{ r_type: 1, content: 'A' }, { r_type: 2, content: '图片答案', preview_url: 'preview', file_url: 'image' }] }] }] }; break;
      case '/tea/test/teaching/exam/correction/question/': data = { ask_list: [{ ask_id: 21, stu_list: [{ stu_id: 102, stu_name: '周同学', result: 1, score: 5, answer_new: [{ r_type: 1, content: 'B' }] }] }] }; break;
      case '/tea/test/teaching/correction/submit/': data = {}; break;
      case '/tea/test/v2/task/question/back/': data = {}; break;
      default: throw new Error(`unknown request ${url.pathname}`);
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  return { requests, client, store: new RealStore(client) };
}

async function setupBrowse(app) {
  await app.refresh(true);
  app.page = 'browse';
  await app.loadBrowsePage();
}

test('loadTasks resolves catalog and book, and loadExams posts v2 filters', async () => {
  const { requests, client } = fixture();
  const store = new FeatureStore(client);
  const tasks = await store.loadTasks({ publishStatus: '2' });
  assert.equal(tasks.length, 1);
  const list = requests.find(r => r.url.pathname === '/tea/test/teaching/task/info/list/');
  assert.equal(list.url.searchParams.get('catalog_id'), '7');
  assert.equal(list.url.searchParams.get('book_id'), '3');
  assert.equal(list.url.searchParams.get('publish_status'), '2');
  assert.deepEqual(store.taskMeta, { catalogId: 7, bookId: 3, publishStatus: '2', count: 1, curPage: 1, perPage: 12, numPages: 1 });

  const exams = await store.loadExams({ from: 2, sendStatus: 1, keyword: '期中' });
  assert.equal(exams.length, 1);
  const call = requests.find(r => r.url.pathname === '/tea/test/v2/exam/index/');
  assert.equal(call.options.method, 'POST');
  assert.equal(call.url.searchParams.get('cur_page'), '1');
  assert.deepEqual(JSON.parse(call.options.body), {
    from: 2, time_list: [], cls_ids: [], subject_id: 0, kwarg: '期中', stage_id: 2, send_status: 1,
  });
  assert.equal(store.examMeta.numPages, 1);
});

test('exam corrector change sends one confirmed class and locks uncertain results', async () => {
  const calls = [];
  let fail = false;
  const features = new FeatureStore({ uid: '71', request: async (path, options) => {
    calls.push({ path, options });
    if (fail) { const error = new Error('unknown'); error.uncertain = true; throw error; }
    return {};
  } });
  await features.changeExamCorrector({ examId: 7001, classId: 39834 });
  assert.equal(calls[0].path, '/tea/test/v2/change_correct/');
  assert.deepEqual(calls[0].options.body, { exam_id: 7001, cls_list: [{ cls_id: 39834, teacher_id: 71 }] });
  await assert.rejects(features.changeExamCorrector({ examId: 7001, classId: 39834 }), /已有批改人变更请求/);
  fail = true;
  const uncertain = new FeatureStore({ uid: '71', request: async () => { const error = new Error('unknown'); error.uncertain = true; throw error; } });
  await assert.rejects(uncertain.changeExamCorrector({ examId: 7001, classId: 39834 }), error => error.uncertain === true);
  await assert.rejects(uncertain.changeExamCorrector({ examId: 7001, classId: 39835 }), /结果未知/);
});

test('exam corrector assignment uses the school teacher tree and unlocks only after server verification', async () => {
  const calls = [];
  const features = new FeatureStore({ uid: '71', request: async (path, options) => {
    calls.push({ path, options });
    if (path === '/tea/test/common/school/tea/list/') return { grade_list: [{ grade_id: 2, grade_name: '高二', tea_list: [{ tea_id: 72, tea_name: '李老师' }] }] };
    return {};
  } });
  assert.deepEqual(await features.loadExamCorrectorTeachers(), [{ id: 2, name: '高二', teachers: [{ id: 72, name: '李老师' }] }]);
  await features.assignExamCorrector({ examId: 7001, classId: 39834, teacherId: 72 });
  assert.deepEqual(calls[1].options.body, { exam_id: 7001, cls_list: [{ cls_id: 39834, teacher_id: 72 }] });
  assert.equal(features.verifyPendingExamCorrectors(), 1);
  await assert.rejects(features.assignExamCorrector({ examId: 7001, classId: 39834, teacherId: 72 }), /核对/);
  features.exams = [{ exam_id: 7001, correct_info: [{ cls_id: 39834, teacher_id: 72 }] }];
  assert.equal(features.verifyPendingExamCorrectors(), 0);
  await features.assignExamCorrector({ examId: 7001, classId: 39834, teacherId: 71 });
  assert.deepEqual(calls[2].options.body, { exam_id: 7001, cls_list: [{ cls_id: 39834, teacher_id: 71 }] });
});

test('publish, urge, delete, move and share follow the captured body contracts', async () => {
  const { requests, client } = fixture();
  const store = new FeatureStore(client);
  await store.publishTask({ taskId: 428759, sendType: 2 });
  await store.publishExam({ examId: 7001, sendType: 1 });
  const publishes = requests.filter(r => r.url.pathname === '/tea/test/common/send/teaching/object/info/');
  assert.equal(publishes[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(publishes[0].options.body), { object_id: 428759, object_type: 1, send_type: 2 });
  assert.deepEqual(JSON.parse(publishes[1].options.body), { object_id: 7001, object_type: 2, send_type: 1 });
  await assert.rejects(store.publishObject({ objectId: 1, objectType: 3, sendType: 2 }), /对象类型/);
  await assert.rejects(store.publishObject({ objectId: 1, objectType: 1, sendType: 9 }), /发布方式/);

  await store.urgeTask({ classId: 39834, taskId: 428759, taskName: TASK.name, taskType: 1 });
  const urge = requests.find(r => r.url.pathname === '/tea/test/homework_reminder/');
  assert.deepEqual(JSON.parse(urge.options.body), { class_id: 39834, task_id: 428759, task_name: TASK.name, task_type: 1 });

  await store.deleteTask({ taskId: 428759, classId: 39834, clsIds: [39834, 39836] });
  const delTask = requests.find(r => r.url.pathname === '/tea/test/common/delete/resource/');
  assert.equal(delTask.url.searchParams.get('object_id'), '428759');
  assert.equal(delTask.url.searchParams.get('object_type'), '4');
  assert.equal(delTask.url.searchParams.get('cls_id'), '39834');
  assert.deepEqual(JSON.parse(delTask.options.body), { cls_ids: [39834, 39836] });

  await store.deleteExam({ examId: 9001, classId: 0 });
  const delExam = requests.filter(r => r.url.pathname === '/tea/test/common/delete/resource/').pop();
  assert.equal(delExam.url.searchParams.get('object_type'), '5');
  assert.deepEqual(JSON.parse(delExam.options.body), {});

  await store.moveObject({ objectId: 428759, objectType: 2, catalogIds: [7] });
  await store.moveObject({ objectId: 9001, objectType: 3, catalogIds: [8] });
  const moves = requests.filter(r => r.url.pathname === '/tea/test/common/move/object/info/');
  assert.deepEqual(JSON.parse(moves[0].options.body), { object_id: 428759, object_type: 2, catalog_ids: [7], type: 1 });
  assert.deepEqual(JSON.parse(moves[1].options.body), { object_id: 9001, object_type: 3, catalog_ids: [8], type: 1 });

  await store.shareHandout({ resourceId: 432510, objectType: 4, teacherIds: [11] });
  await store.shareHandout({ resourceId: 7001, objectType: 5, teacherIds: [11] });
  const shares = requests.filter(r => r.url.pathname === '/tea/test/common/share/resource/');
  assert.deepEqual(JSON.parse(shares[0].options.body), { object_id: 432510, object_type: 4, user_list: [11] });
  assert.deepEqual(JSON.parse(shares[1].options.body), { object_id: 7001, object_type: 5, user_list: [11] });
  await assert.rejects(store.shareHandout({ resourceId: 1, objectType: 1, teacherIds: [11] }), /对象类型/);
});

test('object result classes results and questions map to per-class object ids', async () => {
  const { requests, client } = fixture();
  const store = new FeatureStore(client);
  const classes = await store.loadObjectResultClasses({ objectId: 432510, objectType: 1 });
  assert.equal(classes[0].object_id, 428759);
  const cls = requests.find(r => r.url.pathname === '/tea/test/teaching/object/class/list/');
  assert.equal(cls.url.searchParams.get('object_id'), '432510');
  assert.equal(cls.url.searchParams.get('object_type'), '1');

  const result = await store.loadObjectResults({ objectId: 428759, objectType: 1, classId: 39834 });
  assert.equal(result.stu_list.length, 2);
  const questions = await store.loadObjectQuestions({ objectId: 428759, objectType: 1, classId: 39834 });
  assert.equal(questions.q_list.length, 2);
});

test('exam collection toggle and corrector notice use the web endpoints', async () => {
  const { requests, client } = fixture();
  const store = new FeatureStore(client);
  await store.toggleExamCollection({ examId: 7001, collect: 1 });
  const collect = requests.find(r => r.url.pathname === '/tea/test/common/collect/toggle/');
  assert.deepEqual(JSON.parse(collect.options.body), { resource_id: 7001, resource_type: 5, is_collection: 1 });
  await store.notifyExamCorrector({ examId: 9001, name: EXAM.name, clsName: '高二17班' });
  const notice = requests.find(r => r.url.pathname === '/tea/test/v2/send_message/');
  assert.deepEqual(JSON.parse(notice.options.body), { teacher_exam_id: 9001, name: EXAM.name, cls_name: '高二17班' });
});

test('publish status follows server time boundaries', () => {
  const now = new Date('2026-11-28T10:00:00').getTime();
  assert.equal(FeatureStore.publishStatus(now, '2026-11-29 09:00', '2026-11-29 23:00'), 0);
  assert.equal(FeatureStore.publishStatus(now, '2026-11-28 09:00', '2026-11-28 23:00'), 1);
  assert.equal(FeatureStore.publishStatus(now, '2026-11-27 09:00', '2026-11-27 23:00'), 2);
  assert.equal(FeatureStore.publishStatus(now, '2026-11-28 10:00:01', '2026-11-28 10:00:02'), 0);
  assert.equal(FeatureStore.publishStatus(now, '2026-11-28T09:59:59', '2026-11-28T10:00:01'), 1);
  assert.equal(FeatureStore.publishStatus(now, Math.floor((now - 1000) / 1000), Math.floor((now + 1000) / 1000)), 1);
  assert.equal(FeatureStore.publishStatus(now, new Date(now - 1000), new Date(now)), 2);
  assert.equal(FeatureStore.publishStatus(now, '', ''), 0);
});

test('task browse renders cards with complete/urge, detail, publish and delete flow', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('2');
  assert.equal(app.browsePage, 'tasks');
  const frame = app.render(140, 38);
  assert.match(frame, /第二节 原子结构与元素的性质/);
  assert.match(frame, /完成情况：38\/49/);
  assert.match(frame, /\[催交\]/);
  assert.match(frame, /发布：2026-11-23 14:15/);
  assert.match(frame, /截止：2026-11-23 23:00/);
  assert.match(frame, /\[结果\]/);
  assert.match(frame, /\[再次发布\]/);
  assert.ok(app.hits.some(h => h.action === 'task-action' && h.data.action === 'result'));
  assert.ok(app.hits.some(h => h.action === 'task-urge'));

  // Enter 打开详情
  await app.handle('', { name: 'return' });
  assert.ok(app.taskDetail, 'Enter opens task detail');
  assert.match(app.render(140, 38), /作业详情/);
  assert.match(app.render(140, 38), /价层电子排布/);
  app.taskDetail.detail.resource_list = Array.from({ length: 30 }, (_, index) => ({ content: `滚动题目${index + 1}` }));
  for (const [width, height] of [[64, 22], [80, 24], [100, 30], [120, 36]]) {
    const detailFrame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(detailFrame, /滚动题目1/);
    assert.ok(detailFrame.split('\r\n').every(line => require('../ui').textWidth(line) <= width - 1));
  }
  for (let index = 0; index < 35; index++) await app.handleTaskDetail('j');
  assert.match(app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, ''), /滚动题目30/);
  await app.handleTaskDetail('', { name: 'up' });
  assert.match(app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, ''), /滚动题目29/);
  app.taskDetail.detail.resource_list = [{ content: '价层电子排布' }];
  app.taskDetailScroll = 0;
  app.handleTaskDetail('', { name: 'escape' });
  assert.equal(app.taskDetail, null);

  // p 打开发布选择器：进行中只能立即发布
  await app.handle('p');
  assert.ok(app.publishPicker);
  assert.deepEqual(app.publishPicker.options.map(o => o.sendType), [2]);
  app.render(120, 34);
  app.handlePublishPicker('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'task-publish');
  await app.handle('y');
  const publish = f.requests.filter(r => r.url.pathname === '/tea/test/common/send/teaching/object/info/').pop();
  assert.deepEqual(JSON.parse(publish.options.body), { object_id: 428759, object_type: 1, send_type: 2 });

  // u 催交 -> 确认 -> POST homework_reminder
  await app.handle('u');
  assert.equal(app.confirmAction?.type, 'task-urge');
  await app.handle('y');
  assert.ok(f.requests.some(r => r.url.pathname === '/tea/test/homework_reminder/'));

  // d 删除 -> 确认 -> POST delete?object_type=4
  await app.handle('d');
  assert.equal(app.confirmAction?.type, 'task-delete');
  await app.handle('y');
  const del = f.requests.filter(r => r.url.pathname === '/tea/test/common/delete/resource/').pop();
  assert.equal(del.url.searchParams.get('object_type'), '4');
  assert.deepEqual(JSON.parse(del.options.body), { cls_ids: [] });
});

test('paper assignment scan roster and student detail are read-only from task detail', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true;
  app.page = 'browse';
  app.features = new FeatureStore(f.client);
  app.page = 'browse';
  app.browsePage = 'tasks';
  await setupBrowse(app);
  await app.handle('', { name: 'return' });
  assert.match(app.render(100, 30), /作业详情/);
  await app.handle('z');
  assert.match(app.render(64, 20), /陈雨菲/);
  app.paperScannerProbe = async () => true;
  await app.handleTaskDetail('c');
  assert.match(app.message, /HTTP 可达/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /WebSocket 未验证/);
    assert.match(frame, /c检测/);
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  app.paperScannerProbe = async () => false;
  await app.handleTaskDetail('c');
  assert.match(app.message, /不可达/);
  assert.match(app.message, /未启动扫描/);
  app.paperScanPicker.students = Array.from({ length: 22 }, (_, index) => ({ id: 100 + index, user_id: 100 + index, name: `扫描学生${index + 1}`, complete_num: 1, all_num: 2 }));
  for (let index = 0; index < 21; index++) await app.handleTaskDetail('j');
  let rosterFrame = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(rosterFrame, /扫描学生22/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  app.paperScanPicker.index = 0;
  await app.handle('', { name: 'return' });
  assert.match(app.render(80, 24), /扫描图片页：›?1/);
  await app.handleTaskDetail('v');
  assert.match(app.render(80, 24), /scan\.jpg/);
  await app.handleTaskDetail('v');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assert.doesNotThrow(() => app.render(width, height));
  assert.deepEqual(f.requests.filter(request => request.url.pathname.includes('/no_pad/get_')).map(request => [request.url.pathname, request.options.method]), [
    ['/tea/test/no_pad/get_task_stu/', 'GET'],
    ['/tea/test/no_pad/get_stu_scan_detail/', 'GET'],
  ]);
  const scanCalls = f.requests.filter(request => request.url.pathname.includes('/no_pad/get_'));
  assert.deepEqual(scanCalls.map(request => request.url.searchParams.get('obj_id')), ['432510', '432510']);
  assert.deepEqual(scanCalls.map(request => request.url.searchParams.get('class_id')), ['39834', '39834']);
  await app.handle('b');
  assert.match(app.render(), /扫描学生名单/);
  await app.handle('i');
  await app.handle('1');
  await app.handle('', { name: 'return' });
  assert.match(app.render(64, 20), /扫描识别进度/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assert.doesNotThrow(() => app.render(width, height));
  const batchCall = f.requests.find(request => request.url.pathname === '/tea/test/no_pad/get_scan_stu/');
  assert.equal(batchCall.url.searchParams.get('obj_id'), '432510');
  assert.equal(batchCall.url.searchParams.get('class_id'), '39834');
  assert.equal(batchCall.url.searchParams.get('identifier'), '1');
  await app.handleTaskDetail('', { name: 'tab' });
  let unrecognizedFrame = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(unrecognizedFrame, /未识别 1 项/);
  assert.match(unrecognizedFrame, /未匹配学生/);
  assert.match(unrecognizedFrame, /scan\.example\.invalid/);
  assert.doesNotMatch(unrecognizedFrame, /signature=hidden/);
  assert.equal(f.requests.some(request => request.url.pathname.endsWith('/deal_not_stu_data/')), false);
  for (let index = 0; index < 20; index++) app.paperScanBatch.not_identifyed_stu.push({ user_id: 200 + index, reason: `未识别项${index + 1}` });
  for (let index = 0; index < 20; index++) await app.handleTaskDetail('j');
  unrecognizedFrame = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(unrecognizedFrame, /未识别项20/);
  assert.doesNotMatch(unrecognizedFrame, /signature=hidden/);
  app.paperScanBatch.identifyed_stu = Array.from({ length: 20 }, (_, index) => ({ user_id: index + 1, user_name: `识别学生${index + 1}`, user_img_correction: [] }));
  await app.handleTaskDetail('', { name: 'tab' });
  for (let index = 0; index < 19; index++) await app.handleTaskDetail('j');
  let batchFrame = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(batchFrame, /识别学生20/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  await app.handle('b');
  await app.handle('b');
  assert.match(app.render(), /第二节 原子结构/);
});

test('paper scanner HTTP probe detects a local service and settles offline on connection failure', async () => {
  const server = http.createServer((request, response) => { response.writeHead(503); response.end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const app = new App(new RealStore());
  assert.equal(await app.paperScannerProbe(`http://127.0.0.1:${address.port}`), true, 'a reachable service is detected regardless of HTTP status');
  await new Promise(resolve => server.close(resolve));
  assert.equal(await app.paperScannerProbe(`http://127.0.0.1:${address.port}`), false, 'a closed local service is reported unreachable');
});

test('paper scanner receives images without writes until per-image approval and forces auto-correct off', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true; app.page = 'browse'; app.browsePage = 'tasks'; app.features = new FeatureStore(f.client);
  await setupBrowse(app); await app.handle('', { name: 'return' }); await app.handle('z');
  const sockets = [];
  app.paperScannerWebSocketFactory = (url, options) => {
    assert.equal(url, 'ws://localhost:9000/ws?role=web_5g');
    assert.equal(options.handshakeTimeout, 5000);
    const socket = new EventEmitter(); socket.readyState = 1; socket.close = () => { socket.readyState = 3; socket.emit('close'); };
    sockets.push(socket); return socket;
  };
  const writesBefore = f.requests.filter(request => request.url.pathname === '/tea/test/no_pad/reviced_task_img/').length;
  await app.handleTaskDetail('w');
  assert.equal(app.confirmAction.type, 'paper-scan-start');
  assert.equal(sockets.length, 0);
  await app.handle('y');
  assert.equal(sockets.length, 1);
  const socket = sockets[0]; socket.emit('open');
  socket.emit('message', JSON.stringify({ type: 'new_image', url: 'https://scan.example.invalid/early.jpg' }));
  assert.equal(app.confirmAction, null);
  assert.equal(f.requests.filter(request => request.url.pathname === '/tea/test/no_pad/reviced_task_img/').length, writesBefore);
  socket.emit('message', JSON.stringify({ type: 'connected', ok: true }));
  for (const unsafeUrl of [
    'http://127.0.0.1/secret', 'http://10.0.0.1/secret', 'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/secret', 'https://printer.local/page.jpg', 'https://host.internal/page.jpg',
    'https://localhost./page.jpg', 'file:///etc/passwd',
  ]) {
    socket.emit('message', JSON.stringify({ type: 'new_image', url: unsafeUrl }));
    assert.equal(app.confirmAction, null, `${unsafeUrl} is rejected`);
  }
  socket.emit('message', JSON.stringify({ type: 'new_image', url: 'https://scan.example.invalid/page-1.jpg?sig=private' }));
  assert.equal(app.confirmAction.type, 'paper-scan-image-register');
  assert.match(app.message, /scan\.example\.invalid/);
  assert.equal(f.requests.filter(request => request.url.pathname === '/tea/test/no_pad/reviced_task_img/').length, writesBefore);
  await app.handle('n');
  assert.equal(app.confirmAction, null);
  assert.equal(app.paperScannerSession.pendingImage, null);
  socket.emit('message', JSON.stringify({ type: 'new_image', url: 'https://scan.example.invalid/page-2.jpg' }));
  await app.handle('y');
  const registration = f.requests.filter(request => request.url.pathname === '/tea/test/no_pad/reviced_task_img/').at(-1);
  assert.deepEqual(JSON.parse(registration.options.body), {
    obj_id: 432510, class_id: 39834, img_url_list: ['https://scan.example.invalid/page-2.jpg'],
    correct_display_6: 0, identifier: app.paperScannerSession.identifier,
  });
  assert.equal(app.paperScannerSession.registered, 1);
  socket.emit('message', JSON.stringify({ type: 'upload_finish' }));
  assert.equal(app.paperScannerSession.uploadFinished, true);
  const writesAfterFinish = f.requests.filter(request => request.url.pathname === '/tea/test/no_pad/reviced_task_img/').length;
  socket.emit('message', JSON.stringify({ type: 'new_image', url: 'https://scan.example.invalid/after-finish.jpg' }));
  assert.equal(app.confirmAction, null, 'images arriving after upload_finish are ignored');
  assert.equal(f.requests.filter(request => request.url.pathname === '/tea/test/no_pad/reviced_task_img/').length, writesAfterFinish);
  await app.handleTaskDetail('q');
  assert.equal(app.paperScannerSocket, null);
  assert.equal(app.paperScannerSession, null);
  await app.handleTaskDetail('i');
  assert.equal(app.paperScanBatchView, true);
  const batchQuery = f.requests.filter(request => request.url.pathname === '/tea/test/no_pad/get_scan_stu/').at(-1);
  assert.equal(batchQuery.url.searchParams.get('identifier'), registration.options.body && JSON.parse(registration.options.body).identifier);
  assert.equal(batchQuery.url.searchParams.get('obj_id'), '432510');
  assert.equal(batchQuery.url.searchParams.get('class_id'), '39834');
  app.paperScanPicker = null;
  app.taskDetail.row = { rs_id: 999001, class_id: 39834 };
  await app.handleTaskDetail('z');
  await app.handleTaskDetail('i');
  assert.equal(app.paperScanBatchView, false, 'a different task must not auto-query the previous task batch');
  assert.equal(app.paperScanIdentifierInput, null);
});

test('paper scanner start and per-image confirmations stay within supported terminal sizes', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true; app.page = 'browse'; app.browsePage = 'tasks'; app.features = new FeatureStore(f.client);
  await setupBrowse(app); await app.handle('', { name: 'return' }); await app.handle('z');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.equal(frame.split('\r\n').length, height - 1);
    assert.ok(frame.split('\r\n').every(line => textWidth(line) <= width - 1));
  }
  app.paperScannerWebSocketFactory = () => {
    const socket = new EventEmitter(); socket.readyState = 1; socket.close = () => { socket.readyState = 3; socket.emit('close'); };
    return socket;
  };
  await app.handleTaskDetail('w');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /w启动本机扫描接收/);
    assert.equal(frame.split('\r\n').length, height - 1);
    assert.ok(frame.split('\r\n').every(line => textWidth(line) <= width - 1));
  }
  await app.handle('y');
  const socket = app.paperScannerSocket;
  socket.emit('message', JSON.stringify({ type: 'connected', ok: true }));
  socket.emit('message', JSON.stringify({ type: 'new_image', url: 'https://scan.example.invalid/one.jpg' }));
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /确认登记/);
    assert.equal(frame.split('\r\n').length, height - 1);
    assert.ok(frame.split('\r\n').every(line => textWidth(line) <= width - 1));
  }
  app.closePaperScanner();
});

test('paper scanner uncertain image registration locks the scan session against another write', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true; app.page = 'browse'; app.browsePage = 'tasks'; app.features = new FeatureStore(f.client);
  await setupBrowse(app); await app.handle('', { name: 'return' }); await app.handle('z');
  const socket = new EventEmitter(); socket.readyState = 1; socket.close = () => { socket.readyState = 3; socket.emit('close'); };
  app.paperScannerWebSocketFactory = () => socket;
  const originalRequest = f.client.request.bind(f.client);
  f.client.request = async (path, options) => {
    if (path === '/tea/test/no_pad/reviced_task_img/') { const error = new Error('unknown'); error.uncertain = true; throw error; }
    return originalRequest(path, options);
  };
  await app.handleTaskDetail('w'); await app.handle('y');
  socket.emit('message', JSON.stringify({ type: 'connected', ok: true }));
  socket.emit('message', JSON.stringify({ type: 'new_image', url: 'https://scan.example.invalid/page.jpg' }));
  await app.handle('y');
  assert.equal(app.paperScannerUncertain, true);
  const writes = f.requests.filter(request => request.url.pathname === '/tea/test/no_pad/reviced_task_img/').length;
  assert.equal(app.paperScannerSocket, null);
  assert.equal(app.paperScannerSession, null);
  socket.emit('message', JSON.stringify({ type: 'new_image', url: 'https://scan.example.invalid/next.jpg' }));
  assert.equal(app.confirmAction, null);
  await app.handleTaskDetail('w');
  assert.match(app.message, /结果未知/);
  assert.equal(f.requests.filter(request => request.url.pathname === '/tea/test/no_pad/reviced_task_img/').length, writes);
  app.closePaperScanner();
});

test('paper scanner handles synchronous WebSocket construction failure without opening a session', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true; app.page = 'browse'; app.browsePage = 'tasks'; app.features = new FeatureStore(f.client);
  await setupBrowse(app); await app.handle('', { name: 'return' }); await app.handle('z');
  app.paperScannerWebSocketFactory = () => { throw new Error('connection refused'); };
  await app.handleTaskDetail('w');
  await app.handle('y');
  assert.match(app.message, /connection refused/);
  assert.equal(app.paperScannerSocket, null);
  assert.equal(app.paperScannerSession, null);
  assert.equal(app.confirmAction, null);
  assert.equal(f.requests.some(request => request.url.pathname === '/tea/test/no_pad/reviced_task_img/'), false);
});

test('paper scan reparsing requires explicit confirmation, exact IDs, and blocks repeated requests', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true;
  app.features = new FeatureStore(f.client);
  app.page = 'browse';
  app.taskDetail = { row: { rs_id: 432510, class_id: 39834 } };
  app.paperScanPicker = { students: [{ id: 101, user_id: 101, name: '陈雨菲' }], index: 0 };
  app.paperScanDetail = { user_id: 101 };
  await app.handle('r');
  assert.equal(f.requests.some(item => item.url.pathname === '/tea/test/no_pad/reparse_answer/'), false);
  assert.match(app.message, /确认重新解析/);
  assert.equal(app.confirmAction.type, 'paper-scan-reparse');
  await app.handle('n');
  assert.equal(f.requests.some(item => item.url.pathname === '/tea/test/no_pad/reparse_answer/'), false);
  await app.handle('r');
  await app.handle('y');
  const call = f.requests.find(item => item.url.pathname === '/tea/test/no_pad/reparse_answer/');
  assert.deepEqual(Object.fromEntries(['obj_id', 'class_id', 'stu_id'].map(key => [key, call.url.searchParams.get(key)])), { obj_id: '432510', class_id: '39834', stu_id: '101' });
  assert.match(app.message, /不自动轮询或重试/);
  await app.handle('r');
  assert.equal(f.requests.filter(item => item.url.pathname === '/tea/test/no_pad/reparse_answer/').length, 1);
});

test('paper scan answer deletion requires confirmation, exact payload and refreshed roster', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true;
  app.page = 'browse';
  app.features = new FeatureStore(f.client);
  app.taskDetail = { row: { rs_id: 432510, class_id: 39834 } };
  app.paperScanPicker = { students: [{ user_id: 101, id: 101, name: '陈雨菲' }], index: 0 };
  app.paperScanDetail = { user_id: 101, student_name: '陈雨菲' };
  await app.handleTaskDetail('d');
  assert.equal(app.confirmAction.type, 'paper-scan-delete');
  assert.equal(f.requests.some(item => item.url.pathname.endsWith('/del_stu_answer/')), false);
  await app.handle('n');
  assert.equal(f.requests.some(item => item.url.pathname.endsWith('/del_stu_answer/')), false);
  await app.handleTaskDetail('d');
  await app.handle('y');
  const deletion = f.requests.find(item => item.url.pathname.endsWith('/del_stu_answer/'));
  assert.deepEqual(JSON.parse(deletion.options.body), { obj_id: 432510, class_id: 39834, stu_id: 101 });
  assert.equal(f.requests.filter(item => item.url.pathname.endsWith('/get_task_stu/')).length, 1);
  assert.equal(app.paperScanDetail, null);
  assert.equal(app.features.paperScanDeletedStudents.has('432510:39834:101'), true);
  await app.handleTaskDetail('d');
  assert.equal(f.requests.filter(item => item.url.pathname.endsWith('/del_stu_answer/')).length, 1);
});

test('paper scan answer deletion locks writes after an uncertain response', async () => {
  const { ApiError } = require('../api');
  let calls = 0;
  const features = new FeatureStore({ request: async () => { calls++; const error = new ApiError('unknown'); error.uncertain = true; throw error; } });
  await assert.rejects(features.deletePaperScanStudent({ objectId: 1, classId: 2, studentId: 3 }), /unknown/);
  await assert.rejects(features.deletePaperScanStudent({ objectId: 1, classId: 2, studentId: 4 }), /未知/);
  assert.equal(calls, 1);
});

test('paper scan answer save preserves confirmed question fields and locks uncertain retries', async () => {
  const requests = [];
  const features = new FeatureStore({ request: async (path, options) => { requests.push({ path, options }); return {}; } });
  const answers = [
    { q_id: 8, ask_list: [{ ask_id: 88, user_answer: '原小问答案' }], user_answer: '修改后的答案', points: [{ page_id: 1 }] },
    { q_id: 9, user_answer: { image_url: 'https://example.invalid/answer.jpg' }, ask_list: [{ ask_id: 99, user_score: 3 }] },
  ];
  await features.savePaperScanStudentAnswers({ objectId: 432510, classId: 39834, studentId: 101, answers });
  assert.equal(requests[0].path, '/tea/test/no_pad/resave_stu_answer/');
  assert.deepEqual(requests[0].options.body, {
    stu_id: 101, obj_id: 432510, class_id: 39834,
    q_list: [
      { q_id: 8, ask_list: [{ ask_id: 88, user_answer: '原小问答案' }], user_answer: '修改后的答案' },
      { q_id: 9, user_answer: { image_url: 'https://example.invalid/answer.jpg' }, ask_list: [{ ask_id: 99, user_score: 3 }] },
    ],
  });
  assert.equal(requests[0].options.writeIntent, true);
  await assert.rejects(features.savePaperScanStudentAnswers({ objectId: 432510, classId: 39834, studentId: 101, answers }), /已请求保存/);

  let calls = 0;
  const uncertain = new FeatureStore({ request: async () => { calls++; const error = new Error('unknown'); error.uncertain = true; throw error; } });
  await assert.rejects(uncertain.savePaperScanStudentAnswers({ objectId: 1, classId: 2, studentId: 3, answers: [{ q_id: 4, user_answer: 'x' }] }), error => error.uncertain);
  await assert.rejects(uncertain.savePaperScanStudentAnswers({ objectId: 1, classId: 2, studentId: 3, answers: [{ q_id: 4, user_answer: 'x' }] }), /结果未知/);
  await assert.rejects(uncertain.deletePaperScanStudent({ objectId: 1, classId: 2, studentId: 3 }), /保存结果未知/);
  await assert.rejects(uncertain.reparsePaperScanStudent({ objectId: 1, classId: 2, studentId: 3 }), /保存结果未知/);
  assert.equal(calls, 1);

  const inFlightSave = new FeatureStore({ request: async () => ({}) });
  inFlightSave.paperScanAnswerWrites.add('432510:39834:101');
  await assert.rejects(inFlightSave.deletePaperScanStudent({ objectId: 432510, classId: 39834, studentId: 101 }), /扫描作答已请求保存/);
  await assert.rejects(inFlightSave.reparsePaperScanStudent({ objectId: 432510, classId: 39834, studentId: 101 }), /扫描作答已请求保存/);
  await inFlightSave.deletePaperScanStudent({ objectId: 432510, classId: 39834, studentId: 102 });
  await inFlightSave.reparsePaperScanStudent({ objectId: 432510, classId: 39834, studentId: 103 });
});

test('paper scan answer save blocks concurrent duplicate submissions', async () => {
  let release;
  let calls = 0;
  const features = new FeatureStore({ request: async () => {
    calls++;
    await new Promise(resolve => { release = resolve; });
    return {};
  } });
  const params = { objectId: 41, classId: 42, studentId: 43, answers: [{ q_id: 44, user_answer: '答案' }] };
  const first = features.savePaperScanStudentAnswers(params);
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(features.savePaperScanStudentAnswers(params), /正在提交/);
  assert.equal(calls, 1);
  release();
  await first;
  assert.equal(features.paperScanAnswerWritePending.size, 0);
});

test('paper scan student assignment follows the captured body and locks unknown batch writes', async () => {
  const calls = [];
  const features = new FeatureStore({ request: async (path, options) => { calls.push({ path, options }); return {}; } });
  const students = [
    { id: 101, name: '陈雨菲', pages: 2, graded: false, other_info: {}, images: [] },
    { id: 102, name: '周同学', pages: 1, graded: true, other_info: {}, images: [] },
  ];
  await features.assignPaperScanStudents({ objectId: 432510, classId: 39834, identifier: 'batch-a', students });
  assert.equal(calls[0].path, '/tea/test/no_pad/deal_not_stu_data/');
  assert.deepEqual(calls[0].options.body, {
    obj_id: 432510, class_id: 39834,
    page_info: [students[0]], correct_display_6: 0, identifier: 'batch-a',
  });
  assert.equal(calls[0].options.writeIntent, true);
  await assert.rejects(features.assignPaperScanStudents({ objectId: 432510, classId: 39834, identifier: 'batch-a', students }), /已提交指派/);
  await assert.rejects(features.assignPaperScanStudents({ objectId: 1, classId: 2, students: [{ id: 1, pages: 1, graded: true }] }), /没有待提交的未批改/);

  let requests = 0;
  const uncertain = new FeatureStore({ request: async () => { requests++; const error = new Error('timeout'); error.uncertain = true; throw error; } });
  await assert.rejects(uncertain.assignPaperScanStudents({ objectId: 1, classId: 2, identifier: 'x', students: [{ id: 7, pages: 1 }] }), error => error.uncertain);
  await assert.rejects(uncertain.assignPaperScanStudents({ objectId: 1, classId: 2, identifier: 'x', students: [{ id: 8, pages: 1 }] }), /结果未知/);
  assert.equal(await uncertain.assignPaperScanStudents({ objectId: 1, classId: 2, identifier: 'y', students: [{ id: 9, pages: 1 }] }).catch(error => error.uncertain ? 'uncertain' : false), 'uncertain');
  assert.equal(requests, 2);

  let release;
  const pending = new FeatureStore({ request: () => new Promise(resolve => { release = resolve; }) });
  const inFlight = pending.assignPaperScanStudents({ objectId: 3, classId: 4, identifier: 'z', students: [{ id: 10, pages: 1 }] });
  await assert.rejects(pending.assignPaperScanStudents({ objectId: 3, classId: 4, identifier: 'z', students: [{ id: 11, pages: 1 }] }), /正在提交/);
  release({});
  await inFlight;
});

test('paper scan unrecognized pages require explicit per-item mapping and confirmation', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true;
  app.page = 'browse';
  app.features = new FeatureStore(f.client);
  app.taskDetail = { row: { rs_id: 432510, class_id: 39834 }, detail: {} };
  await app.handleTaskDetail('z');
  await app.handleTaskDetail('i');
  await app.handleTaskDetail('1');
  await app.handleTaskDetail('', { name: 'enter' });
  app.paperScanBatch.not_identifyed_stu.push({ user_id: 0, reason: '未匹配学生', user_img_correction: [{ page: 2, img_url: 'https://scan.example.invalid/second.jpg' }] });
  await app.handleTaskDetail('', { name: 'tab' });
  await app.handleTaskDetail('m');
  assert.match(app.message, /陈雨菲/);
  await app.handleTaskDetail('a');
  assert.match(app.message, /还有 1 项/);
  await app.handleTaskDetail('j');
  await app.handleTaskDetail('m');
  await app.handleTaskDetail('a');
  assert.equal(app.confirmAction.type, 'paper-scan-assign');
  assert.match(app.message, /自动批改关闭/);
  assert.match(app.render(64, 20), /确认扫描学生指派/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  await app.handle('n');
  assert.equal(f.requests.some(request => request.url.pathname.endsWith('/deal_not_stu_data/')), false);

  await app.handleTaskDetail('a');
  await app.handle('y');
  await new Promise(resolve => setTimeout(resolve, 0));
  const call = f.requests.find(request => request.url.pathname.endsWith('/deal_not_stu_data/'));
  const submitted = JSON.parse(call.options.body);
  assert.equal(submitted.obj_id, 432510);
  assert.equal(submitted.class_id, 39834);
  assert.equal(submitted.correct_display_6, 0);
  assert.equal(submitted.identifier, '1');
  assert.deepEqual(submitted.page_info.map(({ id, name, graded, other_info }) => ({ id, name, graded, other_info })), [{ id: 101, name: '陈雨菲', graded: false, other_info: {} }]);
  assert.deepEqual(submitted.page_info[0].images, [
    { page: 1 },
    { img_url: 'https://scan.example.invalid/page.jpg?signature=hidden' },
    { page: 2, img_url: 'https://scan.example.invalid/second.jpg' },
    { img_url: 'https://scan.example.invalid/page.jpg?signature=hidden' },
    { page: 2, img_url: 'https://scan.example.invalid/second.jpg' },
  ]);
  assert.deepEqual({ ...submitted, page_info: undefined }, {
    obj_id: 432510, class_id: 39834,
    page_info: undefined, correct_display_6: 0, identifier: '1',
  });
  assert.match(app.message, /请求已响应/);
  assert.equal(f.requests.filter(request => request.url.pathname.endsWith('/deal_not_stu_data/')).length, 1);
});

test('paper scan page assignment preserves the web zero-image versus missing-image distinction', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true; app.page = 'browse'; app.features = new FeatureStore(f.client);
  app.taskDetail = { row: { rs_id: 432510, class_id: 39834 }, detail: {} };
  await app.handleTaskDetail('z');
  await app.handleTaskDetail('i');
  await app.handleTaskDetail('1');
  await app.handleTaskDetail('', { name: 'enter' });
  app.paperScanBatch.identifyed_stu = [{ user_id: 101, user_name: '陈雨菲', user_img_correction: [], status: 0 }];
  app.paperScanBatch.not_identifyed_stu = [
    { reason: '未匹配学生', user_img_correction: [] },
    { reason: '未匹配学生' },
  ];
  await app.handleTaskDetail('', { name: 'tab' });
  await app.handleTaskDetail('m');
  await app.handleTaskDetail('j');
  await app.handleTaskDetail('m');
  await app.handleTaskDetail('a');
  assert.equal(app.confirmAction.type, 'paper-scan-assign');
  const student = app.confirmAction.params.students.find(item => item.id === 101);
  assert.equal(student.pages, 1);
  assert.deepEqual(student.images, []);
});

test('paper scan answer edit requires verified text structure, confirmation, and does not edit scores', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true; app.page = 'browse'; app.browsePage = 'tasks';
  app.features = new FeatureStore(f.client);
  app.taskDetail = { row: { rs_id: 432510, class_id: 39834 } };
  app.paperScanDetail = {
    user_id: 101,
    user_answer: [{ q_id: 8, q_no: 1, user_answer: '旧答案', ask_list: [{ ask_id: 88, user_score: 1 }], points: [{ page_id: 1 }] }],
  };
  await app.handleTaskDetail('e');
  assert.equal(app.paperScanAnswerEdit.value, '旧答案');
  await app.handleTaskDetail('新');
  await app.handleTaskDetail('', { name: 'enter' });
  assert.equal(app.confirmAction.type, 'paper-scan-answer-save');
  assert.equal(f.requests.some(item => item.url.pathname.endsWith('/resave_stu_answer/')), false);
  await app.handle('y');
  const request = f.requests.find(item => item.url.pathname.endsWith('/resave_stu_answer/'));
  assert.deepEqual(JSON.parse(request.options.body), {
    stu_id: 101, obj_id: 432510, class_id: 39834,
    q_list: [{ q_id: 8, q_no: 1, user_answer: '旧答案新', ask_list: [{ ask_id: 88, user_score: 1 }] }],
  });
  assert.match(app.message, /回读核对一致/);
  await app.handleTaskDetail('e');
  assert.equal(app.paperScanAnswerEdit.value, '旧答案新');
  await app.handleTaskDetail('二');
  await app.handleTaskDetail('', { name: 'enter' });
  assert.equal(app.confirmAction.type, 'paper-scan-answer-save');
  await app.handle('y');
  assert.equal(f.requests.filter(item => item.url.pathname.endsWith('/resave_stu_answer/')).length, 2);
  assert.match(app.message, /回读核对一致/);

  app.paperScanAnswerVerificationRequired = true;
  await app.handleTaskDetail('e');
  assert.equal(app.paperScanAnswerEdit, null);
  assert.match(app.message, /待核对/);
  await app.handleTaskDetail('r');
  assert.match(app.message, /核对未完成/);

  app.paperScanAnswerVerificationRequired = false;
  app.paperScanDetail.user_answer = [{ q_id: 9, answer: '未确认的别名' }];
  await app.handleTaskDetail('e');
  assert.equal(app.paperScanAnswerEdit, null);
});

test('paper scan image replacement uploads, confirms full q_list save, then verifies server readback', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true; app.page = 'browse'; app.browsePage = 'tasks';
  app.features = new FeatureStore(f.client);
  app.taskDetail = { row: { rs_id: 432510, class_id: 39834 } };
  app.paperScanDetail = { user_id: 101, user_answer: [{ q_id: 8, q_no: 1, ask_list: [{ ask_id: 88, display: 6, user_answer: 'old' }, { ask_id: 89, display: 1, user_score: 1 }] }] };
  let uploaded = 0;
  app.features.uploadPaperScanAnswerImage = async (filePath, { clientFactory } = {}) => {
    assert.equal(filePath, '/tmp/answer.png');
    const { uploadScanAnswerImage } = require('../oss-upload');
    const dir = await require('node:fs/promises').mkdtemp(require('node:path').join(require('node:os').tmpdir(), 'scan-e2e-'));
    try {
      const path = require('node:path');
      const fs = require('node:fs/promises');
      const local = path.join(dir, 'answer.png');
      await fs.writeFile(local, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]));
      uploaded++;
      return await uploadScanAnswerImage({ endpoint: 'oss-cn-beijing.aliyuncs.com', accesskeyid: 'id', accesskeysecret: 'secret', securitytoken: 'token', bucket: 'gxketang', oss_cdn: 'https://file.5gzhike.com/' }, local, { now: 123, clientFactory: () => ({ multipartUpload: async key => ({ name: key, res: { statusCode: 200 } }) }) });
    } finally { await require('node:fs/promises').rm(dir, { recursive: true, force: true }); }
  };
  await app.handleTaskDetail('i');
  for (const char of '/tmp/answer.png') await app.handleTaskDetail(char);
  await app.handleTaskDetail('', { name: 'enter' });
  assert.equal(uploaded, 1);
  assert.equal(app.confirmAction.type, 'paper-scan-answer-save');
  assert.equal(f.requests.some(item => item.url.pathname.endsWith('/resave_stu_answer/')), false);
  await app.handle('y');
  const save = f.requests.find(item => item.url.pathname.endsWith('/resave_stu_answer/'));
  assert.deepEqual(JSON.parse(save.options.body).q_list[0].ask_list, [
    { ask_id: 88, display: 6, user_answer: 'https://file.5gzhike.com/public_easy_mark/scan/123_answer.png' },
    { ask_id: 89, display: 1, user_score: 1 },
  ]);
  assert.match(app.message, /回读核对一致/);
});

test('paper scan image uploader requests type-2 OSS credentials and uses the injected multipart client', async () => {
  const { mkdtemp, writeFile, rm } = require('node:fs/promises');
  const path = require('node:path');
  const os = require('node:os');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'scan-token-'));
  try {
    const imagePath = path.join(dir, 'answer.jpg');
    await writeFile(imagePath, Buffer.from([0xff, 0xd8, 1, 0xff, 0xd9]));
    const calls = [];
    const client = { request: async (route, options) => { calls.push({ route, options }); return { endpoint: 'oss-cn-beijing.aliyuncs.com', accesskeyid: 'id', accesskeysecret: 'secret', securitytoken: 'token', bucket: 'gxketang', oss_cdn: 'https://file.5gzhike.com/' }; } };
    const features = new FeatureStore(client);
    let multipartKey = '';
    const result = await features.uploadPaperScanAnswerImage(imagePath, { clientFactory: credentials => {
      assert.equal(credentials.bucket, 'gxketang');
      return { multipartUpload: async key => { multipartKey = key; return { name: key, res: { statusCode: 200 } }; } };
    } });
    assert.deepEqual(calls, [{ route: '/public/get_oss_token/', options: { publicApi: true, params: { type: 2 } } }]);
    assert.match(multipartKey, /^public_easy_mark\/scan\/[0-9]+_answer\.jpg$/);
    assert.equal(result, `https://file.5gzhike.com/${multipartKey}`);
    assert.equal(features.paperScanImageUploadUncertain, false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('paper scan scoring edit follows web score/rate bounds, confirms, saves and verifies the full q_list', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true; app.page = 'browse'; app.browsePage = 'tasks'; app.onChange = () => {};
  app.features = new FeatureStore(f.client);
  app.taskDetail = { row: { rs_id: 432510, class_id: 39834 } };
  app.paperScanDetail = { user_id: 101, user_answer: [{ q_id: 8, q_no: 1, user_answer: '答案', points: [{ page_id: 1 }], ask_list: [{ ask_id: 88, score: 5, user_score: 2, status: 3 }] }] };
  app.features.loadPaperScanStudentDetail = async () => ({ user_id: 101, user_answer: [{ q_id: 8, q_no: 1, user_answer: '答案', ask_list: [{ ask_id: 88, score: 5, user_score: 5, status: 1 }] }] });
  await app.handleTaskDetail('s');
  assert.equal(app.paperScanScoreEdit.value, '2');
  await app.handleTaskDetail('', { name: 'backspace' });
  await app.handleTaskDetail('9');
  await app.handleTaskDetail('', { name: 'enter' });
  assert.equal(app.confirmAction.type, 'paper-scan-answer-save');
  assert.equal(f.requests.some(item => item.url.pathname.endsWith('/resave_stu_answer/')), false);
  await app.handle('y');
  const request = f.requests.find(item => item.url.pathname.endsWith('/resave_stu_answer/'));
  assert.deepEqual(JSON.parse(request.options.body), { stu_id: 101, obj_id: 432510, class_id: 39834, q_list: [{ q_id: 8, q_no: 1, user_answer: '答案', ask_list: [{ ask_id: 88, score: 5, user_score: '5', status: 1 }] }] });
  assert.equal(app.paperScanAnswerVerificationRequired, false);
  assert.match(app.message, /回读核对一致/);

  app.paperScanDetail.user_answer[0].ask_list = [{ ask_id: 89, scoring_rate: 20, status: 3 }];
  app.paperScanAnswerVerificationRequired = false;
  app.features.paperScanAnswerWrites.clear();
  await app.handleTaskDetail('s');
  assert.equal(app.paperScanScoreEdit.rate, true);
  for (const character of '120') await app.handleTaskDetail(character);
  await app.handleTaskDetail('', { name: 'enter' });
  assert.equal(app.confirmAction.params.answers[0].ask_list[0].scoring_rate, '100');
  assert.equal(app.confirmAction.params.answers[0].ask_list[0].status, 1);
});

test('uncertain paper scan score write locks further answer or score saves for that student', async () => {
  const f = fixture();
  const features = new FeatureStore(f.client);
  f.client.request = async () => { const error = new Error('socket closed'); error.uncertain = true; throw error; };
  const answers = [{ q_id: 8, ask_list: [{ ask_id: 88, score: 5, user_score: '4', status: 3 }] }];
  await assert.rejects(features.savePaperScanStudentAnswers({ objectId: 432510, studentId: 101, classId: 39834, answers }), /socket closed/);
  await assert.rejects(features.savePaperScanStudentAnswers({ objectId: 432510, studentId: 101, classId: 39834, answers }), /结果未知/);
  assert.equal(features.paperScanAnswerWriteUncertain.has('432510:39834:101'), true);
});

test('paper scan correction progress uses the confirmed endpoint and only updates matched students', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true;
  app.page = 'browse';
  app.features = new FeatureStore(f.client);
  app.taskDetail = { row: { rs_id: 432510, class_id: 39834 } };
  app.paperScanPicker = { students: [{ user_id: 101, id: 101, name: '陈雨菲', complete_num: 0, all_num: 0 }], index: 0 };
  await app.handleTaskDetail('g');
  const request = f.requests.find(item => item.url.pathname === '/tea/test/no_pad/refresh_correct_result/');
  assert.deepEqual(Object.fromEntries(['obj_id', 'class_id'].map(key => [key, request.url.searchParams.get(key)])), { obj_id: '432510', class_id: '39834' });
  assert.equal(app.paperScanPicker.students[0].complete_num, 3);
  assert.equal(app.paperScanPicker.students[0].all_num, 5);
  assert.match(app.message, /扫描批改进度 1\/2/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /扫描批改进度/);
    assert.match(frame, /陈雨菲.*3\/5/);
    assert.equal(frame.split('\r\n').length, height - 1);
    assert.ok(frame.split('\r\n').every(line => textWidth(line) <= width - 1));
  }
  await app.handleTaskDetail('r');
  assert.equal(f.requests.filter(item => item.url.pathname === '/tea/test/no_pad/refresh_correct_result/').length, 2);
  await app.handleTaskDetail('g');
  assert.equal(app.paperCorrectionProgressView, false);
});

test('paper scan correction progress accepts the web empty-progress response and rejects malformed student rows', async () => {
  const f = fixture();
  const features = new FeatureStore(f.client);
  f.client.request = async () => ({ complete_num: 0, all_num: 0 });
  assert.deepEqual(await features.loadPaperCorrectionProgress({ objectId: 432510, classId: 39834 }), { complete_num: 0, all_num: 0 });
  f.client.request = async () => ({ complete_num: 1, all_num: 2, stu_data: {} });
  await assert.rejects(features.loadPaperCorrectionProgress({ objectId: 432510, classId: 39834 }), /stu_data 格式/);
});

test('paper scan correction progress view handles an empty stu_data response', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true;
  app.page = 'browse';
  app.features = new FeatureStore(f.client);
  app.taskDetail = { row: { rs_id: 432510, class_id: 39834 } };
  app.paperScanPicker = { students: [{ user_id: 101, id: 101, name: '陈雨菲', complete_num: 0, all_num: 0 }], index: 0 };
  f.client.request = async () => ({ complete_num: 0, all_num: 0 });
  await app.handleTaskDetail('g');
  assert.match(app.message, /扫描批改进度 0\/0/);
  assert.equal(app.paperScanPicker.students[0].complete_num, 0);
  assert.match(app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, ''), /陈雨菲.*0\/0/);
});

test('paper scan deletion keeps successful response locked until roster refresh succeeds', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true;
  app.page = 'browse';
  app.features = new FeatureStore(f.client);
  app.taskDetail = { row: { rs_id: 432510, class_id: 39834 } };
  app.paperScanPicker = { students: [{ user_id: 101, id: 101, name: '陈雨菲' }], index: 0 };
  app.paperScanDetail = { user_id: 101, student_name: '陈雨菲' };
  let failRefresh = true;
  const loadStudents = app.features.loadPaperScanStudents.bind(app.features);
  app.features.loadPaperScanStudents = async params => {
    if (failRefresh) { failRefresh = false; throw new Error('refresh failed'); }
    return loadStudents(params);
  };
  await app.handleTaskDetail('d');
  await app.handle('y');
  assert.match(app.message, /名单刷新失败/);
  assert.equal(app.paperScanDeleteRefreshRequired.studentId, 101);
  await app.handleTaskDetail('d');
  assert.match(app.message, /按 r 重读名单/);
  assert.equal(f.requests.filter(item => item.url.pathname.endsWith('/del_stu_answer/')).length, 1);
  await app.handleTaskDetail('r');
  assert.equal(app.paperScanDeleteRefreshRequired, null);
  assert.match(app.message, /名单已刷新/);
  assert.equal(f.requests.filter(item => item.url.pathname.endsWith('/get_task_stu/')).length, 1);
});

test('paper scan parse results are manually queried and classified using the web status codes', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true;
  app.page = 'browse';
  app.features = new FeatureStore(f.client);
  app.taskDetail = { row: { id: 432510, rs_id: 432510, class_id: 39834, name: '扫描作业' }, detail: {} };
  app.paperScanPicker = { students: [], index: 0 };
  await app.handleTaskDetail('p');
  const request = f.requests.find(item => item.url.pathname === '/tea/test/no_pad/refresh_parse_result/');
  assert.deepEqual(Object.fromEntries(['obj_id', 'class_id'].map(key => [key, request.url.searchParams.get(key)])), { obj_id: '432510', class_id: '39834' });
  assert.equal(app.paperParseResultsView, true);
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /陈雨菲 · 成功/);
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /周同学 · 失败/);
  app.features.paperParseResults = Array.from({ length: 20 }, (_, index) => ({ user_id: index + 1, user_name: `解析学生${index + 1}`, status: index % 3 === 0 ? 5 : 4 }));
  for (let index = 0; index < 19; index++) await app.handleTaskDetail('j');
  let parseFrame = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(parseFrame, /解析学生20/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  await app.handleTaskDetail('r');
  assert.equal(f.requests.filter(item => item.url.pathname === '/tea/test/no_pad/refresh_parse_result/').length, 2);
  await app.handleTaskDetail('p');
  assert.equal(app.paperParseResultsView, false);
});

test('paper scan detail carries the selected web user_id and refuses reparse without it', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true;
  app.features = new FeatureStore(f.client);
  app.page = 'browse';
  app.taskDetail = { row: { rs_id: 432510, class_id: 39834 } };
  app.paperScanPicker = { students: [{ user_id: 101, name: '陈雨菲' }], index: 0 };
  await app.handleTaskDetail('', { name: 'return' });
  assert.equal(app.paperScanDetail.user_id, 101);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /已完成题数：2 \/ 5/);
    assert.match(frame, /扫描图片页：›?1/);
    assert.equal(frame.split('\r\n').length, height - 1);
  }
  await app.handleTaskDetail('v');
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /user_answer/);
  await app.handleTaskDetail('v');
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /已完成题数：2 \/ 5/);
  await app.handleTaskDetail('r');
  assert.equal(app.confirmAction.params.studentId, 101);
  app.confirmAction = null;
  app.paperScanPicker = null;
  app.paperScanDetail = {};
  await app.handleTaskDetail('r');
  assert.match(app.message, /缺少网页重新解析所需 user_id/);
  assert.equal(f.requests.some(item => item.url.pathname === '/tea/test/no_pad/reparse_answer/'), false);
});

test('paper scan answer summary scrolls on narrow terminals without hiding the progress fields', async () => {
  const app = new App(fixture().store);
  app.live = true;
  app.page = 'browse';
  app.browsePage = 'tasks';
  app.taskDetail = { row: { rs_id: 432510, class_id: 39834 } };
  app.paperScanDetail = {
    user_id: 101, student_name: '陈雨菲', complete_num: 8, all_num: 12,
    img_info: [{ page: 1, image_url: 'https://example.invalid/signed-token' }],
    user_answer: Array.from({ length: 12 }, (_, index) => ({ q_no: index + 1, answer: `答案${index + 1}` })),
  };
  let frame = app.render(64, 22).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(frame, /已完成题数：8 \/ 12/);
  assert.match(frame, /扫描图片页：›?1 · example.invalid/);
  assert.doesNotMatch(frame, /signed-token/);
  assert.match(frame, /第 1 题/);
  await app.handleTaskDetail('', { name: 'down' });
  frame = app.render(64, 22).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(frame, /第 2 题/);
  assert.equal(frame.split('\r\n').length, 21);
  assert.ok(frame.split('\r\n').every(line => require('../ui').textWidth(line) <= 63));
});

test('paper scan detail selects and opens or copies only sanitized HTTPS image URLs', async () => {
  const app = new App(fixture().store);
  app.live = true;
  app.page = 'browse';
  app.browsePage = 'tasks';
  app.taskDetail = { row: { rs_id: 432510, class_id: 39834 } };
  app.paperScanDetail = {
    user_id: 101,
    img_info: [
      { page: 1, image_url: 'https://files.example.invalid/one.jpg?signature=private#fragment' },
      { page: 2, image_url: 'http://files.example.invalid/two.jpg' },
    ],
    user_answer: [{ q_no: 1, answer: 'A' }, { q_no: 2, answer: 'B' }],
  };
  const opened = [];
  const copied = [];
  app.openExternal = value => opened.push(value);
  app.copyText = value => copied.push(value);
  await app.handleTaskDetail('o');
  assert.deepEqual(opened, ['https://files.example.invalid/one.jpg']);
  await app.handleTaskDetail(']');
  assert.equal(app.paperScanImageIndex, 1);
  assert.equal(app.paperScanAnswerIndex, 0);
  await app.handleTaskDetail('c');
  assert.deepEqual(copied, []);
  assert.match(app.message, /可信 HTTPS/);
  await app.handleTaskDetail('[');
  await app.handleTaskDetail('c');
  assert.deepEqual(copied, ['https://files.example.invalid/one.jpg']);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.ok(frame.split('\r\n').every(line => require('../ui').textWidth(line) <= width - 1));
  }
  app.paperScanImageIndex = 1;
  app.paperScanDetail.img_info[1].image_url = 'https://user:pass@files.example.invalid/two.jpg';
  await app.handleTaskDetail('o');
  assert.deepEqual(opened, ['https://files.example.invalid/one.jpg']);
});

test('paper scan raw detail scrolls while redacting credentials and signed URL queries', async () => {
  const app = new App(fixture().store);
  app.live = true; app.page = 'browse'; app.browsePage = 'tasks';
  app.taskDetail = { row: { rs_id: 432510, class_id: 39834 } };
  app.paperScanDetail = {
    user_id: 101,
    access_token: 'never-display-this',
    img_info: Array.from({ length: 15 }, (_, index) => ({ page: index + 1, image_url: `https://files.example.invalid/${index + 1}.jpg?signature=private-${index}` })),
  };
  await app.handleTaskDetail('v');
  let frame = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(frame, /\[已隐藏\]/);
  assert.doesNotMatch(frame, /never-display-this|signature=private/);
  assert.match(frame, /脱敏原始字段/);
  assert.match(frame, /1\.jpg/);
  for (let index = 0; index < 70; index++) await app.handleTaskDetail('j');
  frame = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(frame, /15\.jpg/);
  assert.doesNotMatch(frame, /signature=private/);
  const lines = frame.split('\r\n');
  assert.equal(lines.length, 19);
  assert.ok(lines.every(line => require('../ui').textWidth(line) <= 63));
});

test('paper scan reparse locks retry after an unknown request result', async () => {
  const f = fixture();
  const store = new FeatureStore({ request: async () => { const error = new Error('unknown'); error.uncertain = true; throw error; } });
  await assert.rejects(store.reparsePaperScanStudent({ objectId: 432510, classId: 39834, studentId: 101 }), error => error.uncertain === true);
  assert.equal(store.paperScanReparseUncertain, true);
  await assert.rejects(store.reparsePaperScanStudent({ objectId: 432510, classId: 39834, studentId: 101 }), /网页核对/);
  assert.equal(f.requests.some(item => item.url.pathname === '/tea/test/no_pad/reparse_answer/'), false);
});

test('task filters page and chapter picker re-request with the selected catalog/status', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('2');
  const requests = f.requests.filter(r => r.url.pathname === '/tea/test/teaching/task/info/list/');
  assert.equal(requests.at(-1).url.searchParams.get('publish_status'), '3');

  await app.handle('v');
  assert.equal(app.taskStatus, '2');
  const filtered = f.requests.filter(r => r.url.pathname === '/tea/test/teaching/task/info/list/').pop();
  assert.equal(filtered.url.searchParams.get('publish_status'), '2');

  await app.handle('c');
  assert.ok(app.taskChapterPicker, 'c opens task chapter picker');
  assert.deepEqual(app.taskChapterPicker.items.map(i => i.name), ['全部章节', '第一章', '第二章']);
  app.render(120, 34);
  await app.handleTaskChapterPicker('', { name: 'down' });
  await app.handleTaskChapterPicker('', { name: 'return' });
  assert.equal(app.taskCatalogId, 7);
  assert.equal(app.taskCatalogName, '第一章');
  const chapterCall = f.requests.filter(r => r.url.pathname === '/tea/test/teaching/task/info/list/').pop();
  assert.equal(chapterCall.url.searchParams.get('catalog_id'), '7');
});

test('task result viewer switches classes and toggles student/question mode', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('2');
  await app.handle('x');
  assert.ok(app.objectResultView);
  assert.equal(app.objectResultView.classes.length, 2);
  const students = app.render(140, 38);
  assert.match(students, /陈雨菲/);
  assert.match(students, /36/);

  await app.handleObjectResult('', { name: 'tab' });
  const cls = f.requests.filter(r => r.url.pathname === '/tea/test/teaching/object/result/').pop();
  assert.equal(cls.url.searchParams.get('class_id'), '39836');

  await app.handleObjectResult('q', {});
  assert.equal(app.objectResultView.mode, 'questions');
  const qFrame = app.render(140, 38);
  assert.match(qFrame, /题目正确率/);
  assert.match(qFrame, /答对/);
  await app.handleObjectResult('q', {});
  assert.equal(app.objectResultView.mode, 'students');
  await app.handleObjectResult('g', {});
  assert.equal(app.objectResultView.rateListView, true);
  app.objectResultView.rateList = Array.from({ length: 14 }, (_, index) => ({ name: `分段${index + 1}`, rate: index }));
  for (let index = 0; index < 13; index++) await app.handleObjectResult('j', {});
  let rateEnd = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(rateEnd, /分段14/);
  assert.match(rateEnd, /当前 14/);
  const rate = f.requests.filter(r => r.url.pathname === '/tea/test/v2/object/graph/area/').at(-1);
  assert.deepEqual(Object.fromEntries(['object_type', 'object_id'].map(key => [key, rate.url.searchParams.get(key)])), { object_type: '1', object_id: '428759' });
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /分段/);
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  await app.handleObjectResult('g', {});
  assert.equal(app.objectResultView.rateListView, false);
  app.handleObjectResult('', { name: 'escape' });
  assert.equal(app.objectResultView, null);
});

test('AI correction history is read-only, uses verified object context, and stays within terminal bounds', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  app.live = true;
  app.features.loadStage = async () => 2;
  await app.openCorrection(TASK, 'task');
  await app.handleCorrectionView('g');
  const request = f.requests.find(item => item.url.pathname === '/tea/test/teaching/correction/ai/record/');
  assert.deepEqual(Object.fromEntries(request.url.searchParams), {
    sessionid: 'test-session', u: '71', device: '66666', login_client: '6', school_id: '10', from_xf: '0', uuid: app.features.client.uuid,
    object_type: '1', object_id: '428759', class_id: '39834',
  });
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height);
    assert.match(frame.replace(/\x1b\[[0-9;]*m/g, ''), /AI 批改历史/);
    assert.ok(frame.split('\r\n').every(line => line.replace(/\x1b\[[0-9;]*m/g, '').length <= width));
  }
  assert.equal(f.requests.filter(item => item.options.method === 'POST' && /correction\/ai\/(submit|detail\/save)/.test(item.url.pathname)).length, 0);
  await app.handleCorrectionView('', { name: 'enter' });
  const detailRequest = f.requests.find(item => item.url.pathname === '/tea/test/teaching/correction/ai/detail/');
  assert.equal(detailRequest.url.searchParams.get('task_detail_id'), '902');
  const evaluations = Array.from({ length: 30 }, (_, index) => ({ name: `维度${index + 1}`, value: `评价值${index + 1}` }));
  app.correctionView.aiRecordDetail = [{ title: '长评语', eval_detail: evaluations, internal_result: { score: 92, note: '保留的服务端字段' } }];
  app.correctionView.aiRecordDetailScroll = 0;
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /长评语/);
    assert.match(frame, /维度1：评价值1/);
    assert.ok(frame.split('\r\n').every(line => line.length <= width));
  }
  await app.handleCorrectionView('j');
  const scrolled = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(scrolled, /维度1：评价值1/);
  assert.match(scrolled, /显示 2-/);
  for (let index = 0; index < evaluations.length + 5; index++) await app.handleCorrectionView('j');
  const bottom = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(bottom, /维度30：评价值30/);
  assert.doesNotMatch(bottom, /维度20：评价值20/);
  await app.handleCorrectionView('k');
  assert.match(app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, ''), /维度20：评价值20/);
  const writesBeforeRaw = f.requests.filter(item => item.options.method === 'POST').length;
  await app.handleCorrectionView('v');
  const rawAiDetail = app.render(80, 24).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(rawAiDetail, /internal_result/);
  assert.match(rawAiDetail, /保留的服务端字段/);
  assert.ok(rawAiDetail.split('\r\n').every(line => line.length <= 80));
  assert.equal(f.requests.filter(item => item.options.method === 'POST').length, writesBeforeRaw);
  await app.handleCorrectionView('v');
  await app.handleCorrectionView('', { name: 'escape' });
  assert.equal(app.correctionView.aiRecordDetail, null);
  await app.handle('', { name: 'escape' });
  assert.equal(app.correctionView.aiRecords, null);
});

test('AI correction detail saves only the selected original result after confirmation', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  app.live = true;
  await app.openCorrection(TASK, 'task');
  await app.handleCorrectionView('g');
  await app.handleCorrectionView('', { name: 'enter' });
  app.correctionView.aiRecordDetail = [
    { title: '答案评价', content: [{ text: 'AI 原评语', score: 8 }], internal: 'preserve-in-content' },
    { title: '综合评价', eval_score: 90, total_score: 100, tea_eva: '原综合评语', content: ['must move to other'] },
  ];
  await app.handleCorrectionView('S');
  assert.equal(app.confirmAction.type, 'ai-correction-save');
  await app.handle('n');
  assert.equal(f.requests.some(request => request.url.pathname.endsWith('/correction/ai/detail/save/')), false);
  await app.handleCorrectionView(']');
  await app.handleCorrectionView('S');
  await app.handle('y');
  const writes = f.requests.filter(request => request.url.pathname.endsWith('/correction/ai/detail/save/'));
  assert.equal(writes.length, 1);
  assert.deepEqual(JSON.parse(writes[0].options.body), {
    task_detail_id: 902, title: '综合评价', content: [], other: { eval_score: 90, total_score: 100, tea_eva: '原综合评语' },
  });
  assert.equal(writes[0].options.method, 'POST');
  await app.handleCorrectionView('S');
  assert.match(app.message, /已提交/);
  assert.equal(f.requests.filter(request => request.url.pathname.endsWith('/correction/ai/detail/save/')).length, 1);
});

test('AI correction detail save maps normal content and locks unknown writes without replay', async () => {
  const calls = [];
  const features = new FeatureStore({ request: async (path, options) => {
    calls.push({ path, options });
    if (calls.length === 2) { const error = new Error('unknown'); error.uncertain = true; throw error; }
    return {};
  } });
  const item = { title: '答案评价', content: [{ text: '审阅结果' }], other: { ignore: true }, extra: 'keep' };
  await features.saveAiCorrectionDetail(902, item);
  assert.deepEqual(calls[0].options.body, { task_detail_id: 902, title: '答案评价', content: [{ text: '审阅结果' }], other: {} });
  await assert.rejects(features.saveAiCorrectionDetail(902, item), /已提交/);
  await assert.rejects(features.saveAiCorrectionDetail(903, item), error => error.uncertain === true);
  await assert.rejects(features.saveAiCorrectionDetail(904, item), /结果未知/);
  assert.equal(calls.length, 2);
});

test('single-student AI correction submit uses the web payload and blocks duplicate or uncertain writes', async () => {
  const calls = [];
  const features = new FeatureStore({ request: async (path, options) => {
    calls.push({ path, options });
    if (calls.length === 2) { const error = new Error('unknown'); error.uncertain = true; throw error; }
    return {};
  } });
  const params = {
    objectType: 1, objectId: 428759, subjectId: 3, classId: 39834, stageId: 2,
    question: { q_id: 1 }, ask: { ask_id: 11 }, student: { stu_id: 101, detail_id: 87, correct_status: 2 },
    standardId: 31, questionTypeId: 4,
  };
  await features.submitAiCorrectionStudent(params);
  assert.equal(calls[0].path, '/tea/test/teaching/correction/ai/submit/');
  assert.deepEqual(calls[0].options.body, {
    subject_id: 3, object_id: 428759, object_type: 1,
    q_list: [{ q_id: 1, ask_id: 11, stu_list: [{ stu_id: 101, detail_id: 87 }], std_id: 31, q_type_id: 4 }],
    class_id: 39834, stage_id: 2,
  });
  await assert.rejects(features.submitAiCorrectionStudent(params), /已提交 AI 批改/);
  await assert.rejects(features.submitAiCorrectionStudent({ ...params, objectId: 428760, student: { ...params.student, stu_id: 102 }, question: { ...params.question, q_id: 2 } }), error => error.uncertain === true);
  await assert.rejects(features.submitAiCorrectionStudent({ ...params, objectId: 428761, student: { ...params.student, stu_id: 103 }, question: { ...params.question, q_id: 3 } }), /结果未知/);
  assert.equal(calls.length, 2);
  const guarded = new FeatureStore({ request: async () => { throw new Error('must not request'); } });
  await assert.rejects(guarded.submitAiCorrectionStudent({ ...params, student: { ...params.student, correct_status: 1 } }), /待审状态/);
  await assert.rejects(guarded.submitAiCorrectionStudent({ ...params, questionTypeId: 0 }), /缺少有效/);
});

test('batch AI correction uses the captured multi-student payload and validates every selected row', async () => {
  const calls = [];
  const features = new FeatureStore({ request: async (path, options) => { calls.push({ path, options }); return {}; } });
  const params = { objectType: 2, objectId: 428759, subjectId: 3, classId: 39834, stageId: 2, questions: [{
    question: { q_id: 1 }, ask: { ask_id: 11 }, standardId: 31, questionTypeId: 4,
    students: [{ stu_id: 101, detail_id: 87, correct_status: 2 }, { stu_id: 102, detail_id: 88, current_status: 2 }],
  }] };
  await features.submitAiCorrectionBatch(params);
  assert.equal(calls[0].path, '/tea/test/teaching/correction/ai/submit/');
  assert.deepEqual(calls[0].options.body, {
    subject_id: 3, object_id: 428759, object_type: 2,
    q_list: [{ q_id: 1, ask_id: 11, stu_list: [{ stu_id: 101, detail_id: 87 }, { stu_id: 102, detail_id: 88 }], std_id: 31, q_type_id: 4 }],
    class_id: 39834, stage_id: 2,
  });
  await assert.rejects(features.submitAiCorrectionBatch(params), /已提交/);
  await assert.rejects(features.submitAiCorrectionBatch({ ...params, questions: [{ ...params.questions[0], students: [{ stu_id: 103, detail_id: 89, correct_status: 1 }] }] }), /无效、重复、已完成或已退回/);
  await assert.rejects(features.submitAiCorrectionBatch({ ...params, questions: [{ ...params.questions[0], students: [{ stu_id: 101, detail_id: 87, correct_status: 2 }, { stu_id: 101, detail_id: 87, correct_status: 2 }] }] }), /无效、重复/);
  assert.equal(calls.length, 1);
});

test('batch AI correction locks unknown outcomes and concurrent duplicates', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const features = new FeatureStore({ request: async () => { calls++; await gate; const error = new Error('timeout'); error.uncertain = true; throw error; } });
  const params = { objectType: 1, objectId: 7, subjectId: 3, classId: 4, stageId: 2, questions: [{ question: { q_id: 1 }, ask: { ask_id: 2 }, standardId: 8, questionTypeId: 9, students: [{ stu_id: 5, detail_id: 6, current_status: 2 }] }] };
  const first = features.submitAiCorrectionBatch(params);
  await assert.rejects(features.submitAiCorrectionBatch(params), /正在提交/);
  release();
  await assert.rejects(first, /timeout/);
  await assert.rejects(features.submitAiCorrectionBatch(params), /结果未知/);
  assert.equal(calls, 1);
});

test('AI correction writes reject concurrent duplicate submissions before a second request starts', async () => {
  let release;
  let calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const features = new FeatureStore({ request: async () => { calls++; await gate; return {}; } });
  const params = {
    objectType: 1, objectId: 428759, subjectId: 3, classId: 39834, stageId: 2,
    question: { q_id: 1 }, ask: { ask_id: 11 }, student: { stu_id: 101, detail_id: 87, current_status: 2 },
    standardId: 31, questionTypeId: 4,
  };
  const first = features.submitAiCorrectionStudent(params);
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(features.submitAiCorrectionStudent(params), /正在提交/);
  assert.equal(calls, 1);
  release();
  await first;
  assert.equal(calls, 1);
});

test('AI correction detail save rejects concurrent duplicate saves', async () => {
  let release;
  let calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const features = new FeatureStore({ request: async () => { calls++; await gate; return {}; } });
  const item = { title: '答案评价', content: [{ text: '原评语' }] };
  const first = features.saveAiCorrectionDetail(902, item);
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(features.saveAiCorrectionDetail(902, item), /正在提交/);
  assert.equal(calls, 1);
  release();
  await first;
  assert.equal(calls, 1);
});

test('AI correction standards are read-only and use current stage, subject, and selected class', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  app.live = true;
  await app.openCorrection(TASK, 'task');
  await app.handleCorrectionView('G');
  const request = f.requests.find(item => item.url.pathname === '/tea/test/teaching/correction/ai/standard/');
  assert.deepEqual({ stage_id: request.url.searchParams.get('stage_id'), subject_id: request.url.searchParams.get('subject_id'), receive_class_id: request.url.searchParams.get('receive_class_id') }, { stage_id: '2', subject_id: '3', receive_class_id: '39834' });
  assert.match(app.render(80, 24).replace(/\x1b\[[0-9;]*m/g, ''), /AI 批改标准/);
  assert.match(app.render(80, 24).replace(/\x1b\[[0-9;]*m/g, ''), /基础标准/);
  assert.equal(f.requests.filter(item => item.options.method === 'POST' && /correction\/ai\/(q_list|submit|detail\/save)/.test(item.url.pathname)).length, 0);
  app.correctionView.aiStandards = [{ name: '基础标准', modelList: Array.from({ length: 16 }, (_, index) => ({ id: index + 1, name: `模型${index + 1}` })) }];
  for (let index = 0; index < 20; index++) await app.handleCorrectionView('j');
  const bottom = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(bottom, /模型16/);
  assert.doesNotMatch(bottom, /模型1 · 1/);
  await app.handleCorrectionView('k');
  assert.match(app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, ''), /模型15/);
  await app.handleCorrectionView('', { name: 'escape' });
  assert.equal(app.correctionView.aiStandards, null);
});

test('AI correction candidates support explicit confirmed single-student submission', async () => {
  const candidateCatalogEntry = apiEntries.find(entry => entry.id === 'CORRECTION_AI_Q_LIST');
  assert.deepEqual(candidateCatalogEntry.methods, ['POST']);
  assert.equal(candidateCatalogEntry.risk, 'read');
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  app.live = true;
  await app.openCorrection(TASK, 'task');
  await app.handleCorrectionView('A');
  const request = f.requests.find(item => item.url.pathname === '/tea/test/teaching/correction/ai/q_list/');
  assert.deepEqual(JSON.parse(request.options.body), {
    stage_id: 2, object_type: 1, object_id: TASK.id, complete_list: [0, 1], receive_type: 1, receive_class_id: 39834,
  });
  assert.match(app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, ''), /AI 批改候选|第 1 题/);
  assert.match(app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, ''), /明细 87/);
  assert.doesNotMatch(app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, ''), /学生 121 · 明细 107/);
  await app.handleCorrectionView('', { name: 'pagedown' });
  await app.handleCorrectionView(']');
  assert.match(app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, ''), /明细 116/);
  await app.handleCorrectionView('', { name: 'pageup' });
  assert.match(app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, ''), /明细 106/);
  await app.handleCorrectionView('', { name: 'pagedown' });
  const aiCandidateLineCount = app.correctionView.aiCandidates.reduce((count, question) => count + question.correct_list.reduce((sum, group) => sum + group.stu_list.length, 0), 0);
  assert.ok(app.correctionView.aiCandidateScroll <= aiCandidateLineCount - 1);
  assert.match(app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, ''), /明细 116/);
  for (let index = 0; index < 200; index++) await app.handleCorrectionView('k');
  assert.equal(app.correctionView.aiCandidateScroll, 0);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.ok(frame.split('\r\n').every(line => line.length <= width));
  }
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction.type, 'ai-correction-submit');
  assert.match(app.message, /基础标准/);
  await app.handle('n');
  assert.equal(f.requests.filter(item => item.url.pathname === '/tea/test/teaching/correction/ai/submit/').length, 0);
  app.correctionView.aiCandidates[0].correct_list[0].stu_list[0].isCorrectComplete = true;
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction, null);
  assert.match(app.message, /尚未完成且未退回/);
  app.correctionView.aiCandidates[0].correct_list[0].stu_list[0].isCorrectComplete = false;
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction.type, 'ai-correction-submit');
  await app.handle('y');
  const submit = f.requests.find(item => item.url.pathname === '/tea/test/teaching/correction/ai/submit/');
  assert.deepEqual(JSON.parse(submit.options.body), {
    subject_id: 3, object_id: TASK.id, object_type: 1,
    q_list: [{ q_id: 1, ask_id: 11, stu_list: [{ stu_id: 101, detail_id: 87 }], std_id: 31, q_type_id: 8 }],
    class_id: 39834, stage_id: 2,
  });
  await app.handleCorrectionView('r');
  assert.equal(f.requests.filter(item => item.url.pathname === '/tea/test/teaching/correction/ai/q_list/').length, 2);
  await app.handleCorrectionView('', { name: 'escape' });
  assert.equal(app.correctionView.aiCandidates, null);
});

test('AI correction batch selection is scoped to one question and revalidates before confirmed write', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  app.live = true;
  app.features.loadStage = async () => 2;
  await app.openCorrection(TASK, 'task');
  await app.handleCorrectionView('A');
  const view = app.correctionView;
  const flat = view.aiCandidates.flatMap(question => question.correct_list.flatMap(group => group.stu_list.map(student => ({ question, group, student }))));
  const first = flat.find(item => item.question.q_id === 1 && Number(item.group.correct_status) === 0);
  const second = flat.find(item => item.question.q_id === 1 && Number(item.group.correct_status) === 0 && item.student.stu_id !== first.student.stu_id);
  assert.ok(first && second);
  view.aiCandidateScroll = flat.indexOf(first);
  await app.handleCorrectionView(' ');
  view.aiCandidateScroll = flat.indexOf(second);
  await app.handleCorrectionView(' ');
  await app.handleCorrectionView('m');
  assert.equal(app.confirmAction.type, 'ai-correction-batch');
  assert.match(app.message, /2 名学生/);
  await app.handle('n');
  assert.equal(f.requests.some(item => item.url.pathname === '/tea/test/teaching/correction/ai/submit/'), false);
  view.aiCandidateScroll = flat.indexOf(first);
  await app.handleCorrectionView(' ');
  view.aiCandidateScroll = flat.indexOf(second);
  await app.handleCorrectionView(' ');
  await app.handleCorrectionView('m');
  await app.handle('y');
  const submit = f.requests.find(item => item.url.pathname === '/tea/test/teaching/correction/ai/submit/');
  assert.ok(submit, app.message);
  assert.deepEqual(JSON.parse(submit.options.body).q_list, [{ q_id: 1, ask_id: 11, stu_list: [{ stu_id: 101, detail_id: 87 }, { stu_id: 102, detail_id: 88 }], std_id: 31, q_type_id: 8 }]);
});

test('AI batch correction refreshes candidates before write and refuses changed statuses', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  app.live = true;
  app.features.loadStage = async () => 2;
  await app.openCorrection(TASK, 'task');
  await app.handleCorrectionView('A');
  const view = app.correctionView;
  const flat = view.aiCandidates.flatMap(question => question.correct_list.flatMap(group => group.stu_list.map(student => ({ question, group, student }))));
  const row = flat.find(item => item.question.q_id === 1 && item.group.correct_status === 0);
  view.aiCandidateScroll = flat.indexOf(row);
  await app.handleCorrectionView(' ');
  await app.handleCorrectionView('m');
  const endpoint = '/tea/test/teaching/correction/ai/q_list/';
  const originalRequest = f.client.request.bind(f.client);
  f.client.request = async (path, options) => path === endpoint
    ? { subject_id: 3, q_list: [{ q_id: 1, q_no: 1, q_type_id: 8, q_type_name: '选择题', ask_list: [{ ask_id: 11 }], correct_list: [{ correct_status: 1, stu_list: [] }] }], standard_list: [{ name: '选择题', model_list: [{ id: 31, name: '基础标准' }] }] }
    : originalRequest(path, options);
  await app.handle('y');
  assert.equal(f.requests.some(item => item.url.pathname === '/tea/test/teaching/correction/ai/submit/'), false);
  assert.match(app.message, /状态已变化/);
});

test('task correction view reads answers and supports confirmed per-student grading', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('2');
  await app.handle('k');
  assert.ok(app.correctionView);
  assert.equal(app.correctionView.questions.length, 1);
  const frame = app.render(140, 38);
  assert.match(frame, /作业阅卷/);
  assert.match(frame, /选择题/);
  app.confirmAction = null;
  await app.handle('', { name: 'return' });
  assert.equal(app.correctionView.studentQuestion.data.ask_list[0].stu_list[0].answer_new[0].content, 'A');
  const questionCall = f.requests.filter(r => r.url.pathname === '/tea/test/teaching/task/correction/question/').at(-1);
  assert.deepEqual(Object.fromEntries(['q_id', 'q_no', 'ask_id', 'receive_class_id', 'type', 'tea_task_id', 'receive_type'].map(key => [key, questionCall.url.searchParams.get(key)])), {
    q_id: '1', q_no: '1', ask_id: '11', receive_class_id: '39834', type: '0', tea_task_id: '428759', receive_type: '1',
  });
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height);
    assert.match(frame, /李同学/);
    const lines = frame.replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  await app.handleCorrectionView('1');
  assert.match(app.message, /确认作业.*高二17班.*第1题.*李同学/);
  assert.equal(f.requests.filter(r => r.url.pathname === '/tea/test/teaching/correction/submit/').length, 0);
  await app.handle('n');
  assert.equal(app.correctionView.gradeDraft, null);
  assert.equal(f.requests.filter(r => r.url.pathname === '/tea/test/teaching/correction/submit/').length, 0);
  await app.handleCorrectionView('3');
  for (const char of '4') await app.handleCorrectionView(char);
  await app.handleCorrectionView('', { name: 'return' });
  assert.match(app.message, /确认作业.*高二17班.*第1题.*李同学/);
  assert.match(app.message, /4\/5 分/);
  await app.handleCorrectionView('r');
  for (const char of [...'需要重看']) await app.handleCorrectionView(char);
  await app.handleCorrectionView('', { name: 'return' });
  assert.match(app.message, /评语：需要重看/);
  await app.handle('y');
  const submit = f.requests.filter(r => r.url.pathname === '/tea/test/teaching/correction/submit/').at(-1);
  assert.deepEqual(JSON.parse(submit.options.body), {
    object_id: 428759, object_type: 1, stu_id: 101, q_id: 1, ask_id: 11,
    result: 3, score: 4, origin_score: 5, task_detail_id: 87, image_url: '',
    remake: '需要重看', answer_new: [{ r_type: 2, content: '图片答案', file_url: 'image' }], mark_review: 0,
  });
  assert.match(app.message, /份学生作答/);
  assert.equal(f.requests.filter(r => r.url.pathname === '/tea/test/teaching/task/correction/question/').length, 2);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  await app.handleCorrectionView('t');
  assert.equal(f.requests.filter(r => r.url.pathname === '/tea/test/teaching/task/correction/question/').at(-1).url.searchParams.get('type'), '1');
  app.correctionView.questions[0].ask_list.push({ ask_id: 12, ask_no: 2, display_name: '第二小问' });
  await app.handleCorrectionView('a');
  assert.equal(f.requests.filter(r => r.url.pathname === '/tea/test/teaching/task/correction/question/').at(-1).url.searchParams.get('ask_id'), '12');
  await app.handleCorrectionView('', { name: 'escape' });
  await app.handleCorrectionView('', { name: 'tab' });
  const call = f.requests.filter(r => r.url.pathname === '/tea/test/teaching/task/correction/').pop();
  assert.equal(call.url.searchParams.get('receive_class_id'), '39836');
  app.handleCorrectionView('', { name: 'escape' });
  assert.equal(app.correctionView, null);
});

test('correction image answers can be safely opened or copied without changing grading state', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  app.live = true;
  await app.openCorrection(TASK, 'task');
  await app.openCorrectionQuestion(app.correctionView, app.correctionView.questions[0]);
  const view = app.correctionView;
  const student = view.studentQuestion.data.ask_list[0].stu_list[0];
  student.answer_new[1] = { r_type: 2, content: '图片答案', preview_url: 'https://cdn.example.test/answer.jpg?token=secret#page', file_url: 'https://cdn.example.test/source.jpg?signature=secret' };
  const writes = f.requests.filter(request => request.options.method === 'POST').length;
  await app.handleCorrectionView(']');
  assert.equal(view.answerImageIndex, 0);
  app.openExternal = value => { app.openedAnswerUrl = value; return true; };
  await app.handleCorrectionView('o');
  assert.equal(app.openedAnswerUrl, 'https://cdn.example.test/source.jpg');
  await app.handleCorrectionView('c');
  assert.match(app.message, /已复制当前图片答案/);
  assert.equal(f.requests.filter(request => request.options.method === 'POST').length, writes);
  assert.equal(view.gradeDraft, null);
  student.answer_new[1].file_url = 'http://cdn.example.test/unsafe.jpg';
  await app.handleCorrectionView('o');
  assert.match(app.message, /没有可信 HTTPS/);
  assert.equal(f.requests.filter(request => request.options.method === 'POST').length, writes);
});

test('correction annotation uploads only after confirmation and grading requires a second confirmation', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  app.live = true;
  await app.openCorrection(TASK, 'task');
  await app.openCorrectionQuestion(app.correctionView, app.correctionView.questions[0]);
  const view = app.correctionView;
  const student = view.studentQuestion.data.ask_list[0].stu_list[0];
  student.answer_new = [{ r_type: 2, file_url: 'https://file.5gzhike.com/student-answer.png' }];
  app.features.uploadCorrectionImage = async filePath => { assert.equal(filePath, '/tmp/mark.png'); return 'https://file.5gzhike.com/kt_pad/2026/05/6/marked.png'; };
  await app.handleCorrectionView('1');
  assert.equal(app.confirmAction?.type, 'correction-submit', app.message);
  await app.handle('i', {});
  assert.equal(app.correctionImagePathInput, '');
  for (const character of '/tmp/mark.png') await app.handle(character, {});
  await app.handle('', { name: 'enter' });
  assert.equal(app.confirmAction.type, 'correction-image-upload');
  const writesBeforeUploadConfirm = f.requests.filter(request => request.url.pathname.endsWith('/correction/submit/')).length;
  assert.equal(writesBeforeUploadConfirm, 0);
  await app.handle('y', {});
  assert.equal(app.confirmAction, null);
  assert.match(app.message, /请选择判分结论/);
  assert.equal(f.requests.filter(request => request.url.pathname.endsWith('/correction/submit/')).length, 0);
  assert.equal(view.studentQuestion.pendingCorrectionImageUrl, 'https://file.5gzhike.com/kt_pad/2026/05/6/marked.png');
  await app.handle('1');
  assert.equal(app.confirmAction.type, 'correction-submit');
  await app.handle('y');
  const submit = f.requests.find(request => request.url.pathname.endsWith('/correction/submit/'));
  assert.equal(JSON.parse(submit.options.body).image_url, 'https://file.5gzhike.com/kt_pad/2026/05/6/marked.png');
});

test('correction submit validates task/exam payloads and locks uncertain writes', async () => {
  const { FeatureStore } = require('../features');
  const requests = [];
  let fail = false;
  const client = { request: async (path, options) => { requests.push({ path, options }); if (fail) { const error = new Error('unknown'); error.uncertain = true; throw error; } return {}; } };
  const features = new FeatureStore(client);
  const base = { kind: 'exam', examId: 7001, question: { q_id: 8 }, ask: { ask_id: 81, ask_score: 10 }, student: { stu_id: 4, tea_exam_id: 7002, task_detail_id: 9, correct_status: 2, answer_new: [{ r_type: 1, content: 'A' }, { r_type: 2, file_url: 'https://img.example/a.png', preview_url: 'private' }] }, result: 2, score: 0, remark: '核对' };
  await assert.rejects(features.submitCorrection({ ...base, score: 11 }), /得分需在/);
  await assert.rejects(features.submitCorrection({ ...base, student: { stu_id: 4 } }), /缺少 task_detail_id/);
  assert.equal(requests.length, 0);
  fail = true;
  await assert.rejects(features.submitCorrection(base), /unknown/);
  assert.equal(requests[0].path, '/tea/test/teaching/correction/submit/');
  assert.equal(requests[0].options.body.object_id, 7002);
  assert.deepEqual(requests[0].options.body, {
    object_id: 7002, object_type: 2, stu_id: 4, q_id: 8, ask_id: 81,
    result: 2, score: 0, origin_score: 10, task_detail_id: 9,
    image_url: '', remake: '核对', answer_new: [{ r_type: 2, file_url: 'https://img.example/a.png' }], mark_review: 1,
  });
  fail = false;
  features.correctionWriteUncertain = false;
  await features.submitCorrection({ ...base, imageUrl: 'https://file.5gzhike.com/kt_pad/2026/05/6/marked.png' });
  assert.equal(requests[1].options.body.image_url, 'https://file.5gzhike.com/kt_pad/2026/05/6/marked.png');
  await assert.rejects(features.submitCorrection({ ...base, imageUrl: 'https://evil.example/marked.png' }), /不可信/);
  assert.equal(requests.length, 2);
  features.correctionImageUploadUncertain = true;
  await assert.rejects(features.uploadCorrectionImage('/tmp/not-used.png'), /结果未知/);
  fail = true;
  await assert.rejects(features.submitCorrection(base), /unknown/);
  assert.equal(requests.length, 3);
});

test('AI-pending manual grading confirmation explicitly identifies human review', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.openCorrection(TASK, 'task');
  await app.handleCorrectionView('', { name: 'return' });
  app.correctionView.studentQuestion.data.ask_list[0].stu_list[0].correct_status = 2;
  await app.handleCorrectionView('1');
  assert.match(app.message, /AI 待审·人工复核/);
  assert.match(app.message, /按 y 保存/);
  assert.equal(f.requests.filter(item => item.url.pathname === '/tea/test/teaching/correction/submit/').length, 0);
  await app.handle('n');
  assert.equal(f.requests.filter(item => item.url.pathname === '/tea/test/teaching/correction/submit/').length, 0);
});

test('object rate list validates object type and id before request', async () => {
  const { FeatureStore } = require('../features');
  const f = fixture();
  const store = new FeatureStore(f.client);
  await assert.rejects(store.loadObjectRateList({ objectType: 4, objectId: 10 }), /有效资源类型或 ID/);
  await assert.rejects(store.loadObjectRateList({ objectType: 1, objectId: 0 }), /有效资源类型或 ID/);
  const rates = await store.loadObjectRateList({ objectType: 1, objectId: 428759 });
  assert.deepEqual(rates, [{ name: '低分段', count: 3, rate: 15 }]);
});

test('object push history uses verified task/exam context and supports read-only navigation', async () => {
  const f = fixture();
  const app = new App(f.store, { live: true });
  app.live = true;
  await assert.rejects(app.features.loadObjectPushHistory({ objectId: 10, objectType: 3 }), /作业\/考试/);
  await assert.rejects(app.features.loadObjectPushHistory({ objectId: 0, objectType: 1 }), /作业\/考试/);
  const records = await app.features.loadObjectPushHistory({ objectId: 428759, objectType: 1 });
  assert.equal(records.length, 2);
  const request = f.requests.at(-1);
  assert.equal(request.url.pathname, '/tea/test/teaching/push/list/');
  assert.deepEqual(Object.fromEntries(['object_id', 'object_type'].map(key => [key, request.url.searchParams.get(key)])), { object_id: '428759', object_type: '1' });

  await f.store.initialize();
  await setupBrowse(app);
  await app.handle('2');
  await app.handle('x');
  await app.handleObjectResult('p');
  assert.equal(app.objectResultView.pushHistoryView, true);
  const historyFrame = () => app.render(110, 30).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(historyFrame(), /推送记录/);
  assert.match(historyFrame(), /class_name=高二17班/);
  assert.match(historyFrame(), /未知时间/);
  await app.handleObjectResult('', { name: 'down' });
  assert.equal(app.objectResultView.pushHistoryIndex, 1);
  const beforeRefresh = f.requests.filter(item => item.url.pathname === '/tea/test/teaching/push/list/').length;
  await app.handleObjectResult('r');
  assert.equal(f.requests.filter(item => item.url.pathname === '/tea/test/teaching/push/list/').length, beforeRefresh + 1);
  await app.handleObjectResult('', { name: 'escape' });
  assert.equal(app.objectResultView.pushHistoryView, false);
});

test('correction UI refuses another grade after an uncertain response', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  app.live = true;
  app.features = new FeatureStore(f.client);
  app.correctionView = { kind: 'task', taskId: 428759, classes: [{ id: 39834, name: '高二17班' }], classIndex: 0, index: 0, questions: [{ q_id: 1, q_no: 1, ask_list: [{ ask_id: 11 }] }], studentType: 0 };
  await app.openCorrectionQuestion(app.correctionView, app.correctionView.questions[0]);
  app.features.correctionWriteUncertain = true;
  await app.handleCorrectionView('1');
  assert.match(app.message, /结果未知/);
  assert.equal(f.requests.filter(r => r.url.pathname === '/tea/test/teaching/correction/submit/').length, 0);
});

test('correction submit blocks stale student list until a successful manual refresh', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  app.live = true;
  app.features = new FeatureStore(f.client);
  app.page = 'browse'; app.browsePage = 'tasks';
  await setupBrowse(app);
  await app.handle('2'); await app.handle('k');
  await app.handleCorrectionView('', { name: 'return' });
  await app.handleCorrectionView('1');
  assert.equal(app.confirmAction?.type, 'correction-submit');
  const originalLoader = app.features.loadCorrectionQuestion.bind(app.features);
  app.features.loadCorrectionQuestion = async () => { throw new Error('refresh failed'); };
  await app.handle('y');
  const submit = f.requests.find(item => item.url.pathname === '/tea/test/teaching/correction/submit/');
  assert.ok(submit, 'confirmed grading should be submitted');
  assert.equal(app.correctionRefreshRequired, true);
  assert.match(app.message, /刷新失败/);
  const submitsBefore = f.requests.filter(item => item.url.pathname === '/tea/test/teaching/correction/submit/').length;
  await app.handleCorrectionView('2');
  assert.match(app.message, /刷新失败/);
  assert.equal(f.requests.filter(item => item.url.pathname === '/tea/test/teaching/correction/submit/').length, submitsBefore);
  const refreshQuestion = app.correctionView.refreshQuestion;
  await app.handleCorrectionView('', { name: 'escape' });
  assert.equal(app.correctionRefreshRequired, true);
  assert.equal(app.correctionView.refreshQuestion, refreshQuestion);
  await app.handleCorrectionView('', { name: 'escape' });
  assert.equal(app.correctionRefreshRequired, true);
  await app.handleCorrectionView('r');
  assert.equal(app.correctionRefreshRequired, true);
  app.features.loadCorrectionQuestion = originalLoader;
  await app.handleCorrectionView('r');
  assert.equal(app.correctionRefreshRequired, false);
});

test('task question return requires confirmation and sends the captured IDs with empty images', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  app.live = true;
  app.features = new FeatureStore(f.client);
  app.page = 'browse'; app.browsePage = 'tasks';
  app.correctionView = { kind: 'task', taskId: 428759, classes: [{ id: 39834, name: '高二17班' }], classIndex: 0, index: 0, questions: [{ q_id: 1, q_no: 1, ask_list: [{ ask_id: 11 }] }], studentType: 0 };
  await app.openCorrectionQuestion(app.correctionView, app.correctionView.questions[0]);
  await app.handleCorrectionView('B');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height);
    assert.match(frame, /退回原因/);
    const plain = frame.replace(/\x1b\[[0-9;]*m/g, '');
    for (const line of plain.split('\r\n')) assert.ok(textWidth(line) <= width - 1);
  }
  for (const char of '答案不完整') await app.handleCorrectionView(char);
  await app.handleCorrectionView('', { name: 'return' });
  assert.equal(app.confirmAction.type, 'correction-return');
  assert.equal(f.requests.some(item => item.url.pathname === '/tea/test/v2/task/question/back/'), false);
  await app.handle('n');
  assert.equal(f.requests.some(item => item.url.pathname === '/tea/test/v2/task/question/back/'), false);
  await app.handleCorrectionView('B');
  for (const char of '请补全步骤') await app.handleCorrectionView(char);
  await app.handleCorrectionView('', { name: 'return' });
  await app.handle('y');
  const request = f.requests.find(item => item.url.pathname === '/tea/test/v2/task/question/back/');
  assert.deepEqual(JSON.parse(request.options.body), { tea_task_id: 428759, stu_id: 101, q_id: 1, ask_id: 11, mark: '请补全步骤', imgs: [] });
  assert.equal(app.correctionRefreshRequired, true);
  const count = f.requests.filter(item => item.url.pathname === '/tea/test/v2/task/question/back/').length;
  await app.handleCorrectionView('B');
  assert.equal(f.requests.filter(item => item.url.pathname === '/tea/test/v2/task/question/back/').length, count);
});

test('task question return remains locked after failed refresh and unlocks after manual verification', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  app.live = true;
  app.features = new FeatureStore(f.client);
  app.correctionView = { kind: 'task', taskId: 428759, classes: [{ id: 39834, name: '高二17班' }], classIndex: 0, index: 0, questions: [{ q_id: 1, q_no: 1, ask_list: [{ ask_id: 11 }] }], studentType: 0 };
  await app.openCorrectionQuestion(app.correctionView, app.correctionView.questions[0]);
  await app.handleCorrectionView('B');
  await app.handleCorrectionView('', { name: 'return' });
  const originalLoader = app.features.loadCorrectionQuestion.bind(app.features);
  app.features.loadCorrectionQuestion = async () => { throw new Error('refresh failed'); };
  await app.handle('y');
  assert.equal(app.correctionRefreshRequired, true);
  assert.match(app.message, /按 r 重读核对/);
  const returnCount = f.requests.filter(item => item.url.pathname === '/tea/test/v2/task/question/back/').length;
  await app.handleCorrectionView('B');
  assert.equal(f.requests.filter(item => item.url.pathname === '/tea/test/v2/task/question/back/').length, returnCount);
  await app.handleCorrectionView('r');
  assert.equal(app.correctionRefreshRequired, true);
  assert.ok(app.correctionView.refreshQuestion);
  const refreshQuestion = app.correctionView.refreshQuestion;
  await app.handleCorrectionView('', { name: 'escape' });
  assert.equal(app.correctionRefreshRequired, true);
  assert.equal(app.correctionView.refreshQuestion, refreshQuestion);
  app.features.loadCorrectionQuestion = originalLoader;
  await app.handleCorrectionView('r');
  assert.equal(app.correctionRefreshRequired, false);
  assert.ok(app.correctionView.studentQuestion);
});

test('exam correction student answer uses the exam endpoint and its exact query contract', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  app.live = true;
  app.features = new FeatureStore(f.client);
  app.page = 'browse';
  app.browsePage = 'exams';
  app.correctionView = { kind: 'exam', examId: 7001, classes: [{ id: 39834, name: '高二17班' }], classIndex: 0, index: 0, questions: [{ q_id: 7, q_no: 3, ask_list: [{ ask_id: 21 }] }], studentType: 2 };
  await app.openCorrectionQuestion(app.correctionView, app.correctionView.questions[0]);
  const call = f.requests.filter(r => r.url.pathname === '/tea/test/teaching/exam/correction/question/').at(-1);
  assert.deepEqual(Object.fromEntries(['q_id', 'q_no', 'ask_id', 'receive_class_id', 'type', 'tea_exam_id'].map(key => [key, call.url.searchParams.get(key)])), { q_id: '7', q_no: '3', ask_id: '21', receive_class_id: '39834', type: '2', tea_exam_id: '7001' });
  assert.match(app.render(100, 30), /周同学/);
});

test('exam correction class picker uses the web-specific exam class endpoint', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  app.live = true;
  app.features = new FeatureStore(f.client);
  await app.openCorrection(EXAM, 'exam');
  const classes = f.requests.find(item => item.url.pathname === '/tea/test/v2/get_exam_cls/');
  assert.equal(classes.url.searchParams.get('exam_id'), '7001');
  assert.deepEqual(app.correctionView.classes, [{ id: 39834, name: '高二17班' }]);
  assert.equal(f.requests.some(item => item.url.pathname === '/tea/test/teaching/object/class/list/' && item.url.searchParams.get('object_type') === '2'), false);
});

test('exam browse renders cards and supports detail, publish, collect and notice', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('3');
  assert.equal(app.browsePage, 'exams');
  const examIndex = f.requests.filter(r => r.url.pathname === '/tea/test/v2/exam/index/').pop();
  assert.equal(JSON.parse(examIndex.options.body).from, 1, 'default view is 我的班级');

  const frame = app.render(150, 40);
  assert.match(frame, /期中化学考试/);
  assert.match(frame, /高二17班/);
  assert.match(frame, /阅卷：张老师/);
  assert.match(frame, /考试时间：2026-11-30 09:00 ~ 10:00/);
  assert.match(frame, /完成情况：40\/49/);
  assert.match(frame, /\[收藏\]/);
  assert.ok(app.hits.some(h => h.action === 'exam-action' && h.data.action === 'collect'));
  assert.ok(app.hits.some(h => h.action === 'exam-action' && h.data.action === 'corrector'));

  await app.handle('', { name: 'return' });
  assert.ok(app.examDetail, 'Enter opens exam detail');
  const detailFrame = app.render(150, 40);
  assert.match(detailFrame, /考试详情/);
  assert.match(detailFrame, /第一组 · 2 题/);
  app.handleExamDetail('', { name: 'escape' });
  assert.equal(app.examDetail, null);

  // f 切到“我的试卷”，v 切发布状态
  await app.handle('f');
  assert.equal(app.examView, 2);
  const viewCall = f.requests.filter(r => r.url.pathname === '/tea/test/v2/exam/index/').pop();
  assert.equal(JSON.parse(viewCall.options.body).from, 2);
  await app.handle('v');
  assert.equal(app.examSendStatus, 1);
  const statusCall = f.requests.filter(r => r.url.pathname === '/tea/test/v2/exam/index/').pop();
  assert.equal(JSON.parse(statusCall.options.body).send_status, 1);

  // o 收藏
  await app.handle('o');
  const collect = f.requests.find(r => r.url.pathname === '/tea/test/common/collect/toggle/');
  assert.deepEqual(JSON.parse(collect.options.body), { resource_id: 7001, resource_type: 5, is_collection: 1 });
  assert.equal(app.browseRows[0].is_collection, 1);

  // t 通知仅在批改完成可用（correct_status=1 时拦截）
  app.browseRows[0].correct_status = 1;
  await app.handle('t');
  assert.match(app.message, /仅批改完成的考试/);
  app.browseRows[0].correct_status = 2;
  await app.handle('t');
  assert.equal(app.confirmAction?.type, 'exam-notice');
  await app.handle('y');
  assert.ok(f.requests.some(r => r.url.pathname === '/tea/test/v2/send_message/'));

  // d 删除 object_type=5
  await app.handle('d');
  assert.equal(app.confirmAction?.type, 'exam-delete');
  await app.handle('y');
  const del = f.requests.filter(r => r.url.pathname === '/tea/test/common/delete/resource/').pop();
  assert.equal(del.url.searchParams.get('object_type'), '5');
});

test('exam publish picker blocks ended exams and maps timed/instant send types', async () => {
  const f = fixture();
  const today = new Date();
  const formatDate = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const shiftDate = offset => { const date = new Date(today); date.setDate(date.getDate() + offset); return formatDate(date); };
  const dateTime = (offset, time) => `${shiftDate(offset)} ${time}`;
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('3');

  // 进行中考试：使用网页发布信息详情中的时间，立即发布 send_type 2
  app.features.loadServerTime = async () => Date.now();
  const activeBegin = `${shiftDate(-1)} 00:00`, activeEnd = `${shiftDate(1)} 23:59`;
  const loadExamPublishInfo = app.features.loadExamPublishInfo.bind(app.features);
  app.features.loadExamPublishInfo = async id => {
    const info = await loadExamPublishInfo(id);
    return { ...info, begin_date: shiftDate(-1), begin_time: '00:00', end_date: shiftDate(1), end_time: '23:59' };
  };
  await app.handle('p');
  assert.ok(app.publishPicker);
  const infoRequest = f.requests.find(r => r.url.pathname === '/tea/test/v2/exam/info/');
  assert.equal(infoRequest.url.searchParams.get('tea_exam_id'), '7001');
  assert.equal(app.publishPicker.publishInfo.q_num, 12);
  assert.equal(app.publishPicker.begin, activeBegin, 'publish status follows the dedicated web info, not stale list fields');
  assert.match(app.message, /12 题 · 100 分 · 60/);
  assert.deepEqual(app.publishPicker.options.map(o => o.sendType), [2]);
  app.handlePublishPicker('', { name: 'escape' });

  // 未开始：定时发布 send_type 1（考试固定一条“立即发布”文案，但类型是 1）
  const futureDate = shiftDate(1);
  app.features.loadExamPublishInfo = async id => ({ ...await loadExamPublishInfo(id), begin_date: futureDate, begin_time: '09:00', end_date: futureDate, end_time: '10:00' });
  await app.handle('p');
  assert.deepEqual(app.publishPicker.options.map(o => o.sendType), [1]);
  app.render(120, 34);
  app.handlePublishPicker('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'exam-publish');
  await app.handle('y');
  const publish = f.requests.filter(r => r.url.pathname === '/tea/test/common/send/teaching/object/info/').pop();
  assert.deepEqual(JSON.parse(publish.options.body), { object_id: 7001, object_type: 2, send_type: 1 });

  // 已结束：拦截并提示修改考试时间
  app.handlePublishPicker('', { name: 'escape' });
  app.features.loadExamPublishInfo = async id => ({ ...await loadExamPublishInfo(id), begin_date: shiftDate(-1), begin_time: '09:00', end_date: shiftDate(-1), end_time: '10:00' });
  await app.handle('p');
  assert.equal(app.publishPicker, null);
  assert.match(app.message, /考试已结束/);
});

test('exam publish does not continue when the web publish info cannot be loaded', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('3');
  app.features.loadExamPublishInfo = async () => { throw new Error('读取失败'); };
  await app.handle('p');
  assert.equal(app.publishPicker, null);
  assert.equal(app.confirmAction, null);
  assert.match(app.message, /考试发布信息读取失败/);
});

test('exam corrector picker confirms only the selected class and stays within terminal bounds', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('3');
  app.browseRows[0].correct_info = [
    { cls_id: 39834, cls_name: '高二17班', teacher_id: 71 },
    { cls_id: 39836, cls_name: '高二19班', teacher_id: 71 },
  ];
  await app.handle('c');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.examCorrectorPicker.classes.length, 2);
  assert.equal(app.examCorrectorPicker.teachers.length, 2);
  app.handle('', { name: 'down' });
  app.render(64, 20);
  app.render(80, 24);
  app.render(100, 30);
  app.render(120, 36);
  await app.handle('', { name: 'return' });
  assert.equal(app.examCorrectorPicker.step, 'teacher');
  app.handle('', { name: 'down' });
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction.classId, 39836);
  assert.equal(app.confirmAction.teacherId, 72);
  assert.match(app.message, /高二19班/);
  await app.handle('n');
  assert.equal(f.requests.some(r => r.url.pathname === '/tea/test/v2/change_correct/'), false);

  await app.handle('c');
  await new Promise(resolve => setImmediate(resolve));
  await app.handle('', { name: 'return' });
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'return' });
  await app.handle('y');
  const request = f.requests.find(r => r.url.pathname === '/tea/test/v2/change_correct/');
  assert.deepEqual(JSON.parse(request.options.body), { exam_id: 7001, cls_list: [{ cls_id: 39834, teacher_id: 72 }] });
});

test('move picker lists chapters and confirms object_type 2/3 with type 1', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('2');
  await app.handle('m');
  assert.ok(app.moveChapterPicker);
  assert.deepEqual(app.moveChapterPicker.items.map(i => i.name), ['第一章', '第二章']);
  app.render(120, 34);
  await app.handleMovePicker('', { name: 'down' });
  await app.handleMovePicker('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'task-move');
  assert.deepEqual(app.confirmAction.params, { objectId: 428759, objectType: 2, catalogIds: [8], name: TASK.name, chapterName: '第二章' });
  await app.handle('y');
  const move = f.requests.filter(r => r.url.pathname === '/tea/test/common/move/object/info/').pop();
  assert.deepEqual(JSON.parse(move.options.body), { object_id: 428759, object_type: 2, catalog_ids: [8], type: 1 });

  await app.handle('3');
  await app.handle('m');
  await app.handleMovePicker('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'exam-move');
  assert.equal(app.confirmAction.params.objectType, 3);
});

test('task and exam overlays stay within terminal bounds and avoid artifacts', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  const assertFrame = (label, width, height) => {
    const lines = app.render(width, height).split('\r\n');
    assert.equal(lines.length, height - 1, `${label} ${width}x${height} line count`);
    for (const line of lines) {
      const plain = line.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
      assert.equal(textWidth(plain) <= width, true, `${label} ${width}x${height} overflow: ${plain}`);
      assert.doesNotMatch(plain, /undefined|NaN|\[object/, `${label} ${width}x${height} artifact`);
    }
  };
  const row = { ...TASK };
  for (const [w, h] of [[64, 24], [80, 30], [100, 34], [160, 44]]) {
    await app.handle('2');
    assertFrame('tasks', w, h);
    await app.openPublishPicker(row, 'task');
    assertFrame('publish', w, h);
    app.handlePublishPicker('', { name: 'escape' });
    await app.openObjectResult(row, 'task');
    assertFrame('result', w, h);
    app.handleObjectResult('q', {});
    assertFrame('result-questions', w, h);
    app.handleObjectResult('', { name: 'escape' });
    await app.openCorrection(row, 'task');
    assertFrame('correction', w, h);
    app.handleCorrectionView('', { name: 'escape' });
    await app.openMovePicker(row, 'task');
    assertFrame('move', w, h);
    app.handleMovePicker('', { name: 'escape' });
    await app.handle('', { name: 'return' });
    assertFrame('task-detail', w, h);
    app.handleTaskDetail('', { name: 'escape' });
    await app.handle('3');
    assertFrame('exams', w, h);
    await app.handle('', { name: 'return' });
    assertFrame('exam-detail', w, h);
    app.handleExamDetail('', { name: 'escape' });
    await app.handle('2');
  }
});

test('task and exam card buttons are clickable', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('2');
  app.render(140, 38);
  const resultHit = app.hits.find(h => h.action === 'task-action' && h.data.action === 'result');
  await app.mouse({ action: 'click', x: resultHit.x, y: resultHit.y });
  assert.ok(app.objectResultView, 'clicking 结果 opens result viewer');
  app.handleObjectResult('', { name: 'escape' });

  app.render(140, 38);
  const urgeHit = app.hits.find(h => h.action === 'task-urge');
  await app.mouse({ action: 'click', x: urgeHit.x, y: urgeHit.y });
  assert.equal(app.confirmAction?.type, 'task-urge');
  app.handle('n');

  await app.handle('3');
  app.render(150, 40);
  const collectHit = app.hits.find(h => h.action === 'exam-action' && h.data.action === 'collect');
  await app.mouse({ action: 'click', x: collectHit.x, y: collectHit.y });
  assert.ok(f.requests.some(r => r.url.pathname === '/tea/test/common/collect/toggle/'), 'clicking 收藏 posts toggle');
});

test('browse overlay state is cleared when switching main tabs', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('2');
  await app.handle('p');
  assert.ok(app.publishPicker);
  await app.openMainTab('score');
  assert.equal(app.publishPicker, null);
  assert.equal(app.browseOverlayOpen, false);
});

test('task editor builds the captured create/update body and saves after confirm', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('2');
  await app.handle('n');
  assert.ok(app.taskEdit, 'n opens the task editor');
  assert.equal(app.taskEdit.isNew, true);
  const frame = app.render(140, 40);
  assert.match(frame, /新建作业/);
  assert.match(frame, /发布：2026-11-28/);
  assert.match(frame, /接收：按班级 0 个班级/);

  // 名称
  app.taskEdit.name = '';
  for (const ch of '单元练习') await app.handle(ch);
  assert.equal(app.taskEdit.name, '单元练习');
  // 切到班级字段并勾选第一个班
  await tabTo(app, 'task', 'classes');
  await app.handle(' ');
  assert.equal(app.taskEdit.checkedClasses.size, 1);
  // 内容：打开资源库，Tab 到习题，加入第一题并填分
  await tabTo(app, 'task', 'content');
  await app.handle('', { name: 'return' });
  assert.ok(app.editResourcePicker);
  await app.handle('', { name: 'tab' }); // 素材 -> 习题
  assert.equal(app.editResourcePicker.type, 1);
  await app.handle(' ');
  assert.equal(app.taskEdit.resources.length, 1);
  assert.equal(app.taskEdit.resources[0].ask_list.length, 2);
  const pickerFrame = app.render(140, 40);
  assert.match(pickerFrame, /资源库/);
  await app.handle('', { name: 'escape' });
  // 填分：进入分值编辑器，填 5 后 Enter 到第二小问
  await app.handle('s');
  assert.ok(app.scoreEditor);
  await app.handle('5');
  await app.handle('', { name: 'return' });
  await app.handle('5');
  const scoreFrame = app.render(140, 40);
  assert.match(scoreFrame, /填写分值/);
  await app.handle('', { name: 'escape' });
  assert.equal(app.taskEdit.resources[0].ask_list[0].score, '5');
  await tabTo(app, 'task', 'save');
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'task-save');
  await app.handle('y');
  const save = f.requests.find(r => r.url.pathname === '/tea/test/teaching/create/update/task/info/');
  assert.ok(save, 'save posts create/update task');
  const body = JSON.parse(save.options.body);
  assert.equal(body.name, '单元练习');
  assert.equal(body.catalog_id, 7);
  assert.equal(body.tea_rs_id, 0);
  assert.equal(body.score_set, 0);
  assert.ok(body.start_time > 0 && body.end_time > body.start_time);
  assert.equal(body.receive_type, 1);
  assert.equal(body.cls_ids.length, 1);
  assert.deepEqual(body.resource_list[0].ask_list.map(a => a.ask_id), [3301, 3302]);
  assert.equal(app.taskEdit, null, 'editor closes after save');
});

test('task question replacement previews exact candidates and only replaces after detail confirmation', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  app.taskEdit = { field: 'content', catalogId: 7, resources: [{ resource_id: 3301004, resource_type: 1, name: '原题', ask_list: [{ ask_id: 3301, score: '5', fill_score: [], score_status: false }], lineCount: 3, lineType: 2, q_no: 4, score: 5, expand: true }], contentCursor: 0 };
  const original = app.taskEdit.resources[0];
  await app.handle('r');
  assert.ok(app.taskReplacementPicker);
  assert.deepEqual(JSON.parse(f.requests.find(request => request.url.pathname.endsWith('/change_question_preview/')).options.body), {
    q_id: 3301004, catalog_id: 7, exclude_q_ids: [3301004],
  });
  assert.equal(app.taskEdit.resources[0], original, 'preview does not alter current question');
  await app.handle('', { name: 'escape' });
  assert.equal(app.taskEdit.resources[0], original, 'cancel leaves question unchanged');
  await app.handle('r');
  await app.handle('', { name: 'return' });
  assert.equal(app.taskEdit.resources[0].resource_id, 3301005);
  assert.equal(app.taskEdit.resources[0].ask_list[0].score, '');
  assert.equal(app.taskEdit.resources[0].lineCount, 3);
  assert.equal(app.taskEdit.resources[0].q_no, 4);
  assert.equal(app.taskEdit.resources[0].expand, true);
  const detailRequest = f.requests.filter(request => request.url.pathname === '/rs/get_question/').at(-1);
  assert.deepEqual(JSON.parse(detailRequest.options.body), { ids: [3301005] });
});

test('task question replacement rejects candidates that violate exclusions without changing content', async () => {
  const client = new ApiClient({ uid: '71', sessionid: 'test-session', fetchImpl: async (url) => ({
    ok: true,
    json: async () => ({ response: 'ok', data: { resource_list: [{ id: 52, content: 'already selected' }] } }),
  }) });
  const features = new FeatureStore(client);
  await assert.rejects(features.loadQuestionReplacementCandidates({ questionId: 51, catalogId: 7, excludeQuestionIds: [51, 52] }), /已选题目/);
});

test('task editor refuses invalid save and keeps the form open', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('2');
  await app.handle('n');
  // 空名称、无班级、无内容：确认后服务端校验报错，表单保留
  await tabTo(app, 'task', 'save');
  await app.handle('', { name: 'return' });
  await app.handle('y');
  assert.match(app.message, /请输入作业名称/);
  assert.ok(app.taskEdit);
});

test('exam editor builds group_list scores and saves', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('3');
  await app.handle('n');
  assert.ok(app.examEdit, 'n opens the exam editor');
  assert.equal(app.examEdit.duration, 60);
  for (const ch of '周测') await app.handle(ch);
  await app.handle('', { name: 'tab' }); // datetime
  assert.equal(app.examEdit.field, 'datetime');
  await app.handle('', { name: 'tab' }); // duration
  app.examEdit.duration = 0;
  await app.handle('9');
  assert.equal(app.examEdit.duration, 9);
  await app.handle('0');
  assert.equal(app.examEdit.duration, 90);
  app.examEdit.duration = 800; // 超过 12 小时按 720 截断
  await app.handle('5');
  assert.equal(app.examEdit.duration, 720, 'duration caps at 12 hours');
  app.examEdit.duration = 90;
  await tabTo(app, 'exam', 'classes');
  await app.handle(' ');
  await tabTo(app, 'exam', 'content');
  await app.handle('', { name: 'return' });
  assert.ok(app.editResourcePicker);
  assert.equal(app.editResourcePicker.type, 1, '考试直接打开习题');
  await app.handle(' ');
  assert.equal(app.examEdit.groups.length, 1);
  await app.handle('', { name: 'escape' });
  await app.handle('s');
  await app.handle('3');
  await app.handle('', { name: 'return' }); // 第二小问
  await app.handle('2');
  await app.handle('', { name: 'escape' });
  assert.deepEqual(app.examEdit.groups[0].question_list[0].ask_list.map(a => a.score), ['3', '2']);
  await tabTo(app, 'exam', 'save');
  const frame = app.render(140, 40);
  assert.match(frame, /新建考试/);
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'exam-save');
  await app.handle('y');
  const save = f.requests.find(r => r.url.pathname === '/tea/test/teaching/create/update/exam/info/');
  assert.ok(save, 'save posts create/update exam');
  const body = JSON.parse(save.options.body);
  assert.equal(body.name, '周测');
  assert.equal(body.duration, 90);
  assert.equal(body.receive_class.length, 1);
  assert.deepEqual(body.catalog_ids, [7]);
  assert.deepEqual(body.group_list[0].question_list.map(q => [q.ask_id, q.score]), [[3301, 3], [3302, 2]]);
  assert.equal(body.end_time - body.start_time, 90 * 60);
  assert.equal(app.examEdit, null);
});

test('editing an existing task loads detail and keeps tea_rs_id', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('2');
  await app.handle('e');
  assert.ok(app.taskEdit);
  assert.equal(app.taskEdit.isNew, false);
  assert.equal(app.taskEdit.rsId, 432510);
  assert.equal(app.taskEdit.name, TASK.name);
  assert.equal(app.taskEdit.resources.length, 1);
  assert.equal(app.taskEdit.checkedClasses.has(39834), true);
  const frame = app.render(140, 40);
  assert.match(frame, /编辑作业/);
  await app.handle('', { name: 'escape' });
  assert.equal(app.taskEdit, null);
});

test('editing an existing exam loads detail and keeps tea_exam_id', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('3');
  await app.handle('e');
  assert.ok(app.examEdit);
  assert.equal(app.examEdit.teaExamId, 9001);
  assert.equal(app.examEdit.examDate, '2026-11-30');
  assert.equal(app.examEdit.startTime, '09:00');
  assert.equal(app.examEdit.groups.length, 1);
  await app.handle('', { name: 'escape' });
  assert.equal(app.examEdit, null);
});

test('task and exam editors stay within bounds at every terminal size', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('2');
  await app.handle('n');
  const assertFrame = (label, width, height) => {
    const lines = app.render(width, height).split('\r\n');
    assert.equal(lines.length, height - 1, `${label} ${width}x${height} line count`);
    for (const line of lines) {
      const plain = line.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
      assert.equal(textWidth(plain) <= width, true, `${label} ${width}x${height} overflow: ${plain}`);
      assert.doesNotMatch(plain, /undefined|NaN|\[object/, `${label} ${width}x${height} artifact`);
    }
  };
  // 逐个字段渲染，覆盖候选列表展开、达标率子项与最小高度。
  for (const field of app.taskEditFields()) {
    app.taskEdit.field = field;
    for (const [w, h] of [[64, 22], [64, 24], [80, 30], [100, 34], [160, 44]]) {
      assertFrame(`task-edit-${field}-${w}`, w, h);
    }
  }
  // 小组展开与内容列表同时存在
  await app.handle(' ');
  await app.handle('t');
  app.taskEdit.field = 'classes';
  for (const [w, h] of [[64, 22], [100, 34]]) assertFrame(`task-edit-groups-${w}`, w, h);
  await app.handle('', { name: 'escape' });
  await app.handle('3');
  await app.handle('n');
  for (const field of app.examEditFields()) {
    app.examEdit.field = field;
    for (const [w, h] of [[64, 22], [64, 24], [80, 30], [100, 34], [160, 44]]) {
      assertFrame(`exam-edit-${field}-${w}`, w, h);
    }
  }
  await app.handle('', { name: 'escape' });
});

test('task editor maps share, answer open, score show, standard and correct options', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('2');
  await app.handle('n');
  app.taskEdit.name = '选项作业';
  // 共享范围：默认本校共享 -> 仅自己可见
  await tabTo(app, 'task', 'share');
  await app.handle(' ');
  assert.equal(app.taskEdit.shareType, 1);
  // 答案开放：1 完成时 -> 2 截止时 -> 3 自定义分钟
  await tabTo(app, 'task', 'answerOpen');
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'down' });
  assert.equal(app.taskEdit.answerOpenType, 3);
  await app.handle('3');
  await app.handle('0');
  assert.equal(app.taskEdit.answerOpenMinutes, '30');
  const frame = app.render(140, 44);
  assert.match(frame, /答案开放：完成后 30 分钟/);
  // 显示成绩
  await tabTo(app, 'task', 'scoreShow');
  await app.handle(' ');
  assert.equal(app.taskEdit.scoreShowType, 2);
  // 达标率：开启并填正确率与奖励分
  await tabTo(app, 'task', 'standard');
  await app.handle(' ');
  assert.equal(app.taskEdit.standardSet, 1);
  await app.handle('8');
  await app.handle('0');
  await app.handle('', { name: 'down' });
  await app.handle('5');
  assert.equal(app.taskEdit.standardValue, 80);
  assert.equal(app.taskEdit.standardReward, 5);
  // 批改方式：老师 -> 组长 -> 学生互批
  await tabTo(app, 'task', 'correct');
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'down' });
  assert.equal(app.taskEdit.correctType, 3);
  // 作业要求
  await tabTo(app, 'task', 'demand');
  for (const ch of '按步骤作答') await app.handle(ch);
  assert.equal(app.taskEdit.demand, '按步骤作答');
  // 接收对象 + 内容，再保存并核对 body
  await tabTo(app, 'task', 'classes');
  await app.handle(' ');
  await tabTo(app, 'task', 'content');
  await app.handle('', { name: 'return' });
  await app.handle('', { name: 'tab' }); // 素材 -> 习题
  await app.handle(' ');
  await app.handle('', { name: 'escape' });
  await app.handle('v'); // 开启自定义分值
  await app.handle('s');
  await app.handle('5');
  await app.handle('', { name: 'return' });
  await app.handle('5');
  await app.handle('', { name: 'escape' });
  await tabTo(app, 'task', 'save');
  await app.handle('', { name: 'return' });
  await app.handle('y');
  const save = f.requests.find(r => r.url.pathname === '/tea/test/teaching/create/update/task/info/');
  const body = JSON.parse(save.options.body);
  assert.equal(body.share_type, 1);
  assert.equal(body.answer_open_type, 3);
  assert.equal(body.answer_open_time, 30);
  assert.equal(body.score_show_type, 2);
  assert.equal(body.standard_set, 1);
  assert.equal(body.standard_value, 80);
  assert.equal(body.standard_reward, 5);
  assert.equal(body.correct_type, 3);
  assert.equal(body.demand, '按步骤作答');
  assert.equal(body.score_set, 1);
  assert.deepEqual(body.resource_list[0].ask_list.map(a => a.score), [5, 5]);
});

test('task editor recipient mode t selects groups and students with cls_id', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('2');
  await app.handle('n');
  app.taskEdit.name = '按组作业';
  await tabTo(app, 'task', 'classes');
  await app.handle(' '); // 勾选高二17班
  await app.handle('t'); // 切换到按小组
  assert.equal(app.taskEdit.receiveType, 2);
  const groupFrame = app.render(140, 44);
  assert.match(groupFrame, /接收：按小组/);
  assert.match(groupFrame, /第一组/);
  await app.handle('', { name: 'down' }); // 光标落到小组行
  await app.handle(' ');
  assert.equal(app.taskEdit.checkedGroups.size, 1);
  const groupEntry = [...app.taskEdit.checkedGroups][0];
  assert.equal(groupEntry, '39834:1');
  await tabTo(app, 'task', 'content');
  await app.handle('', { name: 'return' });
  await app.handle('', { name: 'tab' });
  await app.handle(' ');
  await app.handle('', { name: 'escape' });
  await tabTo(app, 'task', 'save');
  await app.handle('', { name: 'return' });
  await app.handle('y');
  const save = f.requests.find(r => r.url.pathname === '/tea/test/teaching/create/update/task/info/');
  const body = JSON.parse(save.options.body);
  assert.equal(body.receive_type, 2);
  assert.deepEqual(body.group_list[0], { id: 1, cls_id: 39834, type: 1 });
  assert.equal(body.cls_ids.length, 1);
});

test('exam editor handles answer open, standard set and chapter toggling', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('3');
  await app.handle('n');
  app.examEdit.name = '选项考试';
  await tabTo(app, 'exam', 'answerOpen');
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'down' }); // 4 手动推送
  assert.equal(app.examEdit.answerOpenType, 4);
  await tabTo(app, 'exam', 'standard');
  await app.handle(' ');
  await app.handle('9');
  await app.handle('0');
  await app.handle('', { name: 'down' });
  await app.handle('3');
  assert.equal(app.examEdit.standardValue, 90);
  assert.equal(app.examEdit.standardReward, 3);
  await tabTo(app, 'exam', 'catalog');
  // 默认带出当前教材章节；空格移除后再加回
  const catalogId = app.examEdit.catalogIds[0];
  assert.ok(catalogId > 0);
  await app.handle(' ');
  assert.equal(app.examEdit.catalogIds.includes(catalogId), false);
  await app.handle(' ');
  assert.equal(app.examEdit.catalogIds.includes(catalogId), true);
  await tabTo(app, 'exam', 'classes');
  await app.handle(' ');
  await tabTo(app, 'exam', 'content');
  await app.handle('', { name: 'return' });
  await app.handle(' ');
  await app.handle('', { name: 'escape' });
  await app.handle('s');
  await app.handle('2');
  await app.handle('', { name: 'return' });
  await app.handle('1');
  await app.handle('', { name: 'escape' });
  await tabTo(app, 'exam', 'save');
  await app.handle('', { name: 'return' });
  await app.handle('y');
  const save = f.requests.find(r => r.url.pathname === '/tea/test/teaching/create/update/exam/info/');
  const body = JSON.parse(save.options.body);
  assert.equal(body.answer_open_type, 4);
  assert.equal(body.answer_open_time, -1);
  assert.equal(body.standard_set, 1);
  assert.equal(body.standard_value, 90);
  assert.equal(body.standard_reward, 3);
  assert.equal(body.score_show_type, 1);
  assert.equal(body.catalog_ids.length, 1);
});

test('exam adds same-type questions into one group', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('3');
  await app.handle('n');
  for (const ch of '分组考试') await app.handle(ch);
  await tabTo(app, 'exam', 'content');
  await app.handle('', { name: 'return' });
  await app.handle(' ');
  await app.handle('', { name: 'down' });
  await app.handle(' ');
  assert.equal(app.examEdit.groups.length, 1, 'same q_type_name shares one group');
  assert.equal(app.examEdit.groups[0].question_list.length, 2);
  assert.deepEqual(app.examEdit.groups[0].question_list.map(q => q.id), [3301004, 3301005]);
  await app.handle('', { name: 'escape' });
  await tabTo(app, 'exam', 'content');
  await app.handle('s');
  for (const score of ['2', '3', '1']) {
    await app.handle(score);
    await app.handle('', { name: 'return' });
  }
  assert.equal(app.scoreEditor, null, 'three asks close the score editor');
  await tabTo(app, 'exam', 'classes');
  await app.handle(' '); // 参与班级
  await tabTo(app, 'exam', 'save');
  await app.handle('', { name: 'return' });
  assert.ok(app.confirmAction, app.message);
  assert.equal(app.confirmAction.type, 'exam-save', app.message);
  await app.handle('y');
  const save = f.requests.find(r => r.url.pathname === '/tea/test/teaching/create/update/exam/info/');
  assert.ok(save, app.message);
  const body = JSON.parse(save.options.body);
  assert.equal(body.group_list.length, 1);
  assert.equal(body.group_list[0].name, '选择题');
  // saveExam 按小问展开：3301004 两问 + 3301005 一问。
  assert.deepEqual(body.group_list[0].question_list.map(q => [q.id, q.ask_id, q.score]), [[3301004, 3301, 2], [3301004, 3302, 3], [3301005, 3303, 1]]);
});

test('editing a task restores detail option fields and recipient mode', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('2');
  await app.handle('e');
  const edit = app.taskEdit;
  assert.equal(edit.answerOpenType, 2);
  assert.equal(edit.scoreShowType, 2);
  assert.equal(edit.standardSet, 1);
  assert.equal(edit.standardValue, 85);
  assert.equal(edit.standardReward, 3);
  assert.equal(edit.demand, '独立完成');
  assert.equal(edit.scoreSet, 1);
  assert.equal(edit.checkedGroups.has('39834:1'), true);
  assert.equal(edit.checkedStudents.has('39834:1'), true);
  const frame = app.render(140, 40);
  assert.match(frame, /答案开放：截止时/);
  assert.match(frame, /显示成绩：答案开放后显示/);
  assert.match(frame, /达标率：正确率 ≥ 85% 奖励 3 分/);
});

test('paper PDF generation uses the web payload and validates download before exclusive save', async () => {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const calls = [];
  const client = new ApiClient({ uid: '71', sessionid: 'pdf-session', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (url.pathname.endsWith('/print_pdf/')) return { ok: true, json: async () => ({ response: 'ok', data: { download_url: 'https://file.5gzhike.com/task.pdf' } }) };
    return { ok: true, arrayBuffer: async () => Buffer.from('%PDF-1.7\nbody') };
  } });
  const features = new FeatureStore(client);
  const url = await features.generateTaskPaperPdf({ taskId: 432510 });
  const request = calls[0];
  assert.equal(request.options.method, 'POST');
  assert.deepEqual(JSON.parse(request.options.body), {
    html_url: 'https://tea.5gzhike.com/b/paper-print?tea_task_id=432510&save=1', obj_id: 432510,
  });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '5g-paper-'));
  const target = path.join(dir, 'task.pdf');
  const saved = await features.downloadTaskPaperPdf(url, target);
  assert.match((await fs.readFile(target)).toString(), /^%PDF-/);
  assert.equal(saved.size, 13);
  await assert.rejects(features.downloadTaskPaperPdf(url, target), /EEXIST/);
  await fs.rm(dir, { recursive: true, force: true });
});

test('paper PDF generation locks uncertain requests and rejects untrusted or non-PDF downloads', async () => {
  const { ApiError } = require('../api');
  const interrupted = new FeatureStore({ request: async () => { const error = new ApiError('unknown'); error.uncertain = true; throw error; } });
  await assert.rejects(interrupted.generateTaskPaperPdf({ taskId: 1 }), /unknown/);
  await assert.rejects(interrupted.generateTaskPaperPdf({ taskId: 1 }), /未知/);
  const unsafe = new FeatureStore({ request: async () => ({ download_url: 'https://attacker.invalid/file.pdf' }) });
  await assert.rejects(unsafe.generateTaskPaperPdf({ taskId: 1 }), /不受信任/);
  const badPdf = new FeatureStore({ fetch: async () => ({ ok: true, arrayBuffer: async () => Buffer.from('{"error":1}') }) });
  await assert.rejects(badPdf.downloadTaskPaperPdf('https://file.5gzhike.com/a.pdf', '/tmp/not-a-pdf'), /不是有效 PDF/);
});

test('paper PDF action is confirmed in task detail and preserves the existing publish shortcut', async () => {
  const app = new App({});
  const generated = [];
  app.live = true;
  app.features = {
    paperPdfWriteUncertain: false,
    generateTaskPaperPdf: async ({ taskId }) => { generated.push(taskId); return new URL('https://file.5gzhike.com/task.pdf'); },
  };
  app.taskDetail = { row: { id: 42, rs_id: 43, name: '测试作业' }, detail: {} };
  await app.handleTaskDetail('P');
  assert.equal(app.confirmAction.type, 'paper-pdf-generate');
  assert.match(app.message, /测试作业/);
  assert.deepEqual(generated, []);
  const action = app.confirmAction;
  app.confirmAction = null;
  await app.executeConfirmedAction(action);
  assert.deepEqual(generated, [43]);
  assert.ok(app.paperPdfPathInput);
  await app.handleTaskDetail('', { name: 'escape' });
  assert.equal(app.paperPdfPathInput, null);
  assert.equal(app.paperPdfDownloadUrl, null);
  let publishRow;
  app.features.tasks = [{ id: 42, name: '测试作业' }];
  app.browsePage = 'tasks';
  app.openPublishPicker = (row, kind) => { publishRow = { row, kind }; return true; };
  await app.handleTaskBrowse('p', {});
  assert.deepEqual(publishRow, { row: app.features.tasks[0], kind: 'task' }, 'lowercase p remains the task-list publish action');
});

test('custom correction standard list and preview use school API read-only contracts', async () => {
  const calls = [];
  const { FeatureStore } = require('../features');
  const client = new ApiClient({ uid: '71', sessionid: 'school-session', uuid: 'school-uuid', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    const data = url.pathname.includes('/search_correct_standard/')
      ? { standard_list: [{ id: 19, name: '作文标准', q_type_id: 4 }], total_num: 1, total_page: 1, cur_page: 1, per_page: 20 }
      : { correct_res: [{ name: '内容完整', status: 1 }], modeInfo: { name: '作文标准' } };
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  client.schoolId = 10;
  const features = new FeatureStore(client);
  const list = await features.searchCustomCorrectionStandards({ page: 2 });
  assert.equal(list.standards[0].id, 19);
  const request = calls[0];
  assert.equal(request.url.origin, 'https://schoolapi.5gzhike.com');
  assert.equal(request.url.searchParams.get('sessionid'), 'school-session');
  const search = JSON.parse(decodeURIComponent(request.url.pathname.split('/').at(-1)));
  assert.equal(search.tea_id, 71);
  assert.equal(search.cur_page, 2);
  assert.equal(request.options.method, 'GET');
  const detail = await features.loadCustomCorrectionStandard(19);
  assert.equal(detail.correct_res[0].name, '内容完整');
  assert.deepEqual(JSON.parse(decodeURIComponent(calls[1].url.pathname.split('/').at(-1))), { id: 19 });
  assert.equal(calls[1].options.method, 'GET');
  await assert.rejects(features.loadCustomCorrectionStandard(0), /有效 ID/);
});

test('custom correction standard detail scrolls all raw fields within terminal bounds', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  app.live = true;
  await app.openCorrection(TASK, 'task');
  const details = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`字段${index + 1}`, `内容${index + 1}`]));
  app.features.loadCustomCorrectionStandard = async () => details;
  app.correctionView.customStandards = [{ id: 19, name: '长标准' }];
  app.correctionView.customStandardIndex = 0;
  await app.handleCorrectionView('', { name: 'return' });
  const first = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(first, /字段1: 内容1/);
  assert.doesNotMatch(first, /字段30: 内容30/);
  for (let index = 0; index < 40; index++) await app.handleCorrectionView('j');
  const last = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(last, /字段30: 内容30/);
  assert.doesNotMatch(last, /字段1: 内容1/);
  assert.match(last, /详情字段/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.ok(frame.split('\r\n').every(line => line.length <= width));
  }
  await app.handleCorrectionView('', { name: 'escape' });
  assert.equal(app.correctionView.customStandardDetail, null);
});

test('custom correction standard edit confirms and posts the complete captured modeInfo', async () => {
  const calls = [];
  const modeInfo = { standard_id: 19, name: '旧名称', q_type_id: 4, stage_grade_ids: [[2, 8]], rating_dimension: [{ title: '表达', weight: '60', content: '表达清晰', extra: 1 }, { title: '结构', weight: '40', content: '结构完整' }], correct_res: [{ id: 3, status: 1, children: [{ id: 31, status: 1 }] }] };
  const client = new ApiClient({ uid: '71', sessionid: 'school-session', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    const data = url.pathname.includes('/search_correct_standard/') ? { standard_list: [{ id: 19, name: '旧名称', q_type_id: 4 }], total_num: 1, total_page: 1, cur_page: 1, per_page: 20 }
      : url.pathname.includes('/preview_standard/') ? modeInfo
        : {};
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  client.schoolId = 10;
  const { FeatureStore } = require('../features');
  const app = new App(new RealStore(client));
  app.live = true; app.features = new FeatureStore(client); app.page = 'browse';
  app.correctionView = { customStandards: [{ id: 19, name: '旧名称' }], customStandardIndex: 0, customStandardPage: 1, customStandardFilter: {}, customStandardResult: { totalPage: 1 }, customStandardDictionaries: { questionTypes: [], subjects: [], stageGrades: [] } };
  await app.handleCorrectionView('', { name: 'return' });
  await app.handleCorrectionView('e');
  await app.handleCorrectionView('X');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.ok(frame.split('\r\n').every(line => line.length <= width));
    assert.match(frame, /编辑标准名称/);
  }
  await app.handleCorrectionView('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'custom-standard-edit');
  assert.equal(calls.some(call => call.url.pathname.endsWith('/edit_standard/')), false);
  await app.handle('n');
  assert.equal(calls.some(call => call.url.pathname.endsWith('/edit_standard/')), false);
  await app.handleCorrectionView('e');
  for (const character of '旧名称新') await app.handleCorrectionView('', { name: 'backspace' });
  for (const character of '新') await app.handleCorrectionView(character);
  await app.handleCorrectionView('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'custom-standard-edit');
  await app.handle('y');
  const request = calls.find(call => call.url.pathname.endsWith('/edit_standard/'));
  assert.deepEqual(JSON.parse(request.options.body), { ...modeInfo, name: '新', user_id: 71, user_from: 2, school_id: 10 });
  assert.equal(app.features.customStandardWriteUncertain, false);
});

test('custom correction standard edit locks unknown writes and failed list refresh', async () => {
  const { FeatureStore } = require('../features');
  const modeInfo = { standard_id: 19, name: '标准', stage_grade_ids: [[2, 8]], rating_dimension: [{ title: 'A', weight: 100, content: '内容' }] };
  let fail = true;
  const features = new FeatureStore({ uid: '71', schoolId: 10, request: async () => { if (fail) { const error = new Error('unknown'); error.uncertain = true; throw error; } return {}; } });
  await assert.rejects(features.editCustomCorrectionStandard(modeInfo), /unknown/);
  assert.equal(features.customStandardWriteUncertain, true);
  fail = false;
  await assert.rejects(features.editCustomCorrectionStandard(modeInfo), /结果未知/);
  const { requests, client } = fixture();
  const app = new App(new RealStore(client));
  app.live = true; app.features = new FeatureStore(client);
  app.features.editCustomCorrectionStandard = async () => { app.features.customStandardWriteUncertain = true; };
  app.loadCustomCorrectionStandards = async () => { throw new Error('refresh failure'); };
  app.operation = async callback => { try { return await callback(); } catch (error) { app.message = error.message; return true; } };
  await app.executeConfirmedAction({ type: 'custom-standard-edit', modeInfo, view: { customStandards: [], customStandardPage: 1 } });
  assert.equal(app.features.customStandardWriteUncertain, true);
  assert.match(app.message, /刷新失败/);
});

test('custom correction standard dictionaries and filters follow the school page contract', async () => {
  const calls = [];
  const client = new ApiClient({ uid: '71', sessionid: 'school-session', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    const data = url.pathname.endsWith('/get_q_type/') ? { q_types: [{ id: 4, name: '作文' }] }
      : url.pathname.endsWith('/get_subject/') ? { s_list: [{ id: 3, name: '语文' }] }
        : url.pathname.endsWith('/get_stage_grade/') ? { stage_info: [{ id: 2, name: '高中', grade_list: [{ id: 8, name: '高二' }] }] }
          : { standard_list: [], total_num: 0, total_page: 1, cur_page: 1, per_page: 20 };
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  const features = new FeatureStore(client);
  const dictionaries = await features.loadCustomCorrectionStandardDictionaries();
  assert.deepEqual(dictionaries.questionTypes, [{ id: 4, name: '作文' }]);
  assert.deepEqual(dictionaries.subjects, [{ id: 3, name: '语文' }]);
  assert.deepEqual(dictionaries.stageGrades[0].grade_list, [{ id: 8, name: '高二' }]);
  await features.searchCustomCorrectionStandards({ name: '作文', qTypeId: 4, subjectId: 3, stageId: 2, gradeId: 8 });
  const query = JSON.parse(decodeURIComponent(calls.at(-1).url.pathname.split('/').at(-1)));
  assert.deepEqual(query, { name: '作文', q_type_id: '4', subject_id: 3, stage_id: 2, grade_id: 8, type: 3, cur_page: 1, per_page: 20, tea_id: 71 });
});

test('custom correction standard template and article-style reads use captured school query contracts', async () => {
  const calls = [];
  const client = new ApiClient({ fetchImpl: async (url, options) => {
    calls.push({ url, options });
    const data = url.pathname.includes('/get_model/') ? { standard_list: [{ id: 2, name: '模板甲' }] } : { style_list: [{ id: 5, name: '作文' }] };
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  const features = new FeatureStore(client);
  assert.equal((await features.loadCustomCorrectionStandardModels())[0].name, '模板甲');
  assert.deepEqual(JSON.parse(decodeURIComponent(calls[0].url.pathname.split('/').at(-1))), { type: 2 });
  assert.equal((await features.loadCustomCorrectionArticleStyles(4))[0].id, 5);
  assert.deepEqual(JSON.parse(decodeURIComponent(calls[1].url.pathname.split('/').at(-1))), { q_type_id: 4 });
  await assert.rejects(features.loadCustomCorrectionArticleStyles(0), /题型 ID/);
});

test('custom correction standard deletion requires exact single-id payload and locks unknown outcomes', async () => {
  const calls = [];
  let fail = true;
  const client = new ApiClient({ uid: '71', sessionid: 'school-session', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (fail) throw new Error('timeout');
    return { ok: true, json: async () => ({ response: 'ok', data: {} }) };
  } });
  const features = new FeatureStore(client);
  await assert.rejects(features.deleteCustomCorrectionStandard(19), /结果未知/);
  assert.equal(features.customStandardWriteUncertain, true);
  fail = false;
  await assert.rejects(features.deleteCustomCorrectionStandard(20), /结果未知/);
  assert.equal(calls.length, 1);
  const good = new FeatureStore(new ApiClient({ uid: '71', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ response: 'ok', data: {} }) };
  } }));
  await good.deleteCustomCorrectionStandard(19);
  const request = calls.at(-1);
  assert.equal(request.url.origin, 'https://schoolapi.5gzhike.com');
  assert.deepEqual(JSON.parse(request.options.body), { ids: [19], user_id: 71, user_from: 2 });
});

test('correction view custom standards supports confirmed dictionary filtering and name search', async () => {
  const requests = [];
  const client = new ApiClient({ uid: '71', sessionid: 'school-session', fetchImpl: async (url, options) => {
    requests.push({ url, options });
    const path = url.pathname;
    const data = path.endsWith('/get_q_type/') ? { q_types: [{ id: 4, name: '作文' }] }
      : path.endsWith('/get_subject/') ? { s_list: [{ id: 3, name: '语文' }] }
        : path.endsWith('/get_stage_grade/') ? { stage_info: [{ id: 2, name: '高中', grade_list: [{ id: 8, name: '高二' }, { id: 9, name: '高三' }] }, { id: 3, name: '初中', grade_list: [{ id: 6, name: '初三' }] }] }
          : path.includes('/search_correct_standard/') ? { standard_list: [{ id: 23, name: '作文评分' }], total_num: 1, total_page: 1, cur_page: 1, per_page: 20 }
            : { correct_res: [{ name: '结构', status: 1 }] };
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  const app = new App({ client, classes: new Map(), subjects: [] }); app.live = true; app.features = new FeatureStore(client);
  app.page = 'browse';
  app.correctionView = { kind: 'task', classes: [{ id: 20, name: '一班' }], classIndex: 0, questions: [] };
  await app.handleCorrectionView('C');
  await app.handleCorrectionView('t');
  let query = JSON.parse(decodeURIComponent(requests.filter(call => call.url.pathname.includes('/search_correct_standard/')).at(-1).url.pathname.split('/').at(-1)));
  assert.equal(query.q_type_id, '4');
  await app.handleCorrectionView('g');
  await app.handleCorrectionView('G');
  query = JSON.parse(decodeURIComponent(requests.filter(call => call.url.pathname.includes('/search_correct_standard/')).at(-1).url.pathname.split('/').at(-1)));
  assert.equal(query.stage_id, 2);
  assert.equal(query.grade_id, 8);
  await app.handleCorrectionView('g');
  query = JSON.parse(decodeURIComponent(requests.filter(call => call.url.pathname.includes('/search_correct_standard/')).at(-1).url.pathname.split('/').at(-1)));
  assert.equal(query.stage_id, 3);
  assert.equal(query.grade_id, 0);
  assert.match(app.render(80, 24), /作文评分/);
  await app.handleCorrectionView('/');
  for (const char of '作文') await app.handleCorrectionView(char);
  await app.handleCorrectionView('', { name: 'return' });
  query = JSON.parse(decodeURIComponent(requests.filter(call => call.url.pathname.includes('/search_correct_standard/')).at(-1).url.pathname.split('/').at(-1)));
  assert.equal(query.name, '作文');
  await app.handleCorrectionView('', { name: 'return' });
  assert.equal(requests.at(-1).url.pathname.includes('/preview_standard/'), true);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
});

test('custom standard delete is individually confirmed and cancellation performs no write', async () => {
  const calls = [];
  const client = new ApiClient({ uid: '71', sessionid: 'school-session', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    const data = url.pathname.includes('/search_correct_standard/') ? { standard_list: [{ id: 19, name: '危险标准' }], total_num: 1, total_page: 1, cur_page: 1, per_page: 20 }
      : url.pathname.endsWith('/get_q_type/') ? { q_types: [] }
        : url.pathname.endsWith('/get_subject/') ? { s_list: [] }
          : url.pathname.endsWith('/get_stage_grade/') ? { stage_info: [] } : {};
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  const app = new App({ client, classes: new Map(), subjects: [] }); app.live = true; app.features = new FeatureStore(client); app.page = 'browse';
  app.correctionView = { kind: 'task', classes: [], classIndex: 0, questions: [] };
  await app.handleCorrectionView('C');
  await app.handleCorrectionView('d');
  assert.match(app.message, /影响正在批改/);
  await app.handle('n');
  assert.equal(calls.some(call => call.url.pathname.endsWith('/del_standard/')), false);
  await app.handleCorrectionView('d');
  await app.handle('y');
  const deletion = calls.find(call => call.url.pathname.endsWith('/del_standard/'));
  assert.deepEqual(JSON.parse(deletion.options.body), { ids: [19], user_id: 71, user_from: 2 });
});
