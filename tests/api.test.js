'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient, RealStore } = require('../api');
const { App } = require('../tui');

function fixture() {
  const requests = [];
  let score = 4, failWrite = false, failRank = false, expired = false;
  const client = new ApiClient({ uid: '71', sessionid: 'test-session', fetchImpl: async (url, options) => {
    requests.push({ url, options });
    if (expired) return { ok: true, json: async () => ({ response: 'fail', error: 9, message: '会话过期' }) };
    let data;
    switch (url.pathname) {
      case '/base/account/auth/': data = { uid: 71, sessionid: 'new-session' }; break;
      case '/tea/test/teaching/tea/info/': data = { id: 10, tea_name: '测试教师' }; break;
      case '/tea/test/common/class/list/': data = { class_list: [{ id: 20, grade_name: '七年级', name: '一班', subject_list: [{ id: 3, name: '数学' }, { id: 4, name: '语文' }] }] }; break;
      case '/tea/test/common/stu/list/': data = { stu_list: [{ stu_id: 100, stu_name: '测试学生', username: 'test' }] }; break;
      case '/tea/study/new/class/list/v2/': data = { class_list: [{ class_id: 20, class_name: '一班', grade_name: '七年级', stage_id: 2 }] }; break;
      case '/tea/test/common/score/summary/': data = { class_info: { id: 20, name: '一班', grade_name: '七年级' }, subject_id: 0, subject_name: '全部学科', start_date: '2026-11-01', end_date: '2026-11-27', sort: url.searchParams.get('sort'), student_list: [{ id: 100, name: '测试学生', total_score: 2 }], group_list: [], student_summary: {}, group_summary: {} }; break;
      case '/tea/test/common/score/detail/': data = { summary: { total_score: 2 }, detail_list: [{ id: 1, add_time: '2026-11-27', score: 2, content: '表现良好' }] }; break;
      case '/tea/test/common/rank/list/':
        if (failRank) throw new Error('offline');
        data = { rank_list: [{ id: 100, name: '测试学生', score }] }; break;
      case '/tea/test/common/rank/detail/': data = { '2026-11-27': [{ score_type: '课堂表现', score: 1 }] }; break;
      case '/tea/test/common/grade/submit/':
        if (failWrite) throw new Error('timeout');
        score += JSON.parse(options.body).score;
        data = {}; break;
      default: throw new Error('unknown request');
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  return { client, requests, store: new RealStore(client), failWrite: () => { failWrite = true; }, failRank: () => { failRank = true; }, expire: () => { expired = true; } };
}

async function setup() {
  const f = fixture();
  await f.store.initialize();
  f.app = new App(f.store);
  await f.app.refresh(true);
  return f;
}

test('expired session invokes persistence cleanup hook', async () => {
  let cleared = 0;
  const client = new ApiClient({ uid: '71', sessionid: 'old', sessionInvalidHandler: () => { cleared++; }, fetchImpl: async () => ({ ok: true, json: async () => ({ response: 'fail', error: 9, message: 'expired' }) }) });
  await assert.rejects(client.request('/tea/test/teaching/tea/info/'), /expired/);
  assert.equal(client.expired, true);
  assert.equal(cleared, 1);
});

test('catalog runner allows only confirmed safe GET endpoints', async () => {
  const f = fixture();
  const entry = { id: 'GET_TEA_INFO', origin: 'teacher', methods: ['GET'], risk: 'read', template: '/tea/test/teaching/tea/info/' };
  const data = await f.client.catalogRequest(entry);
  assert.equal(data.tea_name, '测试教师');
  assert.equal(f.requests[0].options.method, 'GET');
  await assert.rejects(f.client.catalogRequest({ ...entry, methods: ['POST'] }), /仅支持方法明确的 GET/);
  await assert.rejects(f.client.catalogRequest({ ...entry, risk: 'write' }), /允许清单/);
  await assert.rejects(f.client.catalogRequest({ ...entry, id: 'UNREVIEWED' }), /允许清单/);
  await assert.rejects(f.client.catalogRequest({ ...entry, origin: 'ai' }), /特殊域名/);
  await assert.rejects(f.client.catalogRequest({ ...entry, template: '/path/{id}/' }), /需要业务参数/);
});

test('feature queries build documented requests and load report details', async () => {
  const { FeatureStore } = require('../features');
  const calls = [];
  const client = { request: async (url, opts = {}) => {
    calls.push({ url, opts });
    if (url.endsWith('/classroom/class/list/')) return { class_list: [{ class_id: 3, class_name: '三班', subject_id: 7, subject_name: '数学' }] };
    if (url.endsWith('/classroom/lesson/info/')) return { lesson_id: 99, tea_client_id: 'web', date: '2026-11-27', study_type: 1, object_id: 0, ip_ads: '' };
    if (url.endsWith('/classroom/index/')) return { info: { lesson_id: 99 }, handouts_list: [], task_list: [], exam_list: [], permission: [] };
    if (url.endsWith('/inlesson/online/stu/list/')) return { stu_list: [{ stu_id: 8, stu_name: '小明', online_status: 1 }] };
    if (url.endsWith('/class/list/')) return { class_list: [{ id: 3, name: '三班' }] };
    if (url.endsWith('/stu/list/')) return { stu_list: [{ stu_id: 8, stu_name: '小明' }] };
    if (url.endsWith('/class/list/v2/')) return { class_list: [{ class_id: 3, class_name: '三班', grade_id: 7, grade_name: '七年级', stage_id: 2, subject_id: 0, subject_name: '' }] };
    if (url.endsWith('/score/summary/')) return { class_info: { id: 3, name: '三班' }, subject_id: 0, start_date: '2026-11-01', end_date: '2026-11-27', sort: opts.params.sort, student_list: [{ id: 8, name: '小明' }], group_list: [], student_summary: { total_score: 5 }, group_summary: {} };
    if (url.endsWith('/score/detail/')) return { summary: { total_score: 5 }, detail_list: [{ id: 1, score: 5 }] };
    throw new Error(url);
  } };
  const store = new FeatureStore(client);
  await store.loadClasses();
  await store.loadStudents(3);
  await store.loadEvaluationOptions();
  await store.loadClassroomClasses();
  const classroom = await store.loadClassroomInfo(3, 7);
  const workspace = await store.loadClassroomWorkspace({ classId: 3, subjectId: 7, lessonId: classroom.lesson_id, date: classroom.date, studyType: classroom.study_type, objectId: classroom.object_id, ipAds: classroom.ip_ads, teaClientId: classroom.tea_client_id });
  assert.equal(workspace.info.lesson_id, 99);
  await store.loadOnlineStudents(classroom.lesson_id);
  const report = await store.loadEvaluation({ classId: 3, sort: 'score_desc' });
  await store.loadEvaluationDetail('student', report.student_list[0]);
  const summaryCall = calls.find(call => call.url.endsWith('/score/summary/'));
  const detailCall = calls.find(call => call.url.endsWith('/score/detail/'));
  assert.deepEqual(summaryCall.opts.params, { class_id: 3, subject_id: 0, keyword: '', sort: 'score_desc' });
  assert.deepEqual(detailCall.opts.params, { class_id: 3, subject_id: 0, start_date: '2026-11-01', end_date: '2026-11-27', type: 1, obj_id: 8 });
  assert.equal(store.students[0].stu_name, '小明');
  assert.equal(store.classroomClasses[0].class_id, 3);
  assert.equal(store.classroomInfo.lesson_id, 99);
  assert.equal(store.onlineStudents[0].online_status, 1);
  assert.deepEqual(calls.slice(3, 7).map(call => call.url), [
    '/tea/test/classroom/class/list/',
    '/tea/test/classroom/lesson/info/',
    '/tea/test/classroom/index/',
    '/tea/test/inlesson/online/stu/list/',
  ]);
  assert.deepEqual(calls[3].opts, {});
  assert.deepEqual(calls[4].opts.params, { class_id: 3, subject_id: 7 });
  assert.deepEqual(calls[5].opts.params, { class_id: 3, subject_id: 7, lesson_id: 99, date: '2026-11-27', study_type: 1, object_id: 0, ip_ads: 'null' });
  assert.deepEqual(calls[5].opts.body, { tea_client_id: 'web' });
  assert.deepEqual(calls[6].opts.params, { lesson_id: 99 });
});

test('real API feature pages navigate, query, sort, open details and return safely', async () => {
  const f = await setup();
  f.app.page = 'features';
  await f.app.loadFeaturePage();
  assert.equal(f.app.featureRows.length, 1);
  await f.app.handle('', { name: 'return' });
  assert.equal(f.app.featurePage, 'students');
  assert.match(f.app.render(), /测试学生/);
  f.app.featurePage = 'evaluation';
  f.app.featureIndex = 0;
  await f.app.loadFeaturePage();
  await f.app.handle('', { name: 'return' });
  assert.ok(f.app.features.report);
  await f.app.handle('s');
  assert.equal(f.app.features.report.sort, 'score_asc');
  await f.app.handle('', { name: 'return' });
  assert.equal(f.app.featureDetail, true);
  assert.match(f.app.render(), /表现良好/);
  await f.app.handle('b');
  assert.equal(f.app.featureDetail, false);
  assert.equal(f.app.featurePage, 'evaluation');
  const paths = f.requests.map(request => request.url.pathname);
  assert.ok(paths.includes('/tea/test/common/score/summary/'));
  assert.ok(paths.includes('/tea/test/common/score/detail/'));
  assert.equal(f.requests.some(request => request.options.method === 'POST'), false);
});

test('feature mouse navigation opens a report row and handles empty results', async () => {
  const f = await setup();
  f.app.page = 'features';
  f.app.featurePage = 'evaluation';
  await f.app.loadFeaturePage();
  await f.app.render();
  const rowHit = f.app.hits.find(item => item.action === 'feature-row' && item.data === 0);
  await f.app.mouse({ action: 'click', x: rowHit.x, y: rowHit.y });
  assert.ok(f.app.features.report);
  await f.app.render();
  const detailHit = f.app.hits.find(item => item.action === 'feature-row' && item.data === 0);
  await f.app.mouse({ action: 'click', x: detailHit.x, y: detailHit.y });
  assert.equal(f.app.featureDetail, true);
  const empty = new (require('../features').FeatureStore)({ request: async path => path.endsWith('/class/list/v2/') ? { class_list: [] } : { class_list: [], student_list: [], group_list: [] } });
  await empty.loadEvaluationOptions();
  const app = new App(f.store);
  app.live = true; app.features = empty; app.page = 'features'; app.featurePage = 'evaluation';
  assert.match(app.render(), /暂无数据/);
});

test('real API initialization, selection, confirmed submission and server refresh', async () => {
  const { app, requests } = await setup();
  assert.equal(app.students[0].scores.数学, 4);
  app.handle('+');
  assert.equal(requests.filter(r => r.options.method === 'POST').length, 0);
  app.handle('n');
  app.handle('2');
  await app.handle('y');
  const write = requests.find(r => r.url.pathname.endsWith('/grade/submit/'));
  assert.deepEqual(JSON.parse(write.options.body), { class_id: 20, subject_id: 3, group_id: 0, stu_ids: [100], score: 2, lesson_id: 0, object_id: 0, object_type: 8 });
  assert.equal(write.url.origin, 'https://teaapi.5gzhike.com');
  assert.equal(write.url.searchParams.get('school_id'), '10');
  assert.equal(write.url.searchParams.get('u'), '71');
  assert.equal(app.students[0].scores.数学, 6);
  assert.match(app.message, /服务端已确认/);
  await app.handle('h');
  assert.match(app.render(), /课堂表现/);
  await app.handle('', { name: 'tab' });
  assert.equal(app.history, false);
  assert.equal(app.selected.size, 0);
});

test('unknown write result locks further writes and never automatically retries', async () => {
  const f = await setup();
  f.failWrite();
  f.app.handle('+');
  await f.app.handle('y');
  assert.equal(f.store.uncertain, true);
  assert.match(f.app.message, /结果未知/);
  f.app.handle('+');
  assert.equal(f.app.pending, null);
  assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 1);
});

test('successful write followed by failed refresh keeps explicit success', async () => {
  const f = await setup();
  f.failRank();
  f.app.handle('+');
  await f.app.handle('y');
  assert.match(f.app.message, /服务端已确认.*列表刷新失败/);
  assert.equal(f.store.loaded, false);
  f.app.handle('+');
  assert.equal(f.app.pending, null);
});

test('expired session disables scoring', async () => {
  const f = await setup();
  f.expire();
  await f.app.refresh();
  assert.equal(f.client.expired, true);
  assert.match(f.app.message, /会话过期/);
  f.app.handle('+');
  assert.equal(f.app.pending, null);
});

test('authentication uses public origin and consumes returned session', async () => {
  const f = fixture();
  await f.client.login({ username: 'placeholder', password: 'test-only' });
  const { url, options } = f.requests[0];
  assert.equal(url.origin, 'https://publicapi.5gzhike.com');
  assert.deepEqual(JSON.parse(options.body), { from: 2, username: 'placeholder', password: 'test-only' });
  assert.equal(f.client.sessionid, 'new-session');
});

test('empty account and terminal control sequences are safe', async () => {
  const f = fixture();
  const app = new App(f.store);
  await app.refresh(true);
  app.handle('c');
  assert.equal(app.classIndex, 0);
  assert.doesNotThrow(() => app.render());
  const { clip } = require('../ui');
  assert.ok(!clip('\x1b[2Jname', 30).includes('\x1b'));
});

test('in-flight submission ignores repeated confirmation and navigation', async () => {
  const f = await setup();
  const original = f.client.fetch;
  let release;
  f.client.fetch = async (url, options) => {
    if (url.pathname.endsWith('/grade/submit/')) await new Promise(resolve => { release = resolve; });
    return original(url, options);
  };
  f.app.handle('+');
  const pending = f.app.handle('y');
  assert.equal(f.app.busy, true);
  f.app.handle('y');
  f.app.handle('c');
  f.app.handle('', { name: 'tab' });
  assert.equal(f.app.subject, '数学');
  release();
  await pending;
  assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 1);
  assert.equal(f.app.busy, false);
});
