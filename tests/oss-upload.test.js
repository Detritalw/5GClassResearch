'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, createHmac } = require('node:crypto');
const { readPhotoPng, uploadPhotoPng, readTeacherHead, uploadTeacherHead, uploadScanAnswerImage, readExamScanImages, uploadExamScanZip, uploadCorrectionImage, MAX_PNG_BYTES } = require('../oss-upload');

const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const credentials = {
  accesskeyid: 'temporary-id', accesskeysecret: 'temporary-secret', securitytoken: 'temporary-token',
  endpoint: 'oss-cn-beijing.aliyuncs.com', bucket: 'gxketang', oss_cdn: 'https://file.5gzhike.com/',
};

test('correction image upload follows the web kt_pad key, STS and trusted CDN contract', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oss-correction-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'markup.png');
  const image = Buffer.concat([signature, Buffer.from('annotated')]);
  await writeFile(file, image);
  let options, uploaded;
  const url = await uploadCorrectionImage(credentials, file, {
    now: () => new Date(2026, 4, 6, 7, 8, 9).getTime(),
    studentId: 12, questionId: 34, askId: 56, imageIndex: 0,
    clientFactory: value => { options = value; return { put: async (key, buffer) => { uploaded = { key, buffer }; return { name: key, res: { statusCode: 200 } }; } }; },
  });
  assert.equal(options.bucket, 'gxketang');
  const timestamp = new Date(2026, 4, 6, 7, 8, 9).getTime();
  const digest = require('node:crypto').createHash('md5').update(`12_34_56_0_${timestamp}`).digest('hex');
  assert.equal(uploaded.key, `kt_pad/2026/05/6/${digest}.png`);
  assert.deepEqual(uploaded.buffer, image);
  assert.equal(url, `https://file.5gzhike.com/${uploaded.key}`);
  await assert.rejects(uploadCorrectionImage({ ...credentials, oss_cdn: 'https://evil.example/' }, file, { studentId: 12, questionId: 34, askId: 56, clientFactory: () => ({}) }), /CDN/);
  await assert.rejects(uploadCorrectionImage(credentials, file, { studentId: 12, questionId: 34, askId: 56, clientFactory: () => ({ put: async () => { throw new Error('network'); } }) }), /结果未知/);
});

test('scan answer image upload follows the captured scan key and CDN contract', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oss-scan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, '作答 图.png');
  await writeFile(file, Buffer.concat([signature, Buffer.from('image')]));
  let options, uploaded;
  const url = await uploadScanAnswerImage(credentials, file, {
    now: 1234,
    clientFactory: value => { options = value; return { multipartUpload: async (key, buffer) => { uploaded = { key, buffer }; return { name: key, res: { statusCode: 200 } }; } }; },
  });
  assert.equal(options.bucket, 'gxketang');
  assert.equal(uploaded.key, 'public_easy_mark/scan/1234_作答_图.png');
  assert.equal(url, 'https://file.5gzhike.com/public_easy_mark/scan/1234_作答_图.png');
  assert.deepEqual(uploaded.buffer, Buffer.concat([signature, Buffer.from('image')]));
  await assert.rejects(uploadScanAnswerImage({ ...credentials, oss_cdn: 'https://evil.example/' }, file, { clientFactory: () => ({}) }), /CDN/);
});

test('exam scan image pack follows numbered ZIP pages and requires the configured webpage upload path', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oss-exam-scan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = path.join(dir, 'front.png');
  const second = path.join(dir, 'back.png');
  await writeFile(first, Buffer.concat([signature, Buffer.from('front')]));
  await writeFile(second, Buffer.concat([signature, Buffer.from('back')]));
  const packed = await readExamScanImages([first, second]);
  const JSZip = require('jszip');
  const archive = await JSZip.loadAsync(packed.buffer);
  assert.equal(packed.totalPages, 2);
  assert.deepEqual(Object.keys(archive.files).filter(name => !archive.files[name].dir), ['0.png', '1.png']);
  await assert.rejects(readExamScanImages([first]), /偶数页/);
  let uploadedKey;
  await uploadExamScanZip({ ...credentials, expiration: '2099-01-01T00:00:00Z' }, packed.buffer, {
    uploadPath: 'exam/scanner/',
    now: new Date(2026, 11, 1, 12, 13, 14).getTime(), randomBytes: () => Buffer.alloc(8),
    clientFactory: () => ({ put: async key => { uploadedKey = key; return { name: key, res: { status: 200 } }; } }),
  });
  assert.equal(uploadedKey, 'exam/scanner/20261201121314_AAAAAAAA.zip');
});

test('exam scan ZIP upload uses the configured path, temporary credentials and returned CDN URL', async () => {
  const zip = await new (require('jszip'))().file('0.png', Buffer.concat([signature, Buffer.from('page')])).generateAsync({ type: 'nodebuffer' });
  const calls = [];
  const uploaded = await uploadExamScanZip({ ...credentials, expiration: '2099-01-01T00:00:00Z' }, zip, {
    uploadPath: 'exam/scanner/', now: new Date(2026, 11, 1, 12, 13, 14).getTime(), randomBytes: () => Buffer.alloc(8),
    clientFactory: options => { calls.push(options); return { put: async (key, body, headers) => { calls.push({ key, body, headers }); return { name: key, res: { status: 200 } }; } }; },
  });
  assert.equal(uploaded.key, 'exam/scanner/20261201121314_AAAAAAAA.zip');
  assert.equal(uploaded.url, 'https://file.5gzhike.com/exam/scanner/20261201121314_AAAAAAAA.zip');
  assert.equal(calls[0].bucket, 'gxketang');
  assert.equal(calls[1].headers.mime, 'application/zip');
  await assert.rejects(uploadExamScanZip({ ...credentials, expiration: '2000-01-01T00:00:00Z' }, zip, { uploadPath: 'exam/scanner/', clientFactory: () => ({}) }), /已过期/);
  await assert.rejects(uploadExamScanZip({ ...credentials, expiration: '2099-01-01T00:00:00Z' }, zip, { uploadPath: '../unsafe/', clientFactory: () => ({}) }), /上传目录/);
});

test('readPhotoPng accepts a bounded PNG and rejects invalid signatures and sizes', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oss-png-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const goodPath = path.join(dir, 'good.png');
  const good = Buffer.concat([signature, Buffer.from('image data')]);
  await writeFile(goodPath, good);
  assert.deepEqual(await readPhotoPng(goodPath), good);
  const badPath = path.join(dir, 'bad.png');
  await writeFile(badPath, Buffer.from('not a png'));
  await assert.rejects(readPhotoPng(badPath), /PNG/);
  const hugePath = path.join(dir, 'huge.png');
  await writeFile(hugePath, Buffer.alloc(MAX_PNG_BYTES + 1));
  await assert.rejects(readPhotoPng(hugePath), /size/);
  await assert.rejects(readPhotoPng(path.join(dir, 'missing')), /Unable to read/);
});

test('uploadPhotoPng performs HTTPS signed init, one-part PUT, and completion', async () => {
  const png = Buffer.concat([signature, Buffer.from('payload')]);
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (calls.length === 1) return { ok: true, text: async () => '<InitiateMultipartUploadResult><UploadId>id+/=</UploadId></InitiateMultipartUploadResult>' };
    if (calls.length === 2) return { ok: true, headers: { get: (name) => name === 'etag' ? '"0123456789abcdef0123456789abcdef"' : null } };
    return { ok: true, text: async () => '<CompleteMultipartUploadResult></CompleteMultipartUploadResult>' };
  };
  const url = await uploadPhotoPng(credentials, png, fetchImpl);
  assert.match(url, /^https:\/\/file\.5gzhike\.com\/kt_tea_pc_online\/screenshot\/\d{4}\/\d{2}\/\d{2}\/\d+_[a-f\d]+_image\.png$/);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(({ url }) => url.startsWith('https://gxketang.oss-cn-beijing.aliyuncs.com/')));
  assert.equal(calls[0].options.method, 'POST');
  assert.ok(calls[0].url.endsWith('?uploads'));
  assert.equal(calls[1].options.method, 'PUT');
  assert.ok(calls[1].url.includes('?partNumber=1&uploadId=id%2B%2F%3D'));
  assert.deepEqual(calls[1].options.body, png);
  assert.equal(calls[2].options.method, 'POST');
  assert.ok(calls[2].url.endsWith('?uploadId=id%2B%2F%3D'));
  const headers = calls[2].options.headers;
  assert.equal(headers['Content-MD5'], createHash('md5').update(calls[2].options.body).digest('base64'));
  for (const { url: requestUrl, options } of calls) {
    assert.match(options.headers['x-oss-date'], /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/);
    const parsedUrl = new URL(requestUrl);
    const pathname = parsedUrl.pathname;
    const rawQuery = requestUrl.slice(requestUrl.indexOf('?', requestUrl.indexOf('://')));
    const query = rawQuery;
    const signed = `${options.method}\n${options.headers['Content-MD5'] || ''}\n${options.headers['Content-Type']}\n${options.headers['x-oss-date']}\n` +
      ['x-oss-date', 'x-oss-security-token', 'x-oss-user-agent'].map((key) => `${key}:${options.headers[key]}\n`).join('') +
      `/${credentials.bucket}${pathname}` + query.replace(/%2B/gi, '+').replace(/%2F/gi, '/').replace(/%3D/gi, '=');
    const expected = createHmac('sha1', credentials.accesskeysecret).update(signed).digest('base64');
    assert.equal(options.headers.Authorization, `OSS ${credentials.accesskeyid}:${expected}`, `${options.method} ${requestUrl}\n${signed}`);
  }
});

test('uploadPhotoPng rejects destinations outside pinned HTTPS configuration before network access', async () => {
  let calls = 0;
  await assert.rejects(uploadPhotoPng({ ...credentials, endpoint: 'attacker.invalid' }, Buffer.concat([signature, Buffer.from('x')]), async () => { calls++; }), /destination/);
  assert.equal(calls, 0);
  await assert.rejects(uploadPhotoPng(credentials, Buffer.from('nope'), async () => { calls++; }), /PNG/);
  assert.equal(calls, 0);
});

test('uploadPhotoPng sanitizes failures and never includes temporary secrets', async () => {
  const secretCreds = { ...credentials, accesskeysecret: 'do-not-leak', securitytoken: 'also-secret' };
  await assert.rejects(uploadPhotoPng(secretCreds, Buffer.concat([signature, Buffer.from('x')]), async () => { throw new Error('do-not-leak also-secret'); }), (error) => {
    assert.equal(error.message, 'OSS upload failed');
    assert.equal(error.message.includes('do-not-leak'), false);
    assert.equal(error.message.includes('also-secret'), false);
    return true;
  });
});

test('teacher avatar upload validates JPEG and PNG and posts the captured signed form fields once', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'teacher-head-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pngPath = path.join(dir, 'avatar.png');
  await writeFile(pngPath, Buffer.concat([signature, Buffer.from('pixels')]));
  const image = await readTeacherHead(pngPath);
  assert.equal(image.contentType, 'image/png');
  const jpegPath = path.join(dir, 'avatar.jpg');
  await writeFile(jpegPath, Buffer.from([0xff, 0xd8, 0xff, 0x00, 0xff, 0xd9]));
  assert.equal((await readTeacherHead(jpegPath)).contentType, 'image/jpeg');
  const calls = [];
  const signed = { host: 'https://bucket.oss-cn-beijing.aliyuncs.com', oss_cdn: 'https://file.5gzhike.com/', policy: 'p', accessid: 'id', signature: 'sig', dir: 'tea/head/' };
  const url = await uploadTeacherHead(signed, image, async (requestUrl, options) => {
    calls.push({ requestUrl, options });
    return { ok: true, status: 200 };
  });
  assert.match(url, /^https:\/\/file\.5gzhike\.com\/tea\/head\/[A-Za-z0-9]+\.png$/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].requestUrl.toString(), `${signed.host}/`);
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.redirect, 'error');
  const form = calls[0].options.body;
  for (const [key, value] of Object.entries({ key: new URL(url).pathname.slice(1), policy: 'p', OSSAccessKeyId: 'id', success_action_status: '200', signature: 'sig' })) assert.equal(form.get(key), value);
  assert.equal(form.get('file').type, 'image/png');
});

test('teacher avatar upload rejects mismatched extensions and untrusted destinations without retry', async () => {
  let calls = 0;
  await assert.rejects(readTeacherHead('/nonexistent/avatar.gif'), /read image/);
  const image = { buffer: Buffer.concat([signature, Buffer.from('x')]), extension: '.png', contentType: 'image/png' };
  const signed = { host: 'https://attacker.example', oss_cdn: 'https://file.5gzhike.com/', policy: 'p', accessid: 'id', signature: 'sig', dir: 'tea/head/' };
  await assert.rejects(uploadTeacherHead(signed, image, async () => { calls++; }), /Untrusted/);
  assert.equal(calls, 0);
  await assert.rejects(uploadTeacherHead({ ...signed, host: 'https://bucket.oss-cn-beijing.aliyuncs.com' }, image, async () => { calls++; throw new Error('secret'); }), /结果未知/);
  assert.equal(calls, 1);
});

test('material files follow the verified extension mapping, size cap, key layout and multipart result contract', async () => {
  const { materialFileInfo, uploadMaterialFile, MAX_MATERIAL_BYTES } = require('../oss-upload');
  const path = require('node:path');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'material-upload-'));
  const file = path.join(dir, 'My handout.pdf');
  await writeFile(file, Buffer.from('pdf'));
  const info = materialFileInfo('Chapter @: one.mp4', 2048, 1700000000000);
  assert.equal(info.fileType, 'mp4');
  assert.equal(info.materialType, 1);
  assert.equal(info.name, 'Chapter @: one');
  assert.equal(info.keyName, 'Chapter____one.mp4');
  assert.equal(info.needTranscode, true);
  assert.throws(() => materialFileInfo('bad.exe', 100), /格式/);
  assert.throws(() => materialFileInfo('large.pdf', MAX_MATERIAL_BYTES), /400MB/);
  const calls = [];
  const item = await uploadMaterialFile({ endpoint: 'oss-cn-beijing.aliyuncs.com', accesskeyid: 'id', accesskeysecret: 'secret', securitytoken: 'token', bucket: 'gxketang', upload: 'teacher/material/' }, file, {
    now: 1700000000000,
    clientFactory(options) { calls.push({ options }); return { async multipartUpload(key, buffer, opts) { calls.push({ key, buffer, opts }); return { name: key, res: { statusCode: 200 } }; } }; },
  });
  // key 的日期段按本机时区生成（与网页一致），测试按同一规则推导，避免 CI 时区差异。
  const materialDate = new Date(1700000000000).toLocaleDateString('zh-CN');
  assert.equal(calls[1].key, `teacher/material/${materialDate}/word/1700000000000_My_handout.pdf`);
  assert.equal(item.material_type, 4);
  assert.equal(item.file_url, calls[1].key);
  assert.equal(item.size, 0);
  await assert.rejects(uploadMaterialFile({ endpoint: 'oss-cn-beijing.aliyuncs.com', accesskeyid: 'id', accesskeysecret: 'secret', securitytoken: 'token', bucket: 'gxketang', upload: '../bad' }, file, { clientFactory: () => { throw new Error('must not run'); } }), /目录无效/);
  await rm(dir, { recursive: true, force: true });
});

test('material multipart timeout is treated as unknown and does not retry', async () => {
  const { uploadMaterialFile } = require('../oss-upload');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'material-uncertain-'));
  const file = path.join(dir, 'sound.mp3');
  await writeFile(file, Buffer.from('audio'));
  let calls = 0;
  const credentials = { endpoint: 'oss-cn-beijing.aliyuncs.com', accesskeyid: 'id', accesskeysecret: 'secret', securitytoken: 'token', bucket: 'gxketang', upload: 'zy/' };
  const options = { now: 1700000000000, clientFactory: () => ({ multipartUpload: async () => { calls++; throw new Error('network'); } }) };
  await assert.rejects(uploadMaterialFile(credentials, file, options), /结果未知/);
  assert.equal(calls, 1);
  await rm(dir, { recursive: true, force: true });
});

test('AI attachment multipart upload follows kt_ai key and webpage resource shape', async (t) => {
  const { uploadAiAttachment, MAX_AI_ATTACHMENT_BYTES } = require('../oss-upload');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-attachment-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'lesson notes.pdf');
  await writeFile(file, Buffer.from('pdf bytes'));
  const calls = [];
  const item = await uploadAiAttachment({ ...credentials }, file, {
    now: new Date(2026, 10, 30, 12).getTime(),
    clientFactory: options => ({ multipartUpload: async (key, body) => { calls.push({ options, key, body }); return { name: key, res: { statusCode: 200 } }; } }),
  });
  assert.match(calls[0].key, /^kt_ai\/2026\/11\/30\/pdf\/\d+_lesson_notes\.pdf$/);
  assert.equal(item.file_url, `https://file.5gzhike.com/${calls[0].key}`);
  assert.equal(item.fileType, 'pdf');
  assert.equal(item.extract_text, '');
  assert.equal(item.down_url, `https://filedownload.5gzhike.com/${calls[0].key}`);
  assert.equal(item.uploadFail, false);
  assert.equal(MAX_AI_ATTACHMENT_BYTES, 100 * 1024 * 1024);
});

test('AI attachment upload rejects unsupported extension, oversized file, and untrusted CDN', async (t) => {
  const { uploadAiAttachment, MAX_AI_ATTACHMENT_BYTES } = require('../oss-upload');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-attachment-invalid-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const unsupported = path.join(dir, 'movie.mp4');
  await writeFile(unsupported, Buffer.from('video'));
  const options = { clientFactory: () => { throw new Error('should not upload'); } };
  await assert.rejects(uploadAiAttachment(credentials, unsupported, options), /格式不受支持/);
  const oversized = path.join(dir, 'big.pdf');
  await writeFile(oversized, Buffer.alloc(MAX_AI_ATTACHMENT_BYTES));
  await assert.rejects(uploadAiAttachment(credentials, oversized, options), /小于 100MB/);
  const pdf = path.join(dir, 'ok.pdf');
  await writeFile(pdf, Buffer.from('pdf'));
  await assert.rejects(uploadAiAttachment({ ...credentials, oss_cdn: 'https://evil.example/' }, pdf, options), /不可信/);
});

test('AI attachment parsing uses the captured OCR and document routes and locks unknown results', async () => {
  const { FeatureStore } = require('../features');
  const calls = [];
  const features = new FeatureStore({ request: async (route, options) => {
    calls.push({ route, options });
    return { md_content: 'parsed text', result: 1 };
  } });
  const image = { file_url: 'https://file.5gzhike.com/kt_ai/a/image/1.png', fileType: 'image', extract_text: '' };
  await features.parseAiAttachment(image, 12);
  assert.deepEqual(calls[0], { route: '/public/file_parse_ocr/', options: { apiHost: 'ai', body: { file_url: image.file_url, file_type: 'image' } } });
  assert.equal(image.extract_text, 'parsed text');
  const word = { file_url: 'https://file.5gzhike.com/kt_ai/a/word/2.docx', fileType: 'word', extract_text: '' };
  await features.parseAiAttachment(word, 12);
  assert.deepEqual(calls[1], { route: '/public/file_parse/', options: { apiHost: 'ai-public', body: { file_url: word.file_url } } });
  assert.equal(word.extract_text, 'parsed text');
  const unknown = new FeatureStore({ request: async () => { const error = new Error('network'); error.uncertain = true; throw error; } });
  await assert.rejects(unknown.parseAiAttachment({ ...image }, 12), /network/);
  await assert.rejects(unknown.parseAiAttachment({ ...image }, 12), /结果未知/);
  const rejected = new FeatureStore({ request: async () => ({ result: 0, md_content: '' }) });
  const failedItem = { ...word, extract_text: '' };
  await assert.rejects(rejected.parseAiAttachment(failedItem, 12), /解析未能提取/);
  assert.equal(rejected.aiAttachmentParseUncertain, false);
  await assert.rejects(rejected.parseAiAttachment(failedItem, 12), /解析未能提取/);
});

test('paper parse files validate documented types, limits, page count and OSS key mapping', async (t) => {
  const { readPaperParseFiles, uploadPaperParseFiles } = require('../oss-upload');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'paper-parse-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pdf = path.join(dir, '期中试卷.pdf');
  const pdfDocument = pageCount => Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, index) => `${index + 3} 0 R`).join(' ')}] /Count ${pageCount} >> endobj\n${Array.from({ length: pageCount }, (_, index) => `${index + 3} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >> endobj\n`).join('')}trailer << /Root 1 0 R >>\n%%EOF`);
  await writeFile(pdf, pdfDocument(1));
  const prepared = await readPaperParseFiles([pdf]);
  assert.equal(prepared.mode, 'pdf');
  assert.equal(prepared.files[0].pageCount, 1);
  const keys = [];
  const urls = await uploadPaperParseFiles({ endpoint: 'oss-cn-beijing.aliyuncs.com', accesskeyid: 'id', accesskeysecret: 'secret', securitytoken: 'token', bucket: 'gxketang' }, prepared.files, {
    now: 1770000000000,
    clientFactory: options => { assert.equal(options.region, 'oss-cn-beijing'); return { multipartUpload: async key => { keys.push(key); return { name: key, res: { statusCode: 200 } }; } }; },
  });
  assert.deepEqual(keys, ['paper_cutting/2026/2/2/1770000000000_期中试卷.pdf']);
  assert.deepEqual(urls, [`https://gxketang.oss-cn-beijing.aliyuncs.com/${keys[0]}`]);
  await assert.rejects(uploadPaperParseFiles({ endpoint: 'evil.example', accesskeyid: 'id', accesskeysecret: 'secret', securitytoken: 'token', bucket: 'gxketang' }, prepared.files, { clientFactory: () => ({}) }), /目标无效/);
  const invalidPdf = path.join(dir, 'bad.pdf');
  await writeFile(invalidPdf, Buffer.from('%PDF-1.7 without page objects'));
  await assert.rejects(readPaperParseFiles([invalidPdf]), /PDF 解析失败/);
  const tooManyPages = path.join(dir, 'many.pdf');
  await writeFile(tooManyPages, pdfDocument(51));
  await assert.rejects(readPaperParseFiles([tooManyPages]), /不能超过 50 页/);
  await assert.rejects(readPaperParseFiles([pdf, path.join(dir, 'image.png')]), /不能混合/);
});
