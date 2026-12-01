'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ApiClient, RealStore } = require('../api');
const { App } = require('../tui');
const { FeatureStore } = require('../features');
const { textWidth } = require('../ui');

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
      case '/rs/get_catalog_handouts/': data = [{ id: 6, name: '第一单元', node_type: 1, level: 1 }, { id: 7, name: '第一章', node_type: 3, level: 2 }, { id: 8, name: '第二章', node_type: 3, level: 1 }]; break;
      case '/tea/stage/': data = { stage_id: 2 }; break;
      case '/tea/test/teaching/class/group/stu/list/': data = { class_list: [{ id: 20, name: '一班', grade_name: '七年级', group_list: [{ id: 4, name: '一组', type: 1 }, { id: 5, name: '二组', type: 1 }], stu_list: [{ id: 100, name: '测试学生' }, { id: 101, name: '另一学生' }] }] }; break;
      case '/tea/test/teaching/book_all/': data = [{ id: 3, book_name: '七年级数学', subject_id: 3, grade_id: 7 }, { id: 4, book_name: '七年级语文', subject_id: 2, grade_id: 7 }]; break;
      case '/tea/test/common/school/tea/list/': data = { grade_list: [{ grade_id: 7, grade_name: '七年级', tea_list: [{ tea_id: 11, tea_name: '张老师' }, { tea_id: 12, tea_name: '李老师' }] }] }; break;
      case '/tea/test/common/share/resource/': data = { exist_user_list: [] }; break;
      case '/tea/test/v2/get_handout_cls/': data = { cls_info: [{ id: 20, name: '一班', grade_name: '七年级' }] }; break;
      case '/tea/test/v2/handout/result/get_handout_lesson/': data = [{ lesson_id: 31, title: '第一课' }, { lesson_id: 32, title: '第二课' }]; break;
      case '/tea/test/v2/handout/result/stu/': data = { summary: { average_score: 88 }, stu_list: [{ stu_id: 100, stu_name: '测试学生', score: 90, q_all_num: 5, wrong_num: 1 }, { stu_id: 101, stu_name: '另一学生', score: 0, q_all_num: 0, wrong_num: 0 }] }; break;
      case '/tea/test/v2/handout/result/stu/detail/': data = { q_list: [{ q_no: 1, content: '<p>测试题干</p>', ask_list: [{ ask_no: 1, content: '学生答案 A', score: 2, ask_score: 2 }] }] }; break;
      case '/tea/test/v2/handout/graph/area/': data = { rate_list: [{ name: '区间一', num: 4, rate: 40 }, { name: '区间二', num: 6, rate: 60 }] }; break;
      case '/tea/test/v2/handout/result/question/list/': data = { q_list: [{ q_no: 1, q_type_name: '选择题', right_count: 8, wrong_count: 2 }] }; break;
      case '/tea/test/v2/handout/result/knowledge/detail/': data = { k_list: [{ k_name: '有机化学', q_list: [{ q_no: 1 }], score: 7 }] }; break;
      case '/tea/test/common/copy/handouts/info/': data = {}; break;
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
  app.handoutDetail.resource_list = Array.from({ length: 18 }, (_, index) => ({ resource_type: 1, resource_id: index + 1, name: `资源${index + 1}`, level: 1 }));
  app.render(64, 20);
  for (let index = 0; index < 12; index++) await app.handle('j');
  let frame = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(frame, /13\/18 习题  资源13/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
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
  assert.deepEqual(actions, ['result', 'print', 'share', 'edit', 'send', 'copy', 'move', 'delete']);
  // 卡片渲染包含名称、状态、班级、上课时间与操作按钮
  const frame = app.render(120, 34);
  assert.match(frame, /第一课讲义/);
  assert.match(frame, /\[结果\]/);
  assert.match(frame, /\[分享\]/);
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

test('copy and move use the catalog dialog with book and chapter steps', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.page = 'browse';
  await app.loadBrowsePage();
  await app.handle('o');
  assert.ok(app.handoutCatalogDialog, 'copy dialog opens');
  assert.equal(app.handoutCatalogDialog.type, 2);
  assert.equal(app.handoutCatalogDialog.step, 'book');
  assert.equal(app.handoutCatalogDialog.bookId, 3, 'defaults to current book');
  // 默认只列同科同年级（虚拟教材只有 book 3），a 切到全部教材后才能选到 book 4
  assert.deepEqual(app.handoutCatalogDialog.books.map(b => b.id), [3]);
  assert.equal(app.handoutCatalogDialog.filtered, true);
  const initialCatalogRequest = f.requests.find(r => r.url.pathname === '/rs/get_catalog_handouts/');
  assert.equal(initialCatalogRequest.url.searchParams.get('book_id'), '3');
  assert.equal(initialCatalogRequest.url.searchParams.get('tea_handouts_id'), '55');
  const catalogStore = new FeatureStore(f.client);
  assert.deepEqual((await catalogStore.loadHandoutCatalog(3, 55)).map(item => item.is_node), [0, 1, 1]);
  app.handleHandoutCatalog('a', {});
  assert.deepEqual(app.handoutCatalogDialog.books.map(b => b.id), [3, 4]);
  assert.equal(app.handoutCatalogDialog.filtered, false);
  // 选第二本教材并进入章节
  app.handleHandoutCatalog('', { name: 'down' });
  await app.handleHandoutCatalog('', { name: 'return' });
  assert.equal(app.handoutCatalogDialog.step, 'chapter');
  assert.equal(app.handoutCatalogDialog.bookId, 4);
  const changedBookCatalogRequest = f.requests.filter(r => r.url.pathname === '/rs/get_catalog_handouts/').at(-1);
  assert.equal(changedBookCatalogRequest.url.searchParams.get('book_id'), '4');
  assert.equal(changedBookCatalogRequest.url.searchParams.get('tea_handouts_id'), '55');
  // 章节步骤按 b 回到教材列表，不关闭对话框
  app.handleHandoutCatalog('b', {});
  assert.equal(app.handoutCatalogDialog.step, 'book');
  await app.handleHandoutCatalog('', { name: 'return' });
  assert.equal(app.handoutCatalogDialog.step, 'chapter');
  // 选第一章并确认 -> confirmAction
  app.handleHandoutCatalog('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'handout-copy');
  assert.deepEqual(app.confirmAction.params, { teaHandoutsId: 55, catalogId: 7, type: 2 });
  await app.handle('y');
  const call = f.requests.find(r => r.url.pathname === '/tea/test/common/copy/handouts/info/');
  assert.ok(call, 'copy request missing');
  assert.equal(call.url.searchParams.get('tea_handouts_id'), '55');
  assert.equal(call.url.searchParams.get('catalog_id'), '7');
  assert.equal(call.url.searchParams.get('type'), '2');
  assert.equal(call.options.method, 'GET');

  // 移动：m 打开，type=1，提交后 URL 带 type=1
  await app.handle('m');
  assert.equal(app.handoutCatalogDialog.type, 1);
  await app.handleHandoutCatalog('', { name: 'return' });
  assert.equal(app.handoutCatalogDialog.step, 'chapter');
  await app.handleHandoutCatalog('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'handout-move');
  await app.handle('y');
  const move = f.requests.filter(r => r.url.pathname === '/tea/test/common/copy/handouts/info/').pop();
  assert.equal(move.url.searchParams.get('type'), '1');
});

test('handout textbook picker uses the dedicated web book_all endpoint', async () => {
  const f = fixture();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.page = 'browse';
  await app.loadBrowsePage();
  await app.handle('o');
  const request = f.requests.find(item => item.url.pathname === '/tea/test/teaching/book_all/');
  assert.ok(request, 'copy textbook picker should request book_all');
  assert.equal(request.url.searchParams.get('stage_id'), '2');
  assert.equal(f.requests.some(item => item.url.pathname === '/tea/test/teaching/book/'), false);
});

test('share dialog loads teachers, validates selection and reports duplicates', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.page = 'browse';
  await app.loadBrowsePage();
  await app.handle('p');
  assert.ok(app.handoutSharePicker, 'share picker opens');
  assert.deepEqual(app.handoutSharePicker.rows.map(r => `${r.kind}:${r.id}`), ['grade:7', 'teacher:11', 'teacher:12']);
  // 未选老师时提交被拦截
  app.handleHandoutShare('', { name: 'return' });
  assert.equal(app.confirmAction, null);
  assert.match(app.message, /至少选择一位老师/);
  // 选中两位老师（年级行先下移一位）
  app.handleHandoutShare('', { name: 'down' });
  app.handleHandoutShare(' ', {});
  app.handleHandoutShare('', { name: 'down' });
  app.handleHandoutShare(' ', {});
  assert.equal(app.handoutSharePicker.checked.size, 2);
  app.handleHandoutShare('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'handout-share');
  assert.deepEqual(app.confirmAction.params.teacherIds.sort(), [11, 12]);
  await app.handle('y');
  const call = f.requests.find(r => r.url.pathname === '/tea/test/common/share/resource/');
  assert.ok(call, 'share request missing');
  assert.deepEqual(JSON.parse(call.options.body), { object_id: 55, object_type: 3, user_list: [11, 12] });
  assert.match(app.message, /已分享给 2 位老师/);

  // 资源库已有同名资源时提示分享失败
  f.client.request = (() => {
    const original = f.client.request.bind(f.client);
    return async (path, options) => path === '/tea/test/common/share/resource/' ? { exist_user_list: ['张老师'] } : original(path, options);
  })();
  app.features.client = f.client;
  await app.handle('p');
  app.handleHandoutShare('a', {});
  app.handleHandoutShare('', { name: 'return' });
  await app.handle('y');
  assert.match(app.message, /分享失败.*张老师/);
});

test('handout result view lists sent classes and per-student scores', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.page = 'browse';
  await app.loadBrowsePage();
  await app.handle('x');
  assert.ok(app.handoutResultView, 'result view opens');
  assert.equal(f.requests.filter(r => r.url.pathname === '/tea/test/v2/get_handout_cls/').pop().url.searchParams.get('tea_handout_id'), '55');
  assert.deepEqual(app.handoutResultView.classes.map(c => c.id), [20]);
  assert.equal(app.handoutResultView.lessons[0].lesson_id, 0, 'all lessons is prepended when multiple lessons exist');
  const lessonCall = f.requests.find(r => r.url.pathname === '/tea/test/v2/handout/result/get_handout_lesson/');
  assert.deepEqual(Object.fromEntries(['tea_handout_id', 'cls_id'].map(key => [key, lessonCall.url.searchParams.get(key)])), { tea_handout_id: '55', cls_id: '20' });
  const frame = app.render(120, 34);
  assert.match(frame, /讲义结果/);
  assert.match(frame, /测试学生/);
  assert.match(frame, /90/);
  assert.match(app.message, /2 名学生/);
  await app.handleHandoutResult('l');
  assert.equal(app.handoutResultView.lessons[app.handoutResultView.lessonIndex].lesson_id, 31);
  assert.equal(f.requests.filter(r => r.url.pathname === '/tea/test/v2/handout/result/stu/').at(-1).url.searchParams.get('lesson_id'), '31');
  await app.handleHandoutResult('l');
  assert.equal(app.handoutResultView.lessons[app.handoutResultView.lessonIndex].lesson_id, 32);
  app.handleHandoutResult('', { name: 'down' });
  assert.equal(app.handoutResultView.index, 1);
  await app.handleHandoutResult('', { name: 'up' });
  await app.handleHandoutResult('', { name: 'return' });
  assert.equal(app.handoutResultView.studentId, 100);
  const detailCall = f.requests.filter(r => r.url.pathname === '/tea/test/v2/handout/result/stu/detail/').at(-1);
  assert.deepEqual(Object.fromEntries(['tea_handout_id', 'stu_id', 'lesson_id'].map(key => [key, detailCall.url.searchParams.get(key)])), { tea_handout_id: '55', stu_id: '100', lesson_id: '32' });
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const detailFrame = app.render(width, height);
    assert.match(detailFrame, /学生答题明细/);
    assert.match(detailFrame, /测试题干/);
    assert.match(detailFrame, /学生答案 A/);
    const detailLines = detailFrame.replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(detailLines.length, height - 1);
    assert.ok(detailLines.every(line => textWidth(line) <= width - 1));
  }
  app.handoutResultView.studentDetail.q_list[0].ask_list[0].rightAnswer = 'A';
  app.handoutResultView.studentDetail.q_list[0].ask_list[0].option_list = [{ id: 1, name: 'A选项' }];
  app.handoutResultView.studentDetail.q_list[0].ask_list[0].attachment_metadata = Array.from({ length: 18 }, (_, index) => ({ file_url: `https://files.example.invalid/${index + 1}.jpg`, name: `答案附件${index + 1}` }));
  await app.handleHandoutResult('v');
  const rawDetailFrame = app.render(80, 24);
  assert.match(rawDetailFrame, /rightAnswer/);
  assert.match(rawDetailFrame, /option_list/);
  assert.match(rawDetailFrame, /attachment_metadata/);
  assert.doesNotMatch(rawDetailFrame, /答案附件18/);
  for (let index = 0; index < 30; index++) await app.handleHandoutResult('j');
  assert.match(app.render(80, 24), /答案附件18/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  await app.handleHandoutResult('v');
  await app.handleHandoutResult('v');
  await app.handleHandoutResult('', { name: 'escape' });
  assert.equal(app.handoutResultView.studentDetail, null);
  await app.handleHandoutResult('g');
  assert.equal(app.handoutResultView.rateListView, true);
  app.handoutResultView.rateList = Array.from({ length: 14 }, (_, index) => ({ name: `区间${index + 1}`, rate: index }));
  for (let index = 0; index < 13; index++) await app.handleHandoutResult('j');
  let rateEnd = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(rateEnd, /区间14/);
  assert.match(rateEnd, /当前 14/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    rateEnd = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    const lines = rateEnd.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  const rateCall = f.requests.filter(r => r.url.pathname === '/tea/test/v2/handout/graph/area/').at(-1);
  assert.equal(rateCall.url.searchParams.get('tea_handout_id'), '55');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const rateFrame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(rateFrame, /得分率分布/);
    assert.match(rateFrame, /区间14/);
    const lines = rateFrame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  await app.handleHandoutResult('g');
  assert.equal(app.handoutResultView.rateListView, false);
  await app.handleHandoutResult('l');
  await app.handleHandoutResult('q');
  assert.equal(app.handoutResultView.statsView, 'question');
  let statCall = f.requests.filter(r => r.url.pathname === '/tea/test/v2/handout/result/question/list/').at(-1);
  assert.deepEqual(Object.fromEntries(['tea_handout_id', 'class_id', 'lesson_id'].map(key => [key, statCall.url.searchParams.get(key)])), { tea_handout_id: '55', class_id: '20', lesson_id: '0' });
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /选择题/);
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  await app.handleHandoutResult('b');
  assert.equal(app.handoutResultView.statsView, null);
  await app.handleHandoutResult('n');
  assert.equal(app.handoutResultView.statsView, 'knowledge');
  statCall = f.requests.filter(r => r.url.pathname === '/tea/test/v2/handout/result/knowledge/detail/').at(-1);
  assert.equal(statCall.url.searchParams.get('lesson_id'), '0');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /有机化学/);
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  await app.handleHandoutResult('b');
  assert.equal(app.handoutResultView.statsView, null);
  await app.handle('r');
  assert.ok(f.requests.filter(r => r.url.pathname === '/tea/test/v2/handout/result/stu/').length >= 2);
  app.handleHandoutResult('', { name: 'escape' });
  assert.equal(app.handoutResultView, null);
});

test('handout statistics keep the selected row visible while scrolling on narrow terminals', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.page = 'browse';
  await app.loadBrowsePage();
  await app.handle('x');
  f.client.request = async (path, options = {}) => {
    if (path === '/tea/test/v2/handout/result/question/list/') return { q_list: Array.from({ length: 14 }, (_, index) => ({ q_no: index + 1, content: `统计题目${index + 1}`, right_count: index })) };
    return f.store.client.request(path, options);
  };
  app.features.client = f.client;
  await app.handleHandoutResult('q');
  for (let index = 0; index < 13; index++) await app.handleHandoutResult('j');
  let frame = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(frame, /第 14 题/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
});

test('handout student detail and rate list validate inputs and response shapes', async () => {
  const f = setup();
  const store = new FeatureStore(f.client);
  await assert.rejects(store.loadHandoutStudentDetail({ teaHandoutId: 0, studentId: 100 }), /缺少讲义或学生 ID/);
  await assert.rejects(store.loadHandoutRateList(0), /缺少讲义 ID/);
  const original = f.client.request.bind(f.client);
  f.client.request = async (path, options) => {
    if (path.endsWith('/stu/detail/')) return {};
    if (path.endsWith('/graph/area/')) return {};
    return original(path, options);
  };
  await assert.rejects(store.loadHandoutStudentDetail({ teaHandoutId: 55, studentId: 100 }), /响应格式不符合预期/);
  await assert.rejects(store.loadHandoutRateList(55), /响应格式不符合预期/);
});

test('handout rate list renders an explicit empty state', async () => {
  const f = setup();
  const original = f.client.fetch;
  f.client.fetch = async (url, options) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/tea/test/v2/handout/graph/area/') return { ok: true, json: async () => ({ response: 'ok', data: { rate_list: [] } }) };
    return original(url, options);
  };
  const app = new App(f.store);
  app.live = true;
  app.page = 'browse';
  app.browsePage = 'handouts';
  app.handoutResultView = { teaHandoutsId: 55, handoutName: '空分布讲义', classes: [{ id: 20, name: '一班' }], classIndex: 0, result: { stu_list: [] }, index: 0 };
  await app.handleHandoutResult('g');
  assert.match(app.render(80, 24), /暂无数据/);
});

test('handout student detail opens or copies only explicit safe attachment links', async () => {
  const f = fixture();
  const app = new App(f.store);
  await f.store.initialize();
  app.live = true;
  app.handoutResultView = {
    studentDetail: { q_list: [{ q_no: 1, content: '题目', ask_list: [{ answer_new: [
      { file_url: 'https://files.example.invalid/answer.jpg?signature=secret#part' },
      { preview_url: 'http://files.example.invalid/insecure.jpg' },
      { file_url: 'https://teacher:secret@files.example.invalid/private.jpg' },
      { file_url: 'https://192.168.1.20/private.jpg' },
      { file_url: 'https://[::1]/private.jpg' },
      { file_url: 'https://printer.local/private.jpg' },
      { file_url: 'https://router.lan./private.jpg' },
      { file_url: 'https://storage.internal/private.jpg' },
      { attachment_url: 'https://files.example.invalid/second.pdf?token=secret' },
    ] }] }] },
    studentDetailIndex: 0,
  };
  const opened = [];
  let copied = '';
  app.openExternal = url => { opened.push(url); return true; };
  app.copyText = url => { copied = url; };
  const before = f.requests.length;
  await app.handleHandoutResult('o');
  assert.deepEqual(opened, ['https://files.example.invalid/answer.jpg']);
  await app.handleHandoutResult('', { name: 'right' });
  await app.handleHandoutResult('o');
  assert.deepEqual(opened, ['https://files.example.invalid/answer.jpg', 'https://files.example.invalid/second.pdf']);
  await app.handleHandoutResult('c');
  assert.equal(copied, 'https://files.example.invalid/second.pdf');
  assert.equal(f.requests.length, before);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.equal(frame.split('\r\n').length, height - 1);
    assert.ok(frame.split('\r\n').every(line => textWidth(line) <= width - 1));
  }
});

test('printable PDF only opens from an explicit paper_id and requires confirmation plus manual status refresh', async () => {
  const f = setup();
  const requests = [];
  f.client.request = async (path, options = {}) => {
    requests.push({ path, options });
    if (path === '/tea/serve/get/html/data/') return { top: {}, name: '打印演示卷', group: [{ ques_list: [{ id: 1, content: '<p>试题内容</p>' }] }] };
    if (path === '/tea/serve/make/pdf/') return { task_id: 991 };
    if (path === '/tea/serve/check/pdf/status/') return { status: 1, download_url: 'https://file.5gzhike.com/papers/991.pdf' };
    throw new Error(`unexpected request ${path}`);
  };
  const app = new App(f.store);
  app.live = true; app.page = 'browse'; app.browsePage = 'handouts';
  app.features = new FeatureStore(f.client);
  app.features.handouts = [{ id: 55, tea_handouts_id: 55, name: '普通讲义行' }];
  app.browseIndex = 0;
  app.render(100, 30);
  const printHit = app.hits.find(hit => hit.action === 'handout-action' && hit.data.action === 'print');
  assert.ok(printHit);
  await app.mouse({ action: 'click', x: printHit.x, y: printHit.y });
  assert.match(app.message, /未返回网页打印预览所需 paper_id/);
  assert.equal(requests.length, 0);
  app.features.handouts[0].paper_id = 880;
  app.render(100, 30);
  const validPrintHit = app.hits.find(hit => hit.action === 'handout-action' && hit.data.action === 'print');
  await app.mouse({ action: 'click', x: validPrintHit.x, y: validPrintHit.y });
  assert.equal(app.printablePaperView.paper.name, '打印演示卷');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  await app.handleBrowse('a');
  assert.equal(app.printablePaperView.answer, 1);
  await app.handleBrowse('g');
  assert.equal(app.confirmAction.type, 'printable-paper-pdf-generate');
  assert.equal(requests.some(call => call.path === '/tea/serve/make/pdf/'), false);
  await app.handle('n');
  assert.equal(requests.some(call => call.path === '/tea/serve/make/pdf/'), false);
  await app.handleBrowse('g');
  await app.handle('y');
  assert.deepEqual(requests.find(call => call.path === '/tea/serve/make/pdf/').options.body, { paper_id: 880, paper_name: '打印演示卷', answer: 1 });
  assert.match(app.message, /手动查询/);
  await app.handleBrowse('r');
  assert.equal(app.printablePaperView.taskStatus, 1);
  assert.match(app.message, /o 打开下载地址/);
  await app.handleBrowse('o');
  assert.match(app.message, /打开 PDF 下载地址/);
  assert.equal(requests.filter(call => call.path === '/tea/serve/check/pdf/status/').length, 1);
});

test('printable PDF can be saved locally only after verified completion', async () => {
  const f = setup();
  const app = new App(f.store);
  app.live = true; app.page = 'browse'; app.browsePage = 'handouts';
  app.features = new FeatureStore(f.client);
  app.printablePaperView = { paperId: 880, paper: { name: '打印演示卷', groups: [] }, taskId: 991, taskStatus: 1, downloadUrl: 'https://file.5gzhike.com/papers/991.pdf', scroll: 0 };
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'handout-pdf-'));
  const destination = path.join(tempDir, 'lesson.pdf');
  const originalFetch = f.client.fetch;
  f.client.fetch = async () => ({ ok: true, arrayBuffer: async () => Buffer.from('%PDF-1.7\ncontent') });
  try {
    await app.handleBrowse('d');
    for (const char of destination) await app.handleBrowse(char);
    await app.handleBrowse('', { name: 'return' });
    assert.match(app.message, /已保存/);
    assert.match((await fs.readFile(destination)).toString(), /^%PDF-/);
    await app.handleBrowse('d');
    for (const char of destination) await app.handleBrowse(char);
    await app.handleBrowse('', { name: 'return' });
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.message, /EEXIST|already exists/i);
  } finally {
    f.client.fetch = originalFetch;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
  app.printablePaperView.taskStatus = 0;
  await app.handleBrowse('d');
  assert.match(app.message, /仅任务完成/);
  app.printablePaperView.taskStatus = 1;
  await app.handleBrowse('d');
  await app.handle('g');
  assert.equal(app.printablePaperView.downloadPathInput, 'g');
  await app.handle('b');
  assert.equal(app.printablePaperView.downloadPathInput, 'gb');
  await app.handle('', { name: 'escape' });
  assert.equal(app.printablePaperView.downloadPathInput, undefined);
});

test('account switch revalidates session, persists activation and reloads data', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  const activated = [];
  let saved = null;
  app.accountsApi = {
    loadAccounts: async () => ({ active: '71', accounts: [
      { uid: '71', sessionid: 's1', uuid: 'u1', name: '当前老师', schoolName: '示范学校' },
      { uid: '72', sessionid: 's2', uuid: 'u2', name: '另一位老师', schoolName: '' },
    ] }),
    saveAccount: async account => { saved = account; return account; },
    activateAccount: async uid => { activated.push(uid); return {}; },
    removeAccount: async () => true,
  };
  const requested = [];
  app.clientFactory = account => ({
    uid: account.uid, sessionid: account.sessionid, uuid: account.uuid, schoolId: 0,
    request: async (path) => {
      requested.push({ uid: account.uid, path });
      if (path.endsWith('/tea/info/')) return { id: 10, tea_name: `教师${account.uid}`, name: '示范学校' };
      if (path.endsWith('/class/list/')) return { class_list: [{ id: 30, grade_name: '八年级', name: '二班', subject_list: [{ id: 4, name: '英语' }] }] };
      if (path.endsWith('/rank/list/')) return { rank_list: [] };
      throw new Error(path);
    },
  });
  await app.handle('U');
  assert.ok(app.accountPicker, 'account picker opens with U');
  assert.equal(app.accountPicker.items.length, 2);
  app.render(120, 32);
  assert.match(app.render(120, 32), /账号管理/);
  const row = app.hits.find(h => h.action === 'account-row' && h.data === 1);
  assert.ok(row, 'account row hit missing');
  await app.mouse({ action: 'click', x: row.x, y: row.y });
  assert.equal(app.currentAccountUid, '72');
  assert.equal(app.accountPicker, null);
  assert.deepEqual(activated, ['72']);
  assert.equal(saved.uid, '72');
  assert.equal(saved.name, '教师72');
  assert.ok(requested.some(r => r.uid === '72' && r.path.endsWith('/tea/info/')));
  assert.deepEqual([...app.store.classes.keys()], ['八年级二班 (#30)']);
  assert.equal(app.store.subjects[0], '英语');
});

test('account picker refuses removing the current account', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.accountsApi = {
    loadAccounts: async () => ({ active: '71', accounts: [{ uid: '71', sessionid: 's1', uuid: 'u1', name: '当前老师' }] }),
    saveAccount: async a => a, activateAccount: async () => ({}), removeAccount: async () => true,
  };
  await app.handle('U');
  app.handleAccountPicker('d', {});
  assert.equal(app.confirmAction, null, 'current account removal is refused before confirmation');
  assert.match(app.message, /不能移除当前登录账号/);
  // Esc 关闭后回到原页面
  app.handleAccountPicker('', { name: 'escape' });
  assert.equal(app.accountPicker, null);
});

test('account picker adds via login handoff and removes other accounts with confirmation', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  const removed = [];
  app.accountsApi = {
    loadAccounts: async () => ({ active: '71', accounts: [
      { uid: '71', sessionid: 's1', uuid: 'u1', name: '当前老师' },
      { uid: '72', sessionid: 's2', uuid: 'u2', name: '另一位老师' },
    ] }),
    saveAccount: async a => a, activateAccount: async () => ({}),
    removeAccount: async uid => { removed.push(uid); return true; },
  };
  await app.handle('U');
  // a：交回登录界面，由主循环重新登录；handle 返回 false 让 runApp 退出当前界面。
  assert.equal(await app.handleAccountPicker('a', {}), false);
  assert.deepEqual(app.exitOutcome, { type: 'login' });
  assert.equal(app.accountPicker, null);

  // d：非当前账号需确认，y 后才真正移除并刷新面板。
  await app.handle('U');
  app.handleAccountPicker('', { name: 'down' });
  app.handleAccountPicker('d', {});
  assert.equal(app.confirmAction?.type, 'account-remove');
  assert.equal(app.confirmAction.uid, '72');
  await app.handle('y');
  assert.deepEqual(removed, ['72']);
  assert.ok(app.accountPicker, 'panel stays open after removal');
  assert.match(app.message, /已从本机移除账号/);
});

test('new handout overlays and account panel stay inside terminal bounds', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.accountsApi = {
    loadAccounts: async () => ({ active: '71', accounts: [
      { uid: '71', sessionid: 's1', uuid: 'u1', name: '当前老师', schoolName: '示范学校' },
      { uid: '72', sessionid: 's2', uuid: 'u2', name: '另一位老师' },
    ] }),
    saveAccount: async a => a, activateAccount: async () => ({}), removeAccount: async () => true,
  };
  app.page = 'browse';
  await app.loadBrowsePage();
  const row = app.browseRows[0];

  const assertFrame = (label, width, height) => {
    const lines = app.render(width, height).split('\r\n');
    assert.equal(lines.length, height - 1, `${label} ${width}x${height} line count`);
    for (const line of lines) {
      const plain = line.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
      assert.equal(textWidth(plain) <= width, true, `${label} ${width}x${height} overflow: ${plain}`);
      assert.doesNotMatch(plain, /undefined|NaN|\[object/, `${label} ${width}x${height} artifact`);
    }
  };

  for (const [w, h] of [[64, 24], [80, 30], [100, 34], [160, 44]]) {
    await app.openHandoutResult(row);
    assertFrame('result', w, h);
    app.handleHandoutResult('', { name: 'escape' });

    await app.openHandoutSharePicker(row);
    assertFrame('share', w, h);
    app.handleHandoutShare('', { name: 'escape' });

    await app.openHandoutCopyDialog(row, 2);
    assertFrame('copy', w, h);
    app.handleHandoutCatalog('', { name: 'escape' });

    await app.handle('U');
    assertFrame('account', w, h);
    app.handleAccountPicker('', { name: 'escape' });
  }
});

test('handout result treats 无答题记录 as an empty state with class switching intact', async () => {
  const f = setup();
  await f.store.initialize();
  const original = f.client.fetch;
  f.client.fetch = async (url, options) => {
    if (url.pathname === '/tea/test/v2/handout/result/stu/') {
      return { ok: true, json: async () => ({ response: 'fail', message: '无答题记录', error: 1 }) };
    }
    return original(url, options);
  };
  const app = new App(f.store);
  await app.refresh(true);
  app.page = 'browse';
  await app.loadBrowsePage();
  await app.handle('x');
  assert.ok(app.handoutResultView, 'view stays open on empty result');
  assert.match(app.message, /无答题记录/);
  assert.deepEqual(app.handoutResultView.result.stu_list, []);
  assert.match(app.render(120, 34), /该班级暂无作答记录/);
  // 结果视图仍然可关闭，不会因为“错误”退出主界面。
  app.handleHandoutResult('', { name: 'escape' });
  assert.equal(app.handoutResultView, null);
});

test('switching to an expired account keeps the current session and explains why', async () => {
  const f = setup();
  await f.store.initialize();
  const app = new App(f.store);
  await app.refresh(true);
  app.accountsApi = {
    loadAccounts: async () => ({ active: '71', accounts: [
      { uid: '71', sessionid: 's1', uuid: 'u1', name: '当前老师' },
      { uid: '72', sessionid: 'expired', uuid: 'u2', name: '过期老师' },
    ] }),
    saveAccount: async a => { throw new Error('expired account must not be saved'); },
    activateAccount: async () => { throw new Error('expired account must not be activated'); },
    removeAccount: async () => true,
  };
  app.clientFactory = () => ({
    uid: '72', sessionid: 'expired', uuid: 'u2', schoolId: 0, expired: false,
    request: async () => { const error = new Error('服务端拒绝请求'); throw error; },
  });
  await app.handle('U');
  app.handleAccountPicker('', { name: 'down' });
  await app.handleAccountPicker('', { name: 'return' });
  assert.equal(app.currentAccountUid, '71', 'current account unchanged');
  assert.ok(app.accountPicker, 'picker remains open for retry');
  assert.equal(app.store.user, '测试教师');
});
