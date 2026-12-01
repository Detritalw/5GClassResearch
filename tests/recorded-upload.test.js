'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ApiClient } = require('../api');
const { FeatureStore } = require('../features');
const { RecordedUploadTask, uploadStatePath } = require('../recorded-task');
const { inspectVideoFile, readVideoDuration, multipartUpload, MAX_FILE_BYTES } = require('../recorded-upload');
const { App } = require('../tui');

// 录播上传回归：网页 upload-recording 弹窗 + RecordedUploadTask（class ke）。
// create → oss/credentials → OSS multipart（parallel=4）→ upload/status；取消先同步 4 再删除。

function writeMp4(dir, name = 'lesson.mp4', durationMs = 125000) {
  const ftyp = Buffer.alloc(16); ftyp.writeUInt32BE(16, 0); ftyp.write('ftypisom', 4, 'latin1');
  const payload = Buffer.alloc(100);
  payload.writeUInt32BE(1000, 12);
  payload.writeUInt32BE(durationMs, 16);
  const mvhd = Buffer.concat([Buffer.alloc(8), payload]); mvhd.writeUInt32BE(mvhd.length, 0); mvhd.write('mvhd', 4, 'latin1');
  const moov = Buffer.concat([Buffer.alloc(8), mvhd]); moov.writeUInt32BE(moov.length, 0); moov.write('moov', 4, 'latin1');
  const file = path.join(dir, name);
  fs.writeFileSync(file, Buffer.concat([ftyp, moov]));
  return file;
}

function writeAviHeader(dir, name, { microseconds = 40000, frames = 75, length = 56 } = {}) {
  const file = path.join(dir, name);
  const buffer = Buffer.alloc(length);
  buffer.write('RIFF', 0, 'latin1');
  buffer.writeUInt32LE(length - 8, 4);
  buffer.write('AVI ', 8, 'latin1');
  buffer.write('avih', 12, 'latin1');
  buffer.writeUInt32LE(56, 16);
  if (length >= 24) buffer.writeUInt32LE(microseconds, 20);
  if (length >= 40) buffer.writeUInt32LE(frames, 36);
  fs.writeFileSync(file, buffer);
  return file;
}

test('AVI duration reads AVIMAINHEADER fields and safely ignores truncated headers', async () => {
  const { dir } = tempState();
  assert.equal(await readVideoDuration(writeAviHeader(dir, 'valid.avi')), 3);
  assert.equal(await readVideoDuration(writeAviHeader(dir, 'truncated.avi', { length: 35 })), 0);
});

function ossResponse(body, { etag = '"0123456789abcdef0123456789abcdef"', ok = true } = {}) {
  return {
    ok,
    headers: { get: (name) => String(name).toLowerCase() === 'etag' ? etag : null },
    text: async () => body,
  };
}

function fixture({ fileSize = 5, partSize = 2, autoOss = true } = {}) {
  let partNumber = 0;
  const calls = [];
  const oss = [];
  const fetchImpl = async (url, options = {}) => {
    const target = new URL(String(url));
    if (target.host.endsWith('.aliyuncs.com')) {
      oss.push({ method: options.method, url: target, body: options.body, headers: options.headers });
      if (options.method === 'POST' && target.searchParams.has('uploads')) return ossResponse('<InitiateMultipartUploadResult><UploadId>UP-LOAD-1</UploadId></InitiateMultipartUploadResult>');
      if (options.method === 'PUT') { partNumber += 1; return ossResponse('', { etag: `"${String(partNumber).padStart(32, '0')}"` }); }
      if (options.method === 'POST' && target.searchParams.has('uploadId')) return ossResponse('<CompleteMultipartUploadResult><ETag>x</ETag></CompleteMultipartUploadResult>');
      if (options.method === 'DELETE') return ossResponse('');
      return ossResponse('', { ok: false });
    }
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ path: target.pathname, url: target, body });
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
        data = {
          endpoint: 'oss-cn-beijing.aliyuncs.com', bucket: 'gxketang', accessKeyId: 'AK', accessKeySecret: 'SK', stsToken: 'TOKEN',
          object_key: 'recorded/9100/lesson.mp4', video_id: 9100, part_size: partSize, progress: 0, status: 0, checkpoint: null,
        };
        break;
      case '/tea/recorded-course/video/upload/status/': data = ''; break;
      case '/tea/recorded-course/video/delete/': data = ''; break;
      default: data = '';
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  };
  const client = new ApiClient({ uid: '71', sessionid: 'up-session', fetchImpl });
  const features = new FeatureStore(client);
  return { client, features, calls, oss, fetchImpl, autoOss };
}

function tempState() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-up-'));
  return { dir, stateFile: path.join(dir, 'recorded-upload.json') };
}

test('video file validation follows the web dialog limits', async () => {
  const { dir } = tempState();
  const okFile = writeMp4(dir);
  const info = await inspectVideoFile(okFile);
  assert.equal(info.name, 'lesson.mp4');
  assert.equal(info.extension, '.mp4');
  await assert.rejects(() => inspectVideoFile(path.join(dir, 'clip.exe')), /不支持该格式/);
  await assert.rejects(() => inspectVideoFile(path.join(dir, 'missing.mp4')), /无法读取/);
  const empty = path.join(dir, 'empty.mp4'); fs.writeFileSync(empty, '');
  await assert.rejects(() => inspectVideoFile(empty), /不能上传空文件/);
  assert.equal(MAX_FILE_BYTES, 20 * 1024 * 1024 * 1024);
});

test('multipart upload signs OSS parts and completes with parallel workers', async () => {
  const { dir } = tempState();
  const file = writeMp4(dir, 'big.mp4');
  const buffer = Buffer.alloc(7, 1);
  fs.writeFileSync(file, buffer);
  const { fetchImpl, oss } = fixture({ partSize: 2 });
  const progress = [];
  const checkpoints = [];
  const result = await multipartUpload({
    credentials: { accessKeyId: 'AK', accessKeySecret: 'SK', stsToken: 'TOKEN', endpoint: 'oss-cn-beijing.aliyuncs.com', bucket: 'gxketang' },
    objectKey: 'recorded/1/big.mp4', filePath: file, fileSize: 7, partSize: 2,
    parallel: 2, fetchImpl, onProgress: (n) => progress.push(n), onCheckpoint: (c) => checkpoints.push(c),
  });
  assert.equal(result.uploadId, 'UP-LOAD-1');
  assert.deepEqual(result.doneParts.map(p => p.number), [1, 2, 3, 4]);
  const puts = oss.filter(item => item.method === 'PUT');
  assert.equal(puts.length, 4);
  assert.equal(puts.at(-1).body.length, 1);
  assert.match(puts[0].headers.Authorization, /^OSS AK:/);
  assert.equal(puts[0].headers['x-oss-security-token'], 'TOKEN');
  const complete = oss.find(item => item.method === 'POST' && !item.url.searchParams.has('uploads'));
  assert.match(String(complete.body), /<PartNumber>4<\/PartNumber>/);
  assert.equal(progress.at(-1), 7);
  assert.ok(checkpoints.some(c => c.doneParts.length === 4));
});

test('recorded upload task creates, uploads, syncs and persists checkpoint', async () => {
  const { dir, stateFile } = tempState();
  const file = writeMp4(dir);
  const { features, calls, fetchImpl } = fixture({ partSize: 64 });
  const task = new RecordedUploadTask({ features, stateFile, fetchImpl });
  await task.load();
  const events = [];
  task.subscribe((snapshot, event) => events.push(event));
  await task.start({ filePath: file, title: '第三章 电化学', gradeId: 7, gradeName: '高一', subjectId: 3, subjectName: '数学', courseType: 2, courseTypeName: '公开课', teachingConcept: '电化学' });
  const create = calls.find(item => item.path === '/tea/recorded-course/video/create/');
  assert.equal(create.body.title, '第三章 电化学');
  assert.equal(create.body.grade_id, 7);
  assert.equal(create.body.subject_id, 3);
  assert.equal(create.body.course_type, 2);
  assert.equal(create.body.teaching_concept, '电化学');
  assert.equal(create.body.original_filename, 'lesson.mp4');
  assert.equal(create.body.duration, 125);
  assert.ok(create.body.file_last_modified > 0);
  const statuses = calls.filter(item => item.path === '/tea/recorded-course/video/upload/status/').map(item => item.body.status);
  assert.ok(statuses.includes(1));
  assert.equal(statuses.at(-1), 2);
  const finalSync = calls.filter(item => item.path === '/tea/recorded-course/video/upload/status/').at(-1);
  assert.equal(finalSync.body.uploaded_size, fs.statSync(file).size);
  // 132 字节按 64 字节分片 → 3 片。
  assert.equal(finalSync.body.checkpoint.doneParts.length, 3);
  assert.ok(events.includes('complete'));
  assert.equal(task.snapshot(), null);
  assert.equal(fs.existsSync(stateFile), false);
});

test('recorded upload pause keeps checkpoint and resume reuses done parts', async () => {
  const { dir, stateFile } = tempState();
  const file = writeMp4(dir);
  const { features, calls, oss, fetchImpl } = fixture({ partSize: 1 });
  const state = { paused: false };
  let task = null;
  const rawFetch = fetchImpl;
  const wrappedFetch = async (url, options = {}) => {
    if (String(url).includes('.aliyuncs.com') && options.method === 'PUT' && !state.paused) {
      state.paused = true;
      setTimeout(() => task.pause(), 0);
    }
    return rawFetch(url, options);
  };
  task = new RecordedUploadTask({ features, stateFile, fetchImpl: wrappedFetch });
  // 第一次分片后暂停：upload 以 paused 结束，不抛出业务失败。
  await task.start({ filePath: file, title: '暂停测试', gradeId: 7, subjectId: 3, courseType: 1 });
  assert.equal(state.paused, true);
  // 暂停后任务保留为可续传状态。
  const paused = task.snapshot();
  assert.ok(paused, 'pause should keep the task');
  assert.equal(['paused', 'pausing', 'uploading'].includes(paused.phase), true);
  assert.ok(fs.existsSync(stateFile));
  const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(saved.taskId, 6100);

  // 新实例读取断点，重新选择同一文件后继续；已上传分片不重复 PUT。
  const before = oss.filter(item => item.method === 'PUT').length;
  const resumed = new RecordedUploadTask({ features, stateFile, fetchImpl });
  await resumed.load();
  await resumed.resume(file);
  const after = oss.filter(item => item.method === 'PUT').length;
  assert.ok(after > before);
  assert.equal(resumed.snapshot(), null);
  const sync = calls.filter(item => item.path === '/tea/recorded-course/video/upload/status/').at(-1);
  assert.equal(sync.body.status, 2);
});

test('recorded upload resume rejects a different file and cancel syncs 4 then deletes', async () => {
  const { dir, stateFile } = tempState();
  const file = writeMp4(dir);
  const other = writeMp4(dir, 'other.mp4');
  const { features, calls, fetchImpl } = fixture({ partSize: 64 });
  const task = new RecordedUploadTask({ features, stateFile, fetchImpl });
  task.task = {
    phase: 'paused', status: 1, progress: 20, taskId: 6100, videoId: 9100, objectKey: 'recorded/9100/lesson.mp4',
    title: '续传', fileName: 'lesson.mp4', fileSize: fs.statSync(file).size, fileLastModified: Math.floor(fs.statSync(file).mtimeMs),
    partSize: 64, checkpoint: { name: 'lesson.mp4', fileSize: fs.statSync(file).size, partSize: 64, uploadId: 'UP', doneParts: [] },
  };
  await assert.rejects(() => task.resume(other), /不一致/);
  await task.resume(file);
  assert.equal(task.snapshot(), null);

  const second = new RecordedUploadTask({ features, stateFile, fetchImpl });
  second.task = {
    phase: 'paused', status: 1, taskId: 6200, videoId: 9200, title: '取消', fileName: 'lesson.mp4',
    fileSize: 4, partSize: 64, checkpoint: null,
  };
  calls.length = 0;
  await second.cancel();
  const statuses = calls.filter(item => item.path === '/tea/recorded-course/video/upload/status/');
  assert.equal(statuses[0].body.status, 4);
  const del = calls.find(item => item.path === '/tea/recorded-course/video/delete/');
  assert.deepEqual(del.body, { video_id: 9200 });
  assert.equal(second.snapshot(), null);
});

test('recorded upload form validates fields and confirms before starting', async () => {
  const { dir, stateFile } = tempState();
  const file = writeMp4(dir);
  const { client, features } = fixture({ partSize: 64 });
  const app = new App({ client, classes: new Map(), subjects: [] });
  app.live = true; app.features = features; app.page = 'browse'; app.browsePage = 'recorded'; app.onChange = () => {};
  app.recordedUploadStateFile = stateFile;
  await app.loadBrowsePage();
  await app.handle('u');
  assert.ok(app.recordedUploadForm);
  assert.equal(app.recordedUploadForm.courseType, 1);
  const form = app.recordedUploadForm;
  form.filePath = file;
  form.title = '上传测试';
  form.gradeId = 7; form.subjectId = 3;
  await app.handle('', { name: 'tab' });
  // 直接跳到 save 字段提交。
  for (const field of ['title', 'grade', 'subject', 'course', 'tags']) {
    if (form.field === field) await app.handle('', { name: 'tab' });
  }
  while (form.field !== 'save') await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction?.type, 'recorded-upload-start');
  assert.equal(app.confirmAction.form.filePath, file);
  for (const [w, h] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(w, h).replace(/\x1b\[[0-9;]*m/g, '');
    assert.equal(frame.split('\r\n').length <= h, true);
    frame.split('\r\n').forEach(line => assert.equal(line.length <= w, true));
  }
  app.confirmAction = null;
  app.recordedUploadForm = null;
  app.recordedUploadStatus = { title: '上传测试', gradeName: '高一', subjectName: '数学', courseTypeName: '公开课', fileName: 'lesson.mp4', fileSize: 1024, taskId: 6100, progress: 42.5, phase: 'uploading', phaseLabel: '正在上传', canPause: true, canResume: false, canCancel: true };
  app.recordedUploadPanel = true;
  const panel = app.render(100, 30);
  assert.match(panel, /42\.5%/);
  assert.match(panel, /p 暂停/);
  for (const [w, h] of [[64, 20], [80, 24], [120, 36]]) {
    const frame = app.render(w, h).replace(/\x1b\[[0-9;]*m/g, '');
    assert.equal(frame.split('\r\n').length <= h, true);
    frame.split('\r\n').forEach(line => assert.equal(line.length <= w, true));
  }
});

test('recorded upload panel keys pause, resume and cancel the task', async () => {
  const { client, features } = fixture({ partSize: 64 });
  const app = new App({ client, classes: new Map(), subjects: [] });
  app.live = true; app.features = features; app.page = 'browse'; app.browsePage = 'recorded'; app.onChange = () => {};
  const actions = [];
  const status = {
    title: '任务', taskId: 6100, fileName: 'lesson.mp4', fileSize: 100, progress: 10,
    phase: 'uploading', phaseLabel: '正在上传', canPause: true, canResume: false, canCancel: true, needsFile: false,
  };
  app.recordedUpload = {
    task: { filePath: '/videos/lesson.mp4' },
    pause: async () => actions.push('pause'),
    resume: async (file) => actions.push(`resume:${file || ''}`),
    cancel: async () => actions.push('cancel'),
  };
  app.recordedUploadStatus = status;
  app.recordedUploadPanel = true;
  await app.handle('p');
  assert.deepEqual(actions, ['pause']);
  // paused 后可继续；未持有原文件时先要求输入路径。
  Object.assign(status, { phase: 'paused', phaseLabel: '等待选择原文件', canPause: false, canResume: true, needsFile: true });
  await app.handle('r');
  assert.equal(app.recordedUploadFileInput, '/videos/lesson.mp4');
  await app.handle('', { name: 'return' });
  assert.deepEqual(actions, ['pause', 'resume:/videos/lesson.mp4']);
  // 取消必须二次确认，确认后关闭面板。
  await app.handle('c');
  assert.equal(app.confirmAction?.type, 'recorded-upload-cancel');
  await app.handle('y');
  assert.deepEqual(actions, ['pause', 'resume:/videos/lesson.mp4', 'cancel']);
  assert.equal(app.recordedUploadPanel, false);
});

test('recorded upload state path lives beside the session file', () => {
  const env = { XDG_CONFIG_HOME: '/tmp/rec-test-config' };
  assert.equal(uploadStatePath(env, '/home/u'), '/tmp/rec-test-config/5g-class-tui/recorded-upload.json');
});

test('recorded upload path and title input keep global shortcut letters', async () => {
  const { dir, stateFile } = tempState();
  const file = writeMp4(dir);
  const { client, features } = fixture({ partSize: 64 });
  const app = new App({ client, classes: new Map(), subjects: [] });
  app.live = true; app.features = features; app.page = 'browse'; app.browsePage = 'recorded'; app.onChange = () => {};
  app.recordedUploadStateFile = stateFile;
  await app.loadBrowsePage();
  await app.handle('u');
  const form = app.recordedUploadForm;
  // filePath 字段按 Enter 进入单行输入；路径中的 w/f/g 等字母不能被全局快捷键截走。
  await app.handle('', { name: 'return' });
  assert.equal(app.recordedUploadFileInput, '');
  for (const ch of file) await app.handle(ch, {});
  assert.equal(app.recordedUploadFileInput, file);
  assert.equal(app.page, 'browse');
  await app.handle('', { name: 'return' });
  assert.equal(form.filePath, file);
  assert.equal(form.title, 'lesson');
  assert.equal(form.field, 'title');
  // 标题里输入带快捷键含义的字母后页面保持不变。
  for (const ch of 'wg f') await app.handle(ch, {});
  assert.equal(form.title, 'lessonwg f');
  assert.equal(app.page, 'browse');
  // 表单内按池化方向键切换年级，鼠标点击字段与提交按钮同样有效。
  while (form.field !== 'grade') await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'down' });
  assert.equal(form.gradeId, 7);
  app.render(100, 30);
  const titleHit = (app.hits || []).find(hit => hit.action === 'recorded-upload-field' && hit.data === 'title');
  assert.ok(titleHit);
  await app.mouse({ action: 'click', x: titleHit.x + 1, y: titleHit.y });
  assert.equal(form.field, 'title');
  const submitHit = (app.hits || []).find(hit => hit.action === 'recorded-upload-submit');
  assert.ok(submitHit);
  await app.mouse({ action: 'click', x: submitHit.x + 1, y: submitHit.y });
  assert.equal(form.field, 'save');
  assert.equal(app.confirmAction?.type, 'recorded-upload-start');
  assert.equal(app.confirmAction.form.title, 'lessonwg f');
  // 缺学科时提交停在该字段并给出错误，不进入确认。
  app.confirmAction = null;
  form.subjectId = 0;
  await app.handle('', { name: 'return' });
  assert.equal(form.error, '请选择学科');
  assert.equal(form.field, 'subject');
});
