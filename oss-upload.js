'use strict';

const { readFile, stat } = require('node:fs/promises');
const { createHash, createHmac, randomBytes } = require('node:crypto');
const path = require('node:path');

const MAX_PNG_BYTES = 10 * 1024 * 1024;
const MAX_TEACHER_HEAD_BYTES = 1024 * 1024;
const MAX_MATERIAL_BYTES = 400 * 1024 * 1024;
const MAX_AI_ATTACHMENT_BYTES = 100 * 1024 * 1024;
const MAX_PAPER_PDF_BYTES = 100 * 1024 * 1024;
const MAX_PAPER_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_SCAN_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_EXAM_SCAN_ZIP_BYTES = 400 * 1024 * 1024;
const MAX_CORRECTION_IMAGE_BYTES = 20 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const BUCKET = 'gxketang';
const ENDPOINT = 'oss-cn-beijing.aliyuncs.com';
const CDN = 'https://file.5gzhike.com/';
const USER_AGENT = '5g-class-tui';

async function readPhotoPng(filePath) {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    throw new Error('Unable to read PNG file');
  }
  if (!info.isFile() || info.size < PNG_SIGNATURE.length || info.size > MAX_PNG_BYTES) {
    throw new Error('PNG file size is invalid');
  }
  let buffer;
  try {
    buffer = await readFile(filePath);
  } catch {
    throw new Error('Unable to read PNG file');
  }
  if (buffer.length < PNG_SIGNATURE.length || buffer.length > MAX_PNG_BYTES || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG file');
  }
  return buffer;
}

async function readTeacherHead(filePath) {
  const path = require('node:path');
  let info;
  try { info = await stat(filePath); } catch { throw new Error('Unable to read image file'); }
  if (!info.isFile() || info.size < 4 || info.size > MAX_TEACHER_HEAD_BYTES) throw new Error('Image file size is invalid');
  let buffer;
  try { buffer = await readFile(filePath); } catch { throw new Error('Unable to read image file'); }
  const extension = path.extname(filePath).toLowerCase();
  const isJpeg = extension === '.jpg' || extension === '.jpeg';
  const isPng = extension === '.png';
  const validJpeg = buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer.at(-2) === 0xff && buffer.at(-1) === 0xd9;
  const validPng = buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE);
  if ((isJpeg && validJpeg) || (isPng && validPng)) return { buffer, extension: isJpeg ? '.jpg' : '.png', contentType: isJpeg ? 'image/jpeg' : 'image/png' };
  throw new Error('Invalid JPEG or PNG image file');
}

async function uploadTeacherHead(signature, image, fetchImpl = global.fetch) {
  if (!image?.buffer || !['.jpg', '.png'].includes(image.extension) || !Buffer.isBuffer(image.buffer) || image.buffer.length > MAX_TEACHER_HEAD_BYTES) throw new Error('Invalid teacher image');
  let host, cdn;
  try { host = new URL(signature?.host); cdn = new URL(signature?.oss_cdn); } catch { throw new Error('Invalid upload signature'); }
  if (host.protocol !== 'https:' || !/(^|\.)aliyuncs\.com$/i.test(host.hostname) || cdn.protocol !== 'https:' || cdn.hostname !== 'file.5gzhike.com') throw new Error('Untrusted upload destination');
  if ((image.extension === '.png' && (image.contentType !== 'image/png' || image.buffer.length < 8 || !image.buffer.subarray(0, 8).equals(PNG_SIGNATURE))) || (image.extension === '.jpg' && (image.contentType !== 'image/jpeg' || image.buffer.length < 4 || image.buffer[0] !== 0xff || image.buffer[1] !== 0xd8 || image.buffer.at(-2) !== 0xff || image.buffer.at(-1) !== 0xd9))) throw new Error('Invalid teacher image');
  if (![signature.policy, signature.accessid, signature.signature, signature.dir].every(value => typeof value === 'string' && value.length) || !fetchImpl) throw new Error('Invalid upload signature');
  if (signature.dir.startsWith('/') || signature.dir.split('/').some(segment => segment === '..') || !/^[\w/.-]+$/.test(signature.dir)) throw new Error('Invalid upload directory');
  const alphabet = 'ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678';
  const random = Array.from(randomBytes(32), byte => alphabet[byte % alphabet.length]).join('');
  const key = `${signature.dir}${random}${image.extension}`;
  const form = new FormData();
  form.append('key', key);
  form.append('policy', signature.policy);
  form.append('OSSAccessKeyId', signature.accessid);
  form.append('success_action_status', '200');
  form.append('signature', signature.signature);
  form.append('file', new Blob([image.buffer], { type: image.contentType }), `avatar${image.extension}`);
  try {
    const response = await fetchImpl(host, { method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (!response || response.status !== 200) throw new Error('upload');
  } catch {
    throw new Error('头像上传结果未知，请先核对网页头像与 OSS 文件，不要自动重试');
  }
  const headUrl = new URL(`${cdn.toString()}${key}`);
  if (headUrl.hostname !== cdn.hostname || !headUrl.pathname.includes(key)) throw new Error('Invalid avatar CDN URL');
  return headUrl.toString();
}

function xmlEscape(value) {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
}

function safeError() {
  return new Error('OSS upload failed');
}

async function uploadPhotoPng(credentials, buffer, fetchImpl = global.fetch) {
  if (!Buffer.isBuffer(buffer) || buffer.length < PNG_SIGNATURE.length || buffer.length > MAX_PNG_BYTES || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG buffer');
  }
  if (!credentials || typeof credentials !== 'object' || !fetchImpl) throw new Error('Invalid upload configuration');
  const { accesskeyid, accesskeysecret, securitytoken, endpoint, bucket, oss_cdn: cdn } = credentials;
  if (![accesskeyid, accesskeysecret, securitytoken].every((value) => typeof value === 'string' && value.length > 0)) throw new Error('Invalid upload credentials');
  if (bucket !== BUCKET || endpoint !== ENDPOINT || cdn !== CDN) throw new Error('Untrusted OSS destination');

  const key = `kt_tea_pc_online/screenshot/${new Date().toISOString().slice(0, 10).replace(/-/g, '/')}/${Date.now()}_${randomBytes(8).toString('hex')}_image.png`;
  const resource = `/${BUCKET}/${key}`;
  const host = `${BUCKET}.${ENDPOINT}`;
  const base = `https://${host}/${key}`;

  async function request(method, query, contentType, body, contentMd5 = '') {
    const date = new Date().toISOString();
    const signedHeaders = {
      'x-oss-date': date,
      'x-oss-security-token': securitytoken,
      'x-oss-user-agent': USER_AGENT,
    };
    const canonicalHeaders = Object.keys(signedHeaders).sort().map((name) => `${name}:${signedHeaders[name]}\n`).join('');
    const canonicalQuery = query.replace(/%2B/gi, '+').replace(/%2F/gi, '/').replace(/%3D/gi, '=');
    const stringToSign = `${method}\n${contentMd5}\n${contentType}\n${date}\n${canonicalHeaders}${resource}${canonicalQuery}`;
    const signature = createHmac('sha1', accesskeysecret).update(stringToSign).digest('base64');
    const headers = {
      ...signedHeaders,
      Authorization: `OSS ${accesskeyid}:${signature}`,
    };
    if (contentType) headers['Content-Type'] = contentType;
    if (contentMd5) headers['Content-MD5'] = contentMd5;
    const response = await fetchImpl(`${base}${query}`, { method, headers, body });
    if (!response || !response.ok) throw safeError();
    return response;
  }

  try {
    const init = await request('POST', '?uploads', 'image/png', Buffer.alloc(0));
    const initXml = await init.text();
    const uploadIdMatch = initXml.match(/<UploadId>([^<]+)<\/UploadId>/);
    if (!uploadIdMatch) throw safeError();
    const uploadId = uploadIdMatch[1];
    const encodedId = encodeURIComponent(uploadId);
    const part = await request('PUT', `?partNumber=1&uploadId=${encodedId}`, 'image/png', buffer);
    const etag = part.headers?.get?.('etag');
    if (!etag || !/^"[0-9a-f]{32}"$/i.test(etag)) throw safeError();
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<CompleteMultipartUpload>\n<Part>\n<PartNumber>1</PartNumber>\n<ETag>${xmlEscape(etag)}</ETag>\n</Part>\n</CompleteMultipartUpload>`;
    const md5 = createHash('md5').update(xml).digest('base64');
    const complete = await request('POST', `?uploadId=${encodedId}`, 'application/xml', xml, md5);
    const result = await complete.text();
    if (!result.includes('<CompleteMultipartUploadResult')) throw safeError();
    return `${CDN}${key}`;
  } catch {
    throw safeError();
  }
}

const MATERIAL_TYPES = new Map([
  ['mp3', { fileType: 'mp3', materialType: 2 }],
  ['mp4', { fileType: 'mp4', materialType: 1 }], ['mov', { fileType: 'mp4', materialType: 1 }],
  ['avi', { fileType: 'mp4', materialType: 1 }], ['mkv', { fileType: 'mp4', materialType: 1 }],
  ['ts', { fileType: 'mp4', materialType: 1 }], ['wmv', { fileType: 'mp4', materialType: 1 }],
  ['png', { fileType: 'image', materialType: 5 }], ['jpg', { fileType: 'image', materialType: 5 }], ['jpeg', { fileType: 'image', materialType: 5 }],
  ['ppt', { fileType: 'ppt', materialType: 3 }], ['pptx', { fileType: 'ppt', materialType: 3 }],
  ['doc', { fileType: 'word', materialType: 4 }], ['docx', { fileType: 'word', materialType: 4 }], ['pdf', { fileType: 'word', materialType: 4 }],
  ['html', { fileType: 'html', materialType: 6 }],
]);

function materialFileInfo(filename, size, now = Date.now()) {
  const extension = path.extname(filename).slice(1).toLowerCase();
  const mapping = MATERIAL_TYPES.get(extension);
  if (!mapping) throw new Error('素材文件格式不受支持');
  if (!Number.isSafeInteger(size) || size <= 0 || size >= MAX_MATERIAL_BYTES) throw new Error('素材文件必须小于 400MB');
  const originalName = path.basename(filename, path.extname(filename));
  const name = originalName.slice(0, 20);
  if (!name) throw new Error('素材文件名无效');
  const safeName = `${originalName.replace(/[;/?:@&=+%$,#\s]/g, '_')}.${extension}`;
  return {
    ...mapping,
    name,
    size: Math.round(size / 1024),
    keyName: safeName,
    needTranscode: ['mp4', 'mov', 'avi', 'mkv', 'ts', 'wmv'].includes(extension),
    transcodeStatus: ['mp4', 'mov', 'avi', 'mkv', 'ts', 'wmv'].includes(extension) ? 'waiting' : 'none',
  };
}

async function readMaterialFile(filePath) {
  let info;
  try { info = await stat(filePath); } catch { throw new Error('无法读取素材文件'); }
  if (!info.isFile()) throw new Error('素材路径不是普通文件');
  materialFileInfo(path.basename(filePath), info.size);
  try { return { info: materialFileInfo(path.basename(filePath), info.size), buffer: await readFile(filePath) }; }
  catch (error) { if (error.message.includes('素材')) throw error; throw new Error('无法读取素材文件'); }
}

async function uploadMaterialFile(credentials, filePath, { clientFactory, progress = () => {}, now = Date.now() } = {}) {
  if (typeof clientFactory !== 'function') throw new Error('OSS client factory is required');
  const { info, buffer } = await readMaterialFile(filePath);
  const { endpoint, accesskeyid, accesskeysecret, securitytoken, bucket, upload } = credentials || {};
  if (![endpoint, accesskeyid, accesskeysecret, securitytoken, bucket].every(value => typeof value === 'string' && value)) throw new Error('素材上传凭证不完整');
  if (!/^[a-z0-9-]+\.aliyuncs\.com$/.test(endpoint) || bucket !== 'gxketang') throw new Error('素材 OSS 目标无效');
  const date = new Date(now).toLocaleDateString('zh-CN');
  const base = typeof upload === 'string' ? upload : '';
  if (!base) throw new Error('素材上传凭证缺少 upload 目录，拒绝猜测 OSS key');
  if (base.startsWith('/') || base.split('/').some(part => part === '..') || !/^[\w/.-]*$/.test(base)) throw new Error('素材上传目录无效');
  const root = `${base || 'zy/'}${base && !base.endsWith('/') ? '/' : ''}${date}/`;
  const key = `${root}${info.fileType}/${now}_${info.keyName.replace(/\s/g, '')}`;
  let result;
  try {
    const client = clientFactory({ region: endpoint.replace('.aliyuncs.com', ''), accessKeyId: accesskeyid, accessKeySecret: accesskeysecret, stsToken: securitytoken, bucket });
    result = await client.multipartUpload(key, buffer, { progress: async (value) => progress(Math.max(0, Math.min(100, Math.round(value * 100)))) });
  } catch {
    throw new Error('素材 OSS 上传结果未知，请先在网页核对，不要自动重试');
  }
  if (Number(result?.res?.statusCode) !== 200 || result.name !== key) throw new Error('素材 OSS 返回异常，上传结果未知，请先核对文件，不要自动重试');
  return {
    id: `local-${now}-${Math.random().toString(16).slice(2)}`,
    name: info.name,
    material_type: info.materialType,
    file_url: result.name,
    share: 2,
    size: info.size,
    progress: 100,
    need_transcode: info.needTranscode,
    transcode_status: info.transcodeStatus,
  };
}

const AI_ATTACHMENT_TYPES = new Map([
  ['jpg', 'image'], ['jpeg', 'image'], ['png', 'image'], ['doc', 'word'], ['docx', 'word'],
  ['ppt', 'ppt'], ['pptx', 'ppt'], ['pdf', 'pdf'],
]);

async function readAiAttachment(filePath) {
  let info;
  try { info = await stat(filePath); } catch { throw new Error('无法读取 AI 附件'); }
  if (!info.isFile() || info.size <= 0 || info.size >= MAX_AI_ATTACHMENT_BYTES) throw new Error('AI 附件必须小于 100MB');
  const extension = path.extname(filePath).slice(1).toLowerCase();
  const fileType = AI_ATTACHMENT_TYPES.get(extension);
  if (!fileType) throw new Error('AI 附件格式不受支持');
  try { return { buffer: await readFile(filePath), size: info.size, fileType, name: path.basename(filePath) }; }
  catch { throw new Error('无法读取 AI 附件'); }
}

async function uploadAiAttachment(credentials, filePath, { clientFactory, now = Date.now() } = {}) {
  if (typeof clientFactory !== 'function') throw new Error('OSS client factory is required');
  const file = await readAiAttachment(filePath);
  const { endpoint, accesskeyid, accesskeysecret, securitytoken, bucket, oss_cdn } = credentials || {};
  if (![endpoint, accesskeyid, accesskeysecret, securitytoken, bucket, oss_cdn].every(value => typeof value === 'string' && value)) throw new Error('AI 附件上传凭证不完整');
  if (!/^[a-z0-9-]+\.aliyuncs\.com$/.test(endpoint) || bucket !== 'gxketang') throw new Error('AI 附件 OSS 目标无效');
  let cdn;
  try { cdn = new URL(oss_cdn); } catch { throw new Error('AI 附件 CDN 无效'); }
  if (cdn.protocol !== 'https:' || cdn.hostname !== 'file.5gzhike.com' || cdn.username || cdn.password) throw new Error('AI 附件 CDN 不可信');
  const date = new Date(now).toLocaleDateString('zh-CN');
  const extension = path.extname(file.name);
  const stem = path.basename(file.name, extension).replace(/[;/?:@&=+%$,#\s]/g, '_');
  const key = `kt_ai/${date}/${file.fileType}/${now}_${stem}${extension}`;
  let result;
  try {
    const client = clientFactory({ region: endpoint.replace('.aliyuncs.com', ''), accessKeyId: accesskeyid, accessKeySecret: accesskeysecret, stsToken: securitytoken, bucket });
    result = await client.multipartUpload(key, file.buffer, {});
  } catch { throw new Error('AI 附件 OSS 上传结果未知，请先核对网页与 OSS，不要自动重试'); }
  if (Number(result?.res?.statusCode) !== 200 || result.name !== key) throw new Error('AI 附件上传结果未知，请先核对网页与 OSS，不要自动重试');
  const fileUrl = new URL(`${cdn.toString().replace(/\/$/, '')}/${result.name}`);
  return {
    id: `ai-${now}-${Math.random().toString(16).slice(2)}`,
    name: file.name,
    size: `${(file.size / 1024 / 1024).toFixed(2)}M`,
    progress: 100,
    fileType: file.fileType,
    uploading: false,
    parseing: false,
    parseFail: false,
    uploadFail: false,
    file_url: fileUrl.toString(),
    file_id: '',
    local_url: '',
    del_url: result.name,
    down_url: `https://filedownload.5gzhike.com/${result.name}`,
    extract_text: '',
  };
}

async function readScanImage(filePath) {
  let info;
  try { info = await stat(filePath); } catch { throw new Error('无法读取扫描答案图片'); }
  if (!info.isFile() || info.size < 4 || info.size > MAX_SCAN_IMAGE_BYTES) throw new Error('扫描答案图片必须小于等于 20MB');
  const extension = path.extname(filePath).toLowerCase();
  let buffer;
  try { buffer = await readFile(filePath); } catch { throw new Error('无法读取扫描答案图片'); }
  const png = extension === '.png' && buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE);
  const jpeg = ['.jpg', '.jpeg'].includes(extension) && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer.at(-2) === 0xff && buffer.at(-1) === 0xd9;
  if (!png && !jpeg) throw new Error('扫描答案图片仅支持有效 PNG/JPG');
  return { buffer, name: path.basename(filePath), extension: jpeg ? '.jpg' : '.png' };
}

async function uploadScanAnswerImage(credentials, filePath, { clientFactory, now = Date.now() } = {}) {
  if (typeof clientFactory !== 'function') throw new Error('OSS client factory is required');
  const file = await readScanImage(filePath);
  const { endpoint, accesskeyid, accesskeysecret, securitytoken, bucket, oss_cdn: ossCdn } = credentials || {};
  if (![endpoint, accesskeyid, accesskeysecret, securitytoken, bucket, ossCdn].every(value => typeof value === 'string' && value)) throw new Error('扫描图片 OSS 凭证不完整');
  if (!/^[a-z0-9-]+\.aliyuncs\.com$/.test(endpoint) || bucket !== BUCKET) throw new Error('扫描图片 OSS 目标无效');
  let cdn;
  try { cdn = new URL(ossCdn); } catch { throw new Error('扫描图片 CDN 无效'); }
  if (cdn.protocol !== 'https:' || cdn.hostname !== 'file.5gzhike.com' || cdn.username || cdn.password) throw new Error('扫描图片 CDN 不可信');
  const stem = path.basename(file.name, path.extname(file.name)).replace(/[;/?:@&=+%$,#\s]/g, '_');
  const timestamp = typeof now === 'function' ? now() : now;
  const key = `public_easy_mark/scan/${timestamp}_${stem}${file.extension}`;
  let result;
  try {
    const client = clientFactory({ region: endpoint.replace('.aliyuncs.com', ''), accessKeyId: accesskeyid, accessKeySecret: accesskeysecret, stsToken: securitytoken, bucket });
    result = await client.multipartUpload(key, file.buffer, {});
  } catch { throw new Error('扫描图片 OSS 上传结果未知，请先核对，不要自动重试'); }
  if (Number(result?.res?.statusCode) !== 200 || result.name !== key) throw new Error('扫描图片 OSS 上传结果未知，请先核对，不要自动重试');
  return `${ossCdn.replace(/\/$/, '')}/${key}`;
}

async function readExamScanImages(filePaths) {
  if (!Array.isArray(filePaths) || filePaths.length < 2 || filePaths.length % 2 !== 0) throw new Error('考试扫描图片必须为至少两张的偶数页，并按正反面配对');
  if (filePaths.length > 200) throw new Error('考试扫描图片最多支持 200 页');
  const JSZip = require('jszip');
  const zip = new JSZip();
  let totalBytes = 0;
  for (let index = 0; index < filePaths.length; index++) {
    const filePath = String(filePaths[index] || '');
    let info;
    try { info = await stat(filePath); } catch { throw new Error(`无法读取考试扫描图片：第 ${index + 1} 张`); }
    if (!info.isFile() || info.size <= 0 || info.size > MAX_SCAN_IMAGE_BYTES) throw new Error(`考试扫描图片无效或超过 20MB：第 ${index + 1} 张`);
    const extension = path.extname(filePath).toLowerCase();
    if (!['.jpg', '.jpeg', '.png', '.bmp', '.tif', '.tiff'].includes(extension)) throw new Error(`考试扫描仅支持 JPG/PNG/BMP/TIF：第 ${index + 1} 张`);
    let buffer;
    try { buffer = await readFile(filePath); } catch { throw new Error(`无法读取考试扫描图片：第 ${index + 1} 张`); }
    const valid = extension === '.png' ? buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)
      : extension === '.jpg' || extension === '.jpeg' ? buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer.at(-2) === 0xff && buffer.at(-1) === 0xd9
        : extension === '.bmp' ? buffer.length >= 2 && buffer.subarray(0, 2).toString() === 'BM'
          : buffer.length >= 4 && (buffer.subarray(0, 4).equals(Buffer.from([0x49, 0x49, 0x2a, 0x00])) || buffer.subarray(0, 4).equals(Buffer.from([0x4d, 0x4d, 0x00, 0x2a])));
    if (!valid) throw new Error(`考试扫描图片内容与扩展名不匹配：第 ${index + 1} 张`);
    totalBytes += buffer.length;
    if (totalBytes > MAX_EXAM_SCAN_ZIP_BYTES) throw new Error('考试扫描图片总大小不能超过 400MB');
    zip.file(`${index}.${extension.slice(1)}`, buffer);
  }
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
  if (buffer.length > MAX_EXAM_SCAN_ZIP_BYTES) throw new Error('考试扫描 ZIP 不能超过 400MB');
  return { buffer, totalPages: filePaths.length };
}

async function uploadExamScanZip(credentials, buffer, { clientFactory, uploadPath, now = Date.now(), randomBytes } = {}) {
  if (typeof clientFactory !== 'function') throw new Error('OSS client factory is required');
  if (!Buffer.isBuffer(buffer) || buffer.length < 22 || buffer.length > MAX_EXAM_SCAN_ZIP_BYTES || buffer[0] !== 0x50 || buffer[1] !== 0x4b || ![3, 5].includes(buffer[2]) || ![4, 6].includes(buffer[3])) throw new Error('考试扫描上传内容不是有效 ZIP');
  const { endpoint, accesskeyid, accesskeysecret, securitytoken, bucket, oss_cdn: ossCdn, expiration } = credentials || {};
  if (![endpoint, accesskeyid, accesskeysecret, securitytoken, bucket, ossCdn, expiration].every(value => typeof value === 'string' && value)) throw new Error('考试扫描 OSS 临时凭证不完整');
  const expiry = Date.parse(expiration);
  const timestamp = typeof now === 'function' ? now() : now;
  if (!Number.isFinite(expiry) || expiry <= timestamp) throw new Error('考试扫描 OSS 凭证已过期');
  if (!/^[a-z0-9-]+\.aliyuncs\.com$/.test(endpoint) || bucket !== 'gxketang') throw new Error('考试扫描 OSS 目标无效');
  let cdn;
  try { cdn = new URL(ossCdn); } catch { throw new Error('考试扫描 CDN 无效'); }
  if (cdn.protocol !== 'https:' || cdn.hostname !== 'file.5gzhike.com' || cdn.username || cdn.password) throw new Error('考试扫描 CDN 不可信');
  if (typeof uploadPath !== 'string' || !uploadPath.trim() || uploadPath.startsWith('/') || uploadPath.split('/').some((part, index, parts) => !part && index !== parts.length - 1 || part === '.' || part === '..')) throw new Error('请设置与网页 EXAM_SCAN_PATH 一致的 ZIP 上传目录');
  const random = randomBytes ? randomBytes(8) : require('node:crypto').randomBytes(8);
  if (!Buffer.isBuffer(random) || random.length !== 8) throw new Error('考试扫描 ZIP 随机标识生成失败');
  const stamp = new Date(timestamp);
  const date = [stamp.getFullYear(), stamp.getMonth() + 1, stamp.getDate(), stamp.getHours(), stamp.getMinutes(), stamp.getSeconds()].map(value => String(value).padStart(2, '0')).join('');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const suffix = Array.from(random, byte => alphabet[byte % alphabet.length]).join('');
  const key = `${uploadPath.replace(/\/$/, '')}/${date}_${suffix}.zip`;
  let result;
  try {
    const client = clientFactory({ region: endpoint.replace('.aliyuncs.com', ''), accessKeyId: accesskeyid, accessKeySecret: accesskeysecret, stsToken: securitytoken, bucket, secure: true });
    result = await client.put(key, buffer, { mime: 'application/zip' });
  } catch { throw new Error('考试扫描 ZIP 上传结果未知，请先核对 OSS，不要自动重试'); }
  if (!result?.res || Number(result.res.status) < 200 || Number(result.res.status) >= 300 || !Number.isFinite(Number(result.res.status)) || result.name !== key) throw new Error('考试扫描 ZIP 上传结果未知，请先核对 OSS，不要自动重试');
  return { key, url: `${ossCdn.replace(/\/+$/, '')}/${key.split('/').map(encodeURIComponent).join('/')}` };
}

async function readCorrectionImage(filePath) {
  let info;
  try { info = await stat(filePath); } catch { throw new Error('无法读取批注图片'); }
  if (!info.isFile() || info.size < 4 || info.size > MAX_CORRECTION_IMAGE_BYTES) throw new Error('批注图片必须小于等于 20MB');
  const extension = path.extname(filePath).toLowerCase();
  let buffer;
  try { buffer = await readFile(filePath); } catch { throw new Error('无法读取批注图片'); }
  const png = extension === '.png' && buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE);
  const jpeg = ['.jpg', '.jpeg'].includes(extension) && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer.at(-2) === 0xff && buffer.at(-1) === 0xd9;
  if (!png && !jpeg) throw new Error('批注图片仅支持有效 PNG/JPG');
  return { buffer, extension: jpeg ? '.jpg' : '.png' };
}

async function uploadCorrectionImage(credentials, filePath, { clientFactory, studentId, questionId, askId, imageIndex = 0, now = Date.now } = {}) {
  if (typeof clientFactory !== 'function') throw new Error('OSS client factory is required');
  const file = await readCorrectionImage(filePath);
  const { endpoint, accesskeyid, accesskeysecret, securitytoken, bucket, oss_cdn: ossCdn } = credentials || {};
  if (![endpoint, accesskeyid, accesskeysecret, securitytoken, bucket, ossCdn].every(value => typeof value === 'string' && value)) throw new Error('批注图片 OSS 凭证不完整');
  if (!/^[a-z0-9-]+\.aliyuncs\.com$/.test(endpoint) || bucket !== BUCKET) throw new Error('批注图片 OSS 目标无效');
  let cdn;
  try { cdn = new URL(ossCdn); } catch { throw new Error('批注图片 CDN 无效'); }
  if (cdn.protocol !== 'https:' || cdn.hostname !== 'file.5gzhike.com' || cdn.username || cdn.password) throw new Error('批注图片 CDN 不可信');
  const date = new Date(typeof now === 'function' ? now() : now);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = date.getDate();
  if (![studentId, questionId, askId].every(value => Number(value) > 0) || !Number.isInteger(imageIndex) || imageIndex < 0) throw new Error('批注图片缺少网页要求的学生/题目/小问标识');
  const digest = createHash('md5').update(`${Number(studentId)}_${Number(questionId)}_${Number(askId)}_${imageIndex}_${date.getTime()}`).digest('hex');
  const key = `kt_pad/${date.getFullYear()}/${month}/${day}/${digest}${file.extension}`;
  let result;
  try {
    const client = clientFactory({ region: endpoint.replace('.aliyuncs.com', ''), accessKeyId: accesskeyid, accessKeySecret: accesskeysecret, stsToken: securitytoken, bucket });
    result = await client.put(key, file.buffer);
  } catch { throw new Error('批注图片 OSS 上传结果未知，请先核对，不要自动重试'); }
  if (Number(result?.res?.statusCode) !== 200 || result.name !== key) throw new Error('批注图片 OSS 上传结果未知，请先核对，不要自动重试');
  return `${ossCdn.replace(/\/$/, '')}/${key}`;
}

async function readPaperParseFiles(filePaths) {
  if (!Array.isArray(filePaths) || !filePaths.length) throw new Error('请选择 PDF 或 PNG/JPG 试卷文件');
  const paths = filePaths.map(filePath => String(filePath || ''));
  const extensions = paths.map(filePath => path.extname(filePath).toLowerCase());
  const pdfFiles = extensions.filter(extension => extension === '.pdf');
  const imageFiles = extensions.filter(extension => ['.png', '.jpg', '.jpeg'].includes(extension));
  if (pdfFiles.length && imageFiles.length || pdfFiles.length && paths.length !== 1 || !pdfFiles.length && imageFiles.length !== paths.length) throw new Error('仅支持单个 PDF 或最多 20 张 PNG/JPG 图片，不能混合上传');
  if (imageFiles.length > 20) throw new Error('试卷图片最多支持 20 张');
  const files = [];
  for (let index = 0; index < paths.length; index++) {
    const filePath = paths[index];
    let info;
    try { info = await stat(filePath); } catch { throw new Error(`无法读取试卷文件：${path.basename(filePath)}`); }
    if (!info.isFile() || info.size <= 0) throw new Error(`试卷文件无效：${path.basename(filePath)}`);
    const maxBytes = pdfFiles.length ? MAX_PAPER_PDF_BYTES : MAX_PAPER_IMAGE_BYTES;
    if (info.size > maxBytes) throw new Error(pdfFiles.length ? 'PDF 文件不能超过 100MB' : `图片不能超过 10MB：${path.basename(filePath)}`);
    let buffer;
    try { buffer = await readFile(filePath); } catch { throw new Error(`无法读取试卷文件：${path.basename(filePath)}`); }
    if (pdfFiles.length) {
      if (buffer.subarray(0, 5).toString() !== '%PDF-') throw new Error('文件不是有效 PDF');
      let pdf;
      try {
        const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
        pdf = await pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: true }).promise;
      } catch { throw new Error('PDF 解析失败，拒绝上传'); }
      const pageCount = Number(pdf.numPages);
      await pdf.destroy();
      if (!Number.isSafeInteger(pageCount) || pageCount < 1) throw new Error('无法可靠识别 PDF 页数，拒绝上传');
      if (pageCount > 50) throw new Error('PDF 页数不能超过 50 页');
      files.push({ filePath, name: path.basename(filePath), buffer, fileType: 'pdf', pageCount, index });
    } else {
      const isPng = extensions[index] === '.png' && buffer.subarray(0, 8).equals(PNG_SIGNATURE);
      const isJpeg = ['.jpg', '.jpeg'].includes(extensions[index]) && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer.at(-2) === 0xff && buffer.at(-1) === 0xd9;
      if (!isPng && !isJpeg) throw new Error(`图片内容与扩展名不匹配：${path.basename(filePath)}`);
      files.push({ filePath, name: path.basename(filePath), buffer, fileType: 'image', index });
    }
  }
  return { mode: pdfFiles.length ? 'pdf' : 'image', files };
}

async function uploadPaperParseFiles(credentials, files, { clientFactory, now = Date.now(), progress = () => {} } = {}) {
  if (typeof clientFactory !== 'function') throw new Error('OSS client factory is required');
  if (!Array.isArray(files) || !files.length) throw new Error('试卷上传文件为空');
  const { endpoint, accesskeyid, accesskeysecret, securitytoken, bucket } = credentials || {};
  if (![endpoint, accesskeyid, accesskeysecret, securitytoken, bucket].every(value => typeof value === 'string' && value)) throw new Error('试卷 OSS 上传凭证不完整');
  if (!/^[a-z0-9-]+\.aliyuncs\.com$/.test(endpoint) || bucket !== 'gxketang') throw new Error('试卷 OSS 目标无效');
  if (files.some(file => !Buffer.isBuffer(file.buffer) || !['pdf', 'image'].includes(file.fileType))) throw new Error('试卷上传文件数据无效');
  const uploadPath = 'paper_cutting/';
  const date = new Date(now).toLocaleDateString('zh-CN').replace(/\//g, '/');
  const client = clientFactory({ region: endpoint.replace('.aliyuncs.com', ''), accessKeyId: accesskeyid, accessKeySecret: accesskeysecret, stsToken: securitytoken, bucket });
  const urls = [];
  for (const file of files) {
    const extension = path.extname(file.name);
    const originalName = file.name.slice(0, file.name.length - extension.length);
    const safeName = `${originalName.replace(/[;/?\\:@&=+%$,#\s]/g, '_')}${extension}`;
    const timestamp = typeof now === 'function' ? now() : now + file.index;
    const key = `${uploadPath}${date}/${timestamp}_${safeName.replace(/\s/g, '')}`;
    let result;
    try { result = await client.multipartUpload(key, file.buffer, { progress: value => progress(file.index, Math.max(0, Math.min(100, Math.round(value * 100)))) }); }
    catch { throw new Error(`试卷 OSS 上传结果未知（${file.name}），请先核对后不要自动重试`); }
    if (Number(result?.res?.statusCode) !== 200 || result.name !== key) throw new Error(`试卷 OSS 返回异常（${file.name}），上传结果未知，请先核对后不要自动重试`);
    urls[file.index] = `https://gxketang.${endpoint}/${result.name}`;
  }
  return urls;
}

module.exports = { readPhotoPng, uploadPhotoPng, readTeacherHead, uploadTeacherHead, materialFileInfo, readMaterialFile, uploadMaterialFile, readAiAttachment, uploadAiAttachment, readScanImage, uploadScanAnswerImage, readExamScanImages, uploadExamScanZip, readCorrectionImage, uploadCorrectionImage, readPaperParseFiles, uploadPaperParseFiles, MAX_PAPER_PDF_BYTES, MAX_PAPER_IMAGE_BYTES, MAX_SCAN_IMAGE_BYTES, MAX_EXAM_SCAN_ZIP_BYTES, MAX_CORRECTION_IMAGE_BYTES, MAX_PNG_BYTES, MAX_TEACHER_HEAD_BYTES, MAX_MATERIAL_BYTES, MAX_AI_ATTACHMENT_BYTES };
