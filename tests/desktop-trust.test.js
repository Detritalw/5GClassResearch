'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { psQuote, childCommand, elevatedCommand, encodedOf, parseResult } = require('../desktop/trust');

test('powershell quoting doubles apostrophes and wraps the value', () => {
  assert.equal(psQuote('plain'), "'plain'");
  assert.equal(psQuote("C:\\Users\\O'Brien\\app.exe"), "'C:\\Users\\O''Brien\\app.exe'");
  assert.equal(psQuote("'; Write-Host pwned; '"), "'''; Write-Host pwned; '''");
});

test('child command quotes every parameter and rejects unknown actions', () => {
  const command = childCommand("C:\\Program Files\\5G Classroom\\desktop\\trust-cert.ps1", {
    action: 'install',
    exe: "C:\\Program Files\\5G Classroom\\5GClassroom.exe",
    resultPath: 'C:\\Temp\\fiveg-trust.json',
  });
  assert.match(command, /^\$ErrorActionPreference = 'Stop'/);
  assert.match(command, /& 'C:\\Program Files\\5G Classroom\\desktop\\trust-cert\.ps1'/);
  assert.match(command, /-Action 'install'/);
  assert.match(command, /-ResultPath 'C:\\Temp\\fiveg-trust\.json'/);
  assert.match(command, /-Exe 'C:\\Program Files\\5G Classroom\\5GClassroom\.exe'/);
  assert.throws(() => childCommand('x.ps1', { action: 'statusx', resultPath: 'r' }), /未知的证书操作/);
  assert.throws(() => childCommand('', { action: 'status', resultPath: 'r' }), /缺失/);
});

test('elevation wraps the child command in an encoded UAC launch', () => {
  const child = childCommand("C:\\Program Files\\5G Classroom\\trust-cert.ps1", { action: 'status', exe: 'C:\\App\\app.exe', resultPath: 'C:\\Temp\\r.json' });
  const outer = elevatedCommand(child);
  assert.match(outer, /Start-Process -FilePath 'powershell\.exe' -Verb RunAs -Wait -PassThru/);
  assert.match(outer, /-EncodedCommand','/);
  const encoded = /-EncodedCommand','([^']+)'/.exec(outer)[1];
  assert.equal(encodedOf(child), encoded);
  assert.equal(Buffer.from(encoded, 'base64').toString('utf16le'), child);
});

test('result parsing tolerates BOM, blank and invalid JSON', () => {
  assert.deepEqual(parseResult('\uFEFF{"status":"ok","trusted":true}'), { status: 'ok', trusted: true });
  assert.deepEqual(parseResult('{"status":"error","message":"没有管理员权限"}'), { status: 'error', message: '没有管理员权限' });
  assert.equal(parseResult(''), null);
  assert.equal(parseResult(null), null);
  assert.equal(parseResult('not json'), null);
  assert.equal(parseResult('[1,2]'), null);
});