'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient, RealStore } = require('../api');
const { App } = require('../tui');
const { FeatureStore } = require('../features');

// 讲义写功能回归：断言请求路径与字段契约（resource_list 只保留五字段、
// send_type 对应 group_list/stu_list、删除 object_type=3）。
function fixture() {
  const requests = [];
  const detail = {
    id: 55, name: '第一课讲义', catalog_id: 7, cls_ids: [20],
    resource_list: [{ id: 1, resource_id: 900, resource_type: 0, name: '导入分组', level: 0 }, { id: 2, resource_id: 901, resource_type: 1, name: '视频', level: 1 }],
  };
  const client = new ApiClient({ uid: '71', sessionid: 'test-session', fetchImpl: async (url, options) => {
    requests.push({ url, options });
    let data;
    switch (url.pathname) {
      case '/tea/test/teaching/tea/info/': data = { id: 10, tea_name: '测试教师' }; break;
      case '/tea/test/common/class/list/': data = { class_list: [{ id: 20, grade_name: '七年级', name: '一班', subject_list: [{ id: 3, name: '数学' }] }] }; break;
      case '/tea/test/common/stu/list/': data = { stu_list: [{ stu_id: 100, stu_name: '测试学生', username: 'test' }] }; break;
      case '/tea/study/new/class/list/v2/': data = { class_list: [{ class_id: 20, class_name: '一班', grade_name: '七年级', stage_id: 2 }] }; break;
      case '/tea/test/teaching/handouts/info/list/': data = { object_list: [{ tea_handouts_id: 55, name: '第一课讲义' }] }; break;
      case '/tea/test/common/handouts/info/': data = detail; break;
      case '/tea/test/teaching/user/current/catalog/': data = { catalog_id: 7, catalog_name: '第一章', book_id: 3 }; break;
      case '/tea/test/teaching/make/handouts/info/': data = { id: 88 }; break;
      case '/tea/test/common/delete/resource/': data = {}; break;
      case '/tea/test/common/send/teaching/handouts/back/': data = {}; break;
      case '/tea/test/common/send/teaching/handouts/info/': data = {}; break;
      default: throw new Error(`unknown request ${url.pathname}`);
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  return { requests, client, detail, store: new RealStore(client) };
}

const setup = () => fixture();

test('saveHandout builds the documented create/update body contract', async () => {
  const { requests, client } = setup();
  const store = new FeatureStore(client);
  await store.saveHandout({
    id: 0, catalogId: 7, name: '新讲义', clsIds: [20], startTime: '2026-11-28 08:00',
    resources: [{ id: 0, resource_id: 900, resource_type: 0, name: '导入分组', level: 0 }, { id: 2, resource_id: 901, resource_type: 1, name: '视频', level: 1 }],
  });
  const call = requests.find(r => r.url.pathname === '/tea/test/teaching/make/handouts/info/');
  assert.ok(call, 'make/handouts/info request missing');
  assert.equal(call.options.method, 'POST');
  const body = JSON.parse(call.options.body);
  assert.deepEqual(body, {
    id: 0, old_catalog_id: 7, catalog_id: 7, name: '新讲义', share_type: 0, cls_ids: [20], start_time: '2026-11-28 08:00',
    resource_list: [
      { id: 0, resource_id: 900, resource_type: 0, name: '导入分组', level: 0 },
      { id: 2, resource_id: 901, resource_type: 1, name: '', level: 1 },
    ],
  });
  await assert.rejects(store.saveHandout({ catalogId: 0, name: 'x', clsIds: [20] }), /缺少教材目录/);
  await assert.rejects(store.saveHandout({ catalogId: 7, name: '', clsIds: [20] }), /讲义名称/);
  await assert.rejects(store.saveHandout({ catalogId: 7, name: 'x'.repeat(41), clsIds: [20] }), /1-40/);
  await assert.rejects(store.saveHandout({ catalogId: 7, name: 'x', clsIds: [] }), /适用班级/);
});

test('delete recall and send handout requests follow the captured contract', async () => {
  const { requests, client } = setup();
  const store = new FeatureStore(client);
  await store.deleteHandout(55);
  const del = requests.find(r => r.url.pathname === '/tea/test/common/delete/resource/');
  assert.equal(del.url.searchParams.get('object_id'), '55');
  assert.equal(del.url.searchParams.get('object_type'), '3');
  assert.equal(del.url.searchParams.get('cls_id'), '0');
  assert.equal(del.options.method, 'POST');
  await store.recallHandout(55);
  const back = requests.find(r => r.url.pathname === '/tea/test/common/send/teaching/handouts/back/');
  assert.deepEqual(JSON.parse(back.options.body), { tea_handouts_id: 55 });
  await store.sendHandout({ teaHandoutsId: 55, sendType: 1, classList: [{ id: 20, name: '一班' }] });
  const send = requests.find(r => r.url.pathname === '/tea/test/common/send/teaching/handouts/info/');
  assert.deepEqual(JSON.parse(send.options.body), {
    tea_handouts_id: 55, send_type: 1,
    class_list: [{ id: 20, name: '一班', group_list: [], stu_list: [] }],
  });
  await store.sendHandout({ teaHandoutsId: 55, sendType: 2, classList: [{ id: 20, name: '一班', group_list: [{ id: 4, name: '一组', type: 1 }] }] });
  const body2 = JSON.parse(requests.filter(r => r.url.pathname === '/tea/test/common/send/teaching/handouts/info/')[1].options.body);
  assert.deepEqual(body2.class_list[0].group_list, [{ id: 4, name: '一组', type: 1 }]);
  assert.deepEqual(body2.class_list[0].stu_list, []);
  await store.sendHandout({ teaHandoutsId: 55, sendType: 3, classList: [{ id: 20, name: '一班', stu_list: [{ id: 100, name: '测试学生' }] }] });
  const body3 = JSON.parse(requests.filter(r => r.url.pathname === '/tea/test/common/send/teaching/handouts/info/')[2].options.body);
  assert.deepEqual(body3.class_list[0].stu_list, [{ id: 100, name: '测试学生' }]);
  assert.deepEqual(body3.class_list[0].group_list, []);
  await assert.rejects(store.sendHandout({ teaHandoutsId: 55, sendType: 9, classList: [{ id: 20 }] }), /发送类型/);
  await assert.rejects(store.sendHandout({ teaHandoutsId: 55, sendType: 1, classList: [] }), /发送目标/);
});

test('handout edit flow creates a handout through the confirm dialog', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.page = 'browse';
  await app.loadBrowsePage();
  app.handle('n');
  assert.ok(app.handoutEdit, 'edit form should open on n');
  assert.match(app.render(), /新建讲义/);
  // 名称字段直接输入
  app.handleHandoutEdit('期中复习', {});
  assert.equal(app.handoutEdit.name, '期中复习');
  // 切到目录并拉取当前目录
  app.handleHandoutEdit('', { name: 'tab' });
  assert.equal(app.handoutEdit.field, 'catalog');
  await app.handleHandoutEdit('f', {});
  assert.equal(app.handoutEdit.catalogId, 7);
  assert.equal(app.handoutEdit.catalogName, '第一章');
  // 切到班级并勾选一班
  app.handleHandoutEdit('', { name: 'tab' });
  assert.equal(app.handoutEdit.field, 'classes');
  app.handleHandoutEdit(' ', {});
  assert.deepEqual(app.handoutEdit.clsIds, [20]);
  // 切到保存字段并提交确认，再按 y 执行
  app.handleHandoutEdit('', { name: 'tab' });
  app.handleHandoutEdit('', { name: 'return' }); // classes -> time
  app.handleHandoutEdit('', { name: 'return' }); // time -> save
  assert.equal(app.handoutEdit.field, 'save');
  app.handleHandoutEdit('', { name: 'return' });
  assert.ok(app.confirmAction, 'confirm dialog should be pending');
  assert.equal(app.confirmAction.type, 'handout-save');
  await app.handle('y');
  const call = f.requests.find(r => r.url.pathname === '/tea/test/teaching/make/handouts/info/');
  assert.ok(call, 'save request should be sent after confirmation');
  const body = JSON.parse(call.options.body);
  assert.equal(body.name, '期中复习');
  assert.equal(body.catalog_id, 7);
  assert.deepEqual(body.cls_ids, [20]);
  assert.equal(app.handoutEdit, null);
});

test('handout detail view opens from list and closes with escape', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.page = 'browse';
  await app.loadBrowsePage();
  await app.handle('', { name: 'return' });
  assert.ok(app.handoutDetail, 'detail should load on Enter');
  assert.equal(app.handoutDetail.id, 55);
  assert.match(app.render(), /讲义详情/);
  assert.match(app.render(), /第一课讲义/);
  await app.handle('', { name: 'escape' });
  assert.equal(app.handoutDetail, null);
  assert.equal(app.render().includes('讲义详情'), false);
});

test('handout edit flow prefills from detail for existing handouts', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.page = 'browse';
  await app.loadBrowsePage();
  await app.handle('e');
  assert.ok(app.handoutEdit, 'edit should open on e');
  assert.equal(app.handoutEdit.isNew, false);
  assert.equal(app.handoutEdit.id, 55);
  assert.equal(app.handoutEdit.name, '第一课讲义');
  assert.deepEqual(app.handoutEdit.clsIds, [20]);
  assert.equal(app.handoutEdit.resources.length, 2);
  assert.equal(app.render().includes('编辑讲义'), true);
  // Esc 退出编辑
  app.handleHandoutEdit('', { name: 'escape' });
  assert.equal(app.handoutEdit, null);
});

test('handout delete recall and send run through confirmation', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.page = 'browse';
  await app.loadBrowsePage();
  app.handle('d');
  assert.equal(app.confirmAction?.type, 'handout-delete');
  await app.handle('y');
  assert.ok(f.requests.some(r => r.url.pathname === '/tea/test/common/delete/resource/'), 'delete should be sent');

  app.handle('u');
  assert.equal(app.confirmAction?.type, 'handout-recall');
  await app.handle('y');
  assert.ok(f.requests.some(r => r.url.pathname === '/tea/test/common/send/teaching/handouts/back/'), 'recall should be sent');

  app.handle('s');
  assert.equal(app.confirmAction?.type, 'handout-send');
  await app.handle('y');
  const send = f.requests.find(r => r.url.pathname === '/tea/test/common/send/teaching/handouts/info/');
  assert.ok(send, 'send should be sent');
  const body = JSON.parse(send.options.body);
  assert.equal(body.send_type, 1);
  assert.deepEqual(body.class_list, [{ id: 20, name: '七年级一班 (#20)', group_list: [], stu_list: [] }]);
});

test('browse confirm dialog is clickable in handout edit view', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.page = 'browse';
  await app.loadBrowsePage();
  app.handle('n');
  app.handleHandoutEdit('点击保存', {});
  app.handleHandoutEdit('', { name: 'tab' });
  await app.handleHandoutEdit('f', {});
  app.handleHandoutEdit('', { name: 'tab' });
  app.handleHandoutEdit(' ', {});
  app.handleHandoutEdit('', { name: 'tab' });
  app.handleHandoutEdit('', { name: 'tab' });
  app.handleHandoutEdit('', { name: 'return' });
  assert.ok(app.confirmAction);
  app.render(120, 32);
  const confirm = app.hits.find(h => h.action === 'confirm-action');
  assert.ok(confirm, 'confirm hit should exist in edit view');
  await app.mouse({ x: confirm.x, y: confirm.y, action: 'click' });
  assert.ok(f.requests.some(r => r.url.pathname === '/tea/test/teaching/make/handouts/info/'), 'save sent via dialog click');
});
