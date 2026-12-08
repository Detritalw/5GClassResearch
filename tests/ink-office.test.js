'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PEN_POINTER, ARROW_POINTER, officeTarget, buildOfficePenPlan, buildOfficePenArgs,
  parseOfficePenOutput, applyOfficePen,
} = require('../desktop/ink-office');
const { OFFICE_NOTICE, MANUAL_PEN } = require('../desktop/ink-fallback');

test('PowerPoint plans set the pen pointer and restore the arrow', () => {
  assert.equal(officeTarget('PowerPoint'), 'powerpoint');
  assert.equal(officeTarget(''), 'powerpoint');
  const pen = buildOfficePenPlan({ app: 'PowerPoint', action: 'pen' });
  assert.equal(pen.target, 'powerpoint');
  assert.equal(pen.pointer, PEN_POINTER);
  assert.deepEqual(pen.attempts, [{ kind: 'com', program: 'PowerPoint.Application', pointer: PEN_POINTER }]);
  assert.equal(pen.restorePointer, ARROW_POINTER);
  assert.equal(pen.notice, OFFICE_NOTICE);
  const arrow = buildOfficePenPlan({ app: 'PowerPoint', action: 'arrow' });
  assert.equal(arrow.pointer, ARROW_POINTER);
  assert.equal(arrow.notice, '');
  assert.match(arrow.manual, /Ctrl\+A/);
  assert.throws(() => buildOfficePenPlan({ action: 'laser' }), /未知 Office 画笔动作/);
});

test('WPS tries its COM pointer before the pen shortcut', () => {
  for (const app of ['WPS', 'wps', 'Kwpp', 'wpp']) assert.equal(officeTarget(app), 'wps');
  const pen = buildOfficePenPlan({ app: 'WPS 演示', action: 'pen' });
  assert.deepEqual(pen.attempts, [
    { kind: 'com', program: 'Kwpp.Application', pointer: PEN_POINTER },
    { kind: 'shortcut', keys: '^p' },
  ]);
  const arrow = buildOfficePenPlan({ app: 'WPS', action: 'arrow' });
  assert.deepEqual(arrow.attempts[1], { kind: 'shortcut', keys: '^a' });
});

test('PowerShell arguments carry the app, action and pointer', () => {
  const plan = buildOfficePenPlan({ app: 'WPS', action: 'pen' });
  assert.deepEqual(buildOfficePenArgs('C:\\app\\office-pen.ps1', plan), [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', 'C:\\app\\office-pen.ps1', '-App', 'wps', '-Action', 'pen', '-Pointer', '2',
  ]);
  assert.throws(() => buildOfficePenArgs('x', { target: 'keynote' }), /目标无效/);
});

test('script output reports COM, shortcut or manual results', () => {
  assert.deepEqual(parseOfficePenOutput('{"status":"ok","method":"com"}\n'), { status: 'ok', method: 'com', notice: '' });
  assert.deepEqual(parseOfficePenOutput('noise\n{"status":"ok","method":"shortcut"}\n'), { status: 'ok', method: 'shortcut', notice: '' });
  assert.deepEqual(parseOfficePenOutput('{"status":"manual","notice":"按 Ctrl+P"}\n'), { status: 'manual', method: '', notice: '按 Ctrl+P' });
  assert.deepEqual(parseOfficePenOutput('garbage'), { status: 'manual', method: '', notice: '' });
});

test('a total automation failure keeps the manual pen instruction', async () => {
  const plan = buildOfficePenPlan({ app: 'PowerPoint', action: 'pen' });
  const calls = [];
  const exec = async (file, args, options) => {
    calls.push({ file, args, options });
    throw new Error('powershell failed');
  };
  const result = await applyOfficePen({ plan, scriptPath: 'C:\\app\\office-pen.ps1', exec });
  assert.equal(result.status, 'manual');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, 'powershell.exe');
  assert.equal(calls[0].options.windowsHide, true);
  assert.match(result.notice, /Ctrl\+P/);
  assert.ok(result.notice.includes(MANUAL_PEN));
});

test('a successful COM result keeps the non-sync notice', async () => {
  const plan = buildOfficePenPlan({ app: 'PowerPoint', action: 'pen' });
  const result = await applyOfficePen({ plan, scriptPath: 'script.ps1', exec: async () => ({ stdout: '{"status":"ok","method":"com"}\n' }) });
  assert.deepEqual(result, { status: 'ok', method: 'com', notice: OFFICE_NOTICE });
  const manual = await applyOfficePen({ plan, scriptPath: 'script.ps1', exec: async () => ({ stdout: '{"status":"manual","method":"","notice":"手动"}\n' }) });
  assert.deepEqual(manual, { status: 'manual', method: '', notice: '手动' });
});
