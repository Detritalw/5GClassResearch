'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validatePhoto, MAX_PHOTO } = require('../desktop/photo');

test('photo picker accepts only a bounded PNG payload', () => {
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from([0, 1, 2])]);
  assert.equal(validatePhoto(png).length, png.length);
  assert.equal(MAX_PHOTO, 10 * 1024 * 1024);
  assert.throws(() => validatePhoto(Buffer.from('not-a-png', 'utf8')), /PNG/);
  assert.throws(() => validatePhoto(Buffer.alloc(7)), /PNG/);
  assert.throws(() => validatePhoto(png, 8), /10 MB/);
  assert.throws(() => validatePhoto('not a buffer'), /无法读取图片/);
});