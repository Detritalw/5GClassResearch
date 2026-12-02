'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient } = require('../api');
const { FeatureStore } = require('../features');
const { App } = require('../tui');
const { textWidth } = require('../ui');

function liveApp(handler) {
  const calls = [];
  const client = new ApiClient({ uid: '71', sessionid: 'live-session', fetchImpl: async (url, options) => {
    const path = url.pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, path, options, body });
    if (options.headers?.Accept === 'text/event-stream') {
      const encoder = new TextEncoder();
      const events = ['data: {"content":"回复","chat_id":91,"p_r_id":"next","references":[]}\n\n', 'data: [DONE]\n\n'];
      return { ok: true, status: 200, body: new ReadableStream({ start(controller) { events.forEach(event => controller.enqueue(encoder.encode(event))); controller.close(); } }) };
    }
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

test('classroom tool list follows selection and stays within terminal height', () => {
  const { app } = liveApp(() => ({}));
  app.classroomView = 'live';
  app.features.classroomLive.tools = Array.from({ length: 30 }, (_, index) => ({ subject_name: '数学', name: `工具${index + 1}`, file_url: `https://tools.example.invalid/${index + 1}` }));
  app.featureIndex = 29;
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => require('../ui').textWidth(line) <= width - 1));
    assert.match(frame, /工具30/);
    assert.match(frame, /› 数学 · 工具30/);
  }
});

test('classroom tool loader preserves subject groups and renders selected group context', async () => {
  const { app } = liveApp(path => path.endsWith('/get_kt_tool/') ? { tools: [
    { subject_name: '数学', tools: [{ name: '几何实验室', file_url: 'https://tools.example.invalid/geo' }] },
    { subject_name: '语文', tools: [{ name: '古诗词学习', file_url: 'https://tools.example.invalid/poem' }] },
  ] } : '');
  await app.features.loadClassroomTools();
  assert.deepEqual(app.features.classroomLive.toolGroups.map(group => [group.subject_name, group.tools.length]), [['数学', 1], ['语文', 1]]);
  app.page = 'features'; app.featurePage = 'classroom'; app.classroomView = 'live'; app.featureIndex = 1;
  const frame = app.render(80, 24).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(frame, /语文 · 1 项/);
  assert.match(frame, /古诗词学习/);
});

test('rank uses rank_type 3, sorts locally and renders empty state within terminal bounds', async () => {
  const { app, calls } = liveApp(path => path.endsWith('/rank/list/') ? { rank_list: [
    { id: 7, name: '林同学', score: 2, group_name: '一组' },
    { id: 8, name: '周同学', score: 5, group_name: '二组' },
    { id: 9, name: '陈同学', score: 5, group_name: '一组' },
  ] } : '');
  app.classroomView = 'live';
  await app.handle('m');
  const call = calls.find(item => item.path.endsWith('/rank/list/'));
  assert.equal(call.url.searchParams.get('lesson_id'), '99');
  assert.equal(call.url.searchParams.get('rank_type'), '3');
  assert.match(app.render(80, 24), /林同学/);
  assert.deepEqual(app.classroomRankingRows.map(row => row.name), ['陈同学', '周同学', '林同学']);
  const original = app.features.classroomLive.ranking.map(row => row.name);
  await app.handle('O');
  assert.deepEqual(app.classroomRankingRows.map(row => row.name), ['林同学', '陈同学', '周同学']);
  assert.deepEqual(app.features.classroomLive.ranking.map(row => row.name), original);
  assert.match(app.render(100, 30), /林同学/);
  assert.match(app.render(140, 40), /林同学/);
  const empty = liveApp(path => path.endsWith('/rank/list/') ? { rank_list: [] } : '').app;
  empty.features.classroomWorkspace = { info: empty.features.classroomInfo };
  empty.features.classroomInfo = { ...empty.features.classroomInfo, online_num: 0, total_num: 2 };
  empty.classroomView = 'live';
  await empty.handle('m');
  assert.match(empty.render(80, 24), /当前暂无课堂排名/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = empty.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => require('../ui').textWidth(line) <= width - 1));
  }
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
  assert.equal(app.features.classroomLive.rollCalls[0].status, '已评分（+1 分）');
});

test('classroom tool end failure after a successful grade never replays the grade', async () => {
  let failEnd = true;
  const { app, calls } = liveApp(path => {
    if (path.endsWith('/random/roll/call/create/')) return { object_id: 503 };
    if (path.endsWith('/inlesson/online/stu/list/')) return { stu_list: [{ stu_id: 7, stu_name: '林同学', online_status: 1 }] };
    if (path.endsWith('/rank/list/')) return { rank_list: [] };
    if (path.endsWith('/grade/submit/')) return {};
    if (path.endsWith('/tool/end/')) {
      if (failEnd) { failEnd = false; throw new Error('end interrupted'); }
      return {};
    }
    return '';
  });
  app.classroomView = 'live';
  await app.startRollCall();
  app.confirmAction = { type: 'classroom-tool-grade', score: 1, studentId: 7, objectId: 503, objectType: 6 };
  await app.executeConfirmedAction(app.confirmAction);
  assert.equal(calls.filter(item => item.path.endsWith('/grade/submit/')).length, 1);
  assert.equal(app.features.classroomLive.active.gradeSubmitted, true);
  assert.equal(app.features.classroomLive.rollCalls[0].status, '已评分（+1 分）');
  assert.ok(app.features.classroomLive.active);
  assert.match(app.message, /按 e 确认单独重试结束/);
  app.confirmAction = { type: 'classroom-tool-end' };
  await app.executeConfirmedAction(app.confirmAction);
  assert.equal(calls.filter(item => item.path.endsWith('/grade/submit/')).length, 1);
  assert.equal(calls.filter(item => item.path.endsWith('/tool/end/')).length, 2);
  assert.equal(app.features.classroomLive.active, null);
});

test('unknown classroom grade result locks every later classroom score attempt', async () => {
  const { app, calls } = liveApp(() => '');
  app.features.client.fetch = async () => { throw new Error('connection interrupted'); };
  await assert.rejects(app.features.submitClassroomScore({ lessonId: 99, studentIds: [7], score: 1, objectId: 503, objectType: 6 }), /结果未知/);
  const count = calls.filter(item => item.path.endsWith('/grade/submit/')).length;
  await assert.rejects(app.features.submitClassroomScore({ lessonId: 99, studentIds: [7], score: 1, objectId: 503, objectType: 6 }), /结果未知/);
  assert.equal(calls.filter(item => item.path.endsWith('/grade/submit/')).length, count);
  assert.equal(app.features.classroomGradeUncertain, true);
});

test('roll call timeout warns without ending and records explicit unscored completion', async () => {
  const { app } = liveApp(path => {
    if (path.endsWith('/random/roll/call/create/')) return { object_id: 502 };
    if (path.endsWith('/inlesson/online/stu/list/')) return { stu_list: [{ stu_id: 7, stu_name: '林同学', online_status: 1 }] };
    if (path.endsWith('/rank/list/')) return { rank_list: [] };
    return '';
  });
  const originalSetTimeout = global.setTimeout;
  global.setTimeout = (callback, delay, ...args) => delay === 120000 ? { callback, args, unref() {} } : originalSetTimeout(callback, delay, ...args);
  try {
    await app.startRollCall();
    assert.equal(app.features.classroomLive.rollCalls[0].status, '待评分');
    app.features.classroomLive.active.timeoutTimer.callback(...app.features.classroomLive.active.timeoutTimer.args);
    assert.match(app.message, /仍可评分或按 e 结束/);
    assert.ok(app.features.classroomLive.active);
    app.confirmAction = { type: 'classroom-tool-end' };
    await app.executeConfirmedAction(app.confirmAction);
    assert.equal(app.features.classroomLive.rollCalls[0].status, '已结束未评分');
    assert.equal(app.features.classroomLive.active, null);
    assert.match(app.render(80, 24).replace(/\x1b\[[0-9;]*m/g, ''), /最近点名：林同学 · 已结束未评分/);
  } finally {
    global.setTimeout = originalSetTimeout;
  }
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

test('quick response detail lists each captured student and grades the selected student only', async () => {
  const { app, calls } = liveApp(() => '');
  app.classroomView = 'live';
  app.features.classroomWorkspace = { info: app.features.classroomInfo };
  app.features.classroomLive.active = { kind: 'quick', objectId: 611 };
  app.features.classroomLive.results = { q_type: 1, result_list: [
    { answer: 'A', stu_num: 2, stu_list: [{ stu_id: 7, stu_name: '林同学' }, { stu_id: 8, stu_name: '周同学' }] },
    { answer: '未知答案', stu_num: 1, stu_list: [{ stu_id: 9, stu_name: '吴同学' }] },
  ] };
  await app.handle('d');
  assert.deepEqual(app.featureRows.map(row => [row.stu_id, row.answer]), [[7, 'A'], [8, 'A'], [9, '未知答案']]);
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /未知答案/);
  await app.handle('', { name: 'down' });
  await app.handle('2');
  assert.equal(app.confirmAction.studentId, 8);
  assert.equal(app.confirmAction.score, 2);
  assert.equal(calls.length, 0);
});

test('classroom polling stops on error 50 and clears its timer when leaving the page', async () => {
  const { app } = liveApp(() => '');
  const originalSetInterval = global.setInterval;
  const originalClearInterval = global.clearInterval;
  let pollCallback;
  const cleared = new Set();
  global.setInterval = callback => { pollCallback = callback; return 9182; };
  global.clearInterval = timer => cleared.add(timer);
  try {
    app.features.loadOnlineStudents = async () => { const error = new Error('课堂已结束'); error.code = 50; throw error; };
    app.startClassroomPolling();
    assert.equal(app.classroomTimer, 9182);
    pollCallback();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.features.classroomClosed, true);
    assert.equal(app.classroomTimer, null);
    assert.ok(cleared.has(9182));
    assert.match(app.message, /课堂已结束，轮询已停止/);

    app.features.classroomClosed = false;
    app.startClassroomPolling();
    const timer = app.classroomTimer;
    app.page = 'score';
    app.stopClassroomPolling();
    assert.ok(cleared.has(timer));
    assert.equal(app.classroomTimer, null);
  } finally {
    global.setInterval = originalSetInterval;
    global.clearInterval = originalClearInterval;
  }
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

test('classroom live hides explicitly unlicensed tool buttons and shows AI study permission status', async () => {
  const { app } = liveApp(() => '');
  app.features.classroomPermissions = [{ id: 10, status: 0 }, { id: 11, status: 0 }, { id: 12, status: 0 }];
  app.page = 'features'; app.featurePage = 'classroom'; app.classroomView = 'live';
  const frame = app.render(120, 36).replace(/\x1b\[[0-9;]*m/g, '');
  assert.doesNotMatch(frame, /\[i 教学工具\]/);
  assert.doesNotMatch(frame, /\[g 吉仔助手/);
  assert.match(frame, /学校尚未开通教学工具/);
  assert.match(frame, /学校尚未开通吉仔助手/);
  assert.match(frame, /学校尚未开通 AI 助学/);
});

test('classroom live hides permission-gated entries when permission state is missing', async () => {
  const { app } = liveApp(() => '');
  app.features.classroomPermissions = [];
  app.page = 'features'; app.featurePage = 'classroom'; app.classroomView = 'live';
  const frame = app.render(120, 36).replace(/\x1b\[[0-9;]*m/g, '');
  assert.doesNotMatch(frame, /\[i 教学工具\]/);
  assert.doesNotMatch(frame, /\[g 吉仔助手/);
});

test('photo answer follows H2/H3/H5 request and response contract after confirmation', async () => {
  const { app, calls } = liveApp(path => {
    if (path.endsWith('/public/get_oss_token/')) return { accesskeyid: 'id', accesskeysecret: 'secret', securitytoken: 'token', endpoint: 'oss-cn-beijing.aliyuncs.com', bucket: 'gxketang', oss_cdn: 'https://file.5gzhike.com/' };
    if (path.endsWith('/screenshot/create/')) return { object_id: 888, image_url: 'https://file.5gzhike.com/kt_tea_pc_online/screenshot/test.png', status: 0 };
    if (path.endsWith('/screenshot/')) return { object_id: 888, status: 0, q_type: 6, image_url: 'https://private.invalid/image', stu_list: [
      { stu_id: 7, stu_name: '隐私姓名', status: 1, correct_status: 1, answer: { image: 'https://private.invalid/student.png' } },
      { stu_id: 8, stu_name: '隐私姓名2', status: 1, correct_status: 2, answer: { image: 'https://private.invalid/student2.png' } },
      { stu_id: 9, stu_name: '隐私姓名3', status: 0, correct_status: 0, answer: {} },
    ] };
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
    await app.classroomLiveTick();
    assert.deepEqual(app.features.classroomLive.results.counts, { total: 3, submitted: 2, correcting: 1, corrected: 1 });
    assert.equal(JSON.stringify(app.features.classroomLive.results).includes('隐私姓名'), false);
    assert.equal(JSON.stringify(app.features.classroomLive.results).includes('private.invalid'), false);
    await app.handle('e'); await app.handle('y');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('photo answer poll rejects mismatched IDs and malformed student status', async () => {
  const { app } = liveApp(() => ({ object_id: 777, status: 0, stu_list: [] }));
  await assert.rejects(app.features.pollPhotoAnswer(99, 888), /不匹配/);
  app.features.client.request = async () => ({ object_id: 888, status: 0, stu_list: [{ status: 9 }] });
  await assert.rejects(app.features.pollPhotoAnswer(99, 888), /状态无效/);
});

test('photo correction uses captured v2 type and only renders aggregate status', async () => {
  const { app, calls } = liveApp(path => {
    if (path.endsWith('/correct/detail/')) return {
      complete_user: [{ user_id: 7, user_name: '不应显示姓名', status: 1 }],
      not_complete: [{ user_id: 8, user_name: '也不应显示', status: 0 }], not_sub: [],
    };
    return '';
  });
  app.features.classroomLive.active = { kind: 'photo', objectId: 888, endType: 8, correcting: false };
  const status = await app.features.loadClassroomCorrectionStatus(3, 888);
  assert.deepEqual(status, { complete: 1, incomplete: 1, notSubmitted: 0 });
  assert.deepEqual(calls[0].url.searchParams.get('type'), '3');
  assert.deepEqual(calls[0].url.searchParams.get('obj_id'), '888');
  await app.features.setClassroomCorrection({ active: true, objectType: 3, objectId: 888, correctType: 2 });
  assert.equal(calls[1].path, '/tea/test/v2/inlesson/correct/begin/');
  assert.deepEqual(Object.fromEntries(['lesson_id', 'type', 'obj_id', 'correct_type'].map(key => [key, calls[1].url.searchParams.get(key)])), { lesson_id: '99', type: '3', obj_id: '888', correct_type: '2' });
  assert.equal(app.features.classroomLive.active.correcting, true);
  await app.features.setClassroomCorrection({ active: false, objectType: 3, objectId: 888, correctType: 2 });
  assert.equal(calls[2].path, '/tea/test/v2/inlesson/correct/end/');
  assert.deepEqual(Object.fromEntries([...calls[2].url.searchParams].filter(([key]) => ['lesson_id'].includes(key))), { lesson_id: '99' });
  assert.equal(app.features.classroomLive.active.correcting, false);
  const rendered = app.render(80, 24).replace(/\x1b\[[0-9;]*m/g, '');
  assert.equal(rendered.includes('不应显示姓名'), false);
  assert.equal(rendered.includes('也不应显示'), false);
});

test('photo correction is bound to active task and locks uncertain begin without retry', async () => {
  const { app, calls } = liveApp(() => ({}));
  app.features.classroomLive.active = { kind: 'quick', objectId: 888 };
  await assert.rejects(app.features.loadClassroomCorrectionStatus(3, 888), /拍照作答/);
  await assert.rejects(app.features.setClassroomCorrection({ active: true, objectType: 3, objectId: 888, correctType: 2 }), /互动不匹配/);
  app.features.classroomLive.active = { kind: 'photo', objectId: 888 };
  let attempts = 0;
  app.features.client.request = async () => { attempts += 1; throw Object.assign(new Error('timeout'), { uncertain: true }); };
  await assert.rejects(app.features.setClassroomCorrection({ active: true, objectType: 3, objectId: 888, correctType: 2 }), /timeout/);
  await assert.rejects(app.features.setClassroomCorrection({ active: true, objectType: 3, objectId: 888, correctType: 2 }), /结果未知/);
  assert.equal(attempts, 1);
});

test('photo correction TUI actions require confirmation and expose only aggregate status', async () => {
  const { app, calls } = liveApp(path => path.endsWith('/correct/detail/') ? { complete_user: [], not_complete: [], not_sub: [] } : '');
  app.classroomView = 'live';
  app.features.classroomLive.active = { kind: 'photo', objectId: 888, endType: 8, correcting: false };
  await app.handle('c');
  assert.equal(calls.length, 0);
  await app.handle('n');
  assert.equal(calls.length, 0);
  await app.handle('c'); await app.handle('y');
  assert.equal(calls.length, 0);
  await app.handle('1'); await app.handle('y');
  assert.equal(calls[0].path, '/tea/test/v2/inlesson/correct/begin/');
  await app.handle('s');
  assert.equal(calls[1].path, '/tea/test/v2/inlesson/correct/detail/');
  assert.deepEqual(app.features.classroomLive.active.correctionStatus, { complete: 0, incomplete: 0, notSubmitted: 0 });
  app.features.classroomLive.active.correcting = true;
  await app.handle('e'); await app.handle('y');
  assert.match(app.message, /先按 c/);
  assert.equal(calls.some(call => call.path.endsWith('/tool/end/')), false);
});

test('H5 classroom student conversation reads only the selected roster member and does not expose attachments', async () => {
  const { app, calls } = liveApp(() => ({ msg_list: [
    { msg_id: 123, role: 2, type: 1, content: '<p>合成提问</p>', image_list: [], add_time: '2026-12-01 17:23:32', timestamp: 1796117012 },
    { msg_id: 124, role: 3, type: 1, content: '合成回答'.repeat(100), image_list: ['https://example.invalid/private-attachment'], timestamp: 1796117015 },
  ] }));
  await app.handle('M');
  assert.equal(calls.length, 0);
  app.features.classroomLive.aiActive = true;
  app.features.classroomPermissions = [];
  await app.handle('M');
  assert.equal(calls.length, 0);
  app.features.classroomPermissions = [{ id: 11, status: 1 }];
  await assert.rejects(app.features.loadClassroomStudentMessages(999), /当前课堂名册/);
  app.featureIndex = 1;
  await app.handle('M');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/tea/test/AI/get_stu_msg/');
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].url.searchParams.get('lesson_id'), '99');
  assert.equal(calls[0].url.searchParams.get('stu_id'), '8');
  assert.equal(calls[0].body, null);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /合成提问/);
    assert.match(frame, /助手 · 2026-12-01 17:23:35 · 类型 1 · 附件 1/);
    assert.match(frame, /2026-12-01 17:23:32/);
    assert.doesNotMatch(frame, /private-attachment|<p>/);
    assert.doesNotMatch(frame, /123|124/);
    const lines = frame.split('\r\n');
    assert.ok(lines.length < height);
    assert.ok(lines.every(line => textWidth(line) < width));
  }
  await app.mouse({ action: 'down', x: 5, y: 7 });
  assert.equal(app.classroomStudentMessages.scroll, 1);
  await app.handle('r');
  assert.equal(calls.length, 2);
  await app.handle('', { name: 'escape' });
  assert.equal(app.classroomStudentMessages, null);
  assert.equal(app.featureIndex, 1);
});

test('classroom student conversation rejects malformed responses and closes on error 50', async () => {
  const { app } = liveApp(() => ({ msg_list: null }));
  app.features.classroomLive.aiActive = true;
  await app.handle('M');
  assert.equal(app.classroomStudentMessages, null);
  assert.match(app.message, /响应格式/);
  app.startClassroomPolling();
  app.features.client.fetch = async () => ({ ok: true, json: async () => ({ response: 'fail', error: 50 }) });
  await app.handle('M');
  assert.equal(app.classroomStudentMessages, null);
  assert.equal(app.classroomTimer, null);
  assert.equal(app.features.classroomClosed, true);
});

test('switching classroom clears the prior assistant state and ignores a late roster response', async () => {
  let finishRoster;
  const { app, calls } = liveApp(() => ({ info: { lesson_id: 100 }, permission: [{ id: 11, status: 1 }] }));
  const fetch = app.features.client.fetch;
  app.features.client.fetch = (url, options) => url.pathname.endsWith('/online/stu/list/')
    ? new Promise(resolve => { finishRoster = resolve; })
    : fetch(url, options);
  app.features.classroomLive.aiActive = true;
  const lateRoster = app.features.loadOnlineStudents(99);
  await app.features.loadClassroomWorkspace({ classId: 21, subjectId: 3, teaClientId: 'synthetic' });
  finishRoster({ ok: true, json: async () => ({ response: 'ok', data: { stu_list: [{ stu_id: 8 }] } }) });
  await lateRoster;
  assert.deepEqual(app.features.onlineStudents, []);
  assert.equal(app.features.classroomLive.aiActive, false);
  await app.handle('M');
  assert.equal(calls.some(call => call.path.endsWith('/get_stu_msg/')), false);
});

test('draw reads use the captured POST body contract and retain read-only data', async () => {
  const { app, calls } = liveApp(path => path.endsWith('/draw/get_stu_list/') ? [{ stu_id: 7 }] : path.endsWith('/draw/get/') ? { draw_data: { page_1: [[{ x: 10, y: 20, c: '#ff0000' }]] } } : '');
  const draw = await app.features.loadClassroomDraw({ classId: 20, objectId: 501, materialId: 700 });
  const get = calls.find(call => call.path.endsWith('/draw/get/'));
  assert.deepEqual(get.body, { class_id: '20', object_id: '501', object_type: '3', material_type: 2, material_id: '700' });
  assert.deepEqual(draw.draw_data.page_1[0][0], { x: 10, y: 20, c: '#ff0000' });
  assert.deepEqual(app.features.classroomLive.drawStudents, [{ stu_id: 7 }]);
  assert.deepEqual(calls.map(call => call.path).sort(), ['/tea/test/draw/get/', '/tea/test/draw/get_stu_list/']);
  assert.equal(calls.some(call => call.path.endsWith('/draw/save/')), false);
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

test('Office 365 usage is reported only for ow365.cn hosts with the exact web payload', async () => {
  const { app, calls } = liveApp(() => '');
  assert.equal(await app.features.reportOfficePreviewUsage('https://x1.ow365.cn/?furl=https%3A%2F%2Ffile.5gzhike.com%2Fa.pptx'), true);
  assert.equal(await app.features.reportOfficePreviewUsage('http://ow365.cn/'), true);
  assert.equal(await app.features.reportOfficePreviewUsage('https://evilow365.cn/'), false);
  assert.equal(await app.features.reportOfficePreviewUsage('https://ow365.cn.example.org/'), false);
  assert.equal(await app.features.reportOfficePreviewUsage('javascript:alert(1)'), false);
  const reports = calls.filter(call => call.path.endsWith('/public/usage/office_365/'));
  assert.equal(reports.length, 2);
  assert.equal(reports[0].url.origin, 'https://publicapi.5gzhike.com');
  assert.deepEqual(reports[0].body, { is_internal: false });
  assert.equal(JSON.stringify(reports[0]).includes('file.5gzhike.com'), false);
});

test('opening an ow365 handout reports usage while other preview hosts do not', async () => {
  const { app, calls } = liveApp(() => '');
  const opened = [];
  app.openExternal = url => opened.push(url);
  app.page = 'features'; app.featurePage = 'classroom'; app.classroomView = 'handout-detail';
  app.features.classroomHandoutDetail = { q_list: [{ resource_type: 2, file_url: 'https://x1.ow365.cn/?furl=private' }] };
  await app.handleClassroomWorkspace('', { name: 'return' });
  assert.deepEqual(opened, ['https://x1.ow365.cn/?furl=private']);
  const usage = calls.find(call => call.path.endsWith('/public/usage/office_365/'));
  assert.deepEqual(usage.body, { is_internal: false });
  app.features.classroomHandoutDetail.q_list[0].file_url = 'https://office-cn-beijing.imm.aliyuncs.com/office/p/id';
  await app.handleClassroomWorkspace('', { name: 'return' });
  assert.equal(opened.length, 2);
  assert.equal(calls.filter(call => call.path.endsWith('/public/usage/office_365/')).length, 1);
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
  const report = { participation_list: [{ stu_name: '参与学生', value: 99, detail: { source: 'interaction' } }], kt_score_list: Array.from({ length: 12 }, (_, i) => ({ stu_name: `得分${i}`, value: i, head_url: `https://img.example.invalid/${i}.png` })), question_rate_list: [{ stu_name: '答题学生', value: 75, all_num: 8, wrong_num: 1, half_num: 2 }] };
  const { app } = liveApp(() => report);
  app.features.classroomLive.analysis = report;
  app.lessonAnalysisDetail = report;
  app.features.classroomWorkspace = { info: {} };
  app.classroomInfo = { lesson_id: 99, class_id: 20 };
  app.features.classroomInfo = { lesson_id: 99, class_id: 20 };
  app.page = 'features'; app.featurePage = 'classroom'; app.classroomView = 'analysis';
  const clean = () => app.render(140, 32).replace(/\x1b\[[0-9;]*m/g, '');
  app.classroomAnalysisTab = 'participation';
  assert.equal(app.classroomView, 'analysis');
  assert.match(clean(), /参与学生/);
  await app.handleClassroomWorkspace('l');
  assert.equal(app.classroomView, 'analysis');
  assert.equal(app.classroomAnalysisTab, 'score');
  assert.match(clean(), /得分0/);
  await app.handleClassroomWorkspace('v');
  assert.match(clean(), /head_url: https:\/\/img\.example\.invalid\/0\.png/);
  const rawFrame = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.ok(rawFrame.split('\r\n').every(line => require('../ui').textWidth(line) <= 63));
  const currentAnalysisPage = app.classroomAnalysisPage;
  await app.handleClassroomWorkspace(']');
  assert.equal(app.classroomAnalysisPage, currentAnalysisPage);
  await app.handleClassroomWorkspace('v');
  await app.handleClassroomWorkspace('l');
  assert.equal(app.classroomAnalysisTab, 'accuracy');
  assert.equal(app.classroomAnalysisRaw, false);
  assert.equal(app.classroomAnalysisPage, 0);
  await app.handleClassroomWorkspace('v');
  await app.handleClassroomWorkspace('a');
  assert.equal(app.classroomAnalysisRaw, false);
  assert.equal(app.confirmAction.type, 'classroom-analysis');
  app.confirmAction = null;
  await app.handleClassroomWorkspace('h');
  assert.equal(app.classroomAnalysisTab, 'score');
  await app.handleClassroomWorkspace(']');
  assert.match(clean(), /第 2\/2 页/);
  await app.handleClassroomWorkspace('l');
  assert.match(clean(), /答题学生/);
  assert.match(clean(), /半对 2/);
});

test('handout annotation grid renders within common terminal widths', async () => {
  const { app } = liveApp(() => '');
  app.features.classroomWorkspace = { info: {} };
  app.features.classroomHandoutDetail = { object_id: 501, name: '讲义', q_list: [{ resource_type: 2, q_id: 701 }] };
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

test('handout canvas drafts are local, undoable and never alter captured annotations or send writes', async () => {
  const { app, calls } = liveApp(() => '');
  const source = [[{ x: 100, y: 100, w: 2195, h: 1235, c: '#0000ff', s: 5, t_1: 0, t_2: 0, t_3: 0, t_4: 0 }]];
  app.features.classroomWorkspace = { info: {} };
  app.features.classroomHandoutDetail = { name: '讲义', q_list: [] };
  app.features.classroomHandoutDraw = { draw_data: { page_1: source } };
  app.features.classroomDrawPage = 1;
  app.page = 'features'; app.featurePage = 'classroom'; app.classroomView = 'handout-detail';
  app.render(100, 30);
  const hit = app.hits.find(row => row.action === 'classroom-draw-canvas');
  assert.ok(hit);
  await app.mouse({ action: 'click', button: 0, x: hit.x + 2, y: hit.y + 2 });
  await app.mouse({ action: 'move', button: 0, x: hit.x + 4, y: hit.y + 3 });
  await app.mouse({ action: 'up', button: 0, x: hit.x + 4, y: hit.y + 3 });
  assert.equal(app.classroomDrawDraft('page_1').length, 1);
  assert.equal(app.classroomDrawDraft('page_1')[0].length, 2);
  assert.deepEqual(source, [[{ x: 100, y: 100, w: 2195, h: 1235, c: '#0000ff', s: 5, t_1: 0, t_2: 0, t_3: 0, t_4: 0 }]]);
  assert.match(app.render(100, 30), /本地草稿 1 笔/);
  await app.handle('u');
  assert.equal(app.classroomDrawDraft('page_1').length, 0);
  assert.equal(calls.some(call => call.path.endsWith('/draw/save/')), false);
});

test('handout canvas drafts stay isolated by lesson, handout and material', async () => {
  const { app } = liveApp(() => '');
  app.features.classroomWorkspace = { info: {} };
  app.features.classroomHandoutDetail = { object_id: 501, name: '讲义 A', q_list: [{ resource_type: 2, q_id: 701 }] };
  app.features.classroomHandoutDraw = { draw_data: { page_1: [] } };
  app.features.classroomDrawPage = 1;
  app.page = 'features'; app.featurePage = 'classroom'; app.classroomView = 'handout-detail';
  app.render(100, 30);
  const hit = app.hits.find(row => row.action === 'classroom-draw-canvas');
  await app.mouse({ action: 'click', button: 0, x: hit.x + 2, y: hit.y + 2 });
  assert.equal(app.classroomDrawDraft('page_1').length, 1);

  app.features.classroomHandoutDetail = { object_id: 502, name: '讲义 B', q_list: [{ resource_type: 2, q_id: 702 }] };
  assert.equal(app.classroomDrawDraft('page_1').length, 0);
  app.features.classroomHandoutDetail = { object_id: 501, name: '讲义 A', q_list: [{ resource_type: 2, q_id: 701 }] };
  assert.equal(app.classroomDrawDraft('page_1').length, 1);
  app.features.classroomInfo = { ...app.features.classroomInfo, lesson_id: 100 };
  assert.equal(app.classroomDrawDraft('page_1').length, 0);
});

test('ending a classroom clears its local annotation drafts only after confirmed server success', async () => {
  const { app } = liveApp(() => '');
  app.features.classroomHandoutDetail = { object_id: 501, q_list: [{ resource_type: 2, q_id: 701 }] };
  app.classroomDrawDraft('page_1').push([{ x: 1, y: 1 }]);
  app.features.endClassroom = async () => { throw new Error('结束结果未知'); };
  await app.executeConfirmedAction({ type: 'classroom-end' });
  assert.equal(app.classroomDrawDraft('page_1').length, 1);
  assert.match(app.message, /结束结果未知/);

  app.features.endClassroom = async () => true;
  await app.executeConfirmedAction({ type: 'classroom-end' });
  assert.equal(app.classroomDrawDrafts.size, 0);
  assert.equal(app.classroomDrawPointer, null);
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

test('unknown classroom analysis generation locks subsequent requests', async () => {
  const { app, calls } = liveApp(() => '');
  app.features.client.fetch = async () => { throw new Error('connection interrupted'); };
  await assert.rejects(app.features.makeClassroomAnalysis(99), /结果未知/);
  const requestCount = calls.filter(item => item.path.endsWith('/make_lesson_analysis/')).length;
  await assert.rejects(app.features.makeClassroomAnalysis(99), /结果未知/);
  assert.equal(calls.filter(item => item.path.endsWith('/make_lesson_analysis/')).length, requestCount);
  assert.equal(app.features.classroomAnalysisWriteUncertain, true);
});

test('AI assistant directory loads captured groups on ai host and safely opens only HTTP links', async () => {
  const { app, calls } = liveApp(path => path.endsWith('/tea/ai/get_assistant/') ? {
    group_list: [
      { group_name: '备课助手', group_type: 1, assistant_list: [{ assistant_id: 55, assistant_name: '试卷智能化解析', desc: '解析试卷', link: '' }] },
      { group_name: '教学助手', group_type: 4, assistant_list: [{ assistant_id: 17, assistant_name: '网页助手', desc: '进入网页', link: 'https://example.invalid/assistant', collect: 1 }] },
    ],
  } : '');
  app.page = 'browse'; app.browsePage = 'ai-assistants';
  await app.loadBrowsePage();
  assert.equal(calls[0].url.hostname, 'aiapi.5gzhike.com');
  assert.equal(calls[0].url.searchParams.has('sessionid'), false);
  assert.deepEqual(app.browseRows.map(row => row.assistant_name), ['试卷智能化解析', '网页助手']);
  app.browseIndex = 0;
  await app.handle('', { name: 'return' });
  assert.match(app.message, /没有可验证的通用对话协议/);
  assert.equal(app.assistantHistoryView, null);
  await app.handle('n');
  assert.match(app.message, /没有可验证的通用对话协议/);
  let opened = '';
  app.openExternal = value => { opened = value; };
  app.browseIndex = 1;
  await app.handle('c');
  assert.match(app.message, /确认取消收藏/);
  assert.equal(calls.some(call => call.path.endsWith('/collect_assistant/')), false);
  await app.handle('y');
  const collectionCall = calls.find(call => call.path.endsWith('/collect_assistant/'));
  assert.equal(collectionCall.url.hostname, 'aiapi.5gzhike.com');
  assert.equal(collectionCall.url.searchParams.get('assistant_id'), '17');
  assert.equal(collectionCall.url.searchParams.get('collect'), '0');
  assert.equal(app.browseRows[1].collect, 1);
  assert.match(app.message, /已取消收藏/);
  await app.handle('', { name: 'return' });
  assert.equal(opened, 'https://example.invalid/assistant');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /5G 高效课堂 \/ AI 助手/);
    assert.match(frame, /网页助手/);
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    for (const line of lines) assert.ok(require('../ui').textWidth(line) <= width - 1);
  }
  app.features.assistantGroups[1].assistant_list[0].link = 'javascript:alert(1)';
  await app.handle('', { name: 'return' });
  assert.match(app.message, /仅允许 HTTP\(S\)/);
});

test('assistant collection interruption locks further toggle attempts', async () => {
  const client = new ApiClient({ fetchImpl: async () => { throw new Error('network'); } });
  const features = new FeatureStore(client);
  const assistant = { assistant_id: 55, collect: 0 };
  await assert.rejects(features.toggleAssistantCollection(assistant), /结果未知/);
  assert.equal(features.assistantWriteUncertain, true);
  await assert.rejects(features.toggleAssistantCollection(assistant), /结果未知/);
});

test('AI session write interruption locks rename and delete without replay', async () => {
  let calls = 0;
  const features = new FeatureStore(new ApiClient({ fetchImpl: async () => { calls += 1; throw new Error('network'); } }));
  await assert.rejects(features.renameAssistantChat({ chatId: 12, title: '新标题' }), /结果未知/);
  assert.equal(features.assistantHistoryWriteUncertain, true);
  await assert.rejects(features.deleteAssistantChat(12), /结果未知/);
  assert.equal(calls, 1);
});

test('AI session rename cancellation sends nothing and failed rename does not mutate title', async () => {
  let fail = false;
  const { app, calls } = liveApp((path) => {
    if (path.endsWith('/tea/ai/get_assistant/')) return { group_list: [{ group_name: '教学助手', assistant_list: [{ assistant_id: 17, assistant_name: '网页助手' }] }] };
    if (path.endsWith('/tea/ai/history_chat/')) return { chat_list: [{ chat_id: 4, title: '原标题' }], more_chat: 0 };
    if (path.endsWith('/tea/ai/modify_title/') && fail) throw new Error('network');
    return {};
  });
  app.page = 'browse'; app.browsePage = 'ai-assistants';
  await app.loadBrowsePage(); await app.handle('h'); await app.handle('e');
  await app.handle('', { name: 'backspace' }); await app.handle('新'); await app.handle('', { name: 'enter' });
  await app.handle('n');
  assert.equal(calls.some(call => call.path.endsWith('/modify_title/')), false);
  await app.handle('e'); await app.handle('', { name: 'backspace' }); await app.handle('新'); await app.handle('', { name: 'enter' });
  fail = true;
  await app.handle('y');
  assert.equal(app.features.assistantHistory[0].title, '原标题');
  assert.equal(app.features.assistantHistoryWriteUncertain, true);
  await app.handle('e');
  assert.match(app.message, /结果未知/);
});

test('AI assistant history is read-only, paginates by chat_id cursor and opens message history', async () => {
  const { app, calls } = liveApp((path, { body }) => {
    if (path.endsWith('/tea/ai/get_assistant/')) return { group_list: [{ group_name: '教学助手', assistant_list: [{ assistant_id: 17, assistant_name: '网页助手', desc: '', link: '' }] }] };
    if (path.endsWith('/tea/ai/history_chat/')) return body.chat_id ? {
      chat_list: [{ chat_id: 8, title: '第二页', update_time: '2026-11-28' }, { chat_id: 7, title: '重复项', update_time: '2026-11-27' }], more_chat: 0,
    } : { chat_list: [{ chat_id: 9, title: '第一段', update_time: '2026-11-29' }, { chat_id: 8, title: '第二页', update_time: '2026-11-28' }], more_chat: 1 };
    if (path.endsWith('/tea/ai/history_message/')) return { msg_list: [
      { msg_id: 1, role: 2, content: '你好', timestamp: 1 },
      { msg_id: 2, role: 3, content: '<p>你好！</p>', reasoning_content: '思考内容', timestamp: 2, thumbs: 0, references: [{ title: '参考' }] },
    ] };
    if (path.endsWith('/tea/ai/msg_evaluate/')) return {};
    if (path.endsWith('/tea/ai/word_export/')) return { file_url: 'https://files.example.invalid/export.docx' };
    if (path.endsWith('/tea/ai/modify_title/')) return {};
    if (path.endsWith('/tea/ai/del_chat/')) return {};
    return '';
  });
  app.page = 'browse'; app.browsePage = 'ai-assistants';
  await app.loadBrowsePage();
  await app.handle('h');
  assert.equal(calls.at(-1).body.assistant_id, 17);
  assert.deepEqual(Object.keys(calls.at(-1).body).sort(), ['assistant_id', 'chat_id', 'title']);
  await app.handle(']');
  assert.equal(calls.at(-1).body.chat_id, 8);
  assert.deepEqual(app.features.assistantHistory.map(item => item.chat_id), [9, 8, 7]);
  app.assistantHistoryView.index = 0;
  await app.handle('', { name: 'enter' });
  const historyCall = calls.at(-1);
  assert.equal(historyCall.url.hostname, 'aiapi.5gzhike.com');
  assert.equal(historyCall.url.searchParams.get('chat_id'), '9');
  assert.equal(historyCall.url.searchParams.has('sessionid'), false);
  assert.equal(app.assistantHistoryView.messages.length, 2);
  assert.deepEqual(app.assistantHistoryView.messages[1].references, [{ title: '参考' }]);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /你好/);
    assert.doesNotMatch(frame, /<p>/);
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    for (const line of lines) assert.ok(require('../ui').textWidth(line) <= width - 1);
  }
  await app.handle('g');
  assert.equal(app.confirmAction.type, 'assistant-message-evaluate');
  assert.equal(calls.some(call => call.path.endsWith('/msg_evaluate/')), false);
  await app.handle('n');
  assert.equal(app.assistantHistoryView.messages[1].thumbs, 0);
  await app.handle('g');
  await app.handle('y');
  const evaluation = calls.find(call => call.path.endsWith('/msg_evaluate/'));
  assert.equal(evaluation.url.hostname, 'aiapi.5gzhike.com');
  assert.deepEqual(Object.fromEntries(['msg_id', 'thumbs'].map(key => [key, evaluation.url.searchParams.get(key)])), { msg_id: '2', thumbs: '1' });
  assert.equal(app.assistantHistoryView.messages[1].thumbs, 1);
  await app.handle('g');
  await app.handle('y');
  assert.equal(calls.filter(call => call.path.endsWith('/msg_evaluate/')).length, 2);
  assert.equal(calls.at(-1).url.searchParams.get('thumbs'), '0');
  await app.handle('v');
  await app.handle('y');
  assert.equal(calls.at(-1).url.searchParams.get('thumbs'), '2');
  assert.equal(app.assistantHistoryView.messages[1].thumbs, 2);
  let exported = '';
  app.openExternal = url => { exported = url; };
  await app.handle('w');
  assert.equal(exported, 'https://files.example.invalid/export.docx');
  const exportCall = calls.find(call => call.path.endsWith('/word_export/'));
  assert.equal(exportCall.url.hostname, 'aiapi.5gzhike.com');
  assert.equal(exportCall.url.searchParams.get('msg_id'), '2');
  assert.equal(exportCall.url.searchParams.has('sessionid'), false);
  await app.handle('b');
  assert.equal(app.assistantHistoryView.messages, null);
  await app.handle('b');
  assert.equal(app.assistantHistoryView, null);
  await app.handle('h');
  app.assistantHistoryView.index = 0;
  await app.handle('e');
  for (const char of '第一段'.split('')) await app.handle('', { name: 'backspace' });
  for (const char of '新标题') await app.handle(char);
  await app.handle('', { name: 'enter' });
  assert.equal(calls.some(call => call.path.endsWith('/modify_title/')), false);
  await app.handle('y');
  const rename = calls.find(call => call.path.endsWith('/modify_title/'));
  assert.deepEqual(rename.body, { chat_id: 9, title: '新标题' });
  await app.handle('d');
  assert.match(app.message, /不可恢复/);
  assert.equal(calls.some(call => call.path.endsWith('/del_chat/')), false);
  await app.handle('y');
  const deletion = calls.find(call => call.path.endsWith('/del_chat/'));
  assert.equal(deletion.url.searchParams.get('chat_id'), '9');
});

test('AI completion history save uses the captured body and locks unknown outcomes', async () => {
  let fail = false;
  const { app, calls } = liveApp((path, { body }) => {
    if (path.endsWith('/tea/ai/submit_completion/')) {
      if (fail) throw new Error('network');
      return { msg_id: 77 };
    }
    return {};
  });
  const bookInfo = { book_id: 9, modelType: 2 };
  assert.equal(await app.features.saveAssistantCompletion({ content: '回答', reasoningContent: '推理', chatId: 12, previousResponseId: 'prev', assistantId: 52, bookInfo }), 77);
  const call = calls.at(-1);
  assert.equal(call.url.hostname, 'aiapi.5gzhike.com');
  assert.deepEqual(call.body, { content: '回答', reasoning_content: '推理', chat_id: 12, previous_response_id: 'prev', extra_info: { book_info: bookInfo } });
  await assert.rejects(app.features.saveAssistantCompletion({ content: '没有会话', assistantId: 4 }), /未保存/);
  fail = true;
  await assert.rejects(app.features.saveAssistantCompletion({ content: '新回答', chatId: 13, assistantId: 4 }), /结果未知/);
  assert.equal(app.features.assistantCompletionSaveUncertain, true);
  const requestCount = calls.length;
  await assert.rejects(app.features.saveAssistantCompletion({ content: '不应重放', chatId: 13, assistantId: 4 }), /结果未知/);
  assert.equal(calls.length, requestCount);
});

test('assistant directory starts streaming chat and saves only a completed reply after confirmation', async () => {
  const { app, calls } = liveApp((path, { body }) => {
    if (path.endsWith('/tea/ai/get_assistant/')) return { group_list: [{ group_name: '通用助手', assistant_list: [{ assistant_id: 4, assistant_name: '写作助手', desc: '', link: '' }] }] };
    if (path.endsWith('/tea/ai/submit_completion/')) return { msg_id: 301 };
    return {};
  });
  app.page = 'browse'; app.browsePage = 'ai-assistants';
  await app.loadBrowsePage();
  await app.handle('', { name: 'return' });
  assert.equal(app.assistantHistoryView.compose, true);
  await app.handle('s');
  for (const character of '你好') await app.handle(character);
  await app.handle('', { name: 'return' });
  await new Promise(resolve => setImmediate(resolve));
  const stream = calls.find(call => call.options.headers?.Accept === 'text/event-stream');
  assert.equal(stream.url.origin, 'https://aiapiv2.5gzhike.com');
  assert.deepEqual(stream.body, { chat_id: 0, assistant_id: 4, deep: 0, web_search: 0, content: '你好', res_list: [], previous_response_id: '' });
  assert.equal(app.assistantHistoryView.completed, true);
  assert.match(app.render(64, 20), /AI 回复已完成/);
  assert.equal(calls.some(call => call.path.endsWith('/submit_completion/')), false);
  await app.handle('x');
  assert.equal(app.confirmAction.type, 'assistant-completion-save');
  await app.handle('n');
  assert.equal(calls.some(call => call.path.endsWith('/submit_completion/')), false);
  await app.handle('x'); await app.handle('y');
  const save = calls.find(call => call.path.endsWith('/submit_completion/'));
  assert.deepEqual(save.body, { content: '回复', reasoning_content: '', chat_id: 91, previous_response_id: 'next' });
  assert.equal(app.assistantHistoryView.messages.at(-1).msg_id, 301);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.equal(frame.split('\r\n').length, height - 1);
    assert.ok(frame.split('\r\n').every(line => require('../ui').textWidth(line) <= width - 1));
  }
});

test('assistant history continuation reuses chat id and last assistant response cursor', async () => {
  const { app, calls } = liveApp((path, { body }) => {
    if (path.endsWith('/tea/ai/get_assistant/')) return { group_list: [{ group_name: '通用助手', assistant_list: [{ assistant_id: 4, assistant_name: '写作助手' }] }] };
    if (path.endsWith('/tea/ai/history_chat/')) return { chat_list: [{ chat_id: 72, title: '旧对话' }], more_chat: 0 };
    if (path.endsWith('/tea/ai/history_message/')) return { msg_list: [
      { role: 2, content: '旧问题', previous_response_id: 'should-not-use' },
      { role: 3, content: '旧回答', previous_response_id: 'response-72' },
    ] };
    if (path.endsWith('/tea/ai/submit_completion/')) return { msg_id: 302 };
    return {};
  });
  app.page = 'browse'; app.browsePage = 'ai-assistants';
  await app.loadBrowsePage();
  app.browseIndex = 0;
  await app.handle('h');
  await app.handle('n');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.assistantHistoryView.chatId, 72);
  await app.handle('s');
  for (const character of '续写') await app.handle(character);
  await app.handle('', { name: 'return' });
  await new Promise(resolve => setImmediate(resolve));
  const stream = calls.find(call => call.options.headers?.Accept === 'text/event-stream');
  assert.equal(stream.body.chat_id, 72);
  assert.equal(stream.body.previous_response_id, 'response-72');
  assert.equal(stream.body.content, '续写');
});

test('book assistant continuation restores only server-provided book context for V3 generation and save', async () => {
  const bookInfo = { stage_id: 3, subject_id: 4, grade_id: 12, book_id: 91, book_name: '高中数学' };
  const { app, calls } = liveApp((path, { body }) => {
    if (path.endsWith('/tea/ai/get_assistant/')) return { group_list: [{ group_name: '教辅助手', assistant_list: [{ assistant_id: 52, assistant_name: '教辅' }] }] };
    if (path.endsWith('/tea/ai/history_chat/')) return { chat_list: [{ chat_id: 73, title: '教材会话' }], more_chat: 0 };
    if (path.endsWith('/tea/ai/history_message/')) return { msg_list: [
      { role: 2, content: '旧问题', extra_info: { book_info: bookInfo } },
      { role: 3, content: '旧回答', previous_response_id: 'book-response' },
    ] };
    if (path.endsWith('/tea/ai/submit_completion/')) return { msg_id: 303 };
    return {};
  });
  app.page = 'browse'; app.browsePage = 'ai-assistants';
  await app.loadBrowsePage();
  await app.handle('h');
  await app.handle('n');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(app.assistantHistoryView.bookInfo, bookInfo);
  await app.handle('s');
  for (const character of '讲解函数') await app.handle(character);
  await app.handle('', { name: 'return' });
  await new Promise(resolve => setImmediate(resolve));
  const stream = calls.find(call => call.options.headers?.Accept === 'text/event-stream');
  assert.equal(stream.url.origin, 'https://aiapi.5gzhike.com');
  assert.equal(stream.url.pathname, '/tea/ai/get_completion_v3/');
  assert.deepEqual(stream.body.extra_info, { book_info: bookInfo });
  assert.equal(stream.body.chat_id, 73);
  assert.equal(stream.body.previous_response_id, 'book-response');
  await app.handle('x'); await app.handle('y');
  const save = calls.find(call => call.path.endsWith('/submit_completion/'));
  assert.deepEqual(save.body.extra_info, { book_info: bookInfo });
  assert.equal(save.body.chat_id, 91);
});

test('book assistant continuation refuses history without book_info and sends no stream request', async () => {
  const { app, calls } = liveApp(path => {
    if (path.endsWith('/tea/ai/get_assistant/')) return { group_list: [{ group_name: '教辅助手', assistant_list: [{ assistant_id: 52, assistant_name: '教辅' }] }] };
    if (path.endsWith('/tea/ai/history_chat/')) return { chat_list: [{ chat_id: 74, title: '无上下文' }], more_chat: 0 };
    if (path.endsWith('/tea/ai/history_message/')) return { msg_list: [{ role: 3, content: '旧回答' }] };
    return {};
  });
  app.page = 'browse'; app.browsePage = 'ai-assistants';
  await app.loadBrowsePage(); await app.handle('h'); await app.handle('n');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(app.message, /缺少网页教材上下文/);
  assert.equal(calls.some(call => call.options.headers?.Accept === 'text/event-stream'), false);
});

test('AI message evaluation interruption locks later evaluations without replay', async () => {
  let calls = 0;
  const features = new FeatureStore(new ApiClient({ fetchImpl: async () => { calls++; throw new Error('network'); } }));
  const message = { msg_id: 77, thumbs: 0 };
  await assert.rejects(features.evaluateAssistantMessage({ message, thumbs: 1 }), /结果未知/);
  assert.equal(features.assistantHistoryWriteUncertain, true);
  await assert.rejects(features.evaluateAssistantMessage({ message, thumbs: 0 }), /结果未知/);
  assert.equal(calls, 1);
  assert.equal(message.thumbs, 0);
});

test('AI Word export requires a valid msg_id and trusted HTTPS URL', async () => {
  let result = { file_url: 'https://files.example.invalid/result.docx' };
  const features = new FeatureStore(new ApiClient({ fetchImpl: async url => ({ ok: true, json: async () => ({ response: 'ok', data: result }) }) }));
  assert.equal(await features.exportAssistantMessage(12), result.file_url);
  await assert.rejects(features.exportAssistantMessage(0), /msg_id/);
  result = { file_url: 'http://files.example.invalid/result.docx' };
  await assert.rejects(features.exportAssistantMessage(12), /HTTPS/);
  result = { file_url: 'https://user:pass@files.example.invalid/result.docx' };
  await assert.rejects(features.exportAssistantMessage(12), /HTTPS/);
});

test('AI teaching plan templates and recommendations are read-only and use the captured fields', async () => {
  const { app, calls } = liveApp((path, { url }) => {
    if (path.endsWith('/tea/ai/get_assistant/')) return { group_list: [] };
    if (path.endsWith('/teaching_plan/temp/list/')) return { temp_list: [{ temp_id: 3, course_name: '原始模板名', temp_info: { book_name: '教材A', catalog_name: '第一章', target: '掌握内容', course_name: '讲授', course_step: '导入', other_require: '', res_list: [{ id: 9 }] }, custom: { keep: true } }] };
    if (path.endsWith('/teaching_plan/recommend/')) return { course_list: [{ course_name: '推荐课', course_step: '导入' }] };
    if (path.endsWith('/teaching_plan/temp/del/')) return {};
    if (path.endsWith('/teaching_plan/temp/save/')) return { temp_id: 4 };
    throw new Error(`unexpected ${url}`);
  });
  app.page = 'browse'; app.browsePage = 'ai-assistants';
  await app.loadBrowsePage();
  await app.features.loadTeachingPlanTemplates();
  app.teachingPlanView = { kind: 'templates', index: 0 };
  await app.handleBrowse('n', {});
  assert.equal(app.teachingPlanView.editor.info.book_name, '教材A');
  assert.deepEqual(app.teachingPlanView.editor.info.res_list, [{ id: 9 }]);
  await app.handleBrowse('😀', {});
  await app.handleBrowse('', { name: 'backspace' });
  assert.equal(app.teachingPlanView.editor.info.book_name, '教材A');
  await app.handleBrowse('😀', {});
  await app.handleBrowse('', { name: 'backspace' });
  assert.equal([...app.teachingPlanView.editor.info.book_name].length, '教材A'.length);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    for (const line of frame.split('\r\n')) assert.ok(require('../ui').textWidth(line) <= width - 1, `${width}x${height}: ${line}`);
  }
  await app.handle('', { name: 'escape' });
  assert.equal(calls.some(item => item.path.endsWith('/teaching_plan/temp/save/')), false);
  await app.handleBrowse('n', {});
  await app.handle('', { name: 'enter' });
  assert.equal(app.confirmAction?.type, 'teaching-plan-template-save');
  assert.equal(calls.some(item => item.path.endsWith('/teaching_plan/temp/save/')), false);
  app.confirmAction.info.target = '教学目标'.repeat(18);
  const confirmFrame = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(confirmFrame, /确认保存教案模板/);
  assert.match(confirmFrame, /保留网页模板资源 1 项/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.equal(frame.split('\r\n').length, height - 1);
    assert.ok(frame.split('\r\n').every(line => require('../ui').textWidth(line) <= width - 1));
  }
  app.confirmAction.info.target = '掌握内容';
  await app.handle('y');
  const savedTemplate = calls.find(item => item.path.endsWith('/teaching_plan/temp/save/'));
  assert.equal(savedTemplate.url.hostname, 'aiapi.5gzhike.com');
  assert.deepEqual(savedTemplate.body, { book_name: '教材A', catalog_name: '第一章', target: '掌握内容', course_name: '讲授', course_step: '导入', other_require: '', res_list: [{ id: 9 }] });
  assert.equal(savedTemplate.url.searchParams.has('sessionid'), false);
  await app.features.loadTeachingPlanTemplates();
  app.teachingPlanView = { kind: 'templates', index: 0 };
  const templateCall = calls.find(item => item.path.endsWith('/teaching_plan/temp/list/'));
  assert.equal(templateCall.url.hostname, 'aiapi.5gzhike.com');
  assert.equal(templateCall.url.searchParams.has('sessionid'), false);
  assert.deepEqual(app.features.teachingPlanTemplates[0], { temp_id: 3, course_name: '原始模板名', temp_info: { book_name: '教材A', catalog_name: '第一章', target: '掌握内容', course_name: '讲授', course_step: '导入', other_require: '', res_list: [{ id: 9 }] }, custom: { keep: true } });
  app.features.teachingPlanTemplates = Array.from({ length: 30 }, (_, index) => ({ temp_id: index + 1, course_name: `模板${index + 1}` }));
  app.teachingPlanView.index = 0;
  for (let index = 0; index < 25; index++) await app.handleBrowse('', { name: 'down' });
  const scrolledTemplates = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(scrolledTemplates, /› 26\. \{"temp_id":26,"course_name":"模板26"\}/);
  assert.doesNotMatch(scrolledTemplates, /› 1\. \{"temp_id":1,/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    for (const line of frame.split('\r\n')) assert.ok(require('../ui').textWidth(line) <= width, `${width}x${height}: ${line}`);
  }
  app.features.currentCatalog = { subject_id: 6 };
  await app.features.loadTeachingPlanRecommendations(6);
  app.teachingPlanView = { kind: 'recommendations', subjectId: 6, index: 0 };
  const recommendCall = calls.find(item => item.path.endsWith('/teaching_plan/recommend/'));
  assert.equal(recommendCall.url.searchParams.get('subject_id'), '6');
  assert.equal(recommendCall.url.searchParams.has('sessionid'), false);
  assert.match(app.render(80, 24), /推荐课/);
  await app.handle('b');
  assert.equal(app.teachingPlanView, null);

  await app.features.loadTeachingPlanTemplates();
  app.teachingPlanView = { kind: 'templates', index: 0 };
  await app.handleBrowse('d', {});
  assert.equal(app.confirmAction?.type, 'teaching-plan-template-delete');
  assert.match(app.render(80, 24), /确认删除教案模板/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    for (const line of frame.split('\r\n')) assert.ok(require('../ui').textWidth(line) <= width - 1, `${width}x${height}: ${line}`);
  }
  assert.equal(calls.some(item => item.path.endsWith('/teaching_plan/temp/del/')), false);
  await app.handle('n');
  assert.equal(calls.some(item => item.path.endsWith('/teaching_plan/temp/del/')), false);
  await app.handle('d');
  await app.handle('y');
  const deletion = calls.find(item => item.path.endsWith('/teaching_plan/temp/del/'));
  assert.equal(deletion.url.hostname, 'aiapi.5gzhike.com');
  assert.equal(deletion.url.searchParams.get('temp_id'), '3');
  assert.equal(deletion.url.searchParams.has('sessionid'), false);
  assert.equal(app.features.teachingPlanTemplates.length, 0);
});

test('AI teaching plan supports confirmed blank template creation using only documented fields', async () => {
  const { app, calls } = liveApp((path, { url }) => {
    if (path.endsWith('/tea/ai/get_assistant/')) return { group_list: [] };
    if (path.endsWith('/teaching_plan/temp/list/')) return { temp_list: [] };
    if (path.endsWith('/teaching_plan/temp/save/')) return { temp_id: 5 };
    throw new Error(`unexpected ${url}`);
  });
  app.page = 'browse'; app.browsePage = 'ai-assistants';
  await app.loadBrowsePage();
  await app.features.loadTeachingPlanTemplates();
  app.teachingPlanView = { kind: 'templates', index: 0 };
  await app.handleBrowse('N');
  const editor = app.teachingPlanView.editor;
  assert.deepEqual(editor.info, { book_name: '', catalog_name: '', target: '', course_name: '', course_step: '', other_require: '', res_list: [] });
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.equal(frame.split('\r\n').length, height - 1);
    assert.ok(frame.split('\r\n').every(line => require('../ui').textWidth(line) <= width - 1));
  }
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction, null);
  assert.match(app.message, /教材、课文、教学目标/);
  for (const value of ['教材B', '课文二', '理解主要内容']) {
    for (const character of value) await app.handleBrowse(character);
    await app.handleBrowse('', { name: 'tab' });
  }
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction.type, 'teaching-plan-template-save');
  assert.equal(calls.some(call => call.path.endsWith('/teaching_plan/temp/save/')), false);
  await app.handle('n');
  assert.equal(calls.some(call => call.path.endsWith('/teaching_plan/temp/save/')), false);
  await app.handle('', { name: 'escape' });
  await app.handleBrowse('N');
  for (const value of ['教材B', '课文二', '理解主要内容']) {
    for (const character of value) await app.handleBrowse(character);
    await app.handleBrowse('', { name: 'tab' });
  }
  await app.handle('', { name: 'return' });
  await app.handle('y');
  const saved = calls.find(call => call.path.endsWith('/teaching_plan/temp/save/'));
  assert.deepEqual(saved.body, { book_name: '教材B', catalog_name: '课文二', target: '理解主要内容', course_name: '', course_step: '', other_require: '', res_list: [] });
});

test('AI teaching plan generation builds the captured prompt, selects a generic assistant and reuses completion save confirmation', async () => {
  const resource = { file_url: 'https://file.5gzhike.com/lesson.docx', extract_text: '已有解析内容', file_type: 'word' };
  const { app, calls } = liveApp((path) => {
    if (path.endsWith('/tea/ai/get_assistant/')) return { group_list: [{ group_name: '通用助手', assistant_list: [{ assistant_id: 4, assistant_name: '教案助手' }] }] };
    if (path.endsWith('/teaching_plan/temp/list/')) return { temp_list: [{ temp_id: 3, name: '模板', temp_info: { book_name: '高中语文', catalog_name: '荷塘月色', target: '理解景物描写', course_name: '四步教学', course_step: '导入、分析', other_require: '联系生活', res_list: [resource] } }] };
    if (path.endsWith('/tea/ai/submit_completion/')) return { msg_id: 501 };
    return {};
  });
  app.page = 'browse'; app.browsePage = 'ai-assistants';
  await app.loadBrowsePage();
  await app.handle('P');
  await app.handleBrowse('g', {});
  assert.equal(app.teachingPlanView.kind, 'generate');
  assert.equal(app.teachingPlanView.prompt, '请给我出一份【高中语文】【荷塘月色】的课程设计，教学目标为：【理解景物描写】。请按照【四步教学】“【导入、分析】”的流程设计知识分层和学习活动。其他要求：【联系生活】。');
  assert.equal(app.teachingPlanView.resources[0].extract_text, '教案模板为：已有解析内容');
  await app.handle('', { name: 'return' });
  assert.equal(app.assistantHistoryView.assistant.assistant_id, 4);
  await app.handle('s');
  assert.equal(app.assistantPromptInput, app.assistantHistoryView.initialPrompt);
  await app.handle('', { name: 'return' });
  await new Promise(resolve => setImmediate(resolve));
  const stream = calls.find(call => call.options.headers?.Accept === 'text/event-stream');
  assert.equal(stream.body.content, app.assistantHistoryView.initialPrompt);
  assert.deepEqual(stream.body.res_list, [{ ...resource, extract_text: '教案模板为：已有解析内容' }]);
  assert.equal(app.assistantHistoryView.completed, true);
  await app.handle('x');
  assert.equal(app.confirmAction.type, 'assistant-completion-save');
  await app.handle('y');
  assert.equal(calls.some(call => call.path.endsWith('/submit_completion/')), true);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.equal(frame.split('\r\n').length, height - 1);
    assert.ok(frame.split('\r\n').every(line => require('../ui').textWidth(line) <= width - 1));
  }
});

test('uncertain teaching plan template save blocks repeated writes', async () => {
  let calls = 0;
  const features = new FeatureStore(new ApiClient({ fetchImpl: async () => { calls++; throw new Error('network'); } }));
  const info = { book_name: '教材', catalog_name: '章节', target: '目标', res_list: [] };
  await assert.rejects(features.saveTeachingPlanTemplate(info), /结果未知/);
  assert.equal(features.teachingPlanWriteUncertain, true);
  await assert.rejects(features.saveTeachingPlanTemplate(info), /结果未知/);
  assert.equal(calls, 1);
});

test('uncertain teaching plan template deletion blocks subsequent deletes without replay', async () => {
  const features = new FeatureStore(new ApiClient({ fetchImpl: async () => { throw new Error('network'); } }));
  await assert.rejects(features.deleteTeachingPlanTemplate(3), /结果未知/);
  assert.equal(features.teachingPlanWriteUncertain, true);
  await assert.rejects(features.deleteTeachingPlanTemplate(4), /結果未知|结果未知/);
});

test('A opens the assistant directory only in live mode', async () => {
  const { app, calls } = liveApp(path => path.endsWith('/tea/ai/get_assistant/') ? { group_list: [] } : '');
  app.page = 'browse'; app.browsePage = 'handouts';
  await app.handle('A');
  assert.equal(app.browsePage, 'ai-assistants');
  assert.ok(calls.some(call => call.path.endsWith('/tea/ai/get_assistant/')));
  app.live = false;
  app.browsePage = 'handouts';
  await app.handle('A');
  assert.equal(app.browsePage, 'handouts');
  assert.match(app.message, /仅能连接真实 API/);
});

test('new book-assistant chat selects a captured book row and server chapter before creating book_info', async () => {
  const { app } = liveApp(path => {
    if (path.endsWith('/tea/stage/')) return { stage_id: 3 };
    if (path.endsWith('/tea/test/teaching/book_all/')) return [{ id: 91, subject_id: 4, subject_name: '数学', subject_key: 'ma', press_id: 2, press_name: '人教版', book_name: '高中数学' }];
    if (path.endsWith('/tea/test/teaching/book/catalog/')) return { catalog_list: [{ id: 201, name: '第一章', children: [{ id: 202, name: '函数', children: [] }] }] };
    if (path.endsWith('/tea/ai/get_assistant/')) return { group_list: [{ group_name: '教辅', group_type: 1, assistant_list: [{ assistant_id: 52, assistant_name: '教辅助手' }] }] };
    return {};
  });
  app.page = 'browse'; app.browsePage = 'ai-assistants';
  await app.loadBrowsePage();
  await app.handle('n');
  assert.equal(app.bookAssistantContextPicker.step, 'book');
  assert.equal(app.busy, false);
  assert.equal(app.bookAssistantContextPicker.bookIndex, 0); assert.equal(app.bookAssistantContextPicker.books.length, 1);
  await app.handleBookAssistantContext('', { name: 'return' });
  assert.equal(app.bookAssistantContextPicker.step, "catalog", app.message);
  app.handleBookAssistantContext('j', { name: 'down' });
  app.handleBookAssistantContext('', { name: 'return' });
  const info = app.assistantHistoryView.bookInfo;
  assert.deepEqual(info, {
    stage_id: 3, subject_id: 4, subject_name: '数学', subject_key: 'ma', press_id: 2, press_name: '人教版',
    grade_id: 12, grade_name: '', volume_id: '', volume_name: '', book_id: 91, book_name: '高中数学',
    c_id: 202, catalog_id: 202, parent_arr: [201, 202], catalog_name: '第一章/函数',
  });
});

test('book assistant derives a missing subject key from the exact book-tree subject match', async () => {
  const { app, calls } = liveApp(path => {
    if (path.endsWith('/tea/stage/')) return { stage_id: 3 };
    if (path.endsWith('/tea/test/teaching/book_all/')) return [{ id: 91, subject_id: 4, subject_name: '数学', press_id: 2, press_name: '人教版', book_name: '高中数学' }];
    if (path.endsWith('/tea/test/common/book/tree/')) return { book_tree: [{ value: 4, prefix: 'ma_subject' }] };
    return {};
  });
  await app.beginBookAssistantContext({ assistant_id: 52, assistant_name: '教辅助手' });
  assert.equal(app.bookAssistantContextPicker.books[0].subject_key, 'ma');
  const request = calls.find(call => call.path.endsWith('/tea/test/common/book/tree/'));
  assert.deepEqual(request.body, { stage_id: 3 });
});

test('book assistant rejects ambiguous book-tree subject matches', async () => {
  const { app, calls } = liveApp(path => {
    if (path.endsWith('/tea/stage/')) return { stage_id: 3 };
    if (path.endsWith('/tea/test/teaching/book_all/')) return [{ id: 91, subject_id: 4, subject_name: '数学', press_id: 2, press_name: '人教版', book_name: '高中数学' }];
    if (path.endsWith('/tea/test/common/book/tree/')) return { book_tree: [{ value: 4, prefix: 'ma1' }, { value: 4, prefix: 'ma2' }] };
    return {};
  });
  await app.beginBookAssistantContext({ assistant_id: 52, assistant_name: '教辅助手' });
  assert.equal(app.bookAssistantContextPicker, null);
  assert.match(app.message, /无法唯一匹配学科/);
  assert.equal(calls.filter(call => call.path.endsWith('/tea/test/common/book/tree/')).length, 1);
});

test('book assistant textbook and chapter pickers render within supported terminal sizes', async () => {
  const { app } = liveApp(() => ({}));
  app.page = 'browse'; app.browsePage = 'ai-assistants';
  app.bookAssistantContextPicker = { assistant: { assistant_name: '教辅' }, step: 'book', books: [{ id: 1, subject_name: '数学', subject_key: 'ma', press_name: '人教版', grade_name: '九年级', volume_name: '上册', book_name: '数学' }], bookIndex: 0 };
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.equal(frame.split('\r\n').length, height - 1);
    for (const line of frame.split('\r\n')) assert.ok(textWidth(line) <= width - 1);
  }
});

test('AI attachments are consumed once per message and known parse failure stays retryable', async () => {
  const { app, calls } = liveApp((path) => {
    if (path.endsWith('/tea/ai/get_assistant/')) return { group_list: [{ group_name: '通用助手', assistant_list: [{ assistant_id: 4, assistant_name: '写作助手', desc: '', link: '' }] }] };
    if (path.endsWith('/public/file_parse/')) return { result: 0, md_content: '' };
    if (path.endsWith('/tea/ai/submit_completion/')) return { msg_id: 777 };
    return {};
  });
  app.page = 'browse'; app.browsePage = 'ai-assistants';
  await app.loadBrowsePage();
  await app.handle('', { name: 'return' });
  app.features.uploadAiAttachmentFile = async () => ({ id: 'att-1', name: 'lesson.docx', fileType: 'word', file_url: 'https://file.5gzhike.com/lesson.docx', uploadFail: false, parseFail: false, extract_text: '' });
  await app.handle('f');
  for (const character of '/tmp/lesson.docx') await app.handle(character);
  await app.handle('', { name: 'return' });
  await app.handle('y');
  await app.handle('p'); await app.handle('y');
  assert.equal(app.features.aiAttachmentParseUncertain, false);
  await app.handle('p');
  assert.equal(app.confirmAction.type, 'assistant-attachment-parse');
  await app.handle('n');
  await app.handle('s');
  for (const character of '总结文档') await app.handle(character);
  await app.handle('', { name: 'return' });
  await new Promise(resolve => setImmediate(resolve));
  const streams = calls.filter(call => call.options.headers?.Accept === 'text/event-stream');
  assert.equal(streams[0].body.res_list.length, 1);
  assert.equal(streams[0].body.res_list[0].file_url, 'https://file.5gzhike.com/lesson.docx');
  await app.handle('x'); await app.handle('y');
  await app.handle('s');
  for (const character of '继续') await app.handle(character);
  await app.handle('', { name: 'return' });
  await new Promise(resolve => setImmediate(resolve));
  const nextStreams = calls.filter(call => call.options.headers?.Accept === 'text/event-stream');
  assert.equal(nextStreams.length, 2, `message=${app.message} completed=${app.assistantHistoryView.completed} saved=${app.assistantHistoryView.saved}`);
  assert.deepEqual(nextStreams[1].body.res_list, []);
});
