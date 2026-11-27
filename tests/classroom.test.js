'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient, RealStore } = require('../api');
const { App } = require('../tui');
const { FeatureStore } = require('../features');

// 课堂工作台回归：名册自动来自 index.info.stu_list、内容子页、结束讲义下发、
// 结束课堂 user_id=0、重复进入不重建课堂（HAR 证据）。
function fixture() {
  const requests = [];
  const client = new ApiClient({ uid: '71', sessionid: 'test-session', fetchImpl: async (url, options) => {
    requests.push({ url, options });
    let data;
    switch (url.pathname) {
      case '/tea/test/teaching/tea/info/': data = { id: 10, tea_name: '测试教师' }; break;
      case '/tea/test/common/class/list/': data = { class_list: [{ id: 20, grade_name: '高二', name: '17班', subject_list: [{ id: 20, name: '思想政治' }] }] }; break;
      case '/tea/test/common/stu/list/': data = { stu_list: [] }; break;
      case '/tea/study/new/class/list/v2/': data = { class_list: [] }; break;
      case '/tea/test/classroom/class/list/': data = { class_list: [{ class_id: 39834, class_name: '高二17班', grade_name: '高二', subject_id: 20, subject_name: '思想政治', lesson_id: 0, tea_client_id: '' }] }; break;
      case '/tea/test/classroom/lesson/info/': data = { lesson_id: 0, tea_client_id: '' }; break;
      case '/tea/test/classroom/index/':
        data = {
          info: {
            lesson_id: 1024701, class_id: 39834, class_name: '高二17班', tea_id: 74112, tea_name: '测试教师', total_num: 49, online_num: 1,
            stu_list: [{ stu_name: '于晨光', stu_id: 74490, online_status: 1 }, { stu_name: '余子妍', stu_id: 74492, online_status: 0 }],
          },
          handouts_list: [{ id: 600445, object_id: 538596, send_status: 1, name: '公开课讲义', book_name: '必修4', q_list: [{ resource_type: 2 }, { resource_type: 0 }] }],
          task_list: [{ id: 3, object_id: 77, name: '课后作业', send_status: 1 }],
          exam_list: [],
          permission: [{ id: 10, name: '教学工具', status: 1 }],
        };
        break;
      case '/tea/test/inlesson/online/stu/list/': data = { stu_list: [{ stu_id: 74490, stu_name: '于晨光', online_status: 1 }] }; break;
      case '/tea/test/inlesson/make_lesson_analysis/': data = ''; break;
      case '/tea/test/inlesson/down/': data = ''; break;
      case '/tea/test/classroom/handouts/send_material/end/': data = ''; break;
      default: throw new Error(`unknown request ${url.pathname}`);
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  return { requests, client, store: new RealStore(client) };
}

async function started() {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.page = 'features';
  app.featurePage = 'classroom';
  await app.loadFeaturePage();
  app.featureIndex = 0;
  await app.handle('', { name: 'return' });
  await app.handle('y');
  return { ...f, app };
}

test('workspace seeds student list from index.info.stu_list', async () => {
  const { app } = await started();
  assert.ok(app.features.classroomWorkspace);
  assert.equal(app.features.onlineStudents.length, 2);
  assert.equal(app.classroomView, 'students');
  assert.match(app.render(), /高二17班/);
  assert.match(app.render(), /于晨光/);
  assert.match(app.message, /在线 1\/49/);
});

test('workspace content view cycles handouts, tasks, exams and permissions', async () => {
  const { app } = await started();
  app.handle('c');
  assert.equal(app.classroomView, 'content');
  assert.equal(app.classroomContentTab, 'handouts');
  assert.equal(app.featureRows.length, 1);
  assert.match(app.render(), /公开课讲义/);
  app.handle('', { name: 'tab' });
  assert.equal(app.classroomContentTab, 'tasks');
  assert.match(app.render(), /课后作业/);
  app.handle('', { name: 'tab' });
  assert.equal(app.classroomContentTab, 'exams');
  app.handle('', { name: 'tab' });
  assert.equal(app.classroomContentTab, 'permissions');
  assert.match(app.render(), /教学工具/);
  app.handle('s');
  assert.equal(app.classroomView, 'students');
});

test('ending a classroom handout material calls send_material/end with file_type -1', async () => {
  const { app, requests } = await started();
  app.handle('c');
  app.handle('e');
  assert.equal(app.confirmAction?.type, 'material-end');
  assert.deepEqual(app.confirmAction.params, { objectId: 538596, lessonId: 1024701, fileType: -1 });
  await app.handle('y');
  const call = requests.find(r => r.url.pathname === '/tea/test/classroom/handouts/send_material/end/');
  assert.ok(call, 'material end request missing');
  assert.deepEqual(Object.fromEntries(call.url.searchParams), {
    object_id: '538596', lesson_id: '1024701', file_type: '-1',
    sessionid: 'test-session', u: '71', device: '66666', login_client: '6', school_id: '10', from_xf: '0', uuid: call.url.searchParams.get('uuid'),
  });
  assert.match(app.message, /讲义材料发送结束/);
});

test('ending the classroom sends user_id=0 and clears workspace', async () => {
  const { app, requests } = await started();
  app.handle('x');
  assert.equal(app.confirmAction?.type, 'classroom-end');
  await app.handle('y');
  const call = requests.find(r => r.url.pathname === '/tea/test/inlesson/down/');
  assert.ok(call, 'end classroom request missing');
  assert.equal(call.url.searchParams.get('user_id'), '0');
  assert.equal(call.url.searchParams.get('lesson_id'), '1024701');
  assert.equal(app.features.classroomWorkspace, null);
  assert.equal(app.classroomView, 'students');
  assert.equal(app.featureRows.length, 1);
  assert.match(app.render(), /未开课/);
});

test('re-entering classroom keeps an active workspace instead of creating a new one', async () => {
  const { app, requests } = await started();
  const before = requests.filter(r => r.url.pathname === '/tea/test/classroom/index/').length;
  app.handle('4');
  assert.equal(app.featurePage, 'classroom');
  assert.ok(app.features.classroomWorkspace);
  assert.deepEqual(app.featureRows.map(r => r.stu_id), [74490, 74492]);
  assert.equal(requests.filter(r => r.url.pathname === '/tea/test/classroom/index/').length, before);
});

test('refresh in workspace reloads the online list and reports counts', async () => {
  const { app, requests } = await started();
  await app.handle('r');
  assert.ok(requests.some(r => r.url.pathname === '/tea/test/inlesson/online/stu/list/'));
  assert.match(app.message, /共 1 人，在线 1 人/);
});

test('workspace analysis still requires confirmation', async () => {
  const { app, requests } = await started();
  app.handle('a');
  assert.equal(app.confirmAction?.type, 'classroom-analysis');
  assert.equal(requests.some(r => r.url.pathname === '/tea/test/inlesson/make_lesson_analysis/'), false);
  await app.handle('y');
  const call = requests.find(r => r.url.pathname === '/tea/test/inlesson/make_lesson_analysis/');
  assert.deepEqual(JSON.parse(call.options.body), { lesson_id: 1024701 });
});

test('workspace mouse: view toggle, content tab and row click do not recreate classroom', async () => {
  const { app, requests } = await started();
  const indexCalls = () => requests.filter(r => r.url.pathname === '/tea/test/classroom/index/').length;
  const before = indexCalls();
  app.render(120, 32);
  const contentHit = app.hits.find(h => h.action === 'classroom-view' && h.data === 'c');
  assert.ok(contentHit, 'content view hit missing');
  app.mouse({ x: contentHit.x, y: contentHit.y, action: 'click' });
  assert.equal(app.classroomView, 'content');
  app.render(120, 32);
  const tabHit = app.hits.find(h => h.action === 'classroom-content-tab');
  assert.ok(tabHit, 'content tab hit missing');
  app.mouse({ x: tabHit.x, y: tabHit.y, action: 'click' });
  assert.equal(app.classroomContentTab, 'tasks');
  app.render(120, 32);
  const rowHit = app.hits.find(h => h.action === 'feature-row');
  app.mouse({ x: rowHit.x, y: rowHit.y, action: 'click' });
  assert.equal(app.confirmAction, null, 'row click must not start a new classroom');
  assert.equal(indexCalls(), before);
});
