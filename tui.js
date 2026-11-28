#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

const readline = require('node:readline');
const { render, clip } = require('./ui');
const { ApiClient, RealStore } = require('./api');
const { authenticate } = require('./login');
const sessionStore = require('./session-store');
const { loadSession, saveSession, clearSession, loadAccounts, saveAccount, activateAccount, removeAccount } = sessionStore;
const apiCatalog = require('./api-catalog.json').entries;
const { FeatureStore } = require('./features');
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
    this.classroomSelection = null;
    this.classroomContext = null;
    // 课堂工作台视图：students 在线名册 / content 课堂内容（讲义、作业、考试、权限）
    this.classroomView = 'students';
    this.classroomContentTab = 'handouts';
    this.confirmAction = null;
    this.message = this.live ? '真实 API · 本周评分 · 按 r 刷新' : '测试数据';
    this.page = 'score';
    this.catalogIndex = 0;
    this.catalogFilter = '';
    this.catalogResult = '';
    this.features = this.live ? new FeatureStore(store.client) : null;
    this.featurePage = 'classes';
    this.featureTabs = ['classes', 'evaluation', 'classroom'];
    this.featureIndex = 0;
    this.featureClassIndex = 0;
    this.featureClassIndex = 0;
    this.featureType = 'student';
    this.evalKeyword = '';
    this.evalSortIndex = 0;
    this.featureDetail = false;
    this.browsePage = 'handouts';
    this.browseIndex = 0;
    // 讲义编辑流：handoutEdit 为编辑表单状态，handoutDetail 为只读详情
    this.handoutEdit = null;
    this.handoutDetail = null;
    // 讲义列表筛选（对应网页版左栏章节 + 状态）：null 表示沿用当前教材章节
    this.handoutCatalogId = null;
    this.handoutCatalogName = '';
    this.handoutStatus = 2;
    this.handoutPage = 1;
    this.handoutPerPage = 12;
    this.handoutChapterPicker = null;
    this.handoutPicker = null;
    // 发送讲义对话框：type 1 按班级 / 2 按小组 / 3 按学生，对应网页 send_dialog。
    this.handoutSendPicker = null;
    // 复制/移动讲义：网页 catalog-dialog，先选教材再选章节，type 2 复制 / 1 移动。
    this.handoutCatalogDialog = null;
    // 分享给老师：网页 share_to_teacher，按年级列出教师并多选。
    this.handoutSharePicker = null;
    // 查看结果：网页 handouts_result，按班级列出学生分数与提交情况。
    this.handoutResultView = null;
    // 账号切换：本机保存的多个登录账号，U 打开；添加账号会进入登录界面。
    this.accountPicker = null;
    this.exitOutcome = null;
    this.clientFactory = account => new ApiClient({
      uid: account.uid, sessionid: account.sessionid, uuid: account.uuid,
    });
    this.accountsApi = { loadAccounts, saveAccount, activateAccount, removeAccount };
    this.currentAccountUid = store.client?.uid ? String(store.client.uid) : '';
  }

  // 切换账号后整体重装会话：新的 ApiClient 已通过 tea/info 校验，这里替换数据源并清空页面状态。
  installSession(store, info, uid) {
    this.store = store;
    this.live = true;
    this.features = new FeatureStore(store.client);
    this.currentAccountUid = String(uid || store.client?.uid || '');
    this.page = 'score';
    this.history = false;
    this.historyOffset = 0;
    this.pending = null;
    this.input = null;
    this.confirmAction = null;
    this.classIndex = 0;
    this.subjectIndex = 0;
    this.cursor = 0;
    this.selected.clear();
    this.featurePage = 'classes';
    this.featureIndex = 0;
    this.featureClassIndex = 0;
    this.featureDetail = false;
    this.evalSortIndex = 0;
    this.browsePage = 'handouts';
    this.browseIndex = 0;
    this.handoutCatalogId = null;
    this.handoutCatalogName = '';
    this.handoutStatus = 2;
    this.handoutPage = 1;
    this.clearHandoutFlow();
    this.message = `已切换到 ${info?.tea_name || store.user || this.currentAccountUid}`;
  }

  async openAccountPicker() {
    return this.operation(async () => {
      const state = await this.accountsApi.loadAccounts();
      if (!state.accounts.length) { this.message = '本机暂无已保存账号，按 U 后先登录一次'; return; }
      const index = Math.max(0, state.accounts.findIndex(item => item.uid === state.active));
      this.accountPicker = { items: state.accounts, active: state.active, index };
      this.message = '按 Enter 立即切换，无需重新输入密码';
    });
  }

  handleAccountPicker(str, key = {}) {
    const picker = this.accountPicker;
    if (!picker) return true;
    if (key.name === 'escape' || str === 'b') { this.accountPicker = null; this.message = '已关闭账号面板'; return true; }
    if (key.name === 'up' || str === 'k') { picker.index = Math.max(0, picker.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { picker.index = Math.min(picker.items.length - 1, picker.index + 1); return true; }
    if (str === 'a') {
      // 添加账号需要交互登录：先交回终端，主循环登录成功后会带着新会话重新进入。
      this.accountPicker = null;
      this.exitOutcome = { type: 'login' };
      return false;
    }
    if (str === 'd') {
      const item = picker.items[picker.index];
      if (!item) return true;
      if (item.uid === this.currentAccountUid) { this.message = '不能移除当前登录账号，请先切换到其他账号'; return true; }
      this.confirmAction = { type: 'account-remove', uid: item.uid, name: item.name || item.uid };
      this.message = `确认从本机移除账号「${item.name || item.uid}」？仅删除本机保存的令牌，按 y 确认 / n 取消`;
      return true;
    }
    if (key.name === 'return' || key.name === 'enter') {
      const item = picker.items[picker.index];
      if (item) return this.switchAccount(item.uid);
    }
    return true;
  }

  async switchAccount(uid) {
    const picker = this.accountPicker;
    const account = picker?.items.find(item => item.uid === String(uid));
    if (!account) { this.message = '账号已不在本机列表中'; return true; }
    if (String(uid) === this.currentAccountUid) { this.accountPicker = null; this.message = '已是当前账号'; return true; }
    let switched = false;
    await this.operation(async () => {
      const client = this.clientFactory(account);
      let info;
      try { info = await client.request('/tea/test/teaching/tea/info/'); }
      catch (error) {
        // 该账号令牌失效时只影响它自己，不动当前会话；提示用户重新登录该账号。
        if (client.expired) throw new Error(`账号「${account.name || account.uid}」登录已失效，请按 a 重新登录后再切换`);
        throw error;
      }
      if (!info?.id) throw new Error('教师信息缺少学校 ID');
      client.schoolId = info.id;
      client.sessionInvalidHandler = () => clearSession().catch(() => {});
      const store = new RealStore(client);
      await store.initialize();
      await this.accountsApi.saveAccount({ ...account, name: info.tea_name || account.name, schoolName: info.name || account.schoolName });
      await this.accountsApi.activateAccount(account.uid);
      this.installSession(store, info, account.uid);
      this.accountPicker = null;
      switched = true;
    });
    if (!switched) return true;
    await this.refresh(true);
    this.message = `已切换到 ${this.store.user || account.uid}`;
    return true;
  }

  async reloadAccountPicker() {
    const state = await this.accountsApi.loadAccounts();
    this.accountPicker = {
      items: state.accounts,
      active: state.active,
      index: Math.min(this.accountPicker?.index ?? 0, Math.max(0, state.accounts.length - 1)),
    };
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
    // 账号面板在任何页面之上：先匹配其命中区，再走页面路由。
    if (this.accountPicker) {
      if (event.action !== 'click') return true;
      const hit = (this.hits || []).slice().reverse().find(r => event.x >= r.x && event.x < r.x + r.w && event.y >= r.y && event.y < r.y + r.h);
      if (this.confirmAction) {
        if (hit?.action === 'confirm-action') return this.handle('y');
        if (hit?.action === 'cancel-action') return this.handle('n');
        return true;
      }
      if (hit?.action === 'account-row') {
        const item = this.accountPicker.items[hit.data];
        if (!item) return true;
        this.accountPicker.index = hit.data;
        return this.switchAccount(item.uid);
      }
      if (hit?.action === 'account-key') return this.handleAccountPicker(hit.data, {});
      return true;
    }
    if (this.page === 'browse') {
      if (this.busy) return true;
      if (this.confirmAction) {
        if (event.action !== 'click') return true;
        const actionHit = (this.hits || []).slice().reverse().find(r => event.x >= r.x && event.x < r.x + r.w && event.y >= r.y && event.y < r.y + r.h);
        if (actionHit?.action === 'confirm-action') return this.handle('y');
        if (actionHit?.action === 'cancel-action') return this.handle('n');
        return true;
      }
      if (event.action !== 'click') return true;
      const hit = (this.hits || []).slice().reverse().find(r => event.x >= r.x && event.x < r.x + r.w && event.y >= r.y && event.y < r.y + r.h);
      if (hit?.action === 'browse-tab') { this.browsePage = hit.data; return this.loadBrowsePage(); }
      // 讲义覆盖层（表单/详情/选择器）打开时，标题行按钮不生效，避免误刷新冲掉输入。
      if (this.handoutEdit || this.handoutDetail || this.handoutChapterPicker || this.handoutSendPicker
        || this.handoutCatalogDialog || this.handoutSharePicker || this.handoutResultView) {
        if (['browse-key', 'browse-back'].includes(hit?.action)) return true;
      }
      if (hit?.action === 'handout-result-row') {
        if (!this.handoutResultView) return true;
        this.handoutResultView.index = hit.data;
        return true;
      }
      if (hit?.action === 'handout-result-class') {
        const view = this.handoutResultView;
        if (!view || hit.data === view.classIndex) return true;
        return this.operation(async () => {
          view.classIndex = hit.data;
          view.index = 0;
          const cls = view.classes[view.classIndex];
          const empty = await this.fetchHandoutResult(view, cls);
          this.message = `${view.handoutName} · ${cls.name} · ${empty ? '无答题记录' : `${(view.result.stu_list || []).length} 名学生`}`;
        });
      }
      if (hit?.action === 'handout-share-row') {
        if (!this.handoutSharePicker) return true;
        this.handoutSharePicker.index = hit.data;
        return this.handleHandoutShare(' ', {});
      }
      if (hit?.action === 'handout-share-submit') {
        if (!this.handoutSharePicker) return true;
        return this.handleHandoutShare('', { name: 'return' });
      }
      if (hit?.action === 'handout-catalog-row') {
        const dialog = this.handoutCatalogDialog;
        if (!dialog) return true;
        if (dialog.step === 'book') dialog.bookIndex = hit.data;
        else dialog.chapterIndex = hit.data;
        return true;
      }
      if (hit?.action === 'handout-catalog-pick') {
        const dialog = this.handoutCatalogDialog;
        if (!dialog) return true;
        if (hit.data.step === 'book') {
          dialog.bookIndex = hit.data.index;
          return this.handleHandoutCatalog('', { name: 'return' });
        }
        dialog.chapterIndex = hit.data.index;
        return this.handleHandoutCatalog('', { name: 'return' });
      }
      if (hit?.action === 'handout-chapter') {
        if (!this.handoutChapterPicker) return true;
        this.handoutChapterPicker.index = hit.data;
        return this.handleHandoutChapterPicker('', { name: 'return' });
      }
      if (hit?.action === 'handout-resource') {
        if (!this.handoutPicker) return true;
        this.handoutPicker.index = hit.data;
        return this.handleHandoutPicker(' ', {});
      }
      if (hit?.action === 'handout-send-row') {
        if (!this.handoutSendPicker) return true;
        this.handoutSendPicker.index = hit.data;
        return this.handleHandoutSendPicker(' ', {});
      }
      if (hit?.action === 'handout-send-type') {
        if (!this.handoutSendPicker) return true;
        this.handoutSendPicker.type = hit.data;
        this.handoutSendPicker.index = 0;
        return true;
      }
      if (hit?.action === 'handout-send-submit') {
        if (!this.handoutSendPicker) return true;
        return this.submitHandoutSend(this.handoutSendPicker);
      }
      if (hit?.action === 'handout-action') {
        const { index, action } = hit.data || {};
        this.browseIndex = index;
        const row = this.browseRows[index];
        if (action === 'detail') return this.handleBrowse('', { name: 'return' });
        if (action === 'result') return this.openHandoutResult(row);
        if (action === 'share') return this.openHandoutSharePicker(row);
        if (action === 'copy') return this.openHandoutCopyDialog(row, 2);
        if (action === 'move') return this.openHandoutCopyDialog(row, 1);
        if (action === 'send') return this.openHandoutSendPicker(row);
        if (action === 'edit') return this.handleBrowse('e', {});
        if (action === 'recall') return this.handleBrowse('u', {});
        if (action === 'delete') return this.handleBrowse('d', {});
        return true;
      }
      if (hit?.action === 'handout-page') return this.changeHandoutPage(hit.data);
      if (hit?.action === 'account-open') return this.openAccountPicker();
      if (hit?.action === 'main-tab') return this.openMainTab(hit.data);
      if (hit?.action === 'browse-row') this.browseIndex = hit.data;
      if (hit?.action === 'browse-back') { this.page = 'score'; this.message = '返回学生评分'; }
      if (hit?.action === 'browse-key') return this.handle(hit.data, {});
      return true;
    }
    if (this.page === 'features') {
      if (this.busy) return true;
      if (this.confirmAction) {
        if (event.action !== 'click') return true;
        const actionHit = (this.hits || []).slice().reverse().find(r => event.x >= r.x && event.x < r.x + r.w && event.y >= r.y && event.y < r.y + r.h);
        if (actionHit?.action === 'confirm-action') return this.handle('y');
        if (actionHit?.action === 'cancel-action') return this.handle('n');
        return true;
      }
      if (event.action !== 'click') {
        const region = this.featureTableRegion;
        if (region && event.x >= region.x && event.x < region.x + region.w && event.y >= region.y && event.y < region.y + region.h) {
          const step = event.action === 'up' ? -1 : 1;
          this.featureIndex = Math.max(0, Math.min(this.featureRows.length - 1, this.featureIndex + step * 3));
        }
        return true;
      }
      const hit = (this.hits || []).slice().reverse().find(r => event.x >= r.x && event.x < r.x + r.w && event.y >= r.y && event.y < r.y + r.h);
      if (hit?.action === 'account-open') return this.openAccountPicker();
      if (hit?.action === 'main-tab') return this.openMainTab(hit.data);
      if (hit?.action === 'feature-tab') {
        this.featurePage = hit.data; this.featureDetail = false;
        if (hit.data === 'evaluation') this.features.report = null;
        if (hit.data === 'classroom') { this.features.classroomInfo = null; this.features.onlineStudents = []; }
        if (hit.data === 'classes') this.featurePage = 'classes';
        return this.loadFeaturePage();
      }
      if (hit?.action === 'feature-row') {
        this.featureIndex = hit.data;
        if (this.featurePage === 'classes') { this.featureClassIndex = hit.data; this.featurePage = 'students'; return this.loadFeaturePage(); }
        if (this.featurePage === 'classroom' && this.features.classroomWorkspace) return true;
        if (this.featurePage === 'classroom' && !this.features.classroomWorkspace) {
          this.featureClassIndex = hit.data;
          this.classroomSelection = this.featureRows[hit.data];
          this.confirmAction = { type: 'classroom-start' };
          this.message = `确认后将读取并初始化「${this.classroomSelection.class_name}」课堂工作台，继续？按 y 确认 / n 取消`;
          return true;
        }
        if (this.featurePage === 'evaluation' && !this.features.report) {
          this.featureClassIndex = hit.data;
          return this.handleFeatures('', { name: 'return' });
        }
        if (this.featurePage === 'evaluation' && this.features.report && !this.featureDetail) return this.openFeatureDetail();
      }
      if (hit?.action === 'feature-toggle') { this.featureType = this.featureType === 'student' ? 'group' : 'student'; this.featureIndex = 0; return true; }
      if (hit?.action === 'classroom-refresh') return this.loadOnlineStudents();
      if (hit?.action === 'classroom-view') return this.handleClassroomWorkspace(hit.data, {});
      if (hit?.action === 'classroom-content-tab') return this.handleClassroomWorkspace('', { name: 'tab' });
      if (hit?.action === 'feature-back') { if (this.featureDetail) this.featureDetail = false; else this.page = 'score'; return true; }
      if (hit?.action === 'feature-key') return this.handle(hit.data, {});
      return true;
    }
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
    if (action === 'confirm-action') return this.handle('y');
    if (action === 'cancel-action') return this.handle('n');
    if (action === 'confirm') return this.handle('y');
    if (action === 'cancel') return this.handle('', { name: 'escape' });
    if (action === 'continue') return this.handle('', { name: 'return' });
    if (this.pending || this.input !== null) return true;
    if (action === 'key') {
      if (data === 'f' && this.live) { this.page = 'features'; this.featurePage = 'classes'; this.featureDetail = false; return this.loadFeaturePage(); }
      return this.handle(data, { name: data === 'tab' ? 'tab' : '' });
    }
    if (action === 'class') return this.chooseClass(data);
    if (action === 'subject') return this.chooseSubject(data);
    if (action === 'student' || action === 'check') {
      this.cursor = data;
      if (action === 'check') return this.handle(' ');
    }
    if (action === 'account-open') return this.openAccountPicker();
    if (action === 'main-tab') return this.openMainTab(data);
    if (action === 'list') { this.page = 'score'; this.history = false; }
    if (action === 'features') { this.page = 'features'; this.featurePage = data || 'classes'; this.featureDetail = false; return this.loadFeaturePage(); }
    if (action === 'history' && !this.history) return this.handle('h');
    return true;
  }

  async openMainTab(tab) {
    if (tab === 'score') { this.page = 'score'; this.history = false; this.clearHandoutFlow(); return true; }
    if (tab === 'history') { this.page = 'score'; this.clearHandoutFlow(); return this.handle('h'); }
    if (tab === 'browse') {
      if (!this.live) { this.message = '教学资源浏览仅能连接真实 API'; return true; }
      this.clearHandoutFlow();
      this.page = 'browse'; this.browseIndex = 0; this.message = '教学资源浏览 · ↑↓ 选择 · 1-7 切换';
      return this.loadBrowsePage();
    }
    if (tab === 'workspace') {
      if (!this.live) { this.message = 'API 工作台仅能连接真实 API'; return true; }
      this.page = 'workspace'; this.message = '只读接口工作台 · ↑↓ 选择 · Enter 执行'; return true;
    }
    if (!this.live) { this.message = '业务查询仅能连接真实 API'; return true; }
    this.page = 'features';
    this.featurePage = ({ classes: 'classes', evaluation: 'evaluation', classroom: 'classroom' })[tab] || 'classes';
    this.featureDetail = false;
    this.featureIndex = 0;
    if (tab === 'evaluation') this.features.report = null;
    if (tab === 'classroom') { this.features.classroomInfo = null; this.features.onlineStudents = []; }
    return this.loadFeaturePage();
  }

  handle(str, key = {}) {
    if (key.ctrl && key.name === 'c') return false;
    if (this.busy) return !['q', 'Q'].includes(str);
    if (this.confirmAction) {
      if (str === 'y' || str === 'Y') {
        const action = this.confirmAction;
        this.confirmAction = null;
        return this.executeConfirmedAction(action);
      }
      if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消操作。'; }
      return true;
    }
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
    // 账号面板是全局覆盖层，优先于页面键位。
    if (this.accountPicker) return this.handleAccountPicker(str, key);
    // 讲义页 u 是撤回，账号切换在该页用 Shift+U，避免抢键。
    if ((str === 'U' || (str === 'u' && this.page !== 'browse')) && this.live) {
      return this.openAccountPicker();
    }
    if (str === 'b' && this.page === 'features' && this.featureDetail) { this.featureDetail = false; this.featureIndex = this.featureClassIndex; this.message = '返回综合评价列表'; return true; }
    if (str === 'b' && this.page !== 'score') { this.page = 'score'; this.clearHandoutFlow(); this.message = '返回学生评分'; return true; }
    if (str === 'w' && this.live) { this.page = 'workspace'; this.message = '只读接口工作台 · ↑↓ 选择 · Enter 执行'; return true; }
    if (str === 'f' && this.live) { this.page = 'features'; this.featurePage = 'classes'; this.featureDetail = false; this.featureIndex = 0; this.message = '班级与学生浏览 · 只读'; return this.loadFeaturePage(); }
    if (str === 'g' && this.page !== 'features') { this.page = 'browse'; this.browseIndex = 0; this.message = '教学资源浏览 · ↑↓ 选择 · 1-7 切换'; return this.loadBrowsePage(); }
    if (this.page === 'features') return this.handleFeatures(str, key);
    if (this.page === 'browse') return this.handleBrowse(str, key);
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

  async executeConfirmedAction(action) {
    if (!this.live) { this.message = '此操作仅连接生产 API'; return true; }
    return this.operation(async () => {
      if (action.type === 'classroom-start') {
        const row = this.classroomSelection;
        if (!row) { this.message = '上课班级已失效，请重新选择'; return; }
        const lesson = await this.features.loadClassroomInfo(Number(row.class_id), Number(row.subject_id));
        // HAR 证据：未开课时 lesson/info 正常返回 lesson_id=0 / 空 tea_client_id，
        // classroom/index 以 lesson_id=0、当天日期发起，tea_client_id 由客户端自生成。
        const context = {
          classId: Number(row.class_id), subjectId: Number(row.subject_id), lessonId: Number(lesson.lesson_id) || 0,
          date: lesson.date || '', studyType: lesson.study_type ?? 0, objectId: lesson.object_id || 0,
          ipAds: lesson.ip_ads || 'null', teaClientId: lesson.tea_client_id || '',
        };
        const data = await this.features.loadClassroomWorkspace(context);
        this.featurePage = 'classroom';
        this.featureIndex = 0;
        this.classroomView = 'students';
        this.classroomContentTab = 'handouts';
        const online = Number(data.info.online_num) || 0;
        this.message = `课堂工作台已加载：${data.info.class_name || row.class_name || '当前班级'} · 课堂 ID ${data.info.lesson_id} · 在线 ${online}/${data.info.total_num ?? '-'}`;
      } else if (action.type === 'classroom-analysis') {
        await this.features.makeClassroomAnalysis(this.features.classroomInfo?.lesson_id);
        this.message = '课堂分析请求已提交';
      } else if (action.type === 'classroom-end') {
        await this.features.endClassroom(this.features.classroomInfo?.lesson_id, 0);
        this.features.classroomWorkspace = null;
        this.features.onlineStudents = [];
        this.features.classroomHandouts = [];
        this.features.classroomTasks = [];
        this.features.classroomExams = [];
        this.features.classroomPermissions = [];
        this.classroomView = 'students';
        this.message = '结束课堂请求已提交';
      } else if (action.type === 'material-end') {
        await this.features.finishClassroomMaterial(action.params);
        this.message = '讲义材料发送结束请求已提交';
      } else if (action.type === 'moral-praise-save') {
        await this.features.saveMoralPraiseWarn(action.entry);
        this.message = '表扬警示已保存';
      } else if (action.type === 'moral-template-delete') {
        await this.features.deleteMoralTemplate(action.tmpId);
        this.message = `模板 ${action.tmpId} 已删除`;
      } else if (action.type === 'handout-save') {
        await this.features.saveHandout(action.entry);
        this.handoutEdit = null;
        await this.reloadHandouts();
        this.message = '讲义已保存，列表已刷新';
      } else if (action.type === 'handout-delete') {
        await this.features.deleteHandout(action.id);
        await this.reloadHandouts();
        this.message = '讲义已删除，列表已刷新';
      } else if (action.type === 'handout-recall') {
        await this.features.recallHandout(action.id);
        await this.reloadHandouts();
        this.message = '讲义已撤回，列表已刷新';
      } else if (action.type === 'handout-send') {
        await this.features.sendHandout(action.params);
        this.message = `讲义已发送至 ${action.params.classList.length} 个班级`;
      } else if (action.type === 'handout-copy' || action.type === 'handout-move') {
        await this.features.copyHandout(action.params);
        await this.reloadHandouts();
        this.message = `讲义已${action.type === 'handout-copy' ? '复制' : '移动'}到目标章节，列表已刷新`;
      } else if (action.type === 'handout-share') {
        const result = await this.features.shareHandout(action.params);
        const existing = Array.isArray(result.exist_user_list) ? result.exist_user_list : [];
        if (existing.length) this.message = `分享失败：${existing.join('、')} 的资源库已有该讲义`;
        else this.message = `已分享给 ${action.params.teacherIds.length} 位老师`;
      } else if (action.type === 'account-remove') {
        const removed = await this.accountsApi.removeAccount(action.uid);
        this.message = removed ? `已从本机移除账号 ${action.name}` : '账号已不存在';
        if (this.accountPicker) await this.reloadAccountPicker();
      }
    });
  }

  // 写操作后按当前筛选刷新讲义列表，保持章节与状态不变。
  async reloadHandouts() {
    return this.features.loadHandouts({ catalogId: this.handoutCatalogId ?? undefined, status: this.handoutStatus, curPage: this.handoutPage, perPage: this.handoutPerPage });
  }

  // 讲义分页：网页版列表每页 12 条，翻页时按同一章节与状态重新请求。
  async changeHandoutPage(delta) {
    const total = this.features?.handoutMeta?.count ?? this.browseRows.length;
    const pages = Math.max(1, Math.ceil(total / this.handoutPerPage));
    const next = Math.max(1, Math.min(pages, this.handoutPage + delta));
    if (next === this.handoutPage) { this.message = delta < 0 ? '已是第一页' : '已是最后一页'; return true; }
    this.handoutPage = next;
    this.browseIndex = 0;
    return this.loadBrowsePage();
  }

  get featureClasses() { return this.features?.classes || []; }
  get selectedFeatureClass() { return this.featureClasses[this.featureClassIndex] || null; }
  get evaluationClasses() {
    const byId = new Map();
    for (const item of this.features?.evalOptions || []) if (!byId.has(Number(item.class_id))) byId.set(Number(item.class_id), item);
    return [...byId.values()];
  }
  get browseRows() {
    const f = this.features;
    if (this.browsePage === 'handouts') return f?.handouts || [];
    if (this.browsePage === 'tasks') return f?.tasks || [];
    if (this.browsePage === 'exams') return f?.exams || [];
    if (this.browsePage === 'lesson-analysis') return f?.lessonAnalyses || [];
    if (this.browsePage === 'moral') return f?.moralEvaluations || [];
    if (this.browsePage === 'moral-templates') return f?.moralTemplates || [];
    if (this.browsePage === 'moral-praise') return f?.moralPraiseWarn || [];
    if (this.browsePage === 'moral-settings') return [];
    return [];
  }

  // 课堂内容子页数据：讲义/作业/考试/权限均来自 classroom/index 响应。
  get classroomContentRows() {
    const f = this.features;
    if (!f) return [];
    if (this.classroomContentTab === 'handouts') return f.classroomHandouts || [];
    if (this.classroomContentTab === 'tasks') return f.classroomTasks || [];
    if (this.classroomContentTab === 'exams') return f.classroomExams || [];
    return f.classroomPermissions || [];
  }

  get featureRows() {
    if (this.featurePage === 'classes') return this.featureClasses;
    if (this.featurePage === 'students') return this.features?.students || [];
    if (this.featurePage === 'classroom' && this.features?.classroomWorkspace) {
      return this.classroomView === 'content' ? this.classroomContentRows : this.features.onlineStudents;
    }
    if (this.featurePage === 'classroom') return this.features?.classroomClasses || [];
    if (this.featurePage === 'evaluation') {
      if (this.featureDetail) return this.features?.detail?.detail_list || [];
      if (!this.features?.report) return this.evaluationClasses;
      return this.features.report[`${this.featureType}_list`] || [];
    }
    return [];
  }

  async loadFeaturePage() {
    if (!this.features) return true;
    return this.operation(async () => {
      this.featureIndex = 0;
      if (this.featurePage === 'classes') {
        await this.features.loadClasses();
        this.message = `读取到 ${this.featureClasses.length} 个班级`;
      } else if (this.featurePage === 'students') {
        await this.features.loadStudents(this.selectedFeatureClass?.id);
        this.message = `读取到 ${this.features.students.length} 名学生`;
      } else if (this.featurePage === 'evaluation') {
        await this.features.loadEvaluationOptions();
        if (!this.selectedFeatureClass && this.features.evalOptions.length) this.featureClassIndex = 0;
        this.message = `综合评价班级选项 ${this.features.evalOptions.length} 项 · 选班后按 Enter 查询`;
      } else if (this.featurePage === 'classroom') {
        await this.features.loadClassroomClasses();
        this.message = `上课班级 ${this.features.classroomClasses.length} 项 · 选择班级和学科后按 Enter 查看课堂信息`;
      }
    });
  }

  async loadOnlineStudents() {
    const info = this.features?.classroomInfo;
    if (!info?.lesson_id) { this.message = '请先从上课班级列表选择班级并读取课堂信息'; return true; }
    return this.operation(async () => {
      const rows = await this.features.loadOnlineStudents(info.lesson_id);
      const online = rows.filter(item => Number(item.online_status) === 1).length;
      this.classroomView = 'students';
      this.message = `在线学生列表已更新：共 ${rows.length} 人，在线 ${online} 人`;
    });
  }

  async loadBrowsePage() {
    if (!this.features) return true;
    const f = this.features;
    return this.operation(async () => {
      this.browseIndex = 0;
      if (this.browsePage === 'handouts') {
        // 网页版链路：先取当前教材章节，再按章节 + 状态查讲义；catalogId=null 表示跟随当前教材。
        const rows = await f.loadHandouts({ catalogId: this.handoutCatalogId ?? undefined, status: this.handoutStatus, curPage: this.handoutPage, perPage: this.handoutPerPage });
        if (this.handoutCatalogId === null) {
          this.handoutCatalogId = f.handoutMeta?.catalogId ?? 0;
          this.handoutCatalogName = f.currentCatalog?.catalog_name || '全部章节';
        }
        const total = f.handoutMeta?.count ?? rows.length;
        const pages = Math.max(1, Math.ceil(total / this.handoutPerPage));
        this.message = `讲义 ${rows.length} 项 · 共 ${total} 项 · 第 ${this.handoutPage}/${pages} 页 · ${this.handoutCatalogName || '全部章节'}`;
      }
      else if (this.browsePage === 'tasks') { await f.loadTasks(); this.message = `作业 ${f.tasks.length} 项`; }
      else if (this.browsePage === 'exams') { await f.loadExams(); this.message = `考试 ${f.exams.length} 项`; }
      else if (this.browsePage === 'lesson-analysis') {
        const teaId = await f.loadTeacherId();
        await f.loadLessonAnalyses({ teaId });
        this.message = `课堂分析 ${f.lessonAnalyses.length} 条`;
      } else if (this.browsePage === 'moral') {
        const teaId = await f.loadTeacherId();
        await f.loadMoralEvaluations({ teaId });
        this.message = `德育考评 ${f.moralEvaluations.length} 条`;
      } else if (this.browsePage === 'moral-templates') { await f.loadMoralTemplates(); this.message = `德育模板 ${f.moralTemplates.length} 项`; }
      else if (this.browsePage === 'moral-praise') { await f.loadMoralPraiseWarn(); this.message = `表扬警示 ${f.moralPraiseWarn.length} 条`; }
      else if (this.browsePage === 'moral-settings') { await f.loadMoralSettings(); this.message = '德育设置已读取'; }
    });
  }

  async handleBrowse(str, key = {}) {
    if (this.busy) return true;
    const rows = this.browseRows;
    // ===== 讲义编辑流 =====
    if (this.handoutResultView) return this.handleHandoutResult(str, key);
    if (this.handoutSharePicker) return this.handleHandoutShare(str, key);
    if (this.handoutCatalogDialog) return this.handleHandoutCatalog(str, key);
    if (this.handoutSendPicker) return this.handleHandoutSendPicker(str, key);
    if (this.handoutEdit) return this.handleHandoutEdit(str, key);
    if (this.handoutChapterPicker) return this.handleHandoutChapterPicker(str, key);
    if (this.handoutDetail) {
      if (key.name === 'escape' || str === 'b' || ['1', '2', '3', '4', '5', '6', '7'].includes(str)) {
        this.handoutDetail = null;
        if (str === 'b') { this.page = 'score'; this.message = '返回学生评分'; return true; }
        if (['1', '2', '3', '4', '5', '6', '7'].includes(str)) return this.handleBrowse(str, key);
        this.message = '返回讲义列表';
        return true;
      }
      // 详情页直接按 s 打开发送对话框，对着当前讲义选班级/小组/学生。
      if (str === 's') { this.handoutDetail = null; return this.openHandoutSendPicker(); }
      return true;
    }
    if (key.name === 'up' || str === 'k') this.browseIndex = Math.max(0, this.browseIndex - 1);
    else if (key.name === 'down' || str === 'j') this.browseIndex = Math.min(Math.max(0, rows.length - 1), this.browseIndex + 1);
    else if (['1', '2', '3', '4', '5', '6', '7'].includes(str)) {
      this.browsePage = ['', 'handouts', 'tasks', 'exams', 'lesson-analysis', 'moral', 'moral-templates', 'moral-praise'][Number(str)];
      return this.loadBrowsePage();
    }
    else if (str === 'r') return this.loadBrowsePage();
    // 卡片列表翻页：[ / ] 或 ←/→ 按服务端分页移动；翻页后回到该页第一条。
    else if (this.browsePage === 'handouts' && (key.name === 'left' || str === '[')) return this.changeHandoutPage(-1);
    else if (this.browsePage === 'handouts' && (key.name === 'right' || str === ']')) return this.changeHandoutPage(1);
    else if (this.browsePage === 'handouts' && str === 'c') {
      // 网页版左栏章节树：c 打开章节选择，选中后按该章节重新查讲义。
      if (!this.live) { this.message = '测试模式不能切换章节'; return true; }
      return this.operation(async () => {
        const f = this.features;
        const catalog = await f.loadCurrentCatalog();
        const bookId = Number(catalog.book_id || catalog.id) || 0;
        const list = await f.loadBookCatalog(bookId);
        this.handoutChapterPicker = {
          items: [{ id: 0, name: '全部章节' }, ...list.filter(item => Number(item.is_node) === 1)],
          index: 0,
          cursor: 0,
        };
        this.message = `选择章节 · ${this.handoutChapterPicker.items.length} 项 · ↑↓ 移动 · Enter 应用 · Esc 取消`;
      });
    }
    else if (this.browsePage === 'handouts' && str === 'v') {
      // 网页版状态筛选：2 全部 / 1 已发送 / 0 未发送。
      this.handoutStatus = ({ 2: 1, 1: 0, 0: 2 })[this.handoutStatus] ?? 2;
      this.handoutPage = 1;
      return this.loadBrowsePage();
    }
    else if (str === 'm' && this.browsePage === 'moral-templates') {
      const row = rows[this.browseIndex];
      if (!row) this.message = '请先选择模板';
      else {
        this.confirmAction = { type: 'moral-template-delete', tmpId: row.tmp_id };
        this.message = `确认删除模板「${row.tmp_name}」？此操作不可撤销，按 y 确认 / n 取消`;
      }
    }
    else if (this.browsePage === 'handouts') {
      const row = rows[this.browseIndex];
      if (key.name === 'return' || key.name === 'enter') {
        if (!row) this.message = '请先选择讲义';
        else return this.operation(async () => { await this.features.loadHandoutDetail(row.tea_handouts_id ?? row.id); this.handoutDetail = this.features.handoutDetail; this.message = `讲义「${row.name}」详情已读取`; });
      } else if (str === 'n') {
        if (!this.live) this.message = '测试模式不能新建讲义';
        else {
          // 当前教材已随列表加载；新建直接带出章节与当天上课时间。
          const catalog = this.features.currentCatalog;
          if (!catalog) { this.message = '当前教材章节未加载，请按 r 刷新讲义列表后再新建'; return true; }
          this.handoutEdit = {
            id: 0, name: '', catalogId: Number(catalog.catalog_id) || 0,
            catalogName: catalog.catalog_name || '', clsIds: [], field: 'name',
            resources: [], contentCursor: 0, startTime: new Date().toISOString().slice(0, 10), isNew: true, error: '',
          };
          this.message = `新建讲义 · 已带出当前教材「${catalog.catalog_name || '未命名章节'}」 · Tab 切换字段`;
        }
      } else if (str === 'e') {
        if (!row) this.message = '请先选择讲义';
        else if (!this.live) this.message = '测试模式不能编辑讲义';
        else return this.operation(async () => {
          const detail = await this.features.loadHandoutDetail(row.tea_handouts_id ?? row.id);
          this.handoutEdit = {
            id: detail.id ?? row.tea_handouts_id ?? row.id,
            name: detail.name || row.name || '',
            catalogId: detail.catalog_id ?? detail.catalogId ?? 0,
            oldCatalogId: detail.catalog_id ?? detail.catalogId ?? 0,
            catalogName: this.features.currentCatalog?.catalog_name || '',
            clsIds: (detail.class_list || detail.cls_list || detail.cls_ids || []).map(c => Number(c?.id ?? c)).filter(id => id > 0),
            startTime: detail.start_time || '',
            contentCursor: 0,
            resources: (detail.resource_list || detail.resourceList || []).map(r => ({ id: r.id, resource_id: r.resource_id, resource_type: r.resource_type, name: r.name || '', level: r.level ?? 0 })),
            field: 'name',
            isNew: false,
            error: '',
          };
          this.message = '编辑讲义 · Tab 到“内容”可增删素材 · 切到保存字段按 Enter 提交确认';
        });
      } else if (str === 'd') {
        if (!row) this.message = '请先选择讲义';
        else {
          this.confirmAction = { type: 'handout-delete', id: row.tea_handouts_id ?? row.id };
          this.message = `确认删除讲义「${row.name}」？此操作不可撤销，按 y 确认 / n 取消`;
        }
      } else if (str === 'u') {
        if (!row) this.message = '请先选择讲义';
        else {
          this.confirmAction = { type: 'handout-recall', id: row.tea_handouts_id ?? row.id };
          this.message = `确认撤回讲义「${row.name}」？已发送的班级将收不到该讲义，按 y 确认 / n 取消`;
        }
      } else if (str === 's') {
        if (!row) this.message = '请先选择讲义';
        else if (!this.live) this.message = '测试模式不能发送讲义';
        else return this.openHandoutSendPicker(row);
      } else if (str === 'x') {
        if (!row) this.message = '请先选择讲义';
        else return this.openHandoutResult(row);
      } else if (str === 'p') {
        if (!row) this.message = '请先选择讲义';
        else if (!this.live) this.message = '测试模式不能分享讲义';
        else return this.openHandoutSharePicker(row);
      } else if (str === 'o') {
        if (!row) this.message = '请先选择讲义';
        else return this.openHandoutCopyDialog(row, 2);
      } else if (str === 'm') {
        if (!row) this.message = '请先选择讲义';
        else return this.openHandoutCopyDialog(row, 1);
      }
    }
    else if (str === 'b') { this.page = 'score'; this.clearHandoutFlow(); this.message = '返回学生评分'; }
    return true;
  }

  // 章节选择器：网页版左栏目录，选中后按该章节重新加载讲义列表。
  handleHandoutChapterPicker(str, key = {}) {
    const picker = this.handoutChapterPicker;
    if (key.name === 'escape' || str === 'b') { this.handoutChapterPicker = null; this.message = '已取消章节选择'; return true; }
    if (key.name === 'down' || str === 'j') { picker.index = Math.min(picker.items.length - 1, picker.index + 1); return true; }
    if (key.name === 'up' || str === 'k') { picker.index = Math.max(0, picker.index - 1); return true; }
    if (key.name === 'return' || key.name === 'enter') {
      const item = picker.items[picker.index];
      this.handoutChapterPicker = null;
      this.handoutCatalogId = Number(item?.id) || 0;
      this.handoutCatalogName = item?.name || '全部章节';
      this.handoutPage = 1;
      return this.loadBrowsePage();
    }
    return true;
  }

  // 讲义内容选择：检索教师资源库（习题/素材），空格加入或移出，Tab 切类型，Esc 返回表单。
  async openHandoutResourcePicker() {
    return this.operation(async () => {
      const f = this.features;
      const type = this.handoutPicker?.type ?? this.handoutEdit?.pickerType ?? 2;
      const rows = await f.loadHandoutResources({ resourceType: type, catalogId: this.handoutEdit?.catalogId || undefined });
      this.handoutPicker = { items: rows, index: 0, type, total: f.handoutResourceMeta?.count ?? rows.length };
      this.message = `资源库 · ${type === 1 ? '习题' : '素材'} ${rows.length} 项 · 空格加入成品 · Tab 切换类型 · Esc 返回`;
    });
  }

  handleHandoutPicker(str, key = {}) {
    const picker = this.handoutPicker, edit = this.handoutEdit;
    if (!picker || !edit) return true;
    if (key.name === 'escape') { this.handoutPicker = null; this.message = '返回讲义编辑'; return true; }
    if (key.name === 'tab') {
      const next = picker.type === 2 ? 1 : 2;
      this.handoutPicker = { ...picker, type: next };
      return this.openHandoutResourcePicker();
    }
    if (key.name === 'down' || str === 'j') { picker.index = Math.min(picker.items.length - 1, picker.index + 1); return true; }
    if (key.name === 'up' || str === 'k') { picker.index = Math.max(0, picker.index - 1); return true; }
    if (key.name === 'return' || key.name === 'enter' || str === ' ') {
      const item = picker.items[picker.index];
      if (!item) return true;
      const identity = `${item.resource_type}-${item.resource_id}`;
      const existing = edit.resources.findIndex(r => `${r.resource_type}-${r.resource_id}` === identity);
      if (existing >= 0) edit.resources.splice(existing, 1);
      else edit.resources.push({
        id: 0, resource_id: item.resource_id, resource_type: item.resource_type,
        name: item.name || item.display_name || '', level: 1,
      });
      this.message = `讲义内容 ${edit.resources.length} 项 · 空格继续选择 · Esc 返回`;
      return true;
    }
    return true;
  }

  // 切换页面或返回列表时清空讲义编辑表单与只读详情，避免跨页残留。
  clearHandoutFlow() {
    this.handoutEdit = null;
    this.handoutDetail = null;
    this.handoutChapterPicker = null;
    this.handoutSendPicker = null;
    this.handoutCatalogDialog = null;
    this.handoutSharePicker = null;
    this.handoutResultView = null;
  }

  // 讲义发送对话框：网页 send_dialog 的三档收件（1 班级 / 2 小组 / 3 学生）。
  // 班级勾选后展开小组或学生，提交 body 保持 {id,name,group_list,stu_list} 结构。
  async openHandoutSendPicker(row = this.browseRows[this.browseIndex]) {
    if (!this.live) { this.message = '测试模式不能发送讲义'; return true; }
    if (!row) { this.message = '请先选择讲义'; return true; }
    return this.operation(async () => {
      const targets = await this.features.loadHandoutSendTargets();
      this.handoutSendPicker = {
        teaHandoutsId: row.tea_handouts_id ?? row.id,
        handoutName: row.name || '',
        type: 1, index: 0, classes: targets,
        checkedClasses: new Set(), checkedGroups: new Set(), checkedStudents: new Set(),
      };
      this.message = `发送「${row.name}」 · Tab 切换 班级/小组/学生 · 空格勾选 · Enter 确认 · Esc 取消`;
    });
  }

  // 当前模式下可见的收件行：班级在前，勾选的班级展开小组/学生。
  handoutSendRows(picker = this.handoutSendPicker) {
    const rows = [];
    if (!picker) return rows;
    // 接口的 name 可能已含年级前缀，避免拼成“高二高二17班”。
    const label = (name, grade) => grade && !String(name).startsWith(grade) ? `${grade}${name}` : String(name || grade || '');
    for (const cls of picker.classes) {
      rows.push({ kind: 'class', classId: cls.id, name: label(cls.name, cls.gradeName), checked: picker.checkedClasses.has(cls.id) });
      if (!picker.checkedClasses.has(cls.id)) continue;
      if (picker.type === 2) {
        for (const group of cls.groups) rows.push({ kind: 'group', classId: cls.id, id: group.id, name: group.name, type: group.type, indent: 1, checked: picker.checkedGroups.has(`${cls.id}:${group.id}`) });
      }
      if (picker.type === 3) {
        for (const student of cls.students) rows.push({ kind: 'stu', classId: cls.id, id: student.id, name: student.name, indent: 1, checked: picker.checkedStudents.has(`${cls.id}:${student.id}`) });
      }
    }
    return rows;
  }

  handleHandoutSendPicker(str, key = {}) {
    const picker = this.handoutSendPicker;
    if (!picker) return true;
    const rows = this.handoutSendRows(picker);
    if (key.name === 'escape' || str === 'b') { this.handoutSendPicker = null; this.message = '已取消发送'; return true; }
    if (key.name === 'tab' || str === 't') {
      picker.type = picker.type === 3 ? 1 : picker.type + 1;
      picker.index = 0;
      const label = { 1: '班级', 2: '小组', 3: '学生' }[picker.type];
      this.message = `发送方式：按${label} · Tab 再切换 · 空格勾选`;
      return true;
    }
    if (key.name === 'up' || str === 'k') { picker.index = Math.max(0, picker.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { picker.index = Math.min(Math.max(0, rows.length - 1), picker.index + 1); return true; }
    if (str === 'a') {
      const allChecked = rows.length > 0 && rows.every(row => row.checked);
      for (const row of rows) {
        if (row.kind === 'class') {
          if (allChecked) picker.checkedClasses.delete(row.classId);
          else picker.checkedClasses.add(row.classId);
        }
      }
      if (picker.type === 2) for (const cls of picker.classes) for (const group of cls.groups) allChecked ? picker.checkedGroups.delete(`${cls.id}:${group.id}`) : picker.checkedGroups.add(`${cls.id}:${group.id}`);
      if (picker.type === 3) for (const cls of picker.classes) for (const student of cls.students) allChecked ? picker.checkedStudents.delete(`${cls.id}:${student.id}`) : picker.checkedStudents.add(`${cls.id}:${student.id}`);
      this.message = allChecked ? '已取消全选' : '已全选';
      return true;
    }
    if (str === ' ' || key.name === 'return' || key.name === 'enter') {
      const row = rows[picker.index];
      if (!row) return true;
      if (str === ' ') {
        if (row.kind === 'class') {
          if (picker.checkedClasses.has(row.classId)) {
            picker.checkedClasses.delete(row.classId);
            for (const group of picker.classes.find(c => c.id === row.classId)?.groups || []) picker.checkedGroups.delete(`${row.classId}:${group.id}`);
            for (const student of picker.classes.find(c => c.id === row.classId)?.students || []) picker.checkedStudents.delete(`${row.classId}:${student.id}`);
          } else picker.checkedClasses.add(row.classId);
        } else if (row.kind === 'group') {
          const key2 = `${row.classId}:${row.id}`;
          picker.checkedGroups.has(key2) ? picker.checkedGroups.delete(key2) : picker.checkedGroups.add(key2);
        } else {
          const key2 = `${row.classId}:${row.id}`;
          picker.checkedStudents.has(key2) ? picker.checkedStudents.delete(key2) : picker.checkedStudents.add(key2);
        }
        return true;
      }
      return this.submitHandoutSend(picker);
    }
    return true;
  }

  submitHandoutSend(picker) {
    const label = (name, grade) => grade && !String(name).startsWith(grade) ? `${grade}${name}` : String(name || grade || '');
    const classList = picker.classes.filter(cls => picker.checkedClasses.has(cls.id)).map(cls => {
      return {
        id: cls.id, name: label(cls.name, cls.gradeName) || cls.name,
        group_list: picker.type === 2 ? cls.groups.filter(g => picker.checkedGroups.has(`${cls.id}:${g.id}`)).map(g => ({ id: g.id, name: g.name, type: g.type })) : [],
        stu_list: picker.type === 3 ? cls.students.filter(s => picker.checkedStudents.has(`${cls.id}:${s.id}`)).map(s => ({ id: s.id, name: s.name })) : [],
      };
    }).filter(cls => picker.type === 1 || (picker.type === 2 ? cls.group_list.length : cls.stu_list.length));
    if (!classList.length) {
      this.message = picker.type === 1 ? '请至少勾选一个班级' : picker.type === 2 ? '请至少在一个班级下勾选小组' : '请至少在一个班级下勾选学生';
      return true;
    }
    const target = picker.type === 1
      ? `${classList.length} 个班级`
      : picker.type === 2
        ? classList.map(c => `${c.name} ${c.group_list.length} 组`).join('、')
        : classList.map(c => `${c.name} ${c.stu_list.length} 人`).join('、');
    const params = { teaHandoutsId: picker.teaHandoutsId, sendType: picker.type, classList };
    this.handoutSendPicker = null;
    this.confirmAction = { type: 'handout-send', params };
    this.message = `确认将「${picker.handoutName}」发送给 ${target}？按 y 确认 / n 取消`;
    return true;
  }

  // ===== 复制/移动讲义（网页 catalog-dialog）=====
  // 两步：先选教材（默认当前教材），再选该教材章节树中的章节节点，最后确认执行。
  async openHandoutCopyDialog(row, type) {
    if (!this.live) { this.message = '测试模式不能复制或移动讲义'; return true; }
    if (!row) { this.message = '请先选择讲义'; return true; }
    return this.operation(async () => {
      const f = this.features;
      const catalog = f.currentCatalog || await f.loadCurrentCatalog();
      const books = await f.loadBooks();
      const allBooks = books.map(book => ({
        id: Number(book.id), name: book.book_name || book.name || `教材 ${book.id}`,
        subjectId: Number(book.subject_id) || 0, gradeId: Number(book.grade_id) || 0,
      }));
      const currentBookId = Number(catalog.book_id || catalog.id) || allBooks[0]?.id || 0;
      // 网页 change_book 先按学科/年级/版本/册次过滤；这里默认同科同年级，按 a 可切到全部教材。
      const subjectId = Number(catalog.subject_id) || 0, gradeId = Number(catalog.grade_id) || 0;
      const subjectBooks = allBooks.filter(book => book.subjectId === subjectId && book.gradeId === gradeId);
      const bookList = subjectBooks.length ? subjectBooks : allBooks;
      const chapters = await f.loadBookCatalog(currentBookId);
      this.handoutCatalogDialog = {
        type, teaHandoutsId: row.tea_handouts_id ?? row.id, handoutName: row.name || '',
        step: 'book', books: bookList, allBooks, subjectBooks, filtered: subjectBooks.length > 0,
        bookIndex: Math.max(0, bookList.findIndex(b => b.id === currentBookId)),
        bookId: currentBookId, chapters: chapters.filter(c => Number(c.is_node) === 1).map(c => ({ id: Number(c.id), name: c.name || `章节 ${c.id}` })),
        chapterIndex: 0, selectedCatalogId: 0, selectedCatalogName: '',
      };
      this.message = `选择目标教材 · ${bookList.length} 本（同科同年级 / a 显示全部）· ↑↓ 移动 · Enter 进入章节`;
    });
  }

  // 同科同年级教材与全部教材之间切换，保留原选中教材的位置。
  toggleHandoutCopyBookFilter(dialog) {
    if (!dialog.subjectBooks?.length) { this.message = '当前教材没有同科同年级教材可筛选'; return true; }
    const showAll = dialog.books === dialog.subjectBooks;
    dialog.books = showAll ? dialog.allBooks : dialog.subjectBooks;
    dialog.filtered = !showAll;
    const restored = dialog.books.findIndex(book => book.id === dialog.bookId);
    dialog.bookIndex = Math.max(0, restored);
    this.message = showAll
      ? `已显示全部教材 ${dialog.books.length} 本 · a 回到同科同年级`
      : `已筛选同科同年级教材 ${dialog.books.length} 本 · a 显示全部`;
    return true;
  }

  async loadHandoutCopyChapters(bookId) {
    const chapters = await this.features.loadBookCatalog(bookId);
    const dialog = this.handoutCatalogDialog;
    dialog.bookId = bookId;
    dialog.chapters = chapters.filter(c => Number(c.is_node) === 1).map(c => ({ id: Number(c.id), name: c.name || `章节 ${c.id}` }));
    dialog.chapterIndex = 0;
  }

  handleHandoutCatalog(str, key = {}) {
    const dialog = this.handoutCatalogDialog;
    if (!dialog) return true;
    if (key.name === 'escape' || (str === 'b' && dialog.step === 'book')) {
      this.handoutCatalogDialog = null; this.message = '已取消复制/移动'; return true;
    }
    if (dialog.step === 'book') {
      if (str === 'a') return this.toggleHandoutCopyBookFilter(dialog);
      if (key.name === 'up' || str === 'k') { dialog.bookIndex = Math.max(0, dialog.bookIndex - 1); return true; }
      if (key.name === 'down' || str === 'j') { dialog.bookIndex = Math.min(dialog.books.length - 1, dialog.bookIndex + 1); return true; }
      if (key.name === 'return' || key.name === 'enter') {
        const book = dialog.books[dialog.bookIndex];
        if (!book) return true;
        return this.operation(async () => {
          await this.loadHandoutCopyChapters(book.id);
          dialog.step = 'chapter';
          this.message = `章节 ${dialog.chapters.length} 个 · 选择目标章节后按 Enter 确认`;
        });
      }
      return true;
    }
    if (key.name === 'up' || str === 'k') { dialog.chapterIndex = Math.max(0, dialog.chapterIndex - 1); return true; }
    if (key.name === 'down' || str === 'j') { dialog.chapterIndex = Math.min(dialog.chapters.length - 1, dialog.chapterIndex + 1); return true; }
    if (str === 'b') { dialog.step = 'book'; this.message = `选择目标教材 · ${dialog.books.length} 本 · a 全部/筛选`; return true; }
    if (key.name === 'return' || key.name === 'enter') {
      const chapter = dialog.chapters[dialog.chapterIndex];
      if (!chapter) { this.message = '该教材暂无章节节点'; return true; }
      dialog.selectedCatalogId = chapter.id;
      dialog.selectedCatalogName = chapter.name;
      this.handoutCatalogDialog = null;
      this.confirmAction = { type: dialog.type === 2 ? 'handout-copy' : 'handout-move', params: { teaHandoutsId: dialog.teaHandoutsId, catalogId: chapter.id, type: dialog.type } };
      this.message = `确认将「${dialog.handoutName}」${dialog.type === 2 ? '复制' : '移动'}到「${chapter.name}」？按 y 确认 / n 取消`;
      return true;
    }
    return true;
  }

  // ===== 分享给老师（网页 share_to_teacher）=====
  async openHandoutSharePicker(row) {
    if (!this.live) { this.message = '测试模式不能分享讲义'; return true; }
    if (!row) { this.message = '请先选择讲义'; return true; }
    return this.operation(async () => {
      const grades = await this.features.loadShareTeachers();
      const rows = [];
      for (const grade of grades) {
        rows.push({ kind: 'grade', id: grade.id, name: grade.name || `年级 ${grade.id}` });
        for (const teacher of grade.teachers) rows.push({ kind: 'teacher', id: teacher.id, name: teacher.name || `老师 ${teacher.id}`, gradeName: grade.name, indent: 1 });
      }
      this.handoutSharePicker = {
        resourceId: row.rs_id ?? row.tea_handouts_id ?? row.id, handoutName: row.name || '',
        rows, index: 0, checked: new Set(),
      };
      this.message = `分享「${row.name}」给老师 · 空格勾选 · Enter 确认 · a 全选 · Esc 取消`;
    });
  }

  handleHandoutShare(str, key = {}) {
    const picker = this.handoutSharePicker;
    if (!picker) return true;
    if (key.name === 'escape' || str === 'b') { this.handoutSharePicker = null; this.message = '已取消分享'; return true; }
    if (key.name === 'up' || str === 'k') { picker.index = Math.max(0, picker.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { picker.index = Math.min(Math.max(0, picker.rows.length - 1), picker.index + 1); return true; }
    if (str === 'a') {
      const teachers = picker.rows.filter(row => row.kind === 'teacher');
      const all = teachers.every(row => picker.checked.has(row.id));
      picker.checked = all ? new Set() : new Set(teachers.map(row => row.id));
      this.message = all ? '已取消全选' : `已选 ${picker.checked.size} 位老师`;
      return true;
    }
    if (str === ' ') {
      const row = picker.rows[picker.index];
      if (!row || row.kind !== 'teacher') { this.message = '请选中老师后再勾选'; return true; }
      picker.checked.has(row.id) ? picker.checked.delete(row.id) : picker.checked.add(row.id);
      return true;
    }
    if (key.name === 'return' || key.name === 'enter') {
      if (!picker.checked.size) { this.message = '至少选择一位老师'; return true; }
      const names = picker.rows.filter(row => row.kind === 'teacher' && picker.checked.has(row.id)).map(row => row.name);
      this.handoutSharePicker = null;
      this.confirmAction = { type: 'handout-share', params: { resourceId: picker.resourceId, teacherIds: [...picker.checked] } };
      this.message = `确认将「${picker.handoutName}」分享给 ${names.slice(0, 3).join('、')}${names.length > 3 ? ` 等 ${names.length} 位` : ''}？按 y 确认 / n 取消`;
      return true;
    }
    return true;
  }

  // ===== 查看结果（网页 handouts_result）=====
  // 服务端对未作答讲义把“无答题记录”当错误返回；转为空结果，保留班级切换可用。
  async fetchHandoutResult(view, cls) {
    try {
      view.result = await this.features.loadHandoutResults({ teaHandoutsId: view.teaHandoutsId, classId: cls.id });
      return false;
    } catch (error) {
      if (!/无答题记录/.test(error.message)) throw error;
      view.result = { stu_list: [], summary: {} };
      return true;
    }
  }

  async openHandoutResult(row) {
    if (!this.live) { this.message = '测试模式不能查看讲义结果'; return true; }
    if (!row) { this.message = '请先选择讲义'; return true; }
    return this.operation(async () => {
      const id = row.tea_handouts_id ?? row.id;
      const classes = await this.features.loadHandoutResultClasses(id);
      this.handoutResultView = {
        teaHandoutsId: id, handoutName: row.name || '', classes: classes.map(cls => ({
          // 接口 name 可能已含年级，避免显示成“高二高二17班”。
          id: Number(cls.id),
          name: cls.grade_name && !String(cls.name || '').startsWith(cls.grade_name) ? `${cls.grade_name}${cls.name || ''}` : (cls.name || `班级 ${cls.id}`),
        })), classIndex: 0, result: null, index: 0,
      };
      const first = this.handoutResultView.classes[0];
      if (!first) { this.message = '该讲义还未发送到班级'; return true; }
      const empty = await this.fetchHandoutResult(this.handoutResultView, first);
      const students = this.handoutResultView.result.stu_list || [];
      this.message = `「${row.name}」· ${first.name} · ${empty ? '无答题记录' : `${students.length} 名学生`} · Tab 切换班级 · Esc 返回`;
    });
  }

  async handleHandoutResult(str, key = {}) {
    const view = this.handoutResultView;
    if (!view) return true;
    const students = view.result?.stu_list || [];
    if (key.name === 'escape' || str === 'b') { this.handoutResultView = null; this.message = '已关闭讲义结果'; return true; }
    if (key.name === 'tab' && view.classes.length > 1) {
      view.classIndex = (view.classIndex + 1) % view.classes.length;
      view.index = 0;
      return this.operation(async () => {
        const cls = view.classes[view.classIndex];
        const empty = await this.fetchHandoutResult(view, cls);
        this.message = `${view.handoutName} · ${cls.name} · ${empty ? '无答题记录' : `${(view.result.stu_list || []).length} 名学生`}`;
      });
    }
    if (key.name === 'down' || str === 'j') { view.index = Math.min(Math.max(0, students.length - 1), view.index + 1); return true; }
    if (key.name === 'up' || str === 'k') { view.index = Math.max(0, view.index - 1); return true; }
    if (str === 'r') return this.operation(async () => {
      const cls = view.classes[view.classIndex];
      const empty = await this.fetchHandoutResult(view, cls);
      this.message = `讲义结果已刷新 · ${cls.name}${empty ? ' · 无答题记录' : ''}`;
    });
    return true;
  }

  // 讲义编辑表单键盘处理：字段间 Tab/↑↓ 切换，回车提交确认。
  handleHandoutEdit(str, key = {}) {
    if (this.handoutPicker) return this.handleHandoutPicker(str, key);
    const edit = this.handoutEdit;
    const fields = ['name', 'catalog', 'classes', 'time', 'content', 'save'];
    const currentIndex = fields.indexOf(edit.field);
    if (key.name === 'tab') {
      edit.field = fields[(currentIndex + 1) % fields.length];
      return true;
    }
    if (key.name === 'escape') { this.handoutEdit = null; this.message = '已退出讲义编辑'; return true; }
    if (edit.field === 'name' || edit.field === 'time') {
      if (key.name === 'backspace') {
        if (edit.field === 'name') edit.name = (edit.name || '').slice(0, -1);
        else edit.startTime = (edit.startTime || '').slice(0, -1);
        return true;
      }
      if (key.name === 'return' || key.name === 'enter') { edit.field = fields[(currentIndex + 1) % fields.length]; return true; }
      if (str && edit.field === 'name') { edit.name = (edit.name || '') + str; return true; }
      if (str && edit.field === 'time') { edit.startTime = (edit.startTime || '') + str; return true; }
      return true;
    }
    if (edit.field === 'catalog') {
      if (str === 'f') {
        return this.operation(async () => {
          const catalog = await this.features.loadCurrentCatalog();
          edit.catalogId = Number(catalog.catalog_id) || 0;
          edit.catalogName = catalog.catalog_name || `目录 ${edit.catalogId}`;
          this.message = `已选当前教材目录：${edit.catalogName}`;
        });
      }
      if (key.name === 'return' || key.name === 'enter') { edit.field = fields[(currentIndex + 1) % fields.length]; return true; }
      return true;
    }
    if (edit.field === 'classes') {
      const classEntries = [...this.store.classes.keys()];
      if (key.name === 'down' || str === 'j') { edit.clsCursor = Math.min(classEntries.length - 1, (edit.clsCursor ?? 0) + 1); return true; }
      if (key.name === 'up' || str === 'k') { edit.clsCursor = Math.max(0, (edit.clsCursor ?? 0) - 1); return true; }
      if (str === ' ') {
        const classId = this.store.metadata?.get(classEntries[edit.clsCursor ?? 0])?.id ?? 0;
        const index = edit.clsIds.indexOf(classId);
        if (index >= 0) edit.clsIds.splice(index, 1); else edit.clsIds.push(classId);
        return true;
      }
      if (key.name === 'return' || key.name === 'enter') { edit.field = fields[(currentIndex + 1) % fields.length]; return true; }
      return true;
    }
    if (edit.field === 'content') {
      if (key.name === 'return' || str === 'enter' || str === 'o') return this.openHandoutResourcePicker();
      if (str === 'x') {
        if (!edit.resources.length) { this.message = '内容为空'; return true; }
        edit.resources.splice(Math.max(0, Math.min(edit.contentCursor ?? 0, edit.resources.length - 1)), 1);
        edit.contentCursor = 0;
        this.message = `已移除 1 项，剩余 ${edit.resources.length} 项`;
        return true;
      }
      if (key.name === 'down' || str === 'j') { edit.contentCursor = Math.min(Math.max(0, edit.resources.length - 1), (edit.contentCursor ?? 0) + 1); return true; }
      if (key.name === 'up' || str === 'k') { edit.contentCursor = Math.max(0, (edit.contentCursor ?? 0) - 1); return true; }
      return true;
    }
    if (edit.field === 'save') {
      if (key.name === 'return' || key.name === 'enter' || str === 'y') {
        if (!edit.resources.length) { this.message = '讲义内容不能为空，先在“内容”字段按 Enter 从资源库选择'; return true; }
        this.confirmAction = { type: 'handout-save', entry: { id: edit.id, catalogId: edit.catalogId, oldCatalogId: edit.oldCatalogId, name: edit.name, shareType: 0, clsIds: edit.clsIds, startTime: edit.startTime || '', resources: edit.resources } };
        this.message = `确认${edit.isNew ? '创建' : '保存'}讲义「${edit.name}」？按 y 执行 / n 取消`;
        return true;
      }
      return true;
    }
    return true;
  }

  async handleFeatures(str, key = {}) {
    if (this.busy) return true;
    // 课堂工作台内部视图（学生/内容）独立处理，避免与班级列表键位冲突。
    if (this.featurePage === 'classroom' && this.features?.classroomWorkspace) return this.handleClassroomWorkspace(str, key);
    const rows = this.featureRows;
    if (this.featureDetail) {
      if (key.name === 'tab') { this.featureDetail = false; this.featurePage = 'evaluation'; return true; }
      if (key.name === 'up' || str === 'k') this.featureIndex = Math.max(0, this.featureIndex - 1);
      else if (key.name === 'down' || str === 'j') this.featureIndex = Math.min(Math.max(0, rows.length - 1), this.featureIndex + 1);
      else if (str === 'b' || key.name === 'escape') { this.featureDetail = false; this.featureIndex = this.featureClassIndex; }
      else if (str === 'r') return this.operation(async () => { await this.features.loadEvaluationDetail(this.featureType, this.features.report[`${this.featureType}_list`][this.featureClassIndex]); this.message = '评价明细已刷新'; });
      return true;
    }
    if (key.name === 'up' || str === 'k') this.featureIndex = Math.max(0, this.featureIndex - 1);
    else if (key.name === 'down' || str === 'j') this.featureIndex = Math.min(Math.max(0, rows.length - 1), this.featureIndex + 1);
    else if (key.name === 'tab') {
      const order = this.featureTabs;
      const current = this.featurePage === 'students' ? 'classes' : this.featurePage;
      const index = Math.max(0, order.indexOf(current));
      this.featurePage = order[(index + 1) % order.length];
      if (this.featurePage === 'classes') this.features.report = null;
      this.featureIndex = 0;
      this.featureDetail = false;
      if (this.featurePage === 'evaluation' && this.features) this.features.report = null;
      if (this.featurePage === 'classroom' && this.features) {
        if (this.features.classroomWorkspace) { this.featureIndex = 0; this.classroomView = 'students'; this.message = '已返回当前课堂工作台'; return true; }
        this.features.classroomInfo = null; this.features.onlineStudents = [];
      }
      return this.loadFeaturePage();
    }
    else if (str === '1') { this.featurePage = 'classes'; return this.loadFeaturePage(); }
    else if (str === '2') { this.featurePage = 'students'; return this.loadFeaturePage(); }
    else if (str === '3') { this.featurePage = 'evaluation'; this.featureDetail = false; this.features.report = null; this.featureType = 'student'; this.featureIndex = 0; return this.loadFeaturePage(); }
    else if (str === '4') {
      // 已有进行中的课堂时回到该工作台，避免以 lesson_id=0 再建新课堂。
      if (this.features.classroomWorkspace) { this.featurePage = 'classroom'; this.featureIndex = 0; this.message = '已返回当前课堂工作台'; return true; }
      this.featurePage = 'classroom'; this.featureIndex = 0; this.classroomView = 'students'; this.features.classroomInfo = null; this.features.onlineStudents = [];
      return this.loadFeaturePage();
    }
    else if (str === 'g' && this.featurePage === 'evaluation' && this.features.report) { this.featureType = this.featureType === 'student' ? 'group' : 'student'; this.featureIndex = 0; }
    else if (str === 's' && this.featurePage === 'evaluation') {
      this.evalSortIndex = (this.evalSortIndex + 1) % 4;
      if (this.features.report) return this.queryEvaluation();
    }
    else if ((key.name === 'return' || key.name === 'enter') && this.featurePage === 'classes' && this.selectedFeatureClass) { this.featurePage = 'students'; return this.loadFeaturePage(); }
    else if ((key.name === 'return' || key.name === 'enter') && this.featurePage === 'classroom' && !this.features.classroomWorkspace) {
      const row = rows[this.featureIndex];
      if (!row) this.message = '请先选择上课班级';
      else {
        this.classroomSelection = row;
        this.confirmAction = { type: 'classroom-start' };
        this.message = `确认后将读取并初始化「${row.class_name}」课堂工作台，继续？按 y 确认 / n 取消`;
      }
    }
    else if (str === 'x' && this.featurePage === 'classroom' && this.features.classroomWorkspace) {
      this.confirmAction = { type: 'classroom-end' };
      this.message = '确认结束当前课堂？按 y 确认 / n 取消';
    }
    else if (str === 'a' && this.featurePage === 'classroom' && this.features.classroomWorkspace) {
      this.confirmAction = { type: 'classroom-analysis' };
      this.message = '确认生成当前课堂分析？按 y 确认 / n 取消';
    }
    else if ((key.name === 'return' || key.name === 'enter') && this.featurePage === 'evaluation' && this.features.report && rows[this.featureIndex]) return this.openFeatureDetail();
    else if ((key.name === 'return' || key.name === 'enter') && this.featurePage === 'evaluation' && !this.features.report) {
      const selectedOption = this.evaluationClasses[this.featureIndex];
      const option = this.features.evalOptions.find(item => Number(item.class_id) === Number(selectedOption?.class_id));
      if (!option) this.message = '请先选班级';
      else { this.featureClassIndex = this.featureIndex; return this.queryEvaluation(); }
    }
    else if (str === 'r') return this.featureDetail ? this.refreshFeatureDetail() : this.featurePage === 'evaluation' && this.features.report ? this.queryEvaluation() : this.featurePage === 'classroom' && this.features.classroomInfo ? this.loadOnlineStudents() : this.loadFeaturePage();
    else if (str === 'b') { this.page = 'score'; this.message = '返回学生评分'; }
    return true;
  }

  // 课堂工作台：s 学生名册 / c 课堂内容；内容子页 Tab 切换讲义/作业/考试/权限。
  async handleClassroomWorkspace(str, key = {}) {
    const rows = this.featureRows;
    if (str === 's') { this.classroomView = 'students'; this.featureIndex = 0; this.message = '学生在线名册'; return true; }
    if (str === 'c') { this.classroomView = 'content'; this.featureIndex = 0; this.message = '课堂内容 · Tab 切换讲义/作业/考试/权限'; return true; }
    // 课堂进行中仍可切到其他业务页；按 4 返回本课堂工作台。
    if (str === '1') { this.featurePage = 'classes'; return this.loadFeaturePage(); }
    if (str === '2') { this.featurePage = 'students'; return this.loadFeaturePage(); }
    if (str === '3') { this.featurePage = 'evaluation'; this.featureDetail = false; this.features.report = null; this.featureType = 'student'; this.featureIndex = 0; return this.loadFeaturePage(); }
    if (key.name === 'up' || str === 'k') { this.featureIndex = Math.max(0, this.featureIndex - 1); return true; }
    if (key.name === 'down' || str === 'j') { this.featureIndex = Math.min(Math.max(0, rows.length - 1), this.featureIndex + 1); return true; }
    if (str === 'x') { this.confirmAction = { type: 'classroom-end' }; this.message = '确认结束当前课堂？按 y 确认 / n 取消'; return true; }
    if (str === 'a') { this.confirmAction = { type: 'classroom-analysis' }; this.message = '确认生成当前课堂分析？按 y 确认 / n 取消'; return true; }
    if (str === 'r') return this.loadOnlineStudents();
    if (str === 'b') { this.page = 'score'; this.message = '返回学生评分'; return true; }
    if (this.classroomView === 'content') {
      // 内容视图下 Tab 切换内容子页；切回其他业务页用 1/2/3。
      if (key.name === 'tab') {
        const order = ['handouts', 'tasks', 'exams', 'permissions'];
        const labels = { handouts: '课堂讲义', tasks: '课堂作业', exams: '课堂考试', permissions: '课堂权限' };
        this.classroomContentTab = order[(order.indexOf(this.classroomContentTab) + 1) % order.length];
        this.featureIndex = 0;
        this.message = `课堂内容 · ${labels[this.classroomContentTab]}`;
        return true;
      }
      if (str === 'e' && this.classroomContentTab === 'handouts') {
        const row = rows[this.featureIndex];
        if (!row) { this.message = '请先选择课堂讲义'; return true; }
        this.confirmAction = { type: 'material-end', params: { objectId: row.object_id, lessonId: this.features.classroomInfo?.lesson_id, fileType: -1 } };
        this.message = `确认结束「${row.name || '课堂讲义'}」的材料下发？按 y 确认 / n 取消`;
        return true;
      }
      return true;
    }
    if (key.name === 'tab') {
      const order = this.featureTabs;
      const index = Math.max(0, order.indexOf('classroom'));
      this.featurePage = order[(index + 1) % order.length];
      if (this.featurePage === 'evaluation') this.features.report = null;
      this.featureIndex = 0;
      this.featureDetail = false;
      return this.loadFeaturePage();
    }
    return true;
  }

  async queryEvaluation() {
    const selected = this.evaluationClasses[this.featureClassIndex];
    const option = this.features.evalOptions.find(item => Number(item.class_id) === Number(selected?.class_id));
    if (!option) { this.message = '请先选班级'; return true; }
    return this.operation(async () => {
      const report = await this.features.loadEvaluation({ classId: Number(option.class_id), subjectId: 0, keyword: this.evalKeyword, sort: ['score_desc', 'score_asc', 'name_asc', 'count_desc'][this.evalSortIndex] });
      this.featureIndex = 0;
      this.message = `${report.class_info?.name || option.class_name} · ${report.start_date} 至 ${report.end_date}`;
    });
  }

  async refreshFeatureDetail() {
    const row = this.features.report?.[`${this.featureType}_list`]?.[this.featureClassIndex];
    if (!row) { this.message = '明细对象已不存在，请返回报表后重新选择'; return true; }
    return this.operation(async () => {
      await this.features.loadEvaluationDetail(this.featureType, row);
      this.message = `${row.name} · ${this.features.detail.detail_list.length} 条评价明细`;
    });
  }

  async openFeatureDetail() {
    const row = this.featureRows[this.featureIndex];
    if (!row) return true;
    return this.operation(async () => {
      await this.features.loadEvaluationDetail(this.featureType, row);
      this.featureClassIndex = this.featureIndex;
      this.featureDetail = true;
      this.featureIndex = 0;
      this.message = `${row.name} · ${this.features.detail.detail_list.length} 条评价明细`;
    });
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

// 会话启动：优先用环境变量或本机保存的会话；失败时进入交互登录。
// 返回 { store, info, account }，account 为用于展示与持久化的账号信息。
async function bootstrapSession({ forceLogin = false } = {}) {
  // forceLogin 用于“添加账号”：跳过环境变量与本机会话，强制回到登录界面。
  let session = !forceLogin && process.env.FIVEG_SESSIONID && process.env.FIVEG_UID
    ? { uid: process.env.FIVEG_UID, sessionid: process.env.FIVEG_SESSIONID, uuid: process.env.FIVEG_UUID }
    : (forceLogin ? null : await loadSession());
  let client = new ApiClient({ ...session, sessionInvalidHandler: () => clearSession().catch(() => {}) });
  let info = null;
  if (session) {
    try {
      info = await client.request('/tea/test/teaching/tea/info/');
      if (!info?.id) throw new Error('教师信息缺少学校 ID');
      client.schoolId = info.id;
    } catch (error) {
      if (!client.expired) throw error;
      await clearSession();
      client = new ApiClient({ uuid: process.env.FIVEG_UUID, sessionInvalidHandler: () => clearSession().catch(() => {}) });
      session = null;
    }
  }
  if (!session) {
    client = await authenticate(client);
    info = await client.request('/tea/test/teaching/tea/info/');
    if (!info?.id) throw new Error('教师信息缺少学校 ID');
    client.schoolId = info.id;
  }
  client.sessionInvalidHandler = () => clearSession().catch(() => {});
  const account = { uid: String(client.uid), sessionid: client.sessionid, uuid: client.uuid, name: info?.tea_name || '', schoolName: info?.name || '' };
  await saveAccount(account);
  const store = new RealStore(client);
  await store.initialize();
  return { store, info, account };
}

// 用已保存的账号重建会话：添加账号被取消时恢复原账号，不退出程序。
async function restoreSession(account) {
  const client = new ApiClient({ uid: account.uid, sessionid: account.sessionid, uuid: account.uuid });
  const info = await client.request('/tea/test/teaching/tea/info/');
  if (!info?.id) throw new Error('教师信息缺少学校 ID');
  client.schoolId = info.id;
  client.sessionInvalidHandler = () => clearSession().catch(() => {});
  const store = new RealStore(client);
  await store.initialize();
  return { store, info, account };
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('请在交互终端运行：node tui.js');
    process.exitCode = 1;
    return;
  }
  let boot;
  try {
    boot = await bootstrapSession();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }
  // 账号切换的“添加账号”需要重新走登录界面；登录成功后带着新 store 重建 App。
  for (;;) {
    const app = new App(boot.store);
    app.currentAccountUid = String(boot.account.uid);
    const outcome = await runApp(app);
    if (outcome?.type !== 'login') break;
    try {
      boot = await bootstrapSession({ forceLogin: true });
    } catch (error) {
      if (error.message !== '已取消登录') {
        console.error(error.message);
        process.exitCode = 1;
        return;
      }
      try { boot = await restoreSession(boot.account); }
      catch (restoreError) {
        console.error(restoreError.message);
        process.exitCode = 1;
        return;
      }
    }
  }
}

// 运行主界面直到退出；返回 { type: 'login' } 表示需要回到登录页添加/切换账号。
function runApp(app) {
  return new Promise(resolve => {
    const wasRaw = process.stdin.isRaw;
    let stopped = false;
    const finish = (outcome = null) => {
      if (stopped) return;
      stopped = true;
      input.keyboard.removeListener('keypress', onKey);
      input.close();
      process.stdout.removeListener('resize', draw);
      process.stdin.setRawMode(Boolean(wasRaw));
      process.stdin.pause();
      process.stdout.write(`${DISABLE_MOUSE}\x1b[0m\x1b[?25h\x1b[?1049l`);
      resolve(outcome);
    };
    const stop = () => finish(app.exitOutcome);
    const draw = () => !stopped && process.stdout.write(`\x1b[H${app.render(process.stdout.columns, process.stdout.rows)}\x1b[J`);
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
    process.once('SIGTERM', () => { process.exitCode = 143; finish(); });
    process.once('SIGINT', () => finish());
    process.once('exit', () => finish());
    app.onChange = draw;
    draw();
    app.refresh(true).then(draw);
  });
}

if (require.main === module) main();
module.exports = { App, clip, bootstrapSession };
