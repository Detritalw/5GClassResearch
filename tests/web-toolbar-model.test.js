'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { transformSync } = require('esbuild');

function loadTs(file) {
  const code = transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs', target: 'es2022' }).code;
  const module = { exports: {} };
  new Function('module', 'exports', 'require', code)(module, module.exports, require);
  return module.exports;
}

const model = loadTs(path.join(__dirname, '../web/toolbar-model.ts'));

test('quick answers are normalized into teacher-readable option counts', () => {
  const summary = model.quickSummary({
    status: 0,
    result_list: [
      { answer: 'A', rate: 0.5, stu_num: 2 },
      { answer: 'B', rate: 50, stu_num: 2 },
    ],
    stu_list: [{ stu_id: 1, stu_name: '林同学' }, { stu_id: 2, stu_name: '周同学' }],
  });
  assert.deepEqual(summary.options.map(option => [option.key, option.count, option.rate]), [['A', 2, 0.5], ['B', 2, 0.5]]);
  assert.equal(summary.submitted, 4);
  assert.deepEqual(summary.names, ['林同学', '周同学']);
  assert.deepEqual(summary.students, [{ id: 1, name: '林同学' }, { id: 2, name: '周同学' }]);
  assert.equal(summary.ended, false);
  assert.equal(model.quickSummary({ status: 1 }).ended, true);
});

test('photo results show submitted and corrected counts without raw fields', () => {
  const summary = model.photoSummary({ status: 0, counts: { total: 40, submitted: 12, corrected: 5, correcting: 2 } });
  assert.equal(summary.total, 40);
  assert.equal(summary.submitted, 12);
  assert.equal(summary.corrected, 5);
  assert.equal(summary.percent, 30);
  assert.equal(model.photoSummary({ counts: { total: 0, submitted: 3 } }).percent, 0);
});

test('rank and roster helpers keep names and sort scores', () => {
  assert.deepEqual(model.rankEntries([{ id: 1, name: '甲', score: 2 }, { id: 2, stu_name: '乙', score: 5 }]).map(row => row.name), ['乙', '甲']);
  assert.deepEqual(model.rosterSummary([{ id: 1, name: '甲', online: true }, { id: 2, name: '乙', online: false }]), { online: ['甲'], offline: ['乙'] });
});

test('analysis summary only exposes known scalar fields', () => {
  const items = model.analysisSummary({ all_times: 14, correct_rate: 82, tool_list: [{ name: '抢答' }], token: 'secret' });
  assert.deepEqual(items, [{ label: '工具使用', value: '14' }, { label: '正确率', value: '82%' }]);
  assert.deepEqual(model.analysisSummary({ tool_list: [] }), []);
});

test('tool labels and annotation presets stay stable', () => {
  assert.equal(model.toolLabels.roll, '点名');
  assert.equal(model.toolLabels.ink, '批注');
  assert.deepEqual([...model.annotationColors].length, 4);
  assert.deepEqual([...model.annotationWidths], [3, 5, 8]);
});

test('an open interaction bubble is dismissed once its interaction ends or is replaced', () => {
  const race = { kind: 'race', objectId: 'race-1' };
  assert.equal(model.shouldDismissToolPanel('race', race, { kind: 'race', objectId: 'race-1' }), false);
  assert.equal(model.shouldDismissToolPanel('race', race, { kind: 'race', objectId: 'race-1', stopped: true, studentName: '林同学' }), false);
  assert.equal(model.shouldDismissToolPanel('race', race, null), true);
  assert.equal(model.shouldDismissToolPanel('race', race, undefined), true);
  assert.equal(model.shouldDismissToolPanel('race', race, { kind: 'race', objectId: 'race-2' }), true);
  assert.equal(model.shouldDismissToolPanel('race', race, { kind: 'roll', objectId: 'roll-1' }), true);
});

test('bubbles stay open for unrelated panels, other tools, and missing prior state', () => {
  const quick = { kind: 'quick', objectId: 'quick-1' };
  assert.equal(model.shouldDismissToolPanel('quick', quick, null), true);
  assert.equal(model.shouldDismissToolPanel('score', { kind: 'score', objectId: 'score-1' }, null), false);
  assert.equal(model.shouldDismissToolPanel('ink', { kind: 'ink' }, null), false);
  assert.equal(model.shouldDismissToolPanel(null, quick, null), false);
  assert.equal(model.shouldDismissToolPanel('race', null, null), false);
  assert.equal(model.shouldDismissToolPanel('race', { kind: 'roll', objectId: 'roll-1' }, null), false);
});
