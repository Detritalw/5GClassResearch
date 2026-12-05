// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { readFile, writeFile, rename } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const validId = v => Number.isSafeInteger(v) && v > 0;
const normalized = p => ({ autoStart: p?.autoStart === true && validId(p.classId) && validId(p.subjectId), classId: validId(p?.classId) ? p.classId : 0, subjectId: validId(p?.subjectId) ? p.subjectId : 0, office: ['system','powerpoint','wps','internal'].includes(p?.office) ? p.office : 'system' });
const normalizedDevice = p => ({ classId: validId(p?.classId) ? p.classId : 0 });
const DEVICE_ID = '__device__';

function preferences({ file, encryption }) {
  let entries = [];
  let device = { classId: 0 };
  let queue = Promise.resolve();
  const persist = () => {
    if (!encryption.isEncryptionAvailable()) throw new Error('Windows 安全存储当前不可用');
    const snapshot = encryption.encryptString(JSON.stringify([{ id: DEVICE_ID, prefs: device }, ...entries]));
    const target = file + '.' + randomUUID() + '.tmp';
    const next = queue.catch(() => {}).then(async () => { await writeFile(target, snapshot, { mode: 0o600 }); await rename(target, file); });
    queue = next; return next;
  };
  const isAccount = r => r && typeof r.id === 'string' && r.id !== DEVICE_ID && r.uid && r.sessionid;
  return {
    async load() {
      if (!encryption.isEncryptionAvailable()) return;
      try {
        const raw = JSON.parse(encryption.decryptString(await readFile(file)));
        if (Array.isArray(raw)) {
          device = normalizedDevice(raw.find(r => r && r.id === DEVICE_ID)?.prefs);
          entries = raw.filter(isAccount);
        } else if (raw && typeof raw === 'object') {
          device = normalizedDevice(raw.device);
          entries = Array.isArray(raw.accounts) ? raw.accounts.filter(isAccount) : [];
        }
      } catch (e) { if (e.code !== 'ENOENT') throw e; }
    },
    list: () => entries.map(({ id, name }) => ({ id, name })),
    lookup: id => entries.find(e => e.id === id),
    device: () => ({ ...device }),
    async setDevice(value) { device = normalizedDevice(value); await persist(); return { ...device }; },
    get: id => normalized(entries.find(e => e.id === id)?.prefs),
    async remember(a) {
      const other = entries.find(e => e.id === a.key);
      // 本机班级跟教室走：账号没有自己的班级时用设备级默认值预填。
      const prefs = normalized(other?.prefs);
      if (!prefs.classId && device.classId) prefs.classId = device.classId;
      entries = [{ id:a.key, name:a.store.user, uid:String(a.client.uid), sessionid:a.client.sessionid, uuid:a.client.uuid, prefs }, ...entries.filter(r => r.id !== a.key)];
      await persist();
    },
    async forget(id) { entries = entries.filter(e => e.id !== id); await persist(); },
    async set(id, value) { const a = entries.find(e => e.id === id); if (!a) throw new Error('请先保存当前账号'); a.prefs = normalized(value); await persist(); return a.prefs; },
  };
}
module.exports = { preferences };