'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient } = require('../api');
const { FeatureStore } = require('../features');
const { App } = require('../tui');
const { textWidth } = require('../ui');

// /msg/unread/ 响应来自 HAR 实抓：unread 是分组数组，children 是该组未读条目。
// /msg/all/ 的 info_list/count 与 /msg/read/ 的 {id,is_all,msg_type,stage_id} 来自网页 header-section 源码。
function noticeApp({ unreadChildren = 2 } = {}) {
  const requests = [];
  let unread = [
    { id: 1, title: '报错资源', children: unreadChildren ? [{ id: 4, subject: '求三角形面积' }, { id: 5, subject: '函数图像' }].slice(0, unreadChildren) : [] },
    { id: 2, title: '吉仔批改', children: [] },
  ];
  const client = new ApiClient({ uid: '71', sessionid: 'notice-session', fetchImpl: async (url, options) => {
    requests.push({ url, options });
    let data;
    switch (url.pathname) {
      case '/tea/stage/': data = { stage_id: 3 }; break;
      case '/msg/unread/': data = { unread }; break;
      case '/msg/all/': data = url.searchParams.get('msg_type') === '2'
        ? {
          count: 1,
          info_list: [{ id: 9, name: '第三次作业', add_time: '2026-11-28 10:12', q_num: 12, correct_info: [8, 12] }],
        }
        : {
          count: 21,
          info_list: [
            { id: 4, subject: '<p>求 <b>三角形</b> 面积</p>', time: '2026-11-28 09:00', err_type: 2, content: '题干缺少单位', sponsor_user: '王老师' },
            { id: 5, subject: '函数图像', time: '2026-11-27 16:30', err_type: 1, content: '图片模糊', sponsor_user: '李老师' },
          ],
        };
        break;
      case '/msg/read/':
        // 与网页一致：is_all=1 清空整组未读；单条只移除对应 child。
        if (url.searchParams.get('is_all') === '1') {
          unread = unread.map(group => ({ ...group, children: [] }));
        } else {
          const id = Number(url.searchParams.get('id'));
          unread = unread.map(group => ({ ...group, children: group.children.filter(child => Number(child.id) !== id) }));
        }
        data = {};
        break;
      default: throw new Error(`unknown request ${url.pathname}`);
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  client.schoolId = 10;
  const store = { client, classes: new Map(), subjects: ['数学'] };
  const app = new App(store);
  app.live = true;
  app.features = new FeatureStore(client);
  app.onChange = () => {};
  return { app, requests };
}

test('notice page loads unread groups and lists the active msg_type', async () => {
  const { app, requests } = noticeApp();
  await app.openMainTab('notice');
  assert.equal(app.page, 'notice');
  const unreadCall = requests.find(item => item.url.pathname === '/msg/unread/');
  assert.equal(unreadCall.url.searchParams.get('stage_id'), '3');
  const listCall = requests.find(item => item.url.pathname === '/msg/all/');
  assert.equal(listCall.url.searchParams.get('msg_type'), '1');
  assert.equal(listCall.url.searchParams.get('cur_page'), '1');
  assert.equal(listCall.url.searchParams.get('per_page'), '20');
  assert.equal(app.noticeBadge, 2);
  assert.equal(app.noticeRows.length, 2);
  assert.match(app.message, /报错资源 21 条/);
});

test('notice tabs switch msg_type and show the correction fields', async () => {
  const { app, requests } = noticeApp();
  await app.openMainTab('notice');
  await app.handle('2');
  assert.equal(app.noticeType, 2);
  const calls = requests.filter(item => item.url.pathname === '/msg/all/');
  assert.equal(calls[calls.length - 1].url.searchParams.get('msg_type'), '2');
  assert.equal(app.noticeRows.length, 1);
  const frame = app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(frame, /第三次作业/);
  assert.match(frame, /8\/12/);
  await app.handle('1');
  assert.equal(app.noticeType, 1);
});

test('switching notice type while viewing detail closes the stale detail', async () => {
  const { app, requests } = noticeApp();
  await app.openMainTab('notice');
  await app.handle('', { name: 'return' });
  app.noticeDetailScroll = 7;
  await app.switchNoticeType(2);
  assert.equal(app.noticeType, 2);
  assert.equal(app.noticeDetail, null);
  assert.equal(app.noticeDetailScroll, 0);
  assert.equal(app.noticeRows[0].name, '第三次作业');
  assert.equal(requests.filter(item => item.url.pathname === '/msg/all/').at(-1).url.searchParams.get('msg_type'), '2');
});

test('notice detail renders HAR fields without network writes', async () => {
  const { app, requests } = noticeApp();
  await app.openMainTab('notice');
  await app.handle('', { name: 'return' });
  assert.ok(app.noticeDetail, 'detail should open on Enter');
  const before = requests.filter(item => item.url.pathname === '/msg/read/').length;
  assert.equal(before, 0);
  const frame = app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(frame, /题干缺少单位/);
  assert.match(frame, /报错类型：#2/);
  assert.match(frame, /王老师/);
  assert.equal(app.hits.some(hit => hit.action === 'notice-tab' || hit.action === 'notice-key'), false);
  assert.equal(app.hits.some(hit => hit.action === 'notice-back'), true);
  await app.handle('b');
  assert.equal(app.noticeDetail, null);
});

test('notice raw detail is read-only and redacts credentials and URL query strings', async () => {
  const { app, requests } = noticeApp();
  await app.openMainTab('notice');
  app.noticeRows[0].ks = { pageType: 2, tea_task_id: 77, sessionid: 'private-session', target_url: 'https://user:pass@example.invalid/path?token=private#section', detail: Array.from({ length: 30 }, (_, index) => ({ id: index + 1, label: `字段${index + 1}` })) };
  await app.handle('', { name: 'return' });
  const before = requests.length;
  await app.handle('v');
  const frame = app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(frame, /pageType/);
  assert.match(frame, /tea_task_id/);
  assert.match(frame, /已隐藏/);
  assert.match(frame, /https:\/\/example\.invalid\/path/);
  assert.doesNotMatch(frame, /private-session|user:pass|token=private|#section/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const bounded = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.equal(bounded.split('\r\n').length, height - 1);
    assert.ok(bounded.split('\r\n').every(line => textWidth(line) <= width - 1));
  }
  await app.handle('j');
  assert.equal(app.noticeDetailScroll, 1);
  assert.match(app.render(100, 30), /字段/);
  assert.equal(requests.length, before);
  assert.equal(requests.some(item => item.url.pathname === '/msg/read/'), false);
});

test('notice detail wraps long text and scrolls without exceeding terminal bounds', async () => {
  const { app } = noticeApp();
  await app.openMainTab('notice');
  app.noticeRows[0].content = '长通知内容'.repeat(100);
  await app.handle('', { name: 'return' });
  let frame = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  for (const line of frame.split('\r\n')) assert.ok(textWidth(line) <= 64, `detail line too wide: ${line}`);
  assert.match(frame, /1-/);
  await app.handle('j');
  assert.equal(app.noticeDetailScroll, 1);
  app.mouse({ x: 10, y: 10, action: 'down' });
  assert.equal(app.noticeDetailScroll, 4);
  frame = app.render(64, 20).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(frame, /5-/);
});

test('marking one message read requires confirmation and refreshes unread', async () => {
  const { app, requests } = noticeApp();
  await app.openMainTab('notice');
  await app.handle('', { name: 'return' });
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'notice-read-one');
  assert.equal(requests.some(item => item.url.pathname === '/msg/read/'), false);
  await app.handle('y');
  const call = requests.find(item => item.url.pathname === '/msg/read/');
  assert.equal(call.url.searchParams.get('id'), '4');
  assert.equal(call.url.searchParams.get('is_all'), '0');
  assert.equal(call.url.searchParams.get('msg_type'), '1');
  assert.equal(call.url.searchParams.get('stage_id'), '3');
  assert.equal(app.noticeDetail, null);
  assert.equal(app.noticeBadge, 1);
});

test('mark all read uses is_all=1 and clears the group badge', async () => {
  const { app, requests } = noticeApp();
  await app.openMainTab('notice');
  await app.handle('a');
  assert.equal(app.confirmAction?.type, 'notice-read-all');
  await app.handle('y');
  const call = requests.find(item => item.url.pathname === '/msg/read/');
  assert.equal(call.url.searchParams.get('id'), '0');
  assert.equal(call.url.searchParams.get('is_all'), '1');
  assert.equal(call.url.searchParams.get('msg_type'), '1');
  assert.equal(app.noticeBadge, 0);
  assert.match(app.message, /全部标为已读/);
});

test('mark all read is blocked when the group has no unread items', async () => {
  const { app, requests } = noticeApp();
  await app.openMainTab('notice');
  await app.handle('2');
  await app.handle('a');
  assert.equal(app.confirmAction, null);
  assert.match(app.message, /没有未读/);
  assert.equal(requests.some(item => item.url.pathname === '/msg/read/'), false);
});

test('notice list pages with server totals', async () => {
  const { app, requests } = noticeApp();
  await app.openMainTab('notice');
  assert.equal(app.features.msgMeta.numPages, 2);
  await app.handle(']');
  assert.equal(app.noticePage, 2);
  const calls = requests.filter(item => item.url.pathname === '/msg/all/');
  assert.equal(calls[calls.length - 1].url.searchParams.get('cur_page'), '2');
  await app.handle(']');
  assert.match(app.message, /最后一页/);
  await app.handle('[');
  assert.equal(app.noticePage, 1);
});

test('notice frames stay within bounds across terminal sizes', async () => {
  const { app } = noticeApp();
  await app.openMainTab('notice');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    let frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    for (const line of frame.split('\r\n')) assert.ok(textWidth(line) <= width, `${width}x${height} list line too wide: ${line}`);
  }
  await app.handle('2');
  await app.handle('', { name: 'return' });
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    for (const line of frame.split('\r\n')) assert.ok(textWidth(line) <= width, `${width}x${height} detail line too wide: ${line}`);
  }
});

test('N opens notices from the score page and b returns to scoring', async () => {
  const { app } = noticeApp();
  app.page = 'score';
  await app.handle('N', {});
  assert.equal(app.page, 'notice');
  await app.handle('b', {});
  assert.equal(app.page, 'score');
  await app.handle('N', {});
  await app.handle('', { name: 'escape' });
  assert.equal(app.page, 'score');
});

test('empty unread groups still expose the two documented tabs', async () => {
  const { app } = noticeApp({ unreadChildren: 0 });
  await app.openMainTab('notice');
  const tabs = app.noticeTabs();
  assert.deepEqual(tabs.map(tab => tab.title), ['报错资源', '吉仔批改']);
  assert.equal(app.noticeBadge, 0);
  const frame = app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(frame, /报错资源/);
  assert.match(frame, /吉仔批改/);
});
