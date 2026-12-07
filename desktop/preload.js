// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const draft = (operation, key, value) => {
  const result = ipcRenderer.sendSync('ink:draft', operation, key, value);
  if (!result || result.error) throw new Error(result?.error || '批注草稿存储失败');
  return result.value;
};
contextBridge.exposeInMainWorld('fivegDesktop', {
  saveCourseware: data => ipcRenderer.invoke('courseware:download', data),
  cancelCourseware: () => ipcRenderer.invoke('courseware:cancel'),
  openInternal: () => ipcRenderer.invoke('courseware:internal'),
  onProgress: callback => { const listen = (_event, progress) => callback(progress); ipcRenderer.on('courseware:progress', listen); return () => ipcRenderer.removeListener('courseware:progress', listen); },
  toggleFullscreen: () => ipcRenderer.invoke('classroom:fullscreen'),
  minimizeToolbar: () => ipcRenderer.invoke('classroom:collapse'),
  openToolbarDetails: open => ipcRenderer.invoke('classroom:details', open === true),
  resetClassroom: () => ipcRenderer.invoke('classroom:reset'),
  certificateTrustStatus: () => ipcRenderer.invoke('trust:status'),
  trustCertificate: () => ipcRenderer.invoke('trust:install'),
  untrustCertificate: () => ipcRenderer.invoke('trust:uninstall'),
  onInkPrepare: callback => { const listen = (_event, id) => callback(id); ipcRenderer.on('ink:prepare', listen); return () => ipcRenderer.removeListener('ink:prepare', listen); },
  inkPrepared: (id, ok) => ipcRenderer.send('ink:prepared', id, ok === true),
  getInkDraft: key => draft('get', key),
  setInkDraft: (key, value) => draft('set', key, value),
  removeInkDraft: key => draft('remove', key),
  setInkMode: active => ipcRenderer.invoke('ink:mode', active === true),
  setInkConfig: config => ipcRenderer.invoke('ink:config', config || {}),
  setInkPage: page => ipcRenderer.invoke('ink:page', page),
  requestInkState: () => ipcRenderer.invoke('ink:sync'),
  raiseToolbar: () => ipcRenderer.invoke('ink:raise'),
  choosePhoto: () => ipcRenderer.invoke('photo:choose'),
  capturePhoto: () => ipcRenderer.invoke('photo:capture'),
  slideNav: direction => ipcRenderer.invoke('slide:nav', direction),
  exitSlideshow: () => ipcRenderer.invoke('slideshow:exit'),
  inkCommand: command => ipcRenderer.invoke('ink:command', command || {}),
  lessonChanged: reason => ipcRenderer.invoke('classroom:changed', typeof reason === 'string' ? reason.slice(0, 64) : ''),
  onLessonChanged: callback => { const listen = (_event, reason) => callback(reason); ipcRenderer.on('classroom:changed', listen); return () => ipcRenderer.removeListener('classroom:changed', listen); },
  onInkState: callback => { const listen = (_event, state) => callback(state); ipcRenderer.on('ink:state', listen); return () => ipcRenderer.removeListener('ink:state', listen); },
  onInkCommand: callback => { const listen = (_event, command) => callback(command); ipcRenderer.on('ink:command', listen); return () => ipcRenderer.removeListener('ink:command', listen); },
  onInkStrokeStart: callback => { const listen = () => callback(); ipcRenderer.on('ink:stroke-start', listen); return () => ipcRenderer.removeListener('ink:stroke-start', listen); },
  onToolbarCollapsed: callback => { const listen = (_event, value) => callback(Boolean(value)); ipcRenderer.on('toolbar:collapsed', listen); return () => ipcRenderer.removeListener('toolbar:collapsed', listen); },
});
