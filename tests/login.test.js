'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { LoginApp } = require('../login');
const { clip } = require('../ui');

function fixture() {
  const calls = [];
  const requests = [];
  const client = { uid: '', sessionid: '', login: async data => { calls.push(data); }, request: async (path, options) => { requests.push({ path, options }); return path === '/base/account/check/' ? { status: 1 } : { id: 12 }; } };
  return { app: new LoginApp(client), client, calls, requests };
}
function click(app, action, data) {
  app.render(100, 40);
  const hit = app.hits.find(h => h.action === action && (data === undefined || h.data === data));
  assert.ok(hit, action);
  return app.mouse({ x: hit.x, y: hit.y, action: 'click' });
}

test('password form is masked and authentication requires explicit approval', async () => {
  const { app, calls, requests } = fixture();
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
  assert.equal(requests[0].path, '/base/account/check/');
  assert.deepEqual(requests[0].options.params, { username: '13800000000', user_type: 2 });
  assert.equal(app.done, true);
  assert.equal(app.client.username, '13800000000');
  assert.equal(app.client.password, 'private-password');
  assert.deepEqual(app.values, {});
});

test('phone validation follows the web exclusion for 10 and 12 prefixes', async () => {
  const { app, requests } = fixture();
  for (const phone of ['10123456789', '12123456789']) {
    app.values.username = phone; app.values.password = 'secret';
    await app.submit();
    await app.submit(true);
    assert.match(app.message, /有效手机号/);
  }
  assert.equal(requests.length, 0);
  app.setMode(4);
  app.recovery.phone = '10123456789';
  await app.sendRecoveryCode();
  assert.equal(requests.length, 0);
  assert.match(app.message, /有效手机号/);
});

test('registration loads web options, confirms code and sends the exact registration body', async () => {
  const { app, client, requests } = fixture();
  client.request = async (path, options = {}) => {
    requests.push({ path, options });
    if (path === '/base/account/get_grade_subject/') return { subject_list: [{ id: 4, name: '数学', children: [{ id: 8, name: '五年级' }, { id: 9, name: '六年级' }] }] };
    if (path === '/base/account/check/') return { status: 2 };
    return { status: 1 };
  };
  app.setMode(5);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(app.registration.options, [
    { subjectId: 4, subjectName: '数学', gradeId: 8, gradeName: '五年级' },
    { subjectId: 4, subjectName: '数学', gradeId: 9, gradeName: '六年级' },
  ]);
  app.registration.name = '张三'; app.registration.phone = '13800000000';
  await app.sendRegistrationCode();
  assert.equal(app.confirm.type, 'registration-code');
  await click(app, 'cancel');
  assert.equal(requests.length, 1);
  await app.sendRegistrationCode(); await click(app, 'confirm');
  assert.deepEqual(requests.slice(1).map(({ path, options }) => [path, options]), [
    ['/base/account/check/', { publicApi: true, params: { username: '13800000000', user_type: 0 } }],
    ['/base/account/get_check_code/', { publicApi: true, params: { phone: '13800000000' }, writeIntent: true }],
  ]);
  assert.ok(app.registration.countdownUntil > app.now());
  Object.assign(app.registration, { code: '123456', password: 'Abc!123' });
  await app.register();
  assert.equal(app.confirm.type, 'registration-submit');
  await click(app, 'cancel');
  assert.equal(requests.some(item => item.path === '/base/account/register_new/'), false);
  await app.register(); await click(app, 'confirm');
  const submitted = requests.find(item => item.path === '/base/account/register_new/');
  assert.deepEqual(submitted.options.body, { name: '张三', grade_id: 8, subject_id: 4, phone: '13800000000', code: '123456', psw: 'Abc!123', subject_name: '数学' });
  assert.equal(submitted.options.writeIntent, true);
  assert.equal(app.mode, 0);
  assert.equal(app.values.username, '13800000000');
});

test('registration rejects invalid details and locks uncertain code and account writes', async () => {
  const { app, client, requests } = fixture();
  app.setMode(5);
  await new Promise(resolve => setImmediate(resolve));
  app.registration.options = [{ subjectId: 1, subjectName: '语文', gradeId: 2, gradeName: '三年级' }];
  Object.assign(app.registration, { name: '李四', phone: '13800000000', code: '123456', password: 'Abc!123' });
  client.request = async (path, options) => {
    requests.push({ path, options });
    if (path === '/base/account/check/') return { status: 2 };
    const error = new Error('unknown'); error.uncertain = true; throw error;
  };
  await app.sendRegistrationCode(); await click(app, 'confirm');
  assert.equal(app.registration.codeUncertain, true);
  const codeCalls = requests.length;
  await app.sendRegistrationCode(true);
  assert.equal(requests.length, codeCalls);
  app.registration.codeUncertain = false;
  await app.register(); await click(app, 'confirm');
  assert.equal(app.registration.submitUncertain, true);
  const writeCalls = requests.filter(item => item.path === '/base/account/register_new/').length;
  await app.register(true);
  assert.equal(requests.filter(item => item.path === '/base/account/register_new/').length, writeCalls);
  app.registration.options = [];
  await app.register();
  assert.match(app.message, /请选择有效的学科与年级/);
  app.registration.options = [{ subjectId: 1, subjectName: '语文', gradeId: 2, gradeName: '三年级' }];
  app.registration.name = 'A';
  await app.register();
  assert.match(app.message, /至少含一个中文/);
});

test('unregistered password account stops before authentication', async () => {
  const { app, client, calls } = fixture();
  let authenticated = false;
  client.login = async () => { authenticated = true; };
  client.request = async () => ({ status: '2' });
  app.values.username = '13800000000'; app.values.password = 'secret';
  await app.submit(); await app.submit(true);
  assert.equal(authenticated, false);
  assert.equal(app.done, false);
  assert.match(app.message, /尚未注册/);
  assert.equal(calls.length, 0);
});

test('account check network failure prevents password authentication', async () => {
  const { app, client } = fixture();
  let authenticated = false;
  client.login = async () => { authenticated = true; };
  client.request = async () => { throw new Error('读取失败'); };
  app.values.username = '13800000000'; app.values.password = 'secret';
  await app.submit(); await app.submit(true);
  assert.equal(authenticated, false);
  assert.equal(app.done, false);
  assert.equal(app.message, '读取失败');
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

test('password recovery checks account, confirms SMS and reset, and enforces cooldown', async () => {
  const { app, client, requests } = fixture();
  let now = 100000;
  app.now = () => now;
  app.setMode(4);
  app.recovery.phone = '13800000000';
  await app.sendRecoveryCode();
  assert.equal(app.confirm.type, 'recovery-code');
  assert.equal(requests.length, 0);
  await app.handle('y');
  assert.deepEqual(requests.map(call => call.path), ['/base/account/check/', '/base/account/get_check_code/']);
  assert.deepEqual(requests[1].options.params, { phone: '13800000000' });
  assert.equal(requests[1].options.writeIntent, true);
  assert.equal(app.recovery.countdownUntil, 160000);
  await app.sendRecoveryCode();
  assert.match(app.message, /等待 60 秒/);
  app.recovery.code = '123456';
  app.recovery.password = 'new-pass-1';
  await app.resetPassword();
  assert.equal(app.confirm.type, 'recovery-reset');
  await app.handle('y');
  const reset = requests.at(-1);
  assert.equal(reset.path, '/base/account/reset_psw/');
  assert.deepEqual(reset.options.body, { username: '13800000000', password: 'new-pass-1', code: '123456' });
  assert.equal(app.mode, 0);
  assert.equal(app.values.username, '13800000000');
  assert.match(app.message, /密码已重置/);
});

test('password recovery refuses unknown SMS and reset outcomes without replay', async () => {
  const { app, client } = fixture();
  app.setMode(4);
  app.recovery.phone = '13800000000';
  let sends = 0;
  client.request = async path => {
    if (path.endsWith('/check/')) return { status: 1 };
    sends++;
    const error = new Error('结果未知'); error.uncertain = true; throw error;
  };
  await app.sendRecoveryCode(); await app.sendRecoveryCode(true);
  await app.sendRecoveryCode(); await app.sendRecoveryCode(true);
  assert.equal(sends, 1);
  assert.equal(app.recovery.codeUncertain, true);
  app.recovery.code = '123456'; app.recovery.password = 'new-pass-1';
  client.request = async () => { const error = new Error('结果未知'); error.uncertain = true; throw error; };
  await app.resetPassword(); await app.resetPassword(true);
  await app.resetPassword(); await app.resetPassword(true);
  assert.equal(app.recovery.resetUncertain, true);
  assert.match(app.message, /勿重试/);
});

test('password recovery mode stays within supported terminal bounds', () => {
  const { app } = fixture();
  app.setMode(4);
  for (const [width, height] of [[64, 24], [80, 30], [100, 40], [120, 40]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => clip(line, width - 1) === line));
  }
});

test('registration form stays within supported terminal bounds and masks password', async () => {
  const { app } = fixture();
  app.setMode(5);
  await new Promise(resolve => setImmediate(resolve));
  app.registration.options = [{ subjectId: 1, subjectName: '数学', gradeId: 2, gradeName: '五年级' }];
  app.registration.password = 'secret!';
  for (const [width, height] of [[64, 24], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => clip(line, width - 1) === line));
    assert.ok(!frame.includes('secret!'));
  }
});

test('F6 opens account registration and asynchronously loads the subject-grade selector', async () => {
  const { app, client, requests } = fixture();
  client.request = async (path, options = {}) => {
    requests.push({ path, options });
    return path === '/base/account/get_grade_subject/' ? { subject_list: [{ id: 2, name: '英语', children: [{ id: 6, name: '六年级' }] }] } : { id: 12 };
  };
  await app.handle('', { name: 'f6' });
  assert.equal(app.mode, 5);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests[0], { path: '/base/account/get_grade_subject/', options: { publicApi: true } });
  assert.equal(app.registration.options[0].gradeId, 6);
});

test('password recovery stops SMS for unregistered accounts and allows correction after known code rejection', async () => {
  const { app, client, requests } = fixture();
  app.setMode(4);
  app.recovery.phone = '13800000000';
  client.request = async (path, options) => {
    requests.push({ path, options });
    if (path.endsWith('/check/')) return { status: 2 };
    return {};
  };
  await app.sendRecoveryCode(); await app.sendRecoveryCode(true);
  assert.equal(requests.length, 1);
  assert.match(app.message, /尚未注册/);

  client.request = async (path, options) => {
    requests.push({ path, options });
    return { status: 2 };
  };
  app.recovery.code = '123456'; app.recovery.password = 'new-pass-1';
  await app.resetPassword(); await app.resetPassword(true);
  assert.match(app.message, /验证码错误/);
  assert.equal(app.recovery.resetUncertain, false);
  assert.equal(app.mode, 4);
});
