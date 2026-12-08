// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { OFFICE_NOTICE, MANUAL_PEN } = require('./ink-fallback');

const PEN_POINTER = 2;
const ARROW_POINTER = 1;
const manualFor = action => action === 'arrow'
  ? '请手动在放映窗口按 Ctrl+A 恢复箭头。'
  : MANUAL_PEN;

function officeTarget(app) {
  return /wps|kwpp|wpp/i.test(String(app || '')) ? 'wps' : 'powerpoint';
}

function buildOfficePenPlan({ app, action = 'pen' } = {}) {
  if (!['pen', 'arrow'].includes(action)) throw new Error('未知 Office 画笔动作');
  const target = officeTarget(app);
  const pointer = action === 'pen' ? PEN_POINTER : ARROW_POINTER;
  const attempts = target === 'wps'
    ? [
      { kind: 'com', program: 'Kwpp.Application', pointer },
      { kind: 'shortcut', keys: action === 'pen' ? '^p' : '^a' },
    ]
    : [{ kind: 'com', program: 'PowerPoint.Application', pointer }];
  return {
    target,
    action,
    pointer,
    attempts,
    restorePointer: ARROW_POINTER,
    notice: action === 'pen' ? OFFICE_NOTICE : '',
    manual: manualFor(action),
  };
}

function buildOfficePenArgs(scriptPath, plan) {
  if (!plan || !['powerpoint', 'wps'].includes(plan.target)) throw new Error('Office 画笔目标无效');
  return [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', scriptPath,
    '-App', plan.target,
    '-Action', plan.action,
    '-Pointer', String(plan.pointer),
  ];
}

function parseOfficePenOutput(stdout) {
  const text = String(stdout || '');
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).reverse();
  for (const line of lines) {
    try {
      const value = JSON.parse(line);
      if (value && (value.status === 'ok' || value.status === 'manual')) {
        return {
          status: value.status,
          method: value.method === 'com' || value.method === 'shortcut' ? value.method : '',
          notice: typeof value.notice === 'string' ? value.notice : '',
        };
      }
    } catch {}
  }
  return { status: 'manual', method: '', notice: '' };
}

async function applyOfficePen({ plan, scriptPath, exec }) {
  if (!plan || !scriptPath || typeof exec !== 'function') throw new Error('Office 画笔调用缺少参数');
  try {
    const result = await exec('powershell.exe', buildOfficePenArgs(scriptPath, plan), { windowsHide: true, timeout: 15000 });
    const parsed = parseOfficePenOutput(result?.stdout);
    if (parsed.status === 'ok') return { status: 'ok', method: parsed.method, notice: plan.notice };
    return { status: 'manual', method: parsed.method, notice: parsed.notice || plan.manual };
  } catch (error) {
    return { status: 'manual', method: '', notice: plan.manual + (error?.message ? ' ' + String(error.message).slice(0, 120) : '') };
  }
}

module.exports = {
  PEN_POINTER, ARROW_POINTER,
  officeTarget, buildOfficePenPlan, buildOfficePenArgs, parseOfficePenOutput, applyOfficePen,
};
