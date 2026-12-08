// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

// Pure layer selection for the desktop annotation stack. This module owns no
// windows or processes; main.js applies the selected layer.
const LAYERS = ['electron', 'native', 'office', 'none'];
const LAYER_LABELS = {
  electron: 'Electron 覆盖层',
  native: 'Windows 原生层',
  office: 'Office 自带画笔',
  none: '批注层不可用',
};
const MANUAL_PEN = '请在放映窗口手动按 Ctrl+P 使用 Office 画笔，按 Ctrl+A 恢复箭头。';
const OFFICE_NOTICE = 'Office 自带画笔的笔迹由 PowerPoint/WPS 管理，不会写入课堂批注数据。';
const FAILURE_TEXT = {
  'load': '透明批注层加载失败',
  'load-timeout': '透明批注层加载超时',
  'crash': '透明批注层已崩溃',
  'unresponsive': '透明批注层无响应',
  'hidden': '透明批注层未能显示',
  'bounds': '透明批注层位置异常',
  'ready-timeout': '原生批注层未就绪',
  'native-exit': '原生批注层已退出',
  'native-heartbeat': '原生批注层无响应',
  'native-spawn': '原生批注层无法启动',
  'native-error': '原生批注层报告错误',
  'native-unavailable': '当前系统没有可用的原生批注程序',
  'office-unavailable': 'Office 画笔未能启用',
};

const label = layer => LAYER_LABELS[layer] || LAYER_LABELS.none;
const failureText = reason => FAILURE_TEXT[reason] || '批注层不可用';

function createInkFallback({ platform = process.platform, availability = {} } = {}) {
  const win32 = platform === 'win32';
  const state = {
    active: false,
    layer: 'electron',
    reason: '',
    message: '',
    manual: 'auto',
    electronOk: true,
    nativeOk: win32 && availability.native !== false,
    officeOk: win32 && availability.office !== false,
    notice: '',
  };
  const available = layer => layer === 'electron' ? state.electronOk
    : layer === 'native' ? Boolean(state.nativeOk)
      : layer === 'office' ? Boolean(state.officeOk)
        : false;
  const snapshot = () => ({
    active: state.active,
    layer: state.layer,
    label: label(state.layer),
    reason: state.reason,
    message: state.message,
    manual: state.manual,
    notice: state.notice,
    officeInk: state.layer === 'office',
    availability: { electron: state.electronOk, native: Boolean(state.nativeOk), office: Boolean(state.officeOk) },
  });
  const setLayer = (layer, reason, message) => {
    state.layer = LAYERS.includes(layer) ? layer : 'none';
    state.reason = reason || '';
    state.message = message || '';
    state.notice = !state.active ? '' : state.layer === 'office' ? OFFICE_NOTICE : state.layer === 'none' ? MANUAL_PEN : '';
  };
  const autoLayer = () => available('electron') ? 'electron' : available('native') ? 'native' : available('office') ? 'office' : 'none';
  const choose = reason => {
    if (state.manual !== 'auto' && available(state.manual)) {
      setLayer(state.manual, 'manual', '已手动切换到' + label(state.manual) + '。');
      return;
    }
    const preferred = autoLayer();
    if (preferred === 'electron') {
      setLayer('electron', reason || '', reason ? failureText(reason) + '，已回到' + label('electron') + '。' : '');
    } else if (preferred === 'native') {
      setLayer('native', reason || 'electron-unavailable', failureText(reason) + '，已切换到' + label('native') + '。');
    } else if (preferred === 'office') {
      setLayer('office', reason || 'native-unavailable', failureText(reason) + '，已切换到' + label('office') + '。' + OFFICE_NOTICE);
    } else {
      setLayer('none', reason || 'office-unavailable', failureText(reason) + '。' + MANUAL_PEN);
    }
  };
  return {
    snapshot,
    setActive(active) {
      state.active = active === true;
      if (active) choose('');
      else { setLayer('none', '', ''); }
      return snapshot();
    },
    electronReady() {
      state.electronOk = true;
      if (state.active && state.layer === 'electron') setLayer('electron', '', '');
      return snapshot();
    },
    electronFailed(reason) {
      state.electronOk = false;
      if (state.active && state.layer === 'electron') choose(reason || 'load');
      return snapshot();
    },
    nativeReady() {
      state.nativeOk = true;
      if (state.active && state.layer === 'native') setLayer('native', 'ready', '已使用' + label('native') + '。');
      return snapshot();
    },
    nativeFailed(reason) {
      state.nativeOk = false;
      if (state.active && (state.layer === 'native' || state.layer === 'electron')) choose(reason || 'native-exit');
      return snapshot();
    },
    officeReady() {
      state.officeOk = true;
      if (state.active) {
        setLayer('office', 'office-ready', '已使用' + label('office') + '。' + OFFICE_NOTICE);
      }
      return snapshot();
    },
    officeFailed(notice) {
      state.officeOk = false;
      if (state.active) {
        if (state.manual === 'office') state.manual = 'auto';
        setLayer('none', 'office-unavailable', (notice ? notice + ' ' : '') + MANUAL_PEN);
      }
      return snapshot();
    },
    manual(layer) {
      if (layer === 'auto') {
        state.manual = 'auto';
        if (state.active) choose('');
      } else if (LAYERS.includes(layer) && layer !== 'none') {
        state.manual = layer;
        if (layer === 'electron') state.electronOk = true;
        if (layer === 'native' && win32) state.nativeOk = true;
        if (layer === 'office' && win32) state.officeOk = true;
        if (state.active) {
          if (available(layer)) setLayer(layer, 'manual', '已手动切换到' + label(layer) + (layer === 'office' ? '。' + OFFICE_NOTICE : '。'));
          else choose(layer === 'electron' ? 'load' : layer === 'native' ? 'native-unavailable' : 'office-unavailable');
        }
      }
      return snapshot();
    },
    setAvailability(next = {}) {
      if (next.electron != null) state.electronOk = Boolean(next.electron);
      if (next.native != null) state.nativeOk = Boolean(next.native);
      if (next.office != null) state.officeOk = Boolean(next.office);
      if (state.active && state.layer !== 'none' && !available(state.layer)) choose(state.layer === 'electron' ? 'load' : state.layer === 'native' ? 'native-unavailable' : 'office-unavailable');
      return snapshot();
    },
  };
}

module.exports = { createInkFallback, LAYERS, LAYER_LABELS, OFFICE_NOTICE, MANUAL_PEN };
