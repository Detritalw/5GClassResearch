'use strict';
const { randomUUID } = require('node:crypto');

async function prepareInkWindow(win, ipcMain, active, timeout = 3000) {
  if (!win || win.isDestroyed()) return;
  if (win.webContents.isLoading()) throw new Error('批注窗口尚未就绪，已保留当前放映');
  const id = randomUUID();
  win.setIgnoreMouseEvents(true, { forward: true });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => done(new Error('批注草稿未能及时保存，已保留当前放映')), timeout);
      const done = error => { clearTimeout(timer); ipcMain.removeListener('ink:prepared', onReply); win.removeListener('closed', onClosed); error ? reject(error) : resolve(); };
      const onReply = (event, replyId, ok) => { if (event.sender === win.webContents && replyId === id) done(ok === true ? null : new Error('批注草稿保存失败，已保留当前放映')); };
      const onClosed = () => done(new Error('批注窗口提前关闭'));
      ipcMain.on('ink:prepared', onReply);
      win.once('closed', onClosed);
      win.webContents.send('ink:prepare', id);
    });
  } catch (error) {
    if (!win.isDestroyed() && active) win.setIgnoreMouseEvents(false);
    throw error;
  }
}
async function switchInkAsset({ candidate, currentWindow, ipcMain, active, clearMonitor, resetInk, activate }) {
  await prepareInkWindow(currentWindow, ipcMain, active);
  clearMonitor();
  resetInk();
  activate(candidate);
}
module.exports = { prepareInkWindow, switchInkAsset };
