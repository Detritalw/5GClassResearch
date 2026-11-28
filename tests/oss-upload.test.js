'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, createHmac } = require('node:crypto');
const { readPhotoPng, uploadPhotoPng, MAX_PNG_BYTES } = require('../oss-upload');

const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const credentials = {
  accesskeyid: 'temporary-id', accesskeysecret: 'temporary-secret', securitytoken: 'temporary-token',
  endpoint: 'oss-cn-beijing.aliyuncs.com', bucket: 'gxketang', oss_cdn: 'https://file.5gzhike.com/',
};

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
