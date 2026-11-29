'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient } = require('../api');
const { FeatureStore } = require('../features');
const { App } = require('../tui');

function liveApp(handler) {
  const calls = [];
  const client = new ApiClient({ uid: '71', sessionid: 'live-session', fetchImpl: async (url, options) => {
    const path = url.pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, path, options, body });
    const data = handler(path, { url, options, body });
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  client.schoolId = 10;
  const store = { client };
  const app = new App(store);
  app.live = true;
  app.features = new FeatureStore(client);
  app.page = 'features';
  app.featurePage = 'classroom';
  app.features.classroomInfo = { lesson_id: 99, class_id: 20, subject_id: 3, class_name: '一班', total_num: 2 };
  app.features.classroomWorkspace = { info: app.features.classroomInfo };
  app.store.classes = new Map([['一班', []]]);
  app.store.subjects = ['数学'];
  app.features.onlineStudents = [
    { stu_id: 7, stu_name: '林同学', online_status: 1 },
    { stu_id: 8, stu_name: '周同学', online_status: 1 },
  ];
  app.features.classroomPermissions = [{ id: 10, status: 1 }, { id: 11, status: 1 }];
  app.onChange = () => {};
  return { app, calls };
}

test('rank uses rank_type 3, displays roster view and keeps frame in terminal bounds', async () => {
  const { app, calls } = liveApp(path => path.endsWith('/rank/list/') ? { rank_list: [{ id: 7, name: '林同学', score: 2, group_name: '一组' }] } : '');
  app.classroomView = 'live';
  await app.handle('m');
  const call = calls.find(item => item.path.endsWith('/rank/list/'));
  assert.equal(call.url.searchParams.get('lesson_id'), '99');
  assert.equal(call.url.searchParams.get('rank_type'), '3');
  assert.match(app.render(80, 24), /林同学/);
  assert.match(app.render(100, 30), /林同学/);
  assert.match(app.render(140, 40), /林同学/);
});

test('roll call requires confirmation and scores with object_type 6 before tool/end 8', async () => {
  const { app, calls } = liveApp(path => {
    if (path.endsWith('/random/roll/call/create/')) return { object_id: 501 };
    if (path.endsWith('/inlesson/online/stu/list/')) return { stu_list: [{ stu_id: 7, stu_name: '林同学', online_status: 1 }] };
    if (path.endsWith('/rank/list/')) return { rank_list: [] };
    return '';
  });
  app.classroomView = 'live';
  await app.handle('p');
  assert.equal(calls.some(item => item.path.endsWith('/random/roll/call/create/')), false);
  await app.handle('y');
  assert.equal(calls.find(item => item.path.endsWith('/random/roll/call/create/')).url.searchParams.get('stu_id'), '7');
  app.classroomView = 'live';
  await app.handle('1');
  assert.equal(app.confirmAction.type, 'classroom-tool-grade');
  await app.handle('y');
  const grade = calls.find(item => item.path.endsWith('/grade/submit/'));
  assert.deepEqual(grade.body, { lesson_id: 99, object_id: 501, object_type: 6, group_id: 0, stu_ids: [7], score: 1 });
  const end = calls.find(item => item.path.endsWith('/tool/end/'));
  assert.equal(end.url.searchParams.get('object_type'), '8');
  assert.equal(end.url.searchParams.get('object_id'), '501');
});

test('race and quick response create exact requests and stop on result status', async () => {
  const { app, calls } = liveApp(path => {
    if (path.endsWith('/all/race/create/')) return { object_id: 600 };
    if (path.endsWith('/all/race/')) return { object_id: 600, stu_id: 0, stu_name: '' };
    if (path.endsWith('/quick/response/create/')) return { object_id: 601, status: 0 };
    if (path.endsWith('/quick/response/')) return { object_id: 601, status: 1, result_list: [{ answer: 'A', stu_num: 2, rate: 100 }] };
    return '';
  });
  app.classroomView = 'live';
  await app.startRace();
  assert.equal(app.features.classroomLive.active.kind, 'race');
  assert.notEqual(app.features.classroomLive.active.timer, null);
  assert.equal(calls.find(item => item.path.endsWith('/all/race/create/')).url.searchParams.get('lesson_id'), '99');
  app.stopClassroomToolPolling();
  assert.equal(app.features.classroomLive.active.pollStopped, true);
  app.features.classroomLive.active = null;
  await app.startQuickResponse();
  const create = calls.find(item => item.path.endsWith('/quick/response/create/'));
  assert.deepEqual(create.body, { lesson_id: 99, q_type: 1 });
  assert.equal(app.features.classroomLive.active.timer, null);
  assert.equal(app.features.classroomLive.active.pollStopped, true);
  assert.equal(app.features.classroomLive.results.result_list[0].stu_num, 2);
  assert.match(app.render(), /快速作答/);
  app.stopClassroomPolling();
});

test('permission gate blocks tools and assistant writes until confirmed', async () => {
  const { app, calls } = liveApp(path => path.endsWith('/get_kt_tool/') ? { tools: [] } : '');
  app.features.classroomPermissions = [{ id: 10, status: 0 }, { id: 11, status: 0 }];
  app.classroomView = 'live';
  await app.handle('i');
  assert.equal(calls.some(item => item.path.endsWith('/get_kt_tool/')), false);
  await app.handle('g');
  await app.handle('y');
  assert.equal(calls.some(item => item.path.endsWith('/ai_begin/')), false);
  assert.match(app.message, /未开通/);
});

test('photo answer accepts a local PNG path only after entering and confirming upload', async () => {
  const { app, calls } = liveApp(path => {
    if (path.endsWith('/public/get_oss_token/')) return { accesskeyid: 'id', accesskeysecret: 'secret', securitytoken: 'token', endpoint: 'oss-cn-beijing.aliyuncs.com', bucket: 'gxketang', oss_cdn: 'https://file.5gzhike.com/' };
    if (path.endsWith('/screenshot/create/')) return { object_id: 888 };
    if (path.endsWith('/screenshot/')) return { object_id: 888, status: 0, stu_list: [] };
    return '';
  });
  const { mkdtemp, writeFile, rm } = require('node:fs/promises');
  const os = require('node:os'); const path = require('node:path');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'photo-low-'));
  const file = path.join(dir, 'answer.png');
  await writeFile(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]));
  app.features.uploadPhotoAnswerFile = async input => { assert.match(input, /^\/tmp\/photo-low-[^/]+\/answer\.png$/); return 'https://file.5gzhike.com/kt_tea_pc_online/screenshot/test.png'; };
  try {
    app.page = 'features'; app.featurePage = 'classroom'; app.classroomView = 'live';
    await app.handle('o');
    assert.equal(calls.some(call => call.path.endsWith('/get_oss_token/')), false);
    assert.equal(app.classroomPhotoPathInput, '');
    for (const char of file) await app.handle(char);
    assert.equal(app.classroomPhotoPathInput, file);
    await app.handle('', { name: 'return' });
    await new Promise(resolve => setImmediate(resolve));
    const create = calls.find(call => call.path.endsWith('/screenshot/create/'));
    assert.deepEqual(create.body, { lesson_id: 99, q_type: 6, image_url: '', image_oss_url: 'https://file.5gzhike.com/kt_tea_pc_online/screenshot/test.png' });
    assert.equal(app.features.classroomLive.active.kind, 'photo');
    await app.handle('e'); await app.handle('y');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('draw reads use the captured POST body contract and retain read-only data', async () => {
  const { app, calls } = liveApp(path => path.endsWith('/draw/get_stu_list/') ? [{ stu_id: 7 }] : path.endsWith('/draw/get/') ? { draw_data: { page_1: [[{ x: 10, y: 20, c: '#ff0000' }]] } } : '');
  const draw = await app.features.loadClassroomDraw({ classId: 20, objectId: 501, materialId: 700 });
  const get = calls.find(call => call.path.endsWith('/draw/get/'));
  assert.deepEqual(get.body, { class_id: '20', object_id: '501', object_type: '3', material_type: 2, material_id: '700' });
  assert.deepEqual(draw.draw_data.page_1[0][0], { x: 10, y: 20, c: '#ff0000' });
  assert.deepEqual(app.features.classroomLive.drawStudents, [{ stu_id: 7 }]);
});

test('handout preview token refresh preserves browser URL and clears expired credentials on failure', async () => {
  const { app, calls } = liveApp(path => path.endsWith('/refresh_preview_token/') ? { access_token: 'new-access', access_token_expired_time: new Date(Date.now() + 1800000).toISOString(), refresh_token: 'new-refresh', refresh_token_expired_time: new Date(Date.now() + 86400000).toISOString() } : '');
  const url = 'https://office-cn-beijing.imm.aliyuncs.com/office/p/file';
  app.features.classroomPreviewToken = { access_token: 'old-access', access_token_expired_time: new Date(Date.now() + 4 * 60000).toISOString(), refresh_token: 'old-refresh', refresh_token_expired_time: new Date(Date.now() + 86400000).toISOString(), weboffice_url: url };
  app.features.classroomPreviewToken.access_token_expired_time = new Date(Date.now() + 6 * 60000).toISOString();
  const fresh = await app.features.ensureClassroomPreviewToken(Date.now());
  assert.equal(fresh.access_token, 'old-access');
  assert.equal(calls.length, 0);
  app.features.classroomPreviewToken.access_token_expired_time = new Date(Date.now() + 4 * 60000).toISOString();
  const renewed = await app.features.ensureClassroomPreviewToken();
  assert.equal(calls.filter(call => call.path.endsWith('/refresh_preview_token/')).length, 1);
  assert.equal(calls[0].body.access_token, 'old-access');
  assert.equal(renewed.access_token, 'new-access');
  assert.equal(renewed.weboffice_url, url);
  const unchanged = await app.features.ensureClassroomPreviewToken();
  assert.equal(unchanged.access_token, 'new-access');
  assert.equal(calls.filter(call => call.path.endsWith('/refresh_preview_token/')).length, 1);
});

test('handout preview refresh failure clears the stale token', async () => {
  const { app } = liveApp(() => { throw new Error('offline'); });
  app.features.classroomPreviewToken = { access_token: 'old', access_token_expired_time: new Date(Date.now() + 60000).toISOString(), refresh_token: 'refresh', refresh_token_expired_time: new Date(Date.now() + 86400000).toISOString(), weboffice_url: 'https://example.invalid' };
  await assert.rejects(app.features.ensureClassroomPreviewToken(), /续期失败/);
  assert.equal(app.features.classroomPreviewToken, null);
});

test('AI host requests use captured path and exclude teacher session query fields', async () => {
  const { app, calls } = liveApp(path => path.endsWith('/assistant_info/') ? { info: { name: '吉仔助手', description: '课堂助手' } } : '');
  const info = await app.features.loadAssistantInfo('数学');
  const call = calls.find(item => item.path.endsWith('/assistant_info/'));
  assert.equal(call.url.origin, 'https://aiapi.5gzhike.com');
  assert.deepEqual(Object.fromEntries(call.url.searchParams), { assistant_name: '数学', default_assistant_id: '17' });
  assert.equal(info.name, '吉仔助手');
});

test('classroom analysis tabs and page navigation select separate data lists', async () => {
  const report = { participation_list: [{ stu_name: '参与学生', value: 99 }], kt_score_list: Array.from({ length: 12 }, (_, i) => ({ stu_name: `得分${i}`, value: i })), question_rate_list: [{ stu_name: '答题学生', value: 75, all_num: 8, wrong_num: 1, half_num: 2 }] };
  const { app } = liveApp(() => report);
  app.features.classroomLive.analysis = report;
  app.lessonAnalysisDetail = report;
  app.features.classroomWorkspace = { info: {} };
  app.classroomInfo = { lesson_id: 99, class_id: 20 };
  app.features.classroomInfo = { lesson_id: 99, class_id: 20 };
  app.page = 'features'; app.featurePage = 'classroom'; app.classroomView = 'analysis';
  const clean = () => app.render(140, 32).replace(/\x1b\[[0-9;]*m/g, '');
  app.handleClassroomWorkspace = async (str, key) => {
    const tabs = ['participation', 'score', 'accuracy'];
    if (str === 'l' || str === 'h') app.classroomAnalysisTab = tabs[(tabs.indexOf(app.classroomAnalysisTab) + (str === 'l' ? 1 : 2)) % 3];
    if (str === ']') app.classroomAnalysisPage = (app.classroomAnalysisPage || 0) + 1;
    return true;
  };
  app.classroomAnalysisTab = 'participation';
  await app.handle('A');
  assert.equal(app.classroomView, 'analysis');
  assert.match(clean(), /参与学生/);
  await app.handle('l');
  assert.equal(app.classroomView, 'analysis');
  assert.equal(app.classroomAnalysisTab, 'score');
  assert.match(clean(), /得分0/);
  await app.handle(']');
  assert.match(clean(), /第 2\/2 页/);
  await app.handleClassroomWorkspace('l');
  assert.match(clean(), /答题学生/);
  assert.match(clean(), /半对 2/);
});

test('handout annotation grid renders within common terminal widths', async () => {
  const { app } = liveApp(() => '');
  app.features.classroomWorkspace = { info: {} };
  app.features.classroomHandoutDetail = { name: '讲义', q_list: [] };
  app.features.classroomHandoutDraw = { draw_data: { page_1: [[{ x: 10, y: 10, c: '#ff0000' }, { x: 100, y: 80, c: '#ff0000' }]] } };
  app.features.classroomDrawPage = 1;
  app.page = 'features'; app.featurePage = 'classroom'; app.classroomView = 'handout-detail';
  for (const [width, height] of [[80, 24], [100, 30], [140, 40]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => require('../ui').textWidth(line) <= width - 1));
    assert.match(lines.join('\n'), /•|·/);
  }
});

test('classroom analysis response is retained and rendered', async () => {
  const report = { class_name: '一班', subject_name: '数学', lesson_long_obj: { H: 0, M: 35, S: 12 }, stu_num: 30, online_stu_num: 28, participation_score: 50, question_rate: 80, knowledge_rate: 70, participation_list: [{ stu_name: '林同学', value: 80 }] };
  const { app, calls } = liveApp(path => path.endsWith('/make_lesson_analysis/') ? report : '');
  app.classroomView = 'students';
  app.featurePage = 'classroom';
  app.store.classes = new Map([['一班', []]]);
  app.store.subjects = ['数学'];
  app.confirmAction = { type: 'classroom-analysis' };
  await app.handle('y');
  assert.equal(calls.filter(item => item.path.endsWith('/make_lesson_analysis/')).length, 1);
  assert.equal(app.features.classroomLive.analysis, report);
  assert.equal(app.classroomView, 'analysis');
  app.featureIndex = 0;
  app.page = 'features';
  app.featurePage = 'classroom';
  app.features.classroomWorkspace = { info: app.features.classroomInfo };
  const frame = require('../ui').render(app, 140, 30).replace(/\x1b\[[0-9;]*m/g, '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  assert.match(frame, /35分12秒/);
  assert.match(frame, /林同学/);
});
