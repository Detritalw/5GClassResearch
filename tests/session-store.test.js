'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { sessionPath, loadSession, saveSession, clearSession } = require('../session-store');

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

test('invalid session files are removed and default path follows XDG config', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '5g-session-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'bad.json');
  await fs.writeFile(file, '{');
  assert.equal(await loadSession(file), null);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  assert.equal(sessionPath({ XDG_CONFIG_HOME: '/tmp/user-config' }, '/home/test'), '/tmp/user-config/5g-class-tui/session.json');
});
