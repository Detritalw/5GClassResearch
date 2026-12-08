'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, readFileSync, readdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { buildSync } = require('esbuild');
const { inkDraftStorage, registerInkDraftIPC } = require('../desktop/ink-draft-storage');

const bundled = buildSync({
  stdin: {
    contents: "export { InkSyncController, inkDraftKey } from './web/ink-sync-controller'; export { inkDraftAdapter } from './web/ink-draft-adapter'; export { mergeNativeStroke, eraseNativeStrokes } from './web/ink-native-events';",
    resolveDir: path.join(__dirname, '..'),
    loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'cjs', write: false,
}).outputFiles[0].text;
const moduleObject = { exports: {} };
new Function('module', 'exports', 'require', bundled)(moduleObject, moduleObject.exports, require);
const { InkSyncController, inkDraftKey, inkDraftAdapter, mergeNativeStroke, eraseNativeStrokes } = moduleObject.exports;
const { renderCommand } = require('../desktop/ink-native-protocol');

const testKey = crypto.createHash('sha256').update('native-sync-integration-key').digest();
const encryption = {
  isEncryptionAvailable: () => true,
  encryptString(value) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', testKey, iv);
    const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  },
  decryptString(data) {
    const cipher = crypto.createDecipheriv('aes-256-gcm', testKey, data.subarray(0, 12));
    cipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8');
  },
};
const asset = { account: 'test:teacher', key: 0, lessonId: 100, handout: 500, materialId: 900 };
const scope = [asset.account, asset.lessonId, asset.handout, asset.materialId].join('/');

function boundary(directory) {
  const ipc = new EventEmitter();
  const frame = { url: 'http://127.0.0.1:11987/?desktop=ink' };
  const sender = new EventEmitter();
  sender.mainFrame = frame;
  const store = inkDraftStorage({ directory, encryption });
  registerInkDraftIPC(ipc, { getWindows: () => [sender], getOrigin: () => 'http://127.0.0.1:11987', getAsset: () => asset, getStorage: () => store });
  let bridge;
  const renderer = {
    on: (channel, cb) => sender.on(channel, cb),
    removeListener: (channel, cb) => sender.removeListener(channel, cb),
    sendSync: (channel, ...args) => {
      const event = { sender, senderFrame: frame };
      ipc.emit(channel, event, ...args);
      return event.returnValue;
    },
    send: (channel, ...args) => ipc.emit(channel, { sender, senderFrame: frame }, ...args),
  };
  vm.runInNewContext(readFileSync(path.join(__dirname, '../desktop/preload.js'), 'utf8'), {
    require: name => {
      assert.equal(name, 'electron');
      return {
        contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
        ipcRenderer: renderer,
      };
    },
  });
  return { bridge, sender };
}

function controllerFor(bridge, request) {
  let pages = {};
  let status = '';
  const controller = new InkSyncController({
    key: asset.key, scope, objectId: asset.handout, materialId: asset.materialId, lessonId: asset.lessonId,
    writable: true, storage: inkDraftAdapter(bridge), request,
    onPages: value => { pages = value; },
    onStatus: value => { status = value; },
  });
  return {
    controller,
    update(next) { pages = next; controller.update(next); },
    get pages() { return pages; },
    get status() { return status; },
  };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('a native stroke joins the page model, draft and merged draw-save', async () => {
  const directory = mkdtempSync(path.join(process.env.FIVEG_TEST_TMP || tmpdir(), 'native-sync-'));
  try {
    const env = boundary(directory);
    const requests = [];
    const baseline = [[{ x: 219.5, y: 123.5, c: '#112233', w: 2195, h: 1235, s: 5 }]];
    const request = async (requestPath, body) => {
      requests.push({ path: requestPath, body });
      if (requestPath.endsWith('draw-state')) return { draw_data: { page_1: baseline } };
      return { draw_data: body.draw_data };
    };
    const state = controllerFor(env.bridge, request);
    await state.controller.start();
    assert.equal(state.status, 'synced');
    // The loaded baseline is deserialized with negative local ids and still
    // reaches the helper with a valid render id.
    const baselineRender = JSON.parse(renderCommand(1, state.pages[1]));
    assert.deepEqual(baselineRender.strokes.map(stroke => stroke.id), [-1]);

    // The shipped overlay subscription: preload event -> merge helper -> controller.update.
    env.bridge.onInkNativeStroke((event) => {
      const next = mergeNativeStroke(state.pages, event, 1);
      if (next && next !== state.pages) state.update(next);
    });
    env.sender.emit('ink:native-stroke', {}, {
      page: 2, id: 77, color: '#00ff00', width: 4,
      points: [{ x: 0.5, y: 0.5 }, { x: 1, y: 1.25 }],
    });

    assert.deepEqual(state.pages[2], [{
      id: 77, color: '#00ff00', width: 4,
      points: [{ x: 0.5, y: 0.5 }, { x: 1, y: 1 }],
    }]);
    assert.ok(state.pages[1], 'the remote baseline page is retained');

    const draft = JSON.parse(env.bridge.getInkDraft(inkDraftKey(scope, asset.key)));
    assert.equal(draft.base.page_1.length, 1);
    assert.equal(draft.data.page_2.length, 1);
    assert.equal(draft.data.page_2[0][0].c, '#00ff00');
    assert.equal(draft.data.page_2[0][0].x, 1097.5);
    for (const name of readdirSync(directory)) {
      const bytes = readFileSync(path.join(directory, name));
      assert.ok(!bytes.includes('page_2'), 'the draft is encrypted on disk');
      assert.ok(!bytes.includes('#00ff00'), 'stroke color is encrypted on disk');
    }

    // Render ids are page positions, so a baseline/draft stroke with any local
    // id still reaches the helper.
    const beforeSave = JSON.parse(renderCommand(2, state.pages[2]));
    assert.equal(beforeSave.strokes[0].id, -1, 'render ignores the model id and uses the page position');

    // A real draw, then the 5-second autosave. The save response deserializes
    // the page and renumbers every stroke.
    await state.controller.save();
    const first = requests.find(item => item.path.endsWith('draw-save'));
    assert.ok(first, 'a draw-save is sent once a baseline exists');
    assert.equal(first.body.base.page_1[0][0].x, 219.5, 'the save carries the baseline for merge');
    assert.equal(first.body.draw_data.page_1.length, 1, 'the remote baseline page survives the merged save');
    assert.equal(first.body.draw_data.page_2.length, 1, 'the native stroke is saved');
    assert.ok(state.pages[2][0].id < 0, 'the saved page is deserialized with local ids');

    // The helper erases the stroke it rendered before the save round-trip. It
    // echoes the last render id, a page position, which still identifies the
    // stroke after renumbering.
    const afterSave = JSON.parse(renderCommand(2, state.pages[2]));
    assert.equal(afterSave.strokes.length, 1, 'the saved stroke still reaches the helper');
    assert.equal(afterSave.strokes[0].id, -1);
    const erased = eraseNativeStrokes(state.pages, { page: 2, ids: [afterSave.strokes[0].id] }, 1);
    assert.deepEqual(erased[2], [], 'the erase removes the stroke without a re-render');
    state.update(erased);
    await state.controller.save();
    const cleared = requests.filter(item => item.path.endsWith('draw-save')).at(-1);
    assert.deepEqual(cleared.body.draw_data.page_2, []);
    assert.equal(state.status, 'synced');

    env.sender.emit('ink:native-stroke', {}, { page: 2, id: 78, color: '#abcdef', width: 3, points: [{ x: 0.3, y: 0.6 }] });
    assert.equal(state.pages[2].length, 1);
    await state.controller.save();
    const saved = requests.filter(item => item.path.endsWith('draw-save')).at(-1);
    assert.equal(saved.body.draw_data.page_1.length, 1, 'the remote page survives the merged save');
    assert.equal(saved.body.draw_data.page_2.length, 1);
    assert.equal(saved.body.draw_data.page_2[0][0].c, '#abcdef');
    state.controller.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a native stroke stays local when the baseline read fails', async () => {
  const directory = mkdtempSync(path.join(process.env.FIVEG_TEST_TMP || tmpdir(), 'native-sync-'));
  try {
    const env = boundary(directory);
    let saves = 0;
    const request = async requestPath => {
      if (requestPath.endsWith('draw-state')) throw new Error('baseline unavailable');
      saves++;
      return { draw_data: {} };
    };
    const state = controllerFor(env.bridge, request);
    await state.controller.start();
    assert.equal(state.status, 'error');
    assert.equal(state.controller.readFailed(), true);
    assert.equal(state.controller.canEdit(), true, 'editing stays enabled without a baseline');

    env.bridge.onInkNativeStroke((event) => {
      const next = mergeNativeStroke(state.pages, event, 1);
      if (next && next !== state.pages) state.update(next);
    });
    env.sender.emit('ink:native-stroke', {}, { page: 3, id: 5, color: '#123456', width: 6, points: [{ x: 0.2, y: 0.4 }] });

    assert.deepEqual(state.pages[3], [{ id: 5, color: '#123456', width: 6, points: [{ x: 0.2, y: 0.4 }] }]);
    assert.equal(state.controller.canEdit(), true);
    const draft = JSON.parse(env.bridge.getInkDraft(inkDraftKey(scope, asset.key)));
    assert.equal(draft.base, null, 'the draft records that no baseline was available');
    assert.equal(draft.data.page_3.length, 1);
    assert.equal(draft.data.page_3[0][0].c, '#123456');

    await state.controller.save();
    await tick();
    assert.equal(saves, 0, 'no draw-save without a real baseline');
    assert.equal(state.status, 'error');
    assert.equal(state.controller.canEdit(), true);
    state.controller.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
