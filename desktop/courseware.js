// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { randomUUID } = require('node:crypto');
const { createWriteStream } = require('node:fs');
const { mkdir, open, readFile, rename, rm, writeFile } = require('node:fs/promises');
const { basename, dirname, extname, join, resolve } = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const MAX_DOWNLOAD = 400 * 1024 * 1024;
const allowed = new Set(['.ppt','.pptx','.pps','.ppsx','.pdf']);

function fileName(disposition) {
  const value = String(disposition || '');
  const extended = /(?:^|;)\s*filename\*\s*=\s*([^;]+)/i.exec(value)?.[1]?.trim();
  const basic = /(?:^|;)\s*filename\s*=\s*(?:"((?:\\.|[^"])*)"|([^;]*))/i.exec(value);
  const val = extended || basic?.[1] || basic?.[2]?.trim();
  let raw = '';
  try {
    if (val) {
      const encoded = extended ? val.replace(/^[^']*'[^']*'/, '').replace(/^"|"$/g, '') : val.replace(/\\(["\\])/g, '$1');
      raw = extended ? decodeURIComponent(encoded) : encoded;
    }
  } catch {}
  const cleaned = basename(raw.replaceAll(String.fromCharCode(92), '/')).split('').map(c => c.charCodeAt(0) < 32 || '<>:"/|?*'.includes(c) ? '_' : c).join('').trim();
  const ext = extname(cleaned).toLowerCase();
  if (!allowed.has(ext)) throw new Error('此文件不是支持的 PPT、PPS 或 PDF 课件');
  return { base: cleaned.slice(0, -ext.length).slice(0, 110) || '课件', ext };
}
async function checkSignature(path, ext) {
  const handle = await open(path, 'r');
  try {
    const head = Buffer.alloc(8); const { bytesRead } = await handle.read(head);
    const valid = ext === '.pdf' ? head.subarray(0,5).toString() === '%PDF-' : ['.pptx','.ppsx'].includes(ext) ? head.readUInt32LE(0) === 0x04034b50 : head.equals(Buffer.from('d0cf11e0a1b11ae1','hex'));
    if (bytesRead < 8 || !valid) throw new Error('课件文件格式与下载内容不符');
  } finally { await handle.close(); }
}
async function saveCourseware({ response, directory, signal, progress, owner }) {
  if (!response.ok || !response.body) throw new Error('课件下载不可用，请重新打开讲义后重试');
  if (!owner) throw new Error('课件缓存缺少当前账号，请重新登录');
  const { base, ext } = fileName(response.headers.get('content-disposition'));
  const totalHeader = Number(response.headers.get('content-length'));
  const total = Number.isSafeInteger(totalHeader) && totalHeader > 0 ? totalHeader : 0;
  if (total > MAX_DOWNLOAD) throw new Error('课件超过 400 MB');
  const parent = join(directory, randomUUID());
  const marker = join(parent, 'owner');
  await mkdir(parent, { recursive: true });
  await writeFile(marker, String(owner), { flag:'wx', mode:0o600 });
  const part = join(parent, 'download.part'), target = join(parent, base + ext);
  let received = 0, previous = 0;
  try {
    progress({ name:base + ext, received, total, stage: 'downloading' });
    await pipeline(Readable.fromWeb(response.body), new Transform({ transform(chunk,_enc,cb) {
      received += chunk.length;
      if (received > MAX_DOWNLOAD) { cb(new Error('课件超过 400 MB')); return; }
      const now = Date.now(); if (now - previous > 150) { previous = now; progress({ name:base + ext, received, total, stage: 'downloading' }); }
      cb(null, chunk);
    } }), createWriteStream(part, { flags: 'wx', mode: 0o600 }), { signal });
    if (total && total !== received) throw new Error('课件未下载完整');
    await checkSignature(part, ext);
    await rename(part, target);
    progress({ name:base + ext, received, total: total || received, stage: 'downloaded' });
    return { file: target, name: base + ext, base, ext, directory:parent, owner:String(owner) };
  } catch (error) { await rm(parent, { recursive: true, force: true }); throw error; }
}
async function verifyCoursewareOwner(asset, account) {
  if (!asset?.file || !asset?.owner || !asset?.directory || !account) throw new Error('课件缓存身份信息不完整，请重新下载');
  const directory = resolve(asset.directory), file = resolve(asset.file);
  if (dirname(file) !== directory) throw new Error('课件缓存路径无效，请重新下载');
  const marker = await readFile(join(directory, 'owner'), 'utf8').catch(() => '');
  if (marker.trim() !== String(asset.owner) || String(asset.owner) !== String(account)) throw new Error('课件缓存不属于当前账号，请重新下载');
  return true;
}
module.exports = { saveCourseware, fileName, verifyCoursewareOwner };
