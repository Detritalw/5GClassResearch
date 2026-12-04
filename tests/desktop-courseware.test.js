'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { Readable } = require('node:stream');
const { fileName, saveCourseware, verifyCoursewareOwner } = require('../desktop/courseware');

test('courseware filename accepts quoted, encoded and path-bearing dispositions', () => {
  assert.deepEqual(fileName('attachment; filename="lesson.pptx"'), { base:'lesson', ext:'.pptx' });
  assert.deepEqual(fileName("attachment; filename*=UTF-8''%E4%B8%80%E8%AF%BE.pdf"), { base:'一课', ext:'.pdf' });
  assert.deepEqual(fileName('attachment; filename=../../lesson.ppsx'), { base:'lesson', ext:'.ppsx' });
  assert.throws(() => fileName('attachment; filename="lesson.exe"'), /不是支持/);
});

test('courseware owner marker is bound to the exact cache directory and account', async t => {
  const root = await mkdtemp(join(tmpdir(), 'fiveg-owner-'));
  t.after(() => rm(root, { recursive:true, force:true }));
  const response = {
    ok:true, headers:{ get:name => ({ 'content-disposition':'attachment; filename="lesson.pdf"', 'content-length':'8' })[name.toLowerCase()] },
    body:Readable.toWeb(Readable.from([Buffer.from('%PDF-1.4')])),
  };
  const saved = await saveCourseware({ response, directory:root, progress:() => {}, owner:'account-a' });
  assert.equal(await readFile(join(saved.directory, 'owner'), 'utf8'), 'account-a');
  assert.equal(await verifyCoursewareOwner(saved, 'account-a'), true);
  await assert.rejects(verifyCoursewareOwner(saved, 'account-b'), /不属于当前账号/);
  await writeFile(join(saved.directory, 'owner'), 'account-b');
  await assert.rejects(verifyCoursewareOwner(saved, 'account-a'), /不属于当前账号/);
});

test('courseware owner verification rejects traversal and files outside the owned directory', async t => {
  const root = await mkdtemp(join(tmpdir(), 'fiveg-owner-'));
  t.after(() => rm(root, { recursive:true, force:true }));
  const directory = join(root, 'owned');
  await mkdir(directory);
  await writeFile(join(directory, 'owner'), 'account-a');
  await writeFile(join(root, 'outside.pdf'), '%PDF-1.4');
  await assert.rejects(verifyCoursewareOwner({ file:join(root, 'outside.pdf'), directory, owner:'account-a' }, 'account-a'), /缓存路径无效/);
  await assert.rejects(verifyCoursewareOwner({ file:join(directory, 'lesson.pdf'), directory, owner:'account-a' }, ''), /身份信息不完整/);
});
