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
  return { uid: data.uid, sessionid: data.sessionid, uuid: typeof data.uuid === 'string' && data.uuid ? data.uuid : randomUUID() };
}

async function saveSession({ uid, sessionid, uuid }, file = sessionPath()) {
  if (!uid || !sessionid) throw new Error('无法保存不完整的登录会话');
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.chmod(dir, 0o700);
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, `${JSON.stringify({ uid: String(uid), sessionid: String(sessionid), uuid: uuid || randomUUID() }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await fs.rename(tmp, file);
    await fs.chmod(file, 0o600);
  } finally { await fs.rm(tmp, { force: true }); }
}

async function clearSession(file = sessionPath()) {
  await fs.rm(file, { force: true });
}

module.exports = { sessionPath, loadSession, saveSession, clearSession };
