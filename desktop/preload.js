// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { contextBridge, ipcRenderer } = require('electron');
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
});
