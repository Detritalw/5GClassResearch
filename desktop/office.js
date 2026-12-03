// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { access, readFile, stat } = require('node:fs/promises');
const { basename, dirname, join } = require('node:path');
const { pathToFileURL } = require('node:url');
const exec = promisify(execFile);
const ps = 'powershell.exe';
const exists = file => access(file).then(() => true, () => false);
const safeEnv = extra => ({ ...process.env, ...extra });
const mute = fn => (...args) => { try { fn(...args); } catch {} };
async function openNative(shell, asset, preference) {
  if (asset.ext === '.pdf' || preference === 'internal') return false;
  if (preference === 'system') {
    const answer = await shell.openPath(asset.file);
    if (answer) throw new Error('系统无法打开课件，可使用应用内放映');
    return true;
  }
  const exe = preference === 'powerpoint' ? 'POWERPNT.EXE' : 'wpp.exe';
  const reg = ['HKCU', 'HKLM'].map(root => root + '/Software/Microsoft/Windows/CurrentVersion/App Paths/' + exe);
  const known = preference === 'powerpoint' ? [process.env.ProgramFiles,process.env['ProgramFiles(x86)']].filter(Boolean).flatMap(x => ['root/Office16/POWERPNT.EXE','Office16/POWERPNT.EXE'].map(y => join(x,y))) : [];
  let app = known.find(candidate => require('node:fs').existsSync(candidate));
  for (const key of reg) {
    if (app) break;
    try {
      const out = await exec('reg.exe', ['query', key.replaceAll('/', String.fromCharCode(92)), '/ve'], { windowsHide:true, timeout:4000 });
      app = out.stdout.split(String.fromCharCode(10)).map(s => s.trim()).find(s => s.includes('REG_SZ'))?.split('REG_SZ').at(-1).trim().replaceAll('"','');
      if (app && !await exists(app)) app = undefined;
    } catch {}
  }
  if (!app) throw new Error((preference === 'powerpoint' ? 'PowerPoint' : 'WPS') + ' 未找到，可切换系统默认或应用内放映');
  const child = spawn(app,[asset.file], { detached:true, stdio:'ignore', windowsHide:false });
  await new Promise((resolve,reject) => { child.once('spawn', resolve); child.once('error', reject); });
  child.unref(); return true;
}
function monitorOffice(script, asset, onState, onError, parentWindow) {
  const child = spawn(ps, ['-NoLogo','-NoProfile','-NonInteractive','-File',script], { windowsHide: true, env:safeEnv({ FIVEG_DECK: asset.base, FIVEG_OWNER: String(parentWindow || 0) }), stdio: ['ignore','pipe','ignore'] });
  const readline = require('node:readline').createInterface({ input:child.stdout });
  readline.on('line',mute(line => onState(JSON.parse(line))));
  child.once('error', onError);
  child.once('exit', code => { if (code) onError(new Error('无法监测 Office 放映，可使用应用内放映')); });
  return () => { readline.close(); child.kill(); };
}
async function internalPdf(asset) {
  if (asset.ext !== '.pdf') {
    const bins = [process.env.FIVEG_LIBREOFFICE, process.env.ProgramFiles && join(process.env.ProgramFiles,'LibreOffice/program/soffice.com'), process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'],'LibreOffice/program/soffice.com')].filter(Boolean);
    let executable;
    for (const candidate of bins) if (await exists(candidate)) { executable = candidate; break; }
    if (!executable) throw new Error('应用内播放 PPT 需要安装 LibreOffice；也可以直接打开 PDF 课件');
    const folder = dirname(asset.file);
    const pdf = join(folder, basename(asset.file, asset.ext) + '.pdf');
    if (!await exists(pdf)) await exec(executable, ['-env:UserInstallation=' + pathToFileURL(join(folder,'conversion-profile')).href,'--headless','--convert-to','pdf','--outdir',folder,asset.file], { windowsHide:true, timeout:120000 });
    if ((await stat(pdf)).size > 120 * 1024 * 1024) throw new Error('转换后的课件过大，请使用 Office 放映');
    return readFile(pdf);
  }
  if ((await stat(asset.file)).size > 120 * 1024 * 1024) throw new Error('PDF 课件过大');
  return readFile(asset.file);
}
module.exports = { openNative, monitorOffice, internalPdf };
