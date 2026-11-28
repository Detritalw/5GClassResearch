'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient } = require('../api');
const { FeatureStore } = require('../features');
const { App } = require('../tui');
const { textWidth } = require('../ui');

function rosterApp() {
  const requests = [];
  const client = new ApiClient({ uid: '71', sessionid: 'roster-session', fetchImpl: async (url, options) => {
    requests.push({ url, options });
    const body = options.body ? JSON.parse(options.body) : null;
    let data;
    switch (url.pathname) {
      case '/tea/test/common/school/grade/list/': data = { grade_list: [{ id: 7, name: '七年级', stage_id: 2 }] }; break;
      case '/tea/test/common/school/subject/list/': data = { subject_list: [{ stage_id: 2, subject_list: [{ id: 3, name: '数学' }, { id: 4, name: '语文' }] }] }; break;
      case '/tea/test/common/class/list/': data = { class_list: [{ id: 20, name: '一班', grade_name: '七年级', stu_num: 2, subject_list: [{ id: 3, name: '数学' }] }] }; break;
      case '/tea/test/common/class/create/': data = { id: 88 }; break;
      case '/tea/test/common/stu/list/': data = { stu_list: [{ stu_id: 7, stu_name: '林同学' }, { stu_id: 8, stu_name: '周同学' }] }; break;
      case '/tea/test/common/get_class_subject/': data = [{ subject_id: 3, subject_name: '数学' }, { subject_id: 4, subject_name: '语文' }]; break;
      case '/tea/test/common/group/list/': data = { group_list: [{ id: 1, name: '第一组', stu_list: [{ id: 7, name: '林同学', role: 2 }, { id: 8, name: '周同学', role: 1 }] }] }; break;
      case '/tea/test/common/group/create/': data = { id: 2 }; break;
      case '/tea/test/common/class/remove/': data = {}; break;
      case '/tea/test/common/label/get_label_list/': data = { label_list: [{ id: 9, name: '积极', stu_list: [{ stu_id: 7 }] }] }; break;
      case '/tea/test/common/label/save_label/': data = {}; break;
      default: throw new Error(`unknown request ${url.pathname} ${JSON.stringify(body)}`);
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  client.schoolId = 10;
  const store = { client, classes: new Map(), subjects: ['数学'] };
  const app = new App(store);
  app.live = true;
  app.features = new FeatureStore(client);
  app.page = 'browse';
  app.onChange = () => {};
  return { app, requests };
}

test('roster tool creates a virtual class with captured grade/name/subject body', async () => {
  const { app, requests } = rosterApp();
  await app.openRosterTools();
  assert.equal(app.rosterTool.mode, 'classes');
  await app.handle('c');
  assert.equal(app.rosterTool.form, 'create-class');
  for (const char of '新班') await app.handle(char);
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  await app.handle(' ');
  assert.deepEqual([...app.rosterTool.subjectIds], [3]);
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'roster-class-create');
  assert.equal(requests.some(item => item.url.pathname === '/tea/test/common/class/create/'), false);
  await app.handle('y');
  const create = requests.find(item => item.url.pathname === '/tea/test/common/class/create/');
  assert.deepEqual(JSON.parse(create.options.body), { grade_id: 7, name: '新班', subject_ids: [3] });
  assert.equal(app.rosterTool.form, null);
  assert.match(app.message, /ID 88/);
});

test('roster views students, groups and labels and saves group members with roles', async () => {
  const { app, requests } = rosterApp();
  await app.openRosterTools();
  await app.handle('', { name: 'return' });
  assert.equal(app.rosterTool.mode, 'students');
  assert.equal(app.rosterTool.students.length, 2);
  await app.handle('g');
  assert.equal(app.rosterTool.mode, 'groups');
  assert.equal(app.rosterTool.groups[0].name, '第一组');
  await app.handle('e');
  assert.equal(app.rosterTool.mode, 'group-edit');
  assert.equal(app.rosterTool.group.students.length, 2);
  await app.handle('', { name: 'return' }); // 名称 -> 成员
  await app.handle('', { name: 'return' }); // 保存
  assert.equal(app.confirmAction?.type, 'roster-group-save');
  await app.handle('y');
  const save = requests.find(item => item.url.pathname === '/tea/test/common/group/create/');
  assert.deepEqual(JSON.parse(save.options.body), { class_id: 20, group_id: 1, name: '第一组', stu_list: [{ id: 7, role: 2 }, { id: 8, role: 1 }] });
  assert.equal(app.rosterTool.mode, 'groups');
});

test('roster label list loads by class subject and editing posts the full id list', async () => {
  const { app, requests } = rosterApp();
  await app.openRosterTools();
  await app.handle('', { name: 'return' });
  await app.handle('l');
  assert.equal(app.rosterTool.mode, 'labels');
  const list = requests.find(item => item.url.pathname === '/tea/test/common/label/get_label_list/');
  assert.equal(list.url.searchParams.get('cls_id'), '20');
  assert.equal(list.url.searchParams.get('subject_id'), '3');
  await app.handle('e');
  assert.equal(app.rosterTool.form, 'label-edit');
  assert.deepEqual([...app.rosterTool.label.studentIds], [7]);
  await app.handle('', { name: 'return' }); // 名称 -> 学生
  await app.handle('', { name: 'return' }); // 保存
  assert.equal(app.confirmAction?.type, 'roster-label-save');
  await app.handle('y');
  const save = requests.find(item => item.url.pathname === '/tea/test/common/label/save_label/');
  assert.deepEqual(JSON.parse(save.options.body), { label_id: 9, type: 1, name: '积极', class_id: 20, subject_id: 3, stu_id_list: [7] });
});

test('roster tool renders within terminal bounds in each mode', async () => {
  const { app } = rosterApp();
  await app.openRosterTools();
  await app.handle('c');
  for (const [width, height] of [[80, 24], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.ok(lines.every(line => textWidth(line) <= width), `${width}x${height} roster create`);
  }
  await app.handle('', { name: 'escape' });
  await app.handle('', { name: 'escape' });
  await app.handle('G');
  await app.handle('', { name: 'return' });
  await app.handle('g');
  await app.handle('e');
  for (const [width, height] of [[80, 24], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.ok(lines.every(line => textWidth(line) <= width), `${width}x${height} group edit`);
  }
});

test('roster group and label validation rejects incomplete writes before network', async () => {
  const { app, requests } = rosterApp();
  await app.openRosterTools();
  await app.handle('', { name: 'return' });
  await app.handle('g');
  await app.handle('n');
  assert.equal(app.rosterTool.mode, 'group-edit');
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'roster-group-save');
  await app.handle('y');
  assert.match(app.message, /小组需要/);
  assert.equal(requests.some(item => item.url.pathname === '/tea/test/common/group/create/'), false);
});
