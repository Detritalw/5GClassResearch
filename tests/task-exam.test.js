'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient, RealStore } = require('../api');
const { App } = require('../tui');
const { FeatureStore } = require('../features');
const { textWidth } = require('../ui');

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
  correct_info: [{ cls_name: '高二17班', teachers: ['张老师'] }],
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
      case '/tea/test/common/task/info/': data = {
        id: 432510, tea_task_id: 428759, name: TASK.name, share_type: 1, receive_type: 1, correction_type: 1,
        start_time: '2026/11/23 14:15', end_time: '2026/11/23 23:00', send_status: 1,
        answer_open_type: 2, score_show_type: 2, standard_set: 1, standard_value: 85, standard_reward: 3,
        demand: '独立完成', score_set: 1,
        class_dict: { 39834: { id: 39834, name: '高二17班' } },
        group_list: [{ id: 1, cls_id: 39834, type: 1 }], stu_list: [{ id: 1, cls_id: 39834 }],
        resource_list: [{ id: 1, resource_id: 3301004, resource_type: 1, display_name: '单选题', content: '1. 价层电子排布为 5s2 5p1 的元素位于？<br />A. 第四周期' }],
      }; break;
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
      case '/tea/test/teaching/task/correction/': data = {
        tea_task_id: 428759, name: TASK.name, correct_status: 1, wait_num: 3,
        q_list: [{ q_id: 1, q_no: 1, q_type_name: '选择题', ask_list: [{ ask_id: 11, display_name: '单选题', correct_type: 1 }] }],
      }; break;
      case '/tea/test/teaching/exam/correction/': data = {
        tea_exam_id: 7001, name: EXAM.name, correct_status: 1, q_list: [],
      }; break;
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
  app.handleObjectResult('', { name: 'escape' });
  assert.equal(app.objectResultView, null);
});

test('task correction view is read-only and switches class', async () => {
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
  await app.handleCorrectionView('', { name: 'tab' });
  const call = f.requests.filter(r => r.url.pathname === '/tea/test/teaching/task/correction/').pop();
  assert.equal(call.url.searchParams.get('receive_class_id'), '39836');
  app.handleCorrectionView('', { name: 'escape' });
  assert.equal(app.correctionView, null);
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
  await f.store.initialize();
  const app = new App(f.store);
  await setupBrowse(app);
  await app.handle('3');

  // 进行中考试：立即发布 send_type 2
  await app.handle('p');
  assert.ok(app.publishPicker);
  assert.deepEqual(app.publishPicker.options.map(o => o.sendType), [2]);
  app.handlePublishPicker('', { name: 'escape' });

  // 未开始：定时发布 send_type 1（考试固定一条“立即发布”文案，但类型是 1）
  app.browseRows[0].start_time = '2026-12-01 09:00';
  app.browseRows[0].end_time = '2026-12-01 10:00';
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
  app.browseRows[0].start_time = '2026-11-01 09:00';
  app.browseRows[0].end_time = '2026-11-01 10:00';
  await app.handle('p');
  assert.equal(app.publishPicker, null);
  assert.match(app.message, /考试已结束/);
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
