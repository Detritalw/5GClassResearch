// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { mkdir, rm, stat } = require('node:fs/promises');
const { basename, dirname, extname, join } = require('node:path');
const { ApiError } = require('../api');
const { BOOK_ASSISTANT_IDS } = require('../ai-stream');
const { MAX_AI_ATTACHMENT_BYTES } = require('../oss-upload');
const { appendTo } = require('./uploads');

const read = run => ({ run });
const write = (lock, run) => ({ write: true, lock, run });
const list = value => Array.isArray(value) ? value : [];
const text = (value, length) => typeof value === 'string' ? value.trim().slice(0, length) : '';
const number = (value, label) => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new ApiError(`${label}无效`);
  return parsed;
};
const ATTACHMENT_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'doc', 'docx', 'ppt', 'pptx', 'pdf']);
const safeName = name => {
  const clean = basename(String(name || '')).replace(/[\x00-\x1f\x7f/\\]/g, '_').slice(0, 180);
  if (!clean || clean === '.' || clean === '..') throw new ApiError('附件文件名无效');
  return clean;
};

function aiModules({ baseDir, chunkBytes }) {
  function state(a) {
    if (!a.aiState) {
      const key = String(a.key || a.client?.uid || '');
      a.aiState = { dir: join(baseDir, createHash('sha256').update('ai:' + key).digest('hex').slice(0, 32)), attachments: new Map(), context: null };
    }
    return a.aiState;
  }
  const view = attachment => ({ uploadId: attachment.id, name: attachment.name, fileType: attachment.fileType, state: attachment.state, progress: attachment.progress, error: attachment.error, parsed: Boolean(attachment.item?.extract_text) });

  // 教辅教材列表：只保留网页构造 book_info 所需字段齐全的教材，并按教材树补齐学科 key。
  async function usableBooks(a) {
    const stageId = Number(await a.features.loadStage()) || 0;
    if (![1, 2, 3].includes(stageId)) throw new ApiError('当前学段值不在网页已证实范围内，无法构造教辅上下文');
    const books = (await a.features.loadBooks()).filter(book => Number(book.subject_id) > 0 && Number(book.press_id) > 0 && Number(book.id || book.book_id) > 0 && (stageId === 3 || (Number(book.grade_id) > 0 && Number(book.volume_id) > 0)));
    if (books.some(book => typeof book.subject_key !== 'string' || book.subject_key.length < 2)) {
      const tree = await a.features.loadBookTree();
      for (const book of books) {
        if (typeof book.subject_key === 'string' && book.subject_key.length >= 2) continue;
        const matches = tree.filter(node => Number(node.value) === Number(book.subject_id));
        if (matches.length !== 1 || matches[0].prefix.length < 2) throw new ApiError('教材树无法唯一匹配学科，拒绝构造教辅上下文');
        book.subject_key = matches[0].prefix.slice(0, 2);
      }
    }
    return { stageId, books: books.filter(book => typeof book.subject_key === 'string' && book.subject_key.length >= 2) };
  }

  const modules = {
    'assistant-books': read(async a => {
      const { stageId, books } = await usableBooks(a);
      return { stageId, books: books.map(book => ({ id: Number(book.id || book.book_id), name: String(book.book_name || book.name || `教材 ${book.id}`) })) };
    }),
    'assistant-chapters': read(async (a, b) => {
      const bookId = number(b.bookId, '教材');
      const tree = await a.client.request('/tea/test/teaching/book/catalog/', { params: { book_id: bookId } });
      const rows = [];
      const walk = (nodes, pathIds, pathNames, depth) => list(nodes).forEach(node => {
        const id = Number(node.id ?? node.c_id);
        if (!Number.isSafeInteger(id) || id <= 0) return;
        const ids = [...pathIds, id], names = [...pathNames, String(node.name || node.c_name || `章节 ${id}`)];
        const children = list(node.children || node.child_list || node.c_list);
        rows.push({ id, label: names.join('/'), ids, depth });
        walk(children, ids, names, depth + 1);
      });
      walk(Array.isArray(tree) ? tree : list(tree?.catalog_list), [], [], 0);
      const leaves = rows.filter(row => !rows.some(other => other.ids.length > row.ids.length && other.ids[row.ids.length - 1] === row.id));
      if (!leaves.length) throw new ApiError('所选教材没有可选章节叶节点');
      return { bookId, chapters: leaves.map(row => ({ id: row.id, label: row.label, ids: row.ids })) };
    }),
    'assistant-context': read(async (a, b) => {
      const assistantId = number(b.assistantId, '助手');
      const bookId = number(b.bookId, '教材'), catalogId = number(b.catalogId, '章节');
      const chapters = (await modules['assistant-chapters'].run(a, { bookId })).chapters;
      const chapter = chapters.find(row => row.id === catalogId);
      if (!chapter) throw new ApiError('所选章节已变化，请重新选择');
      // 网页构造 book_info 需要教材原始字段；以本次重新读取并补齐学科 key 的教材为准。
      const { stageId, books } = await usableBooks(a);
      const raw = books.find(book => Number(book.id || book.book_id) === bookId);
      if (!raw) throw new ApiError('所选教材已变化，请重新选择');
      const bookInfo = {
        stage_id: stageId,
        subject_id: Number(raw.subject_id), subject_name: String(raw.subject_name || raw.subject || ''),
        press_id: Number(raw.press_id), press_name: String(raw.press_name || ''),
        grade_id: stageId === 3 ? 12 : Number(raw.grade_id), grade_name: stageId === 3 ? '' : String(raw.grade_name || ''),
        volume_id: stageId === 3 ? '' : Number(raw.volume_id), volume_name: stageId === 3 ? '' : String(raw.volume_name || ''),
        book_id: stageId === 3 ? Number(raw.book_id || raw.id) : '', book_name: stageId === 3 ? String(raw.book_name || raw.name || '') : '',
        c_id: chapter.id, catalog_id: chapter.id, parent_arr: chapter.ids, catalog_name: chapter.label,
        subject_key: raw.subject_key,
      };
      if (!bookInfo.subject_name || !bookInfo.press_name || !bookInfo.subject_key || !bookInfo.catalog_name) throw new ApiError('教材缺少网页保存的学科 key/学科/出版社名称，拒绝构造上下文');
      const token = randomUUID();
      state(a).context = { token, assistantId, bookInfo, expires: Date.now() + 30 * 60 * 1000 };
      return { token, assistantId, bookInfo, bookName: String(raw.book_name || raw.name || ''), chapterName: chapter.label };
    }),
    'assistant-attachment-prepare': write('assistant-attachment', async (a, b) => {
      const value = state(a);
      const fileName = safeName(b.fileName), bytes = Number(b.size);
      if (!ATTACHMENT_EXTENSIONS.has(extname(fileName).slice(1).toLowerCase())) throw new ApiError('AI 附件格式不受支持（jpg/jpeg/png/doc/docx/ppt/pptx/pdf）');
      if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes >= MAX_AI_ATTACHMENT_BYTES) throw new ApiError('AI 附件必须小于 100MB');
      const id = randomUUID();
      await mkdir(join(value.dir, id), { recursive: true, mode: 0o700 });
      value.attachments.set(id, { id, name: fileName, bytes, path: join(value.dir, id, fileName), state: 'waiting', progress: 0, error: '', item: null, received: false, fileType: '' });
      return { uploadId: id, maxBytes: MAX_AI_ATTACHMENT_BYTES };
    }),
    'assistant-attachment-status': read(async a => ({ attachments: [...state(a).attachments.values()].map(view) })),
    'assistant-attachment-parse': write('assistant-attachment', async (a, b) => {
      const attachment = state(a).attachments.get(String(b.uploadId || ''));
      if (!attachment?.item) throw new ApiError('附件尚未上传完成，不能解析');
      const assistantId = Number(b.assistantId) || 0;
      if (!['image', 'pdf', 'word', 'ppt'].includes(attachment.item.fileType)) throw new ApiError('当前附件类型不支持网页解析');
      const item = await a.features.parseAiAttachment(attachment.item, assistantId);
      attachment.item = item;
      return { parsed: true, name: attachment.name, fileType: item.fileType };
    }),
    'assistant-attachment-remove': write('assistant-attachment', async (a, b) => {
      const value = state(a);
      const id = String(b.uploadId || '');
      const attachment = value.attachments.get(id);
      if (!attachment) throw new ApiError('附件不存在或已移除');
      value.attachments.delete(id);
      await rm(dirname(attachment.path), { recursive: true, force: true }).catch(() => {});
      return { removed: true };
    }),
    'plan-save': write('plan', async (a, b) => {
      const templateId = Number(b.id) || 0;
      const fields = {
        book_name: text(b.bookName, 200), catalog_name: text(b.catalogName, 200), target: text(b.target, 2000),
        course_name: text(b.courseName, 200), course_step: text(b.courseStep, 2000), other_require: text(b.otherRequire, 2000),
      };
      if (!fields.book_name || !fields.catalog_name || !fields.target) throw new ApiError('请填写网页要求的教材、课文和教学目标');
      let resList = [];
      if (templateId) {
        const templates = await a.features.loadTeachingPlanTemplates();
        const template = templates.find(row => Number(row.temp_id) === templateId);
        if (!template) throw new ApiError('模板已变化，请刷新后重试');
        resList = list(template.temp_info?.res_list);
      }
      await a.features.saveTeachingPlanTemplate({ ...fields, res_list: resList });
      try {
        const templates = await a.features.loadTeachingPlanTemplates();
        const found = templates.some(row => row.temp_info && ['book_name', 'catalog_name', 'target'].every(key => String(row.temp_info[key] || '') === fields[key]));
        return found
          ? { saved: true, readback: true, message: '' }
          : { saved: true, readback: false, message: '模板已提交，但列表回读未找到对应模板；请刷新核对，不要重复保存' };
      } catch (error) {
        return { saved: true, readback: false, message: `模板已提交，但列表回读失败：${error.message || '未知错误'}；请刷新核对，不要重复保存` };
      }
    }),
    'plan-delete': write('plan', async (a, b) => {
      const tempId = number(b.id, '模板');
      await a.features.deleteTeachingPlanTemplate(tempId);
      try {
        const templates = await a.features.loadTeachingPlanTemplates();
        return templates.some(row => Number(row.temp_id) === tempId)
          ? { deleted: true, readback: false, message: '删除已提交，但列表仍回读到该模板；请刷新核对，不要重复删除' }
          : { deleted: true, readback: true, message: '' };
      } catch (error) {
        return { deleted: true, readback: false, message: `删除已提交，但列表回读失败：${error.message || '未知错误'}；请刷新核对，不要重复删除` };
      }
    }),
    'plan-options': read(async a => {
      const templates = await a.features.loadTeachingPlanTemplates();
      const catalog = await a.features.loadCurrentCatalog();
      const subjectId = Number(catalog.subject_id) || 0;
      let courses = [];
      try { if (subjectId) courses = await a.features.loadTeachingPlanRecommendations(subjectId); } catch { courses = []; }
      return { templates, courses: list(courses).map(row => ({ id: Number(row.id) || 0, name: String(row.course_name || row.name || '') })).filter(row => row.id || row.name) };
    }),
    'report-options': read(a => a.features.loadAnalysisReportOptions()),
    'report-students': read((a, b) => a.features.loadAnalysisReportStudents(number(b.classId, '班级'))),
  };

  // Resolves the browser's upload ids and context token to authoritative server-side objects.
  function resolveStreamInput(a, resourceIds, contextToken) {
    const value = state(a);
    const resources = list(resourceIds).map(id => {
      const attachment = value.attachments.get(String(id));
      if (!attachment?.item || !attachment.received) throw new ApiError('附件尚未上传完成，不能随消息发送');
      return attachment.item;
    });
    if (resources.length > 10) throw new ApiError('单条消息最多携带 10 个附件');
    let bookInfo = null;
    if (contextToken) {
      const context = value.context;
      if (!context || context.token !== String(contextToken) || context.expires < Date.now()) throw new ApiError('教辅教材上下文已失效，请重新选择');
      bookInfo = context.bookInfo;
    }
    return { resources, bookInfo };
  }

  async function receive(req, a, uploadId, start) {
    const attachment = state(a).attachments.get(String(uploadId || ''));
    if (!attachment || attachment.received) throw new ApiError('附件上传会话已失效，请重新准备');
    const offset = Number(start);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= attachment.bytes) throw new ApiError('分片偏移无效');
    let current = 0;
    try { current = (await stat(attachment.path)).size; } catch { current = 0; }
    if (current !== offset) throw new ApiError('上传进度已变化，请重新准备');
    const total = await appendTo(req, attachment.path, offset, Math.min(chunkBytes, attachment.bytes - offset));
    if (total < attachment.bytes) { attachment.state = 'receiving'; return { received: false, offset: total }; }
    attachment.state = 'uploading';
    attachment.received = true;
    a.features.uploadAiAttachmentFile(attachment.path).then(async item => {
      attachment.item = item;
      attachment.fileType = item.fileType;
      attachment.state = 'uploaded';
      attachment.progress = 100;
      await rm(attachment.path, { force: true }).catch(() => {});
    }).catch(error => {
      attachment.state = error?.uncertain ? 'uncertain' : 'failed';
      attachment.error = error?.message || '附件上传失败';
      return rm(attachment.path, { force: true }).catch(() => {});
    });
    return { received: true };
  }

  async function clear(a) {
    const value = a.aiState;
    if (!value) return;
    a.aiState = null;
    await rm(value.dir, { recursive: true, force: true }).catch(() => {});
  }

  return { modules, receive, resolveStreamInput, clear };
}

module.exports = { aiModules };