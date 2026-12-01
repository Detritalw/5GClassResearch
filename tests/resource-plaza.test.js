'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient } = require('../api');
const { FeatureStore } = require('../features');
const { App } = require('../tui');
const { textWidth } = require('../ui');

function assertFrameFits(frame, width, height) {
  const plain = frame.replace(/\x1b\[[0-9;]*m/g, '');
  const lines = plain.split('\r\n');
  assert.equal(lines.length, height - 1);
  for (const line of lines) assert.ok(textWidth(line) <= width - 1, `${width}x${height}: ${textWidth(line)} wide line`);
}

function resourceApp() {
  const calls = [];
  const client = new ApiClient({ uid: '71', sessionid: 'session', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    let data;
    if (url.pathname.endsWith('/teaching/current/catalog/')) data = { id: 45, book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, catalog_name: '第一章' };
    else if (url.pathname.endsWith('/tea/stage/')) data = { stage_id: 2 };
    else if (url.pathname === '/tea/test/teaching/tea/info/') data = { tea_name: '测试教师' };
    else if (url.pathname === '/public/catalog/search/') data = { c_list: [{ id: 70, name: '第一单元', children: [{ id: 71, name: '第一课', children: [] }] }] };
    else if (url.pathname.endsWith('/tea/test/teaching/book/')) data = [
      { id: 45, subject_id: 3, press_id: 8, press_name: '甲出版社', grade_id: 9, grade_name: '九年级', volume_id: 6, volume_name: '上册', book_name: '当前教材' },
      { id: 46, subject_id: 3, press_id: 8, press_name: '甲出版社', grade_id: 9, grade_name: '九年级', volume_id: 7, volume_name: '下册', book_name: '下一册' },
      { id: 47, subject_id: 3, press_id: 9, press_name: '乙出版社', grade_id: 9, grade_name: '九年级', volume_id: 6, volume_name: '上册', book_name: '乙版教材' },
      { id: 48, subject_id: 3, press_id: 8, press_name: '甲出版社', grade_id: 8, grade_name: '八年级', volume_id: 5, volume_name: '下册', book_name: '八年级教材' },
      { id: 49, subject_id: 4, press_id: 9, press_name: '乙出版社', grade_id: 9, grade_name: '九年级', volume_id: 6, volume_name: '上册', book_name: '跨学科教材' },
      { id: 50, subject_id: 3, press_id: 8, press_name: '甲出版社', grade_id: 8, grade_name: '八年级', volume_id: 4, volume_name: '上册', book_name: '甲版八年级上册' },
    ];
    else if (url.pathname === '/material/detail/') data = { m: { id: 602, name: '我的视频', material_type: 2, file_type: 'mp4', size: 2048, share: 0, transcode_status: 'processing', transcode_task_id: 903, file_url: 'https://cdn.example.invalid/video.mp4?signature=private#fragment', access_token: 'private-token', nested: { security_token: 'nested-secret' } }, bc_info: { c_id: 71, grade_id: 9 } };
    else if (url.pathname === '/rs/get_material/') data = JSON.parse(options.body).ids.map(id => ({ id, name: '我的视频', file_type: 2, file_url: 'https://cdn.example.invalid/video.mp4?signature=playback#fragment' }));
    else if (url.pathname === '/material/edit/') data = {};
    else if (url.pathname === '/material/transcode/delete/') data = {};
    else if (url.pathname === '/config/q_type/subject/list/') data = { subject_list: [{ type_list: [{ type_id: 12, type_name: '选择题' }, { type_id: 13, type_name: '填空题' }] }] };
    else if (url.pathname === '/config/ability/subject/list/') data = { subject_list: [{ ability_list: [{ ability_id: 7, ability_name: '理解' }] }] };
    else if (url.pathname === '/rs/get_resource/') data = { count: 21, cur_page: Number(JSON.parse(options.body).cur_page), num_pages: 2, object_list: [{ resource_id: 81, name: '资源样本', resource_type: JSON.parse(options.body).resource_type, is_collection: 1, opt_type: 2 }] };
    else if (url.pathname === '/rs/get_resource_info/') data = [{ resource_id: 81, resource_type: 2, name: '资源样本', file_url: 'https://example.invalid/resource' }];
    else if (url.pathname === '/tea/get_res_from/') data = { res_from: [1] };
    else if (url.pathname === '/rs/get_qerror_resoure/') data = { error_num: 21, cur_page: Number(JSON.parse(options.body).cur_page), total_page: 2, infolist: [{ question_id: 51, content: '错误题目样本', err_type: '答案异常', sponsor_user: '测试老师', time: '2026-11-29', status: 0 }] };
    else if (url.pathname === '/rs/get_err_info/') data = { error_status: 'pending', zy_from: 'school', create_user: '老师', ignored: 'not read by web' };
    else if (url.pathname === '/question/preview/') data = { q: { q_id: 51, q_type_name: '选择题', content: '<p>预览题干</p>', ask_list: [{ content: '<b>小问内容</b>', option_list: [{ option: 'A', content: '<i>选项文本</i>' }] }] } };
    else if (url.pathname === '/public/tts/create/') data = 9081;
    else if (url.pathname === '/public/tts/result/') data = 'https://audio.example.invalid/read.mp3';
    else if (url.pathname === '/rs/get_qerror_type/') data = { type_list: [{ id: 0, name: '全部' }, { id: 4, name: '答案错误' }, { id: 8, name: '题目不完整' }] };
    else if (url.pathname === '/rs/submit_ques_error/') data = {};
    else if (url.pathname === '/rs/zy_21/question_list/') data = { count: 21, cur_page: Number(url.searchParams.get('cur_page')), num_pages: 2, data: [{ q_id: 401, q_type_name: '选择题', content: '外部题干', ask_list: [] }] };
    else if (url.pathname === '/rs/zy_21/material_list/') data = { count: 1, cur_page: 1, num_pages: 1, data: [{ id: 501, itemId: 501, name: '外部课件' }] };
    else if (url.pathname === '/rs/zy_21/material_detail/') data = { name: '外部课件', subsets: [{ name: '讲义预览', fileType: 'pdf', size: '1024', transcode_status: 'success', previewFiles: [{ name: '预览版', fileUrl: 'https://example.invalid/preview.pdf' }, { name: '高清版', fileUrl: 'https://example.invalid/preview-hd.pdf' }] }, { name: '答案附件', fileType: 'pdf', size: '2048', transcode_status: 'success', previewFiles: [{ fileUrl: 'https://example.invalid/answer.pdf' }] }] };
    else if (url.pathname === '/rs/zy_21/material_download/') data = { download: 'https://example.invalid/download.pdf' };
    else if (url.pathname === '/rs/zy_21/question_detail/') data = { q: { q_id: 401, content: '外部题干详情', ask_list: [{ content: '小问', option_list: [{ option: 'A', content: '答案项' }] }] } };
    else if (url.pathname === '/rs/zy_21/question_copy_pref/') data = {
      switch_info: [],
      no_switch_info: (url.searchParams.get('q_ids') || '').split(',').filter(Boolean).map(id => ({ origin_id: Number(id), q_type_id: 12, k_ids: [] })),
      already_switch_info: [],
    };
    else if (url.pathname === '/rs/zy_21/question_copy/') data = JSON.parse(options.body).q_info.map((item, index) => ({ origin_id: item.origin_id, local_id: 9401 + index, q_type_name: item.q_type_name_local }));
    else if (url.pathname === '/rs/zy_21/get_question_source_type/') data = [{ id: 4, name: '真题' }, { id: 5, name: '模拟题' }];
    else if (url.pathname === '/rs/zy_21/get_provinces/') data = [{ id: 2, name: '浙江省' }, { id: 8, name: '北京市' }];
    else if (url.pathname === '/rs/graph/') data = { graph_list: [{ k_id: 77, name: '代数', children: [{ k_id: 78, name: '方程' }] }] };
    else if (url.pathname === '/book/graph/') data = { graph_list: [{ k_id: 770, name: '代数', is_node: false, children: [{ k_id: 771, name: '方程', is_node: true }] }] };
    else if (url.pathname === '/tea/test/common/school/teacher/list/') data = [{ id: 0, name: '全部' }, { id: 31, name: '王老师' }];
    else if (url.pathname === '/tea/test/common/school/list/') data = { school_list: [{ id: 19, name: '测试学校' }, { id: 20, name: '样例学校' }] };
    else if (url.pathname === '/tea/test/common/tea/subject_list/') data = { subject_list: [{ subject_id: 3, subject_name: '数学' }, { subject_id: 8, subject_name: '物理' }] };
    else if (url.pathname === '/config/q_type/subject/list/') data = { subject_list: [{ type_list: [{ type_id: 12, type_name: '选择题' }, { type_id: 13, type_name: '填空题' }] }] };
    else if (url.pathname === '/config/ability/subject/list/') data = { subject_list: [{ ability_list: [{ ability_id: 7, ability_name: '理解' }] }] };
    else if (url.pathname === '/rs/bind/check/') data = { is_bind: 0 };
    else if (url.pathname === '/rs/remove/') data = {};
    else if (url.pathname === '/tea/test/common/school/tea/list/') data = { grade_list: [{ grade_id: 2, grade_name: '高二', tea_list: [{ tea_id: 13, tea_name: '李老师' }] }] };
    else if (url.pathname === '/tea/test/common/share/resource/') data = { exist_user_list: [] };
    else if (url.pathname === '/tea/test/common/copy/resource/to/handouts/') data = {};
    else if (url.pathname.endsWith('/collect/toggle/')) data = {};
    else throw new Error(`unexpected request ${url.pathname}`);
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  client.schoolId = 12;
  const features = new FeatureStore(client);
  features.currentCatalog = { id: 45, book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, catalog_name: '第一章' };
  const store = { client, classes: new Map(), subjects: [], user: '测试教师' };
  const app = new App(store);
  app.live = true;
  app.features = features;
  app.page = 'browse';
  app.browsePage = 'resources';
  app.onChange = () => {};
  return { app, calls };
}

test('AI textbook knowledge graph uses the dedicated book graph contract and stays read-only', async () => {
  const { app, calls } = resourceApp();
  app.features.stageId = 2;
  app.features.currentCatalog.volume_id = 6;
  const nodes = await app.features.loadAiBookKnowledgeGraph();
  const call = calls.find(item => item.url.pathname === '/book/graph/');
  assert.equal(call.url.origin, 'https://ktzyapi.5gzhike.com');
  assert.deepEqual(Object.fromEntries(call.url.searchParams), {
    uid: '71', name: '测试教师', _from: '2', stage_id: '2', subject_id: '3', uuid: app.features.client.uuid,
  });
  assert.deepEqual(JSON.parse(call.options.body), { all: 1, cur_page: 1, per_page: 10, press_id: 8, grade_id: 9, volume_id: 6, c_id: 7, content: '' });
  assert.deepEqual(nodes, [{ id: 770, name: '代数', depth: 0, isNode: false }, { id: 771, name: '方程', depth: 1, isNode: true }]);
  app.page = 'browse'; app.browsePage = 'ai-assistants'; app.features.currentCatalog = { id: 45, book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  await app.handleBrowse('G');
  assert.ok(app.aiBookGraphView);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.equal(frame.split('\r\n').length, height - 1);
    for (const line of frame.split('\r\n')) assert.ok(textWidth(line) <= width - 1, `${width}x${height}: line exceeds width`);
  }
  await app.handleBrowse('j');
  assert.equal(app.aiBookGraphView.index, 1);
  await app.handleBrowse('b');
  assert.equal(app.aiBookGraphView, null);
});

test('AI textbook knowledge graph rejects missing textbook context and malformed nodes', async () => {
  const { app } = resourceApp();
  await assert.rejects(app.features.loadAiBookKnowledgeGraph({ subject_id: 3 }), /学科或出版社/);
  app.features.stageId = 2;
  app.features.teacherInfo = { tea_name: '测试教师' };
  app.features.client.fetch = async () => ({ ok: true, json: async () => ({ response: 'ok', data: { graph_list: [{ name: '缺 ID' }] } }) });
  await assert.rejects(app.features.loadAiBookKnowledgeGraph({ subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 }), /节点缺少有效 ID/);
});

test('AI textbook knowledge graph uses the high-school book_id branch', async () => {
  const { app, calls } = resourceApp();
  app.features.stageId = 3;
  await app.features.loadAiBookKnowledgeGraph({ subject_id: 3, press_id: 8, book_id: 45, grade_id: 12, catalog_id: 0 });
  const call = calls.find(item => item.url.pathname === '/book/graph/');
  assert.deepEqual(JSON.parse(call.options.body), { all: 1, cur_page: 1, per_page: 10, press_id: 8, grade_id: '12', volume_id: '', c_id: 0, content: '', book_id: 45 });
  assert.equal(call.url.searchParams.get('stage_id'), '3');
});

test('resource plaza reads source, type, search and page with documented request fields', async () => {
  const { app, calls } = resourceApp();
  await app.loadBrowsePage();
  let body = JSON.parse(calls.at(-1).options.body);
  assert.equal(body.from_platform, 2);
  assert.equal(body.school_id, 12);
  assert.equal(body.resource_type, 2);
  assert.equal(body.material_type, 0);
  assert.equal(body.cur_page, 1);
  assert.deepEqual(body.k_ids, []);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height);
    assert.match(frame, width === 80 ? /资源广场/ : /资源样本/);
    assertFrameFits(frame, width, height);
  }
  await app.handle('', { name: 'return' });
  const detailCall = calls.find(call => call.url.pathname === '/rs/get_resource_info/');
  assert.deepEqual(JSON.parse(detailCall.options.body), { resource_type: 2, resource_id: 81, show_group: 1 });
  const sourceCall = calls.find(call => call.url.pathname === '/tea/get_res_from/');
  assert.deepEqual(Object.fromEntries(sourceCall.url.searchParams), {
    sessionid: 'session', u: '71', device: '66666', login_client: '6', school_id: '12', from_xf: '0', uuid: app.features.client.uuid,
    object_id: '81', res_type: '2', user_id: '0',
  });
  assert.match(app.render(80, 24), /资源来源标记/);
  assert.match(app.render(80, 24), /只读详情/);
  await app.handle('', { name: 'escape' });
  assert.equal(app.resourceDetail, null);

  await app.handle('v');
  body = JSON.parse(calls.at(-1).options.body);
  assert.equal(body.resource_type, 1);
  assert.deepEqual({ q_type_id: body.q_type_id, ability_id: body.ability_id, ask_type: body.ask_type, exclude_correct: body.exclude_correct }, { q_type_id: 0, ability_id: 0, ask_type: 0, exclude_correct: 0 });
  await app.handle('t');
  body = JSON.parse(calls.at(-1).options.body);
  assert.equal(body.q_type_id, 12);
  app.resourceAskType = 2;
  app.resourceExcludeCorrect = 1;
  await app.loadBrowsePage();
  body = JSON.parse(calls.filter(call => call.url.pathname === '/rs/get_resource/').at(-1).options.body);
  assert.equal(body.ask_type, 2);
  assert.equal(body.exclude_correct, 1);
  await app.handleBrowse('a');
  body = JSON.parse(calls.at(-1).options.body);
  assert.equal(body.ability_id, 7);
  assert.ok(calls.some(call => call.url.pathname === '/config/q_type/subject/list/' && call.url.searchParams.get('stage_id') === '2' && call.url.searchParams.get('subject_id') === '3'));
  assert.equal(Object.hasOwn(body, 'material_type'), false);
  await app.handle('v');
  await app.handle('m');
  body = JSON.parse(calls.at(-1).options.body);
  assert.equal(body.material_type, 1);
  await app.handle('v');

  await app.handle('s');
  body = JSON.parse(calls.at(-1).options.body);
  assert.equal(body.from_platform, 1);
  assert.equal(body.search_tea, 0);
  assert.equal(Object.hasOwn(body, 'from_type'), false);
  await app.handle('T');
  body = JSON.parse(calls.at(-1).options.body);
  assert.equal(body.search_tea, 31);
  assert.equal(calls.filter(call => call.url.pathname === '/tea/test/common/school/teacher/list/').length, 1);
  await app.handle('T');
  assert.equal(JSON.parse(calls.at(-1).options.body).search_tea, 0);
  await app.handle('H');
  body = JSON.parse(calls.at(-1).options.body);
  assert.equal(body.search_school, 19);
  assert.equal(body.school_id, 12);
  assert.equal(body.search_tea, 0);
  assert.equal(calls.filter(call => call.url.pathname === '/tea/test/common/school/teacher/list/').at(-1).url.searchParams.get('search_sid'), '19');
  assert.equal(app.resourceSearchSchools[1].name, '测试学校');
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /学校 测试学校/);
  await app.handle('H');
  body = JSON.parse(calls.at(-1).options.body);
  assert.equal(body.search_school, 20);
  assert.equal(body.school_id, 12);
  assert.equal(calls.filter(call => call.url.pathname === '/tea/test/common/school/teacher/list/').at(-1).url.searchParams.get('search_sid'), '20');
  await app.handle('H');
  body = JSON.parse(calls.at(-1).options.body);
  assert.equal(body.search_school, 0);
  assert.equal(body.school_id, 12);
  assert.equal(calls.filter(call => call.url.pathname === '/tea/test/common/school/list/').length, 1);
  assert.equal(calls.filter(call => call.url.pathname === '/tea/test/common/school/teacher/list/').at(-1).url.searchParams.get('search_sid'), '0');

  await app.handle('s');
  body = JSON.parse(calls.at(-1).options.body);
  assert.equal(body.from_platform, 2);
  assert.equal(body.from_type, 0);
  assert.equal(body.tea_id, 71);

  await app.handle('f');
  body = JSON.parse(calls.at(-1).options.body);
  assert.equal(body.from_type, 1);

  await app.handle('/');
  for (const char of '能量') await app.handle(char);
  await app.handle('', { name: 'return' });
  body = JSON.parse(calls.at(-1).options.body);
  assert.equal(body.key_words, '能量');
  await app.handle(']');
  body = JSON.parse(calls.at(-1).options.body);
  assert.equal(body.cur_page, 2);

  app.browseIndex = 0;
  await app.handle('c');
  assert.equal(calls.filter(call => call.url.pathname.endsWith('/collect/toggle/')).length, 0);
  assert.match(app.message, /确认取消收藏/);
  await app.handle('y');
  const collect = calls.find(call => call.url.pathname.endsWith('/collect/toggle/'));
  assert.deepEqual(JSON.parse(collect.options.body), { resource_id: 81, resource_type: 1 });
  assert.match(app.message, /第 1\/2 页/);
});

test('my material detail reads m_id and only confirms deletion of an active transcode task', async () => {
  const { app, calls } = resourceApp();
  app.resourceSource = 'mine';
  app.resourceType = 2;
  app.features.handoutResources = [{ id: 602, resource_id: 602, resource_type: 2, name: '我的视频' }];
  await app.handle('', { name: 'return' });
  const detailCall = calls.find(call => call.url.hostname === 'ktzyapi.5gzhike.com' && call.url.pathname === '/material/detail/');
  assert.equal(detailCall.url.searchParams.get('m_id'), '602');
  assert.equal(app.resourceDetail.materialDetail.m.transcode_status, 'processing');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assertFrameFits(app.render(width, height), width, height);
  await app.handle('v');
  let rawFrame = app.render(80, 24).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(rawFrame, /"transcode_task_id": 903/);
  assert.match(rawFrame, /已隐藏/);
  assert.doesNotMatch(rawFrame, /private-token|nested-secret|signature=private|fragment/);
  await app.handle('', { name: 'down' });
  assert.ok(app.resourceDetail.materialDetailScroll > 0);
  assert.match(app.render(80, 24), /cdn\.example\.invalid/);
  await app.handle('v');
  assert.match(app.render(80, 24).replace(/\x1b\[[0-9;]*m/g, ''), /转码任务/);

  await app.handle('d');
  assert.equal(app.confirmAction?.type, 'material-transcode-delete');
  assert.match(app.message, /不会删除素材文件/);
  assert.equal(calls.some(call => call.url.pathname === '/material/transcode/delete/'), false);
  await app.handle('n');
  assert.equal(calls.some(call => call.url.pathname === '/material/transcode/delete/'), false);
  await app.handle('d');
  await app.handle('y');
  const removeCall = calls.find(call => call.url.pathname === '/material/transcode/delete/');
  assert.deepEqual(JSON.parse(removeCall.options.body), { transcode_task_id: 903 });
  assert.equal(app.resourceDetail.materialDetail.m.id, 602);
});

test('my material playback metadata is user-requested, read-only and opens only a sanitized URL', async () => {
  const { app, calls } = resourceApp();
  app.resourceSource = 'mine';
  app.resourceType = 2;
  app.features.handoutResources = [{ id: 602, resource_id: 602, resource_type: 2, name: '我的视频' }];
  await app.handle('', { name: 'return' });
  let opened = '';
  app.openExternal = url => { opened = url; };
  app.copyText = (value, success) => { app.copiedPlaybackUrl = value; app.message = success; };
  await app.handle('p');
  const call = calls.find(item => item.url.pathname === '/rs/get_material/');
  assert.deepEqual(JSON.parse(call.options.body), { ids: [602] });
  assert.equal(app.resourceDetail.playbackInfo.file_type, 2);
  assert.equal(opened, '');
  assert.match(app.message, /不自动播放/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assertFrameFits(app.render(width, height), width, height);
  await app.handle('o');
  assert.equal(opened, 'https://cdn.example.invalid/video.mp4');
  await app.handle('c');
  assert.equal(app.copiedPlaybackUrl, 'https://cdn.example.invalid/video.mp4');
  assert.equal(app.message, '已复制素材链接');
});

test('my material playback refuses private URLs from the server response', async () => {
  const { app, calls } = resourceApp();
  app.resourceSource = 'mine';
  app.resourceType = 2;
  app.features.handoutResources = [{ id: 602, resource_id: 602, resource_type: 2, name: '我的视频' }];
  await app.handle('', { name: 'return' });
  app.features.loadMaterialPlaybackInfo = async id => ({ id, name: '内部素材', file_type: 2, file_url: 'https://127.0.0.1/private.mp4' });
  let opened = false, copied = false;
  app.openExternal = () => { opened = true; };
  app.copyText = () => { copied = true; };
  await app.handle('p');
  await app.handle('o');
  assert.match(app.message, /不安全/);
  await app.handle('c');
  assert.match(app.message, /不安全/);
  assert.equal(opened, false);
  assert.equal(copied, false);
  assert.equal(calls.filter(item => item.url.pathname === '/rs/get_material/').length, 0);
});

test('unknown transcode deletion result locks further resource writes without replay', async () => {
  const { app, calls } = resourceApp();
  app.resourceSource = 'mine';
  app.resourceType = 2;
  app.features.handoutResources = [{ id: 602, resource_id: 602, resource_type: 2, name: '我的视频' }];
  await app.handle('', { name: 'return' });
  app.features.deleteMaterialTranscode = async () => { app.features.resourceWriteUncertain = true; throw new Error('请求中断，结果未知'); };
  await app.handle('d');
  await app.handle('y');
  assert.equal(calls.filter(call => call.url.pathname === '/material/transcode/delete/').length, 0);
  assert.equal(app.features.resourceWriteUncertain, true);
  await app.handle('d');
  assert.match(app.message, /结果未知/);
  assert.equal(calls.filter(call => call.url.pathname === '/material/transcode/delete/').length, 0);
});

test('material metadata edit requires confirmation and preserves original section fields', async () => {
  const { app, calls } = resourceApp();
  app.resourceSource = 'mine'; app.resourceType = 2;
  app.features.handoutResources = [{ id: 602, resource_id: 602, resource_type: 2, name: '我的视频' }];
  await app.handle('', { name: 'return' });
  const before = calls.filter(call => call.url.pathname === '/material/edit/').length;
  await app.handle('e');
  assert.equal(app.materialEditInput.c_id, 71);
  assert.equal(app.materialEditInput.old_cid, 71);
  for (const character of '新') await app.handle(character);
  await app.handle('', { name: 'return' });
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'right' });
  await app.handle('', { name: 'return' });
  assert.equal(calls.filter(call => call.url.pathname === '/material/edit/').length, before);
  await app.handle('y');
  const edit = calls.find(call => call.url.pathname === '/material/edit/');
  assert.deepEqual(JSON.parse(edit.options.body), { m_id: 602, c_id: 71, old_cid: 71, grade_id: 9, name: '我的视频新', material_type: 2, size: 2048, share: 1 });
  assert.equal(calls.filter(call => call.url.pathname === '/material/detail/').length, 2);
});

test('material metadata edit locks unknown writes and retains lock when post-save refresh fails', async () => {
  const uncertain = resourceApp();
  const item = { m_id: 602, c_id: 71, old_cid: 71, grade_id: 9, name: '名称', material_type: 2, size: 2048, share: 0 };
  uncertain.app.features.client.request = async () => { const error = new Error('unknown'); error.uncertain = true; throw error; };
  await assert.rejects(uncertain.app.features.editMaterialMetadata(item), /unknown/);
  assert.equal(uncertain.app.features.resourceWriteUncertain, true);
  await assert.rejects(uncertain.app.features.editMaterialMetadata(item), /结果未知/);

  const refreshFailure = resourceApp();
  refreshFailure.app.resourceSource = 'mine'; refreshFailure.app.resourceType = 2;
  refreshFailure.app.features.handoutResources = [{ id: 602, resource_id: 602, resource_type: 2, name: '我的视频' }];
  await refreshFailure.app.handle('', { name: 'return' });
  const originalLoad = refreshFailure.app.features.loadMaterialDetail.bind(refreshFailure.app.features);
  let reads = 0;
  refreshFailure.app.features.loadMaterialDetail = async id => { if (++reads >= 1) throw new Error('refresh failed'); return originalLoad(id); };
  await refreshFailure.app.handle('e');
  await refreshFailure.app.handle('', { name: 'return' });
  await refreshFailure.app.handle('', { name: 'tab' });
  await refreshFailure.app.handle('', { name: 'tab' });
  await refreshFailure.app.handle('', { name: 'return' });
  await refreshFailure.app.handle('y');
  assert.equal(refreshFailure.app.features.resourceWriteUncertain, true);
  assert.match(refreshFailure.app.message, /refresh failed/);
});

test('material registration uses the material API host and exact query context, and refuses incomplete uploads', async () => {
  const calls = [];
  const client = new ApiClient({ uid: '71', uuid: 'test-uuid', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    const data = url.pathname === '/tea/stage/' ? { stage_id: 2 } : { created: 1 };
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  const features = new FeatureStore(client);
  features.currentCatalog = { subject_id: 3 };
  await assert.rejects(features.addMaterial([{ name: 'missing', file_url: '' }], { catalogId: 7, gradeId: 9 }), /未全部上传/);
  assert.equal(calls.length, 0);
  await features.addMaterial([{ id: 'local', progress: 100, name: '讲义', material_type: 3, size: 1, file_url: 'oss/key', share: 2 }], { catalogId: 7, gradeId: 9, teacherName: '李老师' });
  const request = calls.at(-1);
  assert.equal(request.url.origin, 'https://ktzyapi.5gzhike.com');
  assert.equal(request.url.searchParams.get('uid'), '71');
  assert.equal(request.url.searchParams.get('name'), '李老师');
  assert.equal(request.url.searchParams.get('_from'), '2');
  assert.equal(request.url.searchParams.get('stage_id'), '2');
  assert.equal(request.url.searchParams.get('subject_id'), '3');
  assert.equal(request.url.searchParams.get('uuid'), 'test-uuid');
  assert.deepEqual(JSON.parse(request.options.body), { material_list: [{ name: '讲义', material_type: 3, size: 1, file_url: 'oss/key', share: 2 }], c_id: 7, grade_id: 9 });
});

test('copying a selected resource to a handout requires target selection and confirmation', async () => {
  const { app, calls } = resourceApp();
  await app.loadBrowsePage();
  app.resourceSource = 'mine';
  app.features.handouts = [{ id: 901, name: '目标讲义' }];
  app.features.loadHandouts = async () => app.features.handouts;
  await app.handleBrowse('K');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height);
    assert.match(frame, /目标讲义/);
    assertFrameFits(frame, width, height);
  }
  assert.equal(app.resourceCopyPicker.handouts[0].id, 901);
  app.resourceCopyPicker.handouts = Array.from({ length: 30 }, (_, index) => ({ id: index + 1, name: `目标讲义${index + 1}` }));
  app.resourceCopyPicker.index = 0;
  await app.handleBrowse('', { name: 'pagedown' });
  let pickerFrame = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(pickerFrame, /› 目标讲义11/);
  assert.doesNotMatch(pickerFrame, /› 目标讲义1\s/);
  assert.match(pickerFrame, /9-13\/30/);
  await app.handleBrowse('', { name: 'pageup' });
  assert.equal(app.resourceCopyPicker.index, 0);
  app.resourceCopyPicker.index = 29;
  await app.handleBrowse('', { name: 'pagedown' });
  assert.equal(app.resourceCopyPicker.index, 29);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assertFrameFits(app.render(width, height), width, height);
  app.resourceCopyPicker.handouts = [{ id: 901, name: '目标讲义' }];
  app.resourceCopyPicker.index = 0;
  await app.handleBrowse('', { name: 'return' });
  assert.equal(app.confirmAction.type, 'resource-copy');
  await app.handle('n');
  assert.equal(calls.some(call => call.url.pathname === '/tea/test/common/copy/resource/to/handouts/'), false);

  await app.handleBrowse('', { name: 'escape' });
  await app.handleBrowse('K');
  await app.handleBrowse('', { name: 'return' });
  await app.handle('y');
  const request = calls.find(call => call.url.pathname === '/tea/test/common/copy/resource/to/handouts/');
  assert.deepEqual(JSON.parse(request.options.body), { tea_handouts_id: 901, resource_list: [{ resource_id: 81, resource_type: 2, name: '资源样本', level: 0 }] });
  assert.equal(app.resourceCopyPicker, null);
  assert.match(app.message, /目标讲义/);
});

test('resource plaza refuses unsupported sources without issuing guessed requests', async () => {
  const { app, calls } = resourceApp();
  await app.loadBrowsePage();
  const before = calls.length;
  await app.handle('s');
  await app.handle('s');
  const resourceReads = calls.filter(call => call.url.pathname === '/rs/get_resource/').length;
  assert.equal(resourceReads, 3);
  await app.handle('s');
  assert.match(app.message, /外部资源查询条件不足/);
  assert.equal(calls.filter(call => call.url.pathname === '/rs/get_resource/').length, resourceReads);
});

test('resource collection unknown result locks later resource writes', async () => {
  const { app } = resourceApp();
  await app.loadBrowsePage();
  const row = app.browseRows[0];
  const originalRequest = app.features.client.request.bind(app.features.client);
  app.features.client.request = async (path, options) => {
    if (path.endsWith('/collect/toggle/')) { const error = new Error('unknown'); error.uncertain = true; throw error; }
    return originalRequest(path, options);
  };
  await app.features.toggleResourceCollection(row).catch(() => {});
  assert.equal(app.features.resourceWriteUncertain, true);
  await assert.rejects(app.features.toggleResourceCollection(row), /结果未知/);
});

test('resource removal requires confirmation, checks question bindings, and sends documented body', async () => {
  const { app, calls } = resourceApp();
  await app.loadBrowsePage();
  await app.handle('d');
  assert.equal(calls.some(call => call.url.pathname === '/rs/remove/'), false);
  assert.match(app.message, /删除/);
  await app.handle('y');
  const bind = calls.find(call => call.url.pathname === '/rs/bind/check/');
  assert.equal(bind.url.searchParams.get('rs_id'), '81');
  assert.equal(bind.url.searchParams.get('rs_type'), '2');
  const removal = calls.find(call => call.url.pathname === '/rs/remove/');
  assert.deepEqual(JSON.parse(removal.options.body), { opt_type: 2, resource_id: 81, resource_type: 2 });

  const blocked = resourceApp();
  await blocked.app.loadBrowsePage();
  blocked.app.browseRows[0].resource_type = 1;
  blocked.app.features.client.request = async (path, options) => {
    if (path === '/rs/bind/check/') return { is_bind: 1 };
    throw new Error(`unexpected write ${path} ${JSON.stringify(options)}`);
  };
  await blocked.app.features.removeResource(blocked.app.browseRows[0]).then(() => assert.fail('expected binding rejection'), error => assert.match(error.message, /已被老师引用/));
});

test('resource share uses the teacher picker, explicit confirmation and resource type', async () => {
  const { app, calls } = resourceApp();
  await app.loadBrowsePage();
  await app.handle('S');
  assert.equal(app.handoutSharePicker.rows[1].id, 13);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height);
    assertFrameFits(frame, width, height);
    assert.match(frame, /分享给老师/);
  }
  await app.handle('', { name: 'down' });
  await app.handle(' ');
  await app.handle('', { name: 'return' });
  assert.equal(calls.some(call => call.url.pathname === '/tea/test/common/share/resource/'), false);
  assert.match(app.message, /确认将/);
  await app.handle('y');
  const call = calls.find(item => item.url.pathname === '/tea/test/common/share/resource/');
  assert.deepEqual(JSON.parse(call.options.body), { object_id: 81, object_type: 2, user_list: [13] });
  assert.match(app.message, /已分享/);
});

test('error resource list uses only documented default query fields and independent pagination', async () => {
  const { app, calls } = resourceApp();
  app.live = true;
  app.page = 'browse';
  app.browsePage = 'resources';
  app.resourceSource = 'errors';
  await app.loadBrowsePage();
  let call = calls.find(item => item.url.pathname === '/rs/get_qerror_resoure/');
  assert.deepEqual(JSON.parse(call.options.body), { per_page: 20, cur_page: 1, type: 0, error_type: 0, deal_status: 0, q_type_id: 0, ability_id: 0, subject_id: 0, stage_id: 2 });
  const filterQueries = calls.filter(item => ['/config/q_type/subject/list/', '/config/ability/subject/list/', '/tea/test/common/tea/subject_list/'].includes(item.url.pathname));
  assert.equal(filterQueries.length, 3);
  assert.equal(filterQueries[0].url.searchParams.get('stage_id'), '2');
  assert.equal(filterQueries[2].url.searchParams.get('stage_id'), '2');
  await app.handle('u');
  call = calls.filter(item => item.url.pathname === '/rs/get_qerror_resoure/').at(-1);
  assert.equal(JSON.parse(call.options.body).subject_id, 3);
  await app.handle('q');
  call = calls.filter(item => item.url.pathname === '/rs/get_qerror_resoure/').at(-1);
  assert.equal(JSON.parse(call.options.body).q_type_id, 12);
  await app.handle('a');
  call = calls.filter(item => item.url.pathname === '/rs/get_qerror_resoure/').at(-1);
  assert.equal(JSON.parse(call.options.body).ability_id, 7);
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /学科 数学/);
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /题型 选择题/);
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /能力 理解/);
  await app.handle('u');
  await app.handle('q');
  await app.handle('a');
  call = calls.filter(item => item.url.pathname === '/rs/get_qerror_resoure/').at(-1);
  assert.equal(JSON.parse(call.options.body).subject_id, 8);
  assert.equal(JSON.parse(call.options.body).q_type_id, 13);
  assert.equal(JSON.parse(call.options.body).ability_id, 0);
  assert.match(app.message, /学科 物理/);
  await app.handle('t');
  call = calls.filter(item => item.url.pathname === '/rs/get_qerror_resoure/').at(-1);
  assert.equal(JSON.parse(call.options.body).error_type, 4);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height);
    assert.match(frame, /错误题目样本/);
    assertFrameFits(frame, width, height);
  }
  await app.handle(']');
  call = calls.filter(item => item.url.pathname === '/rs/get_qerror_resoure/').at(-1);
  assert.equal(JSON.parse(call.options.body).cur_page, 2);
  const before = calls.length;
  app.browseIndex = 0;
  await app.handle('', { name: 'return' });
  assert.equal(calls.length, before + 1);
  assert.equal(calls.at(-1).url.pathname, '/rs/get_err_info/');
  assert.equal(calls.at(-1).url.searchParams.get('q_id'), '51');
  assert.match(app.message, /补充信息/);
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /错误状态：pending/);
  await app.handle('', { name: 'escape' });
  await app.handle('s');
  assert.equal(app.resourceSource, 'school');
});

test('resource error info sends only q_id and retains only fields read by the web client', async () => {
  const { app, calls } = resourceApp();
  const info = await app.features.loadResourceErrorInfo(51);
  const call = calls.find(item => item.url.pathname === '/rs/get_err_info/');
  assert.equal(call.url.searchParams.get('q_id'), '51');
  assert.deepEqual(info, { error_status: 'pending', zy_from: 'school', create_user: '老师' });
  await assert.rejects(app.features.loadResourceErrorInfo(0), /有效题目 ID/);
});

test('resource error preview uses the public q_id endpoint and renders only cleaned read-only text', async () => {
  const { app, calls } = resourceApp();
  app.live = true;
  app.resourceSource = 'errors';
  app.features.stageId = 2;
  app.features.currentCatalog = { subject_id: 3 };
  app.resourceDetail = { row: { question_id: 51 }, errorInfo: { error_status: 'pending', zy_from: 'school', create_user: '老师' } };
  await app.handle('p');
  const previewCall = calls.find(item => item.url.pathname === '/question/preview/');
  assert.equal(previewCall.url.origin, 'https://publicapi.5gzhike.com');
  assert.deepEqual(Object.fromEntries(previewCall.url.searchParams), {
    sessionid: 'session', u: '71', device: '66666', login_client: '6', school_id: '12', from_xf: '0', uuid: app.features.client.uuid,
    q_id: '51', stage_id: '1', subject_id: '1',
  });
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /题目预览/);
    assert.match(frame, /预览题干/);
    assert.doesNotMatch(frame, /<\/?(?:p|b|i)>/);
    assertFrameFits(frame, width, height);
  }
  await app.handle('', { name: 'escape' });
  assert.equal(app.resourceDetail, null);
});

test('resource question preview offers confirmed TTS creation, manual result lookup and safe link copy', async () => {
  const { app, calls } = resourceApp();
  app.live = true;
  app.resourceSource = 'errors';
  app.features.stageId = 2;
  app.features.currentCatalog = { subject_id: 3 };
  app.resourceDetail = { row: { question_id: 51 }, errorInfo: { error_status: 'pending' }, questionPreview: { q_id: 51, content: '<p>预览题干</p>', ask_list: [{ content: '小问内容', option_list: [{ option: 'A', content: '选项文本' }] }] } };
  await app.handle('t');
  assert.equal(app.confirmAction.type, 'resource-tts-create');
  assert.match(app.confirmAction.text, /预览题干/);
  assert.match(app.confirmAction.text, /A 选项文本/);
  await app.handle('n');
  assert.equal(calls.filter(item => item.url.pathname === '/public/tts/create/').length, 0);
  await app.handle('t');
  await app.handle('y');
  assert.equal(app.resourceDetail.questionAudio.taskId, '9081');
  const create = calls.find(item => item.url.pathname === '/public/tts/create/');
  assert.deepEqual(JSON.parse(create.options.body), { text: app.resourceDetail.questionAudio.text });
  assert.equal(create.url.searchParams.get('stage_id'), '2');
  assert.equal(create.url.searchParams.get('subject_id'), '3');
  await app.handle('t');
  assert.equal(calls.filter(item => item.url.pathname === '/public/tts/create/').length, 1);
  assert.match(app.message, /不要重复生成/);
  await app.handle('r');
  assert.equal(app.resourceDetail.questionAudio.url, 'https://audio.example.invalid/read.mp3');
  const result = calls.find(item => item.url.pathname === '/public/tts/result/');
  assert.deepEqual(JSON.parse(result.options.body), { task_id: '9081' });
  await app.handle('c');
  assert.match(app.message, /复制|剪贴板/);
});

test('resource error feedback uses captured type and body fields behind explicit confirmation', async () => {
  const { app, calls } = resourceApp();
  app.resourceSource = 'errors';
  app.page = 'browse';
  app.resourceDetail = { row: { question_id: 51, content: '错误题目样本' }, errorInfo: { error_status: 'pending', zy_from: 'school', create_user: '老师' } };
  await app.handle('e');
  assert.deepEqual(app.resourceErrorFeedback.types.map(item => item.id), [4, 8]);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assertFrameFits(app.render(width, height), width, height);
  await app.handle('k');
  await app.handle('/');
  for (const char of '请核对') await app.handle(char);
  await app.handle('', { name: 'return' });
  assert.equal(app.resourceErrorFeedback.content, '请核对');
  await app.handle('s');
  assert.equal(calls.some(item => item.url.pathname === '/rs/submit_ques_error/'), false);
  assert.match(app.message, /题目 51/);
  await app.handle('n');
  await app.handle('s');
  await app.handle('y');
  const submit = calls.find(item => item.url.pathname === '/rs/submit_ques_error/');
  assert.deepEqual(JSON.parse(submit.options.body), { question_id: 51, error_type: 8, content: '请核对' });
  assert.match(app.message, /处理状态未确认/);
  assert.match(app.render(80, 24), /仅显示网页读取字段/);
});

test('resource detail exposes only validated HTTP(S) link actions', async () => {
  const { app } = resourceApp();
  app.resourceDetail = { row: { resource_id: 81 }, data: [{ file_url: 'javascript:alert(1)' }] };
  await app.handle('o');
  assert.match(app.message, /没有有效的安全 HTTP/);
  let copied = '';
  app.resourceDetail.data = [{ origin_file_url: 'https://example.invalid/file.pdf' }];
  app.copyText = value => { copied = value; };
  await app.handle('c');
  assert.equal(copied, 'https://example.invalid/file.pdf');
  app.resourceDetail.data = [{ origin_file_url: 'https://teacher:secret@example.invalid/file.pdf' }];
  await app.handle('o');
  assert.match(app.message, /安全 HTTP\(S\)/);
});

test('external resource list follows captured query fields and refuses incomplete textbook context', async () => {
  const { app, calls } = resourceApp();
  const before = calls.length;
  await assert.rejects(app.features.loadExternalResources({ resourceType: 1 }), /查询条件不足/);
  assert.deepEqual(calls.slice(before).filter(call => /\/rs\/zy_21\/(question_list|material_list)\//.test(call.url.pathname)), []);
  app.features.currentCatalog = { id: 45, book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  const rows = await app.features.loadExternalResources({ resourceType: 1, curPage: 2, keyword: '代数', qType: 4, sourceType: 5, provinceId: 2, year: 2024, baseType: 3, knowledgeIds: [11, 12], onlyKnowledge: 1 });
  const call = calls.at(-1);
  assert.equal(call.url.pathname, '/rs/zy_21/question_list/');
  assert.deepEqual(Object.fromEntries(call.url.searchParams), {
    sessionid: 'session', u: '71', device: '66666', login_client: '6', school_id: '12', from_xf: '0', uuid: app.features.client.uuid,
    stage_id: '2', subject_id: '3', grade_id: '9', catalog_id: '7', press_id: '8', keyword: '代数', book_id: '45', volume_id: '6',
    per_page: '20', cur_page: '2', province_id: '2', year: '2024', q_type: '4', k_ids: '11,12', q_source_type: '5', only_knowledge: '1', base_type: '3',
  });
  assert.equal(rows[0].q_id, 401);
  await assert.rejects(app.features.loadExternalResources({ resourceType: 1, knowledgeIds: Array.from({ length: 11 }, (_, i) => i + 1) }), /最多选择10个/);
});

test('external textbook selection maps verified book fields and resets chapter context', async () => {
  const { app, calls } = resourceApp();
  const books = await app.features.loadExternalBooks();
  assert.equal(calls.at(-1).url.pathname, '/tea/test/teaching/book/');
  assert.equal(calls.at(-1).url.searchParams.get('stage_id'), '2');
  const catalog = app.features.setExternalBook(books[1]);
  assert.deepEqual({ book_id: catalog.book_id, catalog_id: catalog.catalog_id, subject_id: catalog.subject_id, press_id: catalog.press_id, grade_id: catalog.grade_id, volume_id: catalog.volume_id }, { book_id: 46, catalog_id: 0, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 7 });
  assert.equal(app.features.externalKnowledgeTree, null);
  await app.features.loadExternalResources({ resourceType: 1 });
  assert.equal(calls.at(-1).url.searchParams.get('book_id'), '46');
  assert.equal(calls.at(-1).url.searchParams.get('catalog_id'), '0');
});

test('external catalog tree follows public catalog query branches and selected chapter filters results', async () => {
  const { app, calls } = resourceApp();
  app.features.externalCatalog = { ...app.features.currentCatalog, volume_id: 6 };
  const tree = await app.features.loadExternalCatalogTree();
  assert.equal(tree[0].name, '第一单元');
  const chapterRequest = calls.at(-1);
  assert.equal(chapterRequest.url.origin, 'https://ktzyapi.5gzhike.com');
  assert.deepEqual(Object.fromEntries(chapterRequest.url.searchParams), { uid: '71', name: '', _from: '2', stage_id: '2', subject_id: '3', uuid: app.features.client.uuid, press_id: '8', grade_id: '9', volume_id: '6', exclude_last: '0' });
  app.features.externalCatalog = { ...app.features.currentCatalog, volume_id: 6 };
  app.live = true; app.page = 'browse'; app.browsePage = 'resources'; app.resourceSource = 'external'; app.resourceType = 1;
  await app.handle('C');
  assert.equal(app.resourceExternalCatalogPicker.rows.length, 2);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /第一单元/);
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'return' });
  assert.equal(app.features.externalCatalog.catalog_id, 71);
  assert.equal(calls.at(-1).url.pathname, '/rs/zy_21/question_list/');
  assert.equal(calls.at(-1).url.searchParams.get('catalog_id'), '71');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assertFrameFits(app.render(width, height), width, height);
  app.features.externalCatalog = { id: 145, book_id: 145, subject_id: 3 };
  const highSchool = calls.length;
  const client = app.features.client;
  app.features.loadStage = async () => 3;
  await app.features.loadExternalCatalogTree();
  assert.deepEqual(Object.fromEntries(calls.at(-1).url.searchParams), { uid: '71', name: '', _from: '2', stage_id: '3', subject_id: '3', uuid: client.uuid, book_id: '145', exclude_last: '0' });
  assert.ok(calls.length > highSchool);
});

test('external textbook dimensions choose only server-returned compatible books', async () => {
  const { app, calls } = resourceApp();
  app.live = true;
  app.page = 'browse'; app.browsePage = 'resources'; app.resourceSource = 'external'; app.resourceType = 1;
  app.features.externalCatalog = { id: 45, book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  await app.loadBrowsePage();
  await app.handle('e');
  assert.match(app.render(80, 24).replace(/\x1b\[[0-9;]*m/g, ''), /乙出版社/);
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'return' });
  assert.equal(app.features.externalCatalog.press_id, 9);
  assert.equal(app.features.externalCatalog.subject_id, 3);
  assert.equal(calls.at(-1).url.searchParams.get('press_id'), '9');
  assert.equal(calls.at(-1).url.searchParams.get('book_id'), '47');
  await app.handle('n');
  const gradeOptions = app.resourceExternalBookPicker.options;
  assert.ok(gradeOptions.every(option => option.book.press_id === 9));
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /外部资源年级/);
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  await app.handle('', { name: 'escape' });
  app.features.externalCatalog = { id: 45, book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  await app.handle('V');
  assert.ok(app.resourceExternalBookPicker.options.every(option => option.book.press_id === 8 && option.book.grade_id === 9));
  assert.deepEqual(app.resourceExternalBookPicker.options.map(option => option.id), [6, 7]);
  await app.handle('', { name: 'escape' });
  app.features.externalCatalog = { id: 45, book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  await app.handle('e');
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'return' });
  assert.equal(app.features.externalCatalog.press_id, 9);
  await app.handle('V');
  assert.ok(app.resourceExternalBookPicker.options.every(option => option.book.press_id === 9 && option.book.grade_id === 9));
  assert.equal(app.resourceExternalBookPicker.options.length, 1);
  await app.handle('', { name: 'return' });
  assert.equal(app.features.externalCatalog.volume_id, 6);
  assert.equal(calls.at(-1).url.searchParams.get('volume_id'), '6');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /e出版社 · n年级 · V册次/);
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
});

test('external resource list refuses missing required context but allows all-chapters catalog ID zero', async () => {
  const { app, calls } = resourceApp();
  const listRequests = () => calls.filter(call => /\/rs\/zy_21\/(question_list|material_list)\//.test(call.url.pathname));
  app.features.stageId = 0;
  app.features.currentCatalog = { subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  app.features.loadStage = async () => 0;
  await assert.rejects(app.features.loadExternalResources({ resourceType: 1 }), /查询条件不足/);
  assert.equal(listRequests().length, 0);
  app.features.loadStage = async () => 2;
  app.features.stageId = 2;
  app.features.currentCatalog = { subject_id: 3, grade_id: 9, volume_id: 6 };
  await assert.rejects(app.features.loadExternalResources({ resourceType: 1 }), /查询条件不足/);
  assert.equal(listRequests().length, 0);
  app.features.currentCatalog = { id: 45, book_id: 45, catalog_id: 0, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  await app.features.loadExternalResources({ resourceType: 1 });
  assert.equal(listRequests().length, 1);
  assert.equal(listRequests()[0].url.searchParams.get('catalog_id'), '0');
});

test('external source and province filters use captured lookup responses and query identifiers', async () => {
  const { app, calls } = resourceApp();
  const sources = await app.features.loadExternalQuestionSources();
  assert.deepEqual(sources, [{ id: 0, name: '全部' }, { id: 4, name: '真题' }, { id: 5, name: '模拟题' }]);
  const provinces = await app.features.loadExternalProvinces();
  assert.deepEqual(provinces, [{ id: 0, name: '全部' }, { id: 2, name: '浙江省' }, { id: 8, name: '北京市' }]);
  app.features.currentCatalog = { id: 45, book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  await app.features.loadExternalResources({ resourceType: 1, sourceType: 5, provinceId: 8 });
  const query = calls.at(-1).url.searchParams;
  assert.equal(query.get('q_source_type'), '5');
  assert.equal(query.get('province_id'), '8');
});

test('external x and p controls cycle lookup filters and reload the read-only list', async () => {
  const { app, calls } = resourceApp();
  app.live = true;
  app.resourceSource = 'external';
  app.resourceType = 1;
  app.features.currentCatalog = { id: 45, book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  await app.loadBrowsePage();
  await app.handle('x');
  assert.equal(app.resourceExternalSourceType, 4);
  assert.equal(calls.at(-1).url.pathname, '/rs/zy_21/question_list/');
  assert.equal(calls.at(-1).url.searchParams.get('q_source_type'), '4');
  await app.handle('p');
  assert.equal(app.resourceExternalProvinceId, 2);
  assert.equal(calls.at(-1).url.searchParams.get('province_id'), '2');
  assertFrameFits(app.render(64, 20), 64, 20);
});

test('external knowledge and year controls use documented filter parameters', async () => {
  const { app, calls } = resourceApp();
  app.live = true;
  app.resourceSource = 'external';
  app.resourceType = 1;
  app.features.currentCatalog = { id: 45, book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  await app.loadBrowsePage();
  await app.handle('k');
  const graphCall = calls.find(call => call.url.pathname === '/rs/graph/');
  assert.equal(graphCall.url.searchParams.get('book_id'), '45');
  assert.deepEqual([...graphCall.url.searchParams.keys()], ['sessionid', 'u', 'device', 'login_client', 'school_id', 'from_xf', 'uuid', 'book_id']);
  assert.equal(calls.at(-1).url.searchParams.get('k_ids'), '77');
  assert.equal(calls.at(-1).url.searchParams.get('only_knowledge'), '1');
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /知识点 代数/);
  await app.handle('y');
  for (const char of '2024') await app.handle(char);
  await app.handle('', { name: 'return' });
  assert.equal(calls.at(-1).url.searchParams.get('year'), '2024');
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /年份 2024/);
  const countBeforeClear = calls.length;
  await app.handle('y');
  for (const _ of '2024') await app.handle('', { name: 'backspace' });
  await app.handle('', { name: 'return' });
  assert.equal(calls.length, countBeforeClear + 1);
  assert.equal(calls.at(-1).url.searchParams.get('year'), '0');
  assert.equal(app.resourceExternalYear, 0);
  await app.handle('y');
  for (const char of '20a4') await app.handle(char);
  await app.handle('', { name: 'return' });
  assert.equal(calls.at(-1).url.searchParams.get('year'), '204');
  assert.equal(app.resourceExternalYear, 204);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assertFrameFits(app.render(width, height), width, height);
});

test('external material detail uses itemId, displays captured subset fields, and opens only safe preview links', async () => {
  const { app, calls } = resourceApp();
  app.live = true;
  app.resourceSource = 'external';
  app.resourceType = 2;
  app.features.currentCatalog = { id: 45, book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  await app.loadBrowsePage();
  await app.handle('', { name: 'return' });
  const call = calls.find(item => item.url.pathname === '/rs/zy_21/material_detail/');
  assert.equal(call.url.searchParams.get('item_id'), '501');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height);
    assertFrameFits(frame, width, height);
    assert.match(frame.replace(/\x1b\[[0-9;]*m/g, ''), /外部素材|success|pdf/);
  }
  let opened = '';
  app.openExternal = value => { opened = value; };
  await app.handle('o');
  assert.equal(opened, 'https://example.invalid/preview.pdf');
  await app.handle('', { name: 'down' });
  assert.match(app.render(80, 24).replace(/\x1b\[[0-9;]*m/g, ''), /分集 2\/2 · 答案附件/);
  await app.handle('o');
  assert.equal(opened, 'https://example.invalid/answer.pdf');
  await app.handle('', { name: 'up' });
  await app.handle(']');
  assert.match(app.render(80, 24).replace(/\x1b\[[0-9;]*m/g, ''), /预览文件 2\/2 · 高清版/);
  await app.handle('o');
  assert.equal(opened, 'https://example.invalid/preview-hd.pdf');
  await app.handle('d');
  assert.equal(opened, 'https://example.invalid/download.pdf');
  const downloadCall = calls.find(item => item.url.pathname === '/rs/zy_21/material_download/');
  assert.equal(downloadCall.url.searchParams.get('item_id'), '501');
  app.resourceDetail.externalMaterial.subsets[0].previewFiles[1].fileUrl = 'javascript:alert(1)';
  await app.handle('o');
  assert.match(app.message, /没有有效的安全 HTTPS/);
});

test('external question copy preflight preserves the exact GET query and does not lock writes on read failure', async () => {
  const calls = [];
  let mode = 'ok';
  const client = new ApiClient({ uid: '71', sessionid: 'session', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (mode === 'offline') throw new Error('offline');
    const ids = url.searchParams.get('q_ids').split(',').map(Number);
    const groups = { switch_info: [], no_switch_info: ids.map(origin_id => ({ origin_id })), already_switch_info: [] };
    if (mode === 'mismatch') groups.no_switch_info = [{ origin_id: 999 }];
    return { ok: true, json: async () => ({ response: 'ok', data: groups }) };
  } });
  const features = new FeatureStore(client);
  const result = await features.prepareExternalQuestionCopy([401, 402], 71);
  assert.deepEqual(Object.keys(result), ['switch_info', 'no_switch_info', 'already_switch_info']);
  assert.equal(calls[0].url.pathname, '/rs/zy_21/question_copy_pref/');
  assert.equal(calls[0].url.searchParams.get('q_ids'), '401,402');
  assert.equal(calls[0].url.searchParams.get('c_id'), '71');
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(features.resourceWriteUncertain, false);
  mode = 'offline';
  await assert.rejects(features.prepareExternalQuestionCopy([401], 71), /读取失败/);
  assert.equal(features.resourceWriteUncertain, false);
  mode = 'ok';
  await features.prepareExternalQuestionCopy([401], 71);
  assert.equal(features.resourceWriteUncertain, false);
  assert.equal(calls.length, 3);
  mode = 'mismatch';
  await assert.rejects(features.prepareExternalQuestionCopy([401], 71), /请求题目不匹配/);
  assert.equal(features.resourceWriteUncertain, false);
});

test('external question copy validates converted questions and requires complete response mapping', async () => {
  const calls = [];
  let incomplete = false;
  const client = new ApiClient({ uid: '71', sessionid: 'session', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    const result = [{ origin_id: 401, local_id: 9001, q_type_name: '选择题' }, { origin_id: 402, local_id: 9002, q_type_name: '填空题' }];
    return { ok: true, json: async () => ({ response: 'ok', data: incomplete ? result.slice(0, 1) : result }) };
  } });
  const features = new FeatureStore(client);
  const pref = {
    switch_info: [{ origin_id: 401, q_type_id: 12, k_ids: [{ k_id: 77 }] }],
    no_switch_info: [{ origin_id: 402, q_type_id: 13, k_ids: [{ k_id: 78 }] }],
    already_switch_info: [],
  };
  const types = [{ id: 12, name: '选择题' }, { id: 13, name: '填空题' }];
  await assert.rejects(features.copyExternalQuestions({ questionIds: [401, 402], catalogId: 71, pref, questionTypes: types.slice(0, 1) }), /题型/);
  const mapped = await features.copyExternalQuestions({ questionIds: [401, 402], catalogId: 71, pref, questionTypes: types });
  assert.deepEqual(mapped, [{ origin_id: 401, local_id: 9001, q_type_name: '选择题' }, { origin_id: 402, local_id: 9002, q_type_name: '填空题' }]);
  assert.equal(calls[0].url.pathname, '/rs/zy_21/question_copy/');
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    q_info: [
      { origin_id: 401, q_type_id: 12, k_ids: [77], q_type_name_local: '选择题' },
      { origin_id: 402, q_type_id: 13, k_ids: [78], q_type_name_local: '填空题' },
    ], c_id: 71,
  });
  incomplete = true;
  await assert.rejects(features.copyExternalQuestions({ questionIds: [401, 402], catalogId: 71, pref, questionTypes: types }), /映射/);
  assert.equal(features.resourceWriteUncertain, true);
  await assert.rejects(features.copyExternalQuestions({ questionIds: [401, 402], catalogId: 71, pref, questionTypes: types }), /结果未知/);
  assert.equal(calls.length, 2);
});

test('external question copy workflow confirms preflight and write, converts, and maps the result', async () => {
  const { app, calls } = resourceApp();
  app.live = true;
  app.page = 'browse'; app.browsePage = 'resources'; app.resourceSource = 'external'; app.resourceType = 1;
  app.features.externalCatalog = { id: 45, book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  app.features.externalResourceRows = [{ q_id: 401, resource_id: 401, resource_type: 1, name: '外部样题' }];
  app.browseIndex = 0;
  await app.handle('X');
  assert.equal(calls.some(call => call.url.pathname.includes('question_copy')), false);
  await app.handle('n');
  assert.equal(calls.some(call => call.url.pathname.includes('question_copy')), false);
  await app.handle('X');
  await app.handle('y');
  assert.ok(app.externalQuestionCopy, app.message);
  assert.equal(app.externalQuestionCopy.step, 'catalog');
  assert.match(app.render(80, 24).replace(/\x1b\[[0-9;]*m/g, ''), /外部题目复制目标章节/);
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'return' });
  await app.handle('y');
  assert.equal(calls.filter(call => call.url.pathname === '/rs/zy_21/question_copy_pref/').length, 1);
  assert.equal(app.externalQuestionCopy.step, 'convert');
  assert.match(app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, ''), /知识点/);
  await app.handle('', { name: 'down' });
  await app.handle(' ');
  await app.handle('n');
  assert.equal(app.confirmAction.type, 'external-question-copy-submit');
  await app.handle('n');
  assert.equal(app.externalQuestionCopy.step, 'convert');
  assert.equal(calls.some(call => call.url.pathname === '/rs/zy_21/question_copy/'), false);
  await app.handle('n');
  assert.equal(app.confirmAction.type, 'external-question-copy-submit');
  await app.handle('y');
  const write = calls.find(call => call.url.pathname === '/rs/zy_21/question_copy/');
  assert.deepEqual(JSON.parse(write.options.body), { q_info: [{ origin_id: 401, q_type_id: 12, k_ids: [78], q_type_name_local: '选择题' }], c_id: 71 });
  assert.equal(app.features.externalResourceRows[0].resource_id, 9401);
  assert.equal(app.features.externalResourceRows[0].q_type_name, '选择题');
  app.confirmAction = null;
  app.externalQuestionCopy = null;
  await app.handle('X');
  assert.match(app.message, /已复制为本地题目/);
  assert.equal(calls.filter(call => call.url.pathname === '/rs/zy_21/question_copy_pref/').length, 1);
  assert.equal(app.externalQuestionCopy, null);
  assert.match(app.message, /已复制为本地题目/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assertFrameFits(app.render(width, height), width, height);
});

test('external question copy selects multiple visible questions, converts each one, and maps all results', async () => {
  const { app, calls } = resourceApp();
  app.live = true;
  app.page = 'browse'; app.browsePage = 'resources'; app.resourceSource = 'external'; app.resourceType = 1;
  app.features.externalCatalog = { id: 45, book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  app.features.externalResourceRows = [
    { q_id: 401, resource_id: 401, resource_type: 1, name: '外部样题一' },
    { q_id: 402, resource_id: 402, resource_type: 1, name: '外部样题二' },
  ];
  app.browseIndex = 0;
  await app.handle('m');
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /\[x\].*外部样题一/);
  await app.handle('', { name: 'down' });
  await app.handle('m');
  await app.handle('X');
  assert.match(app.message, /2 道外部题/);
  await app.handle('y');
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'return' });
  await app.handle('y');
  assert.equal(calls.find(call => call.url.pathname === '/rs/zy_21/question_copy_pref/').url.searchParams.get('q_ids'), '401,402');
  assert.equal(app.externalQuestionCopy.unconverted.length, 2);
  await app.handle(' ');
  await app.handle('n');
  await app.handle('', { name: 'right' });
  assert.equal(app.externalQuestionCopy.questionTypes[app.externalQuestionCopy.typeIndex].id, 13);
  await app.handle('', { name: 'down' });
  await app.handle(' ');
  await app.handle('n');
  assert.equal(app.confirmAction.type, 'external-question-copy-submit');
  await app.handle('y');
  const write = calls.find(call => call.url.pathname === '/rs/zy_21/question_copy/');
  const body = JSON.parse(write.options.body);
  assert.equal(body.q_info.length, 2);
  assert.deepEqual(body.q_info.map(item => ({ id: item.origin_id, type: item.q_type_id, k: item.k_ids })), [
    { id: 401, type: 12, k: [77] }, { id: 402, type: 13, k: [78] },
  ]);
  assert.deepEqual(app.features.externalResourceRows.map(row => row.resource_id), [9401, 9402]);
  assert.equal(app.externalQuestionSelection.size, 0);
  assert.match(app.message, /已复制 2 道外部题/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assertFrameFits(app.render(width, height), width, height);
});

test('external question selection is cleared when the list is refreshed or paged', async () => {
  const { app, calls } = resourceApp();
  app.live = true;
  app.page = 'browse'; app.browsePage = 'resources'; app.resourceSource = 'external'; app.resourceType = 1;
  app.features.currentCatalog = { id: 45, book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  app.features.externalResourceRows = [{ q_id: 401, resource_id: 401, name: '外部样题' }];
  app.features.externalResourceMeta = { count: 2, curPage: 1, numPages: 2 };
  await app.handle('m');
  assert.equal(app.externalQuestionSelection.size, 1);
  await app.handle(']');
  assert.equal(calls.at(-1).url.pathname, '/rs/zy_21/question_list/');
  assert.equal(app.externalQuestionSelection.size, 0);
});

test('external material download requires a valid itemId and rejects unsafe returned URLs', async () => {
  const { app, calls } = resourceApp();
  await assert.rejects(app.features.loadExternalMaterialDownload(0), /itemId/);
  assert.equal(calls.some(item => item.url.pathname === '/rs/zy_21/material_download/'), false);
  app.features.client.request = async () => ({ download: 'javascript:alert(1)' });
  await assert.rejects(app.features.loadExternalMaterialDownload(501), /HTTP\(S\)/);
  for (const download of [
    'https://127.0.0.1/private', 'https://[::1]/private', 'https://printer.local/file',
    'https://service.internal/file', 'https://user:pass@example.invalid/file',
  ]) {
    app.features.client.request = async () => ({ download });
    await assert.rejects(app.features.loadExternalMaterialDownload(501), /HTTP\(S\)/, download);
  }
  app.features.client.request = async () => ({ download: 'https://cdn.example.invalid/material.pdf?signature=private' });
  assert.equal(await app.features.loadExternalMaterialDownload(501), 'https://cdn.example.invalid/material.pdf?signature=private');
});

test('external material preview copies only a validated selected preview URL', async () => {
  const { app } = resourceApp();
  app.live = true;
  app.page = 'browse'; app.browsePage = 'resources'; app.resourceSource = 'external';
  app.resourceType = 2;
  app.resourceDetail = {
    row: { itemId: 501 }, externalMaterial: {
      subsets: [{ previewFiles: [
        { name: '预览版', fileUrl: 'https://example.invalid/preview.pdf?signature=private#page=2' },
        { name: '异常文件', fileUrl: 'javascript:alert(1)' },
      ] }],
    }, externalSubsetIndex: 0, externalPreviewIndex: 0,
  };
  let copied = '';
  app.copyText = value => { copied = value; };
  await app.handle('c');
  assert.equal(copied, 'https://example.invalid/preview.pdf');
  app.resourceDetail.externalPreviewIndex = 1;
  await app.handle('c');
  assert.match(app.message, /没有有效的安全 HTTPS/);
  assert.equal(copied, 'https://example.invalid/preview.pdf');
  app.resourceDetail.externalMaterial.subsets[0].previewFiles[1].fileUrl = 'https://teacher:secret@example.invalid/file.pdf';
  await app.handle('o');
  assert.match(app.message, /安全 HTTPS/);
  app.resourceDetail.externalMaterial.subsets[0].previewFiles[1].fileUrl = 'http://example.invalid/file.pdf';
  await app.handle('c');
  assert.match(app.message, /安全 HTTPS/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assertFrameFits(app.render(width, height), width, height);
});

test('external resource list message distinguishes available material detail preview/download from blocked writes', async () => {
  const { app } = resourceApp();
  app.live = true;
  app.page = 'browse'; app.browsePage = 'resources'; app.resourceSource = 'external';
  app.resourceType = 2;
  await app.handle('d');
  assert.match(app.message, /请先打开详情/);
  assert.match(app.message, /HTTPS 预览\/下载/);
  assert.match(app.message, /收藏、移除与分享未接入/);
  app.resourceType = 1;
  await app.handle('d');
  assert.match(app.message, /打开详情复制文本/);
  assert.match(app.message, /收藏、移除与分享未接入/);
});

test('external material detail refuses download when the selected row lacks itemId', async () => {
  const { app, calls } = resourceApp();
  app.live = true;
  app.page = 'browse'; app.browsePage = 'resources'; app.resourceSource = 'external';
  app.resourceType = 2;
  app.resourceDetail = { row: { id: 501 }, externalMaterial: { subsets: [{ name: '课件' }] }, externalSubsetIndex: 0, externalPreviewIndex: 0 };
  const before = calls.length;
  await app.handle('d');
  assert.match(app.message, /缺少网页使用的有效 itemId/);
  assert.equal(calls.length, before);
});

test('external resource workflow loads read-only question and material rows, pages, and blocks writes', async () => {
  const { app, calls } = resourceApp();
  app.live = true;
  app.page = 'browse'; app.browsePage = 'resources'; app.resourceSource = 'external';
  app.resourceType = 1;
  app.features.currentCatalog = { id: 45, book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  await app.loadBrowsePage();
  assert.equal(calls.at(-1).url.pathname, '/rs/zy_21/question_list/');
  assert.equal(calls.at(-1).url.searchParams.get('q_type'), '0');
  assert.match(app.message, /外部习题/);
  await app.handle('t');
  assert.equal(calls.at(-1).url.searchParams.get('q_type'), '12');
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /题型 选择题/);
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /外部题干/);
  await app.handle('', { name: 'return' });
  assert.equal(app.resourceDetail.externalQuestion.q_id, 401);
  app.resourceDetail.externalQuestion.ask_list = Array.from({ length: 18 }, (_, index) => ({ content: `小问${index + 1}`, option_list: [{ option: 'A', content: `选项${index + 1}` }] }));
  const detailFrame = app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(detailFrame, /外部题目/);
  assert.match(detailFrame, /小问1/);
  assert.match(detailFrame, /显示 1-/);
  for (let index = 0; index < 40; index++) await app.handle('j');
  const scrolledFrame = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(scrolledFrame, /小问18/);
  assert.doesNotMatch(scrolledFrame, /小问1\s/);
  const copied = [];
  app.copyText = value => { copied.push(value); };
  await app.handle('c');
  assert.match(copied[0], /外部题干详情/);
  assert.match(copied[0], /A 选项18/);
  assert.doesNotMatch(copied[0], /<[^>]+>/);
  app.resourceDetail.externalQuestion.extra_web_field = { source: 'catalog', flags: ['checked', 'external'] };
  await app.handle('v');
  const rawTop = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(rawTop, /外部题目原始字段/);
  assert.ok(rawTop.split('\r\n').every(line => require('../ui').textWidth(line) <= 63));
  for (let index = 0; index < 240; index += 1) await app.handle('j');
  const rawBottom = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(rawBottom, /external/);
  assert.ok(rawBottom.split('\r\n').every(line => require('../ui').textWidth(line) <= 63));
  for (let index = 0; index < 5; index += 1) await app.handle('k');
  assert.match(app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, ''), /extra_web_field/);
  const copyCount = copied.length;
  await app.handle('c'); await app.handle('d'); await app.handle('o');
  assert.equal(copied.length, copyCount, 'raw mode blocks summary actions');
  await app.handle('v');
  await app.handle('', { name: 'escape' });
  const writeCallCount = calls.filter(call => ['POST'].includes(call.options.method) && ['/tea/test/common/collect/toggle/', '/rs/remove/', '/tea/test/common/share/resource/'].includes(call.url.pathname)).length;
  await app.handle('c'); await app.handle('d'); await app.handle('S'); await app.handle('o');
  assert.equal(calls.filter(call => ['POST'].includes(call.options.method) && ['/tea/test/common/collect/toggle/', '/rs/remove/', '/tea/test/common/share/resource/'].includes(call.url.pathname)).length, writeCallCount);
  assert.match(app.message, /只读/);
  await app.handle('v');
  assert.equal(app.resourceType, 2);
  assert.equal(calls.at(-1).url.pathname, '/rs/zy_21/material_list/');
  assert.equal(calls.at(-1).url.searchParams.get('type'), '0');
  await app.handle('m');
  assert.equal(calls.at(-1).url.searchParams.get('type'), '1');
  await app.handle(']');
  assert.equal(app.resourcePage, 1);
});

test('uncertain material registration locks duplicate writes', async () => {
  const client = new ApiClient({ uid: '71', uuid: 'test-uuid', fetchImpl: async url => { if (url.pathname === '/tea/stage/') return { ok: true, json: async () => ({ response: 'ok', data: { stage_id: 2 } }) }; throw new Error('socket closed'); } });
  const features = new FeatureStore(client);
  features.currentCatalog = { subject_id: 3 };
  const item = [{ name: '讲义', material_type: 3, size: 1, file_url: 'zy/key', share: 2 }];
  await assert.rejects(features.addMaterial(item, { catalogId: 7, gradeId: 9 }), /结果未知/);
  assert.equal(features.materialAddUncertain, true);
  await assert.rejects(features.addMaterial(item, { catalogId: 7, gradeId: 9 }), /核对/);
});

test('material registration flow selects a server chapter, uploads locally, edits metadata, and confirms once', async () => {
  const { app, calls } = resourceApp();
  await app.loadBrowsePage();
  app.resourceSource = 'mine'; app.resourceType = 2; app.live = true;
  app.features.loadCurrentCatalog = async () => ({ book_id: 45, grade_id: 9, subject_id: 3, catalog_id: 7, catalog_name: '第一课' });
  app.features.loadBookCatalog = async () => [{ id: 70, name: '单元', children: [{ id: 71, name: '第一课', children: [] }] }];
  app.features.uploadMaterialFile = async file => ({ id: 'local-1', name: file.split('/').at(-1).replace('.pdf', ''), material_type: 4, size: 3, file_url: 'zy/word/local.pdf', share: 2, progress: 100, need_transcode: false, transcode_status: 'none' });
  app.features.addMaterial = async (items, context) => { app.submittedMaterial = { items, context }; };
  await app.handleBrowse('u');
  assert.equal(app.materialAddFlow.step, 'catalog');
  app.handle('j', { name: 'down' }); app.handle('enter', { name: 'enter' });
  assert.equal(app.materialAddFlow.catalogId, 71);
  for (const char of '/tmp/lesson.pdf') app.handle(char);
  await app.handle('enter', { name: 'enter' });
  assert.equal(app.materialAddFlow.step, 'review');
  await app.handleBrowse('e');
  app.handleMaterialAddFlow('', { ctrl: true, name: 'u' });
  for (const char of 'New') app.handleMaterialAddFlow(char);
  await app.handleBrowse('enter', { name: 'enter' }); await app.handleBrowse('enter', { name: 'enter' }); await app.handleBrowse('enter', { name: 'enter' });
  assert.equal(app.materialAddFlow.step, 'review');
  app.handleMaterialAddFlow('enter', { name: 'enter' });
  assert.equal(app.confirmAction.type, 'material-add-submit');
  app.handle('n');
  assert.equal(app.materialAddFlow.step, 'review');
  assert.equal(app.submittedMaterial, undefined);
  app.handle('enter', { name: 'enter' }); app.handle('y');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.submittedMaterial.context.catalogId, 71);
  assert.equal(app.submittedMaterial.context.gradeId, 9);
  assert.equal(app.submittedMaterial.items[0].name, 'New');
  assert.equal(app.materialAddFlow, null);
});

test('material registration picker and review render within supported terminal sizes', async () => {
  const { app } = resourceApp();
  app.page = 'browse'; app.browsePage = 'resources'; app.resourceSource = 'mine'; app.resourceType = 2;
  app.materialAddFlow = { step: 'catalog', catalogs: [{ id: 1, name: '章节', depth: 0, children: [] }], index: 0, items: [] };
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assertFrameFits(app.render(width, height), width, height);
  app.materialAddFlow = { step: 'review', catalogName: '章节', items: [{ name: '素材名称', material_type: 4, share: 2, transcode_status: 'none' }], index: 0 };
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assertFrameFits(app.render(width, height), width, height);
});

test('resource question TTS uses the resource host context, manual result polling and trusted URLs', async () => {
  const requests = [];
  const client = new ApiClient({ uid: '71', sessionid: 'session', fetchImpl: async (url, options) => {
    requests.push({ url, options });
    const data = url.pathname.endsWith('/tts/create/') ? 9081 : url.pathname.endsWith('/tts/result/') ? 'https://audio.example.invalid/read.mp3' : null;
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  client.schoolId = 12;
  const features = new FeatureStore(client);
  features.stageId = 2;
  features.currentCatalog = { subject_id: 3 };
  const taskId = await features.createResourceQuestionAudio('题目纯文本');
  assert.equal(taskId, '9081');
  assert.equal(requests[0].url.origin, 'https://ktzyapi.5gzhike.com');
  assert.equal(requests[0].url.pathname, '/public/tts/create/');
  assert.equal(requests[0].url.searchParams.get('stage_id'), '2');
  assert.equal(requests[0].url.searchParams.get('subject_id'), '3');
  assert.deepEqual(JSON.parse(requests[0].options.body), { text: '题目纯文本' });
  assert.equal(await features.loadResourceQuestionAudio(taskId), 'https://audio.example.invalid/read.mp3');
  assert.deepEqual(JSON.parse(requests[1].options.body), { task_id: '9081' });
  const missingContext = new FeatureStore(client);
  await assert.rejects(missingContext.createResourceQuestionAudio('朗读'), /缺少有效学段\/学科上下文/);
});

test('resource question TTS blocks duplicate uncertain generation and rejects unsafe result URLs', async () => {
  let mode = 'uncertain';
  let calls = 0;
  const client = new ApiClient({ uid: '71', sessionid: 'session', fetchImpl: async url => {
    calls++;
    if (mode === 'uncertain') throw new Error('network');
    const data = url.pathname.endsWith('/tts/create/') ? 9082 : 'http://unsafe.example.invalid/read.mp3';
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  client.schoolId = 12;
  const features = new FeatureStore(client);
  features.stageId = 2;
  features.currentCatalog = { subject_id: 3 };
  await assert.rejects(features.createResourceQuestionAudio('朗读'), /结果未知/);
  await assert.rejects(features.createResourceQuestionAudio('朗读'), /不会自动重试/);
  assert.equal(calls, 1);
  mode = 'unsafe';
  const safeSessionFeatures = new FeatureStore(client);
  safeSessionFeatures.stageId = 2;
  safeSessionFeatures.currentCatalog = { subject_id: 3 };
  const taskId = await safeSessionFeatures.createResourceQuestionAudio('朗读');
  await assert.rejects(safeSessionFeatures.loadResourceQuestionAudio(taskId), /不安全/);
});

test('resource question TTS rejects private-address HTTPS results but accepts public HTTPS audio', async () => {
  let resultUrl = 'https://127.0.0.1/read.mp3';
  const client = { request: async path => path.endsWith('/tts/create/') ? 9083 : resultUrl };
  const features = new FeatureStore(client);
  features.stageId = 2;
  features.currentCatalog = { subject_id: 3 };
  const taskId = await features.createResourceQuestionAudio('朗读');
  for (const unsafe of ['https://[::1]/read.mp3', 'https://localhost./read.mp3', 'https://speaker.local/read.mp3', 'https://voice.internal/read.mp3']) {
    resultUrl = unsafe;
    await assert.rejects(features.loadResourceQuestionAudio(taskId), /不安全/);
  }
  resultUrl = 'https://audio.example.invalid/read.mp3';
  assert.equal(await features.loadResourceQuestionAudio(taskId), resultUrl);
});
