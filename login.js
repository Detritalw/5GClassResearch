// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const readline = require('node:readline');

function prompt(label, { secret = false } = {}) {
  return new Promise((resolve, reject) => {
    const input = process.stdin, output = process.stdout;
    const wasRaw = input.isRaw;
    let value = '';
    readline.emitKeypressEvents(input);
    output.write(label);
    input.setRawMode(true);
    input.resume();
    const done = error => {
      input.removeListener('keypress', onKey);
      input.setRawMode(Boolean(wasRaw));
      input.pause();
      output.write('\n');
      if (error) reject(error); else resolve(secret ? value : value.trim());
    };
    const onKey = (str, key = {}) => {
      if (key.ctrl && key.name === 'c') return done(new Error('已取消登录'));
      if (key.name === 'return' || key.name === 'enter') return done();
      if (key.name === 'backspace') {
        if (value.length) { value = value.slice(0, -1); output.write('\b \b'); }
      } else if (str && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/.test(str)) {
        value += str;
        output.write(secret ? '*'.repeat([...str].length) : str);
      }
    };
    input.on('keypress', onKey);
  });
}

async function authenticate(client) {
  console.log('5G 课堂 · 真实 API 登录（凭据仅保存在本次进程内存）');
  if (client.sessionid && client.uid) {
    console.log('使用环境变量中的业务会话；仅查询验证，不自动兑换。');
    return client;
  }
  console.log('1 手机号密码登录   2 入口链接兑换   3 已有业务会话');
  const choice = await prompt('选择 [1/2/3]：');
  if (choice === '1') {
    const username = await prompt('手机号：');
    const password = await prompt('密码：', { secret: true });
    if (!/^1\d{10}$/.test(username) || !password) throw new Error('手机号或密码格式无效');
    const approval = await prompt('登录可能影响其他设备会话，输入 y 确认：');
    if (approval.toLowerCase() !== 'y') throw new Error('已取消登录');
    await client.login({ username, password });
  } else if (choice === '2') {
    const raw = await prompt('粘贴入口链接（隐藏）：', { secret: true });
    let url;
    try { url = new URL(raw); } catch { throw new Error('入口链接格式无效'); }
    if (url.protocol !== 'https:' || url.hostname !== 'tea.5gzhike.com') throw new Error('请使用 tea.5gzhike.com 的 HTTPS 入口链接');
    const sessionid = url.searchParams.get('sessionid');
    client.uid = url.searchParams.get('uid');
    if (!sessionid || !client.uid) throw new Error('链接缺少 uid 或 sessionid');
    const approval = await prompt('兑换会话可能影响其他设备登录，输入 y 确认：');
    if (approval.toLowerCase() !== 'y') throw new Error('已取消兑换');
    await client.login({ sessionid });
  } else if (choice === '3') {
    client.uid = await prompt('教师 UID：');
    client.sessionid = await prompt('业务 sessionid（隐藏）：', { secret: true });
    if (!client.uid || !client.sessionid) throw new Error('UID 和会话不能为空');
  } else throw new Error('已取消登录');
  return client;
}

module.exports = { authenticate, prompt };
