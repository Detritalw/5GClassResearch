'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient } = require('../api');
const { FeatureStore } = require('../features');
const { App } = require('../tui');
const { textWidth } = require('../ui');

function makeClient(fetchImpl) {
  const client = new ApiClient({ uid: '17', sessionid: 'profile-test', fetchImpl });
  return client;
}

test('teacher name change validates and sends the evidenced public API body', async () => {
  const calls = [];
  const client = makeClient(async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ response: 'ok', data: {} }) };
  });
  const features = new FeatureStore(client);
  await assert.rejects(features.changeTeacherName('A'), /2～5 个汉字/);
  await assert.rejects(features.changeTeacherName('张三李王赵周'), /2～5 个汉字/);
  await assert.rejects(features.changeTeacherName('王A'), /2～5 个汉字/);
  assert.equal(calls.length, 0);
  assert.equal(await features.changeTeacherName('王小明'), '王小明');
  assert.equal(calls.length, 1);
  assert.match(calls[0].url.href, /^https:\/\/publicapi\.5gzhike\.com\/base\/mySetting\/change_name\//);
  assert.deepEqual(JSON.parse(calls[0].options.body), { new_name: '王小明' });
});

test('uncertain teacher name write locks subsequent writes', async () => {
  const client = makeClient(async () => { throw new TypeError('socket closed'); });
  const features = new FeatureStore(client);
  await assert.rejects(features.changeTeacherName('王小明'));
  assert.equal(features.profileWriteUncertain, true);
  await assert.rejects(features.changeTeacherName('李小明'), /结果未知/);
});

test('profile name change requires confirmation and renders safely at supported sizes', async () => {
  const calls = [];
  const client = makeClient(async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ response: 'ok', data: {} }) };
  });
  const features = new FeatureStore(client);
  const store = { client, classes: new Map(), subjects: [], user: '教师' };
  const app = new App(store);
  app.live = true;
  app.features = features;
  app.onChange = () => {};
  await app.handle('P', { shift: true });
  for (const char of '王小明') await app.handle(char);
  await app.handle('', { name: 'return' });
  assert.equal(calls.length, 0);
  assert.match(app.message, /确认将教师姓名修改为/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    for (const line of lines) assert.ok(textWidth(line) <= width - 1);
  }
  await app.handle('n');
  assert.equal(calls.length, 0);
  await app.handle('P', { shift: true });
  for (const char of '王小明') await app.handle(char);
  await app.handle('', { name: 'return' });
  await app.handle('y');
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].options.body), { new_name: '王小明' });
  assert.equal(store.user, '王小明');
});

test('teacher password change follows the captured public API contract and locks uncertain results', async () => {
  const calls = [];
  const client = makeClient(async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ response: 'ok', data: {} }) };
  });
  const features = new FeatureStore(client);
  for (const invalid of ['short', 'UPPER12', '汉字密码', 'abcdefghijklmnopq']) await assert.rejects(features.changeTeacherPassword(invalid));
  assert.equal(calls.length, 0);
  assert.equal(await features.changeTeacherPassword('abc_123$'), true);
  assert.match(calls[0].url.href, /^https:\/\/publicapi\.5gzhike\.com\/base\/mySetting\/change_psw\//);
  assert.deepEqual(JSON.parse(calls[0].options.body), { new_psw: 'abc_123$' });

  const uncertain = new FeatureStore(makeClient(async () => { throw new TypeError('socket closed'); }));
  await assert.rejects(uncertain.changeTeacherPassword('abc123'));
  assert.equal(uncertain.profileWriteUncertain, true);
  await assert.rejects(uncertain.changeTeacherPassword('def456'), /结果未知/);
});

test('password service errors never echo the submitted password', async () => {
  const features = new FeatureStore(makeClient(async () => ({
    ok: true,
    json: async () => ({ response: 'error', error: 3, message: 'rejected abc123' }),
  })));
  await assert.rejects(features.changeTeacherPassword('abc123'), error => {
    assert.match(error.message, /\[已隐藏\]/);
    assert.doesNotMatch(error.message, /abc123/);
    return true;
  });
});

test('password entry is hidden, requires repeat and confirmation, and exits to login only after success', async () => {
  const calls = [];
  const client = makeClient(async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ response: 'ok', data: {} }) };
  });
  const store = { client, classes: new Map(), subjects: [], user: '教师' };
  const app = new App(store);
  app.live = true;
  app.features = new FeatureStore(client);
  app.page = 'browse';
  app.browsePage = 'handouts';
  app.onChange = () => {};
  await app.handle('P', { shift: true });
  for (const char of 'abc123') await app.handle(char);
  assert.doesNotMatch(app.render(80, 24), /abc123/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    for (const line of lines) assert.ok(textWidth(line) <= width - 1);
  }
  await app.handle('', { name: 'return' });
  for (const char of 'abc123') await app.handle(char);
  await app.handle('', { name: 'return' });
  assert.equal(calls.length, 0);
  assert.equal(app.confirmAction.type, 'profile-password');
  assert.doesNotMatch(app.message, /abc123/);
  assert.equal(await app.handle('n'), true);
  assert.equal(calls.length, 0);
  assert.equal(app.confirmAction, null);

  await app.handle('P', { shift: true });
  for (const char of 'abc123') await app.handle(char);
  await app.handle('', { name: 'return' });
  for (const char of 'abc123') await app.handle(char);
  await app.handle('', { name: 'return' });
  assert.equal(await app.handle('y'), false);
  assert.equal(app.exitOutcome.type, 'login');
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].options.body), { new_psw: 'abc123' });
});

test('account cancellation requires two confirmations and treats the GET as an uncertain write', async () => {
  const calls = [];
  const client = makeClient(async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ response: 'ok', data: {} }) };
  });
  const store = { client, classes: new Map(), subjects: [], user: '教师' };
  const app = new App(store);
  app.live = true;
  app.features = new FeatureStore(client);
  app.onChange = () => {};
  await app.handle('C');
  assert.equal(app.confirmAction, null);
  await app.handle('C', { shift: true });
  assert.equal(app.confirmAction.stage, 1);
  assert.equal(calls.length, 0);
  await app.handle('y');
  assert.equal(app.confirmAction.stage, 2);
  assert.equal(calls.length, 0);
  await app.handle('n');
  assert.equal(calls.length, 0);
  await app.handle('C', { shift: true });
  await app.handle('y');
  assert.equal(await app.handle('y'), false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, '/tea/test/center/cancellation/');
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(app.exitOutcome.type, 'login');

  let attempts = 0;
  const uncertain = new FeatureStore(makeClient(async () => { attempts++; throw new TypeError('socket closed'); }));
  await assert.rejects(uncertain.cancelTeacherAccount());
  assert.equal(uncertain.accountCancelWriteUncertain, true);
  await assert.rejects(uncertain.cancelTeacherAccount(), /结果未知/);
  assert.equal(attempts, 1);
});

test('explicit server logout is separate from local exit, confirmed once and never replayed when uncertain', async () => {
  const calls = [];
  const client = makeClient(async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ response: 'ok', data: {} }) };
  });
  const store = { client, classes: new Map(), subjects: [], user: '教师' };
  const removed = [];
  const app = new App(store);
  app.live = true; app.features = new FeatureStore(client); app.onChange = () => {};
  app.currentAccountUid = '71';
  app.accountsApi = { removeAccount: async uid => { removed.push(uid); return true; } };
  app.accountPicker = { items: [{ uid: '71', name: '当前教师' }], active: '71', index: 0 };
  app.handleAccountPicker('l');
  assert.equal(calls.length, 0);
  assert.equal(app.confirmAction.type, 'server-logout');
  await app.handle('n');
  assert.equal(calls.length, 0);
  app.handleAccountPicker('l');
  assert.equal(await app.handle('y'), false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, '/base/account/logout/');
  assert.equal(calls[0].options.method, 'GET');
  assert.deepEqual(removed, ['71']);
  assert.deepEqual(app.exitOutcome, { type: 'login' });

  let attempts = 0;
  const uncertain = new FeatureStore(makeClient(async () => { attempts++; throw new TypeError('socket closed'); }));
  await assert.rejects(uncertain.logoutTeacherSession(), /结果未知/);
  assert.equal(uncertain.logoutWriteUncertain, true);
  await assert.rejects(uncertain.logoutTeacherSession(), /不会再次请求/);
  assert.equal(attempts, 1);
});

test('school-wide module permissions are read on demand and remain distinct from classroom permissions', async () => {
  const calls = [];
  const client = makeClient(async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ response: 'ok', data: [{}, { modules: [{ module_id: 16, is_open: 1 }, { module_id: 18, is_open: 0 }] }] }) };
  });
  const features = new FeatureStore(client);
  const modules = await features.loadSchoolPermissions();
  assert.deepEqual(modules.map(item => [item.module_id, item.is_open]), [[16, 1], [18, 0]]);
  assert.equal(calls[0].url.origin, 'https://publicapi.5gzhike.com');
  assert.equal(calls[0].url.pathname, '/base/get_school_permisions/');
  assert.equal(calls[0].options.method, 'GET');
  const invalid = new FeatureStore(makeClient(async () => ({ ok: true, json: async () => ({ response: 'ok', data: { permission: [{ id: 10, status: 1 }] } }) })));
  await assert.rejects(invalid.loadSchoolPermissions(), /modules\/module_id\/is_open/);
});

test('account panel opens and closes the school module permission view without writes', async () => {
  const calls = [];
  const client = makeClient(async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ response: 'ok', data: {
      '1': { app_name: '教师端', modules: [{ module_id: 16, module_name: '文档预览', is_open: 1 }, { module_id: 18, is_open: 0 }] },
      '2': { app_name: '其他端', modules: [{ module_id: 99, module_name: '其他端模块', is_open: 1 }] },
    } }) };
  });
  const features = new FeatureStore(client);
  const app = new App({ client, classes: new Map(), subjects: [], user: '教师' });
  app.live = true; app.features = features; app.onChange = () => {};
  app.accountPicker = { items: [{ uid: '17', name: '教师' }], active: '17', index: 0 };
  await app.handleAccountPicker('p');
  assert.deepEqual(app.schoolPermissionView.rows, [{ moduleId: 16, name: '文档预览', isOpen: 1 }, { moduleId: 18, name: '', isOpen: 0 }]);
  for (const [width, height] of [[64, 22], [80, 24], [100, 30], [120, 36]]) {
    const output = app.render(width, height);
    assert.ok(output.split('\n').every(line => textWidth(line.replace(/\x1b\[[0-9;]*m/g, '')) <= width));
    assert.match(output, /文档预览/);
    assert.doesNotMatch(output, /其他端模块/);
  }
  await app.handleAccountPicker('b');
  assert.equal(app.schoolPermissionView, null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.method, 'GET');
});

test('teacher avatar upload uses the sign endpoint then separately confirms CDN registration', async () => {
  const calls = [];
  const client = makeClient(async (url, options) => {
    calls.push({ url, options });
    if (url.pathname === '/tea/oss/sign/') return { ok: true, json: async () => ({ response: 'ok', data: { host: 'https://bucket.oss-cn-beijing.aliyuncs.com', oss_cdn: 'https://file.5gzhike.com/', policy: 'policy', accessid: 'access', signature: 'sig', dir: 'tea/head/' } }) };
    return { ok: true, json: async () => ({ response: 'ok', data: {} }) };
  });
  const features = new FeatureStore(client);
  features.uploadTeacherHead = async file => { assert.equal(file, '/tmp/avatar.jpg'); return 'https://file.5gzhike.com/tea/head/avatar.jpg'; };
  const app = new App({ client, classes: new Map(), subjects: [], user: '教师' });
  app.live = true; app.features = features; app.onChange = () => {};
  await app.handle('H', { shift: true });
  for (const char of '/tmp/avatar.jpg') await app.handle(char);
  await app.handle('', { name: 'return' });
  assert.equal(calls.length, 0);
  assert.equal(app.confirmAction.type, 'profile-head-register');
  await app.handle('y');
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].options.body), { head_url: 'https://file.5gzhike.com/tea/head/avatar.jpg' });
  assert.equal(app.profileHeadUrl, 'https://file.5gzhike.com/tea/head/avatar.jpg');
});

test('pending avatar registration can be retried only after explicit confirmation without uploading again', async () => {
  const calls = [];
  const client = makeClient(async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ response: 'ok', data: {} }) };
  });
  const features = new FeatureStore(client);
  features.uploadTeacherHead = async () => { throw new Error('should not upload'); };
  const app = new App({ client, classes: new Map(), subjects: [], user: '教师' });
  app.live = true; app.features = features; app.onChange = () => {};
  app.profileHeadPendingUrl = 'https://file.5gzhike.com/tea/head/avatar.jpg';
  await app.handle('r');
  assert.equal(app.confirmAction.type, 'profile-head-register');
  assert.equal(calls.length, 0);
  await app.handle('n');
  assert.equal(app.confirmAction, null);
  await app.handle('r');
  await app.handle('y');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, '/base/mySetting/change_head/');
  assert.deepEqual(JSON.parse(calls[0].options.body), { head_url: app.profileHeadUrl });
});

test('teacher avatar registration locks after uncertain response and rejects non-CDN URLs', async () => {
  let calls = 0;
  const features = new FeatureStore(makeClient(async () => { calls++; throw new TypeError('socket closed'); }));
  await assert.rejects(features.registerTeacherHead('https://evil.example/avatar.png'));
  assert.equal(calls, 0);
  await assert.rejects(features.registerTeacherHead('https://file.5gzhike.com/avatar.png'));
  assert.equal(features.profileHeadWriteUncertain, true);
  await assert.rejects(features.registerTeacherHead('https://file.5gzhike.com/another.png'), /结果未知/);
  assert.equal(calls, 1);
});

test('teacher avatar upload failure is reported without retrying and preserves no registration action', async () => {
  const calls = [];
  const client = makeClient(async (url) => {
    calls.push(url.pathname);
    return { ok: true, json: async () => ({ response: 'ok', data: { host: 'https://bucket.oss-cn-beijing.aliyuncs.com', oss_cdn: 'https://file.5gzhike.com/', policy: 'policy', accessid: 'access', signature: 'sig', dir: 'tea/head/' } }) };
  });
  const features = new FeatureStore(client);
  features.uploadTeacherHead = async () => { calls.push('oss'); throw new Error('头像上传结果未知'); };
  const app = new App({ client, classes: new Map(), subjects: [], user: '教师' });
  app.live = true; app.features = features; app.onChange = () => {};
  await app.handle('H', { shift: true });
  for (const char of '/tmp/avatar.png') await app.handle(char);
  await app.handle('', { name: 'return' });
  assert.equal(calls.filter(item => item === 'oss').length, 1);
  assert.equal(app.confirmAction, null);
  assert.match(app.message, /结果未知/);
  await app.handle('r');
  assert.equal(calls.filter(item => item === 'oss').length, 1);
});
