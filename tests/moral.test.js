'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient } = require('../api');
const { FeatureStore } = require('../features');
const { App } = require('../tui');
const { textWidth } = require('../ui');

function moralApp() {
  const requests = [];
  const client = new ApiClient({ uid: '71', sessionid: 'moral-session', fetchImpl: async (url, options) => {
    requests.push({ url, options });
    let data;
    switch (url.pathname) {
      case '/moral/praise_warn/list/': data = { pw_list: [{ pw_id: 3, cls_name: '一班', pw_type: 1, date: '2026-11-28', desc: '主动发言', relate_target: '课堂表现' }] }; break;
      case '/moral/praise_warn/edit/': data = url.searchParams.get('pw_id') === '3'
        ? { pw_id: 3, pw_type: 1, cls_id: 20, stu_id: 7, relate_target_id: 101, date: '2026-11-28', desc: '主动发言', cls_list: [{ cls_id: 20, cls_name: '一班' }], target_list: [{ target_id: 100, target_name: '课堂表现', is_node: 0, children: [{ target_id: 101, target_name: '主动发言', is_node: 1, children: [] }, { target_id: 102, target_name: '认真听讲', is_node: 1, children: [] }] }] }
        : { pw_id: 0, pw_type: 1, cls_id: 20, stu_id: 0, relate_target_id: 0, date: '2026-11-29', desc: '', cls_list: [{ cls_id: 20, cls_name: '一班' }], target_list: [{ target_id: 100, target_name: '课堂表现', is_node: 0, children: [{ target_id: 101, target_name: '主动发言', is_node: 1, children: [] }, { target_id: 102, target_name: '认真听讲', is_node: 1, children: [] }] }] }; break;
      case '/moral/praise_warn/cls_list/': data = { cls_list: [{ cls_id: 20, cls_name: '一班' }] }; break;
      case '/moral/praise_warn/stu_list/': data = { stu_list: [{ stu_id: 7, stu_name: '林同学' }, { stu_id: 8, stu_name: '周同学' }] }; break;
      case '/moral/praise_warn/save/': data = {}; break;
      case '/moral/praise_warn/delete/': data = {}; break;
      default: throw new Error(`unknown request ${url.pathname}`);
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  client.schoolId = 10;
  const store = { client, classes: new Map(), subjects: ['数学'] };
  const app = new App(store);
  app.live = true;
  app.features = new FeatureStore(client);
  app.page = 'browse';
  app.browsePage = 'moral-praise';
  app.onChange = () => {};
  return { app, requests };
}

test('moral praise list requires confirmation before GET delete', async () => {
  const { app, requests } = moralApp();
  await app.features.loadMoralPraiseWarn();
  await app.handle('d');
  assert.equal(app.confirmAction?.type, 'moral-praise-delete');
  assert.equal(requests.some(item => item.url.pathname === '/moral/praise_warn/delete/'), false);
  await app.handle('y');
  const call = requests.find(item => item.url.pathname === '/moral/praise_warn/delete/');
  assert.equal(call.url.searchParams.get('pw_id'), '3');
  assert.match(app.message, /已删除/);
});

test('moral praise editor flattens targets and posts single relate_target_id', async () => {
  const { app, requests } = moralApp();
  await app.features.loadMoralPraiseWarn();
  await app.handle('e');
  assert.ok(app.moralEdit, 'editor should open');
  assert.equal(app.moralEdit.targets.length, 2);
  assert.equal(app.moralEdit.targetIndex, 0);
  assert.equal(app.moralEdit.pwId, 3);
  // 名称 → 学生 → 指标 → 日期 → 描述
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'moral-praise-save');
  assert.equal(app.confirmAction.entry.targetId, 101);
  await app.handle('y');
  const save = requests.find(item => item.url.pathname === '/moral/praise_warn/save/');
  assert.deepEqual(JSON.parse(save.options.body), {
    pw_id: 3, pw_type: 1, cls_id: 20, stu_id: 7, relate_target_id: 101, date: '2026-11-28', desc: '主动发言',
  });
  assert.equal(app.moralEdit, null);
});

test('new moral praise posts pw_id 0 and rejects empty description before network', async () => {
  const { app, requests } = moralApp();
  await app.handle('n');
  assert.ok(app.moralEdit);
  assert.equal(app.moralEdit.isNew, true);
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'moral-praise-save');
  await app.handle('y');
  assert.match(app.message, /描述/);
  assert.equal(requests.some(item => item.url.pathname === '/moral/praise_warn/save/'), false);
  // 描述最多 20 字，超出不再累加
  app.confirmAction = null;
  await app.handle('', { name: 'tab' });
  assert.equal(app.moralEdit.field, 'desc');
  for (const char of '一二三四五六七八九十一二三四五六七八九十超出') await app.handle(char);
  assert.equal([...app.moralEdit.desc].length, 20);
});

test('moral praise editor renders within terminal bounds', async () => {
  const { app } = moralApp();
  await app.handle('n');
  for (const [width, height] of [[64, 20], [80, 24], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.ok(lines.every(line => textWidth(line) <= width), `${width}x${height} moral edit`);
  }
  await app.handle('', { name: 'escape' });
  assert.equal(app.moralEdit, null);
});

function moralTemplateApp() {
  const requests = [];
  const client = new ApiClient({ uid: '71', sessionid: 'moral-session', fetchImpl: async (url, options) => {
    requests.push({ url, options });
    let data;
    switch (url.pathname) {
      case '/moral/temp/list/': data = { tmp_list: [{ tmp_id: 12, tmp_name: '纪律模板', status: 0, is_use: 0 }] }; break;
      case '/moral/temp/edit/': data = url.searchParams.get('tmp_id') === '12'
        ? { tmp_id: 12, cur_tmp_id: 15, tmp_name: '纪律模板', desc: '日常', status: 0, target_list: [{ target_id: 100, target_name: '课堂', target_score: 0, is_node: 0, children: [{ target_id: 101, target_name: '发言', target_score: 2, is_node: 1, children: [] }] }] }
        : { tmp_id: 0, cur_tmp_id: 15, tmp_name: '', desc: '', status: 0, target_list: [] }; break;
      case '/moral/temp/add_target/': data = { target_id: 200, status: 1 }; break;
      case '/moral/temp/save/': data = {}; break;
      case '/moral/set/get/': data = { set_info: { day_set: '{date}', week_set: '{week}', moon_set: '{month}' }, tea_list: [{ tea_id: 5, tea_name: '王老师' }] }; break;
      case '/moral/set/tea_list/': data = { tea_list: [{ tea_id: 5, tea_name: '王老师' }, { tea_id: 6, tea_name: '李老师' }] }; break;
      case '/moral/set/save/': data = {}; break;
      default: throw new Error(`unknown request ${url.pathname}`);
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  client.schoolId = 10;
  const app = new App({ client, classes: new Map(), subjects: [] });
  app.live = true;
  app.features = new FeatureStore(client);
  app.page = 'browse';
  app.browsePage = 'moral-templates';
  app.onChange = () => {};
  return { app, requests };
}

test('moral template editor saves tree and only posts del_target_list with explicit ids', async () => {
  const { app, requests } = moralTemplateApp();
  await app.features.loadMoralTemplates();
  await app.handle('e');
  assert.ok(app.moralTemplateEdit);
  assert.equal(app.moralTemplateRows().length, 2);
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  assert.equal(app.moralTemplateEdit.field, 'targets');
  await app.handle('', { name: 'down' });
  await app.handle('d');
  assert.deepEqual(app.moralTemplateEdit.delTargets, [101]);
  assert.equal(app.moralTemplateRows().length, 1);
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'moral-template-save');
  await app.handle('y');
  const save = requests.find(item => item.url.pathname === '/moral/temp/save/');
  const body = JSON.parse(save.options.body);
  assert.equal(body.tmp_id, 12);
  assert.equal(body.cur_tmp_id, 15);
  assert.deepEqual(body.del_target_list, [101]);
  assert.equal(body.target_list[0].children.length, 0);
});

test('moral template target add posts level/is_node/parent_id and reloads tree', async () => {
  const { app, requests } = moralTemplateApp();
  await app.features.loadMoralTemplates();
  await app.handle('e');
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  await app.handle('a');
  assert.ok(app.moralTemplateEdit.addTarget);
  for (const char of '纪律') await app.handle(char);
  await app.handle('', { name: 'tab' });
  for (const char of '3') await app.handle(char);
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'moral-target-add');
  await app.handle('y');
  const add = requests.find(item => item.url.pathname === '/moral/temp/add_target/');
  assert.deepEqual(JSON.parse(add.options.body), { tmp_id: 12, target_name: '纪律', target_desc: '', level: 3, is_node: 1, target_score: 3, parent_id: 100 });
});

test('moral settings save posts moon_set and full teacher id list after confirmation', async () => {
  const { app, requests } = moralTemplateApp();
  app.browsePage = 'moral-settings';
  await app.handle('e');
  assert.ok(app.moralSettingsEdit);
  assert.deepEqual([...app.moralSettingsEdit.selected], [5]);
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  assert.equal(app.moralSettingsEdit.field, 'teachers');
  await app.handle('', { name: 'down' });
  await app.handle(' ');
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'moral-settings-save');
  await app.handle('y');
  const save = requests.find(item => item.url.pathname === '/moral/set/save/');
  assert.deepEqual(JSON.parse(save.options.body), { day_set: '{date}', week_set: '{week}', moon_set: '{month}', tea_list: [5, 6] });
});

test('template and settings editors render within terminal bounds', async () => {
  const { app } = moralTemplateApp();
  await app.handle('e');
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  await app.handle('a');
  for (const [width, height] of [[64, 20], [80, 24], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.ok(lines.every(line => textWidth(line) <= width), `${width}x${height} template edit`);
  }
  await app.handle('', { name: 'escape' });
  await app.handle('', { name: 'escape' });
  app.browsePage = 'moral-settings';
  await app.handle('e');
  for (const [width, height] of [[64, 20], [80, 24], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.ok(lines.every(line => textWidth(line) <= width), `${width}x${height} settings edit`);
  }
});

function moralEvaluateApp() {
  const requests = [];
  const client = new ApiClient({ uid: '71', sessionid: 'moral-session', fetchImpl: async (url, options) => {
    requests.push({ url, options });
    let data;
    switch (url.pathname) {
      case '/moral/evaluate/list/': data = { evaluate_list: [{ eid: 6, e_name: '周考评', date: '2026-11-28' }] }; break;
      case '/moral/evaluate/edit/': data = {
        tmp_status: 1, eid: url.searchParams.get('eid') === '6' ? 6 : 0, e_name: '周考评', date: '2026-11-28', tmp_name: '纪律模板', tmp_id: 12, pw_num: 0,
        target_list: [{ target_id: 100, target_name: '课堂', is_node: 0, children: [{ target_id: 101, target_name: '发言', is_node: 1, children: [] }, { target_id: 102, target_name: '纪律', is_node: 1, children: [] }] }],
        grade_cls_list: [{ name: '七年级', children: [{ cls_id: 20, name: '一班' }, { cls_id: 21, name: '二班' }] }],
        e_detail_list: [{ cls_id: 20, target_id: 101, score: 2, desc: '' }],
      }; break;
      case '/moral/evaluate/detail/': data = { e_name: '周考评', type: 1, date: '2026-11-28', tmp_name: '纪律模板', pw_num: 0, cls_list: [{ cls_id: 20, cls_name: '一班', sum_score: 2, rank: 1, target_list: [{ target_id: 101, score: 2 }, { target_id: 102, score: 0 }] }], target_list: [{ target_id: 101, target_name: '发言', target_score: 5 }, { target_id: 102, target_name: '纪律', target_score: 5 }] }; break;
      case '/moral/evaluate/cls_detail/': data = {
        date: '2026-11-28', type: 1, sum_score: 2,
        target_list: [{ target_id: 100, target_name: '课堂', target_score: 0, is_node: 0, children: [{ target_id: 101, target_name: '发言', target_score: 5, is_node: 1, score: 2, target_desc: '积极', children: [] }] }],
      }; break;
      case '/moral/evaluate/export_table/': data = {
        e_name: '周考评', desc: '本周汇总',
        target_list: [{ target_id: 101, target_name: '发言' }, { target_id: 102, target_name: '纪律' }],
        cls_list: [{ cls_id: 20, cls_name: '一班', grade_name: '七年级', target_prop101: 2, target_prop102: 1 }, { cls_id: 21, cls_name: '二班', grade_name: '七年级', target_prop101: 0, target_prop102: 3 }],
      }; break;
      case '/moral/evaluate/save/': data = {}; break;
      case '/tea/test/teaching/tea/info/': data = { id: 71, tea_id: 71 }; break;
      default: throw new Error(`unknown request ${url.pathname}`);
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  client.schoolId = 10;
  const app = new App({ client, classes: new Map(), subjects: [] });
  app.live = true;
  app.features = new FeatureStore(client);
  app.page = 'browse';
  app.browsePage = 'moral';
  app.onChange = () => {};
  return { app, requests };
}

test('moral evaluate editor loads template grid and posts only filled cells after confirmation', async () => {
  const { app, requests } = moralEvaluateApp();
  await app.features.loadMoralEvaluations({ teaId: 71 });
  await app.handle('e');
  assert.ok(app.moralEvaluateEdit, 'editor should open');
  assert.equal(app.moralEvaluateEdit.leaves.length, 2);
  assert.equal(app.moralEvaluateEdit.classes.length, 2);
  assert.equal(app.moralEvaluateEdit.cells[0][0].score, '2');
  await app.handle('', { name: 'down' });
  await app.handle('1');
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'moral-evaluate-save');
  assert.equal(app.confirmAction.entry.details.length, 2);
  await app.handle('y');
  const save = requests.find(item => item.url.pathname === '/moral/evaluate/save/');
  const body = JSON.parse(save.options.body);
  assert.equal(body.eid, 6);
  assert.equal(body.e_name, '周考评');
  assert.deepEqual(body.e_detail_list, [
    { cls_id: 20, target_id: 101, score: 2, desc: '' },
    { cls_id: 21, target_id: 101, score: 1, desc: '' },
  ]);
  assert.equal(body.date, undefined);
  assert.equal(body.tmp_id, undefined);
});

test('new moral evaluate is blocked when template is not enabled', async () => {
  const { app, requests } = moralEvaluateApp();
  const original = app.features.client.request.bind(app.features.client);
  app.features.client.request = async (path, options) => {
    if (path === '/moral/evaluate/edit/') return { tmp_status: 0, eid: 0, target_list: [], grade_cls_list: [], e_detail_list: [] , tmp_name: '未启用模板' };
    return original(path, options);
  };
  await app.features.loadMoralEvaluations({ teaId: 71 });
  await app.handle('n');
  assert.equal(app.moralEvaluateEdit, null);
  assert.match(app.message, /启用模板/);
  assert.equal(requests.filter(item => item.url.pathname === '/moral/evaluate/save/').length, 0);
});

test('cleared evaluate cell posts zero and untouched cells stay out of the body', async () => {
  const { app, requests } = moralEvaluateApp();
  await app.features.loadMoralEvaluations({ teaId: 71 });
  await app.handle('e');
  // 一班/发言 原值 2，退格清空后应提交 0；二班/发言 未触碰且为空，不应提交。
  await app.handle('', { name: 'backspace' });
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'moral-evaluate-save');
  await app.handle('y');
  const save = requests.find(item => item.url.pathname === '/moral/evaluate/save/');
  const body = JSON.parse(save.options.body);
  assert.deepEqual(body.e_detail_list, [{ cls_id: 20, target_id: 101, score: 0, desc: '' }]);
});

test('moral evaluate list cycles type filter and pages with server totals', async () => {
  const { app, requests } = moralEvaluateApp();
  const listCalls = () => requests.filter(item => item.url.pathname === '/moral/evaluate/list/');
  await app.handle('5');
  assert.equal(app.browsePage, 'moral');
  assert.equal(listCalls().length, 1);
  assert.equal(listCalls()[0].url.searchParams.get('type'), '0');
  assert.equal(app.features.moralMeta.numPages, 1);
  await app.handle('T');
  assert.equal(app.moralType, 1);
  assert.equal(listCalls()[1].url.searchParams.get('type'), '1');
  assert.equal(app.browseIndex, 0);
  await app.handle('T');
  await app.handle('T');
  await app.handle('T');
  assert.equal(app.moralType, 0, 'cycles back to all');
});

test('moral evaluate detail drills into class tree with cls_detail and Esc steps back', async () => {
  const { app, requests } = moralEvaluateApp();
  await app.features.loadMoralEvaluations({ teaId: 71 });
  await app.handle('v');
  assert.ok(app.moralEvaluateDetail);
  await app.handle('', { name: 'return' });
  const call = requests.find(item => item.url.pathname === '/moral/evaluate/cls_detail/');
  assert.ok(call, 'cls_detail should be requested');
  assert.equal(call.url.searchParams.get('eid'), '6');
  assert.equal(call.url.searchParams.get('cls_id'), '20');
  assert.ok(app.moralEvaluateClassDetail);
  assert.equal(app.moralEvaluateClassDetail.clsName, '一班');
  assert.equal(app.moralEvaluateClassDetail.info.targets.length, 1);
  for (const [width, height] of [[64, 20], [80, 24], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.ok(lines.every(line => textWidth(line) <= width), `${width}x${height} class detail`);
  }
  await app.handle('', { name: 'escape' });
  assert.equal(app.moralEvaluateClassDetail, null);
  assert.ok(app.moralEvaluateDetail, 'Esc returns to detail, not list');
  await app.handle('', { name: 'escape' });
  assert.equal(app.moralEvaluateDetail, null);
});

test('moral evaluate export previews JSON table from export_table', async () => {
  const { app, requests } = moralEvaluateApp();
  await app.features.loadMoralEvaluations({ teaId: 71 });
  await app.handle('v');
  await app.handle('x');
  const call = requests.find(item => item.url.pathname === '/moral/evaluate/export_table/');
  assert.ok(call, 'export_table should be requested');
  assert.equal(call.url.searchParams.get('eid'), '6');
  assert.ok(app.moralEvaluateExport);
  assert.equal(app.moralEvaluateExport.info.targets.length, 2);
  assert.equal(app.moralEvaluateExport.info.classes.length, 2);
  for (const [width, height] of [[64, 20], [80, 24], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.ok(lines.every(line => textWidth(line) <= width), `${width}x${height} export preview`);
  }
  const frame = app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(frame, /本周汇总/);
  assert.match(frame, /一班/);
  await app.handle('j');
  assert.equal(app.moralEvaluateExport.index, 1);
  await app.handle('', { name: 'escape' });
  assert.equal(app.moralEvaluateExport, null);
  assert.ok(app.moralEvaluateDetail, 'Esc returns to evaluate detail');
});

test('moral evaluate detail renders class scores within terminal bounds', async () => {
  const { app } = moralEvaluateApp();
  await app.features.loadMoralEvaluations({ teaId: 71 });
  await app.handle('v');
  assert.ok(app.moralEvaluateDetail);
  for (const [width, height] of [[64, 20], [80, 24], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.ok(lines.every(line => textWidth(line) <= width), `${width}x${height} evaluate detail`);
  }
  await app.handle('', { name: 'escape' });
  assert.equal(app.moralEvaluateDetail, null);
  await app.handle('n');
  for (const [width, height] of [[64, 20], [80, 24], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.ok(lines.every(line => textWidth(line) <= width), `${width}x${height} evaluate edit`);
  }
  await app.handle('', { name: 'escape' });
  assert.equal(app.moralEvaluateEdit, null);
});
