'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { preferences } = require('../desktop/preferences');

const encryption = {
  isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from(value, 'utf8'),
  decryptString: value => Buffer.from(value).toString('utf8'),
};
const account = key => ({ key, store: { user: '教师' }, client: { uid: String(key).split(':')[1] || '71', sessionid: 's', uuid: 'u' } });
function tempState(raw) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fiveg-prefs-'));
  const file = path.join(dir, 'prefs.bin');
  if (raw !== undefined) fs.writeFileSync(file, Buffer.from(JSON.stringify(raw)));
  return { dir, file };
}

test('device class persists, prefills new accounts and stays out of the account list', async () => {
  const { dir, file } = tempState();
  try {
    const first = preferences({ file, encryption });
    await first.load();
    assert.deepEqual(first.device(), { classId: 0 });
    await first.setDevice({ classId: 20 });
    const second = preferences({ file, encryption });
    await second.load();
    assert.deepEqual(second.device(), { classId: 20 });
    await second.remember(account('10:71'));
    assert.deepEqual(second.get('10:71'), { autoStart: false, classId: 20, subjectId: 0, office: 'system' });
    assert.deepEqual(second.list(), [{ id: '10:71', name: '教师' }]);
    await second.set('10:71', { classId: 20, subjectId: 3, autoStart: true, office: 'wps' });
    const third = preferences({ file, encryption });
    await third.load();
    assert.deepEqual(third.get('10:71'), { autoStart: true, classId: 20, subjectId: 3, office: 'wps' });
    await third.forget('10:71');
    assert.deepEqual(third.list(), []);
    assert.deepEqual(third.device(), { classId: 20 });
    assert.equal(third.lookup('__device__'), undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('legacy account-only state loads and gains the device record on save', async () => {
  const legacy = [{ id: '10:72', name: '老账号', uid: '72', sessionid: 's', uuid: 'u', prefs: { autoStart: true, classId: 21, subjectId: 4, office: 'powerpoint' } }];
  const { dir, file } = tempState(legacy);
  try {
    const store = preferences({ file, encryption });
    await store.load();
    assert.deepEqual(store.device(), { classId: 0 });
    assert.deepEqual(store.get('10:72'), { autoStart: true, classId: 21, subjectId: 4, office: 'powerpoint' });
    await store.setDevice({ classId: 22 });
    const again = preferences({ file, encryption });
    await again.load();
    assert.deepEqual(again.device(), { classId: 22 });
    assert.deepEqual(again.get('10:72'), { autoStart: true, classId: 21, subjectId: 4, office: 'powerpoint' });
    // 已有账号保留自己的班级，不被设备级默认值覆盖。
    await again.remember(account('10:72'));
    assert.equal(again.get('10:72').classId, 21);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('auto-start stays off until both class and subject are valid and storage failures surface', async () => {
  const { dir, file } = tempState();
  try {
    const store = preferences({ file, encryption });
    await store.load();
    await store.remember(account('10:73'));
    await store.set('10:73', { autoStart: true, classId: 0, subjectId: 0 });
    assert.equal(store.get('10:73').autoStart, false);
    await store.set('10:73', { autoStart: true, classId: 20, subjectId: 0 });
    assert.equal(store.get('10:73').autoStart, false);
    await store.set('10:73', { autoStart: true, classId: 20, subjectId: 3 });
    assert.equal(store.get('10:73').autoStart, true);
    await assert.rejects(store.set('missing', { classId: 20 }), /请先保存当前账号/);
    const unavailable = preferences({ file: file + '.x', encryption: { ...encryption, isEncryptionAvailable: () => false } });
    await unavailable.load();
    await assert.rejects(unavailable.setDevice({ classId: 20 }), /安全存储/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});