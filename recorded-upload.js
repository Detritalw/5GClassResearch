// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// 课堂录播大文件上传：网页用阿里云 OSS Browser SDK（parallel=4、partSize 由服务端下发、
// checkpoint 续传、STS 300 秒刷新）。终端只用 node:fs 与 fetch 复刻同一协议：
// 初始化 ?uploads → 分片 PUT ?partNumber&uploadId → 合并 POST ?uploadId。
const { stat, open } = require('node:fs/promises');
const { createHash, createHmac } = require('node:crypto');
const { basename, extname } = require('node:path');

const MAX_FILE_BYTES = 20 * 1024 * 1024 * 1024;
const ALLOWED_EXTENSIONS = ['.mp4', '.mov', '.avi', '.mkv', '.ts', '.wmv'];
const MIME_BY_EXT = {
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska', '.ts': 'video/mp2t', '.wmv': 'video/x-ms-wmv',
};
const SAFE_ERROR = '录播上传失败';
const USER_AGENT = '5g-class-tui';

class UploadAbortedError extends Error {
  constructor() { super('上传已中断'); this.name = 'UploadAbortedError'; this.aborted = true; }
}

function fileError(message) { const error = new Error(message); error.fileValidation = true; return error; }

// 网页 selectFile：扩展名、非空、<=20GB；续传还要同名同大小同修改时间。
async function inspectVideoFile(filePath) {
  const target = String(filePath || '').trim();
  if (!target) throw fileError('请选择录播视频文件');
  const extension = extname(target).toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(extension)) throw fileError('不支持该格式，请选择 MP4、MOV、AVI、MKV、TS 或 WMV 视频');
  let info;
  try { info = await stat(target); } catch { throw fileError('无法读取该录播视频文件'); }
  if (!info.isFile()) throw fileError('请选择录播视频文件');
  if (!info.size) throw fileError('不能上传空文件，请重新选择');
  if (info.size > MAX_FILE_BYTES) throw fileError('单个视频文件不能超过 20GB');
  return {
    path: target,
    name: basename(target),
    size: info.size,
    fileLastModified: Math.floor(info.mtimeMs),
    mime: MIME_BY_EXT[extension] || 'application/octet-stream',
    extension,
  };
}

async function readBoxHeader(handle, offset, end) {
  const buffer = Buffer.alloc(16);
  const { bytesRead } = await handle.read(buffer, 0, 16, offset);
  if (bytesRead < 8) return null;
  let size = buffer.readUInt32BE(0);
  const type = buffer.toString('latin1', 4, 8);
  let header = 8;
  if (size === 1) {
    if (bytesRead < 16) return null;
    size = Number(buffer.readBigUInt64BE(8));
    header = 16;
  } else if (size === 0) size = end - offset;
  if (size < header || offset + size > end) return null;
  return { size, type, header, offset };
}

// ISO BMFF（MP4/MOV）：moov/mvhd 的 timescale 与 duration。网页用 <video> 元数据，
// 终端只能解析容器头；其他容器返回 0，由调用方明确标注时长未知。
async function readMp4Duration(handle, size) {
  let moov = null;
  for (let offset = 0; offset + 8 <= size;) {
    const box = await readBoxHeader(handle, offset, size);
    if (!box) break;
    if (box.type === 'moov') { moov = box; break; }
    offset += box.size;
  }
  if (!moov) return 0;
  const end = moov.offset + moov.size;
  for (let offset = moov.offset + moov.header; offset + 8 <= end;) {
    const box = await readBoxHeader(handle, offset, end);
    if (!box) break;
    if (box.type === 'mvhd') {
      const payload = Buffer.alloc(32);
      const { bytesRead } = await handle.read(payload, 0, 32, box.offset + box.header);
      if (bytesRead < 20) return 0;
      const version = payload[0];
      let timescale, duration;
      if (version === 1) {
        if (bytesRead < 32) return 0;
        timescale = payload.readUInt32BE(20);
        duration = Number(payload.readBigUInt64BE(24));
      } else {
        timescale = payload.readUInt32BE(12);
        duration = payload.readUInt32BE(16);
      }
      if (!timescale || !Number.isFinite(duration)) return 0;
      return Math.ceil(duration / timescale);
    }
    offset += box.size;
  }
  return 0;
}

// AVI：RIFF hdrl/avih 的每帧微秒与总帧数。只扫描文件前 2MB。
async function readAviDuration(handle, size) {
  const scan = Math.min(size, 2 * 1024 * 1024);
  const buffer = Buffer.alloc(scan);
  const { bytesRead } = await handle.read(buffer, 0, scan, 0);
  const at = buffer.subarray(0, bytesRead).indexOf('avih');
  if (at < 0 || at + 28 > bytesRead) return 0;
  const micro = buffer.readUInt32LE(at + 8);
  const frames = buffer.readUInt32LE(at + 24);
  if (!micro || !frames) return 0;
  return Math.ceil((micro * frames) / 1e6);
}

async function readVideoDuration(filePath) {
  const handle = await open(filePath, 'r');
  try {
    const info = await handle.stat();
    const extension = extname(filePath).toLowerCase();
    if (['.mp4', '.mov'].includes(extension)) return await readMp4Duration(handle, info.size);
    if (extension === '.avi') return await readAviDuration(handle, info.size);
    return 0;
  } finally { await handle.close(); }
}

function xmlEscape(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
}

// OSS V1 签名：CanonicalizedResource 使用解码后的子资源值，wire 查询串单独编码。
function createOssSigner(credentials, objectKey, fetchImpl = global.fetch) {
  const { accesskeyid, accesskeysecret, securitytoken, endpoint, bucket, stsToken } = credentials;
  const secret = accesskeysecret || credentials.accessKeySecret;
  const keyId = accesskeyid || credentials.accessKeyId;
  const token = securitytoken || stsToken;
  if (!keyId || !secret || !token) throw new Error('上传凭证不完整');
  const host = `${bucket}.${endpoint}`;
  let uploadId = '';

  async function request(method, query, { body, contentType = 'application/octet-stream', contentMd5 = '' } = {}) {
    const date = new Date().toISOString();
    const signed = {
      'x-oss-date': date,
      'x-oss-security-token': token,
      'x-oss-user-agent': USER_AGENT,
    };
    const canonicalHeaders = Object.keys(signed).sort().map((name) => `${name}:${signed[name]}\n`).join('');
    const canonicalResource = `/${bucket}/${objectKey}${query.canonical}`;
    const stringToSign = `${method}\n${contentMd5}\n${contentType}\n${date}\n${canonicalHeaders}${canonicalResource}`;
    const signature = createHmac('sha1', secret).update(stringToSign).digest('base64');
    const headers = {
      ...signed,
      Authorization: `OSS ${keyId}:${signature}`,
      'Content-Type': contentType,
      'Content-Length': String(body ? body.length : 0),
    };
    if (contentMd5) headers['Content-MD5'] = contentMd5;
    const response = await fetchImpl(`https://${host}/${objectKey}${query.wire}`, {
      method, headers, body: body || undefined, redirect: 'error',
      signal: AbortSignal.timeout(120000),
    });
    if (!response || !response.ok) throw new Error(SAFE_ERROR);
    return response;
  }

  return {
    async init() {
      const response = await request('POST', { wire: '?uploads', canonical: '?uploads' }, { body: Buffer.alloc(0) });
      const text = await response.text();
      const match = text.match(/<UploadId>([^<]+)<\/UploadId>/);
      if (!match) throw new Error(SAFE_ERROR);
      uploadId = match[1];
      return uploadId;
    },
    async putPart(number, buffer) {
      if (!uploadId) throw new Error('分片上传缺少 uploadId');
      const encoded = encodeURIComponent(uploadId);
      const wire = `?partNumber=${number}&uploadId=${encoded}`;
      const canonical = `?partNumber=${number}&uploadId=${uploadId}`;
      const response = await request('PUT', { wire, canonical }, { body: buffer });
      const etag = response.headers?.get?.('etag');
      if (!etag || !/^"[0-9a-f]{32}"$/i.test(etag)) throw new Error(SAFE_ERROR);
      return etag;
    },
    async complete(parts) {
      if (!uploadId) throw new Error('分片上传缺少 uploadId');
      const encoded = encodeURIComponent(uploadId);
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<CompleteMultipartUpload>\n${parts
        .slice().sort((a, b) => a.number - b.number)
        .map((part) => `<Part>\n<PartNumber>${part.number}</PartNumber>\n<ETag>${xmlEscape(part.etag)}</ETag>\n</Part>`)
        .join('\n')}\n</CompleteMultipartUpload>`;
      const md5 = createHash('md5').update(xml).digest('base64');
      const response = await request('POST', { wire: `?uploadId=${encoded}`, canonical: `?uploadId=${uploadId}` }, {
        body: Buffer.from(xml, 'utf8'), contentType: 'application/xml', contentMd5: md5,
      });
      const text = await response.text();
      if (!text.includes('<CompleteMultipartUploadResult')) throw new Error(SAFE_ERROR);
      return true;
    },
    async abort() {
      if (!uploadId) return;
      try {
        const encoded = encodeURIComponent(uploadId);
        await request('DELETE', { wire: `?uploadId=${encoded}`, canonical: `?uploadId=${uploadId}` });
      } catch { /* 取消以业务状态同步与删除为准，OSS 清理失败不回滚 */ }
    },
    setUploadId(value) { uploadId = value; },
  };
}

async function multipartUpload({
  credentials, objectKey, filePath, fileSize, partSize, checkpoint = null,
  parallel = 4, onProgress = () => {}, onCheckpoint = () => {}, signal = null,
  fetchImpl = global.fetch,
} = {}) {
  if (!filePath || !fileSize) throw new Error('录播文件信息不完整');
  if (!credentials || !objectKey) throw new Error('上传凭证或对象路径缺失');
  const size = Number(fileSize);
  const chunk = Number(partSize);
  if (!Number.isFinite(size) || size <= 0) throw new Error('录播文件大小无效');
  if (!Number.isFinite(chunk) || chunk <= 0) throw new Error('服务端未返回有效的分片大小');
  const totalParts = Math.max(1, Math.ceil(size / chunk));
  if (totalParts > 10000) throw new Error('分片数量超过 10000，服务端分片大小过小');

  const signer = createOssSigner(credentials, objectKey, fetchImpl);
  const doneParts = new Map((checkpoint?.doneParts || []).map((part) => [Number(part.number), part.etag]));
  let uploadId = checkpoint?.uploadId || await signer.init();
  signer.setUploadId(uploadId);
  const emitCheckpoint = () => {
    const parts = [...doneParts.entries()].map(([number, etag]) => ({ number, etag })).sort((a, b) => a.number - b.number);
    onCheckpoint({ name: basename(filePath), fileSize: size, partSize: chunk, uploadId, doneParts: parts });
    return parts;
  };
  emitCheckpoint();

  let uploaded = 0;
  for (const number of doneParts.keys()) uploaded += Math.min(chunk, size - (number - 1) * chunk);
  onProgress(uploaded);

  const handle = await open(filePath, 'r');
  let nextPart = 1;
  const totalWorkers = Math.max(1, Math.min(parallel, totalParts));
  const workers = Array.from({ length: totalWorkers }, async () => {
    for (;;) {
      if (signal?.aborted) throw new UploadAbortedError();
      while (doneParts.has(nextPart) && nextPart <= totalParts) nextPart += 1;
      if (nextPart > totalParts) return;
      const number = nextPart++;
      const start = (number - 1) * chunk;
      const length = Math.min(chunk, size - start);
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, start);
      if (bytesRead !== length) throw new Error('读取录播文件失败');
      let etag = '';
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        if (signal?.aborted) throw new UploadAbortedError();
        try { etag = await signer.putPart(number, buffer); break; }
        catch (error) {
          if (attempt === 3) throw error;
          await new Promise((resolve) => setTimeout(resolve, 300 * attempt));
        }
      }
      doneParts.set(number, etag);
      uploaded += length;
      onProgress(Math.min(uploaded, size));
      emitCheckpoint();
    }
  });

  let failure = null;
  try {
    await Promise.all(workers);
  } catch (error) {
    failure = error;
    // 让其余 worker 尽快停下；已上传分片保留在 checkpoint 中供续传。
    await Promise.allSettled(workers);
  } finally {
    await handle.close();
  }
  if (failure) {
    if (failure.aborted) throw failure;
    throw failure;
  }
  if (signal?.aborted) throw new UploadAbortedError();
  // 并行完成顺序不固定；返回与 checkpoint 一样按分片号排序。
  const parts = [...doneParts.entries()].map(([number, etag]) => ({ number, etag })).sort((a, b) => a.number - b.number);
  await signer.complete(parts);
  return { uploadId, doneParts: parts };
}

module.exports = {
  MAX_FILE_BYTES, ALLOWED_EXTENSIONS, UploadAbortedError,
  inspectVideoFile, readVideoDuration, multipartUpload,
};
