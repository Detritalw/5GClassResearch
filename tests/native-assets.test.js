'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { nativeInkAssets, unpacked } = require('../desktop/native-assets');

const dir = join(__dirname, '..', 'desktop');
const read = name => readFileSync(join(dir, name), 'utf8').replace(/^\uFEFF/, '');

test('the native helper source declares a transparent, topmost, non-activating overlay', () => {
  const source = read('native-ink/NativeInk.cs');
  assert.match(source, /AllowsTransparency = true/);
  assert.match(source, /Background = Brushes\.Transparent/);
  assert.match(source, /Topmost = true/);
  assert.match(source, /ShowActivated = false/);
  assert.match(source, /WsExNoActivate/);
  assert.match(source, /WsExToolWindow/);
  assert.match(source, /WsExTransparent/);
  assert.match(source, /SetWindowPos\(handle, HwndTopmost/);
  assert.match(source, /InkCanvas/);
  assert.match(source, /NamedPipeClientStream/);
  // StylusPoint and StylusPointCollection live in WPF's input namespace.
  assert.match(source, /using System\.Windows\.Input;/);
  assert.match(source, /new StylusPointCollection\(\)/);
  assert.match(source, /new StylusPoint\(/);
  assert.match(source, /"\{\\"type\\":\\"ready\\"\}"/);
  assert.match(source, /"\{\\"type\\":\\"heartbeat\\"\}"/);
  assert.match(source, /\\"type\\":\\"stroke\\"/);
  assert.match(source, /\\"type\\":\\"erase\\"/);
  assert.match(source, /"render"/);
  assert.match(source, /"clear"/);
  assert.match(source, /"undo"/);
  assert.match(source, /"quit"/);
  assert.match(source, /EraseByStroke/);
  // Render ids are page positions and may be negative; the helper must keep
  // them instead of dropping saved/draft strokes or their erase events.
  assert.match(source, /if \(id == 0\) continue;/);
  assert.match(source, /if \(id > 0 && id >= nextId\) nextId = id \+ 1;/);
  assert.match(source, /if \(id != 0\) SendRaw\("\{\\"type\\":\\"erase\\"/);
  assert.doesNotMatch(source, /if \(id <= 0\) continue/);
  assert.doesNotMatch(source, /if \(id > 0\) SendRaw/);
});

test('the helper manifest opts into PerMonitorV2 DPI awareness', () => {
  const manifest = read('native-ink/NativeInk.exe.manifest');
  assert.match(manifest, /PerMonitorV2/);
  assert.match(manifest, /asInvoker/);
  const config = read('native-ink/App.config');
  assert.match(config, /DoNotScaleForDpiChanges=false/);
});

test('packaged asset paths resolve outside app.asar and include every script', () => {
  const packaged = join('C:\\Program Files\\5G Classroom\\resources', 'app.asar');
  const assets = nativeInkAssets(packaged);
  assert.equal(assets.helper, unpacked(join(packaged, 'native-ink', 'bin', 'NativeInk.exe')));
  assert.match(assets.helper, /app\.asar\.unpacked/);
  for (const key of ['helper', 'manifest', 'source', 'project', 'buildScript', 'officeScript', 'slideshowScript', 'navScript']) {
    assert.ok(assets[key], key);
    assert.ok(!/app\.asar(?!\.unpacked)/.test(assets[key]), key + ' must be unpacked');
  }
  assert.match(assets.officeScript, /office-pen\.ps1$/);
  assert.match(assets.slideshowScript, /watch-slideshow\.ps1$/);
  assert.match(assets.navScript, /slide-nav\.ps1$/);
  assert.match(assets.unpack, /exe/);
  assert.match(assets.unpack, /manifest/);
  assert.match(assets.unpack, /ps1/);
});

test('the unpack helper leaves already-unpacked paths alone', () => {
  assert.equal(unpacked('C:\\app\\resources\\app.asar.unpacked\\desktop'), 'C:\\app\\resources\\app.asar.unpacked\\desktop');
  assert.equal(unpacked('C:\\app\\resources\\app.asar\\desktop'), 'C:\\app\\resources\\app.asar.unpacked\\desktop');
});

test('the Windows build script and Office automation script ship in the helper folder', () => {
  const buildBytes = readFileSync(join(dir, 'native-ink/build.ps1'));
  // Windows PowerShell 5.1 reads BOM-less UTF-8 as the system ANSI code page and
  // garbles the Chinese strings, so the script must carry a UTF-8 BOM.
  assert.deepEqual([...buildBytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const build = read('native-ink/build.ps1');
  assert.match(build, /dotnet build/);
  assert.match(build, /msbuild/);
  assert.match(build, /NativeInk\.exe/);
  assert.match(build, /NativeInk\.exe\.manifest/);
  const office = read('office-pen.ps1');
  assert.match(office, /PowerPoint\.Application/);
  assert.match(office, /Kwpp\.Application/);
  assert.match(office, /PointerType/);
  assert.match(office, /SendKeys/);
  assert.match(office, /\^p/);
  assert.match(office, /\^a/);
  assert.match(office, /Write-Result 'manual'/);
});

test('Windows packaging builds and unpacks the helper, manifest and scripts', () => {
  const pack = read('pack.js');
  assert.match(pack, /buildNativeInk\(\)/);
  assert.match(pack, /native-ink/);
  assert.match(pack, /build\.ps1/);
  assert.match(pack, /NativeInk\.exe/);
  assert.match(pack, /unpack:\s*'\*\*\/\*\.\{ps1,exe,manifest,config\}'/);
  const installer = read('installer.js');
  assert.match(installer, /app\.asar\.unpacked/);
  assert.match(installer, /native-ink/);
  assert.match(installer, /NativeInk\.exe/);
  assert.match(installer, /files\.push\(nativeHelper\)/);
});
