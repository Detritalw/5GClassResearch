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
      case '/tea/test/classroom/get/handouts/info/': data = { object_id: 538596, name: '公开课讲义', book_name: '必修4', q_list: [{ resource_type: 2, q_id: 966917, file_url: 'https://file.5gzhike.com/zy/lesson.pptx' }] }; break;
      case '/tea/test/draw/get_stu_list/': data = []; break;
      case '/tea/test/draw/get/': data = { draw_data: { page_1: [] } }; break;
      case '/public/get_preview_token/': data = { access_token: 'access', access_token_expired_time: '2099-11-28T00:00:00Z', refresh_token: 'refresh', refresh_token_expired_time: '2099-11-29T00:00:00Z', weboffice_url: 'https://office-cn-beijing.imm.aliyuncs.com/office/p/test' }; break;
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

test('workspace permission refresh clears stale gated classroom tools and assistant data', async () => {
  const f = fixture();
  await f.store.initialize();
  const features = new FeatureStore(f.client);
  const originalFetch = f.client.fetch;
  f.client.fetch = async (url, options) => {
    if (url.pathname === '/tea/test/classroom/index/') return { ok: true, json: async () => ({ response: 'ok', data: { info: { lesson_id: 1024701, class_id: 39834, stu_list: [] }, handouts_list: [], task_list: [], exam_list: [], permission: [{ id: 10, status: 0 }, { id: 11, status: 0 }] } }) };
    return originalFetch(url, options);
  };
  features.classroomLive.tools = [{ name: 'old tool' }];
  features.classroomLive.toolGroups = [{ subject_name: '旧科目', tools: [{ name: 'old tool' }] }];
  features.classroomLive.assistant = { name: 'old assistant' };
  features.classroomLive.aiActive = true;
  await features.loadClassroomWorkspace({ classId: 39834, subjectId: 20, lessonId: 1024701, date: '2026-11-28', studyType: 0, objectId: 0, ipAds: 'null' });
  assert.deepEqual(features.classroomLive.tools, []);
  assert.deepEqual(features.classroomLive.toolGroups, []);
  assert.equal(features.classroomLive.assistant, null);
  assert.equal(features.classroomLive.aiActive, false);
});

test('tool directory clears stale groups before failed refresh', async () => {
  const client = new ApiClient({ fetchImpl: async () => { throw new Error('network'); } });
  const features = new FeatureStore(client);
  features.classroomLive.tools = [{ name: 'old tool' }];
  features.classroomLive.toolGroups = [{ subject_name: '旧科目', tools: [{ name: 'old tool' }] }];
  await assert.rejects(features.loadClassroomTools(), /检查网络/);
  assert.deepEqual(features.classroomLive.tools, []);
  assert.deepEqual(features.classroomLive.toolGroups, []);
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

test('classroom end and material end block duplicate or uncertain writes', async () => {
  const { app, requests } = await started();
  const client = app.features.client;
  const originalRequest = client.request.bind(client);
  let failEnd = true;
  client.request = async (path, options) => {
    if (path === '/tea/test/inlesson/down/' && failEnd) { const error = new Error('timeout'); error.uncertain = true; throw error; }
    if (path === '/tea/test/classroom/handouts/send_material/end/' && failEnd) { const error = new Error('timeout'); error.uncertain = true; throw error; }
    return originalRequest(path, options);
  };
  await assert.rejects(app.features.endClassroom(1024701, 0), /timeout/);
  await assert.rejects(app.features.endClassroom(1024701, 0), /结果未知/);
  await assert.rejects(app.features.finishClassroomMaterial({ objectId: 538596, lessonId: 1024701 }), /timeout/);
  await assert.rejects(app.features.finishClassroomMaterial({ objectId: 538596, lessonId: 1024701 }), /结果未知/);
  assert.equal(requests.filter(call => call.url.pathname.endsWith('/inlesson/down/')).length, 0);
  assert.equal(requests.filter(call => call.url.pathname.endsWith('/send_material/end/')).length, 0);

  failEnd = false;
  const fresh = new FeatureStore(client);
  await fresh.endClassroom(1024701, 0);
  await assert.rejects(fresh.endClassroom(1024701, 0), /已请求结束/);
  await fresh.finishClassroomMaterial({ objectId: 538596, lessonId: 1024701 });
  await fresh.finishClassroomMaterial({ objectId: 538596, lessonId: 1024701 });
  assert.equal(requests.filter(call => call.url.pathname.endsWith('/inlesson/down/')).length, 1);
  assert.equal(requests.filter(call => call.url.pathname.endsWith('/send_material/end/')).length, 2);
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

test('forced classroom end bypasses previous uncertain and requested locks', async () => {
  const { app, requests } = await started();
  const client = app.features.client;
  const originalRequest = client.request.bind(client);
  let failEnd = true;
  client.request = async (path, options) => {
    if (path === '/tea/test/inlesson/down/' && failEnd) { const error = new Error('timeout'); error.uncertain = true; throw error; }
    return originalRequest(path, options);
  };
  await assert.rejects(app.features.endClassroom(1024701, 0), /timeout/);
  await assert.rejects(app.features.endClassroom(1024701, 0), /结果未知/);
  failEnd = false;
  await app.features.endClassroom(1024701, 0, { force: true });
  await app.features.endClassroom(1024701, 0, { force: true });
  assert.equal(requests.filter(call => call.url.pathname.endsWith('/inlesson/down/')).length, 2);
});

test('opening a classroom handout loads detail and draw snapshot before current material registration', async () => {
  const { app, requests } = await started();
  app.handle('c');
  app.featureIndex = 0;
  await app.handle('', { name: 'return' });
  assert.equal(app.classroomView, 'handout-detail');
  assert.match(app.features.classroomHandoutDetail.name, /公开课讲义/);
  const pathSequence = requests.slice(-4).map(call => call.url.pathname);
  assert.deepEqual(pathSequence, [
    '/tea/test/classroom/get/handouts/info/',
    '/tea/test/draw/get_stu_list/',
    '/tea/test/draw/get/',
    '/tea/test/classroom/handouts/send_material/end/',
  ]);
  assert.match(app.render(), /page_1/);
  assert.match(app.render(), /本页无批注/);
  await app.handle('p');
  assert.equal(app.confirmAction?.type, 'classroom-wps-preview');
  app.openExternal = url => { app.testOpenedUrl = url; };
  await app.handle('y');
  const preview = requests.find(call => call.url.pathname === '/public/get_preview_token/');
  assert.deepEqual(JSON.parse(preview.options.body), { file_path: 'zy/lesson.pptx', file_name: 'lesson.pptx' });
  assert.match(app.message, /WPS 预览链接已获取/);
  assert.equal(app.testOpenedUrl, 'https://office-cn-beijing.imm.aliyuncs.com/office/p/test');
  assert.match(app.features.classroomPreviewToken.weboffice_url, /office-cn-beijing/);
  app.copyText = value => { app.testCopiedUrl = value; app.message = '预览链接已复制到剪贴板'; };
  app.classroomView = 'handout-detail';
  await app.handleClassroomWorkspace('c');
  assert.equal(app.message, '预览链接已复制到剪贴板');
  assert.match(app.testCopiedUrl, /office-cn-beijing/);
});

test('switching classroom handouts finishes the old object first and does not re-finish the same object', async () => {
  const { app, requests } = await started();
  app.features.classroomCurrentHandoutId = 538500;
  app.handle('c');
  app.featureIndex = 0;
  const start = requests.length;
  await app.handle('', { name: 'return' });
  const handoutCalls = requests.slice(start).filter(call => [
    '/tea/test/classroom/get/handouts/info/',
    '/tea/test/draw/get_stu_list/',
    '/tea/test/draw/get/',
    '/tea/test/classroom/handouts/send_material/end/',
  ].includes(call.url.pathname));
  assert.deepEqual(handoutCalls.map(call => call.url.pathname), [
    '/tea/test/classroom/handouts/send_material/end/',
    '/tea/test/classroom/get/handouts/info/',
    '/tea/test/draw/get_stu_list/',
    '/tea/test/draw/get/',
    '/tea/test/classroom/handouts/send_material/end/',
  ]);
  assert.deepEqual(handoutCalls.filter(call => call.url.pathname.endsWith('/send_material/end/')).map(call => call.url.searchParams.get('object_id')), ['538500', '538596']);

  app.classroomView = 'content';
  app.classroomContentTab = 'handouts';
  app.featureIndex = 0;
  const repeatStart = requests.length;
  await app.handle('', { name: 'return' });
  assert.equal(requests.slice(repeatStart).filter(call => call.url.pathname.endsWith('/send_material/end/')).length, 0);
});

test('switching classroom handouts back to a previously finished object is allowed', async () => {
  const { app, requests } = await started();
  app.features.classroomHandouts = [
    { object_id: 538500, name: '讲义 A' },
    { object_id: 538596, name: '讲义 B' },
  ];
  app.features.classroomCurrentHandoutId = 538500;
  app.handle('c');
  app.featureIndex = 1;
  await app.handle('', { name: 'return' });
  app.classroomView = 'content';
  app.classroomContentTab = 'handouts';
  app.featureIndex = 0;
  const start = requests.length;
  await app.handle('', { name: 'return' });
  const endedObjects = requests.slice(start)
    .filter(call => call.url.pathname.endsWith('/send_material/end/'))
    .map(call => call.url.searchParams.get('object_id'));
  assert.deepEqual(endedObjects, ['538596', '538500']);
});

test('switching to a handout without PPT still finishes the previous material', async () => {
  const { app, requests } = await started();
  app.features.classroomCurrentHandoutId = 538500;
  app.features.getClassroomHandoutInfo = async () => ({ object_id: 538596, name: '无 PPT 讲义', q_list: [] });
  app.handle('c');
  app.featureIndex = 0;
  const start = requests.length;
  await app.handle('', { name: 'return' });
  const endCalls = requests.slice(start).filter(call => call.url.pathname.endsWith('/send_material/end/'));
  assert.equal(endCalls.length, 1);
  assert.equal(endCalls[0].url.searchParams.get('object_id'), '538500');
  assert.equal(app.features.classroomCurrentHandoutId, 0);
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


test('classroom date review reuses lesson context and tea client id', async () => {
  const f = fixture();
  await f.store.initialize();
  const features = new FeatureStore(f.client);
  await features.loadClassroomWorkspace({ classId: 39834, subjectId: 20, lessonId: 1024701, date: '2026-11-28', studyType: 0, objectId: 0, ipAds: 'null' });
  const clientId = features.classroomContext.teaClientId;
  f.client.fetchImpl = async (url, options) => {
    f.requests.push({ url, options });
    if (url.pathname === '/tea/test/classroom/index/') return { ok: true, json: async () => ({ response: 'ok', data: { info: { lesson_id: 1024701, class_id: 39834, date_time: '2026-11-27', stu_list: [] }, handouts_list: [], task_list: [], exam_list: [], permission: [] } }) };
    throw new Error(`unexpected request ${url.pathname}`);
  };
  await features.loadClassroomDate('2026-11-27');
  const call = f.requests.at(-1);
  assert.equal(call.url.searchParams.get('lesson_id'), '1024701');
  assert.equal(call.url.searchParams.get('class_id'), '39834');
  assert.equal(call.url.searchParams.get('subject_id'), '20');
  assert.equal(call.url.searchParams.get('date'), '2026-11-27');
  assert.deepEqual(JSON.parse(call.options.body), { tea_client_id: clientId });
  assert.equal(features.classroomDate, '2026-11-27');
});

test('classroom date review rolls back when response changes lesson id', async () => {
  const f = fixture();
  await f.store.initialize();
  const features = new FeatureStore(f.client);
  await features.loadClassroomWorkspace({ classId: 39834, subjectId: 20, lessonId: 1024701, date: '2026-11-28', studyType: 0, objectId: 0, ipAds: 'null' });
  const original = features.classroomWorkspace;
  f.client.fetch = async () => ({ ok: true, json: async () => ({ response: 'ok', data: { info: { lesson_id: 999, class_id: 39834, stu_list: [] }, handouts_list: [], task_list: [], exam_list: [], permission: [] } }) });
  await assert.rejects(features.loadClassroomDate('2026-11-27'), /课堂 ID 不匹配/);
  assert.equal(features.classroomWorkspace, original);
  assert.equal(features.classroomInfo.lesson_id, 1024701);
  assert.equal(features.classroomDate, '2026-11-28');
});

test('classroom date review restores the previous workspace after a request failure', async () => {
  const f = fixture();
  await f.store.initialize();
  const features = new FeatureStore(f.client);
  await features.loadClassroomWorkspace({ classId: 39834, subjectId: 20, lessonId: 1024701, date: '2026-11-28', studyType: 0, objectId: 0, ipAds: 'null' });
  const original = features.classroomWorkspace;
  f.client.fetch = async () => { throw new Error('network unavailable'); };
  await assert.rejects(features.loadClassroomDate('2026-11-27'), /请求中断/);
  assert.equal(features.classroomWorkspace, original);
  assert.equal(features.classroomInfo.lesson_id, 1024701);
  assert.equal(features.classroomDate, '2026-11-28');
});
