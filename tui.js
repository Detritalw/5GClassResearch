#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

const readline = require('node:readline');
const { execFile } = require('node:child_process');
const { render, clip } = require('./ui');
const { ApiClient, RealStore } = require('./api');
const { authenticate } = require('./login');
const sessionStore = require('./session-store');
const { loadSession, saveSession, clearSession, loadAccounts, saveAccount, activateAccount, removeAccount } = sessionStore;
const apiCatalog = require('./api-catalog.json').entries;
const { FeatureStore } = require('./features');
const { RecordedUploadTask, uploadStatePath } = require('./recorded-task');
const { mouseInput, ENABLE_MOUSE, DISABLE_MOUSE } = require('./mouse');

const signed = value => value >= 0 ? `+${value}` : String(value);

class App {
  constructor(store) {
    this.store = store;
    this.live = store instanceof RealStore;
    this.openExternal = url => {
      const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
      const args = process.platform === 'darwin' ? [url] : process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
      execFile(command, args, error => {
        if (error) { this.message = '无法启动系统浏览器，请按 c 复制链接后手动打开'; this.onChange(); }
      });
    };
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
    this.classroomTimer = null;
    this.classroomPollBusy = false;
    this.classroomDrawPage = 1;
    this.classroomDraw = null;
    this.classroomPhotoPathInput = null;
    this.classroomScoreSelection = new Set();
    this.classroomActionBusy = false;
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
    // 分享给老师：网页 share_to_teacher，按年级列出教师并多选。objectType 3 讲义 / 4 作业 / 5 考试。
    this.handoutSharePicker = null;
    // 查看结果：网页 handouts_result，按班级列出学生分数与提交情况。
    this.handoutResultView = null;
    // 作业列表：与讲义同为当前教材 + 章节 + 状态链路；状态 3 全部 / 2 已截止 / 0,1 未截止。
    this.taskCatalogId = null;
    this.taskCatalogName = '';
    this.taskStatus = '3';
    this.taskPage = 1;
    this.taskPerPage = 12;
    this.taskChapterPicker = null;
    this.taskDetail = null;
    // 考试列表：网页版 v2 exam/index 的筛选视图 1 我的班级 / 2 我的试卷 / 3 我的任务。
    this.examView = 1;
    this.examSendStatus = 2;
    this.examPage = 1;
    this.examPerPage = 12;
    this.examDetail = null;
    // 作业/考试结果：按班级查看学生成绩，q 切题目正确率。
    this.objectResultView = null;
    // 发布：网页 publish-remind，定时/立即两种方式。
    this.publishPicker = null;
    // 作业/考试移动：复用章节树选择目标章节，确认后 POST move/object/info。
    this.moveChapterPicker = null;
    // 阅卷列表：网页 correct_list 的只读视图，按班级列出逐题批改情况。
    this.correctionView = null;
    // 作业/考试创建编辑：网页 task_make / exam_make 表单。
    this.taskEdit = null;
    this.examEdit = null;
    this.editResourcePicker = null;
    this.editTargetPicker = null;
    this.scoreEditor = null;
    this.rosterTool = null;
    this.rosterBackPage = null;
    // 德育表扬/警示编辑表单：pw 新建/编辑，删除走确认。
    this.moralEdit = null;
    // 德育模板编辑：名称/说明/启用 + 指标树增删，保存统一提交。
    this.moralTemplateEdit = null;
    // 德育设置：日/周/月命名串与授权教师。
    this.moralSettingsEdit = null;
    // 德育考评录入：班级 × 叶子指标 的分数网格。
    this.moralEvaluateEdit = null;
    // 德育考评班级明细：从详情页的班级行下钻，只读。
    this.moralEvaluateClassDetail = null;
    // 导出表格：网页 export_table 返回 JSON 预览数据，不是 XLSX 文件。
    this.moralEvaluateExport = null;
    // 课堂分析：网页 classAnalysis 的筛选（年级/班级/学科/教师/课堂类型/授课时间）+ 报告三件套。
    this.lessonAnalysisGradeId = 0;
    this.lessonAnalysisClassId = 0;
    this.lessonAnalysisSubjectId = 0;
    this.lessonAnalysisTeacherId = 0;
    this.lessonAnalysisType = -1;
    this.lessonAnalysisRange = '30';
    this.lessonAnalysisStart = '';
    this.lessonAnalysisEnd = '';
    this.lessonAnalysisPage = 1;
    this.lessonAnalysisPerPage = 20;
    this.lessonAnalysisFilters = null;
    this.lessonAnalysisReport = null;
    this.lessonAnalysisScorePicker = null;
    this.lessonAnalysisScoreDetailView = null;
    this.lessonAnalysisToolView = null;
    // 学情分析：网页 AnalysisNew 的五个视图（目标图谱/知识图谱/知识点/成绩表/任务统计）。
    this.studyView = 'graph';
    this.studyGradeId = 0;
    this.studyClassIds = [];
    this.studySubjectId = 0;
    this.studyBookId = 0;
    this.studyChapterId = 0;
    this.studyChapterName = '';
    this.studyDegree = 0;
    this.studyRange = '30';
    this.studyBegin = '';
    this.studyEnd = '';
    this.studyTypes = [401, 100, 200, 1020, 1030, 1010, 1000];
    this.studyIndex = 0;
    this.studyFilters = null;
    this.studyChapterPicker = null;
    this.studyGraph = null;
    this.studyKGraph = null;
    this.studyKnowledge = null;
    this.studyKnowledgeRows = [];
    this.studyKnowledgeDetail = null;
    this.studyKnowledgeQuestions = null;
    this.studyScore = null;
    this.studyScoreClass = null;
    this.studyScoreObject = null;
    this.studyScoreStudent = null;
    this.studyWork = null;
    this.studyWorkDetail = null;
    this.studyStudentPicker = null;
    this.studyStudent = null;
    this.studyFollow = new Set();
    // 历年学情：网页 HistoricalAnalysis，step 301/302/303 对应 年级/班级/学生 三个级别。
    this.studyHistoryMode = false;
    this.studyHistoryLevel = 'grade';
    this.studyHistoryTab = 'overview';
    this.studyHistoryYear = 0;
    this.studyHistorySemester = 0;
    this.studyHistoryGradeId = 0;
    this.studyHistoryClassType = 1;
    this.studyHistoryClassId = 0;
    this.studyHistoryStudentId = 0;
    this.studyHistoryStudentName = '';
    this.studyHistoryCrossClass = false;
    this.studyHistorySources = [];
    this.studyHistorySubjectId = 0;
    this.studyHistoryBookId = 0;
    this.studyHistoryChapterId = 0;
    this.studyHistoryChapterName = '';
    this.studyHistoryIndex = 0;
    this.studyHistorySortBy = 'comprehensive_score';
    this.studyHistorySortOrder = 'desc';
    this.studyHistoryFilters = null;
    this.studyHistoryStudentPicker = null;
    this.studyHistoryBookPicker = null;
    this.studyHistoryChapterPicker = null;
    this.studyHistoryQuestion = null;
    this.studyHistoryBooks = [];
    this.studyHistoryInfo = null;
    this.studyHistoryTable = null;
    this.studyHistoryGraph = null;
    this.studyHistoryClassKnowledge = [];
    this.studyHistoryQuestions = null;
    // 课堂录播：网页 ClassroomRecording，scope public/mine 两档，mine 另带评课与转码筛选。
    this.recordedPage = 1;
    this.recordedPerPage = 20;
    this.recordedScope = 'public';
    this.recordedGradeId = 0;
    this.recordedSubjectId = 0;
    this.recordedCourseType = 0;
    this.recordedTeachingTag = '';
    this.recordedIsReviewed = '';
    this.recordedTranscodeStatus = '';
    this.recordedKeyword = '';
    this.recordedKeywordInput = null;
    this.recordedTagInput = null;
    this.recordedDetail = null;
    this.recordedFilterPicker = null;
    this.recordedRefreshTimer = null;
    // 上传：网页 upload-recording 弹窗与后台任务状态机。
    this.recordedUpload = null;
    this.recordedUploadForm = null;
    this.recordedUploadPanel = false;
    this.recordedUploadFileInput = null;
    // 智能推送：网页 SmartPush 两个页签（1 智能推送 / 2 推送记录）。
    // create 页签保存教材、班级勾选与知识点行游标；records 页签保存来源、时间与分页。
    this.smartPushTab = 'create';
    this.smartPushBook = null;
    this.smartPushGradeId = 0;
    this.smartPushGrades = [];
    this.smartPushChecked = new Set();
    this.smartPushCursor = 0;
    this.smartPushScroll = 0;
    this.smartPushFocus = 'knowledge';
    this.smartPushClassCursor = 0;
    this.smartPushBookPicker = null;
    this.smartPushRecords = false;
    this.smartPushSource = 0;
    this.smartPushRange = 90;
    this.smartPushBegin = '';
    this.smartPushEnd = '';
    this.smartPushPage = 1;
    this.smartPushPerPage = 5;
    this.smartPushIndex = 0;
    this.smartPushDateInput = null;
    this.smartPushConfirm = null;
    this.smartPushResult = null;
    this.smartPushStudent = null;
    this.smartPushCorrection = null;
    this.smartPushEntities = [];
    // 德育考评列表筛选：类型 0 全部 / 1 日 / 2 周 / 3 月；日期默认近六个月（网页行为）。
    this.moralType = 0;
    this.moralPage = 1;
    this.moralPerPage = 10;
    this.moralBeginTime = '';
    this.moralEndTime = '';
    // 站内通知：网页 header-section 的未读分组（msg_type 1 报错资源 / 2 吉仔批改），列表走 /msg/all/。
    this.noticeType = 1;
    this.noticePage = 1;
    this.noticePerPage = 20;
    this.noticeIndex = 0;
    this.noticeDetail = null;
    // 账号切换：本机保存的多个登录账号，U 打开；添加账号会进入登录界面。
    this.accountPicker = null;
    this.exitOutcome = null;
    this.clientFactory = account => Object.assign(new ApiClient({
      uid: account.uid, sessionid: account.sessionid, uuid: account.uuid,
    }), { username: account.username || '', password: account.password || '' });
    this.accountsApi = { loadAccounts, saveAccount, activateAccount, removeAccount };
    this.currentAccountUid = store.client?.uid ? String(store.client.uid) : '';
  }

  // 切换账号后整体重装会话：新的 ApiClient 已通过 tea/info 校验，这里替换数据源并清空页面状态。
  installSession(store, info, uid) {
    this.stopClassroomPolling();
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
  get noticeBadge() { return this.features?.msgUnreadTotal || 0; }
  get noticeRows() { return this.features?.msgList || []; }

  // 通知分组来自 /msg/unread/ 的 unread 数组；接口暂时为空时用 HAR 观察到的两个固定分组兜底。
  noticeTabs() {
    const groups = this.features?.msgUnread || [];
    if (groups.length) {
      return groups.map(group => ({
        id: Number(group.id) || 0,
        title: group.title || `分组 ${group.id}`,
        unread: Array.isArray(group.children) ? group.children.length : 0,
      })).filter(tab => tab.id > 0);
    }
    return [{ id: 1, title: '报错资源', unread: 0 }, { id: 2, title: '吉仔批改', unread: 0 }];
  }

  noticeTabTitle(id) {
    return this.noticeTabs().find(tab => tab.id === Number(id))?.title || `分组 ${id}`;
  }

  async loadNoticeBadge() {
    if (!this.live || !this.features) return;
    try { await this.features.loadMsgUnread(); } catch { /* 未读角标失败不影响当前页面 */ }
  }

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
      if (hit?.action === 'browse-tab') {
        this.browsePage = hit.data;
        if (hit.data === 'study') {
          if (!this.live) { this.message = '学情分析仅能连接真实 API'; this.browsePage = 'handouts'; return true; }
          return this.loadStudyPage();
        }
        if (hit.data === 'smart-push') {
          if (!this.live) { this.message = '智能推送仅能连接真实 API'; this.browsePage = 'handouts'; return true; }
          this.smartPushIndex = 0;
          return this.loadSmartPushPage();
        }
        return this.loadBrowsePage();
      }
      // 讲义覆盖层（表单/详情/选择器）打开时，标题行按钮不生效，避免误刷新冲掉输入。
      if (this.browseOverlayOpen) {
        if (['browse-key', 'browse-back'].includes(hit?.action)) return true;
      }
      // 作业 / 考试卡片按钮与覆盖层点击
      if (hit?.action === 'task-action' || hit?.action === 'exam-action') {
        const { index, action } = hit.data || {};
        this.browseIndex = index;
        const row = this.browseRows[index];
        const kind = hit.action === 'task-action' ? 'task' : 'exam';
        if (action === 'publish' || action === 'republish') return this.openPublishPicker(row, kind);
        if (action === 'result') return this.openObjectResult(row, kind);
        if (action === 'share') return this.openHandoutSharePicker({ ...row, rs_id: kind === 'task' ? row.rs_id : (row.exam_id ?? row.id) }, kind === 'task' ? 4 : 5);
        if (action === 'move') return this.openMovePicker(row, kind);
        if (action === 'correct') return this.openCorrection(row, kind);
        if (action === 'edit') return kind === 'task' ? this.openTaskEditor(row) : this.openExamEditor(row);
        if (action === 'notice') return this.handleExamBrowse('t', {}, this.browseRows);
        if (action === 'collect') return this.handleExamBrowse('o', {}, this.browseRows);
        if (action === 'delete') return this.handleBrowse('d', {});
        return true;
      }
      if (hit?.action === 'task-urge') {
        this.browseIndex = hit.data;
        return this.handleTaskBrowse('u', {}, this.browseRows);
      }
      if (hit?.action === 'list-page') {
        const { kind, delta } = hit.data || {};
        return this.changeListPage(kind, delta);
      }
      if (hit?.action === 'publish-option') {
        if (!this.publishPicker) return true;
        this.publishPicker.index = hit.data;
        return this.handlePublishPicker('', { name: 'return' });
      }
      if (hit?.action === 'object-result-class') {
        const view = this.objectResultView;
        if (!view || hit.data === view.classIndex) return true;
        view.classIndex = hit.data;
        view.index = 0;
        return this.operation(async () => {
          await this.fetchObjectResult(view);
          this.message = `${view.name} · ${view.classes[view.classIndex].name} · ${view.mode === 'questions' ? `${(view.questions?.q_list || []).length} 道题` : `${(view.result.stu_list || []).length} 名学生`}`;
        });
      }
      if (hit?.action === 'object-result-row') {
        if (!this.objectResultView) return true;
        this.objectResultView.index = hit.data;
        return true;
      }
      if (hit?.action === 'correction-class') {
        const view = this.correctionView;
        if (!view || hit.data === view.classIndex) return true;
        view.classIndex = hit.data;
        view.index = 0;
        return this.operation(async () => {
          await this.fetchCorrection(view);
          this.message = `${view.name} · ${view.classes[view.classIndex].name} · ${view.questions.length} 道题`;
        });
      }
      if (hit?.action === 'correction-row') {
        if (!this.correctionView) return true;
        this.correctionView.index = hit.data;
        return true;
      }
      if (hit?.action === 'move-chapter') {
        if (!this.moveChapterPicker) return true;
        this.moveChapterPicker.index = hit.data;
        return this.handleMovePicker('', { name: 'return' });
      }
      if (hit?.action === 'task-chapter') {
        if (!this.taskChapterPicker) return true;
        this.taskChapterPicker.index = hit.data;
        return this.handleTaskChapterPicker('', { name: 'return' });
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
      if (hit?.action === 'edit-resource') {
        if (!this.editResourcePicker) return true;
        this.editResourcePicker.index = hit.data;
        return this.handleEditResourcePicker(' ', {});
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
      if (hit?.action === 'recorded-page') return this.changeRecordedPage(hit.data);
      if (hit?.action === 'lesson-analysis-page') return this.changeLessonAnalysisPage(hit.data);
      // 上传表单与任务面板的鼠标命中：字段聚焦、提交、暂停/继续/取消。
      if (hit?.action === 'recorded-upload-field' && this.recordedUploadForm) {
        this.recordedUploadForm.field = hit.data;
        return true;
      }
      if (hit?.action === 'recorded-upload-submit' && this.recordedUploadForm) {
        this.recordedUploadForm.field = 'save';
        return this.handleRecordedUploadForm('', { name: 'return' });
      }
      if (hit?.action === 'recorded-upload-action' && this.recordedUploadPanel) {
        return this.handleRecordedUploadPanel(hit.data, {});
      }
      if (hit?.action === 'recorded-row') {
        this.browseIndex = hit.data;
        const row = this.browseRows[this.browseIndex];
        if (row) { this.recordedDetail = { row, index: this.browseIndex }; this.message = '录播详情 · Enter/p 播放并计数 · d 删除（需确认） · Esc 返回'; }
        return true;
      }
      if (hit?.action === 'study-view') { this.studyView = hit.data; this.studyIndex = 0; return this.loadStudyPage(); }
      if (hit?.action === 'push-tab') {
        const tab = hit.data;
        if (tab === this.smartPushTab) return true;
        this.smartPushTab = tab;
        this.smartPushIndex = 0;
        return tab === 'create' ? this.loadSmartPushPage() : this.loadSmartPushRecords();
      }
      if (hit?.action === 'push-knowledge') { this.smartPushFocus = 'knowledge'; this.smartPushCursor = hit.data; return this.handleSmartPush(' ', {}); }
      if (hit?.action === 'push-class') { this.smartPushFocus = 'classes'; this.smartPushClassCursor = hit.data; return this.handleSmartPush(' ', {}); }
      if (hit?.action === 'push-submit') { this.smartPushFocus = 'action'; return this.submitSmartPush(); }
      if (hit?.action === 'push-book') return this.openSmartPushBookPicker();
      if (hit?.action === 'push-source') { this.smartPushSource = hit.data; this.smartPushPage = 1; return this.loadSmartPushRecords(); }
      if (hit?.action === 'push-range') { this.smartPushRange = hit.data; this.smartPushBegin = ''; this.smartPushEnd = ''; this.smartPushPage = 1; return this.loadSmartPushRecords(); }
      if (hit?.action === 'push-date') {
        const { beginDate, endDate } = this.smartPushRangeDates();
        this.smartPushDateInput = `${beginDate}~${endDate}`;
        this.message = '输入时间范围 YYYY-MM-DD~YYYY-MM-DD · Enter 查询 · Esc 取消';
        return true;
      }
      if (hit?.action === 'push-page') return this.changeSmartPushPage(hit.data);
      if (hit?.action === 'push-row') { this.smartPushIndex = hit.data; return this.openPushResult(this.smartPushRows[hit.data]); }
      if (hit?.action === 'push-action') {
        const { index, action } = hit.data || {};
        this.smartPushIndex = index;
        if (action === 'result') return this.openPushResult(this.smartPushRows[index]);
        if (action === 'correct') return this.openPushCorrection(this.smartPushRows[index]);
        if (action === 'remind') return this.handleSmartPush('u', {});
        if (action === 'delete') return this.handleSmartPush('d', {});
        return true;
      }
      if (hit?.action === 'push-result-class') {
        const view = this.smartPushResult;
        if (!view) return true;
        view.classIndex = hit.data;
        view.index = 0;
        return this.operation(async () => { await this.fetchPushResult(view); this.message = `${view.name} · ${view.classes[view.classIndex]?.name || '-'}`; });
      }
      if (hit?.action === 'push-student-row') {
        const view = this.smartPushResult;
        if (!view) return true;
        view.index = hit.data;
        return this.openPushStudent(view.result?.stu_list?.[hit.data]);
      }
      if (hit?.action === 'push-book-row' && this.smartPushBookPicker) {
        this.smartPushBookPicker.index = hit.data;
        return this.handleSmartPush('', { name: 'return' });
      }
      if (hit?.action === 'push-correct-row' && this.smartPushCorrection) {
        this.smartPushCorrection.index = hit.data;
        return this.openPushGrading(hit.data);
      }
      if (hit?.action === 'push-grade-tab' && this.smartPushCorrection?.grading) {
        this.smartPushCorrection.grading.tab = hit.data;
        this.smartPushCorrection.grading.index = 0;
        return true;
      }
      if (hit?.action === 'push-grade-row' && this.smartPushCorrection?.grading) {
        this.smartPushCorrection.grading.index = hit.data;
        return true;
      }
      if (hit?.action === 'history-tab') {
        this.studyHistoryTab = hit.data;
        this.studyHistoryIndex = 0;
        return this.loadStudyHistoryPage();
      }
      if (hit?.action === 'history-row') {
        this.studyHistoryIndex = hit.data;
        return this.handleStudyHistory('', { name: 'return' });
      }
      if (hit?.action === 'history-picker-row') {
        const picker = this.studyHistoryStudentPicker || this.studyHistoryBookPicker || this.studyHistoryChapterPicker;
        if (picker) { picker.index = hit.data; return this.handleStudyHistory('', { name: 'return' }); }
        return true;
      }
      if (hit?.action === 'study-row') {
        this.studyIndex = hit.data;
        return this.handleStudy('', { name: 'return' });
      }
      if (hit?.action === 'study-detail-row') { if (this.studyKnowledgeDetail) this.studyKnowledgeDetail.index = hit.data; return true; }
      if (hit?.action === 'study-score-row') {
        if (this.studyScoreObject) { this.studyScoreObject.index = hit.data; return true; }
        if (this.studyScoreStudent) { this.studyScoreStudent.index = hit.data; return true; }
        if (this.studyScoreClass) { this.studyScoreClass.index = hit.data; return this.handleStudy('', { name: 'return' }); }
        return true;
      }
      if (hit?.action === 'study-chapter-row') { if (this.studyChapterPicker) { this.studyChapterPicker.index = hit.data; return this.handleStudy('', { name: 'return' }); } return true; }
      if (hit?.action === 'study-student-row') { if (this.studyStudentPicker) { this.studyStudentPicker.index = hit.data; return this.handleStudy('', { name: 'return' }); } return true; }
      if (hit?.action === 'account-open') return this.openAccountPicker();
      if (hit?.action === 'main-tab') return this.openMainTab(hit.data);
      if (hit?.action === 'moral-eval-row') { if (this.moralEvaluateEdit) this.moralEvaluateEdit.classIndex = hit.data; }
      if (hit?.action === 'moral-eval-class-row' && this.moralEvaluateDetail) { this.moralEvaluateDetail.index = hit.data; return true; }
      if (hit?.action === 'moral-export-row' && this.moralEvaluateExport) { this.moralEvaluateExport.index = hit.data; return true; }
      if (hit?.action === 'browse-row') { if (this.rosterTool) { if (this.rosterTool.importPicker) this.rosterTool.importPicker[this.rosterTool.importPicker.field === 'grade' ? 'gradeIndex' : 'classIndex'] = hit.data; else this.rosterTool.index = hit.data; } else this.browseIndex = hit.data; if (!this.rosterTool && this.browsePage === 'lesson-analysis' && !this.browseOverlayOpen) return this.openLessonAnalysisReport(this.browseRows[hit.data]); }
      if (hit?.action === 'browse-back') { this.page = 'score'; this.message = '返回学生评分'; }
      if (hit?.action === 'browse-key') return this.handle(hit.data, {});
      return true;
    }
    if (this.page === 'notice') {
      if (this.busy) return true;
      if (this.confirmAction) {
        if (event.action !== 'click') return true;
        const actionHit = (this.hits || []).slice().reverse().find(r => event.x >= r.x && event.x < r.x + r.w && event.y >= r.y && event.y < r.y + r.h);
        if (actionHit?.action === 'confirm-action') return this.handle('y');
        if (actionHit?.action === 'cancel-action') return this.handle('n');
        return true;
      }
      if (event.action !== 'click') {
        const step = event.action === 'up' ? -1 : 1;
        if (!this.noticeDetail) this.noticeIndex = Math.max(0, Math.min(this.noticeRows.length - 1, this.noticeIndex + step));
        return true;
      }
      const hit = (this.hits || []).slice().reverse().find(r => event.x >= r.x && event.x < r.x + r.w && event.y >= r.y && event.y < r.y + r.h);
      if (hit?.action === 'notice-tab') return this.switchNoticeType(hit.data);
      if (hit?.action === 'notice-row') { this.noticeIndex = hit.data; return this.openNoticeDetail(this.noticeRows[hit.data]); }
      if (hit?.action === 'notice-key') return this.handleNotice(hit.data, {});
      if (hit?.action === 'notice-back') { if (this.noticeDetail) this.noticeDetail = null; else this.page = 'score'; return true; }
      if (hit?.action === 'account-open') return this.openAccountPicker();
      if (hit?.action === 'main-tab') return this.openMainTab(hit.data);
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
      if (hit?.action === 'classroom-key') return this.handleClassroomWorkspace(hit.data, {});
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
      this.page = 'browse'; this.browseIndex = 0; this.message = '教学资源浏览 · ↑↓ 选择 · 1-9 切换';
      return this.loadBrowsePage();
    }
    if (tab === 'notice') {
      if (!this.live) { this.message = '站内通知仅能连接真实 API'; return true; }
      this.page = 'notice';
      this.noticeIndex = 0;
      this.noticeDetail = null;
      return this.loadNoticePage();
    }
    if (tab === 'workspace') {
      if (!this.live) { this.message = 'API 工作台仅能连接真实 API'; return true; }
      this.page = 'workspace'; this.message = '只读接口工作台 · ↑↓ 选择 · Enter 执行'; return true;
    }
    if (tab === 'study') {
      if (!this.live) { this.message = '学情分析仅能连接真实 API'; return true; }
      this.clearHandoutFlow();
      this.page = 'browse';
      this.browsePage = 'study';
      this.studyHistoryMode = false;
      this.message = '学情分析 · 1-5 切换视图 · F 筛选 · c 章节 · s 学生 · H 历年学情';
      return this.loadStudyPage();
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
    if (this.page === 'features' && this.featurePage === 'classroom' && ['analysis', 'handout-detail'].includes(this.classroomView) && this.features?.classroomWorkspace && !this.confirmAction) return this.handleClassroomWorkspace(str, key);
    if (this.classroomPhotoPathInput !== null && this.page === 'features' && this.featurePage === 'classroom' && this.features?.classroomWorkspace) return this.handleClassroomWorkspace(str, key);
    if (this.confirmAction) {
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'roster-class-create') {
        const state = this.rosterTool;
        if (!state || state.form !== 'create-class') { this.confirmAction = null; this.message = '创建表单已失效'; return true; }
        const action = this.confirmAction; this.confirmAction = null;
        return this.operation(async () => { const result = await this.features.createVirtualClass({ gradeId: state.gradeId, name: state.name, subjectIds: [...state.subjectIds] }); if (!Number(result?.id)) throw new Error('服务端未返回有效班级 ID'); state.form = null; await this.features.loadClasses(); state.classes = this.features.classes; this.message = `虚拟班「${state.name}」已创建，ID ${result.id}`; });
      }
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'roster-class-delete') {
        const action = this.confirmAction; this.confirmAction = null;
        return this.operation(async () => {
          await this.features.deleteVirtualClass(action.classId);
          await this.features.loadClasses();
          this.rosterTool.classes = this.features.classes;
          this.rosterTool.index = 0;
          this.message = `虚拟班「${action.name}」已删除`;
        });
      }
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'roster-group-delete') {
        const groupId = this.confirmAction.groupId; this.confirmAction = null;
        return this.operation(async () => { await this.features.deleteGroup(groupId); this.rosterTool.groups = await this.features.loadGroups(this.rosterTool.classId); this.message = '小组已删除'; });
      }
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'roster-group-save') {
        const action = this.confirmAction; this.confirmAction = null;
        return this.operation(async () => {
          await this.features.saveGroup({ classId: action.classId, groupId: action.groupId, name: action.name, students: action.students });
          this.rosterTool.groups = await this.features.loadGroups(action.classId);
          this.rosterTool.group = null; this.rosterTool.mode = 'groups';
          this.message = `小组「${action.name}」已保存`;
        });
      }
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'roster-label-save') {
        const action = this.confirmAction; this.confirmAction = null;
        return this.operation(async () => {
          await this.features.saveClassLabel({ labelId: action.labelId, name: action.name, classId: action.classId, subjectId: action.subjectId, studentIds: action.studentIds });
          this.rosterTool.labels = await this.features.loadClassLabels(action.classId, action.subjectId);
          this.rosterTool.form = null; this.rosterTool.label = null;
          this.message = `标签「${action.name}」已保存`;
        });
      }
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'roster-student-add') {
        const action = this.confirmAction; this.confirmAction = null;
        return this.operation(async () => {
          const result = await this.features.addStudent({ classId: action.classId, name: action.name, username: action.username, force: action.force });
          if (result.status === 2 && !action.force) {
            this.message = `该学生已在${result.clsName || '其他班级'}，按 y 确认强制转入本班 / n 取消`;
            this.confirmAction = { ...action, force: true };
            return;
          }
          this.rosterTool.form = null;
          this.rosterTool.students = await this.features.loadStudents(action.classId);
          this.message = `学生「${action.name}」已加入班级`;
        });
      }
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'roster-students-import') {
        const action = this.confirmAction; this.confirmAction = null;
        return this.operation(async () => {
          const notice = await this.features.addStudentsFromClass({ classId: action.classId, studentIds: action.studentIds });
          this.rosterTool.importPicker = null;
          this.rosterTool.selected.clear();
          this.rosterTool.mode = 'students';
          this.rosterTool.index = 0;
          this.rosterTool.students = await this.features.loadStudents(action.classId);
          this.message = notice || `已加入 ${action.studentIds.length} 名学生`;
        });
      }
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'roster-students-remove') {
        const action = this.confirmAction; this.confirmAction = null;
        return this.operation(async () => {
          await this.features.removeStudents({ classId: action.classId, studentIds: action.studentIds });
          this.rosterTool.selected.clear();
          this.rosterTool.students = await this.features.loadStudents(action.classId);
          this.message = `已从班级移出 ${action.studentIds.length} 名学生`;
        });
      }
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'roster-student-labels') {
        const action = this.confirmAction; this.confirmAction = null;
        return this.operation(async () => {
          await this.features.saveStudentLabels({ classId: action.classId, studentId: action.studentId, labelIds: action.labelIds });
          this.rosterTool.studentLabel = null;
          this.message = `学生「${action.name}」的个人标签已保存`;
        });
      }
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'roster-student-reset') {
        const action = this.confirmAction; this.confirmAction = null;
        return this.operation(async () => {
          await this.features.resetStudentPassword(action.username);
          this.message = `学生「${action.name}」密码已重置为默认密码，请提醒其登录后修改`;
        });
      }
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'roster-label-delete') {
        const action = this.confirmAction; this.confirmAction = null;
        return this.operation(async () => {
          await this.features.saveClassLabel({ labelId: action.labelId, classId: this.rosterTool.classId, subjectId: this.rosterTool.subjectId, remove: true });
          this.rosterTool.labels = await this.features.loadClassLabels(this.rosterTool.classId, this.rosterTool.subjectId);
          this.message = `标签「${action.name}」已删除`;
        });
      }
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'moral-template-save') {
        const action = this.confirmAction; this.confirmAction = null;
        return this.operation(async () => {
          await this.features.saveMoralTemplate(action.entry);
          this.moralTemplateEdit = null;
          await this.features.loadMoralTemplates();
          this.browseIndex = 0;
          this.message = '德育模板已保存';
        });
      }
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'moral-target-add') {
        const action = this.confirmAction; this.confirmAction = null;
        return this.operation(async () => {
          const result = await this.features.addMoralTemplateTarget(action.entry);
          if (!result.targetId) throw new Error('服务端未返回指标 ID');
          const detail = await this.features.loadMoralTemplateDetail(action.entry.tmpId);
          if (this.moralTemplateEdit) {
            this.moralTemplateEdit.targets = detail.targets;
            this.moralTemplateEdit.addTarget = null;
          }
          this.message = `指标「${action.entry.name}」已新增，ID ${result.targetId}`;
        });
      }
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'moral-evaluate-save') {
        const action = this.confirmAction; this.confirmAction = null;
        return this.operation(async () => {
          await this.features.saveMoralEvaluate(action.entry);
          this.moralEvaluateEdit = null;
          await this.features.loadMoralEvaluations({ teaId: await this.features.loadTeacherId() });
          this.browseIndex = 0;
          this.message = '德育考评已保存';
        });
      }
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'moral-settings-save') {
        const action = this.confirmAction; this.confirmAction = null;
        return this.operation(async () => {
          await this.features.saveMoralSettings(action.entry);
          this.moralSettingsEdit = null;
          await this.features.loadMoralSettings();
          this.message = '德育设置已保存；如移除了自己的权限，请重新登录确认';
        });
      }
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'moral-praise-delete') {
        const action = this.confirmAction; this.confirmAction = null;
        return this.operation(async () => {
          await this.features.deleteMoralPraiseWarn(action.pwId);
          await this.features.loadMoralPraiseWarn();
          this.browseIndex = 0;
          this.message = '表扬警示记录已删除';
        });
      }
      if ((str === 'y' || str === 'Y') && this.confirmAction.type === 'moral-praise-save') {
        const action = this.confirmAction; this.confirmAction = null;
        return this.operation(async () => {
          await this.features.saveMoralPraiseWarn(action.entry);
          this.moralEdit = null;
          await this.features.loadMoralPraiseWarn();
          this.browseIndex = 0;
          this.message = '表扬警示已保存';
        });
      }
      if (str === 'y' || str === 'Y') {
        const action = this.confirmAction;
        this.confirmAction = null;
        if (action.type === 'classroom-wps-preview') return this.operation(async () => {
          const material = (this.features.classroomHandoutDetail?.q_list || []).find(item => Number(item.resource_type) === 2 && item.file_url);
          if (!material) throw new Error('当前讲义没有可预览的 PPT 文件');
          const token = await this.features.getClassroomHandoutPreviewToken(material.file_url);
          token.weboffice_url ||= token.preview_url || token.url;
          if (!token.weboffice_url) { this.features.classroomPreviewToken = null; throw new Error('令牌响应未包含 WPS 预览链接'); }
          this.features.classroomPreviewToken = token;
          await this.features.ensureClassroomPreviewToken();
          this.openExternal(this.features.classroomPreviewToken.weboffice_url);
          this.message = 'WPS 预览链接已获取并请求浏览器打开；如未打开，请按 c 复制';
        });
        return this.executeConfirmedAction(action);
      }
      if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消操作。'; }
      return true;
    }
    // 录播覆盖层与单行输入独占键盘：标题、路径里的 q/U/w/f/g 等字母不能触发全局快捷键。
    if (this.page === 'browse' && (this.recordedDetail || this.recordedFilterPicker || this.recordedUploadForm || this.recordedUploadPanel || this.recordedKeywordInput !== null || this.recordedTagInput !== null || this.recordedUploadFileInput !== null)) {
      const typing = this.recordedUploadForm || this.recordedKeywordInput !== null || this.recordedTagInput !== null || this.recordedUploadFileInput !== null;
      if (!typing && (str === 'q' || str === 'Q')) { this.stopClassroomPolling(); return false; }
      return this.handleBrowse(str, key);
    }
    // 课堂分析覆盖层同样独占键盘：w 查看讲义、b/Esc 逐层返回，避免被全局 b/w 抢走。
    if (this.page === 'browse' && (this.lessonAnalysisFilters || this.lessonAnalysisReport || this.lessonAnalysisToolView || this.lessonAnalysisScorePicker || this.lessonAnalysisScoreDetailView)) {
      if (str === 'q' || str === 'Q') { this.stopClassroomPolling(); return false; }
      return this.handleBrowse(str, key);
    }
    // 学情分析覆盖层同样独占键盘：b/Esc 逐层返回，w/f 等全局键不能抢走覆盖层按键。
    if (this.page === 'browse' && this.browsePage === 'study' && (this.studyFilters || this.studyChapterPicker || this.studyStudentPicker || this.studyKnowledgeDetail || this.studyScoreClass || this.studyScoreObject || this.studyScoreStudent || this.studyWorkDetail || this.studyHistoryFilters || this.studyHistoryStudentPicker || this.studyHistoryBookPicker || this.studyHistoryChapterPicker || this.studyHistoryQuestion)) {
      if (str === 'q' || str === 'Q') { this.stopClassroomPolling(); return false; }
      return this.handleBrowse(str, key);
    }
    // 智能推送覆盖层同样独占键盘：教材选择、结果、学生作答与批改视图里的 b/r/u 等不能触发全局快捷键。
    if (this.page === 'browse' && this.browsePage === 'smart-push' && (this.smartPushBookPicker || this.smartPushResult || this.smartPushStudent || this.smartPushCorrection || this.smartPushDateInput !== null)) {
      if (str === 'q' || str === 'Q') { this.stopClassroomPolling(); return false; }
      return this.handleBrowse(str, key);
    }
    // 智能推送页面的 c/r/g/f/t 属于页面自身（切换班级焦点、刷新得分率、切年级），先于全局刷新与切班截获。
    if (this.page === 'browse' && this.browsePage === 'smart-push') {
      if (str === 'q' || str === 'Q') { this.stopClassroomPolling(); return false; }
      if (str === 'U' && this.live) return this.openAccountPicker();
      if (str === 'N' && this.live) return this.openMainTab('notice');
      return this.handleBrowse(str, key);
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
    if (str === 'q' || str === 'Q') { this.stopClassroomPolling(); return false; }
    // 账号面板是全局覆盖层，优先于页面键位。
    if (this.accountPicker) return this.handleAccountPicker(str, key);
    // 讲义页 u 是撤回，账号切换在该页用 Shift+U，避免抢键。
    if ((str === 'U' || (str === 'u' && this.page !== 'browse')) && this.live) {
      return this.openAccountPicker();
    }
    // 通知页自行处理 b（详情→列表）与 Esc；全局返回键跳过该页。
    if (str === 'b' && this.page === 'features' && this.featureDetail) { this.featureDetail = false; this.featureIndex = this.featureClassIndex; this.message = '返回综合评价列表'; return true; }
    if (str === 'b' && this.page !== 'score' && this.page !== 'notice' && !(this.page === 'browse' && ['study', 'smart-push'].includes(this.browsePage)) && !(this.page === 'features' && this.featurePage === 'classroom' && this.features?.classroomWorkspace && ['analysis', 'handout-detail'].includes(this.classroomView))) { this.page = 'score'; this.stopClassroomPolling(); this.clearHandoutFlow(); this.message = '返回学生评分'; return true; }
    if (str === 'w' && this.live) { this.page = 'workspace'; this.message = '只读接口工作台 · ↑↓ 选择 · Enter 执行'; return true; }
    // 考试页 f 是切换视图（我的班级/试卷/任务），其它页面 f 进入班级浏览。
    if (str === 'f' && this.live && !(this.page === 'browse' && this.browsePage === 'exams')) { this.page = 'features'; this.featurePage = 'classes'; this.featureDetail = false; this.featureIndex = 0; this.message = '班级与学生浏览 · 只读'; return this.loadFeaturePage(); }
    if (str === 'g' && this.page !== 'features' && !this.rosterTool) { this.page = 'browse'; this.browseIndex = 0; this.message = '教学资源浏览 · ↑↓ 选择 · 1-9 切换'; return this.loadBrowsePage(); }
    if (str === 'G' && this.live) return this.openRosterTools();
    if (this.page === 'notice') return this.handleNotice(str, key);
    // 窄终端不显示侧栏，用 N 直达通知页。
    if (str === 'N' && this.live && this.page !== 'notice') return this.openMainTab('notice');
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
        this.features.classroomClosed = false;
        this.startClassroomPolling();
        const assistantName = this.features.classroomInfo?.subject_name || this.store.subjects?.[this.subjectIndex];
        if (assistantName && this.features.classroomPermissions.some(item => Number(item.id) === 11 && Number(item.status) === 1)) {
          this.features.loadAssistantInfo(assistantName).catch(() => {});
        }
        const online = Number(data.info.online_num) || 0;
        this.message = `课堂工作台已加载：${data.info.class_name || row.class_name || '当前班级'} · 课堂 ID ${data.info.lesson_id} · 在线 ${online}/${data.info.total_num ?? '-'}`;
      } else if (action.type === 'classroom-analysis') {
        const result = await this.features.makeClassroomAnalysis(this.features.classroomInfo?.lesson_id);
        this.classroomView = result && typeof result === 'object' ? 'analysis' : 'students';
        this.featurePage = 'classroom';
        this.lessonAnalysisDetail = result && typeof result === 'object' ? result : null;
        this.classroomAnalysisPage = 0;
        this.classroomAnalysisTab = 'participation';
        this.featureIndex = 0;
        this.message = result && typeof result === 'object' ? '课堂分析已生成' : '服务端未返回课堂分析数据';
      } else if (action.type === 'classroom-grade' || action.type === 'classroom-tool-grade') {
        const lessonId = this.features.classroomInfo?.lesson_id;
        const ids = action.type === 'classroom-grade' ? action.ids : [action.studentId];
        await this.features.submitClassroomScore({ lessonId, studentIds: ids, score: action.score, objectId: action.objectId || 0, objectType: action.objectType || 8 });
        this.classroomScoreSelection.clear();
        await this.loadOnlineStudents();
        await this.features.loadClassroomRank(lessonId);
        if (action.type === 'classroom-tool-grade') {
          const active = this.features.classroomLive.active;
          await this.features.endClassroomTool(active.objectId, active.endType);
          active.ended = true;
          this.stopClassroomToolPolling();
          this.features.classroomLive.active = null;
        }
        this.message = `课中评分已提交：${ids.length} 人，每人 ${signed(action.score)} 分`;
      } else if (action.type === 'classroom-tools') {
        const permission = this.features.classroomPermissions.find(item => Number(item.id) === 10);
        if (!permission || Number(permission.status) !== 1) throw new Error('学校尚未开通教学工具');
        await this.features.loadClassroomTools();
        this.classroomView = 'live';
        this.message = `教学工具目录已读取：${this.features.classroomLive.tools.length} 项`;
      } else if (action.type === 'classroom-assistant') {
        const permission = this.features.classroomPermissions.find(item => Number(item.id) === 11);
        if (!permission || Number(permission.status) !== 1) throw new Error('学校尚未开通吉仔助手');
        await this.features.setClassroomAssistant(this.features.classroomInfo.lesson_id, !this.features.classroomLive.aiActive);
        this.message = this.features.classroomLive.aiActive ? '吉仔助手已开启' : '吉仔助手已结束';
      } else if (action.type === 'classroom-tool-end') {
        const active = this.features.classroomLive.active;
        if (active) {
          if (!active.ended) await this.features.endClassroomTool(active.objectId, active.endType);
          active.ended = true;
          this.stopClassroomToolPolling();
          this.features.classroomLive.active = null;
          await this.features.loadClassroomRank(this.features.classroomInfo.lesson_id);
          await this.features.loadOnlineStudents(this.features.classroomInfo.lesson_id);
          this.message = '课堂互动工具已结束';
        }
      } else if (action.type === 'classroom-roll-create') {
        if (this.classroomActionBusy || this.features.classroomLive.active) throw new Error('当前已有课堂互动操作');
        this.classroomActionBusy = true;
        try { await this.startRollCall(); } finally { this.classroomActionBusy = false; }
      } else if (action.type === 'classroom-race-create') {
        if (this.classroomActionBusy || this.features.classroomLive.active) throw new Error('当前已有课堂互动操作');
        this.classroomActionBusy = true;
        try { await this.startRace(); } finally { this.classroomActionBusy = false; }
      } else if (action.type === 'classroom-quick-create') {
        if (this.classroomActionBusy || this.features.classroomLive.active) throw new Error('当前已有课堂互动操作');
        this.classroomActionBusy = true;
        try { await this.startQuickResponse(); } finally { this.classroomActionBusy = false; }
      } else if (action.type === 'classroom-rank') {
        await this.features.loadClassroomRank(this.features.classroomInfo.lesson_id);
        this.message = `课堂排名已更新：${this.features.classroomLive.ranking.length} 人`;
      } else if (action.type === 'classroom-open-handout') {
        const detail = await this.features.getClassroomHandoutInfo(action.objectId, action.lessonId);
        this.features.classroomHandoutDetail = detail;
        this.features.classroomHandoutDraw = null;
        const material = (detail.q_list || []).find(item => Number(item.resource_type) === 2 && item.file_url);
        if (material) {
          const previousObjectId = Number(this.features.classroomCurrentHandoutId) || 0;
          if (previousObjectId && previousObjectId !== Number(action.objectId)) {
            await this.features.finishClassroomMaterial({ objectId: previousObjectId, lessonId: action.lessonId, fileType: -1 });
          }
          await this.features.loadClassroomDraw({ classId: this.features.classroomInfo.class_id, objectId: detail.object_id || action.objectId, materialId: material.q_id });
          this.features.classroomHandoutDraw = this.features.classroomLive.draw;
          await this.features.finishClassroomMaterial({ objectId: action.objectId, lessonId: action.lessonId, fileType: -1 });
          this.features.classroomCurrentHandoutId = Number(action.objectId);
          this.classroomView = 'handout-detail';
          this.message = `课堂讲义已打开：${detail.name || action.objectId} · 批注只读展示`;
        } else {
          this.classroomView = 'handout-detail';
          this.message = `课堂讲义详情已读取：${detail.name || action.objectId} · 未发现 PPT 资源`;
        }
      } else if (action.type === 'classroom-wps-preview') {
        const detail = this.features.classroomHandoutDetail;
        const material = (detail?.q_list || []).find(item => Number(item.resource_type) === 2 && item.file_url);
        if (!material) throw new Error('当前讲义没有可预览的 PPT 文件');
        const token = await this.features.getClassroomHandoutPreviewToken(material.file_url);
        token.weboffice_url ||= token.preview_url || token.url;
        if (!token.weboffice_url) { this.features.classroomPreviewToken = null; throw new Error('令牌响应未包含 WPS 预览链接'); }
        this.features.classroomPreviewToken = token;
        await this.features.ensureClassroomPreviewToken();
        this.openExternal(this.features.classroomPreviewToken.weboffice_url);
        this.message = 'WPS 预览链接已获取并请求浏览器打开；如未打开，请复制界面中的链接';
      } else if (action.type === 'classroom-end') {
        this.stopClassroomPolling();
        await this.features.endClassroom(this.features.classroomInfo?.lesson_id, 0);
        this.features.classroomClosed = true;
        this.features.classroomLive.active = null;
        this.features.classroomLive.aiActive = false;
        this.features.classroomLive.analysis = null;
        this.features.classroomWorkspace = null;
        this.features.classroomContext = null;
        this.features.classroomHandoutDetail = null;
        this.features.classroomHandoutDraw = null;
        this.features.classroomCurrentHandoutId = 0;
        this.features.classroomPreviewToken = null;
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
      } else if (action.type === 'study-follow') {
        await this.features.setStudyFollow({ classId: action.classId, stuId: action.stuId, status: action.status });
        const key = `${action.classId}:${action.stuId}`;
        if (action.status === -1) this.studyFollow.delete(key); else this.studyFollow.add(key);
        if (this.studyStudentPicker) this.studyStudentPicker.follow = this.studyFollow;
        this.message = action.status === -1 ? `已取消「${action.name}」的特别关注` : `已将「${action.name}」设为特别关注`;
      } else if (action.type === 'recorded-delete') {
        await this.features.deleteRecordedCourse(action.videoId);
        if (this.recordedDetail) this.recordedDetail = null;
        if (this.features.recordedCourses.length === 1 && this.recordedPage > 1) this.recordedPage -= 1;
        await this.loadBrowsePage();
        this.message = '录播视频已删除，列表已刷新';
      } else if (action.type === 'recorded-upload-start') {
        const task = await this.ensureRecordedUpload();
        this.recordedUploadForm = null;
        this.recordedUploadPanel = true;
        this.message = '正在创建上传任务…';
        task.start(action.form).catch(error => { this.message = `上传失败：${error.message}`; this.onChange?.(); });
      } else if (action.type === 'recorded-upload-cancel') {
        const task = this.recordedUpload;
        if (!task) throw new Error('没有进行中的上传任务');
        this.message = '正在取消上传并清理服务端文件…';
        await task.cancel();
        this.recordedUploadPanel = false;
        await this.loadBrowsePage();
        this.message = '上传已取消，录播文件已删除';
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
        const kind = { 3: '讲义', 4: '作业', 5: '考试' }[action.params.objectType] || '资源';
        if (existing.length) this.message = `分享失败：${existing.join('、')} 的资源库已有该${kind}`;
        else this.message = `已分享给 ${action.params.teacherIds.length} 位老师`;
      } else if (action.type === 'task-save') {
        await this.features.saveTask(action.entry);
        this.taskEdit = null;
        await this.loadBrowsePage();
        this.message = `作业「${action.entry.name}」已保存，列表已刷新`;
      } else if (action.type === 'exam-save') {
        await this.features.saveExam(action.entry);
        this.examEdit = null;
        await this.loadBrowsePage();
        this.message = `考试「${action.entry.name}」已保存，列表已刷新`;
      } else if (action.type === 'task-publish' || action.type === 'exam-publish') {
        const kind = action.type === 'task-publish' ? 'task' : 'exam';
        const method = kind === 'task' ? 'publishTask' : 'publishExam';
        await this.features[method]({ [kind === 'task' ? 'taskId' : 'examId']: action.params.objectId, sendType: action.params.sendType });
        await this.loadBrowsePage();
        this.message = `${kind === 'task' ? '作业' : '考试'}「${action.params.name}」已${action.params.sendType === 1 ? '定时' : '立即'}发布，列表已刷新`;
      } else if (action.type === 'task-delete') {
        await this.features.deleteTask({ taskId: action.taskId, classId: action.classId, clsIds: action.clsIds });
        await this.loadBrowsePage();
        this.message = '作业已删除，列表已刷新';
      } else if (action.type === 'exam-delete') {
        await this.features.deleteExam({ examId: action.examId, classId: action.classId });
        await this.loadBrowsePage();
        this.message = '考试已删除，列表已刷新';
      } else if (action.type === 'task-urge') {
        await this.features.urgeTask(action.params);
        this.message = '催交成功';
      } else if (action.type === 'push-submit') {
        await this.features.submitIntelPush(action.params);
        this.smartPushTab = 'records';
        this.smartPushIndex = 0;
        await this.loadSmartPushRecords();
        this.message = `推送成功 · ${action.summary}`;
      } else if (action.type === 'push-remind') {
        await this.features.remindPush(action.perId);
        await this.loadSmartPushRecords();
        this.message = `已发送催交：「${action.name}」`;
      } else if (action.type === 'push-delete') {
        await this.features.deletePush(action.perId);
        await this.loadSmartPushRecords();
        this.message = `已删除推送：「${action.name}」`;
      } else if (action.type === 'push-grade') {
        const { params } = action;
        await this.features.submitPushCorrection(params);
        const grading = this.smartPushCorrection?.grading;
        if (grading) {
          // 网页批改完成后把学生标成已批改并跳到下一位未批改学生。
          params.student.correct_status = 1;
          grading.choosing = false;
          grading.score = '';
          const list = this.pushGradingList(grading);
          const next = list.findIndex(stu => !this.pushGraded(stu));
          if (next >= 0) grading.index = next;
        }
        this.message = `批改已保存 · ${action.summary}`;
      } else if (action.type === 'task-move' || action.type === 'exam-move') {
        await this.features.moveObject(action.params);
        await this.loadBrowsePage();
        this.message = `${action.type === 'task-move' ? '作业' : '考试'}已移动到「${action.params.chapterName}」，列表已刷新`;
      } else if (action.type === 'exam-notice') {
        await this.features.notifyExamCorrector(action.params);
        const row = this.browseRows.find(item => Number(item.id) === Number(action.params.examId));
        if (row) row.display_notice = 1;
        this.message = `已短信通知「${action.params.clsName}」的发卷人试卷批改完成`;
      } else if (action.type === 'notice-read-one') {
        await this.features.markMsgRead({ id: action.id, isAll: false, msgType: action.msgType });
        await this.features.loadMsgList({ msgType: this.noticeType, curPage: this.noticePage, perPage: this.noticePerPage });
        this.noticeDetail = null;
        this.message = `已标记已读 · 剩余未读 ${this.features.msgUnreadTotal} 条`;
      } else if (action.type === 'notice-read-all') {
        await this.features.markMsgRead({ id: 0, isAll: true, msgType: action.msgType });
        await this.features.loadMsgList({ msgType: this.noticeType, curPage: this.noticePage, perPage: this.noticePerPage });
        this.message = `「${this.noticeTabTitle(action.msgType)}」已全部标为已读 · 剩余未读 ${this.features.msgUnreadTotal} 条`;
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

  // 通用翻页：作业/考试按各自的服务端分页元数据移动。
  changeMoralPage(delta) {
    const meta = this.features?.moralMeta;
    const pages = Math.max(1, meta?.numPages || 1);
    const next = Math.max(1, Math.min(pages, this.moralPage + delta));
    if (next === this.moralPage) { this.message = delta < 0 ? '已是第一页' : '已是最后一页'; return true; }
    this.moralPage = next;
    this.browseIndex = 0;
    return this.loadBrowsePage();
  }

  async changeRecordedPage(delta) {
    const meta = this.features?.recordedMeta;
    const pages = Math.max(1, meta?.numPages || 1);
    const next = Math.max(1, Math.min(pages, this.recordedPage + delta));
    if (next === this.recordedPage) { this.message = delta < 0 ? '已是第一页' : '已是最后一页'; return true; }
    this.recordedPage = next;
    this.browseIndex = 0;
    return this.loadBrowsePage();
  }

  // 网页 resetFilters：六个筛选项全部清空后重新查询。
  resetRecordedFilters() {
    this.recordedGradeId = 0;
    this.recordedSubjectId = 0;
    this.recordedCourseType = 0;
    this.recordedTeachingTag = '';
    this.recordedIsReviewed = '';
    this.recordedTranscodeStatus = '';
    this.recordedKeyword = '';
    this.recordedPage = 1;
    this.browseIndex = 0;
    return this.loadBrowsePage();
  }

  // 网页在 my_transcoding_count>0 时 20 秒后重取列表；这里用单次定时器跟随当前页。
  armRecordedRefresh() {
    if (this.recordedRefreshTimer) clearTimeout(this.recordedRefreshTimer);
    this.recordedRefreshTimer = null;
    const pending = Number(this.features?.recordedMeta?.myTranscodingCount) || 0;
    if (!pending || this.page !== 'browse' || this.browsePage !== 'recorded' || !this.live) return;
    this.recordedRefreshTimer = setTimeout(() => {
      this.recordedRefreshTimer = null;
      if (this.page !== 'browse' || this.browsePage !== 'recorded' || this.busy) return;
      this.loadBrowsePage().catch(error => { this.message = `录播转码状态刷新失败：${error.message}`; }).finally(() => this.onChange());
    }, 20000);
    this.recordedRefreshTimer.unref?.();
  }

  // 网页 canDeleteRecording：upload_status 0/3/4 可删；2（已完成）仅在转码失败，
  // 或转码完成但未评课时可删；其余（转码中、已评课）网页不提供删除。
  canDeleteRecorded(row) {
    const upload = Number(row?.upload_status);
    const transcode = Number(row?.transcode_status);
    const reviewed = Number(row?.is_reviewed) === 1;
    if ([0, 3, 4].includes(upload)) return true;
    if (upload === 2) return transcode === 4 || (transcode === 3 && !reviewed);
    return false;
  }

  async playRecorded(row) {
    if (!this.live) { this.message = '测试模式不能上报播放'; return true; }
    const ready = Number(row.transcode_status) === 3 && row.video_url;
    if (!ready) { this.message = `该录播尚未可播放：${row.transcode_status_name || { 0: '待转码', 1: '排队中', 2: '转码中', 4: '转码失败' }[Number(row.transcode_status)] || '处理中'}`; return true; }
    return this.operation(async () => {
      const count = await this.features.countRecordedView(Number(row.id));
      row.view_count = count;
      this.openExternal(row.video_url);
      this.message = `已打开录播视频并上报观看（${count} 次观看）；如未打开请手动复制链接`;
    });
  }

  // 筛选面板：网页 filter-bar 的年级/学科/课堂类型；我的录播另有评课与转码筛选。
  // 终端用一份可循环的列表，↑↓ 选项，Enter 应用后重载。
  openRecordedFilters() {
    if (this.recordedFilterPicker) { this.recordedFilterPicker = null; return true; }
    return this.operation(async () => {
      await this.features.loadRecordedOptions();
      const grades = this.features.recordedGrades, subjects = this.features.recordedSubjects;
      const fields = [
        { field: 'grade', label: '年级', options: [{ id: 0, name: '全部年级' }, ...grades.map(g => ({ id: g.id, name: g.name }))] },
        { field: 'subject', label: '学科', options: [{ id: 0, name: '全部学科' }, ...subjects.map(s => ({ id: s.id, name: s.name }))] },
        { field: 'course', label: '课堂类型', options: [{ id: 0, name: '全部类型' }, { id: 1, name: '常态课' }, { id: 2, name: '公开课' }, { id: 3, name: '示范课' }, { id: 4, name: '教研课' }] },
      ];
      // 网页仅在「我的录播」页签渲染评课状态与处理结果下拉，选项值保持原始枚举。
      if (this.recordedScope === 'mine') {
        fields.push({ field: 'review', label: '评课状态', options: [{ id: '', name: '全部状态' }, { id: 1, name: '已评课' }, { id: 0, name: '待评课' }] });
        fields.push({ field: 'transcode', label: '处理结果', options: [{ id: '', name: '全部结果' }, { id: 1, name: '排队中' }, { id: 2, name: '转码中' }, { id: 3, name: '转码成功' }, { id: 4, name: '转码失败' }] });
      }
      const picker = {
        fields, fieldIndex: 0, optionIndex: 0,
        gradeId: this.recordedGradeId, subjectId: this.recordedSubjectId, courseType: this.recordedCourseType,
        isReviewed: this.recordedIsReviewed, transcodeStatus: this.recordedTranscodeStatus,
      };
      picker.optionIndex = this.recordedOptionIndex(picker, fields[0]);
      this.recordedFilterPicker = picker;
      this.message = '筛选课堂录播 · Tab/←→ 切字段 · ↑↓ 选选项 · 空格确认 · Enter 应用 · Esc 取消';
    });
  }

  // 打开筛选面板时定位到当前已选值，避免每次都从「全部」开始翻。
  recordedOptionIndex(picker, field) {
    const selected = {
      grade: picker.gradeId, subject: picker.subjectId, course: picker.courseType,
      review: picker.isReviewed, transcode: picker.transcodeStatus,
    }[field.field];
    const index = field.options.findIndex(option => String(option.id) === String(selected ?? ''));
    return index > 0 ? index : 0;
  }

  handleRecordedFilters(str, key = {}) {
    const picker = this.recordedFilterPicker;
    if (!picker) return true;
    const current = picker.fields[picker.fieldIndex];
    if (key.name === 'escape') { this.recordedFilterPicker = null; this.message = '已取消筛选'; return true; }
    if (key.name === 'tab' || key.name === 'left' || key.name === 'right' || str === '[' || str === ']') {
      const backwards = key.name === 'left' || str === '[' || (key.name === 'tab' && key.shift);
      const step = backwards ? picker.fields.length - 1 : 1;
      picker.fieldIndex = (picker.fieldIndex + step) % picker.fields.length;
      picker.optionIndex = this.recordedOptionIndex(picker, picker.fields[picker.fieldIndex]);
      return true;
    }
    if (key.name === 'up' || str === 'k') picker.optionIndex = (picker.optionIndex + current.options.length - 1) % current.options.length;
    else if (key.name === 'down' || str === 'j') picker.optionIndex = (picker.optionIndex + 1) % current.options.length;
    else if (str === ' ') {
      const value = current.options[picker.optionIndex].id;
      const target = { grade: 'gradeId', subject: 'subjectId', course: 'courseType', review: 'isReviewed', transcode: 'transcodeStatus' }[current.field];
      if (target) picker[target] = value;
    } else if (key.name === 'return' || key.name === 'enter') {
      const { gradeId, subjectId, courseType, isReviewed, transcodeStatus } = picker;
      this.recordedGradeId = gradeId; this.recordedSubjectId = subjectId; this.recordedCourseType = courseType;
      this.recordedIsReviewed = isReviewed ?? ''; this.recordedTranscodeStatus = transcodeStatus ?? '';
      this.recordedFilterPicker = null;
      this.recordedPage = 1;
      this.browseIndex = 0;
      return this.operation(async () => {
        await this.loadBrowsePage();
        const reviewLabel = isReviewed === 1 || isReviewed === '1' ? '已评课' : isReviewed === 0 || isReviewed === '0' ? '待评课' : '全部';
        const transcodeLabel = { 1: '排队中', 2: '转码中', 3: '转码成功', 4: '转码失败' }[Number(transcodeStatus)] || '全部';
        this.message = `筛选已应用：年级 ${gradeId || '全部'} · 学科 ${subjectId || '全部'} · 类型 ${courseType || '全部'} · 评课 ${reviewLabel} · 处理 ${transcodeLabel}`;
      });
    }
    return true;
  }

  handleRecordedDetail(str, key = {}) {
    const view = this.recordedDetail;
    if (!view) return true;
    if (key.name === 'escape' || str === 'b') { this.recordedDetail = null; this.message = '返回录播列表'; return true; }
    if (key.name === 'return' || key.name === 'enter' || str === 'p') return this.playRecorded(view.row);
    if (str === 'd') {
      const row = view.row;
      if (!this.canDeleteRecorded(row)) { this.message = '该录播已评课或转码状态不允许删除'; return true; }
      this.confirmAction = { type: 'recorded-delete', videoId: Number(row.id), title: row.title || row.video_name || '' };
      this.message = `确认删除录播「${row.title || row.video_name || row.id}」？删除后无法恢复，按 y 确认 / n 取消`;
      return true;
    }
    if (str === 'c') {
      const url = view.row.origin_file_url || view.row.video_url;
      if (!url) this.message = '该录播没有可复制的链接';
      else this.copyText(url);
      return true;
    }
    return true;
  }

  // ===== 课堂分析（网页 classAnalysis）：筛选 + 报告 + 评分详情 + 工具使用 =====
  // 网页默认授课时间为近 30 天，这里保留 7/30/90 天三档并支持筛选面板内切换。
  lessonAnalysisDates() {
    const end = new Date();
    const start = new Date(end.getTime() - (Number(this.lessonAnalysisRange) || 30) * 86400000 + 86400000);
    const fmt = date => date.toISOString().slice(0, 10);
    return { startDate: fmt(start), endDate: fmt(end) };
  }

  lessonAnalysisTypeLabel(type = this.lessonAnalysisType) {
    return { '-1': '全部', 1: '交互课堂', 2: '普通课堂' }[String(type)] || '全部';
  }

  // 网页筛选联动：换年级清空班级/学科/教师，换班级清空学科/教师，换学科重置教师。
  async openLessonAnalysisFilters() {
    if (!this.live) { this.message = '测试模式不能查询课堂分析'; return true; }
    if (this.lessonAnalysisFilters) { this.lessonAnalysisFilters = null; return true; }
    return this.operation(async () => {
      const f = this.features;
      if (!f.lessonAnalysisClasses.length) await f.loadLessonAnalysisClasses();
      if (!f.lessonAnalysisTeachers.length) await f.loadLessonAnalysisTeachers(await f.loadTeacherId());
      const picker = this.buildLessonAnalysisPicker();
      this.lessonAnalysisFilters = picker;
      this.message = '筛选课堂分析 · Tab/←→ 切字段 · ↑↓ 选选项 · Enter 应用 · Esc 取消';
    });
  }

  buildLessonAnalysisPicker(state = {}) {
    const f = this.features;
    const classes = f.lessonAnalysisClasses || [];
    const unique = list => [...new Map(list.map(item => [String(item.id), item])).values()];
    const gradeId = Number(state.gradeId ?? this.lessonAnalysisGradeId) || 0;
    const classId = Number(state.classId ?? this.lessonAnalysisClassId) || 0;
    const subjectId = Number(state.subjectId ?? this.lessonAnalysisSubjectId) || 0;
    const grades = unique(classes.map(cls => ({ id: Number(cls.grade_id) || 0, name: cls.grade_name || '未分年级' })));
    const classOptions = unique(classes
      .filter(cls => !gradeId || Number(cls.grade_id) === gradeId)
      .map(cls => ({ id: Number(cls.class_id ?? cls.id), name: cls.class_name || cls.name || `班级 ${cls.class_id}` })));
    const subjectOptions = unique(classes
      .filter(cls => (!gradeId || Number(cls.grade_id) === gradeId) && (!classId || Number(cls.class_id ?? cls.id) === classId))
      .map(cls => ({ id: Number(cls.subject_id) || 0, name: cls.subject_name || '未命名学科' })));
    const teachers = f.lessonAnalysisTeachers || [];
    let pool = teachers;
    if (gradeId) { const hit = teachers.filter(t => Number(t.grade_id) === gradeId); if (hit.length) pool = hit; }
    if (classId) { const hit = (pool.length ? pool : teachers).filter(t => Number(t.cls_id) === classId); if (hit.length) pool = hit; }
    if (subjectId) { const hit = (pool.length ? pool : teachers).filter(t => Number(t.subject_id) === subjectId); if (hit.length) pool = hit; }
    const teacherOptions = unique((pool.length ? pool : teachers).map(t => ({ id: Number(t.tea_id), name: t.tea_name || `教师 ${t.tea_id}` })));
    if (Number(f.lessonAnalysisDuty) !== 0) teacherOptions.unshift({ id: 0, name: '全部教师' });
    const fields = [
      { field: 'grade', label: '年级', options: [{ id: 0, name: '全部年级' }, ...grades] },
      { field: 'class', label: '班级', options: [{ id: 0, name: '全部班级' }, ...classOptions] },
      { field: 'subject', label: '学科', options: [{ id: 0, name: '全部学科' }, ...subjectOptions] },
      { field: 'teacher', label: '教师', options: teacherOptions.length ? teacherOptions : [{ id: 0, name: '全部教师' }] },
      { field: 'type', label: '课堂类型', options: [{ id: -1, name: '全部' }, { id: 1, name: '交互课堂' }, { id: 2, name: '普通课堂' }] },
      { field: 'range', label: '授课时间', options: [{ id: 7, name: '最近 7 天' }, { id: 30, name: '最近 30 天' }, { id: 90, name: '最近 90 天' }] },
    ];
    const picker = {
      fields, fieldIndex: 0, optionIndex: 0,
      gradeId, classId, subjectId,
      teacherId: Number(state.teacherId ?? this.lessonAnalysisTeacherId) || 0,
      lessonType: Number(state.lessonType ?? this.lessonAnalysisType) ?? -1,
      range: Number(state.range ?? this.lessonAnalysisRange) || 30,
    };
    picker.optionIndex = this.lessonAnalysisOptionIndex(picker, fields[0]);
    return picker;
  }

  lessonAnalysisOptionIndex(picker, field) {
    const selected = { grade: picker.gradeId, class: picker.classId, subject: picker.subjectId, teacher: picker.teacherId, type: picker.lessonType, range: picker.range }[field.field];
    const index = field.options.findIndex(option => String(option.id) === String(selected ?? ''));
    return index > 0 ? index : 0;
  }

  handleLessonAnalysisFilters(str, key = {}) {
    const picker = this.lessonAnalysisFilters;
    if (!picker) return true;
    const current = picker.fields[picker.fieldIndex];
    if (key.name === 'escape') { this.lessonAnalysisFilters = null; this.message = '已取消筛选'; return true; }
    if (key.name === 'tab' || key.name === 'left' || key.name === 'right' || str === '[' || str === ']') {
      const backwards = key.name === 'left' || str === '[' || (key.name === 'tab' && key.shift);
      const step = backwards ? picker.fields.length - 1 : 1;
      picker.fieldIndex = (picker.fieldIndex + step) % picker.fields.length;
      picker.optionIndex = this.lessonAnalysisOptionIndex(picker, picker.fields[picker.fieldIndex]);
      return true;
    }
    if (key.name === 'up' || str === 'k') picker.optionIndex = (picker.optionIndex + current.options.length - 1) % current.options.length;
    else if (key.name === 'down' || str === 'j') picker.optionIndex = (picker.optionIndex + 1) % current.options.length;
    else if (str === ' ') {
      const value = current.options[picker.optionIndex].id;
      if (current.field === 'grade') { picker.gradeId = Number(value); picker.classId = 0; picker.subjectId = 0; }
      else if (current.field === 'class') { picker.classId = Number(value); picker.subjectId = 0; }
      else if (current.field === 'subject') picker.subjectId = Number(value);
      else if (current.field === 'teacher') picker.teacherId = Number(value);
      else if (current.field === 'type') picker.lessonType = Number(value);
      else if (current.field === 'range') picker.range = Number(value);
      this.rebuildLessonAnalysisPicker(picker);
    } else if (key.name === 'return' || key.name === 'enter') {
      this.lessonAnalysisGradeId = picker.gradeId;
      this.lessonAnalysisClassId = picker.classId;
      this.lessonAnalysisSubjectId = picker.subjectId;
      this.lessonAnalysisTeacherId = picker.teacherId;
      this.lessonAnalysisType = picker.lessonType;
      this.lessonAnalysisRange = picker.range;
      this.lessonAnalysisFilters = null;
      this.lessonAnalysisPage = 1;
      this.browseIndex = 0;
      return this.operation(async () => {
        await this.loadBrowsePage();
        this.message = `筛选已应用：${picker.gradeId || '全部年级'} · ${picker.classId || '全部班级'} · ${picker.subjectId || '全部学科'} · ${this.lessonAnalysisTypeLabel()} · 最近 ${picker.range} 天`;
      });
    }
    return true;
  }

  // 年级/班级/学科变化后重建选项，保持与网页 handleGrade/handleClass/handleSubject 的级联一致。
  rebuildLessonAnalysisPicker(previous) {
    const next = this.buildLessonAnalysisPicker(previous);
    next.fieldIndex = previous.fieldIndex;
    const field = next.fields[next.fieldIndex];
    const value = this.lessonAnalysisOptionValue(next, field);
    const index = field.options.findIndex(option => String(option.id) === String(value ?? ''));
    // 重建后的选项若已不含当前值，回落到“全部”，避免选中一个已失效的教师/班级。
    if (index < 0) {
      const fallback = field.options[0].id;
      if (field.field === 'class') next.classId = Number(fallback);
      else if (field.field === 'subject') next.subjectId = Number(fallback);
      else if (field.field === 'teacher') next.teacherId = Number(fallback);
      next.optionIndex = 0;
    } else next.optionIndex = index;
    this.lessonAnalysisFilters = next;
  }

  lessonAnalysisOptionValue(picker, field) {
    return { grade: picker.gradeId, class: picker.classId, subject: picker.subjectId, teacher: picker.teacherId, type: picker.lessonType, range: picker.range }[field.field];
  }

  async changeLessonAnalysisPage(delta) {
    const meta = this.features?.lessonAnalysisMeta || {};
    const pages = Math.max(1, Number(meta.numPages) || 1);
    const next = Math.max(1, Math.min(pages, (Number(meta.curPage) || this.lessonAnalysisPage || 1) + delta));
    if (next === (Number(meta.curPage) || this.lessonAnalysisPage)) { this.message = delta < 0 ? '已是第一页' : '已是最后一页'; return true; }
    this.lessonAnalysisPage = next;
    this.browseIndex = 0;
    return this.loadBrowsePage();
  }

  // 报告抽屉：基础数据 + 参与度/得分/试题正确率 TOP5，数据来自 detail 接口。
  async openLessonAnalysisReport(row = this.browseRows[this.browseIndex]) {
    if (!row) { this.message = '请先选择课堂分析记录'; return true; }
    const id = row.lesson_analysis_id ?? row.id;
    if (!id) { this.message = '该行缺少课堂分析 ID'; return true; }
    return this.operation(async () => {
      const detail = await this.features.loadLessonAnalysisDetail(id);
      this.lessonAnalysisReport = { row, id, tab: 'base', index: 0, detail };
      this.message = `课堂分析报告 · ${detail.base.class_name || row.class_name || ''} · h/l 切换页签 · s 评分详情 · t 工具使用 · Esc 返回`;
    });
  }

  handleLessonAnalysisReport(str, key = {}) {
    const view = this.lessonAnalysisReport;
    if (!view) return true;
    const handouts = Array.isArray(view.detail?.base?.handout_info) ? view.detail.base.handout_info : [];
    // 多份讲义时先在选择态里挑一份，再走讲义结果。
    if (view.handoutMode) {
      if (key.name === 'escape' || str === 'b') { view.handoutMode = false; this.message = '已取消选择讲义'; return true; }
      if (key.name === 'up' || str === 'k') { view.handoutIndex = Math.max(0, (view.handoutIndex || 0) - 1); return true; }
      if (key.name === 'down' || str === 'j') { view.handoutIndex = Math.min(handouts.length - 1, (view.handoutIndex || 0) + 1); return true; }
      if (key.name === 'return' || key.name === 'enter') { view.handoutMode = false; return this.openLessonHandoutResult(view, handouts[view.handoutIndex || 0]); }
      return true;
    }
    if (key.name === 'escape' || str === 'b') { this.lessonAnalysisReport = null; this.message = '返回课堂分析列表'; return true; }
    const tabs = ['base', 'participation', 'scores', 'questions'];
    if (str === 'h' || str === 'l' || key.name === 'left' || key.name === 'right') {
      const direction = str === 'h' || key.name === 'left' ? -1 : 1;
      const index = tabs.indexOf(view.tab);
      view.tab = tabs[(index + direction + tabs.length) % tabs.length];
      view.index = 0;
      view.page = 0;
      return true;
    }
    if (str === 's') { return this.openLessonAnalysisScores(view.row, view.detail?.base); }
    if (str === 't') { this.lessonAnalysisReport = null; return this.openLessonAnalysisToolUse(view.row); }
    if (str === 'w') return this.openLessonAnalysisHandout(view);
    if (str === '[' || key.name === 'pageup') { view.page = Math.max(0, (view.page || 0) - 1); view.index = 0; return true; }
    if (str === ']' || key.name === 'pagedown') { view.page = (view.page || 0) + 1; view.index = 0; return true; }
    return true;
  }

  handleLessonAnalysisToolUse(str, key = {}) {
    const view = this.lessonAnalysisToolView;
    if (!view) return true;
    if (key.name === 'escape' || str === 'b') { this.lessonAnalysisToolView = null; this.message = '返回课堂分析列表'; return true; }
    if (str === 'r') return this.openLessonAnalysisToolUse(view.row);
    return true;
  }

  handleLessonAnalysisScores(str, key = {}) {
    const view = this.lessonAnalysisScorePicker;
    if (!view) return true;
    if (key.name === 'escape' || str === 'b') { this.lessonAnalysisScorePicker = null; this.message = '返回课堂分析列表'; return true; }
    if (key.name === 'tab') {
      const type = view.type === 1 ? 2 : 1;
      return this.loadLessonAnalysisRankType(view, type);
    }
    if (str === '1') return view.type === 1 ? true : this.loadLessonAnalysisRankType(view, 1);
    if (str === '2') return view.type === 2 ? true : this.loadLessonAnalysisRankType(view, 2);
    if (key.name === 'up' || str === 'k') { view.index = Math.max(0, view.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { view.index = Math.min(Math.max(0, view.rows.length - 1), view.index + 1); return true; }
    if (key.name === 'return' || key.name === 'enter') return this.openLessonAnalysisScoreDetail(view);
    return true;
  }

  loadLessonAnalysisRankType(view, type) {
    return this.operation(async () => {
      const rows = await this.features.loadLessonAnalysisRanks({ classId: view.classId, subjectId: view.subjectId, lessonId: view.lessonId, type });
      view.type = type;
      view.rows = rows;
      view.index = 0;
      this.message = `评分详情 · ${type === 1 ? '学生' : '小组'} ${rows.length} 项 · Tab 切换 · Enter 查看得分明细`;
    });
  }

  handleLessonAnalysisScoreDetail(str, key = {}) {
    const view = this.lessonAnalysisScoreDetailView;
    if (!view) return true;
    if (key.name === 'escape' || str === 'b') { this.lessonAnalysisScoreDetailView = null; this.message = '返回评分详情'; return true; }
    if (key.name === 'up' || str === 'k') { view.index = Math.max(0, view.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { view.index = Math.min(Math.max(0, view.entries.length - 1), view.index + 1); return true; }
    return true;
  }

  // 讲义跳转：报告 base_data.handout_info 可能多条；单条直接打开结果，多条先列选择。
  async openLessonAnalysisHandout(view) {
    const handouts = Array.isArray(view.detail?.base?.handout_info) ? view.detail.base.handout_info : [];
    if (!handouts.length) { this.message = '该课堂没有关联讲义'; return true; }
    if (handouts.length > 1) {
      view.handoutMode = true;
      view.handoutIndex = Math.min(view.handoutIndex || 0, handouts.length - 1);
      this.message = `关联讲义 ${handouts.length} 份 · ↑↓ 选择 · Enter 打开结果 · Esc 取消`;
      return true;
    }
    return this.openLessonHandoutResult(view, handouts[0]);
  }

  // 网页 toHandoutResult({ tea_handout_id, class_id: base_data.class_id, h_type: 2 })。
  async openLessonHandoutResult(view, handout) {
    if (!handout?.tea_handout_id) { this.message = '讲义条目缺少 tea_handout_id'; return true; }
    const classId = Number(view.detail?.base?.class_id) || 0;
    if (!classId) { this.message = '报告缺少班级 ID，无法打开讲义结果'; return true; }
    if (!this.live) { this.message = '测试模式不能查看讲义结果'; return true; }
    this.lessonAnalysisReport = null;
    return this.operation(async () => {
      const classes = await this.features.loadHandoutResultClasses(handout.tea_handout_id);
      const target = classes.find(cls => Number(cls.id) === classId) || classes[0];
      if (!target) { this.message = '该讲义还未发送到班级'; return true; }
      const name = target.grade_name && !String(target.name || '').startsWith(target.grade_name)
        ? `${target.grade_name}${target.name || ''}` : (target.name || `班级 ${target.id}`);
      this.handoutResultView = {
        teaHandoutsId: handout.tea_handout_id, handoutName: handout.handout_name || '',
        classes: [{ id: Number(target.id), name }], classIndex: 0, result: null, index: 0, hType: 2,
      };
      const empty = await this.fetchHandoutResult(this.handoutResultView, this.handoutResultView.classes[0]);
      const students = this.handoutResultView.result.stu_list || [];
      this.message = `「${handout.handout_name || '讲义'}」· ${name} · ${empty ? '无答题记录' : `${students.length} 名学生`} · Esc 返回`;
    });
  }

  async openLessonAnalysisToolUse(row) {
    const id = row?.lesson_analysis_id ?? row?.id;
    if (!id) { this.message = '该行缺少课堂分析 ID'; return true; }
    return this.operation(async () => {
      const info = await this.features.loadLessonAnalysisToolUse(id);
      this.lessonAnalysisToolView = { row, id, allTimes: info.allTimes, tools: info.tools };
      this.message = `工具使用 · 共用 ${info.allTimes} 次 · ${info.tools.length} 类工具 · Esc 返回`;
    });
  }

  async openLessonAnalysisScores(row, base = null) {
    // 网页 showPage(2) 把列表行直接交给 DialogScoreDetail，排行榜只读行内 ID。
    const source = row || {};
    const classId = Number(source.class_id) || Number(base?.class_id);
    const lessonId = Number(source.lesson_id) || Number(base?.lesson_id);
    const subjectId = Number(source.subject_id) || Number(base?.subject_id) || 0;
    if (!classId || !lessonId) {
      // 列表行未带 ID 时按 lesson_analysis_id 取一次详情，避免直接失败。
      const id = source.lesson_analysis_id ?? source.id;
      if (!id) { this.message = '该记录缺少班级或课堂 ID，无法查看评分详情'; return true; }
      this.message = '正在读取课堂分析详情…';
      return this.operation(async () => {
        const detail = await this.features.loadLessonAnalysisDetail(id);
        this.lessonAnalysisReport = null;
        const view = this.buildLessonAnalysisScoreView(source, detail.base);
        if (!view) { this.message = '该记录缺少班级或课堂 ID，无法查看评分详情'; return true; }
        return this.loadLessonAnalysisRankType(view, 1).then(() => {
          this.lessonAnalysisScorePicker = view;
          this.message = `评分详情 · 学生 ${view.rows.length} 项 · Tab/1/2 切换学生/小组 · Enter 查看得分明细 · Esc 返回`;
        });
      });
    }
    this.lessonAnalysisReport = null;
    const view = { row: source, classId, subjectId, lessonId, type: 1, rows: [], index: 0 };
    return this.loadLessonAnalysisRankType(view, 1).then(() => {
      this.lessonAnalysisScorePicker = view;
      this.message = `评分详情 · 学生 ${view.rows.length} 项 · Tab/1/2 切换学生/小组 · Enter 查看得分明细 · Esc 返回`;
    });
  }

  buildLessonAnalysisScoreView(row, base) {
    const classId = Number(row?.class_id) || Number(base?.class_id);
    const lessonId = Number(row?.lesson_id) || Number(base?.lesson_id);
    if (!classId || !lessonId) return null;
    return { row, classId, subjectId: Number(row?.subject_id) || Number(base?.subject_id) || 0, lessonId, type: 1, rows: [], index: 0 };
  }

  async openLessonAnalysisScoreDetail(view) {
    const row = view.rows[view.index];
    if (!row) { this.message = '请先选择学生或小组'; return true; }
    return this.operation(async () => {
      const entries = await this.features.loadLessonAnalysisScoreDetail({ lessonId: view.lessonId, objectId: row.id, type: view.type });
      this.lessonAnalysisScoreDetailView = { row, type: view.type, entries, index: 0 };
      this.message = `得分明细 · ${row.name || row.id} · ${entries.length} 条 · Esc 返回`;
    });
  }

  // ===== 学情分析（网页 AnalysisNew）：图谱 / 知识点 / 成绩表 / 任务统计 =====
  studyRangeDates() {
    const end = new Date();
    const start = new Date(end.getTime() - (Number(this.studyRange) || 30) * 86400000 + 86400000);
    const fmt = date => date.toISOString().slice(0, 10);
    return { beginDate: fmt(start), endDate: fmt(end) };
  }

  studyViewLabel(view = this.studyView) {
    return { graph: '学习目标图谱', kgraph: '知识图谱', knowledge: '知识点得分率', score: '成绩表', work: '任务统计' }[view] || '学情分析';
  }

  studyTypeOptions() {
    return [
      { id: 401, name: '随堂测验' }, { id: 100, name: '作业' }, { id: 200, name: '考试' },
      { id: 1020, name: '老师推送' }, { id: 1030, name: '错题推送' }, { id: 1010, name: '系统推送' }, { id: 1000, name: '智能推送' },
    ];
  }

  studyTypeLabel(id) {
    return this.studyTypeOptions().find(item => item.id === Number(id))?.name || String(id);
  }

  // 选项来源：study/new/class/list/v2 同时返回 class_list 与 book_list，年级/班级/学科/教材逐级收敛。
  studyGradeOptions() {
    const classes = this.features?.studyClasses || [];
    return [...new Map(classes.map(cls => [String(Number(cls.grade_id) || 0), { id: Number(cls.grade_id) || 0, name: cls.grade_name || '未分年级' }])).values()];
  }

  studyClassOptions(gradeId = this.studyGradeId) {
    const classes = this.features?.studyClasses || [];
    return [...new Map(classes.filter(cls => !gradeId || Number(cls.grade_id) === Number(gradeId))
      .map(cls => [String(Number(cls.class_id)), { id: Number(cls.class_id), name: cls.class_name || `班级 ${cls.class_id}` }])).values()];
  }

  studySubjectOptionsFor(gradeId = this.studyGradeId, classIds = this.studyClassIds) {
    const classes = this.features?.studyClasses || [];
    const ids = new Set((classIds || []).map(Number));
    const pool = classes.filter(cls => (!gradeId || Number(cls.grade_id) === Number(gradeId)) && (!ids.size || ids.has(Number(cls.class_id))));
    return [...new Map(pool.map(cls => [String(Number(cls.subject_id) || 0), { id: Number(cls.subject_id) || 0, name: cls.subject_name || '未命名学科' }])).values()];
  }

  studySubjectOptions() { return this.studySubjectOptionsFor(this.studyGradeId, this.studyClassIds); }

  // 网页 book_list 在高中（stage_id=3）按学科跨年级选书，其它学段按年级 + 学科收敛。
  studyBookOptionsFor(gradeId = this.studyGradeId, subjectId = this.studySubjectId) {
    const books = this.features?.studyBooks || [];
    const pool = books.filter(book => {
      if (subjectId && Number(book.subject_id) !== Number(subjectId)) return false;
      if (Number(book.stage_id) === 3) return true;
      return !gradeId || Number(book.grade_id) === Number(gradeId);
    });
    return [...new Map(pool.map(book => [String(book.id), {
      id: Number(book.id), name: book.book_name || `教材 ${book.id}`,
      pressId: Number(book.press_id) || 0, volumeId: Number(book.volume_id) || 0,
    }])).values()];
  }

  studyBookOptions() { return this.studyBookOptionsFor(this.studyGradeId, this.studySubjectId); }

  async ensureStudyBase() {
    const f = this.features;
    if (!f.studyClasses.length) await f.loadStudyClasses();
    const grades = this.studyGradeOptions();
    if (!grades.some(grade => grade.id === Number(this.studyGradeId))) this.studyGradeId = grades[0]?.id || 0;
    const classOptions = this.studyClassOptions();
    const valid = new Set(classOptions.map(cls => cls.id));
    this.studyClassIds = (this.studyClassIds || []).map(Number).filter(id => valid.has(id));
    if (!this.studyClassIds.length && classOptions.length) {
      // 网页：有 duty 的教师默认“全部班级”，普通教师默认第一个班。
      this.studyClassIds = Number(f.studyDuty) > 0 ? classOptions.map(cls => cls.id) : [classOptions[0].id];
    }
    const subjects = this.studySubjectOptions();
    if (!subjects.some(subject => subject.id === Number(this.studySubjectId))) this.studySubjectId = subjects[0]?.id || 0;
    const books = this.studyBookOptions();
    if (!books.some(book => book.id === Number(this.studyBookId))) {
      this.studyBookId = books[0]?.id || 0;
      this.studyChapterId = 0;
      this.studyChapterName = '';
    }
    return true;
  }

  studyForm() {
    const { beginDate, endDate } = this.studyRangeDates();
    const subjects = this.studySubjectOptions();
    return {
      gradeId: this.studyGradeId, classIds: [...this.studyClassIds], subjectId: this.studySubjectId,
      bookId: this.studyBookId, catalogId: this.studyChapterId, degree: this.studyDegree,
      subjectIds: subjects.map(subject => subject.id),
      objectTypes: [...this.studyTypes].sort((a, b) => this.studyTypeOptions().findIndex(item => item.id === a) - this.studyTypeOptions().findIndex(item => item.id === b)),
      student: this.studyStudent,
      beginDate: this.studyBegin || beginDate, endDate: this.studyEnd || endDate,
    };
  }

  async loadStudyPage() {
    if (!this.live) { this.message = '测试模式不能查询学情分析'; return true; }
    return this.operation(async () => {
      const f = this.features;
      await this.ensureStudyBase();
      const form = this.studyForm();
      if (!form.classIds.length) { this.message = '学情分析缺少班级：按 F 打开筛选选择班级'; return true; }
      if (!form.bookId && ['graph', 'kgraph', 'knowledge'].includes(this.studyView)) {
        this.message = '学情分析缺少教材：按 F 打开筛选选择教材';
        return true;
      }
      this.studyIndex = 0;
      this.studyKnowledgeDetail = null;
      this.studyScoreClass = null;
      this.studyScoreObject = null;
      this.studyScoreStudent = null;
      this.studyWorkDetail = null;
      if (this.studyView === 'graph') this.studyGraph = await f.loadStudyGraph(form);
      else if (this.studyView === 'kgraph') this.studyKGraph = await f.loadStudyKGraph(form);
      else if (this.studyView === 'knowledge') {
        this.studyKnowledge = await f.loadStudyKnowledgeList(form);
        this.studyKnowledgeRows = this.studyKnowledge.points;
      } else if (this.studyView === 'score') this.studyScore = await f.loadStudyScoreList(form, form.subjectIds);
      else if (this.studyView === 'work') this.studyWork = await f.loadStudyWork(form);
      this.message = `${this.studyViewLabel()}已加载 · ${form.classIds.length} 班 · ${form.beginDate}~${form.endDate} · 1-5 切换视图`;
    });
  }

  // 图谱响应 tree_list 是递归树；按网页 datahHndle 的方式展平并保留层级用于缩进。
  studyNodes() {
    const data = this.studyView === 'kgraph' ? this.studyKGraph : this.studyGraph;
    const rows = [];
    if (data?.book && (data.book.name || data.book.score !== undefined)) {
      // 根节点是教材名，网页 onNodeClick 只对 is_node===1 的节点开详情，根节点保持不可点。
      rows.push({ node: { ...data.book, root: true }, depth: 0 });
    }
    const walk = (nodes, depth) => (nodes || []).forEach(node => {
      rows.push({ node, depth });
      if (node.children?.length) walk(node.children, depth + 1);
    });
    walk(data?.tree, 1);
    return rows;
  }

  studyRows() {
    if (this.studyView === 'graph' || this.studyView === 'kgraph') return this.studyNodes();
    if (this.studyView === 'knowledge') return this.studyKnowledge?.points || [];
    if (this.studyView === 'score') return this.studyScore?.classes || [];
    if (this.studyView === 'work') return this.studyWorkDetail?.subjects || this.studyWork?.subjects || [];
    return [];
  }

  buildStudyFilterPicker(state = {}) {
    const gradeId = Number(state.gradeId ?? this.studyGradeId) || 0;
    const gradeClasses = this.studyClassOptions(gradeId);
    const explicitClasses = state.classIds !== undefined;
    let classIds = (state.classIds ?? this.studyClassIds).map(Number).filter(id => gradeClasses.some(cls => cls.id === id));
    if (!classIds.length && gradeClasses.length && !explicitClasses) {
      classIds = Number(this.features?.studyDuty) > 0 ? gradeClasses.map(cls => cls.id) : [gradeClasses[0].id];
    }
    const subjects = this.studySubjectOptionsFor(gradeId, classIds);
    let subjectId = Number(state.subjectId ?? this.studySubjectId) || 0;
    if (!subjects.some(subject => subject.id === subjectId)) subjectId = subjects[0]?.id || 0;
    const books = this.studyBookOptionsFor(gradeId, subjectId);
    let bookId = Number(state.bookId ?? this.studyBookId) || 0;
    if (!books.some(book => book.id === bookId)) bookId = books[0]?.id || 0;
    const picker = {
      gradeId, classIds, subjectId, bookId,
      degree: Number(state.degree ?? this.studyDegree) || 0,
      range: Number(state.range ?? this.studyRange) || 30,
      types: (state.types ?? this.studyTypes).map(Number),
      fieldIndex: Number(state.fieldIndex) || 0,
      cursor: Number(state.cursor) || 0,
    };
    picker.fields = [
      { field: 'grade', label: '年级', options: this.studyGradeOptions() },
      { field: 'class', label: '班级', options: gradeClasses, multi: true },
      { field: 'subject', label: '学科', options: subjects },
      { field: 'book', label: '教材', options: books },
      // 网页 “习题难易度” degree_list：0 全部，1~5 对应一至五颗星。
      { field: 'degree', label: '难度', options: [{ id: 0, name: '全部' }, { id: 1, name: '一颗星' }, { id: 2, name: '二颗星' }, { id: 3, name: '三颗星' }, { id: 4, name: '四颗星' }, { id: 5, name: '五颗星' }] },
      { field: 'range', label: '时间', options: [{ id: 7, name: '最近 7 天' }, { id: 30, name: '最近 30 天' }, { id: 90, name: '最近 90 天' }, { id: 180, name: '最近 180 天' }] },
      { field: 'types', label: '任务类型', options: this.studyTypeOptions(), multi: true },
    ];
    picker.fieldIndex = Math.min(picker.fieldIndex, picker.fields.length - 1);
    picker.cursor = Math.max(0, Math.min(picker.cursor, picker.fields[picker.fieldIndex].options.length - 1));
    return picker;
  }

  async openStudyFilters() {
    if (!this.live) { this.message = '测试模式不能查询学情分析'; return true; }
    if (this.studyFilters) { this.studyFilters = null; return true; }
    return this.operation(async () => {
      await this.ensureStudyBase();
      this.studyFilters = this.buildStudyFilterPicker({});
      this.message = '筛选学情 · Tab/←→ 切字段 · ↑↓ 选选项 · 班级/类型 空格多选 · Enter 应用 · Esc 取消';
    });
  }

  handleStudyFilters(str, key = {}) {
    const picker = this.studyFilters;
    if (!picker) return true;
    if (key.name === 'escape') { this.studyFilters = null; this.message = '已取消筛选'; return true; }
    const field = picker.fields[picker.fieldIndex];
    if (key.name === 'tab' || key.name === 'left' || key.name === 'right' || str === '[' || str === ']') {
      const backwards = key.name === 'left' || str === '[' || (key.name === 'tab' && key.shift);
      picker.fieldIndex = (picker.fieldIndex + (backwards ? picker.fields.length - 1 : 1)) % picker.fields.length;
      picker.cursor = 0;
      this.studyFilters = picker;
      return true;
    }
    if (key.name === 'up' || str === 'k') { picker.cursor = (picker.cursor + field.options.length - 1) % Math.max(1, field.options.length); return true; }
    if (key.name === 'down' || str === 'j') { picker.cursor = (picker.cursor + 1) % Math.max(1, field.options.length); return true; }
    if (str === 'a' && field.field === 'class') {
      picker.classIds = picker.classIds.length === field.options.length ? [] : field.options.map(option => option.id);
      this.studyFilters = this.buildStudyFilterPicker({ ...picker, classIds: picker.classIds });
      return true;
    }
    if (str === ' ') {
      const option = field.options[picker.cursor];
      if (!option) return true;
      if (field.field === 'grade') {
        this.studyFilters = this.buildStudyFilterPicker({ gradeId: option.id, subjectId: picker.subjectId, degree: picker.degree, range: picker.range, types: picker.types, fieldIndex: picker.fieldIndex });
      } else if (field.field === 'class') {
        const set = new Set(picker.classIds);
        if (set.has(option.id)) set.delete(option.id); else set.add(option.id);
        this.studyFilters = this.buildStudyFilterPicker({ ...picker, classIds: [...set], fieldIndex: picker.fieldIndex, cursor: picker.cursor });
      } else if (field.field === 'subject') {
        this.studyFilters = this.buildStudyFilterPicker({ ...picker, subjectId: option.id, bookId: undefined, fieldIndex: picker.fieldIndex, cursor: picker.cursor });
      } else if (field.field === 'book') {
        picker.bookId = option.id;
        this.studyFilters = picker;
      } else if (field.field === 'range') {
        picker.range = option.id;
        this.studyFilters = picker;
      } else if (field.field === 'degree') {
        picker.degree = Number(option.id) || 0;
        this.studyFilters = picker;
      } else if (field.field === 'types') {
        const set = new Set(picker.types);
        if (set.has(option.id)) set.delete(option.id); else set.add(option.id);
        picker.types = [...set];
        this.studyFilters = picker;
      }
      return true;
    }
    if (key.name === 'return' || key.name === 'enter') {
      this.studyFilters = null;
      this.studyGradeId = picker.gradeId;
      this.studyClassIds = [...picker.classIds];
      this.studySubjectId = picker.subjectId;
      if (picker.bookId !== this.studyBookId) { this.studyBookId = picker.bookId; this.studyChapterId = 0; this.studyChapterName = ''; }
      this.studyRange = picker.range;
      this.studyDegree = picker.degree;
      this.studyTypes = [...picker.types];
      this.studyBegin = '';
      this.studyEnd = '';
      this.studyStudent = null;
      this.studyIndex = 0;
      return this.loadStudyPage();
    }
    return true;
  }

  flattenStudyCatalog(nodes, depth = 0, out = []) {
    (nodes || []).forEach(node => {
      out.push({ id: Number(node.id), name: node.name || `章节 ${node.id}`, depth });
      if (node.children?.length) this.flattenStudyCatalog(node.children, depth + 1, out);
    });
    return out;
  }

  async openStudyChapterPicker() {
    if (!this.live) { this.message = '测试模式不能切换章节'; return true; }
    if (this.studyChapterPicker) { this.studyChapterPicker = null; return true; }
    if (!this.studyBookId) { this.message = '请先按 F 选择教材'; return true; }
    return this.operation(async () => {
      const catalog = await this.features.loadBookCatalog(this.studyBookId);
      const items = [{ id: 0, name: '全部章节', depth: 0 }, ...this.flattenStudyCatalog(catalog)];
      this.studyChapterPicker = { items, index: 0 };
      this.message = `选择章节 · ${items.length} 项 · ↑↓ 移动 · Enter 应用 · Esc 取消`;
    });
  }

  handleStudyChapterPicker(str, key = {}) {
    const picker = this.studyChapterPicker;
    if (!picker) return true;
    if (key.name === 'escape') { this.studyChapterPicker = null; this.message = '已取消章节选择'; return true; }
    if (key.name === 'up' || str === 'k') { picker.index = Math.max(0, picker.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { picker.index = Math.min(picker.items.length - 1, picker.index + 1); return true; }
    if (key.name === 'return' || key.name === 'enter') {
      const item = picker.items[picker.index];
      this.studyChapterId = Number(item?.id) || 0;
      this.studyChapterName = Number(item?.id) ? item.name : '';
      this.studyChapterPicker = null;
      return this.loadStudyPage();
    }
    return true;
  }

  flattenStudyStudents(classes) {
    const rows = [];
    (classes || []).forEach(cls => {
      (cls.stu_list || []).forEach(stu => rows.push({
        class_id: Number(cls.class_id ?? cls.id) || 0,
        class_name: cls.class_name || cls.name || '',
        stu_id: Number(stu.id ?? stu.stu_id) || 0,
        stu_name: stu.stu_name || stu.name || '',
      }));
    });
    return rows.filter(row => row.stu_id && row.class_id);
  }

  async openStudyStudentPicker() {
    if (!this.live) { this.message = '测试模式不能选择学生'; return true; }
    if (this.studyStudentPicker) { this.studyStudentPicker = null; return true; }
    return this.operation(async () => {
      let classIds = [...this.studyClassIds];
      if (!classIds.length) {
        await this.ensureStudyBase();
        classIds = [...this.studyClassIds];
      }
      const data = await this.features.loadStudyClassStudents(classIds);
      const students = this.flattenStudyStudents(data.classes);
      if (!students.length) { this.message = '所选班级暂无学生'; return true; }
      this.studyFollow = new Set((data.follow || []).map(item => `${item.class_id}:${item.id ?? item.stu_id}`));
      this.studyStudentPicker = { students, index: 0, follow: this.studyFollow };
      this.message = `选择学生 · ${students.length} 人 · ↑↓ 移动 · Enter 查看 · f 特别关注 · Esc 取消`;
    });
  }

  handleStudyStudentPicker(str, key = {}) {
    const picker = this.studyStudentPicker;
    if (!picker) return true;
    if (key.name === 'escape') { this.studyStudentPicker = null; this.message = '已取消选择学生'; return true; }
    if (key.name === 'up' || str === 'k') { picker.index = Math.max(0, picker.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { picker.index = Math.min(picker.students.length - 1, picker.index + 1); return true; }
    const item = picker.students[picker.index];
    if (!item) return true;
    if (str === 'f') {
      const followed = picker.follow.has(`${item.class_id}:${item.stu_id}`);
      this.confirmAction = { type: 'study-follow', classId: item.class_id, stuId: item.stu_id, name: item.stu_name, status: followed ? -1 : 1 };
      this.message = followed ? `取消特别关注「${item.stu_name}」？按 y 确认 / n 取消` : `将「${item.stu_name}」设为特别关注？按 y 确认 / n 取消`;
      return true;
    }
    if (key.name === 'return' || key.name === 'enter') {
      this.studyStudent = { id: item.stu_id, class_id: item.class_id, name: item.stu_name };
      this.studyStudentPicker = null;
      this.message = `已切换到学生「${item.stu_name}」 · S 回到全班视图`;
      return this.loadStudyPage();
    }
    return true;
  }

  async openStudyPointDetail(point) {
    const node = point?.node || point;
    if (!node) { this.message = '请先选择知识点'; return true; }
    return this.operation(async () => {
      if (!this.features.studyClasses.length) await this.ensureStudyBase();
      const form = this.studyForm();
      if (!form.classIds.length) { this.message = '缺少班级：按 F 选择班级'; return true; }
      if (!form.bookId) { this.message = '缺少教材：按 F 选择教材'; return true; }
      const detail = await this.features.loadStudyKnowledgeDetail(form, node);
      const questions = await this.features.loadStudyKnowledgeQuestions(form, node).catch(() => []);
      this.studyKnowledgeDetail = {
        point: node, name: node.name || '未命名知识点', score: node.score ?? node.scoring,
        bookName: (this.studyView === 'kgraph' ? this.studyKGraph : this.studyGraph)?.book?.name || this.studyChapterName || '',
        tab: 'students', detail, questions, index: 0,
      };
      this.message = `知识点「${node.name || ''}」· 年级均分 ${detail.gradeAvgScore || '--'} · a 切换学生/试题 · Esc 返回`;
    });
  }

  handleStudyPointDetail(str, key = {}) {
    const view = this.studyKnowledgeDetail;
    if (!view) return true;
    if (key.name === 'escape' || str === 'b') { this.studyKnowledgeDetail = null; this.message = `返回${this.studyViewLabel()}`; return true; }
    if (str === 'a' || key.name === 'tab') { view.tab = view.tab === 'students' ? 'questions' : 'students'; view.index = 0; return true; }
    if (str === '1') { view.tab = 'students'; view.index = 0; return true; }
    if (str === '2') { view.tab = 'questions'; view.index = 0; return true; }
    if (key.name === 'up' || str === 'k') { view.index = Math.max(0, view.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { view.index += 1; return true; }
    if (str === 'r') return this.openStudyPointDetail(view.point);
    return true;
  }

  async openStudyScoreClass(row) {
    if (!row) { this.message = '请先选择班级'; return true; }
    return this.operation(async () => {
      const f = this.features;
      const form = this.studyForm();
      const classId = Number(row.class_id) || 0;
      if (!classId) { this.message = '该行缺少班级 ID'; return true; }
      const tasks = await f.loadStudyScoreSubject(form, classId);
      const stuData = await f.loadStudyScoreStudents(form, classId);
      this.studyScoreClass = {
        row, classId, tab: 'subject', tasks,
        subjects: stuData.subjects || [], students: stuData.students || [], index: 0,
      };
      this.message = `${row.class_name || '班级'}成绩 · Tab 按学科/按学生 · Enter 下钻 · Esc 返回成绩表`;
    });
  }

  handleStudyScoreClass(str, key = {}) {
    const view = this.studyScoreClass;
    if (!view) return true;
    if (this.studyScoreObject) return this.handleStudyScoreObject(str, key);
    if (this.studyScoreStudent) return this.handleStudyScoreStudent(str, key);
    if (key.name === 'escape' || str === 'b') { this.studyScoreClass = null; this.message = '返回成绩表'; return true; }
    if (str === 'a' || key.name === 'tab' || str === 'v') { view.tab = view.tab === 'subject' ? 'student' : 'subject'; view.index = 0; return true; }
    if (str === '1') { view.tab = 'subject'; view.index = 0; return true; }
    if (str === '2') { view.tab = 'student'; view.index = 0; return true; }
    const rows = view.tab === 'subject' ? view.tasks : view.students;
    if (key.name === 'up' || str === 'k') { view.index = Math.max(0, view.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { view.index = Math.min(Math.max(0, rows.length - 1), view.index + 1); return true; }
    if (key.name === 'return' || key.name === 'enter') {
      const row = rows[view.index];
      if (!row) { this.message = '当前列表为空'; return true; }
      if (view.tab === 'subject') return this.openStudyScoreObject(row, view);
      return this.openStudyScoreStudent(row);
    }
    return true;
  }

  async openStudyScoreObject(test, cls = this.studyScoreClass) {
    if (!test) { this.message = '请先选择任务'; return true; }
    return this.operation(async () => {
      const detail = await this.features.loadStudyScoreObjectDetail({
        class_id: test.class_id ?? cls?.classId, object_id: test.object_id, object_type: test.object_type, per_id: test.per_id,
      });
      this.studyScoreObject = { test, class: cls?.row || {}, detail, index: 0 };
      this.message = `任务成绩 · ${test.object_name || test.object_id} · ${detail.students.length} 人 · Esc 返回班级成绩`;
    });
  }

  handleStudyScoreObject(str, key = {}) {
    const view = this.studyScoreObject;
    if (!view) return true;
    if (key.name === 'escape' || str === 'b') { this.studyScoreObject = null; this.message = '返回班级成绩'; return true; }
    if (key.name === 'up' || str === 'k') { view.index = Math.max(0, view.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { view.index = Math.min(Math.max(0, view.detail.students.length - 1), view.index + 1); return true; }
    return true;
  }

  async openStudyScoreStudent(student, cls = this.studyScoreClass) {
    if (!student) { this.message = '请先选择学生'; return true; }
    return this.operation(async () => {
      const form = this.studyForm();
      // 网页在打开成绩单前把 current_stu.class_id 换成当前班级的 ID，score/stu 行本身不带 class_id。
      const target = { ...student, class_id: Number(student.class_id) || Number(cls?.classId) || 0 };
      const entries = await this.features.loadStudyScoreStudentDetail(form, target);
      this.studyScoreStudent = { row: target, entries, index: 0 };
      this.message = `${student.stu_name || '学生'}成绩单 · ${entries.length} 条 · Esc 返回班级成绩`;
    });
  }

  handleStudyScoreStudent(str, key = {}) {
    const view = this.studyScoreStudent;
    if (!view) return true;
    if (key.name === 'escape' || str === 'b') { this.studyScoreStudent = null; this.message = '返回班级成绩'; return true; }
    if (key.name === 'up' || str === 'k') { view.index = Math.max(0, view.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { view.index = Math.min(Math.max(0, view.entries.length - 1), view.index + 1); return true; }
    return true;
  }

  async openStudyWorkDetail() {
    return this.operation(async () => {
      if (!this.features.studyClasses.length) await this.ensureStudyBase();
      const form = this.studyForm();
      if (!form.classIds.length) { this.message = '缺少班级：按 F 选择班级'; return true; }
      this.studyWorkDetail = await this.features.loadStudyWorkDetail(form);
      this.message = `任务统计明细 · ${(this.studyWorkDetail.subjects || []).length} 个学科 · Esc 返回概览`;
    });
  }

  handleStudyWorkDetail(str, key = {}) {
    const view = this.studyWorkDetail;
    if (!view) return true;
    if (key.name === 'escape' || str === 'b') { this.studyWorkDetail = null; this.message = '返回任务统计概览'; return true; }
    return true;
  }

  // ===== 智能推送（网页 SmartPush）=====
  // 两个页签：1 智能推送（教材 × 知识点 × 班级得分率，勾选后立即推送）
  // 2 推送记录（v2 历史列表，可查看结果、批改、催交、删除）。
  // 证据来自前端 bundle（module 95aa / 6037 / 53e4），三份抓包无命中，页面注明静态前端证据。
  smartPushSourceLabel(value = this.smartPushSource) {
    return { 0: '全部', 3: '讲义', 1: '作业', 2: '考试', 4: '智能' }[Number(value)] ?? '全部';
  }

  // 网页 get_push_type：101/102/103 作业，201/202/203 考试，301 智能，701/702/703 讲义。
  pushTypeLabel(value) {
    return {
      101: '作业-系统推送', 102: '作业-老师推送', 103: '作业-错题推送',
      201: '考试-系统推送', 202: '考试-老师推送', 203: '考试-错题推送',
      301: '智能推送',
      701: '讲义-系统推送', 702: '讲义-老师推送', 703: '讲义-错题推送',
    }[Number(value)] || `推送 ${value ?? '-'}`;
  }

  // 网页 get_objtype：301 → object_type 6；讲义 701/702/703 → 5；考试 → 4；作业 → 3。
  pushObjectType(pushType) {
    return { 101: 3, 102: 3, 103: 3, 201: 4, 202: 4, 203: 4, 301: 6, 701: 5, 702: 5, 703: 5 }[Number(pushType)] || 6;
  }

  // 窄屏用的短标签，保留来源大类；完整来源（系统/老师/错题）在详情标题里显示。
  pushTypeFamily(value) {
    return { 101: '作业', 102: '作业', 103: '作业', 201: '考试', 202: '考试', 203: '考试', 301: '智能', 701: '讲义', 702: '讲义', 703: '讲义' }[Number(value)] || '推送';
  }

  // 网页 support_correct_type 只对老师/错题推送开放批改入口。
  pushSupportsCorrection(pushType) {
    return [102, 103, 202, 203, 702, 703].includes(Number(pushType));
  }

  // 网页 shouldShowUrge：can_remind 非 null 时以它为准，否则按未交人数判断。
  pushCanRemind(row) {
    if (row?.can_remind !== null && row?.can_remind !== undefined) return Number(row.can_remind) === 1;
    return Number(row?.stu_num) < Number(row?.total_num);
  }

  pushClassName(cls) {
    if (!cls) return '';
    const name = String(cls.name || '').trim();
    const grade = String(cls.gradeName ?? cls.grade_name ?? '').trim();
    if (!grade || name.startsWith(grade)) return name || `班级 ${cls.id}`;
    return `${grade}${name}`;
  }

  // 网页 getClass 只用当前学段、且对教师可见的班级所属年级。
  async ensureSmartPushBase() {
    const f = this.features;
    if (!f.pushClasses.length) await f.loadPushClasses();
    const stageId = await f.loadStage();
    const unique = new Map();
    for (const cls of f.pushClasses) {
      const gradeId = Number(cls.grade_id) || 0;
      const clsStage = Number(cls.stage_id) || stageId;
      if (!gradeId || (stageId && clsStage !== stageId)) continue;
      if (!unique.has(gradeId)) unique.set(gradeId, { id: gradeId, name: cls.grade_name || `年级 ${gradeId}`, stageId: clsStage });
    }
    this.smartPushGrades = [...unique.values()];
    if (!this.smartPushGrades.some(grade => grade.id === Number(this.smartPushGradeId))) {
      this.smartPushGradeId = this.smartPushGrades[0]?.id || 0;
    }
    return this.smartPushStageId ??= stageId;
  }

  // 网页 getCurCatalog：TEACHING_CURRENT_CATALOG 返回 id/book_name；年级取班级列表的首个年级。
  async ensureSmartPushBook() {
    const f = this.features;
    if (this.smartPushBook) return this.smartPushBook;
    const catalog = await f.loadCurrentCatalog();
    const bookId = Number(catalog.id || catalog.book_id) || 0;
    this.smartPushBook = {
      bookId,
      bookName: catalog.book_name || catalog.name || (bookId ? `教材 ${bookId}` : '未选择教材'),
      subjectId: Number(catalog.subject_id) || 0,
      gradeId: this.smartPushGradeId,
      pressId: Number(catalog.press_id) || 0,
      volumeId: Number(catalog.volume_id) || 0,
      catalogId: Number(catalog.catalog_id) || 0,
    };
    return this.smartPushBook;
  }

  async loadSmartPushPage() {
    if (!this.live) { this.message = '智能推送仅能连接真实 API'; return true; }
    return this.operation(async () => {
      const f = this.features;
      await this.ensureSmartPushBase();
      await this.ensureSmartPushBook();
      await this.reloadSmartPushKnowledge();
      this.message = `智能推送 · ${this.smartPushKnowledge.length} 个知识点 · ${this.smartPushClasses.length} 个班级 · 空格勾选 · p 推送`;
    });
  }

  // 网页 RS_GET_BOOK_KNOWLEDGE_SCORE：学段 3（高中）带 grade_id，其余学段只按教材取。
  async reloadSmartPushKnowledge() {
    const f = this.features;
    const gradeId = Number(this.smartPushStageId) === 3 ? Number(this.smartPushGradeId) || 0 : 0;
    const info = await f.loadBookKnowledgeScore({ bookId: this.smartPushBook?.bookId, gradeId });
    this.smartPushChecked = new Set();
    this.smartPushCursor = 0;
    this.smartPushScroll = 0;
    this.smartPushClassCursor = 0;
    return info;
  }

  get smartPushKnowledge() {
    return this.features?.pushKnowledge?.knowledge || [];
  }

  get smartPushClasses() {
    return this.features?.pushKnowledge?.classes || [];
  }

  // 网页 isNotGrey：已选班级 + 已勾叶子知识点 + 至少一个交集班级存在非空得分率。
  smartPushReadiness() {
    const classes = this.smartPushClasses.filter(cls => cls.selected);
    const leaves = this.smartPushKnowledge.filter(item => item.type === 1 && this.smartPushChecked.has(item.id));
    if (!classes.length) return { ready: false, reason: '请至少选择一个推送班级' };
    if (!leaves.length) return { ready: false, reason: '请至少勾选一个叶子知识点' };
    const classIds = new Set(classes.map(cls => cls.id));
    const scored = leaves.some(item => (item.scoreList || []).some(cell => classIds.has(cell.classId) && cell.score !== '' && cell.score !== null));
    if (!scored) return { ready: false, reason: '所选班级在这些知识点上暂无得分率，网页同样置灰' };
    return { ready: true, reason: '' };
  }

  // 知识点父子索引：网页 getParentIndexList 按 level 逐级上溯，getChildIndexList 向下收全部后代。
  pushParentIndexes(index) {
    const rows = this.smartPushKnowledge;
    const parents = [];
    let level = Number(rows[index]?.level) - 1;
    for (let i = index - 1; i >= 0; i--) {
      if (Number(rows[i].level) === level) {
        parents.push(i);
        level -= 1;
        if (level === 1) break;
      }
    }
    return parents;
  }

  pushChildIndexes(index) {
    const rows = this.smartPushKnowledge;
    const children = [];
    for (let i = index + 1; i < rows.length; i++) {
      if (!(Number(rows[index].level) < Number(rows[i].level))) break;
      children.push(i);
    }
    return children;
  }

  // 网页 handleKnow：勾选级联到后代；父节点仅在后代全选时置为已选，取消时全部取消。
  togglePushKnowledge(index) {
    const rows = this.smartPushKnowledge;
    const node = rows[index];
    if (!node) return;
    const next = !this.smartPushChecked.has(node.id);
    if (next) {
      this.smartPushChecked.add(node.id);
      for (const child of this.pushChildIndexes(index)) this.smartPushChecked.add(rows[child].id);
      for (const parent of this.pushParentIndexes(index)) {
        const allChecked = this.pushChildIndexes(parent).every(child => this.smartPushChecked.has(rows[child].id));
        if (allChecked) this.smartPushChecked.add(rows[parent].id);
      }
    } else {
      this.smartPushChecked.delete(node.id);
      for (const child of this.pushChildIndexes(index)) this.smartPushChecked.delete(rows[child].id);
      for (const parent of this.pushParentIndexes(index)) this.smartPushChecked.delete(rows[parent].id);
    }
  }

  async openSmartPushBookPicker() {
    return this.operation(async () => {
      const books = await this.features.loadBooks();
      const items = books.map(book => ({
        id: Number(book.id),
        name: [book.subject_name, book.grade_name, book.press_name, book.volume_name, book.book_name].filter(Boolean).join(' · ') || `教材 ${book.id}`,
        subjectId: Number(book.subject_id) || 0,
        gradeId: Number(book.grade_id) || 0,
        pressId: Number(book.press_id) || 0,
        volumeId: Number(book.volume_id) || 0,
        bookName: book.book_name || book.name || '',
        stageId: Number(book.stage_id) || 0,
      }));
      const index = Math.max(0, items.findIndex(item => item.id === Number(this.smartPushBook?.bookId)));
      this.smartPushBookPicker = { items, index };
      this.message = `选择教材 · ${items.length} 本 · ↑↓ 选择 · Enter 应用并重载得分率 · Esc 取消`;
    });
  }

  // 推送记录默认时间窗：网页 now-90 天 00:00:00 ~ 今天 23:59:59（本地时区）。
  smartPushRangeDates() {
    if (this.smartPushBegin && this.smartPushEnd) return { beginDate: this.smartPushBegin, endDate: this.smartPushEnd };
    const fmt = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const end = new Date();
    const start = new Date(end.getTime() - Math.max(1, Number(this.smartPushRange) || 90) * 86400000);
    return { beginDate: fmt(start), endDate: fmt(end) };
  }

  smartPushTimestamps() {
    const { beginDate, endDate } = this.smartPushRangeDates();
    const begin = new Date(`${beginDate}T00:00:00`).getTime();
    const end = new Date(`${endDate}T23:59:59`).getTime();
    return { begin: Math.floor(begin / 1000), end: Math.floor(end / 1000), beginDate, endDate };
  }

  async loadSmartPushRecords() {
    if (!this.live) { this.message = '推送记录仅能连接真实 API'; return true; }
    return this.operation(async () => {
      const f = this.features;
      const { begin, end, beginDate, endDate } = this.smartPushTimestamps();
      const rows = await f.loadPushHistory({
        beginTime: begin, endTime: end, objectType: Number(this.smartPushSource) || 0,
        curPage: this.smartPushPage, perPage: this.smartPushPerPage,
      });
      const meta = f.pushHistoryMeta || {};
      this.smartPushIndex = Math.max(0, Math.min(this.smartPushIndex, Math.max(0, rows.length - 1)));
      this.message = `推送记录 ${meta.count ?? rows.length} 条 · ${this.smartPushSourceLabel()} · ${beginDate}~${endDate} · 第 ${meta.curPage || this.smartPushPage}/${meta.numPages || 1} 页`;
    });
  }

  // 推送结果复用网页 rs_result：班级来自 object/class/list，学生来自 object/result。
  // 讲义推送（object_type 5）走 handouts_result 的讲义班级与学生结果。
  async openPushResult(row = this.smartPushRows[this.smartPushIndex]) {
    if (!row) { this.message = '请先选择推送记录'; return true; }
    return this.operation(async () => {
      const f = this.features;
      const objectType = this.pushObjectType(row.push_type);
      const view = {
        row, objectType,
        name: row.obj_name || this.pushTypeLabel(row.push_type),
        classes: [], classIndex: 0, index: 0, result: null, empty: false,
        kind: objectType === 5 ? 'handout' : 'object',
      };
      if (view.kind === 'handout') {
        const teaHandoutId = Number(row.object_id) || Number(row.id);
        const classes = await f.loadHandoutResultClasses(teaHandoutId);
        view.teaHandoutId = teaHandoutId;
        view.classes = classes.map(cls => ({
          id: Number(cls.id),
          name: this.pushClassName({ id: cls.id, name: cls.name || cls.class_name, gradeName: cls.grade_name, class_type: cls.class_type }),
        }));
      } else {
        const classes = await f.loadObjectResultClasses({ objectId: Number(row.id), objectType });
        view.classes = classes.map(cls => ({
          id: Number(cls.id),
          objectId: Number(cls.object_id) || Number(row.id),
          name: this.pushClassName({ id: cls.id, name: cls.name || cls.class_name, gradeName: cls.grade_name, class_type: cls.class_type }),
        }));
      }
      if (!view.classes.length) { this.message = '该推送没有可查看的班级'; return true; }
      await this.fetchPushResult(view);
      this.smartPushResult = view;
      this.message = `「${view.name}」结果 · ${view.classes[0].name} · ${view.empty ? '暂无作答记录' : `${(view.result?.stu_list || []).length} 名学生`} · Tab 切班 · Enter 学生作答 · Esc 返回`;
    });
  }

  async fetchPushResult(view) {
    const cls = view.classes[view.classIndex];
    if (!cls) return;
    try {
      if (view.kind === 'handout') {
        view.result = await this.features.loadHandoutResults({ teaHandoutsId: view.teaHandoutId, classId: cls.id });
      } else {
        view.result = await this.features.loadPushRecordResults({ objectId: cls.objectId ?? Number(view.row.id), objectType: view.objectType, classId: cls.id });
      }
      view.empty = false;
    } catch (error) {
      if (!/无答题记录|暂无/.test(error.message)) throw error;
      view.result = { stu_list: [] };
      view.empty = true;
    }
  }

  async openPushStudent(row = this.smartPushResult?.result?.stu_list?.[this.smartPushResult?.index]) {
    const view = this.smartPushResult;
    if (!view || !row) { this.message = '请先选择学生'; return true; }
    return this.operation(async () => {
      const data = await this.features.loadPushStudentDetail({
        objectId: Number(row.obj_id) || Number(view.row.id),
        objectType: view.objectType,
        stuId: Number(row.stu_id),
      });
      this.smartPushStudent = {
        name: row.stu_name || `学生 ${row.stu_id}`,
        objectType: view.objectType,
        rows: this.pushAnswerRows(data.q_list),
        index: 0,
        scroll: 0,
      };
      this.message = `学生作答 · ${this.smartPushStudent.name} · ${(data.q_list || []).length} 题 · ↑↓ 查看 · Esc 返回`;
    });
  }

  // 学生作答按 q_list[].ask_list[] 展平；题干与答案保留网页的 HTML 原文，渲染时再清洗。
  pushAnswerRows(list) {
    const rows = [];
    for (const question of list || []) {
      const asks = Array.isArray(question.ask_list) && question.ask_list.length ? question.ask_list : [{}];
      asks.forEach((ask, askIndex) => {
        rows.push({ question, ask, askIndex, category: Number(question.category) || 0 });
      });
    }
    return rows;
  }

  async openPushCorrection(row = this.smartPushRows[this.smartPushIndex]) {
    if (!row) { this.message = '请先选择推送记录'; return true; }
    if (!this.pushSupportsCorrection(row.push_type)) { this.message = '该推送类型不提供批改（网页 support_correct_type 只含老师/错题推送）'; return true; }
    return this.operation(async () => {
      const data = await this.features.loadPushCorrection(Number(row.id));
      const questions = Array.isArray(data.q_list) ? data.q_list : [];
      let pending = 0;
      for (const q of questions) for (const ask of q.ask_list || []) pending += Number(ask.correction_status) === 2 ? 0 : 1;
      this.smartPushCorrection = { row, data, questions, index: 0, pending, grading: null };
      this.message = `批改列表 · ${questions.length} 题 · 待批改 ${pending} 问 · Enter 进入批改 · Esc 返回`;
    });
  }

  // 批改视图：网页 CorrectPage 的“全部/未批/待审/已审”页签。
  async openPushGrading(index = this.smartPushCorrection?.index || 0) {
    const view = this.smartPushCorrection;
    if (!view) return true;
    const question = view.questions[index];
    if (!question) { this.message = '这道题没有可批改的小问'; return true; }
    const firstAsk = (question.ask_list || [])[0];
    if (!firstAsk) { this.message = '这道题没有可批改的小问'; return true; }
    return this.operation(async () => {
      const data = await this.features.loadPushCorrectionQuestion({
        perId: Number(view.row.id), qId: Number(question.q_id), askId: Number(firstAsk.ask_id), type: 0,
      });
      const ask = data.ask_list[0];
      const students = Array.isArray(ask.stu_list) ? ask.stu_list : [];
      view.grading = {
        question: { ...question, ...data, ask_score: Number(ask.ask_score) || 0 },
        ask, students, index: 0, tab: 0, score: '', choosing: false,
      };
      const ungraded = students.filter(stu => !this.pushGraded(stu)).length;
      this.message = `批改「第${question.q_no ?? '-'}题」· ${students.length} 名学生 · 未批 ${ungraded} · 1 答对 / 2 答错 / 3 半对 · j/k 换学生`;
    });
  }

  // 学生是否已处理：网页 canGradeStudent 的反面（已批改、AI 待审、退回补交都不能再批）。
  pushGraded(stu) {
    return Boolean(stu && (Number(stu.correct_status) === 1 || Number(stu.back_status) === 1
      || (Number(stu.correct_status) === 2 && Number(stu.current_status) === 2)));
  }

  // 半对可选分值：网页 halfOptions = 1..ceil(ask_score-1)；无分值时用 1-99 百分比。
  pushHalfOptions(askScore) {
    const max = Math.max(0, (Number(askScore) || 0) - 1);
    if (!max) return [];
    return Array.from({ length: max }, (_, i) => i + 1);
  }

  // 推送批改页签 0 全部 / 1 未批 / 2 待审 / 3 已审，与学生作答的 status 组合一致。
  pushGradingList(grading) {
    if (!grading) return [];
    switch (Number(grading.tab)) {
      case 1: return grading.students.filter(stu => Number(stu.current_status) === 1 && Number(stu.back_status) !== 1);
      case 2: return grading.students.filter(stu => Number(stu.current_status) === 2 && Number(stu.correct_status) === 2);
      case 3: return grading.students.filter(stu => Number(stu.current_status) === 3);
      default: return grading.students.filter(stu => Number(stu.back_status) !== 1);
    }
  }

  async handleSmartPush(str, key = {}) {
    const f = this.features;
    if (key.name === 'escape' && this.smartPushDateInput !== null) { this.smartPushDateInput = null; this.message = '已取消时间输入'; return true; }
    if (this.smartPushDateInput !== null) {
      const field = this.smartPushDateInput;
      if (key.name === 'escape') { this.smartPushDateInput = null; this.message = '已取消时间输入'; return true; }
      if (key.name === 'return' || key.name === 'enter') {
        const match = /^(\d{4}-\d{2}-\d{2})\s*[~～-]\s*(\d{4}-\d{2}-\d{2})$/.exec(String(field).trim());
        if (!match) { this.message = '时间范围格式应为 YYYY-MM-DD~YYYY-MM-DD'; return true; }
        this.smartPushBegin = match[1];
        this.smartPushEnd = match[2];
        this.smartPushDateInput = null;
        this.smartPushPage = 1;
        return this.loadSmartPushRecords();
      }
      if (key.name === 'backspace') { this.smartPushDateInput = field.slice(0, -1); return true; }
      if (str && str.length === 1) { this.smartPushDateInput = field + str; return true; }
      return true;
    }
    if (this.smartPushBookPicker) return this.handleSmartPushBookPicker(str, key);
    if (this.smartPushStudent) return this.handleSmartPushStudent(str, key);
    if (this.smartPushResult) return this.handleSmartPushResult(str, key);
    if (this.smartPushCorrection) return this.handleSmartPushCorrection(str, key);

    // 两个页签：网页 tab_index 1 智能推送 / 2 推送记录。
    if (str === '1' || str === '2') {
      const tab = str === '1' ? 'create' : 'records';
      if (tab === this.smartPushTab) return true;
      this.smartPushTab = tab;
      this.smartPushIndex = 0;
      this.message = tab === 'create' ? '智能推送 · 空格勾选 · p 推送' : `推送记录 · ${this.smartPushSourceLabel()} · T 时间范围 · v 来源`;
      return tab === 'create' ? this.loadSmartPushPage() : this.loadSmartPushRecords();
    }
    if (this.smartPushTab === 'records') return this.handleSmartPushRecords(str, key);
    return this.handleSmartPushCreate(str, key);
  }

  async handleSmartPushCreate(str, key = {}) {
    const rows = this.smartPushKnowledge;
    const readiness = this.smartPushReadiness();
    if (key.name === 'escape' || str === 'b') {
      this.browsePage = 'handouts';
      this.browseIndex = 0;
      this.message = '返回讲义列表';
      return this.loadBrowsePage();
    }
    if (str === 'B') return this.openSmartPushBookPicker();
    if (str === 'g' && Number(this.smartPushStageId) === 3 && this.smartPushGrades.length > 1) {
      const index = this.smartPushGrades.findIndex(grade => grade.id === Number(this.smartPushGradeId));
      this.smartPushGradeId = this.smartPushGrades[(index + 1) % this.smartPushGrades.length].id;
      if (this.smartPushBook) this.smartPushBook.gradeId = this.smartPushGradeId;
      this.message = `年级切到 ${this.smartPushGrades[(index + 1) % this.smartPushGrades.length]?.name || this.smartPushGradeId}`;
      return this.operation(async () => { await this.reloadSmartPushKnowledge(); this.message = `已按 ${this.smartPushGrades.find(g => g.id === this.smartPushGradeId)?.name} 重载得分率`; });
    }
    if (key.name === 'tab') {
      this.smartPushFocus = this.smartPushFocus === 'knowledge' ? 'classes' : this.smartPushFocus === 'classes' ? 'action' : 'knowledge';
      this.message = this.smartPushFocus === 'knowledge' ? '焦点：知识点勾选' : this.smartPushFocus === 'classes' ? '焦点：推送班级' : '焦点：立即推送';
      return true;
    }
    if (str === 'r') return this.loadSmartPushPage();
    if (key.name === 'up' || str === 'k') {
      if (this.smartPushFocus === 'knowledge') this.smartPushMoveCursor(-1);
      else if (this.smartPushFocus === 'classes') this.smartPushClassCursor = Math.max(0, this.smartPushClassCursor - 1);
      return true;
    }
    if (key.name === 'down' || str === 'j') {
      if (this.smartPushFocus === 'knowledge') this.smartPushMoveCursor(1);
      else if (this.smartPushFocus === 'classes') this.smartPushClassCursor = Math.min(Math.max(0, this.smartPushClasses.length - 1), this.smartPushClassCursor + 1);
      return true;
    }
    if (str === 'a') {
      // 网页“全选”同时勾选全部叶子与班级；再次按下全部取消。
      const leafIds = rows.filter(item => item.type === 1).map(item => item.id);
      const allLeaves = leafIds.every(id => this.smartPushChecked.has(id));
      this.smartPushChecked = allLeaves ? new Set() : new Set(leafIds);
      this.smartPushClasses.forEach(cls => { cls.selected = !allLeaves; });
      this.message = allLeaves ? '已取消全选' : `已选 ${leafIds.length} 个叶子知识点与 ${this.smartPushClasses.length} 个班级`;
      return true;
    }
    if (str === ' ') {
      if (this.smartPushFocus === 'classes') {
        const cls = this.smartPushClasses[this.smartPushClassCursor];
        if (cls) cls.selected = !cls.selected;
      } else {
        this.togglePushKnowledge(this.smartPushCursor);
      }
      return true;
    }
    if (key.name === 'return' || key.name === 'enter') {
      if (this.smartPushFocus === 'action') return this.submitSmartPush();
      if (this.smartPushFocus === 'classes') {
        const cls = this.smartPushClasses[this.smartPushClassCursor];
        if (cls) cls.selected = !cls.selected;
        return true;
      }
      this.togglePushKnowledge(this.smartPushCursor);
      return true;
    }
    if (str === 'p') return this.submitSmartPush();
    return true;
  }

  smartPushMoveCursor(delta) {
    const rows = this.smartPushKnowledge;
    this.smartPushCursor = Math.max(0, Math.min(Math.max(0, rows.length - 1), this.smartPushCursor + delta));
  }

  // 网页 goPush：kids 只取 checked && type===1 的叶子 id；cls_ids 取已选班级。
  submitSmartPush() {
    const readiness = this.smartPushReadiness();
    if (!readiness.ready) { this.message = readiness.reason; return true; }
    const kids = this.smartPushKnowledge.filter(item => item.type === 1 && this.smartPushChecked.has(item.id)).map(item => item.id);
    const clsIds = this.smartPushClasses.filter(cls => cls.selected).map(cls => cls.id);
    const bookId = Number(this.smartPushBook?.bookId) || 0;
    const classNames = this.smartPushClasses.filter(cls => cls.selected).map(cls => this.pushClassName(cls));
    this.confirmAction = {
      type: 'push-submit',
      params: { bookId, kids, clsIds },
      summary: `${kids.length} 个知识点推送给 ${classNames.join('、')}`,
    };
    this.message = `确认立即推送《${this.smartPushBook?.bookName || bookId}》${kids.length} 个知识点给 ${classNames.length} 个班级？按 y 确认 / n 取消`;
    return true;
  }

  handleSmartPushBookPicker(str, key = {}) {
    const picker = this.smartPushBookPicker;
    if (!picker) return true;
    if (key.name === 'escape' || str === 'b') { this.smartPushBookPicker = null; this.message = '已取消选择教材'; return true; }
    if (key.name === 'up' || str === 'k') { picker.index = Math.max(0, picker.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { picker.index = Math.min(picker.items.length - 1, picker.index + 1); return true; }
    if (key.name === 'return' || key.name === 'enter') {
      const book = picker.items[picker.index];
      if (!book) return true;
      this.smartPushBook = {
        bookId: book.id, bookName: book.bookName || book.name,
        subjectId: book.subjectId, gradeId: Number(this.smartPushStageId) === 3 ? Number(this.smartPushGradeId) || book.gradeId : book.gradeId,
        pressId: book.pressId, volumeId: book.volumeId, catalogId: 0,
      };
      this.smartPushBookPicker = null;
      return this.operation(async () => {
        await this.reloadSmartPushKnowledge();
        this.message = `教材已切换到《${this.smartPushBook.bookName}》 · ${this.smartPushKnowledge.length} 个知识点 · ${this.smartPushClasses.length} 个班级`;
      });
    }
    return true;
  }

  handleSmartPushRecords(str, key = {}) {
    const rows = this.smartPushRows;
    if (key.name === 'escape' || str === 'b') {
      this.browsePage = 'handouts';
      this.browseIndex = 0;
      this.message = '返回讲义列表';
      return this.loadBrowsePage();
    }
    if (key.name === 'up' || str === 'k') { this.smartPushIndex = Math.max(0, this.smartPushIndex - 1); return true; }
    if (key.name === 'down' || str === 'j') { this.smartPushIndex = Math.min(Math.max(0, rows.length - 1), this.smartPushIndex + 1); return true; }
    if (str === 'v') {
      const options = [0, 3, 1, 2, 4];
      const index = options.indexOf(Number(this.smartPushSource));
      this.smartPushSource = options[(index + 1) % options.length];
      this.smartPushPage = 1;
      return this.loadSmartPushRecords();
    }
    if (str === 'T') {
      const options = [7, 30, 90, 180];
      const index = options.indexOf(Number(this.smartPushRange));
      this.smartPushRange = options[(index + 1) % options.length];
      this.smartPushBegin = '';
      this.smartPushEnd = '';
      this.smartPushPage = 1;
      return this.loadSmartPushRecords();
    }
    if (str === 'D') {
      const { beginDate, endDate } = this.smartPushRangeDates();
      this.smartPushDateInput = `${beginDate}~${endDate}`;
      this.message = '输入时间范围 YYYY-MM-DD~YYYY-MM-DD · Enter 查询 · Esc 取消';
      return true;
    }
    if (str === 'r') return this.loadSmartPushRecords();
    if (key.name === 'left' || str === '[') return this.changeSmartPushPage(-1);
    if (key.name === 'right' || str === ']') return this.changeSmartPushPage(1);
    if (key.name === 'return' || key.name === 'enter') return this.openPushResult(rows[this.smartPushIndex]);
    if (str === 'c') return this.openPushCorrection(rows[this.smartPushIndex]);
    if (str === 'u') {
      const row = rows[this.smartPushIndex];
      if (!row) { this.message = '请先选择推送记录'; return true; }
      if (!this.pushCanRemind(row)) { this.message = '该推送已完成或网页不提供催交'; return true; }
      this.confirmAction = { type: 'push-remind', perId: Number(row.id), name: row.obj_name || row.id };
      this.message = `确认向「${row.obj_name || row.id}」未交学生发送催交提醒？按 y 确认 / n 取消`;
      return true;
    }
    if (str === 'd') {
      const row = rows[this.smartPushIndex];
      if (!row) { this.message = '请先选择推送记录'; return true; }
      this.confirmAction = { type: 'push-delete', perId: Number(row.id), name: row.obj_name || row.id };
      this.message = `确认删除推送「${row.obj_name || row.id}」？删除后学生将无法查看本次推送，按 y 确认 / n 取消`;
      return true;
    }
    return true;
  }

  async changeSmartPushPage(delta) {
    const meta = this.features?.pushHistoryMeta || {};
    const pages = Math.max(1, Number(meta.numPages) || 1);
    const next = Math.max(1, Math.min(pages, Number(this.smartPushPage) + delta));
    if (next === Number(this.smartPushPage)) { this.message = delta < 0 ? '已是第一页' : '已是最后一页'; return true; }
    this.smartPushPage = next;
    this.smartPushIndex = 0;
    return this.loadSmartPushRecords();
  }

  get smartPushRows() {
    return this.features?.pushHistory || [];
  }

  async handleSmartPushResult(str, key = {}) {
    const view = this.smartPushResult;
    if (!view) return true;
    const students = view.result?.stu_list || [];
    if (key.name === 'escape' || str === 'b') { this.smartPushResult = null; this.message = '返回推送记录'; return true; }
    if (key.name === 'tab' && view.classes.length > 1) {
      view.classIndex = (view.classIndex + 1) % view.classes.length;
      view.index = 0;
      return this.operation(async () => {
        await this.fetchPushResult(view);
        this.message = `${view.name} · ${view.classes[view.classIndex].name} · ${view.empty ? '暂无作答记录' : `${(view.result.stu_list || []).length} 名学生`}`;
      });
    }
    if (key.name === 'down' || str === 'j') { view.index = Math.min(Math.max(0, students.length - 1), view.index + 1); return true; }
    if (key.name === 'up' || str === 'k') { view.index = Math.max(0, view.index - 1); return true; }
    if (key.name === 'return' || key.name === 'enter') return this.openPushStudent(students[view.index]);
    if (str === 'r') return this.operation(async () => {
      await this.fetchPushResult(view);
      this.message = `结果已刷新 · ${view.classes[view.classIndex].name}`;
    });
    return true;
  }

  handleSmartPushStudent(str, key = {}) {
    const view = this.smartPushStudent;
    if (!view) return true;
    if (key.name === 'escape' || str === 'b') { this.smartPushStudent = null; this.message = '返回推送结果'; return true; }
    if (key.name === 'up' || str === 'k') { view.index = Math.max(0, view.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { view.index = Math.min(Math.max(0, view.rows.length - 1), view.index + 1); return true; }
    return true;
  }

  handleSmartPushCorrection(str, key = {}) {
    const view = this.smartPushCorrection;
    if (!view) return true;
    const grading = view.grading;
    if (grading) {
      const active = this.pushGradingList(grading)[grading.index];
      if (key.name === 'escape' || str === 'b') {
        if (grading.choosing) { grading.choosing = false; grading.score = ''; return true; }
        view.grading = null;
        this.message = '返回批改列表';
        return true;
      }
      // 分组用 Tab / [ ] 切换；数字键留给批改结论与半对分值。
      if (key.name === 'tab') {
        grading.tab = (Number(grading.tab) + (key.shift ? 3 : 1)) % 4;
        grading.index = 0;
        return true;
      }
      if (str === ']') { grading.tab = (Number(grading.tab) + 1) % 4; grading.index = 0; return true; }
      if (str === '[') { grading.tab = (Number(grading.tab) + 3) % 4; grading.index = 0; return true; }
      if (key.name === 'up' || str === 'k') { grading.index = Math.max(0, grading.index - 1); return true; }
      if (key.name === 'down' || str === 'j') {
        grading.index = Math.min(Math.max(0, this.pushGradingList(grading).length - 1), grading.index + 1);
        return true;
      }
      // 半对分值输入：网页弹出 1..ask_score-1 的分值/比例列表。
      if (grading.choosing) {
        if (key.name === 'return' || key.name === 'enter') {
          const options = this.pushHalfOptions(grading.question.ask_score);
          const value = Number(grading.score);
          const valid = options.length ? options.includes(value) : Number.isInteger(value) && value >= 1 && value <= 99;
          if (!valid) { this.message = options.length ? `半对分数需为 1-${options[options.length - 1]}` : '半对正确率需为 1-99'; return true; }
          return this.confirmPushGrade(3, value);
        }
        if (key.name === 'backspace') { grading.score = grading.score.slice(0, -1); return true; }
        if (/^[0-9]$/.test(str || '') && grading.score.length < 2) { grading.score += str; return true; }
        return true;
      }
      if (!active) return true;
      if (this.pushGraded(active)) { this.message = '该学生已批改完成或待审核，不能重复批改'; return true; }
      if (str === '1') return this.confirmPushGrade(1, 0);
      if (str === '2') return this.confirmPushGrade(2, 0);
      if (str === '3') {
        grading.choosing = true;
        grading.score = '';
        const options = this.pushHalfOptions(grading.question.ask_score);
        this.message = options.length
          ? `半对分值：可选 1-${options[options.length - 1]} 分，输入后 Enter 确认`
          : '半对正确率：输入 1-99 后 Enter 确认';
        return true;
      }
      if (str === 'r') return this.openPushGrading(view.index);
      return true;
    }
    if (key.name === 'escape' || str === 'b') { this.smartPushCorrection = null; this.message = '返回推送记录'; return true; }
    if (key.name === 'up' || str === 'k') { view.index = Math.max(0, view.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { view.index = Math.min(Math.max(0, view.questions.length - 1), view.index + 1); return true; }
    if (key.name === 'return' || key.name === 'enter') return this.openPushGrading(view.index);
    if (str === 'r') return this.openPushCorrection(view.row);
    return true;
  }

  // 批改写入需要逐项确认：网页自动提交，终端保留 y/n 一道闸。
  confirmPushGrade(result, score) {
    const view = this.smartPushCorrection;
    const grading = view?.grading;
    const active = grading && this.pushGradingList(grading)[grading.index];
    if (!view || !grading || !active) { this.message = '请先选择学生'; return true; }
    const label = { 1: '答对', 2: '答错', 3: `半对 ${score}${Number(grading.question.ask_score) ? '分' : '%'}` }[Number(result)];
    this.confirmAction = {
      type: 'push-grade',
      params: { perId: Number(view.row.id), question: grading.question, ask: grading.ask, student: active, result: Number(result), score },
      summary: `第${grading.question.q_no ?? '-'}题 · ${active.stu_name || active.stu_id} · ${label}`,
    };
    this.message = `确认把「${active.stu_name || active.stu_id}」第${grading.question.q_no ?? '-'}题判为${label}？按 y 确认 / n 取消`;
    return true;
  }

  handleStudy(str, key = {}) {
    if (this.studyHistoryMode) return this.handleStudyHistory(str, key);
    if (this.studyFilters) return this.handleStudyFilters(str, key);
    if (this.studyChapterPicker) return this.handleStudyChapterPicker(str, key);
    if (this.studyStudentPicker) return this.handleStudyStudentPicker(str, key);
    if (this.studyKnowledgeDetail) return this.handleStudyPointDetail(str, key);
    if (this.studyScoreClass) return this.handleStudyScoreClass(str, key);
    if (this.studyScoreObject) return this.handleStudyScoreObject(str, key);
    if (this.studyScoreStudent) return this.handleStudyScoreStudent(str, key);
    if (this.studyWorkDetail) return this.handleStudyWorkDetail(str, key);
    // 学情页 1-5 已被视图占用，Esc/b 回到讲义列表；侧栏页签仍可直接切换。
    if (key.name === 'escape' || str === 'b') {
      this.browsePage = 'handouts';
      this.browseIndex = 0;
      this.message = '返回讲义列表';
      return this.loadBrowsePage();
    }
    const views = ['graph', 'kgraph', 'knowledge', 'score', 'work'];
    if (str === 'F') return this.openStudyFilters();
    if (str === 'c') return this.openStudyChapterPicker();
    if (str === 's') return this.openStudyStudentPicker();
    if (str === 'S') {
      if (!this.studyStudent) { this.message = '当前已是全班视图'; return true; }
      this.studyStudent = null;
      this.message = '已回到全班视图';
      return this.loadStudyPage();
    }
    if (str === 'r') return this.loadStudyPage();
    // H 进入历年学情（网页 HistoricalAnalysis），本期沿用 1-5 视图键。
    if (str === 'H') {
      this.studyHistoryMode = true;
      this.studyHistoryIndex = 0;
      this.message = `历年学情 · ${this.studyHistoryLabel()} · L 切级别 · F 筛选`;
      return this.loadStudyHistoryPage();
    }
    if (str === 'v') {
      this.studyView = views[(views.indexOf(this.studyView) + 1) % views.length];
      this.studyIndex = 0;
      return this.loadStudyPage();
    }
    if (['1', '2', '3', '4', '5'].includes(str)) {
      this.studyView = views[Number(str) - 1];
      this.studyIndex = 0;
      return this.loadStudyPage();
    }
    const rows = this.studyRows();
    if (key.name === 'up' || str === 'k') { this.studyIndex = Math.max(0, this.studyIndex - 1); return true; }
    if (key.name === 'down' || str === 'j') { this.studyIndex = Math.min(Math.max(0, rows.length - 1), this.studyIndex + 1); return true; }
    if (key.name === 'return' || key.name === 'enter' || (str === 'd' && this.studyView === 'work')) {
      if (this.studyView === 'work') return this.openStudyWorkDetail();
      const row = rows[this.studyIndex];
      if (!row) { this.message = '当前列表为空'; return true; }
      if (this.studyView === 'graph' || this.studyView === 'kgraph') {
        const node = row.node;
        if (Number(node.is_node) !== 1 || node.score === '' || node.score === null || node.score === undefined) {
          this.message = '该节点未练习或不是叶子知识点，网页同样不可点开详情';
          return true;
        }
        return this.openStudyPointDetail(row);
      }
      if (this.studyView === 'knowledge') {
        if (row.type !== 1 && Number(row.type) !== 1) { this.message = '该行不是叶子知识点'; return true; }
        return this.openStudyPointDetail(row);
      }
      if (this.studyView === 'score') return this.openStudyScoreClass(row);
    }
    return true;
  }

  // ===== 历年学情：网页 HistoricalAnalysis（step 301/302/303 = 年级/班级/学生）=====
  studyHistoryLabel(level = this.studyHistoryLevel) {
    return { grade: '年级学情', class: '班级学情', student: '学生学情' }[level] || '历年学情';
  }

  studyHistoryTabs(level = this.studyHistoryLevel) {
    const tabs = [['overview', '总览'], ['target', '学习目标'], ['knowledge', '知识图谱']];
    if (level === 'student') tabs.push(['wrong', '个性错题']);
    return tabs;
  }

  // 年级列表来自 options.grade_list；每项 cls_list 带 cls_id/name/sequence/class_type。
  studyHistoryGrade() {
    return (this.features?.studyHistoryOptions?.grades || []).find(item => Number(item.grade_id) === Number(this.studyHistoryGradeId)) || null;
  }

  studyHistoryClassList() {
    return (this.studyHistoryGrade()?.cls_list || []).map(cls => ({
      id: Number(cls.cls_id) || 0,
      name: cls.name || `班级 ${cls.cls_id}`,
      sequence: Number(cls.sequence) || 0,
      classType: Number(cls.class_type) || 1,
    })).filter(cls => cls.id);
  }

  // 网页 getTreeClassList：1 行政班、2 虚拟班、3 教学班，组内按 sequence 稳定排序。
  studyHistoryClassTypes() {
    const list = this.studyHistoryClassList();
    return [{ id: 1, name: '行政班' }, { id: 2, name: '虚拟班' }, { id: 3, name: '教学班' }]
      .filter(type => list.some(cls => cls.classType === type.id));
  }

  studyHistoryClassesOfType() {
    return this.studyHistoryClassList()
      .filter(cls => cls.classType === Number(this.studyHistoryClassType))
      .sort((a, b) => a.sequence - b.sequence);
  }

  studyHistorySourceIds() {
    const all = (this.features?.studyHistoryOptions?.sources || []).map(item => Number(item.id)).filter(id => id > 0);
    const chosen = (this.studyHistorySources || []).map(Number).filter(id => id > 0);
    return chosen.length ? chosen : all;
  }

  studyHistoryForm() {
    const classes = this.studyHistoryLevel === 'grade'
      ? this.studyHistoryClassesOfType().map(cls => cls.id)
      : [Number(this.studyHistoryClassId)].filter(id => id > 0);
    return {
      schoolYear: this.studyHistoryYear, semester: this.studyHistorySemester,
      gradeId: this.studyHistoryGradeId, classIds: classes,
      viewType: this.studyHistoryLevel, studentId: this.studyHistoryLevel === 'student' ? this.studyHistoryStudentId : 0,
      crossClass: this.studyHistoryCrossClass, sourceTypes: this.studyHistorySourceIds(),
      subjectId: this.studyHistorySubjectId, bookId: this.studyHistoryBookId,
      chapterId: this.studyHistoryChapterId, graphType: this.studyHistoryTab === 'knowledge' ? 'knowledge' : 'target',
    };
  }

  async ensureStudyHistoryBase() {
    const f = this.features;
    if (!f.studyHistoryOptions) await f.loadStudyHistoryOptions();
    const options = f.studyHistoryOptions || {};
    const years = options.years || [];
    if (!years.some(item => Number(item.id) === Number(this.studyHistoryYear))) {
      this.studyHistoryYear = Number(options.defaultYear) || Number(years[0]?.id) || 0;
    }
    const semesters = options.semesters || [];
    if (!semesters.some(item => Number(item.id) === Number(this.studyHistorySemester))) {
      this.studyHistorySemester = Number(semesters[0]?.id) || 0;
    }
    const grades = options.grades || [];
    if (!grades.some(item => Number(item.grade_id) === Number(this.studyHistoryGradeId))) {
      // 网页默认取年级列表第一项，不按学段过滤。
      this.studyHistoryGradeId = Number(grades[0]?.grade_id) || 0;
      this.studyHistoryClassType = 1;
      this.studyHistoryClassId = 0;
    }
    const types = this.studyHistoryClassTypes();
    if (!types.some(type => type.id === Number(this.studyHistoryClassType))) {
      this.studyHistoryClassType = types[0]?.id || 1;
      this.studyHistoryClassId = 0;
    }
    const classes = this.studyHistoryClassesOfType();
    if (!classes.some(cls => cls.id === Number(this.studyHistoryClassId))) {
      this.studyHistoryClassId = classes[0]?.id || 0;
    }
    this.studyHistorySources = (this.studyHistorySources || []).map(Number).filter(id => (options.sources || []).some(item => Number(item.id) === id));
    return true;
  }

  buildStudyHistoryFilters() {
    const options = this.features?.studyHistoryOptions || {};
    const classTypes = this.studyHistoryClassTypes();
    const classes = this.studyHistoryClassesOfType();
    const sources = (options.sources || []).map(item => ({ id: Number(item.id), name: item.name || `来源 ${item.id}` }));
    const fields = [
      { field: 'year', label: '学年', options: (options.years || []).map(item => ({ id: Number(item.id), name: item.name })) },
      { field: 'semester', label: '学期', options: (options.semesters || []).map(item => ({ id: Number(item.id), name: item.name })) },
      { field: 'grade', label: '年级', options: (options.grades || []).map(item => ({ id: Number(item.grade_id), name: item.name })) },
    ];
    if (this.studyHistoryLevel === 'grade') fields.push({ field: 'classType', label: '班级类型', options: classTypes });
    else fields.push({ field: 'class', label: '班级', options: classes });
    fields.push({ field: 'sources', label: '学情来源', options: sources, multi: true });
    return {
      year: Number(this.studyHistoryYear) || 0,
      semester: Number(this.studyHistorySemester) || 0,
      gradeId: Number(this.studyHistoryGradeId) || 0,
      classType: Number(this.studyHistoryClassType) || 1,
      classId: Number(this.studyHistoryClassId) || 0,
      sources: this.studyHistorySources.slice(),
      fieldIndex: 0,
      cursor: 0,
      fields,
    };
  }

  async openStudyHistoryFilters() {
    if (!this.live) { this.message = '测试模式不能查询历年学情'; return true; }
    if (this.studyHistoryFilters) { this.studyHistoryFilters = null; return true; }
    return this.operation(async () => {
      await this.ensureStudyHistoryBase();
      this.studyHistoryFilters = this.buildStudyHistoryFilters();
      this.message = '筛选历年学情 · Tab/←→ 切字段 · ↑↓ 选选项 · 来源 空格多选 · Enter 应用 · Esc 取消';
    });
  }

  handleStudyHistoryFilters(str, key = {}) {
    const picker = this.studyHistoryFilters;
    if (!picker) return true;
    if (key.name === 'escape') { this.studyHistoryFilters = null; this.message = '已取消筛选'; return true; }
    const field = picker.fields[picker.fieldIndex];
    if (key.name === 'tab' || key.name === 'left' || key.name === 'right' || str === '[' || str === ']') {
      const backwards = key.name === 'left' || str === '[' || (key.name === 'tab' && key.shift);
      picker.fieldIndex = (picker.fieldIndex + (backwards ? picker.fields.length - 1 : 1)) % picker.fields.length;
      picker.cursor = 0;
      return true;
    }
    if (key.name === 'up' || str === 'k') { picker.cursor = (picker.cursor + field.options.length - 1) % Math.max(1, field.options.length); return true; }
    if (key.name === 'down' || str === 'j') { picker.cursor = (picker.cursor + 1) % Math.max(1, field.options.length); return true; }
    if (str === ' ' && field.multi) {
      const option = field.options[picker.cursor];
      if (!option) return true;
      const set = new Set(picker.sources);
      if (set.has(option.id)) set.delete(option.id); else set.add(option.id);
      picker.sources = [...set];
      return true;
    }
    if (key.name === 'return' || key.name === 'enter') {
      const option = field.options[picker.cursor];
      this.studyHistoryFilters = null;
      if (field.field === 'year' && option) this.studyHistoryYear = Number(option.id);
      else if (field.field === 'semester' && option) this.studyHistorySemester = Number(option.id);
      else if (field.field === 'grade' && option) {
        this.studyHistoryGradeId = Number(option.id);
        this.studyHistoryClassType = this.studyHistoryClassTypes()[0]?.id || 1;
        this.studyHistoryClassId = 0;
        this.studyHistoryStudentId = 0;
        this.studyHistoryBooks = [];
        this.studyHistoryBookId = 0;
        this.studyHistoryChapterId = 0;
        this.studyHistoryChapterName = '';
      } else if (field.field === 'classType' && option) {
        this.studyHistoryClassType = Number(option.id);
        this.studyHistoryClassId = this.studyHistoryClassesOfType()[0]?.id || 0;
      } else if (field.field === 'class' && option) {
        this.studyHistoryClassId = Number(option.id);
        this.studyHistoryStudentId = 0;
      }
      if (field.field === 'sources') this.studyHistorySources = picker.sources.slice();
      this.studyHistoryTab = this.studyHistoryTabs().some(([id]) => id === this.studyHistoryTab) ? this.studyHistoryTab : 'overview';
      this.studyHistoryIndex = 0;
      return this.loadStudyHistoryPage();
    }
    return true;
  }

  // 学生选择：网页 student 视图专用，切换学生后重取总览/图谱/错题。
  async openStudyHistoryStudentPicker() {
    if (!this.live) { this.message = '测试模式不能查询历年学情'; return true; }
    if (this.studyHistoryLevel !== 'student') { this.message = '先按 L 切到“学生学情”再选择学生'; return true; }
    if (this.studyHistoryStudentPicker) { this.studyHistoryStudentPicker = null; return true; }
    return this.operation(async () => {
      await this.ensureStudyHistoryBase();
      const form = this.studyHistoryForm();
      if (!form.classIds.length) { this.message = '请先在筛选里选择班级'; return true; }
      const students = await this.features.loadStudyHistoryStuOptions(form);
      if (!students.length) { this.message = '所选班级暂无学生'; return true; }
      const index = Math.max(0, students.findIndex(item => item.id === Number(this.studyHistoryStudentId)));
      this.studyHistoryStudentPicker = { students, index };
      this.message = `选择学生 · ${students.length} 人 · ↑↓ 移动 · Enter 查看 · Esc 取消`;
    });
  }

  handleStudyHistoryStudentPicker(str, key = {}) {
    const picker = this.studyHistoryStudentPicker;
    if (!picker) return true;
    if (key.name === 'escape') { this.studyHistoryStudentPicker = null; this.message = '已取消选择学生'; return true; }
    if (key.name === 'up' || str === 'k') { picker.index = Math.max(0, picker.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { picker.index = Math.min(picker.students.length - 1, picker.index + 1); return true; }
    if (key.name === 'return' || key.name === 'enter') {
      const student = picker.students[picker.index];
      this.studyHistoryStudentId = Number(student.id) || 0;
      this.studyHistoryStudentName = student.name || '';
      // 班级筛选保持不变：网页学生列表本来就来自当前筛选班级。
      this.studyHistoryStudentPicker = null;
      this.studyHistoryIndex = 0;
      this.message = `已选择学生「${student.name}」`;
      return this.loadStudyHistoryPage();
    }
    return true;
  }

  // 教材：学科 → 出版社 → 教材，学生/班级/年级三个级别共用。
  async openStudyHistoryBookPicker() {
    if (!this.live) { this.message = '测试模式不能切换教材'; return true; }
    if (this.studyHistoryBookPicker) { this.studyHistoryBookPicker = null; return true; }
    return this.operation(async () => {
      await this.ensureStudyHistoryBase();
      const form = this.studyHistoryForm();
      if (!form.schoolYear || !form.gradeId) { this.message = '请先在筛选里选择学年和年级'; return true; }
      if (this.studyHistoryLevel !== 'grade' && !form.classIds.length) { this.message = '请先在筛选里选择班级'; return true; }
      const books = await this.features.loadStudyHistoryBooks(form);
      if (!books.length) { this.message = '当前范围暂无教材'; return true; }
      const items = [];
      books.forEach(subject => subject.presses.forEach(press => press.books.forEach(book => {
        items.push({ id: book.id, name: `${subject.name} · ${press.name} · ${book.name}`, subjectId: subject.id, pressId: press.id });
      })));
      const index = Math.max(0, items.findIndex(item => item.id === Number(this.studyHistoryBookId)));
      this.studyHistoryBooks = items;
      this.studyHistoryBookPicker = { items, index };
      this.message = `选择教材 · ${items.length} 本 · ↑↓ 移动 · Enter 应用 · Esc 取消`;
    });
  }

  handleStudyHistoryBookPicker(str, key = {}) {
    const picker = this.studyHistoryBookPicker;
    if (!picker) return true;
    if (key.name === 'escape') { this.studyHistoryBookPicker = null; this.message = '已取消选择教材'; return true; }
    if (key.name === 'up' || str === 'k') { picker.index = Math.max(0, picker.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { picker.index = Math.min(picker.items.length - 1, picker.index + 1); return true; }
    if (key.name === 'return' || key.name === 'enter') {
      const book = picker.items[picker.index];
      this.studyHistoryBookPicker = null;
      if (book) {
        this.studyHistoryBookId = book.id;
        this.studyHistorySubjectId = book.subjectId;
        this.studyHistoryChapterId = 0;
        this.studyHistoryChapterName = '';
        this.message = `教材已切换为「${book.name}」`;
      }
      return this.loadStudyHistoryPage();
    }
    return true;
  }

  // 章节：学习目标图谱带 chapter_ids，知识图谱不带。
  async openStudyHistoryChapterPicker() {
    if (!this.live) { this.message = '测试模式不能切换章节'; return true; }
    if (this.studyHistoryChapterPicker) { this.studyHistoryChapterPicker = null; return true; }
    if (!this.studyHistoryBookId) { this.message = '请先按 B 选择教材'; return true; }
    return this.operation(async () => {
      const catalog = await this.features.loadBookCatalog(this.studyHistoryBookId);
      const items = [{ id: 0, name: '全部章节', depth: 0 }, ...this.flattenStudyCatalog(catalog)];
      const index = Math.max(0, items.findIndex(item => item.id === Number(this.studyHistoryChapterId)));
      this.studyHistoryChapterPicker = { items, index };
      this.message = `选择章节 · ${items.length} 项 · ↑↓ 移动 · Enter 应用 · Esc 取消`;
    });
  }

  handleStudyHistoryChapterPicker(str, key = {}) {
    const picker = this.studyHistoryChapterPicker;
    if (!picker) return true;
    if (key.name === 'escape') { this.studyHistoryChapterPicker = null; this.message = '已取消章节选择'; return true; }
    if (key.name === 'up' || str === 'k') { picker.index = Math.max(0, picker.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { picker.index = Math.min(picker.items.length - 1, picker.index + 1); return true; }
    if (key.name === 'return' || key.name === 'enter') {
      const item = picker.items[picker.index];
      this.studyHistoryChapterId = Number(item?.id) || 0;
      this.studyHistoryChapterName = Number(item?.id) ? item.name : '';
      this.studyHistoryChapterPicker = null;
      return this.loadStudyHistoryPage();
    }
    return true;
  }

  studyHistoryTreeNodes() {
    const rows = [];
    const walk = (nodes, depth) => (nodes || []).forEach(node => {
      rows.push({ node, depth });
      if (node.children?.length) walk(node.children, depth + 1);
    });
    walk(this.studyHistoryGraph?.tree, 1);
    return rows;
  }

  studyHistoryRows() {
    if (this.studyHistoryTab === 'overview') {
      if (this.studyHistoryLevel === 'grade') return this.studyHistoryTable?.classes || [];
      return this.studyHistoryTable?.students || [];
    }
    if (this.studyHistoryTab === 'wrong') return this.studyHistoryQuestions?.questions || [];
    return this.studyHistoryTreeNodes();
  }

  async loadStudyHistoryPage() {
    if (!this.live) { this.message = '测试模式不能查询历年学情'; return true; }
    return this.operation(async () => {
      const f = this.features;
      await this.ensureStudyHistoryBase();
      const form = this.studyHistoryForm();
      this.studyHistoryQuestion = null;
      this.studyHistoryIndex = 0;
      if (!form.schoolYear || !form.gradeId) { this.message = '历年学情缺少学年或年级，按 F 调整筛选'; return true; }
      // 网页只在 班级/学生 视图校验 class_ids 非空；年级视图允许某类班级为空。
      if (this.studyHistoryLevel !== 'grade' && !form.classIds.length) { this.message = '历年学情缺少班级，按 F 调整筛选'; return true; }
      if (this.studyHistoryLevel === 'student' && !form.studentId) { this.message = '学生学情需要先按 s 选择学生'; return true; }
      if (this.studyHistoryTab === 'overview') {
        this.studyHistoryInfo = await f.loadStudyHistoryOverview(form);
        if (this.studyHistoryLevel === 'grade') this.studyHistoryTable = await f.loadStudyHistoryClasses(form);
        else this.studyHistoryTable = await f.loadStudyHistoryStudents(form);
      } else if (this.studyHistoryTab === 'wrong') {
        this.studyHistoryQuestions = await f.loadStudyHistoryQuestions({ ...form, classId: this.studyHistoryClassId, curPage: 1 });
      } else {
        if (!form.bookId) {
          if (!this.studyHistoryBooks.length) {
            const books = await f.loadStudyHistoryBooks(form);
            const flat = [];
            books.forEach(subject => subject.presses.forEach(press => press.books.forEach(book => flat.push({ id: book.id, name: `${subject.name} · ${press.name} · ${book.name}`, subjectId: subject.id }))));
            this.studyHistoryBooks = flat;
          }
          this.studyHistoryBookId = this.studyHistoryBooks[0]?.id || 0;
          this.studyHistorySubjectId = this.studyHistoryBooks[0]?.subjectId || 0;
          form.bookId = this.studyHistoryBookId;
          form.subjectId = this.studyHistorySubjectId;
        }
        this.studyHistoryGraph = await f.loadStudyHistoryGraph(form);
        this.studyHistoryClassKnowledge = this.studyHistoryLevel === 'grade' ? await f.loadStudyHistoryClassKnowledge(form) : [];
      }
      this.message = `${this.studyHistoryLabel()} · ${this.studyHistoryTabs().find(([id]) => id === this.studyHistoryTab)?.[1]}已加载 · 1-${this.studyHistoryTabs().length} 切换页签`;
    });
  }

  handleStudyHistory(str, key = {}) {
    if (this.studyHistoryFilters) return this.handleStudyHistoryFilters(str, key);
    if (this.studyHistoryStudentPicker) return this.handleStudyHistoryStudentPicker(str, key);
    if (this.studyHistoryBookPicker) return this.handleStudyHistoryBookPicker(str, key);
    if (this.studyHistoryChapterPicker) return this.handleStudyHistoryChapterPicker(str, key);
    if (this.studyHistoryQuestion) {
      if (key.name === 'escape' || str === 'b' || key.name === 'return' || key.name === 'enter') { this.studyHistoryQuestion = null; this.message = '返回错题列表'; }
      return true;
    }
    if (str === 'H') { this.studyHistoryMode = false; this.message = '返回本期学情'; return this.loadStudyPage(); }
    if (str === 'F') return this.openStudyHistoryFilters();
    if (str === 's') return this.openStudyHistoryStudentPicker();
    if (str === 'B') return this.openStudyHistoryBookPicker();
    if (str === 'C') return this.openStudyHistoryChapterPicker();
    if (str === 'L') {
      const levels = ['grade', 'class', 'student'];
      this.studyHistoryLevel = levels[(levels.indexOf(this.studyHistoryLevel) + 1) % levels.length];
      if (this.studyHistoryLevel !== 'grade' && !this.studyHistoryClassId) this.studyHistoryClassId = this.studyHistoryClassesOfType()[0]?.id || 0;
      this.studyHistoryTab = this.studyHistoryTabs().some(([id]) => id === this.studyHistoryTab) ? this.studyHistoryTab : 'overview';
      this.studyHistoryIndex = 0;
      this.message = `切换到${this.studyHistoryLabel()}`;
      return this.loadStudyHistoryPage();
    }
    const tabs = this.studyHistoryTabs();
    if (str === 'v') {
      const ids = tabs.map(([id]) => id);
      this.studyHistoryTab = ids[(ids.indexOf(this.studyHistoryTab) + 1) % ids.length];
      this.studyHistoryIndex = 0;
      return this.loadStudyHistoryPage();
    }
    if (/^[1-4]$/.test(str || '') && Number(str) <= tabs.length) {
      this.studyHistoryTab = tabs[Number(str) - 1][0];
      this.studyHistoryIndex = 0;
      return this.loadStudyHistoryPage();
    }
    if (key.name === 'escape') {
      if (this.studyHistoryLevel === 'student') { this.studyHistoryLevel = 'class'; this.studyHistoryStudentId = 0; return this.loadStudyHistoryPage(); }
      if (this.studyHistoryLevel === 'class') { this.studyHistoryLevel = 'grade'; return this.loadStudyHistoryPage(); }
      this.studyHistoryMode = false;
      this.message = '返回本期学情';
      return this.loadStudyPage();
    }
    if (str === 'b') {
      if (this.studyHistoryLevel === 'student') { this.studyHistoryLevel = 'class'; this.studyHistoryStudentId = 0; return this.loadStudyHistoryPage(); }
      if (this.studyHistoryLevel === 'class') { this.studyHistoryLevel = 'grade'; return this.loadStudyHistoryPage(); }
      this.studyHistoryMode = false;
      this.message = '返回本期学情';
      return this.loadStudyPage();
    }
    if (str === 'r') return this.loadStudyHistoryPage();
    if (str === 'o') {
      this.studyHistorySortOrder = this.studyHistorySortOrder === 'desc' ? 'asc' : 'desc';
      this.message = `排序：综合得分 ${this.studyHistorySortOrder === 'desc' ? '降序' : '升序'}`;
      return this.loadStudyHistoryPage();
    }
    const rows = this.studyHistoryRows();
    if (key.name === 'up' || str === 'k') { this.studyHistoryIndex = Math.max(0, this.studyHistoryIndex - 1); return true; }
    if (key.name === 'down' || str === 'j') { this.studyHistoryIndex = Math.min(Math.max(0, rows.length - 1), this.studyHistoryIndex + 1); return true; }
    if (key.name === 'return' || key.name === 'enter') {
      const row = rows[this.studyHistoryIndex];
      if (!row) { this.message = '当前列表为空'; return true; }
      if (this.studyHistoryTab === 'wrong') {
        this.studyHistoryQuestion = row;
        this.message = '错题详情 · Enter/Esc/b 返回列表';
        return true;
      }
      if (this.studyHistoryTab === 'overview') {
        if (this.studyHistoryLevel === 'grade') {
          this.studyHistoryLevel = 'class';
          this.studyHistoryClassId = Number(row.class_id ?? row.cls_id) || this.studyHistoryClassId;
          this.studyHistoryTab = 'overview';
          this.message = `查看班级「${row.name || row.class_name || ''}」学情`;
          return this.loadStudyHistoryPage();
        }
        if (this.studyHistoryLevel === 'class') {
          this.studyHistoryLevel = 'student';
          this.studyHistoryStudentId = Number(row.stu_id ?? row.id) || 0;
          this.studyHistoryStudentName = row.name || row.stu_name || '';
          this.studyHistoryTab = 'overview';
          this.message = `查看学生「${row.name || row.stu_name || ''}」学情`;
          return this.loadStudyHistoryPage();
        }
      }
      return true;
    }
    return true;
  }

  // ===== 上传录播：网页 upload-recording 弹窗 + RecordedUploadTask =====
  // 终端无法弹出文件选择器，改为输入本地绝对路径；扩展名/空文件/20GB 上限在开始前校验。
  async ensureRecordedUpload() {
    if (this.recordedUpload) return this.recordedUpload;
    const task = new RecordedUploadTask({
      features: this.features,
      stateFile: this.recordedUploadStateFile || uploadStatePath(),
      // 复用当前会话客户端的 fetch：生产即全局 fetch，测试注入的模拟网络也直接生效。
      fetchImpl: this.recordedUploadFetch || this.store?.client?.fetch || null,
    });
    await task.load();
    task.subscribe((snapshot, event) => {
      this.recordedUploadStatus = snapshot;
      // 完成后网页关闭弹窗并刷新列表；终端同样收起面板并重取当前页。
      if (event === 'paused' && snapshot) {
        this.message = snapshot.needsFile
          ? `上传已暂停；按 r 重新选择原视频「${snapshot.fileName}」后继续`
          : `上传已暂停；按 r 从断点继续，按 c 取消任务`;
      }
      if (event === 'failed' && snapshot) this.message = `上传失败：${snapshot.error || '请稍后继续'}`;
      if (event === 'complete') {
        this.recordedUploadPanel = false;
        const doneMessage = `「${snapshot?.title || '录播'}」上传完成，等待转码`;
        this.message = doneMessage;
        // 列表加载会覆盖 message，完成提示在刷新后再写回。
        if (this.page === 'browse' && this.browsePage === 'recorded') this.loadBrowsePage().then(() => { this.message = doneMessage; this.onChange?.(); }).catch(() => {});
      }
      this.onChange?.();
    });
    this.recordedUpload = task;
    this.recordedUploadStatus = task.snapshot();
    return task;
  }

  async openRecordedUpload() {
    if (this.recordedUploadForm) { this.recordedUploadForm = null; return true; }
    if (this.recordedUploadPanel) { this.recordedUploadPanel = false; return true; }
    return this.operation(async () => {
      const task = await this.ensureRecordedUpload();
      const pending = task.snapshot();
      if (pending && pending.active) {
        this.recordedUploadPanel = true;
        this.message = `已有上传任务「${pending.title}」· ${pending.phaseLabel} · p 暂停 · r 继续 · c 取消`;
        return;
      }
      await this.features.loadRecordedOptions();
      this.recordedUploadForm = {
        title: '', gradeId: 0, subjectId: 0, courseType: 1, teachingConcept: '',
        filePath: '', field: 'filePath', gradeIndex: 0, subjectIndex: 0, courseIndex: 0, error: '',
      };
      this.message = '上传录播 · 输入视频绝对路径 · Tab 切换字段 · 选区用 ↑↓/←→ · Enter 到确认';
    });
  }

  recordedUploadGrades() { return this.features?.recordedGrades || []; }
  recordedUploadSubjects() {
    const form = this.recordedUploadForm;
    const subjects = this.features?.recordedSubjects || [];
    const grade = this.recordedUploadGrades().find(item => Number(item.id) === Number(form?.gradeId));
    if (!grade || !grade.stageId) return subjects;
    const matched = subjects.filter(item => !item.stageId || Number(item.stageId) === Number(grade.stageId));
    return matched.length ? matched : subjects;
  }

  recordedUploadFieldList() { return ['filePath', 'title', 'grade', 'subject', 'course', 'tags', 'save']; }

  // 文件路径输入完成后：填表时自动补标题；续传时校验同名同大小同修改时间。
  async applyRecordedUploadFile(filePath) {
    const target = String(filePath || '').trim();
    if (!target) { this.message = '文件路径为空'; return true; }
    const form = this.recordedUploadForm;
    if (form) {
      const { inspectVideoFile } = require('./recorded-upload');
      const info = await inspectVideoFile(target).catch(error => { this.message = error.message; return null; });
      if (!info) return true;
      form.filePath = info.path;
      if (!form.title.trim()) form.title = info.name.replace(/\.[^.]+$/, '').slice(0, 100);
      form.field = 'title';
      form.error = '';
      this.message = `已选择「${info.name}」（${(info.size / 1024 / 1024).toFixed(1)} MB）· Tab 继续填写`;
      return true;
    }
    if (this.recordedUploadPanel && this.recordedUpload) {
      this.recordedUpload.resume(target).then(() => { this.message = '已从断点继续上传'; })
        .catch(error => { this.message = error.message; this.onChange?.(); });
      this.message = '正在校验原文件并续传…';
      return true;
    }
    this.message = '当前没有待续传的上传任务';
    return true;
  }

  handleRecordedUploadForm(str, key = {}) {
    const form = this.recordedUploadForm;
    if (!form) return true;
    if (key.name === 'escape') { this.recordedUploadForm = null; this.message = '已退出上传表单'; return true; }
    const fields = this.recordedUploadFieldList();
    const at = fields.indexOf(form.field);
    if (key.name === 'tab') { form.field = fields[(at + 1) % fields.length]; return true; }
    if (key.name === 'up' || key.name === 'down' || key.name === 'left' || key.name === 'right' || ['j', 'k'].includes(str)) {
      const backward = key.name === 'up' || key.name === 'left' || str === 'k';
      if (form.field === 'grade') {
        const options = this.recordedUploadGrades();
        if (!options.length) { form.error = '年级列表为空，请先刷新录播页'; return true; }
        // 尚未选择时（gradeId=0），第一次按方向键直接选中首项或末项。
        const current = options.findIndex(item => Number(item.id) === Number(form.gradeId));
        const base = current < 0 ? (backward ? 0 : -1) : current;
        form.gradeIndex = (base + (backward ? -1 : 1) + options.length) % options.length;
        form.gradeId = Number(options[form.gradeIndex].id) || 0;
        form.subjectIndex = 0;
        form.subjectId = Number(this.recordedUploadSubjects()[0]?.id) || 0;
      } else if (form.field === 'subject') {
        const options = this.recordedUploadSubjects();
        if (!options.length) { form.error = '学科列表为空，请先刷新录播页'; return true; }
        const current = options.findIndex(item => Number(item.id) === Number(form.subjectId));
        const base = current < 0 ? (backward ? 0 : -1) : current;
        form.subjectIndex = (base + (backward ? -1 : 1) + options.length) % options.length;
        form.subjectId = Number(options[form.subjectIndex].id) || 0;
      } else if (form.field === 'course') {
        form.courseIndex = (form.courseIndex + (backward ? 3 : 1)) % 4;
        form.courseType = form.courseIndex + 1;
      }
      return true;
    }
    if (form.field === 'filePath') {
      if (key.name === 'return' || key.name === 'enter' || str === ' ') {
        this.recordedUploadFileInput = form.filePath;
        this.message = '输入录播视频绝对路径 · Enter 确认 · Esc 取消';
        return true;
      }
      return true;
    }
    if (form.field === 'title' || form.field === 'tags') {
      if (key.name === 'backspace') {
        if (form.field === 'title') form.title = form.title.slice(0, -1);
        else form.teachingConcept = form.teachingConcept.slice(0, -1);
        return true;
      }
      if (key.name === 'return' || key.name === 'enter') { form.field = fields[(at + 1) % fields.length]; return true; }
      if (str && str.length === 1 && !/[\x00-\x1f\x7f]/.test(str)) {
        if (form.field === 'title' && form.title.length < 100) form.title += str;
        if (form.field === 'tags' && form.teachingConcept.length < 255) form.teachingConcept += str;
        return true;
      }
      return true;
    }
    if (form.field === 'save' && (key.name === 'return' || key.name === 'enter' || str === 's')) {
      return this.submitRecordedUpload();
    }
    return true;
  }

  async submitRecordedUpload() {
    const form = this.recordedUploadForm;
    if (!form) return true;
    if (!form.filePath.trim()) { form.error = '请先输入录播视频文件路径'; form.field = 'filePath'; return true; }
    if (!form.title.trim()) { form.error = '请输入课堂名称'; form.field = 'title'; return true; }
    if (!form.gradeId) { form.error = '请选择年级'; form.field = 'grade'; return true; }
    if (!form.subjectId) { form.error = '请选择学科'; form.field = 'subject'; return true; }
    if (!form.courseType) { form.error = '请选择课堂类型'; form.field = 'course'; return true; }
    const grade = this.recordedUploadGrades().find(item => Number(item.id) === Number(form.gradeId));
    const subject = this.recordedUploadSubjects().find(item => Number(item.id) === Number(form.subjectId));
    const courseName = { 1: '常态课', 2: '公开课', 3: '示范课', 4: '教研课' }[Number(form.courseType)] || '';
    this.confirmAction = {
      type: 'recorded-upload-start',
      form: {
        filePath: form.filePath.trim(), title: form.title.trim(),
        gradeId: form.gradeId, gradeName: grade?.name || '', subjectId: form.subjectId, subjectName: subject?.name || '',
        courseType: form.courseType, courseTypeName: courseName, teachingConcept: form.teachingConcept.trim(),
      },
    };
    this.message = `确认上传「${form.title.trim()}」？将创建录播任务并直传 ${form.filePath.trim()}，按 y 开始 / n 取消`;
    return true;
  }

  handleRecordedUploadPanel(str, key = {}) {
    const task = this.recordedUpload;
    const status = this.recordedUploadStatus;
    if (key.name === 'escape' || str === 'b') { this.recordedUploadPanel = false; this.message = '上传任务在后台继续；u 再次打开'; return true; }
    if (!task || !status) return true;
    if (str === 'p') {
      if (!status.canPause) { this.message = `当前状态不可暂停：${status.phaseLabel}`; return true; }
      task.pause().catch(error => { this.message = error.message; });
      this.message = '正在暂停上传…';
      return true;
    }
    if (str === 'r') {
      if (!status.canResume) { this.message = `当前状态不可继续：${status.phaseLabel}`; return true; }
      if (status.needsFile && !task.file) {
        this.recordedUploadFileInput = task.task?.filePath || '';
        this.message = `请重新选择原视频「${status.fileName}」的路径 · Enter 校验并续传 · Esc 取消`;
        return true;
      }
      task.resume().catch(error => { this.message = error.message; });
      this.message = '正在从断点继续上传…';
      return true;
    }
    if (str === 'c') {
      if (!status.canCancel) { this.message = `当前状态不可取消：${status.phaseLabel}`; return true; }
      this.confirmAction = { type: 'recorded-upload-cancel' };
      this.message = '确认取消本次上传？将同步取消状态并删除服务端录播文件，按 y 确认 / n 取消';
      return true;
    }
    return true;
  }

  async changeListPage(kind, delta) {
    const meta = kind === 'tasks' ? this.features?.taskMeta : this.features?.examMeta;
    const pageKey = kind === 'tasks' ? 'taskPage' : 'examPage';
    const perPage = kind === 'tasks' ? this.taskPerPage : this.examPerPage;
    const current = this[pageKey];
    const pages = Math.max(1, kind === 'tasks' ? Math.ceil((meta?.count || 0) / perPage) : (meta?.numPages || 1));
    const next = Math.max(1, Math.min(pages, current + delta));
    if (next === current) { this.message = delta < 0 ? '已是第一页' : '已是最后一页'; return true; }
    this[pageKey] = next;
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
    if (this.browsePage === 'recorded') return f?.recordedCourses || [];
    if (this.browsePage === 'smart-push') return this.smartPushTab === 'records' ? (f?.pushHistory || []) : [];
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
      if (this.classroomView === 'content') return this.classroomContentRows;
      if (this.classroomView === 'live') return this.features.classroomLive?.ranking || [];
      if (this.classroomView === 'analysis') return this.lessonAnalysisDetail?.participation_list || this.features.classroomLive?.analysis?.participation_list || [];
      return this.features.onlineStudents;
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

  stopClassroomPolling() {
    if (this.classroomTimer) clearInterval(this.classroomTimer);
    this.classroomTimer = null;
    this.stopClassroomToolPolling();
  }

  stopClassroomToolPolling() {
    const active = this.features?.classroomLive?.active;
    if (active?.timer) clearInterval(active.timer);
    if (active?.timeoutTimer) clearTimeout(active.timeoutTimer);
    if (active) { active.timer = null; active.timeoutTimer = null; active.pollStopped = true; }
  }

  startClassroomPolling() {
    this.stopClassroomPolling();
    const lessonId = this.features?.classroomInfo?.lesson_id;
    if (!lessonId || this.features.classroomClosed) return;
    this.classroomTimer = setInterval(() => {
      if (this.page !== 'features' || this.featurePage !== 'classroom' || this.classroomPollBusy || this.features.classroomClosed) return;
      this.classroomPollBusy = true;
      this.features.loadOnlineStudents(lessonId).then(rows => {
        if (Array.isArray(rows)) this.onChange();
      }).catch(error => {
        if (Number(error.code) === 50) {
          this.features.classroomClosed = true;
          this.stopClassroomPolling();
          this.message = '课堂已结束，轮询已停止';
        } else this.message = `名册轮询失败：${error.message}`;
        this.onChange();
      }).finally(() => { this.classroomPollBusy = false; });
    }, 10000);
    this.classroomTimer.unref?.();
  }

  async startClassroomTool(kind, objectId, endType) {
    if (this.features.classroomLive.active && !['ranking'].includes(this.features.classroomLive.active.kind)) throw new Error('请先结束当前互动工具');
    const active = { kind, objectId, endType, startedAt: Date.now(), results: null, studentId: 0, pollBusy: false, ended: false, pollStopped: false };
    if (kind === 'race') active.timeoutTimer = setTimeout(() => {
      if (this.features.classroomLive.active !== active || active.ended) return;
      this.stopClassroomToolPolling();
      this.message = '抢答等待达到 120 秒上限，请按 e 结束';
      this.onChange();
    }, 120000);
    active.timeoutTimer?.unref?.();
    this.features.classroomLive.active = active;
    this.classroomView = 'live';
    await this.classroomLiveTick();
    if (this.features.classroomLive.active !== active || active.ended) return;
    const delay = kind === 'race' ? 1000 : kind === 'quick' ? 2000 : 3000;
    if (!active.pollStopped) {
      active.timer = setInterval(() => this.classroomLiveTick(), delay);
      active.timer.unref?.();
    }
  }

  async classroomLiveTick() {
    const active = this.features?.classroomLive?.active;
    if (!active || active.ended || active.pollBusy || active.pollStopped) return;
    active.pollBusy = true;
    if (Date.now() - active.startedAt > 120000) {
      this.stopClassroomToolPolling();
      this.message = '互动工具达到 120 秒上限，请按 e 结束';
      this.onChange(); return;
    }
    try {
      let data;
      if (active.kind === 'race') {
        data = await this.features.pollRace(active.objectId);
        if (Number(data.stu_id) > 0) { active.studentId = Number(data.stu_id); active.studentName = data.stu_name || ''; this.stopClassroomToolPolling(); }
      } else if (active.kind === 'quick') data = await this.features.pollQuickResponse(this.features.classroomInfo.lesson_id, active.objectId);
      else if (active.kind === 'photo') data = await this.features.pollPhotoAnswer(this.features.classroomInfo.lesson_id, active.objectId);
      active.results = data;
      this.features.classroomLive.results = data;
      if (active.kind === 'quick' && Number(data?.status) === 1) this.stopClassroomToolPolling();
      if (active.kind === 'photo' && Number(data?.status) === 1) this.stopClassroomToolPolling();
      this.message = active.kind === 'race' ? (active.studentId ? `抢答成功：${active.studentName} · 1/2 评分 · e 结束` : '等待学生抢答…') : `${active.kind === 'quick' ? '快速作答' : '拍照作答'}结果已更新`;
    } catch (error) {
      if (Number(error.code) === 50) { this.features.classroomClosed = true; this.stopClassroomPolling(); this.features.classroomLive.active = null; }
      else this.message = `互动轮询失败：${error.message}`;
    } finally {
      active.pollBusy = false;
    }
    this.onChange();
  }

  async startRollCall() {
    const lesson = this.features.classroomInfo;
    if (!lesson?.lesson_id || this.features.classroomClosed) throw new Error('当前课堂已结束');
    await this.features.loadOnlineStudents(lesson.lesson_id);
    const candidates = this.features.onlineStudents.filter(s => Number(s.online_status) === 1 && !this.features.classroomLive.called?.has(Number(s.stu_id)));
    const list = candidates.length ? candidates : this.features.onlineStudents.filter(s => Number(s.online_status) === 1);
    const student = list[Math.floor(Math.random() * list.length)];
    if (!student) throw new Error('当前没有在线学生可供点名');
    const created = await this.features.createRollCall(lesson.lesson_id, student.stu_id);
    const objectId = Number(created?.object_id);
    if (!objectId) throw new Error('点名接口未返回 object_id');
    if (!this.features.classroomLive.called) this.features.classroomLive.called = new Set();
    this.features.classroomLive.called.add(Number(student.stu_id));
    this.features.classroomLive.active = { kind: 'roll', objectId, studentId: Number(student.stu_id), studentName: student.stu_name, endType: 8, startedAt: Date.now() };
    this.classroomView = 'live';
    this.message = `点名：${student.stu_name} · 输入 1/2 评分，e 结束`;
    await this.loadOnlineStudents();
    this.classroomView = 'live';
  }

  async startRace() {
    const created = await this.features.createRace(this.features.classroomInfo?.lesson_id);
    if (!created?.object_id) throw new Error('抢答接口未返回 object_id');
    await this.startClassroomTool('race', Number(created.object_id), 7);
  }

  async startQuickResponse() {
    const created = await this.features.createQuickResponse(this.features.classroomInfo?.lesson_id, 1);
    if (!created?.object_id) throw new Error('快速作答接口未返回 object_id');
    await this.startClassroomTool('quick', Number(created.object_id), 6);
  }

  async loadOnlineStudents() {
    const info = this.features?.classroomInfo;
    if (!info?.lesson_id) { this.message = '请先从上课班级列表选择班级并读取课堂信息'; return true; }
    if (this.features.classroomClosed) { this.message = '课堂已结束，已停止在线名册请求'; return true; }
    return this.operation(async () => {
      const rows = await this.features.loadOnlineStudents(info.lesson_id);
      const online = rows.filter(item => Number(item.online_status) === 1).length;
      if (this.classroomView !== 'live' && this.classroomView !== 'analysis' && this.classroomView !== 'content') this.classroomView = 'students';
      this.message = `在线学生列表已更新：共 ${rows.length} 人，在线 ${online} 人`;
    });
  }

  // 站内通知列表：先取未读角标，再按当前 msg_type 拉取 /msg/all/。
  async loadNoticePage() {
    if (!this.features) return true;
    const f = this.features;
    return this.operation(async () => {
      await f.loadMsgUnread();
      const tabs = this.noticeTabs();
      if (!tabs.some(tab => tab.id === this.noticeType) && tabs.length) this.noticeType = tabs[0].id;
      const rows = await f.loadMsgList({ msgType: this.noticeType, curPage: this.noticePage, perPage: this.noticePerPage });
      const meta = f.msgMeta || {};
      this.noticeIndex = Math.min(this.noticeIndex, Math.max(0, rows.length - 1));
      this.message = `${this.noticeTabTitle(this.noticeType)} ${meta.count ?? rows.length} 条 · 未读 ${f.msgUnreadTotal} 条 · 第 ${meta.curPage || this.noticePage}/${meta.numPages || 1} 页`;
    });
  }

  // 分组切换：网页 el-tabs 只改 activeTab 后重取列表，这里同步保留第 1 页。
  async switchNoticeType(id) {
    if (Number(id) === this.noticeType) return true;
    this.noticeType = Number(id);
    this.noticePage = 1;
    this.noticeIndex = 0;
    return this.loadNoticePage();
  }

  async changeNoticePage(delta) {
    const meta = this.features?.msgMeta;
    const pages = Math.max(1, meta?.numPages || 1);
    const next = Math.max(1, Math.min(pages, this.noticePage + delta));
    if (next === this.noticePage) { this.message = delta < 0 ? '已是第一页' : '已是最后一页'; return true; }
    this.noticePage = next;
    this.noticeIndex = 0;
    return this.loadNoticePage();
  }

  // 通知详情：HAR 里两条模板字段不同，1 报错资源有 subject/err_type/content/sponsor_user，2 吉仔批改有 q_num/correct_info。
  // 读取时只展示接口已有字段；标记已读属于写操作，交给确认对话框。
  openNoticeDetail(row = this.noticeRows[this.noticeIndex]) {
    if (!row) { this.message = '请先选择通知'; return true; }
    this.noticeDetail = { row, msgType: this.noticeType };
    this.message = 'Enter/r 标记已读 · Esc 返回通知列表';
    return true;
  }

  async handleNotice(str, key = {}) {
    if (key.name === 'escape' && !this.noticeDetail) { this.page = 'score'; this.message = '返回学生评分'; return true; }
    if (str === 'b' && !this.noticeDetail) { this.page = 'score'; this.message = '返回学生评分'; return true; }
    if (str === 't') { this.theme = this.theme === 'dark' ? 'light' : 'dark'; return true; }
    if (this.noticeDetail) {
      if (key.name === 'escape' || str === 'b') { this.noticeDetail = null; this.message = '返回通知列表'; return true; }
      if (str === 'r' || key.name === 'return' || key.name === 'enter') {
        const { row, msgType } = this.noticeDetail;
        this.confirmAction = { type: 'notice-read-one', id: Number(row.id) || 0, msgType };
        this.message = `确认将「${this.noticeTitle(row, msgType)}」标记为已读？按 y 确认 / n 取消`;
        return true;
      }
      return true;
    }
    if (key.name === 'r') return this.loadNoticePage();
    if (key.name === 'up' || str === 'k') this.noticeIndex = Math.max(0, this.noticeIndex - 1);
    else if (key.name === 'down' || str === 'j') this.noticeIndex = Math.min(Math.max(0, this.noticeRows.length - 1), this.noticeIndex + 1);
    else if (key.name === 'return' || key.name === 'enter' || str === 'v') return this.openNoticeDetail();
    else if (str === '1' || str === '2') { const tab = this.noticeTabs()[Number(str) - 1]; if (tab) return this.switchNoticeType(tab.id); }
    else if (key.name === 'tab') {
      const tabs = this.noticeTabs();
      if (tabs.length) {
        const at = tabs.findIndex(tab => tab.id === this.noticeType);
        return this.switchNoticeType(tabs[(at + 1) % tabs.length].id);
      }
    }
    else if (key.name === 'left' || str === '[') return this.changeNoticePage(-1);
    else if (key.name === 'right' || str === ']') return this.changeNoticePage(1);
    else if (str === 'a') {
      const unread = this.noticeTabs().find(tab => tab.id === this.noticeType)?.unread || 0;
      if (!unread) { this.message = '当前分组没有未读通知'; return true; }
      this.confirmAction = { type: 'notice-read-all', msgType: this.noticeType, unread };
      this.message = `确认将「${this.noticeTabTitle(this.noticeType)}」全部 ${unread} 条未读标为已读？按 y 确认 / n 取消`;
      return true;
    }
    return true;
  }

  noticeTitle(row, msgType = this.noticeType) {
    if (Number(msgType) === 1) return String(row.subject || '').replace(/<[^>]*>/g, '') || `通知 ${row.id}`;
    return row.name || `通知 ${row.id}`;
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
      else if (this.browsePage === 'tasks') {
        // 与讲义一致：先取当前教材，再按章节 + 状态查作业；catalog_id=0 必须带 book_id。
        const rows = await f.loadTasks({
          catalogId: this.taskCatalogId ?? undefined,
          publishStatus: this.taskStatus,
          curPage: this.taskPage,
          perPage: this.taskPerPage,
        });
        if (this.taskCatalogId === null) {
          this.taskCatalogId = f.taskMeta?.catalogId ?? 0;
          this.taskCatalogName = f.currentCatalog?.catalog_name || '全部章节';
        }
        this.message = `作业 ${rows.length} 项 · ${this.taskCatalogName || '全部章节'} · 状态 ${({ 3: '全部', 2: '已截止', '0,1': '未截止' })[this.taskStatus] || '全部'} · n 新建 · e 编辑`;
      }
      else if (this.browsePage === 'exams') {
        const rows = await f.loadExams({ curPage: this.examPage, perPage: this.examPerPage, from: this.examView, sendStatus: this.examSendStatus });
        this.message = `考试 ${rows.length} 项 · ${['', '我的班级', '我的试卷', '我的任务'][this.examView] || '我的班级'} · 发布状态 ${({ 2: '全部', 1: '已发布', 0: '未发布' })[this.examSendStatus] || '全部'} · n 新建 · e 编辑`;
      }
      else if (this.browsePage === 'lesson-analysis') {
        const teaId = await f.loadTeacherId();
        if (!f.lessonAnalysisClasses.length) await f.loadLessonAnalysisClasses();
        if (!f.lessonAnalysisTeachers.length) await f.loadLessonAnalysisTeachers(teaId);
        if (!this.lessonAnalysisTeacherId) this.lessonAnalysisTeacherId = teaId;
        const { startDate, endDate } = this.lessonAnalysisDates();
        const rows = await f.loadLessonAnalyses({
          gradeId: this.lessonAnalysisGradeId, clsId: this.lessonAnalysisClassId,
          subjectId: this.lessonAnalysisSubjectId, teaId: this.lessonAnalysisTeacherId || teaId,
          lessonType: this.lessonAnalysisType, startDate, endDate,
          curPage: this.lessonAnalysisPage, perPage: this.lessonAnalysisPerPage,
        });
        const meta = f.lessonAnalysisMeta || {};
        this.message = `课堂分析 ${meta.count ?? rows.length} 条 · 第 ${meta.curPage || this.lessonAnalysisPage}/${meta.numPages || 1} 页 · Enter 报告 · s 评分 · t 工具使用`;
      } else if (this.browsePage === 'moral') {
        const teaId = await f.loadTeacherId();
        await f.loadMoralEvaluations({ type: this.moralType, teaId, beginTime: this.moralBeginTime, endTime: this.moralEndTime, curPage: this.moralPage, perPage: this.moralPerPage });
        const meta = f.moralMeta || {};
        const typeLabel = { 0: '全部', 1: '日考评', 2: '周汇总', 3: '月汇总' }[this.moralType] || '全部';
        this.message = `德育考评 ${meta.count ?? f.moralEvaluations.length} 条 · ${typeLabel} · 第 ${meta.curPage || this.moralPage}/${meta.numPages || 1} 页`;
      } else if (this.browsePage === 'moral-templates') { await f.loadMoralTemplates(); this.message = `德育模板 ${f.moralTemplates.length} 项`; }
      else if (this.browsePage === 'moral-praise') { await f.loadMoralPraiseWarn(); this.message = `表扬警示 ${f.moralPraiseWarn.length} 条`; }
      else if (this.browsePage === 'moral-settings') { await f.loadMoralSettings(); this.message = '德育设置已读取'; }
      else if (this.browsePage === 'recorded') {
        await f.loadRecordedCourses({
          scope: this.recordedScope, page: this.recordedPage, pageSize: this.recordedPerPage,
          gradeId: this.recordedGradeId, subjectId: this.recordedSubjectId,
          courseType: this.recordedCourseType, teachingTag: this.recordedTeachingTag,
          isReviewed: this.recordedIsReviewed, transcodeStatus: this.recordedTranscodeStatus,
          keyword: this.recordedKeyword,
        });
        const meta = f.recordedMeta || {};
        this.message = `课堂录播 ${meta.total ?? f.recordedCourses.length} 节 · ${this.recordedScope === 'mine' ? '我的录播' : '公开课堂'} · 第 ${meta.page || 1}/${meta.numPages || 1} 页`;
        this.armRecordedRefresh();
      }
    });
  }

  async handleBrowse(str, key = {}) {
    if (this.busy) return true;
    // 学情分析有自己的筛选、章节、学生与多层下钻覆盖层，整页交给 handleStudy。
    if (this.browsePage === 'study') return this.handleStudy(str, key);
    // 智能推送两个页签各有勾选、教材、结果、作答与批改覆盖层。
    if (this.browsePage === 'smart-push') return this.handleSmartPush(str, key);
    if (this.rosterTool) return this.handleRosterTool(str, key);
    // 录播关键词、教学标签与上传文件路径共用单行输入层。
    if (this.recordedKeywordInput !== null || this.recordedTagInput !== null || this.recordedUploadFileInput !== null) {
      const isTag = this.recordedTagInput !== null;
      const isFile = this.recordedUploadFileInput !== null;
      const field = isTag ? 'recordedTagInput' : isFile ? 'recordedUploadFileInput' : 'recordedKeywordInput';
      const target = isTag ? 'recordedTeachingTag' : 'recordedKeyword';
      if (this.browsePage !== 'recorded') { this.recordedKeywordInput = null; this.recordedTagInput = null; this.recordedUploadFileInput = null; return true; }
      if (key.name === 'escape') { this[field] = null; this.message = '已取消输入'; }
      else if (key.name === 'return' || key.name === 'enter') {
        const value = this[field];
        this[field] = null;
        if (isFile) return this.applyRecordedUploadFile(value);
        this[target] = value.trim();
        this.recordedPage = 1;
        return this.loadBrowsePage();
      } else if (key.name === 'backspace') this[field] = this[field].slice(0, -1);
      else if (str && str.length === 1 && !/[\x00-\x1f\x7f]/.test(str) && this[field].length < (isTag ? 255 : isFile ? 4096 : 100)) this[field] += str;
      return true;
    }
    if (this.recordedFilterPicker) return this.handleRecordedFilters(str, key);
    if (this.recordedDetail) return this.handleRecordedDetail(str, key);
    if (this.lessonAnalysisScoreDetailView) return this.handleLessonAnalysisScoreDetail(str, key);
    if (this.lessonAnalysisScorePicker) return this.handleLessonAnalysisScores(str, key);
    if (this.lessonAnalysisToolView) return this.handleLessonAnalysisToolUse(str, key);
    if (this.lessonAnalysisReport) return this.handleLessonAnalysisReport(str, key);
    if (this.lessonAnalysisFilters) return this.handleLessonAnalysisFilters(str, key);
    if (this.recordedUploadForm) return this.handleRecordedUploadForm(str, key);
    if (this.recordedUploadPanel) return this.handleRecordedUploadPanel(str, key);
    if (this.moralEvaluateExport) {
      const view = this.moralEvaluateExport;
      if (key.name === 'escape' || str === 'b' || str === 'x') { this.moralEvaluateExport = null; this.message = '返回考评详情'; return true; }
      if (key.name === 'up' || str === 'k') view.index = Math.max(0, view.index - 1);
      if (key.name === 'down' || str === 'j') view.index = Math.min(Math.max(0, view.info.classes.length - 1), view.index + 1);
      return true;
    }
    if (this.moralEvaluateClassDetail) {
      if (key.name === 'escape' || str === 'b') { this.moralEvaluateClassDetail = null; this.message = '返回考评详情'; return true; }
      return true;
    }
    if (this.moralEvaluateDetail) return this.handleMoralEvaluateDetail(str, key);
    if (this.moralEdit) return this.handleMoralEdit(str, key);
    if (this.moralTemplateEdit) return this.handleMoralTemplateEdit(str, key);
    if (this.moralSettingsEdit) return this.handleMoralSettingsEdit(str, key);
    if (this.moralEvaluateEdit) return this.handleMoralEvaluateEdit(str, key);
    const rows = this.browseRows;
    // ===== 讲义编辑流 =====
    if (this.handoutResultView) return this.handleHandoutResult(str, key);
    if (this.handoutSharePicker) return this.handleHandoutShare(str, key);
    if (this.handoutCatalogDialog) return this.handleHandoutCatalog(str, key);
    if (this.handoutSendPicker) return this.handleHandoutSendPicker(str, key);
    if (this.handoutEdit) return this.handleHandoutEdit(str, key);
    if (this.handoutChapterPicker) return this.handleHandoutChapterPicker(str, key);
    // ===== 作业 / 考试覆盖层 =====
    if (this.taskEdit) return this.handleTaskEdit(str, key);
    if (this.examEdit) return this.handleExamEdit(str, key);
    if (this.correctionView) return this.handleCorrectionView(str, key);
    if (this.publishPicker) return this.handlePublishPicker(str, key);
    if (this.objectResultView) return this.handleObjectResult(str, key);
    if (this.moveChapterPicker) return this.handleMovePicker(str, key);
    if (this.taskChapterPicker) return this.handleTaskChapterPicker(str, key);
    if (this.taskDetail) return this.handleTaskDetail(str, key);
    if (this.examDetail) return this.handleExamDetail(str, key);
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
    // 作业/考试页 k 是“批改”，方向键之外只保留 j 向下，避免抢走卡片快捷键。
    const cardPage = this.browsePage === 'tasks' || this.browsePage === 'exams';
    if (key.name === 'up' || (str === 'k' && !cardPage)) this.browseIndex = Math.max(0, this.browseIndex - 1);
    else if (key.name === 'down' || str === 'j') this.browseIndex = Math.min(Math.max(0, rows.length - 1), this.browseIndex + 1);
    else if (['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].includes(str)) {
      if (str === '0') {
        if (!this.live) { this.message = '学情分析仅能连接真实 API'; return true; }
        this.browsePage = 'study';
        return this.loadStudyPage();
      }
      this.browsePage = ['', 'handouts', 'tasks', 'exams', 'lesson-analysis', 'moral', 'moral-templates', 'moral-praise', 'moral-settings', 'recorded'][Number(str)];
      return this.loadBrowsePage();
    }
    else if (str === 'r') return this.loadBrowsePage();
    // 智能推送占用 P（数字页签 1-0 留给讲义/作业/考试等既有页面）。
    else if (str === 'P') {
      if (!this.live) { this.message = '智能推送仅能连接真实 API'; return true; }
      this.browsePage = 'smart-push';
      this.smartPushIndex = 0;
      this.smartPushTab = 'create';
      return this.loadSmartPushPage();
    }
    // 卡片列表翻页：[ / ] 或 ←/→ 按服务端分页移动；翻页后回到该页第一条。
    else if (this.browsePage === 'handouts' && (key.name === 'left' || str === '[')) return this.changeHandoutPage(-1);
    else if (this.browsePage === 'handouts' && (key.name === 'right' || str === ']')) return this.changeHandoutPage(1);
    else if (this.browsePage === 'tasks' && (key.name === 'left' || str === '[')) return this.changeListPage('tasks', -1);
    else if (this.browsePage === 'tasks' && (key.name === 'right' || str === ']')) return this.changeListPage('tasks', 1);
    else if (this.browsePage === 'exams' && (key.name === 'left' || str === '[')) return this.changeListPage('exams', -1);
    else if (this.browsePage === 'exams' && (key.name === 'right' || str === ']')) return this.changeListPage('exams', 1);
    else if (this.browsePage === 'recorded') {
      const row = rows[this.browseIndex];
      // 网页 ClassroomRecording：public/mine 两档 scope，进入即取列表。
      if (str === 'v') { this.recordedScope = this.recordedScope === 'public' ? 'mine' : 'public'; this.recordedPage = 1; this.browseIndex = 0; return this.loadBrowsePage(); }
      if (str === '/') { this.recordedKeywordInput = this.recordedKeyword; this.message = '输入课堂名称或教师关键词 · Enter 搜索 · Esc 取消'; return true; }
      if (str === 'T') { this.recordedTagInput = this.recordedTeachingTag; this.message = '输入教学标签关键词 · Enter 搜索 · Esc 取消'; return true; }
      if (str === 'R') return this.resetRecordedFilters();
      if (str === 'F') return this.openRecordedFilters();
      if (str === 'u') return this.openRecordedUpload();
      if (key.name === 'return' || key.name === 'enter') { if (!row) { this.message = '请先选择录播'; return true; } this.recordedDetail = { row, index: this.browseIndex }; this.message = '录播详情 · Enter/p 播放并计数 · d 删除（需确认） · Esc 返回'; return true; }
      if (str === 'p') { if (!row) { this.message = '请先选择录播'; return true; } return this.playRecorded(row); }
      if (str === 'd') {
        if (!row) { this.message = '请先选择录播'; return true; }
        if (!this.canDeleteRecorded(row)) { this.message = '该录播已评课或转码状态不允许删除，网页只允许删除未就绪或未评课的录播'; return true; }
        this.confirmAction = { type: 'recorded-delete', videoId: Number(row.id), title: row.title || row.video_name || '' };
        this.message = `确认删除录播「${row.title || row.video_name || row.id}」？删除后无法恢复，按 y 确认 / n 取消`;
        return true;
      }
      if (key.name === 'left' || str === '[') return this.changeRecordedPage(-1);
      if (key.name === 'right' || str === ']') return this.changeRecordedPage(1);
    }
    else if (this.browsePage === 'tasks' && str === 'c') return this.openTaskChapterPicker();
    else if (this.browsePage === 'tasks' && str === 'v') {
      // 网页作业状态：3 全部 / 2 已截止 / 0,1 未截止。
      this.taskStatus = ({ 3: '2', 2: '0,1', '0,1': '3' })[this.taskStatus] ?? '3';
      this.taskPage = 1;
      return this.loadBrowsePage();
    }
    else if (this.browsePage === 'exams' && str === 'v') {
      // 网页考试发布状态：2 全部 / 1 已发布 / 0 未发布。
      this.examSendStatus = ({ 2: 1, 1: 0, 0: 2 })[this.examSendStatus] ?? 2;
      this.examPage = 1;
      return this.loadBrowsePage();
    }
    else if (this.browsePage === 'exams' && str === 'f') {
      // 网页 exam_index 的三个视图：1 我的班级 / 2 我的试卷 / 3 我的任务。
      this.examView = this.examView >= 3 ? 1 : this.examView + 1;
      this.examPage = 1;
      return this.loadBrowsePage();
    }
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
    else if (this.browsePage === 'lesson-analysis') {
      const row = rows[this.browseIndex];
      if (str === 'F') return this.openLessonAnalysisFilters();
      if (key.name === 'return' || key.name === 'enter') return this.openLessonAnalysisReport(row);
      if (str === 's') {
        if (!row) { this.message = '请先选择课堂分析记录'; return true; }
        return this.openLessonAnalysisScores(row);
      }
      if (str === 't') {
        if (!row) { this.message = '请先选择课堂分析记录'; return true; }
        return this.openLessonAnalysisToolUse(row);
      }
      if (str === 'v' || str === 'T') {
        this.lessonAnalysisType = this.lessonAnalysisType === 1 ? 2 : this.lessonAnalysisType === 2 ? -1 : 1;
        this.lessonAnalysisPage = 1; this.browseIndex = 0;
        return this.loadBrowsePage();
      }
      if (key.name === 'left' || str === '[') return this.changeLessonAnalysisPage(-1);
      if (key.name === 'right' || str === ']') return this.changeLessonAnalysisPage(1);
    }
    else if (this.browsePage === 'moral') {
      const row = rows[this.browseIndex];
      if (str === 'n') return this.openMoralEvaluateEditor(null);
      if (str === 'e') return this.openMoralEvaluateEditor(row);
      if (str === 'v' || key.name === 'return' || key.name === 'enter') return this.openMoralEvaluateDetail(row);
      // 小写 t 是全局主题切换，这里用大写 T 循环考评类型筛选。
      if (str === 'T') {
        this.moralType = this.moralType >= 3 ? 0 : this.moralType + 1;
        this.moralPage = 1;
        this.browseIndex = 0;
        return this.loadBrowsePage();
      }
      if (key.name === 'left' || str === '[') return this.changeMoralPage(-1);
      if (key.name === 'right' || str === ']') return this.changeMoralPage(1);
    }
    else if (this.browsePage === 'moral-templates') {
      const row = rows[this.browseIndex];
      if (str === 'n') return this.openMoralTemplateEditor(null);
      if (str === 'e') return row ? this.openMoralTemplateEditor(row) : (this.message = '请先选择模板', true);
      if (str === 'm') {
        if (!row) this.message = '请先选择模板';
        else if (Number(row.status) === 1) this.message = '该模板已启用，禁用后才能删除';
        else if (Number(row.is_use) === 1) {
          this.confirmAction = { type: 'moral-template-delete', tmpId: row.tmp_id };
          this.message = `模板「${row.tmp_name}」已使用，删除可能影响历史数据且不可撤销，按 y 确认 / n 取消`;
        } else {
          this.confirmAction = { type: 'moral-template-delete', tmpId: row.tmp_id };
          this.message = `确认删除模板「${row.tmp_name}」？此操作不可撤销，按 y 确认 / n 取消`;
        }
      }
    }
    else if (this.browsePage === 'moral-settings' && (str === 'e' || key.name === 'return' || key.name === 'enter')) return this.openMoralSettingsEditor();
    else if (this.browsePage === 'moral-praise') {
      const row = rows[this.browseIndex];
      if (str === 'n') return this.openMoralPraiseEditor(null);
      if (str === 'e') return row ? this.openMoralPraiseEditor(row) : (this.message = '请先选择记录', true);
      if (str === 'd') {
        if (!row) { this.message = '请先选择记录'; return true; }
        this.confirmAction = { type: 'moral-praise-delete', pwId: Number(row.pw_id) };
        this.message = `确认删除「${row.desc || row.pw_id}」？可能影响大屏与关联考评，按 y 确认 / n 取消`;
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
    else if (this.browsePage === 'tasks') {
      return this.handleTaskBrowse(str, key, rows);
    }
    else if (this.browsePage === 'exams') {
      return this.handleExamBrowse(str, key, rows);
    }
    else if (str === 'b') { this.page = 'score'; this.clearHandoutFlow(); this.message = '返回学生评分'; }
    return true;
  }

  // ===== 德育表扬 / 警示（网页 moral/praise_warn）=====
  // 列表用 type 过滤；保存用 pw_type，且 relate_target_id 只发级联路径的最后一个 ID。
  async openMoralPraiseEditor(row = null) {
    if (!this.live) { this.message = '测试模式不能编辑表扬警示'; return true; }
    return this.operation(async () => {
      const today = new Date().toISOString().slice(0, 10);
      const info = await this.features.loadMoralPraiseWarnEdit(row?.pw_id || 0, row?.date || today);
      const classes = info.classes.length ? info.classes : await this.features.loadMoralPraiseWarnClasses();
      const classId = Number(info.classId) || Number(classes[0]?.cls_id ?? classes[0]?.id) || 0;
      const students = classId ? await this.features.loadMoralPraiseWarnStudents(classId) : [];
      const leaves = [];
      const walk = nodes => (nodes || []).forEach(node => {
        if (node?.is_node === 1 || !node?.children?.length) leaves.push(node);
        walk(node?.children);
      });
      walk(info.targets);
      this.moralEdit = {
        pwId: info.pwId || Number(row?.pw_id) || 0,
        isNew: !info.pwId,
        pwType: [1, 2].includes(info.pwType) ? info.pwType : 1,
        classId, classes, students,
        studentId: info.studentId || 0,
        targets: leaves,
        targetIndex: Math.max(0, leaves.findIndex(node => Number(node.target_id) === Number(info.targetId))),
        date: info.date || today,
        desc: info.desc || '',
        field: 'type',
      };
      if (!leaves.length) { this.moralEdit = null; this.message = '当前没有可用德育指标，请先在德育模板中配置'; return; }
      this.message = `表扬警示 · ${this.moralEdit.isNew ? '新建' : `编辑 ID ${this.moralEdit.pwId}`} · Tab 切换 · Enter 保存`;
    });
  }

  handleMoralEdit(str, key = {}) {
    const edit = this.moralEdit;
    if (key.name === 'escape') { this.moralEdit = null; this.message = '已取消表扬警示编辑'; return true; }
    const fields = ['type', 'class', 'student', 'target', 'date', 'desc'];
    if (key.name === 'tab' || (str === 'l' && edit.field === 'desc')) {
      edit.field = fields[(fields.indexOf(edit.field) + 1) % fields.length];
      return true;
    }
    if (key.name === 'backspace') {
      if (edit.field === 'date') edit.date = edit.date.slice(0, -1);
      else if (edit.field === 'desc') edit.desc = edit.desc.slice(0, -1);
      return true;
    }
    if (edit.field === 'type' && (key.name === 'left' || key.name === 'right' || str === 'h' || str === ' ')) edit.pwType = edit.pwType === 1 ? 2 : 1;
    else if (edit.field === 'class' && (key.name === 'left' || key.name === 'right' || str === 'h' || str === ' ')) {
      const i = edit.classes.findIndex(row => Number(row.cls_id ?? row.id) === edit.classId);
      const next = edit.classes[(i + (key.name === 'right' || str === ' ' ? 1 : edit.classes.length - 1)) % Math.max(1, edit.classes.length)];
      edit.classId = Number(next?.cls_id ?? next?.id) || 0;
      edit.studentId = 0;
      return this.operation(async () => {
        edit.students = await this.features.loadMoralPraiseWarnStudents(edit.classId);
        this.message = `班级已切换为 ${next?.cls_name || edit.classId}，学生已重载`;
      });
    }
    else if (edit.field === 'student' && (key.name === 'up' || key.name === 'down' || str === 'j' || str === 'k')) {
      const ids = [0, ...edit.students.map(row => Number(row.stu_id ?? row.id))];
      const at = Math.max(0, ids.indexOf(edit.studentId));
      edit.studentId = ids[(at + (key.name === 'down' || str === 'j' ? 1 : ids.length - 1)) % ids.length] || 0;
    }
    else if (edit.field === 'target' && (key.name === 'up' || key.name === 'down' || key.name === 'left' || key.name === 'right' || str === 'j' || str === 'k')) edit.targetIndex = (edit.targetIndex + (key.name === 'down' || key.name === 'right' || str === 'j' ? 1 : edit.targets.length - 1)) % edit.targets.length;
    else if (edit.field === 'date' && /^[0-9-]$/.test(str) && edit.date.length < 10) edit.date += str;
    else if (edit.field === 'desc' && str && str.length === 1 && [...edit.desc].length < 20) edit.desc += str;
    if (key.name === 'return' || key.name === 'enter') {
      const target = edit.targets[edit.targetIndex];
      const entry = {
        pwId: edit.pwId, pwType: edit.pwType, classId: edit.classId, studentId: edit.studentId,
        targetId: Number(target?.target_id) || 0, date: edit.date, desc: edit.desc,
      };
      this.confirmAction = { type: 'moral-praise-save', entry };
      this.message = `确认保存${entry.pwType === 1 ? '表扬' : '警示'}「${target?.target_name || '未选指标'}」· ${entry.date} · 按 y 确认 / n 取消`;
      return true;
    }
    return true;
  }

  // ===== 德育模板与设置（网页 moral/temp_edit、moral/set）=====
  async openMoralTemplateEditor(row = null) {
    if (!this.live) { this.message = '测试模式不能编辑德育模板'; return true; }
    return this.operation(async () => {
      const info = await this.features.loadMoralTemplateDetail(row?.tmp_id || 0);
      this.moralTemplateEdit = {
        tmpId: info.tmpId, curTmpId: info.curTmpId, name: info.name, desc: info.desc,
        status: info.status === 1, statusSwitch: false, isChange: 0,
        targets: info.targets, delTargets: [], index: 0, field: 'name', addTarget: null, error: '',
      };
      this.message = `德育模板 · ${info.tmpId ? `ID ${info.tmpId}` : '新建'} · Tab 切换字段 · a 加指标 · d 删指标 · Enter 保存`;
    });
  }

  moralTemplateRows() {
    const edit = this.moralTemplateEdit;
    if (!edit) return [];
    const rows = [];
    const walk = (nodes, depth) => (nodes || []).forEach(node => {
      rows.push({ node, depth });
      walk(node.children, depth + 1);
    });
    walk(edit.targets, 0);
    return rows;
  }

  handleMoralTemplateEdit(str, key = {}) {
    const edit = this.moralTemplateEdit;
    if (key.name === 'escape') {
      if (edit.addTarget) { edit.addTarget = null; this.message = '已取消新增指标'; return true; }
      this.moralTemplateEdit = null;
      this.message = '已退出德育模板编辑';
      return true;
    }
    if (edit.addTarget) return this.handleMoralTargetAdd(str, key);
    const fields = ['name', 'desc', 'enable', 'targets'];
    if (key.name === 'tab') { edit.field = fields[(fields.indexOf(edit.field) + 1) % fields.length]; return true; }
    if (key.name === 'backspace') {
      if (edit.field === 'name') edit.name = edit.name.slice(0, -1);
      else if (edit.field === 'desc') edit.desc = edit.desc.slice(0, -1);
      return true;
    }
    if (edit.field === 'name' && str && str.length === 1 && [...edit.name].length < 20) { edit.name += str; return true; }
    if (edit.field === 'desc' && str && str.length === 1 && edit.desc.length < 60) { edit.desc += str; return true; }
    if (edit.field === 'enable' && (str === ' ' || key.name === 'left' || key.name === 'right')) { edit.status = !edit.status; edit.statusSwitch = true; return true; }
    if (edit.field === 'targets') {
      const rows = this.moralTemplateRows();
      if (key.name === 'up' || str === 'k') edit.index = Math.max(0, edit.index - 1);
      else if (key.name === 'down' || str === 'j') edit.index = Math.min(Math.max(0, rows.length - 1), edit.index + 1);
      else if (str === 'a') {
        if (!edit.tmpId) { this.message = '新模板需要先保存一次，再添加指标'; return true; }
        const current = rows[edit.index]?.node;
        edit.addTarget = { name: '', desc: '', score: '0', type: 'leaf', parentId: Number(current?.target_id) || 0, field: 'name' };
        this.message = '新增指标 · Tab 切换 类型/名称/分值 · 空格切换类型 · Enter 提交';
        return true;
      } else if (str === 'd') {
        const row = rows[edit.index];
        if (!row) return true;
        const ids = [];
        const collect = node => { ids.push(Number(node.target_id)); (node.children || []).forEach(collect); };
        collect(row.node);
        edit.delTargets.push(...ids.filter(id => id > 0 && !edit.delTargets.includes(id)));
        const removeFrom = nodes => {
          const at = nodes.findIndex(node => Number(node.target_id) === Number(row.node.target_id));
          if (at >= 0) { nodes.splice(at, 1); return true; }
          return nodes.some(node => Array.isArray(node.children) && removeFrom(node.children));
        };
        removeFrom(edit.targets);
        edit.isChange = 1;
        edit.index = Math.min(edit.index, Math.max(0, this.moralTemplateRows().length - 1));
        this.message = `已标记删除指标「${row.node.target_name}」，保存模板后生效`;
        return true;
      }
    }
    if (key.name === 'return' || key.name === 'enter') {
      this.confirmAction = {
        type: 'moral-template-save',
        entry: {
          tmpId: edit.tmpId, curTmpId: edit.curTmpId, name: edit.name, desc: edit.desc,
          status: edit.status, statusSwitch: edit.statusSwitch, isChange: edit.isChange,
          targets: edit.targets, delTargets: edit.delTargets,
        },
      };
      this.message = `确认保存模板「${edit.name}」${edit.status ? '并启用（可能禁用当前启用模板）' : ''}？按 y 确认 / n 取消`;
      return true;
    }
    return true;
  }

  handleMoralTargetAdd(str, key = {}) {
    const edit = this.moralTemplateEdit, form = edit.addTarget;
    if (key.name === 'tab') {
      form.field = ({ type: 'name', name: 'score', score: 'type' })[form.field] || 'type';
      return true;
    }
    if (key.name === 'backspace') {
      if (form.field === 'name') form.name = form.name.slice(0, -1);
      else if (form.field === 'score') form.score = form.score.slice(0, -1);
      return true;
    }
    if (form.field === 'type' && (str === ' ' || key.name === 'left' || key.name === 'right')) { form.type = form.type === 'leaf' ? 'group' : 'leaf'; return true; }
    if (form.field === 'name' && str && str.length === 1 && [...form.name].length < 40) { form.name += str; return true; }
    if (form.field === 'score' && /^[0-9.]$/.test(str) && form.score.length < 6) { form.score += str; return true; }
    if (key.name === 'return' || key.name === 'enter') {
      this.confirmAction = {
        type: 'moral-target-add',
        entry: { tmpId: edit.tmpId, name: form.name, desc: form.desc, parentId: form.parentId, score: Number(form.score) || 0, type: form.type },
      };
      this.message = `确认新增${form.type === 'group' ? '指标组' : '评分项'}「${form.name}」？按 y 确认 / n 取消`;
      return true;
    }
    return true;
  }

  async openMoralSettingsEditor() {
    if (!this.live) { this.message = '测试模式不能修改德育设置'; return true; }
    return this.operation(async () => {
      const data = await this.features.loadMoralSettings();
      const info = data.set_info || {};
      const teachers = await this.features.loadMoralTeachers().catch(() => data.tea_list || []);
      const selected = new Set((data.tea_list || []).map(row => Number(row.tea_id ?? row.id)).filter(id => id > 0));
      this.moralSettingsEdit = {
        daySet: info.day_set || '', weekSet: info.week_set || '', moonSet: info.moon_set || '',
        teachers, selected, index: 0, field: 'day',
      };
      this.message = '德育设置 · Tab 切换 · ↑↓ 选教师 · 空格授权/取消 · Enter 保存';
    });
  }

  handleMoralSettingsEdit(str, key = {}) {
    const edit = this.moralSettingsEdit;
    if (key.name === 'escape') { this.moralSettingsEdit = null; this.message = '已退出德育设置'; return true; }
    const fields = ['day', 'week', 'moon', 'teachers'];
    if (key.name === 'tab') { edit.field = fields[(fields.indexOf(edit.field) + 1) % fields.length]; return true; }
    if (key.name === 'backspace') {
      if (edit.field === 'day') edit.daySet = edit.daySet.slice(0, -1);
      else if (edit.field === 'week') edit.weekSet = edit.weekSet.slice(0, -1);
      else if (edit.field === 'moon') edit.moonSet = edit.moonSet.slice(0, -1);
      return true;
    }
    if (edit.field === 'day' && str && str.length === 1) { edit.daySet += str; return true; }
    if (edit.field === 'week' && str && str.length === 1) { edit.weekSet += str; return true; }
    if (edit.field === 'moon' && str && str.length === 1) { edit.moonSet += str; return true; }
    if (edit.field === 'teachers') {
      if (key.name === 'up' || str === 'k') edit.index = Math.max(0, edit.index - 1);
      else if (key.name === 'down' || str === 'j') edit.index = Math.min(Math.max(0, edit.teachers.length - 1), edit.index + 1);
      else if (str === ' ') {
        const id = Number(edit.teachers[edit.index]?.tea_id ?? edit.teachers[edit.index]?.id);
        if (id) edit.selected.has(id) ? edit.selected.delete(id) : edit.selected.add(id);
      }
    }
    if (key.name === 'return' || key.name === 'enter') {
      this.confirmAction = {
        type: 'moral-settings-save',
        entry: { daySet: edit.daySet, weekSet: edit.weekSet, moonSet: edit.moonSet, teaIds: [...edit.selected] },
      };
      this.message = `确认保存德育设置？将授权 ${edit.selected.size} 名教师，可能影响全校考评命名与权限，按 y 确认 / n 取消`;
      return true;
    }
    return true;
  }

  // ===== 德育考评录入（网页 moral_education/assessment_add）=====
  // 网页按“当前指标 × 各班”或“当前班级 × 各叶子指标”提交一批单元格；这里用同一张网格。
  async openMoralEvaluateEditor(row = null) {
    if (!this.live) { this.message = '测试模式不能录入德育考评'; return true; }
    return this.operation(async () => {
      const today = new Date().toISOString().slice(0, 10);
      const info = await this.features.loadMoralEvaluateEdit(row?.eid || 0, row?.date || today);
      if (row?.eid && !info.tmpStatus && info.eid === 0) { this.message = '未找到考评记录'; return; }
      // 网页新建录入前先探测 tmp_status=1；否则只提示启用模板，不进入录入页。
      if (!row?.eid && info.tmpStatus !== 1) { this.message = '请前往德育模板启用模板后录入数据'; return true; }
      const leaves = [];
      const collect = nodes => (nodes || []).forEach(node => {
        if (node?.is_node === 1 || !node?.children?.length) leaves.push(node);
        collect(node?.children);
      });
      collect(info.targets);
      const classes = [];
      const walkClasses = nodes => (nodes || []).forEach(node => {
        if (Number(node.cls_id)) classes.push(node);
        walkClasses(node.children);
      });
      walkClasses(info.classes);
      if (!leaves.length) { this.message = '当前模板没有可用指标，请先在德育模板中配置'; return true; }
      if (!classes.length) { this.message = '当前没有可录入的班级'; return true; }
      const cells = classes.map(cls => leaves.map(target => {
        const hit = info.details.find(item => Number(item.cls_id) === Number(cls.cls_id) && Number(item.target_id) === Number(target.target_id));
        // dirty 标记用户改过的单元格：清空后提交 0，未触碰的空单元格不提交，避免误清零服务端已有分数。
        return { score: hit ? String(hit.score ?? '') : '', desc: hit?.desc || '', dirty: false };
      }));
      this.moralEvaluateEdit = {
        eid: info.eid, name: info.name, date: info.date || today, tmpName: info.tmpName, tmpStatus: info.tmpStatus,
        leaves, classes, cells, classIndex: 0, targetIndex: 0, field: 'grid', isNew: !info.eid,
      };
      this.message = `德育考评 · ${info.tmpName || '模板'} · 方向键移动 · Tab 切字段 · Enter 保存`;
    });
  }

  async openMoralEvaluateDetail(row) {
    if (!row?.eid) { this.message = '请先选择考评记录'; return true; }
    return this.operation(async () => {
      const info = await this.features.loadMoralEvaluateDetail(row.eid);
      this.moralEvaluateClassDetail = null;
      this.moralEvaluateDetail = { info, index: 0 };
      this.message = `考评「${info.name || row.eid}」· ${info.date || ''} · ${info.classes.length} 个班级`;
    });
  }

  // 详情页的班级行下钻：网页 ClassDetails 对话框，读取树形指标分与备注。
  async openMoralEvaluateClassDetail() {
    const view = this.moralEvaluateDetail;
    const cls = view?.info?.classes?.[view.index];
    if (!cls) { this.message = '请先选择班级'; return true; }
    return this.operation(async () => {
      const info = await this.features.loadMoralEvaluateClassDetail(view.info.eid, cls.cls_id);
      this.moralEvaluateClassDetail = { info, clsName: cls.cls_name || String(cls.cls_id), rank: cls.rank };
      this.message = `${cls.cls_name || cls.cls_id} · 合计 ${info.sumScore ?? '-'} · ${info.targets.length} 个顶层指标`;
    });
  }

  handleMoralEvaluateDetail(str, key = {}) {
    const view = this.moralEvaluateDetail;
    if (key.name === 'escape' || str === 'b') { this.moralEvaluateDetail = null; this.message = '返回德育考评列表'; return true; }
    if (key.name === 'up' || str === 'k') { view.index = Math.max(0, view.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { view.index = Math.min(Math.max(0, view.info.classes.length - 1), view.index + 1); return true; }
    if (str === 'v' || key.name === 'return' || key.name === 'enter') return this.openMoralEvaluateClassDetail();
    if (str === 'x') return this.openMoralEvaluateExport();
    return true;
  }

  // 导出表格：网页 exportTable 拉 export_table 后在 templateView 里预览 JSON。
  // 接口不带文件流，TUI 也只做只读预览，点击保存交给用户到网页处理。
  async openMoralEvaluateExport() {
    const view = this.moralEvaluateDetail;
    if (!view?.info?.eid) { this.message = '请先打开考评详情'; return true; }
    return this.operation(async () => {
      const info = await this.features.loadMoralEvaluateExport(view.info.eid);
      this.moralEvaluateExport = { info, index: 0 };
      this.message = `导出预览 · ${info.name || view.info.eid} · ${info.classes.length} 班 · ${info.targets.length} 指标（JSON 预览，非 XLSX）`;
    });
  }

  handleMoralEvaluateEdit(str, key = {}) {
    const edit = this.moralEvaluateEdit;
    if (key.name === 'escape') { this.moralEvaluateEdit = null; this.message = '已退出德育考评录入'; return true; }
    const fields = ['name', 'grid', 'desc'];
    if (key.name === 'tab') { edit.field = fields[(fields.indexOf(edit.field) + 1) % fields.length]; return true; }
    if (key.name === 'backspace') {
      if (edit.field === 'name') { edit.name = edit.name.slice(0, -1); return true; }
      const cell = edit.cells[edit.classIndex]?.[edit.targetIndex];
      if (!cell) return true;
      cell.dirty = true;
      if (edit.field === 'grid') cell.score = cell.score.slice(0, -1);
      else cell.desc = cell.desc.slice(0, -1);
      return true;
    }
    if (edit.field === 'name') {
      if (str && str.length === 1 && [...edit.name].length < 30) edit.name += str;
    } else if (edit.field === 'desc') {
      const cell = edit.cells[edit.classIndex]?.[edit.targetIndex];
      if (cell && str && str.length === 1 && [...cell.desc].length < 20) { cell.desc += str; cell.dirty = true; }
    } else {
      if (key.name === 'up' || str === 'k') edit.classIndex = Math.max(0, edit.classIndex - 1);
      else if (key.name === 'down' || str === 'j') edit.classIndex = Math.min(edit.classes.length - 1, edit.classIndex + 1);
      else if (key.name === 'left' || str === 'h') edit.targetIndex = Math.max(0, edit.targetIndex - 1);
      else if (key.name === 'right' || str === 'l') edit.targetIndex = Math.min(edit.leaves.length - 1, edit.targetIndex + 1);
      else if (/^[0-9.]$/.test(str)) {
        const cell = edit.cells[edit.classIndex]?.[edit.targetIndex];
        if (cell && cell.score.length < 6) { cell.score += str; cell.dirty = true; }
      } else if (str === '-') {
        const cell = edit.cells[edit.classIndex]?.[edit.targetIndex];
        if (cell) { cell.score = cell.score.startsWith('-') ? cell.score.slice(1) : `-${cell.score}`; cell.dirty = true; }
      }
    }
    if (key.name === 'return' || key.name === 'enter') {
      const details = [];
      edit.cells.forEach((row, classIndex) => row.forEach((cell, targetIndex) => {
        // 与网页一致：提交本批已有分数的单元格；显式清空的单元格提交 0，未触碰的空格不发送。
        if (!cell.dirty && cell.score === '' && !cell.desc) return;
        details.push({
          cls_id: Number(edit.classes[classIndex]?.cls_id),
          target_id: Number(edit.leaves[targetIndex]?.target_id),
          score: Number(cell.score) || 0,
          desc: cell.desc,
        });
      }));
      this.confirmAction = { type: 'moral-evaluate-save', entry: { eid: edit.eid, name: edit.name, details } };
      this.message = `确认保存考评「${edit.name}」· ${details.length} 个单元格？按 y 确认 / n 取消`;
      return true;
    }
    return true;
  }

  closeRosterTool() {
    this.rosterTool = null;
    if (this.rosterBackPage) { this.page = this.rosterBackPage; this.rosterBackPage = null; }
    this.message = '已退出班级与学生工具';
    return true;
  }

  async openRosterTools() {
    if (!this.live) { this.message = '该功能需要真实账号连接'; return true; }
    return this.operation(async () => {
      const grades = await this.features.loadSchoolGrades();
      const subjects = await this.features.loadSchoolSubjects();
      await this.features.loadClasses();
      this.rosterTool = { mode: 'classes', grades, subjects, classes: this.features.classes, students: [], groups: [], labels: [], index: 0, selected: new Set(), field: 'name', name: '', gradeId: Number(grades[0]?.id) || 0, subjectIds: new Set(), classId: 0, subjectId: 0, studentIds: new Set(), group: null };
      this.rosterBackPage = this.page;
      this.page = 'browse';
      this.browseIndex = 0;
      this.message = '班级与学生 · c 创建虚拟班 · s 选择班级 · g 小组 · l 标签';
    });
  }

  rosterRows() {
    const state = this.rosterTool;
    if (!state) return [];
    if (state.mode === 'classes') return state.classes || [];
    if (state.mode === 'students') return state.students || [];
    if (state.mode === 'groups') return state.groups || [];
    return state.labels || [];
  }

  async handleRosterTool(str, key = {}) {
    const state = this.rosterTool;
    const rows = this.rosterRows();
    if (state.mode === 'group-edit') return this.handleGroupEdit(str, key);
    if (state.form === 'label-edit') return this.handleLabelEdit(str, key);
    if (state.form === 'student-label') return this.handleStudentLabel(str, key);
    if (state.importPicker) return this.handleRosterImport(str, key);
    if (state.form === 'add-student') {
      if (key.name === 'escape') { state.form = null; this.message = '已取消添加学生'; return true; }
      if (key.name === 'backspace') {
        if (state.studentField === 'name') state.studentName = state.studentName.slice(0, -1);
        else state.studentUsername = state.studentUsername.slice(0, -1);
      } else if (key.name === 'tab') state.studentField = state.studentField === 'name' ? 'username' : 'name';
      else if (state.studentField === 'name' && str && str.length === 1 && [...state.studentName].length < 5) state.studentName += str;
      else if (state.studentField === 'username' && /^[0-9a-zA-Z]$/.test(str) && state.studentUsername.length < 11) state.studentUsername += str;
      else if (key.name === 'return' || key.name === 'enter') {
        if (state.studentField === 'name') {
          if ([...state.studentName].length < 2) { this.message = '学生姓名需 2～5 个字符'; return true; }
          state.studentField = 'username';
          return true;
        }
        this.confirmAction = { type: 'roster-student-add', classId: state.classId, name: state.studentName, username: state.studentUsername, force: false };
        this.message = `确认添加学生「${state.studentName}」到本班？按 y 确认 / n 取消`;
      }
      return true;
    }
    if (state.form === 'create-class') {
      if (key.name === 'escape') { state.form = null; this.message = '已取消创建虚拟班'; return true; }
      if (key.name === 'backspace') state.name = state.name.slice(0, -1);
      else if (key.name === 'tab') state.field = state.field === 'name' ? 'grade' : state.field === 'grade' ? 'subjects' : 'name';
      else if (state.field === 'name' && str && str.length === 1 && state.name.length < 10) state.name += str;
      else if (state.field === 'grade' && (key.name === 'up' || key.name === 'down')) { const i = state.grades.findIndex(row => Number(row.id) === state.gradeId); state.gradeId = Number(state.grades[(i + (key.name === 'up' ? state.grades.length - 1 : 1)) % state.grades.length]?.id) || 0; }
      else if (state.field === 'subjects' && str === ' ') { const item = state.subjects[state.index % Math.max(1, state.subjects.length)]; if (item) state.subjectIds.has(Number(item.id)) ? state.subjectIds.delete(Number(item.id)) : state.subjectIds.add(Number(item.id)); }
      else if ((key.name === 'return' || key.name === 'enter') && state.field === 'subjects') { this.confirmAction = { type: 'roster-class-create' }; this.message = `确认创建虚拟班「${state.name}」？按 y 确认 / n 取消`; }
      return true;
    }
    if (key.name === 'escape') return this.closeRosterTool();
    if (str === 'b') { if (state.mode === 'classes') return this.closeRosterTool(); state.mode = 'classes'; state.index = 0; return true; }
    if (key.name === 'up' || str === 'k') state.index = Math.max(0, state.index - 1);
    else if (key.name === 'down' || str === 'j') state.index = Math.min(Math.max(0, rows.length - 1), state.index + 1);
    else if (str === ' ') { const id = Number(rows[state.index]?.stu_id ?? rows[state.index]?.id); if (id) state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id); }
    else if (str === 'c' && state.mode === 'classes') { state.form = 'create-class'; state.name = ''; state.field = 'name'; state.subjectIds.clear(); state.index = 0; this.message = '创建虚拟班 · 输入名称 · Tab 切年级/学科 · 空格选择学科 · Enter 确认'; }
    else if ((str === 's' || key.name === 'return' || key.name === 'enter') && state.mode === 'classes') {
      const row = rows[state.index]; if (!row) return true;
      state.classId = Number(row.id); state.selected.clear(); state.index = 0;
      state.gradeId = Number(row.grade_id) || 0;
      state.className = row.name || '';
      return this.operation(async () => { state.students = await this.features.loadStudents(state.classId); state.mode = 'students'; this.message = `${row.name} · ${state.students.length} 名学生 · a 添加 / i 从班级加入 / p 重置密码`; });
    }
    else if (str === 'd' && state.mode === 'classes') {
      const row = rows[state.index];
      if (!row) return true;
      if (Number(row.class_type) !== 2) { this.message = '网页端只对虚拟班级开放删除；实体班请到管理后台处理'; return true; }
      this.confirmAction = { type: 'roster-class-delete', classId: Number(row.id), name: row.name || '' };
      this.message = `确认删除虚拟班「${row.name}」？将级联影响学生关系、小组、标签与历史评价，按 y 确认 / n 取消`;
    }
    else if (str === 'g' && state.mode === 'students') return this.operation(async () => { state.groups = await this.features.loadGroups(state.classId); state.mode = 'groups'; state.index = 0; });
    else if (str === 'a' && state.mode === 'students') {
      state.form = 'add-student'; state.studentName = ''; state.studentUsername = ''; state.studentField = 'name';
      this.message = '添加学生 · 姓名 2～5 字 · Tab 到账号（11 位）· Enter 确认';
    }
    else if (str === 'i' && state.mode === 'students') return this.operation(async () => {
      const targetGrade = state.grades.find(row => Number(row.id) === Number(state.gradeId));
      const stageId = Number(targetGrade?.stage_id) || 0;
      const grades = stageId ? state.grades.filter(row => Number(row.stage_id) === stageId) : state.grades;
      const options = grades.length ? grades : state.grades;
      const gradeId = Number(options.find(row => Number(row.id) === Number(state.gradeId))?.id) || Number(options[0]?.id) || 0;
      const classes = gradeId ? await this.features.loadSchoolClasses({ gradeId, classType: 1 }) : [];
      state.importPicker = { grades: options, gradeIndex: 0, gradeId, classes: classes.filter(row => Number(row.id) !== Number(state.classId)), classIndex: 0, students: [], selected: new Set(), classId: 0, field: 'grade' };
      this.message = '从其他班级加入 · Enter 选年级 · Esc 取消';
    });
    else if (str === 't' && state.mode === 'students') {
      const student = rows[state.index];
      if (!student) return true;
      const studentId = Number(student.stu_id ?? student.id);
      return this.operation(async () => {
        const subjects = await this.features.loadStudentLabels(state.classId, studentId);
        const labels = subjects.flatMap(subject => (subject.label_list || []).map(label => ({
          id: Number(label.id), name: label.name || '', subjectName: subject.subject_name || '',
          selected: Number(label.status) === 1, original: Number(label.status) === 1,
        })));
        state.studentLabel = { studentId, studentName: student.stu_name || '', labels, index: 0 };
        state.form = 'student-label';
        state.index = 0;
        this.message = `设置「${student.stu_name}」的个人标签 · 空格切换 · Enter 保存`;
      });
    }
    else if (str === 'p' && state.mode === 'students') {
      const student = rows[state.index];
      if (!student) return true;
      const username = student.username || '';
      if (!username) { this.message = '该学生缺少登录账号，无法重置密码'; return true; }
      this.confirmAction = { type: 'roster-student-reset', name: student.stu_name || '', username };
      this.message = `确认重置「${student.stu_name}」的密码为默认密码？按 y 确认 / n 取消`;
    }
    else if (str === 'd' && state.mode === 'students') {
      const ids = [...state.selected];
      if (!ids.length) { this.message = '请先用空格选择要移出的学生'; return true; }
      this.confirmAction = { type: 'roster-students-remove', classId: state.classId, studentIds: ids };
      this.message = `确认将选中的 ${ids.length} 名学生移出班级？按 y 确认 / n 取消`;
    }
    else if (str === 'l' && state.mode === 'students') return this.operation(async () => { const subjects = await this.features.loadClassSubjects(state.classId); state.subjectId = Number(subjects[0]?.id) || 0; if (!state.subjectId) { this.message = '当前班级没有可查询标签的学科'; return; } state.labels = await this.features.loadClassLabels(state.classId, state.subjectId); state.mode = 'labels'; state.index = 0; this.message = `班级标签 · 学科 ${subjects[0]?.name || state.subjectId} · 只读`; });
    else if (str === 'd' && state.mode === 'groups') { const group = rows[state.index]; if (group) { this.confirmAction = { type: 'roster-group-delete', groupId: group.id }; this.message = `确认删除小组「${group.name}」？按 y 确认 / n 取消`; } }
    else if (str === 'e' && state.mode === 'groups') { const group = rows[state.index]; if (group) { state.group = { groupId: Number(group.id) || 0, name: group.name || '', students: (group.stu_list || []).map(stu => ({ id: Number(stu.id), role: Number(stu.role) || 1 })), field: 'name', cursor: 0 }; state.mode = 'group-edit'; this.message = '编辑小组 · Tab 切换名称/成员 · 空格设组长/组员 · Enter 保存'; } }
    else if (str === 'n' && state.mode === 'groups') { state.group = { groupId: 0, name: '', students: [], field: 'name', cursor: 0 }; state.mode = 'group-edit'; this.message = '新建小组 · 输入名称 · Tab 到成员 · 空格设组长/组员 · Enter 保存'; }
    else if (state.mode === 'labels') {
      if (str === 'v') return this.operation(async () => { const subjects = await this.features.loadClassSubjects(state.classId); if (subjects.length < 2) { this.message = '当前班级只有一个学科'; return; } const i = subjects.findIndex(item => Number(item.id) === Number(state.subjectId)); state.subjectId = Number(subjects[(i + 1) % subjects.length].id); state.labels = await this.features.loadClassLabels(state.classId, state.subjectId); state.index = 0; this.message = `班级标签 · 学科 ${subjects[(i + 1) % subjects.length].name}`; });
      if (str === 'n') { state.form = 'label-edit'; state.label = { labelId: 0, name: '', studentIds: new Set(state.selected) }; state.field = 'name'; this.message = '新建标签 · 输入名称（最多 10 字）· Tab 到学生 · 空格选择 · Enter 保存'; }
      if (str === 'e') { const label = rows[state.index]; if (label) { state.form = 'label-edit'; state.label = { labelId: Number(label.id) || 0, name: label.name || '', studentIds: new Set((label.stu_list || []).map(stu => Number(stu.stu_id ?? stu.id)).filter(id => id > 0)) }; state.field = 'name'; this.message = '编辑标签 · 名称/成员修改后 Enter 保存'; } }
      if (str === 'd') { const label = rows[state.index]; if (label) { this.confirmAction = { type: 'roster-label-delete', labelId: Number(label.id), name: label.name || '' }; this.message = `确认删除标签「${label.name}」？按 y 确认 / n 取消`; } }
    }
    return true;
  }

  handleRosterImport(str, key = {}) {
    const state = this.rosterTool, picker = state.importPicker;
    if (key.name === 'escape') { state.importPicker = null; this.message = '已取消从其他班级加入'; return true; }
    if (picker.field === 'grade') {
      if (key.name === 'up' || str === 'k') picker.gradeIndex = Math.max(0, picker.gradeIndex - 1);
      else if (key.name === 'down' || str === 'j') picker.gradeIndex = Math.min(Math.max(0, picker.grades.length - 1), picker.gradeIndex + 1);
      else if (key.name === 'return' || key.name === 'enter') {
        const grade = picker.grades[picker.gradeIndex];
        if (!grade) return true;
        picker.gradeId = Number(grade.id);
        return this.operation(async () => {
          const classes = await this.features.loadSchoolClasses({ gradeId: picker.gradeId, classType: 1 });
          picker.classes = classes.filter(row => Number(row.id) !== Number(state.classId));
          picker.classIndex = 0;
          picker.field = 'class';
          this.message = `${grade.name} · ${picker.classes.length} 个班级 · Enter 查看学生`;
        });
      }
      return true;
    }
    if (picker.field === 'class') {
      if (key.name === 'up' || str === 'k') picker.classIndex = Math.max(0, picker.classIndex - 1);
      else if (key.name === 'down' || str === 'j') picker.classIndex = Math.min(Math.max(0, picker.classes.length - 1), picker.classIndex + 1);
      else if (str === 'b' || key.name === 'backspace') { picker.field = 'grade'; picker.gradeIndex = 0; }
      else if (key.name === 'return' || key.name === 'enter') {
        const target = picker.classes[picker.classIndex];
        if (!target) return true;
        picker.classId = Number(target.id);
        return this.operation(async () => {
          picker.students = await this.features.loadStudents(picker.classId);
          picker.selected.clear();
          picker.classIndex = 0;
          picker.field = 'students';
          this.message = `${target.name} · ${picker.students.length} 名学生 · 空格选择 · Enter 确认加入`;
        });
      }
      return true;
    }
    if (key.name === 'up' || str === 'k') picker.classIndex = Math.max(0, picker.classIndex - 1);
    else if (key.name === 'down' || str === 'j') picker.classIndex = Math.min(Math.max(0, picker.students.length - 1), picker.classIndex + 1);
    else if (str === ' ') {
      const id = Number(picker.students[picker.classIndex]?.stu_id ?? picker.students[picker.classIndex]?.id);
      if (id) picker.selected.has(id) ? picker.selected.delete(id) : picker.selected.add(id);
    } else if (str === 'b' || key.name === 'backspace') { picker.field = 'class'; picker.classIndex = 0; }
    else if (key.name === 'return' || key.name === 'enter') {
      if (!picker.selected.size) { this.message = '请先选择要加入的学生'; return true; }
      this.confirmAction = { type: 'roster-students-import', classId: state.classId, studentIds: [...picker.selected] };
      this.message = `确认将 ${picker.selected.size} 名学生加入本班？按 y 确认 / n 取消`;
    }
    return true;
  }

  handleStudentLabel(str, key = {}) {
    const state = this.rosterTool, view = state.studentLabel;
    if (key.name === 'escape') { state.form = null; state.studentLabel = null; this.message = '已取消个人标签编辑'; return true; }
    const labels = view.labels;
    if (key.name === 'up' || str === 'k') state.index = Math.max(0, state.index - 1);
    else if (key.name === 'down' || str === 'j') state.index = Math.min(Math.max(0, labels.length - 1), state.index + 1);
    else if (str === ' ') { const label = labels[state.index]; if (label) label.selected = !label.selected; }
    else if (key.name === 'return' || key.name === 'enter' || str === 's') {
      const ids = labels.filter(label => label.selected).map(label => label.id);
      const removed = labels.filter(label => label.original && !label.selected).length;
      const added = labels.filter(label => label.selected && !label.original).length;
      this.confirmAction = { type: 'roster-student-labels', classId: state.classId, studentId: view.studentId, name: view.studentName, labelIds: ids };
      this.message = `确认保存「${view.studentName}」标签：新增 ${added}、移除 ${removed}、共 ${ids.length} 个？按 y 确认 / n 取消`;
    }
    return true;
  }

  handleGroupEdit(str, key = {}) {
    const state = this.rosterTool, group = state.group;
    if (key.name === 'escape') { state.mode = 'groups'; state.group = null; this.message = '已取消小组编辑'; return true; }
    if (key.name === 'tab') { group.field = group.field === 'name' ? 'members' : 'name'; return true; }
    if (group.field === 'name') {
      if (key.name === 'backspace') group.name = group.name.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') { group.field = 'members'; return true; }
      else if (str && str.length === 1 && group.name.length < 10) group.name += str;
      return true;
    }
    const classStudents = state.students || [];
    if (key.name === 'up' || str === 'k') group.cursor = Math.max(0, group.cursor - 1);
    else if (key.name === 'down' || str === 'j') group.cursor = Math.min(Math.max(0, classStudents.length - 1), group.cursor + 1);
    else if (str === ' ') {
      const student = classStudents[group.cursor]; if (!student) return true;
      const id = Number(student.stu_id ?? student.id);
      const member = group.students.find(item => item.id === id);
      if (!member) group.students.push({ id, role: 1 });
      else if (member.role === 1) member.role = 2;
      else group.students = group.students.filter(item => item.id !== id);
      return true;
    }
    if (key.name === 'return' || key.name === 'enter' || str === 's') {
      this.confirmAction = { type: 'roster-group-save', classId: state.classId, groupId: group.groupId, name: group.name, students: group.students.map(item => ({ ...item })) };
      this.message = `确认${group.groupId ? '保存' : '创建'}小组「${group.name}」？按 y 确认 / n 取消`;
      return true;
    }
    return true;
  }

  handleLabelEdit(str, key = {}) {
    const state = this.rosterTool, label = state.label;
    if (key.name === 'escape') { state.form = null; state.label = null; this.message = '已取消标签编辑'; return true; }
    if (key.name === 'tab') { state.field = state.field === 'name' ? 'students' : 'name'; return true; }
    if (state.field === 'name') {
      if (key.name === 'backspace') label.name = label.name.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') { state.field = 'students'; return true; }
      else if (str && str.length === 1 && label.name.length < 10) label.name += str;
      return true;
    }
    const students = state.students || [];
    if (key.name === 'up' || str === 'k') state.index = Math.max(0, state.index - 1);
    else if (key.name === 'down' || str === 'j') state.index = Math.min(Math.max(0, students.length - 1), state.index + 1);
    else if (str === ' ') { const id = Number(students[state.index]?.stu_id ?? students[state.index]?.id); if (id) label.studentIds.has(id) ? label.studentIds.delete(id) : label.studentIds.add(id); return true; }
    if (key.name === 'return' || key.name === 'enter' || str === 's') {
      this.confirmAction = { type: 'roster-label-save', classId: state.classId, subjectId: state.subjectId, labelId: label.labelId, name: label.name, studentIds: [...label.studentIds] };
      this.message = `确认保存标签「${label.name}」及 ${label.studentIds.size} 名学生？按 y 确认 / n 取消`;
      return true;
    }
    return true;
  }

  // ===== 作业 / 考试创建编辑（网页 task_make / exam_make）=====
  // 新建：n；编辑已有：e。表单字段与保存契约由 FeatureStore.saveTask / saveExam 校验。

  async openTaskEditor(row = null) {
    if (!this.live) { this.message = '测试模式不能创建或编辑作业'; return true; }
    return this.operation(async () => {
      const f = this.features;
      const catalog = f.currentCatalog || await f.loadCurrentCatalog();
      const targets = await f.loadHandoutSendTargets();
      let detail = null;
      if (row) detail = await f.loadTaskDetail({ taskId: row.id, classId: row.class_id, isFilter: 0 });
      const toMs = text => {
        const value = String(text || '').trim();
        if (!value) return null;
        const ms = Date.parse(value.replace(/-/g, '/'));
        return Number.isFinite(ms) ? ms : null;
      };
      const fmt = ms => {
        if (!ms) return '';
        const d = new Date(ms), pad = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      };
      const now = new Date(await f.loadServerTime().catch(() => Date.now()));
      const defaultStart = fmt(now.getTime());
      const defaultEnd = fmt(new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 0, 0).getTime());
      const classIds = new Set((detail?.class_dict ? Object.keys(detail.class_dict) : []).map(Number));
      if (!detail) (row?.cls_list || []).forEach(cls => classIds.add(Number(cls.id)));
      const resources = (detail?.resource_list || []).map(item => ({
        resource_id: Number(item.resource_id) || 0,
        resource_type: Number(item.resource_type) || 1,
        name: item.name || item.display_name || '',
        ask_list: (item.ask_list || []).map(ask => ({ ask_id: Number(ask.ask_id ?? ask.id) || 0, score: ask.score ?? '', fill_score: ask.fill_score || [], score_status: Boolean(ask.score_status) })),
      }));
      // 网页 make_task 的其余表单项：共享范围、答案开放、显示成绩、达标率、批改方式、作业要求。
      const groups = new Set();
      const students = new Set();
      (detail?.group_list || []).forEach(group => groups.add(`${Number(group.cls_id)}:${Number(group.id)}`));
      (detail?.stu_list || []).forEach(stu => students.add(`${Number(stu.cls_id)}:${Number(stu.id)}`));
      const receiveType = [1, 2, 3].includes(Number(detail?.receive_type)) ? Number(detail.receive_type) : 1;
      this.taskEdit = {
        isNew: !row, taskId: row?.id || 0, rsId: row?.rs_id || 0,
        name: detail?.name || row?.name || '',
        catalogId: Number(detail?.catalog_id || row?.catalog_id || catalog.catalog_id) || 0,
        catalogName: detail?.catalog_name || catalog.catalog_name || '',
        oldCatalogId: Number(detail?.catalog_id || row?.catalog_id || catalog.catalog_id) || 0,
        startTime: fmt(toMs(detail?.start_time)) || row?.start_time || defaultStart,
        endTime: fmt(toMs(detail?.end_time)) || row?.end_time || defaultEnd,
        shareType: Number(detail?.share_type ?? row?.share_type) || 2,
        receiveType,
        answerOpenType: Number(detail?.answer_open_type) || 1,
        // 作业 answer_open_list 只有 1/2/3；4 手动推送仅考试页面提供。
        answerOpenMax: 3,
        answerOpenMinutes: detail?.answer_open_time ? String(detail.answer_open_time) : '',
        scoreShowType: Number(detail?.score_show_type) === 2 ? 2 : 1,
        standardSet: Number(detail?.standard_set) === 1 ? 1 : 0,
        standardValue: detail?.standard_value ?? '',
        standardReward: detail?.standard_reward ?? '',
        standardField: 'value',
        correctType: Number(detail?.correction_type ?? detail?.correct_type) || 1,
        scoreSet: Number(detail?.score_set) === 1 ? 1 : 0, demand: detail?.demand || '',
        classes: targets, checkedClasses: classIds,
        checkedGroups: groups, checkedStudents: students,
        classCursor: 0, resources, contentCursor: 0,
        field: 'name', timeField: null, dirty: false,
      };
      this.message = `${row ? '编辑' : '新建'}作业「${this.taskEdit.name || '未命名'}」 · Tab 切换字段 · 空格切换选项 · Esc 退出`;
    });
  }

  async openExamEditor(row = null) {
    if (!this.live) { this.message = '测试模式不能创建或编辑考试'; return true; }
    return this.operation(async () => {
      const f = this.features;
      const catalog = f.currentCatalog || await f.loadCurrentCatalog();
      const targets = await f.loadHandoutSendTargets();
      let detail = null;
      if (row) detail = await f.loadExamDetail(row.id);
      const receive = new Set((detail?.receive_class || []).map(cls => Number(cls.id)));
      if (!detail && row?.class_id) receive.add(Number(row.class_id));
      const catalogs = (detail?.select_catalog_list || []).map(item => Number(item.catalog_id ?? item.id)).filter(id => id > 0);
      const date = detail?.exam_date || (row?.exam_time ? String(row.exam_time).slice(0, 10) : new Date().toISOString().slice(0, 10));
      const begin = detail?.begin_time || (row?.exam_time ? String(row.exam_time).split('~')[0].trim().slice(-5) : '08:00');
      const groups = (detail?.group_list || []).map(group => ({
        name: group.group_name || group.name || '题目',
        question_list: (group.q_list || group.question_list || []).map(q => ({
          id: Number(q.id ?? q.q_id) || 0,
          ask_list: (q.ask_list || [{ id: q.q_id ?? q.id, score: q.score }]).map(ask => ({
            ask_id: Number(ask.ask_id ?? ask.id) || 0, score: ask.score ?? '', fill_score: ask.fill_score || [], score_status: Boolean(ask.score_status),
          })),
        })),
      }));
      const totalScore = groups.reduce((sum, g) => sum + g.question_list.reduce((s, q) => s + q.ask_list.reduce((v, a) => v + (Number(a.score) || 0), 0), 0), 0);
      this.examEdit = {
        isNew: !row, examId: row?.id || 0, teaExamId: detail?.id || row?.id || 0,
        name: detail?.name || row?.name || '',
        examDate: date, startTime: begin, duration: Number(detail?.duration) || 60,
        catalogIds: catalogs.length ? catalogs : [Number(catalog.catalog_id) || 0].filter(id => id > 0),
        shareType: Number(detail?.share_type) === 2 ? 2 : 1,
        answerOpenType: Number(detail?.answer_open_type) || 1,
        answerOpenMax: 4,
        answerOpenMinutes: detail?.answer_open_time && Number(detail.answer_open_time) > 0 ? String(detail.answer_open_time) : '',
        scoreShowType: Number(detail?.score_show_type) === 2 ? 2 : 1,
        standardSet: Number(detail?.standard_set) === 1 ? 1 : 0,
        standardValue: detail?.standard_value ?? '',
        standardReward: detail?.standard_reward ?? '',
        standardField: 'value',
        correctType: Number(detail?.correction_type ?? detail?.correct_type) || 1,
        classes: targets, checkedClasses: receive, classCursor: 0,
        groups, totalScore, field: 'name', dirty: false,
      };
      this.message = `${row ? '编辑' : '新建'}考试「${this.examEdit.name || '未命名'}」 · Tab 切换字段 · 空格切换选项 · Esc 退出`;
    });
  }

  // 表单行：字段顺序与服务端 body 一致，方便逐项核对。
  taskEditFields() { return ['name', 'time', 'share', 'answerOpen', 'scoreShow', 'standard', 'correct', 'demand', 'classes', 'content', 'save']; }
  examEditFields() { return ['name', 'datetime', 'duration', 'share', 'answerOpen', 'scoreShow', 'standard', 'correct', 'catalog', 'classes', 'content', 'save']; }

  // 作业接收对象三档（网页 send_dialog）：1 按班级 / 2 按小组 / 3 按学生。
  // 勾选班级后在其下展开小组或学生；小组/学生行沿用 cls_id 归属。
  taskEditRows(edit = this.taskEdit) {
    const rows = [];
    if (!edit) return rows;
    const label = (name, grade) => grade && !String(name).startsWith(grade) ? `${grade}${name}` : String(name || grade || '');
    for (const cls of edit.classes || []) {
      rows.push({ kind: 'class', classId: cls.id, name: label(cls.name, cls.gradeName), checked: edit.checkedClasses.has(cls.id) });
      if (edit.receiveType === 1 || !edit.checkedClasses.has(cls.id)) continue;
      if (edit.receiveType === 2) {
        for (const group of cls.groups || []) rows.push({ kind: 'group', classId: cls.id, id: group.id, name: group.name, type: group.type, indent: 1, checked: edit.checkedGroups.has(`${cls.id}:${group.id}`) });
      } else {
        for (const stu of cls.students || []) rows.push({ kind: 'stu', classId: cls.id, id: stu.id, name: stu.name, indent: 1, checked: edit.checkedStudents.has(`${cls.id}:${stu.id}`) });
      }
    }
    return rows;
  }

  // 作业与考试表单共有选项：共享范围、答案开放、显示成绩、达标率、批改方式。
  // 返回 true 表示当前字段已由这里处理；Enter 统一跳到下一个字段。
  handleEditOptionField(edit, field, str, key, fields, idx) {
    const next = () => { edit.field = fields[(idx + 1) % fields.length]; return true; };
    if (field === 'share') {
      // 网页 share_list：1 仅自己可见 / 2 本校共享。
      if (str === ' ' || str === 's' || key.name === 'return' || key.name === 'enter') {
        edit.shareType = edit.shareType === 2 ? 1 : 2;
        this.message = `共享范围：${edit.shareType === 2 ? '本校共享' : '仅自己可见'}`;
      }
      return true;
    }
    if (field === 'answerOpen') {
      // 网页 answer_open_list：1 完成时 / 2 截止时 / 3 自定义分钟；考试另有 4 手动推送，自定义时填分钟。
      const max = edit.answerOpenMax || 4;
      if (key.name === 'up' || str === 'k') { edit.answerOpenType = edit.answerOpenType <= 1 ? max : edit.answerOpenType - 1; return true; }
      if (key.name === 'down' || str === 'j') { edit.answerOpenType = edit.answerOpenType >= max ? 1 : edit.answerOpenType + 1; return true; }
      if (/^[0-9]$/.test(str || '') && edit.answerOpenType === 3) {
        edit.answerOpenMinutes = `${edit.answerOpenMinutes || ''}${str}`.slice(-3);
        return true;
      }
      if (key.name === 'backspace') { edit.answerOpenMinutes = String(edit.answerOpenMinutes || '').slice(0, -1); return true; }
      if (key.name === 'return' || key.name === 'enter') return next();
      return true;
    }
    if (field === 'scoreShow') {
      if (str === ' ' || str === 's' || key.name === 'return' || key.name === 'enter') {
        edit.scoreShowType = edit.scoreShowType === 2 ? 1 : 2;
        this.message = `显示成绩：${edit.scoreShowType === 2 ? '答案开放后显示' : '立即显示'}`;
      }
      return true;
    }
    if (field === 'standard') {
      // 网页 standard_list：0 不设置达标率 / 1 设置；开启后填正确率与奖励分（1–100）。
      if (str === ' ') {
        edit.standardSet = edit.standardSet ? 0 : 1;
        this.message = edit.standardSet ? '已开启达标率，j/k 切换正确率与奖励分并输入数字' : '已关闭达标率';
        return true;
      }
      if (edit.standardSet) {
        if (key.name === 'up' || str === 'k') { edit.standardField = 'value'; return true; }
        if (key.name === 'down' || str === 'j') { edit.standardField = 'reward'; return true; }
        if (key.name === 'backspace') {
          if (edit.standardField === 'value') edit.standardValue = String(edit.standardValue ?? '').slice(0, -1);
          else edit.standardReward = String(edit.standardReward ?? '').slice(0, -1);
          return true;
        }
        if (/^[0-9]$/.test(str || '')) {
          const current = edit.standardField === 'value' ? edit.standardValue : edit.standardReward;
          const capped = Math.min(100, Number(`${current ?? ''}${str}`) || 0);
          if (edit.standardField === 'value') edit.standardValue = capped; else edit.standardReward = capped;
          return true;
        }
      }
      if (key.name === 'return' || key.name === 'enter') return next();
      return true;
    }
    if (field === 'correct') {
      // 网页 correct_list：1 老师批改 / 2 组长批改 / 3 学生互批。
      if (str === ' ' || str === 's' || key.name === 'down' || str === 'j') { edit.correctType = edit.correctType >= 3 ? 1 : edit.correctType + 1; return true; }
      if (key.name === 'up' || str === 'k') { edit.correctType = edit.correctType <= 1 ? 3 : edit.correctType - 1; return true; }
      if (key.name === 'return' || key.name === 'enter') return next();
      return true;
    }
    return false;
  }

  async handleTaskEdit(str, key = {}) {
    const edit = this.taskEdit;
    if (!edit) return true;
    // 子选择器优先接管：资源库、章节、成绩小问。
    if (this.editResourcePicker) return this.handleEditResourcePicker(str, key);
    if (this.editTargetPicker) return this.handleEditTargetPicker(str, key);
    if (this.scoreEditor) return this.handleScoreEditor(str, key);
    const fields = this.taskEditFields();
    const idx = fields.indexOf(edit.field);
    if (key.name === 'tab') { edit.field = fields[(idx + 1) % fields.length]; return true; }
    if (key.name === 'escape') { this.taskEdit = null; this.message = '已退出作业编辑'; return true; }
    if (key.name === 'left' || key.name === 'right') {
      edit.field = fields[(idx + (key.name === 'left' ? -1 : 1) + fields.length) % fields.length];
      return true;
    }
    if (edit.field === 'name') {
      if (key.name === 'backspace') { edit.name = edit.name.slice(0, -1); return true; }
      if (key.name === 'return' || key.name === 'enter') { edit.field = 'time'; return true; }
      if (str && !/[\u0000-\u001f]/.test(str)) { if ([...edit.name].length < 40) edit.name += str; return true; }
      return true;
    }
    if (edit.field === 'time') {
      const pick = () => edit.timeField || 'start';
      const value = () => pick() === 'start' ? edit.startTime : edit.endTime;
      if (str === '\t') return true;
      if (key.name === 'up' || key.name === 'down') { edit.timeField = pick() === 'start' ? 'end' : 'start'; return true; }
      if (str === 'j' || str === 'k') { edit.timeField = pick() === 'start' ? 'end' : 'start'; return true; }
      if (key.name === 'backspace') {
        if (pick() === 'start') edit.startTime = edit.startTime.slice(0, -1); else edit.endTime = edit.endTime.slice(0, -1);
        return true;
      }
      if (key.name === 'return' || key.name === 'enter') { edit.field = fields[(idx + 1) % fields.length]; return true; }
      if (/^[0-9: -]$/.test(str || '')) {
        const next = `${value()}${str}`;
        if (pick() === 'start') edit.startTime = next.slice(-16); else edit.endTime = next.slice(-16);
        return true;
      }
      return true;
    }
    if (this.handleEditOptionField(edit, edit.field, str, key, fields, idx)) return true;
    if (edit.field === 'demand') {
      if (key.name === 'backspace') { edit.demand = edit.demand.slice(0, -1); return true; }
      if (key.name === 'return' || key.name === 'enter') { edit.field = fields[(idx + 1) % fields.length]; return true; }
      if (str && !/[\u0000-\u001f]/.test(str)) { if ([...edit.demand].length < 100) edit.demand += str; return true; }
      return true;
    }
    if (edit.field === 'classes') {
      const rows = this.taskEditRows(edit);
      const cursor = Math.max(0, Math.min(edit.classCursor || 0, rows.length - 1));
      if (key.name === 'up' || str === 'k') { edit.classCursor = Math.max(0, cursor - 1); return true; }
      if (key.name === 'down' || str === 'j') { edit.classCursor = Math.min(Math.max(0, rows.length - 1), cursor + 1); return true; }
      if (str === 't') {
        edit.receiveType = edit.receiveType >= 3 ? 1 : edit.receiveType + 1;
        edit.classCursor = 0;
        this.message = `接收方式：按${({ 1: '班级', 2: '小组', 3: '学生' })[edit.receiveType]} · 空格勾选`;
        return true;
      }
      if (str === ' ' || str === 'x') {
        const row = rows[cursor];
        if (!row) return true;
        const toggle = (set, key2) => set.has(key2) ? set.delete(key2) : set.add(key2);
        if (row.kind === 'class') {
          if (str === 'x' || edit.checkedClasses.has(row.classId)) {
            edit.checkedClasses.delete(row.classId);
            [...edit.checkedGroups].forEach(item => item.startsWith(`${row.classId}:`) && edit.checkedGroups.delete(item));
            [...edit.checkedStudents].forEach(item => item.startsWith(`${row.classId}:`) && edit.checkedStudents.delete(item));
          } else edit.checkedClasses.add(row.classId);
        } else if (row.kind === 'group') toggle(edit.checkedGroups, `${row.classId}:${row.id}`);
        else toggle(edit.checkedStudents, `${row.classId}:${row.id}`);
        return true;
      }
      if (str === 'a') {
        const classes = rows.filter(row => row.kind === 'class');
        if (classes.every(row => edit.checkedClasses.has(row.classId))) {
          edit.checkedClasses.clear(); edit.checkedGroups.clear(); edit.checkedStudents.clear();
        } else classes.forEach(row => edit.checkedClasses.add(row.classId));
        return true;
      }
      if (key.name === 'return' || key.name === 'enter') { edit.field = 'content'; return true; }
      return true;
    }
    if (edit.field === 'content') {
      if (key.name === 'up' || str === 'k') { edit.contentCursor = Math.max(0, edit.contentCursor - 1); return true; }
      if (key.name === 'down' || str === 'j') { edit.contentCursor = Math.min(Math.max(0, edit.resources.length - 1), edit.contentCursor + 1); return true; }
      if (key.name === 'return' || key.name === 'enter' || str === 'o') {
        this.editResourcePicker = { owner: 'task', type: 2, items: [], index: 0, loaded: false };
        return this.loadEditResourcePicker();
      }
      if (str === 'x') {
        if (!edit.resources.length) { this.message = '内容为空'; return true; }
        edit.resources.splice(Math.max(0, Math.min(edit.contentCursor, edit.resources.length - 1)), 1);
        edit.contentCursor = 0;
        return true;
      }
      if (str === 's') { this.scoreEditor = { owner: 'task', groupIndex: 0, questionIndex: 0, askIndex: 0 }; return true; }
      if (str === 'v') {
        // 网页 score_set：0 不设置分值 / 1 自定义分值；开启后逐题填分，保存时下发 score。
        edit.scoreSet = edit.scoreSet ? 0 : 1;
        this.message = edit.scoreSet ? '已开启自定义分值，按 s 逐题填分' : '已关闭自定义分值，保存时题目分值置空';
        return true;
      }
      return true;
    }
    if (edit.field === 'save') {
      if (key.name === 'return' || key.name === 'enter' || str === 'y') return this.prepareTaskSave(edit);
      return true;
    }
    return true;
  }

  async handleExamEdit(str, key = {}) {
    const edit = this.examEdit;
    if (!edit) return true;
    if (this.editResourcePicker) return this.handleEditResourcePicker(str, key);
    if (this.editTargetPicker) return this.handleEditTargetPicker(str, key);
    if (this.scoreEditor) return this.handleScoreEditor(str, key);
    const fields = this.examEditFields();
    const idx = fields.indexOf(edit.field);
    if (key.name === 'tab') { edit.field = fields[(idx + 1) % fields.length]; return true; }
    if (key.name === 'escape') { this.examEdit = null; this.message = '已退出考试编辑'; return true; }
    if (key.name === 'left' || key.name === 'right') {
      edit.field = fields[(idx + (key.name === 'left' ? -1 : 1) + fields.length) % fields.length];
      return true;
    }
    if (edit.field === 'name') {
      if (key.name === 'backspace') { edit.name = edit.name.slice(0, -1); return true; }
      if (key.name === 'return' || key.name === 'enter') { edit.field = 'datetime'; return true; }
      if (str && !/[\u0000-\u001f]/.test(str)) { if ([...edit.name].length < 40) edit.name += str; return true; }
      return true;
    }
    if (edit.field === 'datetime') {
      if (str === 'j' || str === 'k') { edit.dateField = edit.dateField === 'start' ? 'date' : edit.dateField === 'date' ? 'start' : 'date'; return true; }
      const field = edit.dateField || 'date';
      const value = () => field === 'date' ? edit.examDate : field === 'start' ? edit.startTime : String(edit.duration);
      if (key.name === 'backspace') {
        if (field === 'date') edit.examDate = edit.examDate.slice(0, -1);
        else if (field === 'start') edit.startTime = edit.startTime.slice(0, -1);
        else edit.duration = Number(String(edit.duration).slice(0, -1)) || 0;
        return true;
      }
      if (key.name === 'return' || key.name === 'enter') { edit.field = 'duration'; return true; }
      if (/^[0-9: -]$/.test(str || '')) {
        if (field === 'date') edit.examDate = `${edit.examDate}${str}`.slice(-10);
        else if (field === 'start') edit.startTime = `${edit.startTime}${str}`.slice(-5);
        else edit.duration = Math.min(720, Number(`${edit.duration === 0 ? '' : edit.duration}${str}`) || 0);
        return true;
      }
      return true;
    }
    if (edit.field === 'duration') {
      if (key.name === 'backspace') { edit.duration = Number(String(edit.duration).slice(0, -1)) || 0; return true; }
      if (key.name === 'return' || key.name === 'enter') { edit.field = fields[(idx + 1) % fields.length]; return true; }
      if (/^[0-9]$/.test(str || '')) {
        edit.duration = Math.min(720, Number(`${edit.duration === 0 ? '' : edit.duration}${str}`) || 0);
        return true;
      }
      return true;
    }
    if (this.handleEditOptionField(edit, edit.field, str, key, fields, idx)) return true;
    if (edit.field === 'catalog') {
      // 网页 selectChapterList：考试必须关联至少一个章节，这里沿用当前教材章节。
      if (str === ' ' || key.name === 'return' || key.name === 'enter' || str === 's') {
        return this.operation(async () => {
          const catalog = await this.features.loadCurrentCatalog();
          const id = Number(catalog.catalog_id) || 0;
          if (!id) { this.message = '当前教材没有可用章节'; return true; }
          const exists = edit.catalogIds.includes(id);
          edit.catalogIds = exists ? edit.catalogIds.filter(item => item !== id) : [...edit.catalogIds, id];
          edit.catalogName = catalog.catalog_name || `章节 ${id}`;
          this.message = `关联章节已${exists ? '移除' : '加入'}：${edit.catalogName}（共 ${edit.catalogIds.length} 个）`;
          return true;
        });
      }
      return true;
    }
    if (edit.field === 'classes') {
      if (key.name === 'up' || str === 'k') { edit.classCursor = Math.max(0, edit.classCursor - 1); return true; }
      if (key.name === 'down' || str === 'j') { edit.classCursor = Math.min(edit.classes.length - 1, edit.classCursor + 1); return true; }
      if (str === ' ') {
        const cls = edit.classes[edit.classCursor];
        if (!cls) return true;
        edit.checkedClasses.has(cls.id) ? edit.checkedClasses.delete(cls.id) : edit.checkedClasses.add(cls.id);
        return true;
      }
      if (str === 'a') {
        if (edit.checkedClasses.size === edit.classes.length) edit.checkedClasses.clear();
        else edit.classes.forEach(cls => edit.checkedClasses.add(cls.id));
        return true;
      }
      if (key.name === 'return' || key.name === 'enter') { edit.field = 'content'; return true; }
      return true;
    }
    if (edit.field === 'content') {
      if (key.name === 'up' || str === 'k') { edit.contentCursor = Math.max(0, (edit.contentCursor ?? 0) - 1); return true; }
      if (key.name === 'down' || str === 'j') { edit.contentCursor = Math.min(Math.max(0, edit.groups.length - 1), (edit.contentCursor ?? 0) + 1); return true; }
      if (str === 's') { this.scoreEditor = { owner: 'exam', groupIndex: edit.contentCursor || 0, questionIndex: 0, askIndex: 0 }; return true; }
      if (str === 'x') {
        if (!edit.groups.length) { this.message = '还没有题目'; return true; }
        edit.groups.splice(Math.max(0, Math.min(edit.contentCursor || 0, edit.groups.length - 1)), 1);
        edit.contentCursor = 0;
        return true;
      }
      if (key.name === 'return' || key.name === 'enter' || str === 'o') {
        this.editResourcePicker = { owner: 'exam', type: 1, items: [], index: 0, loaded: false };
        return this.loadEditResourcePicker();
      }
      return true;
    }
    if (edit.field === 'save') {
      if (key.name === 'return' || key.name === 'enter' || str === 'y') return this.prepareExamSave(edit);
      return true;
    }
    return true;
  }

  // 资源库选择器：习题（type 1）带 ask_list，素材（type 2）直接加入。
  async loadEditResourcePicker() {
    const picker = this.editResourcePicker;
    return this.operation(async () => {
      const owner = picker.owner === 'task' ? this.taskEdit : this.examEdit;
      const catalogId = owner?.catalogId || owner?.catalogIds?.[0];
      const rows = await this.features.loadHandoutResources({ resourceType: picker.type, catalogId });
      picker.items = rows;
      picker.loaded = true;
      picker.index = 0;
      this.message = `资源库 · ${picker.type === 1 ? '习题' : '素材'} ${rows.length} 项 · 空格加入 · Tab 切换类型 · Esc 返回`;
    });
  }

  async handleEditResourcePicker(str, key = {}) {
    const picker = this.editResourcePicker;
    if (!picker) return true;
    const edit = picker.owner === 'task' ? this.taskEdit : this.examEdit;
    if (!edit) { this.editResourcePicker = null; return true; }
    if (key.name === 'escape') { this.editResourcePicker = null; this.message = '返回编辑表单'; return true; }
    if (key.name === 'tab') { picker.type = picker.type === 1 ? 2 : 1; return this.loadEditResourcePicker(); }
    if (key.name === 'up' || str === 'k') { picker.index = Math.max(0, picker.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { picker.index = Math.min(picker.items.length - 1, picker.index + 1); return true; }
    if (key.name === 'return' || key.name === 'enter' || str === ' ') {
      const item = picker.items[picker.index];
      if (!item) return true;
      return this.operation(async () => {
        let askList = [];
        if (picker.type === 1) {
          const [detail] = await this.features.loadQuestionAskLists([item.resource_id]);
          askList = (detail?.ask_list || []).map(ask => ({
            ask_id: Number(ask.ask_id ?? ask.id) || 0, score: '', fill_score: [], score_status: false,
          }));
        }
        const target = picker.owner === 'task' ? edit.resources : edit.groups;
        const identity = `${item.resource_type}-${item.resource_id}`;
        if (picker.owner === 'task') {
          const existing = edit.resources.findIndex(r => `${r.resource_type}-${r.resource_id}` === identity);
          if (existing >= 0) edit.resources.splice(existing, 1);
          else edit.resources.push({ resource_id: Number(item.resource_id), resource_type: Number(item.resource_type) || picker.type, name: item.name || item.display_name || '', ask_list: askList });
          this.message = `作业内容 ${edit.resources.length} 项`;
        } else {
          const existing = edit.groups.findIndex(g => (g.question_list || []).some(q => Number(q.id) === Number(item.resource_id)));
          if (existing >= 0) {
            edit.groups.splice(existing, 1);
          } else {
            // 网页按题型分组：同名题组已存在时并入，避免每题一个组。
            const name = item.q_type_name || item.name || '题目';
            const group = edit.groups.find(g => g.name === name);
            const question = { id: Number(item.resource_id), name: item.content || item.display_name || '', ask_list: askList };
            if (group) group.question_list.push(question);
            else edit.groups.push({ name, question_list: [question] });
          }
          this.message = `考试题目 ${edit.groups.reduce((n, g) => n + g.question_list.length, 0)} 题 · ${edit.groups.length} 组`;
        }
        return true;
      });
    }
    return true;
  }

  // 成绩编辑：作业按 resource_list 逐题；考试按 group_list 逐题。数字键填分，Enter 到下一小问。
  handleScoreEditor(str, key = {}) {
    const editor = this.scoreEditor;
    const edit = editor?.owner === 'task' ? this.taskEdit : this.examEdit;
    if (!editor || !edit) { this.scoreEditor = null; return true; }
    const items = editor.owner === 'task' ? edit.resources : edit.groups.flatMap(g => g.question_list);
    if (key.name === 'escape') { this.scoreEditor = null; return true; }
    const current = items[editor.questionIndex];
    const asks = current?.ask_list || [];
    if (key.name === 'return' || key.name === 'enter') {
      if (editor.askIndex + 1 < asks.length) editor.askIndex += 1;
      else if (editor.questionIndex + 1 < items.length) { editor.questionIndex += 1; editor.askIndex = 0; }
      else this.scoreEditor = null;
      return true;
    }
    if (key.name === 'left' || str === 'h') { editor.questionIndex = Math.max(0, editor.questionIndex - 1); editor.askIndex = 0; return true; }
    if (key.name === 'right' || str === 'l') { editor.questionIndex = Math.min(items.length - 1, editor.questionIndex + 1); editor.askIndex = 0; return true; }
    if (key.name === 'backspace') {
      const ask = asks[editor.askIndex];
      if (ask) ask.score = String(ask.score || '').slice(0, -1);
      return true;
    }
    if (/^[0-9.]$/.test(str || '')) {
      const ask = asks[editor.askIndex];
      if (ask) ask.score = String(ask.score || '') + str;
      return true;
    }
    return true;
  }

  // 通过年级/班级结构选择发送目标（保留网页的 cls_ids 语义，按班级提交）。
  handleEditTargetPicker(str, key = {}) {
    return true;
  }

  prepareTaskSave(edit) {
    if (!edit.dirty) edit.dirty = true;
    const clsIds = [...edit.checkedClasses];
    const classList = edit.classes.filter(cls => edit.checkedClasses.has(cls.id)).map(cls => ({ id: cls.id, name: cls.name }));
    // 小组/学生目标沿用网页 get_cls_data 的 {id,cls_id,type} / {id,cls_id}，并带上所属班级。
    const groupList = edit.receiveType === 2
      ? [...edit.checkedGroups].map(item => { const [clsId, id] = item.split(':').map(Number); return { id, cls_id: clsId, type: 1 }; })
      : [];
    const stuList = edit.receiveType === 3
      ? [...edit.checkedStudents].map(item => { const [clsId, id] = item.split(':').map(Number); return { id, cls_id: clsId }; })
      : [];
    this.confirmAction = {
      type: 'task-save',
      entry: {
        teaRsId: edit.isNew ? 0 : edit.rsId, taskId: edit.taskId,
        name: edit.name, catalogId: edit.catalogId, oldCatalogId: edit.oldCatalogId,
        startTime: edit.startTime, endTime: edit.endTime, shareType: edit.shareType,
        receiveType: edit.receiveType, selectClassList: classList, clsIds, groupList, stuList,
        answerOpenType: edit.answerOpenType, answerOpenTime: edit.answerOpenType === 3 ? edit.answerOpenMinutes : 0,
        scoreShowType: edit.scoreShowType, standardSet: edit.standardSet,
        standardValue: edit.standardValue, standardReward: edit.standardReward,
        scoreSet: edit.scoreSet ? 1 : 0, correctType: edit.correctType, demand: edit.demand,
        resources: edit.resources, taskType: 1,
      },
    };
    const target = edit.receiveType === 1 ? `${clsIds.length} 个班级` : edit.receiveType === 2 ? `${groupList.length} 个小组` : `${stuList.length} 名学生`;
    this.message = `确认${edit.isNew ? '创建' : '保存'}作业「${edit.name}」并发送给 ${target}？按 y 确认 / n 取消`;
    return true;
  }

  prepareExamSave(edit) {
    const receiveClass = [...edit.checkedClasses];
    this.confirmAction = {
      type: 'exam-save',
      entry: {
        teaExamId: edit.isNew ? 0 : edit.teaExamId, examId: edit.examId,
        name: edit.name, examDate: edit.examDate, startTime: edit.startTime, duration: edit.duration,
        catalogIds: edit.catalogIds, receiveClass, shareType: edit.shareType, correctType: edit.correctType,
        answerOpenType: edit.answerOpenType, answerOpenTime: edit.answerOpenType === 3 ? edit.answerOpenMinutes : 0,
        scoreShowType: edit.scoreShowType, standardSet: edit.standardSet,
        standardValue: edit.standardValue, standardReward: edit.standardReward,
        groups: edit.groups,
      },
    };
    this.message = `确认${edit.isNew ? '创建' : '保存'}考试「${edit.name}」并发送给 ${receiveClass.length} 个班级？按 y 确认 / n 取消`;
    return true;
  }

  // ===== 作业列表操作（网页 task_index 卡片）=====
  // Enter 看详情 / n 新建 / e 编辑 / p 发布 / x 结果 / d 删除 / s 分享 / m 移动 / u 催交 / c 章节 / v 状态。
  async handleTaskBrowse(str, key, rows = this.browseRows) {
    const row = rows[this.browseIndex];
    if (key.name === 'return' || key.name === 'enter') {
      if (!row) { this.message = '请先选择作业'; return true; }
      return this.operation(async () => {
        const detail = await this.features.loadTaskDetail({ taskId: row.id, classId: row.class_id, isFilter: 0 });
        this.taskDetail = { row, detail };
        this.message = `作业「${row.name}」详情已读取 · p 发布 · Esc 返回`;
      });
    }
    if (str === 'n') return this.openTaskEditor(null);
    if (str === 'e') {
      if (!row) { this.message = '请先选择作业'; return true; }
      // 网页“修改”仅在未发布时出现；已发布作业仍可编辑，服务端按 tea_rs_id 回填。
      return this.openTaskEditor(row);
    }
    if (str === 'p') {
      if (!row) { this.message = '请先选择作业'; return true; }
      if (!this.live) { this.message = '测试模式不能发布作业'; return true; }
      return this.openPublishPicker(row, 'task');
    }
    if (str === 'x') {
      if (!row) { this.message = '请先选择作业'; return true; }
      return this.openObjectResult(row, 'task');
    }
    if (str === 'd') {
      if (!row) { this.message = '请先选择作业'; return true; }
      this.confirmAction = { type: 'task-delete', taskId: row.id, classId: row.class_id, clsIds: (row.cls_list || []).map(c => c.id) };
      this.message = `确认删除作业「${row.name}」？学生将无法查看该作业，按 y 确认 / n 取消`;
      return true;
    }
    if (str === 's') {
      if (!row) { this.message = '请先选择作业'; return true; }
      if (!this.live) { this.message = '测试模式不能分享作业'; return true; }
      return this.openHandoutSharePicker({ ...row, rs_id: row.rs_id, name: row.name }, 4);
    }
    if (str === 'm') {
      if (!row) { this.message = '请先选择作业'; return true; }
      return this.openMovePicker(row, 'task');
    }
    if (str === 'k') {
      if (!row) { this.message = '请先选择作业'; return true; }
      return this.openCorrection(row, 'task');
    }
    if (str === 'u') {
      // 网页仅对已发布且未交齐（send_status=1 且 stu_num<total_num）显示催交。
      if (!row) { this.message = '请先选择作业'; return true; }
      if (Number(row.send_status) !== 1) { this.message = '仅已发布的作业可催交'; return true; }
      if (Number(row.stu_num) >= Number(row.total_num)) { this.message = '该班级学生已全部提交，无需催交'; return true; }
      this.confirmAction = { type: 'task-urge', params: { classId: row.class_id, taskId: row.id, taskName: row.name, taskType: row.task_type } };
      this.message = `确认向「${row.class_name || '班级'}」催交作业「${row.name}」？已交 ${row.stu_num}/${row.total_num}，按 y 确认 / n 取消`;
      return true;
    }
    return true;
  }

  async openTaskChapterPicker() {
    if (!this.live) { this.message = '测试模式不能切换章节'; return true; }
    return this.operation(async () => {
      const f = this.features;
      const catalog = await f.loadCurrentCatalog();
      const bookId = Number(catalog.book_id || catalog.id) || 0;
      const list = await f.loadBookCatalog(bookId);
      this.taskChapterPicker = {
        items: [{ id: 0, name: '全部章节' }, ...list.filter(item => Number(item.is_node) === 1)],
        index: 0,
      };
      this.message = `作业章节 · ${this.taskChapterPicker.items.length} 项 · ↑↓ 移动 · Enter 应用 · Esc 取消`;
    });
  }

  handleTaskChapterPicker(str, key = {}) {
    const picker = this.taskChapterPicker;
    if (key.name === 'escape' || str === 'b') { this.taskChapterPicker = null; this.message = '已取消章节选择'; return true; }
    if (key.name === 'down' || str === 'j') { picker.index = Math.min(picker.items.length - 1, picker.index + 1); return true; }
    if (key.name === 'up' || str === 'k') { picker.index = Math.max(0, picker.index - 1); return true; }
    if (key.name === 'return' || key.name === 'enter') {
      const item = picker.items[picker.index];
      this.taskChapterPicker = null;
      this.taskCatalogId = Number(item?.id) || 0;
      this.taskCatalogName = item?.name || '全部章节';
      this.taskPage = 1;
      return this.loadBrowsePage();
    }
    return true;
  }

  handleTaskDetail(str, key = {}) {
    const view = this.taskDetail;
    if (!view) return true;
    if (key.name === 'escape' || str === 'b') { this.taskDetail = null; this.message = '返回作业列表'; return true; }
    if (str === 'p') return this.openPublishPicker(view.row, 'task');
    if (str === 'x') return this.openObjectResult(view.row, 'task');
    if (str === 'k') return this.openCorrection(view.row, 'task');
    if (str === 'e') return this.openTaskEditor(view.row);
    return true;
  }

  // ===== 考试列表操作（网页 exam_index 卡片）=====
  // Enter 详情 / p 发布 / x 结果 / d 删除 / s 分享 / m 移动 / f 视图 / v 状态。
  async handleExamBrowse(str, key, rows = this.browseRows) {
    const row = rows[this.browseIndex];
    if (key.name === 'return' || key.name === 'enter') {
      if (!row) { this.message = '请先选择考试'; return true; }
      return this.operation(async () => {
        const detail = await this.features.loadExamDetail(row.id);
        this.examDetail = { row, detail };
        this.message = `考试「${row.name}」详情已读取 · p 发布 · Esc 返回`;
      });
    }
    if (str === 'n') return this.openExamEditor(null);
    if (str === 'e') {
      if (!row) { this.message = '请先选择考试'; return true; }
      return this.openExamEditor(row);
    }
    if (str === 'p') {
      if (!row) { this.message = '请先选择考试'; return true; }
      if (!this.live) { this.message = '测试模式不能发布考试'; return true; }
      return this.openPublishPicker(row, 'exam');
    }
    if (str === 'x') {
      if (!row) { this.message = '请先选择考试'; return true; }
      return this.openObjectResult(row, 'exam');
    }
    if (str === 'd') {
      if (!row) { this.message = '请先选择考试'; return true; }
      this.confirmAction = { type: 'exam-delete', examId: row.id, classId: row.class_id || 0 };
      this.message = `确认删除考试「${row.name}」？此操作不可撤销，按 y 确认 / n 取消`;
      return true;
    }
    if (str === 's') {
      if (!row) { this.message = '请先选择考试'; return true; }
      if (!this.live) { this.message = '测试模式不能分享考试'; return true; }
      return this.openHandoutSharePicker({ ...row, rs_id: row.exam_id ?? row.id, name: row.name }, 5);
    }
    if (str === 'm') {
      if (!row) { this.message = '请先选择考试'; return true; }
      return this.openMovePicker(row, 'exam');
    }
    if (str === 'k') {
      if (!row) { this.message = '请先选择考试'; return true; }
      return this.openCorrection(row, 'exam');
    }
    if (str === 'o') {
      // 网页考试卡片收藏：COMMON_COLLECT_TOGGLE，resource_id 取 exam_id、resource_type 5。
      if (!row) { this.message = '请先选择考试'; return true; }
      if (!this.live) { this.message = '测试模式不能收藏考试'; return true; }
      const examId = row.exam_id ?? row.id;
      const collect = Number(row.is_collection) === 1 ? 0 : 1;
      return this.operation(async () => {
        await this.features.toggleExamCollection({ examId, collect });
        row.is_collection = collect;
        this.message = `考试「${row.name}」已${collect ? '收藏' : '取消收藏'}`;
      });
    }
    if (str === 't') {
      // 网页“通知”：短信提醒发卷人试卷批改完成，仅在批改完成时可用。
      if (!row) { this.message = '请先选择考试'; return true; }
      if (Number(row.correct_status) !== 2) { this.message = '仅批改完成的考试可通知发卷人'; return true; }
      if (!this.live) { this.message = '测试模式不能发送通知'; return true; }
      const clsName = (row.correct_info || []).map(c => c.cls_name).filter(Boolean).join('、') || row.class_name || '';
      this.confirmAction = { type: 'exam-notice', params: { examId: row.id, name: row.name, clsName } };
      this.message = `确认短信通知「${clsName}」的发卷人试卷批改完成？按 y 确认 / n 取消`;
      return true;
    }
    return true;
  }

  handleExamDetail(str, key = {}) {
    const view = this.examDetail;
    if (!view) return true;
    if (key.name === 'escape' || str === 'b') { this.examDetail = null; this.message = '返回考试列表'; return true; }
    if (str === 'p') return this.openPublishPicker(view.row, 'exam');
    if (str === 'x') return this.openObjectResult(view.row, 'exam');
    if (str === 'k') return this.openCorrection(view.row, 'exam');
    if (str === 'e') return this.openExamEditor(view.row);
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

  // 切换页面或返回列表时清空所有浏览页覆盖层与表单，避免跨页残留。
  clearHandoutFlow() {
    this.handoutEdit = null;
    this.handoutDetail = null;
    this.handoutChapterPicker = null;
    this.handoutSendPicker = null;
    this.handoutCatalogDialog = null;
    this.handoutSharePicker = null;
    this.handoutResultView = null;
    this.taskChapterPicker = null;
    this.taskDetail = null;
    this.examDetail = null;
    this.objectResultView = null;
    this.publishPicker = null;
    this.moveChapterPicker = null;
    this.correctionView = null;
    this.smartPushBookPicker = null;
    this.smartPushResult = null;
    this.smartPushStudent = null;
    this.smartPushCorrection = null;
    this.smartPushDateInput = null;
    this.taskEdit = null;
    this.examEdit = null;
    this.editResourcePicker = null;
    this.editTargetPicker = null;
    this.scoreEditor = null;
  }

  get browseOverlayOpen() {
    return Boolean(this.handoutEdit || this.handoutDetail || this.handoutChapterPicker || this.handoutSendPicker
      || this.handoutCatalogDialog || this.handoutSharePicker || this.handoutResultView
      || this.taskChapterPicker || this.taskDetail || this.examDetail || this.objectResultView || this.publishPicker
      || this.moveChapterPicker || this.correctionView
      || this.taskEdit || this.examEdit || this.editResourcePicker || this.scoreEditor
      || this.moralEdit || this.moralTemplateEdit || this.moralSettingsEdit
      || this.moralEvaluateEdit || this.moralEvaluateDetail || this.moralEvaluateClassDetail
      || this.moralEvaluateExport || this.recordedDetail || this.recordedFilterPicker
      || this.recordedUploadForm || this.recordedUploadPanel
      || this.lessonAnalysisFilters || this.lessonAnalysisReport || this.lessonAnalysisToolView
      || this.lessonAnalysisScorePicker || this.lessonAnalysisScoreDetailView
      || this.studyFilters || this.studyChapterPicker || this.studyStudentPicker || this.studyKnowledgeDetail
      || this.studyScoreClass || this.studyScoreObject || this.studyScoreStudent || this.studyWorkDetail
      || this.studyHistoryFilters || this.studyHistoryStudentPicker || this.studyHistoryBookPicker
      || this.studyHistoryChapterPicker || this.studyHistoryQuestion
      || this.smartPushBookPicker || this.smartPushResult || this.smartPushStudent
      || this.smartPushCorrection || this.smartPushDateInput !== null);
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
  // objectType 3 讲义 / 4 作业 / 5 考试，对应网页三个分享入口。
  async openHandoutSharePicker(row, objectType = 3) {
    if (!this.live) { this.message = '测试模式不能分享资源'; return true; }
    if (!row) { this.message = '请先选择要分享的资源'; return true; }
    return this.operation(async () => {
      const grades = await this.features.loadShareTeachers();
      const rows = [];
      for (const grade of grades) {
        rows.push({ kind: 'grade', id: grade.id, name: grade.name || `年级 ${grade.id}` });
        for (const teacher of grade.teachers) rows.push({ kind: 'teacher', id: teacher.id, name: teacher.name || `老师 ${teacher.id}`, gradeName: grade.name, indent: 1 });
      }
      this.handoutSharePicker = {
        resourceId: row.rs_id ?? row.tea_handouts_id ?? row.id, handoutName: row.name || '',
        objectType, rows, index: 0, checked: new Set(),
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
      this.confirmAction = { type: 'handout-share', params: { resourceId: picker.resourceId, objectType: picker.objectType || 3, teacherIds: [...picker.checked] } };
      this.message = `确认将「${picker.handoutName}」分享给 ${names.slice(0, 3).join('、')}${names.length > 3 ? ` 等 ${names.length} 位` : ''}？按 y 确认 / n 取消`;
      return true;
    }
    return true;
  }

  // ===== 发布作业 / 考试（网页 publish-remind）=====
  // 作业：未到发布时间可“定时发布”或“立即发布”，否则只能立即发布。
  // 考试：未开始为 send_type 1（定时），进行中为 2（立即）；未设置时间按立即处理；已结束禁止发布。
  async openPublishPicker(row, kind) {
    if (!row) { this.message = '请先选择资源'; return true; }
    return this.operation(async () => {
      const now = await this.features.loadServerTime();
      const begin = row.start_time || row.begin_time || row.begin || '';
      const end = row.end_time || row.end || '';
      const status = FeatureStore.publishStatus(now, begin, end);
      const timed = Boolean(begin && end);
      if (kind === 'exam' && status === 2) {
        this.message = '考试已结束，请修改考试时间后再发布';
        return;
      }
      const options = kind === 'task'
        ? [{ sendType: 2, label: '立即发布' }, ...(status === 0 ? [{ sendType: 1, label: '定时发布' }] : [])]
        : [{ sendType: timed && status === 0 ? 1 : 2, label: '立即发布' }];
      const label = timed ? ({ 0: '未开始', 1: '进行中', 2: '已结束' }[status] || '状态未知') : '未设置时间';
      this.publishPicker = {
        kind, objectId: kind === 'task' ? row.id : (row.exam_id ?? row.id),
        name: row.name || '', status, begin, end, options, index: 0,
      };
      this.message = `发布${kind === 'task' ? '作业' : '考试'}「${row.name}」 · ${label} · ${begin || '-'} ~ ${end || '-'} · ↑↓ 选择方式 · Enter 确认 · Esc 取消`;
    });
  }

  handlePublishPicker(str, key = {}) {
    const picker = this.publishPicker;
    if (!picker) return true;
    if (key.name === 'escape' || str === 'b') { this.publishPicker = null; this.message = '已取消发布'; return true; }
    if (key.name === 'up' || str === 'k') { picker.index = Math.max(0, picker.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { picker.index = Math.min(picker.options.length - 1, picker.index + 1); return true; }
    if (key.name === 'return' || key.name === 'enter') {
      const option = picker.options[picker.index];
      if (!option) return true;
      const type = picker.kind === 'task' ? 'task-publish' : 'exam-publish';
      const params = { objectId: picker.objectId, sendType: option.sendType, name: picker.name };
      this.publishPicker = null;
      this.confirmAction = { type, params };
      this.message = `确认${option.label}「${picker.name}」？发布后学生可见，按 y 确认 / n 取消`;
      return true;
    }
    return true;
  }

  // ===== 作业 / 考试结果（网页 rs_result）=====
  // 班级列表：作业用 rs_id，考试用 exam_id；结果用班级返回的 object_id。
  async fetchObjectResult(view) {
    const cls = view.classes[view.classIndex];
    try {
      view.result = await this.features.loadObjectResults({ objectId: cls.objectId, objectType: view.objectType, classId: cls.id });
      view.empty = false;
    } catch (error) {
      if (!/无答题记录/.test(error.message)) throw error;
      view.result = { stu_list: [], summary: {} };
      view.empty = true;
    }
    if (view.mode === 'questions') {
      try {
        view.questions = await this.features.loadObjectQuestions({ objectId: cls.objectId, objectType: view.objectType, classId: cls.id });
      } catch (error) {
        if (!/开小差/.test(error.message)) throw error;
        view.questions = { q_list: [] };
      }
    }
  }

  async openObjectResult(row, kind) {
    if (!this.live) { this.message = '测试模式不能查看结果'; return true; }
    if (!row) { this.message = '请先选择资源'; return true; }
    return this.operation(async () => {
      const objectType = kind === 'task' ? 1 : 2;
      const lookupId = kind === 'task' ? (row.rs_id ?? row.id) : (row.exam_id ?? row.id);
      const classes = await this.features.loadObjectResultClasses({ objectId: lookupId, objectType });
      this.objectResultView = {
        kind, objectType, name: row.name || '', classes: classes.map(cls => ({
          id: Number(cls.id),
          objectId: Number(cls.object_id) || lookupId,
          name: cls.grade_name && !String(cls.name || '').startsWith(cls.grade_name) ? `${cls.grade_name}${cls.name || ''}` : (cls.name || `班级 ${cls.id}`),
        })), classIndex: 0, index: 0, result: null, questions: null, mode: 'students', empty: false,
      };
      if (!this.objectResultView.classes.length) { this.message = '该资源还没有可查看的班级'; return true; }
      await this.fetchObjectResult(this.objectResultView);
      const view = this.objectResultView;
      const students = view.result.stu_list || [];
      this.message = `「${view.name}」· ${view.classes[0].name} · ${view.empty ? '无答题记录' : `${students.length} 名学生`} · Tab 切换班级 · q 题目 · Esc 返回`;
    });
  }

  async handleObjectResult(str, key = {}) {
    const view = this.objectResultView;
    if (!view) return true;
    const students = view.result?.stu_list || [];
    if (key.name === 'escape' || str === 'b') { this.objectResultView = null; this.message = '已关闭结果'; return true; }
    if (key.name === 'tab' && view.classes.length > 1) {
      view.classIndex = (view.classIndex + 1) % view.classes.length;
      view.index = 0;
      return this.operation(async () => {
        await this.fetchObjectResult(view);
        this.message = `${view.name} · ${view.classes[view.classIndex].name} · ${view.empty ? '无答题记录' : `${(view.result.stu_list || []).length} 名学生`}`;
      });
    }
    if (str === 'q') {
      view.mode = view.mode === 'students' ? 'questions' : 'students';
      view.index = 0;
      return this.operation(async () => {
        await this.fetchObjectResult(view);
        this.message = view.mode === 'questions' ? `题目正确率 ${(view.questions?.q_list || []).length} 题` : `${view.classes[view.classIndex].name} · ${(view.result.stu_list || []).length} 名学生`;
      });
    }
    const length = view.mode === 'questions' ? (view.questions?.q_list || []).length : students.length;
    if (key.name === 'down' || str === 'j') { view.index = Math.min(Math.max(0, length - 1), view.index + 1); return true; }
    if (key.name === 'up' || str === 'k') { view.index = Math.max(0, view.index - 1); return true; }
    if (str === 'r') return this.operation(async () => {
      await this.fetchObjectResult(view);
      this.message = `结果已刷新 · ${view.classes[view.classIndex].name}`;
    });
    return true;
  }

  // ===== 阅卷列表（网页 correct_list 只读视图）=====
  // 作业与考试各自走 correction 读取接口；班级取自 object/class/list。
  async openCorrection(row, kind) {
    if (!this.live) { this.message = '测试模式不能查看批改数据'; return true; }
    if (!row) { this.message = '请先选择资源'; return true; }
    return this.operation(async () => {
      const objectType = kind === 'task' ? 1 : 2;
      const lookupId = kind === 'task' ? (row.rs_id ?? row.id) : (row.exam_id ?? row.id);
      const classes = await this.features.loadObjectResultClasses({ objectId: lookupId, objectType });
      const view = {
        kind, objectType, name: row.name || '',
        taskId: row.id, examId: row.exam_id ?? row.id,
        classes: classes.map(cls => ({
          id: Number(cls.id),
          name: cls.grade_name && !String(cls.name || '').startsWith(cls.grade_name) ? `${cls.grade_name}${cls.name || ''}` : (cls.name || `班级 ${cls.id}`),
        })), classIndex: 0, index: 0, data: null, questions: [],
      };
      await this.fetchCorrection(view);
      this.correctionView = view;
      const cls = view.classes[view.classIndex];
      this.message = `「${view.name}」批改 · ${cls?.name || '-'} · ${view.questions.length} 道题 · Tab 切换班级 · r 刷新 · Esc 返回`;
    });
  }

  async fetchCorrection(view) {
    const cls = view.classes[view.classIndex];
    view.data = view.kind === 'task'
      ? await this.features.loadTaskCorrection({ taskId: view.taskId, receiveType: 1, classId: cls?.id || 0 })
      : await this.features.loadExamCorrection({ examId: view.examId, classId: cls?.id || 0 });
    view.questions = view.data?.q_list || [];
  }

  async handleCorrectionView(str, key = {}) {
    const view = this.correctionView;
    if (!view) return true;
    if (key.name === 'escape' || str === 'b') { this.correctionView = null; this.message = '已关闭阅卷列表'; return true; }
    if (key.name === 'tab' && view.classes.length > 1) {
      view.classIndex = (view.classIndex + 1) % view.classes.length;
      view.index = 0;
      return this.operation(async () => {
        await this.fetchCorrection(view);
        this.message = `${view.name} · ${view.classes[view.classIndex].name} · ${view.questions.length} 道题`;
      });
    }
    if (key.name === 'down' || str === 'j') { view.index = Math.min(Math.max(0, view.questions.length - 1), view.index + 1); return true; }
    if (key.name === 'up' || str === 'k') { view.index = Math.max(0, view.index - 1); return true; }
    if (str === 'r') return this.operation(async () => {
      await this.fetchCorrection(view);
      this.message = `批改数据已刷新 · ${view.classes[view.classIndex].name} · ${view.questions.length} 道题`;
    });
    return true;
  }

  // ===== 移动作业 / 考试到教材章节（网页 COMMON_MOVE_OBJECT_INFO）=====
  // 作业 object_type 2、考试 3；只列当前教材的可选章节节点。
  async openMovePicker(row, kind) {
    if (!this.live) { this.message = '测试模式不能移动资源'; return true; }
    return this.operation(async () => {
      const f = this.features;
      const catalog = f.currentCatalog || await f.loadCurrentCatalog();
      const bookId = Number(catalog.book_id || catalog.id) || 0;
      const list = await f.loadBookCatalog(bookId);
      this.moveChapterPicker = {
        kind, objectId: kind === 'task' ? row.id : (row.exam_id ?? row.id), name: row.name || '',
        bookName: catalog.book_name || '当前教材',
        items: list.filter(item => Number(item.is_node) === 1).map(item => ({ id: Number(item.id), name: item.name || `章节 ${item.id}` })),
        index: 0,
      };
      this.message = `移动「${row.name}」到章节 · ${this.moveChapterPicker.bookName} · ${this.moveChapterPicker.items.length} 个章节 · ↑↓ 选择 · Enter 确认 · Esc 取消`;
    });
  }

  async handleMovePicker(str, key = {}) {
    const picker = this.moveChapterPicker;
    if (!picker) return true;
    if (key.name === 'escape' || str === 'b') { this.moveChapterPicker = null; this.message = '已取消移动'; return true; }
    if (key.name === 'up' || str === 'k') { picker.index = Math.max(0, picker.index - 1); return true; }
    if (key.name === 'down' || str === 'j') { picker.index = Math.min(picker.items.length - 1, picker.index + 1); return true; }
    if (key.name === 'return' || key.name === 'enter') {
      const chapter = picker.items[picker.index];
      if (!chapter) { this.message = '该教材暂无章节节点'; return true; }
      this.moveChapterPicker = null;
      this.confirmAction = {
        type: picker.kind === 'task' ? 'task-move' : 'exam-move',
        params: { objectId: picker.objectId, objectType: picker.kind === 'task' ? 2 : 3, catalogIds: [chapter.id], name: picker.name, chapterName: chapter.name },
      };
      this.message = `确认将「${picker.name}」移动到「${chapter.name}」？按 y 确认 / n 取消`;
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

  currentHandoutPreviewUrl() {
    const detail = this.features?.classroomHandoutDetail;
    return (detail?.q_list || []).find(item => Number(item.resource_type) === 2 && item.file_url)?.file_url || '';
  }

  copyText(value) {
    const command = process.platform === 'darwin' ? ['pbcopy', []] : process.platform === 'win32' ? ['clip', []] : ['xclip', ['-selection', 'clipboard']];
    const child = require('node:child_process').spawn(command[0], command[1]);
    let failed = false;
    child.on('error', () => { failed = true; this.message = '无法访问系统剪贴板，请手动复制界面中的链接'; this.onChange(); });
    child.on('close', code => { if (code !== 0 && !failed) { this.message = '无法访问系统剪贴板，请手动复制界面中的链接'; this.onChange(); } });
    child.stdin.end(value);
    this.message = '正在复制预览链接…';
  }

  // 课堂工作台：s 学生名册 / c 课堂内容；内容子页 Tab 切换讲义/作业/考试/权限。
  async handleClassroomWorkspace(str, key = {}) {
    if (this.classroomPhotoPathInput !== null) {
      if (this.page !== 'features' || this.featurePage !== 'classroom' || this.classroomView !== 'live') { this.classroomPhotoPathInput = null; return true; }
      if (key.name === 'escape') { this.classroomPhotoPathInput = null; this.message = '已取消拍照作答'; }
      else if (key.name === 'return' || key.name === 'enter') {
        const filePath = this.classroomPhotoPathInput.trim(); this.classroomPhotoPathInput = null;
        if (!filePath) this.message = '图片路径不能为空';
        else return this.operation(async () => {
          this.classroomActionBusy = true;
          try {
            const imageOssUrl = await this.features.uploadPhotoAnswerFile(filePath);
            const created = await this.features.createPhotoAnswer(this.features.classroomInfo.lesson_id, imageOssUrl, 6);
            await this.startClassroomTool('photo', Number(created.object_id), 5);
          } finally { this.classroomActionBusy = false; }
        });
      } else if (key.name === 'backspace') this.classroomPhotoPathInput = this.classroomPhotoPathInput.slice(0, -1);
      else if (str && str.length === 1 && !/[\x00-\x1f\x7f]/.test(str) && this.classroomPhotoPathInput.length < 1024) this.classroomPhotoPathInput += str;
      return true;
    }
    const rows = this.featureRows;
    const active = this.features.classroomLive.active;
    if (this.classroomView === 'live' && str === 'o') {
      if (!this.live) { this.message = '测试模式不能上传课堂照片'; return true; }
      if (this.classroomActionBusy || active) { this.message = '当前已有课堂互动操作'; return true; }
      this.classroomPhotoPathInput = '';
      this.message = '输入 PNG 图片路径 · Enter 上传并发起拍照作答 · Esc 取消';
      return true;
    }
    if (this.classroomView === 'handout-detail' && str === 'c') {
      const url = this.features.classroomPreviewToken?.weboffice_url || this.currentHandoutPreviewUrl();
      if (!url) this.message = '当前讲义没有可复制的预览链接';
      else this.copyText(url);
      return true;
    }
    if (['1', '2'].includes(str)) {
      if (this.classroomView === 'live' && active && ['race', 'roll'].includes(active.kind) && active.studentId) {
        this.confirmAction = { type: 'classroom-tool-grade', score: Number(str), studentId: active.studentId, objectId: active.objectId, objectType: active.kind === 'race' ? 5 : 6 };
        this.message = `确认给 ${active.studentName || '学生'} ${str} 分？按 y 确认 / n 取消`;
        return true;
      }
      if (this.classroomView === 'live' && active?.kind === 'quick') {
        const answers = this.features.classroomLive.results?.result_list || [];
        const chosen = answers[this.featureIndex];
        const studentId = Number(chosen?.stu_list?.[0]?.stu_id || chosen?.stu_list?.[0]?.id);
        if (!studentId) { this.message = '当前选项没有可评分学生，请在答题明细中选择学生'; return true; }
        this.confirmAction = { type: 'classroom-tool-grade', score: Number(str), studentId, objectId: active.objectId, objectType: 6 };
        this.message = `确认给快速作答学生 ${str} 分？按 y 确认 / n 取消`;
        return true;
      }
      if (this.classroomView === 'students' && this.classroomScoreSelection.size) {
        const ids = [...this.classroomScoreSelection];
        this.confirmAction = { type: 'classroom-grade', ids, score: Number(str) };
        this.message = `确认给 ${ids.length} 名学生 ${str} 分？按 y 确认 / n 取消`;
        return true;
      }
    }
    if (str === 's') { this.classroomView = 'students'; this.featureIndex = 0; this.message = '学生在线名册'; return true; }
    if (str === 'c') { this.classroomView = 'content'; this.featureIndex = 0; this.message = '课堂内容 · Tab 切换讲义/作业/考试/权限'; return true; }
    if (str === 'l' && this.classroomView !== 'analysis') { this.classroomView = 'live'; this.featureIndex = 0; this.message = '课中互动 · p 点名 z 抢答 v 快速作答 m 排名'; return true; }
    if (str === 'i' && this.classroomView === 'live') return this.operation(async () => { const permission = this.features.classroomPermissions.find(item => Number(item.id) === 10); if (!permission || Number(permission.status) !== 1) { this.message = '学校尚未开通教学工具'; return; } await this.features.loadClassroomTools(); this.classroomView = 'live'; this.message = `教学工具目录已读取：${this.features.classroomLive.tools.length} 项`; });
    if (str === 'g' && this.classroomView === 'live') { this.confirmAction = { type: 'classroom-assistant' }; this.message = `确认${this.features.classroomLive.aiActive ? '结束' : '开启'}吉仔助手？按 y 确认 / n 取消`; return true; }
    if (str === 'A' || (str === 'l' && this.classroomView === 'analysis')) { this.classroomView = 'analysis'; this.classroomAnalysisTab ||= 'participation'; this.classroomAnalysisPage ||= 0; this.message = this.features.classroomLive.analysis ? '最近一次课堂分析' : '暂无课堂分析，请按 a 生成'; return true; }
    if (['<', '>'].includes(str) || (str === 't' && this.classroomView !== 'live')) {
      const current = new Date(`${this.features.classroomDate || this.features.classroomInfo?.date_time || new Date().toISOString().slice(0, 10)}T12:00:00Z`);
      if (str === 't') current.setTime(Date.now());
      else current.setUTCDate(current.getUTCDate() + (str === '>' ? 1 : -1));
      const date = current.toISOString().slice(0, 10);
      return this.operation(async () => {
        await this.features.loadClassroomDate(date);
        this.classroomView = this.classroomView === 'analysis' ? 'students' : this.classroomView;
        this.featureIndex = 0;
        this.message = `课堂回看日期：${this.features.classroomDate}`;
      });
    }
    if (str === 'm') return this.operation(async () => { await this.features.loadClassroomRank(this.features.classroomInfo?.lesson_id); this.classroomView = 'live'; this.classroomViewMode = 'ranking'; this.message = `课堂排名已更新：${this.features.classroomLive.ranking.length} 人`; });
    if (this.classroomView === 'live' && this.features.classroomLive.tools.length && (key.name === 'return' || key.name === 'enter')) {
      const tool = this.features.classroomLive.tools[this.featureIndex];
      if (!tool?.file_url) { this.message = '选中的教学工具没有可打开的链接'; return true; }
      try {
        const parsed = new URL(tool.file_url);
        if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('教学工具链接协议不安全');
        this.openExternal(parsed.toString());
        this.message = `已请求浏览器打开教学工具：${tool.name || tool.subject_name}`;
      } catch (error) { this.message = `教学工具链接无法打开：${error.message}`; }
      return true;
    }
    if (this.classroomView === 'live' && this.features.classroomLive.tools.length && (key.name === 'up' || key.name === 'down' || str === 'j' || str === 'k')) {
      const count = this.features.classroomLive.tools.length;
      this.featureIndex = (this.featureIndex + (key.name === 'up' || str === 'k' ? count - 1 : 1)) % count;
      return true;
    }
    // 课堂进行中可切换其他业务页；互动评分与学生批量评分优先于页面快捷键。
    if (str === '1' || str === '2') {
      if (this.classroomView === 'live' && active && ['race', 'roll'].includes(active.kind) && active.studentId) {
        this.confirmAction = { type: 'classroom-tool-grade', score: Number(str), studentId: active.studentId, objectId: active.objectId, objectType: active.kind === 'race' ? 5 : 6 };
        this.message = `确认给 ${active.studentName || '学生'} ${str} 分？按 y 确认 / n 取消`;
        return true;
      }
      if (this.classroomView === 'live' && active?.kind === 'quick') {
        const answer = (this.features.classroomLive.results?.result_list || [])[this.featureIndex];
        const studentId = Number(answer?.stu_list?.[0]?.stu_id || answer?.stu_list?.[0]?.id);
        if (!studentId) { this.message = '当前选项没有可评分学生，请在答题明细中选择学生'; return true; }
        this.confirmAction = { type: 'classroom-tool-grade', score: Number(str), studentId, objectId: active.objectId, objectType: 6 };
        this.message = `确认给快速作答学生 ${str} 分？按 y 确认 / n 取消`;
        return true;
      }
      if (this.classroomView === 'students' && this.classroomScoreSelection.size) {
        const ids = [...this.classroomScoreSelection];
        this.confirmAction = { type: 'classroom-grade', ids, score: Number(str) };
        this.message = `确认给 ${ids.length} 名学生 ${str} 分？按 y 确认 / n 取消`;
        return true;
      }
    }
    if (str === '1') { this.stopClassroomPolling(); this.featurePage = 'classes'; return this.loadFeaturePage(); }
    if (str === '2') { this.stopClassroomPolling(); this.featurePage = 'students'; return this.loadFeaturePage(); }
    if (str === '3') { this.stopClassroomPolling(); this.featurePage = 'evaluation'; this.featureDetail = false; this.features.report = null; this.featureType = 'student'; this.featureIndex = 0; return this.loadFeaturePage(); }
    if (key.name === 'up' || str === 'k') { this.featureIndex = Math.max(0, this.featureIndex - 1); return true; }
    if (key.name === 'down' || str === 'j') { this.featureIndex = Math.min(Math.max(0, rows.length - 1), this.featureIndex + 1); return true; }
    if ((key.name === 'return' || key.name === 'enter') && this.classroomView === 'content' && this.classroomContentTab === 'handouts') {
      const row = rows[this.featureIndex];
      if (!row) { this.message = '请先选择课堂讲义'; return true; }
      return this.operation(() => this.executeConfirmedAction({ type: 'classroom-open-handout', objectId: row.object_id, lessonId: this.features.classroomInfo?.lesson_id }));
    }
    if (str === 'x') { this.confirmAction = { type: 'classroom-end' }; this.message = '确认结束当前课堂？按 y 确认 / n 取消'; return true; }
    if (this.classroomView === 'students' && str === ' ') {
      const row = rows[this.featureIndex];
      const id = Number(row?.stu_id ?? row?.id);
      if (id) { if (this.classroomScoreSelection.has(id)) this.classroomScoreSelection.delete(id); else this.classroomScoreSelection.add(id); }
      return true;
    }
    if (str === 'a' && this.classroomView !== 'live' && this.classroomView !== 'analysis') { this.confirmAction = { type: 'classroom-analysis' }; this.message = '确认生成当前课堂分析？按 y 确认 / n 取消'; return true; }
    if (this.classroomView === 'analysis') {
      const analysis = this.lessonAnalysisDetail || this.features.classroomLive.analysis || {};
      const tabs = [['participation', '参与度', 'participation_list'], ['score', '课堂得分', 'kt_score_list'], ['accuracy', '答题正确率', 'question_rate_list']];
      if (str === 'a') { this.confirmAction = { type: 'classroom-analysis' }; this.message = '确认重新生成当前课堂分析？按 y 确认 / n 取消'; return true; }
      if (str === 'h' || str === 'l' || key.name === 'right' || key.name === 'left') {
        const direction = str === 'h' || key.name === 'left' ? -1 : 1;
        const index = tabs.findIndex(([id]) => id === this.classroomAnalysisTab);
        this.classroomAnalysisTab = tabs[(index + direction + tabs.length) % tabs.length][0];
        this.classroomAnalysisPage = 0; this.featureIndex = 0; return true;
      }
      if (key.name === 'pageup' || str === '[') { this.classroomAnalysisPage = Math.max(0, (this.classroomAnalysisPage || 0) - 1); return true; }
      if (key.name === 'pagedown' || str === ']') { this.classroomAnalysisPage = (this.classroomAnalysisPage || 0) + 1; return true; }
      if (str === 'A') { this.classroomView = 'students'; return true; }
      const [, , field] = tabs.find(([id]) => id === this.classroomAnalysisTab) || tabs[0];
      const list = Array.isArray(analysis[field]) ? analysis[field] : [];
      const pageSize = 10; const pages = Math.max(1, Math.ceil(list.length / pageSize));
      this.classroomAnalysisPage = Math.min(this.classroomAnalysisPage || 0, pages - 1);
      if (key.name === 'up' || str === 'k') this.featureIndex = Math.max(0, this.featureIndex - 1);
      else if (key.name === 'down' || str === 'j') this.featureIndex = Math.min(Math.max(0, Math.min(pageSize, list.length) - 1), this.featureIndex + 1);
      return true;
    }
    if (str === 'r') return this.loadOnlineStudents();
    if (str === 'p' && this.classroomView === 'live') { if (this.classroomActionBusy || this.features.classroomLive.active) { this.message = '当前已有课堂互动操作'; return true; } this.confirmAction = { type: 'classroom-roll-create' }; this.message = '确认对在线学生发起点名？按 y 确认 / n 取消'; return true; }
    if (str === 'z' && this.classroomView === 'live') { if (this.classroomActionBusy || this.features.classroomLive.active) { this.message = '当前已有课堂互动操作'; return true; } this.confirmAction = { type: 'classroom-race-create' }; this.message = '确认发起抢答？按 y 确认 / n 取消'; return true; }
    if (str === 'v' && this.classroomView === 'live') { if (this.classroomActionBusy || this.features.classroomLive.active) { this.message = '当前已有课堂互动操作'; return true; } this.confirmAction = { type: 'classroom-quick-create' }; this.message = '确认发起快速作答（A-F）？按 y 确认 / n 取消'; return true; }
    if (str === 'e' && this.classroomView === 'live' && this.features.classroomLive.active) { this.confirmAction = { type: 'classroom-tool-end' }; this.message = '确认结束当前互动工具？按 y 确认 / n 取消'; return true; }
    if (str === '1' || str === '2') {
      if (this.classroomView === 'live' && ['race', 'roll'].includes(this.features.classroomLive.active?.kind) && this.features.classroomLive.active.studentId) {
        const active = this.features.classroomLive.active;
        this.confirmAction = { type: 'classroom-tool-grade', score: Number(str), studentId: active.studentId, objectId: active.objectId, objectType: active.kind === 'race' ? 5 : 6 };
        this.message = `确认给 ${active.studentName || '学生'} ${str} 分？按 y 确认 / n 取消`;
        return true;
      }
      if (this.classroomView === 'students' && this.classroomScoreSelection.size) {
        const ids = [...this.classroomScoreSelection];
        this.confirmAction = { type: 'classroom-grade', ids, score: Number(str) };
        this.message = `确认给 ${ids.length} 名学生 ${str} 分？按 y 确认 / n 取消`;
        return true;
      }
    }
    if (this.classroomView === 'handout-detail') {
      if (key.name === 'escape' || str === 'b') { this.classroomView = 'content'; this.message = '返回课堂讲义列表'; return true; }
      const drawPages = this.features.classroomHandoutDraw?.draw_data || {};
      const drawPageNumbers = Object.keys(drawPages).map(name => Number(name.slice(5))).filter(Number.isFinite).sort((a, b) => a - b);
      if (['[', ']'].includes(str) && drawPageNumbers.length) {
        const index = drawPageNumbers.indexOf(Number(this.features.classroomDrawPage || drawPageNumbers[0]));
        const next = str === ']' ? Math.min(drawPageNumbers.length - 1, Math.max(0, index) + 1) : Math.max(0, (index < 0 ? 0 : index) - 1);
        this.features.classroomDrawPage = drawPageNumbers[next];
        this.message = `批注预览：第 ${this.features.classroomDrawPage} 页`;
        return true;
      }
      if (str === 'w' && this.features.classroomPreviewToken?.weboffice_url) {
        return this.operation(async () => {
          const token = await this.features.ensureClassroomPreviewToken();
          this.openExternal(token.weboffice_url);
          this.message = 'WPS 预览已请求浏览器打开；如未打开，请复制界面中的链接';
        });
      }
      if (str === 'c') {
        const url = this.features.classroomPreviewToken?.weboffice_url || this.currentHandoutPreviewUrl();
        if (!url) this.message = '当前讲义没有可复制的预览链接';
        else this.copyText(url);
        return true;
      }
      if ((key.name === 'return' || key.name === 'enter') && this.currentHandoutPreviewUrl()) {
        this.openExternal(this.currentHandoutPreviewUrl());
        this.message = '原始讲义预览已请求浏览器打开';
        return true;
      }
      if (str === 'p') {
        if (!this.confirmAction) {
          this.confirmAction = { type: 'classroom-wps-preview' };
          this.message = '确认向预览服务申请 WPS 令牌？按 y 确认 / n 取消';
        }
        return true;
      }
      return true;
    }
    if (str === 'b') { this.page = 'score'; this.stopClassroomPolling(); this.message = '返回学生评分'; return true; }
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
    // 侧栏未读角标随评分页刷新一起更新；失败不影响评分。
    this.loadNoticeBadge();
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
      const savedCredentials = session.username && session.password
        ? { username: session.username, password: session.password }
        : null;
      await clearSession();
      client = new ApiClient({ uuid: process.env.FIVEG_UUID, sessionInvalidHandler: () => clearSession().catch(() => {}) });
      session = null;
      if (savedCredentials) {
        try {
          await client.login(savedCredentials);
          info = await client.request('/tea/test/teaching/tea/info/');
          if (!info?.id) throw new Error('教师信息缺少学校 ID');
          client.schoolId = info.id;
          Object.assign(client, savedCredentials);
          session = { uid: client.uid, sessionid: client.sessionid, uuid: client.uuid, ...savedCredentials };
        } catch {
          session = null;
          client = new ApiClient({ uuid: process.env.FIVEG_UUID, sessionInvalidHandler: () => clearSession().catch(() => {}) });
          Object.assign(client, savedCredentials);
        }
      }
    }
  }
  if (!session) {
    client = await authenticate(client);
    info = await client.request('/tea/test/teaching/tea/info/');
    if (!info?.id) throw new Error('教师信息缺少学校 ID');
    client.schoolId = info.id;
  }
  client.sessionInvalidHandler = () => clearSession().catch(() => {});
  const account = {
    uid: String(client.uid), sessionid: client.sessionid, uuid: client.uuid,
    username: client.username || '', password: client.password || '',
    name: info?.tea_name || '', schoolName: info?.name || '',
  };
  await saveAccount(account);
  const store = new RealStore(client);
  await store.initialize();
  return { store, info, account };
}

// 用已保存的账号重建会话：添加账号被取消时恢复原账号，不退出程序。
async function restoreSession(account) {
  const client = Object.assign(new ApiClient({ uid: account.uid, sessionid: account.sessionid, uuid: account.uuid }), {
    username: account.username || '', password: account.password || '',
  });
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
