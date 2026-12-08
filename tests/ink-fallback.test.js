'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createInkFallback, LAYER_LABELS, OFFICE_NOTICE, MANUAL_PEN,
} = require('../desktop/ink-fallback');

const windows = () => createInkFallback({ platform: 'win32' });

test('a healthy Electron overlay stays selected and never auto-switches', () => {
  const fallback = windows();
  let state = fallback.setActive(true);
  assert.equal(state.layer, 'electron');
  assert.equal(state.label, LAYER_LABELS.electron);
  assert.equal(state.reason, '');
  assert.equal(state.officeInk, false);

  state = fallback.electronReady();
  assert.equal(state.layer, 'electron');
  state = fallback.setActive(false);
  state = fallback.setActive(true);
  assert.equal(state.layer, 'electron');
  assert.deepEqual(state.availability, { electron: true, native: true, office: true });
});

test('a hard Electron overlay failure selects the Windows native layer', () => {
  const fallback = windows();
  fallback.setActive(true);
  for (const reason of ['load', 'load-timeout', 'crash', 'unresponsive', 'hidden', 'bounds']) {
    const state = createInkFallback({ platform: 'win32' });
    state.setActive(true);
    const next = state.electronFailed(reason);
    assert.equal(next.layer, 'native', reason);
    assert.equal(next.reason, reason);
    assert.match(next.message, /已切换到Windows 原生层/);
    assert.equal(next.officeInk, false);
    assert.equal(next.availability.electron, false);
  }
  const state = fallback.electronFailed('crash');
  assert.equal(state.layer, 'native');
  assert.equal(state.reason, 'crash');
  assert.ok(state.message.includes('透明批注层已崩溃'));
});

test('a native failure selects the Office pen and exposes the non-sync notice', () => {
  for (const reason of ['ready-timeout', 'native-exit', 'native-heartbeat', 'native-spawn', 'native-error']) {
    const fallback = windows();
    fallback.setActive(true);
    fallback.electronFailed('crash');
    const state = fallback.nativeFailed(reason);
    assert.equal(state.layer, 'office', reason);
    assert.equal(state.reason, reason);
    assert.equal(state.officeInk, true);
    assert.equal(state.notice, OFFICE_NOTICE);
    assert.ok(state.message.includes(OFFICE_NOTICE));
  }
});

test('a total automation failure shows the manual pen instruction', () => {
  const fallback = windows();
  fallback.setActive(true);
  fallback.electronFailed('crash');
  fallback.nativeFailed('native-exit');
  const state = fallback.officeFailed();
  assert.equal(state.layer, 'none');
  assert.equal(state.label, LAYER_LABELS.none);
  assert.equal(state.reason, 'office-unavailable');
  assert.equal(state.officeInk, false);
  assert.ok(state.message.includes(MANUAL_PEN));
  assert.equal(state.notice, MANUAL_PEN);
});

test('a manual toolbar choice forces an available layer and survives reactivation', () => {
  const fallback = windows();
  fallback.setActive(true);
  fallback.electronFailed('crash');
  assert.equal(fallback.snapshot().layer, 'native');

  let state = fallback.manual('electron');
  assert.equal(state.layer, 'electron');
  assert.equal(state.reason, 'manual');
  assert.equal(state.manual, 'electron');

  state = fallback.setActive(false);
  assert.equal(state.layer, 'none');
  assert.equal(state.manual, 'electron');
  state = fallback.setActive(true);
  assert.equal(state.layer, 'electron', 'manual layer survives a disable/enable cycle');

  state = fallback.manual('auto');
  assert.equal(state.manual, 'auto');
  assert.equal(state.layer, 'electron', 'auto keeps the healthy Electron layer');
});

test('manual selection falls back when the requested layer is unavailable', () => {
  const fallback = createInkFallback({ platform: 'linux' });
  fallback.setActive(true);
  const state = fallback.manual('native');
  assert.equal(state.manual, 'native');
  assert.equal(state.layer, 'electron', 'the working Electron layer stays in use');
  assert.equal(state.reason, 'native-unavailable');
  assert.ok(state.message.includes('当前系统没有可用的原生批注程序'));
});

test('non-Windows hosts never advertise native or Office layers', () => {
  const fallback = createInkFallback({ platform: 'linux' });
  let state = fallback.setActive(true);
  assert.equal(state.layer, 'electron');
  state = fallback.electronFailed('crash');
  assert.equal(state.layer, 'none');
  assert.equal(state.availability.native, false);
  assert.equal(state.availability.office, false);
  assert.ok(state.message.includes(MANUAL_PEN));
});

test('availability can be lowered before activation and blocks an unavailable layer', () => {
  const fallback = createInkFallback({ platform: 'win32', availability: { native: false, office: false } });
  let state = fallback.setActive(true);
  assert.equal(state.layer, 'electron');
  state = fallback.electronFailed('load');
  assert.equal(state.layer, 'none');
  assert.equal(state.reason, 'load');
  assert.ok(state.message.includes(MANUAL_PEN));
});

test('office readiness clears the manual instruction and restores the notice', () => {
  const fallback = windows();
  fallback.setActive(true);
  fallback.electronFailed('crash');
  fallback.nativeFailed('native-exit');
  let state = fallback.officeFailed();
  assert.equal(state.layer, 'none');
  state = fallback.manual('office');
  assert.equal(state.layer, 'office');
  state = fallback.officeReady();
  assert.equal(state.layer, 'office');
  assert.equal(state.reason, 'office-ready');
  assert.equal(state.notice, OFFICE_NOTICE);
  assert.equal(state.officeInk, true);
  state = fallback.setActive(false);
  assert.equal(state.layer, 'none');
  assert.equal(state.notice, '');
});
