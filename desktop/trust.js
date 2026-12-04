// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// 构造证书信任脚本的调用命令（纯函数，便于在非 Windows 环境测试）。
const psQuote = value => "'" + String(value).replace(/'/g, "''") + "'";

function childCommand(scriptPath, { action, exe, resultPath }) {
  if (!['install', 'uninstall', 'status'].includes(action)) throw new Error('未知的证书操作');
  if (!scriptPath || !resultPath) throw new Error('证书脚本或结果路径缺失');
  const args = [`-Action ${psQuote(action)}`, `-ResultPath ${psQuote(resultPath)}`];
  if (exe) args.push(`-Exe ${psQuote(exe)}`);
  return `$ErrorActionPreference = 'Stop'\n& ${psQuote(scriptPath)} ${args.join(' ')}`;
}

// 用 EncodedCommand 规避路径空格/引号问题，再通过 Start-Process -Verb RunAs 触发 UAC。
function elevatedCommand(child) {
  const encoded = Buffer.from(String(child), 'utf16le').toString('base64');
  return `$p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -ArgumentList '-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','${encoded}'; exit $p.ExitCode`;
}

function encodedOf(command) {
  return Buffer.from(String(command), 'utf16le').toString('base64');
}

function parseResult(raw) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).replace(/^﻿/, '').trim();
  if (!text) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

module.exports = { psQuote, childCommand, elevatedCommand, encodedOf, parseResult };