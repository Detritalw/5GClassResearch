// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function inkDraftStorage({ directory, encryption }) {
  const filename = key => path.join(directory, createHash('sha256').update(key).digest('hex') + '.bin');
  const ready = () => {
    if (!encryption.isEncryptionAvailable()) throw new Error('本机批注安全存储不可用');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  };
  return {
    getItem(key) {
      ready();
      try { return encryption.decryptString(fs.readFileSync(filename(key))); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    },
    setItem(key, value) {
      ready();
      if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > 20 * 1024 * 1024) throw new Error('批注草稿过大');
      const bytes = encryption.encryptString(value), dest = filename(key), temp = dest + '.' + randomUUID() + '.tmp';
      let fd;
      try {
        fd = fs.openSync(temp, 'wx', 0o600);
        fs.writeFileSync(fd, bytes);
        fs.fsyncSync(fd);
        fs.closeSync(fd); fd = undefined;
        fs.renameSync(temp, dest);
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
        try { fs.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    },
    removeItem(key) {
      ready();
      try { fs.unlinkSync(filename(key)); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    },
  };
}
function validInkDraftKey(key, asset) {
  if (!asset || typeof key !== 'string' || key.length > 4096) return false;
  if (!asset.account || !Number.isSafeInteger(asset.key) || asset.key < 0 || !asset.lessonId || !asset.handout || !asset.materialId) return false;
  const scope = [asset.account, asset.lessonId, asset.handout, asset.materialId].join('/');
  const prefix = 'fiveg-ink-v1:' + encodeURIComponent(scope) + ':' + asset.key;
  return key === prefix || key === prefix + ':uncertain';
}
function registerInkDraftIPC(ipcMain, { getWindows, getOrigin, getAsset, getStorage }) {
  ipcMain.on('ink:draft', (event, operation, key, value) => {
    try {
      if (!getWindows().includes(event.sender) || !event.senderFrame || event.senderFrame !== event.sender.mainFrame || new URL(event.senderFrame.url).origin !== getOrigin() || !validInkDraftKey(key, getAsset())) throw new Error('当前窗口不能访问此批注草稿');
      const storage = getStorage();
      if (operation === 'get') event.returnValue = { value: storage.getItem(key) };
      else if (operation === 'set') { storage.setItem(key, value); event.returnValue = { value: null }; }
      else if (operation === 'remove') { storage.removeItem(key); event.returnValue = { value: null }; }
      else throw new Error('未知批注草稿操作');
    } catch (error) { event.returnValue = { error: error instanceof Error ? error.message : '批注草稿存储失败' }; }
  });
}
module.exports = { inkDraftStorage, validInkDraftKey, registerInkDraftIPC };
