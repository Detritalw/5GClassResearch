'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient, RealStore } = require('../api');
const { App } = require('../tui');

function fixture() {
  const requests = [];
  let score = 4, failWrite = false, failRank = false, expired = false;
  const client = new ApiClient({ uid: '71', sessionid: 'test-session', fetchImpl: async (url, options) => {
    requests.push({ url, options });
    if (expired) return { ok: true, json: async () => ({ response: 'fail', error: 9, message: '会话过期' }) };
    let data;
    switch (url.pathname) {
      case '/base/account/auth/': data = { uid: 71, sessionid: 'new-session' }; break;
      case '/tea/test/teaching/tea/info/': data = { id: 10, tea_name: '测试教师' }; break;
      case '/tea/test/common/class/list/': data = { class_list: [{ id: 20, grade_name: '七年级', name: '一班', subject_list: [{ id: 3, name: '数学' }, { id: 4, name: '语文' }] }] }; break;
      case '/tea/test/common/rank/list/':
        if (failRank) throw new Error('offline');
        data = { rank_list: [{ id: 100, name: '测试学生', score }] }; break;
      case '/tea/test/common/rank/detail/': data = { '2026-11-27': [{ score_type: '课堂表现', score: 1 }] }; break;
      case '/tea/test/common/grade/submit/':
        if (failWrite) throw new Error('timeout');
        score += JSON.parse(options.body).score;
        data = {}; break;
      default: throw new Error('unknown request');
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  return { client, requests, store: new RealStore(client), failWrite: () => { failWrite = true; }, failRank: () => { failRank = true; }, expire: () => { expired = true; } };
}

async function setup() {
  const f = fixture();
  await f.store.initialize();
  f.app = new App(f.store);
  await f.app.refresh(true);
  return f;
}

test('expired session invokes persistence cleanup hook', async () => {
  let cleared = 0;
  const client = new ApiClient({ uid: '71', sessionid: 'old', sessionInvalidHandler: () => { cleared++; }, fetchImpl: async () => ({ ok: true, json: async () => ({ response: 'fail', error: 9, message: 'expired' }) }) });
  await assert.rejects(client.request('/tea/test/teaching/tea/info/'), /expired/);
  assert.equal(client.expired, true);
  assert.equal(cleared, 1);
});

test('catalog runner allows only confirmed safe GET endpoints', async () => {
  const f = fixture();
  const entry = { id: 'GET_TEA_INFO', origin: 'teacher', methods: ['GET'], risk: 'read', template: '/tea/test/teaching/tea/info/' };
  const data = await f.client.catalogRequest(entry);
  assert.equal(data.tea_name, '测试教师');
  assert.equal(f.requests[0].options.method, 'GET');
  await assert.rejects(f.client.catalogRequest({ ...entry, methods: ['POST'] }), /仅支持方法明确的 GET/);
  await assert.rejects(f.client.catalogRequest({ ...entry, risk: 'write' }), /允许清单/);
  await assert.rejects(f.client.catalogRequest({ ...entry, id: 'UNREVIEWED' }), /允许清单/);
  await assert.rejects(f.client.catalogRequest({ ...entry, origin: 'ai' }), /特殊域名/);
  await assert.rejects(f.client.catalogRequest({ ...entry, template: '/path/{id}/' }), /需要业务参数/);
});

test('real API initialization, selection, confirmed submission and server refresh', async () => {
  const { app, requests } = await setup();
  assert.equal(app.students[0].scores.数学, 4);
  app.handle('+');
  assert.equal(requests.filter(r => r.options.method === 'POST').length, 0);
  app.handle('n');
  app.handle('2');
  await app.handle('y');
  const write = requests.find(r => r.url.pathname.endsWith('/grade/submit/'));
  assert.deepEqual(JSON.parse(write.options.body), { class_id: 20, subject_id: 3, group_id: 0, stu_ids: [100], score: 2, lesson_id: 0, object_id: 0, object_type: 8 });
  assert.equal(write.url.origin, 'https://teaapi.5gzhike.com');
  assert.equal(write.url.searchParams.get('school_id'), '10');
  assert.equal(write.url.searchParams.get('u'), '71');
  assert.equal(app.students[0].scores.数学, 6);
  assert.match(app.message, /服务端已确认/);
  await app.handle('h');
  assert.match(app.render(), /课堂表现/);
  await app.handle('', { name: 'tab' });
  assert.equal(app.history, false);
  assert.equal(app.selected.size, 0);
});

test('unknown write result locks further writes and never automatically retries', async () => {
  const f = await setup();
  f.failWrite();
  f.app.handle('+');
  await f.app.handle('y');
  assert.equal(f.store.uncertain, true);
  assert.match(f.app.message, /结果未知/);
  f.app.handle('+');
  assert.equal(f.app.pending, null);
  assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 1);
});

test('successful write followed by failed refresh keeps explicit success', async () => {
  const f = await setup();
  f.failRank();
  f.app.handle('+');
  await f.app.handle('y');
  assert.match(f.app.message, /服务端已确认.*列表刷新失败/);
  assert.equal(f.store.loaded, false);
  f.app.handle('+');
  assert.equal(f.app.pending, null);
});

test('expired session disables scoring', async () => {
  const f = await setup();
  f.expire();
  await f.app.refresh();
  assert.equal(f.client.expired, true);
  assert.match(f.app.message, /会话过期/);
  f.app.handle('+');
  assert.equal(f.app.pending, null);
});

test('authentication uses public origin and consumes returned session', async () => {
  const f = fixture();
  await f.client.login({ username: 'placeholder', password: 'test-only' });
  const { url, options } = f.requests[0];
  assert.equal(url.origin, 'https://publicapi.5gzhike.com');
  assert.deepEqual(JSON.parse(options.body), { from: 2, username: 'placeholder', password: 'test-only' });
  assert.equal(f.client.sessionid, 'new-session');
});

test('empty account and terminal control sequences are safe', async () => {
  const f = fixture();
  const app = new App(f.store);
  await app.refresh(true);
  app.handle('c');
  assert.equal(app.classIndex, 0);
  assert.doesNotThrow(() => app.render());
  const { clip } = require('../ui');
  assert.ok(!clip('\x1b[2Jname', 30).includes('\x1b'));
});

test('in-flight submission ignores repeated confirmation and navigation', async () => {
  const f = await setup();
  const original = f.client.fetch;
  let release;
  f.client.fetch = async (url, options) => {
    if (url.pathname.endsWith('/grade/submit/')) await new Promise(resolve => { release = resolve; });
    return original(url, options);
  };
  f.app.handle('+');
  const pending = f.app.handle('y');
  assert.equal(f.app.busy, true);
  f.app.handle('y');
  f.app.handle('c');
  f.app.handle('', { name: 'tab' });
  assert.equal(f.app.subject, '数学');
  release();
  await pending;
  assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 1);
  assert.equal(f.app.busy, false);
});
