'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { LoginApp } = require('../login');
const { clip } = require('../ui');

function fixture() {
  const calls = [];
  const client = { uid: '', sessionid: '', login: async data => { calls.push(data); }, request: async () => ({ id: 12 }) };
  return { app: new LoginApp(client), client, calls };
}
function click(app, action, data) {
  app.render(100, 40);
  const hit = app.hits.find(h => h.action === action && (data === undefined || h.data === data));
  assert.ok(hit, action);
  return app.mouse({ x: hit.x, y: hit.y, action: 'click' });
}

test('password form is masked and authentication requires explicit approval', async () => {
  const { app, calls } = fixture();
  await app.handle('13800000000');
  await app.handle('', { name: 'tab' });
  await app.handle('private-password');
  assert.ok(!app.render().includes('private-password'));
  await click(app, 'submit');
  assert.equal(app.confirm, true);
  assert.equal(calls.length, 0);
  await app.mouse({ x: 5, y: 4, action: 'click' });
  assert.equal(app.mode, 0);
  await click(app, 'cancel');
  assert.equal(calls.length, 0);
  await click(app, 'submit');
  await click(app, 'confirm');
  assert.deepEqual(calls, [{ username: '13800000000', password: 'private-password' }]);
  assert.equal(app.done, true);
  assert.equal(app.client.username, '13800000000');
  assert.equal(app.client.password, 'private-password');
  assert.deepEqual(app.values, {});
});

test('link validation, session login and recoverable errors', async () => {
  const { app, client } = fixture();
  app.setMode(1);
  app.values.link = 'https://example.com/?uid=1&sessionid=secret';
  await app.submit();
  assert.match(app.message, /HTTPS 链接/);
  app.setMode(2);
  app.values.uid = '71'; app.values.sessionid = 'business-session';
  client.request = async () => { throw new Error('会话过期'); };
  await click(app, 'submit');
  assert.equal(app.done, false);
  assert.match(app.message, /会话过期/);
  client.request = async () => ({ id: 1 });
  await click(app, 'submit');
  assert.equal(app.done, true);
});

test('QR token matches website, polls serially and accepts authorized response', async () => {
  const { app, client } = fixture();
  let now = 100000;
  app.now = () => now;
  app.setMode(3);
  await click(app, 'qr');
  assert.match(app.qr.token, /^[ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678]{32}2$/);
  assert.ok(app.qr.modules.size >= 21);
  const calls = [];
  client.request = async (path, options) => { calls.push({ path, options }); return {}; };
  await app.tick(); await app.tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/tea/account/auth/scan/code/check/');
  assert.equal(calls[0].options.params.token, app.qr.token);
  now += 2000;
  client.request = async () => ({ uid: 71, sessionid: 'authorized' });
  await app.tick();
  assert.equal(app.done, true);
  assert.equal(client.sessionid, 'authorized');
});

test('QR expiry, failure, refresh and stale response after switching are isolated', async () => {
  const { app, client } = fixture();
  let now = 100000;
  app.now = () => now;
  app.setMode(3); app.createQR();
  const old = app.qr.token;
  now += 175000;
  await app.tick();
  assert.match(app.message, /过期/);
  app.createQR();
  assert.notEqual(app.qr.token, old);
  client.request = async () => { throw new Error('网络失败'); };
  await app.tick();
  assert.equal(app.qr.failed, true);
  app.createQR();
  let release;
  client.request = () => new Promise(resolve => { release = resolve; });
  const pending = app.tick();
  app.setMode(0);
  release({ uid: 9, sessionid: 'stale' });
  await pending;
  assert.equal(app.done, false);
  assert.notEqual(client.sessionid, 'stale');
  assert.equal(app.qr, null);
});

test('QR canvas has contrast, quiet zone and responsive fallback; fields remain clipped', () => {
  const { app } = fixture();
  app.setMode(3); app.createQR();
  assert.match(app.render(100, 40), /48;2;255;255;255/);
  assert.match(app.render(80, 24), /显示完整二维码需要/);
  for (const [w, h] of [[64, 24], [80, 30], [120, 40]]) {
    for (const mode of [0, 1, 2, 3]) {
      app.setMode(mode);
      const lines = app.render(w, h).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
      assert.equal(lines.length, h - 1);
      for (const line of lines) assert.equal(clip(line, w - 1), line);
    }
  }
  app.render(30, 10);
  assert.equal(app.hits.length, 0);
});

test('pasting an entry link selects link login without submitting', async () => {
  const { app, client, calls } = fixture();
  app.paste(' https://tea.5gzhike.com/?path=class_manage&uid=71861&sessionid=test-link-token\r\n');
  assert.equal(app.mode, 1);
  assert.deepEqual(app.credentials(), { uid: '71861', sessionid: 'test-link-token' });
  assert.equal(app.confirm, false);
  assert.equal(calls.length, 0);
  assert.ok(!app.render().includes('test-link-token'));
  await app.submit();
  assert.equal(calls.length, 0);
  await app.submit(true);
  assert.deepEqual(calls, [{ sessionid: 'test-link-token' }]);
  assert.equal(client.uid, '71861');
});

test('paste never confirms dialogs or executes keyboard shortcuts', async () => {
  const { app, calls } = fixture();
  app.values.username = '13800000000'; app.values.password = 'secret';
  await app.submit();
  app.paste('y\n');
  assert.equal(calls.length, 0);
  assert.equal(app.confirm, true);
  app.confirm = false;
  app.setMode(3);
  app.createQR();
  app.paste('https://tea.5gzhike.com/?uid=7&sessionid=token.');
  assert.equal(app.mode, 1);
  assert.equal(app.qr, null);
  assert.equal(app.credentials().sessionid, 'token.');
});
