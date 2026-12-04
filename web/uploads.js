// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { createWriteStream } = require('node:fs');
const { mkdir, rm, stat, truncate, utimes } = require('node:fs/promises');
const { basename, dirname, extname, join } = require('node:path');
const { pipeline } = require('node:stream/promises');
const { ApiError } = require('../api');
const { RecordedUploadTask } = require('../recorded-task');
const { inspectVideoFile, MAX_FILE_BYTES, ALLOWED_EXTENSIONS } = require('../recorded-upload');
const { materialFileInfo } = require('../oss-upload');

const read = run => ({ run });
const write = (lock, run) => ({ write: true, lock, run });
const list = value => Array.isArray(value) ? value : [];
const text = (value, length) => typeof value === 'string' ? value.trim().slice(0, length) : '';
const number = (value, label) => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new ApiError(`${label}无效`);
  return parsed;
};
const safeName = name => {
  const clean = basename(String(name || '')).replace(/[\x00-\x1f\x7f/\\]/g, '_').slice(0, 180);
  if (!clean || clean === '.' || clean === '..') throw new ApiError('文件名无效');
  return clean;
};
const CHUNK_BYTES = 8 * 1024 * 1024;
const courseTypes = [{ id: 1, name: '常态课' }, { id: 2, name: '公开课' }, { id: 3, name: '示范课' }, { id: 4, name: '教研课' }];

const snapshotBytes = filePath => { try { return require('node:fs').statSync(filePath).size; } catch { return 0; } };

// Appends one chunk at the declared offset; a failed chunk is rolled back so the browser can resend it.
async function appendTo(req, filePath, offset, length) {
  let current = 0;
  try { current = (await stat(filePath)).size; } catch { current = 0; }
  if (current !== offset) throw new ApiError('上传进度已变化，请重新准备');
  let size = 0;
  const guard = chunk => { size += chunk.length; if (size > length) req.destroy(new Error('oversize')); };
  req.on('data', guard);
  try { await pipeline(req, createWriteStream(filePath, { flags: offset ? 'a' : 'wx', mode: 0o600 })); }
  catch { await truncate(filePath, offset).catch(() => {}); throw new ApiError('分片大小超出声明值或传输中断'); }
  req.off('data', guard);
  if (size !== length) { await truncate(filePath, offset).catch(() => {}); throw new ApiError('分片大小与声明不一致'); }
  return offset + size;
}

function uploadManager({ baseDir, chunkBytes = CHUNK_BYTES }) {
  const accounts = new Map();
  const keyOf = a => String(a.key || a.client?.uid || '');
  const dirOf = key => join(baseDir, createHash('sha256').update(key).digest('hex').slice(0, 32));

  async function cleanup(value) {
    if (value.session?.path) await rm(dirname(value.session.path), { recursive: true, force: true }).catch(() => {});
    value.session = null;
  }

  async function create(a, key) {
    const dir = dirOf(key);
    const task = new RecordedUploadTask({ features: a.features, stateFile: join(dir, 'recorded-state.json'), fetchImpl: a.uploadFetch || a.client.fetch });
    await task.load();
    const value = { dir, task, session: null, material: null, startError: '' };
    task.subscribe((snapshot, event) => { if (['complete', 'cancelled'].includes(event)) { void cleanup(value); if (event === 'complete') value.taskCompleted = true; } });
    return value;
  }
  function entry(a) {
    const key = keyOf(a);
    if (!accounts.has(key)) {
      const pending = create(a, key);
      accounts.set(key, pending);
      // 初始化失败（例如状态文件不可读）时移除缓存，下一次请求可重新尝试。
      pending.catch(() => { if (accounts.get(key) === pending) accounts.delete(key); });
    }
    return accounts.get(key);
  }

  const recordedView = value => {
    if (value.taskCompleted) return { task: null, startError: value.startError };
    const task = value.task.snapshot();
    if (!task) return { task: null, startError: value.startError };
    return {
      task: {
        title: task.title, fileName: task.fileName, fileSize: task.fileSize, phase: task.phase, phaseLabel: task.phaseLabel,
        progress: Math.round((Number(task.progress) || 0) * 10) / 10, status: task.status, active: task.active,
        needsFile: task.needsFile, canPause: task.canPause, canResume: task.canResume, canCancel: task.canCancel, error: task.error || '',
      },
      startError: value.startError,
    };
  };
  const materialView = value => {
    const session = value.material;
    if (!session) return { uploadId: '', files: [] };
    return { uploadId: session.id, catalogId: session.catalogId, gradeId: session.gradeId, files: session.files.map(file => ({ index: file.index, name: file.name, bytes: file.bytes, materialType: file.materialType, state: file.state, progress: file.progress, error: file.error })) };
  };

  const modules = {
    'recorded-upload-options': read(async a => {
      await a.features.loadRecordedOptions();
      return { grades: list(a.features.recordedGrades), subjects: list(a.features.recordedSubjects), courseTypes, maxBytes: MAX_FILE_BYTES, extensions: ALLOWED_EXTENSIONS };
    }),
    'recorded-upload-prepare': write('recorded-upload-prepare', async (a, b) => {
      const value = await entry(a);
      if (value.task.snapshot()?.active) throw new ApiError('已有未完成的上传任务，请先继续或取消原任务');
      const fileName = safeName(b.fileName), fileSize = Number(b.fileSize);
      if (!ALLOWED_EXTENSIONS.includes(extname(fileName).toLowerCase())) throw new ApiError('不支持该格式，请选择 MP4、MOV、AVI、MKV、TS 或 WMV 视频');
      if (!Number.isSafeInteger(fileSize) || fileSize <= 0 || fileSize > MAX_FILE_BYTES) throw new ApiError('单个视频文件不能超过 20GB，且不能为空');
      const meta = { title: text(b.title, 100), gradeId: number(b.gradeId, '年级'), subjectId: number(b.subjectId, '学科'), courseType: number(b.courseType, '课堂类型'), teachingConcept: text(b.teachingConcept, 200) };
      if (!meta.title) throw new ApiError('请输入课堂名称');
      await cleanup(value);
      const id = randomUUID();
      value.session = { id, path: join(value.dir, id, fileName), fileName, fileSize, mtime: Math.floor(Number(b.fileLastModified)) || Date.now(), meta, received: false };
      value.startError = '';
      await mkdir(join(value.dir, id), { recursive: true, mode: 0o700 });
      return { uploadId: id };
    }),
    'recorded-upload-status': read(async a => recordedView(await entry(a))),
    'recorded-upload-pause': write('recorded-upload-control', async a => {
      const value = await entry(a);
      if (!value.task.snapshot()?.canPause) throw new ApiError('当前没有正在上传的任务');
      await value.task.pause();
      return recordedView(value);
    }),
    'recorded-upload-resume': write('recorded-upload-control', async a => {
      const value = await entry(a);
      const snapshot = value.task.snapshot();
      if (!snapshot?.canResume) throw new ApiError('当前没有可继续的上传任务');
      if (value.task.uploadPromise) throw new ApiError('上传已在进行');
      if (value.session?.received) {
        value.startError = '';
        value.task.resume(value.session.path).catch(error => { value.startError = error.message || '继续上传失败'; });
        return { resumed: true, uploadId: '' };
      }
      // 服务重启后原文件不在本机：签发新会话，由浏览器重新发送同一文件后从断点继续。
      const id = randomUUID(), fileName = safeName(snapshot.fileName);
      value.session = { id, path: join(value.dir, id, fileName), fileName, fileSize: Number(snapshot.fileSize), mtime: Number(snapshot.fileLastModified) || Date.now(), meta: null, received: false };
      await mkdir(join(value.dir, id), { recursive: true, mode: 0o700 });
      return { resumed: false, uploadId: id };
    }),
    'recorded-upload-cancel': write('recorded-upload-control', async a => {
      const value = await entry(a);
      const snapshot = value.task.snapshot();
      if (!snapshot) { await cleanup(value); return { cancelled: true }; }
      if (!snapshot.canCancel) throw new ApiError(snapshot.phase === 'verifying' ? '文件已上传完成，正在校验，暂时无法取消' : '当前任务不能取消');
      await value.task.cancel();
      await cleanup(value);
      return { cancelled: true };
    }),
    'material-upload-options': read(async a => {
      const catalog = await a.features.loadCurrentCatalog();
      const bookId = Number(catalog.book_id || catalog.id), gradeId = Number(catalog.grade_id);
      if (!bookId || !gradeId) throw new ApiError('当前教材未提供网页所需 book_id/grade_id，拒绝猜测');
      const leaves = [];
      const visit = (items, depth) => items.forEach(item => {
        const children = list(item.children || item.child_list || item.c_list);
        const id = Number(item.id ?? item.c_id);
        if (Number.isSafeInteger(id) && id > 0 && !children.length) leaves.push({ id, name: String(item.name || item.c_name || `章节 ${id}`), depth });
        visit(children, depth + 1);
      });
      const rawCatalog = await a.client.request('/tea/test/teaching/book/catalog/', { params: { book_id: bookId } });
      visit(Array.isArray(rawCatalog) ? rawCatalog : list(rawCatalog?.catalog_list), 0);
      if (!leaves.length) throw new ApiError('当前教材没有可选章节叶节点');
      return { bookId, gradeId, bookName: catalog.book_name || catalog.name || '', chapters: leaves };
    }),
    'material-upload-prepare': write('material-upload-prepare', async (a, b) => {
      const value = await entry(a);
      const files = list(b.files);
      if (!files.length || files.length > 20) throw new ApiError('请选择 1～20 个素材文件');
      const infos = files.map(file => {
        const original = safeName(file?.name), bytes = Number(file?.size);
        try { return { original, bytes, info: materialFileInfo(original, bytes) }; }
        catch (error) { throw new ApiError(error.message || '素材文件无效'); }
      });
      await cleanup(value);
      const id = randomUUID();
      value.material = {
        id, catalogId: number(b.catalogId, '章节'), gradeId: number(b.gradeId, '年级'),
        files: infos.map(({ original, info, bytes }, index) => ({ index, name: info.name, bytes, materialType: info.materialType, state: 'waiting', progress: 0, error: '', item: null, path: join(value.dir, id + '-material-' + index, original) })),
      };
      for (const file of value.material.files) await mkdir(dirname(file.path), { recursive: true, mode: 0o700 });
      return { uploadId: id, files: value.material.files.map(file => ({ index: file.index, name: file.name, materialType: file.materialType })) };
    }),
    'material-upload-status': read(async a => materialView(await entry(a))),
    'material-upload-register': write('material-upload-register', async (a, b) => {
      const value = await entry(a);
      const session = value.material;
      if (!session || session.id !== String(b.uploadId || '')) throw new ApiError('素材上传会话已失效，请重新选择文件');
      if (session.files.some(file => file.state !== 'uploaded')) throw new ApiError('仍有文件未上传完成或结果未知，不能登记');
      const edits = new Map(list(b.items).map(item => [Number(item?.index), item]));
      const materials = session.files.map(file => {
        const edit = edits.get(file.index) || {};
        const materialType = [1, 2, 3, 4, 5, 6].includes(Number(edit.materialType)) ? Number(edit.materialType) : file.item.material_type;
        return { ...file.item, name: text(edit.name, 20) || file.item.name, material_type: materialType, share: [1, 2].includes(Number(edit.share)) ? Number(edit.share) : 2 };
      });
      try { await a.features.addMaterial(materials, { catalogId: session.catalogId, gradeId: session.gradeId, teacherName: a.store?.user || '' }); }
      catch (error) { if (error?.uncertain) value.material = null; throw error; }
      try {
        const rows = await a.features.loadHandoutResources({ resourceType: 2, fromPlatform: 0, catalogId: session.catalogId, curPage: 1, perPage: 20 });
        if (materials.every(item => rows.some(row => String(row.name || '') === item.name))) { value.material = null; return { registered: true, readback: true, message: '' }; }
        return { registered: true, readback: false, message: '素材登记已提交，但我的素材列表尚未回读到全部文件；请刷新核对，不要重复登记' };
      } catch (error) {
        return { registered: true, readback: false, message: `素材登记已提交，但列表回读失败：${error.message || '未知错误'}；请刷新核对，不要重复登记` };
      }
    }),
  };

  // Raw chunk routes: the browser sends the file in slices at a declared offset, never an upstream URL or OSS credential.
  async function receive(a, req, kind, uploadId, first, second) {
    const value = await entry(a);
    if (kind === 'recorded') {
      const session = value.session;
      if (!session || session.id !== uploadId || session.received) throw new ApiError('上传会话已失效，请重新准备');
      if (value.task.uploadPromise) throw new ApiError('上传已在进行');
      const offset = Number(first);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset >= session.fileSize) throw new ApiError('分片偏移无效');
      if (offset === 0 && snapshotBytes(session.path) > 0) throw new ApiError('上传进度已变化，请重新准备');
      if (offset > snapshotBytes(session.path)) throw new ApiError('分片偏移无效');
      const total = await appendTo(req, session.path, offset, Math.min(chunkBytes, session.fileSize - offset));
      if (total < session.fileSize) return { received: false, offset: total };
      await utimes(session.path, session.mtime / 1000, session.mtime / 1000);
      const snapshot = value.task.snapshot();
      if (!snapshot?.active) await inspectVideoFile(session.path);
      session.received = true;
      value.startError = '';
      const run = snapshot?.active ? value.task.resume(session.path) : value.task.start({ filePath: session.path, ...session.meta });
      run.catch(async error => { value.startError = error.message || '上传失败'; if (!value.task.snapshot()) await cleanup(value); });
      return { received: true, resuming: Boolean(snapshot?.active) };
    }
    const session = value.material;
    const index = Number(first);
    const file = session?.files.find(item => item.index === index);
    if (!session || session.id !== uploadId || !file || !['waiting', 'receiving'].includes(file.state)) throw new ApiError('上传会话已失效，请重新选择文件');
    const offset = Number(second);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= file.bytes) throw new ApiError('分片偏移无效');
    const total = await appendTo(req, file.path, offset, Math.min(chunkBytes, file.bytes - offset));
    if (total < file.bytes) { file.state = 'receiving'; return { received: false, offset: total }; }
    file.state = 'uploading';
    a.features.uploadMaterialFile(file.path, { progress: percent => { file.progress = percent; } }).then(item => {
      file.item = item; file.state = 'uploaded'; file.progress = 100;
      return rm(file.path, { force: true });
    }).catch(error => {
      file.state = error?.uncertain ? 'uncertain' : 'failed';
      file.error = error?.message || '上传失败';
      return rm(file.path, { force: true });
    });
    return { received: true };
  }

  async function clear(a) {
    const key = keyOf(a);
    const pending = accounts.get(key);
    accounts.delete(key);
    if (!pending) return;
    const value = await pending.catch(() => null);
    if (!value) return;
    try { if (value.task.snapshot()?.canCancel) await value.task.cancel(); } catch { /* 退出时尽力取消，临时文件仍会清理 */ }
    await rm(value.dir, { recursive: true, force: true }).catch(() => {});
  }

  return { modules, receive, clear };
}

module.exports = { uploadManager, appendTo, safeName, CHUNK_BYTES };
