// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient } = require('../api');
const { FeatureStore } = require('../features');
const { App } = require('../tui');
const { textWidth } = require('../ui');
const {
  applyKnowledgeCheckResult, buildBulkAddQuestions, buildKnowledgeCheckPayload,
  buildQuestionSavePayload, normalizeQuestionPreview, parseEditorField,
  questionEditorEntries, selectedKnowledgeIds, toggleKnowledge, updateKnowledgeSelection,
  validateQuestionDraft,
} = require('../question-editor');

function question(overrides = {}) {
  return {
    q_id: 8,
    q_num: 1,
    category: 1,
    degree: 2,
    better: 0,
    share: 2,
    qk_list: [{ k_id: 2, k_name: '整式', id: 17 }],
    content: '',
    c_id: '33',
    old_cid: '33',
    q_type_id: 4,
    ability_id_list: [9],
    ability_list: [{ ability_id: 9, ability_name: '计算' }],
    ask_list: [{
      ask_id: 55,
      display: 1,
      ask_type: 2,
      simple: 2,
      content: '2+2=?',
      selectOption: 'B',
      arrSelectOption: [],
      option_list: [
        { id: 1, option: 'A', content: '3', is_right: 0, position: 0 },
        { id: 2, option: 'B', content: '4', is_right: 1, position: 0 },
      ],
      ak_list: [],
    }],
    ...overrides,
  };
}

function questionApp() {
  const calls = [];
  const client = new ApiClient({ uid: '71', sessionid: 'session', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    let data;
    if (url.pathname === '/tea/stage/') data = { stage_id: 2 };
    else if (url.pathname === '/tea/test/teaching/user/current/catalog/') data = { book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
    else if (url.pathname === '/question/preview/') data = { q: question() };
    else if (url.pathname === '/knowledge/dlg/index/') data = { count: 2, object_list: [{ k_id: 2, name: '整式' }, { k_id: 5, name: '方程' }] };
    else if (url.pathname === '/question/k/check/') data = { k_ids: JSON.parse(options.body).k_ids };
    else if (url.pathname === '/question/edit/') data = {};
    else throw new Error(url.pathname);
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  const app = new App({ client, classes: new Map(), metadata: new Map(), records: [], subjects: [], loaded: true });
  app.live = true;
  app.page = 'browse';
  app.browsePage = 'resources';
  app.features = new FeatureStore(client);
  app.features.stageId = 2;
  app.features.currentCatalog = { book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  return { app, calls };
}

function frameFits(frame, width, height) {
  const plain = frame.replace(/\x1b\[[0-9;]*m/g, '');
  const lines = plain.split('\r\n');
  assert.equal(lines.length, height - 1);
  for (const line of lines) assert.ok(textWidth(line) <= width - 1);
}

test('question preview normalization validates and clones the full web object', () => {
  const source = question();
  const normalized = normalizeQuestionPreview({ q: source }, 8);
  assert.deepEqual(normalized, source);
  assert.notEqual(normalized, source);
  assert.throws(() => normalizeQuestionPreview({ q: source }, 9), /ID/);
  assert.throws(() => normalizeQuestionPreview({ q: question({ ask_list: [] }) }), /ask_list/);
});

test('question editor validates choice answers and projects the exact edit form', () => {
  const source = question();
  assert.equal(validateQuestionDraft(source), true);
  const payload = buildQuestionSavePayload(source, { isDealError: true });
  assert.equal(payload.q_id, 8);
  assert.equal(payload.is_deal_error, true);
  assert.equal(payload.ask_list[0].selectOption, 'B');
  assert.throws(() => buildQuestionSavePayload(question({ qk_list: [] })), /知识点/);
  const wrong = question();
  wrong.ask_list[0].option_list[1].is_right = 0;
  assert.throws(() => buildQuestionSavePayload(wrong), /正确答案/);
});

test('knowledge checks preserve top-level and per-ask groups', () => {
  const source = question();
  source.ask_list[0].ak_list = [{ k_id: 7, k_name: '运算', id: 18 }];
  assert.deepEqual(buildKnowledgeCheckPayload(source), {
    k_ids: [
      { k_id: 2, k_name: '整式', id: 17, key: 'qk' },
      { k_id: 7, k_name: '运算', id: 18, key: 'ask-0' },
    ],
    target_c_id: 33,
  });
  const checked = applyKnowledgeCheckResult(source, {
    k_ids: [
      { k_id: 3, k_name: '合并同类项', key: 'qk' },
      { k_id: 8, k_name: '代入', key: 'ask-0' },
    ],
  });
  assert.deepEqual(checked.qk_list, [{ k_id: 3, k_name: '合并同类项' }]);
  assert.deepEqual(checked.ask_list[0].ak_list, [{ k_id: 8, k_name: '代入' }]);
});

test('bulk upload projects only saved web fields and rejects duplicate questions', () => {
  const source = question({ q_type_name: '单选题', ai_status: 'saved', raw_editor_field: 'discard' });
  assert.deepEqual(buildBulkAddQuestions([source]), [{
    category: 1, degree: 2, q_type_id: 4, q_type_name: '单选题',
    ability_id_list: [9], ability_list: [{ ability_id: 9, ability_name: '计算' }],
    qk_list: [{ k_id: 2, k_name: '整式', id: 17 }], ask_list: source.ask_list,
    content: '', c_id: '33',
  }]);
  assert.throws(() => buildBulkAddQuestions([source, source]), /重复/);
  assert.throws(() => buildBulkAddQuestions([{ ...source, ask_list: undefined }]), /缺少/);
});

test('editor field parsing keeps backend field types', () => {
  assert.equal(parseEditorField('q_num', '3', 1), 3);
  assert.equal(parseEditorField('content', '题干', ''), '题干');
  assert.deepEqual(parseEditorField('qk_list', '[{"k_id":2}]', []), [{ k_id: 2 }]);
  assert.throws(() => parseEditorField('qk_list', '{}', []), /JSON 类型/);
});

test('editor fields preserve unknown nested data and knowledge targets remain independent', () => {
  const source = question({
    spans: [{ x: 1, y: 2, extra: { keep: true } }],
    q_points: [{ point_id: 9 }],
  });
  source.ask_list[0].ak_list = [{ k_id: 7, k_name: '运算', id: 18 }];
  assert.equal(questionEditorEntries(source).length, 13);
  assert.deepEqual(selectedKnowledgeIds(source), [2, 7]);
  const edited = parseEditorField('ask_list', JSON.stringify(source.ask_list), source.ask_list);
  edited[0].option_list[0].extra = { preserved: true };
  const payload = buildQuestionSavePayload({ ...source, ask_list: edited });
  assert.deepEqual(payload.spans, source.spans);
  assert.deepEqual(payload.q_points, source.q_points);
  assert.deepEqual(payload.ask_list[0].option_list[0].extra, { preserved: true });
  const toggled = updateKnowledgeSelection(source, 'ak', [{ k_id: 8, name: '代入' }]);
  assert.deepEqual(toggled.qk_list, source.qk_list);
  assert.deepEqual(toggled.ask_list[0].ak_list, [{ k_id: 8, name: '代入', k_name: '代入' }]);
  assert.deepEqual(toggleKnowledge(source, 'ask-0', { k_id: 7, name: '运算' }).ask_list[0].ak_list, []);
});

test('question editor uses resolved preview context and the exact knowledge pagination payload', async () => {
  const calls = [];
  const features = new FeatureStore({ request: async (path, options = {}) => {
    calls.push({ path, options });
    if (path === '/tea/stage/') return { stage_id: 2 };
    if (path === '/tea/test/teaching/user/current/catalog/') return { subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6, catalog_id: 7 };
    if (path === '/question/preview/') return { q: question() };
    if (path === '/knowledge/dlg/index/') return { count: 2, object_list: [{ k_id: 2, name: '整式' }, { k_id: 5, name: '方程' }] };
    throw new Error(path);
  } });
  await features.loadQuestionForEdit(8);
  assert.deepEqual(calls.find(call => call.path === '/question/preview/').options.params, { q_id: 8, stage_id: 2, subject_id: 3 });
  features.setQuestionEditorDraft(question());
  const normal = await features.loadQuestionKnowledge({ curPage: 2, perPage: 20, content: '方程' });
  const list = calls.find(call => call.path === '/knowledge/dlg/index/');
  assert.equal(list.options.apiHost, 'material');
  assert.equal(list.options.type, 2);
  assert.deepEqual(list.options.context, { stage_id: 2, subject_id: 3 });
  assert.deepEqual(list.options.body, { all: 1, cur_page: 2, per_page: 20, press_id: 8, grade_id: 9, volume_id: 6, c_id: 7, content: '方程' });
  assert.deepEqual(normal.items.map(item => item.k_id), [2, 5]);
  assert.equal(normal.items[0].selected, true);
  assert.equal(normal.items[1].selected, false);
  features.stageId = 3;
  features.currentCatalog = { book_id: 45, id: 45, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6, catalog_id: 7 };
  await features.loadQuestionKnowledge();
  assert.deepEqual(calls.at(-1).options.body, { all: 1, cur_page: 1, per_page: 10, press_id: 8, grade_id: '12', volume_id: '', c_id: 7, content: '', book_id: 45 });
  await assert.rejects(features.loadQuestionKnowledge({ curPage: 0 }), /页码/);
  features.stageId = 2;
  features.currentCatalog = { book_id: 45, catalog_id: 7, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
  features.client.request = async path => path === '/knowledge/dlg/index/' ? { count: 1, object_list: [{ k_id: 0, name: '' }] } : { stage_id: 2 };
  await assert.rejects(features.loadQuestionKnowledge(), /ID 或名称/);
});

test('question save rechecks the latest version, writes the full payload and verifies readback', async () => {
  let current = question();
  let mode = 'ok';
  const calls = [];
  const features = new FeatureStore({ request: async (path, options = {}) => {
    calls.push({ path, options });
    if (path === '/tea/stage/') return { stage_id: 2 };
    if (path === '/tea/test/teaching/user/current/catalog/') return { subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6 };
    if (path === '/question/preview/') return { q: current };
    if (path === '/question/k/check/') return { k_ids: options.body.k_ids };
    if (path === '/question/edit/') {
      if (mode === 'unknown') throw Object.assign(new Error('network'), { uncertain: true });
      current = { ...options.body, q_id: 8 };
      if (mode === 'mismatch') current.content = 'different';
      return {};
    }
    throw new Error(path);
  } });
  current = { ...question(), spans: [{ x: 1 }] };
  const source = await features.loadQuestionForEdit(8);
  const edited = { ...source, content: '新的公共题干', category: 2 };
  const checked = await features.checkQuestionKnowledge(edited, source);
  assert.equal(checked.qk_list.length, 1);
  const saved = await features.saveEditedQuestion(source, { ...checked, content: '新的公共题干', category: 2 });
  assert.equal(saved.content, '新的公共题干');
  const previews = calls.filter(call => call.path === '/question/preview/');
  assert.ok(previews.length >= 3);
  for (const preview of previews) assert.deepEqual(preview.options.params, { q_id: 8, stage_id: 2, subject_id: 3 });
  const write = calls.find(call => call.path === '/question/edit/');
  assert.equal(write.options.apiHost, 'material');
  assert.deepEqual(write.options.context, { stage_id: 2, subject_id: 3 });
  assert.equal(write.options.body.content, '新的公共题干');
  assert.equal(write.options.body.is_deal_error, false);
  assert.deepEqual(write.options.body.spans, source.spans);
  current = { ...saved, content: 'changed elsewhere' };
  await assert.rejects(features.saveEditedQuestion(saved, { ...saved, content: 'conflict' }), /已在网页或其他会话修改/);
  const fresh = await features.loadQuestionForEdit(8);
  current = { ...fresh, content: 'changed after read' };
  await assert.rejects(features.saveEditedQuestion(fresh, { ...fresh, content: 'local' }), /其他会话修改/);
  mode = 'mismatch';
  const mismatchSource = await features.loadQuestionForEdit(8);
  await assert.rejects(features.saveEditedQuestion(mismatchSource, { ...mismatchSource, content: '提交后不同' }), /回读题目与提交内容不一致/);
  mode = 'unknown';
  const unknownSource = await features.loadQuestionForEdit(8);
  await assert.rejects(features.saveEditedQuestion(unknownSource, unknownSource), /network/);
  assert.equal(features.questionEditUncertain, true);
});

test('question editor TUI opens knowledge with k, toggles, validates and saves after confirmation', async () => {
  const { app, calls } = questionApp();
  await app.loadQuestionEditor(8);
  assert.equal(app.questionEditor.index, 0);
  const before = app.questionEditor.index;
  await app.handle('k');
  assert.ok(app.questionEditor.knowledge);
  assert.equal(app.questionEditor.index, before);
  assert.equal(calls.filter(call => call.url.pathname === '/knowledge/dlg/index/').length, 1);
  await app.handle('', { name: 'down' });
  await app.handle(' ');
  await app.handle('', { name: 'return' });
  assert.equal(app.questionEditor.knowledge, null);
  assert.deepEqual(app.questionEditor.draft.qk_list.map(item => item.k_id), [2, 5]);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    frameFits(app.render(width, height), width, height);
    assert.match(app.render(width, height), /完整题目编辑器/);
  }
  await app.handle('c');
  assert.equal(app.questionEditor.checked, true);
  await app.handle('s');
  assert.equal(app.confirmAction.type, 'question-edit-save');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) frameFits(app.render(width, height), width, height);
  await app.executeConfirmedAction(app.confirmAction);
  app.confirmAction = null;
  assert.equal(calls.filter(call => call.url.pathname === '/question/edit/').length, 1);
  assert.match(app.questionEditor.message, /保存并回读一致|保存/);
});
