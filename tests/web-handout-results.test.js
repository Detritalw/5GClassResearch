'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { csvCell, toCsv } = require('../web/csv');
const { handoutResultModules, answerAttachmentUrl, attachments, table, studentDetail } = require('../web/handout-results');

test('browser CSV export keeps a BOM, quotes separators and neutralises spreadsheet formulas', () => {
  assert.equal(toCsv(['a', 'b'], [['x', 'y']]), '﻿a,b\r\nx,y\r\n');
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell('+cmd'), "'+cmd");
  assert.equal(csvCell('@sum'), "'@sum");
  assert.equal(csvCell('-5'), '-5');
  assert.equal(csvCell('-5+3'), "'-5+3");
  assert.equal(csvCell(-5), '-5');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('line\nbreak'), '"line\nbreak"');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(Number.NaN), '');
  assert.equal(csvCell(true), 'TRUE');
  assert.equal(csvCell({ a: 1 }), '"{""a"":1}"');
});

test('answer attachments only keep public HTTPS links and never repeat one', () => {
  const found = attachments({ answer_img: 'https://file.5gzhike.com/a.png?sig=1', copy: 'https://file.5gzhike.com/a.png?sig=2', page: 'http://127.0.0.1/x', local: 'https://localhost/x', creds: 'https://u:p@file.5gzhike.com/x', plain: 'https://file.5gzhike.com/not-a-field', nested: [{ image_url: 'https://file.5gzhike.com/b.jpg' }] });
  assert.deepEqual(found.map(item => item.path), ['answer_img', 'nested[0].image_url']);
  assert.equal(found[0].url, 'https://file.5gzhike.com/a.png?sig=1');
  assert.deepEqual(attachments({ file_url: 'https://file.5gzhike.com/a.png', b: null }), [{ path: 'file_url', url: 'https://file.5gzhike.com/a.png' }]);
});

test('student detail replaces upstream links with same-origin preview paths and keeps other fields', () => {
  const questions = studentDetail({ q_list: [{ q_no: 3, content: '<p>题干&nbsp;text</p>', score: 5, paper_url: 'https://file.5gzhike.com/p.png', ask_list: [{ ask_no: 1, answer: '<b>A</b>', score: 2, ask_score: 5, answer_img: 'https://file.5gzhike.com/a.png', remark: 'ok' }, { ask_no: 2, answer: 'B', score: 3, ask_score: 5 }] }] }, { handoutId: 9, studentId: 7, lessonId: 12 });
  assert.equal(questions.length, 1);
  assert.equal(questions[0].stem, '题干 text');
  assert.deepEqual(questions[0].attachments.map(item => item.preview), ['/api/handout-answer/9/7/12/0/0']);
  assert.deepEqual(questions[0].asks.map(ask => ask.attachments.map(item => item.preview)), [['/api/handout-answer/9/7/12/0/1'], []]);
  assert.deepEqual(questions[0].asks[0].fields, [['ask_no', '1'], ['score', '2'], ['ask_score', '5'], ['remark', 'ok']]);
  assert.deepEqual(questions[0].fields, [['q_no', '3'], ['score', '5']]);
  assert.ok(!JSON.stringify(questions).includes('5gzhike.com'));
});

test('statistics tables expose upstream fields as columns and keep nested question lists', () => {
  const result = table([{ q_no: 1, content: '<p>一</p>', right_percent: 80, ask_list: [{ ask_id: 1 }] }, { q_no: 2, content: '二', right_percent: null, extra: { a: 1 } }]);
  assert.deepEqual(result.columns, ['q_no', 'right_percent', 'extra']);
  assert.deepEqual(result.rows[0], { label: '一', cells: ['1', '80', ''], nested: null });
  assert.equal(result.rows[1].cells[1], '');
  assert.equal(result.rows[1].cells[2], '{"a":1}');
  const knowledge = table([{ k_name: '知识点', rate: 70, q_list: [{ q_no: 1, rate: 80 }] }]);
  assert.deepEqual(knowledge.columns, ['rate']);
  assert.deepEqual(knowledge.rows[0].nested, { columns: ['q_no', 'rate'], rows: [{ label: '', cells: ['1', '80'], nested: null }] });
  assert.deepEqual(table([{ name: '0-60', num: 2 }], []).columns, ['name', 'num']);
});

test('answer attachment resolution reads the current detail and rejects invalid or missing positions', async () => {
  const a = { features: { async loadHandoutStudentDetail() { return { q_list: [{ paper_url: 'https://file.5gzhike.com/p.png', ask_list: [{ answer_img: 'https://file.5gzhike.com/a.png?sig=1' }] }] }; } } };
  assert.equal(await answerAttachmentUrl(a, ['9', '7', '12', '0', '0']), 'https://file.5gzhike.com/p.png');
  assert.equal(await answerAttachmentUrl(a, ['9', '7', '12', '0', '1']), 'https://file.5gzhike.com/a.png?sig=1');
  await assert.rejects(answerAttachmentUrl(a, ['9', '7', '12', '0', '2']), /不存在或已变化/);
  await assert.rejects(answerAttachmentUrl(a, ['9', '7', '12', '1', '0']), /不存在或已变化/);
  await assert.rejects(answerAttachmentUrl(a, ['0', '7', '12', '0', '0']), /参数无效/);
  await assert.rejects(answerAttachmentUrl(a, ['9', '7', '12', '-1', '0']), /参数无效/);
});

test('handout result modules validate ids before touching the upstream client', async () => {
  const a = { features: new Proxy({}, { get: () => { throw new Error('upstream must not be called'); } }) };
  for (const name of ['handout-result-classes', 'handout-result-lessons', 'handout-result-students', 'handout-result-student', 'handout-result-questions', 'handout-result-knowledge', 'handout-result-rates']) {
    await assert.rejects(handoutResultModules[name].run(a, { id: 'x', classId: 1, studentId: 1, lessonId: 0 }), /无效/);
  }
  await assert.rejects(handoutResultModules['handout-result-students'].run(a, { id: 1, classId: 1, lessonId: 'all' }), /课次无效/);
});
