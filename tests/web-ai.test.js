'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { ApiError } = require('../api');
const { aiModules } = require('../web/ai');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fiveg-web-ai-test-'));
}
const body = buffer => { const stream = Readable.from([buffer]); stream.off = stream.off.bind(stream); return stream; };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(run, predicate, label) {
  for (let i = 0; i < 200; i += 1) {
    const value = await run();
    if (predicate(value)) return value;
    await sleep(10);
  }
  throw new Error('timed out waiting for ' + label);
}

function account(features) {
  return { key: '10:71', client: { uid: '71', uid2: '', fetch: async () => ({}) }, features, store: { user: '测试教师' } };
}

test('book assistant context resolves books, chapter paths and the book_info shape', async t => {
  const baseDir = tempDir();
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const features = {
    async loadStage() { return 3; },
    async loadBooks() { return [{ id: 91, book_id: 91, book_name: '数学必修一', subject_id: 3, subject_name: '数学', press_id: 8, press_name: '人教版', grade_id: 0, volume_id: 0 }]; },
    async loadBookTree() { return [{ value: 3, prefix: 'sx' }]; },
    async loadBookCatalog() { throw new Error('should read the raw catalog endpoint'); },
  };
  const a = account(features);
  a.client.request = async (route, options) => {
    assert.equal(route, '/tea/test/teaching/book/catalog/');
    assert.equal(options.params.book_id, 91);
    return { catalog_list: [{ id: 500, name: '第一章', children: [{ id: 501, name: '第一节' }, { id: 502, name: '第二节' }] }] };
  };
  const ai = aiModules({ baseDir, chunkBytes: 8 });
  const books = await ai.modules['assistant-books'].run(a, {});
  assert.deepEqual(books.books, [{ id: 91, name: '数学必修一' }]);
  assert.equal(features.loadBooks && a.features.subject_key, undefined);
  const chapters = await ai.modules['assistant-chapters'].run(a, { bookId: 91 });
  assert.deepEqual(chapters.chapters, [{ id: 501, label: '第一章/第一节', ids: [500, 501] }, { id: 502, label: '第一章/第二节', ids: [500, 502] }]);
  const context = await ai.modules['assistant-context'].run(a, { assistantId: 12, bookId: 91, catalogId: 501 });
  assert.match(context.token, /^[0-9a-f-]{36}$/);
  assert.deepEqual(context.bookInfo, {
    stage_id: 3, subject_id: 3, subject_name: '数学', press_id: 8, press_name: '人教版',
    grade_id: 12, grade_name: '', volume_id: '', volume_name: '', book_id: 91, book_name: '数学必修一',
    c_id: 501, catalog_id: 501, parent_arr: [500, 501], catalog_name: '第一章/第一节', subject_key: 'sx',
  });
  await assert.rejects(ai.modules['assistant-context'].run(a, { assistantId: 12, bookId: 91, catalogId: 999 }), /章节已变化/);
  const resolved = ai.resolveStreamInput(a, [], context.token);
  assert.deepEqual(resolved.bookInfo, context.bookInfo);
  await assert.rejects(async () => ai.resolveStreamInput(a, [], 'other-token'), /上下文已失效/);
});

test('book assistants reject unusable textbooks and unknown stages', async () => {
  const baseDir = tempDir();
  const ai = aiModules({ baseDir, chunkBytes: 8 });
  const unusable = account({ async loadStage() { return 3; }, async loadBooks() { return [{ id: 91, subject_id: 3, press_id: 0 }]; } });
  assert.deepEqual((await ai.modules['assistant-books'].run(unusable, {})).books, []);
  const ambiguous = account({ async loadStage() { return 2; }, async loadBooks() { return [{ id: 91, book_name: '书', subject_id: 3, press_id: 8, grade_id: 7, volume_id: 1 }]; }, async loadBookTree() { return [{ value: 3, prefix: 'a' }, { value: 3, prefix: 'b' }]; } });
  await assert.rejects(ai.modules['assistant-books'].run(ambiguous, {}), /无法唯一匹配学科/);
  const wrongStage = account({ async loadStage() { return 9; } });
  await assert.rejects(ai.modules['assistant-books'].run(wrongStage, {}), /学段值/);
  fs.rmSync(baseDir, { recursive: true, force: true });
});

test('assistant attachments validate, stream, upload, parse and resolve into message resources', async t => {
  const baseDir = tempDir();
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const features = {
    async uploadAiAttachmentFile(filePath) {
      assert.equal(path.basename(filePath), '课件.pdf');
      assert.equal(fs.readFileSync(filePath).length, 8);
      return { id: 'ai-1', name: '课件.pdf', fileType: 'pdf', file_url: 'https://file.5gzhike.com/kt_ai/1.pdf', extract_text: '', size: '0.01M' };
    },
    async parseAiAttachment(item) { return { ...item, extract_text: '# 解析文本' }; },
  };
  const a = account(features);
  const ai = aiModules({ baseDir, chunkBytes: 5 });
  const prepare = ai.modules['assistant-attachment-prepare'].run.bind(ai.modules['assistant-attachment-prepare']);
  await assert.rejects(prepare(a, { fileName: 'a.exe', size: 10 }), /格式不受支持/);
  await assert.rejects(prepare(a, { fileName: 'a.pdf', size: 100 * 1024 * 1024 }), /100MB/);
  await assert.rejects(prepare(a, { fileName: 'a.pdf', size: 0 }), /100MB/);
  const prepared = await prepare(a, { fileName: '课件.pdf', size: 8 });
  assert.equal((await ai.modules['assistant-attachment-status'].run(a, {})).attachments[0].state, 'waiting');
  await assert.rejects(ai.receive(body(Buffer.alloc(4)), a, prepared.uploadId, 2), /进度已变化/);
  await assert.rejects(async () => ai.resolveStreamInput(a, [prepared.uploadId], ''), /尚未上传完成/);
  assert.deepEqual(await ai.receive(body(Buffer.alloc(5)), a, prepared.uploadId, 0), { received: false, offset: 5 });
  assert.deepEqual(await ai.receive(body(Buffer.alloc(3)), a, prepared.uploadId, 5), { received: true });
  const uploaded = await until(() => ai.modules['assistant-attachment-status'].run(a, {}), value => value.attachments.every(item => item.state === 'uploaded'), 'attachment upload');
  assert.equal(uploaded.attachments[0].parsed, false);
  const parsed = await ai.modules['assistant-attachment-parse'].run(a, { uploadId: prepared.uploadId, assistantId: 51 });
  assert.deepEqual(parsed, { parsed: true, name: '课件.pdf', fileType: 'pdf' });
  assert.equal((await ai.modules['assistant-attachment-status'].run(a, {})).attachments[0].parsed, true);
  const resources = ai.resolveStreamInput(a, [prepared.uploadId], '').resources;
  assert.equal(resources.length, 1);
  assert.equal(resources[0].extract_text, '# 解析文本');
  assert.equal(resources[0].file_url, 'https://file.5gzhike.com/kt_ai/1.pdf');
  await assert.rejects(async () => ai.resolveStreamInput(a, Array.from({ length: 11 }, () => prepared.uploadId), ''), /最多携带 10 个附件/);
  assert.deepEqual(await ai.modules['assistant-attachment-remove'].run(a, { uploadId: prepared.uploadId }), { removed: true });
  assert.deepEqual((await ai.modules['assistant-attachment-status'].run(a, {})).attachments, []);
  await assert.rejects(ai.modules['assistant-attachment-remove'].run(a, { uploadId: prepared.uploadId }), /不存在/);
  await ai.clear(a);
  assert.equal(fs.existsSync(baseDir) ? fs.readdirSync(baseDir).length : 0, 0);
});

test('assistant attachment upload failures and uncertain results are surfaced without retry', async t => {
  const baseDir = tempDir();
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const a = account({ async uploadAiAttachmentFile() { throw new ApiError('AI 附件 OSS 上传结果未知，请先核对网页与 OSS，不要自动重试', undefined, true); } });
  const ai = aiModules({ baseDir, chunkBytes: 8 });
  const prepared = await ai.modules['assistant-attachment-prepare'].run(a, { fileName: '课件.pdf', size: 8 });
  await ai.receive(body(Buffer.alloc(8)), a, prepared.uploadId, 0);
  const status = await until(() => ai.modules['assistant-attachment-status'].run(a, {}), value => value.attachments[0]?.state === 'uncertain', 'uncertain attachment');
  assert.match(status.attachments[0].error, /结果未知/);
  await assert.rejects(async () => ai.resolveStreamInput(a, [prepared.uploadId], ''), /尚未上传完成/);
  const failed = account({ async uploadAiAttachmentFile() { throw new ApiError('无法读取 AI 附件'); } });
  const other = aiModules({ baseDir, chunkBytes: 8 });
  const second = await other.modules['assistant-attachment-prepare'].run(failed, { fileName: '课件.pdf', size: 8 });
  await other.receive(body(Buffer.alloc(8)), failed, second.uploadId, 0);
  const failedStatus = await until(() => other.modules['assistant-attachment-status'].run(failed, {}), value => value.attachments[0]?.state === 'failed', 'failed attachment');
  assert.equal(failedStatus.attachments[0].error, '无法读取 AI 附件');
});

test('lesson plan templates save with the original resource list and read the list back', async () => {
  const baseDir = tempDir();
  const templates = [{ temp_id: 12, temp_info: { book_name: '教材', catalog_name: '课文', target: '目标', res_list: [{ id: 'r1' }] } }];
  const saved = [];
  const features = {
    async loadTeachingPlanTemplates() { return templates.map(row => ({ ...row, temp_info: { ...row.temp_info } })); },
    async loadCurrentCatalog() { return { subject_id: 20 }; },
    async loadTeachingPlanRecommendations() { return [{ id: 5, course_name: '推荐课' }]; },
    async saveTeachingPlanTemplate(info) { saved.push(info); templates.push({ temp_id: 13, temp_info: { book_name: info.book_name, catalog_name: info.catalog_name, target: info.target, res_list: info.res_list } }); return {}; },
    async deleteTeachingPlanTemplate(id) { const index = templates.findIndex(row => row.temp_id === id); if (index >= 0) templates.splice(index, 1); return true; },
  };
  const a = account(features);
  const ai = aiModules({ baseDir, chunkBytes: 8 });
  const options = await ai.modules['plan-options'].run(a, {});
  assert.deepEqual(options.courses, [{ id: 5, name: '推荐课' }]);
  await assert.rejects(ai.modules['plan-save'].run(a, { id: 12, bookName: '教材', catalogName: '课文', target: '' }), /教学目标/);
  assert.deepEqual(await ai.modules['plan-save'].run(a, { id: 12, bookName: '教材', catalogName: '新课文', target: '新目标' }), { saved: true, readback: true, message: '' });
  assert.deepEqual(saved[0].res_list, [{ id: 'r1' }]);
  assert.equal(saved[0].book_name, '教材');
  assert.deepEqual(saved[0].course_name, '');
  await assert.rejects(ai.modules['plan-save'].run(a, { id: 999, bookName: '教材', catalogName: '课文', target: '目标' }), /模板已变化/);
  assert.deepEqual(await ai.modules['plan-delete'].run(a, { id: 12 }), { deleted: true, readback: true, message: '' });
  const missing = account({ ...features, async loadTeachingPlanTemplates() { throw new Error('网络失败'); } });
  const pending = aiModules({ baseDir, chunkBytes: 8 });
  const pendingSave = await pending.modules['plan-save'].run(missing, { id: 0, bookName: '书', catalogName: '文', target: '标' });
  assert.equal(pendingSave.readback, false);
  assert.match(pendingSave.message, /回读失败/);
  fs.rmSync(baseDir, { recursive: true, force: true });
});

test('report options and students pass through the analysis report reads', async () => {
  const baseDir = tempDir();
  const calls = [];
  const a = account({
    async loadAnalysisReportOptions() { calls.push('options'); return { stageId: 2, grades: ['七年级'], classes: [{ id: 20, name: '一班', gradeName: '七年级', classType: 1 }], subjects: ['数学'] }; },
    async loadAnalysisReportStudents(classId) { calls.push(['students', classId]); return ['林同学']; },
  });
  const ai = aiModules({ baseDir, chunkBytes: 8 });
  assert.deepEqual(await ai.modules['report-options'].run(a, {}), { stageId: 2, grades: ['七年级'], classes: [{ id: 20, name: '一班', gradeName: '七年级', classType: 1 }], subjects: ['数学'] });
  assert.deepEqual(await ai.modules['report-students'].run(a, { classId: 20 }), ['林同学']);
  await assert.rejects(async () => ai.modules['report-students'].run(a, { classId: 0 }), /班级无效/);
  assert.deepEqual(calls, ['options', ['students', 20]]);
  fs.rmSync(baseDir, { recursive: true, force: true });
});