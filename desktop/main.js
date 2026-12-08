// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { app, BrowserWindow, dialog, ipcMain, safeStorage, screen, shell, session } = require('electron');
const { randomUUID } = require('node:crypto');
const { basename, join } = require('node:path');
const { mkdir, rm, readFile } = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createWebServer } = require('../web/server');
const { preferences } = require('./preferences');
const { saveCourseware, verifyCoursewareOwner } = require('./courseware');
const { openNative, monitorOffice, internalPdf } = require('./office');
const { toolbarBounds, inkBounds } = require('./toolbar-layout');
const { createInkPageTracker } = require('./ink-page');
const { inkDraftStorage, registerInkDraftIPC } = require('./ink-draft-storage');
const { switchInkAsset } = require('./ink-transition');
const { createInkLifecycle, resetClassroomWithFlush } = require('./ink-lifecycle');
const { createInkFallback } = require('./ink-fallback');
const { createNativeInk } = require('./ink-native');
const { buildOfficePenPlan, applyOfficePen } = require('./ink-office');
const { nativeInkAssets, nativeInkAvailability } = require('./native-assets');
const { validatePhoto } = require('./photo');
const trust = require('./trust');
const dir = __dirname;
const token = randomUUID();
let server, origin, root, overlay, activeJob, latest, monitorStop, collapsed = false, detailsOpen = false, slide = null, cache, profile, draftStorage;
let ink = null, inkOn = false, inkSettings = { color: '#e23b3b', width: 5, erasing: false };
const inkAssets = nativeInkAssets(dir);
const inkFallback = createInkFallback({ platform: process.platform, availability: { native: nativeInkAvailability(dir), office: process.platform === 'win32' } });
let nativeInk = null, nativeRect = null, inkLoadTimer = null;
let officePen = { active: false, target: 'powerpoint' };
const inkPage = createInkPageTracker();
let navLeft = null, navRight = null;
const webPrefs = partition => ({ partition, preload: join(dir,'preload.js'), nodeIntegration: false, contextIsolation: true, sandbox: true });
const emit = state => { if (root && !root.isDestroyed()) root.webContents.send('courseware:progress', state); };
const trusted = event => [root?.webContents,overlay?.webContents].includes(event.sender) && new URL(event.senderFrame.url).origin === origin;
const requireTrusted = event => { if (!trusted(event)) throw new Error('当前窗口不能执行本机操作'); };
const execFileAsync = promisify(execFile);
const trustScript = () => join(dir, 'trust-cert.ps1').replace('app.asar', 'app.asar.unpacked');
const captureScript = () => join(dir, 'capture-screen.ps1').replace('app.asar', 'app.asar.unpacked');
const navScript = () => join(dir, 'slide-nav.ps1').replace('app.asar', 'app.asar.unpacked');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function captureSlide() {
  if (!slide?.active) throw new Error('请先开始放映');
  const x = Math.round(Number(slide.x)), y = Math.round(Number(slide.y));
  const width = Math.round(Number(slide.width)), height = Math.round(Number(slide.height));
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) throw new Error('无法确定放映区域');
  const output = join(app.getPath('temp'), `fiveg-shot-${randomUUID()}.png`);
  try {
    await execFileAsync('powershell.exe', ['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File', captureScript(), '-X', String(x), '-Y', String(y), '-Width', String(width), '-Height', String(height), '-Output', output], { windowsHide: true, timeout: 20000 });
    return validatePhoto(await readFile(output));
  } finally {
    await rm(output, { force: true }).catch(() => {});
  }
}
const trustTemp = () => join(app.getPath('temp'), `fiveg-trust-${randomUUID()}.json`);
async function readTrustResult(path) {
  try { return trust.parseResult(await readFile(path, 'utf8')); } catch { return null; }
}
async function certificateStatus() {
  if (!app.isPackaged) return { status: 'ok', signed: false, trusted: false, message: '开发模式不提供证书信任配置' };
  const resultPath = trustTemp();
  try {
    const child = trust.childCommand(trustScript(), { action: 'status', exe: process.execPath, resultPath });
    await execFileAsync('powershell.exe', ['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand', trust.encodedOf(child)], { windowsHide: true, timeout: 30000 });
    return await readTrustResult(resultPath) || { status: 'error', message: '未读取到证书状态' };
  } finally { await rm(resultPath, { force: true }).catch(() => {}); }
}
async function certificateAction(action) {
  if (!app.isPackaged) throw new Error('开发模式不提供证书信任配置');
  const resultPath = trustTemp();
  try {
    const child = trust.childCommand(trustScript(), { action, exe: process.execPath, resultPath });
    try {
      await execFileAsync('powershell.exe', ['-NoLogo','-NoProfile','-NonInteractive','-Command', trust.elevatedCommand(child)], { windowsHide: true, timeout: 300000 });
    } catch (error) {
      if (/canceled|cancelled|取消|0x800704c7/i.test(String(error && error.message))) return { status: 'cancelled' };
      throw error;
    }
    return await readTrustResult(resultPath) || { status: 'error', message: '提权操作未返回结果' };
  } finally { await rm(resultPath, { force: true }).catch(() => {}); }
}

function restrict(win) {
  win.webContents.on('will-navigate',(event,url) => { if (new URL(url).origin !== origin) { event.preventDefault(); external(url); } });
  win.webContents.setWindowOpenHandler(({url}) => { external(url); return {action:'deny'}; });
}
function external(raw) {
  try { const url = new URL(raw); if (['https:','http:'].includes(url.protocol) && url.origin !== origin && !url.username && !url.password) void shell.openExternal(url.href).catch(() => {}); } catch {}
}
const inkLayerState = () => {
  const layer = inkFallback.snapshot();
  return {
    inkLayer: layer.layer,
    inkLayerLabel: layer.label,
    inkLayerReason: layer.reason,
    inkLayerMessage: layer.message,
    inkLayerNotice: layer.notice,
    inkManualLayer: layer.manual,
    inkLayerAvailable: layer.availability,
  };
};
const inkState = () => ({ ...inkPage.state(), active: inkOn, key: latest?.key ?? null, handout: latest?.handout ?? null, materialId: latest?.materialId ?? null, lessonId: latest?.lessonId ?? null, ...inkSettings, ...inkLayerState() });
const raiseToolbarAndNav = () => {
  for (const win of [navLeft, navRight]) {
    if (win && !win.isDestroyed() && win.isVisible()) win.moveTop();
  }
  if (overlay && !overlay.isDestroyed() && overlay.isVisible()) overlay.moveTop();
};
function sendInkState() {
  const state = inkState();
  if (overlay && !overlay.isDestroyed()) overlay.webContents.send('ink:state', state);
  if (!ink || ink.isDestroyed()) return;
  ink.webContents.send('ink:state', state);
  if (inkOn && state.inkLayer === 'electron') ink.setIgnoreMouseEvents(false);
  else ink.setIgnoreMouseEvents(true, { forward: true });
}
function stopNativeInk() {
  if (nativeInk) {
    const target = nativeInk;
    nativeInk = null;
    try { target.close(); } catch {}
  }
  nativeRect = null;
}
const sameRect = (a, b) => Boolean(a && b) && ['x', 'y', 'width', 'height'].every(key => Math.abs(Number(a[key]) - Number(b[key])) < 1);
async function setOfficePointer(action) {
  if (process.platform !== 'win32') return { status: 'manual', notice: '' };
  const plan = buildOfficePenPlan({ app: slide?.app || officePen.target, action });
  officePen.target = plan.target;
  return applyOfficePen({ plan, scriptPath: inkAssets.officeScript, exec: execFileAsync });
}
async function leaveOfficePen() {
  if (!officePen.active) return;
  officePen.active = false;
  await setOfficePointer('arrow').catch(() => undefined);
}
async function enterOfficePen() {
  if (officePen.active || !inkOn) return;
  officePen.active = true;
  const result = await setOfficePointer('pen');
  if (!inkOn || inkFallback.snapshot().layer !== 'office') return;
  if (result && result.status === 'ok') {
    inkFallback.officeReady();
    sendInkState();
    return;
  }
  officePen.active = false;
  inkFallback.officeFailed(result?.notice);
  applyInkLayer();
}
function startNativeInk() {
  if (!inkOn || !slide?.active) return;
  const bounds = inkWindowBounds(slide);
  if (!bounds) { inkFallback.nativeFailed('bounds'); applyInkLayer(); return; }
  if (nativeInk && sameRect(nativeRect, bounds)) {
    nativeInk.setActive(true);
    nativeInk.setConfig(inkSettings);
    nativeInk.setPage(inkPage.state().page);
    return;
  }
  stopNativeInk();
  if (!nativeInkAvailability(dir)) { inkFallback.nativeFailed('native-unavailable'); applyInkLayer(); return; }
  if (ink && !ink.isDestroyed()) {
    ink.setIgnoreMouseEvents(true, { forward: true });
    ink.hide();
  }
  let instance;
  instance = createNativeInk({
    helper: inkAssets.helper,
    bounds,
    page: inkPage.state().page,
    onReady: () => {
      if (instance !== nativeInk) return;
      inkFallback.nativeReady();
      sendInkState();
      if (ink && !ink.isDestroyed()) ink.webContents.send('ink:native-ready');
    },
    onStroke: stroke => {
      if (instance !== nativeInk) return;
      if (ink && !ink.isDestroyed()) ink.webContents.send('ink:native-stroke', stroke);
    },
    onErase: erase => {
      if (instance !== nativeInk) return;
      if (ink && !ink.isDestroyed()) ink.webContents.send('ink:native-erase', erase);
    },
    onFailure: failure => {
      if (instance !== nativeInk) return;
      stopNativeInk();
      inkFallback.nativeFailed(failure?.reason || 'native-exit');
      applyInkLayer();
    },
    onLog: message => console.error('native-ink:', message),
  });
  nativeInk = instance;
  nativeRect = bounds;
  instance.setActive(true);
  instance.setConfig(inkSettings);
  instance.start();
  instance.setPage(inkPage.state().page);
}
function showElectronInk() {
  if (!inkOn || !slide?.active) return;
  const target = ensureInk();
  const bounds = inkWindowBounds(slide);
  if (!bounds) { failElectron('bounds'); return; }
  target.setBounds(bounds);
  target.setBackgroundColor('#00000000');
  target.setAlwaysOnTop(true, 'screen-saver');
  if (!target.webContents.isLoading()) {
    target.showInactive();
    if (!target.isVisible()) { failElectron('hidden'); return; }
  }
  target.setIgnoreMouseEvents(false);
  raiseToolbarAndNav();
}
function applyInkLayer() {
  const layer = inkFallback.snapshot();
  if (!layer.active) {
    stopNativeInk();
    void leaveOfficePen();
    if (ink && !ink.isDestroyed()) {
      ink.hide();
      ink.setIgnoreMouseEvents(true, { forward: true });
    }
    sendInkState();
    return;
  }
  if (layer.layer === 'electron') {
    stopNativeInk();
    void leaveOfficePen();
    showElectronInk();
  } else if (layer.layer === 'native') {
    void leaveOfficePen();
    startNativeInk();
  } else if (layer.layer === 'office') {
    stopNativeInk();
    if (ink && !ink.isDestroyed()) ink.hide();
    void enterOfficePen();
  } else {
    stopNativeInk();
    if (ink && !ink.isDestroyed()) ink.hide();
    void leaveOfficePen();
  }
  sendInkState();
}
function failElectron(reason) {
  if (!inkFallback.snapshot().active || inkFallback.snapshot().layer !== 'electron') return;
  inkFallback.electronFailed(reason);
  applyInkLayer();
}
function ensureInk() {
  if (ink && !ink.isDestroyed()) return ink;
  ink = new BrowserWindow({
    width:900, height:600, show:false, frame:false, transparent:true, backgroundColor:'#00000000',
    alwaysOnTop:true, skipTaskbar:true, hasShadow:false, resizable:false, movable:false, fullscreenable:false, focusable:false,
    webPreferences:{ ...webPrefs(profile), backgroundThrottling:false },
  });
  restrict(ink);
  ink.setMenu(null);
  ink.setAlwaysOnTop(true, 'screen-saver');
  ink.setIgnoreMouseEvents(true, { forward: true });
  ink.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) failElectron('load');
  });
  ink.webContents.on('render-process-gone', () => failElectron('crash'));
  ink.on('unresponsive', () => failElectron('unresponsive'));
  ink.webContents.once('did-finish-load', () => {
    if (inkLoadTimer) { clearTimeout(inkLoadTimer); inkLoadTimer = null; }
    inkFallback.electronReady();
    sendInkState();
    if (slide) {
      const bounds = inkWindowBounds(slide);
      if (bounds) ink.setBounds(bounds);
      ink.setAlwaysOnTop(true, 'screen-saver');
      if (inkOn && inkFallback.snapshot().layer === 'electron') {
        if (!bounds) failElectron('bounds');
        else {
          ink.showInactive();
          ink.setIgnoreMouseEvents(false);
          if (!ink.isVisible()) failElectron('hidden');
        }
      } else {
        ink.setIgnoreMouseEvents(true, { forward: true });
      }
      raiseToolbarAndNav();
    }
  });
  ink.on('closed', () => {
    ink = null;
    if (inkLoadTimer) { clearTimeout(inkLoadTimer); inkLoadTimer = null; }
  });
  void ink.loadURL(origin + '/?desktop=ink').catch(() => failElectron('load'));
  const target = ink;
  if (inkLoadTimer) clearTimeout(inkLoadTimer);
  inkLoadTimer = setTimeout(() => {
    if (target === ink && target.webContents.isLoading()) failElectron('load-timeout');
  }, 6000);
  return ink;
}
// Windows DWM 会把与显示器等大的透明置顶窗口当作独占全屏，透明合成失效后整屏变白（打开画笔即白屏）。
// 批注层底部留 1 像素，窗口就不再与放映屏等大。
function inkWindowBounds(windowInfo) {
  const bounds = inkBounds(windowInfo, screen);
  if (!bounds) return null;
  return { ...bounds, height: Math.max(1, bounds.height - 1) };
}
function deactivateInk() {
  inkOn = false;
  inkFallback.setActive(false);
  stopNativeInk();
  void leaveOfficePen();
  if (ink && !ink.isDestroyed()) {
    ink.hide();
    ink.setIgnoreMouseEvents(true, { forward: true });
  }
  sendInkState();
}
function showInk(windowInfo) {
  if (!windowInfo || !windowInfo.active) {
    deactivateInk();
    return;
  }
  inkPage.observe(windowInfo.page);
  if (!inkOn) {
    if (ink && !ink.isDestroyed() && inkFallback.snapshot().active) deactivateInk();
    else sendInkState();
    return;
  }
  const layer = inkFallback.snapshot();
  if (layer.layer === 'native') {
    if (nativeInk) {
      nativeInk.setActive(true);
      nativeInk.setPage(inkPage.state().page);
    } else startNativeInk();
    sendInkState();
    return;
  }
  if (layer.layer === 'office' || layer.layer === 'none') {
    if (ink && !ink.isDestroyed()) ink.hide();
    sendInkState();
    return;
  }
  const bounds = inkWindowBounds(windowInfo);
  if (!bounds) { failElectron('bounds'); return; }
  const target = ensureInk();
  target.setBounds(bounds);
  target.setBackgroundColor('#00000000');
  target.setAlwaysOnTop(true, 'screen-saver');
  if (!target.webContents.isLoading()) {
    target.showInactive();
    if (!target.isVisible()) { failElectron('hidden'); return; }
  }
  if (inkOn) target.setIgnoreMouseEvents(false);
  else target.setIgnoreMouseEvents(true, { forward: true });
  sendInkState();
}
function resetInk() {
  inkOn = false;
  inkFallback.setActive(false);
  stopNativeInk();
  void leaveOfficePen();
  inkPage.reset();
  if (ink && !ink.isDestroyed()) ink.destroy();
  ink = null;
  if (inkLoadTimer) { clearTimeout(inkLoadTimer); inkLoadTimer = null; }
}
function navBounds(windowInfo) {
  const bounds = inkBounds(windowInfo, screen);
  if (!bounds) return null;
  const width = 86, height = 168;
  const y = Math.max(bounds.y + 8, Math.min(bounds.y + bounds.height - height - 8, bounds.y + Math.floor((bounds.height - height) * 0.68)));
  return {
    left: { x: bounds.x + 12, y, width, height },
    right: { x: bounds.x + bounds.width - width - 12, y, width, height },
  };
}
function ensureNav(side) {
  let win = side === 'left' ? navLeft : navRight;
  if (win && !win.isDestroyed()) return win;
  win = new BrowserWindow({
    width: 86, height: 168, show: false, frame: false, transparent: true, backgroundColor: '#00000000',
    alwaysOnTop: true, skipTaskbar: true, hasShadow: false, resizable: false, movable: false, fullscreenable: false, focusable: false,
    webPreferences: webPrefs(profile),
  });
  restrict(win);
  win.setMenu(null);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.webContents.on('before-input-event', (e, input) => { if (input.key === 'Escape') e.preventDefault(); });
  win.on('closed', () => { if (side === 'left') navLeft = null; else navRight = null; });
  void win.loadURL(origin + '/?desktop=nav&side=' + side).catch(() => {});
  if (side === 'left') navLeft = win; else navRight = win;
  return win;
}
function hideNav() {
  for (const win of [navLeft, navRight]) if (win && !win.isDestroyed()) win.hide();
}
function showNav(windowInfo) {
  if (!windowInfo?.active) { hideNav(); return; }
  const bounds = navBounds(windowInfo);
  if (!bounds) return;
  const left = ensureNav('left'), right = ensureNav('right');
  left.setBounds(bounds.left);
  right.setBounds(bounds.right);
  for (const win of [left, right]) {
    win.setAlwaysOnTop(true, 'screen-saver');
    win.showInactive();
    win.moveTop();
  }
}
function resetNav() {
  for (const win of [navLeft, navRight]) if (win && !win.isDestroyed()) win.destroy();
  navLeft = null;
  navRight = null;
}
function toolbar(windowInfo) {
  slide = windowInfo.active ? windowInfo : null;
  if (!slide) {
    if (overlay && !overlay.isDestroyed()) overlay.hide();
    if (inkOn || inkFallback.snapshot().active) deactivateInk();
    hideNav();
    return;
  }
  if (!overlay || overlay.isDestroyed()) {
    overlay = new BrowserWindow({ width:900, height:150, show:false, frame:false, transparent:true, backgroundColor:'#00000000', alwaysOnTop:true, skipTaskbar:true, hasShadow:false, resizable:false, movable:false, fullscreenable:false, focusable:false, webPreferences:webPrefs(profile) });
    restrict(overlay);
    overlay.setMenu(null);
    overlay.webContents.on('before-input-event',(e,input) => { if (input.key === 'Escape') { e.preventDefault(); collapsed = true; detailsOpen = false; toolbar(slide || {active:false}); overlay?.webContents.send('toolbar:collapsed', true); } });
    void overlay.loadURL(origin + '/?desktop=toolbar').catch(() => {});
    overlay.webContents.once('did-finish-load', () => emit({ stage:'toolbar-ready' }));
  }
  overlay.setBounds(toolbarBounds(slide, screen, { collapsed, detailsOpen }));
  if (collapsed && (inkOn || inkFallback.snapshot().active)) deactivateInk();
  overlay.setAlwaysOnTop(true,'screen-saver'); overlay.showInactive();
  showInk(slide);
  showNav(slide);
  overlay.moveTop();
  if (collapsed) overlay.blur();
}
function clearMonitor() { monitorStop?.(); monitorStop = null; toolbar({active:false}); }
const inkLifecycle = createInkLifecycle({
  ipcMain,
  getInk: () => ink,
  isActive: () => inkOn,
  onFailure: error => dialog.showErrorBox('批注尚未保存', `${error.message}\n已取消退出，请稍后重试。`),
});
async function resetClassroom() {
  await resetClassroomWithFlush({
    abort: () => activeJob?.abort(),
    flushInk: inkLifecycle.flushInk,
    clearMonitor,
    resetInk,
    resetNav,
    resetState: () => { latest = null; slide = null; collapsed = false; detailsOpen = false; },
    clearCache: cache ? async () => {
      await rm(cache, { recursive:true, force:true }).catch(() => {});
      await mkdir(cache, { recursive:true }).catch(() => {});
    } : null,
  });
}
async function openAsset(asset, pref) {
  clearMonitor();
  resetInk();
  resetNav();
  collapsed = false; detailsOpen = false;
  if (await openNative(shell, asset, pref)) {
    if (process.platform === 'win32') {
      const handle = root.getNativeWindowHandle();
      const hwnd = handle.length >= 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE());
      const script = join(dir,'watch-slideshow.ps1').replace('app.asar','app.asar.unpacked');
      monitorStop = monitorOffice(script, asset, state => {
        toolbar(state);
        emit({stage:'office', name:asset.name, message:state.active ? '检测到 Office 放映。课堂工具栏已显示在放映屏幕底部。' : '等待 Office 开始放映。'});
      }, () => emit({stage:'office', name:asset.name, message:'无法监测放映窗口，你仍可切换应用内放映。'}), hwnd);
    }
    emit({stage:'office',name:asset.name,message:'课件已交给本地应用。请在 Office 中开始放映。',open:true});
    return { name:asset.name };
  }
  return openInternal();
}
async function openInternal() {
  if (!latest) throw new Error('请先下载课件');
  clearMonitor();
  const bytes = await internalPdf(latest);
  emit({stage:'internal',name:latest.name,message:'可在应用内全屏放映。',open:true});
  return { name:latest.name, bytes, key:latest.key, handout:latest.handout, materialId:latest.materialId, lessonId:latest.lessonId };
}
async function requestSession() {
  const response = await root.webContents.session.fetch(origin + '/api/session', { credentials:'include', headers:{ 'X-Fiveg-Desktop': token } });
  if (!response.ok) throw new Error('请先登录');
  const data = await response.json();
  if (!data.account || !data.lesson) throw new Error('请先打开课堂');
  return data;
}
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance',() => { if (root?.isMinimized()) root.restore(); root?.focus(); });
app.on('window-all-closed',() => app.quit());
let quitCleanupDone = false;
function cleanupBeforeQuit() {
  if (quitCleanupDone) return;
  quitCleanupDone = true;
  activeJob?.abort();
  clearMonitor();
  resetInk();
  resetNav();
  server?.close();
}
app.on('before-quit', event => {
  if (!inkLifecycle.guard(event, () => app.quit())) return;
  cleanupBeforeQuit();
});
app.whenReady().then(async () => {
  await mkdir(app.getPath('userData'),{recursive:true});
  cache = join(app.getPath('userData'),'courseware');
  await rm(cache, { recursive:true, force:true }).catch(() => {});
  await mkdir(cache, { recursive:true });
  const accounts = preferences({ file:join(app.getPath('userData'),'teacher-vault.bin'), encryption:safeStorage });
  draftStorage = inkDraftStorage({ directory:join(app.getPath('userData'),'ink-drafts'), encryption:safeStorage });
  try { await accounts.load(); } catch { dialog.showErrorBox('无法读取已保存账号','可通过扫码登录恢复账号列表。'); }
  if (!safeStorage.isEncryptionAvailable()) dialog.showErrorBox('安全存储不可用','此系统无法安全保存账号。请在当前会话中登录并检查 Windows DPAPI。');
  server = createWebServer({ origin:null, desktop:{ token, accounts } });
  await new Promise((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
  origin = 'http://127.0.0.1:' + server.address().port;
  profile = 'fiveg-classroom';
  const local = session.fromPartition(profile);
  local.webRequest.onBeforeSendHeaders({urls:[origin + '/*']}, (details,cb) => cb({requestHeaders:{...details.requestHeaders, 'X-Fiveg-Desktop': token}}));
  local.setPermissionRequestHandler((_wc,_permission,done) => done(false));
  const d = screen.getPrimaryDisplay().workArea;
  root = new BrowserWindow({ width:Math.min(1500,d.width), height:Math.min(980,d.height), minWidth:640,minHeight:520,show:false, webPreferences:webPrefs(profile) });
  restrict(root); root.setMenu(null); root.maximize(); root.once('ready-to-show',() => root.show());
  root.on('close', event => { inkLifecycle.guard(event, () => { if (!root.isDestroyed()) root.close(); }); });
  root.on('closed',() => { overlay?.destroy(); overlay = null; resetNav(); app.quit(); });
  ipcMain.handle('trust:status', async event => { requireTrusted(event); if (event.sender !== root.webContents) throw new Error('请在设置页查看证书状态'); return certificateStatus(); });
  ipcMain.handle('trust:install', async event => { requireTrusted(event); if (event.sender !== root.webContents) throw new Error('请在设置页配置证书信任'); return certificateAction('install'); });
  ipcMain.handle('trust:uninstall', async event => { requireTrusted(event); if (event.sender !== root.webContents) throw new Error('请在设置页移除证书信任'); return certificateAction('uninstall'); });
  ipcMain.handle('classroom:fullscreen',event => { requireTrusted(event); if (event.sender === root.webContents) root.setFullScreen(!root.isFullScreen()); });
  ipcMain.handle('classroom:collapse',event => { requireTrusted(event); if (!slide) return; collapsed = !collapsed; if (collapsed) detailsOpen = false; toolbar(slide); });
  ipcMain.handle('classroom:details',(event,open) => { requireTrusted(event); detailsOpen = open === true; if (detailsOpen) collapsed = false; if (slide) toolbar(slide); });
  ipcMain.handle('classroom:changed', (event, reason) => {
    requireTrusted(event);
    // 任一窗口写入课堂后，通知其余窗口立即回读（浮条下课 → 客户端同步回到开课区，反之亦然）。
    const text = typeof reason === 'string' ? reason.slice(0, 64) : '';
    for (const win of [root, overlay, ink]) {
      if (win && !win.isDestroyed() && win.webContents !== event.sender) win.webContents.send('classroom:changed', text);
    }
  });
  registerInkDraftIPC(ipcMain, { getWindows: () => [root?.webContents, ink?.webContents].filter(Boolean), getOrigin: () => origin, getAsset: () => latest, getStorage: () => draftStorage });
  ipcMain.handle('ink:sync',event => {
    if (![overlay?.webContents, ink?.webContents].includes(event.sender)) throw new Error('当前窗口不能读取批注状态');
    return inkState();
  });
  ipcMain.handle('ink:mode',(_event,active) => {
    requireTrusted(_event);
    if (_event.sender !== overlay?.webContents || !slide) throw new Error('请在放映浮条中切换批注');
    inkOn = active === true;
    inkFallback.setActive(inkOn);
    applyInkLayer();
    if (inkOn) raiseToolbarAndNav();
  });
  ipcMain.handle('ink:layer',(_event,layer) => {
    requireTrusted(_event);
    if (_event.sender !== overlay?.webContents) throw new Error('请在放映浮条中设置批注层');
    if (!['auto', 'electron', 'native', 'office'].includes(layer)) throw new Error('未知批注层');
    inkFallback.manual(layer);
    applyInkLayer();
  });
  ipcMain.handle('ink:config',(_event,config) => {
    requireTrusted(_event);
    if (_event.sender !== overlay?.webContents) throw new Error('请在放映浮条中设置批注');
    if (typeof config?.color === 'string' && /^#[0-9a-f]{6}$/i.test(config.color)) inkSettings.color = config.color;
    if (Number.isFinite(Number(config?.width))) inkSettings.width = Math.max(1, Math.min(20, Number(config.width)));
    if (typeof config?.erasing === 'boolean') inkSettings.erasing = config.erasing;
    if (nativeInk) nativeInk.setConfig(inkSettings);
    sendInkState();
  });
  ipcMain.handle('ink:page',(_event,page) => {
    requireTrusted(_event);
    if (_event.sender !== overlay?.webContents) throw new Error('请在放映浮条中切换批注页码');
    const next = Number(page);
    if (!Number.isSafeInteger(next) || next < 1) throw new Error('批注页码无效');
    inkPage.manual(next);
    if (nativeInk) nativeInk.setPage(next);
    sendInkState();
  });
  ipcMain.handle('ink:raise',event => {
    if (event.sender !== ink?.webContents) throw new Error('当前窗口不能调整浮条层级');
    if (overlay && !overlay.isDestroyed()) overlay.webContents.send('ink:stroke-start');
    raiseToolbarAndNav();
  });
  ipcMain.handle('ink:native-render',(event,message) => {
    if (event.sender !== ink?.webContents) throw new Error('当前窗口不能绘制原生批注');
    if (!nativeInk || inkFallback.snapshot().layer !== 'native') return;
    const page = Number(message?.page);
    if (!Number.isSafeInteger(page) || page < 1) throw new Error('批注页码无效');
    nativeInk.render(page, Array.isArray(message?.strokes) ? message.strokes : []);
  });
  ipcMain.handle('ink:command',(_event,command) => {
    requireTrusted(_event);
    if (_event.sender !== overlay?.webContents) throw new Error('请在放映浮条中操作批注');
    if (!['clear', 'undo'].includes(command?.type)) throw new Error('未知批注操作');
    const page = Number(command?.page) > 0 ? Number(command.page) : inkPage.state().page;
    if (nativeInk) {
      if (command.type === 'undo') nativeInk.undo();
      else nativeInk.clear(page);
    }
    if (ink && !ink.isDestroyed()) ink.webContents.send('ink:command', { type: command.type, page });
  });
  ipcMain.handle('photo:choose', async event => {
    requireTrusted(event);
    if (event.sender !== overlay?.webContents) throw new Error('请在放映浮条中选择题目截图');
    const options = {
      title: '选择题目截图',
      filters: [{ name: 'PNG 图片', extensions: ['png'] }],
      properties: ['openFile'],
    };
    const result = root && !root.isDestroyed()
      ? await dialog.showOpenDialog(root, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return null;
    const bytes = validatePhoto(await readFile(result.filePaths[0]));
    return { name: basename(result.filePaths[0]), bytes };
  });
  ipcMain.handle('photo:capture', async event => {
    requireTrusted(event);
    if (![root?.webContents, overlay?.webContents].includes(event.sender)) throw new Error('当前窗口不能截取题目');
    if (!slide?.active) throw new Error('请先开始放映');
    const hadOverlay = Boolean(overlay?.isVisible());
    const hadInk = Boolean(ink && !ink.isDestroyed() && ink.isVisible());
    const hadNav = Boolean((navLeft && !navLeft.isDestroyed() && navLeft.isVisible()) || (navRight && !navRight.isDestroyed() && navRight.isVisible()));
    if (hadOverlay) overlay.hide();
    if (hadInk) ink.hide();
    if (hadNav) hideNav();
    await sleep(150);
    try {
      return { name: '课堂截屏.png', bytes: await captureSlide() };
    } finally {
      if (hadInk) showInk(slide);
      if (hadNav) showNav(slide);
      if (hadOverlay) { overlay.showInactive(); overlay.moveTop(); }
    }
  });
  ipcMain.handle('slide:nav', async (event, direction) => {
    if (![navLeft?.webContents, navRight?.webContents].includes(event.sender)) throw new Error('当前窗口不能翻页');
    if (!slide?.active) throw new Error('请先开始放映');
    if (!['prev', 'next'].includes(direction)) throw new Error('未知翻页方向');
    const { stdout } = await execFileAsync('powershell.exe', ['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File', navScript(), '-Direction', direction, '-App', String(slide.app || '')], { windowsHide: true, timeout: 15000 });
    const nextPage = Number(String(stdout || '').trim());
    if (Number.isSafeInteger(nextPage) && nextPage > 0) {
      inkPage.observe(nextPage);
      sendInkState();
    }
  });
  ipcMain.handle('slideshow:exit', async event => {
    requireTrusted(event);
    if (!slide?.active) { collapsed = false; detailsOpen = false; toolbar({ active: false }); return; }
    try {
      await execFileAsync('powershell.exe', ['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File', navScript(), '-Direction', 'exit', '-App', String(slide.app || '')], { windowsHide: true, timeout: 15000 });
    } catch {
      // 目标放映窗口可能已提前关闭，仍继续收起桌面浮条与批注层。
    }
    collapsed = false;
    detailsOpen = false;
    toolbar({ active: false });
  });
  ipcMain.handle('classroom:reset',async event => { requireTrusted(event); if (event.sender !== root.webContents) throw new Error('不能从此窗口重置课堂'); await resetClassroom(); });
  ipcMain.handle('courseware:cancel',event => { requireTrusted(event); if (event.sender === root.webContents) activeJob?.abort(); });
  ipcMain.handle('courseware:internal', async event => { requireTrusted(event); if (event.sender !== root.webContents) throw new Error('请在课堂工作台打开放映'); const state = await requestSession(); if (state.account.id !== latest?.account) throw new Error('请下载当前账号的课件'); await verifyCoursewareOwner(latest, state.account.id); return openInternal(); });
  ipcMain.handle('courseware:download', async(event,input) => {
    requireTrusted(event);
    if (event.sender !== root.webContents || activeJob) throw new Error('当前已有下载任务');
    const object = Number(input?.handout), key = Number(input?.key);
    if (!Number.isSafeInteger(object) || object <= 0 || !Number.isSafeInteger(key) || key < 0) throw new Error('请选择当前讲义的课件');
    const abort = activeJob = new AbortController();
    try {
      const state = await requestSession();
      const material = state.lesson.handout?.materials.find(m => m.key === key && m.downloadable);
      if (state.lesson.handout?.id !== object || !material) throw new Error('课件已改变，请重新选择');
      const response = await local.fetch(origin + '/api/courseware/' + object + '/' + key, { signal:abort.signal, credentials:'include', headers:{'X-Fiveg-Desktop':token} });
      const candidate = { ...await saveCourseware({ response, directory:cache, signal:abort.signal, progress:emit, owner:state.account.id }), key, account:state.account.id, handout:object, materialId:material.id, lessonId:state.lesson.info.id };
      if ((await requestSession()).account.id !== candidate.account) throw new Error('课堂账号已变化');
      await verifyCoursewareOwner(candidate, state.account.id);
      await switchInkAsset({ candidate, currentWindow: ink, ipcMain, active: inkOn, clearMonitor, resetInk, activate: next => { latest = next; } });
      try { return { ...await openAsset(candidate, state.desktop.prefs?.office), key }; }
      catch (error) { emit({stage:'ready',name:candidate.name,message:error.message}); return { name:candidate.name, key }; }
    } catch (error) { emit({stage:abort.signal.aborted ? 'cancelled' : 'error', message:abort.signal.aborted ? '下载已取消' : error.message}); return {error:true}; }
    finally { if (activeJob === abort) activeJob = null; }
  });
  await root.loadURL(origin + '/?desktop=1');
}).catch(error => { dialog.showErrorBox('Windows 客户端无法启动',error.message); app.quit(); });
