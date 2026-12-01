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
      case '/tea/test/common/class/list/': data = { class_list: [{ id: 20, name: '一班', class_type: 2, grade_name: '七年级', stu_num: 2, subject_list: [{ id: 3, name: '数学' }] }] }; break;
      case '/tea/test/common/class/create/': data = { id: 88 }; break;
      case '/tea/test/common/stu/list/': data = { stu_list: [{ stu_id: 7, stu_name: '林同学', username: '13800000001' }, { stu_id: 8, stu_name: '周同学', username: '13800000002' }] }; break;
      case '/tea/test/common/get_class_subject/': data = [{ subject_id: 3, subject_name: '数学' }, { subject_id: 4, subject_name: '语文' }]; break;
      case '/tea/test/common/group/list/': data = { group_list: [{ id: 1, name: '第一组', stu_list: [{ id: 7, name: '林同学', role: 2 }, { id: 8, name: '周同学', role: 1 }] }] }; break;
      case '/tea/test/common/group/create/': data = { id: 2 }; break;
      case '/tea/test/common/class/remove/': data = {}; break;
      case '/tea/test/common/school/class/list/': data = { class_list: url.searchParams.get('grade_id') === '7' ? [{ id: 21, name: '二班' }] : [] }; break;
      case '/tea/test/common/stu/dlg/': data = requests.filter(item => item.url.pathname === '/tea/test/common/stu/dlg/').length === 1 && body?.stu_list?.[0]?.username ? { status: 2, cls_name: '二班' } : { status: 1 }; break;
      case '/tea/test/common/stu/remove/': data = {}; break;
      case '/base/account/reset_psw/': data = { status: 1 }; break;
      case '/tea/test/common/label/get_label_list/': data = { label_list: [{ id: 9, name: '积极', stu_list: [{ stu_id: 7 }] }] }; break;
      case '/tea/test/common/label/save_label/': data = {}; break;
      case '/tea/test/common/label/get_stu_label_list/': data = { subject_list: [{ subject_name: '数学', label_list: [{ id: 9, name: '积极', status: 1 }, { id: 10, name: '进步', status: 0 }] }, { subject_name: '语文', label_list: [{ id: 11, name: '朗读', status: 0 }] }] }; break;
      case '/tea/test/common/label/save_stu_label/': data = {}; break;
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
  return { app, requests, client };
}

test('roster tool creates a virtual class with captured grade/name/subject body', async () => {
  const { app, requests, client } = rosterApp();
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

test('add student requires confirmation, then force-transfer after status 2', async () => {
  const { app, requests } = rosterApp();
  await app.openRosterTools();
  await app.handle('', { name: 'return' });
  await app.handle('a');
  assert.equal(app.rosterTool.form, 'add-student');
  for (const char of '新同学') await app.handle(char);
  await app.handle('', { name: 'tab' });
  for (const char of '13800000009') await app.handle(char);
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'roster-student-add');
  assert.match(app.message, /新同学.*13800000009.*一班/);
  assert.equal(requests.some(item => item.url.pathname === '/tea/test/common/stu/dlg/'), false);
  await app.handle('y');
  const first = requests.filter(item => item.url.pathname === '/tea/test/common/stu/dlg/')[0];
  assert.deepEqual(JSON.parse(first.options.body), { class_id: 20, stu_list: [{ id: 0, name: '新同学', username: '13800000009' }] });
  assert.match(app.message, /二班/);
  assert.match(app.message, /新同学.*13800000009.*一班.*强制转班/);
  assert.equal(app.confirmAction?.type, 'roster-student-add');
  assert.equal(app.confirmAction.force, true);
  await app.handle('y');
  const all = requests.filter(item => item.url.pathname === '/tea/test/common/stu/dlg/');
  assert.equal(all.length, 2);
  assert.deepEqual(JSON.parse(all[1].options.body), { class_id: 20, stu_list: [{ id: 0, name: '新同学', username: '13800000009' }], is_force: 1 });
  assert.equal(app.rosterTool.form, null);
});

test('add student validation blocks short names and short accounts before network', async () => {
  const { app, requests } = rosterApp();
  await app.openRosterTools();
  await app.handle('', { name: 'return' });
  await app.handle('a');
  for (const char of '王') await app.handle(char);
  await app.handle('', { name: 'return' });
  assert.match(app.message, /2～5/);
  for (const char of '同学') await app.handle(char);
  await app.handle('', { name: 'return' });
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'roster-student-add');
  await app.handle('y');
  assert.match(app.message, /11/);
  assert.equal(requests.some(item => item.url.pathname === '/tea/test/common/stu/dlg/'), false);
});

test('remove students posts selected ids only after confirmation', async () => {
  const { app, requests } = rosterApp();
  await app.openRosterTools();
  await app.handle('', { name: 'return' });
  await app.handle(' ');
  await app.handle('', { name: 'down' });
  await app.handle(' ');
  await app.handle('d');
  assert.equal(app.confirmAction?.type, 'roster-students-remove');
  assert.equal(requests.some(item => item.url.pathname === '/tea/test/common/stu/remove/'), false);
  await app.handle('y');
  const remove = requests.find(item => item.url.pathname === '/tea/test/common/stu/remove/');
  assert.deepEqual(JSON.parse(remove.options.body), { class_id: 20, stu_ids: [7, 8] });
  assert.equal(app.rosterTool.selected.size, 0);
});

test('import students from another class picks a source class and posts only ids', async () => {
  const { app, requests } = rosterApp();
  await app.openRosterTools();
  await app.handle('', { name: 'return' });
  await app.handle('i');
  assert.equal(app.rosterTool.importPicker.field, 'grade');
  await app.handle('', { name: 'return' });
  assert.equal(app.rosterTool.importPicker.field, 'class');
  const classes = requests.find(item => item.url.pathname === '/tea/test/common/school/class/list/');
  assert.equal(classes.url.searchParams.get('grade_id'), '7');
  assert.equal(classes.url.searchParams.get('class_type'), '1');
  await app.handle('', { name: 'return' });
  assert.equal(app.rosterTool.importPicker.field, 'students');
  const list = requests.filter(item => item.url.pathname === '/tea/test/common/stu/list/').pop();
  assert.equal(list.url.searchParams.get('class_id'), '21');
  await app.handle(' ');
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'roster-students-import');
  await app.handle('y');
  const add = requests.find(item => item.url.pathname === '/tea/test/common/stu/dlg/');
  assert.deepEqual(JSON.parse(add.options.body), { class_id: 20, stu_list: [{ id: 7 }] });
  assert.equal(app.rosterTool.importPicker, null);
});

test('reset student password posts captured public contract after confirmation', async () => {
  const { app, requests } = rosterApp();
  await app.openRosterTools();
  await app.handle('', { name: 'return' });
  await app.handle('p');
  assert.equal(app.confirmAction?.type, 'roster-student-reset');
  await app.handle('y');
  const reset = requests.find(item => item.url.pathname === '/base/account/reset_psw/');
  assert.deepEqual(JSON.parse(reset.options.body), { username: '13800000001', password: '123456', code: 'jiaohuketang' });
  assert.match(app.message, /密码已重置/);
});

test('student add/import/remove views render within terminal bounds', async () => {
  const { app } = rosterApp();
  await app.openRosterTools();
  await app.handle('', { name: 'return' });
  await app.handle('a');
  for (const [width, height] of [[80, 24], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.ok(lines.every(line => textWidth(line) <= width), `${width}x${height} add student`);
  }
  await app.handle('', { name: 'escape' });
  await app.handle('', { name: 'escape' });
  await app.handle('G');
  await app.handle('', { name: 'return' });
  await app.handle('i');
  for (const [width, height] of [[80, 24], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.ok(lines.every(line => textWidth(line) <= width), `${width}x${height} import picker`);
  }
});

test('personal labels load all subjects and save the full selected id list after confirmation', async () => {
  const { app, requests } = rosterApp();
  await app.openRosterTools();
  await app.handle('', { name: 'return' });
  await app.handle('t');
  assert.equal(app.rosterTool.form, 'student-label');
  const list = requests.find(item => item.url.pathname === '/tea/test/common/label/get_stu_label_list/');
  assert.equal(list.url.searchParams.get('cls_id'), '20');
  assert.equal(list.url.searchParams.get('stu_id'), '7');
  assert.equal(app.rosterTool.studentLabel.labels.length, 3);
  assert.deepEqual(app.rosterTool.studentLabel.labels.filter(label => label.selected).map(label => label.id), [9]);
  await app.handle('', { name: 'down' });
  await app.handle(' ');
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'roster-student-labels');
  assert.deepEqual(app.confirmAction.labelIds, [9, 10]);
  assert.match(app.message, /新增 1、移除 0/);
  await app.handle('y');
  const save = requests.find(item => item.url.pathname === '/tea/test/common/label/save_stu_label/');
  assert.deepEqual(JSON.parse(save.options.body), { stu_id: 7, cls_id: 20, label_id_list: [9, 10] });
  assert.equal(app.rosterTool.studentLabel, null);
});

test('unknown personal-label save locks subsequent label edits', async () => {
  const { app, requests, client } = rosterApp();
  await app.openRosterTools();
  await app.handle('', { name: 'return' });
  client.fetch = async (url, options) => {
    requests.push({ url, options });
    if (url.pathname === '/tea/test/common/label/save_stu_label/') throw new Error('connection interrupted');
    return { ok: true, json: async () => ({ response: 'ok', data: { subject_list: [{ subject_name: '数学', label_list: [{ id: 9, name: '积极', status: 1 }] }] } }) };
  };
  await app.handle('t');
  await app.handle('', { name: 'return' });
  await app.handle('y');
  assert.equal(app.features.rosterLabelWriteUncertain, true);
  const writes = requests.filter(item => item.url.pathname === '/tea/test/common/label/save_stu_label/').length;
  await app.handle('', { name: 'escape' });
  await app.handle('t');
  assert.equal(requests.filter(item => item.url.pathname === '/tea/test/common/label/save_stu_label/').length, writes);
  assert.match(app.message, /结果未知/);
});

test('unknown roster write prevents replay across roster operations', async () => {
  const { app, requests, client } = rosterApp();
  let calls = 0;
  client.fetch = async () => { calls++; throw new Error('connection interrupted'); };
  await assert.rejects(app.features.createVirtualClass({ gradeId: 7, name: '新班', subjectIds: [3] }), /结果未知/);
  assert.equal(calls, 1);
  await assert.rejects(app.features.addStudent({ classId: 20, name: '林同学', username: '13800000001' }), /结果未知/);
  assert.equal(calls, 1);
  assert.equal(requests.filter(item => item.options.body).length, 0);
});

test('personal label view stays within terminal bounds', async () => {
  const { app } = rosterApp();
  await app.openRosterTools();
  await app.handle('', { name: 'return' });
  await app.handle('t');
  for (const [width, height] of [[64, 20], [80, 24], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.ok(lines.every(line => textWidth(line) <= width), `${width}x${height} personal labels`);
  }
  await app.handle('', { name: 'escape' });
  assert.equal(app.rosterTool.form, null);
  assert.equal(app.rosterTool.mode, 'students');
});

test('virtual class deletion requires class_type 2 and posts only class_id', async () => {
  const { app, requests } = rosterApp();
  await app.openRosterTools();
  await app.handle('d');
  assert.equal(app.confirmAction?.type, 'roster-class-delete');
  assert.equal(requests.some(item => item.url.pathname === '/tea/test/common/class/remove/'), false);
  await app.handle('y');
  const remove = requests.find(item => item.url.pathname === '/tea/test/common/class/remove/');
  assert.deepEqual(JSON.parse(remove.options.body), { class_id: 20 });
  assert.doesNotMatch(remove.options.body, /group_id/);
});

test('non-virtual classes cannot be deleted from the roster tool', async () => {
  const { app, requests } = rosterApp();
  await app.openRosterTools();
  app.rosterTool.classes = [{ id: 30, name: '实体班', class_type: 1 }];
  await app.handle('d');
  assert.equal(app.confirmAction, null);
  assert.match(app.message, /虚拟班级/);
  assert.equal(requests.some(item => item.url.pathname === '/tea/test/common/class/remove/'), false);
});
