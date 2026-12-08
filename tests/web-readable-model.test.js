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

const model = loadTs(path.join(__dirname, '../web/readable-model.ts'));

test('readable-model hides internal IDs, secrets, and snake_case keys while translating teacher-facing fields', () => {
  const facts = model.describe({
    subject_id: 8,
    grade_id: 12,
    press_id: 29,
    volume_id: 1,
    book_id: 277,
    prefix: 'hx3',
    catalog_id: 7499,
    tea_handouts_id: 550587,
    name: '正接负',
    share_type: 1,
    start_time: '2026-12-04 00:00:00',
    token: 'secret-token',
    class_list: [
      { id: 1, name: '高二17班', is_select: 1 },
      { id: 2, name: '高二18班', is_select: 0 },
    ],
    resource_list: [
      { resource_type: 2, name: '课件.pptx', file_url: 'https://file.5gzhike.com/a.pptx?OSSAccessKeyId=123&Expires=456' },
    ],
  });
  const keys = facts.map(f => f.key);
  assert.ok(!keys.includes('subject_id'));
  assert.ok(!keys.includes('prefix'));
  assert.ok(!keys.includes('tea_handouts_id'));
  assert.ok(!keys.includes('token'));
  assert.deepEqual(facts.find(f => f.key === 'name'), { kind: 'text', key: 'name', label: '名称', text: '正接负', long: false });
  assert.deepEqual(facts.find(f => f.key === 'share_type'), { kind: 'text', key: 'share_type', label: '共享方式', text: '仅自己可见', long: false });
  assert.deepEqual(facts.find(f => f.key === 'start_time'), { kind: 'text', key: 'start_time', label: '开始时间', text: '2026-12-04', long: false });
  assert.deepEqual(facts.find(f => f.key === 'class_list'), { kind: 'chips', key: 'class_list', label: '适用班级', chips: [{ text: '高二17班' }] });
  const res = facts.find(f => f.key === 'resource_list');
  assert.equal(res.kind, 'chips');
  assert.equal(res.chips[0].text, '素材 · 课件.pptx');
  assert.equal(res.chips[0].href, 'https://file.5gzhike.com/a.pptx');
  assert.equal(res.chips[0].file, '课件.pptx');
});

test('readable-model rowSummary formats status and metadata without raw codes', () => {
  const summary = model.rowSummary({
    name: '第一课',
    send_status: 1,
    share_type: 2,
    update_time: 1733300000,
    status: 999, // unknown code should be omitted
  });
  assert.deepEqual(summary, [
    { label: '发送状态', text: '已发送' },
    { label: '共享方式', text: '本校共享' },
    { label: '更新时间', text: '2024-12-04 16:13' },
  ]);
});
