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
