// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

const { ApiError } = require('../api');
const { parseSafeExternalUrl } = require('../safe-url');

const read = run => ({ run });
const ATTACHMENT_FIELD = /(?:url|file|image|img|attach|resource)/i;
const TEXT_FIELDS = ['content', 'q_content', 'title', 'answer', 'user_answer'];
const HIDDEN_COLUMNS = ['q_list', 'ask_list', 'content', 'q_content', 'k_name', 'knowledge_name', 'name'];

const number = (value, label, min = 1) => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min) throw new ApiError(`${label}无效`);
  return parsed;
};
const plainText = value => String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const without = (value, keys) => Object.fromEntries(Object.entries(value || {}).filter(([key]) => !keys.includes(key)));
const text = value => value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);

// Attachment links are only ever kept on the server: the browser receives a same-origin preview path.
function attachments(value, path = '', out = []) {
  if (Array.isArray(value)) value.forEach((item, index) => attachments(item, `${path}[${index}]`, out));
  else if (value && typeof value === 'object') Object.entries(value).forEach(([field, item]) => attachments(item, path ? `${path}.${field}` : field, out));
  else if (typeof value === 'string' && ATTACHMENT_FIELD.test(path)) {
    const url = parseSafeExternalUrl(value, ['https:']);
    if (url && !out.some(item => item.url === url.href)) out.push({ path, url: url.href });
  }
  return out;
}

function scalarFields(value, path = '', out = []) {
  if (Array.isArray(value)) value.forEach((item, index) => scalarFields(item, `${path}[${index}]`, out));
  else if (value && typeof value === 'object') Object.entries(value).forEach(([field, item]) => scalarFields(item, path ? `${path}.${field}` : field, out));
  else if (!ATTACHMENT_FIELD.test(path)) out.push([path, text(value)]);
  return out;
}

const previewPath = (handoutId, studentId, lessonId, questionIndex, attachmentIndex) =>
  '/api/handout-answer/' + [handoutId, studentId, lessonId, questionIndex, attachmentIndex].join('/');
const extension = url => /\.([a-z0-9]{1,8})$/i.exec(new URL(url).pathname)?.[1].toLowerCase() || '';

function studentDetail(detail, { handoutId, studentId, lessonId }) {
  return detail.q_list.map((question, questionIndex) => {
    const head = without(question, ['ask_list']);
    const own = attachments(head);
    const asks = (Array.isArray(question.ask_list) ? question.ask_list : []).map((ask, askIndex) => {
      const files = attachments(ask);
      return {
        no: ask.ask_no ?? askIndex + 1,
        content: plainText(ask.content || ''),
        answer: plainText(ask.answer || ask.user_answer || ''),
        score: ask.score ?? null,
        full: ask.ask_score ?? null,
        attachments: files.map((file, index) => ({ path: file.path, kind: extension(file.url), preview: previewPath(handoutId, studentId, lessonId, questionIndex, own.length + index) })),
        fields: scalarFields(without(ask, TEXT_FIELDS)),
      };
    });
    return {
      no: question.q_no ?? questionIndex + 1,
      stem: plainText(question.content || question.q_content || question.title || ''),
      score: question.score ?? null,
      asks,
      attachments: own.map((file, index) => ({ path: file.path, kind: extension(file.url), preview: previewPath(handoutId, studentId, lessonId, questionIndex, index) })),
      fields: scalarFields(without(head, TEXT_FIELDS)),
    };
  });
}

// Rows keep the upstream field names as columns; nested question lists stay expandable.
function table(rows, hidden = HIDDEN_COLUMNS) {
  const columns = [];
  for (const row of rows) for (const key of Object.keys(row || {})) if (!hidden.includes(key) && !columns.includes(key)) columns.push(key);
  return {
    columns,
    rows: rows.map((row, index) => ({
      label: plainText(row?.content || row?.q_content || row?.title || row?.k_name || row?.knowledge_name || row?.name || ''),
      cells: columns.map(key => text(row?.[key])),
      nested: Array.isArray(row?.q_list) && row.q_list.length ? table(row.q_list, ['ask_list', 'content', 'q_content']) : null,
    })),
  };
}

const className = cls => cls.grade_name && !String(cls.name || '').startsWith(cls.grade_name)
  ? `${cls.grade_name}${cls.name || ''}` : (cls.name || `班级 ${cls.id}`);

const scope = b => ({ teaHandoutId: number(b.id, '讲义'), classId: number(b.classId, '班级'), lessonId: number(b.lessonId, '课次', 0) });

const handoutResultModules = {
  'handout-result-classes': read(async (a, b) => {
    const handoutId = number(b.id, '讲义');
    return (await a.features.loadHandoutResultClasses(handoutId)).map(cls => ({ id: Number(cls.id), name: className(cls) }));
  }),
  'handout-result-lessons': read(async (a, b) => {
    const teaHandoutId = number(b.id, '讲义'), classId = number(b.classId, '班级');
    return a.features.loadHandoutLessons({ teaHandoutId, classId });
  }),
  'handout-result-students': read(async (a, b) => {
    const { teaHandoutId, classId, lessonId } = scope(b);
    const result = await a.features.loadHandoutResults({ teaHandoutsId: teaHandoutId, classId, lessonId });
    const students = result.stu_list.map(student => ({ id: Number(student.stu_id), name: student.stu_name || String(student.stu_id), score: student.score ?? null, answered: Number(student.q_all_num) || 0, wrong: student.wrong_num ?? null }));
    return { students, summary: { total: students.length, done: students.filter(student => student.answered > 0).length, average: result.summary?.average_score ?? null } };
  }),
  'handout-result-student': read(async (a, b) => {
    const teaHandoutId = number(b.id, '讲义'), studentId = number(b.studentId, '学生'), lessonId = number(b.lessonId, '课次', 0);
    const detail = await a.features.loadHandoutStudentDetail({ teaHandoutId, studentId, lessonId });
    return { questions: studentDetail(detail, { handoutId: teaHandoutId, studentId, lessonId }) };
  }),
  'handout-result-questions': read(async (a, b) => {
    const args = scope(b);
    return table(await a.features.loadHandoutQuestionStats(args));
  }),
  'handout-result-knowledge': read(async (a, b) => {
    const args = scope(b);
    return table(await a.features.loadHandoutKnowledgeStats(args));
  }),
  'handout-result-rates': read(async (a, b) => {
    const handoutId = number(b.id, '讲义');
    return table(await a.features.loadHandoutRateList(handoutId), []);
  }),
};

// Resolves the upstream URL of one answer attachment from a fresh read; never accepts a URL from the browser.
async function answerAttachmentUrl(a, parts) {
  const [handoutId, studentId, lessonId, questionIndex, attachmentIndex] = parts.map(Number);
  if (![handoutId, studentId, questionIndex, attachmentIndex].every(Number.isSafeInteger) || handoutId <= 0 || studentId <= 0 || questionIndex < 0 || attachmentIndex < 0) {
    throw new ApiError('答案附件参数无效');
  }
  const detail = await a.features.loadHandoutStudentDetail({ teaHandoutId: handoutId, studentId, lessonId: Number.isSafeInteger(lessonId) && lessonId >= 0 ? lessonId : 0 });
  const files = attachments(without(detail.q_list[questionIndex], ['ask_list']));
  const askFiles = (Array.isArray(detail.q_list[questionIndex]?.ask_list) ? detail.q_list[questionIndex].ask_list : []).flatMap(ask => attachments(ask));
  const file = [...files, ...askFiles][attachmentIndex];
  if (!file) throw new ApiError('答案附件不存在或已变化');
  return file.url;
}

module.exports = { handoutResultModules, answerAttachmentUrl, attachments, table, studentDetail };
