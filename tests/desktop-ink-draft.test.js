'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, readdirSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { buildSync } = require('esbuild');
const { inkDraftStorage, validInkDraftKey, registerInkDraftIPC } = require('../desktop/ink-draft-storage');

const key = crypto.createHash('sha256').update('test-only-key').digest();
const encryption = {
  isEncryptionAvailable: () => true,
  encryptString(value) { const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv); const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), body]); },
  decryptString(bytes) { const decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)); decipher.setAuthTag(bytes.subarray(12, 28)); return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'); },
};
const result = buildSync({ entryPoints: [join(__dirname, '../web/ink-sync-controller.ts')], bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0].text;
const mod = { exports: {} }; new Function('module', 'exports', 'require', result)(mod, mod.exports, require);
const { InkSyncController, inkDraftKey } = mod.exports;
const asset = { account: 'teacher:1', key: 0, lessonId: 100, handout: 500, materialId: 900 };
const scope = [asset.account, asset.lessonId, asset.handout, asset.materialId].join('/');

async function child(mode, directory) {
  let status = '', pages = {}, saves = 0;
  const store = inkDraftStorage({ directory, encryption });
  const controller = new InkSyncController({ key: 0, scope, objectId: 500, materialId: 900, lessonId: 100, writable: true, storage: store,
    request: async (path) => { if (path.endsWith('draw-state')) return { draw_data: {} }; saves++; throw { uncertain: true, status: 502 }; },
    onPages: p => { pages = p; }, onStatus: s => { status = s; },
  });
  await controller.start();
  if (mode === 'write') { controller.update({ 1: [{ id: 1, color: '#ff0000', width: 5, points: [{ x: 0.2, y: 0.3 }] }] }); await controller.save(); }
  else await controller.save();
  const output = { status, pages, saves };
  controller.close();
  process.stdout.write(JSON.stringify(output));
}
if (process.argv[2] === 'write' || process.argv[2] === 'read') {
  child(process.argv[2], process.argv[3]).catch(error => { console.error(error); process.exitCode = 1; });
} else {
  test('encrypted drafts and unknown-result marker survive process restart', () => {
    const directory = mkdtempSync(join(process.env.FIVEG_TEST_TMP || tmpdir(), 'fiveg-ink-test-'));
    try {
      const run = mode => JSON.parse(execFileSync(process.execPath, [__filename, mode, directory], { encoding: 'utf8' }));
      const first = run('write'); assert.equal(first.status, 'uncertain'); assert.equal(first.saves, 1);
      const files = readdirSync(directory); assert.equal(files.length, 2);
      for (const file of files) { const bytes = readFileSync(join(directory, file)); assert.equal(bytes.includes(Buffer.from('#ff0000')), false); assert.match(file, /^[a-f0-9]{64}\.bin$/); }
      const restored = run('read'); assert.equal(restored.status, 'uncertain'); assert.equal(restored.saves, 0);
      assert.equal(restored.pages[1].length, 1); assert.deepEqual(restored.pages[1][0].points[0], { x: 0.2, y: 0.3 });
      assert.deepEqual(inkDraftStorage({ directory, encryption }).getItem(inkDraftKey(scope, 0) + ':uncertain'), '1');
      assert.deepEqual(inkDraftStorage({ directory, encryption }).getItem(inkDraftKey('different/100/500/900', 0)), null);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
  test('draft keys match only current account, classroom, material and exact marker', () => {
    const draft = inkDraftKey(scope, 0);
    assert.equal(validInkDraftKey(draft, asset), true); assert.equal(validInkDraftKey(draft + ':uncertain', asset), true);
    for (const wrong of [{ ...asset, account: 'teacher:2' }, { ...asset, key: 1 }, { ...asset, handout: 501 }, { ...asset, materialId: 901 }, { ...asset, lessonId: 101 }]) assert.equal(validInkDraftKey(draft, wrong), false);
    assert.equal(validInkDraftKey(draft + ':extra', asset), false); assert.equal(validInkDraftKey('../vault', asset), false);
  });
  test('actual IPC handler restricts sender, frame, origin and courseware', () => {
    let handler; const data = new Map();
    const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
    const frame = { url: 'http://127.0.0.1:1234/?desktop=1' }, sender = { mainFrame: frame };
    registerInkDraftIPC({ on: (_channel, fn) => { handler = fn; } }, { getWindows: () => [sender], getOrigin: () => 'http://127.0.0.1:1234', getAsset: () => asset, getStorage: () => storage });
    const invoke = (event, op, k, value) => { handler(event, op, k, value); return event.returnValue; };
    const draft = inkDraftKey(scope, 0), event = () => ({ sender, senderFrame: frame });
    assert.deepEqual(invoke(event(), 'set', draft, 'saved'), { value: null });
    assert.deepEqual(invoke(event(), 'get', draft), { value: 'saved' });
    assert.ok(invoke({ sender: {}, senderFrame: frame }, 'get', draft).error);
    assert.ok(invoke({ sender, senderFrame: { url: frame.url } }, 'get', draft).error);
    frame.url = 'http://127.0.0.1:9999/'; assert.ok(invoke(event(), 'get', draft).error); frame.url = 'http://127.0.0.1:1234/';
    assert.ok(invoke(event(), 'get', inkDraftKey('other/100/500/900', 0)).error);
    assert.deepEqual(invoke(event(), 'remove', draft), { value: null });
    assert.deepEqual(invoke(event(), 'get', draft), { value: null });
  });
  test('preload exposes actual synchronous draft operations through the registered handler', () => {
    let handler, bridge;
    const frame = { url: 'http://127.0.0.1:1234/' }, sender = { mainFrame: frame }, data = new Map();
    const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
    registerInkDraftIPC({ on: (_channel, fn) => { handler = fn; } }, { getWindows: () => [sender], getOrigin: () => 'http://127.0.0.1:1234', getAsset: () => asset, getStorage: () => storage });
    const electron = { contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } }, ipcRenderer: { sendSync: (_channel, ...args) => { const event = { sender, senderFrame: frame }; handler(event, ...args); return event.returnValue; } } };
    vm.runInNewContext(readFileSync(join(__dirname, '../desktop/preload.js'), 'utf8'), { require: name => { assert.equal(name, 'electron'); return electron; } });
    const draft = inkDraftKey(scope, 0);
    bridge.setInkDraft(draft, 'draft'); assert.equal(bridge.getInkDraft(draft), 'draft'); bridge.removeInkDraft(draft); assert.equal(bridge.getInkDraft(draft), null);
    assert.throws(() => bridge.getInkDraft(inkDraftKey('other/100/500/900', 0)), /不能访问/);
  });
  test('unavailable encryption is surfaced without writing plaintext', () => {
    const directory = mkdtempSync(join(process.env.FIVEG_TEST_TMP || tmpdir(), 'fiveg-ink-test-'));
    try {
      const storage = inkDraftStorage({ directory, encryption: { ...encryption, isEncryptionAvailable: () => false } });
      assert.throws(() => storage.setItem('key', 'secret'), /安全存储不可用/); assert.deepEqual(readdirSync(directory), []);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
}
