// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { createHash } = require('node:crypto');

// The current public exercise editor initializes these fields and submits the
// returned form object through `p(formData)`.  Arrays and nested question data
// are intentionally edited as JSON so commands never discard fields they do not
// understand.
const QUESTION_FIELDS = Object.freeze([
  'q_id', 'q_num', 'category', 'degree', 'better', 'share', 'status', 'qk_list',
  'content', 'c_id', 'old_cid', 'q_type_id', 'ability_id_list', 'ability_list',
  'ask_list',
]);

const EDITOR_FIELDS = Object.freeze([
  'content', 'category', 'degree', 'better', 'share', 'status', 'q_num',
  'q_type_id', 'c_id', 'old_cid', 'qk_list', 'ability_id_list', 'ability_list',
  'ask_list',
]);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function isObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeQuestionPreview(data, expectedId = 0) {
  const question = data?.q || data;
  if (!isObject(question)) throw new Error('题目预览响应缺少题目对象');
  const qId = Number(question.q_id);
  if (!Number.isSafeInteger(qId) || qId <= 0) throw new Error('题目预览缺少有效 q_id');
  if (expectedId && qId !== Number(expectedId)) throw new Error('题目预览 ID 与当前资源不一致');
  if (!Array.isArray(question.ask_list) || !question.ask_list.length) throw new Error('题目预览缺少 ask_list');
  if (!Array.isArray(question.qk_list)) throw new Error('题目预览缺少 qk_list');
  if (!Array.isArray(question.ability_id_list)) throw new Error('题目预览缺少 ability_id_list');
  if (!Array.isArray(question.ability_list)) throw new Error('题目预览缺少 ability_list');
  for (const [index, ask] of question.ask_list.entries()) {
    if (!isObject(ask)) throw new Error(`第 ${index + 1} 个小问格式无效`);
    if (!Array.isArray(ask.option_list)) throw new Error(`第 ${index + 1} 个小问缺少 option_list`);
    if (!Array.isArray(ask.ak_list)) throw new Error(`第 ${index + 1} 个小问缺少 ak_list`);
  }
  return clone(question);
}

function questionEditorEntries(question) {
  return EDITOR_FIELDS.filter(field => Object.hasOwn(question, field)).map(field => ({
    field,
    value: question[field],
    complex: question[field] !== null && typeof question[field] === 'object',
  }));
}

function fieldInputValue(value) {
  if (value !== null && typeof value === 'object') return JSON.stringify(value);
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  return String(value);
}

function parseEditorField(field, input, previous) {
  const text = String(input ?? '').trim();
  if (previous !== null && typeof previous === 'object') {
    let value;
    try { value = JSON.parse(text); } catch { throw new Error(`${field} 必须是有效 JSON`); }
    if (Array.isArray(previous) !== Array.isArray(value) || (previous !== null && typeof previous === 'object' && (value === null || typeof value !== 'object'))) {
      throw new Error(`${field} 的 JSON 类型必须与网页字段一致`);
    }
    return value;
  }
  if (typeof previous === 'number') {
    const number = Number(text);
    if (!Number.isFinite(number)) throw new Error(`${field} 必须是数字`);
    return number;
  }
  if (typeof previous === 'boolean') {
    if (text !== 'true' && text !== 'false') throw new Error(`${field} 必须是 true 或 false`);
    return text === 'true';
  }
  return text;
}

function normalizeOptionAnswerFields(question) {
  const draft = clone(question);
  for (const ask of draft.ask_list || []) {
    const display = Number(ask.display);
    if ([1, 3].includes(display)) {
      const option = (ask.option_list || []).find(item => Number(item?.is_right) === 1);
      ask.selectOption = option?.option || '';
    }
    if (display === 2) {
      ask.arrSelectOption = (ask.option_list || [])
        .filter(item => Number(item?.is_right) === 1)
        .map(item => item.option)
        .filter(Boolean);
    }
  }
  return draft;
}

function validateQuestionDraft(question) {
  if (!isObject(question)) throw new Error('题目编辑数据无效');
  const qId = Number(question.q_id);
  if (!Number.isSafeInteger(qId) || qId <= 0) throw new Error('题目缺少有效 q_id');
  if (![1, 2].includes(Number(question.category))) throw new Error('题目分类必须为 1 或 2');
  for (const field of ['category', 'degree', 'better', 'share', 'q_type_id', 'c_id']) {
    if (question[field] === undefined || question[field] === null || question[field] === '') throw new Error(`题目缺少 ${field}`);
  }
  if (!Array.isArray(question.qk_list)) throw new Error('qk_list 必须是数组');
  if (!Array.isArray(question.ability_id_list) || !Array.isArray(question.ability_list)) throw new Error('能力字段必须是数组');
  if (Number(question.category) === 1 && !question.qk_list.length) throw new Error('至少添加一个知识点');
  if (Number(question.category) === 2 && !String(question.content || '').trim()) throw new Error('请填写公共题干');
  if (!Array.isArray(question.ask_list) || !question.ask_list.length) throw new Error('题目至少需要一个小问');
  for (const [index, ask] of question.ask_list.entries()) {
    const prefix = Number(question.category) === 2 ? `第 ${index + 1} 题，` : '';
    if (!isObject(ask) || !String(ask.content || '').trim()) throw new Error(`${prefix}请填写题干`);
    if (!Array.isArray(ask.option_list) || !Array.isArray(ask.ak_list)) throw new Error(`${prefix}小问选项或知识点字段无效`);
    const display = Number(ask.display);
    if ([1, 2, 3].includes(display) && !ask.option_list.length) throw new Error(`${prefix}选项不能为空`);
    if ([1, 3].includes(display)) {
      const answer = String(ask.selectOption || '').trim();
      if (!/^[a-z]$/i.test(answer)) throw new Error(`${prefix}请选择一个正确答案`);
      if (!ask.option_list.some(option => String(option.option).toUpperCase() === answer.toUpperCase() && Number(option.is_right) === 1)) {
        throw new Error(`${prefix}正确答案与选项 is_right 标记不一致`);
      }
    }
    if (display === 2) {
      const selected = Array.isArray(ask.arrSelectOption) ? ask.arrSelectOption.filter(value => /^[a-z]$/i.test(String(value))) : [];
      if (!selected.length) throw new Error(`${prefix}请至少选择一个正确答案`);
      const right = ask.option_list.filter(option => Number(option.is_right) === 1).map(option => String(option.option).toUpperCase()).sort();
      if (right.join(',') !== selected.map(value => String(value).toUpperCase()).sort().join(',')) throw new Error(`${prefix}多选答案与选项 is_right 标记不一致`);
    }
    if (display === 5 && !Array.isArray(ask.option_list)) throw new Error(`${prefix}填空列表无效`);
    if (display === 4) {
      if (!Array.isArray(ask.lines) || !ask.lines.length) throw new Error(`${prefix}请选择连线关系`);
      if (!Array.isArray(ask.pointList1) || !Array.isArray(ask.pointList2)) throw new Error(`${prefix}连线选项无效`);
    }
  }
  return true;
}

function buildQuestionSavePayload(question, { isDealError = false, createNew = false } = {}) {
  validateQuestionDraft(normalizeOptionAnswerFields(question));
  const payload = clone(question);
  if (createNew) {
    payload.q_id = 0;
    for (const ask of payload.ask_list || []) {
      ask.ask_id = 0;
      for (const option of ask.option_list || []) option.id = 0;
      for (const knowledge of ask.ak_list || []) knowledge.id = 0;
    }
    for (const knowledge of payload.qk_list || []) knowledge.id = 0;
  }
  for (const ask of payload.ask_list || []) {
    for (const option of ask.option_list || []) {
      if (Number(ask.display) === 5) {
        option.content = String(option.content || '')
          .replace(/\$\$[\s\S]+?\$\$|\$[^$]+\$/g, formula => formula
            .replace(/&(?!lt;|gt;|amp;|quot;|#39;)/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;'));
      }
      delete option.answer_list;
      delete option.answer_input;
      delete option.answer_edit_index;
    }
  }
  payload.is_deal_error = Boolean(isDealError);
  return payload;
}

function buildKnowledgeCheckPayload(question) {
  if (!question?.c_id) throw new Error('知识点校验缺少目标章节 c_id');
  const kIds = [];
  for (const knowledge of question.qk_list || []) kIds.push({ ...clone(knowledge), key: 'qk' });
  for (const [index, ask] of (question.ask_list || []).entries()) {
    for (const knowledge of ask.ak_list || []) kIds.push({ ...clone(knowledge), key: `ask-${index}` });
  }
  return { k_ids: kIds, target_c_id: Number(question.c_id) };
}

function applyKnowledgeCheckResult(question, result) {
  if (!Array.isArray(result?.k_ids)) throw new Error('知识点校验响应缺少 k_ids 数组');
  const checked = result.k_ids;
  if (checked.some(item => !isObject(item) || typeof item.key !== 'string')) throw new Error('知识点校验响应项无效');
  const next = clone(question);
  next.qk_list = checked.filter(item => item.key === 'qk').map(({ key, ...item }) => item);
  next.ask_list = (next.ask_list || []).map((ask, index) => ({
    ...ask,
    ak_list: checked.filter(item => item.key === `ask-${index}`).map(({ key, ...item }) => item),
  }));
  return next;
}

function selectedKnowledgeIds(question) {
  const ids = (question?.qk_list || []).map(item => Number(item?.k_id));
  for (const ask of question?.ask_list || []) {
    for (const item of ask?.ak_list || []) ids.push(Number(item?.k_id));
  }
  return ids;
}

function toggleKnowledge(question, key, knowledge) {
  if (key !== 'qk' && !/^ask-\d+$/.test(String(key))) throw new Error('知识点目标无效');
  const id = Number(knowledge?.k_id);
  const name = String(knowledge?.name ?? knowledge?.k_name ?? '').trim();
  if (!Number.isSafeInteger(id) || id <= 0 || !name) throw new Error('知识点缺少有效 ID 或名称');
  const next = clone(question);
  let list;
  if (key === 'qk') list = next.qk_list ||= [];
  else {
    const index = Number(key.slice(4));
    if (!Number.isInteger(index) || index < 0 || !next.ask_list?.[index]) throw new Error('小问知识点目标无效');
    list = next.ask_list[index].ak_list ||= [];
  }
  const existing = list.findIndex(item => Number(item?.k_id) === id);
  if (existing >= 0) list.splice(existing, 1);
  else list.push({ ...clone(knowledge), k_id: id, k_name: name });
  return next;
}

// The knowledge dialog returns the same item for every ask it appears in, but
// each ask owns its own ak_list. Only the current target may be changed.
function updateKnowledgeSelection(question, key, selected) {
  if (!['qk', 'ak'].includes(key)) throw new Error('知识点目标无效');
  const next = clone(question);
  let index = -1;
  if (key !== 'qk') {
    index = Number(key.slice(2));
    if (!Number.isInteger(index) || index < 0 || !next.ask_list?.[index]) throw new Error('小问知识点目标无效');
  }
  const current = key === 'qk' ? (next.qk_list || []) : (next.ask_list[index].ak_list || []);
  const byId = new Map(current.map(item => [Number(item?.k_id), item]));
  const list = [];
  for (const item of selected || []) {
    const id = Number(item?.k_id);
    const name = String(item?.name ?? item?.k_name ?? '').trim();
    if (!Number.isSafeInteger(id) || id <= 0 || !name) throw new Error('知识点缺少有效 ID 或名称');
    if (!byId.has(id)) list.push({ ...clone(item), k_id: id, k_name: name });
    else list.push(byId.get(id));
  }
  if (key === 'qk') next.qk_list = list;
  else next.ask_list[index].ak_list = list;
  return next;
}

function questionFingerprint(question) {
  return createHash('sha256').update(JSON.stringify(question)).digest('hex');
}

function parseBulkQuestion(question) {
  if (!isObject(question)) return null;
  const fields = ['category', 'degree', 'q_type_id', 'q_type_name', 'ability_id_list', 'ability_list', 'qk_list', 'ask_list', 'content', 'c_id'];
  if (!fields.every(field => Object.hasOwn(question, field))) return null;
  return Object.fromEntries(fields.map(field => {
    if (question[field] === undefined) throw new Error(`解析题目缺少字段 ${field}`);
    try {
      return [field, clone(question[field])];
    } catch {
      throw new Error(`解析题目字段 ${field} 不是有效 JSON 数据`);
    }
  }));
}

function buildBulkAddQuestions(questions) {
  if (!Array.isArray(questions) || !questions.length) throw new Error('没有可上传至题库的已保存题目');
  const list = questions.map(parseBulkQuestion);
  if (list.some(item => !item)) throw new Error('解析题目缺少网页批量入库字段');
  const keys = new Set();
  for (const question of list) {
    const key = questionFingerprint(question);
    if (keys.has(key)) throw new Error('批量入库题目重复');
    keys.add(key);
  }
  return list;
}

module.exports = {
  EDITOR_FIELDS,
  QUESTION_FIELDS,
  applyKnowledgeCheckResult,
  buildBulkAddQuestions,
  buildKnowledgeCheckPayload,
  buildQuestionSavePayload,
  fieldInputValue,
  normalizeOptionAnswerFields,
  normalizeQuestionPreview,
  parseBulkQuestion,
  parseEditorField,
  questionEditorEntries,
  questionFingerprint,
  selectedKnowledgeIds,
  toggleKnowledge,
  updateKnowledgeSelection,
  validateQuestionDraft,
};
