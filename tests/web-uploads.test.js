'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { ApiClient, ApiError } = require('../api');
const { FeatureStore } = require('../features');
const { uploadManager, appendTo, safeName, CHUNK_BYTES } = require('../web/uploads');

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fiveg-web-upload-test-'));
  return dir;
}

function mp4Bytes(durationMs = 125000) {
  const ftyp = Buffer.alloc(16); ftyp.writeUInt32BE(16, 0); ftyp.write('ftypisom', 4, 'latin1');
  const payload = Buffer.alloc(100);
  payload.writeUInt32BE(1000, 12);
  payload.writeUInt32BE(durationMs, 16);
  const mvhd = Buffer.concat([Buffer.alloc(8), payload]); mvhd.writeUInt32BE(mvhd.length, 0); mvhd.write('mvhd', 4, 'latin1');
  const moov = Buffer.concat([Buffer.alloc(8), mvhd]); moov.writeUInt32BE(moov.length, 0); moov.write('moov', 4, 'latin1');
  return Buffer.concat([ftyp, moov]);
}

function ossResponse(body, { etag = '"0123456789abcdef0123456789abcdef"', ok = true } = {}) {
  return { ok, headers: { get: name => String(name).toLowerCase() === 'etag' ? etag : null }, text: async () => body };
}

function account({ baseDir, gate = null, rows = [], partSize = 64, chunkBytes = CHUNK_BYTES } = {}) {
  const calls = [], oss = [];
  let partNumber = 0;
  const fetchImpl = async (url, options = {}) => {
    const target = new URL(String(url));
    if (target.host.endsWith('.aliyuncs.com')) {
      oss.push({ method: options.method, url: target, body: options.body });
      if (options.method === 'POST' && target.searchParams.has('uploads')) return ossResponse('<InitiateMultipartUploadResult><UploadId>UP-LOAD-1</UploadId></InitiateMultipartUploadResult>');
      if (options.method === 'PUT') {
        if (gate) await gate;
        partNumber += 1;
        return ossResponse('', { etag: `"${String(partNumber).padStart(32, '0')}"` });
      }
      if (options.method === 'POST' && target.searchParams.has('uploadId')) return ossResponse('<CompleteMultipartUploadResult><ETag>x</ETag></CompleteMultipartUploadResult>');
      if (options.method === 'DELETE') return ossResponse('');
      return ossResponse('', { ok: false });
    }
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ path: target.pathname, body, params: Object.fromEntries(target.searchParams) });
    let data = '';
    switch (target.pathname) {
      case '/tea/stage/': data = { stage_id: 3 }; break;
      case '/tea/recorded-course/video/list/': data = { video_list: [], total: 0, my_video_count: 0, my_transcoding_count: 0 }; break;
      case '/tea/test/common/school/grade/list/': data = { grade_list: [{ id: 7, name: '高一', stage_id: 3 }] }; break;
      case '/tea/test/common/school/subject/list/': data = { subject_list: [{ stage_id: 3, subject_list: [{ id: 3, name: '数学' }] }] }; break;
      case '/tea/recorded-course/video/create/':
        data = { video_id: 9100, task_id: 6100, object_key: 'recorded/9100/lesson.mp4', part_size: partSize, status: 0, progress: 0, checkpoint: null };
        break;
      case '/tea/recorded-course/video/oss/credentials/':
        data = { endpoint: 'oss-cn-beijing.aliyuncs.com', bucket: 'gxketang', accessKeyId: 'AK', accessKeySecret: 'SK', stsToken: 'TOKEN', object_key: 'recorded/9100/lesson.mp4', video_id: 9100, part_size: partSize, progress: 0, status: 0, checkpoint: null };
        break;
      case '/tea/test/teaching/user/current/catalog/': data = { id: 91, book_id: 91, book_name: '数学必修一', grade_id: 7, catalog_id: 501 }; break;
      case '/tea/test/teaching/book/catalog/': data = { catalog_list: [{ id: 500, name: '第一章', children: [{ id: 501, name: '第一节' }, { id: 502, name: '第二节' }] }] }; break;
      case '/rs/get_resource/': data = { resource_list: rows }; break;
      default: data = '';
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  };
  const client = new ApiClient({ uid: '71', sessionid: 'up-session', fetchImpl });
  const features = new FeatureStore(client);
  features.loadHandoutResources = async () => rows;

  const a = { key: '10:71', client, features, uploadFetch: fetchImpl, store: { user: '测试教师' } };
  return { a, calls, oss, features, manager: uploadManager({ baseDir, chunkBytes }) };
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
async function sendAll(manager, a, kind, uploadId, first, buffer, chunk = CHUNK_BYTES) {
  let offset = 0;
  for (;;) {
    const length = Math.min(chunk, buffer.length - offset);
    const result = await manager.receive(a, body(buffer.subarray(offset, offset + length)), kind, uploadId, first, offset);
    offset += length;
    if (result.received || offset >= buffer.length) return result;
  }
}

test('chunk appends follow the declared offset and roll back a broken slice', async () => {
  const dir = tempDir(), file = path.join(dir, 'part.bin');
  assert.equal(await appendTo(body(Buffer.from('abc')), file, 0, 3), 3);
  assert.equal(await appendTo(body(Buffer.from('de')), file, 3, 2), 5);
  await assert.rejects(appendTo(body(Buffer.from('x')), file, 0, 1), /进度已变化/);
  await assert.rejects(appendTo(body(Buffer.from('toolong')), file, 5, 2), /分片大小/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'abcde');
  await assert.rejects(appendTo(body(Buffer.from('x')), file, 4, 1), /进度已变化/);
  assert.equal(safeName('../../etc/passwd'), 'passwd');
  assert.throws(() => safeName('..'), /文件名无效/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('recorded upload validates the file, streams slices and completes through the upstream task', async t => {
  const baseDir = tempDir();
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const { a, calls, oss, manager } = account({ baseDir, partSize: 101, chunkBytes: 100, rows: [{ name: '公开课' }] });
  a.client.schoolId = 10;
  a.features.createRecordedUpload = async input => {
    a.features.lastCreate = input;
    calls.push({ path: '/tea/recorded-course/video/create/', body: input });
    return { videoId: 9100, taskId: 6100, objectKey: 'recorded/9100/lesson.mp4', partSize: 101, status: 0, progress: 0, checkpoint: null };
  };
  a.features.fetchRecordedUploadCredentials = async () => ({ endpoint: 'oss-cn-beijing.aliyuncs.com', bucket: 'gxketang', accessKeyId: 'AK', accessKeySecret: 'SK', stsToken: 'TOKEN', objectKey: 'recorded/9100/lesson.mp4', videoId: 9100, partSize: 101, progress: 0, status: 0, checkpoint: null });
  a.features.syncRecordedUploadStatus = async input => { calls.push({ path: '/tea/recorded-course/video/upload/status/', body: input }); return {}; };
  a.features.deleteRecordedCourse = async id => { calls.push({ path: '/tea/recorded-course/video/delete/', body: { video_id: id } }); };

  const run = manager.modules['recorded-upload-prepare'].run.bind(manager.modules['recorded-upload-prepare']);
  const meta = { fileName: 'lesson.mp4', fileSize: 132, fileLastModified: 1700000000000, title: '公开课', gradeId: 7, subjectId: 3, courseType: 2, teachingConcept: '思路' };
  await assert.rejects(run(a, { ...meta, fileName: 'lesson.exe' }), /不支持该格式/);
  await assert.rejects(run(a, { ...meta, fileSize: 0 }), /20GB/);
  await assert.rejects(run(a, { ...meta, fileSize: 21 * 1024 ** 3 }), /20GB/);
  await assert.rejects(run(a, { ...meta, title: ' ' }), /课堂名称/);
  await assert.rejects(run(a, { ...meta, gradeId: 0 }), /年级无效/);
  const prepared = await run(a, meta);
  assert.match(prepared.uploadId, /^[0-9a-f-]{36}$/);
  await assert.rejects(manager.receive(a, body(Buffer.alloc(10)), 'recorded', prepared.uploadId, 5, undefined), /分片偏移无效/);
  await assert.rejects(manager.receive(a, body(Buffer.alloc(10)), 'recorded', '00000000-0000-0000-0000-000000000000', 0, undefined), /会话已失效/);
  const bytes = mp4Bytes();
  assert.equal(bytes.length, 132);
  const partial = await manager.receive(a, body(bytes.subarray(0, 100)), 'recorded', prepared.uploadId, 0, undefined);
  assert.deepEqual(partial, { received: false, offset: 100 });
  assert.deepEqual((await manager.modules['recorded-upload-status'].run(a, {})).task, null);
  await assert.rejects(manager.receive(a, body(bytes.subarray(100)), 'recorded', prepared.uploadId, 0, undefined), /进度已变化/);
  const done = await manager.receive(a, body(bytes.subarray(100)), 'recorded', prepared.uploadId, 100, undefined);
  assert.deepEqual(done, { received: true, resuming: false });
  await until(() => manager.modules['recorded-upload-status'].run(a, {}), () => Boolean(a.features.lastCreate), 'task creation');
  await until(() => manager.modules['recorded-upload-status'].run(a, {}), value => value.task === null, 'upload completion');
  const createCall = a.features.lastCreate;
  assert.deepEqual(createCall, { title: '公开课', gradeId: 7, subjectId: 3, courseType: 2, teachingConcept: '思路', originalFilename: 'lesson.mp4', originalFileSize: 132, duration: 125, fileLastModified: 1700000000000 });
  assert.equal(oss.filter(item => item.method === 'PUT').length, 2);
  assert.ok(calls.some(call => call.path === '/tea/recorded-course/video/upload/status/' && call.body.status === 2));
  const accountDir = path.join(baseDir, fs.readdirSync(baseDir)[0]);
  // 完成事件的临时目录清理是异步的，轮询等待而不是立即断言。
  await until(() => fs.existsSync(path.join(accountDir, prepared.uploadId)), value => value === false, 'temporary video removal');
  assert.equal(fs.readdirSync(accountDir).includes(prepared.uploadId), false, 'temporary video directory is removed');
  assert.equal(fs.existsSync(path.join(baseDir, prepared.uploadId)), false, 'temporary video is removed after completion');
  assert.equal(fs.readdirSync(baseDir).length, 1, 'persisted task file remains until explicit cleanup; no temp files remain');
});

test('recorded upload pauses, survives a restart and resumes from the checkpoint, then cancels cleanly', async t => {
  const baseDir = tempDir();
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const first = account({ baseDir, gate });
  const meta = { fileName: 'lesson.mp4', fileSize: 132, fileLastModified: 1700000000000, title: '公开课', gradeId: 7, subjectId: 3, courseType: 1 };
  const prepared = await first.manager.modules['recorded-upload-prepare'].run(first.a, meta);
  await first.manager.receive(first.a, body(mp4Bytes()), 'recorded', prepared.uploadId, 0, undefined);
  const uploading = await until(() => first.manager.modules['recorded-upload-status'].run(first.a, {}), value => value.task?.phase === 'uploading', 'uploading phase');
  assert.equal(uploading.task.canPause, true);
  assert.equal(uploading.task.canCancel, true);
  assert.ok(!('checkpoint' in uploading.task) && !('objectKey' in uploading.task) && !('filePath' in uploading.task), 'status must not expose upload internals');
  await first.manager.modules['recorded-upload-pause'].run(first.a, {});
  release();
  const paused = await until(() => first.manager.modules['recorded-upload-status'].run(first.a, {}), value => value.task?.phase === 'paused', 'paused phase');
  assert.equal(paused.task.canResume, true);
  assert.equal(paused.task.needsFile, false);

  // A restarted server keeps the checkpoint but not the file: the browser must resend the same video.
  const statePath = path.join(baseDir, fs.readdirSync(baseDir)[0], 'recorded-state.json');
  // 内存快照先于原子写入变成 paused；等状态文件也持久化为 paused 再模拟重启。
  const saved = await until(() => {
    try { return JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch { return null; }
  }, value => Boolean(value) && value.phase === 'paused', 'persisted paused checkpoint');
  const remaining = 3 - (saved.checkpoint?.doneParts?.length || 0);
  const second = account({ baseDir });
  const restored = await second.manager.modules['recorded-upload-status'].run(second.a, {});
  assert.equal(restored.task.phase, 'paused');
  assert.equal(restored.task.needsFile, true);
  assert.equal(restored.task.fileName, 'lesson.mp4');
  const resumed = await second.manager.modules['recorded-upload-resume'].run(second.a, {});
  assert.equal(resumed.resumed, false);
  assert.match(resumed.uploadId, /^[0-9a-f-]{36}$/);
  const sent = await second.manager.receive(second.a, body(mp4Bytes()), 'recorded', resumed.uploadId, 0, undefined);
  assert.deepEqual(sent, { received: true, resuming: true });
  await until(() => second.manager.modules['recorded-upload-status'].run(second.a, {}), value => value.task === null, 'resumed completion');
  assert.equal(second.oss.filter(item => item.method === 'PUT').length, remaining, 'resume only uploads parts missing from the checkpoint');
  assert.equal(second.calls.some(call => call.path === '/tea/recorded-course/video/create/'), false, 'resume must not create a second task');

  let releaseThird;
  const thirdGate = new Promise(resolve => { releaseThird = resolve; });
  const third = account({ baseDir, gate: thirdGate });
  const again = await third.manager.modules['recorded-upload-prepare'].run(third.a, meta);
  await third.manager.receive(third.a, body(mp4Bytes()), 'recorded', again.uploadId, 0, undefined);
  await until(() => third.manager.modules['recorded-upload-status'].run(third.a, {}), value => value.task?.phase === 'uploading', 'third upload');
  const cancelPromise = third.manager.modules['recorded-upload-cancel'].run(third.a, {});
  setTimeout(releaseThird, 100);
  const cancelled = await cancelPromise;
  assert.deepEqual(cancelled, { cancelled: true });
  assert.deepEqual((await third.manager.modules['recorded-upload-status'].run(third.a, {})).task, null);
  assert.ok(third.calls.some(call => call.path === '/tea/recorded-course/video/upload/status/' && call.body.status === 4));
  assert.ok(third.calls.some(call => call.path === '/tea/recorded-course/video/delete/' && call.body.video_id === 9100));
  assert.equal(fs.existsSync(path.join(baseDir, again.uploadId)), false, 'cancelling removes the temporary video');
});

test('material upload checks formats and sizes, uploads each file and registers only server-side results', async t => {
  const baseDir = tempDir();
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const { a, calls, manager, features } = account({ baseDir, rows: [{ name: '课件一' }], chunkBytes: 5 });
  const options = await manager.modules['material-upload-options'].run(a, {});
  assert.deepEqual(options.chapters, [{ id: 501, name: '第一节', depth: 1 }, { id: 502, name: '第二节', depth: 1 }]);
  assert.equal(options.gradeId, 7);
  const prepare = manager.modules['material-upload-prepare'].run.bind(manager.modules['material-upload-prepare']);
  await assert.rejects(prepare(a, { files: [{ name: 'a.exe', size: 10 }], catalogId: 501, gradeId: 7 }), /格式不受支持/);
  await assert.rejects(prepare(a, { files: [{ name: 'a.pptx', size: 400 * 1024 * 1024 }], catalogId: 501, gradeId: 7 }), /400MB/);
  await assert.rejects(prepare(a, { files: [], catalogId: 501, gradeId: 7 }), /1～20/);
  await assert.rejects(prepare(a, { files: [{ name: 'a.pptx', size: 10 }], catalogId: 0, gradeId: 7 }), /章节无效/);
  const prepared = await prepare(a, { files: [{ name: '课件一.pptx', size: 12 }, { name: '微课.mp4', size: 9 }], catalogId: 501, gradeId: 7 });
  assert.deepEqual(prepared.files, [{ index: 0, name: '课件一', materialType: 3 }, { index: 1, name: '微课', materialType: 1 }]);
  const uploads = [];
  features.uploadMaterialFile = async (filePath, { progress }) => {
    uploads.push(path.basename(filePath));
    progress(50);
    const item = { id: 'local-' + uploads.length, name: path.basename(filePath, path.extname(filePath)), material_type: 3, file_url: 'zy/2026/12/04/ppt/' + uploads.length + '_' + path.basename(filePath), share: 2, size: 1, progress: 100, need_transcode: false, transcode_status: 'none' };
    progress(100);
    return item;
  };
  await manager.receive(a, body(Buffer.alloc(5)), 'material', prepared.uploadId, 0, 0);
  assert.deepEqual((await manager.modules['material-upload-status'].run(a, {})).files.map(file => file.state), ['receiving', 'waiting']);
  await assert.rejects(manager.modules['material-upload-register'].run(a, { uploadId: prepared.uploadId, items: [] }), /不能登记/);
  let offset = 5;
  while (offset < 12) { const part = Buffer.alloc(Math.min(5, 12 - offset)); await manager.receive(a, body(part), 'material', prepared.uploadId, 0, offset); offset += part.length; }
  offset = 0;
  while (offset < 9) { const part = Buffer.alloc(Math.min(5, 9 - offset)); await manager.receive(a, body(part), 'material', prepared.uploadId, 1, offset); offset += part.length; }
  const status = await until(() => manager.modules['material-upload-status'].run(a, {}), value => value.files.every(file => file.state === 'uploaded'), 'material uploads');
  assert.deepEqual(uploads, ['课件一.pptx', '微课.mp4']);
  assert.deepEqual(status.files.map(file => file.progress), [100, 100]);
  await assert.rejects(manager.modules['material-upload-register'].run(a, { uploadId: 'other', items: [] }), /会话已失效/);
  const registered = await manager.modules['material-upload-register'].run(a, { uploadId: prepared.uploadId, items: [{ index: 0, name: '改过的课件', materialType: 4, share: 1 }, { index: 1, share: 9 }] });
  assert.deepEqual(registered, { registered: true, readback: false, message: '素材登记已提交，但我的素材列表尚未回读到全部文件；请刷新核对，不要重复登记' });
  const add = calls.find(call => call.path === '/material/add/');
  assert.deepEqual(add.body, { material_list: [
    { name: '改过的课件', material_type: 4, file_url: 'zy/2026/12/04/ppt/1_课件一.pptx', share: 1, size: 1, need_transcode: false, transcode_status: 'none' },
    { name: '微课', material_type: 3, file_url: 'zy/2026/12/04/ppt/2_微课.mp4', share: 2, size: 1, need_transcode: false, transcode_status: 'none' },
  ], c_id: 501, grade_id: 7 });
  assert.equal(add.params.name, '测试教师');
  assert.equal((await manager.modules['material-upload-status'].run(a, {})).uploadId, prepared.uploadId, 'keep the session until a successful list readback confirms registration');

  const pending = account({ baseDir, rows: [{ name: '课件二' }, { name: '微课二' }] });
  pending.features.uploadMaterialFile = async filePath => ({ id: 'x', name: path.basename(filePath, path.extname(filePath)), material_type: 3, file_url: 'k/' + path.basename(filePath), share: 2, size: 1 });
  const second = await pending.manager.modules['material-upload-prepare'].run(pending.a, { files: [{ name: '课件二.pptx', size: 4 }, { name: '微课二.mp4', size: 4 }], catalogId: 501, gradeId: 7 });
  for (const index of [0, 1]) await pending.manager.receive(pending.a, body(Buffer.alloc(4)), 'material', second.uploadId, index, 0);
  await until(() => pending.manager.modules['material-upload-status'].run(pending.a, {}), value => value.files.every(file => file.state === 'uploaded'), 'second uploads');
  assert.deepEqual(await pending.manager.modules['material-upload-register'].run(pending.a, { uploadId: second.uploadId, items: [] }), { registered: true, readback: true, message: '' });

  const unknown = account({ baseDir });
  unknown.features.uploadMaterialFile = async filePath => ({ id: 'x', name: path.basename(filePath, path.extname(filePath)), material_type: 3, file_url: 'k/x', share: 2, size: 1 });
  unknown.features.addMaterial = async () => { throw new ApiError('请求中断，结果未知', undefined, true); };
  const third = await unknown.manager.modules['material-upload-prepare'].run(unknown.a, { files: [{ name: '课件三.pptx', size: 4 }], catalogId: 501, gradeId: 7 });
  await unknown.manager.receive(unknown.a, body(Buffer.alloc(4)), 'material', third.uploadId, 0, 0);
  await until(() => unknown.manager.modules['material-upload-status'].run(unknown.a, {}), value => value.files.every(file => file.state === 'uploaded'), 'third upload');
  await assert.rejects(unknown.manager.modules['material-upload-register'].run(unknown.a, { uploadId: third.uploadId, items: [] }), { uncertain: true });
  assert.deepEqual((await unknown.manager.modules['material-upload-status'].run(unknown.a, {})), { uploadId: '', files: [] });
});

test('leaving an account cancels its upload and removes every temporary file', async t => {
  const baseDir = tempDir();
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  let releaseClear;
  const clearGate = new Promise(resolve => { releaseClear = resolve; });
  const { a, calls, manager } = account({ baseDir, gate: clearGate });
  const prepared = await manager.modules['recorded-upload-prepare'].run(a, { fileName: 'lesson.mp4', fileSize: 132, title: '公开课', gradeId: 7, subjectId: 3, courseType: 1 });
  await manager.receive(a, body(mp4Bytes()), 'recorded', prepared.uploadId, 0, undefined);
  await until(() => manager.modules['recorded-upload-status'].run(a, {}), value => value.task?.phase === 'uploading', 'upload before leaving');
  setTimeout(releaseClear, 100);
  await manager.clear(a);
  assert.ok(calls.some(call => call.path === '/tea/recorded-course/video/delete/'));
  assert.deepEqual(fs.readdirSync(baseDir), []);
});
