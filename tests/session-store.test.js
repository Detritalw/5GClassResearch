'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { sessionPath, loadSession, saveSession, clearSession, accountsPath, loadAccounts, saveAccount, activateAccount, removeAccount } = require('../session-store');

test('session file persists only session credentials with private permissions', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '5g-session-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'session.json');
  await saveSession({ uid: 123, sessionid: 'opaque-session', uuid: 'device-id' }, file);
  assert.deepEqual(await loadSession(file), { uid: '123', sessionid: 'opaque-session', uuid: 'device-id' });
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.equal((await fs.stat(dir)).mode & 0o777, 0o700);
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /password/);
  await clearSession(file);
  assert.equal(await loadSession(file), null);
});

test('password credentials round-trip in private session and account files', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '5g-credentials-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'session.json');
  const account = { uid: '71', sessionid: 'opaque', uuid: 'device', username: '13800000000', password: 'secret' };
  await saveSession(account, file);
  assert.deepEqual(await loadSession(file), account);
  await saveAccount(account, file);
  const state = await loadAccounts(file);
  assert.equal(state.accounts[0].username, account.username);
  assert.equal(state.accounts[0].password, account.password);
  assert.equal((await fs.stat(accountsPath(file))).mode & 0o777, 0o600);
});

test('invalid session files are removed and default path follows XDG config', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '5g-session-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'bad.json');
  await fs.writeFile(file, '{');
  assert.equal(await loadSession(file), null);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  assert.equal(sessionPath({ XDG_CONFIG_HOME: '/tmp/user-config' }, '/home/test'), '/tmp/user-config/5g-class-tui/session.json');
});

test('multi-account store migrates legacy session, saves, activates and removes accounts', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '5g-accounts-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'session.json');
  const accounts = accountsPath(file);
  await saveSession({ uid: '100', sessionid: 'legacy', uuid: 'device-legacy' }, file);
  // 迁移：旧 session.json 自动成为第一个账号
  let state = await loadAccounts(file);
  assert.deepEqual(state.accounts.map(a => a.uid), ['100']);
  assert.equal(state.active, '100');

  await saveAccount({ uid: '200', sessionid: 'second', uuid: 'device-2', name: '李老师', schoolName: '示范学校' }, file);
  await saveAccount({ uid: '100', sessionid: 'legacy', uuid: 'device-legacy', name: '王老师' }, file);
  state = await loadAccounts(file);
  assert.deepEqual(state.accounts.map(a => a.uid).sort(), ['100', '200']);
  assert.equal(state.active, '100');
  assert.equal(state.accounts.find(a => a.uid === '100').name, '王老师');
  assert.equal((await fs.stat(accounts)).mode & 0o777, 0o600);

  await activateAccount('200', file);
  state = await loadAccounts(file);
  assert.equal(state.active, '200');
  assert.deepEqual(await loadSession(file), { uid: '200', sessionid: 'second', uuid: 'device-2' });

  // 重新登录同一账号时不丢失姓名/学校
  await saveAccount({ uid: '200', sessionid: 'second-rotated', uuid: 'device-2' }, file);
  state = await loadAccounts(file);
  assert.equal(state.accounts.find(a => a.uid === '200').name, '李老师');
  assert.equal(state.accounts.find(a => a.uid === '200').schoolName, '示范学校');

  assert.equal(await removeAccount('100', file), true);
  assert.equal(await removeAccount('404', file), false);
  state = await loadAccounts(file);
  assert.deepEqual(state.accounts.map(a => a.uid), ['200']);
  // 移除当前账号后回落到剩余账号
  await removeAccount('200', file);
  assert.equal(await loadSession(file), null);
  assert.equal((await loadAccounts(file)).accounts.length, 0);
});
