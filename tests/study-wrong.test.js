'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient } = require('../api');
const { FeatureStore } = require('../features');
const { App } = require('../tui');
const { textWidth } = require('../ui');

function wrongApp() {
  const calls = [];
  const client = new ApiClient({ uid: '74099', sessionid: 'wrong-session', fetchImpl: async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, options, body });
    let data;
    if (url.pathname === '/tea/study/class/list/') data = { class_list: [
      { class_id: 71, class_name: '一班', grade_name: '高二', class_type: 1, subject_id: 20, subject_name: '数学' },
      { class_id: 72, class_name: '二班', grade_name: '高二', class_type: 1, subject_id: 20, subject_name: '数学' },
      { class_id: 81, class_name: '一班', grade_name: '高二', class_type: 1, subject_id: 21, subject_name: '语文' },
    ] };
    else if (url.pathname === '/tea/study/wrong/') data = {
      count: 11, num_pages: 2, cur_page: body.cur_page, per_page: 10,
      object_list: [{ id: 501, category: 1, q_type_name: '选择题', content: '函数图像题干', ask_list: [{ id: 1, wrong_percent: 35, count: 20, right_count: 7, wrong_count: 13 }] }],
    };
    else throw new Error(`unexpected request ${url.pathname}`);
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  const app = new App({ client, classes: new Map(), subjects: [] });
  app.live = true;
  app.features = new FeatureStore(client);
  app.page = 'browse';
  app.browsePage = 'legacy-wrong';
  app.onChange = () => {};
  return { app, calls };
}

test('legacy wrong analysis only requests after explicit selection and query', async () => {
  const { app, calls } = wrongApp();
  await app.loadBrowsePage();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, '/tea/study/class/list/');
  assert.equal(calls[0].url.searchParams.get('role'), '0');
  assert.equal(calls[0].url.searchParams.get('query_book'), '0');
  await app.handleBrowse('c');
  assert.equal(app.legacyWrongClassId, 71);
  await app.handleBrowse('q');
  const query = calls.at(-1);
  assert.equal(query.url.pathname, '/tea/study/wrong/');
  assert.deepEqual(query.body, {
    subject_id: 20, class_id: 71, object_type: 401,
    order_by: 'asc', order_by_time: 'asc', begin_date: '', end_date: '', cur_page: 1,
  });
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /函数图像题干/);
  assert.match(app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, ''), /正确率 35%/);
});

test('legacy wrong analysis filters, sorts and paginates with web fields', async () => {
  const { app, calls } = wrongApp();
  await app.loadBrowsePage();
  await app.handleBrowse('c');
  await app.handleBrowse('q');
  await app.handleBrowse('o');
  await app.handleBrowse('q');
  assert.equal(calls.at(-1).body.object_type, 100);
  await app.handleBrowse('O');
  await app.handleBrowse('q');
  assert.equal(calls.at(-1).body.order_by, 'desc');
  await app.handleBrowse('T');
  await app.handleBrowse('q');
  assert.equal(calls.at(-1).body.order_by_time, 'desc');
  await app.handleBrowse(']');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.at(-1).body.cur_page, 2);
  await app.handleBrowse('[');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.at(-1).body.cur_page, 1);
});

test('legacy wrong date input validates and sends exact date fields', async () => {
  const { app, calls } = wrongApp();
  await app.loadBrowsePage();
  await app.handleBrowse('c');
  await app.handleBrowse('d');
  for (const char of '2026-02-31,2026-03-01') await app.handleBrowse(char);
  await app.handleBrowse('', { name: 'return' });
  assert.match(app.message, /日期无效/);
  assert.equal(calls.length, 1);
  await app.handleBrowse('', { name: 'escape' });
  await app.handleBrowse('d');
  for (const char of '2026-02-01,2026-03-01') await app.handleBrowse(char);
  await app.handleBrowse('', { name: 'return' });
  await app.handleBrowse('q');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.at(-1).body.begin_date, '2026-02-01');
  assert.equal(calls.at(-1).body.end_date, '2026-03-01');
});

test('legacy wrong screens fit common terminal sizes', async () => {
  const { app } = wrongApp();
  await app.loadBrowsePage();
  await app.handleBrowse('c');
  await app.handleBrowse('q');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    for (const line of lines) assert.ok(textWidth(line) < width, `${width}x${height} overflow: ${line}`);
  }
});

test('legacy rescan follows captured class, student, list and detail request contracts', async () => {
  const calls = [];
  const client = new ApiClient({ uid: '74099', sessionid: 'scan-session', fetchImpl: async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, body });
    let data;
    if (url.pathname === '/tea/study/class/list/') data = { class_list: [
      { class_id: 71, class_name: '一班', grade_id: 9, grade_name: '高二', class_type: 1, subject_id: 20, subject_name: '数学' },
    ] };
    else if (url.pathname === '/tea/study/class/stu/') data = { class_list: [{ id: 71, name: '高二一班', stu_list: [{ id: 801, name: '林同学', class_id: 71 }] }], follow_list: [] };
    else if (url.pathname === '/tea/study/wrong_scan/list/') data = { count: 2, num_pages: 1, cur_page: body.cur_page, per_page: body.per_page, obj_list: [{ id: 901, q_ids: [11, 12], obj_name: '数学错题记录', subject_name: '数学', q_num: 2 }] };
    else if (url.pathname === '/tea/study/wrong_scan/detail/') data = { count: 1, num_pages: 1, cur_page: body.cur_page, per_page: body.per_page, object_list: [{ q_type_name: '选择题', content: '<p>二次函数</p>', degree: 3, update_date: '2026-11-28', catalog_name: '函数', rate_info: { zy_from: 1, num: 100, rate: 45 } }] };
    else throw new Error(`unexpected request ${url.pathname}`);
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  const app = new App({ client, classes: new Map(), subjects: [] });
  app.live = true; app.features = new FeatureStore(client); app.page = 'browse'; app.browsePage = 'legacy-wrong-scan'; app.onChange = () => {};
  await app.loadBrowsePage();
  assert.equal(calls.length, 1);
  await app.handleBrowse('c');
  const studentCall = calls.find(call => call.url.pathname === '/tea/study/class/stu/');
  assert.deepEqual(studentCall.body, { class_ids: [71], grade_id: 9 });
  await app.handleBrowse('', { name: 'return' });
  assert.equal(app.legacyWrongScanStudent.id, 801);
  await app.handleBrowse('d');
  for (const char of '2026-11-01,2026-11-29') await app.handleBrowse(char);
  await app.handleBrowse('', { name: 'return' });
  await app.handleBrowse('q');
  await new Promise(resolve => setImmediate(resolve));
  const listCall = calls.find(call => call.url.pathname === '/tea/study/wrong_scan/list/');
  assert.deepEqual(listCall.body, { type: 1, subject_id: 20, stu_id: 801, begin_date: '2026-11-01', end_date: '2026-11-29', cur_page: 1, per_page: 20 });
  await app.handleBrowse('', { name: 'return' });
  const detailCall = calls.find(call => call.url.pathname === '/tea/study/wrong_scan/detail/');
  assert.deepEqual(detailCall.body, { q_ids: [11, 12], type: 1, id: 901, cur_page: 1, per_page: 20 });
  const frame = app.render(100, 30).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(frame, /二次函数/);
  assert.match(frame, /全国 100人/);
  assert.doesNotMatch(frame, /取消收藏|报错/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const plain = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.equal(plain.split('\r\n').length, height - 1);
    for (const line of plain.split('\r\n')) assert.ok(textWidth(line) < width, `${width}x${height} overflow`);
  }
});
