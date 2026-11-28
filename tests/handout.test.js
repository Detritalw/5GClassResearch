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
    id: 55, name: '第一课讲义', catalog_id: 7, cls_ids: [20], start_time: '2026-11-19',
    class_list: [{ id: 20, name: '七年级一班', is_select: 1 }],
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
      case '/tea/test/teaching/handouts/info/list/': data = { count: 1, object_list: [{ tea_handouts_id: 55, name: '第一课讲义' }] }; break;
      case '/tea/test/common/handouts/info/': data = detail; break;
      case '/tea/test/teaching/user/current/catalog/': data = { catalog_id: 7, catalog_name: '第一章', book_id: 3, subject_id: 3, grade_id: 7, press_id: 1 }; break;
      case '/tea/test/teaching/book/catalog/': data = { catalog_list: [{ id: 7, name: '第一章', is_node: 1 }, { id: 8, name: '第二章', is_node: 1 }] }; break;
      case '/tea/stage/': data = { stage_id: 2 }; break;
      case '/tea/test/teaching/class/group/stu/list/': data = { class_list: [{ id: 20, name: '一班', grade_name: '七年级', group_list: [{ id: 4, name: '一组', type: 1 }, { id: 5, name: '二组', type: 1 }], stu_list: [{ id: 100, name: '测试学生' }, { id: 101, name: '另一学生' }] }] }; break;
      case '/rs/get_resource/': data = { count: 1, object_list: [{ resource_id: 900, resource_type: 2, name: '素材一', file_type: 4 }] }; break;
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
  // 班级 -> 上课时间（新建时已有当天日期，直接切到内容）
  app.handleHandoutEdit('', { name: 'tab' });
  assert.equal(app.handoutEdit.field, 'time');
  app.handleHandoutEdit('', { name: 'tab' });
  assert.equal(app.handoutEdit.field, 'content');
  // 内容字段打开资源库选择器，空格加入素材
  await app.handleHandoutEdit('', { name: 'return' });
  assert.ok(app.handoutPicker, 'resource picker should open');
  assert.equal(app.handoutPicker.type, 2);
  app.handleHandoutPicker(' ', {});
  assert.equal(app.handoutEdit.resources.length, 1);
  assert.equal(app.handoutEdit.resources[0].resource_id, 900);
  app.handleHandoutPicker('', { name: 'escape' });
  assert.equal(app.handoutPicker, null);
  // 内容 -> 保存并提交确认
  app.handleHandoutEdit('', { name: 'tab' });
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
  assert.equal(body.start_time, new Date().toISOString().slice(0, 10));
  assert.deepEqual(body.resource_list, [{ id: 0, resource_id: 900, resource_type: 2, name: '', level: 1 }]);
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

  await app.handle('s');
  assert.ok(app.handoutSendPicker, 'send picker should open on s');
  assert.equal(app.confirmAction, null, 'send picker waits for target selection');
  // 空格勾选当前班级，再 Enter 提交 -> 确认框
  app.handleHandoutSendPicker(' ', {});
  assert.ok(app.handoutSendPicker.checkedClasses.has(20));
  app.handleHandoutSendPicker('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'handout-send');
  await app.handle('y');
  const send = f.requests.find(r => r.url.pathname === '/tea/test/common/send/teaching/handouts/info/');
  assert.ok(send, 'send should be sent');
  const body = JSON.parse(send.options.body);
  assert.equal(body.send_type, 1);
  assert.deepEqual(body.class_list, [{ id: 20, name: '七年级一班', group_list: [], stu_list: [] }]);
});

test('handout list follows the web current-catalog chain and chapter/status filters', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.page = 'browse';
  await app.loadBrowsePage();
  // 首次加载带出当前教材章节（catalog_id=7 / book_id=3）
  const first = f.requests.find(r => r.url.pathname === '/tea/test/teaching/handouts/info/list/');
  assert.equal(first.url.searchParams.get('catalog_id'), '7');
  assert.equal(first.url.searchParams.get('book_id'), '3');
  assert.equal(first.url.searchParams.get('status'), '2');
  assert.equal(app.handoutCatalogId, 7);
  assert.equal(app.handoutCatalogName, '第一章');
  assert.match(app.message, /讲义 1 项/);

  // v 循环 2 -> 1 -> 0 -> 2，每次都按当前章节重新查询
  await app.handle('v');
  assert.equal(app.handoutStatus, 1);
  await app.handle('v');
  assert.equal(app.handoutStatus, 0);
  await app.handle('v');
  assert.equal(app.handoutStatus, 2);
  const listCalls = f.requests.filter(r => r.url.pathname === '/tea/test/teaching/handouts/info/list/');
  assert.deepEqual(listCalls.slice(-3).map(r => r.url.searchParams.get('status')), ['1', '0', '2']);
  assert.ok(listCalls.every(r => r.url.searchParams.get('book_id') === '3'));

  // c 打开章节选择器，只列 is_node=1 节点并带“全部章节”
  await app.handle('c');
  assert.ok(app.handoutChapterPicker, 'chapter picker should open');
  assert.deepEqual(app.handoutChapterPicker.items.map(i => i.id), [0, 7, 8]);
  app.handleHandoutChapterPicker('', { name: 'down' });
  await app.handleHandoutChapterPicker('', { name: 'return' });
  assert.equal(app.handoutCatalogId, 7);
  assert.equal(app.handoutCatalogName, '第一章');
  // 选“全部章节”时 catalog_id=0 仍带 book_id
  await app.handle('c');
  app.handleHandoutChapterPicker('', { name: 'up' });
  await app.handleHandoutChapterPicker('', { name: 'return' });
  const last = f.requests.filter(r => r.url.pathname === '/tea/test/teaching/handouts/info/list/').pop();
  assert.equal(last.url.searchParams.get('catalog_id'), '0');
  assert.equal(last.url.searchParams.get('book_id'), '3');
});

test('resource picker toggles items by type and id and blocks empty save', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.page = 'browse';
  await app.loadBrowsePage();
  app.handle('n');
  // 直接切到内容字段
  for (let i = 0; i < 4; i++) app.handleHandoutEdit('', { name: 'tab' });
  assert.equal(app.handoutEdit.field, 'content');
  // 空内容时保存被拦截，不产生确认框
  app.handleHandoutEdit('', { name: 'tab' });
  assert.equal(app.handoutEdit.field, 'save');
  app.handleHandoutEdit('', { name: 'return' });
  assert.equal(app.confirmAction, null, 'empty content must not open confirm dialog');
  assert.match(app.message, /内容不能为空/);
  // 回内容字段（save 之后的 tab 会回到 name，再走 4 次到 content）
  for (let i = 0; i < 5; i++) app.handleHandoutEdit('', { name: 'tab' });
  assert.equal(app.handoutEdit.field, 'content');
  await app.handleHandoutEdit('', { name: 'return' });
  assert.equal(app.handoutPicker.type, 2);
  app.handleHandoutPicker(' ', {});
  assert.equal(app.handoutEdit.resources.length, 1);
  app.handleHandoutPicker(' ', {});
  assert.equal(app.handoutEdit.resources.length, 0, 'same resource toggles off');
  // 加入一项后用 x 移除
  app.handleHandoutPicker(' ', {});
  app.handleHandoutPicker('', { name: 'escape' });
  assert.equal(app.handoutEdit.resources.length, 1);
  app.handleHandoutEdit('x', {});
  assert.equal(app.handoutEdit.resources.length, 0);
  // Tab 切换类型后请求带 resource_type=1 的习题契约
  await app.handleHandoutEdit('', { name: 'return' });
  await app.handleHandoutPicker('', { name: 'tab' });
  const resources = f.requests.filter(r => r.url.pathname === '/rs/get_resource/');
  const body = JSON.parse(resources.pop().options.body);
  assert.equal(body.resource_type, 1);
  assert.equal(body.from_platform, 2);
  assert.equal(body.book_id, 3);
  assert.equal(body.school_id, 10);
  assert.equal(body.q_type_id, 0);
});

test('send picker supports class, group and student targets', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.page = 'browse';
  await app.loadBrowsePage();
  await app.handle('s');
  assert.ok(app.handoutSendPicker);
  assert.equal(app.handoutSendPicker.type, 1);
  // 按小组：Tab 切到 type 2，勾选班级后展开小组，勾选一组后提交
  app.handleHandoutSendPicker('', { name: 'tab' });
  assert.equal(app.handoutSendPicker.type, 2);
  app.handleHandoutSendPicker(' ', {}); // 勾选班级 20
  const rows = app.handoutSendRows(app.handoutSendPicker);
  assert.equal(rows.length, 3, 'class plus 2 groups');
  app.handleHandoutSendPicker('', { name: 'down' }); // 一组
  app.handleHandoutSendPicker(' ', {});
  app.handleHandoutSendPicker('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'handout-send');
  assert.equal(app.confirmAction.params.sendType, 2);
  await app.handle('y');
  const groupBody = JSON.parse(f.requests.filter(r => r.url.pathname === '/tea/test/common/send/teaching/handouts/info/').pop().options.body);
  assert.equal(groupBody.send_type, 2);
  assert.deepEqual(groupBody.class_list[0].group_list, [{ id: 4, name: '一组', type: 1 }]);
  assert.deepEqual(groupBody.class_list[0].stu_list, []);

  // 按学生：重新打开，Tab 两次到 type 3，勾选班级后选第一名学生
  await app.handle('s');
  app.handleHandoutSendPicker('', { name: 'tab' });
  app.handleHandoutSendPicker('', { name: 'tab' });
  assert.equal(app.handoutSendPicker.type, 3);
  app.handleHandoutSendPicker(' ', {}); // 勾选班级
  app.handleHandoutSendPicker('', { name: 'down' }); // 第一名学生
  app.handleHandoutSendPicker(' ', {});
  app.handleHandoutSendPicker('', { name: 'return' });
  assert.equal(app.confirmAction.params.sendType, 3);
  await app.handle('y');
  const stuBody = JSON.parse(f.requests.filter(r => r.url.pathname === '/tea/test/common/send/teaching/handouts/info/').pop().options.body);
  assert.equal(stuBody.send_type, 3);
  assert.deepEqual(stuBody.class_list[0].stu_list, [{ id: 100, name: '测试学生' }]);
  assert.deepEqual(stuBody.class_list[0].group_list, []);

  // 未勾选任何目标时提交被拦截
  await app.handle('s');
  const before = app.confirmAction;
  app.handleHandoutSendPicker('', { name: 'return' });
  assert.equal(app.confirmAction, before, 'empty target must not open confirm');
  assert.match(app.message, /至少勾选/);
});

test('handout cards expose per-card action hits and paging', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.page = 'browse';
  await app.loadBrowsePage();
  app.render(120, 34);
  const actions = app.hits.filter(h => h.action === 'handout-action').map(h => h.data.action);
  assert.deepEqual(actions, ['detail', 'send', 'edit', 'delete']);
  // 卡片渲染包含名称、状态、班级、上课时间与操作按钮
  const frame = app.render(120, 34);
  assert.match(frame, /第一课讲义/);
  assert.match(frame, /\[详情\]/);
  assert.match(frame, /\[发送\]/);
  assert.match(frame, /班级：/);
  // 点击发送按钮打开收件对话框
  const sendHit = app.hits.find(h => h.action === 'handout-action' && h.data.action === 'send');
  await app.mouse({ action: 'click', x: sendHit.x, y: sendHit.y });
  assert.ok(app.handoutSendPicker, 'clicking send opens recipient picker');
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
  app.handleHandoutEdit('', { name: 'tab' }); // catalog
  await app.handleHandoutEdit('f', {});
  app.handleHandoutEdit('', { name: 'tab' }); // classes
  app.handleHandoutEdit(' ', {});
  app.handleHandoutEdit('', { name: 'tab' }); // time
  app.handleHandoutEdit('', { name: 'tab' }); // content
  await app.handleHandoutEdit('', { name: 'return' });
  app.handleHandoutPicker(' ', {});
  app.handleHandoutPicker('', { name: 'escape' });
  app.handleHandoutEdit('', { name: 'tab' }); // save
  app.handleHandoutEdit('', { name: 'return' });
  assert.ok(app.confirmAction);
  app.render(120, 32);
  const confirm = app.hits.find(h => h.action === 'confirm-action');
  assert.ok(confirm, 'confirm hit should exist in edit view');
  await app.mouse({ x: confirm.x, y: confirm.y, action: 'click' });
  assert.ok(f.requests.some(r => r.url.pathname === '/tea/test/teaching/make/handouts/info/'), 'save sent via dialog click');
});
