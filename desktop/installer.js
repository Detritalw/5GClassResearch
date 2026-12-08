// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// 由 pack.js 的便携目录生成 Windows 安装包（NSIS）和便携 ZIP。
// 在 Windows 上原生运行；在 Linux 上也能产出，但需要 electron-builder 的 NSIS 工具链。
const { existsSync, readdirSync, writeFileSync, rmSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { execFileSync } = require('node:child_process');

const root = resolve(__dirname, '..');

function findApp() {
  const out = join(__dirname, 'out');
  if (!existsSync(out)) return null;
  const name = readdirSync(out).filter(entry => entry.startsWith('5G Classroom-')).sort().at(-1);
  return name ? join(out, name) : null;
}

const signEnabled = () => Boolean(process.env.CSC_LINK || process.env.WIN_CSC_LINK);

// 便携目录里的 exe 不会被 electron-builder 签名（它只签安装器），先在 Windows 上单独签好。
function signAppDir(appDir) {
  if (!signEnabled()) return;
  if (process.platform !== 'win32') {
    process.stdout.write('已设置 CSC_LINK，但应用 exe 签名只能在 Windows 上执行；安装器仍由 electron-builder 签名。\n');
    return;
  }
  const files = readdirSync(appDir).filter(name => name.toLowerCase().endsWith('.exe')).map(name => join(appDir, name));
  const nativeHelper = join(appDir, 'resources', 'app.asar.unpacked', 'desktop', 'native-ink', 'bin', 'NativeInk.exe');
  if (existsSync(nativeHelper)) files.push(nativeHelper);
  if (!files.length) return;
  const link = process.env.CSC_LINK || process.env.WIN_CSC_LINK;
  let pfx = link, temp = '';
  if (!existsSync(link)) {
    temp = join(tmpdir(), 'fiveg-sign-' + Date.now() + '.pfx');
    writeFileSync(temp, Buffer.from(link, 'base64'), { mode: 0o600 });
    pfx = temp;
  }
  try {
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(__dirname, 'sign-files.ps1'), '-Pfx', pfx, '-Files', ...files];
    if (process.env.CSC_KEY_PASSWORD) args.push('-PasswordPlain', process.env.CSC_KEY_PASSWORD);
    execFileSync('powershell', args, { stdio: 'inherit' });
  } finally {
    if (temp) rmSync(temp, { force: true });
  }
}

async function main() {
  let appDir = findApp();
  if (!appDir) {
    process.stdout.write('未找到便携目录，先运行 pack.js…\n');
    execFileSync(process.execPath, [join(__dirname, 'pack.js')], { stdio: 'inherit', cwd: __dirname });
    appDir = findApp();
  }
  if (!appDir) throw new Error('找不到已打包的应用目录，请先运行 npm run pack:win');
  signAppDir(appDir);
  const { build, Platform, Arch } = require('electron-builder');
  const pkg = require(join(root, 'package.json'));
  const artifacts = await build({
    prepackaged: appDir,
    projectDir: __dirname,
    targets: Platform.WINDOWS.createTarget(['nsis', 'zip'], Arch.x64),
    config: {
      appId: 'cn.bloret.fivegclassroom',
      productName: '5G Classroom',
      copyright: 'Copyright (C) 2026 Detritalw',
      directories: { output: join(__dirname, 'installer') },
      win: { ...(signEnabled() ? {} : { signAndEditExecutable: false }), icon: join(__dirname, 'icon.ico') },
      nsis: {
        oneClick: false,
        perMachine: false,
        allowToChangeInstallationDirectory: true,
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        shortcutName: '5G 高效课堂',
        installerIcon: join(__dirname, 'icon.ico'),
        uninstallerIcon: join(__dirname, 'icon.ico'),
        artifactName: '5G-Classroom-Setup-${version}-${arch}.${ext}',
      },
      artifactName: '5G-Classroom-${version}-${arch}.${ext}',
    },
  });
  process.stdout.write(artifacts.join('\n') + '\n');
}

main().catch(error => { console.error(error && error.message ? error.message : error); process.exitCode = 1; });