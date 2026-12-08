// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { join } = require('node:path');
const { existsSync } = require('node:fs');

const unpacked = value => value.replace(/app\.asar(?!\.unpacked)/g, 'app.asar.unpacked');

function nativeInkAssets(dir) {
  const native = join(dir, 'native-ink');
  return {
    helper: unpacked(join(native, 'bin', 'NativeInk.exe')),
    manifest: unpacked(join(native, 'bin', 'NativeInk.exe.manifest')),
    source: unpacked(join(native, 'NativeInk.cs')),
    project: unpacked(join(native, 'NativeInk.csproj')),
    buildScript: unpacked(join(native, 'build.ps1')),
    officeScript: unpacked(join(dir, 'office-pen.ps1')),
    slideshowScript: unpacked(join(dir, 'watch-slideshow.ps1')),
    navScript: unpacked(join(dir, 'slide-nav.ps1')),
    unpack: '**/*.{ps1,exe,manifest}',
  };
}

function nativeInkAvailability(dir) {
  if (process.platform !== 'win32') return false;
  try { return existsSync(nativeInkAssets(dir).helper); } catch { return false; }
}

module.exports = { nativeInkAssets, nativeInkAvailability, unpacked };
