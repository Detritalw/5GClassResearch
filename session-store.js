// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');

function sessionPath(env = process.env, home = os.homedir()) {
  const base = env.XDG_CONFIG_HOME || path.join(home, '.config');
  return path.join(base, '5g-class-tui', 'session.json');
}

// 多账号文件与 session.json 同目录；session.json 继续保存当前账号，供旧版本与单会话调试使用。
function accountsPath(file = sessionPath()) {
  return path.join(path.dirname(file), 'accounts.json');
}

async function writePrivateJson(file, value) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.chmod(dir, 0o700);
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await fs.rename(tmp, file);
    await fs.chmod(file, 0o600);
  } finally { await fs.rm(tmp, { force: true }); }
}

function normalizeAccount(entry) {
  if (!entry || typeof entry.uid !== 'string' || !entry.uid) return null;
  if (typeof entry.sessionid !== 'string' || !entry.sessionid) return null;
  return {
    uid: entry.uid,
    sessionid: entry.sessionid,
    uuid: typeof entry.uuid === 'string' && entry.uuid ? entry.uuid : randomUUID(),
    name: typeof entry.name === 'string' ? entry.name : '',
    schoolName: typeof entry.schoolName === 'string' ? entry.schoolName : '',
    updatedAt: Number(entry.updatedAt) || 0,
    username: typeof entry.username === 'string' ? entry.username : '',
    password: typeof entry.password === 'string' ? entry.password : '',
  };
}

async function readAccounts(file) {
  let raw;
  try { raw = await fs.readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return { active: '', accounts: [] }; throw error; }
  let data;
  try { data = JSON.parse(raw); } catch { return { active: '', accounts: [] }; }
  const list = Array.isArray(data?.accounts) ? data.accounts : [];
  const accounts = list.map(normalizeAccount).filter(Boolean);
  const active = typeof data?.active === 'string' && accounts.some(account => account.uid === data.active)
    ? data.active
    : (accounts[0]?.uid || '');
  return { active, accounts };
}

// 读取账号列表；首次升级时把旧的 session.json 迁移成一个账号，写入磁盘则留到下次保存。
async function loadAccounts(file = sessionPath()) {
  const state = await readAccounts(accountsPath(file));
  if (state.accounts.length) return state;
  const session = await loadSession(file);
  if (!session) return state;
  return {
    active: session.uid,
    accounts: [{ ...session, name: '', schoolName: '', updatedAt: 0 }],
  };
}

async function saveAccount(account, file = sessionPath()) {
  const normalized = normalizeAccount({
    ...account,
    uid: account?.uid === undefined ? '' : String(account.uid),
    sessionid: account?.sessionid === undefined ? '' : String(account.sessionid),
    updatedAt: Date.now(),
  });
  if (!normalized) throw new Error('无法保存不完整的登录账号');
  const state = await readAccounts(accountsPath(file));
  // 重新登录时可能拿不到姓名或学校，保留旧记录里的展示字段。
  const previous = state.accounts.find(item => item.uid === normalized.uid);
  if (previous) {
    if (!normalized.name) normalized.name = previous.name;
    if (!normalized.schoolName) normalized.schoolName = previous.schoolName;
  }
  state.accounts = [normalized, ...state.accounts.filter(item => item.uid !== normalized.uid)];
  state.active = normalized.uid;
  await writePrivateJson(accountsPath(file), { version: 1, ...state });
  await saveSession(normalized, file);
  return normalized;
}

async function activateAccount(uid, file = sessionPath()) {
  const state = await readAccounts(accountsPath(file));
  const account = state.accounts.find(item => item.uid === String(uid));
  if (!account) throw new Error('本机未保存该账号');
  state.active = account.uid;
  await writePrivateJson(accountsPath(file), { version: 1, ...state });
  await saveSession(account, file);
  return account;
}

async function removeAccount(uid, file = sessionPath()) {
  const state = await readAccounts(accountsPath(file));
  const before = state.accounts.length;
  state.accounts = state.accounts.filter(item => item.uid !== String(uid));
  if (state.accounts.length === before) return false;
  if (state.active === String(uid)) state.active = state.accounts[0]?.uid || '';
  await writePrivateJson(accountsPath(file), { version: 1, ...state });
  const active = state.accounts.find(item => item.uid === state.active);
  if (active) await saveSession(active, file); else await clearSession(file);
  return true;
}

async function loadSession(file = sessionPath()) {
  let raw;
  try { raw = await fs.readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  let data;
  try { data = JSON.parse(raw); } catch { await clearSession(file); return null; }
  if (typeof data.uid !== 'string' || !data.uid || typeof data.sessionid !== 'string' || !data.sessionid) {
    await clearSession(file);
    return null;
  }
  return {
    uid: data.uid,
    sessionid: data.sessionid,
    uuid: typeof data.uuid === 'string' && data.uuid ? data.uuid : randomUUID(),
    ...(typeof data.username === 'string' && data.username ? { username: data.username } : {}),
    ...(typeof data.password === 'string' && data.password ? { password: data.password } : {}),
  };
}

async function saveSession({ uid, sessionid, uuid, username = '', password = '' }, file = sessionPath()) {
  if (!uid || !sessionid) throw new Error('无法保存不完整的登录会话');
  await writePrivateJson(file, {
    uid: String(uid), sessionid: String(sessionid), uuid: uuid || randomUUID(),
    ...(username ? { username: String(username) } : {}),
    ...(password ? { password: String(password) } : {}),
  });
}

async function clearSession(file = sessionPath()) {
  await fs.rm(file, { force: true });
}

module.exports = {
  sessionPath, accountsPath, loadSession, saveSession, clearSession,
  loadAccounts, saveAccount, activateAccount, removeAccount,
};
