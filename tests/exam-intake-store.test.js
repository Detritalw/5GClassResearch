'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { intakeStorePath, loadIntakeBatches, saveIntakeBatch, removePendingIntakeBatch } = require('../exam-intake-store');

test('exam intake batches are stored privately per account and scope without student or image fields', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'exam-intake-store-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = intakeStorePath({ XDG_CONFIG_HOME: root }, '/unused');
  const scope = { uid: 71, examId: 52, subjectId: 96, planId: 42, roomId: 3 };
  await saveIntakeBatch(scope, { id: 7, roomName: '南楼第一考场', totalPages: 2, status: 'processing', studentName: '不应保存', url: 'https://private.invalid/image' }, file);
  await saveIntakeBatch(scope, { id: 7, roomName: '南楼第一考场', totalPages: 2, status: 'partial', done: 1, failed: 1, errorCount: 1, errors: ['private'] }, file);
  assert.deepEqual(await loadIntakeBatches(scope, file), [{ id: 7, roomName: '南楼第一考场', totalPages: 2, status: 'partial', refreshedAt: '', done: 1, recognizing: 0, failed: 1, errorCount: 1, uncertain: false }]);
  assert.deepEqual(await loadIntakeBatches({ ...scope, uid: 72 }, file), []);
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.doesNotMatch(JSON.stringify(saved), /不应保存|private\.invalid|errors/);
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.equal((await fs.stat(path.dirname(file))).mode & 0o777, 0o700);
});

test('exam intake pending marker is replaced by server batch ID and can be removed after a definite rejection', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'exam-intake-pending-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'batches.json');
  const scope = { uid: 1, examId: 2, subjectId: 3, planId: 4, roomId: 5 };
  await saveIntakeBatch(scope, { id: 'pending', status: 'unknown' }, file);
  await saveIntakeBatch(scope, { id: 9, totalPages: 2, status: 'pending' }, file);
  assert.deepEqual((await loadIntakeBatches(scope, file)).map(batch => batch.id), [9]);
  await saveIntakeBatch(scope, { id: 'pending', status: 'unknown' }, file);
  await removePendingIntakeBatch(scope, file);
  assert.deepEqual((await loadIntakeBatches(scope, file)).map(batch => batch.id), [9]);
});
