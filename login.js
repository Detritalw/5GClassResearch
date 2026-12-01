// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const readline = require('node:readline');
const { randomInt } = require('node:crypto');
const QRCode = require('qrcode');
const { Canvas, themes, clip, textWidth } = require('./ui');
const { mouseInput, ENABLE_MOUSE, DISABLE_MOUSE, ENABLE_PASTE, DISABLE_PASTE } = require('./mouse');

const MODES = ['密码登录', '链接兑换', '业务会话', 'APP 扫码', '找回密码', '注册账号'];
const validPhone = value => /^1\d{10}$/.test(value) && !/^1[02]/.test(value);
const FIELDS = [
  [{ key: 'username', label: '手机号' }, { key: 'password', label: '密码', secret: true }],
  [{ key: 'link', label: '入口链接', secret: true }],
  [{ key: 'uid', label: '教师 UID' }, { key: 'sessionid', label: '业务 sessionid', secret: true }],
  [],
];

class LoginApp {
  constructor(client, { now = Date.now } = {}) {
    this.client = client;
    this.now = now;
    this.mode = 0;
    this.focus = 0;
    this.values = { username: client.username || '', password: client.password || '', link: '', uid: client.uid || '', sessionid: client.sessionid || '' };
    if (client.uid && client.sessionid) this.mode = 2;
    this.theme = 'dark';
    this.message = '需要登录或重新授权；成功后本机会记住安全令牌。';
    this.confirm = false;
    this.busy = false;
    this.closed = false;
    this.done = false;
    this.generation = 0;
    this.qr = null;
    this.hits = [];
    this.onChange = () => {};
    this.lastPoll = 0;
    this.recovery = { phone: '', code: '', password: '', focus: 0, countdownUntil: 0, codeUncertain: false, resetUncertain: false };
    this.registration = { name: '', phone: '', code: '', password: '', options: [], optionIndex: 0, focus: 0, countdownUntil: 0, codeUncertain: false, submitUncertain: false };
  }

  stopQR() {
    this.generation++;
    this.qr = null;
  }

  close() {
    this.closed = true;
    this.stopQR();
    this.values = {};
  }

  setMode(index) {
    if ((this.busy && this.mode !== 3) || this.confirm) return;
    this.stopQR();
    this.values.password = '';
    this.values.link = '';
    this.mode = index;
    this.focus = 0;
    this.message = index === 3 ? '使用教师 APP 扫码；点击“生成二维码”开始，可能影响其他设备会话。' : index === 5 ? '新注册账号默认分配至吾吉高效课堂实践校。Tab 切换字段，Enter 确认。' : '点击输入框输入，Tab 切换，Enter 继续。';
    if (index === 5) this.loadRegistrationOptions();
  }

  async loadRegistrationOptions() {
    const registration = this.registration;
    try {
      const data = await this.client.request('/base/account/get_grade_subject/', { publicApi: true });
      if (this.closed || this.mode !== 5 || registration !== this.registration) return;
      registration.options = (Array.isArray(data?.subject_list) ? data.subject_list : []).flatMap(subject =>
        (Array.isArray(subject.children) ? subject.children : []).map(grade => ({ subjectId: subject.id, subjectName: subject.name, gradeId: grade.id, gradeName: grade.name })));
      if (!registration.options.length) this.message = '注册学科年级选项为空，请稍后重试或使用网页注册';
      else this.message = `已读取 ${registration.options.length} 组学科年级选项`;
    } catch (error) { if (!this.closed && this.mode === 5) this.message = `读取注册选项失败：${error.message}`; }
    finally { this.onChange(); }
  }

  async sendRegistrationCode(approved = false) {
    const state = this.registration, phone = state.phone.trim();
    if (!validPhone(phone)) { this.message = '请输入有效手机号'; return; }
    if (state.codeUncertain) { this.message = '验证码发送结果未知，请勿重试；请先确认短信或联系服务方'; return; }
    if (state.countdownUntil > this.now()) { this.message = `请等待 ${Math.ceil((state.countdownUntil - this.now()) / 1000)} 秒后再申请验证码`; return; }
    if (!approved) { this.confirm = { type: 'registration-code' }; this.message = `确认向手机号 ${phone} 发送注册验证码？按 y 确认 / n 取消`; return; }
    this.confirm = false; this.busy = true; this.onChange();
    try {
      const account = await this.client.request('/base/account/check/', { publicApi: true, params: { username: phone, user_type: 0 } });
      if (Number(account?.status) === 1) throw new Error(account.msg || '该手机号已注册');
      try { await this.client.request('/base/account/get_check_code/', { publicApi: true, params: { phone }, writeIntent: true }); }
      catch (error) { if (error.uncertain) state.codeUncertain = true; throw error; }
      state.countdownUntil = this.now() + 60000;
      this.message = '注册验证码已请求发送；60 秒内不可重复申请';
    } catch (error) { this.message = error.message; }
    finally { this.busy = false; this.onChange(); }
  }

  async register(approved = false) {
    const state = this.registration, option = state.options[state.optionIndex];
    const name = state.name.trim(), phone = state.phone.trim(), code = state.code.trim(), password = state.password;
    if (!name || name.length > 5 || name.replace(/[\u4e00-\u9fa5]/g, '')) { this.message = '请输入不超过 5 个字符且至少含一个中文的姓名'; return; }
    if (!option) { this.message = '请选择有效的学科与年级'; return; }
    if (!validPhone(phone) || !/^\d{6}$/.test(code) || !/^[\x21-\x7e]{6,16}$/.test(password)) { this.message = '请检查手机号、6 位验证码及 6–16 位密码'; return; }
    if (state.submitUncertain) { this.message = '注册结果未知，请勿重复提交；请先尝试登录或联系服务方'; return; }
    if (!approved) { this.confirm = { type: 'registration-submit' }; this.message = `确认注册 ${name} · ${option.subjectName}/${option.gradeName} · ${phone}？按 y 确认 / n 取消`; return; }
    this.confirm = false; this.busy = true; this.onChange();
    try {
      await this.client.request('/base/account/register_new/', { publicApi: true, body: { name, grade_id: option.gradeId, subject_id: option.subjectId, phone, code, psw: password, subject_name: option.subjectName }, writeIntent: true });
      this.mode = 0; this.focus = 0; this.values.username = phone; this.values.password = ''; this.registration = { ...state, submitUncertain: false }; this.registration.password = ''; this.registration.code = '';
      this.message = '注册成功，请使用新账号登录';
    } catch (error) { if (error.uncertain) state.submitUncertain = true; this.message = error.message; }
    finally { this.busy = false; this.onChange(); }
  }

  paste(text) {
    if (this.closed || this.confirm || (this.busy && this.mode !== 3)) return;
    const clean = text.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim();
    if (/^https:\/\/tea\.5gzhike\.com(?:[/?#]|$)/i.test(clean)) {
      this.setMode(1);
      this.values.link = clean.slice(0, 8192);
      try {
        const credentials = this.credentials();
        this.message = `已识别入口链接 · UID ${credentials.uid} · 点击继续后确认登录`;
      } catch (error) { this.message = error.message; }
      return;
    }
    if (this.mode === 3) return;
    const field = FIELDS[this.mode][this.focus].key;
    this.values[field] = (this.values[field] + text.replace(/[\x00-\x1f\x7f-\x9f]/g, '')).slice(0, 8192);
  }

  credentials() {
    if (this.mode === 0) {
      if (!validPhone(this.values.username.trim()) || !this.values.password) throw new Error('请输入有效手机号和密码');
      return { username: this.values.username.trim(), password: this.values.password };
    }
    if (this.mode === 1) {
      let url;
      try { url = new URL(this.values.link.trim()); } catch { throw new Error('入口链接格式无效'); }
      if (url.protocol !== 'https:' || url.hostname !== 'tea.5gzhike.com') throw new Error('请使用 tea.5gzhike.com 的 HTTPS 链接');
      const uid = url.searchParams.get('uid'), sessionid = url.searchParams.get('sessionid');
      if (!uid || !sessionid) throw new Error('入口链接缺少 uid 或 sessionid');
      return { uid, sessionid };
    }
    if (!this.values.uid.trim() || !this.values.sessionid.trim()) throw new Error('请输入教师 UID 和业务会话');
    return { uid: this.values.uid.trim(), sessionid: this.values.sessionid.trim() };
  }

  async submit(approved = false) {
    if (this.busy || this.closed) return;
    let credentials;
    try { credentials = this.credentials(); }
    catch (error) { this.message = error.message; return; }
    if (this.mode !== 2 && !approved) { this.confirm = true; return; }
    this.confirm = false;
    this.busy = true;
    this.message = '正在认证并验证教师身份…';
    this.onChange();
    try {
      if (this.mode === 2) {
        this.client.uid = credentials.uid;
        this.client.sessionid = credentials.sessionid;
      } else if (this.mode === 1) {
        this.client.uid = credentials.uid;
        await this.client.login({ sessionid: credentials.sessionid });
      } else {
        const account = await this.client.request('/base/account/check/', { publicApi: true, params: { username: credentials.username, user_type: 2 } });
        if (Number(account?.status) === 2) throw new Error('该手机号尚未注册');
        await this.client.login(credentials);
        this.client.username = credentials.username;
        this.client.password = credentials.password;
      }
      const info = await this.client.request('/tea/test/teaching/tea/info/');
      if (!info?.id) throw new Error('教师信息缺少学校 ID');
      this.client.schoolId = info.id;
      if (!this.closed) { this.done = true; this.values = {}; }
    } catch (error) { if (!this.closed) this.message = error.message; }
    finally { this.busy = false; this.onChange(); }
  }

  createQR() {
    if ((this.busy && this.mode !== 3) || this.closed) return;
    this.stopQR();
    const alphabet = 'ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678';
    const token = Array.from({ length: 32 }, () => alphabet[randomInt(alphabet.length)]).join('') + '2';
    const modules = QRCode.create(token, { errorCorrectionLevel: 'L' }).modules;
    this.qr = { token, modules, expires: this.now() + 175000, generation: this.generation, failed: false };
    this.lastPoll = 0;
    this.message = '请使用教师 APP 扫描二维码并完成授权。';
  }

  async tick() {
    if (this.mode === 4 && this.recovery.countdownUntil > this.now()) { this.onChange(); return; }
    if (this.mode === 5 && this.registration.countdownUntil > this.now()) { this.onChange(); return; }
    if (this.closed || this.mode !== 3 || !this.qr || this.qr.failed || this.busy) return;
    if (this.now() >= this.qr.expires) { this.message = '二维码已过期，请点击刷新。'; return; }
    if (this.now() - this.lastPoll < 2000) return;
    const qr = this.qr;
    this.lastPoll = this.now();
    this.busy = true;
    try {
      const data = await this.client.request('/tea/account/auth/scan/code/check/', { params: { token: qr.token } });
      if (this.closed || this.qr !== qr || this.now() >= qr.expires) return;
      if (data?.uid && data?.sessionid) {
        this.client.uid = data.uid;
        this.client.sessionid = data.sessionid;
        this.client.expired = false;
        this.done = true;
        this.values = {};
      }
    } catch (error) {
      if (!this.closed && this.qr === qr) { qr.failed = true; this.message = `${error.message} 点击刷新二维码重试。`; }
    } finally { this.busy = false; this.onChange(); }
  }

  async handle(str, key = {}) {
    if (str && str.length > 1 && /^\s*https:\/\/tea\.5gzhike\.com(?:[/?#]|$)/i.test(str)) { this.paste(str); return; }
    if (key.ctrl && key.name === 'c') { this.close(); return; }
    if (this.confirm) {
      if (str === 'y' || key.name === 'return') {
        if (this.confirm.type === 'recovery-code') await this.sendRecoveryCode(true);
        else if (this.confirm.type === 'recovery-reset') await this.resetPassword(true);
      else if (this.confirm.type === 'registration-code') await this.sendRegistrationCode(true);
      else if (this.confirm.type === 'registration-submit') await this.register(true);
        else await this.submit(true);
      }
      else if (str === 'n' || key.name === 'escape') this.confirm = false;
      return;
    }
    if (key.name === 'escape') { this.close(); return; }
    if (this.busy && this.mode !== 3) return;
    if (key.name === 'f1' || key.name === 'f2' || key.name === 'f3' || key.name === 'f4') return this.setMode(Number(key.name.slice(1)) - 1);
    if (key.name === 'f5') return this.setMode(4);
    if (key.name === 'f6') return this.setMode(5);
    if (this.mode === 4) return this.handleRecovery(str, key);
    if (this.mode === 5) return this.handleRegistration(str, key);
    if (this.mode === 3) {
      if (key.name === 'return' || str === 'r') this.createQR();
      return;
    }
    const fields = FIELDS[this.mode];
    if (key.name === 'tab') this.focus = (this.focus + (key.shift ? fields.length - 1 : 1)) % fields.length;
    else if (key.name === 'return') {
      if (this.focus < fields.length - 1) this.focus++;
      else await this.submit();
    } else {
      const field = fields[this.focus].key;
      if (key.name === 'backspace') this.values[field] = this.values[field].slice(0, -1);
      else if (key.ctrl && key.name === 'u') this.values[field] = '';
      else if (str && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f-\x9f]/.test(str) && this.values[field].length < 8192) this.values[field] += str;
    }
  }

  async handleRecovery(str, key = {}) {
    const recovery = this.recovery;
    if (key.name === 'tab') recovery.focus = (recovery.focus + (key.shift ? 2 : 1)) % 3;
    else if (key.name === 'up') recovery.focus = Math.max(0, recovery.focus - 1);
    else if (key.name === 'down') recovery.focus = Math.min(2, recovery.focus + 1);
    else if (key.name === 'return' || key.name === 'enter') {
      if (recovery.focus === 0) return this.sendRecoveryCode();
      if (recovery.focus === 2) return this.resetPassword();
      recovery.focus = 2;
    } else if (str === 'c' && recovery.focus === 0) return this.sendRecoveryCode();
    else if (str === 'r' && recovery.focus === 2) return this.resetPassword();
    else if (key.name === 'backspace') {
      const field = ['phone', 'code', 'password'][recovery.focus];
      recovery[field] = recovery[field].slice(0, -1);
    } else if (key.ctrl && key.name === 'u') {
      const field = ['phone', 'code', 'password'][recovery.focus]; recovery[field] = '';
    } else if (str && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f-\x9f]/.test(str)) {
      const field = ['phone', 'code', 'password'][recovery.focus];
      const limit = recovery.focus === 0 ? 11 : recovery.focus === 1 ? 16 : 32;
      if (recovery[field].length < limit && ((field !== 'phone' && field !== 'code') || /^\d+$/.test(str))) recovery[field] += str;
    }
  }

  async handleRegistration(str, key = {}) {
    const state = this.registration;
    if (key.name === 'tab') state.focus = (state.focus + (key.shift ? 4 : 1)) % 5;
    else if (key.name === 'up' && state.focus === 1) state.optionIndex = Math.max(0, state.optionIndex - 1);
    else if (key.name === 'down' && state.focus === 1) state.optionIndex = Math.min(Math.max(0, state.options.length - 1), state.optionIndex + 1);
    else if (key.name === 'return' || key.name === 'enter') {
      if (state.focus === 3) return this.sendRegistrationCode();
      if (state.focus === 4) return this.register();
      state.focus = Math.min(4, state.focus + 1);
    } else if (str === 'c' && state.focus === 3) return this.sendRegistrationCode();
    else if (str === 'r' && state.focus === 4) return this.register();
    else if (key.name === 'backspace') {
      const field = ['name', null, 'phone', 'code', 'password'][state.focus];
      if (field) state[field] = state[field].slice(0, -1);
    } else if (key.ctrl && key.name === 'u') {
      const field = ['name', null, 'phone', 'code', 'password'][state.focus];
      if (field) state[field] = '';
    } else if (str && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f-\x9f]/.test(str)) {
      const field = ['name', null, 'phone', 'code', 'password'][state.focus];
      const limit = { name: 5, phone: 11, code: 6, password: 16 }[field];
      if (field && state[field].length < limit && (field === 'name' || field === 'password' || /^\d+$/.test(str))) state[field] += str;
    }
  }

  async sendRecoveryCode(approved = false) {
    const state = this.recovery, phone = state.phone.trim();
    if (!validPhone(phone)) { this.message = '请输入有效手机号'; return; }
    if (state.codeUncertain) { this.message = '验证码发送结果未知，请勿重试；请先确认短信或联系服务方'; return; }
    if (state.countdownUntil > this.now()) { this.message = `请等待 ${Math.ceil((state.countdownUntil - this.now()) / 1000)} 秒后再申请验证码`; return; }
    if (!approved) { this.confirm = { type: 'recovery-code' }; this.message = `确认向手机号 ${phone} 发送短信验证码？可能触发服务端限流，按 y 确认 / n 取消`; return; }
    this.confirm = false; this.busy = true; this.onChange();
    try {
      const account = await this.client.request('/base/account/check/', { publicApi: true, params: { username: phone, user_type: 2 } });
      if (Number(account?.status) === 2) throw new Error('该手机号尚未注册');
      try { await this.client.request('/base/account/get_check_code/', { publicApi: true, params: { phone }, writeIntent: true }); }
      catch (error) { if (error.uncertain) state.codeUncertain = true; throw error; }
      state.countdownUntil = this.now() + 60000;
      this.message = '验证码已请求发送；60 秒内不可重复申请';
    } catch (error) { this.message = error.message; }
    finally { this.busy = false; this.onChange(); }
  }

  async resetPassword(approved = false) {
    const state = this.recovery, phone = state.phone.trim(), code = state.code.trim();
    if (!validPhone(phone) || !/^\d+$/.test(code) || !state.password || state.password.length < 6 || state.password.length > 16) { this.message = '请检查手机号、数字验证码及 6–16 位新密码'; return; }
    if (state.resetUncertain) { this.message = '密码重置结果未知，请勿重试；请先用新密码尝试登录或联系服务方'; return; }
    if (!approved) { this.confirm = { type: 'recovery-reset' }; this.message = `确认重置手机号 ${phone} 的账户密码？按 y 确认 / n 取消`; return; }
    this.confirm = false; this.busy = true; this.onChange();
    try {
      const result = await this.client.request('/base/account/reset_psw/', { publicApi: true, body: { username: phone, password: state.password, code }, writeIntent: true });
      if (Number(result?.status) === 2) { this.message = '验证码错误，请核对后再操作'; return; }
      this.mode = 0; this.focus = 0; this.values.username = phone; this.values.password = ''; this.recovery = { phone, code: '', password: '', focus: 0, countdownUntil: 0, codeUncertain: false, resetUncertain: false };
      this.message = '密码已重置，请使用新密码登录';
    } catch (error) { if (error.uncertain) state.resetUncertain = true; this.message = error.message; }
    finally { this.busy = false; this.onChange(); }
  }

  async mouse(event) {
    if (event.action !== 'click') return;
    const hit = this.hits.find(h => event.x >= h.x && event.x < h.x + h.w && event.y >= h.y && event.y < h.y + h.h);
    if (!hit) return;
    if (hit.action === 'exit') { this.close(); return; }
    if (this.busy && this.mode !== 3) return;
    if (hit.action === 'mode') this.setMode(hit.data);
    if (hit.action === 'field') this.focus = hit.data;
    if (hit.action === 'recovery-field') { this.recovery.focus = hit.data; return; }
    if (hit.action === 'registration-field') { this.registration.focus = hit.data; if (hit.data === 1 && this.registration.options.length) this.registration.optionIndex = (this.registration.optionIndex + 1) % this.registration.options.length; return; }
    if (hit.action === 'submit') await this.submit();
    if (hit.action === 'recovery-code') await this.sendRecoveryCode();
    if (hit.action === 'recovery-reset') await this.resetPassword();
    if (hit.action === 'registration-code') await this.sendRegistrationCode();
    if (hit.action === 'registration-submit') await this.register();
    if (hit.action === 'qr') this.createQR();
    if (hit.action === 'confirm') {
      if (this.confirm?.type === 'recovery-code') await this.sendRecoveryCode(true);
      else if (this.confirm?.type === 'recovery-reset') await this.resetPassword(true);
      else if (this.confirm?.type === 'registration-code') await this.sendRegistrationCode(true);
      else if (this.confirm?.type === 'registration-submit') await this.register(true);
      else await this.submit(true);
    }
    if (hit.action === 'cancel') this.confirm = false;
    if (hit.action === 'theme') this.theme = this.theme === 'dark' ? 'light' : 'dark';
  }

  render(width = 100, height = 32) {
    this.hits = [];
    const t = themes[this.theme], c = new Canvas(width, height, t);
    const button = (x, y, text, action, data) => {
      const shown = clip(text, c.width - x - 1);
      c.text(x, y, shown, t.accent);
      this.hits.push({ x, y, w: textWidth(shown), h: 1, action, data });
    };
    if (width < 64 || height < 24) {
      c.text(1, 1, '登录界面至少需要 64 列 × 24 行；Esc 退出。', t.accent);
      return c.output();
    }
    const boxWidth = Math.min(88, width - 4), x = Math.floor((c.width - boxWidth) / 2);
    c.box(x, 1, boxWidth, height - 3, '5G 高效课堂 · 登录');
    let tabX = x + 3, tabY = 4;
    MODES.forEach((mode, index) => {
      const label = `${index === this.mode ? '›' : ' '} ${mode}`;
      const labelWidth = textWidth(label);
      if (tabX > x + 3 && tabX + labelWidth > x + boxWidth - 3) { tabX = x + 3; tabY++; }
      button(tabX, tabY, label, 'mode', index);
      tabX += labelWidth + 1;
    });
    c.text(x + 3, 6, '真实 API · 登录令牌安全保存 · 支持鼠标 / Tab / F1–F6', t.dim, null, false, boxWidth - 6);
    if (this.mode === 4) {
      const fields = [
        { key: 'phone', label: '手机号', secret: false },
        { key: 'code', label: '短信验证码', secret: false },
        { key: 'password', label: '新密码（6–16 位）', secret: true },
      ];
      fields.forEach((field, index) => {
        const y = 9 + index * 3, active = this.recovery.focus === index;
        c.text(x + 3, y - 1, field.label, t.dim);
        c.fill(x + 3, y, boxWidth - 6, 1, active ? t.select : t.raised);
        const value = field.secret ? '*'.repeat(this.recovery[field.key].length) : this.recovery[field.key];
        c.text(x + 4, y, `${active ? '›' : ' '} ${value.slice(-(boxWidth - 12))}${active ? '▏' : ''}`, active ? t.accent : t.fg, null, false, boxWidth - 8);
        this.hits.push({ x: x + 3, y, w: boxWidth - 6, h: 1, action: 'recovery-field', data: index });
      });
      const seconds = Math.max(0, Math.ceil((this.recovery.countdownUntil - this.now()) / 1000));
      button(x + 3, height - 5, seconds ? `[等待 ${seconds}s]` : '[发送验证码]', 'recovery-code');
      button(x + 25, height - 5, '[重置密码]', 'recovery-reset');
    } else if (this.mode === 5) {
      const state = this.registration;
      const fields = [
        { key: 'name', label: '姓名（最多 5 个中文）' },
        { key: 'option', label: '学科 / 年级（↑↓ 选择）' },
        { key: 'phone', label: '手机号' },
        { key: 'code', label: '短信验证码' },
        { key: 'password', label: '密码（6–16 位）', secret: true },
      ];
      fields.forEach((field, index) => {
        const y = 8 + index * 2, active = state.focus === index;
        const value = field.key === 'option' ? (state.options[state.optionIndex] ? `${state.options[state.optionIndex].subjectName} / ${state.options[state.optionIndex].gradeName}` : '加载中或无可选项') : field.secret ? '*'.repeat(state[field.key].length) : state[field.key];
        c.text(x + 3, y - 1, field.label, t.dim, null, false, boxWidth - 6);
        c.fill(x + 3, y, boxWidth - 6, 1, active ? t.select : t.raised);
        c.text(x + 4, y, `${active ? '›' : ' '} ${value}`, active ? t.accent : t.fg, null, false, boxWidth - 8);
        this.hits.push({ x: x + 3, y, w: boxWidth - 6, h: 1, action: 'registration-field', data: index });
      });
      const seconds = Math.max(0, Math.ceil((state.countdownUntil - this.now()) / 1000));
      button(x + 3, height - 5, seconds ? `[等待 ${seconds}s]` : '[发送验证码]', 'registration-code');
      button(x + 23, height - 5, '[确认注册]', 'registration-submit');
    } else if (this.mode === 3) {
      if (this.qr && this.now() < this.qr.expires && !this.qr.failed) {
        const size = this.qr.modules.size, margin = 4, qrWidth = size + margin * 2;
        const qrHeight = Math.ceil(qrWidth / 2), qx = Math.floor((c.width - qrWidth) / 2);
        if (height >= qrHeight + 18 && boxWidth >= qrWidth + 4) {
          const bit = (col, row) => col >= margin && row >= margin && col < size + margin && row < size + margin && this.qr.modules.get(row - margin, col - margin);
          for (let row = 0; row < qrWidth; row += 2) {
            for (let col = 0; col < qrWidth; col++) {
              const top = bit(col, row), bottom = bit(col, row + 1);
              c.text(qx + col, 8 + row / 2, top ? (bottom ? '█' : '▀') : (bottom ? '▄' : ' '), '000000', 'ffffff');
            }
          }
        } else c.text(x + 3, 9, `显示完整二维码需要至少 ${qrHeight + 18} 行，请放大窗口。`, t.amber, null, false, boxWidth - 6);
        c.text(x + 3, height - 7, `教师 APP 扫码 · 剩余 ${Math.max(0, Math.ceil((this.qr.expires - this.now()) / 1000))} 秒`, t.good);
      } else c.text(x + 3, 10, '点击生成二维码，再使用教师 APP 扫码授权。', t.dim, null, false, boxWidth - 6);
      button(x + 3, height - 5, this.qr ? '[刷新二维码]' : '[生成二维码]', 'qr');
    } else {
      FIELDS[this.mode].forEach((field, index) => {
        const y = 9 + index * 4, active = this.focus === index;
        c.text(x + 3, y - 1, field.label, t.dim);
        c.fill(x + 3, y, boxWidth - 6, 1, active ? t.select : t.raised);
        const raw = field.secret ? '*'.repeat(Math.min(100, this.values[field.key].length)) : this.values[field.key];
        c.text(x + 4, y, `${active ? '›' : ' '} ${raw.slice(-(boxWidth - 12))}${active ? '▏' : ''}`, active ? t.accent : t.fg, null, false, boxWidth - 8);
        this.hits.push({ x: x + 3, y, w: boxWidth - 6, h: 1, action: 'field', data: index });
      });
      button(x + 3, height - 5, '[继续登录]', 'submit');
    }
    c.text(x + 3, height - 9, this.busy ? '正在请求，请稍候…' : this.message, t.amber, null, false, boxWidth - 6);
    button(x + boxWidth - 22, height - 5, '[主题]', 'theme');
    button(x + boxWidth - 12, height - 5, '[退出]', 'exit');
    if (this.confirm) {
      this.hits = [];
      const w = Math.min(64, width - 6), dx = Math.floor((c.width - w) / 2), dy = Math.floor((c.height - 9) / 2);
      const recoveryCode = this.confirm?.type === 'recovery-code';
      const recoveryReset = this.confirm?.type === 'recovery-reset';
      const registrationCode = this.confirm?.type === 'registration-code';
      const registrationSubmit = this.confirm?.type === 'registration-submit';
      c.box(dx, dy, w, 9, recoveryCode || registrationCode ? '确认发送验证码' : recoveryReset ? '确认重置密码' : registrationSubmit ? '确认注册账号' : '确认登录');
      const registerOption = this.registration.options[this.registration.optionIndex];
      c.text(dx + 3, dy + 3, recoveryCode ? `将向 ${this.recovery.phone} 发送短信，注意账号本人授权。` : registrationCode ? `将向 ${this.registration.phone} 发送注册验证码。` : recoveryReset ? `将重置手机号 ${this.recovery.phone} 对应账户密码。` : registrationSubmit ? `注册 ${this.registration.name} · ${registerOption?.subjectName || '学科未选'}/${registerOption?.gradeName || '年级未选'} · ${this.registration.phone}。` : '登录或兑换会话可能影响其他设备登录。', t.amber, null, false, w - 6);
      c.text(dx + 3, dy + 4, recoveryCode || registrationCode ? '发送后将开始 60 秒冷却；结果未知时不会重试。' : recoveryReset || registrationSubmit ? '确认后立即提交；结果未知时不会重试。' : '确认后将向真实认证接口提交凭据。', t.dim, null, false, w - 6);
      button(dx + 3, dy + 6, '[y] 确认', 'confirm');
      button(dx + 18, dy + 6, '[n / Esc] 取消', 'cancel');
    }
    return c.output();
  }
}

function authenticate(client) {
  return new Promise((resolve, reject) => {
    const app = new LoginApp(client), wasRaw = process.stdin.isRaw;
    let stopped = false;
    const finish = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      input.keyboard.removeListener('keypress', onKey);
      input.close();
      process.stdout.removeListener('resize', draw);
      process.removeListener('SIGTERM', onTerm);
      process.removeListener('SIGINT', onCancel);
      process.stdin.setRawMode(Boolean(wasRaw));
      process.stdin.pause();
      process.stdout.write(`${DISABLE_PASTE}${DISABLE_MOUSE}\x1b[0m\x1b[?25h\x1b[?1049l`);
      const success = app.done;
      app.close();
      if (success) resolve(client); else reject(new Error('已取消登录'));
    };
    const draw = () => {
      if (stopped) return;
      if (app.done || app.closed) return finish();
      process.stdout.write(`\x1b[H${app.render(process.stdout.columns, process.stdout.rows)}\x1b[J`);
    };
    const onKey = async (str, key) => { await app.handle(str, key); draw(); };
    const onCancel = () => { app.close(); finish(); };
    const onTerm = () => { process.exitCode = 143; onCancel(); };
    const input = mouseInput(process.stdin, async event => { await app.mouse(event); draw(); }, text => { app.paste(text); draw(); });
    readline.emitKeypressEvents(input.keyboard);
    input.keyboard.on('keypress', onKey);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdout.write(`\x1b[?1049h\x1b[?25l\x1b[2J${ENABLE_MOUSE}${ENABLE_PASTE}`);
    process.stdout.on('resize', draw);
    process.once('SIGTERM', onTerm);
    process.once('SIGINT', onCancel);
    app.onChange = draw;
    const timer = setInterval(() => { app.tick().then(draw); }, 500);
    draw();
  });
}

module.exports = { authenticate, LoginApp };
