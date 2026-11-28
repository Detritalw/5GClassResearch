'use strict';

const { readFile, stat } = require('node:fs/promises');
const { createHash, createHmac, randomBytes } = require('node:crypto');
const path = require('node:path');

const MAX_PNG_BYTES = 10 * 1024 * 1024;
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

module.exports = { readPhotoPng, uploadPhotoPng, MAX_PNG_BYTES };
