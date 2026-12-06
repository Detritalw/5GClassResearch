'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { buildSync } = require('esbuild');
const { inkDraftStorage, registerInkDraftIPC } = require('../desktop/ink-draft-storage');
const { prepareInkWindow, switchInkAsset } = require('../desktop/ink-transition');

const bundled = buildSync({ stdin: { contents: "export { InkSyncController, inkDraftKey } from './web/ink-sync-controller'; export { inkDraftAdapter } from './web/ink-draft-adapter';", resolveDir: path.join(__dirname, '..'), loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0].text;
const moduleObject = { exports: {} }; new Function('module', 'exports', 'require', bundled)(moduleObject, moduleObject.exports, require);
const { InkSyncController, inkDraftKey, inkDraftAdapter } = moduleObject.exports;
const testKey = crypto.createHash('sha256').update('integration-only-test-key').digest();
const encryption = {
  isEncryptionAvailable: () => true,
  encryptString(value) { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', testKey, iv); const body = Buffer.concat([c.update(value, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), body]); },
  decryptString(data) { const c = crypto.createDecipheriv('aes-256-gcm', testKey, data.subarray(0, 12)); c.setAuthTag(data.subarray(12, 28)); return Buffer.concat([c.update(data.subarray(28)), c.final()]).toString('utf8'); },
};
const a = { account: 'test:teacher', key: 0, lessonId: 100, handout: 500, materialId: 900 };
const b = { account: 'test:teacher', key: 1, lessonId: 100, handout: 501, materialId: 901 };
const scopeFor = asset => [asset.account, asset.lessonId, asset.handout, asset.materialId].join('/');
function boundary(directory) {
  const ipc = new EventEmitter(); let asset = a;
  const frame = { url: 'http://127.0.0.1:11987/?desktop=ink' }, sender = new EventEmitter(); sender.mainFrame = frame;
  const win = new EventEmitter(); win.webContents = sender; win.isDestroyed = () => false; win.setIgnoreMouseEvents = ignore => { win.ignoring = ignore; };
  sender.isLoading = () => false; sender.send = (channel, ...args) => sender.emit(channel, {}, ...args);
  const store = inkDraftStorage({ directory, encryption });
  registerInkDraftIPC(ipc, { getWindows: () => [sender], getOrigin: () => 'http://127.0.0.1:11987', getAsset: () => asset, getStorage: () => store });
  let bridge;
  const renderer = { on: (channel, cb) => sender.on(channel, cb), removeListener: (channel, cb) => sender.removeListener(channel, cb), sendSync: (channel, ...args) => { const event = { sender, senderFrame: frame }; ipc.emit(channel, event, ...args); return event.returnValue; }, send: (channel, ...args) => ipc.emit(channel, { sender, senderFrame: frame }, ...args) };
  vm.runInNewContext(readFileSync(path.join(__dirname, '../desktop/preload.js'), 'utf8'), { require: name => { assert.equal(name, 'electron'); return { contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } }, ipcRenderer: renderer }; } });
  return { ipc, bridge, win, setAsset: next => { asset = next; } };
}
function createController(bridge, asset, request) {
  let pages = {}, status = '';
  const controller = new InkSyncController({ key: asset.key, scope: scopeFor(asset), objectId: asset.handout, materialId: asset.materialId, lessonId: asset.lessonId, writable: true, storage: inkDraftAdapter(bridge), request, onPages: value => { pages = value; }, onStatus: value => { status = value; } });
  return { controller, get pages() { return pages; }, get status() { return status; } };
}
async function restarted(mode, directory) {
  const env = boundary(directory); let saves = 0;
  const request = async path => { if (path.endsWith('draw-state')) return { draw_data: {} }; saves++; throw { status: 502, uncertain: true }; };
  const state = createController(env.bridge, a, request); await state.controller.start();
  if (mode !== 'read') {
    state.controller.update({ 1: [{ id: 1, color: '#ff0000', width: 5, points: [{ x: 0.2, y: 0.3 }] }] });
    if (mode === 'uncertain') await state.controller.save();
  } else await state.controller.save();
  const output = { status: state.status, pages: state.pages, saves }; state.controller.close(); process.stdout.write(JSON.stringify(output));
}
if (['unsaved', 'uncertain', 'read'].includes(process.argv[2])) {
  restarted(process.argv[2], process.argv[3]).catch(error => { console.error(error); process.exitCode = 1; });
} else {
  test('renderer adapter through real preload and IPC restores drafts across process restarts', () => {
    for (const mode of ['unsaved', 'uncertain']) {
      const directory = mkdtempSync(path.join(process.env.FIVEG_TEST_TMP || tmpdir(), 'ink-path-'));
      try {
        const run = value => JSON.parse(execFileSync(process.execPath, [__filename, value, directory], { encoding: 'utf8' }));
        const written = run(mode); assert.equal(written.status, mode === 'unsaved' ? 'pending' : 'uncertain'); assert.equal(written.saves, mode === 'unsaved' ? 0 : 1);
        const restored = run('read'); assert.equal(restored.saves, mode === 'unsaved' ? 1 : 0); assert.equal(restored.status, 'uncertain'); assert.deepEqual(restored.pages[1][0].points[0], { x: 0.2, y: 0.3 });
      } finally { rmSync(directory, { recursive: true, force: true }); }
    }
  });
  test('switch retains A authorization until renderer flush finishes, then rejects A', async () => {
    const directory = mkdtempSync(path.join(process.env.FIVEG_TEST_TMP || tmpdir(), 'ink-path-'));
    try {
      const env = boundary(directory); let beforeFinish, release;
      const request = async () => ({ draw_data: {} }); const state = createController(env.bridge, a, request); await state.controller.start();
      env.bridge.onInkPrepare(id => { state.controller.update({ 1: [{ id: 8, color: '#ff0000', width: 5, points: [{ x: 0.4, y: 0.6 }] }] }); beforeFinish = state.controller.flushDraft(); release = () => env.bridge.inkPrepared(id, beforeFinish); });
      const events = [];
      const changing = switchInkAsset({ candidate: b, currentWindow: env.win, ipcMain: env.ipc, active: true, clearMonitor: () => events.push('clear'), resetInk: () => events.push('destroy'), activate: value => { events.push('activate'); env.setAsset(value); } });
      assert.equal(env.win.ignoring, true); assert.deepEqual(events, []); assert.equal(beforeFinish, true); assert.ok(env.bridge.getInkDraft(inkDraftKey(scopeFor(a), a.key)));
      release(); await changing; assert.deepEqual(events, ['clear', 'destroy', 'activate']);
      assert.throws(() => env.bridge.getInkDraft(inkDraftKey(scopeFor(a), a.key)), /不能访问/);
      env.setAsset(a); assert.match(env.bridge.getInkDraft(inkDraftKey(scopeFor(a), a.key)), /page_1/); state.controller.close();
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
  test('loading ink window does not permit a switch without a flush', async () => {
    const directory = mkdtempSync(path.join(process.env.FIVEG_TEST_TMP || tmpdir(), 'ink-path-'));
    try { const env = boundary(directory); env.win.webContents.isLoading = () => true; await assert.rejects(prepareInkWindow(env.win, env.ipc, true, 20), /尚未就绪/); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  });
  test('failed renderer flush keeps the old window usable', async () => {
    const directory = mkdtempSync(path.join(process.env.FIVEG_TEST_TMP || tmpdir(), 'ink-path-'));
    try { const env = boundary(directory); env.bridge.onInkPrepare(id => env.bridge.inkPrepared(id, false)); await assert.rejects(prepareInkWindow(env.win, env.ipc, true, 500), /保存失败/); assert.equal(env.win.ignoring, false); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  });
}
