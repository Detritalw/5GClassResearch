'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');

function intakeStorePath(env = process.env, home = os.homedir()) {
  const base = env.XDG_CONFIG_HOME || path.join(home, '.config');
  return path.join(base, '5g-class-tui', 'exam-intake-batches.json');
}

function safeScope(scope) {
  return [scope.uid, scope.examId, scope.subjectId, scope.planId, scope.roomId].map(value => {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number <= 0) throw new Error('考试扫描批次范围 ID 无效');
    return number;
  });
}

async function readStore(file) {
  try {
    const value = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!Array.isArray(value?.batches)) return { batches: [] };
    return { batches: value.batches.filter(row => row && typeof row === 'object') };
  } catch (error) {
    if (error.code === 'ENOENT') return { batches: [] };
    throw new Error('考试批次记录无法读取，请勿重复提交；先备份并核查本地记录');
  }
}

async function writeStore(file, value) {
  const directory = path.dirname(file);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await fs.chmod(directory, 0o700);
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, file);
    await fs.chmod(file, 0o600);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

async function loadIntakeBatches(scope, file = intakeStorePath()) {
  const ids = safeScope(scope);
  const key = ids.join(':');
  const store = await readStore(file);
  return store.batches.filter(batch => batch.scopeKey === key).map(({ scopeKey, ...batch }) => batch);
}

async function removePendingIntakeBatch(scope, file = intakeStorePath()) {
  const ids = safeScope(scope);
  const scopeKey = ids.join(':');
  const store = await readStore(file);
  store.batches = store.batches.filter(batch => !(batch.scopeKey === scopeKey && batch.id === 'pending'));
  await writeStore(file, store);
}

async function saveIntakeBatch(scope, batch, file = intakeStorePath()) {
  const ids = safeScope(scope);
  const scopeKey = ids.join(':');
  if (batch.id !== 'pending' && (!Number.isSafeInteger(Number(batch.id)) || Number(batch.id) <= 0) || !['pending', 'processing', 'done', 'partial', 'failed', 'unknown'].includes(batch.status)) throw new Error('考试扫描批次记录无效');
  const store = await readStore(file);
  const safeBatch = {
    scopeKey, id: batch.id === 'pending' ? 'pending' : Number(batch.id), roomName: String(batch.roomName || '').slice(0, 100), totalPages: Number(batch.totalPages) || 0,
    status: batch.status, refreshedAt: String(batch.refreshedAt || ''), done: Number(batch.done) || 0,
    recognizing: Number(batch.recognizing) || 0, failed: Number(batch.failed) || 0,
    errorCount: Number(batch.errorCount) || 0, uncertain: batch.status === 'unknown',
  };
  const index = store.batches.findIndex(item => item.scopeKey === scopeKey && (item.id === safeBatch.id || item.id === 'pending' && safeBatch.id !== 'pending'));
  if (index >= 0) store.batches[index] = safeBatch;
  else store.batches.push(safeBatch);
  await writeStore(file, store);
  const { scopeKey: ignored, ...result } = safeBatch;
  return result;
}

module.exports = { intakeStorePath, loadIntakeBatches, saveIntakeBatch, removePendingIntakeBatch };
