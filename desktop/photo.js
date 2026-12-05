// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const MAX_PHOTO = 10 * 1024 * 1024;

function validatePhoto(bytes, max = MAX_PHOTO) {
  if (!Buffer.isBuffer(bytes)) throw new Error('无法读取图片');
  if (bytes.length < 8 || bytes.length > max) throw new Error('请选择 10 MB 以内的 PNG 图片');
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('请选择有效的 PNG 图片');
  return new Uint8Array(bytes);
}

module.exports = { validatePhoto, MAX_PHOTO };