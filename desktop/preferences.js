// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { readFile, writeFile, rename } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const validId = v => Number.isSafeInteger(v) && v > 0;
const normalized = p => ({ autoStart: p?.autoStart === true && validId(p.classId) && validId(p.subjectId), classId: validId(p?.classId) ? p.classId : 0, subjectId: validId(p?.subjectId) ? p.subjectId : 0, office: ['system','powerpoint','wps','internal'].includes(p?.office) ? p.office : 'system' });
function preferences({ file, encryption }) {
  let entries = [];
  let queue = Promise.resolve();
  const persist = () => {
    if (!encryption.isEncryptionAvailable()) throw new Error('Windows 安全存储当前不可用');
    const snapshot = encryption.encryptString(JSON.stringify(entries)), target = file + '.' + randomUUID() + '.tmp';
    const next = queue.catch(() => {}).then(async () => { await writeFile(target, snapshot, { mode: 0o600 }); await rename(target, file); });
    queue = next; return next;
  };
  return {
    async load() {
      if (!encryption.isEncryptionAvailable()) return;
      try { const raw = JSON.parse(encryption.decryptString(await readFile(file))); if (Array.isArray(raw)) entries = raw.filter(r => r && typeof r.id === 'string' && r.uid && r.sessionid); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    },
    list: () => entries.map(({ id, name }) => ({ id, name })),
    lookup: id => entries.find(e => e.id === id),
    get: id => normalized(entries.find(e => e.id === id)?.prefs),
    async remember(a) {
      const other = entries.find(e => e.id === a.key);
      entries = [{ id:a.key, name:a.store.user, uid:String(a.client.uid), sessionid:a.client.sessionid, uuid:a.client.uuid, prefs: normalized(other?.prefs) }, ...entries.filter(r => r.id !== a.key)];
      await persist();
    },
    async forget(id) { entries = entries.filter(r => r.id !== id); await persist(); },
    async set(id, value) { const a = entries.find(e => e.id === id); if (!a) throw new Error('请先保存当前账号'); a.prefs = normalized(value); await persist(); return a.prefs; },
  };
}
module.exports = { preferences };
