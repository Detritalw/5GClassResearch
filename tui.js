#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

const readline = require('node:readline');
const http = require('node:http');
const WebSocket = require('ws');
const { ExamScannerClient, decodeScanImage } = require('./exam-scanner');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { loadIntakeBatches, saveIntakeBatch, removePendingIntakeBatch } = require('./exam-intake-store');
const { parseSafeExternalUrl } = require('./safe-url');
const { execFile } = require('node:child_process');
const { render, clip } = require('./ui');
const { ApiClient, RealStore, catalogExecution, catalogTreatment } = require('./api');
const { authenticate } = require('./login');
const sessionStore = require('./session-store');
const { loadSession, saveSession, clearSession, loadAccounts, saveAccount, activateAccount, removeAccount } = sessionStore;
const apiCatalog = require('./api-catalog.json').entries;
const { FeatureStore, buildCurrentExamMakePaperPayload } = require('./features');
const {
  EDITOR_FIELDS, fieldInputValue, parseEditorField, questionEditorEntries, toggleKnowledge,
  updateKnowledgeSelection, validateQuestionDraft,
} = require('./question-editor');
const { buildAnswerSheetDraft, buildAnswerSheetPayload, optionsFromDraft } = require('./answer-sheet');
const { createHash } = require('node:crypto');
const { saveStudyHistoryExport } = require('./study-history-export');
const { saveExamVenueWorkbook, saveExamAllSubjectsWorkbook, validateWorkbookPath } = require('./local-workbook');
const { BOOK_ASSISTANT_IDS, UNSUPPORTED_ASSISTANT_IDS } = require('./ai-stream');
const { RecordedUploadTask, uploadStatePath } = require('./recorded-task');
const { mouseInput, ENABLE_MOUSE, DISABLE_MOUSE } = require('./mouse');

function buildAnalysisReportPrompt(type, form) {
  const reportType = Number(type);
  const modules = Array.isArray(form?.moduleNames) ? form.moduleNames.join('、') : '';
  const range = Array.isArray(form?.dateRange) ? form.dateRange.join('～') : '';
  const subject = String(form?.subject || ''), className = String(form?.className || ''), grade = String(form?.grade || ''), student = String(form?.student || ''), extra = String(form?.requirement || '');
  const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!Array.isArray(form?.dateRange) || !validDate(form.dateRange[0]) || !validDate(form.dateRange[1]) || form.dateRange[0] > form.dateRange[1]) throw new Error('日期范围无效');
  if (!Array.isArray(form?.moduleNames) || !form.moduleNames.length || form.moduleNames.some(name => !['讲义', '作业', '考试'].includes(name))) throw new Error('分析模块无效');
  const rankCount = Number(form?.rankCount), classCount = Number(form?.classCount);
  if (!range || !modules) throw new Error('请选择日期范围和至少一个分析模块');
  switch (reportType) {
    case 1:
      if (!className || !student || !subject) throw new Error('学生单科学情报告需要班级、学生和学科');
      return `帮我生成${className}【${student}】关于【${range}】期间【${subject}】【${modules}】模块的学生单科学情分析报告，提供成绩名次和薄弱知识点，给予个性化学习提升建议。${extra}`;
    case 2:
      if (!className || !student) throw new Error('学生综合学情报告需要班级和学生');
      return `帮我生成${className}【${student}】关于【${range}】期间【${modules}】模块的学生综合学情分析报告，提供学科成绩名次和班级排名，给予学科均衡性分析和个性化学习提升建议。${extra}`;
    case 3:
      if (!className || !subject || !Number.isInteger(rankCount) || rankCount < 1 || rankCount > 100) throw new Error('班级单科学情报告需要班级、学科及 1-100 的人数');
      return `帮我生成${className}关于【${range}】期间【${subject}】【${modules}】模块的班级单科学情分析报告，并提供前后【${rankCount}】名学生成绩排名以及薄弱知识点，给予班级学科整体优劣势和班级教学改进建议。${extra}`;
    case 4:
      if (!className || !Number.isInteger(rankCount) || rankCount < 1 || rankCount > 100) throw new Error('班级综合学情报告需要班级及 1-100 的人数');
      return `帮我生成${className}关于【${range}】期间【${modules}】模块的班级综合学情分析报告，并提供前后【${rankCount}】名学生成绩排名，给予班级学科均衡性分析和班级综合教学改进建议。${extra}`;
    case 5:
      if (!grade || !subject || !Number.isInteger(classCount) || classCount < 1 || classCount > 100) throw new Error('年级单科学情报告需要年级、学科及 1-100 的班级数');
      return `帮我生成【${grade}】关于【${range}】期间【${subject}】【${modules}】模块的年级单科学情分析报告，并提供前后【${classCount}】名学生成绩排名，给予年级学科整体优劣势和年级教学改进建议。${extra}`;
    case 6:
      if (!grade || !Number.isInteger(classCount) || classCount < 1 || classCount > 100) throw new Error('年级综合学情报告需要年级及 1-100 的班级数');
      return `帮我生成${grade}关于【${range}】期间【${modules}】模块的年级综合学情分析报告，并提供前后【${classCount}】名学生成绩排名，给予年级学科均衡性分析和年级综合教学改进建议。${extra}`;
    default: throw new Error('未知学情分析报告类型');
  }
}

const signed = value => value >= 0 ? `+${value}` : String(value);
const safeExternalUrl = value => {
  return parseSafeExternalUrl(value)?.toString() || '';
};

class App {
  constructor(store) {
    this.store = store;
    this.live = store instanceof RealStore;
    this.openExternal = value => {
      const url = safeExternalUrl(value);
      if (!url) {
        this.message = '拒绝打开无效或不安全的外部链接';
        this.onChange();
        return false;
      }
      const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
      const args = process.platform === 'darwin' ? [url] : process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
      execFile(command, args, error => {
        if (error) { this.message = '无法启动系统浏览器，请按 c 复制链接后手动打开'; this.onChange(); }
      });
      return true;
    };
    this.busy = false;
    this.onChange = () => {};
    this.theme = 'dark';
    this.classIndex = 0;
    this.subjectIndex = 0;
    this.cursor = 0;
    this.selected = new Set();
    this.scoreGroupMode = false;
    this.scoreSearch = null;
    this.scoreSearchText = '';
    this.scoreDateInput = null;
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
    this.classroomDrawDrafts = new Map();
    this.classroomDrawPointer = null;
    this.classroomPhotoPathInput = null;
    this.classroomStudentMessages = null;
    this.classroomScoreSelection = new Set();
    this.classroomQuickDetail = false;
    this.classroomRankDescending = true;
    this.classroomActionBusy = false;
    this.confirmAction = null;
    this.message = this.live ? '真实 API · 本周评分 · 按 r 刷新' : '测试数据';
    this.page = 'score';
    this.catalogIndex = 0;
    this.catalogFilter = '';
    this.catalogResult = '';
    this.catalogDetail = null;
    this.features = this.live ? new FeatureStore(store.client) : null;
    this.featurePage = 'classes';
    this.featureTabs = ['classes', 'evaluation', 'classroom'];
    this.featureIndex = 0;
    this.featureClassIndex = 0;
    this.featureClassIndex = 0;
    this.featureType = 'student';
    this.evalKeyword = '';
    this.evalKeywordInput = null;
    this.evalDateInput = null;
    this.evalStartDate = '';
    this.evalEndDate = '';
    this.evalSortIndex = 0;
    this.evaluationExportPath = null;
    this.evaluationExportPathInput = undefined;
    this.evaluationExportMode = null;
    this.featureDetail = false;
    this.browsePage = 'handouts';
    this.paperTaskPage = 1;
    this.paperTaskFileName = '';
    this.paperTaskFileNameInput = null;
    this.paperTaskStartDate = '';
    this.paperTaskEndDate = '';
    this.paperTaskDateInput = null;
    this.paperUploadFlow = null;
    this.paperTaskDetail = null;
    this.paperQuestionPicker = null;
    this.printablePaperView = null;
    this.paperTaskParseResult = null;
    this.paperTaskQuestionInput = null;
    this.paperTaskRawDetail = false;
    this.paperTaskDetailScroll = 0;
    this.assistantHistoryView = null;
    this.teachingPlanView = null;
    this.analysisReportView = null;
    this.assistantHistoryTitleInput = null;
    this.assistantPromptInput = null;
    this.assistantAttachmentPathInput = null;
    this.teachingToolView = null;
    this.aiBookGraphView = null;
    this.assistantStreamController = null;
    this.legacyWrongPage = 1;
    this.legacyWrongSubjectId = 0;
    this.legacyWrongClassId = 0;
    this.legacyWrongObjectTypeIndex = 1;
    this.legacyWrongOrderIndex = 0;
    this.legacyWrongTimeOrderIndex = 0;
    this.legacyWrongBeginDate = '';
    this.legacyWrongEndDate = '';
    this.legacyWrongDateInput = null;
    this.legacyWrongScanPage = 1;
    this.legacyWrongScanDetailPage = 1;
    this.legacyWrongScanSubjectId = 0;
    this.legacyWrongScanGradeId = 0;
    this.legacyWrongScanClassIds = [];
    this.legacyWrongScanStudent = null;
    this.legacyWrongScanType = 1;
    this.legacyWrongScanBeginDate = '';
    this.legacyWrongScanEndDate = '';
    this.legacyWrongScanDateInput = null;
    this.legacyWrongScanStudentRows = [];
    this.legacyWrongScanStudentIndex = 0;
    this.legacyWrongScanRecord = null;
    this.legacyWrongScanDetailOpen = false;
    this.resourcePage = 1;
    this.resourceErrorPage = 1;
    this.resourceErrorTypeId = 0;
    this.resourceErrorTypeIndex = 0;
    this.resourceErrorSubjectId = 0;
    this.resourceErrorQuestionTypeIndex = 0;
    this.resourceErrorAbilityIndex = 0;
    this.resourceSearchTeacherId = 0;
    this.resourceSearchTeachers = null;
    this.resourceSearchSchoolId = 0;
    this.resourceSearchSchools = null;
    this.resourceType = 2;
    this.resourceMaterialTypeIndex = 0;
    this.resourceQuestionTypeIndex = 0;
    this.resourceAbilityIndex = 0;
    this.resourceAskType = 0;
    this.resourceExcludeCorrect = 0;
    this.resourceExternalQuestionTypeIndex = 0;
    this.resourceSource = 'school';
    this.resourceFromType = 0;
    this.resourceExternalSourceType = 0;
    this.resourceExternalProvinceId = 0;
    this.resourceExternalYear = 0;
    this.resourceExternalKnowledgeIds = [];
    this.resourceExternalKnowledgeLabels = [];
    this.resourceExternalKnowledgeIndex = 0;
    this.resourceExternalYearInput = null;
    this.resourceExternalBookIndex = 0;
    this.resourceExternalBookPicker = null;
    this.resourceExternalCatalogPicker = null;
    this.externalQuestionCopy = null;
    this.externalQuestionSelection = new Map();
    this.resourceKeyword = '';
    this.resourceKeywordInput = null;
    this.resourceDetail = null;
    this.questionEditor = null;
    this.resourceCopyPicker = null;
    this.materialAddFlow = null;
    this.bookAssistantContextPicker = null;
    this.resourceErrorFeedback = null;
    this.browseIndex = 0;
    // 讲义编辑流：handoutEdit 为编辑表单状态，handoutDetail 为只读详情
    this.handoutEdit = null;
    this.handoutDetail = null;
    this.handoutDetailScroll = 0;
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
    this.taskDetailScroll = 0;
    this.paperScanPicker = null;
    this.paperScanDeleteRefreshRequired = null;
    this.paperScannerReachable = null;
    this.paperScannerSocket = null;
    this.paperScannerSession = null;
    this.paperScannerUncertain = false;
    this.paperScannerWebSocketFactory = (url, options) => new WebSocket(url, options);
    this.examScannerFactory = options => new ExamScannerClient({ WebSocketImpl: WebSocket, ...options });
    this.examScanner = null;
    this.examScan = null;
    this.paperScannerProbe = (url = 'http://localhost:9000') => new Promise(resolve => {
      let settled = false;
      const finish = value => { if (settled) return; settled = true; resolve(value); };
      const request = http.get(url, { timeout: 2000 }, response => {
        response.resume();
        finish(true);
      });
      request.on('timeout', () => request.destroy(new Error('scanner probe timeout')));
      request.on('error', () => finish(false));
    });
    this.paperScanDetail = null;
    this.paperScanImagePathInput = null;
    this.paperScanAnswerEdit = null;
    this.paperScanScoreEdit = null;
    this.paperScanAnswerVerificationRequired = false;
    this.paperScanRawDetail = false;
    this.paperScanAnswerIndex = 0;
    this.paperScanAskIndex = 0;
    this.paperScanImageIndex = 0;
    this.paperScanBatch = null;
    this.paperScanIdentifierInput = null;
    this.paperScanLastIdentifier = '';
    this.paperScanLastContext = null;
    this.paperScanBatchView = false;
    this.paperParseResultsView = false;
    this.paperScanBatchIndex = 0;
    this.paperScanBatchMode = 'recognized';
    this.paperScanBatchIdentifier = '';
    this.paperScanAssignments = new Map();
    this.paperScanAssignConfirmScroll = 0;
    this.paperParseResultsIndex = 0;
    this.paperCorrectionProgressView = false;
    this.paperPdfPathInput = null;
    this.paperPdfDownloadUrl = null;
    // 考试列表：网页版 v2 exam/index 的筛选视图 1 我的班级 / 2 我的试卷 / 3 我的任务。
    this.examView = 1;
    this.examSendStatus = 2;
    this.examPage = 1;
    this.examPerPage = 12;
    this.examScorePage = 1;
    this.examScoreStageId = 0;
    this.examScoreGradeIndex = 0;
    this.examScoreSubjectIndex = 0;
    this.examScoreStartDate = '';
    this.examScoreEndDate = '';
    this.examScoreDateInput = null;
    this.examScoreReportView = null;
    this.currentExamFrames = [];
    this.examDetail = null;
    this.examCorrectorPicker = null;
    // 作业/考试结果：按班级查看学生成绩，q 切题目正确率。
    this.objectResultView = null;
    // 发布：网页 publish-remind，定时/立即两种方式。
    this.publishPicker = null;
    // 作业/考试移动：复用章节树选择目标章节，确认后 POST move/object/info。
    this.moveChapterPicker = null;
    // 阅卷列表：网页 correct_list 的只读视图，按班级列出逐题批改情况。
    this.correctionView = null;
    this.correctionReturnInput = null;
    this.correctionReturnDraft = null;
    this.correctionImagePathInput = null;
    this.correctionRefreshRequired = false;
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
    this.legacyStudyStudent = null;
    this.legacyStudyGroup = null;
    this.legacyStudyScoreClass = null;
    this.legacyStudyScoreStudent = null;
    this.legacyStudyScoreDistribution = null;
    this.legacyStudyScoreExportPathInput = null;
    this.legacyStudyWork = null;
    this.legacyStudyWorkDetail = null;
    this.legacyStudyWorkMode = 'overview';
    this.legacyStudyWorkExportPathInput = null;
    this.legacyStudyKnowledgeDetail = null;
    this.legacyStudyGroups = [];
    this.legacyStudyGroupPicker = null;
    this.legacyStudyDateInput = null;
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
    this.studyHistoryExportSnapshot = null;
    this.studyHistoryExportInput = null;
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
    this.noticeDetailScroll = 0;
    this.noticeDetailRaw = false;
    // 账号切换：本机保存的多个登录账号，U 打开；添加账号会进入登录界面。
    this.accountPicker = null;
    this.schoolPermissionView = null;
    this.profileNameInput = null;
    this.profileHeadPathInput = null;
    this.profileHeadPendingUrl = null;
    this.profileHeadUploadUncertain = false;
    this.profilePasswordInput = null;
    this.profilePasswordAgainInput = null;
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
    this.studyHistoryExportSnapshot = null;
    this.studyHistoryExportInput = null;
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
    if (this.schoolPermissionView) {
      if (key.name === 'escape' || str === 'b') { this.schoolPermissionView = null; this.message = '已返回账号管理'; return true; }
      if (key.name === 'up' || str === 'k') this.schoolPermissionView.offset = Math.max(0, this.schoolPermissionView.offset - 1);
      else if (key.name === 'down' || str === 'j') this.schoolPermissionView.offset = Math.min(Math.max(0, this.schoolPermissionView.rows.length - 1), this.schoolPermissionView.offset + 1);
      return true;
    }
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
    if (str === 'l') {
      if (this.features.logoutWriteUncertain) { this.message = '上次服务端退出结果未知，不能重试；请重新登录核实会话状态'; return true; }
      this.confirmAction = { type: 'server-logout' };
      this.message = '确认使当前教师会话在服务端失效？可能影响正在使用此账号的设备。按 y 注销 / n 取消';
      return true;
    }
    if (str === 'p') return this.operation(async () => {
      const permissions = await this.features.loadSchoolPermissions();
      this.schoolPermissionView = { rows: permissions.map(item => ({ moduleId: item.module_id, name: typeof item.module_name === 'string' ? item.module_name.trim() : '', isOpen: item.is_open })), offset: 0 };
      this.message = `读取到 ${permissions.length} 项学校模块授权 · 按 b 返回`;
    });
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
  get scoreRows() {
    const rows = this.scoreGroupMode ? (this.store.groups || []) : this.students;
    const query = this.scoreSearchText.trim().toLocaleLowerCase();
    return query ? rows.filter(row => String(row.name || '').toLocaleLowerCase().includes(query)) : rows;
  }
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
    if (this.scoreGroupMode) { this.message = '请使用小组列表中的 +/- 按键评分'; return; }
    if (this.live && this.store.metadata.get(this.className)?.subjects.find(item => item.name === this.subject)?.id <= 0) { this.message = '请选择具体学科后再评分'; return; }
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
    if (this.page === 'features' && this.featurePage === 'classroom' && this.classroomView === 'handout-detail') {
      const drawHit = (this.hits || []).slice().reverse().find(row => row.action === 'classroom-draw-canvas' && event.x >= row.x && event.x < row.x + row.w && event.y >= row.y && event.y < row.y + row.h);
      if (event.action === 'click' && (event.button === undefined || event.button === 0) && drawHit) {
        const point = this.classroomDrawPoint(event.x, event.y, drawHit);
        const draft = this.classroomDrawDraft(drawHit.data.page);
        const stroke = [{ ...point, w: 2195, h: 1235, c: '#ff0000', s: 5, t_1: 0, t_2: 0, t_3: 0, t_4: 0 }];
        draft.push(stroke);
        this.classroomDrawPointer = { page: drawHit.data.page, stroke };
        this.message = `本地批注草稿 · ${drawHit.data.page} · u 撤销 · 不会自动保存`;
        return true;
      }
      if (event.action === 'move' && this.classroomDrawPointer) {
        const pointer = this.classroomDrawPointer;
        const targetHit = drawHit || (this.hits || []).find(row => row.action === 'classroom-draw-canvas' && row.data.page === pointer.page);
        if (targetHit?.data.page === pointer.page) {
          const point = this.classroomDrawPoint(event.x, event.y, targetHit);
          const previous = pointer.stroke.at(-1);
          if (previous.x !== point.x || previous.y !== point.y) pointer.stroke.push({ ...point, w: 2195, h: 1235, c: '', s: 0, t_1: 0, t_2: 0, t_3: 0, t_4: 0 });
          this.onChange();
        }
        return true;
      }
      if (event.action === 'up') { this.classroomDrawPointer = null; return true; }
    }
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
      if (this.currentExamModal()) return true;
      if (this.studyHistoryExportInput) return true;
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
        this.examScoreReportView = null;
        this.currentExamFrames = [];
        this.browsePage = hit.data;
        this.assistantHistoryView = null;
        if (hit.data === 'resources' && !this.live) { this.message = '资源广场仅能连接真实 API'; this.browsePage = 'handouts'; return true; }
        if (hit.data === 'legacy-wrong') {
          if (!this.live) { this.message = '旧版错题分析仅能连接真实 API'; this.browsePage = 'handouts'; return true; }
          return this.loadBrowsePage();
        }
        if (hit.data === 'legacy-wrong-scan') {
          if (!this.live) { this.message = '错题重扫仅能连接真实 API'; this.browsePage = 'handouts'; return true; }
          return this.loadBrowsePage();
        }
        if (hit.data === 'study') {
          if (!this.live) { this.message = '学情分析仅能连接真实 API'; this.browsePage = 'handouts'; return true; }
          return this.loadStudyPage();
        }
        if (hit.data === 'smart-push') {
          if (!this.live) { this.message = '智能推送仅能连接真实 API'; this.browsePage = 'handouts'; return true; }
          this.smartPushIndex = 0;
          return this.loadSmartPushPage();
        }
        if (hit.data === 'ai-assistants' && !this.live) { this.message = 'AI 助手目录仅能连接真实 API'; this.browsePage = 'handouts'; return true; }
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
        if (action === 'corrector' && kind === 'exam') return this.openExamCorrectorPicker(row);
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
      if (hit?.action === 'correction-ai-record') {
        if (!this.correctionView) return true;
        this.correctionView.aiRecordIndex = hit.data;
        return true;
      }
      if (hit?.action === 'correction-ai-standard') {
        if (!this.correctionView) return true;
        this.correctionView.aiStandardIndex = hit.data;
        return true;
      }
      if (hit?.action === 'correction-student') {
        if (!this.correctionView?.studentQuestion || this.confirmAction) return true;
        this.correctionView.studentIndex = hit.data;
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
      if (hit?.action === 'handout-action' && hit.data?.action === 'print') {
        const row = this.browseRows[hit.data.index];
        if (!row?.paper_id) { this.message = '讲义列表未返回网页打印预览所需 paper_id；未猜测 ID 映射'; return true; }
        return this.operation(async () => {
          const paper = await this.features.loadPrintablePaper(row.paper_id);
          this.printablePaperView = { paperId: Number(row.paper_id), paper, answer: 0, taskId: 0, taskStatus: null, downloadUrl: '', scroll: 0 };
          this.message = `打印预览「${paper.name}」· a 切换答案 · g 生成 PDF`;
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
      if (hit?.action === 'study-legacy-group-row' && this.legacyStudyGroupPicker) { this.legacyStudyGroupPicker.index = hit.data; return this.handleStudy('', { name: 'return' }); }
      if (hit?.action === 'account-open') return this.openAccountPicker();
      if (hit?.action === 'main-tab') return this.openMainTab(hit.data);
      if (hit?.action === 'moral-eval-row') { if (this.moralEvaluateEdit) this.moralEvaluateEdit.classIndex = hit.data; }
      if (hit?.action === 'moral-eval-class-row' && this.moralEvaluateDetail) { this.moralEvaluateDetail.index = hit.data; return true; }
      if (hit?.action === 'moral-export-row' && this.moralEvaluateExport) { this.moralEvaluateExport.index = hit.data; return true; }
      if (hit?.action === 'browse-row') { if (this.rosterTool) { if (this.rosterTool.importPicker) this.rosterTool.importPicker[this.rosterTool.importPicker.field === 'grade' ? 'gradeIndex' : 'classIndex'] = hit.data; else this.rosterTool.index = hit.data; } else this.browseIndex = hit.data; if (!this.rosterTool && this.browsePage === 'lesson-analysis' && !this.browseOverlayOpen) return this.openLessonAnalysisReport(this.browseRows[hit.data]); if (!this.rosterTool && ['resources', 'paper-tasks'].includes(this.browsePage)) return this.handleBrowse('', { name: 'return' }); }
      if (hit?.action === 'browse-back') {
        if (this.browsePage === 'exam-scores' && this.examScoreReportView) return this.handleBrowse('b');
        if (this.browsePage === 'current-exams') return this.handleCurrentExam('b');
        this.page = 'score'; this.message = '返回学生评分';
      }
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
        if (this.noticeDetail) this.noticeDetailScroll = Math.max(0, (this.noticeDetailScroll || 0) + step * 3);
        else this.noticeIndex = Math.max(0, Math.min(this.noticeRows.length - 1, this.noticeIndex + step));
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
      if (this.featurePage === 'classroom' && this.classroomStudentMessages) {
        if (event.action === 'up' || event.action === 'down') return this.handleClassroomStudentMessages(event.action === 'up' ? 'k' : 'j');
        if (event.action !== 'click') return true;
        const hit = (this.hits || []).find(item => item.action === 'classroom-message-key' && event.x >= item.x && event.x < item.x + item.w && event.y === item.y);
        return hit ? this.handleClassroomStudentMessages(hit.data) : true;
      }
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
      if (hit?.action === 'feature-back') { if (this.featureDetail) { this.featureDetail = false; this.featureDetailRaw = false; } else this.page = 'score'; return true; }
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

  classroomDrawPoint(x, y, hit) {
    const width = Math.max(1, hit.w - 2), height = Math.max(1, hit.h - 2);
    return {
      x: Math.max(0, Math.min(2195, Math.round((x - hit.x - 1) / width * 2195 * 100) / 100)),
      y: Math.max(0, Math.min(1235, Math.round((y - hit.y - 1) / height * 1235 * 100) / 100)),
    };
  }

  classroomDrawDraft(page) {
    const info = this.features?.classroomInfo || {};
    const detail = this.features?.classroomHandoutDetail || {};
    const material = (detail.q_list || []).find(item => Number(item.resource_type) === 2);
    const key = JSON.stringify([
      String(info.lesson_id || ''),
      String(detail.object_id || this.features?.classroomCurrentHandoutId || ''),
      String(material?.q_id || ''),
      String(page),
    ]);
    if (!this.classroomDrawDrafts.has(key)) this.classroomDrawDrafts.set(key, []);
    return this.classroomDrawDrafts.get(key);
  }

  async openMainTab(tab) {
    if (tab !== 'browse') this.stopAssistantStream();
    if (tab !== 'browse') this.closeExamScanner();
    this.examScoreReportView = null;
    this.currentExamFrames = [];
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
      this.page = 'workspace'; this.catalogDetail = null; this.message = '接口处置工作台 · ↑↓ 选择 · Enter 查看功能对应'; return true;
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
    if (this.page === 'browse' && this.questionEditor) {
      if (str === 'q' || str === 'Q') { this.stopClassroomPolling(); return false; }
      return this.handleBrowse(str, key);
    }
    if (this.currentExamModal()) return this.handleCurrentExam(str, key);
    if (this.studyHistoryExportInput) return this.handleStudyHistoryExport(str, key);
    if (this.page === 'features' && this.featurePage === 'classroom' && this.classroomStudentMessages) return this.handleClassroomStudentMessages(str, key);
    if (this.correctionImagePathInput !== null && this.page === 'browse' && this.correctionView) return this.handleBrowse(str, key);
    if (this.page === 'features' && this.featurePage === 'evaluation' && (this.evaluationExportMode || this.evaluationExportPathInput !== undefined)) return this.handleFeatures(str, key);
    if (this.page === 'browse' && this.printablePaperView && !this.confirmAction) {
      if (str === 'q' || str === 'Q') { this.stopClassroomPolling(); return false; }
      return this.handleBrowse(str, key);
    }
    if (this.page === 'features' && this.featurePage === 'classroom' && ['analysis', 'handout-detail'].includes(this.classroomView) && this.features?.classroomWorkspace && !this.confirmAction) return this.handleClassroomWorkspace(str, key);
    if (this.page === 'features' && this.featurePage === 'classroom' && this.classroomView === 'live' && this.features?.classroomWorkspace && !this.confirmAction) return this.handleClassroomWorkspace(str, key);
    if (this.classroomPhotoPathInput !== null && this.page === 'features' && this.featurePage === 'classroom' && this.features?.classroomWorkspace) return this.handleClassroomWorkspace(str, key);
    if (this.materialEditInput) {
      const edit = this.materialEditInput;
      if (key.name === 'escape') { this.materialEditInput = null; this.message = '已取消素材编辑'; return true; }
      if (this.materialEditField === 'name') {
        if (key.name === 'backspace') edit.name = edit.name.slice(0, -1);
        else if (key.name === 'tab') { this.materialEditField = 'type'; this.message = `分类 ${edit.material_type} · ↑↓ 修改 · Tab 切分享`; }
        else if (key.name === 'return' || key.name === 'enter') { if (!edit.name) this.message = '名称不能为空'; else { this.materialEditField = 'type'; this.message = `分类 ${edit.material_type} · ↑↓ 修改 · Tab 切分享`; } }
        else if (str && [...str].length === 1 && edit.name.length < 100) edit.name += str;
      } else if (this.materialEditField === 'type') {
        if (key.name === 'tab') { this.materialEditField = 'share'; this.message = `分享 ${edit.share ? '开启' : '关闭'} · ←→ 切换 · Tab 返回确认`; }
        else if (key.name === 'up') edit.material_type = (edit.material_type + 4) % 6 + 1;
        else if (key.name === 'down') edit.material_type = edit.material_type % 6 + 1;
        else if (key.name === 'return' || key.name === 'enter') { this.materialEditField = 'share'; this.message = `分享 ${edit.share ? '开启' : '关闭'} · ←→ 切换 · Tab 返回确认`; }
      } else {
        if (key.name === 'left' || key.name === 'right' || str === ' ') edit.share = edit.share ? 0 : 1;
        else if (key.name === 'tab' || key.name === 'return' || key.name === 'enter') {
          this.materialEditInput = null;
          this.confirmAction = { type: 'material-metadata-edit', material: { m_id: edit.m_id, c_id: edit.c_id, old_cid: edit.old_cid, grade_id: edit.grade_id, name: edit.name, material_type: edit.material_type, size: edit.size, share: edit.share } };
          this.message = `确认更新「${edit.originalName}」为「${edit.name}」，分类 ${edit.material_type}，分享 ${edit.share ? '开启' : '关闭'}？按 y 提交 / n 取消`;
        }
      }
      return true;
    }
    if (this.confirmAction) {
      if (this.confirmAction.type === 'classroom-correction-toggle') {
        const action = this.confirmAction;
        if (str === '1' || str === '2') {
          action.correctType = Number(str);
          this.message = `将${action.active ? '开始' : '结束'}批改 · correct_type=${action.correctType} · 按 y 确认 / n 取消`;
        } else if (str === 'y' || str === 'Y') {
          if (action.active && !action.correctType) this.message = '请先按 1 或 2 选择抓包记录中的 correct_type';
          else { this.confirmAction = null; return this.executeConfirmedAction(action); }
        } else if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消批改操作'; }
        return true;
      }
      if (this.confirmAction.type === 'paper-scan-assign' && (key.name === 'up' || str === 'k' || key.name === 'down' || str === 'j')) {
        const students = this.confirmAction.params.students || [];
        const next = this.paperScanAssignConfirmScroll + (key.name === 'up' || str === 'k' ? -1 : 1);
        this.paperScanAssignConfirmScroll = Math.max(0, Math.min(Math.max(0, students.length - 1), next));
        return true;
      }
      if (this.confirmAction.type === 'paper-scan-answer-save') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消扫描作答保存'; }
        return true;
      }
      if (this.confirmAction.type === 'paper-scan-assign') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消扫描学生指派'; }
        return true;
      }
      if (this.confirmAction.type === 'paper-scan-start') {
        if (str === 'y' || str === 'Y') {
          const action = this.confirmAction;
          this.confirmAction = null;
          return this.startPaperScanner(action);
        }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消连接扫描服务'; }
        return true;
      }
      if (this.confirmAction.type === 'paper-scan-image-register') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') {
          this.confirmAction = null;
          if (this.paperScannerSession) this.paperScannerSession.pendingImage = null;
          this.message = '已跳过此扫描图片；不会登记到作业';
        }
        return true;
      }
      if (this.confirmAction.type === 'exam-scan-connect') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.operation(() => this.connectExamScanner(action.frame)); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消连接考试扫描仪'; }
        return true;
      }
      if (this.confirmAction.type === 'exam-scan-start') {
        if (str === 'y' || str === 'Y') {
          const action = this.confirmAction; this.confirmAction = null;
          return this.operation(async () => {
            if (this.examScan?.frame !== action.frame || this.examScan.phase !== 'device') throw new Error('扫描设备选择状态已失效');
            await this.examScanner.checkDevice(action.deviceName);
            if (this.examScanner.deviceName !== action.deviceName) throw new Error('所选扫描仪未能连接');
            this.examScan.phase = 'scanning';
            this.examScan.images = [];
            await this.examScanner.startScan();
            this.message = `已启动扫描仪「${action.deviceName}」；双面扫描完成后自动校验、打包和上传`;
          });
        }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消启动考试扫描'; }
        return true;
      }
      if (this.confirmAction.type === 'exam-scan-collect') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.operation(() => this.submitExamIntakeScan(action)); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.closeExamScanner(); this.message = '已取消创建识别批次；已上传 ZIP 保留于 OSS，未提交接口'; }
        return true;
      }
      if (this.confirmAction.type === 'resource-copy') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消资源复制'; }
        return true;
      }
      if (this.confirmAction.type === 'external-question-copy-preflight') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return action.initial ? this.beginExternalQuestionCopy(action.resources) : this.runExternalQuestionCopyPreflight(action.copy); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.externalQuestionCopy = null; this.message = '已取消外部题目复制预检'; }
        return true;
      }
      if (this.confirmAction.type === 'external-question-copy-submit') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') {
          this.confirmAction = null;
          const copy = this.externalQuestionCopy;
          if (copy?.unconverted?.length) {
            copy.convertIndex = Math.max(0, copy.unconverted.length - 1);
            this.loadExternalQuestionConversion(copy);
            copy.step = 'convert';
            this.message = '已取消最终写入确认，可继续检查或调整题型与知识点';
          } else {
            this.externalQuestionCopy = null;
            this.message = '已取消外部题目复制';
          }
        }
        return true;
      }
      if (this.confirmAction.type === 'score-group') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消小组评分'; }
        return true;
      }
      if (this.confirmAction.type === 'profile-password') {
        if (str === 'y' || str === 'Y') {
          const password = this.confirmAction.password;
          this.confirmAction.password = '';
          this.confirmAction = null;
          return this.changePasswordAndExit(password);
        }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction.password = ''; this.confirmAction = null; this.profilePasswordInput = null; this.profilePasswordAgainInput = null; this.message = '已取消密码修改'; }
        return true;
      }
      if (this.confirmAction.type === 'profile-head-register') {
        if (str === 'y' || str === 'Y') {
          const action = this.confirmAction; this.confirmAction = null;
          return this.operation(async () => {
            const url = await this.features.registerTeacherHead(action.url);
            this.profileHeadPendingUrl = null;
            this.profileHeadUrl = url;
            this.message = `头像已登记：${url}；网页刷新后同步`;
          });
        }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消头像登记；已上传文件仍保留在 OSS'; }
        return true;
      }
      if (this.confirmAction.type === 'account-cancel') {
        const action = this.confirmAction;
        if (str === 'y' || str === 'Y') {
          if (action.stage === 1) {
            action.stage = 2;
            this.message = '最后确认：确定永久注销当前账号？此操作不可恢复；按 y 再次确认 / n 取消';
          } else {
            this.confirmAction = null;
            return this.cancelAccountAndExit();
          }
        } else if (str === 'n' || str === 'N' || key.name === 'escape') {
          this.confirmAction = null;
          this.message = '已取消账号注销';
        }
        return true;
      }
      if (this.confirmAction.type === 'server-logout') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消服务端退出'; }
        return true;
      }
      if (this.confirmAction.type === 'resource-collect') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消资源收藏'; }
        return true;
      }
      if (this.confirmAction.type === 'assistant-collect') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消助手收藏'; }
        return true;
      }
      if (['assistant-chat-rename', 'assistant-chat-delete', 'assistant-message-evaluate', 'assistant-completion-save', 'assistant-attachment-upload', 'assistant-attachment-parse', 'ai-correction-save'].includes(this.confirmAction.type)) {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') {
          const type = this.confirmAction.type;
          if (type === 'assistant-completion-save') this.confirmAction.view.saving = false;
          this.confirmAction = null;
          this.assistantHistoryTitleInput = null;
          this.message = type === 'ai-correction-save' ? '已取消保存 AI 批改结果' : type === 'assistant-attachment-upload' ? '已取消 AI 附件上传' : type === 'assistant-attachment-parse' ? '已取消 AI 附件解析' : '已取消 AI 会话操作';
        }
        return true;
      }
      if (this.confirmAction.type === 'teaching-tool-generate') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消 AI 教学工具生成'; }
        return true;
      }
      if (['ai-correction-submit', 'ai-correction-batch'].includes(this.confirmAction.type)) {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') {
          const action = this.confirmAction;
          this.confirmAction = null;
          if (action.type === 'ai-correction-batch' && this.correctionView) this.correctionView.aiBatchSelected = new Map();
          this.message = '已取消 AI 批改提交';
        }
        return true;
      }
      if (this.confirmAction.type === 'correction-submit') {
        if (str === 'i') {
          const action = this.confirmAction;
          if (action.params.imageUrl) {
            action.view.studentQuestion.pendingCorrectionImageUrl = action.params.imageUrl;
            action.view.gradeDraft = null;
            this.confirmAction = null;
            this.message = '已保留批注图片；请重新选择判分结论后确认提交';
            return true;
          }
          const imageCount = (action.params.student?.answer_new || []).filter(item => Number(item.r_type) === 2).length;
          if (imageCount !== 1) { this.message = imageCount ? '当前小问包含多张图片；暂不支持单文件批注' : '当前小问没有图片答案'; return true; }
          if (!this.live) { this.message = '测试模式不能上传批注图片'; return true; }
          this.confirmAction = null;
          this.correctionImagePendingParams = { ...action.params };
          this.correctionImagePendingAction = action;
          this.correctionImagePathInput = '';
          this.message = '输入已标注 PNG/JPG 图片本地路径（最多 20MB）· Enter 继续确认 · Esc 取消';
          return true;
        }
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') {
          const action = this.confirmAction;
          if (action.params.imageUrl) action.view.studentQuestion.pendingCorrectionImageUrl = action.params.imageUrl;
          action.view.gradeDraft = null;
          this.confirmAction = null;
          this.message = action.params.imageUrl ? '已取消批改提交；已上传批注 URL 留在当前作答供核对' : '已取消本次批改';
        }
        return true;
      }
      if (this.confirmAction.type === 'correction-image-upload') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { const action = this.confirmAction; this.confirmAction = null; action.view.gradeDraft = null; this.message = '已取消批注图片上传与批改'; }
        return true;
      }
      if (this.confirmAction.type === 'correction-return') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消退回作业'; }
        return true;
      }
      if (this.confirmAction.type === 'paper-pdf-generate') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消试卷 PDF 生成'; }
        return true;
      }
      if (this.confirmAction.type === 'printable-paper-pdf-generate') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消 PDF 生成'; }
        return true;
      }
      if (this.confirmAction.type === 'evaluation-export') {
        if (str === 'y' || str === 'Y') {
          const action = this.confirmAction;
          this.confirmAction = null;
          if (action.mode === 'choose') {
            this.evaluationExportMode = { objectType: action.objectType };
            this.message = '选择 XLSX 范围：s 汇总表 / c 当前列表；Esc 取消';
          } else {
            this.evaluationExportPath = action;
            this.evaluationExportPathInput = '';
            this.message = '输入 XLSX 保存路径（绝不覆盖已有文件）；Enter 导出，Esc 取消';
          }
        } else if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消综合评价导出'; }
        return true;
      }
      if (this.confirmAction.type === 'resource-remove') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消资源移除'; }
        return true;
      }
      if (this.confirmAction.type === 'material-transcode-delete') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消删除转码任务'; }
        return true;
      }
      if (this.confirmAction.type === 'material-metadata-edit') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消素材编辑'; }
        return true;
      }
      if (this.confirmAction.type === 'material-add-submit') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消素材登记；上传文件仍保留在 OSS'; }
        return true;
      }
      if (this.confirmAction.type === 'exam-corrector-change') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消更换批改人'; }
        return true;
      }
      if (this.confirmAction.type === 'paper-scan-reparse') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消重新解析'; }
        return true;
      }
      if (this.confirmAction.type === 'paper-scan-image-register') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') {
          this.confirmAction = null;
          if (this.paperScannerSession) this.paperScannerSession.pendingImage = null;
          this.message = '已跳过此扫描图片；不会登记到作业';
        }
        return true;
      }
      if (this.confirmAction.type === 'paper-scan-delete') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消删除扫描作答'; }
        return true;
      }
      if (this.confirmAction.type === 'paper-question-delete') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消删除切题'; }
        return true;
      }
      if (this.confirmAction.type === 'paper-question-reparse') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消题目重新解析'; }
        return true;
      }
      if (this.confirmAction.type === 'paper-question-verify') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消题目校验'; }
        return true;
      }
      if (this.confirmAction.type === 'paper-parse-question-save') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消解析题目保存'; }
        return true;
      }
      if (this.confirmAction.type === 'paper-parse-verify-submit') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消提交 AI 解析'; }
        return true;
      }
      if (this.confirmAction.type === 'paper-bulk-upload') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消题库入库'; }
        return true;
      }
      if (this.confirmAction.type === 'paper-upload-complete') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消解析完成提交'; }
        return true;
      }
      if (this.confirmAction.type === 'paper-verify-all') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消全题校验'; }
        return true;
      }
      if (this.confirmAction.type === 'teaching-plan-template-delete') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消删除教案模板'; }
        return true;
      }
      if (this.confirmAction.type === 'teaching-plan-template-save') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消保存教案模板'; }
        return true;
      }
      if (this.confirmAction.type === 'resource-error-submit') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消报错反馈'; }
        return true;
      }
      if (this.confirmAction.type === 'resource-tts-create') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消语音生成'; }
        return true;
      }
      if (this.confirmAction.type === 'paper-parse-create') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; if (this.paperUploadFlow) this.paperUploadFlow.step = 'paths'; this.message = '已取消解析任务创建；已上传文件保留在 OSS，未自动删除'; }
        return true;
      }
      if (this.confirmAction.type === 'custom-standard-delete') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; this.message = '已取消删除自定义标准'; }
        return true;
      }
      if (this.confirmAction.type === 'custom-standard-edit') {
        if (str === 'y' || str === 'Y') { const action = this.confirmAction; this.confirmAction = null; return this.executeConfirmedAction(action); }
        if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction.view.customStandardNameEdit = null; this.confirmAction = null; this.message = '已取消编辑自定义标准'; }
        return true;
      }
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
            const targetClass = this.rosterTool.classes.find(row => Number(row.id) === Number(action.classId));
            const targetClassName = targetClass?.name || `班级 ${action.classId}`;
            this.message = `学生「${action.name}」账号 ${action.username} 已在「${result.clsName || '其他班级'}」。确认从原班转入「${targetClassName}」？可能改变学生班级归属；按 y 强制转班 / n 取消`;
            this.confirmAction = { ...action, force: true, targetClassName, sourceClassName: result.clsName || '其他班级' };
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
        if (this.features.rosterLabelWriteUncertain) { this.message = '上次学生标签保存结果未知，请先到网页核对'; return true; }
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
    if (this.page === 'browse' && this.browsePage === 'ai-assistants' && (this.assistantHistoryView || this.teachingPlanView || this.bookAssistantContextPicker || this.aiBookGraphView)) {
      if (str === 'q' || str === 'Q') { this.stopClassroomPolling(); return false; }
      return this.handleBrowse(str, key);
    }
    if (this.page === 'browse' && this.browsePage === 'paper-tasks') {
      if (str === 'q' || str === 'Q') { this.stopClassroomPolling(); return false; }
      return this.handleBrowse(str, key);
    }
    if (this.page === 'browse' && this.questionEditor) {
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
    if (this.profilePasswordInput !== null || this.profilePasswordAgainInput !== null) return this.handlePasswordInput(str, key);
    if (this.legacyStudyWorkExportPathInput !== null) {
      if (key.name === 'escape') { this.legacyStudyWorkExportPathInput = null; this.message = '已取消 CSV 导出'; }
      else if (key.name === 'backspace') this.legacyStudyWorkExportPathInput = this.legacyStudyWorkExportPathInput.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') {
        const filePath = this.legacyStudyWorkExportPathInput.trim();
        this.legacyStudyWorkExportPathInput = null;
        return this.operation(async () => {
          const detail = this.legacyStudyWorkDetail || await this.features.loadLegacyStudyWorkDetail(this.studyForm());
          const gradeName = this.studyGradeOptions().find(item => item.id === Number(this.studyGradeId))?.name || '';
          const classNames = this.studyClassOptions().filter(item => this.studyClassIds.map(Number).includes(item.id)).map(item => item.name);
          const content = this.features.buildLegacyStudyWorkCsv(detail, {
            gradeName, classNames,
            beginDate: this.studyBegin || this.studyRangeDates().beginDate,
            endDate: this.studyEnd || this.studyRangeDates().endDate,
          });
          const result = await this.features.saveLegacyStudyWorkCsv(content, filePath);
          this.legacyStudyWorkDetail = detail;
          this.message = `旧版任务统计已导出：${result.filePath}（${result.size} 字节）`;
        });
      } else if (key.name === 'space') this.legacyStudyWorkExportPathInput += ' ';
      else if (str && str.length === 1 && !/[\x00-\x1f\x7f]/.test(str) && this.legacyStudyWorkExportPathInput.length < 1024) this.legacyStudyWorkExportPathInput += str;
      return true;
    }
    if (this.legacyStudyScoreExportPathInput !== null) {
      if (key.name === 'escape') { this.legacyStudyScoreExportPathInput = null; this.message = '已取消班级成绩导出'; }
      else if (key.name === 'backspace') this.legacyStudyScoreExportPathInput = this.legacyStudyScoreExportPathInput.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') {
        const filePath = this.legacyStudyScoreExportPathInput.trim();
        this.legacyStudyScoreExportPathInput = null;
        return this.operation(async () => {
          const view = this.legacyStudyScoreClass;
          if (!view) throw new Error('当前没有可导出的班级成绩');
          const { beginDate, endDate } = this.studyRangeDates();
          const dates = { className: view.row.class_name || '', beginDate: this.studyBegin || beginDate, endDate: this.studyEnd || endDate };
          const subjectsMode = view.mode === 'subjects';
          const subjectId = view.detail.subjects?.[0]?.subject_id;
          const subjectName = this.legacyStudyScore?.subjects?.find(subject => Number(subject.id) === Number(subjectId))?.name || view.detail.subjects?.[0]?.subject_name || '';
          const content = subjectsMode
            ? this.features.buildLegacyStudySubjectScoreCsv(view.detail, { ...dates, subjectName })
            : this.features.buildLegacyStudyScoreCsv(view.detail, dates);
          const result = await this.features.saveLegacyStudyScoreCsv(content, filePath);
          this.message = `旧版${subjectsMode ? '学科任务' : '班级'}成绩已导出：${result.filePath}（${result.size} 字节）`;
        });
      } else if (key.name === 'space') this.legacyStudyScoreExportPathInput += ' ';
      else if (str && [...str].length === 1 && !/[\x00-\x1f\x7f]/.test(str) && this.legacyStudyScoreExportPathInput.length < 1024) this.legacyStudyScoreExportPathInput += str;
      return true;
    }
    if (this.profileHeadPathInput !== null) {
      if (key.name === 'escape') { this.profileHeadPathInput = null; this.message = '已取消头像上传'; }
      else if (key.name === 'backspace') this.profileHeadPathInput = this.profileHeadPathInput.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') {
        const filePath = this.profileHeadPathInput.trim(); this.profileHeadPathInput = null;
        if (!filePath) this.message = '头像图片路径不能为空';
        else return this.operation(async () => {
          let url;
          try { url = await this.features.uploadTeacherHead(filePath); }
          catch (error) { if (String(error.message).includes('结果未知')) this.profileHeadUploadUncertain = true; throw error; }
          this.profileHeadPendingUrl = url;
          this.confirmAction = { type: 'profile-head-register', url };
          this.message = `图片已上传，确认登记新头像 ${url}？按 y 登记 / n 取消（取消不会删除已上传文件）`;
        });
      } else if (key.name === 'space') this.profileHeadPathInput += ' ';
      else if (str && str.length === 1 && !/[\x00-\x1f\x7f]/.test(str) && this.profileHeadPathInput.length < 1024) this.profileHeadPathInput += str;
      return true;
    }
    if (this.profileHeadPendingUrl) {
      if (str === 'r' || str === 'R') {
        this.confirmAction = { type: 'profile-head-register', url: this.profileHeadPendingUrl };
        this.message = `确认重新登记已上传头像 ${this.profileHeadPendingUrl}？仅在已核对网页未更新时按 y；n 取消`;
      } else this.message = '头像已上传但尚未登记；按 r 确认登记已有文件（不重新上传），先核对网页状态';
      return true;
    }
    if (this.profileNameInput !== null) {
      if (key.name === 'escape') { this.profileNameInput = null; this.message = '已取消姓名修改'; }
      else if (key.name === 'backspace') this.profileNameInput = [...this.profileNameInput].slice(0, -1).join('');
      else if (key.name === 'return' || key.name === 'enter') {
        const name = this.profileNameInput.trim();
        this.profileNameInput = null;
        if ([...name].length < 2 || [...name].length > 5 || !/^\p{Script=Han}+$/u.test(name)) this.message = '姓名需为 2～5 个汉字';
        else { this.confirmAction = { type: 'profile-name', name }; this.message = `确认将教师姓名修改为「${name}」？按 y 确认 / n 取消`; }
      } else if (str && str.length === 1 && [...this.profileNameInput].length < 5) this.profileNameInput += str;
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
    if (this.scoreSearch !== null) {
      if (key.name === 'escape') { this.scoreSearch = null; this.scoreSearchText = ''; this.cursor = 0; this.message = '已清除姓名筛选'; }
      else if (key.name === 'return' || key.name === 'enter') { this.scoreSearch = null; this.cursor = 0; this.selected.clear(); this.message = `姓名筛选：${this.scoreSearchText || '全部'}`; }
      else if (key.name === 'backspace') this.scoreSearchText = this.scoreSearchText.slice(0, -1);
      else if (str && str.length === 1 && this.scoreSearchText.length < 40) this.scoreSearchText += str;
      return true;
    }
    if (this.scoreDateInput !== null) {
      if (key.name === 'escape') this.scoreDateInput = null;
      else if (key.name === 'backspace') this.scoreDateInput = this.scoreDateInput.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') {
        const [startDate, endDate, ...extra] = this.scoreDateInput.split(',').map(value => value.trim());
        const valid = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
        this.scoreDateInput = null;
        if (extra.length || !valid(startDate) || !valid(endDate) || startDate > endDate) this.message = '日期格式无效，请输入 YYYY-MM-DD,YYYY-MM-DD（Esc 取消）';
        else return this.operation(async () => { this.store.scoreDateRange = { start_date: startDate, end_date: endDate }; this.history = false; this.cursor = 0; if (this.scoreGroupMode) await this.store.loadGroupsForScore(this.className, this.subject); else await this.store.load(this.className, this.subject); this.message = `评分日期：${startDate} 至 ${endDate}`; });
      } else if (str && /^[0-9,-]$/.test(str) && this.scoreDateInput.length < 21) this.scoreDateInput += str;
      return true;
    }
    if (this.page === 'browse' && this.browsePage === 'resources' && this.resourceSource === 'errors' && ['t', 'u', 'q', 'a'].includes(str)) return this.handleBrowse(str, key);
    if (str === 'q' || str === 'Q') { this.stopClassroomPolling(); return false; }
    // 账号面板是全局覆盖层，优先于页面键位。
    if (this.accountPicker) return this.handleAccountPicker(str, key);
    if (str === 'H' && key.shift && this.live) {
      if (this.profileHeadUploadUncertain) { this.message = '上次头像 OSS 上传结果未知；请先到网页核对，不会再次上传'; return true; }
      if (this.profileHeadPendingUrl) { this.message = '头像已上传但未登记；请先核对网页状态，避免产生孤立文件'; return true; }
      this.profileHeadPathInput = ''; this.message = '输入 JPEG/PNG 图片路径（最大 1MB）；Enter 上传，Esc 取消'; return true;
    }
    // 讲义页 u 是撤回，账号切换在该页用 Shift+U，避免抢键。
    if ((str === 'U' || (str === 'u' && this.page !== 'browse')) && this.live) {
      return this.openAccountPicker();
    }
    if (str === 'P' && this.live && this.page !== 'browse') { this.profileNameInput = ''; this.message = '输入新姓名（2～5 个汉字），Enter 预览，Esc 取消'; return true; }
    if (str === 'C' && key.shift && this.live) { this.confirmAction = { type: 'account-cancel', stage: 1 }; this.message = '账号注销不可恢复，将永久删除当前账号；按 y 继续 / n 取消'; return true; }
    if (str === 'P' && key.shift && this.live && this.page === 'browse') { this.profilePasswordInput = ''; this.message = '输入新密码（6～16 位，仅数字、小写字母、_、$），输入不回显；Enter 继续'; return true; }
    if (this.page === 'browse' && this.browsePage === 'exam-scores' && this.examScoreReportView) return this.handleBrowse(str, key);
    if (this.page === 'browse' && this.browsePage === 'current-exams') return this.handleCurrentExam(str, key);
    if (this.page === 'browse' && this.taskDetail) {
      if (str === 'q' || str === 'Q') { this.stopClassroomPolling(); return false; }
      return this.handleTaskDetail(str, key);
    }
    // 通知页自行处理 b（详情→列表）与 Esc；全局返回键跳过该页。
    if (str === 'b' && this.page === 'features' && this.featureDetail) { this.featureDetail = false; this.featureDetailRaw = false; this.featureIndex = this.featureClassIndex; this.message = '返回综合评价列表'; return true; }
    if (str === 'b' && this.page === 'workspace') { this.page = 'score'; this.stopClassroomPolling(); this.clearHandoutFlow(); this.message = '返回学生评分'; return true; }
    if (str === 'b' && !['score', 'notice', 'workspace'].includes(this.page) && !(this.page === 'browse' && ['study', 'smart-push'].includes(this.browsePage)) && !(this.page === 'features' && this.featurePage === 'classroom' && this.features?.classroomWorkspace && ['analysis', 'handout-detail'].includes(this.classroomView))) { this.page = 'score'; this.stopClassroomPolling(); this.clearHandoutFlow(); this.message = '返回学生评分'; return true; }
    if (this.page === 'browse' && this.browsePage === 'resources' && str === 'f') return this.handleBrowse(str, key);
    if (str === 'w' && this.live) { this.page = 'workspace'; this.catalogDetail = null; this.message = '接口处置工作台 · ↑↓ 选择 · Enter 查看功能对应'; return true; }
    // 考试页 f 是切换视图（我的班级/试卷/任务），其它页面 f 进入班级浏览。
    if (str === 'f' && this.live && !(this.page === 'browse' && this.browsePage === 'exams')) { this.page = 'features'; this.featurePage = 'classes'; this.featureDetail = false; this.featureIndex = 0; this.message = '班级与学生浏览 · 只读'; return this.loadFeaturePage(); }
    if (this.page === 'score' && this.store instanceof RealStore && !this.history && str === 'g') {
      if (!this.live) { this.message = '小组评分仅在真实账号模式可用'; return true; }
      this.scoreGroupMode = !this.scoreGroupMode;
      this.cursor = 0;
      this.selected.clear();
      this.scoreSearchText = '';
      this.scoreSearch = null;
      if (!this.scoreGroupMode) return this.refresh();
      return this.operation(async () => { await this.store.loadGroupsForScore(this.className, this.subject); this.message = `小组评分 · 已读取 ${this.store.groups.length} 个小组`; });
    }
    if (str === 'g' && this.page !== 'features' && !this.rosterTool) { this.page = 'browse'; this.browseIndex = 0; this.message = '教学资源浏览 · ↑↓ 选择 · 1-9 切换'; return this.loadBrowsePage(); }
    if (str === 'G' && this.live && !(this.page === 'browse' && this.browsePage === 'ai-assistants')) return this.openRosterTools();
    if (this.page === 'notice') return this.handleNotice(str, key);
    // 窄终端不显示侧栏，用 N 直达通知页。
    if (str === 'N' && this.live && this.page !== 'notice') return this.openMainTab('notice');
    if (this.page === 'features') return this.handleFeatures(str, key);
    if (this.page === 'browse') return this.handleBrowse(str, key);
    if (this.page === 'workspace') {
      if (this.catalogDetail) {
        if (key.name === 'escape' || str === 'b') this.catalogDetail = null;
        else if (key.name === 'return' || key.name === 'enter') this.catalogDetail = null;
        else if (str !== 'x') return true;
        if (!this.catalogDetail) { this.message = '返回接口目录'; return true; }
      }
      const visible = apiCatalog.filter(e => !this.catalogFilter || `${e.id} ${e.module} ${e.template}`.toLowerCase().includes(this.catalogFilter.toLowerCase()));
      this.catalogIndex = Math.max(0, Math.min(this.catalogIndex, Math.max(0, visible.length - 1)));
      if (key.name === 'down' || str === 'j') this.catalogIndex = Math.min(Math.max(0, visible.length - 1), this.catalogIndex + 1);
      else if (key.name === 'up' || str === 'k') this.catalogIndex = Math.max(0, this.catalogIndex - 1);
      else if (key.name === 'return' || key.name === 'enter') {
        const entry = visible[this.catalogIndex];
        if (!entry) this.message = '目录中没有可选接口';
        else {
          this.catalogDetail = { entry, treatment: catalogTreatment(entry) };
          this.catalogResult = '';
          this.message = `${entry.id} · ${this.catalogDetail.treatment.statusLabel}`;
        }
      } else if (str === 'x') {
        const entry = visible[this.catalogIndex];
        const execution = catalogExecution(entry);
        if (!entry || !execution.executable) this.message = `${entry?.id || '当前接口'} · 未列入已核验的只读执行清单`;
        else return this.operation(async () => {
          const data = await this.store.client.catalogRequest(entry);
          this.catalogResult = JSON.stringify(data, null, 2).slice(0, 5000);
          this.message = `${entry.id} · 只读请求完成`;
        });
      } else if (str === 'y') {
        const entry = visible[this.catalogIndex];
        if (entry?.id !== 'GET_SYS_CODE') this.message = '当前接口没有专用字典查询操作';
        else return this.operation(async () => { const data = await this.store.client.catalogRequest(entry, { params: { key: 'AI_SET_QUESTION_YY_YD' } }); this.catalogResult = JSON.stringify(data, null, 2).slice(0, 5000); this.message = 'AI 题目载体字典读取完成（只读）'; });
      } else if (str === '/') { this.catalogFilter = ''; this.catalogIndex = 0; this.message = '目录筛选已清空'; }
      return true;
    }
    if (str === 'r' && this.live) return this.refresh();
    if (this.page === 'score' && !this.history && str === '/') {
      this.scoreSearch = '';
      this.scoreSearchText = '';
      this.selected.clear();
      this.message = '输入姓名筛选，Enter 应用，Esc 清除';
      return true;
    }
    if (this.page === 'score' && !this.history && str === 'D') { this.scoreDateInput = ''; this.message = '输入开始日期,结束日期；如 2026-11-01,2026-11-29'; return true; }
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
      if (this.live) return this.scoreGroupMode ? this.operation(async () => { await this.store.loadGroupsForScore(this.className, this.subject); this.message = `小组评分 · ${this.subject} · ${this.store.groups.length} 个小组`; }) : this.refresh();
    } else if (str === 'h') {
      this.historyOffset = 0;
      this.history = !this.history;
      if (this.live && this.history) return this.loadHistory();
    }
    else if (!this.history && this.scoreRows.length) {
      const rows = this.scoreRows;
      if (key.name === 'down' || str === 'j') this.cursor = (this.cursor + 1) % rows.length;
      else if (key.name === 'up' || str === 'k') this.cursor = (this.cursor - 1 + rows.length) % rows.length;
      else if (str === ' ') {
        if (this.scoreGroupMode) return true;
        const id = rows[this.cursor].id;
        if (this.selected.has(id)) this.selected.delete(id); else this.selected.add(id);
      } else if (str === 'a' && !this.scoreGroupMode) this.selected = this.selected.size === this.students.length ? new Set() : new Set(this.students.map(s => s.id));
      else if (['+', '=', '-', '2', '3'].includes(str)) {
        const delta = { '+': 1, '=': 1, '-': -1, '2': 2, '3': 3 }[str];
        if (this.scoreGroupMode) {
          const group = rows[this.cursor];
          this.confirmAction = { type: 'score-group', groupId: group.id, name: group.name, delta };
          const range = this.store.scoreDateRange ? `${this.store.scoreDateRange.start_date} 至 ${this.store.scoreDateRange.end_date}` : '本周';
          this.message = `确认给 ${this.className}/${this.subject} 小组「${group.name}」${delta > 0 ? '加' : '减'} ${Math.abs(delta)} 分（${range}）？按 y 确认 / n 取消`;
        } else this.prepare(delta);
      }
      else if (str === 's') this.input = '';
    }
    return true;
  }

  handlePasswordInput(str, key = {}) {
    const again = this.profilePasswordAgainInput !== null;
    const field = again ? 'profilePasswordAgainInput' : 'profilePasswordInput';
    if (key.name === 'escape') {
      this.profilePasswordInput = null;
      this.profilePasswordAgainInput = null;
      this.message = '已取消密码修改';
    } else if (key.name === 'backspace') this[field] = this[field].slice(0, -1);
    else if (key.name === 'return' || key.name === 'enter') {
      if (!again) {
        if (this.profilePasswordInput.length < 6 || this.profilePasswordInput.length > 16 || /[^$_0-9a-z]/.test(this.profilePasswordInput)) {
          this.profilePasswordInput = null;
          this.message = '密码格式不符合网页规则（6～16 位数字、小写字母、_ 或 $）';
        } else {
          this.profilePasswordAgainInput = '';
          this.message = '再次输入新密码以确认；输入不会回显';
        }
      } else {
        const password = this.profilePasswordInput;
        const matches = password === this.profilePasswordAgainInput;
        this.profilePasswordInput = null;
        this.profilePasswordAgainInput = null;
        if (!matches) this.message = '两次输入不一致，请重新开始';
        else {
          this.confirmAction = { type: 'profile-password', password };
          this.message = '确认修改登录密码？成功后将退出并要求重新登录；按 y 确认 / n 取消';
        }
      }
    } else if (str && str.length === 1 && this[field].length < 16 && /^[a-z0-9_$]$/.test(str)) {
      this[field] += str;
      this.message = `${again ? '再次输入' : '新密码'}：已输入 ${this[field].length} 位（内容不回显）`;
    }
    return true;
  }

  async executeConfirmedAction(action) {
    if (!this.live) { this.message = '此操作仅连接生产 API'; return true; }
    if (action.type === 'server-logout') return this.logoutAndExit();
    return this.operation(async () => {
      if (action.type === 'profile-name') {
        const name = await this.features.changeTeacherName(action.name);
        this.store.user = name;
        this.message = `姓名已修改为「${name}」；网页下次重新载入时同步`;
      } else if (action.type === 'profile-password') {
        await this.features.changeTeacherPassword(action.password);
        action.password = '';
        this.exitOutcome = { type: 'login' };
        this.message = '密码修改成功，即将返回登录流程';
      } else if (action.type === 'teaching-tool-generate') {
        const result = await this.features.generateTeachingTool(action.payload);
        this.teachingToolView = { ...action.view, result };
        this.message = `生成已完成 · chat_id ${result.chatId} · 按 o 安全打开，c 复制链接`;
      } else if (action.type === 'score-group') {
        const subjectId = this.store.metadata.get(this.className)?.subjects.find(item => item.name === this.subject)?.id;
        if (this.subject === '全部学科' || this.subject === '暂无学科' || Number(subjectId) <= 0) throw new Error('请选择具体学科后再评分');
        await this.store.applyGroup(this.className, this.subject, action.groupId, action.delta);
        this.message = `已提交小组「${action.name}」${signed(action.delta)} 分；请勿重复提交`;
        try { await this.store.loadGroupsForScore(this.className, this.subject); } catch { this.message += '；刷新列表失败，请按 r 重读核对'; }
      } else if (action.type === 'resource-collect') {
        await this.features.toggleResourceCollection(action.row);
        this.resourcePage = 1;
        this.message = `资源「${action.name}」收藏请求已确认，正在重读列表`;
        try { await this.loadBrowsePage(); } catch { this.message = '收藏请求已发送，但列表刷新失败；请按 r 核对，勿重复操作'; }
      } else if (action.type === 'resource-copy') {
        try {
          await this.features.copyResourceToHandout(action.handout.id, action.resource);
          this.resourceCopyPicker = null;
          this.message = `资源「${action.resource.name || action.resource.resource_id}」已复制到讲义「${action.handout.name}」`;
        } catch (error) {
          if (error?.uncertain) this.resourceCopyPicker = null;
          throw error;
        }
      } else if (action.type === 'external-question-copy-submit') {
        const copy = action.copy;
        const mapped = await this.features.copyExternalQuestions({ questionIds: copy.questionIds, catalogId: copy.catalogId, pref: copy.pref, questionTypes: copy.questionTypes });
        const mappings = new Map(mapped.map(item => [item.origin_id, item]));
        const rows = this.browseRows.map(row => {
          const originId = Number(row.q_id ?? row.question_id ?? row.resource_id ?? row.id);
          const entry = mappings.get(originId);
          return entry ? { ...row, resource_id: entry.local_id, q_type_name: entry.q_type_name, copied_from_external: originId } : row;
        });
        if (this.resourceSource === 'external') this.features.externalResourceRows = rows;
        for (const id of copy.questionIds) this.externalQuestionSelection.delete(id);
        this.externalQuestionCopy = null;
        this.resourcePage = 1;
        this.message = `已复制 ${mapped.length} 道外部题至「${copy.catalogName}」；本地映射已回填，请核对列表`;
      } else if (action.type === 'assistant-collect') {
        const state = await this.features.toggleAssistantCollection(action.assistant);
        this.message = `助手「${action.assistant.assistant_name}」已${state ? '收藏' : '取消收藏'}`;
      } else if (action.type === 'assistant-chat-rename') {
        const title = await this.features.renameAssistantChat({ chatId: action.chat.chat_id, title: action.title });
        action.chat.title = title;
        this.assistantHistoryTitleInput = null;
        this.message = '会话标题已更新';
      } else if (action.type === 'assistant-chat-delete') {
        await this.features.deleteAssistantChat(action.chat.chat_id);
        this.features.assistantHistory = this.features.assistantHistory.filter(item => item.chat_id !== action.chat.chat_id);
        if (this.assistantHistoryView?.chat?.chat_id === action.chat.chat_id) this.assistantHistoryView.messages = null;
        this.assistantHistoryView.index = Math.min(this.assistantHistoryView.index, Math.max(0, this.features.assistantHistory.length - 1));
        this.message = '会话已删除';
      } else if (action.type === 'assistant-message-evaluate') {
        await this.features.evaluateAssistantMessage({ message: action.message, thumbs: action.thumbs });
        this.message = `已${action.thumbs === 0 ? '取消评价' : action.thumbs === 1 ? '赞' : '踩'} AI 消息`;
      } else if (action.type === 'assistant-completion-save') {
        const message = action.message;
        const msgId = await this.features.saveAssistantCompletion({
          content: message.content,
          reasoningContent: message.reasoning_content,
          chatId: message.chat_id,
          previousResponseId: message.previous_response_id,
          assistantId: action.view.assistant.assistant_id,
          bookInfo: action.view.bookInfo,
        });
        message.msg_id = msgId;
        message.saved = true;
        action.view.saving = false;
        action.view.completed = false;
        this.message = `AI 回复已保存 · msg_id ${msgId}`;
      } else if (action.type === 'assistant-attachment-upload') {
        const item = await this.features.uploadAiAttachmentFile(action.filePath);
        action.view.resources = [...(action.view.resources || []), item];
        action.view.resourceIndex = action.view.resources.length - 1;
        this.message = `附件已上传：${item.name} · 按 p 可确认解析，s 输入消息发送`;
      } else if (action.type === 'assistant-attachment-parse') {
        await this.features.parseAiAttachment(action.item, action.view.assistant.assistant_id);
        this.message = `附件解析完成：${action.item.name} · 内容可随对话发送`;
      } else if (action.type === 'ai-correction-save') {
        await this.features.saveAiCorrectionDetail(action.taskDetailId, action.item);
        this.message = `AI 批改结果「${action.item.title}」已保存；按 r 重读详情核对`;
      } else if (action.type === 'ai-correction-submit') {
        await this.features.submitAiCorrectionStudent(action.params);
        const student = action.student;
        student.correct_status = 1;
        student.current_status = 2;
        student.isCorrectComplete = true;
        student.result = 0;
        this.message = `AI 批改请求已确认成功：${student.stu_name || student.stu_id} · 请刷新候选核对`;
      } else if (action.type === 'ai-correction-batch') {
        const fresh = await this.features.loadAiCorrectionQuestions({ objectType: action.objectType, objectId: action.objectId, receiveType: action.receiveType, classId: action.classId });
        const question = fresh.questions.find(item => Number(item.q_id) === action.questionId);
        const group = question?.correct_list?.find(item => Number(item.correct_status) === 0);
        const selected = new Set(action.students.map(student => `${Number(student.stu_id)}:${Number(student.detail_id)}`));
        const students = (group?.stu_list || []).filter(student => selected.has(`${Number(student.stu_id)}:${Number(student.detail_id)}`));
        if (students.length !== selected.size) throw new Error('所选学生候选状态已变化；未提交，请刷新后重新选择');
        const standard = fresh.standards.find(item => item.name === question.q_type_name)?.modelList?.[0];
        if (!standard?.id || String(standard.id) !== String(action.standardId) || Number(question.q_type_id) !== action.questionTypeId) throw new Error('AI 标准或题型已变化；未提交，请刷新后重新选择');
        await this.features.submitAiCorrectionBatch({ objectType: action.objectType, objectId: action.objectId, subjectId: fresh.subjectId, classId: action.classId, stageId: action.stageId, questions: [{ question, ask: question.ask_list?.[0], students, standardId: standard.id, questionTypeId: question.q_type_id }] });
        this.message = `AI 批量批改请求已确认成功：第 ${question.q_no} 题 · ${students.length} 名学生 · 请刷新候选核对`;
      } else if (action.type === 'correction-submit' || action.type === 'correction-image-upload') {
        if (action.type === 'correction-image-upload') {
          const imageUrl = await this.features.uploadCorrectionImage(action.params.imageFilePath, {
            studentId: action.params.student.stu_id,
            questionId: action.params.question.q_id,
            askId: action.params.ask.ask_id,
            imageIndex: 0,
          });
          action.params.imageUrl = imageUrl;
          delete action.params.imageFilePath;
          action.view.studentQuestion.pendingCorrectionImageUrl = imageUrl;
          this.message = `批注图片已上传并关联当前作答：${imageUrl} · 请选择判分结论后确认提交`;
          return;
        }
        await this.features.submitCorrection(action.params);
        action.view.gradeDraft = null;
        this.correctionRefreshRequired = true;
        this.message = `批改请求已确认成功：${action.student.stu_name || action.student.stu_id} · 正在重读核对`;
        const previousQuestion = action.view.studentQuestion;
        action.view.refreshQuestion = previousQuestion.question;
        await this.openCorrectionQuestion(action.view, previousQuestion.question);
        if (action.view.studentQuestion !== previousQuestion) {
          action.view.refreshQuestion = null;
          this.correctionRefreshRequired = false;
        } else {
          this.message = '批改请求成功响应已收到，但刷新失败；请先按 r 核对，勿重复提交';
        }
      } else if (action.type === 'correction-return') {
        await this.features.returnTaskQuestion(action.params);
        action.view.refreshQuestion = action.params.question;
        action.view.studentQuestion = null;
        this.correctionRefreshRequired = true;
        this.message = `已退回「${action.student.stu_name || action.student.stu_id}」的作业题目；请按 r 重读核对，勿重复退回`;
      } else if (action.type === 'custom-standard-delete') {
        await this.features.deleteCustomCorrectionStandard(action.standard.id);
        action.view.customStandards = action.view.customStandards.filter(item => Number(item.id) !== Number(action.standard.id));
        action.view.customStandardResult.total = Math.max(0, action.view.customStandardResult.total - 1);
        action.view.customStandardIndex = Math.min(action.view.customStandardIndex, Math.max(0, action.view.customStandards.length - 1));
        this.message = `标准「${action.standard.name || action.standard.id}」已请求删除；正在刷新列表核对`;
        try { await this.loadCustomCorrectionStandards(action.view, action.view.customStandardPage); }
        catch { this.message = '删除请求已响应，但刷新失败；按 r 核对，不要重复删除'; }
      } else if (action.type === 'custom-standard-edit') {
        if (this.features.customStandardWriteUncertain) throw new Error('上次自定义标准写入结果未知，请先到网页核对');
        await this.features.editCustomCorrectionStandard(action.modeInfo);
        try {
          await this.loadCustomCorrectionStandards(action.view, action.view.customStandardPage);
          this.features.customStandardWriteUncertain = false;
          this.message = `标准「${action.modeInfo.name}」已更新并刷新列表`;
        } catch {
          this.message = '保存请求已响应，但列表刷新失败；已锁定标准写入，请到网页核对后按 r 重读';
        }
      } else if (action.type === 'resource-remove') {
        await this.features.removeResource(action.row);
        this.message = `资源「${action.name}」移除请求已确认，正在重读列表`;
        try { await this.loadBrowsePage(); } catch { this.message = '移除请求已发送，但列表刷新失败；请按 r 核对，勿重复操作'; }
      } else if (action.type === 'material-transcode-delete') {
        await this.features.deleteMaterialTranscode(action.transcodeTaskId);
        this.resourceDetail.transcodeRefreshRequired = true;
        this.resourceDetail.materialDetail = await this.features.loadMaterialDetail(action.materialId);
        this.resourceDetail.transcodeRefreshRequired = false;
        this.message = '转码任务删除请求已响应，素材详情已刷新';
      } else if (action.type === 'material-metadata-edit') {
        await this.features.editMaterialMetadata(action.material);
        this.resourceDetail.materialDetail = await this.features.loadMaterialDetail(action.material.m_id);
        this.features.resourceWriteUncertain = false;
        this.message = '素材元数据已提交并刷新详情';
      } else if (action.type === 'material-add-submit') {
        const flow = action.flow;
        try {
          await this.features.addMaterial(flow.items, { catalogId: flow.catalogId, gradeId: flow.gradeId, teacherName: this.store.user });
          this.materialAddFlow = null;
          this.resourcePage = 1;
          this.message = '素材登记已成功响应，正在刷新我的素材';
          try { await this.loadBrowsePage(); } catch { this.message = '素材登记成功响应已收到，但列表刷新失败；请手动刷新核对'; }
        } catch (error) {
          if (error?.uncertain) this.materialAddFlow = null;
          throw error;
        }
      } else if (action.type === 'paper-scan-reparse') {
        await this.features.reparsePaperScanStudent(action.params);
        this.message = `已为学生 ${action.params.studentId} 发起重新解析；请重新打开扫描详情核对，不自动轮询或重试`;
      } else if (action.type === 'paper-scan-assign') {
        await this.features.assignPaperScanStudents(action.params);
        this.paperScanBatchView = false;
        this.paperScanBatchMode = 'recognized';
        this.paperScanBatchIndex = 0;
        this.message = '扫描学生指派请求已响应；请到网页核对解析批改结果，不自动重试';
      } else if (action.type === 'paper-scan-image-register') {
        const image = action.image;
        try {
          await this.features.client.request('/tea/test/no_pad/reviced_task_img/', {
            body: { obj_id: Number(action.objectId), class_id: Number(action.classId), img_url_list: [image.url], correct_display_6: 0, identifier: action.identifier },
            writeIntent: true,
          });
          if (this.paperScannerSession) {
            this.paperScannerSession.registered += 1;
            this.paperScannerSession.pendingImage = null;
          }
          this.message = `扫描图片登记请求已响应（批次 ${action.identifier}）；自动批改固定关闭`;
        } catch (error) {
          if (error?.uncertain) {
            this.paperScannerUncertain = true;
            if (this.paperScannerSession) {
              this.paperScannerSession.pendingImage = null;
              this.paperScannerSession.status = 'uncertain';
            }
            this.confirmAction = null;
            if (this.paperScannerSocket && this.paperScannerSocket.readyState < WebSocket.CLOSING) this.paperScannerSocket.close(1011, 'write result unknown');
            this.message = '扫描登记结果未知；已停止接收，请到网页核对，禁止重试';
          }
          throw error;
        }
      } else if (action.type === 'paper-scan-delete') {
        await this.features.deletePaperScanStudent(action.params);
        this.paperScanDetail = null;
        this.paperScanRawDetail = false;
        this.paperScanAnswerIndex = 0;
        this.paperScanImageIndex = 0;
        this.paperScanDeleteRefreshRequired = { ...action.params };
        try {
          this.paperScanPicker.students = await this.features.loadPaperScanStudents({ objectId: action.params.objectId, classId: action.params.classId });
          this.paperScanPicker.index = Math.min(this.paperScanPicker.index, Math.max(0, this.paperScanPicker.students.length - 1));
          this.paperScanDeleteRefreshRequired = null;
          this.message = `已请求删除学生 ${action.params.studentId} 的扫描作答；名单已刷新，请核对结果`;
        } catch {
          this.message = `删除请求已响应，但扫描名单刷新失败；按 r 核对，不要重复删除学生 ${action.params.studentId}`;
        }
      } else if (action.type === 'paper-scan-answer-save') {
        await this.features.savePaperScanStudentAnswers(action.params);
        this.paperScanAnswerEdit = null;
        this.paperScanAnswerVerificationRequired = true;
        this.message = '扫描作答保存请求已响应；正在重读详情核对';
        try {
          const detail = await this.features.loadPaperScanStudentDetail(action.params);
          const saved = new Map((detail.user_answer || []).map(answer => [String(answer.q_id), answer]));
          const matches = action.params.answers.every(answer => {
            const actual = saved.get(String(answer.q_id));
            if (!actual || actual.user_answer !== answer.user_answer) return false;
            return (answer.ask_list || []).every((ask, index) => {
              const got = actual.ask_list?.[index];
              return got && String(got.user_score ?? '') === String(ask.user_score ?? '') && String(got.scoring_rate ?? '') === String(ask.scoring_rate ?? '') && String(got.status ?? '') === String(ask.status ?? '');
            });
          });
          this.paperScanDetail = { ...detail, user_id: action.params.studentId, student_name: this.paperScanDetail?.student_name || '' };
          this.paperScanRawDetail = false;
          this.paperScanAnswerIndex = 0;
          if (matches) {
            this.paperScanAnswerVerificationRequired = false;
            this.features.paperScanAnswerWrites.delete(`${Number(action.params.objectId)}:${Number(action.params.classId)}:${Number(action.params.studentId)}`);
            this.message = '扫描作答已保存并回读核对一致';
          } else this.message = '保存请求已响应，但回读内容不一致；请到网页核对，勿重复保存';
        } catch {
          this.message = '保存请求已响应，但详情回读失败；请到网页核对，勿重复保存';
        }
      } else if (action.type === 'paper-question-delete') {
        await this.features.deletePaperTaskQuestion(action.params);
        this.paperTaskParseResult = null;
    this.paperParseFlow = null;
        this.message = `题目索引 ${action.params.questionIndex} 删除请求已响应；正在刷新任务详情`;
        try {
          this.paperTaskDetail = await this.features.loadPaperTaskDetail(action.params.taskId);
          this.paperTaskDetail.task_id = action.params.taskId;
          this.paperTaskDetailScroll = 0;
          this.message = `题目索引 ${action.params.questionIndex} 删除请求已响应；任务详情已刷新，请核对结果`;
        } catch {
          this.message = `题目索引 ${action.params.questionIndex} 删除请求已响应，但详情刷新失败；按 r 核对，勿重复删除`;
        }
      } else if (action.type === 'paper-question-reparse') {
        await this.features.reparsePaperTaskQuestion(action.params);
        this.paperTaskParseResult = null;
        this.message = `题目索引 ${action.params.questionIndex} 已请求重新解析；按 r 手动刷新任务详情核对，不自动轮询`;
      } else if (action.type === 'paper-question-verify') {
        await this.features.verifyPaperTaskQuestion(action.params);
        this.paperTaskParseResult = null;
        this.message = `题目 ID ${action.params.question.id} 已提交校验；按 r 手动刷新任务详情核对，不自动轮询`;
      } else if (action.type === 'paper-parse-question-save') {
        await this.features.savePaperParsedQuestion(action.params);
        this.message = `题目 ${action.params.question.id} 的解析结构已保存；保存后可继续下一题`;
        const taskId = Number(action.params.taskId);
        const questions = this.paperTaskParseResult?.parse_result || [];
        const next = questions.findIndex(question => question?.ai_status !== 'saved');
        if (next >= 0) {
          this.paperQuestionPicker = { taskId, questions, mode: 'save-parse', index: next };
          this.message += ` · 还剩 ${questions.filter(question => question?.ai_status !== 'saved').length} 道未保存；Enter 继续`;
        }
      } else if (action.type === 'paper-parse-verify-submit') {
        await this.features.submitPaperParseVerification(action.taskId, this.paperTaskParseResult);
        this.message = `任务 ${action.taskId} 已提交 AI 解析；按 q 重新读取解析结果`;
      } else if (action.type === 'paper-bulk-upload') {
        await this.features.uploadPaperParsedQuestions(action.taskId, action.parseResult, {
          stageId: action.stageId, subjectId: action.subjectId,
          isCurrent: () => this.paperTaskDetail?.task_id === action.taskId,
        });
        this.message = `任务 ${action.taskId} 的题目已成功入库；按 C 提交解析完成`;
      } else if (action.type === 'paper-upload-complete') {
        await this.features.completePaperParseUpload(action.taskId, { isCurrent: () => this.paperTaskDetail?.task_id === action.taskId });
        this.message = `任务 ${action.taskId} 已提交解析完成；按 r 刷新核对`;
        try { this.paperTaskDetail = await this.features.loadPaperTaskDetail(action.taskId); this.paperTaskDetail.task_id = action.taskId; }
        catch { this.message = '解析完成请求已响应，但详情刷新失败；请按 r 核对，勿重复提交'; }
      } else if (action.type === 'paper-verify-all') {
        await this.features.verifyAllPaperTaskQuestions(action.params.taskId);
        this.paperTaskParseResult = null;
        this.message = `任务 ${action.params.taskId} 已请求全题校验；按 r 手动刷新详情核对`;
      } else if (action.type === 'printable-paper-pdf-generate') {
        const taskId = await this.features.createPrintablePaperPdf(action.params);
        this.printablePaperView.taskId = taskId;
        this.printablePaperView.taskStatus = 0;
        this.printablePaperView.downloadUrl = '';
        this.message = `PDF 任务 ${taskId} 已创建；按 r 手动查询状态，不会自动轮询`;
      } else if (action.type === 'paper-pdf-generate') {
        this.paperPdfDownloadUrl = await this.features.generateTaskPaperPdf({ taskId: action.taskId });
        this.paperPdfPathInput = action.filePath;
        this.message = `试卷已生成；输入本地保存路径（默认 ${action.filePath}），Enter 下载，Esc 取消下载`;
      } else if (action.type === 'teaching-plan-template-delete') {
        await this.features.deleteTeachingPlanTemplate(action.tempId);
        this.teachingPlanView.index = Math.min(this.teachingPlanView.index, Math.max(0, this.features.teachingPlanTemplates.length - 1));
        this.message = `教案模板「${action.name}」删除请求已响应`;
      } else if (action.type === 'teaching-plan-template-save') {
        await this.features.saveTeachingPlanTemplate(action.info);
        this.teachingPlanView.editor = null;
        await this.features.loadTeachingPlanTemplates();
        this.message = '教案模板保存请求已响应，模板列表已刷新';
      } else if (action.type === 'resource-error-submit') {
        await this.features.submitResourceError(action.feedback);
        this.resourceErrorFeedback = null;
        this.message = '报错反馈已提交；服务端处理状态未确认';
      } else if (action.type === 'resource-tts-create') {
        const taskId = await this.features.createResourceQuestionAudio(action.text);
        this.resourceDetail.questionAudio = { taskId, text: action.text, url: '' };
        this.message = `语音任务 ${taskId} 已创建；按 r 手动查询结果`;
      } else if (action.type === 'question-edit-save') {
        const editor = action.editor;
        const checked = await this.features.checkQuestionKnowledge(editor.draft, editor.source);
        if (this.questionEditor !== editor) throw new Error('页面已切换，未保存题目');
        const saved = await this.features.saveEditedQuestion(editor.source, checked, { isCurrent: () => this.questionEditor === editor });
        editor.source = saved; editor.draft = saved; editor.checked = true; editor.raw = false;
        this.features.setQuestionEditorDraft(saved); this.refreshQuestionEditorFields(editor);
        editor.message = '保存成功并已回读核对一致；可继续编辑或 Esc 返回';
      } else if (action.type === 'paper-parse-create') {
        this.paperUploadFlow = null;
        const taskId = await this.features.uploadAndCreatePaperParseTask({ filePaths: action.filePaths, book: action.book });
        this.paperTaskPage = 1;
        try { await this.loadBrowsePage(); } catch {}
        this.paperTaskDetail = await this.features.loadPaperTaskDetail(taskId);
        this.paperTaskDetail.task_id = taskId;
        this.message = `试卷解析任务 ${taskId} 已创建 · 状态 ${this.paperTaskDetail.status} · 可按 r 手动刷新`;
      } else if (action.type === 'resource-share') {
        const result = await this.features.shareHandout({ ...action.params, allowResourceType: true });
        const existing = Array.isArray(result.exist_user_list) ? result.exist_user_list : [];
        this.message = existing.length
          ? `分享失败：${existing.join('、')} 的【我的资源】内已存在该资源`
          : `已分享「${action.name}」给 ${action.params.teacherIds.length} 位老师`;
      } else if (action.type === 'classroom-start') {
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
        const active = action.type === 'classroom-tool-grade' ? this.features.classroomLive.active : null;
        if (!active?.gradeSubmitted) {
          await this.features.submitClassroomScore({ lessonId, studentIds: ids, score: action.score, objectId: action.objectId || 0, objectType: action.objectType || 8 });
          if (active) {
            active.gradeSubmitted = true;
            active.gradeScore = Number(action.score);
            if (active.kind === 'roll') {
              const record = this.features.classroomLive.rollCalls?.find(item => item.objectId === active.objectId);
              if (record) { record.status = `已评分（${signed(action.score)} 分）`; record.finishedAt = Date.now(); }
            }
          }
        }
        this.classroomScoreSelection.clear();
        const refreshErrors = [];
        try { await this.loadOnlineStudents(); } catch { refreshErrors.push('名册'); }
        try { await this.features.loadClassroomRank(lessonId); } catch { refreshErrors.push('排名'); }
        if (action.type === 'classroom-tool-grade') {
          try {
            await this.features.endClassroomTool(active.objectId, active.endType);
            active.ended = true;
            this.stopClassroomToolPolling();
            this.features.classroomLive.active = null;
          } catch (error) {
            error.message += '；评分已提交，工具仍未结束；按 e 确认单独重试结束，不要重新评分';
            throw error;
          }
        }
        this.message = `课中评分已提交：${ids.length} 人，每人 ${signed(action.score)} 分${refreshErrors.length ? `；${refreshErrors.join('、')}刷新失败，请手动核对` : ''}`;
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
          if (active.kind === 'photo' && active.correcting) throw new Error('请先按 c 确认结束批改，再结束拍照互动');
          if (active.kind === 'roll' && !active.gradeSubmitted) {
            const record = this.features.classroomLive.rollCalls?.find(item => item.objectId === active.objectId);
            if (record && record.status === '待评分') { record.status = '已结束未评分'; record.finishedAt = Date.now(); }
          }
          if (!active.ended) await this.features.endClassroomTool(active.objectId, active.endType);
          active.ended = true;
          this.stopClassroomToolPolling();
          this.features.classroomLive.active = null;
          await this.features.loadClassroomRank(this.features.classroomInfo.lesson_id);
          await this.features.loadOnlineStudents(this.features.classroomInfo.lesson_id);
          this.message = '课堂互动工具已结束';
        }
      } else if (action.type === 'classroom-correction-toggle') {
        const active = this.features.classroomLive.active;
        if (!active || active.kind !== 'photo') throw new Error('当前没有可批改的拍照作答');
        await this.features.setClassroomCorrection({ active: !active.correcting, objectType: 3, objectId: active.objectId, correctType: action.correctType || 2 });
        this.message = active.correcting ? '批改已结束；按 s 刷新批改状态' : '已开始批改';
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
        const previousObjectId = Number(this.features.classroomCurrentHandoutId) || 0;
        const switchingHandout = previousObjectId > 0 && previousObjectId !== Number(action.objectId);
        if (switchingHandout) {
          await this.features.finishClassroomMaterial({ objectId: previousObjectId, lessonId: action.lessonId, fileType: -1 });
          this.features.classroomCurrentHandoutId = 0;
        }
        const detail = await this.features.getClassroomHandoutInfo(action.objectId, action.lessonId);
        this.features.classroomHandoutDetail = detail;
        this.features.classroomHandoutDraw = null;
        const material = (detail.q_list || []).find(item => Number(item.resource_type) === 2 && item.file_url);
        if (material) {
          await this.features.loadClassroomDraw({ classId: this.features.classroomInfo.class_id, objectId: detail.object_id || action.objectId, materialId: material.q_id });
          this.features.classroomHandoutDraw = this.features.classroomLive.draw;
          if (Number(this.features.classroomCurrentHandoutId) !== Number(action.objectId)) {
            await this.features.finishClassroomMaterial({ objectId: action.objectId, lessonId: action.lessonId, fileType: -1 });
            this.features.classroomCurrentHandoutId = Number(action.objectId);
          }
          this.classroomView = 'handout-detail';
          this.message = `课堂讲义已打开：${detail.name || action.objectId} · 批注只读展示`;
        } else {
          this.features.classroomCurrentHandoutId = 0;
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
        this.classroomDrawDrafts.clear();
        this.classroomDrawPointer = null;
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
        this.features.classroomLive.tools = [];
        this.features.classroomLive.toolGroups = [];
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
        await this.features.setStudyFollow({ classId: action.classId, stuId: action.stuId, status: action.status, legacy: action.legacy });
        const key = `${action.classId}:${action.stuId}`;
        if (action.status === -1) this.studyFollow.delete(key); else this.studyFollow.add(key);
        if (this.studyStudentPicker) this.studyStudentPicker.follow = this.studyFollow;
        this.message = action.status === -1 ? `已取消「${action.name}」的特别关注` : `已将「${action.name}」设为特别关注`;
      } else if (action.type === 'recorded-delete') {
        await this.features.deleteRecordedCourse(action.videoId);
        if (this.recordedDetail) this.recordedDetail = null;
        if (this.features.recordedCourses.length === 1 && this.recordedPage > 1) this.recordedPage -= 1;
        this.message = '录播删除请求已响应，正在刷新列表';
        try {
          await this.loadBrowsePage();
          this.message = '录播视频已删除，列表已刷新';
        } catch {
          this.message = '录播删除请求已响应，但列表刷新失败；请按 r 核对，勿重复删除';
        }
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
      } else if (action.type === 'exam-corrector-change') {
        await this.features.assignExamCorrector({ examId: action.examId, classId: action.classId, teacherId: action.teacherId });
        this.message = `已请求将「${action.examName}」在「${action.className}」的批改人变更为「${action.teacherName}」；按 r 刷新列表核对`;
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

  async beginExternalQuestionCopy(resource) {
    const questionIds = [...new Set((Array.isArray(resource) ? resource : [resource]).map(item => Number(item?.resource_id ?? item?.q_id ?? item?.question_id ?? item?.id)).filter(id => Number.isSafeInteger(id) && id > 0))];
    const questionId = questionIds[0];
    if (!questionId || questionIds.length !== (Array.isArray(resource) ? resource.length : 1) || !this.live || this.features.resourceWriteUncertain) { this.message = '外部题目缺少有效 ID、当前非真实会话或资源写入结果未知，已阻止复制'; return true; }
    try {
      const [tree, filters, graph] = await Promise.all([
        this.features.loadExternalCatalogTree(), this.features.loadResourceQuestionFilters({ subjectId: this.features.externalCatalog?.subject_id }), this.features.loadExternalKnowledgeTree(),
      ]);
      const rows = [];
      const visitCatalog = (items, depth = 0) => (items || []).forEach(item => {
        const id = Number(item.id ?? item.c_id) || 0;
        const children = item.children || item.child_list || item.c_list || [];
        if (id) rows.push({ ...item, depth, children: Array.isArray(children) ? children : [] });
        visitCatalog(children, depth + 1);
      });
      visitCatalog(tree);
      const knowledge = [];
      const visitKnowledge = items => (items || []).forEach(item => {
        const id = Number(item.k_id ?? item.id);
        if (id > 0 && !knowledge.some(entry => entry.id === id)) knowledge.push({ id, name: String(item.name || item.k_name || id) });
        visitKnowledge(item.children || item.child_list || []);
      });
      visitKnowledge(graph);
      if (!rows.some(row => !row.children.length) || !filters.types.some(type => type.id > 0) || !knowledge.length) throw new Error('目标教材缺少章节叶节点、题型或知识点候选，未发起预检');
      const resources = Array.isArray(resource) ? resource : [resource];
      this.externalQuestionCopy = { resources, questionIds, resource: resources[0], questionId, rows, knowledge, questionTypes: filters.types.filter(type => type.id > 0), catalogIndex: 0, step: 'catalog' };
      this.message = `选择 ${questionIds.length} 道题的目标教材章节叶节点 · Enter 继续 · Esc 取消`;
    } catch (error) { this.message = error.message || '无法加载外部题目复制所需的教材候选'; }
    return true;
  }

  async beginBookAssistantContext(assistant) {
    if (!this.live) { this.message = '教辅助手上下文选择仅能读取真实教材目录'; return true; }
    return this.operation(async () => {
      const stageId = Number(await this.features.loadStage());
      if (![1, 2, 3].includes(stageId)) throw new Error('当前学段值不在网页已证实范围内');
      const books = await this.features.loadBooks();
      const usable = books.filter(book => Number(book.subject_id) > 0 && Number(book.press_id) > 0 && Number(book.id || book.book_id) > 0 && (stageId === 3 || (Number(book.grade_id) > 0 && Number(book.volume_id) > 0)));
      if (usable.some(book => typeof book.subject_key !== 'string' || book.subject_key.length < 2)) {
        const tree = await this.features.loadBookTree();
        for (const book of usable) {
          if (typeof book.subject_key === 'string' && book.subject_key.length >= 2) continue;
          const matches = tree.filter(node => Number(node.value) === Number(book.subject_id));
          if (matches.length !== 1 || matches[0].prefix.length < 2) throw new Error('教材树无法唯一匹配学科，拒绝构造教辅上下文');
          book.subject_key = matches[0].prefix.slice(0, 2);
        }
      }
      const validBooks = usable.filter(book => typeof book.subject_key === 'string' && book.subject_key.length >= 2);
      if (!validBooks.length) throw new Error('教材列表缺少网页构造 book_info 所需字段');
      this.bookAssistantContextPicker = { assistant, stageId, books: validBooks, bookIndex: Math.max(0, validBooks.findIndex(book => Number(book.id || book.book_id) === Number(this.features.currentCatalog?.book_id || this.features.currentCatalog?.id))), step: 'book' };
      this.message = `为「${assistant.assistant_name}」选择教材 · ↑↓/jk移动 · Enter选章节 · Esc取消`;
    });
  }

  async runExternalQuestionCopyPreflight(copy) {
    try {
      const pref = await this.features.prepareExternalQuestionCopy(copy.questionIds, copy.catalogId);
      copy.pref = pref;
      copy.unconverted = pref.no_switch_info;
      copy.convertIndex = 0;
      this.loadExternalQuestionConversion(copy);
      if (!copy.unconverted.length) return this.confirmExternalQuestionCopy(copy);
      copy.step = 'convert';
      this.message = '逐题选择题型与知识点：t 切题型，空格勾选知识点，n 下一题，Enter 完成转换';
    } catch (error) {
      if (error?.uncertain) this.externalQuestionCopy = null;
      this.message = error.message || '外部复制预检失败';
    }
    return true;
  }

  loadExternalQuestionConversion(copy) {
    copy.question = copy.unconverted[copy.convertIndex] || null;
    copy.typeIndex = Math.max(0, copy.questionTypes.findIndex(type => type.id === Number(copy.question?.q_type_id)));
    copy.knowledgeIndex = 0;
    copy.selectedKnowledge = (copy.question?.k_ids || []).map(item => Number(typeof item === 'object' ? item.k_id : item)).filter(id => copy.knowledge.some(entry => entry.id === id));
  }

  confirmExternalQuestionCopy(copy) {
    const name = copy.resources.length === 1 ? (copy.resources[0].name || `外部题 ${copy.questionIds[0]}`) : `${copy.resources.length} 道外部题`;
    this.confirmAction = { type: 'external-question-copy-submit', copy };
    this.message = `确认复制「${name}」到「${copy.catalogName}」？会新增题库记录，不自动重试。按 y 写入 / n 取消`;
    return true;
  }

  async logoutAndExit() {
    this.busy = true;
    this.onChange();
    try {
      await this.features.logoutTeacherSession();
    } catch (error) {
      this.message = error.message;
      this.busy = false;
      this.onChange();
      return true;
    }
    this.exitOutcome = { type: 'login' };
    try { await this.accountsApi.removeAccount(this.currentAccountUid); }
    catch { this.message = '服务端会话已注销，但本机凭据清理失败；正在返回登录流程'; }
    this.busy = false;
    this.onChange();
    return false;
  }

  async changePasswordAndExit(password) {
    this.busy = true;
    this.onChange();
    try {
      await this.features.changeTeacherPassword(password);
      password = '';
      this.exitOutcome = { type: 'login' };
      this.busy = false;
      this.onChange();
      return false;
    } catch (error) {
      password = '';
      this.message = error.message;
      this.busy = false;
      this.onChange();
      return true;
    }
  }

  async cancelAccountAndExit() {
    this.busy = true;
    this.onChange();
    try {
      await this.features.cancelTeacherAccount();
      this.exitOutcome = { type: 'login' };
      this.busy = false;
      this.onChange();
      return false;
    } catch (error) {
      this.message = error.message;
      this.busy = false;
      this.onChange();
      return true;
    }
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
      if (this.features.recordedWriteUncertain) { this.message = '上次录播删除结果未知，请先到网页核对'; return true; }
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
      this.lessonAnalysisReport = { row, id, tab: 'base', index: 0, detail, raw: false, rawScroll: 0 };
      this.message = `课堂分析报告 · ${detail.base.class_name || row.class_name || ''} · v 原始字段 · h/l 切换页签 · s 评分详情 · t 工具使用 · Esc 返回`;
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
    if (str === 'v') { view.raw = !view.raw; view.rawScroll = 0; return true; }
    if (view.raw && (key.name === 'up' || str === 'k')) { view.rawScroll = Math.max(0, view.rawScroll - 1); return true; }
    if (view.raw && (key.name === 'down' || str === 'j')) { view.rawScroll += 1; return true; }
    if (view.raw) return true;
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
        classes: [{ id: Number(target.id), name }], classIndex: 0, result: null, index: 0, hType: 2, lessonIndex: 0, lessons: [],
      };
      await this.loadHandoutLessonOptions(this.handoutResultView, this.handoutResultView.classes[0]);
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
    return { graph: '学习目标图谱', kgraph: '知识图谱', knowledge: '知识点得分率', score: '成绩表', work: '任务统计', 'legacy-student': '旧版学生学情趋势', 'legacy-group': '旧版小组学情趋势', 'legacy-knowledge-graph': '旧版知识图谱', 'legacy-knowledge-list': '旧版知识点得分率', 'legacy-score': '旧版班级成绩表', 'legacy-work': '旧版任务统计' }[view] || '学情分析';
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
      if (this.studyView === 'legacy-student') {
        if (!this.studyStudent) { this.message = '旧版学生趋势需先按 s 选择学生'; return true; }
        const dates = this.studyBegin && this.studyEnd ? { beginDate: this.studyBegin, endDate: this.studyEnd } : (() => {
          const endDate = new Date();
          const beginDate = new Date(endDate.getTime() - 6 * 86400000);
          return { beginDate: beginDate.toISOString().slice(0, 10), endDate: endDate.toISOString().slice(0, 10) };
        })();
        this.legacyStudyStudent = await f.loadLegacyStudyStudent({ subjectId: this.studySubjectId, classId: this.studyStudent.class_id, studentId: this.studyStudent.id, ...dates, format: 'day' });
        this.message = `旧版学生学情趋势已加载 · ${this.studyStudent.name} · ${dates.beginDate}~${dates.endDate}`;
        return true;
      }
      if (this.studyView === 'legacy-group') {
        if (!this.legacyStudyGroup) { this.message = '旧版小组趋势需先按 g 选择小组'; return true; }
        const dates = this.studyBegin && this.studyEnd ? { beginDate: this.studyBegin, endDate: this.studyEnd } : (() => {
          const endDate = new Date(); const beginDate = new Date(endDate.getTime() - 6 * 86400000);
          return { beginDate: beginDate.toISOString().slice(0, 10), endDate: endDate.toISOString().slice(0, 10) };
        })();
        this.legacyStudyGroup = { ...this.legacyStudyGroup, series: await f.loadLegacyStudyGroup({ subjectId: this.studySubjectId, classId: this.legacyStudyGroup.class_id, groupId: this.legacyStudyGroup.id, type: this.legacyStudyGroup.type, ...dates, format: 'day' }) };
        this.message = `旧版小组学情趋势已加载 · ${this.legacyStudyGroup.group_name || this.legacyStudyGroup.name || this.legacyStudyGroup.id} · ${dates.beginDate}~${dates.endDate}`;
        return true;
      }
      if (this.studyView === 'legacy-knowledge-graph') {
        this.legacyStudyKnowledgeGraph = await f.loadLegacyStudyKnowledgeGraph(form);
        this.message = `旧版知识图谱已加载 · ${form.classIds.length} 班 · ${form.beginDate}~${form.endDate}`;
        return true;
      }
      if (this.studyView === 'legacy-knowledge-list') {
        this.legacyStudyKnowledgeList = await f.loadLegacyStudyKnowledgeList(form);
        this.message = `旧版知识点得分率已加载 · ${this.legacyStudyKnowledgeList.points.length} 项`;
        return true;
      }
      if (this.studyView === 'legacy-score') {
        this.legacyStudyScore = await f.loadLegacyStudyScoreList(form);
        this.message = `旧版班级成绩表已加载 · ${this.legacyStudyScore.classes.length} 班 · ${this.legacyStudyScore.subjects.length} 科`;
        return true;
      }
      if (this.studyView === 'legacy-work') {
        this.legacyStudyWork = await f.loadLegacyStudyWork(form);
        this.legacyStudyWorkDetail = null;
        this.message = '旧版任务统计概览已加载';
        return true;
      }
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

  legacyStudyKnowledgeRows() {
    const rows = [];
    const walk = (nodes, depth) => (nodes || []).forEach(node => {
      rows.push({ node, depth });
      if (Array.isArray(node.children)) walk(node.children, depth + 1);
    });
    walk(this.legacyStudyKnowledgeGraph?.tree, 0);
    return rows;
  }

  studyRows() {
    if (this.legacyStudyScoreDistribution) return this.legacyStudyScoreDistribution.sections;
    if (this.legacyStudyKnowledgeDetail) return this.legacyStudyKnowledgeDetail.data.students;
    if (this.studyView === 'legacy-work') return this.legacyStudyWorkDetail?.subjects || [];
    if (this.legacyStudyScoreStudent) return this.legacyStudyScoreStudent.data.scores;
    if (this.legacyStudyScoreClass) return this.legacyStudyScoreClass.mode === 'subjects' ? this.legacyStudyScoreClass.detail.subjects : this.legacyStudyScoreClass.detail.students;
    if (this.studyView === 'graph' || this.studyView === 'kgraph') return this.studyNodes();
    if (this.studyView === 'legacy-knowledge-graph') return this.legacyStudyKnowledgeRows();
    if (this.studyView === 'legacy-knowledge-list') return this.legacyStudyKnowledgeList?.points || [];
    if (this.studyView === 'legacy-score') return this.legacyStudyScore?.classes || [];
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
      const legacy = this.studyView === 'legacy-knowledge-graph' || this.studyView === 'legacy-knowledge-list';
      this.confirmAction = { type: 'study-follow', classId: item.class_id, stuId: item.stu_id, name: item.stu_name, status: followed ? -1 : 1, legacy };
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
    if (key.name === 'up') {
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
    if (this.legacyStudyDateInput !== null) {
      if (key.name === 'escape') { this.legacyStudyDateInput = null; this.message = '已取消旧版趋势日期筛选'; }
      else if (key.name === 'backspace') this.legacyStudyDateInput = this.legacyStudyDateInput.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') {
        const [beginDate, endDate] = this.legacyStudyDateInput.split(',');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(beginDate || '') || !/^\d{4}-\d{2}-\d{2}$/.test(endDate || '') || beginDate > endDate) { this.message = '请输入开始日期,结束日期（YYYY-MM-DD,YYYY-MM-DD）'; return true; }
        this.studyBegin = beginDate; this.studyEnd = endDate; this.legacyStudyDateInput = null;
        return this.loadStudyPage();
      } else if (str && /^[0-9,-]$/.test(str) && this.legacyStudyDateInput.length < 21) this.legacyStudyDateInput += str;
      return true;
    }
    if (this.studyHistoryMode) return this.handleStudyHistory(str, key);
    if (this.studyView === 'legacy-work' && this.legacyStudyWorkMode === 'detail' && (str === 'e' || str === 'E')) {
      this.legacyStudyWorkExportPathInput = '';
      this.message = '输入 CSV 保存路径；Enter 导出当前筛选明细，Esc 取消';
      return true;
    }
    if (this.studyFilters) return this.handleStudyFilters(str, key);
    if (this.legacyStudyKnowledgeDetail && (key.name === 'escape' || str === 'b')) { this.legacyStudyKnowledgeDetail = null; this.studyIndex = 0; this.message = '返回旧版知识点表'; return true; }
    if (this.legacyStudyScoreClass && !this.legacyStudyScoreStudent && !this.legacyStudyScoreDistribution && (str === 'e' || str === 'E')) {
      const subjectsMode = this.legacyStudyScoreClass.mode === 'subjects';
      const rows = subjectsMode ? this.legacyStudyScoreClass.detail?.subjects : this.legacyStudyScoreClass.detail?.students;
      if (!rows?.length) { this.message = `当前${subjectsMode ? '学科任务' : '班级'}没有可导出的成绩`; return true; }
      this.legacyStudyScoreExportPathInput = '';
      this.message = `输入 CSV 保存路径；Enter 导出${subjectsMode ? '学科任务成绩' : '全班成绩'}，Esc 取消`;
      return true;
    }
    if (this.studyView === 'legacy-work' && this.legacyStudyWorkMode === 'detail' && (key.name === 'escape' || str === 'b')) { this.legacyStudyWorkMode = 'overview'; this.studyIndex = 0; this.message = '返回旧版任务统计概览'; return true; }
    if (this.legacyStudyScoreStudent && (key.name === 'escape' || str === 'b')) { this.legacyStudyScoreStudent = null; this.studyIndex = 0; this.message = '返回旧版班级成绩详情'; return true; }
    if (this.legacyStudyScoreDistribution && (key.name === 'escape' || str === 'b')) { this.legacyStudyScoreDistribution = null; this.studyIndex = 0; this.message = '返回旧版班级成绩详情'; return true; }
    if (this.legacyStudyScoreClass && str === 't') { this.legacyStudyScoreClass.mode = this.legacyStudyScoreClass.mode === 'subjects' ? 'students' : 'subjects'; this.studyIndex = 0; this.message = this.legacyStudyScoreClass.mode === 'subjects' ? '选择学科任务 · Enter 查看成绩分布' : '选择学生 · Enter 查看个人成绩单'; return true; }
    if (this.legacyStudyScoreClass && (key.name === 'escape' || str === 'b')) { this.legacyStudyScoreClass = null; this.studyIndex = 0; this.message = '返回旧版班级成绩表'; return true; }
    if (this.studyChapterPicker) return this.handleStudyChapterPicker(str, key);
    if (this.studyStudentPicker) return this.handleStudyStudentPicker(str, key);
    if (this.legacyStudyGroupPicker) return this.handleLegacyStudyGroupPicker(str, key);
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
    const views = ['graph', 'kgraph', 'knowledge', 'score', 'work', 'legacy-student', 'legacy-group', 'legacy-knowledge-graph', 'legacy-knowledge-list', 'legacy-score', 'legacy-work'];
    if (str === 'F') return this.openStudyFilters();
    if (str === 'D' && this.studyView === 'legacy-student') { this.legacyStudyDateInput = ''; this.message = '输入日期范围 YYYY-MM-DD,YYYY-MM-DD · Enter 查询 · Esc取消'; return true; }
    if (str === 'D' && this.studyView === 'legacy-group') { this.legacyStudyDateInput = ''; this.message = '输入日期范围 YYYY-MM-DD,YYYY-MM-DD · Enter 查询 · Esc取消'; return true; }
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
    if (['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].includes(str)) {
      this.studyView = str === '0' ? 'legacy-score' : views[Number(str) - 1];
      this.studyIndex = 0;
      return this.loadStudyPage();
    }
    if (str === 'g' && this.studyView === 'legacy-group') return this.openLegacyStudyGroupPicker();
    const rows = this.studyRows();
    if (key.name === 'up' || str === 'k') { this.studyIndex = Math.max(0, this.studyIndex - 1); return true; }
    if (key.name === 'down' || str === 'j') { this.studyIndex = Math.min(Math.max(0, rows.length - 1), this.studyIndex + 1); return true; }
    if (key.name === 'return' || key.name === 'enter' || (str === 'd' && this.studyView === 'work')) {
      if (this.legacyStudyScoreClass) {
        const row = this.studyRows()[this.studyIndex];
        if (!row) { this.message = '当前列表为空'; return true; }
        if (this.legacyStudyScoreClass.mode === 'subjects') {
          if (!Array.isArray(row.test_ids) || !row.test_ids.length) { this.message = '此成绩行没有网页返回的 test_ids，不能请求分布详情'; return true; }
          return this.openLegacyStudyScoreDistribution(row);
        }
        return this.openLegacyStudyScoreStudent(row);
      }
      if (this.studyView === 'legacy-score') {
        const row = this.studyRows()[this.studyIndex];
        if (!row) { this.message = '当前列表为空'; return true; }
        return this.openLegacyStudyScoreClass(row);
      }
      if (this.studyView === 'legacy-knowledge-list') {
        const row = this.studyRows()[this.studyIndex];
        if (!row) { this.message = '当前列表为空'; return true; }
        if (Number(row.type) !== 1) { this.message = '仅网页标记为叶子知识点的行可查看详情'; return true; }
        return this.operation(async () => {
          const data = await this.features.loadLegacyStudyKnowledgeDetail({ params: this.legacyStudyKnowledgeList.params }, row);
          this.legacyStudyKnowledgeDetail = { point: row, data };
          this.studyIndex = 0;
          this.message = `旧版知识点详情已加载 · ${row.name} · ${data.students.length} 名学生`;
        });
      }
      if (this.studyView === 'legacy-work') {
        if (this.legacyStudyWorkMode === 'overview') {
          return this.operation(async () => {
            this.legacyStudyWorkDetail = await this.features.loadLegacyStudyWorkDetail(this.studyForm());
            this.legacyStudyWorkMode = 'detail';
            this.studyIndex = 0;
            this.message = `旧版任务统计明细已加载 · ${this.legacyStudyWorkDetail.subjects.length} 科`;
          });
        } else {
          this.legacyStudyWorkMode = 'overview';
          this.studyIndex = 0;
          this.message = '返回旧版任务统计概览';
        }
        return true;
      }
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

  async openLegacyStudyScoreClass(row) {
    const form = this.studyForm();
    return this.operation(async () => {
      const detail = await this.features.loadLegacyStudyScoreClass(form, row.class_id);
      this.legacyStudyScoreClass = { row, detail, mode: 'students' };
      this.studyIndex = 0;
      this.message = `旧版成绩详情已加载 · ${row.class_name} · ${detail.students.length} 名学生`;
    });
  }

  async openLegacyStudyScoreStudent(student) {
    const form = this.studyForm();
    const classId = this.legacyStudyScoreClass?.row.class_id;
    return this.operation(async () => {
      const data = await this.features.loadLegacyStudyScoreStudent(form, classId, student);
      this.legacyStudyScoreStudent = { student, data };
      this.studyIndex = 0;
      this.message = `旧版学生成绩单已加载 · ${student.stu_name} · ${data.scores.length} 条`;
    });
  }

  async openLegacyStudyScoreDistribution(test) {
    return this.operation(async () => {
      const sections = await this.features.loadLegacyStudyScoreDistribution(test);
      this.legacyStudyScoreDistribution = { test, sections };
      this.studyIndex = 0;
      this.message = `旧版成绩分布已加载 · ${test.object_name || test.subject_name || ''} · ${sections.length} 个区间`;
    });
  }

  async openLegacyStudyGroupPicker() {
    return this.operation(async () => {
      await this.ensureStudyBase();
      const groups = await this.features.loadLegacyStudyGroups({ subjectId: this.studySubjectId, classIds: this.studyClassIds });
      if (!groups.length) { this.message = '所选班级与学科没有旧版小组数据'; return; }
      this.legacyStudyGroups = groups;
      this.legacyStudyGroupPicker = { groups, index: 0 };
      this.message = `选择网页返回的小组 · ${groups.length} 个 · ↑↓移动 Enter查询 Esc取消`;
    });
  }

  handleLegacyStudyGroupPicker(str, key = {}) {
    const picker = this.legacyStudyGroupPicker;
    if (!picker) return true;
    if (key.name === 'escape') { this.legacyStudyGroupPicker = null; this.message = '已取消小组选择'; return true; }
    if (key.name === 'up' || str === 'k') picker.index = Math.max(0, picker.index - 1);
    else if (key.name === 'down' || str === 'j') picker.index = Math.min(picker.groups.length - 1, picker.index + 1);
    else if (key.name === 'return' || key.name === 'enter') {
      const group = picker.groups[picker.index];
      this.legacyStudyGroup = { ...group };
      this.legacyStudyGroupPicker = null;
      return this.loadStudyPage();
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
    this.studyHistoryExportSnapshot = null;
    if (!this.live) { this.message = '测试模式不能查询历年学情'; return true; }
    return this.operation(async () => {
      const f = this.features;
      await this.ensureStudyHistoryBase();
      const form = this.studyHistoryForm();
      const tab = this.studyHistoryTab;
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
      const rows = tab === 'overview' && form.viewType === 'student' ? this.studyHistoryInfo?.subjects
        : ['target', 'knowledge'].includes(tab) && form.bookId ? this.studyHistoryGraph?.tree : null;
      if (rows?.length && f === this.features && tab === this.studyHistoryTab && JSON.stringify(form) === JSON.stringify(this.studyHistoryForm())) {
        const options = f.studyHistoryOptions;
        const year = options.years.find(item => Number(item.id) === Number(form.schoolYear))?.name;
        const semester = options.semesters.find(item => Number(item.id) === Number(form.semester))?.name;
        const grade = this.studyHistoryGrade()?.name;
        const cls = this.studyHistoryClassList().find(item => item.id === Number(this.studyHistoryClassId))?.name;
        const student = this.studyHistoryStudentName || `学生 ${form.studentId}`;
        const subtitle = tab === 'overview' ? '学情总览' : tab === 'target' ? '学习目标图谱' : '知识图谱';
        const book = tab === 'overview' ? '' : this.studyHistoryGraph.book?.name;
        const gradeScope = this.studyHistoryClassTypes().find(item => item.id === Number(this.studyHistoryClassType))?.name;
        const title = [year, semester, grade, form.viewType === 'grade' ? gradeScope : cls,
          form.viewType === 'student' ? student : '', book, subtitle].filter(Boolean).join(' · ');
        this.studyHistoryExportSnapshot = { features: f, scope: JSON.stringify(form), tab, title, rows };
      }
      this.message = `${this.studyHistoryLabel()} · ${this.studyHistoryTabs().find(([id]) => id === this.studyHistoryTab)?.[1]}已加载 · 1-${this.studyHistoryTabs().length} 切换页签`;
    });
  }

  currentStudyHistoryExport() {
    const snapshot = this.studyHistoryExportSnapshot;
    if (!this.live || this.page !== 'browse' || this.browsePage !== 'study' || !this.studyHistoryMode ||
        !snapshot || snapshot.features !== this.features || snapshot.tab !== this.studyHistoryTab ||
        snapshot.scope !== JSON.stringify(this.studyHistoryForm())) return null;
    return snapshot;
  }

  handleStudyHistoryExport(str, key) {
    const input = this.studyHistoryExportInput;
    if (key.name === 'escape') {
      this.studyHistoryExportInput = null;
      this.message = '已取消学情导出';
    } else if (key.name === 'return' || key.name === 'enter') {
      this.studyHistoryExportInput = null;
      if (input.snapshot !== this.currentStudyHistoryExport()) { this.message = '学情范围已变化，请重新加载后导出'; return true; }
      const filePath = input.path.trim();
      if (!filePath) { this.message = 'XLSX 保存路径不能为空'; return true; }
      return this.operation(async () => {
        const size = await saveStudyHistoryExport(input.snapshot, filePath);
        this.message = `学情 XLSX 已保存：${filePath}（${size} 字节）`;
      });
    } else {
      if (key.name === 'backspace') input.path = Array.from(input.path).slice(0, -1).join('');
      else if (!key.ctrl && !key.meta && str && !/[\x00-\x1f\x7f]/.test(str) && input.path.length + str.length <= 1024) input.path += str;
      this.message = `保存至：${input.path}`;
    }
    return true;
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
    if (str === 'X') {
      const snapshot = this.currentStudyHistoryExport();
      if (snapshot) {
        this.studyHistoryExportInput = { snapshot, path: '' };
        this.message = '输入 XLSX 保存路径；不会覆盖已有文件';
      } else this.message = '仅已加载且有数据的学生总览、学习目标和知识图谱支持 XLSX 导出';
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
      if (str === 'c') {
        const assistant = rows[this.browseIndex];
        if (!assistant) { this.message = '请先选择助手'; return true; }
        if (this.features.assistantWriteUncertain) { this.message = '上次助手收藏结果未知，请先到网页核对'; return true; }
        const collect = Number(assistant.collect) !== 1;
        this.confirmAction = { type: 'assistant-collect', assistant };
        this.message = `确认${collect ? '收藏' : '取消收藏'}「${assistant.assistant_name}」？按 y 执行 / n 取消`;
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

  async changeExamScorePage(delta) {
    const pages = Math.max(1, Number(this.features?.examScoreMeta?.totalPage) || 1);
    const next = Math.max(1, Math.min(pages, this.examScorePage + delta));
    if (next === this.examScorePage) { this.message = delta < 0 ? '已是第一页' : '已是最后一页'; return true; }
    this.examScorePage = next;
    return this.loadBrowsePage();
  }

  async openExamScoreReport(row = this.browseRows[this.browseIndex]) {
    if (!row) return true;
    if (!Number.isSafeInteger(Number(row.venue_plan_id)) || Number(row.venue_plan_id) <= 0) { this.message = '该科目尚未分配考场方案，无法读取班级统计'; return true; }
    return this.operation(async () => {
      const classes = await this.features.loadExamScoreClasses({ venuePlanId: row.venue_plan_id });
      const classType = classes.admin.length ? 'admin' : 'teaching';
      const selected = classes[classType];
      if (!selected.length) throw new Error('该考试科目没有可查看的班级');
      const view = { row, classType, classOptions: selected, selectedClasses: selected.map(item => item.id), stage: 'classes', tab: 'distribution', index: 0, report: null };
      this.examScoreReportView = view;
      view.index = 0;
      this.message = `选择「${row.exam_name} / ${row.subject_name}」统计范围 · ${selected.length} 个${classType === 'admin' ? '行政' : '教学'}班 · 空格选择 · t切换班型 · Enter查询`;
    });
  }

  async loadExamScoreReportTab(tab) {
    const view = this.examScoreReportView;
    if (!view) return true;
    view.report = null;
    view.studentDetail = null;
    this.features.examScoreReport = null;
    return this.operation(async () => {
      view.stage = 'report';
      view.tab = tab;
      view.index = 0;
      view.report = await this.features.loadExamScoreReport({ examSubjectId: view.row.exam_subject_id, venuePlanId: view.row.venue_plan_id, classIds: view.selectedClasses, tab });
      this.message = `考试统计 · ${tab === 'students' ? '学生成绩' : tab === 'distribution' ? '分数段分布' : tab === 'questions' ? '题目得分率' : '知识点掌握率'} · 只读`;
    });
  }

  async openExamScoreStudentDetail(student) {
    const view = this.examScoreReportView;
    if (view?.tab !== 'students' || !student) return true;
    const detail = { student, index: 0, questions: [] };
    view.studentDetail = detail;
    return this.operation(async () => {
      detail.questions = await this.features.loadExamScoreStudentDetail(view.report, student);
      this.message = `逐题成绩 ${detail.questions.length} 题 · 只读`;
    });
  }

  get examScoreStudentDetailLines() {
    const detail = this.examScoreReportView?.studentDetail;
    if (!detail) return [];
    return detail.questions.flatMap((row, index) => [
      `第 ${row.no ?? index + 1} 题 ${row.type} · 得分 ${row.total ?? '—'} / ${row.fullScore ?? '—'}${row.initialScore === null ? '' : ` · 初始 ${row.initialScore}`}`,
      ...((row.partScores.length > 1 || row.partFullScores.length) ? row.partScores.map((score, part) => `  小题 ${part + 1}：${score ?? '—'} / ${row.partFullScores[part] ?? '—'}`) : []),
      ...(row.model ? [`  批改方式：${row.model}`] : []),
      ...(row.firstTeacher || row.firstTime ? [`  首次批改：${row.firstTeacher} ${row.firstTime}`] : []),
      ...(row.lastTeacher || row.lastTime ? [`  最后更新：${row.lastTeacher} ${row.lastTime}`] : []),
      ...(row.comment ? [`  评语：${row.comment}`] : []),
    ]);
  }

  async loadCurrentExamFrame(frame) {
    const features = this.features;
    frame.rows = [];
    return this.operation(async () => {
      if (!this.live || !features) throw new Error('新版考务仅能连接教师账号');
      let rows;
      if (['exams', 'venue-plans', 'my-papers', 'exam-venue-binding'].includes(frame.kind)) {
        const result = frame.kind === 'exams' ? await features.loadCurrentExamList({ page: frame.page })
          : frame.kind === 'my-papers' ? await features.loadCurrentExamMyPapers(frame.page)
            : frame.kind === 'exam-venue-binding' ? await features.loadCurrentExamVenueBinding(frame.exam, frame.subject, frame.page) : await features.loadCurrentExamVenuePlans(frame.page);
        frame.page = result.page;
        frame.totalPage = result.totalPage;
        rows = result.rows;
      } else if (frame.kind === 'subjects') rows = await features.loadCurrentExamSubjects(frame.exam);
      else if (frame.kind === 'venue-create-grades') rows = await features.loadExamScoreOptions(frame.stage).then(data => data.grade_list.map(row => ({ id: row.id, name: String(row.name || '') })));
      else if (frame.kind === 'venue-create-classes') rows = await features.loadCurrentExamVenueClasses(frame.stage, frame.grade.id, frame.classType);
      else if (frame.kind === 'venue-create-review') rows = frame.summaryRows;
      else if (frame.kind === 'rooms') rows = await features.loadCurrentExamIntakeRooms(frame.subject);
      else if (frame.kind === 'students') rows = await features.loadCurrentExamIntakeStudents(frame.subject, frame.room);
      else if (frame.kind === 'marking-tasks') rows = await features.loadCurrentExamMarkingTasks();
      else if (frame.kind === 'marking-questions') rows = await features.loadCurrentExamMarkingQuestions(frame.task);
      else if (frame.kind === 'exam-marking-config') {
        frame.config = null;
        frame.config = await features.loadCurrentExamMarkingConfig(frame.exam, frame.subject);
        rows = frame.config.questions;
      } else if (frame.kind === 'exam-marking-check') {
        frame.publicationCheck = null;
        const config = await features.loadCurrentExamMarkingConfig(frame.exam, frame.subject);
        frame.publicationCheck = await features.loadCurrentExamMarkingCheck(config);
        rows = frame.publicationCheck.rows;
      } else if (frame.kind === 'exam-marking-venues') rows = await features.loadCurrentExamMarkingVenues(frame.config, frame.question);
      else if (frame.kind === 'exam-marking-results') rows = await features.loadCurrentExamMarkingVenueResults(frame.config, frame.question, frame.room);
      else if (['paper-preview', 'paper-sheet'].includes(frame.kind)) rows = await features.loadCurrentExamPaperView(frame.paper, frame.kind);
      else if (frame.kind === 'paper-sheet-editor') {
        if (!frame.draft) {
          const loaded = await features.loadCurrentExamAnswerSheetDraft(frame.paper, () => this.features === features && this.currentExamFrames.at(-1) === frame);
          if (this.features !== features || this.currentExamFrames.at(-1) !== frame) return;
          frame.draft = loaded.draft;
          frame.expected = loaded;
          frame.preview = loaded.preview;
          frame.selected = 0;
        }
        rows = this.currentExamAnswerSheetRows(frame);
      }
      else if (frame.kind === 'paper-editor') {
        if (!frame.draft) {
          const loaded = await features.loadCurrentExamPaperEditor(frame.paper, () => this.features === features && this.currentExamFrames.at(-1) === frame);
          if (this.features !== features || this.currentExamFrames.at(-1) !== frame) return;
          frame.draft = loaded.draft;
          frame.version = loaded.version;
          frame.sourceVersion = loaded.sourceVersion;
          frame.dirty = false;
        }
        this.syncCurrentExamPaperEditor(frame);
        rows = frame.rows;
      }
      else if (frame.kind === 'venue-detail') rows = await features.loadCurrentExamVenueDetail(frame.plan);
      else if (frame.kind === 'venue-export') {
        frame.selected = new Set();
        rows = await features.loadCurrentExamVenueExportOptions(frame.plan, frame.mode);
        frame.selected = new Set(rows.map(row => row.id));
      }
      if (this.features !== features || this.currentExamFrames.at(-1) !== frame) return;
      frame.rows = rows;
      frame.index = Math.min(frame.index, Math.max(0, rows.length - 1));
      this.message = frame.kind === 'students' ? `${rows.length} 条学生收录记录` : frame.kind === 'paper-editor' ? '编辑草稿 · ↑↓选择 · e编辑 · Space开关 · J/K排序 · s审核' : frame.kind === 'paper-sheet-editor' ? '答题卡设计 · →/← 调整 · Space 切换 · s 审核' : `${rows.length} 条 · 只读`;
    });
  }

  async loadCurrentExamMarkingBatch(frame) {
    const features = this.features;
    return this.operation(async () => {
      const rows = await features.loadCurrentExamMarkingResponses(frame.task, frame.questions, frame.question);
      if (this.features !== features || this.currentExamFrames.at(-1) !== frame) return;
      const previous = frame.rows.length;
      const records = new Map(frame.rows.map(row => [row.id, row]));
      for (const row of rows) {
        if (records.has(row.id) && records.get(row.id).studentId !== row.studentId) throw new Error('作答记录归属发生变化，请重新打开题目');
        records.set(row.id, row);
      }
      frame.rows = [...records.values()];
      if (frame.rows.length > previous) { frame.index = previous; frame.scroll = 0; }
      this.message = frame.rows.length > previous ? `当前已读取 ${frame.rows.length} 份作答 · 只读` : '暂无新作答 · 只读';
    });
  }

  currentExamMarkingLines(frame) {
    const question = frame.question, row = frame.rows[frame.index];
    if (!row) return [];
    return [
      `第 ${question.no} 题 ${question.type} · 得分 ${row.score ?? '—'}/${question.full ?? '—'}`,
      row.image ? 'o 打开本份原始作答图' : '无受信任的作答图片',
      frame.drafts.has(row.id) && `待提交：${frame.drafts.get(row.id).join(' / ')}`,
      frame.failures.has(row.id) && `提交失败：${frame.failures.get(row.id)}`,
      question.content, row.rule && `评分规则：${row.rule}`,
      row.aiBy && `评分来源：${row.aiBy}`, row.aiReason && `AI 理由：${row.aiReason}`,
      ...question.parts.flatMap((part, index) => [
        `小问 ${index + 1} · ${row.partScores[index] ?? '—'}/${part.full ?? '—'} ${part.content}`,
        ...part.options, part.answer && `参考答案：${part.answer}`, part.analysis && `解析：${part.analysis}`,
      ]),
    ].filter(Boolean);
  }

  currentExamPaperEditorTargets(frame) {
    const draft = frame.draft;
    let row = 0;
    const target = value => ({ ...value, row: row++ });
    const targets = [
      target({ kind: 'text', key: 'title', path: 'text.title' }),
      target({ kind: 'text', key: 'subtitle', path: 'text.subtitle' }),
      target({ kind: 'text', key: 'studentInfo', path: 'text.studentInfo' }),
      target({ kind: 'text', key: 'notice', path: 'text.notice' }),
      ...['主标题', '副标题', '装订线', '保密标记', '试卷信息栏', '考生输入栏', '誊分栏', '注意事项', '大题及注释', '大题评分区'].map(value => target({ kind: 'template', value })),
      target({ kind: 'sort' }),
    ];
    let number = 0;
    draft.groups.forEach((group, groupIndex) => {
      targets.push(target({ kind: 'group', groupIndex }));
      group.items.forEach((item, itemIndex) => {
        targets.push(target({ kind: 'item', groupIndex, itemIndex, number: ++number }));
        const asks = Array.isArray(item.ask_list) ? item.ask_list : [];
        asks.forEach((ask, askIndex) => {
          targets.push(target({ kind: 'ask', groupIndex, itemIndex, askIndex }));
          if (Array.isArray(ask.fill_score)) ask.fill_score.forEach((score, fillIndex) => targets.push(target({ kind: 'fill', groupIndex, itemIndex, askIndex, fillIndex })));
        });
      });
    });
    return targets;
  }

  currentExamAnswerSheetRows(frame) {
    const layout = frame.draft?.layoutSettings || {};
    const structure = frame.draft?.layout;
    if (!layout || !structure) return ['答题卡草稿尚未生成'];
    return [
      `标题：${layout.title || '（未填写）'}`,
      `纸张：${layout.paper} · ${layout.paper === 'A3' ? layout.columns : 1} 栏`,
      `考号方式：${layout.identity} · ${layout.digits} 位`,
      `墨水：${layout.ink === 'black' ? '黑色' : '红色'}`,
      `选择题每栏：${layout.choiceColumns} 组 · 每组 ${layout.choiceGroupSize} 题 · ${layout.choiceAutoLayout ? '自动铺满' : '固定栏数'}`,
      `页数：${structure.pages.length}/2 · 分栏 ${structure.columnCount}`,
      `题目签名：${frame.draft.answerAreaSettings.signature.length ? '已生成' : '缺失'} · ${frame.draft.answerAreaSettings.source.length} 个计分区域`,
      ...structure.pages.flatMap(page => page.columns.filter(column => column.blocks.length).map(column =>
        `第 ${page.number} 页 · 第 ${column.number} 栏 · ${column.blocks.length} 个作答块`)),
    ];
  }

  currentExamAnswerSheetOptions(frame) {
    return [
      { key: 'paper', label: '纸张' },
      { key: 'columns', label: '分栏' },
      { key: 'identity', label: '考号方式' },
      { key: 'digits', label: '考号位数' },
      { key: 'ink', label: '墨水' },
      { key: 'choiceColumns', label: '选择题组数' },
      { key: 'choiceGroupSize', label: '每组题数' },
      { key: 'choiceAutoLayout', label: '自动铺满' },
    ];
  }

  rebuildCurrentExamAnswerSheet(frame) {
    const loaded = frame.draft;
    const options = optionsFromDraft(loaded);
    if (!options) throw new Error('答题卡版面尚未加载');
    const rebuilt = buildAnswerSheetDraft(frame.preview, options);
    frame.draft = rebuilt;
    frame.expected.contentVersion = createHash('sha256').update(JSON.stringify(buildAnswerSheetPayload(frame.paper.paperId, rebuilt))).digest('hex');
    frame.selected = Math.min(frame.selected || 0, this.currentExamAnswerSheetOptions(frame).length - 1);
    frame.rows = this.currentExamAnswerSheetRows(frame);
    frame.index = Math.min(frame.index || 0, frame.rows.length - 1);
  }

  currentExamPaperEditorRows(frame) {
    const draft = frame.draft;
    const text = draft.text;
    const rows = [
      `试卷标题：${text.title || '（未填写）'}`,
      `副标题：${text.subtitle || '（空）'}`,
      `考生输入栏：${text.studentInfo || '（空）'}`,
      `注意事项：${text.notice || '（空）'}`,
      ...['主标题', '副标题', '装订线', '保密标记', '试卷信息栏', '考生输入栏', '誊分栏', '注意事项', '大题及注释', '大题评分区'].map(value => `${draft.template.includes(value) ? '[x]' : '[ ]'} ${value}`),
      `题组排序：${draft.sort}`,
    ];
    let number = 0;
    for (const [groupIndex, group] of draft.groups.entries()) {
      rows.push(`题组 ${groupIndex + 1}：${group.title}`);
      for (const item of group.items) {
        number += 1;
        const content = String(item.paperSource?.content || '').replace(/<[^>]*>/g, ' ').replace(/&(?:nbsp|amp|lt|gt|quot);/g, entity => ({ '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' })[entity]).replace(/\s+/g, ' ').trim();
        rows.push(`  第 ${number} 题 · ID ${item.q_id}${content ? ` · ${content}` : ''}`);
        for (const [askIndex, ask] of item.ask_list.entries()) {
          rows.push(`    小问 ${askIndex + 1} · ID ${ask.ask_id ?? ask.id} · 展示 ${ask.display} · ${Array.isArray(ask.fill_score) ? ask.fill_score.reduce((sum, value) => sum + Number(value || 0), 0) : ask.score} 分`);
          if (Array.isArray(ask.fill_score)) ask.fill_score.forEach((score, fillIndex) => rows.push(`      第 ${fillIndex + 1} 空 ${score} 分`));
        }
      }
    }
    return rows;
  }

  syncCurrentExamPaperEditor(frame) {
    frame.targets = this.currentExamPaperEditorTargets(frame);
    frame.rows = this.currentExamPaperEditorRows(frame);
    frame.targetRows = this.currentExamPaperEditorTargetRows(frame);
    frame.targetIndex = Math.max(0, Math.min(frame.targetIndex || 0, frame.targets.length - 1));
    frame.index = this.currentExamPaperEditorDisplayIndex(frame, frame.targetIndex);
    frame.index = Math.max(0, Math.min(frame.index || 0, frame.rows.length - 1));
    frame.scroll = Math.max(0, Math.min(frame.scroll || 0, Math.max(0, frame.rows.length - 1)));
  }

  currentExamPaperEditorTargetRows(frame) {
    return (frame.targets || []).map(target => [target.row, target.row]);
  }

  currentExamPaperEditorDisplayIndex(frame, targetIndex) {
    const range = frame.targetRows?.[targetIndex];
    return range ? range[0] : Math.max(0, frame.rows.length - 1);
  }

  runCurrentExamPaperEditorInput(frame, key, str) {
    const input = frame.paperEditorInput;
    if (key.name === 'escape') { frame.paperEditorInput = null; this.message = '已取消修改'; return true; }
    if (key.name === 'enter' || key.name === 'return') {
      const target = frame.targets[frame.targetIndex ?? 0];
      let value = input.value;
      try {
        if (!target) throw new Error('编辑项已失效，请重新打开试卷');
        if (target.kind === 'text') {
          if (target.key === 'title' && !value.trim()) throw new Error('试卷标题不能为空');
          frame.draft.text[target.key] = value;
        } else if (target.kind === 'group') frame.draft.groups[target.groupIndex].title = value.trim() || `题组 ${target.groupIndex + 1}`;
        else if (target.kind === 'ask') {
          const ask = frame.draft.groups[target.groupIndex].items[target.itemIndex].ask_list[target.askIndex];
          const score = Number(value);
          if (!Number.isFinite(score) || score < 0) throw new Error('分数须为非负数');
          if (Array.isArray(ask.fill_score) && Math.abs(ask.fill_score.reduce((sum, item) => sum + Number(item || 0), 0) - score) > 1e-6) throw new Error('请编辑各空分值，使其合计等于小问总分');
          ask.score = score;
        } else if (target.kind === 'fill') {
          const ask = frame.draft.groups[target.groupIndex].items[target.itemIndex].ask_list[target.askIndex];
          const score = Number(value);
          if (!Number.isFinite(score) || score < 0) throw new Error('分数须为非负数');
          ask.fill_score[target.fillIndex] = score;
          ask.score = ask.fill_score.reduce((sum, item) => sum + Number(item || 0), 0);
        }
        frame.paperEditorInput = null;
        frame.dirty = true;
        this.syncCurrentExamPaperEditor(frame);
        this.message = '已修改草稿；s 审核保存';
      } catch (error) { this.message = error.message; }
      return true;
    }
    if (key.name === 'backspace') input.value = Array.from(input.value).slice(0, -1).join('');
    else if (!key.ctrl && !key.meta && str && !/[\x00-\x1f\x7f]/.test(str) && input.value.length + str.length <= 1000) input.value += str;
    return true;
  }

  currentExamModal() {
    if (this.page !== 'browse' || this.browsePage !== 'current-exams') return false;
    const frame = this.currentExamFrames.at(-1);
    return frame?.pathInput !== undefined || frame?.scoreInput !== undefined || frame?.rescoreInput !== undefined || Boolean(frame?.scoreConfirm || frame?.rescoreConfirm || frame?.intakeConfirm || frame?.publicationConfirm || frame?.subjectChoiceConfirm || frame?.kind === 'exam-marking-edit' || frame?.kind === 'paper-editor' || frame?.kind === 'paper-sheet-editor' || ['venue-create-name', 'venue-create-input', 'venue-create-confirm', 'exam-schedule-input', 'exam-schedule-confirm', 'paper-finish-books', 'paper-finish-chapters', 'paper-finish-confirm', 'paper-ai-scope', 'paper-ai-config', 'paper-ai-confirm'].includes(frame?.kind));
  }

  handleCurrentExamSubjectChoice(frame, str, key) {
    const features = this.features;
    const venue = frame.kind === 'exam-venue-binding';
    if (frame.subjectChoiceConfirm) {
      if (str === 'n' || key.name === 'escape') delete frame.subjectChoiceConfirm;
      else if (str === 'y') {
        const choice = frame.subjectChoiceConfirm;
        const parent = this.currentExamFrames.at(-2);
        delete frame.subjectChoiceConfirm;
        const isCurrent = () => this.features === features && this.page === 'browse' && this.browsePage === 'current-exams' && this.currentExamFrames.at(-1) === frame;
        return this.operation(async () => {
          try {
            if (venue) await features.saveCurrentExamVenueBinding(frame.rows, choice, isCurrent);
            else await features.saveCurrentExamPaperTeacher(frame.rows, choice, isCurrent);
          }
          finally {
            if (isCurrent()) { this.currentExamFrames.pop(); parent.rows = []; }
          }
          if (this.features !== features || this.currentExamFrames.at(-1) !== parent) return;
          try {
            parent.rows = await features.loadCurrentExamSubjects(frame.exam);
            parent.index = Math.max(0, parent.rows.findIndex(row => row.id === frame.subject.id));
            this.message = venue ? '考场方案已关联' : '组卷人已保存';
          } catch { this.message = `${venue ? '考场方案已关联' : '组卷人已保存'}；科目刷新失败，可按 r 重读`; }
        });
      }
    } else if (key.name === 'escape' || str === 'b') this.currentExamFrames.pop();
    else if (venue && str === 'r') return this.loadCurrentExamFrame(frame);
    else if (venue && ['[', ']'].includes(str)) {
      const page = Math.min(frame.totalPage, Math.max(1, frame.page + (str === '[' ? -1 : 1)));
      if (page !== frame.page) { frame.page = page; frame.index = 0; return this.loadCurrentExamFrame(frame); }
    }
    else if (key.name === 'up' || str === 'k') frame.index = Math.max(0, frame.index - 1);
    else if (key.name === 'down' || str === 'j') frame.index = Math.min(Math.max(0, frame.rows.length - 1), frame.index + 1);
    else if (['enter', 'return'].includes(key.name)) {
      const row = frame.rows[frame.index];
      if (row?.configured) this.message = venue ? '当前科目已关联此方案' : '该教师已配置，请选择其他教师';
      else if (row) frame.subjectChoiceConfirm = row;
    }
    return true;
  }

  handleCurrentExamAssignment(frame, str, key) {
    const back = key.name === 'escape' || str === 'b';
    const enter = ['enter', 'return'].includes(key.name);
    const delta = key.name === 'up' || str === 'k' ? -1 : key.name === 'down' || str === 'j' ? 1 : 0;
    const features = this.features;
    const entries = () => [...frame.counts].map(([teacher, count]) => ({ teacher, count }));
    if (frame.confirm) {
      if (str === 'n' || key.name === 'escape') { frame.confirm = false; frame.index = 0; }
      else if (delta) frame.index = Math.max(0, frame.index + delta);
      else if (str === 'y') {
        const parent = this.currentExamFrames.at(-2);
        const isCurrent = () => this.features === features && this.page === 'browse' && this.browsePage === 'current-exams' && this.currentExamFrames.at(-1) === frame;
        return this.operation(async () => {
          let saved = false;
          try {
            await features.saveCurrentExamMarkingAssignment(frame.draft, frame.mode, frame.rule, frame.source, entries(), isCurrent);
            saved = true;
          } finally {
            if (isCurrent()) {
              this.currentExamFrames.pop();
              parent.rows = [];
              parent.config = null;
            }
          }
          if (!saved || this.features !== features || this.currentExamFrames.at(-1) !== parent) return;
          try {
            parent.config = await features.loadCurrentExamMarkingConfig(parent.exam, parent.subject);
            parent.rows = parent.config.questions;
            parent.index = Math.min(parent.index, Math.max(0, parent.rows.length - 1));
            this.message = frame.draft.transfer ? '转交成功' : '阅卷配置已保存';
          } catch { this.message = '已提交；配置刷新失败，请按 r 重读，不要重复提交'; }
        });
      }
      return true;
    }
    if (frame.input !== undefined) {
      if (key.name === 'escape') delete frame.input;
      else if (enter) {
        if (frame.editRule) frame.rule = frame.input;
        else {
          const teacher = frame.draft.teachers[frame.index];
          const count = Number(frame.input);
          if (!/^\d+$/.test(frame.input) || !Number.isSafeInteger(count)) { this.message = '请输入非负整数，0 表示移除'; return true; }
          if (count) frame.counts.set(teacher, count);
          else frame.counts.delete(teacher);
        }
        delete frame.input;
      } else if (key.name === 'backspace') frame.input = Array.from(frame.input).slice(0, -1).join('');
      else if (str && (frame.editRule ? !/[\x00-\x1f\x7f]/.test(str) && frame.input.length + str.length <= 4096 : /^\d+$/.test(str) && frame.input.length + str.length <= 16)) frame.input += str;
      return true;
    }
    const list = frame.draft.transfer && !frame.source ? frame.question.teachers : frame.draft.teachers;
    if (back) this.currentExamFrames.pop();
    else if (delta) frame.index = Math.max(0, Math.min(list.length - 1, frame.index + delta));
    else if (enter && list[frame.index]) {
      if (frame.draft.transfer && !frame.source) {
        const source = list[frame.index];
        if (!(source.need > (source.done ?? 0))) this.message = '该教师没有剩余批改量';
        else { frame.source = source; frame.index = 0; }
      } else {
        frame.editRule = false;
        frame.input = String(frame.counts.get(list[frame.index]) ?? '');
      }
    } else if (!frame.draft.transfer && str === 'm') frame.mode = frame.mode === 'tea' ? 'ai' : 'tea';
    else if (!frame.draft.transfer && str === 'r') { frame.editRule = true; frame.input = frame.rule; }
    else if (str === 'S') {
      try { features.currentExamAssignmentPayload(frame.draft, frame.mode, frame.rule, frame.source, entries()); }
      catch (error) { this.message = error.message; return true; }
      frame.index = 0;
      frame.confirm = true;
    }
    return true;
  }

  handleCurrentExamPublication(frame, str, key) {
    const features = this.features;
    if (!frame.publicationConfirm) {
      if (features.currentExamPublicationState(frame.subject)) this.message = '本次会话已锁定该试卷的发布，请到网页核对';
      else if (!frame.publicationCheck?.ok) this.message = '必须通过答题卡录入和教师分配两项检查才能发布';
      else frame.publicationConfirm = true;
      return true;
    }
    if (str === 'n' || key.name === 'escape') {
      frame.publicationConfirm = false;
      this.message = '已取消，未发布';
    } else if (str === 'y') {
      const check = frame.publicationCheck;
      const parent = this.currentExamFrames.at(-2);
      frame.publicationConfirm = false;
      frame.publicationCheck = null;
      frame.rows = [];
      const isCurrent = () => this.features === features && this.page === 'browse' && this.browsePage === 'current-exams' && this.currentExamFrames.at(-1) === frame;
      return this.operation(async () => {
        await features.publishCurrentExamMarking(frame.exam, frame.subject, check, isCurrent);
        if (!isCurrent()) return;
        this.currentExamFrames.pop();
        parent.config = null;
        parent.rows = [];
        try {
          parent.config = await features.loadCurrentExamMarkingConfig(parent.exam, parent.subject);
          parent.rows = parent.config.questions;
          parent.index = Math.min(parent.index, Math.max(0, parent.rows.length - 1));
          this.message = parent.config.status === 'published' ? '已发布并开始阅卷' : '发布已提交；显示状态尚未更新，请按 r 刷新';
        } catch {
          this.message = '发布已提交；配置读取失败，可按 r 重读，不要重复发布';
        }
      });
    }
    return true;
  }

  handleCurrentExamIntake(frame, str, key) {
    const features = this.features;
    if (!this.examScan?.frame || this.examScan.frame !== frame) {
      if (str === 's') return this.prepareExamScan(frame);
      if (str === 'f') return this.operation(() => this.refreshExamIntakeBatches(frame));
    }
    if (this.examScan?.frame === frame) {
      const scan = this.examScan;
      if (scan.phase === 'device') {
        if (key.name === 'escape' || str === 'b') { this.closeExamScanner(); this.message = '已取消考试扫描'; return true; }
        if (key.name === 'up' || str === 'k') { scan.deviceIndex = Math.max(0, (scan.deviceIndex || 0) - 1); return true; }
        if (key.name === 'down' || str === 'j') { scan.deviceIndex = Math.min(Math.max(0, this.examScanner?.deviceNames.length - 1 || 0), (scan.deviceIndex || 0) + 1); return true; }
        if (key.name === 'return' || key.name === 'enter') {
          const deviceName = this.examScanner?.deviceNames[scan.deviceIndex || 0];
          if (!deviceName) { this.message = '没有可连接的扫描仪'; return true; }
          this.confirmAction = { type: 'exam-scan-start', frame, deviceName };
          this.message = `确认启动「${deviceName}」扫描 ${frame.rows.filter(row => ['', 'failed'].includes(row.subStatus)).length} 名考生？请先放考生信息页并确认双面顺序；按 y 启动 / n 取消`;
          return true;
        }
        return true;
      }
      if (['scanning', 'packing'].includes(scan.phase)) {
        if (key.name === 'escape' || str === 'q') { this.closeExamScanner(); this.message = `已停止考试扫描 · 本批次 ${scan.images.length} 张未上传图片已清理`; }
        return true;
      }
      if (scan.phase === 'error' && scan.recoverable) {
        if (str === 'u') { scan.phase = 'packing'; return this.operation(() => this.packageExamScan(scan)); }
        if (key.name === 'escape' || str === 'b') { this.closeExamScanner(); this.message = '已关闭考试扫描会话'; return true; }
        return true;
      }
      if (scan.phase === 'uploaded' || scan.phase === 'error') {
        if (key.name === 'escape' || str === 'b') { this.closeExamScanner(); this.message = '已关闭考试扫描会话'; return true; }
        return true;
      }
    }
    if (frame.intakeConfirm) {
      if (str === 'n' || key.name === 'escape') {
        delete frame.intakeConfirm;
        this.message = '已取消，未提交';
      } else if (str === 'y') {
        const { student, action, title } = frame.intakeConfirm;
        delete frame.intakeConfirm;
        const roomFrame = this.currentExamFrames.at(-2);
        const isCurrent = () => this.features === features && this.page === 'browse' && this.browsePage === 'current-exams' && this.currentExamFrames.at(-1) === frame;
        return this.operation(async () => {
          try {
            await features.mutateCurrentExamIntakeStudent(frame.exam, frame.subject, frame.room, student, action, isCurrent);
          } catch (error) {
            if (error.uncertain) roomFrame.rows = [];
            throw error;
          } finally {
            frame.rows = [];
          }
          if (!isCurrent()) return;
          roomFrame.rows = [];
          const [students, rooms] = await Promise.allSettled([
            features.loadCurrentExamIntakeStudents(frame.subject, frame.room),
            features.loadCurrentExamIntakeRooms(frame.subject),
          ]);
          if (!isCurrent()) return;
          if (students.status === 'fulfilled') {
            frame.rows = students.value;
            frame.index = Math.min(frame.index, Math.max(0, frame.rows.length - 1));
          }
          if (rooms.status === 'fulfilled') {
            roomFrame.rows = rooms.value;
            const index = roomFrame.rows.findIndex(room => room.id === frame.room.id && room.planId === frame.room.planId);
            roomFrame.index = Math.max(0, index);
          }
          this.message = `${title}成功${students.status === 'rejected' || rooms.status === 'rejected' ? '；部分列表刷新失败，可按 r 重新读取' : '；已刷新学生和考场'}`;
        });
      }
      return true;
    }
    const student = frame.rows[frame.index];
    if (!student) return true;
    const action = features.currentExamIntakeAction(frame.subject, frame.room, student, str);
    if (!action) { this.message = '当前学生状态不可操作，或上次操作尚待核对'; return true; }
    const title = { absent: '标记缺考', restore: '取消缺考', delete: '删除答题卡' }[action];
    const warning = { absent: '已有答卷将作废，相关批改记录将清除。', restore: '该考生将恢复为未录入状态。', delete: '删除后该考生将恢复为未录入状态。' }[action];
    frame.intakeConfirm = { student, action, title, warning };
    this.message = '按 y 确认 / n 取消';
    return true;
  }

  handleCurrentExamMarkingScore(frame, str, key) {
    const row = frame.rows[frame.index];
    const features = this.features;
    if (frame.scoreConfirm) {
      if (key.name === 'escape' || str === 'n') { frame.scoreConfirm = false; this.message = '取消提交，已保留草稿'; }
      else if (str === 'j' || key.name === 'down') frame.scroll += 1;
      else if (str === 'k' || key.name === 'up') frame.scroll = Math.max(0, frame.scroll - 1);
      else if (str === 'y') {
        frame.scoreConfirm = false;
        const drafts = frame.rows.filter(response => frame.drafts.has(response.id)).map(response => ({ response, scores: frame.drafts.get(response.id) }));
        return this.operation(async () => {
          const result = await features.submitCurrentExamMarkingScores(frame.task, frame.question, drafts);
          frame.failures = result.failures;
          for (const { response, scores } of drafts) if (!result.failures.has(response.id)) {
            frame.drafts.delete(response.id);
            response.partScores = scores;
            response.score = Math.round(scores.reduce((sum, score) => sum + score, 0) * 10) / 10;
          }
          frame.question.done = Math.min(frame.question.total, frame.question.done + result.changed);
          this.message = `保存 ${result.success} 份，失败 ${result.failures.size} 份${result.failures.size ? ' · 查看失败原因' : ''}`;
        });
      }
      return true;
    }
    if (frame.scoreInput !== undefined) {
      if (key.name === 'escape') { delete frame.scoreInput; this.message = '已取消本份分数输入'; }
      else if (key.name === 'enter' || key.name === 'return') {
        try {
          frame.drafts.set(row.id, features.validateCurrentExamMarkingScores(frame.question, frame.scoreInput.split(',')));
          delete frame.scoreInput;
          frame.failures.delete(row.id);
          frame.scroll = 0;
          this.message = `草稿 ${frame.drafts.size} 份 · S 审核提交`;
        } catch (error) { this.message = error.message; }
      } else if (key.name === 'backspace') frame.scoreInput = frame.scoreInput.slice(0, -1);
      else if (str && /^[0-9., ]+$/.test(str) && frame.scoreInput.length + str.length <= 1024) frame.scoreInput += str;
      return true;
    }
    if (str !== 's' && str !== 'S') return false;
    const writeState = features.currentExamMarkingWriteState(frame.task, frame.question, row);
    if (writeState === 'locked') { this.message = '本题评分提交受锁定，请到网页核对'; return true; }
    if (str === 's') {
      if (!row) return true;
      if (writeState === 'submitted' || frame.question.done >= frame.question.total) { this.message = '该作答已提交或题目已完成'; return true; }
      if (!frame.drafts.has(row.id) && frame.drafts.size >= 20) { this.message = '本批已暂存 20 份，请先审核提交'; return true; }
      frame.scoreInput = frame.drafts.get(row.id)?.join(',') ?? '';
      this.message = '输入各小问得分，以逗号分隔';
    } else if (frame.drafts.size) {
      frame.scoreConfirm = true;
      frame.scroll = 0;
      this.message = `确认提交当前题 ${frame.drafts.size} 份评分？y 提交 / n 取消`;
    } else this.message = '没有待提交草稿';
    return true;
  }

  handleCurrentExam(str, key = {}) {
    if (this.busy) return true;
    const frame = this.currentExamFrames.at(-1);
    if (frame?.kind === 'exam-create-input') {
      if (key.name === 'escape' || str === 'b') { this.currentExamFrames.pop(); this.message = '已取消考试创建'; return true; }
      if (frame.editing && key.name === 'backspace') frame.input = Array.from(frame.input).slice(0, -1).join('');
      else if (frame.editing && ['enter', 'return'].includes(key.name)) {
        const field = frame.fields[frame.index];
        if (field === 'name' && !frame.input.trim()) this.message = '考试名称不能为空';
        else if (field === 'startDate' || field === 'endDate') {
          const [year, month, day] = frame.input.split('-').map(Number);
          const date = new Date(Date.UTC(year, month - 1, day));
          if (!/^\d{4}-\d{2}-\d{2}$/.test(frame.input) || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) this.message = '日期须为有效 YYYY-MM-DD';
          else { frame.values[field] = frame.input; frame.editing = false; }
        } else { frame.values.name = frame.input.trim(); frame.editing = false; }
      } else if (frame.editing && str && !/[\x00-\x1f\x7f]/.test(str) && frame.input.length < 100) frame.input += str;
      else if (!frame.editing && ['left', 'right', 'up', 'down'].includes(key.name)) {
        const direction = ['left', 'up'].includes(key.name) ? -1 : 1;
        const field = frame.fields[frame.index];
        if (field === 'type') frame.values.typeIndex = Math.max(0, Math.min(frame.options.types.length - 1, frame.values.typeIndex + direction));
        else if (field === 'gradeId') frame.values.gradeIndex = Math.max(0, Math.min(frame.options.grades.length - 1, frame.values.gradeIndex + direction));
        else if (field === 'subjectIds') frame.subjectIndex = Math.max(0, Math.min(frame.options.subjects.length - 1, frame.subjectIndex + direction));
      } else if (!frame.editing && frame.fields[frame.index] === 'subjectIds' && (str === ' ' || key.name === 'space')) {
        const id = frame.options.subjects[frame.subjectIndex]?.id;
        if (id) frame.values.subjectIds.has(id) ? frame.values.subjectIds.delete(id) : frame.values.subjectIds.add(id);
      } else if (!frame.editing && str === '[') frame.index = Math.max(0, frame.index - 1);
      else if (!frame.editing && str === ']') frame.index = Math.min(frame.fields.length - 1, frame.index + 1);
      else if (!frame.editing && str === 'e' && ['name', 'startDate', 'endDate'].includes(frame.fields[frame.index])) {
        const field = frame.fields[frame.index]; frame.input = field === 'name' ? frame.values.name : frame.values[field]; frame.editing = true;
      } else if (!frame.editing && ['enter', 'return'].includes(key.name) && ['type', 'gradeId'].includes(frame.fields[frame.index])) frame.index = Math.min(frame.fields.length - 1, frame.index + 1);
      else if (!frame.editing && str === 's') {
        try {
          const context = this.features.registerCurrentExamCreation(frame.options, { ...frame.values, gradeId: frame.options.grades[frame.values.gradeIndex]?.id, type: frame.options.types[frame.values.typeIndex]?.id, subjectIds: [...frame.values.subjectIds] });
          this.currentExamFrames.push({ kind: 'exam-create-confirm', examContext: context, rows: [
            `考试名称：${context.body.name}`, `考试类型：${frame.options.types[frame.values.typeIndex].name}`, `年级：${frame.options.grades[frame.values.gradeIndex].name}`,
            `考试日期：${context.body.start_date} 至 ${context.body.end_date}`, `考试科目：${frame.options.subjects.filter(item => context.body.subject_ids.includes(item.id)).map(item => item.name).join('、')}`,
          ], index: 0 });
        } catch (error) { this.message = error.message; }
      }
      return true;
    }
    if (frame?.kind === 'exam-create-confirm') {
      if (str === 'n' || key.name === 'escape') { this.currentExamFrames.splice(-2); this.message = '已取消考试创建，未发送请求'; }
      else if (str === 'y') {
        const features = this.features, context = frame.examContext, parent = this.currentExamFrames.at(-2);
        const isCurrent = () => this.features === features && this.page === 'browse' && this.browsePage === 'current-exams' && this.currentExamFrames.at(-1) === frame;
        return this.operation(async () => {
          await features.createCurrentExam(context, isCurrent);
          if (!isCurrent()) return;
          this.currentExamFrames.splice(-2);
          parent.page = 1;
          try {
            const result = await features.loadCurrentExamList({ page: 1 });
            parent.rows = result.rows; parent.page = result.page; parent.totalPage = result.totalPage;
            this.message = '考试已创建';
          } catch { this.message = '考试已创建；列表刷新失败，请按 r 重读，不要重复创建'; }
        });
      }
      return true;
    }
    if (frame?.kind === 'exam-schedule-input') {
      if (key.name === 'escape') { this.currentExamFrames.pop(); this.message = '已取消考试排期编辑'; }
      else if (str === '[' || key.name === 'left' || key.name === 'up' || str === 'k') frame.index = Math.max(0, frame.index - 1);
      else if (str === ']' || key.name === 'right' || key.name === 'down' || str === 'j') frame.index = Math.min(frame.rows.length * 3 - 1, frame.index + 1);
      else if (frame.edit && key.name === 'backspace') frame.input = frame.input.slice(0, -1);
      else if (frame.edit && ['enter', 'return'].includes(key.name)) {
        const field = ['date', 'start', 'end'][frame.index % 3];
        const valid = field === 'date' ? /^\d{4}-\d{2}-\d{2}$/.test(frame.input) : /^\d{2}:\d{2}$/.test(frame.input);
        if (!valid) this.message = field === 'date' ? '日期格式须为 YYYY-MM-DD' : '时间格式须为 HH:MM';
        else { frame.rows[Math.floor(frame.index / 3)][field] = frame.input; frame.edit = false; }
      } else if (frame.edit && str && /^[0-9:-]$/.test(str) && frame.input.length < 16) frame.input += str;
      else if (!frame.edit && str === 'e') {
        const field = ['date', 'start', 'end'][frame.index % 3];
        frame.input = '';
        frame.edit = true;
      } else if (!frame.edit && str === 's') {
        try {
          const context = this.features.registerCurrentExamSchedule(frame.exam, frame.subjects, frame.rows);
          this.currentExamFrames.push({ kind: 'exam-schedule-confirm', rows: [], exam: frame.exam, context });
        } catch (error) { this.message = error.message; }
      }
      return true;
    }
    if (frame?.kind === 'exam-marking-student' && (frame.rescoreInput !== undefined || frame.rescoreConfirm || frame.rescoreScores && ['s', 'n'].includes(str))) return this.handleCurrentExamRescore(frame, str, key);
    if (frame?.kind === 'exam-schedule-confirm') {
      if (str === 'n' || key.name === 'escape') { this.currentExamFrames.pop(); this.message = '已取消考试时间保存'; }
      else if (str === 'y') {
        const features = this.features, parent = this.currentExamFrames.at(-2), context = frame.context;
        const isCurrent = () => this.features === features && this.page === 'browse' && this.browsePage === 'current-exams' && this.currentExamFrames.at(-1) === frame;
        return this.operation(async () => {
          await features.saveCurrentExamSchedule(context, isCurrent);
          if (!isCurrent()) return;
          this.currentExamFrames.pop();
          parent.rows = [];
          try { parent.rows = await features.loadCurrentExamSubjects(parent.exam); this.message = '考试时间已保存'; }
          catch { this.message = '考试时间已提交；科目刷新失败，请按 r 重读，不要重复提交'; }
        });
      }
      return true;
    }
    if (frame?.kind === 'venue-create-input') {
      if (key.name === 'escape' && frame.edit) frame.edit = false;
      else if (key.name === 'escape') this.currentExamFrames.pop();
      else if (frame.edit && key.name === 'backspace') frame.input = Array.from(frame.input).slice(0, -1).join('');
      else if (frame.edit && ['enter', 'return'].includes(key.name)) {
        const valid = frame.field === 'prefix' ? /^\d*$/.test(frame.input) && frame.input.length <= 16 : /^\d+$/.test(frame.input) && Number(frame.input) >= 1 && Number(frame.input) <= 999;
        const value = valid ? frame.field === 'prefix' ? frame.input : Number(frame.input) : null;
        if (value === null) this.message = '请输入有效值';
        else { frame.spec[frame.field] = value; frame.edit = false; }
      }
      else if (frame.edit && str && (frame.field === 'prefix' ? /^\d+$/.test(str) && frame.input.length < 16 : /^\d+$/.test(str) && frame.input.length < 3)) frame.input += str;
      else if (str === 'e') {
        frame.field = frame.inputField === 'startRoom' ? 'prefix' : 'startRoom';
        frame.inputField = frame.field;
        frame.input = String(frame.spec[frame.field]);
        frame.edit = true;
      }
      else if (str === 'n') {
        try {
          const context = this.features.registerCurrentExamVenueCreation(frame.stage, frame.grade.id, frame.classType, frame.classes, { ...frame.spec, classIds: frame.spec.classIds });
          this.currentExamFrames.push({ kind: 'venue-create-confirm', rows: [], stage: frame.stage, context });
        } catch (error) { this.message = error.message; }
      }
      return true;
    }
    if (frame?.kind === 'venue-create-name') {
      if (key.name === 'escape') this.currentExamFrames.pop();
      else if (key.name === 'backspace') frame.value = Array.from(frame.value).slice(0, -1).join('');
      else if (['enter', 'return'].includes(key.name)) {
        if (!frame.value.trim() || frame.value.trim().length > 100) this.message = '方案名称必填且不超过 100 字';
        else {
          frame.spec.name = frame.value.trim();
          this.currentExamFrames.push({ kind: 'venue-create-input', rows: [], stage: frame.stage, grade: frame.grade, classType: frame.classType,
            classes: frame.classes, spec: frame.spec, inputField: 'startRoom' });
        }
      } else if (str && !/[\x00-\x1f\x7f]/.test(str) && frame.value.length + str.length <= 256) frame.value += str;
      return true;
    }
    if (frame?.kind === 'venue-create-review') {
      if (key.name === 'escape' || str === 'b') this.currentExamFrames.pop();
      else if (str === 'y') this.currentExamFrames.push({ kind: 'venue-create-name', rows: [], stage: frame.stage, grade: frame.grade, classType: frame.classType, classes: frame.classes, spec: frame.spec, value: '' });
      return true;
    }
    if (frame?.kind === 'venue-create-classes' && str === ' ') {
      const row = frame.rows[frame.index];
      if (row) frame.selected.has(row.id) ? frame.selected.delete(row.id) : frame.selected.add(row.id);
      return true;
    }
    if (frame?.kind === 'venue-create-classes' && (str === 'n' || key.name === 'escape')) { this.currentExamFrames.pop(); return true; }
    if (frame?.kind === 'venue-create-classes' && str === 's') {
      if (!frame.selected.size || ![...frame.selected].some(id => frame.rows.some(row => row.id === id && row.studentCount > 0))) { this.message = '请选择至少一个有学生的班级'; return true; }
      const classes = frame.rows.filter(row => frame.selected.has(row.id));
      const count = classes.reduce((sum, row) => sum + row.studentCount, 0);
      const perRoom = frame.perRoom;
      if (!Number.isSafeInteger(perRoom) || perRoom < 1 || perRoom > 999) { this.message = '每场人数须为 1–999 的整数'; return true; }
      const roomCount = Math.ceil(count / perRoom), lastRoomCount = count % perRoom || Math.min(count, perRoom);
      this.currentExamFrames.push({ kind: 'venue-create-review', rows: [], summaryRows: [
        `年级：${frame.grade.name} · ${frame.classType === 3 ? '教学班' : '行政班'}`,
        `选中 ${classes.length} 个班 · 学生人数合计 ${count}`,
        `每场 ${perRoom} 人 · 预计 ${roomCount} 场 · 末场 ${lastRoomCount} 人`,
        '按随机方式编排；考号随场次和座位生成。',
      ], stage: frame.stage, grade: frame.grade, classType: frame.classType, classes, spec: { name: '', classIds: classes.map(row => row.id), perRoom, startRoom: 1, prefix: '' } });
      return true;
    }
    if (frame?.kind === 'venue-create-review' && ['r', 'n', 'p', 'f'].includes(str) && frame.spec) {
      if (str === 'r' || str === 'f') frame.spec.startRoom = Math.max(1, Math.min(999, frame.spec.startRoom + (str === 'f' ? 1 : -1)));
      if (str === 'n' || str === 'p') frame.spec.perRoom = Math.max(1, Math.min(999, frame.spec.perRoom + (str === 'p' ? 1 : -1)));
      const studentCount = frame.classes.reduce((sum, row) => sum + row.studentCount, 0);
      const roomCount = Math.ceil(studentCount / frame.spec.perRoom), last = studentCount % frame.spec.perRoom || Math.min(studentCount, frame.spec.perRoom);
      frame.summaryRows[2] = `每场 ${frame.spec.perRoom} 人 · 预计 ${roomCount} 场 · 末场 ${last} 人`;
    }
    if (frame?.kind === 'venue-create-confirm') {
      if (str === 'n' || key.name === 'escape') { this.currentExamFrames.pop(); this.message = '已取消生成'; }
      else if (str === 'y') {
        const features = this.features, parent = this.currentExamFrames.at(-7), context = frame.context;
        const isCurrent = () => this.features === features && this.page === 'browse' && this.browsePage === 'current-exams' && this.currentExamFrames.at(-1) === frame;
        return this.operation(async () => {
          try { await features.createCurrentExamVenuePlan(context, isCurrent); }
          catch (error) { throw error; }
          if (!isCurrent()) return;
          this.currentExamFrames.splice(-6);
          try {
            const result = await features.loadCurrentExamVenuePlans(parent.page, frame.stage);
            parent.rows = result.rows; parent.totalPage = result.totalPage; parent.page = result.page; this.message = '考场方案已生成';
          } catch { this.message = '考场方案已生成；方案列表刷新失败，可按 r 重读'; }
        });
      }
      return true;
    }
    if (frame?.kind === 'venue-create-input') return true;
    if (['exam-paper-teacher', 'exam-venue-binding'].includes(frame?.kind)) return this.handleCurrentExamSubjectChoice(frame, str, key);
    if (frame?.kind === 'exam-marking-edit') return this.handleCurrentExamAssignment(frame, str, key);
    if (frame?.kind === 'exam-marking-check' && (frame.publicationConfirm || str === 'P')) return this.handleCurrentExamPublication(frame, str, key);
    if (frame?.kind === 'students' && (frame.intakeConfirm || this.examScan?.frame === frame || ['a', 'd', 's', 'f'].includes(str))) return this.handleCurrentExamIntake(frame, str, key);
    if (frame?.kind === 'marking-responses' && (frame.scoreInput !== undefined || frame.scoreConfirm)) return this.handleCurrentExamMarkingScore(frame, str, key);
    if (frame?.pathInput !== undefined) {
      if (key.name === 'escape') { delete frame.pathInput; this.message = '已取消导出'; }
      else if (key.name === 'enter' || key.name === 'return') {
        const filePath = frame.pathInput.trim();
        delete frame.pathInput;
        return this.operation(async () => {
          validateWorkbookPath(filePath);
          const groups = await this.features.loadCurrentExamVenueDetail(frame.plan, { mode: frame.mode, options: frame.rows, selected: frame.selected });
          await saveExamVenueWorkbook(groups, filePath);
          this.message = '考场分配 XLSX 已保存';
        });
      } else {
        if (key.name === 'backspace') frame.pathInput = Array.from(frame.pathInput).slice(0, -1).join('');
        else if (!key.ctrl && !key.meta && str && !/[\x00-\x1f\x7f]/.test(str) && frame.pathInput.length + str.length <= 1024) frame.pathInput += str;
        this.message = `保存至：${frame.pathInput}`;
      }
      return true;
    }
    if (frame?.kind === 'paper-ai-config') {
      if (key.name === 'up' || str === 'k') frame.index = Math.max(0, frame.index - 1);
      else if (key.name === 'down' || str === 'j') frame.index = Math.min(frame.ratios.length + frame.quantities.length + frame.sources.length - 1, frame.index + 1);
      else if (key.name === 'left' || key.name === 'right') {
        const direction = key.name === 'left' ? -1 : 1;
        if (frame.index < 5) { const current = frame.ratios[frame.index]; const next = Math.max(0, Math.min(100, current + direction * 5)); const other = frame.ratios.findIndex((_, index) => index !== frame.index && frame.ratios[index] >= 5); if (next !== current && other >= 0 && (direction < 0 ? current >= 5 : frame.ratios[other] >= 5)) { frame.ratios[frame.index] = next; frame.ratios[other] -= direction * 5; } }
        else if (frame.index < 5 + frame.quantities.length) { const row = frame.quantities[frame.index - 5]; row.count = Math.max(0, Math.min(50, row.count + direction)); }
        else { const source = ['本校资源', '平台资源', '我的资源'][frame.index - 5 - frame.quantities.length]; if (frame.sources.includes(source)) frame.sources = frame.sources.filter(item => item !== source); else frame.sources.push(source); }
        return true;
      } else if (key.name === 'space' || str === ' ') {
        const source = ['本校资源', '平台资源', '我的资源'][frame.index - 5 - frame.quantities.length];
        if (source) frame.sources = frame.sources.includes(source) ? frame.sources.filter(item => item !== source) : [...frame.sources, source];
        return true;
      } else if (str === 's') {
        const total = frame.ratios.reduce((sum, value) => sum + value, 0);
        if (total !== 100 || !frame.quantities.some(row => row.count > 0) || !frame.sources.length) { this.message = '难度需合计 100%，题型数量至少 1，且选择资源来源'; return true; }
        frame.configuration = { entries: [...frame.selected.values()], ratios: frame.ratios.slice(), quantities: frame.quantities.map(row => ({ ...row })), sources: frame.sources.slice() };
        frame.rows = [`试卷：${frame.paper.name} · ${frame.paper.subject}`, `教材：${frame.book.name}`, `范围：${frame.configuration.entries.map(row => row.name).join('、')}`, `难度：${frame.ratios.join('/')}`, `题型：${frame.quantities.filter(row => row.count).map(row => `${row.name} ${row.count}`).join('、')}`, `来源：${frame.sources.join('、')}`];
        frame.kind = 'paper-ai-confirm'; return true;
      }
      return true;
    }
    if (frame?.kind === 'paper-editor') {
      if (frame.paperEditorInput) return this.runCurrentExamPaperEditorInput(frame, key, str);
      if (key.name === 'escape') { this.currentExamFrames.pop(); this.message = '已退出编辑，未保存的终端草稿已丢弃'; return true; }
      if (frame.paperEditorConfirm) {
        if (str === 'n') { frame.paperEditorConfirm = false; this.message = '已取消保存'; return true; }
        if (str === 'y') {
          const features = this.features, paper = frame.paper, parent = this.currentExamFrames.at(-2);
          frame.paperEditorConfirm = false;
          const isCurrent = () => this.features === features && this.page === 'browse' && this.browsePage === 'current-exams' && this.currentExamFrames.at(-1) === frame;
          return this.operation(async () => {
            const fresh = await features.saveCurrentExamPaperEditor(paper, frame.draft, isCurrent);
            if (!isCurrent()) return;
            frame.draft = features.buildCurrentExamEditorDraft?.(fresh, { ...paper, exam_subject_id: paper.subjectId }) || frame.draft;
            frame.version = null;
            frame.dirty = false;
            if (parent) parent.rows = [];
            try { frame.rows = await features.loadCurrentExamPaperView(paper, 'paper-preview'); }
            catch { frame.rows = ['试卷已保存；刷新预览失败，可按 r 重试。']; }
            this.message = '试卷已保存并回读；返回任务页将刷新状态';
          });
        }
        return true;
      }
      if (str === 's') {
        if (this.features.currentExamPaperEditLocks.has(frame.paper.paperId)) { this.message = '该试卷保存结果待核对，请到网页查看'; return true; }
        try {
          buildCurrentExamMakePaperPayload({ ...frame.draft, task: { ...frame.draft.task, exam_subject_id: frame.paper.subjectId, paper_id: frame.paper.paperId } });
          frame.draft.version = frame.version;
          frame.draft.sourceVersion = frame.sourceVersion;
          frame.paperEditorConfirm = true;
          frame.rows = this.currentExamPaperEditorRows(frame).concat(['', '确认保存以上试卷？y 保存 / n 取消']);
          this.message = '提交前会重读任务和试卷版本；变化时不会写入';
        } catch (error) { this.message = error.message; }
        return true;
      }
      const target = frame.targets[frame.targetIndex ?? 0];
      if (!target) return true;
      if (key.name === 'up' || str === 'k') { frame.targetIndex = Math.max(0, (frame.targetIndex ?? 0) - 1); frame.index = this.currentExamPaperEditorDisplayIndex(frame, frame.targetIndex); return true; }
      if (key.name === 'down' || str === 'j') { frame.targetIndex = Math.min(frame.targets.length - 1, (frame.targetIndex ?? 0) + 1); frame.index = this.currentExamPaperEditorDisplayIndex(frame, frame.targetIndex); return true; }
      if (target.kind === 'template' && (key.name === 'space' || str === ' ')) {
        frame.draft.template = frame.draft.template.includes(target.value) ? frame.draft.template.filter(value => value !== target.value) : [...frame.draft.template, target.value];
        frame.dirty = true; this.syncCurrentExamPaperEditor(frame); return true;
      }
      if (target.kind === 'sort' && (key.name === 'left' || key.name === 'right' || ['[', ']'].includes(str))) {
        const sorts = ['由易到难', '由难到易', '自定义'], delta = key.name === 'left' || str === '[' ? -1 : 1;
        frame.draft.sort = sorts[(sorts.indexOf(frame.draft.sort) + delta + sorts.length) % sorts.length];
        frame.dirty = true; this.syncCurrentExamPaperEditor(frame); return true;
      }
      if (target.kind === 'item' && ['J', 'K'].includes(str)) {
        const group = frame.draft.groups[target.groupIndex], itemIndex = target.itemIndex;
        const swapIndex = itemIndex + (str === 'J' ? -1 : 1);
        if (group.items[swapIndex]) {
          [group.items[itemIndex], group.items[swapIndex]] = [group.items[swapIndex], group.items[itemIndex]];
          frame.dirty = true; this.syncCurrentExamPaperEditor(frame);
          frame.targetIndex = frame.targets.findIndex(row => row.kind === 'item' && row.groupIndex === target.groupIndex && row.itemIndex === swapIndex);
          frame.index = this.currentExamPaperEditorDisplayIndex(frame, frame.targetIndex);
        } else {
          this.message = '题目已到达当前题组边界';
        }
        return true;
      }
      if (['enter', 'return'].includes(key.name) && ['text', 'group', 'ask', 'fill'].includes(target.kind)) {
        let value = '';
        if (target.kind === 'text') value = frame.draft.text[target.key];
        else if (target.kind === 'group') value = frame.draft.groups[target.groupIndex].title;
        else if (target.kind === 'ask') value = frame.draft.groups[target.groupIndex].items[target.itemIndex].ask_list[target.askIndex].score;
        else value = frame.draft.groups[target.groupIndex].items[target.itemIndex].ask_list[target.askIndex].fill_score[target.fillIndex];
        frame.paperEditorInput = { value: String(value ?? '') };
        this.message = '输入新值 · Enter 应用 · Esc 取消';
        return true;
      }
      return true;
    }
    if (frame?.kind === 'paper-sheet-editor') {
      const options = this.currentExamAnswerSheetOptions(frame);
      const target = options[frame.selected ?? 0];
    if (key.name === 'escape') { this.currentExamFrames.pop(); this.message = '已退出答题卡设计，未保存修改已丢弃'; return true; }
      if (frame.answerSheetConfirm) {
        if (str === 'n') { frame.answerSheetConfirm = false; frame.rows = this.currentExamAnswerSheetRows(frame); this.message = '已取消答题卡保存'; return true; }
        if (str === 'y') {
          const features = this.features, paper = frame.paper, parent = this.currentExamFrames.at(-2), draft = frame.draft, expected = frame.expected;
          frame.answerSheetConfirm = false;
          const isCurrent = () => this.features === features && this.page === 'browse' && this.browsePage === 'current-exams' && this.currentExamFrames.at(-1) === frame;
          return this.operation(async () => {
            const saved = await features.saveCurrentExamAnswerSheet(paper, draft, expected, isCurrent);
            if (!isCurrent()) return;
            const area = saved.html_config ?? saved.answerAreaSettings;
            frame.rows = ['答题卡已保存并通过 GET 回读', `题目签名：${area.signature ? '一致' : '缺失'}`, `页面：${(saved.point ?? saved.coordinates)?.pages?.length || 0} · 计分区域：${area.source?.length || 0}`];
            frame.answerSheetConfirm = false;
            if (parent) parent.rows = [];
            this.message = '答题卡已保存并回读；未知结果不会自动重试';
          });
        }
        return true;
      }
      if (str === 's') {
        try {
          const payload = buildAnswerSheetPayload(frame.paper.paperId, frame.draft);
          if (!payload.point.length || !payload.point[0]?.elements?.length || frame.draft.layout?.errors?.length) throw new Error(frame.draft.layout?.errors?.[0] || '答题卡坐标不完整');
          frame.answerSheetConfirm = true;
          frame.rows = this.currentExamAnswerSheetRows(frame).concat(['', '确认保存答题卡？y 保存 / n 取消', '提交前会重读试卷版本与题目签名']);
          this.message = '提交前会复核试卷版本；变化时不会写入';
        } catch (error) { this.message = error.message; }
        return true;
      }
      if (key.name === 'up' || str === 'k') { frame.selected = Math.max(0, (frame.selected || 0) - 1); return true; }
      if (key.name === 'down' || str === 'j') { frame.selected = Math.min(options.length - 1, (frame.selected || 0) + 1); return true; }
      if (!target) return true;
      const layout = frame.draft.layoutSettings;
      const delta = key.name === 'left' || str === '[' ? -1 : key.name === 'right' || str === ']' ? 1 : 0;
      try {
        if (target.key === 'paper' && delta) { layout.paper = layout.paper === 'A3' ? 'A4' : 'A3'; this.rebuildCurrentExamAnswerSheet(frame); }
        else if (target.key === 'columns' && delta && layout.paper === 'A3') { layout.columns = layout.columns === 2 ? 3 : 2; this.rebuildCurrentExamAnswerSheet(frame); }
        else if (target.key === 'identity' && delta) { layout.identity = layout.identity === '条码+填涂' ? '填涂' : '条码+填涂'; this.rebuildCurrentExamAnswerSheet(frame); }
        else if (target.key === 'digits' && delta) { layout.digits = Math.max(5, Math.min(14, layout.digits + delta)); this.rebuildCurrentExamAnswerSheet(frame); }
        else if (target.key === 'ink' && delta) { layout.ink = layout.ink === 'black' ? 'red' : 'black'; this.rebuildCurrentExamAnswerSheet(frame); }
        else if (target.key === 'choiceColumns' && delta) { layout.choiceColumns = Math.max(1, Math.min(4, layout.choiceColumns + delta)); this.rebuildCurrentExamAnswerSheet(frame); }
        else if (target.key === 'choiceGroupSize' && delta) { layout.choiceGroupSize = Math.max(1, Math.min(5, layout.choiceGroupSize + delta)); this.rebuildCurrentExamAnswerSheet(frame); }
        else if (target.key === 'choiceAutoLayout' && (key.name === 'space' || str === ' ')) { layout.choiceAutoLayout = !layout.choiceAutoLayout; this.rebuildCurrentExamAnswerSheet(frame); }
        else return true;
        this.message = '答题卡版面已重排；s 审核保存';
      } catch (error) { this.message = error.message; }
      return true;
    }
    if (key.name === 'escape' || str === 'b') {
      if (this.currentExamFrames.length > 1) {
        const frame = this.currentExamFrames.at(-1);
        if (this.examScan?.frame === frame) this.closeExamScanner();
        this.currentExamFrames.pop(); this.message = '已返回上一级'; return true;
      }
      this.closeExamScanner();
      this.currentExamFrames = [];
      this.browsePage = 'handouts';
      return this.loadBrowsePage();
    }
    if (frame?.kind === 'marking-responses') {
      if (str === 'n' || str === 'r') {
        if (frame.drafts.size) { this.message = '请先处理评分草稿，再读取下一批'; return true; }
        return this.loadCurrentExamMarkingBatch(frame);
      }
      if (str === 'D') { frame.drafts.delete(frame.rows[frame.index]?.id); this.message = '已清除本份草稿'; return true; }
      if (str === 's' || str === 'S') return this.handleCurrentExamMarkingScore(frame, str, key);
      if (str === 'o') {
        const image = frame.rows[frame.index]?.image;
        if (!image) { this.message = '该作答没有受信任的图片'; return true; }
        if (this.openExternal(image)) this.message = '已请求打开作答图';
      } else if (['left', 'right'].includes(key.name) || ['[', ']'].includes(str)) {
        const delta = key.name === 'left' || str === '[' ? -1 : 1;
        frame.index = Math.max(0, Math.min(frame.index + delta, frame.rows.length - 1));
        frame.scroll = 0;
      } else if (str === 'j' || key.name === 'down') frame.scroll += 1;
      else if (str === 'k' || key.name === 'up') frame.scroll = Math.max(0, frame.scroll - 1);
      return true;
    }
    if (frame && ['paper-finish-books', 'paper-finish-chapters'].includes(frame.kind)) {
      if (str === 'j' || key.name === 'down') { frame.index = Math.min(frame.rows.length - 1, frame.index + 1); return true; }
      if (str === 'k' || key.name === 'up') { frame.index = Math.max(0, frame.index - 1); return true; }
    }
    if (['paper-preview', 'paper-sheet', 'exam-marking-check', 'exam-marking-assignment', 'exam-marking-student'].includes(frame?.kind)) {
      if (str === 'r' && frame.kind === 'paper-preview' && frame.paper.pendingGeneratedPaperId) {
        const features = this.features;
        return this.operation(async () => {
          frame.rows = await features.loadCurrentExamGeneratedPaperPreview(frame.paper);
          if (this.features === features && this.currentExamFrames.at(-1) === frame) { frame.scroll = 0; this.message = `AI 试卷预览已恢复 · ${frame.rows.length} 行 · 只读`; }
        });
      }
      if (str === 'r' && !['exam-marking-assignment'].includes(frame.kind)) { frame.scroll = 0; return this.loadCurrentExamFrame(frame); }
      if (frame.kind === 'exam-marking-student' && str === 'e') {
        const student = frame.student, result = student?.result;
        if (this.features.currentExamRescoreState(result) !== 'ready') { this.message = '只有当前存在答卷的学生可修改成绩'; return true; }
        delete frame.rescoreScores;
        frame.rescoreInput = '';
        this.message = '输入各小问新分数，以逗号分隔；Enter 校验';
        return true;
      }
      if (frame.kind === 'exam-marking-student' && str === 's') {
        const student = frame.student, result = student?.result;
        if (this.features.currentExamRescoreState(result) !== 'ready' || !frame.rescoreScores) { this.message = '请先输入并校验新分数'; return true; }
        frame.rescoreConfirm = true;
        return true;
      }
      if (str === 'j' || key.name === 'down') frame.scroll += 1;
      else if (str === 'k' || key.name === 'up') frame.scroll = Math.max(0, frame.scroll - 1);
      return true;
    }
    if (frame.kind === 'my-papers' && str === 'e') {
      const paper = frame.rows[frame.index];
      if (!paper?.paperId) { this.message = '当前任务尚无已保存的试卷'; return true; }
      if (paper.status === 'examed' || paper.locked) { this.message = '当前任务已开始考试或已锁定，不能编辑'; return true; }
      const next = { kind: 'paper-editor', paper, rows: [], targets: [], index: 0, scroll: 0, draft: null, version: null, dirty: false };
      this.currentExamFrames.push(next);
      return this.loadCurrentExamFrame(next);
    }
    if (!frame || str === 'r') return frame ? frame.kind === 'venue-seats' ? true : this.loadCurrentExamFrame(frame) : this.loadBrowsePage();
    if (frame.kind === 'subjects' && str === 'v') {
      const subject = frame.rows[frame.index];
      if (!subject) return true;
      if (subject.venueBindingLocked) { this.message = '已开始收录或已发布阅卷，不能更换方案'; return true; }
      const next = { kind: 'exam-venue-binding', exam: frame.exam, subject, rows: [], index: 0, page: 1, totalPage: 1 };
      this.currentExamFrames.push(next);
      return this.loadCurrentExamFrame(next);
    }
    if (frame.kind === 'venue-plans' && str === 'n') {
      const features = this.features;
      return this.operation(async () => {
        const stageId = features.stageId || await features.loadStage();
        const options = await features.loadExamScoreOptions(stageId);
        const grades = options.grade_list.filter(row => Number.isSafeInteger(Number(row.id)) && Number(row.id) > 0);
        if (!grades.length) throw new Error('当前学段没有可用年级');
        this.currentExamFrames.push({ kind: 'venue-create-grades', rows: grades.map(row => ({ id: row.id, name: row.name })), index: 0, stage: stageId });
        this.message = `${grades.length} 个年级 · 选择后加载班级`;
      });
    }
    if (frame.kind === 'venue-create-grades' && str === '1') frame.classType = 1;
    if (frame.kind === 'venue-create-grades' && str === '3') frame.classType = 3;
    if (frame.kind === 'venue-create-grades' && ['enter', 'return'].includes(key.name)) {
      if (![1, 3].includes(frame.classType)) { this.message = '按 1 选行政班，按 3 选教学班'; return true; }
      const grade = frame.rows[frame.index];
      if (!grade) return true;
      const next = { kind: 'venue-create-classes', rows: [], index: 0, stage: frame.stage, grade, classType: frame.classType, selected: new Set(), perRoom: 30 };
      this.currentExamFrames.push(next);
      return this.loadCurrentExamFrame(next);
    }
    if (frame.kind === 'subjects' && str === 't') {
      const subject = frame.rows[frame.index];
      if (!subject) return true;
      const features = this.features;
      return this.operation(async () => {
        const rows = await features.loadCurrentExamPaperTeacherOptions(frame.exam, subject);
        if (this.features !== features || this.currentExamFrames.at(-1) !== frame) return;
        this.currentExamFrames.push({ kind: 'exam-paper-teacher', exam: frame.exam, subject, rows, index: 0 });
        this.message = `${rows.length} 位候选教师`;
      });
    }
    if (frame.kind === 'subjects' && str === 'm') {
      const subject = frame.rows[frame.index];
      if (!subject?.paperId) { this.message = '当前科目没有可查看的试卷'; return true; }
      const next = { kind: 'exam-marking-config', exam: frame.exam, subject, rows: [], index: 0 };
      this.currentExamFrames.push(next);
      return this.loadCurrentExamFrame(next);
    }
    if (frame.kind === 'exam-marking-config' && str === 'c') {
      if (!frame.config || !['pending', 'processing', 'done'].includes(frame.config.status)) { this.message = '当前阅卷状态不可执行发布检查'; return true; }
      const next = { kind: 'exam-marking-check', exam: frame.exam, subject: frame.subject, rows: [], index: 0, scroll: 0 };
      this.currentExamFrames.push(next);
      return this.loadCurrentExamFrame(next);
    }
    if (frame.kind === 'exam-marking-config' && str === 'a') {
      const question = frame.rows[frame.index];
      if (!question) return true;
      const rows = [`第 ${question.no || '—'} 题 · ${question.name || '—'}`, `模式 ${question.mode || '—'} · 规则 ${question.rule || '—'}`,
        ...question.teachers.map(item => `${item.name || '未命名教师'} · 已批 ${item.done ?? '—'}/${item.need ?? '—'}`)];
      if (!question.teachers.length) rows.push('未分配教师');
      this.currentExamFrames.push({ kind: 'exam-marking-assignment', exam: frame.exam, subject: frame.subject, rows, scroll: 0 });
      return true;
    }
    if (frame.kind === 'exam-marking-config' && str === 'e') {
      const question = frame.rows[frame.index];
      if (!question) return true;
      const features = this.features;
      return this.operation(async () => {
        const draft = await features.loadCurrentExamMarkingAssignment(frame.exam, frame.subject, frame.config, question);
        if (this.features !== features || this.currentExamFrames.at(-1) !== frame) return;
        const counts = new Map();
        if (!draft.transfer) for (const teacher of draft.teachers) {
          const count = question.teachers.find(item => item.id === teacher.id)?.need;
          if (Number.isSafeInteger(count) && count > 0) counts.set(teacher, count);
        }
        const mode = question.mode === 'ai' || (!question.mode && question.name === '多选题') ? 'ai' : 'tea';
        this.currentExamFrames.push({ kind: 'exam-marking-edit', exam: frame.exam, subject: frame.subject, question, draft, counts, mode, rule: question.rule, index: 0, rows: [] });
        this.message = '尚未提交';
      });
    }
    if (str === 'E') { this.currentExamFrames = []; this.browsePage = 'exam-scores'; this.examScorePage = 1; return this.loadBrowsePage(); }
    if (frame.kind === 'subjects' && str === 's') {
      if (!frame.rows.length || !frame.exam.start || !frame.exam.end) { this.message = '当前考试缺少完整科目或考试日期'; return true; }
      const rows = frame.rows.map(subject => {
        const start = subject.startTime.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
        const end = subject.endTime.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
        return { subjectId: subject.id, examId: frame.exam.id, subject: subject.name,
          date: start?.[1] || end?.[1] || frame.exam.start, start: start?.[2] || '', end: end?.[2] || '' };
      });
      this.currentExamFrames.push({ kind: 'exam-schedule-input', exam: frame.exam, subjects: frame.rows, rows, index: 0 });
      this.message = '↑↓/[] 选择科目字段 · e 编辑 · s 审核';
      return true;
    }
    if (['v', 'm', 'p'].includes(str) && frame.kind === 'exams') {
      const next = str === 'v' ? { kind: 'venue-plans', rows: [], index: 0, page: 1, totalPage: 1 }
        : str === 'p' ? { kind: 'my-papers', rows: [], index: 0, page: 1, totalPage: 1 } : { kind: 'marking-tasks', rows: [], index: 0 };
      this.currentExamFrames.push(next);
      return this.loadCurrentExamFrame(next);
    }
    if (frame.kind === 'exams' && str === 'n') {
      const features = this.features, parent = frame;
      return this.operation(async () => {
        const options = await features.loadCurrentExamCreationOptions();
        if (this.features !== features || this.currentExamFrames.at(-1) !== parent) return;
        this.currentExamFrames.push({ kind: 'exam-create-input', options, rows: [], fields: ['name', 'type', 'gradeId', 'startDate', 'endDate', 'subjectIds'], index: 0, subjectIndex: 0, editing: false,
          values: { name: '', typeIndex: 0, gradeIndex: 0, startDate: '', endDate: '', subjectIds: new Set() } });
        this.message = 'e 编辑文本 · ↑↓选择 · 空格勾科目 · []切字段 · s复核';
      });
    }
    if (['exams', 'venue-plans', 'my-papers'].includes(frame.kind) && (['[', ']'].includes(str) || ['left', 'right'].includes(key.name))) {
      const delta = str === '[' || key.name === 'left' ? -1 : 1;
      const next = Math.max(1, Math.min(frame.totalPage, frame.page + delta));
      if (next !== frame.page) { frame.page = next; frame.index = 0; return this.loadCurrentExamFrame(frame); }
      return true;
    }
    if (frame.kind === 'paper-finish-books' && ['enter', 'return'].includes(key.name)) {
      const book = frame.rows[frame.index];
      if (!book) return true;
      const features = this.features, parent = frame;
      const next = { kind: 'paper-finish-chapters', paper: frame.paper, book, rows: [], selected: new Set(), index: 0 };
      this.currentExamFrames.push(next);
      return this.operation(async () => {
        next.rows = await features.loadCurrentExamPaperFinishChapters(next.paper, book);
        if (this.features !== features || this.currentExamFrames.at(-1) !== next || this.currentExamFrames.at(-2) !== parent) return;
        this.message = '空格选择章节 · s 复核';
      });
    }
    if (frame.kind === 'paper-ai-books' && ['enter', 'return'].includes(key.name)) {
      const book = frame.rows[frame.index];
      if (!book) return true;
      const next = { kind: 'paper-ai-scope', paper: frame.paper, book, rangeKind: 'chapters', rows: [], selected: new Map(), index: 0, ratios: [10, 25, 40, 20, 5], quantities: frame.types.map(type => ({ typeId: type.id, name: type.name, count: 0 })), sources: ['本校资源'] };
      this.currentExamFrames.push(next);
      return this.operation(async () => {
        next.rows = await this.features.loadCurrentExamPaperGenerationScope(next.paper, next.book, next.rangeKind);
        if (this.currentExamFrames.at(-1) === next) this.message = 'Space 选范围 · Tab 切章节/知识点 · s 下一步';
      });
    }
    if (frame.kind === 'paper-ai-scope') {
      if (key.name === 'tab') {
        frame.rangeKind = frame.rangeKind === 'chapters' ? 'knowledge' : 'chapters'; frame.rows = []; frame.index = 0;
        return this.operation(async () => { frame.rows = await this.features.loadCurrentExamPaperGenerationScope(frame.paper, frame.book, frame.rangeKind); this.message = `已加载${frame.rangeKind === 'chapters' ? '章节' : '知识点'} ${frame.rows.length} 项`; });
      }
      if (key.name === 'space' || str === ' ') { const row = frame.rows[frame.index]; if (row) frame.selected.has(`${frame.rangeKind}:${row.id}`) ? frame.selected.delete(`${frame.rangeKind}:${row.id}`) : frame.selected.set(`${frame.rangeKind}:${row.id}`, { ...row, kind: frame.rangeKind === 'chapters' ? 'chapter' : 'knowledge' }); return true; }
      if (str === 's') { if (!frame.selected.size) { this.message = '至少选择一个章节或知识点'; return true; } frame.kind = 'paper-ai-config'; frame.index = 0; return true; }
    }
    if (frame.kind === 'paper-ai-confirm') {
      if (str === 'n' || key.name === 'escape') { frame.kind = 'paper-ai-config'; return true; }
      if (str === 'y') {
        const features = this.features, list = this.currentExamFrames.at(-4);
        const isCurrent = () => this.features === features && this.page === 'browse' && this.currentExamFrames.at(-1) === frame;
        return this.operation(async () => {
          const result = await features.generateCurrentExamPaper(frame.paper, frame.book, frame.configuration, isCurrent);
          if (!isCurrent()) return;
          frame.kind = 'paper-preview'; frame.rows = result.preview; frame.index = 0; frame.paper.pendingGeneratedPaperId = result.paperId; frame.paper.paperId = result.paperId; frame.paper.status = 'papering';
          this.message = `AI 试卷生成成功 · ${result.preview.length} 行预览 · 网页仍可继续编辑`;
          if (list) { list.rows = []; }
        });
      }
    }
    if (frame.kind === 'paper-finish-chapters') {
      if (str === ' ' || key.name === 'space') {
        const chapter = frame.rows[frame.index];
        if (chapter) frame.selected.has(chapter.id) ? frame.selected.delete(chapter.id) : frame.selected.add(chapter.id);
        return true;
      }
      if (str === 's') {
        if (!frame.selected.size) { this.message = '至少选择一个章节'; return true; }
        frame.review = frame.rows.filter(row => frame.selected.has(row.id));
        frame.kind = 'paper-finish-confirm';
        this.message = '确认完成组卷？y 提交 / n 取消';
        return true;
      }
    }
    if (frame.kind === 'paper-finish-confirm') {
      if (str === 'n' || key.name === 'escape') { frame.kind = 'paper-finish-chapters'; this.message = '已取消提交；章节选择仍保留'; return true; }
      if (str === 'y') {
        const features = this.features, paper = frame.paper, parent = this.currentExamFrames.at(-3), list = this.currentExamFrames.at(-2);
        const isCurrent = () => this.features === features && this.page === 'browse' && this.browsePage === 'current-exams' && this.currentExamFrames.at(-1) === frame;
        return this.operation(async () => {
          await features.finishCurrentExamPaper(paper, frame.book, frame.review, isCurrent);
          if (!isCurrent()) return;
          this.currentExamFrames.splice(-2);
          list.rows = [];
          await this.loadCurrentExamFrame(list);
          this.message = '已完成组卷并刷新本人任务';
        });
      }
      return true;
    }
    if (frame.kind === 'my-papers' && (str === 'a' || str === 'v' || ['enter', 'return'].includes(key.name))) {
      const paper = frame.rows[frame.index];
      if (!paper?.paperId) { this.message = '当前任务尚无已保存的试卷'; return true; }
      if (str === 'a' && paper.status !== 'papering') { this.message = '仅可为正在组卷的试卷设计或修改答题卡'; return true; }
      const next = { kind: str === 'a' ? 'paper-sheet-editor' : str === 'v' ? 'paper-sheet' : 'paper-preview', paper, rows: [], index: 0, scroll: 0, selected: 0, draft: null, expected: null, preview: null };
      this.currentExamFrames.push(next);
      return this.loadCurrentExamFrame(next);
    }
    if (frame.kind === 'my-papers' && str === 'f') {
      const paper = frame.rows[frame.index];
      if (!paper || paper.status !== 'papering' || !paper.paperId) { this.message = '仅可完成已保存且正在组卷的任务'; return true; }
      const parent = frame, features = this.features;
      const next = { kind: 'paper-finish-books', paper, rows: [], index: 0 };
      this.currentExamFrames.push(next);
      return this.operation(async () => {
        next.rows = await features.loadCurrentExamPaperFinishOptions(paper);
        if (this.features !== features || this.currentExamFrames.at(-1) !== next || this.currentExamFrames.at(-2) !== parent) return;
        this.message = `${next.rows.length} 本匹配学科教材 · Enter 选择`;
      });
    }
    if (frame.kind === 'my-papers' && str === 'g') {
      const paper = frame.rows[frame.index];
      if (!paper || paper.status !== 'papering' || !paper.paperId) { this.message = '仅可为已保存且正在组卷的任务生成 AI 试卷'; return true; }
      const parent = frame, features = this.features;
      const next = { kind: 'paper-ai-books', paper, rows: [], index: 0 };
      this.currentExamFrames.push(next);
      return this.operation(async () => {
        const options = await features.loadCurrentExamPaperGenerationOptions(paper);
        if (this.features !== features || this.currentExamFrames.at(-1) !== next || this.currentExamFrames.at(-2) !== parent) return;
        next.rows = options.books; next.types = options.types;
        this.message = `${next.rows.length} 本匹配教材 · Enter 选择 AI 组卷教材`;
      });
    }
    if (str === 'X' && ['venue-plans', 'venue-detail'].includes(frame.kind)) {
      const plan = frame.plan || frame.rows[frame.index];
      if (!plan) return true;
      const next = { kind: 'venue-export', mode: 'room', plan, rows: [], selected: new Set(), index: 0 };
      this.currentExamFrames.push(next);
      return this.loadCurrentExamFrame(next);
    }
    if (frame.kind === 'venue-export') {
      if (str === 't') { frame.mode = frame.mode === 'room' ? 'class' : 'room'; frame.index = 0; return this.loadCurrentExamFrame(frame); }
      if (str === 'a') { frame.selected = new Set(frame.rows.map(row => row.id)); return true; }
      if (str === 'A') { frame.selected.clear(); return true; }
      if (str === ' ' || key.name === 'space') {
        const row = frame.rows[frame.index];
        if (row && !frame.selected.delete(row.id)) frame.selected.add(row.id);
        return true;
      }
    }
    if (key.name === 'up' || str === 'k') frame.index = Math.max(0, frame.index - 1);
    else if (key.name === 'down' || str === 'j') frame.index = Math.min(Math.max(0, frame.rows.length - 1), frame.index + 1);
    else if (key.name === 'enter' || key.name === 'return') {
      if (frame.kind === 'venue-export') {
        if (!frame.selected.size) { this.message = '请至少选择一个导出分组'; return true; }
        frame.pathInput = '';
        this.message = '输入本地 .xlsx 路径；Enter 保存，Esc 取消';
        return true;
      }
      const row = frame.rows[frame.index];
      if (!row || ['students', 'venue-seats', 'paper-preview', 'paper-sheet'].includes(frame.kind)) return true;
      if (['exam-marking-config', 'exam-marking-venues', 'exam-marking-results'].includes(frame.kind)) {
        const next = { exam: frame.exam, subject: frame.subject, config: frame.config, question: frame.question, room: frame.room, rows: [], index: 0 };
        if (frame.kind === 'exam-marking-config') {
          if (frame.config?.status !== 'published') { this.message = '发布后才可查看考场结果；按 a 查看题目分配'; return true; }
          Object.assign(next, { kind: 'exam-marking-venues', question: row });
        } else if (frame.kind === 'exam-marking-venues') Object.assign(next, { kind: 'exam-marking-results', room: row });
        else {
          const result = row.result;
          const scores = result?.scores || [];
          const total = scores.length && scores.every(score => score !== null) ? Math.round(scores.reduce((sum, score) => sum + score, 0) * 1e6) / 1e6 : null;
          const student = { ...row, result };
          const rows = this.currentExamMarkingStudentLines(student);
          this.currentExamFrames.push({ ...next, kind: 'exam-marking-student', student, rows, scroll: 0 });
          return true;
        }
        this.currentExamFrames.push(next);
        return this.loadCurrentExamFrame(next);
      }
      if (frame.kind === 'marking-questions') {
        if (row.done >= row.total) { this.message = '该题已完成或没有待批作答'; return true; }
        const next = { kind: 'marking-responses', task: frame.task, questions: frame.rows, question: row, index: 0, scroll: 0, rows: [], drafts: new Map(), failures: new Map() };
        this.currentExamFrames.push(next);
        return this.loadCurrentExamMarkingBatch(next);
      }
      if (frame.kind === 'subjects' && !row.canViewIntake) { this.message = '当前科目未开放答题卡收录'; return true; }
      const next = frame.kind === 'exams' ? { kind: 'subjects', exam: row }
        : frame.kind === 'subjects' ? { kind: 'rooms', exam: frame.exam, subject: row }
          : frame.kind === 'venue-plans' ? { kind: 'venue-detail', plan: row }
            : frame.kind === 'venue-detail' ? { kind: 'venue-seats', plan: frame.plan, group: row }
              : frame.kind === 'marking-tasks' ? { kind: 'marking-questions', task: row }
              : { kind: 'students', exam: frame.exam, subject: frame.subject, room: row };
      Object.assign(next, { index: 0, rows: [] });
      this.currentExamFrames.push(next);
      if (next.kind === 'venue-seats') { next.rows = row.students; this.message = `${next.rows.length} 条 · 只读`; return true; }
      return this.loadCurrentExamFrame(next);
    }
    return true;
  }

  handleCurrentExamRescore(frame, str, key = {}) {
    const student = frame.student, result = student?.result, features = this.features;
    if (!frame.rescoreConfirm && frame.rescoreScores && str === 's') {
      if (features.currentExamRescoreState(result) !== 'ready') { this.message = '当前成绩不可修改'; return true; }
      frame.rescoreConfirm = true;
      return true;
    }
    if (frame.rescoreConfirm) {
      if (str === 'n' || key.name === 'escape') { frame.rescoreConfirm = false; this.message = '已取消改分'; }
      else if (str === 'y') {
        frame.rescoreConfirm = false;
        const config = frame.config, question = frame.question, room = frame.room;
        const isCurrent = () => this.features === features && this.page === 'browse' && this.browsePage === 'current-exams' && this.currentExamFrames.at(-1) === frame;
        return this.operation(async () => {
          await features.rescoreCurrentExamStudent(result, frame.rescoreScores, isCurrent);
          delete frame.rescoreScores;
          try {
            const rows = await features.loadCurrentExamMarkingVenueResults(config, question, room);
            const refreshed = rows.find(row => row.id === student.id);
            frame.student = refreshed;
            frame.rows = this.currentExamMarkingStudentLines(refreshed);
            this.message = '学生分数已修改';
          } catch { this.message = '已提交改分；详情刷新失败，请按 r 重读，不要重复提交'; }
        });
      }
      return true;
    }
    if (key.name === 'escape' || str === 'n') { delete frame.rescoreInput; delete frame.rescoreScores; this.message = '已取消本次改分'; }
    else if (key.name === 'backspace') frame.rescoreInput = frame.rescoreInput.slice(0, -1);
    else if (key.name === 'enter' || key.name === 'return') {
      try { frame.rescoreScores = features.validateCurrentExamRescore(result, frame.rescoreInput.split(',')); delete frame.rescoreInput; this.message = '新分数已校验 · s 审核提交'; }
      catch (error) { this.message = error.message; }
    } else if (str && /^[0-9., ]+$/.test(str) && frame.rescoreInput.length + str.length <= 512) frame.rescoreInput += str;
    return true;
  }

  currentExamMarkingStudentLines(student) {
    const result = student?.result;
    if (!result) return [`${student?.name || '学生'} · 暂无批改结果`];
    if (result.status === 'absent') return [`${student.name} · 缺考`];
    const scores = result.scores || [];
    const total = scores.length && scores.every(score => score !== null) ? scores.reduce((sum, score) => sum + score, 0) : null;
    return [`${student.name} · ${student.group || '—'} · 座位 ${student.seat || '—'}`,
      !result.hasResponse ? '暂无作答记录' : `本题得分：${total ?? '—'}`,
      ...scores.map((score, index) => `第 ${index + 1} 小问：${score ?? '—'} / ${result.maxScores[index]}`),
      ...(result.teacher || result.savedAt ? [[result.teacher, result.savedAt].filter(Boolean).join(' · ')] : [])];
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
    if (this.browsePage === 'paper-tasks') return f?.paperTasks || [];
    if (this.browsePage === 'exam-scores') return (f?.examScores || []).flatMap(exam => (exam.subject_list || []).map(subject => ({ ...subject, exam_name: exam.exam_name, exam_id: exam.exam_id, grade_name: exam.grade_name, start_date: exam.start_date, end_date: exam.end_date })));
    if (this.browsePage === 'ai-assistants') return (f?.assistantGroups || []).flatMap(group => group.assistant_list.map(item => ({ ...item, group_name: group.group_name })));
    if (this.browsePage === 'handouts') return f?.handouts || [];
    if (this.browsePage === 'tasks') return f?.tasks || [];
    if (this.browsePage === 'exams') return f?.exams || [];
    if (this.browsePage === 'lesson-analysis') return f?.lessonAnalyses || [];
    if (this.browsePage === 'moral') return f?.moralEvaluations || [];
    if (this.browsePage === 'moral-templates') return f?.moralTemplates || [];
    if (this.browsePage === 'moral-praise') return f?.moralPraiseWarn || [];
    if (this.browsePage === 'moral-settings') return [];
    if (this.browsePage === 'recorded') return f?.recordedCourses || [];
    if (this.browsePage === 'resources') return this.resourceSource === 'errors' ? (f?.resourceErrors || []) : this.resourceSource === 'external' ? (f?.externalResourceRows || []) : (f?.handoutResources || []);
    if (this.browsePage === 'legacy-wrong') return f?.studyWrongPages?.objectList || [];
    if (this.browsePage === 'legacy-wrong-scan') return this.legacyWrongScanDetailOpen ? (f?.studyWrongScanDetails?.objectList || []) : (f?.studyWrongScanPages?.objectList || []);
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
      if (this.classroomView === 'live') {
        const live = this.features.classroomLive || {};
        if (live.active?.kind === 'quick' && this.classroomQuickDetail) {
          const answers = live.results?.result_list || [];
          return answers.flatMap(answer => (Array.isArray(answer.stu_list) ? answer.stu_list : []).map(student => ({ ...student, answer: answer.answer })));
        }
        return this.classroomRankingRows;
      }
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

  get classroomRankingRows() {
    const rows = this.features?.classroomLive?.ranking || [];
    const direction = this.classroomRankDescending ? -1 : 1;
    return rows.map((row, index) => ({ row, index })).sort((left, right) => {
      const scoreDelta = ((Number(left.row.score) || 0) - (Number(right.row.score) || 0)) * direction;
      if (scoreDelta) return scoreDelta;
      const nameDelta = String(left.row.name || '').localeCompare(String(right.row.name || ''), 'zh-CN');
      return nameDelta || left.index - right.index;
    }).map(item => item.row);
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

  refreshQuestionEditorFields(editor) {
    editor.fields = EDITOR_FIELDS.filter(field => Object.hasOwn(editor.draft, field)).map(field => ({
      field, value: editor.draft[field], complex: editor.draft[field] !== null && typeof editor.draft[field] === 'object',
    }));
    editor.index = Math.max(0, Math.min(Number(editor.index) || 0, Math.max(0, editor.fields.length - 1)));
  }

  async loadQuestionEditor(questionId) {
    const catalog = this.features.currentCatalog || await this.features.loadCurrentCatalog();
    if (!Number(catalog?.volume_id)) throw new Error('当前教材缺少册次 volume_id，不能读取完整知识点编辑器');
    await this.features.loadStage();
    const source = await this.features.loadQuestionForEdit(questionId);
    const editor = {
      source, draft: source, index: 0, editing: false, buffer: '', field: '',
      raw: false, message: '完整题目编辑器 · 方向键选择字段 · Enter 编辑', knowledge: null,
      targetKey: 'qk', checked: false,
    };
    this.refreshQuestionEditorFields(editor);
    this.features.setQuestionEditorDraft(editor.draft);
    this.questionEditor = editor;
  }

  questionKnowledgeTargets(editor) {
    return [{ key: 'qk', label: '整题知识点' }, ...(editor.draft.ask_list || []).map((ask, index) => ({
      key: `ask-${index}`, label: `第 ${index + 1} 小问知识点 · ${String(ask.content || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 24) || '无题干'}`,
    }))];
  }

  async openQuestionKnowledge(editor) {
    const targets = this.questionKnowledgeTargets(editor);
    if (!targets.some(item => item.key === editor.targetKey)) editor.targetKey = 'qk';
    this.features.setQuestionEditorDraft(editor.draft);
    const data = await this.features.loadQuestionKnowledge({ curPage: 1, perPage: 10, content: '' });
    const selected = new Map();
    const sourceList = editor.targetKey === 'qk' ? editor.draft.qk_list : editor.draft.ask_list[Number(editor.targetKey.slice(4))]?.ak_list;
    for (const item of sourceList || []) selected.set(Number(item.k_id), item);
    editor.knowledge = { ...data, index: 0, selected, input: null, message: '空格勾选 · Enter应用 · /搜索 · [ ]翻页' };
  }

  async handleQuestionEditor(str, key) {
    const editor = this.questionEditor;
    if (!editor) return false;
    if (editor.knowledge) {
      const picker = editor.knowledge;
      if (picker.input !== null) {
        if (key.name === 'escape') picker.input = null;
        else if (key.name === 'backspace') picker.input = picker.input.slice(0, -1);
        else if (key.name === 'return' || key.name === 'enter') {
          return this.operation(async () => {
            const data = await this.features.loadQuestionKnowledge({ curPage: 1, perPage: picker.perPage, content: picker.input.trim() });
            editor.knowledge = { ...picker, ...data, index: 0, input: null, message: `已搜索知识点 · ${data.count} 项` };
          });
        } else if (str && str.length === 1 && picker.input.length < 100) picker.input += str;
        return true;
      }
      if (key.name === 'escape' || str === 'b') { editor.knowledge = null; editor.message = '已取消知识点选择'; return true; }
      if (str === '/') { picker.input = picker.keyword || ''; editor.message = '输入知识点关键词 · Enter 搜索 · Esc取消'; return true; }
      if (key.name === 'up' || str === 'k') picker.index = Math.max(0, picker.index - 1);
      else if (key.name === 'down' || str === 'j') picker.index = Math.min(Math.max(0, picker.items.length - 1), picker.index + 1);
      else if (key.name === 'space' || str === ' ') {
        const item = picker.items[picker.index];
        if (item) {
          if (picker.selected.has(item.k_id)) picker.selected.delete(item.k_id);
          else picker.selected.set(item.k_id, item);
        }
      } else if (str === '[' || str === ']') {
        const next = str === '[' ? picker.curPage - 1 : picker.curPage + 1;
        const pages = Math.max(1, Math.ceil(picker.count / picker.perPage));
        if (next < 1 || next > pages) { editor.message = str === '[' ? '已是第一页' : '已是最后一页'; return true; }
        return this.operation(async () => {
          const data = await this.features.loadQuestionKnowledge({ curPage: next, perPage: picker.perPage, content: picker.keyword });
          editor.knowledge = { ...picker, ...data, index: 0 };
        });
      } else if (key.name === 'return' || key.name === 'enter') {
        const list = [...picker.selected.values()].map(({ selected: _selected, ...item }) => item);
        try { editor.draft = updateKnowledgeSelection(editor.draft, editor.targetKey, list); }
        catch (error) { editor.message = error.message; return true; }
        editor.checked = false;
        editor.knowledge = null;
        this.features.setQuestionEditorDraft(editor.draft);
        this.refreshQuestionEditorFields(editor);
        editor.message = `已应用 ${list.length} 个知识点；保存前会再次调用知识点校验`;
      }
      return true;
    }
    if (editor.editing) {
      if (key.name === 'escape') { editor.editing = false; editor.message = '已取消字段编辑'; return true; }
      if (key.name === 'backspace') editor.buffer = editor.buffer.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') {
        try {
          const value = parseEditorField(editor.field, editor.buffer, editor.draft[editor.field]);
          editor.draft = { ...editor.draft, [editor.field]: value };
          editor.checked = false;
          this.features.setQuestionEditorDraft(editor.draft);
          this.refreshQuestionEditorFields(editor);
          editor.editing = false;
          editor.message = `${editor.field} 已修改；保存前自动校验`;
        } catch (error) { editor.message = error.message; }
      } else if (str && editor.buffer.length + str.length <= 200000) editor.buffer += str;
      return true;
    }
    if (key.name === 'escape' || str === 'b') {
      if (editor.raw) { editor.raw = false; editor.message = '返回字段编辑'; return true; }
      this.features.setQuestionEditorDraft(null); this.questionEditor = null; this.message = '返回报错补充信息'; return true;
    }
    if (editor.raw && key.name === 'up') { editor.rawScroll = Math.max(0, (editor.rawScroll || 0) - 1); return true; }
    if (editor.raw && (key.name === 'down' || str === 'j')) { editor.rawScroll = (editor.rawScroll || 0) + 1; return true; }
    if (key.name === 'up') editor.index = Math.max(0, editor.index - 1);
    else if (key.name === 'down' || str === 'j') editor.index = Math.min(Math.max(0, editor.fields.length - 1), editor.index + 1);
    else if (key.name === 'return' || key.name === 'enter') {
      const entry = editor.fields[editor.index];
      if (!entry) return true;
      editor.field = entry.field; editor.buffer = fieldInputValue(entry.value); editor.editing = true;
      editor.message = entry.complex ? '编辑完整 JSON；未知嵌套字段会原样保留 · Enter确认 · Esc取消' : '编辑字段值 · Enter确认 · Esc取消';
    } else if (str === 'T') {
      const targets = this.questionKnowledgeTargets(editor);
      const index = targets.findIndex(item => item.key === editor.targetKey);
      editor.targetKey = targets[(index + 1) % targets.length].key;
      editor.message = `知识点目标：${targets.find(item => item.key === editor.targetKey).label}`;
    } else if (str === 'k') return this.operation(() => this.openQuestionKnowledge(editor));
    else if (str === 'c') return this.operation(async () => {
      const checked = await this.features.checkQuestionKnowledge(editor.draft, editor.source);
      editor.draft = checked; editor.checked = true; this.features.setQuestionEditorDraft(checked); this.refreshQuestionEditorFields(editor);
      editor.message = '知识点校验已通过并回填；剩余字段仍需校验后保存';
    });
    else if (str === 'v') { editor.raw = !editor.raw; editor.message = editor.raw ? '完整题目数据' : '字段编辑'; }
    else if (str === 'r') {
      return this.operation(async () => {
        const source = await this.features.loadQuestionForEdit(editor.draft.q_id);
        editor.source = source; editor.draft = source; editor.checked = false; editor.raw = false;
        this.features.setQuestionEditorDraft(source); this.refreshQuestionEditorFields(editor);
        editor.message = '已重新读取题目；未保存修改已丢弃';
      });
    } else if (str === 's') {
      try { validateQuestionDraft(editor.draft); }
      catch (error) { editor.message = error.message; return true; }
      this.confirmAction = { type: 'question-edit-save', editor };
      editor.message = `确认保存完整题目 ${editor.draft.q_id}？保存前会再次校验知识点并回读核对。按 y 保存 / n 取消`;
    }
    return true;
  }

  stopClassroomPolling() {
    this.classroomStudentMessages = null;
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
    const active = this.features.classroomLive.active;
    if (!Array.isArray(this.features.classroomLive.rollCalls)) this.features.classroomLive.rollCalls = [];
    this.features.classroomLive.rollCalls.push({ objectId, studentId: Number(student.stu_id), studentName: student.stu_name, status: '待评分', startedAt: active.startedAt });
    this.features.classroomLive.rollCalls = this.features.classroomLive.rollCalls.slice(-100);
    active.timeoutTimer = setTimeout(() => {
      if (this.features.classroomLive.active !== active || active.ended) return;
      active.timedOut = true;
      this.message = `点名 ${active.studentName} 已等待 120 秒，仍可评分或按 e 结束`;
      this.onChange();
    }, 120000);
    active.timeoutTimer.unref?.();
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
    this.noticeDetail = null;
    this.noticeDetailScroll = 0;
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
    this.noticeDetailScroll = 0;
    this.noticeDetailRaw = false;
    this.message = 'Enter/r 标记已读 · Esc 返回通知列表';
    return true;
  }

  async handleNotice(str, key = {}) {
    if (key.name === 'escape' && !this.noticeDetail) { this.page = 'score'; this.message = '返回学生评分'; return true; }
    if (str === 'b' && !this.noticeDetail) { this.page = 'score'; this.message = '返回学生评分'; return true; }
    if (str === 't') { this.theme = this.theme === 'dark' ? 'light' : 'dark'; return true; }
    if (this.noticeDetail) {
      if (key.name === 'escape' || str === 'b') { this.noticeDetail = null; this.message = '返回通知列表'; return true; }
      if (str === 'v') { this.noticeDetailRaw = !this.noticeDetailRaw; this.noticeDetailScroll = 0; this.message = this.noticeDetailRaw ? '通知原始字段（只读、脱敏）' : '通知字段摘要'; return true; }
      if (key.name === 'up' || str === 'k') { this.noticeDetailScroll = Math.max(0, this.noticeDetailScroll - 1); return true; }
      if (key.name === 'down' || str === 'j') { this.noticeDetailScroll += 1; return true; }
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
    if (this.browsePage === 'current-exams') {
      const frame = { kind: 'exams', rows: [], index: 0, page: 1, totalPage: 1 };
      this.currentExamFrames = [frame];
      return this.loadCurrentExamFrame(frame);
    }
    if (this.browsePage !== 'ai-assistants') { this.stopAssistantStream(); this.assistantHistoryView = null; }
    if (this.browsePage !== 'ai-assistants') this.teachingPlanView = null;
    if (this.browsePage !== 'ai-assistants') this.analysisReportView = null;
    if (this.browsePage !== 'ai-assistants') this.aiBookGraphView = null;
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
        const pendingCorrectors = f.verifyPendingExamCorrectors?.() || 0;
        this.message = `考试 ${rows.length} 项 · ${['', '我的班级', '我的试卷', '我的任务'][this.examView] || '我的班级'} · 发布状态 ${({ 2: '全部', 1: '已发布', 0: '未发布' })[this.examSendStatus] || '全部'}${pendingCorrectors ? ` · ${pendingCorrectors} 项批改人变更待核对` : ''} · n 新建 · e 编辑`;
      }
      else if (this.browsePage === 'ai-assistants') {
        const groups = await f.loadAssistantGroups();
        this.browseIndex = 0;
        this.assistantHistoryView = null;
        this.message = `AI 助手目录 ${this.browseRows.length} 项 · ${groups.length} 个分组 · h 浏览会话`;
      }
      else if (this.browsePage === 'resources') {
        if (!this.live) { this.message = '资源广场仅支持真实 API'; return; }
        if (this.resourceSource === 'external') this.externalQuestionSelection.clear();
        if (this.resourceSource === 'external') {
          if (this.resourceType === 1 && !f.resourceQuestionFilters) await f.loadResourceQuestionFilters();
          const rows = await f.loadExternalResources({ resourceType: this.resourceType, curPage: this.resourcePage, keyword: this.resourceKeyword, qType: this.resourceType === 1 ? (f.resourceQuestionFilters?.types[this.resourceExternalQuestionTypeIndex]?.id || 0) : ([0, 1, 2, 3, 5, 6, 4][this.resourceMaterialTypeIndex] || 0), sourceType: this.resourceExternalSourceType, provinceId: this.resourceExternalProvinceId, year: this.resourceExternalYear, knowledgeIds: this.resourceExternalKnowledgeIds, onlyKnowledge: this.resourceExternalKnowledgeIds.length ? 1 : 0 });
          const meta = f.externalResourceMeta || {};
          this.resourcePage = Math.max(1, Number(meta.curPage) || this.resourcePage);
          this.message = `外部${this.resourceType === 1 ? '习题' : '素材'} ${rows.length}/${meta.count || 0} 项 · 第 ${this.resourcePage}/${meta.numPages || 1} 页 · 只读`;
          return;
        }
        if (this.resourceSource === 'errors') {
          if (!f.resourceErrorTypes) await f.loadResourceErrorTypes();
          if (!f.resourceErrorFilters) await f.loadResourceErrorFilters();
          const rows = await f.loadResourceErrors({ curPage: this.resourceErrorPage, errorType: this.resourceErrorTypeId, subjectId: this.resourceErrorSubjectId, qTypeId: f.resourceErrorFilters.types[this.resourceErrorQuestionTypeIndex]?.id || 0, abilityId: f.resourceErrorFilters.abilities[this.resourceErrorAbilityIndex]?.id || 0 });
          const meta = f.resourceErrorMeta || {};
          const subjectName = this.resourceErrorSubjectId ? f.resourceErrorSubjects.find(item => item.id === this.resourceErrorSubjectId)?.name || '未知' : '全部';
          const questionTypeName = f.resourceErrorFilters.types[this.resourceErrorQuestionTypeIndex]?.name || '全部';
          const abilityName = f.resourceErrorFilters.abilities[this.resourceErrorAbilityIndex]?.name || '全部';
          this.resourceErrorPage = Math.max(1, meta.curPage || this.resourceErrorPage);
          this.browseIndex = Math.min(this.browseIndex, Math.max(0, rows.length - 1));
          this.message = `报错资源 ${rows.length}/${meta.count || 0} 条 · 第 ${this.resourceErrorPage}/${meta.numPages || 1} 页 · 学科 ${subjectName} · 题型 ${questionTypeName} · 能力 ${abilityName} · 只读`;
          return;
        }
        const fromPlatform = this.resourceSource === 'platform' ? 1 : 2;
        if (this.resourceType === 1 && this.resourceSource !== 'external' && !f.resourceQuestionFilters) await f.loadResourceQuestionFilters();
        if (this.resourceSource === 'platform' && !this.resourceSearchTeachers) this.resourceSearchTeachers = await f.loadResourceSearchTeachers();
        const params = {
          resourceType: this.resourceType, curPage: this.resourcePage, keyword: this.resourceKeyword,
          materialType: [0, 1, 2, 3, 5, 6, 4][this.resourceMaterialTypeIndex] || 0,
          qTypeId: f.resourceQuestionFilters?.types[this.resourceQuestionTypeIndex]?.id || 0,
          abilityId: f.resourceQuestionFilters?.abilities[this.resourceAbilityIndex]?.id || 0,
          askType: this.resourceAskType,
          excludeCorrect: this.resourceExcludeCorrect,
          fromPlatform,
          ...(this.resourceSource === 'platform' ? { searchTeacher: this.resourceSearchTeacherId, searchSchool: this.resourceSearchSchoolId } : {}),
          ...(this.resourceSource === 'mine' ? { fromType: this.resourceFromType, teacherId: Number(f.client.uid) } : {}),
        };
        const rows = await f.loadHandoutResources(params);
        const meta = f.handoutResourceMeta || {};
        this.resourcePage = Math.max(1, Number(meta.curPage) || this.resourcePage);
        this.message = `${this.resourceSource === 'mine' ? '我的资源' : this.resourceSource === 'platform' ? '平台资源' : '本校资源'} · ${this.resourceType === 1 ? '习题' : '素材'} ${rows.length}/${meta.count || 0} · 第 ${this.resourcePage}/${meta.numPages || 1} 页`;
      }
      else if (this.browsePage === 'paper-tasks') {
        const rows = await f.loadPaperTasks({ fileName: this.paperTaskFileName, startDate: this.paperTaskStartDate, endDate: this.paperTaskEndDate, page: this.paperTaskPage });
        const meta = f.paperTaskMeta || {};
        this.paperTaskPage = meta.page || this.paperTaskPage;
        this.message = `智能试卷解析任务 ${meta.total || rows.length} 项 · 第 ${this.paperTaskPage}/${meta.totalPage || 1} 页 · 只读`;
      }
      else if (this.browsePage === 'exam-scores') {
        this.examScoreStageId = Number(await f.loadStage());
        if (!f.examScoreOptions) await f.loadExamScoreOptions(this.examScoreStageId);
        const options = f.examScoreOptions || {};
        const grades = [{ id: 0, name: '全部年级' }, ...options.grade_list.map(item => ({ id: Number(item.id), name: item.name || item.grade_name || `年级 ${item.id}` })).filter(item => item.id > 0)];
        const subjects = [{ id: 0, name: '全部学科' }, ...options.subject_list.map(item => ({ id: Number(item.id), name: item.name || item.subject_name || `学科 ${item.id}` })).filter(item => item.id > 0)];
        this.examScoreGradeIndex = Math.min(this.examScoreGradeIndex, grades.length - 1);
        this.examScoreSubjectIndex = Math.min(this.examScoreSubjectIndex, subjects.length - 1);
        const rows = await f.loadExamScoreList({ stageId: this.examScoreStageId, page: this.examScorePage, perPage: 10, gradeId: grades[this.examScoreGradeIndex].id || '', subjectId: subjects[this.examScoreSubjectIndex].id || '', startDate: this.examScoreStartDate, endDate: this.examScoreEndDate });
        const meta = f.examScoreMeta || {};
        this.examScorePage = meta.page || this.examScorePage;
        this.message = `考试成绩列表 ${rows.length} 场 · 第 ${this.examScorePage}/${meta.totalPage || 1} 页 · ${grades[this.examScoreGradeIndex].name} · ${subjects[this.examScoreSubjectIndex].name} · 仅元数据`;
      }
      else if (this.browsePage === 'legacy-wrong') {
        if (!f.studyWrongClasses.length) await f.loadLegacyStudyWrongClasses();
        if (!this.legacyWrongSubjectId && f.studyWrongSubjects.length) this.legacyWrongSubjectId = f.studyWrongSubjects[0].id;
        const classes = f.studyWrongClasses.filter(item => Number(item.subject_id) === this.legacyWrongSubjectId);
        if (!classes.some(item => Number(item.class_id) === this.legacyWrongClassId)) this.legacyWrongClassId = 0;
        this.message = `旧版错题分析 · ${f.studyWrongPages ? `${f.studyWrongPages.count} 条 · 第 ${f.studyWrongPages.curPage}/${f.studyWrongPages.numPages} 页` : '尚未查询'} · s学科 c班级 o来源 d日期 r查询 [ ]翻页`;
        this.browseIndex = Math.min(this.browseIndex, Math.max(0, this.browseRows.length - 1));
      }
      else if (this.browsePage === 'legacy-wrong-scan') {
        if (!f.studyWrongScanClasses.length) await f.loadLegacyWrongScanClasses();
        if (!this.legacyWrongScanSubjectId && f.studyWrongScanSubjects.length) this.legacyWrongScanSubjectId = f.studyWrongScanSubjects[0].id;
        const subjectClasses = f.studyWrongScanClasses.filter(item => Number(item.subject_id) === this.legacyWrongScanSubjectId);
        const grades = [...new Map(subjectClasses.map(item => [Number(item.grade_id), { id: Number(item.grade_id), name: item.grade_name || String(item.grade_id) }])).values()];
        if (!this.legacyWrongScanGradeId && grades.length) this.legacyWrongScanGradeId = grades[0].id;
        const gradeClasses = subjectClasses.filter(item => Number(item.grade_id) === this.legacyWrongScanGradeId);
        this.legacyWrongScanClassIds = gradeClasses.map(item => Number(item.class_id));
        this.message = `错题重扫 · ${f.studyWrongScanPages ? `${f.studyWrongScanPages.count} 条 · 第 ${f.studyWrongScanPages.curPage}/${f.studyWrongScanPages.numPages} 页` : '尚未查询'} · B 重扫 · s学科 g年级 c学生 t类型 d日期 q查询 [ ]翻页`;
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

  stopAssistantStream() {
    if (this.assistantStreamController) {
      this.assistantStreamController.abort();
      this.assistantStreamController = null;
    }
  }

  async handleBrowse(str, key = {}) {
    if (this.busy) return true;
    if (this.questionEditor) return this.handleQuestionEditor(str, key);
    if (this.confirmAction?.type === 'question-edit-save') {
      const action = this.confirmAction;
      if (str === 'y' || str === 'Y') { this.confirmAction = null; return this.executeConfirmedAction(action); }
      if (str === 'n' || str === 'N' || key.name === 'escape') { this.confirmAction = null; action.editor.message = '已取消保存'; return true; }
      return true;
    }
    if (this.browsePage === 'current-exams') return this.handleCurrentExam(str, key);
    if (this.browsePage === 'exam-scores' && this.examScoreReportView) {
      const view = this.examScoreReportView;
      if (view.studentDetail) {
        const detail = view.studentDetail;
        if (key.name === 'escape' || str === 'b') { view.studentDetail = null; this.message = '返回学生成绩'; }
        else if (str === 'r') return this.openExamScoreStudentDetail(detail.student);
        else if (key.name === 'up' || str === 'k') detail.index = Math.max(0, detail.index - 1);
        else if (key.name === 'down' || str === 'j') detail.index = Math.min(Math.max(0, this.examScoreStudentDetailLines.length - 1), detail.index + 1);
        return true;
      }
      if (view.stage === 'classes' && view.exportStage === 'classes') {
        if (key.name === 'escape' || str === 'b') { delete view.exportStage; delete view.exportSource; delete view.exportClasses; delete view.exportSelected; this.message = '返回单科统计班级范围'; return true; }
        if (key.name === 'up' || str === 'k') view.exportIndex = Math.max(0, view.exportIndex - 1);
        else if (key.name === 'down' || str === 'j') view.exportIndex = Math.min(Math.max(0, view.exportClasses.length - 1), view.exportIndex + 1);
        else if (key.name === 'space') {
          const id = view.exportClasses[view.exportIndex]?.id;
          if (id) view.exportSelected = view.exportSelected.includes(id) ? view.exportSelected.filter(item => item !== id) : [...view.exportSelected, id];
        } else if (str === 'a') view.exportSelected = view.exportClasses.map(item => item.id);
        else if (str === 'A') view.exportSelected = [];
        else if (key.name === 'enter' || key.name === 'return') {
          if (!view.exportSelected.length) { this.message = '至少选择一个行政班'; return true; }
          return this.operation(async () => {
            const report = await this.features.loadExamScoreAllSubjects(view.exportSource, view.exportSelected);
            if (this.examScoreReportView !== view) return;
            view.exportReport = report;
            view.exportStage = 'preview';
            view.exportIndex = 0;
            this.message = `读取 ${report.classes.reduce((sum, group) => sum + group.rows.length, 0)} 名学生 · x 导出 XLSX · b返回班级`;
          });
        }
        return true;
      }
      if (view.exportStage === 'preview') {
        if (key.name === 'escape' || str === 'b') { view.exportStage = 'classes'; view.exportReport = null; this.message = '返回选择行政班'; return true; }
        if (key.name === 'up' || str === 'k') view.exportIndex = Math.max(0, view.exportIndex - 1);
        else if (key.name === 'down' || str === 'j') view.exportIndex = Math.min(Math.max(0, view.exportReport.classes.length - 1), view.exportIndex + 1);
        else if (str === '[') view.exportIndexRow = Math.max(0, (view.exportIndexRow || 0) - 1);
        else if (str === ']') view.exportIndexRow = Math.min(Math.max(0, view.exportReport.classes[view.exportIndex]?.rows.length - 1), (view.exportIndexRow || 0) + 1);
        else if (str === 'x') { view.exportPathInput = ''; view.exportStage = 'path'; this.message = '输入本地 .xlsx 路径 · Enter 保存 · Esc 取消'; }
        return true;
      }
      if (view.exportStage === 'path') {
        if (key.name === 'escape') { delete view.exportPathInput; view.exportStage = 'preview'; this.message = '已取消导出路径输入'; }
        else if (key.name === 'backspace') view.exportPathInput = Array.from(view.exportPathInput).slice(0, -1).join('');
        else if (key.name === 'enter' || key.name === 'return') {
          const filePath = view.exportPathInput.trim();
          return this.operation(async () => {
            validateWorkbookPath(filePath);
            await saveExamAllSubjectsWorkbook(view.exportReport, filePath);
            if (this.examScoreReportView === view) { view.exportStage = 'preview'; delete view.exportPathInput; this.message = '全科成绩 XLSX 已本地保存'; }
          });
        } else if (str && !/[\x00-\x1f\x7f]/.test(str) && view.exportPathInput.length + str.length <= 1024) view.exportPathInput += str;
        return true;
      }
      if (view.stage === 'classes') {
        if (key.name === 'escape' || str === 'b') { this.examScoreReportView = null; this.message = '返回考试成绩列表'; return true; }
        if (str === 'x') {
          if (!Number.isSafeInteger(Number(view.row.exam_id)) || Number(view.row.exam_id) <= 0) { this.message = '当前考试 ID 无效，不能导出'; return true; }
          return this.operation(async () => {
            const source = await this.features.loadExamScoreAdminClassesForExport({ examId: view.row.exam_id, examSubjectId: view.row.exam_subject_id, venuePlanId: view.row.venue_plan_id });
            if (this.examScoreReportView !== view) return;
            view.exportSource = source;
            view.exportClasses = source.classes;
            view.exportSelected = source.classes.map(item => item.id);
            view.exportIndex = 0;
            view.exportStage = 'classes';
            this.message = `全科成绩导出 · ${source.classes.length} 个行政班 · 空格选择 · Enter读取成绩`;
          });
        }
        if (str === 't') {
          return this.operation(async () => {
            const nextType = view.classType === 'admin' ? 'teaching' : 'admin';
            const options = await this.features.loadExamScoreClasses({ venuePlanId: view.row.venue_plan_id });
            if (!options[nextType].length) { this.message = `没有${nextType === 'admin' ? '行政' : '教学'}班可选`; return; }
            view.classType = nextType; view.classOptions = options[nextType]; view.selectedClasses = view.classOptions.map(item => item.id); view.index = 0;
            this.message = `已切换${nextType === 'admin' ? '行政' : '教学'}班 · 空格选择 · Enter查询`;
          });
        }
        if (key.name === 'up' || str === 'k') view.index = Math.max(0, view.index - 1);
        else if (key.name === 'down' || str === 'j') view.index = Math.min(Math.max(0, view.classOptions.length - 1), view.index + 1);
        else if (key.name === 'space') {
          const classId = view.classOptions[view.index]?.id;
          if (!classId) return true;
          if (view.selectedClasses.includes(classId)) view.selectedClasses = view.selectedClasses.filter(id => id !== classId);
          else view.selectedClasses = [...view.selectedClasses, classId];
        } else if (str === 'a') view.selectedClasses = view.classOptions.map(item => item.id);
        else if (str === 'A') view.selectedClasses = [];
        else if (key.name === 'return' || key.name === 'enter') {
          if (!view.selectedClasses.length) { this.message = '至少选择一个班级后才能查询'; return true; }
          return this.loadExamScoreReportTab('distribution');
        }
        return true;
      }
      if (key.name === 'escape') { this.examScoreReportView = null; this.features.examScoreReport = null; this.message = '返回考试成绩列表'; return true; }
      if (str === 'b') { view.stage = 'classes'; view.report = null; this.features.examScoreReport = null; view.index = 0; this.message = '调整统计班级'; return true; }
      if (str === '1') return this.loadExamScoreReportTab('distribution');
      if (str === '2') return this.loadExamScoreReportTab('questions');
      if (str === '3') return this.loadExamScoreReportTab('knowledge');
      if (str === '4') return this.loadExamScoreReportTab('students');
      if ((key.name === 'return' || key.name === 'enter') && view.tab === 'students') return this.openExamScoreStudentDetail(view.report?.rows[view.index]);
      if (str === 'r') return this.loadExamScoreReportTab(view.tab);
      const count = view.report?.rows?.length || 0;
      if (key.name === 'up' || str === 'k') view.index = Math.max(0, view.index - 1);
      else if (key.name === 'down' || str === 'j') view.index = Math.min(Math.max(0, count - 1), view.index + 1);
      return true;
    }
    if (this.browsePage === 'exam-scores' && this.examScoreDateInput !== null) {
      if (key.name === 'escape') { this.examScoreDateInput = null; this.message = '已取消日期筛选'; }
      else if (key.name === 'backspace') this.examScoreDateInput = this.examScoreDateInput.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') {
        const [startDate = '', endDate = '', ...extra] = this.examScoreDateInput.split(',').map(value => value.trim());
        const validDate = value => !value || (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value);
        if (extra.length || (!startDate && !endDate) || !validDate(startDate) || !validDate(endDate) || (startDate && endDate && startDate > endDate)) { this.message = '日期无效；格式 YYYY-MM-DD,YYYY-MM-DD，可留空一侧，开始不得晚于结束'; return true; }
        this.examScoreStartDate = startDate; this.examScoreEndDate = endDate; this.examScoreDateInput = null; this.examScorePage = 1;
        return this.loadBrowsePage();
      } else if (str && /^[0-9,-]$/.test(str) && this.examScoreDateInput.length < 21) this.examScoreDateInput += str;
      return true;
    }
    if (this.browsePage === 'exam-scores' && str === 'g') {
      const grades = this.features?.examScoreOptions?.grade_list || [];
      this.examScoreGradeIndex = (this.examScoreGradeIndex + 1) % (grades.length + 1); this.examScorePage = 1;
      return this.loadBrowsePage();
    }
    if (this.browsePage === 'exam-scores' && str === 's') {
      const subjects = this.features?.examScoreOptions?.subject_list || [];
      this.examScoreSubjectIndex = (this.examScoreSubjectIndex + 1) % (subjects.length + 1); this.examScorePage = 1;
      return this.loadBrowsePage();
    }
    if (this.browsePage === 'exam-scores' && str === 'd') { this.examScoreDateInput = ''; this.message = '输入 YYYY-MM-DD,YYYY-MM-DD 日期范围 · Enter 查询 · Esc 取消'; return true; }
    if (this.browsePage === 'exam-scores' && str === 'c') {
      this.examScoreGradeIndex = 0; this.examScoreSubjectIndex = 0; this.examScoreStartDate = ''; this.examScoreEndDate = ''; this.examScorePage = 1;
      return this.loadBrowsePage();
    }
    if (this.browsePage === 'exam-scores' && (key.name === 'return' || key.name === 'enter')) return this.openExamScoreReport();
    if (this.materialAddFlow) return this.handleMaterialAddFlow(str, key);
    if (this.bookAssistantContextPicker) return this.handleBookAssistantContext(str, key);
    if (this.printablePaperView) {
      const view = this.printablePaperView;
      if (view.downloadPathInput !== undefined) {
        if (key.name === 'escape') { view.downloadPathInput = undefined; this.message = '已取消 PDF 本地保存'; }
        else if (key.name === 'backspace') view.downloadPathInput = view.downloadPathInput.slice(0, -1);
        else if (key.name === 'space') view.downloadPathInput += ' ';
        else if (key.name === 'return' || key.name === 'enter') {
          const filePath = view.downloadPathInput.trim();
          view.downloadPathInput = undefined;
          return this.operation(async () => {
            const result = await this.features.downloadTaskPaperPdf(view.downloadUrl, filePath);
            this.message = `讲义 PDF 已保存：${result.filePath}（${result.size} 字节）`;
          });
        } else if (str && str.length === 1 && !/[\x00-\x1f\x7f]/.test(str) && view.downloadPathInput.length < 1024) view.downloadPathInput += str;
        return true;
      }
      if (key.name === 'escape' || str === 'b') { this.printablePaperView = null; this.message = '返回讲义列表'; return true; }
      if (str === 'a') { view.answer = view.answer ? 0 : 1; this.message = `PDF 答案：${view.answer ? '包含答案' : '隐藏答案'}`; return true; }
      if (str === 'g') {
        if (view.taskId) { this.message = '已有 PDF 任务，请先按 r 查询，避免重复生成'; return true; }
        this.confirmAction = { type: 'printable-paper-pdf-generate', params: { paperId: view.paperId, paperName: view.paper.name, answer: view.answer } };
        this.message = `确认生成「${view.paper.name}」PDF（${view.answer ? '含答案' : '不含答案'}）？按 y 确认 / n 取消`;
        return true;
      }
      if (str === 'r') {
        if (!view.taskId) { this.message = '尚无生成任务；按 g 创建并确认'; return true; }
        return this.operation(async () => {
          const status = await this.features.loadPrintablePaperPdfStatusByTask(view.taskId);
          view.taskStatus = status.status; view.downloadUrl = status.downloadUrl;
          this.message = `PDF 任务 ${view.taskId}：${status.label}${status.status === 1 ? ' · o 打开下载地址' : ''}`;
        });
      }
      if (str === 'o') {
        if (view.taskStatus !== 1 || !view.downloadUrl) { this.message = '仅任务状态确认完成且地址验证通过后才能打开'; return true; }
        this.openExternal(view.downloadUrl);
        this.message = '已请求系统浏览器打开 PDF 下载地址';
        return true;
      }
      if (str === 'd') {
        if (view.taskStatus !== 1 || !view.downloadUrl) { this.message = '仅任务完成且地址验证通过后才能本地保存'; return true; }
        view.downloadPathInput = '';
        this.message = '输入 PDF 保存路径 · Enter 下载 · Esc 取消';
        return true;
      }
      if (key.name === 'up' || str === 'k') view.scroll = Math.max(0, view.scroll - 1);
      else if (key.name === 'down' || str === 'j') view.scroll++;
      return true;
    }
    if (this.browsePage === 'paper-tasks') {
      if (this.paperUploadFlow?.step === 'book') {
        const flow = this.paperUploadFlow;
        if (key.name === 'escape' || str === 'b') { this.paperUploadFlow = null; this.message = '已取消试卷上传'; return true; }
        if (key.name === 'up' || str === 'k') flow.index = Math.max(0, flow.index - 1);
        else if (key.name === 'down' || str === 'j') flow.index = Math.min(flow.books.length - 1, flow.index + 1);
        else if (key.name === 'return' || key.name === 'enter') {
          const book = flow.books[flow.index];
          if (!book) { this.message = '教材列表为空'; return true; }
          if (Number(book.subject_id) <= 0 || Number(book.press_id) <= 0 || Number(book.grade_id) <= 0 || Number(book.volume_id) <= 0 || Number(book.book_id) <= 0) { this.message = '所选教材缺少网页返回的 book_id，拒绝用普通 id 猜测'; return true; }
          flow.book = { stage_id: flow.stageId, subject_id: Number(book.subject_id), press_id: Number(book.press_id), grade_id: Number(book.grade_id), volume_id: Number(book.volume_id), book_id: Number(book.book_id) };
          flow.step = 'paths';
          flow.input = '';
          this.message = '输入本地 PDF 或图片路径；多张图片用英文逗号分隔 · Enter 继续 · Esc 取消';
        }
        return true;
      }
      if (this.paperUploadFlow?.step === 'paths') {
        const flow = this.paperUploadFlow;
        if (key.name === 'escape') { this.paperUploadFlow = null; this.message = '已取消试卷上传'; }
        else if (key.name === 'backspace') flow.input = flow.input.slice(0, -1);
        else if (key.name === 'return' || key.name === 'enter') {
          const filePaths = flow.input.split(',').map(value => value.trim()).filter(Boolean);
          if (!filePaths.length) { this.message = '请输入本地试卷文件路径'; return true; }
          if (filePaths.length > 20) { this.message = '图片最多支持 20 个路径'; return true; }
          flow.filePaths = filePaths;
          flow.step = 'confirm';
          this.confirmAction = { type: 'paper-parse-create', filePaths, book: flow.book };
          this.message = `将上传 ${filePaths.length} 个文件并创建试卷解析任务；按 y 确认 / n 取消`;
        } else if (str && str.length === 1 && flow.input.length < 4096) flow.input += str;
        return true;
      }
      if (this.paperUploadFlow?.step === 'confirm') return true;
      if (this.paperQuestionPicker?.mode === 'verify') {
        const picker = this.paperQuestionPicker;
        if (key.name === 'escape' || str === 'b') { this.paperQuestionPicker = null; this.message = '已取消题目校验'; return true; }
        if (key.name === 'up' || str === 'k') picker.index = Math.max(0, picker.index - 1);
        else if (key.name === 'down' || str === 'j') picker.index = Math.min(picker.questions.length - 1, picker.index + 1);
        else if (key.name === 'return' || key.name === 'enter') {
          const question = picker.questions[picker.index];
          const questionId = Number(question?.id);
          if (!Number.isSafeInteger(questionId) || questionId < 0 || typeof question?.text !== 'string' || question.question_mode === undefined || question.question_mode === null) {
            this.message = '该题缺少网页校验要求的原始 id/text/question_mode，未提交';
            return true;
          }
          if (this.features.paperQuestionVerifyUncertain) { this.message = '上次题目校验结果未知，请到网页核对'; return true; }
          if (this.features.paperVerifiedQuestions.has(`${picker.taskId}:${questionId}`)) { this.message = '该题已请求校验，请先到网页核对'; return true; }
          this.paperQuestionPicker = null;
          this.confirmAction = { type: 'paper-question-verify', params: { taskId: picker.taskId, question } };
          this.message = `确认校验题目 ID ${questionId}？网页请求会使用详情原始 text/question_mode；按 y 确认 / n 取消`;
        }
        return true;
      }
      if (this.paperQuestionPicker?.mode === 'parse') {
        const picker = this.paperQuestionPicker;
        if (key.name === 'escape' || str === 'b') { this.paperQuestionPicker = null; this.message = '已取消单题解析查询'; return true; }
        if (key.name === 'up' || str === 'k') picker.index = Math.max(0, picker.index - 1);
        else if (key.name === 'down' || str === 'j') picker.index = Math.min(picker.questions.length - 1, picker.index + 1);
        else if (key.name === 'return' || key.name === 'enter') {
          const question = picker.questions[picker.index];
          const questionIndex = String(question?.id ?? question?.question_index ?? '');
          if (!/^\d+$/.test(questionIndex)) { this.message = '选中的题目缺少网页解析查询 ID，未发送请求'; return true; }
          this.paperQuestionPicker = null;
          return this.operation(async () => { this.paperTaskParseResult = await this.features.loadPaperTaskParse({ taskId: picker.taskId, questionIndex }); this.paperTaskRawDetail = false; this.paperTaskDetailScroll = 0; this.message = `题目 ${questionIndex} 解析结果已手动读取 · 只读`; });
        }
        return true;
      }
      if (this.paperQuestionPicker?.mode === 'save-parse') {
        const picker = this.paperQuestionPicker;
        if (key.name === 'escape' || str === 'b') { this.paperQuestionPicker = null; this.message = '已取消解析题目保存'; return true; }
        if (key.name === 'up' || str === 'k') picker.index = Math.max(0, picker.index - 1);
        else if (key.name === 'down' || str === 'j') picker.index = Math.min(picker.questions.length - 1, picker.index + 1);
        else if (key.name === 'return' || key.name === 'enter') {
          const question = picker.questions[picker.index];
          const fields = ['category', 'degree', 'q_type_id', 'q_type_name', 'ability_id_list', 'ability_list', 'qk_list', 'ask_list', 'content', 'c_id'];
          if (!question || !fields.every(field => Object.hasOwn(question, field))) { this.message = '所选解析项缺少网页保存字段，未发送请求'; return true; }
          if (this.features.paperParseResultWriteUncertain) { this.message = '上次解析题目保存结果未知，请到网页核对'; return true; }
          this.paperQuestionPicker = null;
          this.confirmAction = { type: 'paper-parse-question-save', params: { taskId: picker.taskId, question } };
          this.message = `确认保存解析题目 ${question.id}？此操作不等于校验或题库入库。按 y 确认 / n 取消`;
        }
        return true;
      }
      if (this.paperQuestionPicker) {
        const picker = this.paperQuestionPicker;
        const questions = picker.questions;
        if (key.name === 'escape' || str === 'b') { this.paperQuestionPicker = null; this.message = picker.mode === 'reparse' ? '已取消题目重新解析' : '已取消切题选择'; return true; }
        if (key.name === 'up' || str === 'k') picker.index = Math.max(0, picker.index - 1);
        else if (key.name === 'down' || str === 'j') picker.index = Math.min(questions.length - 1, picker.index + 1);
        else if (key.name === 'return' || key.name === 'enter') {
          const question = questions[picker.index];
          const questionIndex = Number(question?.id ?? question?.question_index);
          if (!Number.isSafeInteger(questionIndex) || questionIndex < 0) { this.message = '题目缺少网页操作所需索引'; return true; }
          if (picker.mode === 'reparse') {
            if (this.features.paperQuestionParseUncertain) { this.message = '上次题目重新解析结果未知，请到网页核对'; return true; }
            if (this.features.paperParsedQuestions.has(`${picker.taskId}:${questionIndex}`)) { this.message = '该题已请求过重新解析，请先到网页核对'; return true; }
            this.paperQuestionPicker = null;
            this.confirmAction = { type: 'paper-question-reparse', params: { taskId: picker.taskId, questionIndex } };
            this.message = `重新解析题目索引 ${questionIndex} 将覆盖当前解析数据；按 y 确认 / n 取消`;
            return true;
          }
          if (questions.length <= 1) { this.message = '至少保留一道题，不能删除最后一道题'; return true; }
          if (this.features.paperQuestionDeleteUncertain) { this.message = '上次切题删除结果未知，请到网页核对'; return true; }
          this.paperQuestionPicker = null;
          this.confirmAction = { type: 'paper-question-delete', params: { taskId: picker.taskId, questionIndex, questionCount: questions.length } };
          this.message = `确认删除题目索引 ${questionIndex}？删除切题不可自动撤销；按 y 确认 / n 取消`;
        }
        return true;
      }
      if (this.paperTaskDetail) {
        if (str === 'A' && !this.paperTaskRawDetail) {
          const taskId = Number(this.paperTaskDetail.task_id) || 0;
          if (this.features.paperVerifyAllUncertain) { this.message = '上次全题校验结果未知，请到网页核对'; return true; }
          if (this.paperTaskDetail.status !== 'pending_verify') { this.message = '仅待校验任务允许全题校验'; return true; }
          if (!Array.isArray(this.paperTaskDetail.structure_result?.questions) || !this.paperTaskDetail.structure_result.questions.length) { this.message = '任务详情没有可校验题目'; return true; }
          if (this.features.paperVerifiedTasks.has(taskId)) { this.message = '该任务已请求全题校验，请先刷新任务详情核对'; return true; }
          this.confirmAction = { type: 'paper-verify-all', params: { taskId } };
          this.message = '全题校验会丢弃未单独校验的修改；确认校验当前任务全部题目？按 y 确认 / n 取消';
          return true;
        }
        if (str === 'V' && !this.paperTaskRawDetail) {
          if (this.features.paperQuestionVerifyUncertain) { this.message = '上次题目校验结果未知，请到网页核对'; return true; }
          if (this.paperTaskDetail.status !== 'pending_verify') { this.message = '仅待校验任务允许校验题目'; return true; }
          const questions = this.paperTaskDetail.structure_result?.questions;
          if (!Array.isArray(questions) || !questions.length) { this.message = '任务详情没有可校验的题目'; return true; }
          this.paperQuestionPicker = { taskId: Number(this.paperTaskDetail.task_id), questions, mode: 'verify', index: 0 };
          this.message = `选择单题校验 · ${questions.length} 项 · Enter 继续 · Esc 取消`;
          return true;
        }
        if (str === 'R' && !this.paperTaskRawDetail) {
          if (this.features.paperQuestionParseUncertain) { this.message = '上次题目重新解析结果未知，请到网页核对'; return true; }
          if (this.paperTaskDetail.status !== 'pending_verify') { this.message = '仅待校验任务允许重新解析题目'; return true; }
          const questions = this.paperTaskDetail.structure_result?.questions;
          if (!Array.isArray(questions) || !questions.length) { this.message = '任务详情没有可重新解析的题目'; return true; }
          this.paperQuestionPicker = { taskId: Number(this.paperTaskDetail.task_id), questions, mode: 'reparse', index: 0 };
          this.message = `选择要重新解析的题目 · ${questions.length} 项 · Enter 确认 · Esc 取消`;
          return true;
        }
        if (str === 'x' && !this.paperTaskRawDetail) {
          const questions = this.paperTaskDetail.structure_result?.questions;
          if (!Array.isArray(questions)) { this.message = '任务详情没有可管理的切题列表'; return true; }
          if (!questions.length) { this.message = '当前没有可删除的切题'; return true; }
          this.paperQuestionPicker = { taskId: Number(this.paperTaskDetail.task_id), questions, index: 0 };
          this.message = `选择待删除题目 · ${questions.length} 项 · Enter 继续 · Esc 取消`;
          return true;
        }
        if (key.name === 'escape' || str === 'b') { this.paperTaskDetail = null; this.paperTaskRawDetail = false; this.message = '返回试卷解析任务列表'; return true; }
        if (str === 'v') { this.paperTaskRawDetail = !this.paperTaskRawDetail; this.paperTaskDetailScroll = 0; this.message = this.paperTaskRawDetail ? '解析任务原始响应' : '解析任务摘要'; return true; }
        if (str === 'q') return this.operation(async () => { this.paperTaskParseResult = await this.features.loadPaperTaskParse({ taskId: this.paperTaskDetail.task_id }); this.paperTaskRawDetail = false; this.paperTaskDetailScroll = 0; this.message = `解析结果已手动读取 · ${this.paperTaskParseResult.status}`; });
        if (str === 'K') {
          if (!this.paperTaskParseResult || this.paperTaskRawDetail) { this.message = '请先按 q 读取解析结果'; return true; }
          const parse = this.paperTaskParseResult;
          if (parse.status !== 'pending_upload' || !Array.isArray(parse.parse_result) || !parse.parse_result.length) { this.message = '仅待上传且含题目的解析结果可提交 AI 解析'; return true; }
          const invalid = parse.parse_result.filter(question => !['verified', '校验通过'].includes(String(question?.status ?? '待校验')));
          if (invalid.length) { this.message = `尚有 ${invalid.length} 道题未校验通过；请先刷新并完成 A/V 校验`; return true; }
          if (this.features.paperParseVerifySubmitUncertain) { this.message = '上次解析校验提交结果未知，请到网页核对'; return true; }
          if (this.features.paperParseVerifySubmitLocks.has(Number(this.paperTaskDetail.task_id))) { this.message = '该解析校验已提交，请按 r/q 刷新核对'; return true; }
          this.confirmAction = { type: 'paper-parse-verify-submit', taskId: Number(this.paperTaskDetail.task_id) };
          this.message = `确认提交 ${parse.parse_result.length} 道已校验题目进入 AI 解析？按 y 提交 / n 取消`;
          return true;
        }
        if (str === 'C') {
          const taskId = Number(this.paperTaskDetail.task_id) || 0;
          if (!this.paperTaskParseResult || this.paperTaskRawDetail) { this.message = '请先按 q 读取解析结果'; return true; }
          if (!this.features.paperBulkUploadedTasks.has(taskId)) { this.message = '题库入库尚未成功，不能提交解析完成'; return true; }
          if (this.features.paperUploadCompleteUncertain) { this.message = '上次解析完成结果未知，请到网页核对'; return true; }
          if (this.features.paperUploadCompleteTasks.has(taskId)) { this.message = '该解析任务已完成，请勿重复提交'; return true; }
          this.confirmAction = { type: 'paper-upload-complete', taskId };
          this.message = `确认提交解析任务 ${taskId} 完成？此操作须在题库入库成功后执行。按 y 提交 / n 取消`;
          return true;
        }
        if (str === 'S' && this.paperTaskParseResult && !this.paperTaskRawDetail) {
          const questions = this.paperTaskParseResult.parse_result;
          if (!Array.isArray(questions) || !questions.length) { this.message = '当前解析结果没有可保存题目'; return true; }
          if (this.features.paperParseResultWriteUncertain) { this.message = '上次解析题目保存结果未知，请到网页核对'; return true; }
          this.paperQuestionPicker = { taskId: Number(this.paperTaskDetail.task_id), questions, mode: 'save-parse', index: 0 };
          this.message = `选择保存解析结构的题目 · ${questions.length} 项 · 不校验；保存后可 U 全部入库`;
          return true;
        }
        if (str === 'U' && this.paperTaskParseResult && !this.paperTaskRawDetail) {
          const parse = this.paperTaskParseResult;
          if (parse.status !== 'pending_upload' || !Array.isArray(parse.parse_result) || !parse.parse_result.length) { this.message = '仅待上传解析结果可入库'; return true; }
          const unsaved = parse.parse_result.filter(question => question?.ai_status !== 'saved');
          if (unsaved.length) { this.message = `尚有 ${unsaved.length} 道题未保存；请按 S 逐题保存后再入库`; return true; }
          if (this.features.paperBulkUploadUncertain) { this.message = '上次题库入库结果未知，请到网页核对'; return true; }
          if (this.features.paperBulkUploadLocks.has(Number(this.paperTaskDetail.task_id))) { this.message = '该任务已提交题库入库，请刷新核对'; return true; }
          const subjectId = Number(this.features.currentCatalog?.subject_id || this.features.currentCatalog?.subjectId);
          if (!subjectId) { this.message = '当前教材缺少学科，无法入库'; return true; }
          this.confirmAction = { type: 'paper-bulk-upload', taskId: Number(this.paperTaskDetail.task_id), parseResult: parse, stageId: Number(this.features.stageId), subjectId };
          this.message = `将 ${parse.parse_result.length} 道已保存题目入题库；按 y 确认 / n 取消`;
          return true;
        }
        if (str === 'i') {
          const questions = this.paperTaskDetail.structure_result?.questions;
          if (!Array.isArray(questions) || !questions.length) { this.message = '任务详情没有可查询的题目'; return true; }
          this.paperQuestionPicker = { taskId: Number(this.paperTaskDetail.task_id), questions, mode: 'parse', index: 0 };
          this.message = `选择手动解析查询题目 · ${questions.length} 项 · Enter 查询 · Esc 取消`;
          return true;
        }
        if (str === 'r') return this.operation(async () => { this.paperTaskDetail = await this.features.loadPaperTaskDetail(this.paperTaskDetail.task_id); this.paperTaskDetailScroll = 0; this.message = `任务 ${this.paperTaskDetail.task_id} 状态已刷新`; });
        if (key.name === 'down' || str === 'j') { this.paperTaskDetailScroll++; return true; }
        if (key.name === 'up' || str === 'k') { this.paperTaskDetailScroll = Math.max(0, this.paperTaskDetailScroll - 1); return true; }
        return true;
      }
      if (this.paperTaskFileNameInput !== null) {
        if (key.name === 'escape') { this.paperTaskFileNameInput = null; this.message = '已取消文件名筛选'; }
        else if (key.name === 'backspace') this.paperTaskFileNameInput = this.paperTaskFileNameInput.slice(0, -1);
        else if (key.name === 'return' || key.name === 'enter') { this.paperTaskFileName = this.paperTaskFileNameInput.trim().slice(0, 100); this.paperTaskFileNameInput = null; this.paperTaskPage = 1; return this.loadBrowsePage(); }
        else if (str && str.length === 1 && this.paperTaskFileNameInput.length < 100) this.paperTaskFileNameInput += str;
        return true;
      }
      if (this.paperTaskDateInput !== null) {
        if (key.name === 'escape') { this.paperTaskDateInput = null; this.message = '已取消日期筛选'; }
        else if (key.name === 'backspace') this.paperTaskDateInput = this.paperTaskDateInput.slice(0, -1);
        else if (key.name === 'return' || key.name === 'enter') {
          const [startDate, endDate, ...extra] = this.paperTaskDateInput.split(',').map(value => value.trim());
          const validDate = value => { if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false; const [year, month, day] = value.split('-').map(Number); const date = new Date(Date.UTC(year, month - 1, day)); return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day; };
          if (extra.length || !validDate(startDate) || !validDate(endDate) || startDate > endDate) { this.message = '日期无效；格式 YYYY-MM-DD,YYYY-MM-DD，且开始不得晚于结束'; return true; }
          this.paperTaskStartDate = startDate; this.paperTaskEndDate = endDate; this.paperTaskDateInput = null; this.paperTaskPage = 1;
          return this.loadBrowsePage();
        } else if (str && /^[0-9,-]$/.test(str) && this.paperTaskDateInput.length < 21) this.paperTaskDateInput += str;
        return true;
      }
      if (str === '/') { this.paperTaskFileNameInput = this.paperTaskFileName; this.message = '输入文件名筛选 · Enter 查询 · Esc 取消'; return true; }
      if (str === 'd') { this.paperTaskDateInput = ''; this.message = '输入 YYYY-MM-DD,YYYY-MM-DD 日期范围 · Enter 查询 · Esc 取消'; return true; }
      if (str === 'u') return this.operation(async () => {
        const stageId = Number(await this.features.loadStage());
        const books = await this.features.loadBooks();
        const candidates = books.filter(book => Number(book.subject_id) > 0 && Number(book.press_id) > 0 && Number(book.grade_id) > 0 && Number(book.volume_id) > 0 && Number(book.book_id) > 0);
        if (!candidates.length) { this.message = '教师教材目录没有包含完整解析字段的教材'; return; }
        this.paperUploadFlow = { step: 'book', stageId, books: candidates, index: 0 };
        this.message = `选择解析教材 · ${candidates.length} 项 · ↑↓/jk 选择 · Enter 确认 · Esc 取消`;
      });
      if (key.name === 'left' || str === '[') { this.paperTaskPage = Math.max(1, this.paperTaskPage - 1); this.browseIndex = 0; return this.loadBrowsePage(); }
      if (key.name === 'right' || str === ']') { const pages = this.features.paperTaskMeta?.totalPage || 1; if (this.paperTaskPage >= pages) { this.message = '已是最后一页'; return true; } this.paperTaskPage++; this.browseIndex = 0; return this.loadBrowsePage(); }
      if (key.name === 'return' || key.name === 'enter') {
        const row = this.browseRows[this.browseIndex];
        const taskId = Number(row?.task_id);
        if (!taskId) { this.message = '当前任务行缺少可验证的 task_id'; return true; }
        return this.operation(async () => { this.paperTaskDetail = await this.features.loadPaperTaskDetail(taskId); this.paperTaskDetail.task_id = taskId; this.paperTaskParseResult = null; this.paperTaskRawDetail = false; this.paperTaskDetailScroll = 0; this.message = `试卷解析任务 ${taskId} · 只读详情`; });
      }
      return true;
    }
    if (this.resourceCopyPicker) {
      const picker = this.resourceCopyPicker;
      if (key.name === 'escape' || str === 'b') { this.resourceCopyPicker = null; this.message = '已取消资源复制'; return true; }
      if (key.name === 'up' || str === 'k') picker.index = Math.max(0, picker.index - 1);
      else if (key.name === 'down' || str === 'j') picker.index = Math.min(picker.handouts.length - 1, picker.index + 1);
      else if (key.name === 'pageup' || str === '[') picker.index = Math.max(0, picker.index - 10);
      else if (key.name === 'pagedown' || str === ']') picker.index = Math.min(picker.handouts.length - 1, picker.index + 10);
      else if (key.name === 'return' || key.name === 'enter') {
        const handout = picker.handouts[picker.index];
        if (!handout) { this.message = '没有可选讲义'; return true; }
        this.confirmAction = { type: 'resource-copy', handout, resource: picker.resource, name: picker.resource.name || `资源 ${picker.resource.resource_id}` };
        this.message = `确认复制「${this.confirmAction.name}」到「${handout.name}」？按 y 执行，n 取消`;
      }
      return true;
    }
    if (this.browsePage === 'legacy-wrong') {
      if (this.legacyWrongDateInput !== null) {
        if (key.name === 'escape') { this.legacyWrongDateInput = null; this.message = '已取消日期输入'; return true; }
        else if (key.name === 'backspace') this.legacyWrongDateInput = this.legacyWrongDateInput.slice(0, -1);
        else if (key.name === 'return' || key.name === 'enter') {
          const match = /^(\d{4}-\d{2}-\d{2})?,(\d{4}-\d{2}-\d{2})?$/.exec(this.legacyWrongDateInput);
          if (!match || (!match[1] && !match[2])) { this.message = '日期格式 YYYY-MM-DD,YYYY-MM-DD；至少填写一端'; return true; }
          const validDate = value => {
            if (!value) return true;
            const [year, month, day] = value.split('-').map(Number);
            const date = new Date(Date.UTC(year, month - 1, day));
            return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
          };
          if (!validDate(match[1]) || !validDate(match[2]) || (match[1] && match[2] && match[1] > match[2])) { this.message = '日期无效或开始日期晚于结束日期'; return true; }
          this.legacyWrongBeginDate = match[1] || '';
          this.legacyWrongEndDate = match[2] || '';
          this.legacyWrongDateInput = null;
          return this.loadBrowsePage();
        } else if (str && /^[0-9,-]$/.test(str) && this.legacyWrongDateInput.length < 21) this.legacyWrongDateInput += str;
        return true;
      }
      if (key.name === 'escape' || str === 'b') { this.browsePage = 'study'; return this.loadStudyPage(); }
      if (str === 's') {
        const options = this.features.studyWrongSubjects || [];
        if (!options.length) { this.message = '没有可用学科'; return true; }
        const index = options.findIndex(item => item.id === this.legacyWrongSubjectId);
        this.legacyWrongSubjectId = options[(index + 1) % options.length].id;
        this.legacyWrongClassId = 0; this.legacyWrongPage = 1;
        return this.loadBrowsePage();
      }
      if (str === 'c') {
        const options = this.features.studyWrongClasses.filter(item => Number(item.subject_id) === this.legacyWrongSubjectId);
        if (!options.length) { this.message = '当前学科没有班级'; return true; }
        const index = options.findIndex(item => Number(item.class_id) === this.legacyWrongClassId);
        this.legacyWrongClassId = Number(options[(index + 1) % options.length].class_id);
        this.legacyWrongPage = 1;
        return this.loadBrowsePage();
      }
      if (str === 'o') { this.legacyWrongObjectTypeIndex = (this.legacyWrongObjectTypeIndex + 1) % 4; this.legacyWrongPage = 1; return this.loadBrowsePage(); }
      if (str === 'O') { this.legacyWrongOrderIndex = (this.legacyWrongOrderIndex + 1) % 2; this.legacyWrongPage = 1; return this.loadBrowsePage(); }
      if (str === 'T') { this.legacyWrongTimeOrderIndex = (this.legacyWrongTimeOrderIndex + 1) % 2; this.legacyWrongPage = 1; return this.loadBrowsePage(); }
      if (str === 'd') { this.legacyWrongDateInput = this.legacyWrongBeginDate || this.legacyWrongEndDate ? `${this.legacyWrongBeginDate},${this.legacyWrongEndDate}` : ''; this.message = '输入 YYYY-MM-DD,YYYY-MM-DD · Enter 应用 · Esc 取消'; return true; }
      if (str === 'r' || str === 'q') {
        if (!this.legacyWrongClassId) { this.message = '请按 c 选择班级后查询'; return true; }
        this.legacyWrongPage = 1;
        return this.operation(async () => {
          await this.features.loadLegacyStudyWrong({
            subjectId: this.legacyWrongSubjectId, classId: this.legacyWrongClassId,
            objectType: [0, 401, 100, 200][this.legacyWrongObjectTypeIndex],
            orderBy: ['asc', 'desc'][this.legacyWrongOrderIndex],
            orderByTime: ['asc', 'desc'][this.legacyWrongTimeOrderIndex],
            beginDate: this.legacyWrongBeginDate, endDate: this.legacyWrongEndDate, curPage: this.legacyWrongPage,
          });
          this.browseIndex = 0;
          const meta = this.features.studyWrongPages;
          this.message = `错题分析 ${meta.count} 条 · 第 ${meta.curPage}/${meta.numPages} 页 · wrong_percent 按网页字段展示`;
        });
      }
      if (key.name === 'left' || str === '[') {
        const meta = this.features.studyWrongPages;
        if (!meta || this.legacyWrongPage <= 1) { this.message = '已是第一页或尚未查询'; return true; }
        this.legacyWrongPage -= 1;
        return this.operation(async () => {
          await this.features.loadLegacyStudyWrong({
            subjectId: this.legacyWrongSubjectId, classId: this.legacyWrongClassId,
            objectType: [0, 401, 100, 200][this.legacyWrongObjectTypeIndex],
            orderBy: ['asc', 'desc'][this.legacyWrongOrderIndex], orderByTime: ['asc', 'desc'][this.legacyWrongTimeOrderIndex],
            beginDate: this.legacyWrongBeginDate, endDate: this.legacyWrongEndDate, curPage: this.legacyWrongPage,
          });
        });
      }
      if (key.name === 'right' || str === ']') {
        const pages = this.features.studyWrongPages?.numPages || 0;
        if (this.legacyWrongPage >= pages) { this.message = '已是最后一页'; return true; }
        this.legacyWrongPage += 1;
        return this.operation(async () => {
          await this.features.loadLegacyStudyWrong({
            subjectId: this.legacyWrongSubjectId, classId: this.legacyWrongClassId,
            objectType: [0, 401, 100, 200][this.legacyWrongObjectTypeIndex],
            orderBy: ['asc', 'desc'][this.legacyWrongOrderIndex], orderByTime: ['asc', 'desc'][this.legacyWrongTimeOrderIndex],
            beginDate: this.legacyWrongBeginDate, endDate: this.legacyWrongEndDate, curPage: this.legacyWrongPage,
          });
        });
      }
      if (key.name === 'up' || str === 'k') this.browseIndex = Math.max(0, this.browseIndex - 1);
      else if (key.name === 'down' || str === 'j') this.browseIndex = Math.min(Math.max(0, this.browseRows.length - 1), this.browseIndex + 1);
      return true;
    }
    if (this.browsePage === 'legacy-wrong-scan') {
      if (this.legacyWrongScanDateInput !== null) {
        if (key.name === 'escape') { this.legacyWrongScanDateInput = null; this.message = '已取消日期输入'; return true; }
        if (key.name === 'backspace') this.legacyWrongScanDateInput = this.legacyWrongScanDateInput.slice(0, -1);
        else if (key.name === 'return' || key.name === 'enter') {
          const match = /^(\d{4}-\d{2}-\d{2}),(\d{4}-\d{2}-\d{2})$/.exec(this.legacyWrongScanDateInput);
          if (!match) { this.message = '日期格式 YYYY-MM-DD,YYYY-MM-DD'; return true; }
          const validDate = value => { const [year, month, day] = value.split('-').map(Number); const date = new Date(Date.UTC(year, month - 1, day)); return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day; };
          if (!validDate(match[1]) || !validDate(match[2]) || match[1] > match[2]) { this.message = '日期无效或开始日期晚于结束日期'; return true; }
          this.legacyWrongScanBeginDate = match[1]; this.legacyWrongScanEndDate = match[2]; this.legacyWrongScanDateInput = null;
          this.legacyWrongScanPage = 1; return true;
        } else if (str && /^[0-9,-]$/.test(str) && this.legacyWrongScanDateInput.length < 21) this.legacyWrongScanDateInput += str;
        return true;
      }
      if (this.legacyWrongScanDetailOpen) {
        if (key.name === 'escape' || str === 'b') { this.legacyWrongScanDetailOpen = false; this.message = '返回错题重扫列表'; return true; }
        if (key.name === 'left' || str === '[' || key.name === 'right' || str === ']') {
          const meta = this.features.studyWrongScanDetails;
          const delta = key.name === 'left' || str === '[' ? -1 : 1;
          const next = Math.max(1, Math.min(meta?.numPages || 1, this.legacyWrongScanDetailPage + delta));
          if (!meta || next === this.legacyWrongScanDetailPage) { this.message = delta < 0 ? '已是第一页' : '已是最后一页'; return true; }
          this.legacyWrongScanDetailPage = next;
          return this.operation(async () => {
            await this.features.loadLegacyWrongScanDetail({ qIds: this.legacyWrongScanRecord.q_ids, type: this.legacyWrongScanType, id: this.legacyWrongScanRecord.id, curPage: next, perPage: 20 });
          });
        }
        return true;
      }
      if (key.name === 'escape' || str === 'b') { this.browsePage = 'study'; return this.loadStudyPage(); }
      if (str === 's') {
        const subjects = this.features.studyWrongScanSubjects || [];
        if (!subjects.length) { this.message = '没有可用学科'; return true; }
        const index = subjects.findIndex(item => item.id === this.legacyWrongScanSubjectId);
        this.legacyWrongScanSubjectId = subjects[(index + 1) % subjects.length].id;
        this.legacyWrongScanGradeId = 0; this.legacyWrongScanStudent = null; this.legacyWrongScanPage = 1;
        return this.loadBrowsePage();
      }
      if (str === 'g') {
        const subjectClasses = this.features.studyWrongScanClasses.filter(item => Number(item.subject_id) === this.legacyWrongScanSubjectId);
        const grades = [...new Map(subjectClasses.map(item => [Number(item.grade_id), { id: Number(item.grade_id), name: item.grade_name }])).values()];
        if (!grades.length) { this.message = '当前学科没有年级'; return true; }
        const index = grades.findIndex(item => item.id === this.legacyWrongScanGradeId);
        this.legacyWrongScanGradeId = grades[(index + 1) % grades.length].id;
        this.legacyWrongScanStudent = null; this.legacyWrongScanPage = 1;
        return this.loadBrowsePage();
      }
      if (str === 'c') {
        const classRows = this.features.studyWrongScanClasses.filter(item => Number(item.subject_id) === this.legacyWrongScanSubjectId && Number(item.grade_id) === this.legacyWrongScanGradeId);
        if (!classRows.length) { this.message = '当前年级没有班级'; return true; }
        return this.operation(async () => {
          await this.features.loadLegacyWrongScanStudents({ classIds: classRows.map(item => item.class_id), gradeId: this.legacyWrongScanGradeId });
          this.legacyWrongScanStudentRows = this.features.studyWrongScanStudents.flatMap(group => (group.stu_list || []).map(student => ({ ...student, class_id: Number(student.class_id || group.id), class_name: group.name })));
          if (!this.legacyWrongScanStudentRows.length) { this.message = '当前班级没有学生'; return; }
          this.legacyWrongScanStudentIndex = 0;
          this.message = '已读取网页学生名册 · ↑↓ 选择学生 · Enter 确认 · Esc 返回';
        });
      }
      if (this.legacyWrongScanStudentRows.length) {
        if (key.name === 'escape') { this.legacyWrongScanStudentRows = []; return true; }
        if (key.name === 'up' || str === 'k') this.legacyWrongScanStudentIndex = Math.max(0, this.legacyWrongScanStudentIndex - 1);
        else if (key.name === 'down' || str === 'j') this.legacyWrongScanStudentIndex = Math.min(this.legacyWrongScanStudentRows.length - 1, this.legacyWrongScanStudentIndex + 1);
        else if (key.name === 'return' || key.name === 'enter') { this.legacyWrongScanStudent = this.legacyWrongScanStudentRows[this.legacyWrongScanStudentIndex]; this.legacyWrongScanStudentRows = []; this.legacyWrongScanPage = 1; this.message = `已选择学生 ${this.legacyWrongScanStudent.name || this.legacyWrongScanStudent.stu_name}`; }
        return true;
      }
      if (str === 't') { this.legacyWrongScanType = this.legacyWrongScanType % 3 + 1; this.legacyWrongScanPage = 1; return true; }
      if (str === 'd') { this.legacyWrongScanDateInput = this.legacyWrongScanBeginDate ? `${this.legacyWrongScanBeginDate},${this.legacyWrongScanEndDate}` : ''; this.message = '输入 YYYY-MM-DD,YYYY-MM-DD · Enter 应用 · Esc 取消'; return true; }
      if (str === 'q' || str === 'r') {
        if (!this.legacyWrongScanStudent) { this.message = '请按 c 加载并选择学生'; return true; }
        this.legacyWrongScanPage = 1;
        return this.operation(async () => {
          await this.features.loadLegacyWrongScan({ type: this.legacyWrongScanType, subjectId: this.legacyWrongScanSubjectId, studentId: this.legacyWrongScanStudent.id ?? this.legacyWrongScanStudent.stu_id, beginDate: this.legacyWrongScanBeginDate, endDate: this.legacyWrongScanEndDate, curPage: 1, perPage: 20 });
          this.browseIndex = 0;
          this.message = `错题重扫 ${this.features.studyWrongScanPages.count} 条 · 第 ${this.features.studyWrongScanPages.curPage}/${this.features.studyWrongScanPages.numPages} 页`;
        });
      }
      if (key.name === 'left' || str === '[' || key.name === 'right' || str === ']') {
        const meta = this.features.studyWrongScanPages;
        const delta = key.name === 'left' || str === '[' ? -1 : 1;
        const next = Math.max(1, Math.min(meta?.numPages || 1, this.legacyWrongScanPage + delta));
        if (!meta || next === this.legacyWrongScanPage) { this.message = delta < 0 ? '已是第一页或尚未查询' : '已是最后一页或尚未查询'; return true; }
        this.legacyWrongScanPage = next;
        return this.operation(async () => { await this.features.loadLegacyWrongScan({ type: this.legacyWrongScanType, subjectId: this.legacyWrongScanSubjectId, studentId: this.legacyWrongScanStudent.id ?? this.legacyWrongScanStudent.stu_id, beginDate: this.legacyWrongScanBeginDate, endDate: this.legacyWrongScanEndDate, curPage: next, perPage: 20 }); });
      }
      if (key.name === 'return' || key.name === 'enter') {
        const row = this.browseRows[this.browseIndex];
        if (!row) { this.message = '请先选择重扫记录'; return true; }
        const qIds = Array.isArray(row.q_ids) ? row.q_ids : [];
        if (!qIds.length || !Number(row.id)) { this.message = '重扫记录缺少网页要求的 q_ids/id，无法打开详情'; return true; }
        return this.operation(async () => {
          this.legacyWrongScanRecord = row; this.legacyWrongScanDetailPage = 1;
          await this.features.loadLegacyWrongScanDetail({ qIds, type: this.legacyWrongScanType, id: row.id, curPage: 1, perPage: 20 });
          this.legacyWrongScanDetailOpen = true;
          this.message = `重扫详情 ${this.features.studyWrongScanDetails.count} 条 · 第 ${this.features.studyWrongScanDetails.curPage}/${this.features.studyWrongScanDetails.numPages} 页 · 只读`;
        });
      }
      if (key.name === 'up' || str === 'k') this.browseIndex = Math.max(0, this.browseIndex - 1);
      else if (key.name === 'down' || str === 'j') this.browseIndex = Math.min(Math.max(0, this.browseRows.length - 1), this.browseIndex + 1);
      return true;
    }
    if (this.browsePage === 'ai-assistants') {
      const rows = this.browseRows;
      if (this.teachingToolView) return this.handleTeachingTool(str, key);
      if (this.aiBookGraphView) {
        const view = this.aiBookGraphView;
        if (key.name === 'escape' || str === 'b') { this.aiBookGraphView = null; this.message = '返回 AI 助手目录'; return true; }
        if (key.name === 'up' || str === 'k') view.index = Math.max(0, view.index - 1);
        else if (key.name === 'down' || str === 'j') view.index = Math.min(Math.max(0, view.nodes.length - 1), view.index + 1);
        else if (str === 'r') return this.operation(async () => { view.nodes = await this.features.loadAiBookKnowledgeGraph(view.book); view.index = Math.min(view.index, Math.max(0, view.nodes.length - 1)); this.message = `教材知识图谱 ${view.nodes.length} 个节点 · 只读`; });
        return true;
      }
      if (this.assistantHistoryView) return this.handleAssistantHistory(str, key);
      if (this.analysisReportView) {
        const view = this.analysisReportView;
        if (view.kind === 'edit') {
          if (key.name === 'escape') { this.analysisReportView = null; this.message = '已取消分析报告'; return true; }
          if (key.name === 'left' || key.name === 'right') {
            this.setAnalysisReportType(view, Math.max(1, Math.min(6, view.type + (key.name === 'left' ? -1 : 1)))); this.message = `报告类型 ${view.type} · 已清除不适用字段`; return true;
          }
          if (key.name === 'tab') { view.fieldIndex = (view.fieldIndex + 1) % view.fields.length; return true; }
          const field = view.fields[view.fieldIndex];
          if (field === 'dateRange') {
            if (key.name === 'backspace') view.form.dateRange[view.datePart] = view.form.dateRange[view.datePart].slice(0, -1);
            else if (key.name === 'return' || key.name === 'enter') view.datePart = (view.datePart + 1) % 2;
            else if (str && /^[0-9-]$/.test(str) && view.form.dateRange[view.datePart].length < 10) view.form.dateRange[view.datePart] += str;
            return true;
          }
          if (field === 'className') {
            if (!view.options.classes.length) { this.message = '当前没有可用班级选项'; return true; }
            if (key.name === 'up' || str === 'k') view.selection = Math.max(0, view.selection - 1);
            else if (key.name === 'down' || str === 'j') view.selection = Math.min(Math.max(0, view.options.classes.length - 1), view.selection + 1);
            else if (key.name === 'return' || key.name === 'enter') {
              const cls = view.options.classes[view.selection];
              view.form.className = cls?.name || '';
              view.form.student = ''; view.students = [];
              if ([1, 2].includes(view.type) && cls) return this.operation(async () => { view.students = await this.features.loadAnalysisReportStudents(cls.id); view.fieldIndex++; view.selection = 0; this.message = `已载入学生 ${view.students.length} 人`; });
              view.selection = 0; view.fieldIndex = Math.min(view.fields.length - 1, view.fieldIndex + 1);
            }
            return true;
          }
          if (field === 'student' || field === 'subject' || field === 'grade') {
            const list = field === 'student' ? view.students : field === 'subject' ? view.options.subjects : view.options.grades;
            if (!list.length) { this.message = `当前没有可用${field === 'student' ? '学生' : field === 'subject' ? '学科' : '年级'}选项`; return true; }
            if (key.name === 'up' || str === 'k') view.selection = Math.max(0, view.selection - 1);
            else if (key.name === 'down' || str === 'j') view.selection = Math.min(Math.max(0, list.length - 1), view.selection + 1);
            else if (key.name === 'return' || key.name === 'enter') { view.form[field] = list[view.selection] || ''; view.selection = 0; view.fieldIndex = Math.min(view.fields.length - 1, view.fieldIndex + 1); }
            return true;
          }
          if (field === 'moduleNames') {
            if (key.name === 'space' || str === ' ') { const name = ['讲义', '作业', '考试'][view.selection]; view.form.moduleNames = view.form.moduleNames.includes(name) ? view.form.moduleNames.filter(item => item !== name) : [...view.form.moduleNames, name]; }
            else if (key.name === 'up' || str === 'k') view.selection = Math.max(0, view.selection - 1);
            else if (key.name === 'down' || str === 'j') view.selection = Math.min(2, view.selection + 1);
            return true;
          }
          if (field === 'rankCount' || field === 'classCount') {
            if (key.name === 'backspace') view.form[field] = String(view.form[field]).slice(0, -1);
            else if (str && /^\d$/.test(str) && String(view.form[field]).length < 3) view.form[field] = `${view.form[field]}${str}`;
            if (key.name === 'return' || key.name === 'enter') view.fieldIndex = Math.min(view.fields.length - 1, view.fieldIndex + 1);
            return true;
          }
          if (key.name === 'backspace') view.form.requirement = [...view.form.requirement].slice(0, -1).join('');
          else if (str && [...str].length === 1 && view.form.requirement.length < 200) view.form.requirement += str;
          if (key.name === 'return' || key.name === 'enter') {
            try { view.prompt = buildAnalysisReportPrompt(view.type, view.form); view.kind = 'assistant'; view.assistantIndex = 0; this.message = '确认提示词后选择助手；按 Enter 进入对话'; }
            catch (error) { this.message = error.message; }
          }
          return true;
        }
        if (key.name === 'escape' || str === 'b') { this.analysisReportView = null; this.message = '已取消分析报告'; return true; }
        if (key.name === 'up' || str === 'k') view.assistantIndex = Math.max(0, view.assistantIndex - 1);
        else if (key.name === 'down' || str === 'j') view.assistantIndex = Math.min(Math.max(0, rows.length - 1), view.assistantIndex + 1);
        else if (key.name === 'return' || key.name === 'enter') {
          const assistant = rows[view.assistantIndex];
          if (!assistant?.assistant_id || BOOK_ASSISTANT_IDS.has(Number(assistant.assistant_id)) || UNSUPPORTED_ASSISTANT_IDS.has(Number(assistant.assistant_id))) { this.message = '该助手不支持已验证的通用对话协议'; return true; }
          this.assistantHistoryView = { assistant, messages: [], compose: true, chatId: 0, scroll: 0, running: false, completed: false, saved: false, initialPrompt: view.prompt, resources: [], resourceIndex: 0 };
          this.analysisReportView = null; this.message = `分析报告对话已就绪 · ${assistant.assistant_name} · s 开始生成`;
        }
        return true;
      }
      if (this.teachingPlanView) {
        const editor = this.teachingPlanView.editor;
        if (editor) {
          const field = editor.fields[editor.fieldIndex];
          if (key.name === 'escape') { this.teachingPlanView.editor = null; this.message = '已取消编辑模板'; return true; }
          if (key.name === 'tab') { editor.fieldIndex = (editor.fieldIndex + 1) % editor.fields.length; return true; }
          if (key.name === 'backspace') editor.info[field] = [...editor.info[field]].slice(0, -1).join('');
          else if (key.name === 'return' || key.name === 'enter') {
            if (!editor.info.book_name.trim() || !editor.info.catalog_name.trim() || !editor.info.target.trim()) { this.message = '教材、课文、教学目标为网页必填项'; return true; }
            if (this.features.teachingPlanWriteUncertain) { this.message = '上次模板写入结果未知，请先到网页核对'; return true; }
            const summary = `${editor.info.book_name} · ${editor.info.catalog_name} · ${editor.info.target}`;
            this.confirmAction = { type: 'teaching-plan-template-save', info: { ...editor.info } };
            this.message = `确认保存教案模板？${summary} · 按 y 保存 / n 取消`;
            return true;
          } else if (str && [...str].length === 1 && [...editor.info[field]].length < (field === 'other_require' ? 100 : 300)) editor.info[field] += str;
          return true;
        }
        if (key.name === 'escape' || str === 'b') { this.teachingPlanView = null; this.message = '返回 AI 助手目录'; return true; }
        if (str === 'r') {
          return this.operation(async () => {
            if (this.teachingPlanView.kind === 'templates') await this.features.loadTeachingPlanTemplates();
            else await this.features.loadTeachingPlanRecommendations(this.teachingPlanView.subjectId);
            this.message = '教案只读数据已刷新';
          });
        }
        if (str === 'd' && this.teachingPlanView.kind === 'templates') {
          const template = this.features.teachingPlanTemplates[this.teachingPlanView.index];
          const tempId = Number(template?.temp_id);
          if (!tempId) { this.message = '所选模板缺少网页使用的 temp_id，无法删除'; return true; }
          if (this.features.teachingPlanWriteUncertain) { this.message = '上次教案模板写入结果未知，请先到网页核对'; return true; }
          const name = String(template.name || template.temp_name || template.title || `模板 ${tempId}`);
          this.confirmAction = { type: 'teaching-plan-template-delete', tempId, name };
          this.message = `确认删除教案模板「${name}」(ID ${tempId})？按 y 删除 / n 取消`;
          return true;
        }
        if (str === 'n' && this.teachingPlanView.kind === 'templates') {
          if (this.features.teachingPlanWriteUncertain) { this.message = '上次模板写入结果未知，请先到网页核对'; return true; }
          const template = this.features.teachingPlanTemplates[this.teachingPlanView.index];
          if (!template?.temp_info || typeof template.temp_info !== 'object' || Array.isArray(template.temp_info)) { this.message = '所选模板缺少网页原始 temp_info，不能安全复制保存'; return true; }
          this.teachingPlanView.editor = { fieldIndex: 0, fields: ['book_name', 'catalog_name', 'target', 'course_name', 'course_step', 'other_require'], info: { ...template.temp_info, res_list: Array.isArray(template.temp_info.res_list) ? template.temp_info.res_list : [] } };
          this.message = '复制所选模板 · Tab 切字段 · Enter 确认另存 · Esc 取消';
          return true;
        }
        if (str === 'N' && this.teachingPlanView.kind === 'templates') {
          if (this.features.teachingPlanWriteUncertain) { this.message = '上次模板写入结果未知，请先到网页核对'; return true; }
          this.teachingPlanView.editor = { fieldIndex: 0, fields: ['book_name', 'catalog_name', 'target', 'course_name', 'course_step', 'other_require'], info: { book_name: '', catalog_name: '', target: '', course_name: '', course_step: '', other_require: '', res_list: [] } };
          this.message = '新建空白模板 · 填写网页字段 · Tab 切换 · Enter 确认保存 · Esc 取消';
          return true;
        }
        if (str === 'g' && this.teachingPlanView.kind === 'templates') {
          const template = this.features.teachingPlanTemplates[this.teachingPlanView.index];
          const info = template?.temp_info;
          if (!info || typeof info !== 'object' || Array.isArray(info)) { this.message = '模板缺少网页原始 temp_info，无法生成教案'; return true; }
          if (![info.book_name, info.catalog_name, info.target].every(value => typeof value === 'string' && value.trim())) { this.message = '生成教案需要教材、课文和教学目标'; return true; }
          let prompt = `请给我出一份【${info.book_name}】【${info.catalog_name}】的课程设计，教学目标为：【${info.target}】。`;
          if (info.course_name && info.course_step) prompt += `请按照【${info.course_name}】“【${info.course_step}】”的流程设计知识分层和学习活动。`;
          else if (info.course_name) prompt += `请按照【${info.course_name}】的流程设计知识分层和学习活动。`;
          else if (info.course_step) prompt += `请按照“【${info.course_step}】”的流程设计知识分层和学习活动。`;
          if (info.other_require) prompt += `其他要求：【${info.other_require}】。`;
          const resources = Array.isArray(info.res_list) ? info.res_list.map((item, index) => {
            if (index !== 0 || !item || typeof item !== 'object' || Array.isArray(item) || typeof item.extract_text !== 'string' || !item.extract_text) return item;
            return { ...item, extract_text: `教案模板为：${item.extract_text}` };
          }) : [];
          this.teachingPlanView = { kind: 'generate', prompt, resources, assistantIndex: 0 };
          this.message = '选择可用 AI 助手 · Enter 开始生成 · Esc 返回模板';
          return true;
        }
        if (this.teachingPlanView.kind === 'generate') {
          if (key.name === 'escape' || str === 'b') { await this.features.loadTeachingPlanTemplates(); this.teachingPlanView = { kind: 'templates', index: 0 }; this.message = '返回教案模板列表'; return true; }
          if (key.name === 'up' || str === 'k') this.teachingPlanView.assistantIndex = Math.max(0, this.teachingPlanView.assistantIndex - 1);
          else if (key.name === 'down' || str === 'j') this.teachingPlanView.assistantIndex = Math.min(Math.max(0, rows.length - 1), this.teachingPlanView.assistantIndex + 1);
          else if (key.name === 'return' || key.name === 'enter') {
            const assistant = rows[this.teachingPlanView.assistantIndex];
            if (!assistant?.assistant_id || BOOK_ASSISTANT_IDS.has(Number(assistant.assistant_id)) || UNSUPPORTED_ASSISTANT_IDS.has(Number(assistant.assistant_id))) { this.message = '该助手缺少已证实的通用生成/教材上下文流程'; return true; }
            this.assistantHistoryView = { assistant, messages: [], compose: true, chatId: 0, scroll: 0, running: false, completed: false, saved: false, initialPrompt: this.teachingPlanView.prompt, initialResources: this.teachingPlanView.resources, resources: [], resourceIndex: 0 };
            this.teachingPlanView = null;
            this.message = `教案生成已就绪 · ${assistant.assistant_name} · s 开始流式生成`;
          }
          return true;
        }
        if (key.name === 'up') { this.teachingPlanView.index = Math.max(0, this.teachingPlanView.index - 1); return true; }
        if (key.name === 'down' || str === 'j') {
          const rows = this.teachingPlanView.kind === 'templates' ? this.features.teachingPlanTemplates : this.features.teachingPlanRecommendations;
          this.teachingPlanView.index = Math.min(Math.max(0, rows.length - 1), this.teachingPlanView.index + 1);
          return true;
        }
        if (str === 'k') {
          const state = this.teachingPlanView;
          const detail = this.features.currentCatalog || {};
          const subjectId = Number(detail.subject_id);
          if (!subjectId) { this.message = '当前教材上下文缺少 subject_id，未请求推荐课程'; return true; }
          return this.operation(async () => {
            await this.features.loadTeachingPlanRecommendations(subjectId);
            this.teachingPlanView = { kind: 'recommendations', subjectId, index: 0 };
            this.message = `推荐课程 ${this.features.teachingPlanRecommendations.length} 项 · 只读`;
          });
        }
        return true;
      }
      if (key.name === 'escape' || str === 'b') { this.browsePage = 'handouts'; this.message = '返回讲义'; return true; }
      if (key.name === 'up' || str === 'k') { this.browseIndex = Math.max(0, this.browseIndex - 1); return true; }
      if (key.name === 'down' || str === 'j') { this.browseIndex = Math.min(Math.max(0, rows.length - 1), this.browseIndex + 1); return true; }
      if (str === 'r') return this.loadBrowsePage();
      if (str === 'P') {
        return this.operation(async () => {
          await this.features.loadTeachingPlanTemplates();
          this.teachingPlanView = { kind: 'templates', index: 0 };
          this.message = `教案模板 ${this.features.teachingPlanTemplates.length} 项 · 只读`;
        });
      }
      if (str === 'a') {
        return this.operation(async () => {
          const options = await this.features.loadAnalysisReportOptions();
          const now = new Date(); const end = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
          const startDate = new Date(now.getTime() - 60 * 86400000); const start = `${startDate.getFullYear()}-${String(startDate.getMonth() + 1).padStart(2, '0')}-${String(startDate.getDate()).padStart(2, '0')}`;
          this.analysisReportView = { kind: 'edit', type: 1, options, students: [], datePart: 0, selection: 0, fieldIndex: 0, fields: ['dateRange', 'moduleNames', 'className', 'student', 'subject', 'requirement'], form: { dateRange: [start, end], moduleNames: ['讲义', '作业', '考试'], className: '', student: '', subject: '', grade: '', rankCount: 5, classCount: 5, requirement: '' } };
          this.message = '分析报告类型 1-6 固定键选择；字段 Tab 切换';
        });
      }
      if (str === 'T') {
        this.teachingToolView = { step: 'mode', index: 0, modes: [45, 46, 47], names: { 45: '单词 PK', 46: '趣味对对碰', 47: '单词消消乐' } };
        this.message = '选择专用 AI 教学工具生成器';
        return true;
      }
      if (str === 'h') {
        const assistant = rows[this.browseIndex];
        if (!assistant?.assistant_id) { this.message = '请先选择有效助手'; return true; }
        return this.operation(async () => {
          await this.features.loadAssistantHistory({ assistantId: assistant.assistant_id });
          this.assistantHistoryView = { assistant, index: 0, messages: null, scroll: 0 };
          this.message = `「${assistant.assistant_name}」会话 ${this.features.assistantHistory.length} 条 · 只读`;
        });
      }
      if (str === 'G') {
        const book = this.features.currentCatalog;
        if (!book) { this.message = '当前教材上下文不可用'; return true; }
        return this.operation(async () => {
          const nodes = await this.features.loadAiBookKnowledgeGraph(book);
          this.aiBookGraphView = { book, nodes, index: 0 };
          this.message = `教材知识图谱 ${nodes.length} 个节点 · 只读`;
        });
      }
      if (str === 'n') {
        const assistant = rows[this.browseIndex];
        if (!assistant?.assistant_id) { this.message = '请先选择有效助手'; return true; }
        if (UNSUPPORTED_ASSISTANT_IDS.has(Number(assistant.assistant_id))) { this.message = '该助手没有可验证的通用对话协议，请从对应功能页进入'; return true; }
        if (BOOK_ASSISTANT_IDS.has(Number(assistant.assistant_id))) return this.beginBookAssistantContext(assistant);
        this.assistantHistoryView = { assistant, messages: [], compose: true, chatId: 0, scroll: 0, running: false, completed: false, saved: false, resources: [], resourceIndex: 0 };
        this.message = `新建「${assistant.assistant_name}」对话 · s 输入问题`;
        return true;
      }
      if (key.name === 'return' || key.name === 'enter') {
        const assistant = rows[this.browseIndex];
        if (!assistant) { this.message = '请先选择助手'; return true; }
        if (UNSUPPORTED_ASSISTANT_IDS.has(Number(assistant.assistant_id))) { this.message = '该助手没有可验证的通用对话协议，请从对应功能页进入'; return true; }
        if (!assistant.link) {
          if (BOOK_ASSISTANT_IDS.has(Number(assistant.assistant_id))) return this.beginBookAssistantContext(assistant);
          this.assistantHistoryView = { assistant, messages: [], compose: true, chatId: 0, scroll: 0, running: false, completed: false, saved: false, resources: [], resourceIndex: 0 };
          this.message = `新建「${assistant.assistant_name}」对话 · s 输入问题`;
          return true;
        }
        try {
          const link = new URL(assistant.link);
          if (!['http:', 'https:'].includes(link.protocol)) throw new Error('仅允许 HTTP(S)');
          this.openExternal(link.toString());
          this.message = `已请求浏览器打开「${assistant.assistant_name}」`;
        } catch (error) { this.message = `助手链接无效：${error.message}`; }
        return true;
      }
      if (str === 'c') {
        const assistant = rows[this.browseIndex];
        if (!assistant) { this.message = '请先选择助手'; return true; }
        if (this.features.assistantWriteUncertain) { this.message = '上次助手收藏结果未知，请先到网页核对'; return true; }
        const collect = Number(assistant.collect) !== 1;
        this.confirmAction = { type: 'assistant-collect', assistant };
        this.message = `确认${collect ? '收藏' : '取消收藏'}「${assistant.assistant_name}」？按 y 执行 / n 取消`;
        return true;
      }
      return true;
    }
    // 学情分析有自己的筛选、章节、学生与多层下钻覆盖层，整页交给 handleStudy。
    if (this.browsePage === 'study') return this.handleStudy(str, key);
    // 智能推送两个页签各有勾选、教材、结果、作答与批改覆盖层。
    if (this.browsePage === 'smart-push') return this.handleSmartPush(str, key);
    if (this.browsePage === 'resources' && this.resourceKeywordInput !== null) {
      if (key.name === 'escape') { this.resourceKeywordInput = null; this.message = '已取消关键词输入'; }
      else if (key.name === 'backspace') this.resourceKeywordInput = this.resourceKeywordInput.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') { this.resourceKeyword = this.resourceKeywordInput.trim().slice(0, 100); this.resourceKeywordInput = null; this.resourcePage = 1; return this.loadBrowsePage(); }
      else if (str && str.length === 1 && this.resourceKeywordInput.length < 100) this.resourceKeywordInput += str;
      return true;
    }
    if (this.browsePage === 'resources' && this.resourceExternalYearInput !== null) {
      if (key.name === 'escape') { this.resourceExternalYearInput = null; this.message = '已取消年份输入'; }
      else if (key.name === 'backspace') this.resourceExternalYearInput = this.resourceExternalYearInput.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') {
        const value = this.resourceExternalYearInput;
        this.resourceExternalYearInput = null;
        if (!/^\d{0,4}$/.test(value)) { this.message = '年份仅接受 4 位以内数字'; return true; }
        this.resourceExternalYear = Number(value) || 0;
        this.resourcePage = 1; this.browseIndex = 0;
        return this.loadBrowsePage();
      }
      else if (str && /^\d$/.test(str) && this.resourceExternalYearInput.length < 4) this.resourceExternalYearInput += str;
      return true;
    }
    if (this.browsePage === 'resources' && this.resourceDetail) {
      if (key.name === 'escape' || str === 'b') { this.resourceDetail = null; this.message = '返回资源列表'; return true; }
      if (this.resourceDetail.materialDetail) {
        if (this.resourceDetail.playbackInfo) {
          if (str === 'b' || key.name === 'escape') { this.resourceDetail.playbackInfo = null; this.message = '返回素材详情'; return true; }
          if (str === 'c' || str === 'o') {
            const safeUrl = safeExternalUrl(this.resourceDetail.playbackInfo.file_url);
            if (!safeUrl) { this.message = '素材地址不安全或不是 HTTP(S)，拒绝复制/打开'; return true; }
            const url = new URL(safeUrl);
            url.search = '';
            url.hash = '';
            if (str === 'c') this.copyText(url.toString(), '已复制素材链接', '无法复制素材链接，请从当前详情核对');
            else this.openExternal(url.toString());
            return true;
          }
          return true;
        }
        if (str === 'v') {
          this.resourceDetail.materialDetailRaw = !this.resourceDetail.materialDetailRaw;
          this.resourceDetail.materialDetailScroll = 0;
          this.message = this.resourceDetail.materialDetailRaw ? '显示素材详情原始响应' : '显示素材详情字段摘要';
          return true;
        }
        if (str === 'p') {
          const material = this.resourceDetail.materialDetail.m || this.resourceDetail.materialDetail.material || {};
          const resourceId = Number(material.resource_id || this.resourceDetail.row.resource_id || material.id || this.resourceDetail.row.id);
          if (!resourceId) { this.message = '素材详情缺少资源 ID，无法读取播放信息'; return true; }
          return this.operation(async () => {
            const playbackInfo = await this.features.loadMaterialPlaybackInfo(resourceId);
            this.resourceDetail.playbackInfo = playbackInfo;
            this.message = `素材播放信息已读取 · ${playbackInfo.name || resourceId} · 不自动播放`;
          });
        }
        if (this.resourceDetail.materialDetailRaw && (key.name === 'up' || str === 'k' || key.name === 'down' || str === 'j')) {
          this.resourceDetail.materialDetailScroll = Math.max(0, (this.resourceDetail.materialDetailScroll || 0) + (key.name === 'up' || str === 'k' ? -1 : 1));
          return true;
        }
        if (str === 'r') {
          const material = this.resourceDetail.materialDetail.m || this.resourceDetail.materialDetail.material || {};
          const materialId = Number(material.id || this.resourceDetail.row.material_id || this.resourceDetail.row.resource_id || this.resourceDetail.row.id);
          if (!materialId) { this.message = '素材详情缺少有效 ID，无法刷新核对'; return true; }
          return this.operation(async () => {
            this.resourceDetail.materialDetail = await this.features.loadMaterialDetail(materialId);
            this.resourceDetail.transcodeRefreshRequired = false;
            this.message = '素材详情已刷新';
          });
        }
        if (str === 'd') {
          const detail = this.resourceDetail.materialDetail;
          const material = detail.m || detail.material || {};
          if (this.resourceDetail.transcodeRefreshRequired) { this.message = '上次删除已响应但详情未核对，请先按 r 刷新；勿重复删除'; return true; }
          if (this.features.resourceWriteUncertain) { this.message = '上次资源写入结果未知，请先到网页核对'; return true; }
          if (String(material.transcode_status) !== 'processing' || !Number(material.transcode_task_id)) { this.message = '仅网页标记 processing 且含任务 ID 的素材可删除转码任务'; return true; }
          const materialId = Number(material.id || this.resourceDetail.row.material_id || this.resourceDetail.row.resource_id || this.resourceDetail.row.id);
          if (!materialId) { this.message = '素材详情缺少可验证的 m_id，无法删除转码任务'; return true; }
          const name = material.name || this.resourceDetail.row.name || `素材 ${materialId}`;
          this.confirmAction = { type: 'material-transcode-delete', materialId, transcodeTaskId: material.transcode_task_id, name };
          this.message = `确认删除「${name}」的转码任务 ${material.transcode_task_id}？这不会删除素材文件。按 y 执行 / n 取消`;
          return true;
        }
        if (str === 'e') {
          const detail = this.resourceDetail.materialDetail;
          const material = detail.m || detail.material || {};
          const bc = detail.bc_info;
          const materialId = Number(material.id || this.resourceDetail.row.material_id || this.resourceDetail.row.resource_id || this.resourceDetail.row.id);
          const cId = Number(bc?.c_id), gradeId = Number(bc?.grade_id);
          const type = Number(material.material_type), size = Number(material.size), share = Number(material.share);
          if (!materialId || !Number.isSafeInteger(cId) || cId <= 0 || !Number.isSafeInteger(gradeId) || gradeId <= 0 || ![1, 2, 3, 4, 5, 6].includes(type) || !Number.isFinite(size) || ![0, 1].includes(share)) { this.message = '详情缺少章节、年级、分类、大小或分享原值，拒绝编辑'; return true; }
          if (this.features.resourceWriteUncertain) { this.message = '上次资源写入结果未知，请先到网页核对'; return true; }
          this.materialEditInput = { m_id: materialId, c_id: cId, old_cid: cId, grade_id: gradeId, name: String(material.name || '').trim(), material_type: type, size, share, originalName: String(material.name || '') };
          this.materialEditField = 'name';
          this.message = '编辑名称后回车确认；Tab 切换分类/分享，方向键修改，Esc 取消';
          return true;
        }
        return true;
      }
      if (this.resourceDetail.errorInfo) {
        if (this.resourceErrorFeedback?.input !== null && this.resourceErrorFeedback?.input !== undefined) {
          const state = this.resourceErrorFeedback;
          if (key.name === 'escape') { state.input = null; this.message = '已取消说明编辑，保留此前暂存内容'; }
          else if (key.name === 'backspace') state.input = state.input.slice(0, -1);
          else if (key.name === 'return' || key.name === 'enter') { state.content = state.input.slice(0, 500); state.input = null; this.message = '说明已暂存'; }
          else if (str && [...str].length === 1 && state.input.length < 500) state.input += str;
          return true;
        }
        if (this.resourceDetail.questionPreview) {
          const question = this.resourceDetail.questionPreview;
          const cleanText = value => String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
          if (key.name === 'escape' || str === 'b') { this.resourceDetail.questionPreview = null; this.resourceDetail.questionAudio = null; this.message = '返回报错补充信息'; return true; }
          if (str === 't') {
            if (this.resourceDetail.questionAudio && !this.resourceDetail.questionAudio.url) { this.message = `语音任务 ${this.resourceDetail.questionAudio.taskId} 尚未核对完成，请先按 r 查询，不要重复生成`; return true; }
            const text = [question.content || question.title || '', ...(question.ask_list || []).flatMap((ask, index) => [`第 ${index + 1} 小问：${ask.content || ask.question || ''}`, ...(ask.option_list || []).map(option => `${option.option || ''} ${option.content || ''}`)])].map(cleanText).filter(Boolean).join('\n');
            if (!text) { this.message = '题目预览没有可朗读文本'; return true; }
            this.confirmAction = { type: 'resource-tts-create', text };
            this.message = `确认生成题目语音（${[...text].length} 字）？按 y 确认 / n 取消`;
            return true;
          }
          if (this.resourceDetail.questionAudio && str === 'r') {
            return this.operation(async () => {
              const url = await this.features.loadResourceQuestionAudio(this.resourceDetail.questionAudio.taskId);
              this.resourceDetail.questionAudio.url = url;
              this.message = url ? '语音已生成 · 按 c 复制 HTTPS 地址' : '语音仍在生成中；可稍后按 r 再查';
            });
          }
          if (this.resourceDetail.questionAudio?.url && str === 'c') {
            const url = new URL(this.resourceDetail.questionAudio.url);
            if (url.protocol !== 'https:' || url.username || url.password) { this.message = '语音 URL 不安全，拒绝复制'; return true; }
            this.copyText(url.toString(), '正在复制语音地址…', '无法访问系统剪贴板，请从终端界面手动复制语音地址');
            return true;
          }
          return true;
        }
        if (str === 'p') {
          const questionId = Number(this.resourceDetail.row.question_id || this.resourceDetail.row.q_id);
          return this.operation(async () => {
            this.resourceDetail.questionPreview = await this.features.loadResourceQuestionPreview(questionId);
            this.message = '题目预览 · 只读 · Esc 返回报错信息';
          });
        }
        if (str === 'E') {
          const questionId = Number(this.resourceDetail.row.question_id || this.resourceDetail.row.q_id);
          if (!questionId) { this.message = '报错条目缺少有效题目 ID，无法打开编辑器'; return true; }
          if (this.features.questionEditUncertain) { this.message = '上次题目保存结果未知，请先到网页核对'; return true; }
          return this.operation(async () => {
            await this.loadQuestionEditor(questionId);
            this.message = `完整题目编辑器 · q_id ${questionId} · 按 s 保存前需确认`;
          });
        }
        if (str === 'e') {
          const questionId = Number(this.resourceDetail.row.question_id || this.resourceDetail.row.q_id);
          if (!questionId) { this.message = '报错条目缺少有效题目 ID，无法提交反馈'; return true; }
          if (this.features.resourceErrorWriteUncertain) { this.message = '上次报错反馈结果未知，请先到网页核对'; return true; }
          return this.operation(async () => {
            const types = await this.features.loadResourceErrorTypes();
            if (!types.length) { this.message = '服务端未提供可选报错类型'; return; }
            this.resourceErrorFeedback = { types, index: 0, content: '', input: null };
            this.message = '选择报错类型：↑↓/Tab 切换 · /填写说明 · s 提交';
          });
        }
        const feedback = this.resourceErrorFeedback;
        if (feedback) {
          if (key.name === 'up' || key.name === 'left' || key.name === 'tab' || str === 'j') feedback.index = (feedback.index + feedback.types.length - 1) % feedback.types.length;
          else if (key.name === 'down' || key.name === 'right' || str === 'k') feedback.index = (feedback.index + 1) % feedback.types.length;
          else if (str === '/') { feedback.input = String(feedback.content || ''); this.message = '输入报错说明（最多 500 字符）；Enter 暂存 / Esc 取消'; }
          else if (str === 's') {
            if (this.features.resourceErrorWriteUncertain) { this.message = '上次报错反馈结果未知，请先到网页核对'; return true; }
            const type = feedback.types[feedback.index];
            const questionId = Number(this.resourceDetail.row.question_id || this.resourceDetail.row.q_id);
            this.confirmAction = { type: 'resource-error-submit', feedback: { questionId, errorType: type.id, content: feedback.content }, name: type.name };
            this.message = `确认提交题目 ${questionId} 的「${type.name}」报错反馈？按 y 提交 / n 取消`;
          }
        }
        return true;
      }
      if (this.resourceDetail.externalQuestion) {
        const question = this.resourceDetail.externalQuestion;
        if (str === 'v') { this.resourceDetail.externalQuestionRaw = !this.resourceDetail.externalQuestionRaw; this.resourceDetail.externalQuestionScroll = 0; this.message = this.resourceDetail.externalQuestionRaw ? '外部题目原始字段（只读）' : '外部题目摘要'; return true; }
        if (this.resourceDetail.externalQuestionRaw && (key.name === 'up' || str === 'k' || key.name === 'down' || str === 'j')) {
          this.resourceDetail.externalQuestionScroll = Math.max(0, (this.resourceDetail.externalQuestionScroll || 0) + (key.name === 'up' || str === 'k' ? -1 : 1));
          return true;
        }
        if (this.resourceDetail.externalQuestionRaw) return true;
        const lines = [];
        const clean = value => String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        lines.push(`题干：${clean(question.content || question.title || '')}`);
        for (const [index, ask] of (question.ask_list || []).entries()) {
          lines.push(`${index + 1}. ${clean(ask.content || ask.question || '')}`);
          for (const option of ask.option_list || []) lines.push(`  ${option.option || ''} ${clean(option.content || '')}`);
        }
        this.resourceDetail.externalQuestionScroll = Math.max(0, this.resourceDetail.externalQuestionScroll || 0);
        if (key.name === 'up' || str === 'k') { this.resourceDetail.externalQuestionScroll = Math.max(0, this.resourceDetail.externalQuestionScroll - 1); return true; }
        if (key.name === 'down' || str === 'j') { this.resourceDetail.externalQuestionScroll += 1; return true; }
        if (str === 'c') {
          const text = lines.map(line => line.replace(/^题干：/, '')).filter(Boolean).join('\n');
          if (!text) this.message = '题目详情没有可复制的题干或选项';
          else this.copyText(text, '正在复制题目文本…', '无法访问系统剪贴板，请从终端界面手动复制题目文本');
        }
        return true;
      }
      if (this.resourceDetail.externalMaterial) {
        const detail = this.resourceDetail.externalMaterial;
        const subsets = Array.isArray(detail.subsets) ? detail.subsets : [];
        const maxIndex = Math.max(0, subsets.length - 1);
        const currentIndex = Math.max(0, Math.min(Number(this.resourceDetail.externalSubsetIndex) || 0, maxIndex));
        this.resourceDetail.externalSubsetIndex = currentIndex;
        if (key.name === 'up' || str === 'k') { this.resourceDetail.externalSubsetIndex = Math.max(0, currentIndex - 1); return true; }
        if (key.name === 'down' || str === 'j') { this.resourceDetail.externalSubsetIndex = Math.min(maxIndex, currentIndex + 1); return true; }
        const subset = subsets[currentIndex] || {};
        const previewFiles = (Array.isArray(subset.previewFiles) ? subset.previewFiles : []).filter(file => typeof file?.fileUrl === 'string' && file.fileUrl);
        const previewIndex = Math.max(0, Math.min(Number(this.resourceDetail.externalPreviewIndex) || 0, Math.max(0, previewFiles.length - 1)));
        this.resourceDetail.externalPreviewIndex = previewIndex;
        if (key.name === 'left' || str === '[') { this.resourceDetail.externalPreviewIndex = Math.max(0, previewIndex - 1); return true; }
        if (key.name === 'right' || str === ']') { this.resourceDetail.externalPreviewIndex = Math.min(Math.max(0, previewFiles.length - 1), previewIndex + 1); return true; }
        if (str === 'd') {
          const itemId = Number(this.resourceDetail.row.itemId);
          if (!Number.isSafeInteger(itemId) || itemId <= 0) { this.message = '外部素材缺少网页使用的有效 itemId，未请求下载地址'; return true; }
          return this.operation(async () => {
            const downloadUrl = await this.features.loadExternalMaterialDownload(itemId);
            this.openExternal(downloadUrl);
            this.message = '已请求系统浏览器打开外部素材下载链接';
          });
        }
        if (str === 'c' || str === 'o') {
          const rawUrl = previewFiles[previewIndex]?.fileUrl || (!previewFiles.length ? subset.fileUrl || '' : '');
          let parsed;
          try { parsed = new URL(rawUrl); } catch {}
          if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) { this.message = '详情中没有有效的安全 HTTPS 预览链接'; return true; }
          parsed.search = '';
          parsed.hash = '';
          if (str === 'c') this.copyText(parsed.toString(), '正在复制预览链接…', '无法访问系统剪贴板，请从终端界面手动复制预览链接');
          else { this.openExternal(parsed.toString()); this.message = '已请求系统浏览器打开预览链接；若未打开可按 c 复制'; }
        }
        return true;
      }
      if (str === 'c' || str === 'o') {
        const entry = this.resourceDetail.data?.find(item => item && (item.origin_file_url || item.file_url));
        const rawUrl = entry?.origin_file_url || entry?.file_url || '';
        let parsed;
        try { parsed = new URL(rawUrl); } catch {}
        if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) { this.message = '详情中没有有效的安全 HTTP(S) 文件链接'; return true; }
        if (str === 'c') this.copyText(parsed.toString());
        else { this.openExternal(parsed.toString()); this.message = '已请求系统浏览器打开资源链接；若未打开可按 c 复制'; }
        return true;
      }
      return true;
    }
    if (this.browsePage === 'resources' && this.handoutSharePicker) return this.handleHandoutShare(str, key);
    if (this.browsePage === 'resources' && this.resourceSource === 'platform' && str === 'T') {
      const teachers = this.resourceSearchTeachers || [];
      if (!teachers.length) { this.message = '教师列表尚未加载'; return true; }
      const current = teachers.findIndex(item => item.id === this.resourceSearchTeacherId);
      this.resourceSearchTeacherId = teachers[(current + 1) % teachers.length].id;
      this.resourcePage = 1; this.browseIndex = 0;
      return this.loadBrowsePage();
    }
    if (this.browsePage === 'resources' && this.resourceSource === 'platform' && str === 'H') {
      return this.operation(async () => {
        if (!this.resourceSearchSchools) this.resourceSearchSchools = await this.features.loadResourceSearchSchools();
        const schools = this.resourceSearchSchools;
        if (!schools.length) { this.message = '学校列表为空'; return; }
        const current = schools.findIndex(item => item.id === this.resourceSearchSchoolId);
        this.resourceSearchSchoolId = schools[(current + 1) % schools.length].id;
        this.resourceSearchTeachers = await this.features.loadResourceSearchTeachers(this.resourceSearchSchoolId);
        this.resourceSearchTeacherId = 0;
        this.resourcePage = 1; this.browseIndex = 0;
        return this.loadBrowsePage();
      });
    }
    if (this.browsePage === 'resources' && this.resourceSource === 'external' && ['c', 'd', 'S', 'o'].includes(str)) {
      this.message = this.resourceType === 2
        ? '外部素材只读：请先打开详情；详情内支持 HTTPS 预览/下载，收藏、移除与分享未接入'
        : '外部题目只读：请先打开详情复制文本；收藏、移除与分享未接入';
      return true;
    }
    if (this.browsePage === 'resources' && this.resourceSource === 'external' && str === 'b') {
      return this.operation(async () => {
        const books = await this.features.loadExternalBooks();
        if (!books.length) { this.message = '当前学段没有可用教材'; return; }
        const catalog = this.features.externalCatalog || this.features.currentCatalog || {};
        const selected = books.findIndex(book => Number(book.book_id || book.id) === Number(catalog.book_id || catalog.id));
        this.resourceExternalBookIndex = ((selected < 0 ? -1 : selected) + 1) % books.length;
        const chosen = books[this.resourceExternalBookIndex];
        this.features.setExternalBook(chosen);
        this.resourceExternalKnowledgeIds = [];
        this.resourceExternalKnowledgeLabels = [];
        this.resourcePage = 1; this.browseIndex = 0;
        await this.loadBrowsePage();
        this.message = `外部资源教材：${chosen.book_name || chosen.name || chosen.book_id || chosen.id} · 章节已重置为全部`;
      });
    }
    if (this.resourceExternalBookPicker) {
      const picker = this.resourceExternalBookPicker;
      if (key.name === 'escape' || str === 'b') { this.resourceExternalBookPicker = null; this.message = '已取消教材维度选择'; return true; }
      if (key.name === 'up' || str === 'k') picker.index = Math.max(0, picker.index - 1);
      else if (key.name === 'down' || str === 'j') picker.index = Math.min(picker.options.length - 1, picker.index + 1);
      else if (key.name === 'return' || key.name === 'enter') {
        const chosen = picker.options[picker.index]?.book;
        if (!chosen) { this.message = `没有可选${picker.label}教材`; return true; }
        this.resourceExternalBookPicker = null;
        this.features.setExternalBook(chosen);
        this.resourceExternalKnowledgeIds = [];
        this.resourceExternalKnowledgeLabels = [];
        this.resourcePage = 1; this.browseIndex = 0;
        return this.operation(async () => {
          await this.loadBrowsePage();
          this.message = `外部资源${picker.label}：${picker.options[picker.index]?.name || ''} · ${chosen.book_name || chosen.name || chosen.book_id || chosen.id}`;
        });
      }
      return true;
    }
    if (this.resourceExternalCatalogPicker) {
      const picker = this.resourceExternalCatalogPicker;
      if (key.name === 'escape' || str === 'b') { this.resourceExternalCatalogPicker = null; this.message = '已取消章节选择'; return true; }
      if (key.name === 'up' || str === 'k') picker.index = Math.max(0, picker.index - 1);
      else if (key.name === 'down' || str === 'j') picker.index = Math.min(picker.rows.length - 1, picker.index + 1);
      else if (key.name === 'return' || key.name === 'enter') {
        const row = picker.rows[picker.index];
        this.resourceExternalCatalogPicker = null;
        if (!row || (Array.isArray(row.children) && row.children.length)) { this.message = '请选择可用章节叶节点'; return true; }
        this.features.externalCatalog = { ...this.features.externalCatalog, catalog_id: Number(row.id ?? row.c_id) || 0, catalog_name: String(row.name || row.c_name || '') };
        this.resourcePage = 1; this.browseIndex = 0;
        return this.operation(async () => {
          await this.loadBrowsePage();
          this.message = `外部资源章节：${this.features.externalCatalog.catalog_name || this.features.externalCatalog.catalog_id}`;
        });
      }
      return true;
    }
    if (this.externalQuestionCopy) {
      const copy = this.externalQuestionCopy;
      if (key.name === 'escape') { this.externalQuestionCopy = null; this.message = '已取消外部题目复制流程'; return true; }
      if (copy.step === 'catalog') {
        if (key.name === 'up' || str === 'k') copy.catalogIndex = Math.max(0, copy.catalogIndex - 1);
        else if (key.name === 'down' || str === 'j') copy.catalogIndex = Math.min(copy.rows.length - 1, copy.catalogIndex + 1);
        else if (key.name === 'return' || key.name === 'enter') {
          const row = copy.rows[copy.catalogIndex];
          if (!row || row.children.length) { this.message = '请选择章节叶节点'; return true; }
          copy.catalogId = Number(row.id ?? row.c_id);
          copy.catalogName = String(row.name || row.c_name || copy.catalogId);
          copy.step = 'preflight-confirm';
          this.confirmAction = { type: 'external-question-copy-preflight', resource: copy.resource, copy };
          this.message = `对 ${copy.resources.length} 道题在「${copy.catalogName}」执行复制预检；预检可能有副作用。按 y 继续 / n 取消`;
        }
        return true;
      }
      if (copy.step === 'convert') {
        const question = copy.question;
        if (!question) { this.message = '没有待转换题目'; return true; }
        if (key.name === 'left') copy.typeIndex = (copy.typeIndex - 1 + copy.questionTypes.length) % copy.questionTypes.length;
        else if (key.name === 'right' || str === 't') copy.typeIndex = (copy.typeIndex + 1) % copy.questionTypes.length;
        else if (key.name === 'up' || str === 'k') copy.knowledgeIndex = Math.max(0, copy.knowledgeIndex - 1);
        else if (key.name === 'down' || str === 'j') copy.knowledgeIndex = Math.min(copy.knowledge.length - 1, copy.knowledgeIndex + 1);
        else if (str === ' ') {
          const id = copy.knowledge[copy.knowledgeIndex]?.id;
          if (copy.selectedKnowledge.includes(id)) copy.selectedKnowledge = copy.selectedKnowledge.filter(value => value !== id);
          else if (id && copy.selectedKnowledge.length < 10) copy.selectedKnowledge.push(id);
          else this.message = '每题最多选择 10 个知识点';
        } else if (str === 'n' || key.name === 'return' || key.name === 'enter') {
          const type = copy.questionTypes[copy.typeIndex];
          if (!type || !copy.selectedKnowledge.length) { this.message = '当前题必须选择题型及至少一个知识点'; return true; }
          question.q_type_id = type.id;
          question.k_ids = copy.selectedKnowledge.map(id => ({ k_id: id }));
          copy.convertIndex += 1;
          this.loadExternalQuestionConversion(copy);
          if (!copy.question) this.confirmExternalQuestionCopy(copy);
          else this.message = `配置第 ${copy.convertIndex + 1}/${copy.unconverted.length} 题 · t题型 · 空格勾选知识点 · n下一题`;
        }
        return true;
      }
    }
    if (this.browsePage === 'resources' && this.resourceSource === 'external' && ['e', 'n', 'V'].includes(str)) {
      const dimensions = { e: ['press_id', 'press_name', '出版社'], n: ['grade_id', 'grade_name', '年级'], V: ['volume_id', 'volume_name', '册次'] };
      const [field, nameField, label] = dimensions[str];
      return this.operation(async () => {
        const books = await this.features.loadExternalBooks();
        const catalog = this.features.externalCatalog || this.features.currentCatalog || {};
        const subjectId = Number(catalog.subject_id) || 0;
        const previousFields = { press_id: [], grade_id: ['press_id'], volume_id: ['press_id', 'grade_id'] }[field];
        const compatible = books.filter(book => (!subjectId || Number(book.subject_id) === subjectId)
          && previousFields.every(item => !Number(catalog[item]) || Number(book[item]) === Number(catalog[item])));
        const distinct = new Map();
        for (const book of compatible) {
          const id = Number(book[field]) || 0;
          if (!id || distinct.has(id)) continue;
          distinct.set(id, { book, name: String(book[nameField] || book.book_name || id) });
        }
        const options = [...distinct].map(([id, value]) => ({ id, ...value }));
        if (!options.length) { this.message = `教材列表没有可用${label}选项`; return; }
        const selected = options.findIndex(option => option.id === Number(catalog[field]));
        this.resourceExternalBookPicker = { field, label, options, index: selected >= 0 ? selected : 0 };
        this.message = `选择${label} · ↑↓/jk移动 · Enter应用 · Esc取消`;
      });
    }
    if (this.browsePage === 'resources' && this.resourceSource === 'external' && str === 'C') {
      return this.operation(async () => {
        const tree = await this.features.loadExternalCatalogTree();
        const rows = [];
        const visit = (items, depth = 0) => (items || []).forEach(item => {
          const id = Number(item.id ?? item.c_id) || 0;
          const children = item.children || item.child_list || item.c_list || [];
          if (id) rows.push({ ...item, depth, children: Array.isArray(children) ? children : [] });
          visit(children, depth + 1);
        });
        visit(tree);
        if (!rows.length) { this.message = '当前教材没有可选章节'; return; }
        this.resourceExternalCatalogPicker = { rows, index: 0 };
        this.message = '选择外部资源章节 · ↑↓/jk 移动 · Enter 应用 · Esc 取消';
      });
    }
    if (this.browsePage === 'resources' && this.resourceSource === 'external' && this.resourceType === 1 && str === 't') {
      const options = this.features.resourceQuestionFilters?.types || [];
      this.resourceExternalQuestionTypeIndex = (this.resourceExternalQuestionTypeIndex + 1) % Math.max(1, options.length);
      this.resourcePage = 1; this.browseIndex = 0;
      return this.loadBrowsePage();
    }
    if (this.browsePage === 'resources' && this.resourceSource === 'external' && str === 'x') {
      return this.operation(async () => {
        if (this.resourceType !== 1) { this.message = '题源筛选仅适用于外部习题'; return; }
        const sources = await this.features.loadExternalQuestionSources();
        const current = sources.findIndex(item => item.id === this.resourceExternalSourceType);
        this.resourceExternalSourceType = sources[(current + 1) % sources.length].id;
        this.resourcePage = 1; this.browseIndex = 0;
        await this.loadBrowsePage();
      });
    }
    if (this.browsePage === 'resources' && this.resourceSource === 'external' && str === 'p') {
      return this.operation(async () => {
        const regions = await this.features.loadExternalProvinces();
        const current = regions.findIndex(item => item.id === this.resourceExternalProvinceId);
        this.resourceExternalProvinceId = regions[(current + 1) % regions.length].id;
        this.resourcePage = 1; this.browseIndex = 0;
        await this.loadBrowsePage();
      });
    }
    if (this.browsePage === 'resources' && this.resourceSource === 'external' && str === 'k') {
      return this.operation(async () => {
        if (this.resourceType !== 1) { this.message = '知识点筛选仅适用于外部习题'; return; }
        const tree = await this.features.loadExternalKnowledgeTree();
        const nodes = [];
        const visit = entries => (entries || []).forEach(item => {
          const id = Number(item.k_id ?? item.id);
          if (id > 0 && !nodes.some(node => node.id === id)) nodes.push({ id, name: String(item.name || item.k_name || id) });
          visit(item.children || item.child_list || []);
        });
        visit(tree);
        if (!nodes.length) { this.message = '当前教材没有可选知识点'; return; }
        const current = this.resourceExternalKnowledgeIndex % nodes.length;
        const selectedId = nodes[current].id;
        if (this.resourceExternalKnowledgeIds.includes(selectedId)) {
          this.resourceExternalKnowledgeIds = this.resourceExternalKnowledgeIds.filter(id => id !== selectedId);
          this.resourceExternalKnowledgeLabels = this.resourceExternalKnowledgeLabels.filter(item => item.id !== selectedId);
        } else if (this.resourceExternalKnowledgeIds.length >= 10) {
          this.message = '最多选择 10 个知识点；取消已有项后再添加';
          return;
        } else {
          this.resourceExternalKnowledgeIds.push(selectedId);
          this.resourceExternalKnowledgeLabels.push({ id: selectedId, name: nodes[current].name });
        }
        this.resourceExternalKnowledgeIndex = (current + 1) % nodes.length;
        this.resourcePage = 1; this.browseIndex = 0;
        await this.loadBrowsePage();
      });
    }
    if (this.browsePage === 'resources' && this.resourceSource === 'external' && str === 'y') {
      this.resourceExternalYearInput = String(this.resourceExternalYear || '');
      this.message = '输入年份数字（最多 4 位，0 表示全部）· Enter 查询 · Esc 取消';
      return true;
    }
    if (this.browsePage === 'resources' && this.resourceSource === 'errors') {
      if (str === 't' || str === 'q' || str === 'a' || str === 'u') {
        return this.operation(async () => {
          if (!this.features.resourceErrorTypes) await this.features.loadResourceErrorTypes();
          if (!this.features.resourceErrorFilters) await this.features.loadResourceErrorFilters();
          if (str === 't') {
            const options = [{ id: 0, name: '全部' }, ...this.features.resourceErrorTypes];
            const current = options.findIndex(item => item.id === this.resourceErrorTypeId);
            this.resourceErrorTypeIndex = (current + 1) % options.length;
            this.resourceErrorTypeId = options[this.resourceErrorTypeIndex].id;
          } else if (str === 'q') this.resourceErrorQuestionTypeIndex = (this.resourceErrorQuestionTypeIndex + 1) % this.features.resourceErrorFilters.types.length;
          else if (str === 'a') this.resourceErrorAbilityIndex = (this.resourceErrorAbilityIndex + 1) % this.features.resourceErrorFilters.abilities.length;
          else {
            const subjects = [{ id: 0 }, ...this.features.resourceErrorSubjects];
            const current = subjects.findIndex(item => item.id === this.resourceErrorSubjectId);
            this.resourceErrorSubjectId = subjects[(current + 1) % subjects.length].id;
          }
          this.resourceErrorPage = 1; this.browseIndex = 0;
          await this.loadBrowsePage();
        });
      }
      if (str === 's') {
        const sources = ['school', 'platform', 'mine', 'external', 'errors'];
        this.resourceSource = sources[(sources.indexOf(this.resourceSource) + 1) % sources.length];
        this.resourcePage = 1; this.resourceErrorPage = 1; this.browseIndex = 0;
        return this.loadBrowsePage();
      }
      if (key.name === 'left' || str === '[') { this.resourceErrorPage = Math.max(1, this.resourceErrorPage - 1); this.browseIndex = 0; return this.loadBrowsePage(); }
      if (key.name === 'right' || str === ']') { const pages = this.features?.resourceErrorMeta?.numPages || 1; if (this.resourceErrorPage >= pages) { this.message = '已是最后一页'; return true; } this.resourceErrorPage += 1; this.browseIndex = 0; return this.loadBrowsePage(); }
      if (key.name !== 'return' && key.name !== 'enter') return true;
    }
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
    if (this.browsePage === 'resources' && this.resourceSource === 'external' && this.resourceType === 1 && str === 'm') {
      const row = rows[this.browseIndex];
      const questionId = Number(row?.q_id ?? row?.question_id ?? row?.resource_id ?? row?.id);
      if (!questionId) { this.message = '当前外部题缺少有效 ID，不能加入复制选择'; return true; }
      if (row.copied_from_external) { this.message = '该行已映射为本地题目，不能重复加入外部复制集'; return true; }
      if (this.externalQuestionSelection.has(questionId)) this.externalQuestionSelection.delete(questionId);
      else this.externalQuestionSelection.set(questionId, row);
      this.message = `外部题目复制集：${this.externalQuestionSelection.size} 道 · m切换当前项 · X启动 · 列表刷新会清空`;
      return true;
    }
    if (this.browsePage === 'resources' && this.resourceSource === 'external' && this.resourceType === 1 && str === 'X') {
      const row = rows[this.browseIndex];
      if (!row) { this.message = '请先选择外部习题'; return true; }
      if (row.copied_from_external) { this.message = `该题已复制为本地题目 ${row.resource_id}，请在本地题库中管理`; return true; }
      const selection = new Map(this.externalQuestionSelection);
      if (!selection.size) {
        const questionId = Number(row.q_id ?? row.question_id ?? row.resource_id ?? row.id);
        if (!questionId) { this.message = '外部题目缺少有效 ID，拒绝复制'; return true; }
        selection.set(questionId, row);
      }
      const selectedRows = [...selection.values()];
      this.confirmAction = { type: 'external-question-copy-preflight', resources: selectedRows, initial: true };
      this.message = `准备复制 ${selectedRows.length} 道外部题入本地题库并选择目标章节。按 y 继续 / n 取消`;
      return true;
    }
    if (this.browsePage === 'resources' && !this.resourceDetail && (key.name === 'return' || key.name === 'enter')) {
      const row = rows[this.browseIndex];
      if (!row) { this.message = '请先选择资源'; return true; }
      if (this.resourceSource === 'errors') {
        const questionId = Number(row.question_id);
        if (!questionId) { this.message = '报错条目缺少题目 ID，无法读取补充信息'; return true; }
        return this.operation(async () => { const info = await this.features.loadResourceErrorInfo(questionId); this.resourceDetail = { row, data: [], errorInfo: info }; this.message = '报错补充信息 · Esc 返回'; });
      }
      if (this.resourceSource === 'external' && this.resourceType === 1) {
        const questionId = Number(row.copied_from_external ? row.resource_id : row.q_id ?? row.question_id ?? row.resource_id ?? row.id);
        if (!questionId) { this.message = '外部题目缺少可验证的 q_id'; return true; }
        return this.operation(async () => { const question = await this.features.loadExternalQuestionDetail(questionId); this.resourceDetail = { row, data: [], externalQuestion: question }; this.message = '外部题目详情 · 只读 · Esc 返回'; });
      }
      if (this.resourceSource === 'external') {
        const itemId = row.itemId;
        if (!Number(itemId)) { this.message = '外部素材缺少网页使用的 itemId，未发详情请求'; return true; }
        return this.operation(async () => { const detail = await this.features.loadExternalMaterialDetail(itemId); this.resourceDetail = { row, externalMaterial: detail, externalSubsetIndex: 0, externalPreviewIndex: 0 }; this.message = '外部素材详情 · 只读 · Esc 返回'; });
      }
      if (this.resourceSource === 'mine' && this.resourceType === 2) {
        const materialId = Number(row.material_id || row.resource_id || row.id);
        if (!materialId) { this.message = '我的素材缺少可验证的 m_id'; return true; }
        return this.operation(async () => { const detail = await this.features.loadMaterialDetail(materialId); this.resourceDetail = { row, materialDetail: detail }; this.message = `素材详情已读取 · ${row.name || materialId} · Esc 返回`; });
      }
      return this.operation(async () => {
        const data = await this.features.loadResourcePlazaDetail(row);
        this.resourceDetail = { row, data };
        try {
          this.resourceDetail.resFrom = await this.features.loadResourceSource(row.resource_id, row.resource_type);
          this.message = `资源详情 · ${data.length} 项 · 来源标记已读取 · Esc 返回`;
        } catch {
          this.message = `资源详情 · ${data.length} 项 · 来源标记不可用 · Esc 返回`;
        }
      });
    }
    if (this.browsePage === 'resources' && this.resourceSource === 'mine' && this.resourceType === 2 && str === 'u') {
      if (!this.live || this.features.materialAddUncertain) { this.message = '素材登记仅限真实会话且上次结果未知时须先网页核对'; return true; }
      return this.operation(async () => {
        const catalog = await this.features.loadCurrentCatalog();
        const bookId = Number(catalog.book_id || catalog.id);
        if (!bookId || !Number(catalog.grade_id)) throw new Error('当前教材未提供网页所需 book_id/grade_id，拒绝猜测');
        const tree = await this.features.loadBookCatalog(bookId);
        const rows = [];
        const visit = (items, depth = 0) => (items || []).forEach(item => {
          const children = item.children || item.child_list || item.c_list || [];
          const id = Number(item.id ?? item.c_id);
          if (Number.isSafeInteger(id) && id > 0) rows.push({ id, name: String(item.name || item.c_name || `章节 ${id}`), depth, children });
          visit(children, depth + 1);
        });
        visit(tree);
        if (!rows.some(row => !row.children.length)) throw new Error('当前教材没有可选章节叶节点');
        this.materialAddFlow = { step: 'catalog', book: catalog, catalogs: rows, index: rows.findIndex(row => row.id === Number(catalog.catalog_id)) >= 0 ? rows.findIndex(row => row.id === Number(catalog.catalog_id)) : 0, catalogId: 0, catalogName: '', gradeId: Number(catalog.grade_id), items: [] };
        this.message = `选择素材目标章节叶节点 · Enter继续 · Esc取消`;
      });
    }
    if (this.browsePage === 'resources' && ['school', 'platform', 'mine'].includes(this.resourceSource) && str === 'K') {
      const resource = rows[this.browseIndex];
      if (!resource || !Number(resource.resource_id) || ![1, 2].includes(Number(resource.resource_type))) { this.message = '当前资源缺少网页复制所需 resource_id/resource_type'; return true; }
      if (!this.live || this.features.resourceWriteUncertain) { this.message = '资源写入状态未知或非真实会话，已阻止复制'; return true; }
      return this.operation(async () => {
        const handouts = await this.features.loadHandouts({ curPage: 1, perPage: 12, status: 2 });
        if (!handouts.length) { this.message = '当前章节没有可复制目标讲义'; return; }
        this.resourceCopyPicker = { resource, handouts, index: 0 };
        this.message = '选择目标讲义 · ↑↓ 移动 · Enter 继续确认 · Esc 取消';
      });
    }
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
    if (this.taskDetail) {
      if (str === 'q' || str === 'Q') { this.stopClassroomPolling(); return false; }
      return this.handleTaskDetail(str, key);
    }
    if (this.examCorrectorPicker) return this.handleExamCorrectorPicker(str, key);
    if (this.examDetail) return this.handleExamDetail(str, key);
    if (this.handoutDetail) {
      if (key.name === 'escape' || str === 'b' || ['1', '2', '3', '4', '5', '6', '7'].includes(str)) {
        this.handoutDetail = null;
        if (str === 'b') { this.page = 'score'; this.message = '返回学生评分'; return true; }
        if (['1', '2', '3', '4', '5', '6', '7'].includes(str)) return this.handleBrowse(str, key);
        this.message = '返回讲义列表';
        return true;
      }
      const resourceCount = (this.handoutDetail.resource_list || this.handoutDetail.resourceList || []).length;
      if (key.name === 'down' || str === 'j') { this.handoutDetailScroll = Math.min(Math.max(0, resourceCount - 1), this.handoutDetailScroll + 1); return true; }
      if (key.name === 'up' || str === 'k') { this.handoutDetailScroll = Math.max(0, this.handoutDetailScroll - 1); return true; }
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
      if (str === '9' && this.browsePage === 'recorded') this.browsePage = 'recorded';
      return this.loadBrowsePage();
    }
    else if (str === 'W') {
      if (!this.live) { this.message = '旧版错题分析仅能连接真实 API'; return true; }
      this.browsePage = 'legacy-wrong'; this.browseIndex = 0; this.legacyWrongPage = 1;
      return this.loadBrowsePage();
    }
    else if (str === 'B') {
      if (!this.live) { this.message = '错题重扫仅能连接真实 API'; return true; }
      this.browsePage = 'legacy-wrong-scan'; this.browseIndex = 0; this.legacyWrongScanPage = 1; this.legacyWrongScanDetailOpen = false;
      return this.loadBrowsePage();
    }
    else if (str === 'R' && this.browsePage === 'recorded') return this.resetRecordedFilters();
    else if (str === 'R') {
      if (!this.live) { this.message = '资源广场仅能连接真实 API'; return true; }
      this.browsePage = 'resources'; this.resourcePage = 1; this.browseIndex = 0;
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
    else if (str === 'I') {
      if (!this.live) { this.message = '试卷解析任务仅能连接真实 API'; return true; }
      this.browsePage = 'paper-tasks'; this.paperTaskPage = 1; this.browseIndex = 0; this.paperTaskDetail = null;
      return this.loadBrowsePage();
    }
    else if (str === 'J') {
      if (!this.live) { this.message = '新版考务仅能连接教师账号'; return true; }
      this.browsePage = 'current-exams';
      return this.loadBrowsePage();
    }
    else if (str === 'E') {
      if (!this.live) { this.message = '考试成绩浏览仅能连接真实 API'; return true; }
      this.browsePage = 'exam-scores'; this.examScorePage = 1; this.browseIndex = 0;
      return this.loadBrowsePage();
    }
    else if (this.browsePage === 'exam-scores' && (key.name === 'left' || str === '[')) return this.changeExamScorePage(-1);
    else if (this.browsePage === 'exam-scores' && (key.name === 'right' || str === ']')) return this.changeExamScorePage(1);
    else if (str === 'A') {
      if (!this.live) { this.message = 'AI 助手目录仅能连接真实 API'; return true; }
      this.browsePage = 'ai-assistants';
      this.browseIndex = 0;
      return this.loadBrowsePage();
    }
    // 卡片列表翻页：[ / ] 或 ←/→ 按服务端分页移动；翻页后回到该页第一条。
    else if (this.browsePage === 'handouts' && (key.name === 'left' || str === '[')) return this.changeHandoutPage(-1);
    else if (this.browsePage === 'handouts' && (key.name === 'right' || str === ']')) return this.changeHandoutPage(1);
    else if (this.browsePage === 'tasks' && (key.name === 'left' || str === '[')) return this.changeListPage('tasks', -1);
    else if (this.browsePage === 'tasks' && (key.name === 'right' || str === ']')) return this.changeListPage('tasks', 1);
    else if (this.browsePage === 'exams' && (key.name === 'left' || str === '[')) return this.changeListPage('exams', -1);
    else if (this.browsePage === 'exams' && (key.name === 'right' || str === ']')) return this.changeListPage('exams', 1);
    else if (this.browsePage === 'resources' && (key.name === 'left' || str === '[')) { this.resourcePage = Math.max(1, this.resourcePage - 1); this.browseIndex = 0; return this.loadBrowsePage(); }
    else if (this.browsePage === 'resources' && (key.name === 'right' || str === ']')) { const pages = (this.resourceSource === 'external' ? this.features?.externalResourceMeta : this.features?.handoutResourceMeta)?.numPages || 1; const next = Math.min(pages, this.resourcePage + 1); if (next === this.resourcePage) { this.message = '已是最后一页'; return true; } this.resourcePage = next; this.browseIndex = 0; return this.loadBrowsePage(); }
    else if (this.browsePage === 'resources' && str === 'v') { this.resourceType = this.resourceType === 1 ? 2 : 1; this.resourceQuestionTypeIndex = 0; this.resourceAbilityIndex = 0; this.resourcePage = 1; this.browseIndex = 0; return this.loadBrowsePage(); }
    else if (this.browsePage === 'resources' && str === 'm' && this.resourceType === 2) { this.resourceMaterialTypeIndex = (this.resourceMaterialTypeIndex + 1) % 7; this.resourcePage = 1; this.browseIndex = 0; return this.loadBrowsePage(); }
    else if (this.browsePage === 'resources' && this.resourceSource !== 'external' && this.resourceType === 1 && str === 't') { const options = this.features.resourceQuestionFilters?.types || []; this.resourceQuestionTypeIndex = (this.resourceQuestionTypeIndex + 1) % Math.max(1, options.length); this.resourcePage = 1; return this.loadBrowsePage(); }
    else if (this.browsePage === 'resources' && this.resourceSource !== 'external' && this.resourceType === 1 && str === 'a') { const options = this.features.resourceQuestionFilters?.abilities || []; this.resourceAbilityIndex = (this.resourceAbilityIndex + 1) % Math.max(1, options.length); this.resourcePage = 1; return this.loadBrowsePage(); }
    else if (this.browsePage === 'resources' && str === 's') {
      const sources = ['school', 'platform', 'mine', 'external', 'errors'];
      this.resourceSource = sources[(sources.indexOf(this.resourceSource) + 1) % sources.length];
      if (this.resourceSource === 'external' && !this.features.externalCatalog) this.features.externalCatalog = this.features.currentCatalog || null;
      this.resourcePage = 1; this.resourceErrorPage = 1; this.browseIndex = 0; return this.loadBrowsePage();
    }
    else if (this.browsePage === 'resources' && str === 'f' && this.resourceSource === 'mine') {
      this.resourceFromType = (this.resourceFromType + 1) % 6; this.resourcePage = 1; this.browseIndex = 0; return this.loadBrowsePage();
    }
    else if (this.browsePage === 'resources' && str === '/') { this.resourceKeywordInput = this.resourceKeyword; this.message = '输入资源关键词（最多 100 字符）· Enter 查询 · Esc 取消'; return true; }
    else if (this.browsePage === 'resources' && str === 'c') {
      const row = rows[this.browseIndex];
      if (!row) { this.message = '请先选择资源'; return true; }
      if (this.features.resourceWriteUncertain) { this.message = '上次资源写入结果未知，请先到网页核对'; return true; }
      const name = row.name || row.resource_name || row.title || `资源 ${row.resource_id}`;
      this.confirmAction = { type: 'resource-collect', row, name };
      this.message = `确认${row.is_collection ? '取消收藏' : '收藏'}「${name}」？按 y 执行 / n 取消`;
      return true;
    }
    else if (this.browsePage === 'resources' && str === 'd') {
      const row = rows[this.browseIndex];
      if (!row) { this.message = '请先选择资源'; return true; }
      if (![1, 2].includes(Number(row.opt_type))) { this.message = '该资源没有网页提供的移除权限'; return true; }
      if (this.features.resourceWriteUncertain) { this.message = '上次资源写入结果未知，请先到网页核对'; return true; }
      const name = row.name || row.resource_name || row.title || `资源 ${row.resource_id}`;
      const warning = Number(row.opt_type) === 2
        ? (Number(row.resource_type) === 1 ? '删除后将无法使用该习题' : '删除后所有使用该资源的地方都会发生变动，请谨慎操作')
        : (Number(row.from_type) === 5 ? '移除后接收人列表将同步移除资源' : '确定要移除该资源');
      this.confirmAction = { type: 'resource-remove', row, name };
      this.message = `确认${Number(row.opt_type) === 2 ? '删除' : '移除'}「${name}」？${warning}。按 y 执行 / n 取消`;
      return true;
    }
    else if (this.browsePage === 'resources' && str === 'S') {
      const row = rows[this.browseIndex];
      if (!row) { this.message = '请先选择资源'; return true; }
      if (this.features.resourceWriteUncertain) { this.message = '上次资源写入结果未知，请先到网页核对'; return true; }
      const objectType = Number(row.resource_type);
      if (![1, 2].includes(objectType) || !Number(row.resource_id)) { this.message = '该资源缺少有效类型或 ID'; return true; }
      return this.operation(async () => {
        const grades = await this.features.loadShareTeachers();
        const shareRows = [];
        for (const grade of grades) {
          shareRows.push({ kind: 'grade', id: grade.id, name: grade.name || `年级 ${grade.id}` });
          for (const teacher of grade.teachers) shareRows.push({ kind: 'teacher', id: teacher.id, name: teacher.name || `老师 ${teacher.id}`, gradeName: grade.name, indent: 1 });
        }
        this.handoutSharePicker = { resourceId: Number(row.resource_id), handoutName: row.name || row.resource_name || row.title || `资源 ${row.resource_id}`, objectType, rows: shareRows, index: 0, checked: new Set(), resourceShare: true };
        this.message = `分享「${this.handoutSharePicker.handoutName}」给老师 · 空格勾选 · Enter 确认 · a 全选 · Esc 取消`;
      });
    }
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
        if (this.features.recordedWriteUncertain) { this.message = '上次录播删除结果未知，请先到网页核对'; return true; }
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
        else return this.operation(async () => { await this.features.loadHandoutDetail(row.tea_handouts_id ?? row.id); this.handoutDetail = this.features.handoutDetail; this.handoutDetailScroll = 0; this.message = `讲义「${row.name}」详情已读取`; });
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
      } else if (str === 'P') {
        if (!row) this.message = '请先选择讲义';
        else if (!Number(row.paper_id)) this.message = '讲义列表未返回网页打印预览所需 paper_id；未猜测 ID 映射';
        else return this.openPrintablePaperPreview(row);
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

  async handleBookAssistantContext(str, key = {}) {
    const picker = this.bookAssistantContextPicker;
    if (!picker) return true;
    if (key.name === 'escape') { this.bookAssistantContextPicker = null; this.message = '已取消教辅教材选择'; return true; }
    const items = picker.step === 'book' ? picker.books : picker.catalogs;
    const indexKey = picker.step === 'book' ? 'bookIndex' : 'index';
    if (key.name === 'up' || str === 'k') picker[indexKey] = Math.max(0, picker[indexKey] - 1);
    else if (key.name === 'down' || str === 'j') picker[indexKey] = Math.min(items.length - 1, picker[indexKey] + 1);
    else if (key.name === 'return' || key.name === 'enter') {
      const selected = items[picker[indexKey]];
      if (picker.step === 'book') {
        if (!selected) { this.message = `请选择有效教材（候选 ${picker.books.length} 项，索引 ${picker[indexKey]}）`; return true; }
        picker.book = selected;
        const bookId = Number(selected.id || selected.book_id);
        return this.operation(async () => {
          const tree = await this.features.loadBookCatalog(bookId);
          const rows = [];
          const walk = (nodes, pathIds = [], pathNames = [], depth = 0) => (nodes || []).forEach(node => {
            const id = Number(node.id ?? node.c_id);
            if (!Number.isSafeInteger(id) || id <= 0) return;
            const ids = [...pathIds, id];
            const names = [...pathNames, String(node.name || node.c_name || `章节 ${id}`)];
            const children = node.children || node.child_list || node.c_list || [];
            rows.push({ id, name: names.at(-1), label: names.join('/'), ids, depth, children });
            walk(children, ids, names, depth + 1);
          });
          walk(tree);
          const leaves = rows.filter(row => !row.children.length);
          if (!leaves.length) throw new Error('所选教材没有可选章节叶节点');
          picker.catalogs = leaves; picker.index = 0; picker.step = 'catalog';
          this.message = `选择「${selected.book_name || selected.name || bookId}」章节 · ↑↓/jk移动 · Enter发起上下文对话`;
        });
      }
      if (!selected || selected.children.length) { this.message = '请选择章节叶节点'; return true; }
      const book = picker.book, stageId = picker.stageId;
      const bookInfo = {
        stage_id: stageId,
        subject_id: Number(book.subject_id),
        subject_name: String(book.subject_name || book.subject || ''),
        press_id: Number(book.press_id),
        press_name: String(book.press_name || ''),
        grade_id: stageId === 3 ? 12 : Number(book.grade_id),
        grade_name: stageId === 3 ? '' : String(book.grade_name || ''),
        volume_id: stageId === 3 ? '' : Number(book.volume_id),
        volume_name: stageId === 3 ? '' : String(book.volume_name || ''),
        book_id: stageId === 3 ? Number(book.book_id || book.id) : '',
        book_name: stageId === 3 ? String(book.book_name || book.name || '') : '',
        c_id: selected.id,
        catalog_id: selected.id,
        parent_arr: selected.ids,
        catalog_name: selected.label,
        subject_key: book.subject_key,
      };
      if (!bookInfo.subject_name || !bookInfo.press_name || !bookInfo.subject_key || !selected.label) { this.message = '教材缺少网页保存的学科 key/学科/出版社名称，拒绝构造上下文'; return true; }
      this.assistantHistoryView = { assistant: picker.assistant, messages: [], compose: true, chatId: 0, scroll: 0, running: false, completed: false, saved: false, bookInfo, resources: [], resourceIndex: 0 };
      this.bookAssistantContextPicker = null;
      this.message = `新建「${picker.assistant.assistant_name}」对话 · 教材 ${selected.label} · s输入问题`;
    }
    return true;
  }

  handleMaterialAddFlow(str, key = {}) {
    const flow = this.materialAddFlow;
    if (!flow) return true;
    if (key.name === 'escape') { this.materialAddFlow = null; this.message = '已取消素材登记流程；OSS 已上传文件不会自动删除'; return true; }
    if (flow.step === 'catalog') {
      if (key.name === 'up' || str === 'k') flow.index = Math.max(0, flow.index - 1);
      else if (key.name === 'down' || str === 'j') flow.index = Math.min(flow.catalogs.length - 1, flow.index + 1);
      else if (key.name === 'return' || key.name === 'enter') {
        const catalog = flow.catalogs[flow.index];
        if (!catalog || catalog.children?.length) { this.message = '请选择章节叶节点'; return true; }
        flow.catalogId = catalog.id; flow.catalogName = catalog.name; flow.step = 'path'; flow.pathInput = '';
        this.message = '输入本地文件路径 · Enter上传 · Esc取消';
      }
      return true;
    }
    if (flow.step === 'path') {
      if (key.name === 'backspace') flow.pathInput = flow.pathInput.slice(0, -1);
      else if (key.name === 'space') flow.pathInput += ' ';
      else if (key.name === 'return' || key.name === 'enter') {
        const filePath = flow.pathInput.trim();
        if (!filePath) { this.message = '请输入本地文件路径'; return true; }
        flow.step = 'uploading';
        return this.operation(async () => {
          const item = await this.features.uploadMaterialFile(filePath);
          flow.items.push(item); flow.step = 'review'; flow.index = flow.items.length - 1;
          this.message = `已上传 ${item.name} · e编辑 · a再加文件 · Enter登记`;
        });
      } else if (str && [...str].length === 1 && !/^[\x00-\x1f\x7f]$/.test(str)) flow.pathInput += str;
      return true;
    }
    if (flow.step === 'edit') {
      const item = flow.items[flow.index];
      if (!item) { flow.step = 'review'; return true; }
      if (flow.field === 'name') {
        if (key.ctrl && key.name === 'u') item.name = '';
        else if (key.name === 'backspace') item.name = item.name.slice(0, -1);
        else if (key.name === 'tab' || key.name === 'return' || key.name === 'enter') { flow.field = 'type'; this.message = `素材分类 ${item.material_type} · ↑↓切换 · Tab下一项`; }
        else if (str && [...str].length === 1 && item.name.length < 100) item.name += str;
      } else if (flow.field === 'type') {
        if (key.name === 'up') item.material_type = item.material_type === 1 ? 6 : item.material_type - 1;
        else if (key.name === 'down') item.material_type = item.material_type === 6 ? 1 : item.material_type + 1;
        else if (key.name === 'tab' || key.name === 'return' || key.name === 'enter') { flow.field = 'share'; this.message = `共享 ${item.share === 2 ? '本校共享' : '自己可见'} · ←→切换 · Tab完成`; }
      } else {
        if (key.name === 'left' || key.name === 'right' || str === ' ') item.share = item.share === 2 ? 1 : 2;
        else if (key.name === 'tab' || key.name === 'return' || key.name === 'enter') { flow.step = 'review'; this.message = '素材属性已更新 · Enter登记确认'; }
      }
      return true;
    }
    if (flow.step === 'review') {
      if (key.name === 'up') flow.index = Math.max(0, flow.index - 1);
      else if (key.name === 'down') flow.index = Math.min(flow.items.length - 1, flow.index + 1);
      else if (str === 'e') { flow.step = 'edit'; flow.field = 'name'; flow.originalName = flow.items[flow.index]?.name || ''; this.message = `编辑名称（当前 ${flow.originalName}；Ctrl+U清空）· Tab分类 · Enter完成`; }
      else if (str === 'a') { flow.step = 'path'; flow.pathInput = ''; this.message = '输入下一素材本地路径 · Enter上传'; }
      else if (str === 'n' || key.name === 'delete') { flow.items.splice(flow.index, 1); flow.index = Math.max(0, Math.min(flow.index, flow.items.length - 1)); this.message = '已移出登记列表；OSS 文件不会自动删除'; }
      else if (key.name === 'return' || key.name === 'enter') {
        if (!flow.items.length || !flow.items.every(item => item.file_url && String(item.name || '').trim())) { this.message = '素材列表为空或字段不完整，不能登记'; return true; }
        this.confirmAction = { type: 'material-add-submit', flow };
        this.message = `确认将 ${flow.items.length} 个素材登记至「${flow.catalogName}」？按 y 提交 / n 取消`;
      }
    }
    return true;
  }

  setAnalysisReportType(view, type) {
    view.type = type;
    view.form.className = ''; view.form.student = ''; view.form.grade = ''; view.form.subject = '';
    view.form.rankCount = 5; view.form.classCount = 5; view.students = [];
    view.fields = type <= 2 ? ['dateRange', 'moduleNames', 'className', 'student', ...(type === 1 ? ['subject'] : []), 'requirement'] : type <= 4 ? ['dateRange', 'moduleNames', 'className', ...(type === 3 ? ['subject'] : []), 'rankCount', 'requirement'] : ['dateRange', 'moduleNames', 'grade', ...(type === 5 ? ['subject'] : []), 'classCount', 'requirement'];
    view.fieldIndex = 0; view.selection = 0;
  }

  async handleAssistantHistory(str, key = {}) {
    const view = this.assistantHistoryView;
    if (!view) return true;
    if (view.compose) {
      if (key.name === 'escape' || str === 'b') {
        if (view.running) { this.assistantStreamController?.abort(); this.message = '正在停止生成；未完成回复不会保存'; return true; }
        this.assistantHistoryView = view.returnToHistory ? { ...view.returnToHistory } : null;
        this.assistantPromptInput = null;
        this.message = '已退出 AI 对话';
        return true;
      }
      if (view.running) {
        if (str === 'x') { this.assistantStreamController?.abort(); this.message = '正在停止 AI 生成；未完成回复不会保存'; }
        return true;
      }
      if (this.assistantPromptInput !== null) {
        if (key.name === 'backspace') this.assistantPromptInput = this.assistantPromptInput.slice(0, -1);
        else if (key.name === 'return' || key.name === 'enter') {
          const prompt = this.assistantPromptInput.trim();
          if (!prompt) { this.message = '请输入对话内容'; return true; }
          this.assistantPromptInput = null;
          this.startAssistantCompletion(view, prompt);
        } else if (str && str.length === 1 && !/[\x00-\x1f\x7f]/.test(str) && this.assistantPromptInput.length < 2000) this.assistantPromptInput += str;
        return true;
      }
      if (this.assistantAttachmentPathInput !== null) {
        if (key.name === 'escape') { this.assistantAttachmentPathInput = null; this.message = '已取消附件路径输入'; return true; }
        if (key.name === 'backspace') this.assistantAttachmentPathInput = this.assistantAttachmentPathInput.slice(0, -1);
        else if (key.name === 'return' || key.name === 'enter') {
          const filePath = this.assistantAttachmentPathInput.trim();
          if (!filePath) { this.message = '请输入附件本地路径'; return true; }
          this.assistantAttachmentPathInput = null;
          this.confirmAction = { type: 'assistant-attachment-upload', view, filePath };
          this.message = `确认上传 AI 附件「${filePath.split(/[\\/]/).at(-1)}」？网页上限 100MB；按 y 上传 / n 取消`;
        } else if (str && str.length === 1 && !/[\x00-\x1f\x7f]/.test(str) && this.assistantAttachmentPathInput.length < 1024) this.assistantAttachmentPathInput += str;
        return true;
      }
      if (str === 's' && !view.completed) { this.assistantPromptInput = view.initialPrompt || ''; this.message = view.initialPrompt ? '已填入网页教案提示词，可编辑 · Enter 开始生成 · Esc 取消' : '输入 AI 对话 · Enter 开始生成 · Esc 取消'; return true; }
      if (str === 'f' && !view.completed && !view.running) { this.assistantAttachmentPathInput = ''; this.message = '输入 AI 附件本地路径 · Enter 后确认上传 · Esc 取消'; return true; }
      if (str === 'p' && !view.completed && !view.running) {
        const item = (view.resources || [])[view.resourceIndex || 0];
        if (!item) { this.message = '没有待处理附件'; return true; }
        if (this.features.aiAttachmentParseUncertain) { this.message = '上次附件解析结果未知，请先到网页核对'; return true; }
        if (!['image', 'pdf', 'word', 'ppt'].includes(item.fileType)) { this.message = '该文件类型网页不提供文本解析'; return true; }
        this.confirmAction = { type: 'assistant-attachment-parse', view, item };
        this.message = `确认解析附件「${item.name}」？解析会请求网页文件服务；按 y 继续 / n 取消`;
        return true;
      }
      if ((str === 'j' || key.name === 'down') && (view.resources || []).length) view.resourceIndex = Math.min(view.resources.length - 1, (view.resourceIndex || 0) + 1);
      else if ((str === 'k' || key.name === 'up') && (view.resources || []).length) view.resourceIndex = Math.max(0, (view.resourceIndex || 0) - 1);
      if (str === 'x' && view.completed && !view.saved && !view.saving) {
        if (!Number(view.chatId)) { this.message = '服务端未返回 chat_id，不能保存；请到网页核对'; return true; }
        view.saving = true;
        this.confirmAction = { type: 'assistant-completion-save', view, message: view.messages.at(-1) };
        this.message = `确认保存本次 AI 回复到会话 ${view.chatId}？按 y 保存 / n 取消`;
        return true;
      }
      if ((key.name === 'up' || str === 'k') && view.messages.length) view.scroll = Math.max(0, view.scroll - 1);
      else if ((key.name === 'down' || str === 'j') && view.messages.length) view.scroll += 1;
      return true;
    }
    if (this.assistantHistoryTitleInput != null) {
      if (key.name === 'escape') { this.assistantHistoryTitleInput = null; this.message = '已取消输入'; return true; }
      if (key.name === 'backspace') this.assistantHistoryTitleInput = this.assistantHistoryTitleInput.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') {
        const title = this.assistantHistoryTitleInput.trim();
        if (!title) { this.message = '标题不能为空'; return true; }
        const chat = this.features.assistantHistory[view.index];
        if (!chat) { this.assistantHistoryTitleInput = null; this.message = '会话已不存在'; return true; }
        this.confirmAction = { type: 'assistant-chat-rename', chat, title };
        this.message = `确认将会话改名为「${title}」？按 y 执行 / n 取消`;
      } else if (str && str.length === 1 && !/[\x00-\x1f\x7f]/.test(str) && this.assistantHistoryTitleInput.length < 100) this.assistantHistoryTitleInput += str;
      return true;
    }
    if (view.messages) {
      if (key.name === 'escape' || str === 'b') { view.messages = null; view.scroll = 0; this.message = '返回会话列表'; return true; }
      if (str === 'g' || str === 'v') {
        if (this.features.assistantHistoryWriteUncertain) { this.message = '上次会话写入结果未知，请先到网页核对'; return true; }
        const messages = view.messages.filter(message => message.role === 3 && Number(message.msg_id) > 0);
        const message = messages.at(-1);
        if (!message) { this.message = '历史消息缺少网页评价所需 msg_id'; return true; }
        const thumbs = str === 'g' ? (message.thumbs === 1 ? 0 : 1) : (message.thumbs === 2 ? 0 : 2);
        this.confirmAction = { type: 'assistant-message-evaluate', message, thumbs };
        this.message = `确认对该助手消息${thumbs === 0 ? '取消评价' : thumbs === 1 ? '点赞' : '点踩'}？按 y 执行 / n 取消`;
        return true;
      }
      if (str === 'w') {
        const message = [...view.messages].reverse().find(item => item.role === 3 && Number(item.msg_id) > 0);
        if (!message) { this.message = '历史回复缺少网页导出所需 msg_id'; return true; }
        return this.operation(async () => {
          const url = await this.features.exportAssistantMessage(message.msg_id);
          this.openExternal(url);
          this.message = '已请求系统浏览器打开 Word 导出';
        });
      }
      if (key.name === 'up' || str === 'k') view.scroll = Math.max(0, view.scroll - 1);
      else if (key.name === 'down' || str === 'j') view.scroll += 1;
      return true;
    }
    const rows = this.features.assistantHistory || [];
    if (key.name === 'escape' || str === 'b') { this.assistantHistoryView = null; this.message = '返回 AI 助手目录'; return true; }
    if (str === 'n') {
      const chat = rows[view.index];
      if (!chat?.chat_id) { this.message = '请选择要续写的会话'; return true; }
      return this.operation(async () => {
        const messages = await this.features.loadAssistantHistoryMessages(chat.chat_id);
        const bookInfo = messages.find(message => message.extra_info?.book_info && typeof message.extra_info.book_info === 'object' && !Array.isArray(message.extra_info.book_info))?.extra_info.book_info || null;
        if (BOOK_ASSISTANT_IDS.has(Number(view.assistant.assistant_id)) && !bookInfo) throw new Error('历史消息缺少网页教材上下文 book_info，不能安全续写');
        this.assistantHistoryView = { assistant: view.assistant, chat, chatId: chat.chat_id, messages, bookInfo, compose: true, scroll: 0, running: false, completed: false, saved: false, resources: [], resourceIndex: 0 };
        this.message = `续写「${chat.title || chat.chat_id}」· s 输入问题`;
      });
    }
    if (key.name === 'up' || str === 'k') view.index = Math.max(0, view.index - 1);
    else if (key.name === 'down' || str === 'j') view.index = Math.min(Math.max(0, rows.length - 1), view.index + 1);
    else if (str === 'r') return this.operation(async () => { await this.features.loadAssistantHistory({ assistantId: view.assistant.assistant_id }); view.index = 0; this.message = `会话 ${this.features.assistantHistory.length} 条 · 已刷新`; });
    else if (key.name === 'right' || str === ']') {
      if (!this.features.assistantHistoryHasMore || !rows.length) { this.message = '没有更多会话'; return true; }
      const cursor = rows.at(-1).chat_id;
      return this.operation(async () => { await this.features.loadAssistantHistory({ assistantId: view.assistant.assistant_id, cursor }); this.message = `会话 ${this.features.assistantHistory.length} 条${this.features.assistantHistoryHasMore ? ' · ] 更多' : ''}`; });
    } else if (key.name === 'return' || key.name === 'enter') {
      const chat = rows[view.index];
      if (!chat) { this.message = '请先选择会话'; return true; }
      return this.operation(async () => { view.messages = await this.features.loadAssistantHistoryMessages(chat.chat_id); view.chat = chat; view.scroll = 0; this.message = `「${chat.title || chat.chat_id}」历史 ${view.messages.length} 条 · 只读`; });
    } else if (str === 'e') {
      const chat = rows[view.index];
      if (!chat) { this.message = '请先选择会话'; return true; }
      if (this.features.assistantHistoryWriteUncertain) { this.message = '上次会话写入结果未知，请先到网页核对'; return true; }
      this.assistantHistoryTitleInput = chat.title || '';
      this.message = '输入新标题 · Enter 进入确认 · Esc 取消';
    } else if (str === 'd') {
      const chat = rows[view.index];
      if (!chat) { this.message = '请先选择会话'; return true; }
      if (this.features.assistantHistoryWriteUncertain) { this.message = '上次会话写入结果未知，请先到网页核对'; return true; }
      this.confirmAction = { type: 'assistant-chat-delete', chat };
      this.message = `确认删除会话「${chat.title || chat.chat_id}」？此操作不可恢复，按 y 执行 / n 取消`;
    }
    return true;
  }

  handleTeachingTool(str, key = {}) {
    const view = this.teachingToolView;
    if (!view) return true;
    if (key.name === 'escape') { this.teachingToolView = null; this.message = '已退出 AI 教学工具'; return true; }
    if (view.result) {
      if (str === 'o') { this.openExternal(view.result.html); this.message = '已请求系统浏览器打开 AI 生成页面；若未打开可按 c 复制'; }
      else if (str === 'c') { this.copyText(view.result.html); this.message = '已复制 AI 生成页面链接'; }
      return true;
    }
    if (key.name === 'up' || str === 'k') view.index = Math.max(0, view.index - 1);
    else if (key.name === 'down' || str === 'j') view.index = Math.min((view.step === 'mode' ? view.modes.length : view.fields.length) - 1, view.index + 1);
    else if (key.name === 'tab') view.index = (view.index + 1) % view.fields.length;
    else if (key.name === 'backspace') {
      if (view.step === 'form') {
        const field = view.fields[view.index];
        if (field === 'pairs') view.pairs[view.pairIndex][view.pairField] = [...view.pairs[view.pairIndex][view.pairField]].slice(0, -1).join('');
        else view[field] = [...view[field]].slice(0, -1).join('');
      }
    } else if (view.step === 'mode' && (key.name === 'return' || key.name === 'enter')) {
      const assistantId = view.modes[view.index];
      Object.assign(view, { step: 'form', assistantId, index: 0, pairs: Array.from({ length: assistantId === 46 ? 2 : 3 }, () => ['', '']), pairIndex: 0, pairField: 0, rule: '', fields: assistantId === 46 ? ['pairs', 'rule'] : ['pairs', 'generate'] });
      this.message = '词条字段用左右选择列、Enter换行；Enter最后一字段预览并确认生成';
    } else if (view.step === 'form') {
      if (key.name === 'left' || key.name === 'right') {
        if (view.fields[view.index] === 'pairs') view.pairField = key.name === 'left' ? 0 : 1;
      } else if (key.name === 'return' || key.name === 'enter') {
        const field = view.fields[view.index];
        if (field === 'pairs' && view.pairIndex < view.pairs.length - 1) view.pairIndex++;
        else if (field === 'pairs' && view.index < view.fields.length - 1) view.index++;
        else if (view.index < view.fields.length - 1) view.index++;
        else {
          const cleanPairs = view.pairs.map(pair => pair.map(value => value.trim())).filter(pair => pair[0] || pair[1]);
          const params = view.assistantId === 46
            ? { q_list: cleanPairs.map(pair => pair[0]), ans_list: cleanPairs.map(pair => pair[1]), rule: view.rule.trim() }
            : { en: cleanPairs.map(pair => pair[0]), cn: cleanPairs.map(pair => pair[1]) };
          if (cleanPairs.some(pair => !pair[0] || !pair[1]) || (view.assistantId === 46 && !view.rule.trim())) { this.message = '每组两侧内容和匹配规则均需填写'; return true; }
          const prompt = view.assistantId === 46
            ? `1、问题项：${cleanPairs.map(pair => pair[0]).join('，')}<br>2、匹配项：${cleanPairs.map(pair => pair[1]).join('，')}<br>3、匹配规则：${view.rule.trim()}`
            : `单词列表：<br>${cleanPairs.map(pair => `${pair[0]}-${pair[1]}`).join('<br>')}`;
          const payload = { assistantId: view.assistantId, prompt, params };
          this.confirmAction = { type: 'teaching-tool-generate', view: { ...view }, payload };
          this.message = `确认调用 AI 生成「${view.names[view.assistantId]}」HTML？会创建服务端会话；按 y 生成 / n 取消`;
        }
      } else if (str && [...str].length === 1 && !/[\x00-\x1f\x7f]/.test(str)) {
        const field = view.fields[view.index];
        if (field === 'pairs') {
          const pair = view.pairs[view.pairIndex];
          if (pair[view.pairField].length < 60) pair[view.pairField] += str;
        } else if (view[field].length < 240) view[field] += str;
      }
    }
    return true;
  }

  async startAssistantCompletion(view, prompt) {
    const assistantId = Number(view.assistant.assistant_id);
    if (BOOK_ASSISTANT_IDS.has(assistantId) && (!view.bookInfo || typeof view.bookInfo !== 'object' || Array.isArray(view.bookInfo))) { this.message = '教辅助手缺少历史消息中的网页教材上下文，未发起对话'; return; }
    const previous = [...view.messages].reverse().find(message => message.role === 3);
    const resources = [...(Array.isArray(view.initialResources) ? view.initialResources : []), ...(Array.isArray(view.resources) ? view.resources.filter(item => !item.uploadFail) : [])];
    view.initialResources = [];
    view.resources = [];
    view.resourceIndex = 0;
    const userMessage = { role: 2, content: prompt, reasoning_content: '', res_list: resources };
    const answer = { role: 3, content: '', reasoning_content: '', references: [], previous_response_id: '', chat_id: 0, complete: false, saved: false };
    view.messages.push(userMessage, answer);
    view.running = true;
    view.completed = false;
    view.scroll = 0;
    this.assistantStreamController = new AbortController();
    this.message = 'AI 正在生成 · x 停止';
    this.onChange();
    try {
      await this.features.streamAssistantCompletion({
        assistantId,
        chatId: Number(view.chatId) || 0,
        content: prompt,
        resources,
        previousResponseId: previous?.previous_response_id || '',
        bookInfo: view.bookInfo,
        signal: this.assistantStreamController.signal,
        onEvent: event => {
          if (event.event === 'error') throw new Error(event.data || 'AI 服务返回错误');
          if (event.data === '[DONE]') { answer.complete = true; return; }
          let data;
          try { data = JSON.parse(event.data); } catch { throw new Error('AI 流事件不是有效 JSON'); }
          if (data.reasoning_content) answer.reasoning_content += String(data.reasoning_content);
          if (data.content) answer.content += String(data.content);
          if (data.msg_id) answer.msg_id = Number(data.msg_id) || 0;
          if (data.chat_id) { answer.chat_id = Number(data.chat_id) || 0; view.chatId = answer.chat_id; }
          if (data.p_r_id) answer.previous_response_id = String(data.p_r_id);
          if (Array.isArray(data.references)) answer.references = data.references;
          this.message = 'AI 正在生成 · x 停止';
          this.onChange();
        },
      });
      if (!answer.complete) throw new Error('AI 流结束但未收到 [DONE]，回复未保存');
      if (!answer.chat_id && !view.chatId) throw new Error('AI 流未返回 chat_id，回复未保存');
      view.chatId = answer.chat_id || view.chatId;
      view.completed = true;
      this.message = 'AI 回复已完成 · 按 x 确认保存';
    } catch (error) {
      answer.complete = false;
      view.completed = false;
      this.message = error?.name === 'AbortError' ? 'AI 生成已中断 · 回复未保存' : `AI 生成未完成 · ${error.message || '请到网页核对'} · 未保存`;
    } finally {
      view.running = false;
      this.assistantStreamController = null;
      this.onChange();
    }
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
    if (this.features.rosterWriteUncertain && !['escape', 'b'].includes(str) && key.name !== 'escape') {
      this.message = '上次班级或学生管理写入结果未知，请先到网页核对；本机已锁定所有名册写入';
      return true;
    }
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
        const targetClassName = state.classes.find(row => Number(row.id) === Number(state.classId))?.name || `班级 ${state.classId}`;
        this.confirmAction = { type: 'roster-student-add', classId: state.classId, name: state.studentName, username: state.studentUsername, force: false, targetClassName };
        this.message = `确认将学生「${state.studentName}」账号 ${state.studentUsername} 加入「${targetClassName}」？按 y 确认 / n 取消`;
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
      if (this.features.rosterLabelWriteUncertain) { this.message = '上次学生标签保存结果未知，请先到网页核对'; return true; }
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
    if (this.taskReplacementPicker) return this.handleTaskReplacementPicker(str, key);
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
      if (str === 'r') return this.openTaskReplacementPicker(edit);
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

  openTaskReplacementPicker(edit = this.taskEdit) {
    const index = Math.max(0, Math.min(edit?.contentCursor || 0, (edit?.resources?.length || 1) - 1));
    const item = edit?.resources?.[index];
    if (!edit?.catalogId || !item || Number(item.resource_type) !== 1 || !Number(item.resource_id)) {
      this.message = '替换仅适用于有章节目录的习题';
      return true;
    }
    this.taskReplacementPicker = { index: 0, items: [], loading: true, resourceIndex: index, original: structuredClone(item) };
    return this.operation(async () => {
      const picker = this.taskReplacementPicker;
      if (!picker) return;
      picker.items = await this.features.loadQuestionReplacementCandidates({
        questionId: item.resource_id, catalogId: edit.catalogId,
        excludeQuestionIds: edit.resources.filter(resource => Number(resource.resource_type) === 1).map(resource => Number(resource.resource_id)),
      });
      picker.loading = false;
      this.message = `找到 ${picker.items.length} 道可替换习题`;
    });
  }

  async handleTaskReplacementPicker(str, key = {}) {
    const picker = this.taskReplacementPicker;
    if (!picker) return true;
    if (key.name === 'escape') { this.taskReplacementPicker = null; this.message = '已取消替换'; return true; }
    if (key.name === 'up' || str === 'k') picker.index = Math.max(0, picker.index - 1);
    else if (key.name === 'down' || str === 'j') picker.index = Math.min(Math.max(0, picker.items.length - 1), picker.index + 1);
    else if (key.name === 'return' || key.name === 'enter') {
      const candidate = picker.items[picker.index];
      if (!candidate) return true;
      return this.operation(async () => {
        const replacementId = Number(candidate.id);
        if (!Number.isSafeInteger(replacementId) || replacementId <= 0) throw new Error('候选题目 ID 无效');
        const [detail] = await this.features.loadQuestionAskLists([replacementId]);
        if (!detail || Number(detail.id) !== replacementId || !Array.isArray(detail.ask_list)) throw new Error('候选题目详情与所选题目不匹配');
        const original = picker.original;
        const oldAsks = new Map((original.ask_list || []).filter(ask => Number(ask.ask_id) > 0).map(ask => [Number(ask.ask_id), ask]));
        const asks = detail.ask_list.map(ask => {
          const askId = Number(ask.ask_id ?? ask.id) || 0;
          if (!askId) throw new Error('候选题目包含无效小问 ID');
          const prior = oldAsks.get(askId);
          return { ask_id: askId, score: prior?.score ?? '', fill_score: prior?.fill_score ? [...prior.fill_score] : [], score_status: prior?.score_status ?? false };
        });
        const next = { ...original, resource_id: replacementId, resource_type: 1, name: candidate.content || candidate.name || candidate.display_name || '', ask_list: asks };
        for (const field of ['lineCount', 'lineType', 'q_no', 'score', 'expand']) if (original[field] !== undefined) next[field] = original[field];
        const idx = picker.resourceIndex;
        if (this.taskEdit?.resources?.[idx]?.resource_id !== original.resource_id) throw new Error('题目列表已变化，请重新选择');
        this.taskEdit.resources[idx] = next;
        this.taskReplacementPicker = null;
        this.message = `已将题目替换为 ${replacementId}`;
      });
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
        this.taskDetailScroll = 0;
        this.message = `作业「${row.name}」详情已读取 · p 发布 · Esc 返回`;
      });
    }
    if (str === 'n') return this.openTaskEditor(null);
    if (str === 'e') {
      if (!row) { this.message = '请先选择作业'; return true; }
      // 网页“修改”仅在未发布时出现；已发布作业仍可编辑，服务端按 tea_rs_id 回填。
      return this.openTaskEditor(row);
    }
    if (str === 'P') {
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
    if (str === 'p') return this.openPublishPicker(row, 'task');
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

  closePaperScanner() {
    const socket = this.paperScannerSocket;
    this.paperScannerSocket = null;
    this.paperScannerSession = null;
    this.confirmAction = this.confirmAction?.type === 'paper-scan-image-register' ? null : this.confirmAction;
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, 'user stopped');
  }

  closeExamScanner() {
    this.examScanner?.close();
    this.examScanner = null;
    if (this.examScan?.directory) rm(this.examScan.directory, { recursive: true, force: true }).catch(() => {});
    this.examScan = null;
  }

  async connectExamScanner(frame) {
    if (!this.live) throw new Error('测试模式不能连接考试扫描仪');
    if (this.examScanner || this.examScan) throw new Error('考试扫描会话已存在，请先结束当前批次');
    const directory = await mkdtemp(path.join(os.tmpdir(), '5g-exam-scan-'));
    this.examScan = { directory, images: [], pendingWrites: [], phase: 'connecting', frame, uncertain: false };
    const scanner = this.examScannerFactory({ onEvent: event => this.handleExamScannerEvent(event) });
    this.examScanner = scanner;
    try {
      await scanner.connect('');
      this.examScan.phase = 'device';
      this.message = scanner.deviceNames.length ? `扫描服务已连接 · 找到 ${scanner.deviceNames.length} 台设备 · 按 ↑↓ 选择、Enter 连接` : '扫描服务已连接，但未发现扫描仪';
      this.onChange();
    } catch (error) {
      this.closeExamScanner();
      throw error;
    }
  }

  async prepareExamScan(frame) {
    const room = frame.room;
    const rows = frame.rows || [];
    const candidates = rows.filter(row => ['', 'failed'].includes(row.subStatus));
    if (!this.live || !frame.subject?.canViewIntake || !candidates.length || rows.some(row => ['done', 'recognizing'].includes(row.subStatus))) throw new Error('当前考场无可扫描的待收录考生，或存在进行中的/已完成答题卡');
    const counts = new Set(candidates.map(row => row.total));
    if (counts.size !== 1 || [...counts][0] < 2 || [...counts][0] % 2 !== 0) throw new Error('待收录考生答题卡页数不一致，或未配置为至少两张偶数页');
    if (this.features.examIntakeWriteLocks.has(`${frame.subject.id}:${room.planId}:${room.id}`)) throw new Error('该考场扫描提交结果尚待网页核对');
    this.confirmAction = { type: 'exam-scan-connect', frame };
    this.message = `即将连接本机考试扫描仪（${candidates.length} 名待录考生 · 每人 ${[...counts][0]} 页）；此步骤不提交数据。按 y 连接 / n 取消`;
    return true;
  }

  async submitExamIntakeScan(action) {
    const { frame, scan } = action;
    if (this.examScan !== scan || scan.phase !== 'uploaded') throw new Error('扫描批次已失效，未提交');
    const features = this.features;
    const isCurrent = () => this.features === features && this.page === 'browse' && this.browsePage === 'current-exams' && this.currentExamFrames.at(-1) === frame;
    const scope = { uid: Number(this.store.client.uid), examId: frame.exam.id, subjectId: frame.subject.id, planId: frame.room.planId, roomId: frame.room.id };
    let batchId;
    try {
      batchId = await features.collectCurrentExamIntake(frame.subject, frame.room, scan.upload, isCurrent, async () => {
        await saveIntakeBatch(scope, { id: 'pending', roomName: frame.room.name, totalPages: scan.upload.totalPages, status: 'unknown' });
      });
      await saveIntakeBatch(scope, { id: batchId, roomName: frame.room.name, totalPages: scan.upload.totalPages, status: 'pending' });
    } catch (error) {
      const lockKey = `${frame.subject.id}:${frame.room.planId}:${frame.room.id}`;
      const uncertain = features.examIntakeWriteUncertain.has(lockKey);
      if (!batchId && !uncertain) {
        features.examIntakeWriteLocks.delete(lockKey);
        await removePendingIntakeBatch(scope).catch(() => {});
      }
      this.message = batchId ? `服务器已返回批次 ${batchId}，但本地持久化失败；该考场已锁定，请先在网页核对` : uncertain ? '收录请求结果未知；考场已在本机持久锁定，请到网页核对，不要重复提交' : '收录未提交；可修正问题后重新扫描';
      throw error;
    }
    this.closeExamScanner();
    try {
      frame.rows = await features.loadCurrentExamIntakeStudents(frame.subject, frame.room);
      this.currentExamFrames.at(-2).rows = await features.loadCurrentExamIntakeRooms(frame.subject);
      this.message = `考试答题卡收录已提交 · 批次 ${batchId} · 按 f 刷新识别状态`;
    } catch {
      this.message = `考试答题卡收录已提交 · 批次 ${batchId} 已保存；名单刷新失败，按 r 核对，不要重扫`;
    }
    return true;
  }

  async refreshExamIntakeBatches(frame) {
    const scope = { uid: Number(this.store.client.uid), examId: frame.exam.id, subjectId: frame.subject.id, planId: frame.room.planId, roomId: frame.room.id };
    const batches = await loadIntakeBatches(scope);
    if (!batches.length) { this.message = '当前考场没有本机记录的扫描批次'; return true; }
    const liveBatches = batches.filter(batch => !['done', 'partial', 'failed'].includes(batch.status));
    const details = [];
    const updated = await Promise.all(liveBatches.map(async batch => {
      const result = await this.features.refreshCurrentExamIntakeBatch(frame.subject, batch.id);
      details.push(...result.errors.slice(0, 3).map(error => `批次 ${batch.id}${error.studentId ? ` 学生 ${error.studentId}` : ''}：${error.reason || '识别异常'}`));
      const done = result.students.filter(row => row.status === 'done').length;
      const recognizing = result.students.filter(row => row.status === 'recognizing').length;
      const failed = result.students.filter(row => row.status === 'failed').length;
      return saveIntakeBatch(scope, { ...batch, status: result.status || 'processing', refreshedAt: new Date().toISOString(), done, recognizing, failed, errorCount: result.errors.length });
    }));
    if (updated.length && updated.every(batch => ['done', 'partial', 'failed'].includes(batch.status))) this.features.examIntakeWriteLocks.delete(`${frame.subject.id}:${frame.room.planId}:${frame.room.id}`);
    const students = await this.features.loadCurrentExamIntakeStudents(frame.subject, frame.room);
    frame.rows = students;
    this.message = `批次刷新 ${updated.length} 个 · ${updated.map(batch => `#${batch.id} ${batch.status} 完成${batch.done}/识别中${batch.recognizing}/失败${batch.failed} · 错误${batch.errorCount}`).join('；')}${details.length ? ` · ${details.join('；')}` : ''}`;
    return true;
  }

  handleExamScannerEvent(event) {
    const scan = this.examScan;
    if (!scan) return;
    if (event.func === 'disconnected') {
      scan.phase = 'error';
      this.message = `考试扫描仪连接中断：${String(event.err_info || '未知错误').slice(0, 140)}；当前批次不自动重试`;
      this.onChange();
      return;
    }
    if (scan.phase !== 'scanning') return;
    if ((event.ret != null && event.ret !== 0) || event.func === 'scan_info' && event.is_error) {
      scan.phase = 'error';
      this.examScanner?.close();
      this.message = `扫描失败：${String(event.err_info || event.info || '设备错误').slice(0, 140)}；请检查设备后重新打开收录页面`;
    } else if (event.func === 'scan_image') {
      try {
        if (scan.images.length >= 200) throw new Error('考试扫描图片最多支持 200 页');
        const image = decodeScanImage(event, scan.images.length);
        const imagePath = path.join(scan.directory, `${image.index}${image.extension}`);
        const write = writeFile(imagePath, image.buffer, { flag: 'wx', mode: 0o600 }).then(() => {
          if (this.examScan !== scan) return;
          scan.images.push({ ...image, filePath: imagePath });
          this.message = `正在扫描 · 已接收 ${scan.images.length} 张 · 自动批改关闭`;
          this.onChange();
        }).catch(error => {
          if (this.examScan !== scan) return;
          scan.phase = 'error';
          this.examScanner?.close();
          this.message = `无法安全保存扫描图片：${error.message}`;
          this.onChange();
        });
        scan.pendingWrites.push(write);
      } catch (error) {
        scan.phase = 'error';
        this.examScanner?.close();
        this.message = `扫描图片无效：${error.message}`;
      }
    } else if (event.func === 'scan_end') {
      scan.phase = 'packing';
      this.packageExamScan(scan).catch(error => {
        if (this.examScan !== scan) return;
        scan.phase = 'error';
        scan.recoverable = Boolean(error.recoverable);
        this.message = `考试扫描打包/上传失败：${error.message}；未提交收录`;
        this.onChange();
      });
    }
    this.onChange();
  }

  async packageExamScan(scan) {
    const { readExamScanImages, uploadExamScanZip } = require('./oss-upload');
    await Promise.all(scan.pendingWrites);
    if (this.examScan !== scan || scan.phase !== 'packing') throw new Error('扫描批次已中断');
    const paths = scan.images.map(image => image.filePath);
    const packed = await readExamScanImages(paths);
    const scannerZip = await this.examScanner.makeScanZip(paths);
    const bytes = Buffer.from(scannerZip.base64.replace(/^data:[^,]*;base64,/i, '').replace(/\s/g, ''), 'base64');
    if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('扫描仪生成的内容不是有效 ZIP');
    const JSZip = require('jszip');
    const [actual, expected] = await Promise.all([JSZip.loadAsync(bytes), JSZip.loadAsync(packed.buffer)]);
    const actualFiles = Object.keys(actual.files).filter(name => !actual.files[name].dir);
    const expectedFiles = Object.keys(expected.files).filter(name => !expected.files[name].dir);
    if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) throw new Error('扫描 ZIP 页数、命名或顺序与本批不符');
    for (const name of expectedFiles) if (!(await actual.file(name).async('nodebuffer')).equals(await expected.file(name).async('nodebuffer'))) throw new Error('扫描 ZIP 图片内容与本批不符');
    const uploadPath = String(process.env.EXAM_SCAN_PATH || 'exam/scanner').trim().replace(/\/+$/, '');
    if (!uploadPath || uploadPath.startsWith('/') || uploadPath.split('/').some(part => !part || part === '.' || part === '..') || /[\\\u0000-\u001f]/.test(uploadPath)) throw new Error('EXAM_SCAN_PATH 无效，请配置与网页相同的 OSS 目录');
    const credentials = await this.features.client.request('/public/get_oss_token/', { publicApi: true, params: { type: 1 } });
    const uploaded = await uploadExamScanZip(credentials, bytes, {
      uploadPath, clientFactory: options => new (require('ali-oss'))(options),
    });
    scan.upload = { url: uploaded.url, totalPages: packed.totalPages };
    scan.phase = 'uploaded';
    this.confirmAction = { type: 'exam-scan-collect', frame: scan.frame, scan };
    this.message = `扫描 ZIP 已上传 · ${packed.totalPages} 页 · ${scan.frame.rows.filter(row => ['', 'failed'].includes(row.subStatus)).length} 名待收考生；按 y 创建识别批次 / n 放弃（OSS 文件不会自动删除）`;
    this.onChange();
  }

  startPaperScanner({ objectId, classId }) {
    if (this.paperScannerSocket || this.paperScannerSession) { this.message = '扫描连接已存在；请先停止后再操作'; return true; }
    if (this.paperScannerUncertain) { this.message = '此前扫描登记结果未知；请先到网页核对，不可继续连接'; return true; }
    const identifier = `upload_${Date.now()}_${Math.floor(10000 + Math.random() * 90000)}`;
    let socket;
    try {
      socket = this.paperScannerWebSocketFactory('ws://localhost:9000/ws?role=web_5g', { handshakeTimeout: 5000 });
    } catch (error) {
      this.message = `无法连接本机扫描服务：${String(error?.message || '连接失败').slice(0, 120)}`;
      return true;
    }
    this.paperScannerSocket = socket;
    this.paperScannerSession = { objectId, classId, identifier, status: 'connecting', received: 0, registered: 0, pendingImage: null, uploadFinished: false };
    this.paperScanLastIdentifier = identifier;
    this.paperScanLastContext = { objectId: Number(objectId), classId: Number(classId) };
    this.message = `正在连接本机扫描服务 · 批次 ${identifier} · 未登记任何图片`;
    const connectTimer = setTimeout(() => fail('本机扫描服务连接超时；未登记图片'), 7000);
    connectTimer.unref?.();
    const fail = message => {
      if (this.paperScannerSocket !== socket) return;
      clearTimeout(connectTimer);
      this.message = message;
      this.closePaperScanner();
      this.onChange();
    };
    socket.on('open', () => {
      if (this.paperScannerSession) this.paperScannerSession.status = 'waiting';
      this.message = `WebSocket 已连接，等待扫描服务确认 · 批次 ${identifier}`;
      this.onChange();
    });
    socket.on('message', raw => {
      if (this.paperScannerSocket !== socket || !this.paperScannerSession) return;
      let event;
      try { event = JSON.parse(String(raw)); } catch { fail('扫描服务返回无效 JSON，连接已关闭'); return; }
      if (event?.type === 'connected') {
        clearTimeout(connectTimer);
        if (event.ok !== true) { fail(`扫描服务拒绝连接：${String(event.error || '未知原因').slice(0, 160)}`); return; }
        this.paperScannerSession.status = 'ready';
        this.message = `扫描服务就绪 · ${identifier} · 自动批改关闭 · 每张图片确认登记`;
      } else if (event?.type === 'new_image') {
        const session = this.paperScannerSession;
        if (session.uploadFinished) { this.message = '扫描批次已结束，忽略后续图片'; this.onChange(); return; }
        if (session.status !== 'ready') { this.message = '扫描服务在确认连接前推送图片，已忽略'; this.onChange(); return; }
        const urlText = String(event.url || '');
        const imageUrl = parseSafeExternalUrl(urlText);
        const imageHost = imageUrl?.hostname;
        if (!imageUrl) {
          this.message = '忽略无效或不安全的扫描图片 URL'; this.onChange(); return;
        }
        if (session.pendingImage) { this.message = '已有一张扫描图片等待确认；后续图片已忽略，请先处理当前项'; this.onChange(); return; }
        session.received += 1;
        session.pendingImage = { url: urlText, host: imageHost, index: session.received };
        this.confirmAction = { type: 'paper-scan-image-register', objectId, classId, identifier, image: session.pendingImage };
        this.message = `扫描到第 ${session.received} 张图片（${imageUrl.hostname}）；确认登记到作业 ${objectId} / 班级 ${classId}？自动批改关闭。按 y 登记 / n 跳过`;
      } else if (event?.type === 'upload_finish') {
        this.paperScannerSession.uploadFinished = true;
        this.message = `扫描服务已报告传输结束 · 已登记 ${this.paperScannerSession.registered} 张，跳过 ${this.paperScannerSession.received - this.paperScannerSession.registered} 张`;
      }
      this.onChange();
    });
    socket.on('error', error => fail(`扫描 WebSocket 错误：${String(error?.message || '连接失败').slice(0, 120)}`));
    socket.on('close', () => {
      if (this.paperScannerSocket === socket) {
        const registered = this.paperScannerSession?.registered || 0;
        this.paperScannerSocket = null;
        this.paperScannerSession = null;
        this.confirmAction = this.confirmAction?.type === 'paper-scan-image-register' ? null : this.confirmAction;
        this.message = `扫描连接已关闭 · 已登记 ${registered} 张；结果请在网页核对`;
        this.onChange();
      }
    });
    return true;
  }

  handleTaskDetail(str, key = {}) {
    const view = this.taskDetail;
    if (this.paperScannerSession) {
      if (key.name === 'escape' || str === 'q') {
        this.closePaperScanner();
        this.message = '扫描接收已停止；已登记图片需在网页核对';
        return true;
      }
      if (this.confirmAction?.type === 'paper-scan-image-register') return true;
      return true;
    }
    if (this.paperScanAnswerEdit) {
      const edit = this.paperScanAnswerEdit;
      if (key.name === 'escape') { this.paperScanAnswerEdit = null; this.message = '已取消扫描答案编辑'; }
      else if (key.name === 'backspace') edit.value = edit.value.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') {
        const answer = this.paperScanDetail?.user_answer?.[edit.index];
        if (!answer || !answer.q_id || typeof answer.user_answer !== 'string') { this.paperScanAnswerEdit = null; this.message = '题目答案结构已变化，未提交'; return true; }
        const answers = this.paperScanDetail.user_answer.map(item => ({ ...item }));
        answers[edit.index].user_answer = edit.value;
        const params = { objectId: view.row.rs_id, classId: view.row.class_id, studentId: Number(this.paperScanDetail.user_id), answers };
        this.paperScanAnswerEdit = null;
        this.confirmAction = { type: 'paper-scan-answer-save', params };
        this.message = `确认保存学生 ${params.studentId} 共 ${answers.length} 题作答？仅修改第 ${edit.index + 1} 题文本，按 y 提交 / n 取消`;
      } else if (key.name === 'space') edit.value += ' ';
      else if (str && [...str].length === 1 && !/[\x00-\x1f\x7f]/.test(str) && edit.value.length < 2000) edit.value += str;
      return true;
    }
    if (this.paperScanImagePathInput !== null) {
      if (key.name === 'escape') { this.paperScanImagePathInput = null; this.message = '已取消扫描图片替换'; }
      else if (key.name === 'backspace') this.paperScanImagePathInput = this.paperScanImagePathInput.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') {
        const filePath = this.paperScanImagePathInput.trim();
        this.paperScanImagePathInput = null;
        if (!filePath) { this.message = '图片路径为空，已取消'; return true; }
        return this.operation(async () => {
          const answer = this.paperScanDetail?.user_answer?.[this.paperScanAnswerIndex || 0];
          if (!answer?.q_id || !Array.isArray(answer.ask_list) || !answer.ask_list.some(ask => Number(ask.display) === 6)) throw new Error('当前题目没有网页确认的图片作答结构');
          const imageUrl = await this.features.uploadPaperScanAnswerImage(filePath);
          const answers = this.paperScanDetail.user_answer.map(item => ({ ...item }));
          const question = answers[this.paperScanAnswerIndex || 0];
          const askIndex = Math.max(0, Math.min((question.ask_list || []).length - 1, Number(this.paperScanAskIndex) || 0));
          question.ask_list[askIndex] = { ...question.ask_list[askIndex], user_answer: imageUrl };
          const params = { objectId: view.row.rs_id, classId: view.row.class_id, studentId: Number(this.paperScanDetail.user_id), answers };
          this.confirmAction = { type: 'paper-scan-answer-save', params };
          this.message = `图片已上传 OSS；确认替换学生 ${params.studentId} 第 ${Number(this.paperScanAnswerIndex || 0) + 1} 题第 ${askIndex + 1} 小问并保存 ${answers.length} 题？按 y 提交 / n 取消`;
        });
      } else if (key.name === 'space') this.paperScanImagePathInput += ' ';
      else if (str && [...str].length === 1 && !/[\x00-\x1f\x7f]/.test(str) && this.paperScanImagePathInput.length < 1024) this.paperScanImagePathInput += str;
      return true;
    }
    if (this.paperScanScoreEdit) {
      const edit = this.paperScanScoreEdit;
      if (key.name === 'escape') { this.paperScanScoreEdit = null; this.message = '已取消扫描评分编辑'; }
      else if (key.name === 'backspace') edit.value = edit.value.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') {
        const answers = this.paperScanDetail?.user_answer;
        const question = answers?.[edit.questionIndex];
        const ask = question?.ask_list?.[edit.askIndex];
        if (!ask || (edit.rate ? ask.score != null && ask.score !== '' : String(ask.score ?? '') !== edit.maxScore || !Object.hasOwn(ask, 'user_score'))) { this.paperScanScoreEdit = null; this.message = '评分结构已变化或不完整，未提交'; return true; }
        const parsed = edit.value === '' ? 0 : Number(edit.value);
        if (!Number.isFinite(parsed)) { this.message = '请输入有效数字，范围从 0 到满分'; return true; }
        const bounded = Math.min(Number(edit.maxScore), Math.max(0, parsed));
        const updated = answers.map(item => ({ ...item, ask_list: Array.isArray(item.ask_list) ? item.ask_list.map(part => ({ ...part })) : item.ask_list }));
        const target = updated[edit.questionIndex].ask_list[edit.askIndex];
        if (edit.rate) target.scoring_rate = String(bounded);
        else target.user_score = String(bounded);
        target.status = bounded >= Number(edit.maxScore) ? 1 : bounded <= 0 ? 2 : 3;
        const params = { objectId: view.row.rs_id, classId: view.row.class_id, studentId: Number(this.paperScanDetail.user_id), answers: updated };
        this.paperScanScoreEdit = null;
        this.confirmAction = { type: 'paper-scan-answer-save', params };
        this.message = `确认保存学生 ${params.studentId} 共 ${updated.length} 题作答及评分？只修改第 ${edit.questionIndex + 1} 题第 ${edit.askIndex + 1} 小问评分，按 y 提交 / n 取消`;
      } else if (str && /^[0-9.]$/.test(str) && edit.value.length < 16) {
        if (!edit.changed) { edit.value = ''; edit.changed = true; }
        if (str !== '.' || !edit.value.includes('.')) edit.value += str;
      }
      return true;
    }
    if (this.paperPdfPathInput !== null) {
      if (key.name === 'escape') { this.paperPdfPathInput = null; this.paperPdfDownloadUrl = null; this.message = '已取消 PDF 下载；服务端生成任务可能已创建'; }
      else if (key.name === 'backspace') this.paperPdfPathInput = this.paperPdfPathInput.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') {
        const filePath = this.paperPdfPathInput.trim(); this.paperPdfPathInput = null;
        return this.operation(async () => {
          const result = await this.features.downloadTaskPaperPdf(this.paperPdfDownloadUrl, filePath);
          this.paperPdfDownloadUrl = null;
          this.message = `PDF 已保存：${result.filePath}（${result.size} 字节）`;
        });
      } else if (key.name === 'space') this.paperPdfPathInput += ' ';
      else if (str && str.length === 1 && !/[\x00-\x1f\x7f]/.test(str) && this.paperPdfPathInput.length < 1024) this.paperPdfPathInput += str;
      return true;
    }
    if (!view) return true;
    if (this.paperScanIdentifierInput !== null) {
      if (key.name === 'escape') { this.paperScanIdentifierInput = null; this.message = '已取消扫描标识输入'; }
      else if (key.name === 'backspace') this.paperScanIdentifierInput = this.paperScanIdentifierInput.slice(0, -1);
      else if (key.name === 'return' || key.name === 'enter') {
        const identifier = this.paperScanIdentifierInput;
        this.paperScanIdentifierInput = null;
        return this.operation(async () => {
          this.paperScanBatch = await this.features.loadPaperScanBatch({ objectId: view.row.rs_id, classId: view.row.class_id, identifier });
          this.paperScanBatchView = true;
          this.paperScanBatchIdentifier = identifier;
          this.paperScanLastIdentifier = identifier;
          this.paperScanLastContext = { objectId: Number(view.row.rs_id), classId: Number(view.row.class_id) };
          this.paperScanAssignments = new Map();
          this.paperScanAssignConfirmScroll = 0;
          this.message = `扫描进度 ${this.paperScanBatch.parsed_num} 已解析 · 共 ${this.paperScanBatch.page_num} 页`;
        });
      } else if (str && str.length === 1 && this.paperScanIdentifierInput.length < 100) this.paperScanIdentifierInput += str;
      return true;
    }
    if (this.paperScanDetail) {
      if (key.name === 'escape' || str === 'b') { this.paperScanDetail = null; this.paperScanRawDetail = false; this.message = '返回扫描学生名单'; return true; }
      if (str === 'v') { this.paperScanRawDetail = !this.paperScanRawDetail; this.paperScanAnswerIndex = 0; this.message = this.paperScanRawDetail ? '扫描详情原始响应' : '扫描详情字段摘要'; return true; }
      if (!this.paperScanRawDetail && (str === 'c' || str === 'o')) {
        const images = Array.isArray(this.paperScanDetail.img_info) ? [...this.paperScanDetail.img_info].sort((left, right) => Number(left.page) - Number(right.page)) : [];
        const image = images[this.paperScanImageIndex || 0];
        let url;
        try { url = new URL(image?.image_url || image?.url || ''); } catch {}
        if (!url || url.protocol !== 'https:' || url.username || url.password) { this.message = '当前扫描页没有可信 HTTPS 图片链接'; return true; }
        url.search = '';
        url.hash = '';
        if (str === 'c') this.copyText(url.toString(), '已复制当前扫描图片安全链接', '无法复制扫描图片链接，请从脱敏原始详情核对');
        else { this.openExternal(url.toString()); this.message = '已请求系统浏览器打开当前扫描图片；若未打开可按 c 复制'; }
        return true;
      }
      if (!this.paperScanRawDetail && (str === ']' || str === '[')) {
        const asks = this.paperScanDetail.user_answer?.[this.paperScanAnswerIndex || 0]?.ask_list || [];
        if (asks.length) {
          this.paperScanAskIndex = Math.max(0, Math.min(asks.length - 1, (this.paperScanAskIndex || 0) + (str === ']' ? 1 : -1)));
          return true;
        }
        const imageCount = Array.isArray(this.paperScanDetail.img_info) ? this.paperScanDetail.img_info.length : 0;
        if (!imageCount) { this.message = '详情没有扫描图片'; return true; }
        const next = this.paperScanAnswerIndex + (str === ']' ? 1 : -1);
        this.paperScanImageIndex = Math.max(0, Math.min(imageCount - 1, next));
        return true;
      }
      if (!this.paperScanRawDetail && str === 'e') {
        if (this.features.paperScanAnswerWriteUncertain.has(`${Number(view.row.rs_id)}:${Number(view.row.class_id)}:${Number(this.paperScanDetail.user_id)}`) || this.paperScanAnswerVerificationRequired) { this.message = '扫描作答保存待核对，请到网页核对后再继续'; return true; }
        const answers = Array.isArray(this.paperScanDetail.user_answer) ? this.paperScanDetail.user_answer : [];
        const answer = answers[this.paperScanAnswerIndex || 0];
        if (!answer || !answer.q_id || typeof answer.user_answer !== 'string') { this.message = '当前题没有符合已确认结构的文本答案，未进入编辑'; return true; }
        const key = `${Number(view.row.rs_id)}:${Number(view.row.class_id)}:${Number(this.paperScanDetail.user_id)}`;
        if (this.features.paperScanAnswerWrites.has(key)) { this.message = '该学生作答已请求保存，请先到网页核对'; return true; }
        this.paperScanAnswerEdit = { index: this.paperScanAnswerIndex || 0, value: answer.user_answer };
        this.message = '编辑当前题 user_answer 文本 · Enter 复核保存 · Esc 取消';
        return true;
      }
      if (!this.paperScanRawDetail && str === 'i') {
        const key = `${Number(view.row.rs_id)}:${Number(view.row.class_id)}:${Number(this.paperScanDetail.user_id)}`;
        if (this.features.paperScanImageUploadUncertain) { this.message = '上次扫描图片上传结果未知，请到网页核对后再继续'; return true; }
        if (this.features.paperScanAnswerWriteUncertain.has(key) || this.features.paperScanAnswerWrites.has(key) || this.paperScanAnswerVerificationRequired) { this.message = '作答写入待核对，请到网页核对后再替换'; return true; }
        const answer = this.paperScanDetail.user_answer?.[this.paperScanAnswerIndex || 0];
        const ask = answer?.ask_list?.[this.paperScanAskIndex || 0];
        if (!answer?.q_id || Number(ask?.display) !== 6 || typeof ask.user_answer !== 'string') { this.message = '当前小问不是网页标记的图片作答题'; return true; }
        this.paperScanImagePathInput = '';
        this.message = '输入 PNG/JPG 本地路径（≤20MB）上传并确认替换 · Enter继续 · Esc取消';
        return true;
      }
      if (!this.paperScanRawDetail && str === 's') {
        const studentId = Number(this.paperScanDetail.user_id);
        if (!studentId) { this.message = '扫描详情缺少学生 ID'; return true; }
        const key = `${Number(view.row.rs_id)}:${Number(view.row.class_id)}:${studentId}`;
        if (this.features.paperScanAnswerWriteUncertain.has(key) || this.paperScanAnswerVerificationRequired || this.features.paperScanAnswerWrites.has(key)) { this.message = '扫描作答或评分写入待核对，请到网页核对后再继续'; return true; }
        const questions = this.paperScanDetail.user_answer || [];
        const questionIndex = this.paperScanAnswerIndex || 0;
        const asks = questions[questionIndex]?.ask_list || [];
        if (!asks.length) { this.message = '当前题没有网页评分小问结构'; return true; }
        const askIndex = Math.max(0, Math.min(asks.length - 1, Number(this.paperScanAskIndex) || 0));
        const ask = asks[askIndex];
        const rate = ask.score == null || ask.score === '';
        const maxScore = rate ? '100' : String(ask.score);
        const current = rate ? ask.scoring_rate : ask.user_score;
        if (!/^\d+(?:\.\d+)?$/.test(maxScore) || (!rate && !Object.hasOwn(ask, 'user_score')) || (rate && !Object.hasOwn(ask, 'scoring_rate'))) { this.message = '网页返回评分字段不完整或分值格式无效，未进入编辑'; return true; }
        this.paperScanScoreEdit = { questionIndex, askIndex, rate, maxScore, value: String(current ?? '') };
        this.message = `编辑第 ${questionIndex + 1} 题第 ${askIndex + 1} 小问 ${rate ? '得分率(0-100)' : `分数(0-${maxScore})`} · Enter确认保存 · Esc取消`;
        return true;
      }
      if (key.name === 'up' || str === 'k') { this.paperScanAnswerIndex = Math.max(0, this.paperScanAnswerIndex - 1); return true; }
      if (key.name === 'down' || str === 'j') {
        if (this.paperScanRawDetail) { this.paperScanAnswerIndex += 1; return true; }
        const answers = Array.isArray(this.paperScanDetail.user_answer) ? this.paperScanDetail.user_answer : [];
        this.paperScanAnswerIndex = Math.min(Math.max(0, answers.length - 1), this.paperScanAnswerIndex + 1);
        this.paperScanAskIndex = 0;
        return true;
      }
      if (str === 'd') {
        const studentId = Number(this.paperScanDetail.user_id);
        if (!studentId) { this.message = '扫描详情缺少有效用户 ID，未提交删除'; return true; }
        if (this.features.paperScanDeleteUncertain) { this.message = '上次删除扫描作答结果未知，请到网页核对'; return true; }
        const key = `${Number(view.row.rs_id)}:${Number(view.row.class_id)}:${studentId}`;
        if (this.features.paperScanDeletedStudents.has(key)) { this.message = '该学生删除请求已发送，请先到网页核对'; return true; }
        this.confirmAction = { type: 'paper-scan-delete', params: { objectId: view.row.rs_id, classId: view.row.class_id, studentId } };
        this.message = `确认删除作业 ${view.row.rs_id} 中学生 ${studentId} 已上传/扫描的数据？此操作会删除该学生扫描作答。按 y 确认 / n 取消`;
        return true;
      }
      if (str === 'r') {
        if (this.paperScanAnswerVerificationRequired) { this.message = '作答保存后的核对未完成，请先到网页核对；本地不重试写入'; return true; }
        const studentId = Number(this.paperScanDetail.user_id || this.paperScanPicker?.students?.[this.paperScanPicker.index]?.user_id);
        if (!studentId) { this.message = '扫描详情缺少网页重新解析所需 user_id'; return true; }
        if (this.features.paperScanReparseUncertain) { this.message = '上次重新解析结果未知，请到网页核对'; return true; }
        const key = `${Number(view.row.rs_id)}:${Number(view.row.class_id)}:${studentId}`;
        if (this.features.paperScanReparsedStudents.has(key)) { this.message = '该学生已发起重新解析，请到网页核对'; return true; }
        this.confirmAction = { type: 'paper-scan-reparse', params: { objectId: view.row.rs_id, classId: view.row.class_id, studentId }, name: `学生 ${studentId}` };
        this.message = `确认重新解析作业 ${view.row.rs_id} 中学生 ${studentId} 的扫描答题？会重新处理该学生作答。按 y 确认 / n 取消`;
        return true;
      }
      return true;
    }
    if (this.paperScanPicker) {
      const picker = this.paperScanPicker;
      if (this.paperScanDeleteRefreshRequired) {
        if (str === 'r') return this.operation(async () => {
          const params = this.paperScanDeleteRefreshRequired;
          picker.students = await this.features.loadPaperScanStudents({ objectId: params.objectId, classId: params.classId });
          picker.index = Math.min(picker.index, Math.max(0, picker.students.length - 1));
          this.paperScanDeleteRefreshRequired = null;
          this.message = '扫描名单已刷新，请核对删除结果';
        });
        if (key.name === 'escape' || str === 'b') { this.paperScanPicker = null; this.message = '返回作业详情；删除结果仍需在网页核对'; return true; }
        this.message = '删除已响应但名单未核对；按 r 重读名单，勿重复删除';
        return true;
      }
      if (this.paperScanBatchView) {
        if (key.name === 'escape' || str === 'i' || str === 'b') { this.paperScanBatchView = false; this.message = '返回扫描学生名单'; return true; }
        if (key.name === 'tab') {
          this.paperScanBatchMode = this.paperScanBatchMode === 'recognized' ? 'unrecognized' : 'recognized';
          this.paperScanBatchIndex = 0;
          return true;
        }
        const rows = this.paperScanBatchMode === 'unrecognized' ? this.paperScanBatch?.not_identifyed_stu || [] : this.paperScanBatch?.identifyed_stu || [];
        if (key.name === 'up' || str === 'k') this.paperScanBatchIndex = Math.max(0, this.paperScanBatchIndex - 1);
        else if (key.name === 'down' || str === 'j') this.paperScanBatchIndex = Math.min(Math.max(0, rows.length - 1), this.paperScanBatchIndex + 1);
        else if (this.paperScanBatchMode === 'unrecognized' && str === 'm') {
          const item = rows[this.paperScanBatchIndex];
          if (!item || item.reason !== '未匹配学生') { this.message = '此条目不是可指派的未匹配作业'; return true; }
          const pageCount = Number(this.paperScanBatch.page_num) || 0;
          const assignedPages = new Map();
          for (const [index, mapping] of this.paperScanAssignments) {
            const mappedItem = rows[index];
            if (!mapping || !mappedItem) continue;
            const count = Array.isArray(mappedItem.user_img_correction) && mappedItem.user_img_correction.length ? mappedItem.user_img_correction.length : 1;
            assignedPages.set(mapping.studentId, (assignedPages.get(mapping.studentId) || 0) + count);
          }
          const recognizedById = new Map((this.paperScanBatch.identifyed_stu || []).map(student => [Number(student.user_id), student]));
          const available = (this.paperScanPicker?.students || []).filter(student => {
            const id = Number(student.id);
            const recognized = recognizedById.get(id);
            if ([3, 4, 5].includes(Number(recognized?.status))) return false;
            const recognizedPages = Array.isArray(recognized?.user_img_correction) ? recognized.user_img_correction.length : 0;
            return !pageCount || recognizedPages + (assignedPages.get(id) || 0) < pageCount;
          });
          if (!available.length) { this.message = '缺少当前作业学生名单，不能映射'; return true; }
          const previous = this.paperScanAssignments.get(this.paperScanBatchIndex);
          const previousIndex = available.findIndex(student => Number(student.id) === Number(previous?.studentId));
          const next = (previousIndex + 1) % available.length;
          const student = available[next];
          this.paperScanAssignments.set(this.paperScanBatchIndex, { studentId: Number(student.id), name: student.name || student.stu_name || '' });
          this.message = `未识别项 ${this.paperScanBatchIndex + 1} → ${student.name || student.stu_name || student.id}；按 m 更换，按 a 提交已映射项`;
        }
        else if (this.paperScanBatchMode === 'unrecognized' && str === 'a') {
          const batchKey = `${Number(view.row.rs_id)}:${Number(view.row.class_id)}:${String(this.paperScanBatchIdentifier || '')}`;
          if (this.features.paperScanAssignmentUncertain.has(batchKey)) { this.message = '该扫描批次上次指派结果未知，请到网页核对'; return true; }
          if (!rows.length) { this.message = '当前批次没有未识别条目'; return true; }
          const assignableRows = rows.map((item, index) => ({ item, index })).filter(({ item }) => item.reason === '未匹配学生');
          const unmapped = assignableRows.filter(({ index }) => !this.paperScanAssignments.has(index));
          if (unmapped.length) { this.paperScanBatchIndex = unmapped[0].index; this.message = `还有 ${unmapped.length} 项未匹配作业未选择学生；请用 m 完成全部映射`; return true; }
          const pageInfo = (this.paperScanBatch.identifyed_stu || []).map(student => {
            const images = Array.isArray(student.user_img_correction) ? student.user_img_correction : [];
            return { id: Number(student.user_id) || 0, name: student.user_name || '', pages: images.length, graded: [3, 4, 5].includes(Number(student.status)), other_info: student.other_info || {}, images };
          }).filter(student => student.id && !student.graded);
          for (const [index, assignment] of this.paperScanAssignments) {
            const item = rows[index];
            if (!item || !assignment || !Number(assignment.studentId)) continue;
            const existing = pageInfo.find(entry => entry.id === assignment.studentId);
            const hasImages = Array.isArray(item.user_img_correction);
            const images = hasImages ? item.user_img_correction : [];
            const pageCount = hasImages ? images.length : 1;
            if (existing) { existing.pages += pageCount; existing.images.push(...images); existing.other_info = item.other_info || {}; }
            else pageInfo.push({ id: assignment.studentId, name: assignment.name, pages: pageCount, graded: false, other_info: item.other_info || {}, images });
          }
          if (pageInfo.length === 0) { this.message = '请先用 m 为至少一个未匹配作业选择学生'; return true; }
          const actionParams = { objectId: view.row.rs_id, classId: view.row.class_id, identifier: String(this.paperScanBatchIdentifier || ''), students: pageInfo, autoCorrect: false };
          this.paperScanAssignConfirmScroll = 0;
          this.confirmAction = { type: 'paper-scan-assign', params: actionParams };
          this.message = `确认提交扫描批次学生指派：${pageInfo.length} 名学生，未识别 ${rows.length} 项；提交后进入解析批改。自动批改关闭。按 y 提交 / n 取消`;
        }
        return true;
      }
      if (this.paperParseResultsView) {
        if (key.name === 'escape' || str === 'p') { this.paperParseResultsView = false; this.message = '返回扫描学生名单'; return true; }
        if (str === 'r') return this.operation(async () => {
          await this.features.loadPaperParseResults({ objectId: view.row.rs_id, classId: view.row.class_id });
          this.paperParseResultsIndex = Math.min(this.paperParseResultsIndex, Math.max(0, this.features.paperParseResults.length - 1));
          this.message = `解析状态 ${this.features.paperParseResults.length} 项 · 手动刷新`;
        });
        if (key.name === 'up' || str === 'k') this.paperParseResultsIndex = Math.max(0, this.paperParseResultsIndex - 1);
        else if (key.name === 'down' || str === 'j') this.paperParseResultsIndex = Math.min(Math.max(0, this.features.paperParseResults.length - 1), this.paperParseResultsIndex + 1);
        return true;
      }
      if (this.paperCorrectionProgressView) {
        if (key.name === 'escape' || str === 'g') { this.paperCorrectionProgressView = false; this.message = '返回扫描学生名单'; return true; }
        if (key.name === 'up' || str === 'k') this.paperScanPicker.index = Math.max(0, this.paperScanPicker.index - 1);
        else if (key.name === 'down' || str === 'j') this.paperScanPicker.index = Math.min(Math.max(0, this.paperScanPicker.students.length - 1), this.paperScanPicker.index + 1);
        if (str === 'r') return this.operation(async () => {
          const progress = await this.features.loadPaperCorrectionProgress({ objectId: view.row.rs_id, classId: view.row.class_id });
          const studentsById = new Map((picker.students || []).map(student => [Number(student.user_id || student.id || student.stu_id), student]));
          for (const item of Array.isArray(progress.stu_data) ? progress.stu_data : []) {
            const student = studentsById.get(Number(item.user_id));
            if (student) Object.assign(student, { complete_num: item.complete_num, all_num: item.all_num });
          }
          this.message = `扫描批改进度 ${progress.complete_num}/${progress.all_num} · 名单已更新`;
        });
        return true;
      }
      if (str === 'c') return this.operation(async () => {
        this.paperScannerReachable = await this.paperScannerProbe();
        this.message = this.paperScannerReachable
          ? '本机扫描服务 HTTP 可达；WebSocket 与扫描器状态尚未验证'
          : '本机扫描服务不可达；请连接扫描代理后重试，未启动扫描';
      });
      if (str === 'w' || str === 'W') {
        if (this.paperScannerUncertain) { this.message = '扫描登记结果未知；请到网页核对后退出本页，不可继续登记'; return true; }
        const objectId = Number(view.row.rs_id), classId = Number(view.row.class_id);
        if (!Number.isSafeInteger(objectId) || objectId <= 0 || !Number.isSafeInteger(classId) || classId <= 0) { this.message = '作业行缺少有效 rs_id/class_id，拒绝连接扫描服务'; return true; }
        this.confirmAction = { type: 'paper-scan-start', objectId, classId };
        this.message = `即将连接本机扫描服务并接收图片，登记每张图片均需单独确认，自动批改固定关闭。确认连接？按 y 连接 / n 取消`;
        return true;
      }
      if (str === 'p') return this.operation(async () => {
        await this.features.loadPaperParseResults({ objectId: view.row.rs_id, classId: view.row.class_id });
        this.paperParseResultsView = true;
        this.paperParseResultsIndex = 0;
        this.message = `解析状态 ${this.features.paperParseResults.length} 项 · 手动刷新，不自动轮询`;
      });
      if (str === 'g') return this.operation(async () => {
        const progress = await this.features.loadPaperCorrectionProgress({ objectId: view.row.rs_id, classId: view.row.class_id });
        const studentsById = new Map((picker.students || []).map(student => [Number(student.user_id || student.id || student.stu_id), student]));
        for (const item of Array.isArray(progress.stu_data) ? progress.stu_data : []) {
          const student = studentsById.get(Number(item.user_id));
          if (student) Object.assign(student, { complete_num: item.complete_num, all_num: item.all_num });
        }
        this.paperCorrectionProgressView = true;
        this.message = `扫描批改进度 ${progress.complete_num}/${progress.all_num} · 只读`;
      });
      if (key.name === 'escape' || str === 'b') { this.paperScanPicker = null; this.message = '返回作业详情'; return true; }
      if (str === 'i') {
        const sameContext = Number(this.paperScanLastContext?.objectId) === Number(view.row.rs_id) && Number(this.paperScanLastContext?.classId) === Number(view.row.class_id);
        this.paperScanIdentifierInput = sameContext ? (this.paperScanLastIdentifier || '') : '';
        this.paperScanBatch = null;
        if (sameContext && this.paperScanIdentifierInput) return this.operation(async () => {
          const identifier = this.paperScanIdentifierInput;
          this.paperScanIdentifierInput = null;
          this.paperScanBatch = await this.features.loadPaperScanBatch({ objectId: view.row.rs_id, classId: view.row.class_id, identifier });
          this.paperScanBatchView = true;
          this.paperScanBatchIdentifier = identifier;
          this.paperScanAssignments = new Map();
          this.paperScanAssignConfirmScroll = 0;
          this.message = `扫描进度 ${this.paperScanBatch.parsed_num} 已解析 · 共 ${this.paperScanBatch.page_num} 页`;
        });
        this.message = '输入网页扫描批次 identifier · Enter 查询 · Esc 取消';
        return true;
      }
      if (key.name === 'up' || str === 'k') picker.index = Math.max(0, picker.index - 1);
      else if (key.name === 'down' || str === 'j') picker.index = Math.min(picker.students.length - 1, picker.index + 1);
      else if (key.name === 'return' || key.name === 'enter') {
        const student = picker.students[picker.index];
        const studentId = Number(student?.user_id || student?.id || student?.stu_id);
        if (!studentId) { this.message = '扫描学生行缺少有效学生 ID'; return true; }
        return this.operation(async () => {
          const detail = await this.features.loadPaperScanStudentDetail({ objectId: view.row.rs_id, studentId, classId: view.row.class_id });
          this.paperScanDetail = { ...detail, user_id: Number(student.user_id) || studentId, student_name: student.name || student.stu_name || '' };
          this.paperScanRawDetail = false;
          this.paperScanAnswerIndex = 0;
          this.paperScanImageIndex = 0;
          this.message = `${student.name || student.stu_name || studentId} 的扫描详情已读取 · 只读`;
        });
      }
      return true;
    }
    const resources = Array.isArray(view.detail?.resource_list) ? view.detail.resource_list : [];
    if (key.name === 'up' || str === 'k') {
      this.taskDetailScroll = Math.max(0, this.taskDetailScroll - 1);
      return true;
    }
    if (key.name === 'down' || str === 'j') {
      this.taskDetailScroll = Math.min(Math.max(0, resources.length - 1), this.taskDetailScroll + 1);
      return true;
    }
    if (key.name === 'escape' || str === 'b') { this.taskDetail = null; this.message = '返回作业列表'; return true; }
    if (str === 'z') {
      return this.operation(async () => {
        const objectId = Number(view.row.rs_id) || 0;
        if (!objectId) { this.message = '当前作业行缺少网页扫描路由所需的 rs_id，未发送请求'; return; }
        const students = await this.features.loadPaperScanStudents({ objectId, classId: view.row.class_id });
        this.paperScanPicker = { students, index: 0 };
        if (Number(this.paperScanLastContext?.objectId) !== objectId || Number(this.paperScanLastContext?.classId) !== Number(view.row.class_id)) {
          this.paperScanLastIdentifier = '';
          this.paperScanLastContext = { objectId, classId: Number(view.row.class_id) };
        }
        this.message = `纸质作业扫描名单 ${students.length} 人 · ↑↓ 选择 · Enter详情 · Esc返回`;
      });
    }
    if (str === 'P') {
      const taskId = Number(view.row.rs_id || view.row.id);
      if (!taskId) { this.message = '作业行缺少有效 ID，未生成试卷'; return true; }
      if (this.features.paperPdfWriteUncertain) { this.message = '上次试卷生成结果未知，请到网页核对'; return true; }
      const fs = require('node:fs');
      const path = require('node:path');
      const basePath = path.resolve(`${(view.row.name || '作业').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')}_${taskId}.pdf`);
      let filePath = basePath;
      for (let suffix = 1; fs.existsSync(filePath) && suffix < 1000; suffix++) filePath = basePath.replace(/\.pdf$/i, `_${suffix}.pdf`);
      if (fs.existsSync(filePath)) { this.message = '无法找到未占用的 PDF 保存文件名'; return true; }
      this.confirmAction = { type: 'paper-pdf-generate', taskId, filePath };
      this.message = `确认生成作业「${view.row.name || taskId}」PDF 并保存至 ${filePath}？按 y 确认 / n 取消`;
      return true;
    }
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
    if (str === 'c') {
      if (!row) { this.message = '请先选择考试'; return true; }
      return this.openExamCorrectorPicker(row);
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
    if (str === 'c') return this.openExamCorrectorPicker(view.row);
    if (str === 'e') return this.openExamEditor(view.row);
    return true;
  }

  async openExamCorrectorPicker(row) {
    if (!this.live) { this.message = '测试模式不能更换考试批改人'; return true; }
    const examId = Number(row?.exam_id ?? row?.id);
    const classes = Array.isArray(row?.correct_info) ? row.correct_info : [];
    const pickerClasses = classes.map(item => ({
      id: Number(item.cls_id ?? item.class_id),
      name: item.cls_name || item.class_name || `班级 ${item.cls_id ?? item.class_id}`,
    })).filter(item => item.id > 0);
    if (!examId || !pickerClasses.length) { this.message = '考试记录未提供可验证的班级 ID，无法更换批改人'; return true; }
    if (this.features.examCorrectorWriteUncertain) { this.message = '上次更换批改人结果未知，请到网页核对'; return true; }
    if (pickerClasses.some(item => this.features.examCorrectorPendingVerification?.has(`${examId}:${item.id}`))) { this.message = '所选考试班级存在待核对的批改人变更，请先刷新考试列表'; return true; }
    return this.operation(async () => {
      const grades = await this.features.loadExamCorrectorTeachers();
      const teachers = grades.flatMap(grade => grade.teachers.map(teacher => ({ ...teacher, gradeName: grade.name })));
      if (!teachers.length) throw new Error('教师目录没有可用教师');
      this.examCorrectorPicker = { examId, examName: row.name || `考试 ${examId}`, classes: pickerClasses, teachers, step: 'class', classIndex: 0, teacherIndex: 0 };
      this.message = '先选单个班级，再选择批改教师 · ↑↓ 移动 · Enter 下一步 · Esc 取消';
    });
  }

  handleExamCorrectorPicker(str, key = {}) {
    const picker = this.examCorrectorPicker;
    if (!picker) return true;
    if (key.name === 'escape' || str === 'b') {
      if (picker.step === 'teacher') { picker.step = 'class'; this.message = '返回选择班级'; }
      else { this.examCorrectorPicker = null; this.message = '已取消更换批改人'; }
      return true;
    }
    const rows = picker.step === 'class' ? picker.classes : picker.teachers;
    const indexKey = picker.step === 'class' ? 'classIndex' : 'teacherIndex';
    if (key.name === 'up' || str === 'k') picker[indexKey] = Math.max(0, picker[indexKey] - 1);
    else if (key.name === 'down' || str === 'j') picker[indexKey] = Math.min(Math.max(0, rows.length - 1), picker[indexKey] + 1);
    else if (key.name === 'return' || key.name === 'enter') {
      if (picker.step === 'class') {
        if (!picker.classes[picker.classIndex]) { this.message = '考试记录未提供可用班级'; return true; }
        picker.step = 'teacher';
        this.message = '选择教师 · ↑↓ 移动 · Enter 确认 · Esc 返回班级';
        return true;
      }
      const cls = picker.classes[picker.classIndex], teacher = picker.teachers[picker.teacherIndex];
      if (!cls || !teacher) { this.message = '请选择有效班级和教师'; return true; }
      this.confirmAction = { type: 'exam-corrector-change', examId: picker.examId, examName: picker.examName, classId: cls.id, className: cls.name, teacherId: teacher.id, teacherName: teacher.name };
      this.examCorrectorPicker = null;
      this.message = `确认将「${picker.examName}」在「${cls.name}」的批改人改为「${teacher.name}」(ID ${teacher.id})？按 y 确认 / n 取消`;
    }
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
    this.closeExamScanner();
    this.examScoreReportView = null;
    this.currentExamFrames = [];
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
    this.examCorrectorPicker = null;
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
      const teaHandoutsId = Number(row.tea_handouts_id ?? row.id) || 0;
      const chapters = await f.loadHandoutCatalog(currentBookId, teaHandoutsId);
      this.handoutCatalogDialog = {
        type, teaHandoutsId, handoutName: row.name || '',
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
    const dialog = this.handoutCatalogDialog;
    const chapters = await this.features.loadHandoutCatalog(bookId, dialog.teaHandoutsId);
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
      this.confirmAction = { type: picker.resourceShare ? 'resource-share' : 'handout-share', name: picker.handoutName, params: { resourceId: picker.resourceId, objectType: picker.objectType || 3, teacherIds: [...picker.checked] } };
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
      let publishInfo = null;
      if (kind === 'exam') {
        try { publishInfo = await this.features.loadExamPublishInfo(row.exam_id ?? row.id); }
        catch (error) { this.message = `考试发布信息读取失败：${error.message}；未执行发布`; return; }
      }
      const begin = publishInfo ? [publishInfo.begin_date, publishInfo.begin_time].filter(Boolean).join(' ') : (row.start_time || row.begin_time || row.begin || '');
      const end = publishInfo ? [publishInfo.end_date, publishInfo.end_time].filter(Boolean).join(' ') : (row.end_time || row.end || '');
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
        name: publishInfo?.name || row.name || '', status, begin, end, options, index: 0,
        publishInfo,
      };
      const info = publishInfo ? ` · ${publishInfo.q_num ?? 0} 题 · ${publishInfo.score ?? 0} 分 · ${publishInfo.times || '--'}` : '';
      this.message = `发布${kind === 'task' ? '作业' : '考试'}「${publishInfo?.name || row.name}」 · ${label} · ${begin || '-'} ~ ${end || '-'}${info} · ↑↓ 选择方式 · Enter 确认 · Esc 取消`;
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
      const info = picker.publishInfo ? `（${picker.publishInfo.q_num ?? 0} 题，${picker.publishInfo.score ?? 0} 分，${picker.publishInfo.times || '--'}）` : '';
      this.message = `确认${option.label}「${picker.name}」${info}？发布后学生可见，按 y 确认 / n 取消`;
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
        kind, objectType, objectId: lookupId, name: row.name || '', classes: classes.map(cls => ({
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
    if (view.rateListView) {
      if (key.name === 'escape' || str === 'b' || str === 'g') { view.rateListView = false; this.message = '返回结果'; return true; }
      if (str === 'r') return this.operation(async () => {
        view.rateList = await this.features.loadObjectRateList({ objectType: view.objectType, objectId: view.classes[view.classIndex]?.objectId || view.objectId });
        view.rateListIndex = Math.min(view.rateListIndex || 0, Math.max(0, view.rateList.length - 1));
        this.message = `得分率分布已刷新 · ${view.rateList.length} 项`;
      });
      if (key.name === 'up' || str === 'k') { view.rateListIndex = Math.max(0, (view.rateListIndex || 0) - 1); return true; }
      if (key.name === 'down' || str === 'j') { view.rateListIndex = Math.min(Math.max(0, view.rateList.length - 1), (view.rateListIndex || 0) + 1); return true; }
      return true;
    }
    if (view.pushHistoryView) {
      if (key.name === 'escape' || str === 'b') { view.pushHistoryView = false; this.message = '返回作业/考试结果'; return true; }
      if (str === 'r') return this.operation(async () => {
        view.pushHistory = await this.features.loadObjectPushHistory({ objectId: view.objectId, objectType: view.objectType });
        view.pushHistoryIndex = Math.min(view.pushHistoryIndex, Math.max(0, view.pushHistory.length - 1));
        this.message = `推送记录 ${view.pushHistory.length} 条 · 只读`;
      });
      if (key.name === 'up' || str === 'k') view.pushHistoryIndex = Math.max(0, view.pushHistoryIndex - 1);
      else if (key.name === 'down' || str === 'j') view.pushHistoryIndex = Math.min(Math.max(0, view.pushHistory.length - 1), view.pushHistoryIndex + 1);
      return true;
    }
    const students = view.result?.stu_list || [];
    if (key.name === 'escape' || str === 'b') { this.objectResultView = null; this.message = '已关闭结果'; return true; }
    if (str === 'p') return this.operation(async () => {
      view.pushHistory = await this.features.loadObjectPushHistory({ objectId: view.objectId, objectType: view.objectType });
      view.pushHistoryIndex = 0;
      view.pushHistoryView = true;
      this.message = `推送记录 ${view.pushHistory.length} 条 · 只读`;
    });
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
    if (str === 'g') return this.operation(async () => {
      view.rateList = await this.features.loadObjectRateList({ objectType: view.objectType, objectId: view.classes[view.classIndex]?.objectId || view.objectId });
      view.rateListView = true;
      this.message = `得分率分布 · ${view.rateList.length} 项`;
    });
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
      const classes = kind === 'exam'
        ? await this.features.loadExamCorrectionClasses(lookupId)
        : await this.features.loadObjectResultClasses({ objectId: lookupId, objectType });
      const view = {
        kind, objectType, name: row.name || '',
        taskId: row.id, examId: row.exam_id ?? row.id,
        classes: classes.map(cls => ({
          id: Number(cls.id),
          name: cls.grade_name && !String(cls.name || '').startsWith(cls.grade_name) ? `${cls.grade_name}${cls.name || ''}` : (cls.name || `班级 ${cls.id}`),
        })), classIndex: 0, index: 0, data: null, questions: [], studentType: 0, studentQuestion: null, studentIndex: 0, aiRecords: null, aiRecordIndex: 0,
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

  async loadCorrectionAiRecords(view) {
    const cls = view.classes[view.classIndex];
    view.aiRecords = await this.features.loadAiCorrectionRecords({ objectType: view.objectType, objectIds: [view.kind === 'task' ? view.taskId : view.examId], classId: cls?.id || 0 });
    view.aiRecordIndex = 0;
    this.message = `AI 批改历史 ${view.aiRecords.length} 条 · 只读 · Esc 返回`;
  }

  async loadCorrectionAiStandards(view) {
    const cls = view.classes[view.classIndex];
    const subjectId = Number(this.features.currentCatalog?.subject_id) || 0;
    view.aiStandards = await this.features.loadAiCorrectionStandards({ subjectId, classId: cls?.id || 0 });
    view.aiStandardIndex = 0;
    this.message = `AI 批改标准 ${view.aiStandards.length} 项 · 只读 · Esc 返回`;
  }

  async loadCustomCorrectionStandards(view, page = 1) {
    view.customStandardPage = page;
    view.customStandardFilter ||= { name: '', qTypeId: '', subjectId: 0, stageId: 0, gradeId: 0 };
    if (!view.customStandardDictionaries) view.customStandardDictionaries = await this.features.loadCustomCorrectionStandardDictionaries();
    view.customStandardResult = await this.features.searchCustomCorrectionStandards({ ...view.customStandardFilter, page, pageSize: 20 });
    view.customStandards = view.customStandardResult.standards;
    view.customStandardIndex = 0;
    this.message = `自定义批改标准 ${view.customStandardResult.total} 项 · 第 ${view.customStandardResult.page}/${view.customStandardResult.totalPage} 页 · 只读`;
  }

  async filterCustomCorrectionStandards(view, field, value) {
    const next = { ...view.customStandardFilter, [field]: value };
    if (field === 'stageId') next.gradeId = 0;
    const result = await this.features.searchCustomCorrectionStandards({
      ...next, page: 1, pageSize: 20,
    });
    view.customStandardFilter = next;
    view.customStandardResult = result;
    view.customStandards = result.standards;
    view.customStandardPage = result.page;
    view.customStandardIndex = 0;
    this.message = `自定义标准筛选结果 ${result.total} 项`;
  }

  async loadCustomCorrectionStandardModels(view) {
    view.customStandardModels = await this.features.loadCustomCorrectionStandardModels(2);
    view.customStandardModelsIndex = 0;
    this.message = `标准模板 ${view.customStandardModels.length} 项 · 只读`;
  }

  async loadCustomCorrectionArticleStyles(view) {
    const standard = view.customStandards[view.customStandardIndex];
    const questionTypeId = Number(standard?.q_type_id);
    if (![3, 4].includes(questionTypeId)) { this.message = '当前标准不是网页标注的作文题型（3/4）'; return true; }
    view.customArticleStyles = await this.features.loadCustomCorrectionArticleStyles(questionTypeId);
    this.message = `作文评分样式 ${view.customArticleStyles.length} 项 · 只读`;
  }

  async openCorrectionQuestion(view, question) {
    const asks = question?.ask_list || [];
    const ask = asks[Number(view.askIndex) || 0] || asks[0];
    if (!ask) { this.message = '该题没有可读取的小问'; return true; }
    return this.operation(async () => {
      const cls = view.classes[view.classIndex];
      const data = await this.features.loadCorrectionQuestion({
        kind: view.kind, taskId: view.taskId, examId: view.examId, question, ask,
        classId: cls?.id, receiveType: view.data?.receive_type ?? 1, type: view.studentType,
      });
      view.studentQuestion = { question, ask, data };
      view.gradeDraft = null;
      const students = data.ask_list[0]?.stu_list || [];
      this.message = `第 ${question.q_no ?? '-'} 题 · ${students.length} 份学生作答 · type=${view.studentType} · Esc 返回`;
    });
  }

  async handleCorrectionView(str, key = {}) {
    const view = this.correctionView;
    if (!view) return true;
    if (view.aiRecords) {
      if (view.aiRecordDetail) {
        if (key.name === 'escape' || str === 'b') { view.aiRecordDetail = null; this.message = '返回 AI 批改历史'; return true; }
        if (str === '[' || str === ']') { view.aiRecordDetailIndex = Math.max(0, Math.min(view.aiRecordDetail.length - 1, (view.aiRecordDetailIndex || 0) + (str === ']' ? 1 : -1))); return true; }
        if (str === 'S') {
          const record = view.aiRecords[view.aiRecordIndex];
          const item = view.aiRecordDetail[view.aiRecordDetailIndex || 0];
          if (!record?.task_detail_id || !item) { this.message = '没有可保存的 AI 结果项'; return true; }
          if (this.features.aiCorrectionWriteUncertain) { this.message = '上次 AI 批改保存结果未知，请先到网页核对'; return true; }
          if (this.features.aiCorrectionSavedDetails?.has(`${Number(record.task_detail_id)}:${String(item.title || '')}`)) { this.message = '该 AI 结果已提交，请重新读取并核对'; return true; }
          this.confirmAction = { type: 'ai-correction-save', taskDetailId: record.task_detail_id, item: structuredClone(item) };
          this.message = `确认将 AI 结果「${item.title || '未命名'}」保存到学生批改记录？仅保存原结果，不修改分数；按 y 确认 / n 取消`;
          return true;
        }
        if (str === 'v') { view.aiRecordDetailRaw = !view.aiRecordDetailRaw; view.aiRecordDetailScroll = 0; this.message = view.aiRecordDetailRaw ? '显示 AI 批改详情原始字段 · 只读' : '返回 AI 批改详情摘要'; return true; }
        if (key.name === 'up' || str === 'k') view.aiRecordDetailScroll = Math.max(0, (view.aiRecordDetailScroll || 0) - 1);
        else if (key.name === 'down' || str === 'j') view.aiRecordDetailScroll = (view.aiRecordDetailScroll || 0) + 1;
        if (str === 'r') {
          const record = view.aiRecords[view.aiRecordIndex];
          return this.operation(async () => {
            view.aiRecordDetail = await this.features.loadAiCorrectionDetail(record.task_detail_id);
            view.aiRecordDetailScroll = 0;
            this.message = 'AI 批改详情已刷新 · 只读';
          });
        }
        return true;
      }
      if (key.name === 'escape' || str === 'b') { view.aiRecords = null; this.message = '返回阅卷列表'; return true; }
      if (key.name === 'up' || str === 'k') view.aiRecordIndex = Math.max(0, view.aiRecordIndex - 1);
      else if (key.name === 'down' || str === 'j') view.aiRecordIndex = Math.min(Math.max(0, view.aiRecords.length - 1), view.aiRecordIndex + 1);
      else if (str === 'r') return this.operation(() => this.loadCorrectionAiRecords(view));
      else if (key.name === 'return' || key.name === 'enter') {
        const record = view.aiRecords[view.aiRecordIndex];
        if (!record?.task_detail_id) { this.message = '该 AI 历史项缺少 task_detail_id，无法安全读取详情'; return true; }
        return this.operation(async () => {
          view.aiRecordDetail = await this.features.loadAiCorrectionDetail(record.task_detail_id);
          this.message = 'AI 批改详情已读取 · 只读';
        });
      }
      return true;
    }
    if (view.aiStandards) {
      if (key.name === 'escape' || str === 'b') { view.aiStandards = null; this.message = '返回阅卷列表'; return true; }
      const rowCount = view.aiStandards.reduce((count, standard) => count + 1 + (Array.isArray(standard.modelList) ? standard.modelList.length : 0), 0);
      if (key.name === 'up' || str === 'k') view.aiStandardIndex = Math.max(0, view.aiStandardIndex - 1);
      else if (key.name === 'down' || str === 'j') view.aiStandardIndex = Math.min(Math.max(0, rowCount - 1), view.aiStandardIndex + 1);
      else if (str === 'r') return this.operation(() => this.loadCorrectionAiStandards(view));
      return true;
    }
    if (view.customStandards) {
      if (view.customStandardModels) {
        if (key.name === 'escape' || str === 'b') { view.customStandardModels = null; this.message = '返回自定义批改标准列表'; return true; }
        if (key.name === 'up' || str === 'k') view.customStandardModelsIndex = Math.max(0, view.customStandardModelsIndex - 1);
        else if (key.name === 'down' || str === 'j') view.customStandardModelsIndex = Math.min(Math.max(0, view.customStandardModels.length - 1), view.customStandardModelsIndex + 1);
        else if (str === 'r') return this.operation(() => this.loadCustomCorrectionStandardModels(view));
        return true;
      }
      if (view.customArticleStyles) {
        if (key.name === 'escape' || str === 'b') { view.customArticleStyles = null; this.message = '返回自定义批改标准列表'; return true; }
        if (key.name === 'up' || str === 'k') view.customArticleStylesIndex = Math.max(0, view.customArticleStylesIndex - 1);
        else if (key.name === 'down' || str === 'j') view.customArticleStylesIndex = Math.min(Math.max(0, view.customArticleStyles.length - 1), view.customArticleStylesIndex + 1);
        else if (str === 'r') return this.operation(() => this.loadCustomCorrectionArticleStyles(view));
        return true;
      }
      if (view.customStandardDetail) {
        if (view.customStandardNameEdit !== undefined && view.customStandardNameEdit !== null) {
          if (key.name === 'escape') { view.customStandardNameEdit = null; this.message = '已取消名称修改'; }
          else if (key.name === 'backspace') view.customStandardNameEdit = view.customStandardNameEdit.slice(0, -1);
          else if (key.name === 'return' || key.name === 'enter') {
            const modeInfo = structuredClone(view.customStandardDetail);
            modeInfo.name = view.customStandardNameEdit.trim();
            view.customStandardNameEdit = null;
            if (!modeInfo.name) { this.message = '标准名称不能为空'; return true; }
            this.confirmAction = { type: 'custom-standard-edit', view, modeInfo };
            this.message = `确认更新标准名称「${modeInfo.name}」并保留原评分树？按 y 保存 / n 取消`;
          } else if (str && [...str].length === 1 && view.customStandardNameEdit.length < 20) view.customStandardNameEdit += str;
          return true;
        }
        if (str === 'e') {
          if (this.features.customStandardWriteUncertain) { this.message = '上次自定义标准写入结果未知，请先到网页核对'; return true; }
          const modeInfo = view.customStandardDetail;
          if (!modeInfo?.standard_id || !Array.isArray(modeInfo.rating_dimension) || !Array.isArray(modeInfo.stage_grade_ids)) { this.message = '详情缺少网页保存必需的完整 modeInfo，拒绝编辑'; return true; }
          view.customStandardNameEdit = String(modeInfo.name || '');
          this.message = '修改标准名称（最多 20 字）· Enter 确认 · Esc 取消';
          return true;
        }
        if (key.name === 'escape' || str === 'b') { view.customStandardDetail = null; this.message = '返回自定义批改标准列表'; return true; }
        const detailLines = Object.entries(view.customStandardDetail);
        const maxScroll = Math.max(0, detailLines.length - 1);
        if (key.name === 'up' || str === 'k') view.customStandardDetailScroll = Math.max(0, (view.customStandardDetailScroll || 0) - 1);
        else if (key.name === 'down' || str === 'j') view.customStandardDetailScroll = Math.min(maxScroll, (view.customStandardDetailScroll || 0) + 1);
        else if (key.name === 'pageup' || str === '[') view.customStandardDetailScroll = Math.max(0, (view.customStandardDetailScroll || 0) - 10);
        else if (key.name === 'pagedown' || str === ']') view.customStandardDetailScroll = Math.min(maxScroll, (view.customStandardDetailScroll || 0) + 10);
        return true;
      }
      if (key.name === 'escape' || str === 'b') { view.customStandards = null; this.message = '返回阅卷列表'; return true; }
      if (str === '/') { view.customStandardNameInput = view.customStandardFilter?.name || ''; this.message = '输入标准名称 · Enter 筛选 · Esc 取消'; return true; }
      if (view.customStandardNameInput !== undefined && view.customStandardNameInput !== null) {
        if (key.name === 'escape') { view.customStandardNameInput = null; this.message = '已取消名称筛选'; }
        else if (key.name === 'backspace') view.customStandardNameInput = view.customStandardNameInput.slice(0, -1);
        else if (key.name === 'return' || key.name === 'enter') {
          const value = view.customStandardNameInput.trim(); view.customStandardNameInput = null;
          return this.operation(() => this.filterCustomCorrectionStandards(view, 'name', value));
        } else if (str && str.length === 1 && view.customStandardNameInput.length < 80) view.customStandardNameInput += str;
        return true;
      }
      if (key.name === 'up' || str === 'k') view.customStandardIndex = Math.max(0, view.customStandardIndex - 1);
      else if (key.name === 'down' || str === 'j') view.customStandardIndex = Math.min(Math.max(0, view.customStandards.length - 1), view.customStandardIndex + 1);
      else if (str === 'r') return this.operation(() => this.loadCustomCorrectionStandards(view, view.customStandardPage));
      else if (str === 'm') return this.operation(() => this.loadCustomCorrectionStandardModels(view));
      else if (str === 'a') return this.operation(() => this.loadCustomCorrectionArticleStyles(view));
      else if (str === 'd') {
        const standard = view.customStandards[view.customStandardIndex];
        if (!standard?.id) { this.message = '该标准缺少 ID，无法安全删除'; return true; }
        this.confirmAction = { type: 'custom-standard-delete', view, standard };
        this.message = `危险：删除「${standard.name || standard.id}」会影响正在批改的习题。确认删除该单条标准？按 y 删除 / n 取消`;
      }
      else if (str === ']' && view.customStandardPage < view.customStandardResult.totalPage) return this.operation(() => this.loadCustomCorrectionStandards(view, view.customStandardPage + 1));
      else if (str === '[' && view.customStandardPage > 1) return this.operation(() => this.loadCustomCorrectionStandards(view, view.customStandardPage - 1));
      else if (str === 't' || str === 's' || str === 'g' || str === 'G') {
        const field = str === 't' ? 'qTypeId' : str === 's' ? 'subjectId' : str === 'G' ? 'gradeId' : 'stageId';
        const keyName = str === 't' ? 'questionTypes' : str === 's' ? 'subjects' : 'stageGrades';
        const stageRows = view.customStandardDictionaries?.[keyName] || [];
        const selectedStage = stageRows.find(item => Number(item.id ?? item.value ?? item.stage_id) === Number(view.customStandardFilter?.stageId));
        const choices = str === 'G' ? (selectedStage?.grade_list || []) : stageRows;
        if (!choices.length) { this.message = '筛选字典暂无可选项'; return true; }
        const current = str === 'G' ? Number(view.customStandardFilter?.gradeId) || 0 : Number(view.customStandardFilter?.[field]) || 0;
        const getId = item => Number(item.id ?? item.value ?? item.subject_id ?? item.stage_id) || 0;
        const index = choices.findIndex(item => getId(item) === current);
        const value = index < 0 ? getId(choices[0]) : index === choices.length - 1 ? 0 : getId(choices[index + 1]);
        if (str === 'G' && !selectedStage) { this.message = '请先选择有效学段'; return true; }
        return this.operation(() => this.filterCustomCorrectionStandards(view, field, value));
      }
      else if (key.name === 'return' || key.name === 'enter') {
        const standard = view.customStandards[view.customStandardIndex];
        if (!standard?.id) { this.message = '该标准缺少 ID，无法安全读取'; return true; }
        return this.operation(async () => {
          view.customStandardDetail = await this.features.loadCustomCorrectionStandard(standard.id);
          view.customStandardDetailScroll = 0;
          this.message = `标准「${standard.name || standard.id}」详情已读取 · 只读`;
        });
      }
      return true;
    }
    if (this.correctionRefreshRequired && !view.studentQuestion && view.refreshQuestion) {
      if (key.name === 'escape' || str === 'b') { this.message = '退回结果尚未核对；请按 r 重读，当前不能离开恢复视图'; return true; }
      if (str === 'r') {
        const question = view.refreshQuestion;
        return this.operation(async () => {
          await this.openCorrectionQuestion(view, question);
          if (view.studentQuestion) { view.refreshQuestion = null; this.correctionRefreshRequired = false; }
          else this.message = '详情刷新失败，请按 r 重试核对；已阻止继续操作';
        });
      }
      this.message = '退回已响应但详情未刷新；按 r 重读核对后再继续';
      return true;
    }
    if (view.aiCandidates) {
      const rows = view.aiCandidates.flatMap(question => (question.correct_list || []).flatMap(group => (group.stu_list || []).map(student => ({ question, group, student }))));
      if (key.name === 'escape' || str === 'b') { view.aiCandidates = null; this.message = '返回阅卷列表'; return true; }
      if (key.name === 'up' || str === 'k') { view.aiCandidateScroll = Math.max(0, (view.aiCandidateScroll || 0) - 1); return true; }
      if (key.name === 'down' || str === 'j') { view.aiCandidateScroll = Math.min(Math.max(0, rows.length - 1), (view.aiCandidateScroll || 0) + 1); return true; }
      if (key.name === 'pageup' || str === '[') { view.aiCandidateScroll = Math.max(0, (view.aiCandidateScroll || 0) - 10); return true; }
      if (key.name === 'pagedown' || str === ']') { view.aiCandidateScroll = Math.min(Math.max(0, rows.length - 1), (view.aiCandidateScroll || 0) + 10); return true; }
      if (str === ' ') {
        const row = rows[view.aiCandidateScroll || 0];
        if (!row || Number(row.group.correct_status) !== 0 || Number(row.student.correct_status) === 1 || [3, 4].includes(Number(row.student.current_status)) || Number(row.student.back_status) === 1 || row.student.isCorrectComplete) { this.message = '只能选择当前未批组中未完成、未退回的学生'; return true; }
        if (!view.aiBatchSelected) view.aiBatchSelected = new Map();
        const key = `${Number(row.question.q_id)}:${Number(row.student.stu_id)}:${Number(row.student.detail_id)}`;
        if (view.aiBatchSelected.has(key)) view.aiBatchSelected.delete(key);
        else view.aiBatchSelected.set(key, { questionId: Number(row.question.q_id), student: row.student });
        this.message = `已选择 ${view.aiBatchSelected.size} 名学生 · 空格切换 · m 提交当前题批量 AI`;
        return true;
      }
      if (str === 'm') {
        const selected = [...(view.aiBatchSelected?.values() || [])];
        if (!selected.length) { this.message = '请先用空格选择学生'; return true; }
        const questionIds = new Set(selected.map(item => item.questionId));
        if (questionIds.size !== 1) { this.message = '请只选择同一道题的学生后批量提交'; return true; }
        const question = view.aiCandidates.find(item => Number(item.q_id) === selected[0].questionId);
        const standard = (view.aiCandidateStandards || []).find(item => item.name === question?.q_type_name)?.modelList?.[0];
        if (!question?.ask_list?.[0]?.ask_id || !question.q_type_id || !standard?.id) { this.message = '所选题目缺少有效小问、题型或 AI 标准'; return true; }
        const cls = view.classes[view.classIndex];
        this.confirmAction = { type: 'ai-correction-batch', objectType: view.objectType, objectId: view.kind === 'task' ? view.taskId : view.examId, receiveType: view.data?.receive_type ?? 0, classId: cls?.id || 0, stageId: await this.features.loadStage(), questionId: questionIds.values().next().value, students: selected.map(item => ({ stu_id: item.student.stu_id, detail_id: item.student.detail_id })), standardId: standard.id, questionTypeId: Number(question.q_type_id) };
        this.message = `确认 AI 批量批改：${cls?.name || '当前班级'} · 第 ${question.q_no} 题 · ${selected.length} 名学生 · ${standard.name}？按 y 提交 / n 取消`;
        return true;
      }
      if (key.name === 'return' || key.name === 'enter') {
        const row = rows[view.aiCandidateScroll || 0];
        if (!row) { this.message = '没有可提交的学生候选'; return true; }
        if (Number(row.group.correct_status) !== 0 || Number(row.student.correct_status) === 1 || Number(row.student.current_status) === 3 || Number(row.student.current_status) === 4 || Number(row.student.back_status) === 1 || row.student.isCorrectComplete) { this.message = '仅允许网页候选中尚未完成且未退回的学生进入 AI 提交'; return true; }
        const standard = (view.aiCandidateStandards || view.aiStandards || []).find(item => item.name === row.question.q_type_name)?.modelList?.[0];
        if (!standard?.id || !Number(row.question.q_type_id)) { this.message = '缺少与题型匹配的网页标准或 q_type_id；请先用 G 读取标准'; return true; }
        const cls = view.classes[view.classIndex];
        const params = { objectType: view.objectType, objectId: view.kind === 'task' ? view.taskId : view.examId, subjectId: view.aiSubjectId, classId: cls?.id || 0, stageId: await this.features.loadStage(), question: row.question, ask: row.question.ask_list?.[0], student: row.student, standardId: standard.id, questionTypeId: row.question.q_type_id };
        if (!params.ask?.ask_id || !params.student?.detail_id) { this.message = '网页候选缺少小问或学生明细 ID，拒绝提交'; return true; }
        this.confirmAction = { type: 'ai-correction-submit', params, view, student: row.student, question: row.question, standard };
        this.message = `确认 AI 批改：${cls?.name || '当前班级'} · 第${row.question.q_no ?? '-'}题 · ${row.student.stu_name || row.student.stu_id} · ${standard.name}？按 y 提交 / n 取消`;
        return true;
      }
      if (str === 'r') return this.operation(async () => {
        const cls = view.classes[view.classIndex];
        const data = await this.features.loadAiCorrectionQuestions({
          objectType: view.objectType,
          objectId: view.kind === 'task' ? view.taskId : view.examId,
          receiveType: view.data?.receive_type ?? 0,
          classId: cls?.id || 0,
        });
        view.aiCandidates = data.questions;
        view.aiCandidateStandards = data.standards;
        view.aiSubjectId = data.subjectId;
        view.aiCandidateScroll = 0;
        this.message = `AI 批改候选已刷新 · ${data.questions.length} 道题 · Enter 单人确认提交`;
      });
      return true;
    }
    if (view.studentQuestion) {
      if (this.correctionImagePathInput !== null) {
        if (key.name === 'escape') { this.correctionImagePathInput = null; this.message = '已取消批注图片路径输入'; }
        else if (key.name === 'backspace') this.correctionImagePathInput = this.correctionImagePathInput.slice(0, -1);
        else if (key.name === 'return' || key.name === 'enter') {
          const imageFilePath = this.correctionImagePathInput.trim();
          this.correctionImagePathInput = null;
          if (!imageFilePath) { this.message = '批注图片路径不能为空'; return true; }
          const params = this.correctionImagePendingParams;
          this.correctionImagePendingParams = null;
          params.imageFilePath = imageFilePath;
          const pending = this.correctionImagePendingAction;
          this.correctionImagePendingAction = null;
          pending.type = 'correction-image-upload';
          pending.params = params;
          this.confirmAction = pending;
          this.message = '确认将批注图片上传并关联当前作答？按 y 上传 / n 取消';
        } else if ((key.name === 'space' || str === ' ') && this.correctionImagePathInput.length < 1024) this.correctionImagePathInput += ' ';
        else if (str && str.length === 1 && !/[\x00-\x1f\x7f]/.test(str) && this.correctionImagePathInput.length < 1024) this.correctionImagePathInput += str;
        return true;
      }
      if (this.correctionRefreshRequired && (key.name === 'escape' || str === 'b')) {
        this.message = '批改结果尚未核对；请按 r 重读当前题目，当前不能离开恢复视图';
        return true;
      }
      if (this.correctionReturnInput !== null) {
        if (key.name === 'escape') { this.correctionReturnInput = null; this.correctionReturnDraft = null; this.message = '已取消退回原因输入'; return true; }
        if (key.name === 'backspace') this.correctionReturnInput = this.correctionReturnInput.slice(0, -1);
        else if (key.name === 'return' || key.name === 'enter') {
          const action = this.correctionReturnDraft;
          action.params.reason = this.correctionReturnInput;
          this.correctionReturnInput = null;
          this.correctionReturnDraft = null;
          this.confirmAction = { type: 'correction-return', ...action };
          this.message = `退回「${action.student.stu_name || action.student.stu_id}」第 ${action.params.question.q_no ?? '-'} 题重做，原因「${action.params.reason || '未填写'}」？按 y 确认 / n 取消`;
          return true;
        } else if (str && str.length === 1 && this.correctionReturnInput.length < 200) this.correctionReturnInput += str;
        return true;
      }
      if (key.name === 'escape' || str === 'b') { view.studentQuestion = null; this.message = '返回阅卷题目列表'; return true; }
      if (this.features.correctionWriteUncertain) { this.message = '上次批改结果未知，请到网页核对后再继续'; return true; }
      if (view.kind === 'task' && str === 'B') {
        const question = view.studentQuestion.question;
        const ask = view.studentQuestion.ask;
        const responseAsk = view.studentQuestion.data.ask_list[0] || {};
        const students = responseAsk.stu_list || [];
        const student = students[view.studentIndex || 0];
        if (!student?.stu_id || student.back_status === 1 || !question?.q_id || !view.studentQuestion.ask?.ask_id) { this.message = '当前学生/题目不满足退回条件'; return true; }
        this.correctionReturnDraft = { view, student, params: { taskId: view.taskId, student, question, ask, reason: '' } };
        this.correctionReturnInput = '';
        this.message = `输入退回原因（最多 200 字，可留空）· Enter 继续确认 · Esc 取消；图片批注暂不支持`;
        return true;
      }
      if (this.correctionRefreshRequired) {
        if (str === 'r') {
          const previousQuestion = view.studentQuestion;
          return this.operation(async () => {
            await this.openCorrectionQuestion(view, previousQuestion.question);
            if (view.studentQuestion !== previousQuestion) { view.refreshQuestion = null; this.correctionRefreshRequired = false; }
            else this.message = '详情刷新失败，请按 r 重试核对；已阻止继续批改';
          });
        }
        this.message = '上次批改已成功但详情刷新失败；请按 r 重读核对后再继续'; return true;
      }
      const responseAsk = view.studentQuestion.data.ask_list[0] || {};
      const students = responseAsk.stu_list || [];
      const student = students[view.studentIndex || 0];
      const question = view.studentQuestion.question;
      if (str === '[' || str === ']') {
        const answerImages = (student?.answer_new || []).filter(item => Number(item.r_type) === 2 && (item.file_url || item.preview_url || item.url));
        if (!answerImages.length) { this.message = '当前学生没有图片答案'; return true; }
        view.answerImageIndex = Math.max(0, Math.min(answerImages.length - 1, (view.answerImageIndex || 0) + (str === ']' ? 1 : -1)));
        return true;
      }
      if (str === 'c' || str === 'o') {
        const answerImages = (student?.answer_new || []).filter(item => Number(item.r_type) === 2 && (item.file_url || item.preview_url || item.url));
        const image = answerImages[view.answerImageIndex || 0];
        let url;
        try { url = new URL(image?.file_url || image?.preview_url || image?.url || ''); } catch {}
        if (!url || url.protocol !== 'https:' || url.username || url.password) { this.message = '当前学生没有可信 HTTPS 图片答案链接'; return true; }
        url.search = '';
        url.hash = '';
        if (str === 'c') this.copyText(url.toString(), '已复制当前图片答案安全链接', '无法复制图片答案链接');
        else { this.openExternal(url.toString()); this.message = '已请求打开当前图片答案；若未打开可按 c 复制'; }
        return true;
      }
      if (str === 'i') {
        const images = (student?.answer_new || []).filter(item => Number(item.r_type) === 2);
        if (images.length !== 1) { this.message = images.length ? '当前小问包含多张图片；暂不支持单文件批注，避免错误拼接' : '当前小问没有图片答案，无需图片批注'; return true; }
        if (!this.live) { this.message = '测试模式不能上传批注图片'; return true; }
        if (view.studentQuestion.pendingCorrectionImageUrl) { this.message = `批注图片已就绪：${view.studentQuestion.pendingCorrectionImageUrl} · 判分后会自动附加`; return true; }
        this.correctionImagePendingParams = {
          kind: view.kind, taskId: view.taskId, examId: view.examId,
          question, ask: { ...view.studentQuestion.ask, ...responseAsk }, student,
        };
        this.correctionImagePendingAction = { type: 'correction-image-upload', student, view };
        this.correctionImagePathInput = '';
        this.message = '输入已标注 PNG/JPG 图片本地路径（最多 20MB）· Enter 继续确认 · Esc 取消';
        return true;
      }
      if (view.gradeDraft?.input !== undefined) {
        if (key.name === 'escape') { view.gradeDraft = null; this.message = '已取消半对分数输入'; return true; }
        if (key.name === 'backspace') { view.gradeDraft.input = view.gradeDraft.input.slice(0, -1); return true; }
        if (key.name === 'return' || key.name === 'enter') {
          const askScore = Number(responseAsk.ask_score ?? view.studentQuestion.ask.ask_score) || 0;
          const score = Number(view.gradeDraft.input);
          if (!Number.isInteger(score) || (askScore > 0 ? score < 1 || score >= askScore : score < 1 || score > 99)) {
            this.message = askScore > 0 ? `半对分数需为 1-${askScore - 1} 的整数` : '无分值题的半对比例需为 1-99';
            return true;
          }
          view.gradeDraft = { result: 3, score };
          this.prepareCorrectionConfirmation(view, student, responseAsk);
          return true;
        }
        if (str && /^\d$/.test(str) && view.gradeDraft.input.length < 5) view.gradeDraft.input += str;
        return true;
      }
      if (view.gradeDraft?.remarkInput !== undefined) {
        if (key.name === 'escape') { view.gradeDraft = null; this.message = '已取消评语输入'; return true; }
        if (key.name === 'backspace') { view.gradeDraft.remarkInput = view.gradeDraft.remarkInput.slice(0, -1); return true; }
        if (key.name === 'return' || key.name === 'enter') {
          if (!view.gradeDraft.result) { this.message = '先用 1/2/3 选择判分结论'; return true; }
          view.gradeDraft.remark = view.gradeDraft.remarkInput;
          delete view.gradeDraft.remarkInput;
          this.prepareCorrectionConfirmation(view, student, responseAsk);
          return true;
        }
        if (str && str.length === 1 && view.gradeDraft.remarkInput.length < 200) view.gradeDraft.remarkInput += str;
        return true;
      }
      if (['1', '2', '3'].includes(str)) {
        if (!student) { this.message = '请先选择学生作答'; return true; }
        if ([3, 4].includes(Number(student.current_status)) || Number(student.correct_status) === 1 || Number(student.isCorrectComplete) === 1 || Number(student.back_status) === 1) { this.message = '该学生作答已处理，不允许重复提交'; return true; }
        const askScore = Number(responseAsk.ask_score ?? view.studentQuestion.ask.ask_score) || 0;
        if (str === '3') { view.gradeDraft = { input: '' }; this.message = askScore > 0 ? `输入半对分数 1-${askScore - 1}，Enter 确认` : '输入半对比例 1-99，Enter 确认'; return true; }
        view.gradeDraft = { result: Number(str), score: str === '1' ? askScore : 0 };
        this.prepareCorrectionConfirmation(view, student, responseAsk);
        return true;
      }
      if (str === 'r') {
        if (!student) { this.message = '请先选择学生作答'; return true; }
        const askScore = Number(responseAsk.ask_score ?? view.studentQuestion.ask.ask_score) || 0;
        const currentDraft = view.gradeDraft || {};
        const result = currentDraft.result || Number(student.result) || 0;
        if (![1, 2, 3].includes(result)) { this.message = '先用 1/2/3 选择判分结论，再输入评语'; return true; }
        const score = currentDraft.score ?? Number(student.score) ?? 0;
        if (result === 3 && (askScore > 0 ? score < 1 || score >= askScore : score < 1 || score > 99)) { this.message = '先输入有效半对分值，再添加评语'; return true; }
        view.gradeDraft = { result, score, remarkInput: '' };
        this.message = '输入评语（最多 200 字）；Enter 加入本次批改，Esc 取消';
        return true;
      }
      if (str === 'a') {
        const asks = view.questions[view.index]?.ask_list || [];
        if (asks.length < 2) { this.message = '该题仅有一个小问'; return true; }
        view.askIndex = ((Number(view.askIndex) || 0) + 1) % asks.length;
        view.studentIndex = 0;
        return this.openCorrectionQuestion(view, view.questions[view.index]);
      }
      if (str === 't') {
        view.studentType = (Number(view.studentType || 0) + 1) % 4;
        view.studentIndex = 0;
        return this.openCorrectionQuestion(view, view.questions[view.index]);
      }
      if (key.name === 'up' || str === 'k') { view.studentIndex = Math.max(0, (view.studentIndex || 0) - 1); return true; }
      if (key.name === 'down' || str === 'j') { view.studentIndex = Math.min(Math.max(0, students.length - 1), (view.studentIndex || 0) + 1); return true; }
      return true;
    }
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
    if (key.name === 'return' || key.name === 'enter') return this.openCorrectionQuestion(view, view.questions[view.index]);
    if (str === 'g') return this.operation(() => this.loadCorrectionAiRecords(view));
    if (str === 'G') return this.operation(() => this.loadCorrectionAiStandards(view));
    if (str === 'C') return this.operation(() => this.loadCustomCorrectionStandards(view));
    if (str === 'A') return this.operation(async () => {
      const cls = view.classes[view.classIndex];
      const data = await this.features.loadAiCorrectionQuestions({
        objectType: view.objectType,
        objectId: view.kind === 'task' ? view.taskId : view.examId,
        receiveType: view.data?.receive_type ?? 0,
        classId: cls?.id || 0,
      });
      view.aiCandidates = data.questions;
      view.aiCandidateStandards = data.standards;
      view.aiSubjectId = data.subjectId;
      view.aiCandidateScroll = 0;
      this.message = `AI 批改候选 ${data.questions.length} 道题 · 选择学生后 Enter 确认提交`;
    });
    if (str === 'r') return this.operation(async () => {
      if (this.correctionRefreshRequired) { this.message = '上次批改结果尚未核对，请返回当前学生作答详情后按 r 重读'; return; }
      await this.fetchCorrection(view);
      this.message = `批改数据已刷新 · ${view.classes[view.classIndex].name} · ${view.questions.length} 道题`;
    });
    return true;
  }

  prepareCorrectionConfirmation(view, student, ask) {
    const draft = view.gradeDraft;
    const question = view.studentQuestion.question;
    const verdict = ({ 1: '答对', 2: '答错', 3: '半对' })[draft.result];
    const scoreLabel = Number(ask.ask_score) > 0 ? `${draft.score}/${ask.ask_score} 分` : `${draft.score}%`;
    const className = view.classes[view.classIndex]?.name || '当前班级';
    const objectName = `${view.kind === 'task' ? '作业' : '考试'}「${view.name}」`;
    this.confirmAction = { type: 'correction-submit', student, view, params: {
      kind: view.kind, taskId: view.taskId, examId: view.examId,
      question, ask: { ...view.studentQuestion.ask, ...ask }, student,
      result: draft.result, score: draft.score, remark: draft.remark || '',
      ...(view.studentQuestion.pendingCorrectionImageUrl ? { imageUrl: view.studentQuestion.pendingCorrectionImageUrl } : {}),
    } };
    const remarkText = draft.remark ? ` · 评语：${draft.remark}` : '';
    const reviewText = Number(student.correct_status) === 2 ? ' · AI 待审·人工复核' : '';
    this.message = `确认${objectName} · ${className} · 第${question.q_no ?? '-'}题 · ${student.stu_name || student.stu_id}：${verdict} ${scoreLabel}${reviewText}${remarkText}？按 y 保存 / n 取消`;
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
      view.result = await this.features.loadHandoutResults({ teaHandoutsId: view.teaHandoutsId, classId: cls.id, lessonId: view.lessons?.[view.lessonIndex || 0]?.lesson_id || 0 });
      return false;
    } catch (error) {
      if (!/无答题记录/.test(error.message)) throw error;
      view.result = { stu_list: [], summary: {} };
      return true;
    }
  }

  async loadHandoutLessonOptions(view, cls) {
    view.lessons = await this.features.loadHandoutLessons({ teaHandoutId: view.teaHandoutsId, classId: cls.id });
    if (!view.lessons.length) view.lessons = [{ lesson_id: 0, title: '全部' }];
    view.lessonIndex = 0;
  }

  async loadHandoutStatsView(view, type) {
    return this.operation(async () => {
      const cls = view.classes[view.classIndex];
      const lessonId = view.lessons?.[view.lessonIndex || 0]?.lesson_id || 0;
      view.statsRows = type === 'question'
        ? await this.features.loadHandoutQuestionStats({ teaHandoutId: view.teaHandoutsId, classId: cls.id, lessonId })
        : await this.features.loadHandoutKnowledgeStats({ teaHandoutId: view.teaHandoutsId, classId: cls.id, lessonId });
      view.statsView = type;
      view.statsIndex = 0;
      this.message = `${type === 'question' ? '逐题统计' : '知识点统计'} · ${view.statsRows.length} 项`;
    });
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
        })), classIndex: 0, result: null, index: 0, lessonIndex: 0, lessons: [],
      };
      const first = this.handoutResultView.classes[0];
      if (!first) { this.message = '该讲义还未发送到班级'; return true; }
      await this.loadHandoutLessonOptions(this.handoutResultView, first);
      const empty = await this.fetchHandoutResult(this.handoutResultView, first);
      const students = this.handoutResultView.result.stu_list || [];
      this.message = `「${row.name}」· ${first.name} · ${empty ? '无答题记录' : `${students.length} 名学生`} · Tab 切换班级 · Esc 返回`;
    });
  }

  async handleHandoutResult(str, key = {}) {
    const view = this.handoutResultView;
    if (!view) return true;
    if (view.rateListView) {
      if (key.name === 'escape' || str === 'b' || str === 'g') { view.rateListView = false; this.message = '返回讲义结果'; return true; }
      if (str === 'r') return this.operation(async () => {
        view.rateList = await this.features.loadHandoutRateList(view.teaHandoutsId);
        view.rateListIndex = Math.min(view.rateListIndex || 0, Math.max(0, view.rateList.length - 1));
        this.message = `得分率分布已刷新 · ${view.rateList.length} 个区间`;
      });
      if (key.name === 'up' || str === 'k') { view.rateListIndex = Math.max(0, (view.rateListIndex || 0) - 1); return true; }
      if (key.name === 'down' || str === 'j') { view.rateListIndex = Math.min(Math.max(0, view.rateList.length - 1), (view.rateListIndex || 0) + 1); return true; }
      return true;
    }
    if (view.statsView) {
      if (key.name === 'escape' || str === 'b' || str === 'q' || str === 'n') { view.statsView = null; this.message = '返回讲义结果'; return true; }
      if (str === 'r') return this.loadHandoutStatsView(view, view.statsView);
      if (key.name === 'down' || str === 'j') { view.statsIndex = Math.min(Math.max(0, view.statsRows.length - 1), view.statsIndex + 1); return true; }
      if (key.name === 'up' || str === 'k') { view.statsIndex = Math.max(0, view.statsIndex - 1); return true; }
      return true;
    }
    if (view.studentDetail) {
      const questions = view.studentDetail.q_list;
      if (key.name === 'escape' || str === 'b') { view.studentDetail = null; this.message = '返回讲义学生列表'; return true; }
      const selectedQuestion = questions[view.studentDetailIndex] || {};
      const attachments = [];
      const collectAttachments = (value, path = '') => {
        if (Array.isArray(value)) value.forEach((item, index) => collectAttachments(item, `${path}[${index}]`));
        else if (value && typeof value === 'object') Object.entries(value).forEach(([field, item]) => collectAttachments(item, path ? `${path}.${field}` : field));
        else if (typeof value === 'string' && /(?:url|file|image|img|attach|resource)/i.test(path)) {
          try {
            const url = parseSafeExternalUrl(value, ['https:']);
            if (url) {
              url.search = '';
              url.hash = '';
              if (!attachments.some(item => item.url === url.toString())) attachments.push({ path, url: url.toString() });
            }
          } catch {}
        }
      };
      collectAttachments(selectedQuestion);
      if (attachments.length && (str === 'o' || str === 'c' || key.name === 'left' || key.name === 'right')) {
        const current = Number(view.studentAttachmentIndex) || 0;
        const index = key.name === 'left' ? (current + attachments.length - 1) % attachments.length : key.name === 'right' ? (current + 1) % attachments.length : current % attachments.length;
        view.studentAttachmentIndex = index;
        const attachment = attachments[index];
        if (str === 'c') this.copyText(attachment.url, '已复制清理签名参数后的附件链接', '无法复制附件链接，请从原始字段确认');
        else if (str === 'o') { this.openExternal(attachment.url); this.message = `已请求打开附件 ${index + 1}/${attachments.length}（${attachment.path}）`; }
        else this.message = `附件 ${index + 1}/${attachments.length} · ${attachment.path}`;
        return true;
      }
      if (str === 'v') { view.studentDetailRawQuestion = !view.studentDetailRawQuestion; view.studentDetailRawScroll = 0; this.message = view.studentDetailRawQuestion ? '显示当前题目与小问的其它原始字段' : '返回题目摘要'; return true; }
      if (view.studentDetailRawQuestion && (key.name === 'down' || str === 'j')) { view.studentDetailRawScroll = (view.studentDetailRawScroll || 0) + 1; return true; }
      if (view.studentDetailRawQuestion && (key.name === 'up' || str === 'k')) { view.studentDetailRawScroll = Math.max(0, (view.studentDetailRawScroll || 0) - 1); return true; }
      if (key.name === 'down' || str === 'j') { view.studentDetailIndex = Math.min(Math.max(0, questions.length - 1), view.studentDetailIndex + 1); view.studentAttachmentIndex = 0; return true; }
      if (key.name === 'up' || str === 'k') { view.studentDetailIndex = Math.max(0, view.studentDetailIndex - 1); view.studentAttachmentIndex = 0; return true; }
      if (str === 'r') return this.operation(async () => {
        view.studentDetail = await this.features.loadHandoutStudentDetail({ teaHandoutId: view.teaHandoutsId, studentId: view.studentId, lessonId: view.lessons?.[view.lessonIndex || 0]?.lesson_id || 0 });
        view.studentDetailIndex = 0;
        this.message = `学生答题明细已刷新 · ${questions.length} 题`;
      });
      return true;
    }
    const students = view.result?.stu_list || [];
    if (key.name === 'escape' || str === 'b') { this.handoutResultView = null; this.message = '已关闭讲义结果'; return true; }
    if (key.name === 'tab' && view.classes.length > 1) {
      view.classIndex = (view.classIndex + 1) % view.classes.length;
      view.index = 0;
      return this.operation(async () => {
        const cls = view.classes[view.classIndex];
        await this.loadHandoutLessonOptions(view, cls);
        const empty = await this.fetchHandoutResult(view, cls);
        this.message = `${view.handoutName} · ${cls.name} · ${empty ? '无答题记录' : `${(view.result.stu_list || []).length} 名学生`}`;
      });
    }
    if ((str === 'l' || key.name === 'right') && view.lessons?.length > 1) {
      return this.operation(async () => {
        view.lessonIndex = ((view.lessonIndex || 0) + 1) % view.lessons.length;
        view.index = 0;
        const cls = view.classes[view.classIndex];
        const empty = await this.fetchHandoutResult(view, cls);
        const lesson = view.lessons[view.lessonIndex];
        this.message = `${lesson.title || `课次 ${lesson.lesson_id}`} · ${empty ? '无答题记录' : `${view.result.stu_list.length} 名学生`}`;
      });
    }
    if (key.name === 'down' || str === 'j') { view.index = Math.min(Math.max(0, students.length - 1), view.index + 1); return true; }
    if (key.name === 'up' || str === 'k') { view.index = Math.max(0, view.index - 1); return true; }
    if (str === 'g') return this.operation(async () => {
      view.rateList = await this.features.loadHandoutRateList(view.teaHandoutsId);
      view.rateListIndex = 0;
      view.rateListView = true;
      this.message = `得分率分布 · ${view.rateList.length} 个区间`;
    });
    if (str === 'q' || str === 'n') return this.loadHandoutStatsView(view, str === 'q' ? 'question' : 'knowledge');
    if (key.name === 'return' || key.name === 'enter') {
      const student = students[view.index];
      if (!student?.stu_id) { this.message = '所选学生缺少有效 ID'; return true; }
      return this.operation(async () => {
        view.studentId = Number(student.stu_id);
        view.studentName = student.stu_name || String(student.stu_id);
        view.studentDetail = await this.features.loadHandoutStudentDetail({ teaHandoutId: view.teaHandoutsId, studentId: view.studentId, lessonId: view.lessons?.[view.lessonIndex || 0]?.lesson_id || 0 });
        view.studentDetailIndex = 0;
        this.message = `${view.studentName} · ${view.studentDetail.q_list.length} 道题 · 只读`;
      });
    }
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
    if (this.evaluationExportMode) {
      if (key.name === 'escape') { this.evaluationExportMode = null; this.message = '已取消综合评价导出'; }
      else if (str === 's' || str === 'c') {
        const { objectType } = this.evaluationExportMode;
        const mode = str === 's' ? 'summary' : 'current';
        this.evaluationExportMode = null;
        this.evaluationExportPath = { type: 'evaluation-export', mode, objectType };
        this.evaluationExportPathInput = '';
        this.message = '输入 XLSX 保存路径（绝不覆盖已有文件）；Enter 导出，Esc 取消';
      }
      return true;
    }
    if (this.evaluationExportPathInput !== undefined) {
      if (key.name === 'escape') { this.evaluationExportPathInput = undefined; this.evaluationExportPath = null; this.message = '已取消综合评价导出'; }
      else if (key.name === 'backspace') this.evaluationExportPathInput = this.evaluationExportPathInput.slice(0, -1);
      else if (key.name === 'space') this.evaluationExportPathInput += ' ';
      else if (key.name === 'return' || key.name === 'enter') {
        const filePath = this.evaluationExportPathInput.trim();
        const action = this.evaluationExportPath;
        this.evaluationExportPathInput = undefined; this.evaluationExportPath = null;
        if (!filePath) this.message = 'XLSX 保存路径不能为空';
        else return this.operation(async () => {
          const result = await this.features.exportEvaluation({ ...action, type: action.objectType, filePath });
          this.message = `综合评价 XLSX 已安全保存：${result.filePath}（${result.size} 字节）`;
        });
      } else if (str && str.length === 1 && !/[\x00-\x1f\x7f]/.test(str) && this.evaluationExportPathInput.length < 1024) this.evaluationExportPathInput += str;
      if (this.evaluationExportPathInput !== undefined) this.message = `XLSX 保存路径：${this.evaluationExportPathInput} · Enter 导出 · Esc 取消`;
      return true;
    }
    if (this.featurePage === 'evaluation' && (this.evalKeywordInput !== null || this.evalDateInput !== null)) {
      const keywordMode = this.evalKeywordInput !== null;
      const value = keywordMode ? this.evalKeywordInput : this.evalDateInput;
      if (key.name === 'escape') { this.evalKeywordInput = null; this.evalDateInput = null; this.message = '已取消筛选输入'; }
      else if (key.name === 'backspace') { if (keywordMode) this.evalKeywordInput = value.slice(0, -1); else this.evalDateInput = value.slice(0, -1); }
      else if (key.name === 'return' || key.name === 'enter') {
        if (keywordMode) this.evalKeyword = value.trim().slice(0, 100);
        else {
          const [startDate = '', endDate = '', ...extra] = value.split(',').map(item => item.trim());
          const valid = date => !date || (/^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date);
          if (extra.length || !value.includes(',') || !valid(startDate) || !valid(endDate) || Boolean(startDate) !== Boolean(endDate) || (startDate && endDate && startDate > endDate)) { this.message = '日期格式无效，输入 YYYY-MM-DD,YYYY-MM-DD，或两个日期都留空表示服务端默认范围'; return true; }
          this.evalStartDate = startDate; this.evalEndDate = endDate;
        }
        this.evalKeywordInput = null; this.evalDateInput = null;
        if (this.features.report) return this.queryEvaluation();
        this.message = keywordMode ? `关键词筛选已设为「${this.evalKeyword || '全部'}」` : '日期范围已更新';
      } else if (str) {
        if (keywordMode && [...value].length < 100) this.evalKeywordInput += str;
        else if (!keywordMode && /^[0-9,-]$/.test(str) && value.length < 21) this.evalDateInput += str;
      }
      return true;
    }
    if (this.featurePage === 'evaluation' && !this.featureDetail && str === '/') { this.evalKeywordInput = this.evalKeyword; this.message = '输入关键词，最多 100 字符；Enter 查询，Esc 取消'; return true; }
    if (this.featurePage === 'evaluation' && !this.featureDetail && str === 'd') { this.evalDateInput = ''; this.message = '输入 YYYY-MM-DD,YYYY-MM-DD；两个日期都留空表示服务端默认范围'; return true; }
    // 课堂工作台内部视图（学生/内容）独立处理，避免与班级列表键位冲突。
    if (this.featurePage === 'classroom' && this.features?.classroomWorkspace) return this.handleClassroomWorkspace(str, key);
    const rows = this.featureRows;
      if (this.featurePage === 'evaluation' && this.features.report && !this.featureDetail && str === 'x') {
      this.confirmAction = { type: 'evaluation-export', mode: 'choose', objectType: this.featureType };
      this.message = '确认导出综合评价 XLSX？将按当前班级、学科、筛选和服务端日期范围生成文件。按 y 确认 / n 取消';
      return true;
    }
      if (this.featurePage === 'evaluation' && this.features.report && !this.featureDetail && str === 'X') {
      this.confirmAction = { type: 'evaluation-export', mode: 'current', objectType: this.featureType };
      this.message = `确认导出当前${this.featureType === 'group' ? '小组' : '学生'}报表 XLSX？按 y 确认 / n 取消`;
      return true;
    }
    if (this.featureDetail) {
      if (key.name === 'tab') { this.featureDetail = false; this.featureDetailRaw = false; this.featurePage = 'evaluation'; return true; }
      if (this.featurePage === 'evaluation' && str === 'X') {
        const row = this.features.report?.[`${this.featureType}_list`]?.[this.featureClassIndex];
        if (!row) { this.message = '当前评价对象不存在，请返回报表后重新选择'; return true; }
        this.confirmAction = { type: 'evaluation-export', mode: 'detail', objectType: this.featureType, row };
        this.message = `确认导出「${row.name || '当前对象'}」评分明细 XLSX？按 y 确认 / n 取消`;
        return true;
      }
      if (str === 'v') {
        this.featureDetailRaw = !this.featureDetailRaw;
        this.featureDetailRawScroll = 0;
        this.message = this.featureDetailRaw ? '显示选中评价记录的原始字段' : '返回评价明细摘要';
        return true;
      }
      if (this.featureDetailRaw && (key.name === 'up' || str === 'k')) { this.featureDetailRawScroll = Math.max(0, (this.featureDetailRawScroll || 0) - 1); return true; }
      if (this.featureDetailRaw && (key.name === 'down' || str === 'j')) { this.featureDetailRawScroll = (this.featureDetailRawScroll || 0) + 1; return true; }
      if (!this.featureDetailRaw && str === 'g' && this.featurePage === 'evaluation') {
        const nextType = this.featureType === 'student' ? 'group' : 'student';
        const nextRows = this.features.report?.[`${nextType}_list`] || [];
        if (!nextRows.length) { this.message = `当前报表没有${nextType === 'student' ? '学生' : '小组'}记录`; return true; }
        this.featureType = nextType;
        this.featureIndex = 0;
        this.featureClassIndex = 0;
        this.featureDetailRaw = false;
        return this.operation(async () => {
          await this.features.loadEvaluationDetail(this.featureType, nextRows[0]);
          this.message = `${nextRows[0].name || (nextType === 'student' ? '学生' : '小组')} · ${this.features.detail.detail_list.length} 条评价明细`;
        });
      }
      if (key.name === 'up' || str === 'k') { if (this.featureDetailRaw) this.featureDetailRawScroll = Math.max(0, (this.featureDetailRawScroll || 0) - 1); else { this.featureIndex = Math.max(0, this.featureIndex - 1); this.featureDetailRawScroll = 0; } }
      else if (key.name === 'down' || str === 'j') { if (this.featureDetailRaw) this.featureDetailRawScroll = (this.featureDetailRawScroll || 0) + 1; else { this.featureIndex = Math.min(Math.max(0, rows.length - 1), this.featureIndex + 1); this.featureDetailRawScroll = 0; } }
      else if (str === 'b' || key.name === 'escape') { this.featureDetail = false; this.featureDetailRaw = false; this.featureIndex = this.featureClassIndex; }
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

  copyText(value, successMessage = '正在复制预览链接…', failureMessage = '无法访问系统剪贴板，请手动复制界面中的链接') {
    const command = process.platform === 'darwin' ? ['pbcopy', []] : process.platform === 'win32' ? ['clip', []] : ['xclip', ['-selection', 'clipboard']];
    const child = require('node:child_process').spawn(command[0], command[1]);
    let failed = false;
    child.on('error', () => { failed = true; this.message = failureMessage; this.onChange(); });
    child.on('close', code => { if (code !== 0 && !failed) { this.message = failureMessage; this.onChange(); } });
    child.stdin.end(value);
    this.message = successMessage;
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
    if (str === 'M' && this.classroomView === 'students') {
      const student = rows[this.featureIndex];
      if (!this.live || !student) { this.message = '请先选择当前课堂名册中的学生'; return true; }
      return this.openClassroomStudentMessages(student);
    }
    const active = this.features.classroomLive.active;
    if (this.classroomView === 'live' && active?.kind === 'quick' && str === 'd') {
      this.classroomQuickDetail = !this.classroomQuickDetail;
      this.featureIndex = 0;
      this.message = this.classroomQuickDetail ? '快速作答学生明细；1/2 对选中学生评分' : '快速作答选项汇总';
      return true;
    }
    if (this.classroomView === 'live' && active?.kind === 'photo' && str === 'c') {
      this.confirmAction = { type: 'classroom-correction-toggle', active: !active.correcting };
      this.message = `${active.correcting ? '确认结束' : '选择批改类型（抓包值）'} · 当前对象 ${active.objectId} · 按 1/2 选择 correct_type，再按 y 确认`;
      return true;
    }
    if (this.classroomView === 'live' && active?.kind === 'photo' && str === 's') return this.operation(async () => {
      active.correctionStatus = await this.features.loadClassroomCorrectionStatus(3, active.objectId);
      this.message = `批改状态：完成 ${active.correctionStatus.complete} · 未完成 ${active.correctionStatus.incomplete} · 未提交 ${active.correctionStatus.notSubmitted}`;
    });
    if (this.classroomView === 'live' && active?.kind === 'quick' && (key.name === 'up' || key.name === 'down' || str === 'j' || str === 'k')) {
      const count = rows.length;
      if (count) this.featureIndex = (this.featureIndex + ((key.name === 'up' || str === 'k') ? count - 1 : 1)) % count;
      return true;
    }
    if (this.classroomView === 'live' && str === 'o') {
      if (!this.live) { this.message = '测试模式不能上传课堂照片'; return true; }
      if (this.classroomActionBusy || active) { this.message = '当前已有课堂互动操作'; return true; }
      this.classroomPhotoPathInput = '';
      this.message = '输入 PNG 图片路径 · Enter 上传并发起拍照作答 · Esc 取消';
      return true;
    }
    if (this.classroomView === 'live' && active?.kind === 'quick' && str === 'd') {
      this.classroomQuickDetail = !this.classroomQuickDetail;
      this.featureIndex = 0;
      this.message = this.classroomQuickDetail ? '快速作答学生明细；1/2 对选中学生评分' : '快速作答选项汇总';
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
        const student = this.classroomQuickDetail ? rows[this.featureIndex] : null;
        const answers = this.features.classroomLive.results?.result_list || [];
        const chosen = answers[this.featureIndex];
        const studentId = this.classroomQuickDetail ? Number(student?.stu_id ?? student?.id) : 0;
        if (!studentId) { this.message = this.classroomQuickDetail ? '当前明细没有有效学生 ID' : '请先按 d 打开答题学生明细并选中学生'; return true; }
        this.confirmAction = { type: 'classroom-tool-grade', score: Number(str), studentId, objectId: active.objectId, objectType: 6 };
        this.message = `确认给快速作答学生 ${student.stu_name || student.name || ''} ${str} 分？按 y 确认 / n 取消`;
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
    if (str === 'A') { this.classroomView = 'analysis'; this.classroomAnalysisTab ||= 'participation'; this.classroomAnalysisPage ||= 0; this.message = this.features.classroomLive.analysis ? '最近一次课堂分析' : '暂无课堂分析，请按 a 生成'; return true; }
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
    if (str === 'O' && this.classroomView === 'live') {
      this.classroomRankDescending = !this.classroomRankDescending;
      this.message = `课堂排名已按分数${this.classroomRankDescending ? '降序' : '升序'}排列`;
      return true;
    }
    if (str === 'm') return this.operation(async () => { await this.features.loadClassroomRank(this.features.classroomInfo?.lesson_id); this.classroomView = 'live'; this.classroomViewMode = 'ranking'; this.message = `课堂排名已更新：${this.features.classroomLive.ranking.length} 人`; });
    if (this.classroomView === 'live' && this.features.classroomLive.tools.length && (key.name === 'return' || key.name === 'enter')) {
      const tool = this.features.classroomLive.tools[this.featureIndex];
      if (!tool?.file_url) { this.message = '选中的教学工具没有可打开的链接'; return true; }
      try {
        const parsed = new URL(tool.file_url);
        if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('教学工具链接协议不安全');
        await this.features.reportOfficePreviewUsage(parsed.toString());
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
        const student = this.classroomQuickDetail ? rows[this.featureIndex] : null;
        const studentId = Number(student?.stu_id ?? student?.id);
        if (!studentId) { this.message = '请先按 d 打开答题学生明细并选中学生'; return true; }
        this.confirmAction = { type: 'classroom-tool-grade', score: Number(str), studentId, objectId: active.objectId, objectType: 6 };
        this.message = `确认给快速作答学生 ${student.stu_name || student.name || ''} ${str} 分？按 y 确认 / n 取消`;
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
      if (str === 'v') { this.classroomAnalysisRaw = !this.classroomAnalysisRaw; this.classroomAnalysisRawScroll = 0; return true; }
      if (this.classroomAnalysisRaw && (key.name === 'up' || str === 'k')) { this.classroomAnalysisRawScroll = Math.max(0, (this.classroomAnalysisRawScroll || 0) - 1); return true; }
      if (this.classroomAnalysisRaw && (key.name === 'down' || str === 'j')) { this.classroomAnalysisRawScroll = (this.classroomAnalysisRawScroll || 0) + 1; return true; }
      if (str === 'a') { this.classroomAnalysisRaw = false; this.confirmAction = { type: 'classroom-analysis' }; this.message = '确认重新生成当前课堂分析？按 y 确认 / n 取消'; return true; }
      if (str === 'h' || str === 'l' || key.name === 'right' || key.name === 'left') {
        const direction = str === 'h' || key.name === 'left' ? -1 : 1;
        const index = tabs.findIndex(([id]) => id === this.classroomAnalysisTab);
        this.classroomAnalysisRaw = false;
        this.classroomAnalysisTab = tabs[(index + direction + tabs.length) % tabs.length][0];
        this.classroomAnalysisPage = 0; this.featureIndex = 0; return true;
      }
      if (!this.classroomAnalysisRaw && (key.name === 'pageup' || str === '[')) { this.classroomAnalysisPage = Math.max(0, (this.classroomAnalysisPage || 0) - 1); this.featureIndex = 0; return true; }
      if (!this.classroomAnalysisRaw && (key.name === 'pagedown' || str === ']')) { this.classroomAnalysisPage = (this.classroomAnalysisPage || 0) + 1; this.featureIndex = 0; return true; }
      if (str === 'A') { this.classroomAnalysisRaw = false; this.classroomView = 'students'; return true; }
      const [, , field] = tabs.find(([id]) => id === this.classroomAnalysisTab) || tabs[0];
      const list = Array.isArray(analysis[field]) ? analysis[field] : [];
      const pageSize = 10; const pages = Math.max(1, Math.ceil(list.length / pageSize));
      this.classroomAnalysisPage = Math.min(this.classroomAnalysisPage || 0, pages - 1);
      if (key.name === 'up' || str === 'k') this.featureIndex = Math.max(0, this.featureIndex - 1);
      else if (key.name === 'down' || str === 'j') this.featureIndex = Math.min(Math.max(0, Math.min(pageSize, list.length - (this.classroomAnalysisPage || 0) * pageSize) - 1), this.featureIndex + 1);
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
        this.classroomDrawPointer = null;
        this.message = `批注预览：第 ${this.features.classroomDrawPage} 页`;
        return true;
      }
      if (str === 'u' || str === 'U') {
        const page = `page_${this.features.classroomDrawPage || drawPageNumbers[0] || 1}`;
        const drafts = this.classroomDrawDraft(page);
        if (str === 'U') drafts.length = 0;
        else drafts.pop();
        this.classroomDrawPointer = null;
        this.message = str === 'U' ? `已清空 ${page} 本地草稿；服务端批注未改动` : `已撤销 ${page} 最后一笔本地草稿；服务端批注未改动`;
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
        const url = this.currentHandoutPreviewUrl();
        return this.operation(async () => {
          await this.features.reportOfficePreviewUsage(url);
          this.openExternal(url);
          this.message = '原始讲义预览已请求浏览器打开';
        });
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

  openClassroomStudentMessages(student) {
    return this.operation(async () => {
      const features = this.features;
      const lessonId = features.classroomInfo?.lesson_id;
      this.classroomStudentMessages = null;
      try {
        const rows = await features.loadClassroomStudentMessages(student.stu_id);
        if (this.features !== features || features.classroomClosed || features.classroomInfo?.lesson_id !== lessonId) return;
        this.classroomStudentMessages = { student, rows, scroll: 0 };
        this.message = '课堂学生对话 · 只读';
      } catch (error) {
        if (Number(error.code) === 50 && this.features === features) {
          features.classroomClosed = true;
          this.stopClassroomPolling();
          throw new Error('课堂已结束，轮询已停止');
        }
        throw error;
      }
    });
  }

  handleClassroomStudentMessages(str, key = {}) {
    const view = this.classroomStudentMessages;
    if (str === 'q' || str === 'Q') { this.stopClassroomPolling(); return false; }
    if (key.name === 'escape' || str === 'b') { this.classroomStudentMessages = null; this.message = '返回学生在线名册'; }
    else if (str === 'r') return this.openClassroomStudentMessages(view.student);
    else if (key.name === 'up' || str === 'k') view.scroll = Math.max(0, view.scroll - 1);
    else if (key.name === 'down' || str === 'j') view.scroll += 1;
    return true;
  }

  async queryEvaluation() {
    const selected = this.evaluationClasses[this.featureClassIndex];
    const option = this.features.evalOptions.find(item => Number(item.class_id) === Number(selected?.class_id));
    if (!option) { this.message = '请先选班级'; return true; }
    return this.operation(async () => {
      const report = await this.features.loadEvaluation({ classId: Number(option.class_id), subjectId: 0, keyword: this.evalKeyword, startDate: this.evalStartDate || undefined, endDate: this.evalEndDate || undefined, sort: ['score_desc', 'score_asc', 'name_asc', 'count_desc'][this.evalSortIndex] });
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
      app.closePaperScanner();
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
module.exports = { App, clip, bootstrapSession, safeExternalUrl, buildAnalysisReportPrompt };
