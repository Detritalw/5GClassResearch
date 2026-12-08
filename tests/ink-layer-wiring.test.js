'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const read = name => readFileSync(join(root, name), 'utf8');

test('the main process owns layer selection, failure detection and native forwarding', () => {
  const main = read('desktop/main.js');
  assert.match(main, /const inkFallback = createInkFallback\(\{ platform: process\.platform/);
  assert.match(main, /nativeInkAvailability\(dir\)/);
  assert.match(main, /inkLayer: layer\.layer/);
  assert.match(main, /inkLayerLabel: layer\.label/);
  assert.match(main, /inkLayerMessage: layer\.message/);
  assert.match(main, /inkLayerNotice: layer\.notice/);
  assert.match(main, /inkManualLayer: layer\.manual/);
  assert.match(main, /inkLayerAvailable: layer\.availability/);
  assert.match(main, /did-fail-load/);
  assert.match(main, /render-process-gone/);
  assert.match(main, /'unresponsive'/);
  assert.match(main, /load-timeout/);
  assert.match(main, /failElectron\('bounds'\)/);
  assert.match(main, /failElectron\('hidden'\)/);
  assert.match(main, /instance = createNativeInk\(\{/);
  assert.match(main, /bounds,/);
  assert.match(main, /helper: inkAssets\.helper/);
  assert.match(main, /ink:native-stroke/);
  assert.match(main, /ink:native-erase/);
  assert.match(main, /ink:native-ready/);
  assert.match(main, /ipcMain\.handle\('ink:layer'/);
  assert.match(main, /ipcMain\.handle\('ink:native-render'/);
  assert.match(main, /const plan = buildOfficePenPlan\(\{ app: slide\?\.app \|\| officePen\.target, action \}\)/);
  assert.match(main, /return applyOfficePen\(\{ plan, scriptPath: inkAssets\.officeScript/);
  assert.match(main, /if \(command\.type === 'undo'\) nativeInk\.undo\(\);/);
  assert.match(main, /nativeInk\.clear\(page\)/);
});

test('the preload bridge exposes native strokes, rendering and manual layers', () => {
  const preload = read('desktop/preload.js');
  assert.match(preload, /setInkLayer: layer => ipcRenderer\.invoke\('ink:layer', layer\)/);
  assert.match(preload, /renderInk: \(page, strokes\) => ipcRenderer\.invoke\('ink:native-render'/);
  assert.match(preload, /onInkNativeStroke:/);
  assert.match(preload, /onInkNativeErase:/);
  assert.match(preload, /onInkNativeReady:/);
});

test('the renderer merges native events and shows the active layer and notice', () => {
  const overlay = read('web/ink-overlay.tsx');
  assert.match(overlay, /mergeNativeStroke/);
  assert.match(overlay, /eraseNativeStrokes/);
  assert.match(overlay, /onInkNativeStroke/);
  assert.match(overlay, /onInkNativeErase/);
  assert.match(overlay, /data-ink-layer=\{state\.inkLayer \|\| 'electron'\}/);
  assert.match(overlay, /ink-layer-status/);
  const toolbar = read('web/presentation-toolbar.tsx');
  assert.match(toolbar, /setInkLayer\?\.\(value\)/);
  assert.match(toolbar, /layer: inkLayer/);
  assert.match(toolbar, /layerMessage: inkLayerMessage/);
  assert.match(toolbar, /layerNotice: inkLayerNotice/);
  const bubble = read('web/tool-bubble.tsx');
  assert.match(bubble, /批注层：/);
  assert.match(bubble, /原生层/);
  assert.match(bubble, /Office 画笔/);
  assert.match(bubble, /ink-layer-notice/);
  assert.match(read('web/desktop-ui.tsx'), /onInkNativeStroke\?/);
});
