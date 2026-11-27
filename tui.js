#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

const readline = require('node:readline');
const { render, clip } = require('./ui');
const { ApiClient, RealStore } = require('./api');
const { authenticate } = require('./login');
const { loadSession, saveSession, clearSession } = require('./session-store');
const apiCatalog = require('./api-catalog.json').entries;
const { mouseInput, ENABLE_MOUSE, DISABLE_MOUSE } = require('./mouse');

const signed = value => value >= 0 ? `+${value}` : String(value);

class App {
  constructor(store) {
    this.store = store;
    this.live = store instanceof RealStore;
    this.busy = false;
    this.onChange = () => {};
    this.theme = 'dark';
    this.classIndex = 0;
    this.subjectIndex = 0;
    this.cursor = 0;
    this.selected = new Set();
    this.history = false;
    this.historyOffset = 0;
    this.pending = null;
    this.input = null;
    this.message = this.live ? '真实 API · 本周评分 · 按 r 刷新' : '测试数据';
    this.page = 'score';
    this.catalogIndex = 0;
    this.catalogFilter = '';
    this.catalogResult = '';
  }

  get className() { return [...this.store.classes.keys()][this.classIndex]; }
  get subject() { return this.store.subjects[this.subjectIndex] || '暂无学科'; }
  get students() { return this.store.classes.get(this.className) || []; }

  prepare(delta) {
    if (!this.students.length || (this.live && (!this.store.loaded || this.store.client.expired || this.store.uncertain))) {
      this.message = '当前无法评分，请检查登录状态、加载结果及上次提交结果。';
      return;
    }
    this.pending = { ids: this.selected.size ? new Set(this.selected) : new Set([this.students[this.cursor].id]), delta };
  }

  chooseClass(index) {
    if (index < 0 || index >= this.store.classes.size || index === this.classIndex) return true;
    this.classIndex = index;
    this.cursor = 0;
    this.selected.clear();
    this.history = false;
    this.historyOffset = 0;
    if (this.live) return this.refresh(true);
    return true;
  }

  chooseSubject(index) {
    if (index < 0 || index >= this.store.subjects.length || index === this.subjectIndex) return true;
    this.subjectIndex = index;
    this.selected.clear();
    this.history = false;
    this.historyOffset = 0;
    if (this.live) return this.refresh();
    return true;
  }

  mouse(event) {
    if (this.busy) return true;
    const contains = r => r && event.x >= r.x && event.x < r.x + r.w && event.y >= r.y && event.y < r.y + r.h;
    if (event.action !== 'click') {
      if (this.pending || this.input !== null) return true;
      const step = event.action === 'up' ? -1 : 1;
      if (contains(this.classRegion)) return this.chooseClass(Math.max(0, Math.min(this.store.classes.size - 1, this.classIndex + step)));
      if (contains(this.subjectRegion)) return this.chooseSubject(Math.max(0, Math.min(this.store.subjects.length - 1, this.subjectIndex + step)));
      if (contains(this.tableRegion)) {
        if (this.history) this.historyOffset = Math.max(0, Math.min(Math.max(0, this.store.records.length - this.tableRegion.h), this.historyOffset + step * 3));
        else this.cursor = Math.max(0, Math.min(Math.max(0, this.students.length - 1), this.cursor + step * 3));
      }
      return true;
    }
    const target = (this.hits || []).slice().reverse().find(contains);
    if (!target) return true;
    const { action, data } = target;
    if (action === 'confirm') return this.handle('y');
    if (action === 'cancel') return this.handle('', { name: 'escape' });
    if (action === 'continue') return this.handle('', { name: 'return' });
    if (this.pending || this.input !== null) return true;
    if (action === 'key') return this.handle(data, data === 'tab' ? { name: 'tab' } : {});
    if (action === 'class') return this.chooseClass(data);
    if (action === 'subject') return this.chooseSubject(data);
    if (action === 'student' || action === 'check') {
      this.cursor = data;
      if (action === 'check') return this.handle(' ');
    }
    if (action === 'list') { this.page = 'score'; this.history = false; }
    if (action === 'history' && !this.history) return this.handle('h');
    return true;
  }

  handle(str, key = {}) {
    if (key.ctrl && key.name === 'c') return false;
    if (this.busy) return !['q', 'Q'].includes(str);
    if (this.pending) {
      if (str === 'y' || str === 'Y') {
        const { ids, delta } = this.pending;
        if (this.live) return this.submit();
        const count = this.store.apply(this.className, this.subject, ids, delta);
        this.message = `演示评分完成：${count} 人，每人 ${signed(delta)} 分。按 h 查看记录。`;
        this.pending = null;
      } else if (str === 'n' || str === 'N' || key.name === 'escape') {
        this.pending = null;
        this.message = '已取消本次评分。';
      }
      return true;
    }
    if (this.input !== null) {
      if (key.name === 'escape') this.input = null;
      else if (key.name === 'return' || key.name === 'enter') {
        const delta = Number(this.input);
        this.input = null;
        if (!Number.isInteger(delta) || !delta || Math.abs(delta) > 999) this.message = '请输入 -999 到 999 之间的非零整数。';
        else this.prepare(delta);
      } else if (key.name === 'backspace') this.input = this.input.slice(0, -1);
      else if (this.input.length < 4 && (/^[0-9]$/.test(str || '') || (str === '-' && !this.input))) this.input += str;
      return true;
    }
    if (str === 'q' || str === 'Q') return false;
    if (str === 'b' && this.page !== 'score') { this.page = 'score'; this.message = '返回学生评分'; return true; }
    if (str === 'w' && this.live) { this.page = 'workspace'; this.message = '只读接口工作台 · ↑↓ 选择 · Enter 执行'; return true; }
    if (this.page === 'workspace') {
      const visible = apiCatalog.filter(e => !this.catalogFilter || `${e.id} ${e.module} ${e.template}`.toLowerCase().includes(this.catalogFilter.toLowerCase()));
      if (key.name === 'down' || str === 'j') this.catalogIndex = Math.min(Math.max(0, visible.length - 1), this.catalogIndex + 1);
      else if (key.name === 'up' || str === 'k') this.catalogIndex = Math.max(0, this.catalogIndex - 1);
      else if (key.name === 'return' || key.name === 'enter') {
        const entry = visible[this.catalogIndex];
        if (!entry) this.message = '目录中没有可选接口';
        else if (entry.methods?.length !== 1 || entry.methods[0] !== 'GET' || entry.risk !== 'read' || !['teacher', 'public'].includes(entry.origin) || /\{[^}]+\}/.test(entry.template)) this.message = `${entry.id} · 只读/参数/请求模式未满足安全执行条件`;
        else return this.operation(async () => { const data = await this.store.client.catalogRequest(entry); this.catalogResult = JSON.stringify(data, null, 2).slice(0, 5000); this.message = `${entry.id} · 只读请求完成`; });
      } else if (str === '/' ) { this.catalogFilter = ''; this.catalogIndex = 0; this.message = '目录筛选已清空'; }
      return true;
    }
    if (str === 'r' && this.live) return this.refresh();
    if (str === 't') this.theme = this.theme === 'dark' ? 'light' : 'dark';
    else if (str === 'c') {
      this.historyOffset = 0;
      this.classIndex = (this.classIndex + 1) % Math.max(1, this.store.classes.size);
      this.cursor = 0;
      this.selected.clear();
      if (this.live) return this.refresh(true);
    } else if (key.name === 'tab') {
      this.subjectIndex = (this.subjectIndex + 1) % Math.max(1, this.store.subjects.length);
      this.selected.clear();
      if (this.live) return this.refresh();
    } else if (str === 'h') {
      this.historyOffset = 0;
      this.history = !this.history;
      if (this.live && this.history) return this.loadHistory();
    }
    else if (!this.history && this.students.length) {
      if (key.name === 'down' || str === 'j') this.cursor = (this.cursor + 1) % this.students.length;
      else if (key.name === 'up' || str === 'k') this.cursor = (this.cursor - 1 + this.students.length) % this.students.length;
      else if (str === ' ') {
        const id = this.students[this.cursor].id;
        if (this.selected.has(id)) this.selected.delete(id); else this.selected.add(id);
      } else if (str === 'a') this.selected = this.selected.size === this.students.length ? new Set() : new Set(this.students.map(s => s.id));
      else if (['+', '=', '-', '2', '3'].includes(str)) this.prepare({ '+': 1, '=': 1, '-': -1, '2': 2, '3': 3 }[str]);
      else if (str === 's') this.input = '';
    }
    return true;
  }

  async operation(action) {
    this.busy = true;
    this.onChange();
    try { await action(); }
    catch (error) { this.message = error.message; }
    finally { this.busy = false; this.onChange(); }
    return true;
  }

  async refresh(newClass = false) {
    return this.operation(async () => {
      this.store.loaded = false;
      this.history = false;
      this.selected.clear();
      this.cursor = 0;
      this.message = '正在读取真实 API…';
      if (newClass || !this.store.subjects.length) {
        this.subjectIndex = 0;
        this.store.subjects = [];
        await this.store.loadSubjects(this.className);
      }
      if (!this.className || !this.store.subjects.length) {
        this.message = '当前账号暂无班级或可用学科。';
        return;
      }
      await this.store.load(this.className, this.subject);
      this.message = '真实 API · 本周评分已更新 · h 查看光标学生明细';
    });
  }

  async loadHistory() {
    const student = this.students[this.cursor];
    if (!student || !this.store.loaded) {
      this.history = false;
      this.message = '请先加载并选择学生。';
      return true;
    }
    return this.operation(async () => {
      await this.store.detail(this.className, this.subject, student);
      this.message = `${student.name} · 本周服务端评分明细`;
    });
  }

  async submit() {
    const { ids, delta } = this.pending;
    this.pending = null;
    return this.operation(async () => {
      this.message = '正在提交真实评分，请勿重复操作…';
      const count = await this.store.apply(this.className, this.subject, ids, delta);
      this.message = `服务端已确认：${count} 人，每人 ${signed(delta)} 分。`;
      try { await this.store.load(this.className, this.subject); }
      catch { this.message += ' 列表刷新失败，请按 r 重新读取；请勿重复提交。'; }
    });
  }

  render(width = 100, height = 30) {
    return render(this, width, height);
  }
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('请在交互终端运行：node tui.js');
    process.exitCode = 1;
    return;
  }
  let store;
  try {
    let session = process.env.FIVEG_SESSIONID && process.env.FIVEG_UID
      ? { uid: process.env.FIVEG_UID, sessionid: process.env.FIVEG_SESSIONID, uuid: process.env.FIVEG_UUID }
      : await loadSession();
    let client = new ApiClient({ ...session, sessionInvalidHandler: () => clearSession().catch(() => {}) });
    if (session) {
      try {
        const info = await client.request('/tea/test/teaching/tea/info/');
        if (!info?.id) throw new Error('教师信息缺少学校 ID');
        client.schoolId = info.id;
      } catch (error) {
        if (!client.expired) throw error;
        await clearSession();
        client = new ApiClient({ uuid: process.env.FIVEG_UUID, sessionInvalidHandler: () => clearSession().catch(() => {}) });
        session = null;
      }
    }
    if (!session) client = await authenticate(client);
    client.sessionInvalidHandler = () => clearSession().catch(() => {});
    await saveSession(client);
    store = new RealStore(client);
    await store.initialize();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }
  const app = new App(store);
  const wasRaw = process.stdin.isRaw;
  let stopped = false;
  const draw = () => !stopped && process.stdout.write(`\x1b[H${app.render(process.stdout.columns, process.stdout.rows)}\x1b[J`);
  const stop = () => {
    if (stopped) return;
    stopped = true;
    input.keyboard.removeListener('keypress', onKey);
    input.close();
    process.stdout.removeListener('resize', draw);
    process.stdin.setRawMode(Boolean(wasRaw));
    process.stdin.pause();
    process.stdout.write(`${DISABLE_MOUSE}\x1b[0m\x1b[?25h\x1b[?1049l`);
  };
  const onKey = async (str, key) => {
    try {
      if (!await app.handle(str, key)) stop(); else draw();
    } catch (error) {
      stop();
      console.error(error);
      process.exitCode = 1;
    }
  };
  const input = mouseInput(process.stdin, async event => {
    if (stopped) return;
    try {
      if (!await app.mouse(event)) stop(); else draw();
    } catch (error) {
      stop();
      console.error(error.message);
      process.exitCode = 1;
    }
  });
  readline.emitKeypressEvents(input.keyboard);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdout.write(`\x1b[?1049h\x1b[?25l\x1b[2J${ENABLE_MOUSE}`);
  input.keyboard.on('keypress', onKey);
  process.stdout.on('resize', draw);
  process.once('SIGTERM', () => { stop(); process.exitCode = 143; });
  process.once('SIGINT', stop);
  process.once('exit', stop);
  app.onChange = draw;
  draw();
  await app.refresh(true);
}

if (require.main === module) main();
module.exports = { App, clip };
