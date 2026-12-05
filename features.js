// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { ApiError } = require('./api');
const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { parseSafeExternalUrl } = require('./safe-url');
const { streamAssistantCompletion } = require('./ai-stream');
const { buildAnswerSheetDraft, buildAnswerSheetPayload, optionsFromDraft } = require('./answer-sheet');
const {
  applyKnowledgeCheckResult, buildBulkAddQuestions, buildKnowledgeCheckPayload,
  buildQuestionSavePayload, normalizeQuestionPreview, questionFingerprint, selectedKnowledgeIds,
} = require('./question-editor');

function checkedArray(data, key, label) {
  if (!Array.isArray(data?.[key])) throw new ApiError(`${label}响应格式不符合预期`);
  return data[key];
}

function cloneQuestion(value) {
  return JSON.parse(JSON.stringify(value));
}

function isObjectValue(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function questionContext(value) {
  const stageId = Number(value?.stage_id ?? value?.stageId);
  const subjectId = Number(value?.subject_id ?? value?.subjectId);
  if (![1, 2, 3].includes(stageId) || !Number.isSafeInteger(subjectId) || subjectId <= 0) {
    throw new ApiError('题目缺少网页请求上下文 stage_id/subject_id');
  }
  return { stage_id: stageId, subject_id: subjectId };
}

function comparableQuestion(question) {
  const value = cloneQuestion(question);
  delete value.is_deal_error;
  for (const ask of value.ask_list || []) {
    for (const option of ask.option_list || []) {
      delete option.answer_list;
      delete option.answer_input;
      delete option.answer_edit_index;
    }
  }
  return value;
}

function questionSaveMatches(expected, saved) {
  const wanted = comparableQuestion(expected);
  const actual = comparableQuestion(saved);
  const fields = ['q_num', 'category', 'degree', 'better', 'share', 'qk_list', 'content', 'c_id', 'old_cid', 'q_type_id', 'ability_id_list', 'ability_list', 'ask_list'];
  return fields.every(field => JSON.stringify(wanted[field]) === JSON.stringify(actual[field]));
}

function examScoreNumber(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function examMarkingVersion(data) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

function currentExamId(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError(`${label} ID 无效`);
  return id;
}

function buildCurrentExamMakePaperPayload({ task, groups, template, sort, text }) {
  const validId = (value, label, allowZero = false) => {
    const id = Number(value);
    if (value == null || value === '' || !Number.isSafeInteger(id) || id < (allowZero ? 0 : 1)) throw new ApiError(`${label}无效，请重新读取试卷`);
    return id;
  };
  const score = value => {
    const number = Number(value);
    if (value == null || value === '' || !Number.isFinite(number) || number < 0) throw new ApiError('小问分值无效');
    return number;
  };
  const askScore = ask => {
    const fillScores = ask.fill_score;
    if (!Array.isArray(fillScores) || !fillScores.length || !fillScores.every(value => value != null && value !== '')) return score(ask.score);
    const parts = fillScores.map(score);
    if (Math.abs(parts.reduce((sum, value) => sum + value, 0) - score(ask.score)) > 1e-6) throw new ApiError('填空题各空分值与总分不一致');
    return parts;
  };
  const groupTypes = { '由易到难': 'easy_hard', '由难到易': 'hard_easy', '自定义': 'custom' };
  const templateLabels = ['主标题', '副标题', '装订线', '保密标记', '试卷信息栏', '考生输入栏', '誊分栏', '注意事项', '大题及注释', '大题评分区'];
  if (!Array.isArray(template) || !groupTypes[sort]) throw new ApiError('试卷排版配置无效');
  const baseConfig = Object.fromEntries(['title', 'subtitle', 'line', 'secrecy', 'paper_info', 'stu_input', 'score', 'notice', 'ques_desc', 'ques_score'].map((key, index) => [key, template.includes(templateLabels[index]) ? 1 : 0]));
  baseConfig.group_type = groupTypes[sort];
  if (!Array.isArray(groups)) throw new ApiError('试卷分组数据无效');
  const unsupported = [];
  const inconsistent = [];
  let questionNumber = 0;
  const questions = groups.map((group, groupIndex) => {
    if (!Array.isArray(group?.items)) throw new ApiError('试卷分组数据无效');
    let current = null;
    const list = [];
    for (const item of group.items) {
      if (item?.paperSource) {
        current = null;
        if (!Array.isArray(item.ask_list) || !item.ask_list.length) throw new ApiError('试卷小问信息不完整');
        const source = item.paperSource;
        if (item.ask_list.some(ask => [4, '4'].includes(ask.display) || ask.type === '连线题' || ask.linkOptions)) unsupported.push(++questionNumber);
        list.push({
          q_id: validId(item.q_id ?? source.q_id, '试题 ID'),
          q_no: ++questionNumber,
          q_type_id: validId(source.q_type_id ?? 0, '题目类型 ID', true),
          ask_list: item.ask_list.map((ask, index) => ({
            ask_id: validId(ask.ask_id ?? ask.id, '小问 ID'), ask_no: index + 1,
            display: validId(ask.display, '展示形式'), score: askScore(ask),
          })),
        });
        continue;
      }
      const source = item?.sourceQuestion;
      const ask = source?.ask_list?.[item.sourceAskIndex];
      if (!source || !ask) throw new ApiError('试题缺少资源标识，请从习题库重新引用');
      if ([4, '4'].includes(ask.display) || ask.type === '连线题' || ask.linkOptions) unsupported.push(++questionNumber);
      const questionId = validId(source.id, '试题 ID');
      if (!current || current.q_id !== questionId) {
        current = { q_id: questionId, q_no: ++questionNumber, q_type_id: validId(source.q_type_id ?? source.type_id ?? 0, '题目类型 ID', true), ask_list: [] };
        list.push(current);
      }
      current.ask_list.push({
        ask_id: validId(ask.ask_id ?? ask.id, '小问 ID'), ask_no: current.ask_list.length + 1,
        display: validId(ask.display, '展示形式'), score: askScore({ ...ask, score: item.score, fill_score: item.fill_score }),
      });
    }
    for (const question of list) {
      const displays = new Set(question.ask_list.map(ask => String(Number(ask.display))));
      if (displays.size > 1) inconsistent.push(question.q_no);
    }
    for (const question of list) if (new Set(question.ask_list.map(ask => ask.ask_id)).size !== question.ask_list.length) throw new ApiError('同一道题的小问标识重复');
    return { group_no: groupIndex + 1, group_name: group.title, q_list: list };
  });
  if (unsupported.length) throw new ApiError(`第 ${unsupported.join('、')} 题包含连线题，暂不支持保存试卷或生成答题卡`);
  if (inconsistent.length) throw new ApiError(`第 ${inconsistent.join('、')} 题的一题多问展示形式不一致`);
  if (!text || typeof text !== 'object' || Array.isArray(text) || !String(text.title || '').trim()) throw new ApiError('请填写试卷标题');
  return { exam_subject_id: validId(task?.exam_subject_id, '考试科目 ID'), paper_id: validId(task?.paper_id ?? 0, '试卷 ID', true), base_config: baseConfig, name: text.title, subtitle: text.subtitle || '', input_cols: text.studentInfo == null ? '' : String(text.studentInfo), notices: text.notice == null ? '' : String(text.notice), questions };
}

function buildCurrentExamEditorDraft(preview, task) {
  const data = preview?.data?.base_config ? preview.data : preview;
  if (!data?.base_config || !Array.isArray(data.questions) || !data.questions.length) throw new ApiError('试卷预览数据不完整');
  if (data.paper_id != null && task?.paper_id != null && Number(data.paper_id) !== Number(task.paper_id)) throw new ApiError('预览内容与当前试卷不一致');
  const templateKeys = ['title', 'subtitle', 'line', 'secrecy', 'paper_info', 'stu_input', 'score', 'notice', 'ques_desc', 'ques_score'];
  const templateLabels = ['主标题', '副标题', '装订线', '保密标记', '试卷信息栏', '考生输入栏', '誊分栏', '注意事项', '大题及注释', '大题评分区'];
  const sortLabels = { easy_hard: '由易到难', hard_easy: '由难到易', custom: '自定义' };
  const base = data.base_config;
  if (!sortLabels[base.group_type] || templateKeys.some(key => ![0, 1].includes(Number(base[key])))) throw new ApiError('试卷模板或排序配置不完整');
  const groups = data.questions.map((group, groupIndex) => {
    if (group?.group_no == null || !Array.isArray(group.q_list)) throw new ApiError('试卷题组数据不完整');
    return { title: String(group.group_name || '题组 ' + group.group_no), sourceGroupNo: group.group_no, sourceIndex: groupIndex, items: group.q_list.map(question => {
      if (question?.q_id == null || !Array.isArray(question.ask_list) || !question.ask_list.length) throw new ApiError('试卷题目或小问数据不完整');
      if (question.ask_list.some(ask => (ask.ask_id ?? ask.id) == null || ask.display == null || ask.score == null)) throw new ApiError('试卷小问缺少 ID、展示形式或分值');
      return { paperSource: { ...question }, q_id: question.q_id, ask_list: question.ask_list.map(ask => ({ ...ask, fill_score: Array.isArray(ask.fill_score) ? ask.fill_score.map(Number) : ask.fill_score })) };
    }) };
  });
  const text = { title: String(data.name || ''), subtitle: String(data.subtitle || ''), studentInfo: data.input_cols == null ? '' : String(data.input_cols), notice: data.notices == null ? '' : String(data.notices) };
  return { groups, template: templateKeys.flatMap((key, index) => Number(base[key]) === 1 ? [templateLabels[index]] : []), sort: sortLabels[base.group_type], text, task: { ...task, exam_subject_id: Number(data.exam_subject_id ?? task.exam_subject_id), paper_id: Number(data.paper_id ?? task.paper_id) } };
}

function validExamDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validExamTime(value) {
  if (typeof value !== 'string' || !/^\d{2}:\d{2}$/.test(value)) return false;
  const [hour, minute] = value.split(':').map(Number);
  return hour <= 23 && minute <= 59;
}

function uniqueCurrentExamRows(rows, normalize, key = row => row.id) {
  const seen = new Set();
  return rows.map(source => {
    const row = normalize(source);
    const rowKey = key(row);
    if (seen.has(rowKey)) throw new ApiError('考试工作台返回重复记录');
    seen.add(rowKey);
    return row;
  });
}

function examMarkingText(value) {
  if (Array.isArray(value)) return value.map(examMarkingText).filter(Boolean).join('、');
  if (value && typeof value === 'object') return examMarkingText(value.content || value.answer || value.text);
  return String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/&(?:nbsp|amp|lt|gt|quot);/g, entity => ({ '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' })[entity]).replace(/\s+/g, ' ').trim();
}

function examMarkingArray(data, label) {
  const rows = Array.isArray(data) ? data : data?.data;
  if (!Array.isArray(rows)) throw new ApiError(`${label}响应格式不符合预期`);
  return rows;
}

function examMarkingQuestions(rows, requireReference) {
  return uniqueCurrentExamRows(rows, row => {
    const id = currentExamId(row?.q_id, '题目'), no = currentExamId(row.q_no, '题号');
    const total = examScoreNumber(row.need_num), done = examScoreNumber(row.finished_num);
    const info = row.q_info;
    if (![total, done].every(value => Number.isSafeInteger(value) && value >= 0) || done > total ||
        (requireReference && !Array.isArray(info?.ask_list)) || (info?.q_id != null && Number(info.q_id) !== id)) throw new ApiError('阅卷题目字段无效');
    const parts = (Array.isArray(info?.ask_list) ? info.ask_list : []).map(part => {
      if (!part || typeof part !== 'object') throw new ApiError('阅卷小问字段无效');
      const options = Array.isArray(part.options) ? part.options : Array.isArray(part.option_list) ? part.option_list : [];
      return {
        id: part.ask_id, full: examScoreNumber(part.score), content: examMarkingText(part.content),
        options: options.map((option, index) => `${examMarkingText(option?.option) || String.fromCharCode(65 + index)}. ${examMarkingText(option)}`),
        answer: examMarkingText(part.answer) || options.filter(option => Number(option?.is_right) === 1).map(option => examMarkingText(option.option || option.content)).join('、'),
        analysis: examMarkingText(part.parse),
      };
    });
    return { id, no, total, done, type: examMarkingText(row.q_type_name), full: examScoreNumber(info?.score), content: examMarkingText(info?.content), rule: examMarkingText(info?.rule), parts };
  });
}

function examMarkingImage(value) {
  if (value && typeof value === 'object') value = value.original_key;
  if (typeof value !== 'string' || !value.trim()) return '';
  const raw = value.trim();
  if (raw.startsWith('//') || raw.includes('\\')) return '';
  const candidate = /^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://file.5gzhike.com/${raw.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')}`;
  const url = parseSafeExternalUrl(candidate, ['https:']);
  return url?.origin === 'https://file.5gzhike.com' ? url.toString() : '';
}

// HAR 证据：官方客户端在未开课时拿到 lesson/info 的 { lesson_id: 0, tea_client_id: '' }，
// 直接以 lesson_id=0、date=当天、study_type=0 调 classroom/index，tea_client_id 自生成：
// GID_GXKT@@@d=<uuid>&&u=<教师ID>&&d_type=5。响应里的 info.lesson_id 才是新课堂 ID。
function buildTeaClientId(uuid, teaId) {
  return `GID_GXKT@@@d=${uuid}&&u=${teaId}&&d_type=5`;
}

class FeatureStore {
  constructor(client) {
    this.client = client;
    if (client && !client.currentExamPaperGeneratedTasks) client.currentExamPaperGeneratedTasks = new Map();
    this.currentExamPaperGeneratedTasks = client?.currentExamPaperGeneratedTasks || new Map();
    this.examMarkingSources = new WeakMap();
    this.examSubjectSources = new WeakMap();
    this.examListSources = new WeakSet();
    this.examCreationSources = new WeakMap();
    this.examCreationLocks = new Set();
    this.examPaperTeacherSources = new WeakMap();
    this.examPaperTeacherLocks = new Set();
    this.examVenueBindingSources = new WeakMap();
    this.examVenueBindingLocks = new Set();
    this.examVenuePlanCreationLocks = new Set();
    this.examVenueClassSources = new WeakMap();
    this.examScheduleSources = new WeakMap();
    this.examScheduleLocks = new Set();
    this.examMarkingConfigSources = new WeakMap();
    this.examMarkingPublicationChecks = new WeakMap();
    this.examMarkingPublicationLocks = new Map();
    this.examMarkingAssignmentSources = new WeakMap();
    this.examMarkingAssignmentLocks = new Set();
    this.examMarkingVenueSources = new WeakMap();
    this.examMarkingResultSources = new WeakMap();
    this.examMarkingResubmitLocks = new Set();
    this.examIntakeRosters = new WeakMap();
    this.examIntakeWriteLocks = new Set();
    this.examIntakeWriteUncertain = new Set();
    this.examMarkingSubmitted = new Set();
    this.examMarkingWriteLocks = new Set();
    this.currentExamPaperSources = new WeakSet();
    this.currentExamPaperFinishLocks = new Set();
    this.currentExamPaperGenerationLocks = new Set();
    this.currentExamPaperEditLocks = new Set();
    this.currentExamAnswerSheetLocks = new Set();
    this.examScoreAdminClassSources = new WeakSet();
    this.classes = [];
    this.students = [];
    this.evalOptions = [];
    this.report = null;
    this.detail = null;
    this.evalContext = null;
    this.classroomClasses = [];
    this.classroomInfo = null;
    this.onlineStudents = [];
    this.classroomWorkspace = null;
    this.classroomContext = null;
    this.classroomHandouts = [];
    this.classroomTasks = [];
    this.classroomExams = [];
    this.classroomPermissions = [];
    this.handouts = [];
    this.tasks = [];
    this.taskMeta = null;
    this.exams = [];
    this.examMeta = null;
    this.examScoreOptions = null;
    this.examScores = [];
    this.examScoreMeta = null;
    this.examScoreClasses = { admin: [], teaching: [] };
    this.examScoreReport = null;
    this.lessonAnalyses = [];
    this.lessonAnalysisMeta = null;
    this.lessonAnalysisDetail = null;
    this.lessonAnalysisClasses = [];
    this.lessonAnalysisDuty = 0;
    this.lessonAnalysisTeachers = [];
    this.lessonAnalysisToolUse = null;
    this.lessonAnalysisRanks = [];
    this.lessonAnalysisScoreDetail = [];
    this.studyClasses = [];
    this.schoolPermissions = [];
    this.studyBooks = [];
    this.studyRole = 1;
    this.studyDuty = 0;
    this.studyKnowledge = null;
    this.studyScore = null;
    this.studyWork = null;
    this.studyHistoryOptions = null;
    this.moralEvaluations = [];
    this.moralMeta = null;
    this.pushClasses = [];
    this.pushKnowledge = null;
    this.pushRecords = [];
    this.pushHistory = null;
    this.pushHistoryMeta = null;
    this.msgUnread = [];
    this.msgUnreadTotal = 0;
    this.msgList = [];
    this.msgMeta = null;
    this.recordedCourses = [];
    this.recordedMeta = null;
    this.recordedWriteUncertain = false;
    this.recordedGrades = [];
    this.recordedSubjects = [];
    this.moralTemplates = [];
    this.moralPraiseWarn = [];
    this.moralSettings = null;
    this.currentCatalog = null;
    this.stageId = 0;
    this.bookCatalog = [];
    this.handoutMeta = null;
    this.handoutResources = [];
    this.handoutResourceMeta = null;
    this.resourceQuestionFilters = null;
    this.resourceSearchSchools = [];
    this.resourceErrorTypes = null;
    this.resourceErrorFilters = null;
    this.resourceErrorSubjects = [];
    this.studyWrongClasses = [];
    this.studyWrongSubjects = [];
    this.studyWrongPages = null;
    this.studyWrongScanClasses = [];
    this.studyWrongScanSubjects = [];
    this.studyWrongScanPages = null;
    this.studyWrongScanStudents = [];
    this.studyWrongScanFollow = [];
    this.studyFollowWriteUncertain = { legacy: false, modern: false };
    this.studyWrongScanDetails = null;
    this.resourceErrorWriteUncertain = false;
    this.externalResourceRows = [];
    this.externalResourceMeta = null;
    this.externalQuestionSources = [];
    this.externalProvinces = [];
    this.externalKnowledgeTree = [];
    this.aiBookKnowledgeGraph = [];
    this.assistantGroups = [];
    this.assistantHistory = [];
    this.assistantHistoryHasMore = false;
    this.assistantHistoryMessages = [];
    this.assistantHistoryWriteUncertain = false;
    this.assistantCompletionSaveUncertain = false;
    this.teachingPlanTemplates = [];
    this.teachingPlanRecommendations = [];
    this.teachingPlanWriteUncertain = false;
    this.assistantWriteUncertain = false;
    this.teachingToolWriteUncertain = false;
    this.resourceWriteUncertain = false;
    this.resourceTtsCreateUncertain = false;
    this.resourceTtsTasks = new Map();
    this.materialAddUncertain = false;
    this.paperScanReparseUncertain = false;
    this.paperScanReparsedStudents = new Set();
    this.paperScanDeleteUncertain = false;
    this.paperScanImageUploadUncertain = false;
    this.paperScanDeletedStudents = new Set();
    this.paperScanAnswerWriteUncertain = new Set();
    this.paperScanAnswerWrites = new Set();
    this.paperScanAnswerWritePending = new Set();
    this.paperScanAssignmentUncertain = new Set();
    this.paperScanAssignmentPending = new Set();
    this.paperScanAssignedBatches = new Set();
    this.paperPdfWriteUncertain = false;
    this.paperPdfGeneratedTasks = new Set();
    this.paperPdfTaskWriteUncertain = false;
    this.paperPdfTasks = new Map();
    this.paperQuestionDeleteUncertain = false;
    this.paperDeletedQuestions = new Set();
    this.paperQuestionParseUncertain = false;
    this.paperParsedQuestions = new Set();
    this.paperQuestionVerifyUncertain = false;
    this.paperVerifiedQuestions = new Set();
    this.paperParseResultWriteUncertain = false;
    this.paperTaskCreateUncertain = false;
    this.paperTaskCreateStarted = new Set();
    this.paperSavedQuestions = new Set();
    this.paperSavedQuestionIndexes = new Set();
    this.paperVerifyAllUncertain = false;
    this.paperVerifiedTasks = new Set();
    this.paperBulkUploadedTasks = new Set();
    this.paperUploadCompleteTasks = new Set();
    this.paperUploadCompleteUncertain = false;
    this.paperParseVerifySubmitLocks = new Set();
    this.paperParseVerifySubmitUncertain = false;
    this.paperBulkUploadLocks = new Set();
    this.paperBulkUploadUncertain = false;
    this.questionEditUncertain = false;
    this.questionBulkAddUncertain = false;
    this.questionEditorSources = new WeakMap();
    this.questionEditLocks = new Set();
    this.questionKnowledgeLocks = new Set();
    this.questionBulkAddLocks = new Set();
    this.correctionWriteUncertain = false;
    this.correctionImageUploadUncertain = false;
    this.aiCorrectionWriteUncertain = false;
    this.aiCorrectionSavedDetails = new Set();
    this.aiCorrectionSubmittedStudents = new Set();
    this.aiCorrectionSubmittedBatches = new Set();
    this.aiCorrectionWriteInFlight = new Set();
    this.customStandardWriteUncertain = false;
    this.examCorrectorWriteUncertain = false;
    this.examCorrectorChangedClasses = new Set();
    this.examCorrectorPendingVerification = new Set();
    this.examCorrectorTargets = new Map();
    this.profileWriteUncertain = false;
    this.profileHeadWriteUncertain = false;
    this.accountCancelWriteUncertain = false;
    this.logoutWriteUncertain = false;
    this.handoutSendTargets = [];
    this.handoutDetail = null;
    this.books = [];
    this.shareTeachers = [];
    this.handoutResultClasses = [];
    this.handoutResult = null;
    this.teaId = 0;
    this.classroomLive = { active: null, results: null, ranking: [], analysis: null, tools: [], toolGroups: [], assistant: null, aiActive: false, pollError: '', rollCalls: [] };
    this.classroomCorrectionUncertain = new Set();
    this.classroomGradeUncertain = false;
    this.classroomEndPending = false;
    this.classroomEndUncertain = false;
    this.classroomEndRequested = new Set();
    this.classroomMaterialEndPending = new Set();
    this.classroomMaterialEndUncertain = new Set();
    this.classroomPreviewToken = null;
    this.classroomDrawPage = 1;
    this.classroomAnalysisTab = 'participation';
    this.classroomClosed = false;
    this.classroomDate = '';
    this.classroomContext = null;
  }

  // 网页 classAnalysis 用 localStorage.user_id 作为 tea_id 查本校教师，
  // HAR 里 tea/info 的 id 是 school_id，不含 tea_id，所以教师 ID 取登录会话 uid。
  async loadTeacherId() {
    if (this.teaId) return this.teaId;
    const uid = Number(this.client?.uid);
    if (Number.isFinite(uid) && uid > 0) { this.teaId = uid; return uid; }
    const info = await this.client.request('/tea/test/teaching/tea/info/');
    const fallback = Number(info?.tea_id);
    if (!fallback) throw new ApiError('无法确定教师 ID：登录会话缺少 uid');
    this.teaId = fallback;
    return fallback;
  }

  async loadClasses() {
    const data = await this.client.request('/tea/test/common/class/list/', { params: { subject_id: 0 } });
    this.classes = checkedArray(data, 'class_list', '班级列表');
    return this.classes;
  }

  async loadStudents(classId) {
    if (!classId) throw new ApiError('请选择班级');
    const data = await this.client.request('/tea/test/common/stu/list/', { params: { class_id: classId } });
    this.students = checkedArray(data, 'stu_list', '学生列表');
    return this.students;
  }

  async loadSchoolClasses({ gradeId = 0, classType = 0 } = {}) {
    const data = await this.client.request('/tea/test/common/school/class/list/', { params: { grade_id: Number(gradeId) || 0, class_type: Number(classType) || 0 } });
    return checkedArray(data, 'class_list', '班级列表');
  }

  async rosterWrite(path, options) {
    if (this.rosterWriteUncertain) throw new ApiError('上次班级或学生管理写入结果未知，请先到网页核对');
    try {
      return await this.client.request(path, options);
    } catch (error) {
      if (error?.uncertain) {
        this.rosterWriteUncertain = true;
        this.rosterLabelWriteUncertain = true;
      }
      throw error;
    }
  }

  async addStudent({ classId, name, username, force = false } = {}) {
    const studentName = String(name || '').trim();
    const account = String(username || '').trim();
    if (!Number(classId)) throw new ApiError('请选择班级');
    if ([...studentName].length < 2 || [...studentName].length > 5) throw new ApiError('学生姓名需 2～5 个字符');
    if (account.length !== 11) throw new ApiError('学生账号需 11 个字符');
    const body = { class_id: Number(classId), stu_list: [{ id: 0, name: studentName, username: account }] };
    if (force) body.is_force = 1;
    const data = await this.rosterWrite('/tea/test/common/stu/dlg/', { body });
    return { status: Number(data?.status) || 0, clsName: data?.cls_name || '' };
  }

  async addStudentsFromClass({ classId, studentIds = [] } = {}) {
    if (!Number(classId)) throw new ApiError('请选择班级');
    const ids = studentIds.map(Number).filter(id => id > 0);
    if (!ids.length) throw new ApiError('请选择要加入的学生');
    const data = await this.rosterWrite('/tea/test/common/stu/dlg/', { body: { class_id: Number(classId), stu_list: ids.map(id => ({ id })) } });
    return data?.message || '';
  }

  async removeStudents({ classId, studentIds = [] } = {}) {
    if (!Number(classId)) throw new ApiError('请选择班级');
    const ids = studentIds.map(Number).filter(id => id > 0);
    if (!ids.length) throw new ApiError('请选择要移出的学生');
    return this.rosterWrite('/tea/test/common/stu/remove/', { body: { class_id: Number(classId), stu_ids: ids } });
  }

  async resetStudentPassword(username) {
    const account = String(username || '').trim();
    if (!account) throw new ApiError('该学生缺少登录账号');
    const data = await this.rosterWrite('/base/account/reset_psw/', { publicApi: true, body: { username: account, password: '123456', code: 'jiaohuketang' } });
    if (Number(data?.status) !== 1) throw new ApiError('密码重置未成功，请稍后重试');
    return true;
  }

  async loadSchoolGrades() {
    const data = await this.client.request('/tea/test/common/school/grade/list/');
    return checkedArray(data, 'grade_list', '年级列表');
  }

  async loadAnalysisReportOptions() {
    const stageId = Number(await this.loadStage()) || 0;
    if (!stageId) throw new ApiError('读取分析报告选项缺少当前学段');
    const [gradeData, classData, subjectData] = await Promise.all([
      this.client.request('/tea/test/common/tea/grade_list/', { params: { stage_id: stageId } }),
      this.client.request('/tea/test/common/tea/cls_list/', { params: { stage_id: stageId } }),
      this.client.request('/tea/test/common/tea/subject_list/', { params: { stage_id: stageId } }),
    ]);
    const grades = checkedArray(gradeData, 'grade_list', '分析报告年级选项');
    const classes = checkedArray(classData, 'cls_list', '分析报告班级选项');
    const subjects = checkedArray(subjectData, 'subject_list', '分析报告学科选项');
    return {
      stageId,
      grades: grades.map(item => String(item.grade_name || '')).filter(Boolean),
      classes: classes.map(item => ({ id: Number(item.id), name: String(item.name || ''), gradeName: String(item.grade_name || ''), classType: Number(item.class_type) || 0 })).filter(item => item.id > 0 && item.name),
      subjects: subjects.map(item => String(item.subject_name || '')).filter(Boolean),
    };
  }

  async loadAnalysisReportStudents(classId) {
    const id = Number(classId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('读取分析报告学生选项缺少有效班级');
    const data = await this.client.request('/tea/test/common/stu/list/', { params: { class_id: id } });
    return checkedArray(data, 'stu_list', '分析报告学生选项').map(item => String(item.stu_name || '')).filter(Boolean);
  }

  async loadSchoolSubjects() {
    const data = await this.client.request('/tea/test/common/school/subject/list/');
    const stages = checkedArray(data, 'subject_list', '学科列表');
    return stages.flatMap(stage => Array.isArray(stage.subject_list) ? stage.subject_list : []);
  }

  async createVirtualClass({ gradeId, name, subjectIds = [] } = {}) {
    const className = String(name || '').trim();
    const subjects = subjectIds.map(Number).filter(id => id > 0);
    if (!Number(gradeId) || !className || [...className].length > 10 || !subjects.length) throw new ApiError('请填写有效年级、班级名称（最多 10 字）和至少一个学科');
    return this.rosterWrite('/tea/test/common/class/create/', { body: { grade_id: Number(gradeId), name: className, subject_ids: subjects } });
  }

  async deleteVirtualClass(classId) {
    if (!Number(classId)) throw new ApiError('请选择有效班级');
    return this.rosterWrite('/tea/test/common/class/remove/', { body: { class_id: Number(classId) } });
  }

  async loadClassSubjects(classId) {
    if (!Number(classId)) throw new ApiError('请选择班级');
    const data = await this.client.request('/tea/test/common/get_class_subject/', { params: { class_id: Number(classId) } });
    if (!Array.isArray(data)) throw new ApiError('班级学科响应格式不符合预期');
    return data.map(item => ({ id: Number(item.subject_id), name: item.subject_name || '' })).filter(item => item.id > 0);
  }

  async loadStudentLabels(classId, studentId) {
    if (!Number(classId) || !Number(studentId)) throw new ApiError('请选择班级和学生');
    const data = await this.client.request('/tea/test/common/label/get_stu_label_list/', { params: { cls_id: Number(classId), stu_id: Number(studentId) } });
    return checkedArray(data, 'subject_list', '学生标签列表');
  }

  async saveStudentLabels({ classId, studentId, labelIds = [] } = {}) {
    if (!Number(classId) || !Number(studentId)) throw new ApiError('请选择班级和学生');
    return this.rosterWrite('/tea/test/common/label/save_stu_label/', { body: { stu_id: Number(studentId), cls_id: Number(classId), label_id_list: labelIds.map(Number).filter(id => id > 0) } });
  }

  async loadGroups(classId) {
    if (!classId) throw new ApiError('请选择班级');
    const data = await this.client.request('/tea/test/common/group/list/', { body: { class_id: Number(classId) } });
    return checkedArray(data, 'group_list', '小组列表');
  }

  async saveGroup({ classId, groupId = 0, name, students = [] } = {}) {
    const groupName = String(name || '').trim();
    const members = students.map(item => ({ id: Number(item.id), role: Number(item.role) }));
    if (!Number(classId) || !groupName || [...groupName].length > 10 || !members.some(member => member.role === 2) || !members.some(member => member.role === 1) || members.some(member => !member.id || ![1, 2].includes(member.role))) throw new ApiError('小组需要有效班级、名称、组长和至少一名组员');
    return this.rosterWrite('/tea/test/common/group/create/', { body: { class_id: Number(classId), group_id: Number(groupId) || 0, name: groupName, stu_list: members } });
  }

  async deleteGroup(groupId) {
    if (!Number(groupId)) throw new ApiError('请选择有效小组');
    return this.rosterWrite('/tea/test/common/class/remove/', { body: { group_id: Number(groupId) } });
  }

  async loadClassLabels(classId, subjectId) {
    if (!Number(classId) || !Number.isFinite(Number(subjectId))) throw new ApiError('请选择班级和学科');
    const data = await this.client.request('/tea/test/common/label/get_label_list/', { params: { cls_id: Number(classId), subject_id: Number(subjectId) } });
    return checkedArray(data, 'label_list', '标签列表');
  }

  async saveClassLabel({ labelId = 0, name, classId, subjectId, studentIds = [], remove = false } = {}) {
    const labelName = String(name || '').trim();
    if (!Number(classId) || !Number.isFinite(Number(subjectId))) throw new ApiError('请选择班级和学科');
    if (!remove && (!labelName || [...labelName].length > 10)) throw new ApiError('标签名不能为空且不能超过 10 个字');
    const body = remove ? { label_id: Number(labelId), type: 2 } : { label_id: Number(labelId) || 0, type: Number(labelId) ? 1 : 0, name: labelName, class_id: Number(classId), subject_id: Number(subjectId), stu_id_list: studentIds.map(Number).filter(id => id > 0) };
    if (remove && !body.label_id) throw new ApiError('请选择有效标签');
    return this.rosterWrite('/tea/test/common/label/save_label/', { body });
  }

  async loadClassroomClasses() {
    const data = await this.client.request('/tea/test/classroom/class/list/');
    this.classroomClasses = checkedArray(data, 'class_list', '上课班级列表');
    return this.classroomClasses;
  }

  async loadClassroomInfo(classId, subjectId) {
    if (!classId || !subjectId) throw new ApiError('请选择有效班级和学科');
    this.classroomInfo = await this.client.request('/tea/test/classroom/lesson/info/', { params: { class_id: classId, subject_id: subjectId } });
    if (!this.classroomInfo || typeof this.classroomInfo !== 'object') throw new ApiError('课堂信息响应格式不符合预期');
    this.onlineStudents = [];
    return this.classroomInfo;
  }

  async loadClassroomWorkspace({ classId, subjectId, lessonId, date, studyType, objectId, ipAds, teaClientId }) {
    if (!classId || !subjectId) throw new ApiError('课堂初始化缺少班级或学科参数');
    let teaClient = teaClientId;
    if (!teaClient) {
      const teaId = await this.loadTeacherId();
      teaClient = buildTeaClientId(this.client.uuid, teaId);
    }
    const data = await this.client.request('/tea/test/classroom/index/', {
      params: { class_id: classId, subject_id: subjectId, lesson_id: lessonId || 0, date: date || new Date().toISOString().slice(0, 10), study_type: studyType ?? 0, object_id: objectId || 0, ip_ads: ipAds || 'null' },
      body: { tea_client_id: teaClient },
    });
    this.classroomTeaClientId = teaClient;
    if (!data?.info || typeof data.info !== 'object') throw new ApiError('课堂工作台响应缺少 info');
    if (Number(this.classroomWorkspace?.info?.lesson_id) !== Number(data.info.lesson_id)) {
      this.classroomLive.aiActive = false;
      this.onlineStudents = [];
    }
    this.classroomContext = { classId: Number(classId), subjectId: Number(subjectId), teaClientId: teaClient };
    this.classroomWorkspace = data;
    this.classroomInfo = data.info;
    this.classroomDate = data.info.date_time || date || new Date().toISOString().slice(0, 10);
    this.classroomClosed = false;
    this.classroomHandouts = Array.isArray(data.handouts_list) ? data.handouts_list : [];
    this.classroomTasks = Array.isArray(data.task_list) ? data.task_list : [];
    this.classroomExams = Array.isArray(data.exam_list) ? data.exam_list : [];
    this.classroomPermissions = Array.isArray(data.permission) ? data.permission : [];
    if (Number(this.classroomPermissions.find(item => Number(item.id) === 10)?.status) !== 1) {
      this.classroomLive.tools = [];
      this.classroomLive.toolGroups = [];
    }
    if (Number(this.classroomPermissions.find(item => Number(item.id) === 11)?.status) !== 1) {
      this.classroomLive.assistant = null;
      this.classroomLive.aiActive = false;
    }
    // HAR 证据：classroom/index 的 info.stu_list 已含全班学生与在线状态，
    // 初始化后直接作为名册展示，按 r 再拉 /inlesson/online/stu/list/ 刷新。
    if (Array.isArray(data.info.stu_list)) this.onlineStudents = data.info.stu_list;
    return data;
  }

  async loadClassroomDate(date) {
    const info = this.classroomInfo;
    const context = this.classroomContext;
    if (!info?.lesson_id || !context?.classId || !context.subjectId) throw new ApiError('课堂回看缺少课堂、班级或学科 ID');
    const aiActive = this.classroomLive.aiActive;
    const previous = { workspace: this.classroomWorkspace, info: this.classroomInfo, students: this.onlineStudents, handouts: this.classroomHandouts, tasks: this.classroomTasks, exams: this.classroomExams, permissions: this.classroomPermissions, date: this.classroomDate, context: this.classroomContext, teaClientId: this.classroomTeaClientId, closed: this.classroomClosed };
    try {
      const data = await this.loadClassroomWorkspace({
        classId: context.classId, subjectId: context.subjectId, lessonId: Number(info.lesson_id),
        date, studyType: 0, objectId: 0, ipAds: 'null', teaClientId: context.teaClientId,
      });
      if (Number(data.info.lesson_id) !== Number(info.lesson_id)) throw new ApiError('回看响应课堂 ID 不匹配，已停止更新');
      this.classroomDate = data.info.date_time || date;
      return data;
    } catch (error) {
      this.classroomLive.aiActive = aiActive;
      Object.assign(this, { classroomWorkspace: previous.workspace, classroomInfo: previous.info, onlineStudents: previous.students, classroomHandouts: previous.handouts, classroomTasks: previous.tasks, classroomExams: previous.exams, classroomPermissions: previous.permissions, classroomDate: previous.date, classroomContext: previous.context, classroomTeaClientId: previous.teaClientId, classroomClosed: previous.closed });
      throw error;
    }
  }

  async loadClassroomRank(lessonId, classId = 0, subjectId = 0) {
    if (!lessonId || this.classroomClosed) throw new ApiError('当前课堂已结束，无法读取排名');
    const data = await this.client.request('/tea/test/common/rank/list/', { params: { lesson_id: lessonId, class_id: classId, subject_id: subjectId, rank_type: 3 } });
    this.classroomLive.ranking = checkedArray(data, 'rank_list', '课堂排名');
    return this.classroomLive.ranking;
  }

  async createRollCall(lessonId, studentId) {
    if (!lessonId || !studentId || this.classroomClosed) throw new ApiError('点名缺少有效课堂或学生');
    return this.client.request('/tea/test/inlesson/random/roll/call/create/', { params: { lesson_id: lessonId, stu_id: studentId }, writeIntent: true });
  }

  async createRace(lessonId) {
    if (!lessonId || this.classroomClosed) throw new ApiError('当前课堂已结束，无法发起抢答');
    return this.client.request('/tea/test/inlesson/all/race/create/', { params: { lesson_id: lessonId }, writeIntent: true });
  }

  async pollRace(objectId) {
    if (!objectId || this.classroomClosed) throw new ApiError('抢答任务已结束');
    return this.client.request('/tea/test/inlesson/all/race/', { params: { object_id: objectId } });
  }

  async createQuickResponse(lessonId, qType = 1) {
    if (!lessonId || this.classroomClosed) throw new ApiError('当前课堂已结束，无法发起快速作答');
    return this.client.request('/tea/test/inlesson/quick/response/create/', { body: { lesson_id: lessonId, q_type: Number(qType) || 1 } });
  }

  async pollQuickResponse(lessonId, objectId) {
    if (!lessonId || !objectId || this.classroomClosed) throw new ApiError('快速作答任务已结束');
    return this.client.request('/tea/test/inlesson/quick/response/', { params: { lesson_id: lessonId, object_id: objectId } });
  }

  async createPhotoAnswer(lessonId, imageOssUrl, qType = 6) {
    if (!lessonId || !imageOssUrl || this.classroomClosed) throw new ApiError('拍照作答缺少有效课堂或图片');
    return this.client.request('/tea/test/inlesson/screenshot/create/', { body: { lesson_id: lessonId, q_type: Number(qType) || 6, image_url: '', image_oss_url: imageOssUrl } });
  }

  async pollPhotoAnswer(lessonId, objectId) {
    if (!lessonId || !objectId || this.classroomClosed) throw new ApiError('拍照作答任务已结束');
    const data = await this.client.request('/tea/test/inlesson/screenshot/', { params: { lesson_id: lessonId, object_id: objectId } });
    if (Number(data?.object_id) !== Number(objectId) || !Array.isArray(data?.stu_list)) throw new ApiError('拍照作答响应与当前互动不匹配');
    const counts = { total: data.stu_list.length, submitted: 0, correcting: 0, corrected: 0 };
    for (const student of data.stu_list) {
      if (!student || ![0, 1].includes(Number(student.status))) throw new ApiError('拍照作答学生状态无效');
      if (Number(student.status) === 1) counts.submitted += 1;
      if (Number(student.correct_status) === 1) counts.corrected += 1;
      if (Number(student.correct_status) === 2) counts.correcting += 1;
    }
    return { object_id: Number(objectId), status: Number(data.status), image_url: '', q_type: Number(data.q_type), counts };
  }

  async loadClassroomCorrectionStatus(objectType, objectId) {
    const type = Number(objectType), id = Number(objectId);
    const active = this.classroomLive.active;
    if (!this.classroomWorkspace || this.classroomClosed || !active || active.kind !== 'photo' || Number(active.objectId) !== id || ![1, 2, 3].includes(type)) throw new ApiError('请选择当前课堂的拍照作答互动');
    const data = await this.client.request('/tea/test/v2/inlesson/correct/detail/', { params: { type, obj_id: id } });
    const lists = ['complete_user', 'not_complete', 'not_sub'].map(key => checkedArray(data, key, '课堂批改状态'));
    return { complete: lists[0].length, incomplete: lists[1].length, notSubmitted: lists[2].length };
  }

  async setClassroomCorrection({ active, objectType, objectId, correctType }) {
    const lessonId = Number(this.classroomInfo?.lesson_id), type = Number(objectType), id = Number(objectId), mode = Number(correctType);
    const task = this.classroomLive.active;
    const key = `${lessonId}:${type}:${id}`;
    if (!this.classroomWorkspace || this.classroomClosed || !task || task.kind !== 'photo' || Number(task.objectId) !== id || !Number.isSafeInteger(lessonId) || lessonId <= 0 || ![1, 2, 3].includes(type) || ![1, 2].includes(mode)) throw new ApiError('批改操作与当前课堂互动不匹配');
    if (this.classroomCorrectionUncertain.has(key)) throw new ApiError('上次批改操作结果未知，请到网页核对后再继续');
    try {
      const result = await this.client.request(`/tea/test/v2/inlesson/correct/${active ? 'begin' : 'end'}/`, { params: active ? { lesson_id: lessonId, type, obj_id: id, correct_type: mode } : { lesson_id: lessonId }, writeIntent: true });
      task.correcting = Boolean(active);
      return result;
    } catch (error) {
      if (error?.uncertain) this.classroomCorrectionUncertain.add(key);
      throw error;
    }
  }

  async endClassroomTool(objectId, objectType) {
    if (!objectId || ![5, 6, 7, 8].includes(Number(objectType))) throw new ApiError('课堂工具结束参数无效');
    return this.client.request('/tea/test/inlesson/tool/end/', { params: { object_id: objectId, object_type: Number(objectType) }, writeIntent: true });
  }

  async submitClassroomScore({ lessonId, studentIds, score, objectId = 0, objectType = 8 }) {
    if (!lessonId || !Array.isArray(studentIds) || !studentIds.length || !Number.isInteger(Number(score)) || !Number(score)) throw new ApiError('课中评分参数无效');
    if (![5, 6, 8].includes(Number(objectType)) || this.classroomClosed) throw new ApiError('当前课堂不可评分');
    if (this.classroomGradeUncertain) throw new ApiError('上次课中评分结果未知，请到网页核对后再继续评分');
    try {
      return await this.client.request('/tea/test/common/grade/submit/', { body: { lesson_id: Number(lessonId), object_id: Number(objectId) || 0, object_type: Number(objectType), group_id: 0, stu_ids: studentIds.map(Number), score: Number(score) } });
    } catch (error) {
      if (error?.uncertain) this.classroomGradeUncertain = true;
      throw error;
    }
  }

  async loadClassroomTools() {
    this.classroomLive.tools = [];
    this.classroomLive.toolGroups = [];
    const data = await this.client.request('/tea/test/AI/get_kt_tool/');
    const groups = checkedArray(data, 'tools', '教学工具');
    this.classroomLive.toolGroups = groups.map(group => ({
      subject_name: String(group.subject_name || '其他'),
      tools: Array.isArray(group.tools) ? group.tools.map(tool => ({ ...tool })) : [],
    }));
    this.classroomLive.tools = this.classroomLive.toolGroups.flatMap(group => group.tools.map(tool => ({ ...tool, subject_name: group.subject_name })));
    return this.classroomLive.tools;
  }

  async reportOfficePreviewUsage(url) {
    let hostname;
    try { hostname = new URL(url).hostname.toLowerCase().replace(/\.+$/, ''); } catch { return false; }
    if (hostname !== 'ow365.cn' && !hostname.endsWith('.ow365.cn')) return false;
    try {
      await this.client.request('/public/usage/office_365/', { publicApi: true, body: { is_internal: false } });
    } catch {}
    return true;
  }

  async setClassroomAssistant(lessonId, active) {
    if (!lessonId || this.classroomClosed) throw new ApiError('当前课堂不可操作吉仔助手');
    const data = await this.client.request(`/tea/test/AI/${active ? 'ai_begin' : 'ai_end'}/`, { params: { lesson_id: lessonId }, writeIntent: true });
    this.classroomLive.aiActive = Boolean(active);
    return data;
  }

  async loadClassroomStudentMessages(studentId) {
    const lessonId = Number(this.classroomInfo?.lesson_id);
    const id = Number(studentId);
    if (!this.classroomWorkspace || !Number.isSafeInteger(lessonId) || lessonId <= 0 || this.classroomClosed) throw new ApiError('当前课堂不可读取学生对话');
    if (!this.classroomLive.aiActive || !this.classroomPermissions.some(item => Number(item.id) === 11 && Number(item.status) === 1)) throw new ApiError('请先开启有权限的吉仔助手');
    if (!Number.isSafeInteger(id) || id <= 0 || !this.onlineStudents.some(student => Number(student.stu_id) === id)) throw new ApiError('请选择当前课堂名册中的学生');
    const data = await this.client.request('/tea/test/AI/get_stu_msg/', { params: { lesson_id: lessonId, stu_id: id } });
    return checkedArray(data, 'msg_list', '课堂学生对话').map(message => {
      if (!message || typeof message.content !== 'string' || !Array.isArray(message.image_list)) throw new ApiError('课堂学生对话条目格式不符合预期');
      const timestamp = Number(message.timestamp);
      const time = typeof message.add_time === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(message.add_time) ? message.add_time :
        Number.isSafeInteger(timestamp) && timestamp > 0 ? new Intl.DateTimeFormat('sv-SE', {
          timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
        }).format(new Date(timestamp * 1000)) : '';
      return { role: Number(message.role), type: Number(message.type), content: message.content, imageCount: message.image_list.length, time };
    });
  }

  async loadAssistantInfo(subjectName) {
    if (!subjectName) return null;
    const data = await this.client.request('/tea/ai/assistant_info/', { apiHost: 'ai', params: { assistant_name: subjectName, default_assistant_id: 17 } });
    this.classroomLive.assistant = data?.info || null;
    return this.classroomLive.assistant;
  }

  async loadAssistantGroups() {
    const data = await this.client.request('/tea/ai/get_assistant/', { apiHost: 'ai' });
    if (!Array.isArray(data?.group_list)) throw new ApiError('AI 助手目录响应缺少 group_list');
    this.assistantGroups = data.group_list.map(group => ({
      group_name: String(group.group_name || ''),
      group_type: Number(group.group_type) || 0,
      assistant_list: Array.isArray(group.assistant_list) ? group.assistant_list.map(item => ({
        assistant_id: Number(item.assistant_id) || 0,
        assistant_name: String(item.assistant_name || ''),
        desc: String(item.desc || ''),
        link: String(item.link || ''),
        collect: Number(item.collect) || 0,
      })) : [],
    }));
    return this.assistantGroups;
  }

  async generateTeachingTool({ assistantId, prompt, params = {} } = {}) {
    if (this.teachingToolWriteUncertain) throw new ApiError('上次 AI 教学工具生成结果未知，请到网页核对后再继续');
    const id = Number(assistantId);
    if (![45, 46, 47].includes(id)) throw new ApiError('AI 教学工具助手 ID 仅允许 45、46、47');
    if (prompt !== undefined && typeof prompt !== 'string') throw new ApiError('AI 教学工具提示内容格式无效');
    const array = (value, label) => {
      if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item.trim())) throw new ApiError(`${label}必须是非空字符串数组`);
      return value.map(item => item.trim());
    };
    const body = {
      assistant_id: id,
      q_list: array(params.q_list ?? [], 'q_list'),
      ans_list: array(params.ans_list ?? [], 'ans_list'),
      rule: String(params.rule ?? ''),
      en: array(params.en ?? [], 'en'),
      cn: array(params.cn ?? [], 'cn'),
    };
    if (id === 46 && (!body.q_list.length || body.q_list.length !== body.ans_list.length || !body.rule.trim())) throw new ApiError('趣味对对碰必须提供等长问题/答案和匹配规则');
    if ([45, 47].includes(id) && (!body.en.length || body.en.length !== body.cn.length || new Set(body.en).size !== body.en.length)) throw new ApiError('单词游戏必须提供等长且不重复的单词与中文释义');
    try {
      const data = await this.client.request('/tea/test/AI/make_tool/', { body, writeIntent: true });
      const htmlUrl = typeof data?.html === 'string' ? parseSafeExternalUrl(data.html) : null;
      if (!data || !Number.isSafeInteger(Number(data.chat_id)) || Number(data.chat_id) <= 0 || !htmlUrl) {
        this.teachingToolWriteUncertain = true;
        throw new ApiError('AI 教学工具响应缺少有效 chat_id/html URL，生成结果未知，请到网页核对');
      }
      return { chatId: Number(data.chat_id), html: htmlUrl.toString() };
    } catch (error) {
      if (error?.uncertain) this.teachingToolWriteUncertain = true;
      throw error;
    }
  }

  async loadTeachingPlanTemplates() {
    const data = await this.client.request('/tea/ai/teaching_plan/temp/list/', { apiHost: 'ai' });
    if (!Array.isArray(data?.temp_list)) throw new ApiError('教案模板响应缺少 temp_list');
    this.teachingPlanTemplates = data.temp_list;
    return this.teachingPlanTemplates;
  }

  async loadTeachingPlanRecommendations(subjectId) {
    const id = Number(subjectId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('学科 ID 无效，无法读取推荐课程');
    const data = await this.client.request('/tea/ai/teaching_plan/recommend/', { apiHost: 'ai', params: { subject_id: id } });
    if (!Array.isArray(data?.course_list)) throw new ApiError('推荐课程响应缺少 course_list');
    this.teachingPlanRecommendations = data.course_list;
    return this.teachingPlanRecommendations;
  }

  async deleteTeachingPlanTemplate(tempId) {
    if (this.teachingPlanWriteUncertain) throw new ApiError('上次教案模板写入结果未知，请到网页核对后再继续');
    const id = Number(tempId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('模板 ID 无效');
    try {
      await this.client.request('/tea/ai/teaching_plan/temp/del/', { apiHost: 'ai', params: { temp_id: id }, writeIntent: true });
    } catch (error) {
      if (error?.uncertain) this.teachingPlanWriteUncertain = true;
      throw error;
    }
    this.teachingPlanTemplates = this.teachingPlanTemplates.filter(item => Number(item.temp_id) !== id);
    return true;
  }

  async saveTeachingPlanTemplate(info = {}) {
    if (this.teachingPlanWriteUncertain) throw new ApiError('上次教案模板写入结果未知，请到网页核对后再继续');
    const body = {};
    for (const field of ['book_name', 'catalog_name', 'target', 'course_name', 'course_step', 'other_require']) body[field] = String(info[field] ?? '').trim();
    if (!body.book_name || !body.catalog_name || !body.target) throw new ApiError('请填写网页要求的教材、课文和教学目标');
    if (info.res_list !== undefined && !Array.isArray(info.res_list)) throw new ApiError('模板资源列表格式无效');
    body.res_list = info.res_list || [];
    try {
      const data = await this.client.request('/tea/ai/teaching_plan/temp/save/', { apiHost: 'ai', body, writeIntent: true });
      return data;
    } catch (error) {
      if (error?.uncertain) this.teachingPlanWriteUncertain = true;
      throw error;
    }
  }

  async loadAssistantHistory({ assistantId, cursor = 0, title = '' } = {}) {
    const id = Number(assistantId);
    if (!id) throw new ApiError('请选择有效的 AI 助手');
    const data = await this.client.request('/tea/ai/history_chat/', {
      apiHost: 'ai',
      body: { chat_id: Number(cursor) || 0, title: String(title || ''), assistant_id: id },
    });
    if (!Array.isArray(data?.chat_list) || data.more_chat === undefined) throw new ApiError('AI 会话列表响应格式不符合预期');
    const rows = data.chat_list.map(item => ({
      chat_id: Number(item.chat_id) || 0,
      title: String(item.title || ''),
      update_time: item.update_time || item.add_time || '',
      date_type: Number(item.date_type) || 0,
    })).filter(item => item.chat_id > 0);
    this.assistantHistory = cursor ? [...this.assistantHistory, ...rows.filter(item => !this.assistantHistory.some(existing => existing.chat_id === item.chat_id))] : rows;
    this.assistantHistoryHasMore = Number(data.more_chat) === 1;
    return this.assistantHistory;
  }

  async loadAssistantHistoryMessages(chatId) {
    const id = Number(chatId);
    if (!id) throw new ApiError('会话缺少有效 ID');
    const data = await this.client.request('/tea/ai/history_message/', { apiHost: 'ai', params: { chat_id: id } });
    if (!Array.isArray(data?.msg_list)) throw new ApiError('AI 历史消息响应缺少 msg_list');
    this.assistantHistoryMessages = data.msg_list.map(item => ({
      msg_id: item.msg_id,
      role: Number(item.role) || 0,
      content: String(item.content || ''),
      reasoning_content: String(item.reasoning_content || ''),
      timestamp: item.timestamp || '',
      thumbs: Number(item.thumbs) || 0,
      references: Array.isArray(item.references) ? item.references : [],
      reasoning_duration: item.reasoning_duration ?? null,
      previous_response_id: item.previous_response_id || '',
      extra_info: item.extra_info && typeof item.extra_info === 'object' && !Array.isArray(item.extra_info) ? item.extra_info : null,
      thoughts: Array.isArray(item.thoughts) ? item.thoughts : [],
    }));
    return this.assistantHistoryMessages;
  }

  async streamAssistantCompletion({ assistantId, chatId = 0, content, resources = [], deep = 0, webSearch = 0, previousResponseId = '', bookInfo = null, signal, onEvent } = {}) {
    if (!this.client.sessionid || !this.client.uuid) throw new ApiError('AI 对话缺少会话凭据');
    try {
      await streamAssistantCompletion({
        fetchImpl: this.client.fetch,
        sessionid: this.client.sessionid,
        uuid: this.client.uuid,
        assistantId,
        chatId,
        content,
        resources,
        deep,
        webSearch,
        previousResponseId,
        bookInfo,
        signal,
        onEvent,
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw new ApiError(`AI 对话流失败：${error.message || '未知错误'}`);
    }
  }

  async saveAssistantCompletion({ content, reasoningContent = '', chatId, previousResponseId = '', assistantId, bookInfo = null } = {}) {
    if (this.assistantCompletionSaveUncertain || this.assistantHistoryWriteUncertain) throw new ApiError('上次 AI 会话保存结果未知，请到网页核对后再继续');
    const id = Number(chatId) || 0;
    const assistant = Number(assistantId);
    if (!id || !assistant || typeof content !== 'string' || !content.trim()) throw new ApiError('AI 回复未完整生成或缺少服务端会话 ID，未保存');
    const body = { content, reasoning_content: String(reasoningContent || ''), chat_id: id, previous_response_id: String(previousResponseId || '') };
    if ([12, 51, 52].includes(assistant)) {
      if (!bookInfo || typeof bookInfo !== 'object' || Array.isArray(bookInfo)) throw new ApiError('教辅助手缺少网页教材上下文，未保存');
      body.extra_info = { book_info: bookInfo };
    }
    try {
      const data = await this.client.request('/tea/ai/submit_completion/', { apiHost: 'ai', body });
      if (!data || !Number(data.msg_id)) {
        this.assistantCompletionSaveUncertain = true;
        throw new ApiError('AI 回复保存响应缺少 msg_id，结果未知，请到网页核对');
      }
      return Number(data.msg_id);
    } catch (error) {
      if (error?.uncertain) this.assistantCompletionSaveUncertain = true;
      else if (!(error instanceof ApiError)) this.assistantCompletionSaveUncertain = true;
      throw error;
    }
  }

  async renameAssistantChat({ chatId, title } = {}) {
    if (this.assistantHistoryWriteUncertain) throw new ApiError('上次 AI 会话写入结果未知，请到网页核对后再继续');
    const id = Number(chatId);
    const nextTitle = String(title || '').trim();
    if (!id || !nextTitle) throw new ApiError('会话 ID 与新标题不能为空');
    try {
      await this.client.request('/tea/ai/modify_title/', { apiHost: 'ai', body: { chat_id: id, title: nextTitle } });
    } catch (error) {
      if (error.uncertain) this.assistantHistoryWriteUncertain = true;
      throw error;
    }
    return nextTitle;
  }

  async deleteAssistantChat(chatId) {
    if (this.assistantHistoryWriteUncertain) throw new ApiError('上次 AI 会话写入结果未知，请到网页核对后再继续');
    const id = Number(chatId);
    if (!id) throw new ApiError('会话缺少有效 ID');
    try {
      await this.client.request('/tea/ai/del_chat/', { apiHost: 'ai', params: { chat_id: id }, writeIntent: true });
    } catch (error) {
      if (error.uncertain) this.assistantHistoryWriteUncertain = true;
      throw error;
    }
    return true;
  }

  async evaluateAssistantMessage({ message, thumbs } = {}) {
    if (this.assistantHistoryWriteUncertain) throw new ApiError('上次 AI 会话写入结果未知，请到网页核对后再继续');
    const msgId = Number(message?.msg_id);
    const value = Number(thumbs);
    if (!msgId || ![0, 1, 2].includes(value)) throw new ApiError('AI 消息评价缺少有效 ID 或评价值');
    try {
      await this.client.request('/tea/ai/msg_evaluate/', { apiHost: 'ai', params: { msg_id: msgId, thumbs: value }, writeIntent: true });
      message.thumbs = value;
    } catch (error) {
      if (error.uncertain) this.assistantHistoryWriteUncertain = true;
      throw error;
    }
    return value;
  }

  async exportAssistantMessage(msgId) {
    const id = Number(msgId);
    if (!id) throw new ApiError('AI 回复缺少有效 msg_id');
    const data = await this.client.request('/tea/ai/word_export/', { apiHost: 'ai', params: { msg_id: id } });
    if (!data || typeof data.file_url !== 'string') throw new ApiError('AI Word 导出响应缺少 file_url');
    let url;
    try { url = new URL(data.file_url); } catch { throw new ApiError('AI Word 导出地址无效'); }
    if (url.protocol !== 'https:' || url.username || url.password) throw new ApiError('AI Word 导出仅允许安全 HTTPS 地址');
    return url.toString();
  }

  async toggleAssistantCollection(assistant) {
    if (this.assistantWriteUncertain) throw new ApiError('上次助手收藏结果未知，请到网页核对后再继续');
    const assistantId = Number(assistant?.assistant_id);
    if (!assistantId) throw new ApiError('助手缺少有效 ID');
    const collect = Number(assistant.collect) === 1 ? 0 : 1;
    try {
      await this.client.request('/tea/ai/collect_assistant/', { apiHost: 'ai', params: { assistant_id: assistantId, collect }, writeIntent: true });
      assistant.collect = collect;
    } catch (error) {
      if (error.uncertain) this.assistantWriteUncertain = true;
      throw error;
    }
    return collect;
  }

  async getClassroomHandoutInfo(objectId, lessonId) {
    if (!objectId || !lessonId) throw new ApiError('读取课堂讲义缺少讲义或课堂 ID');
    const data = await this.client.request('/tea/test/classroom/get/handouts/info/', { params: { object_id: objectId, lesson_id: lessonId } });
    if (!data || typeof data !== 'object') throw new ApiError('课堂讲义详情响应格式不符合预期');
    return data;
  }

  async getClassroomHandoutPreviewToken(fileUrl) {
    let parsed;
    try { parsed = new URL(fileUrl); } catch { throw new ApiError('讲义文件链接无效'); }
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'file.5gzhike.com') throw new ApiError('仅支持课堂讲义文件 CDN 地址');
    const furl = parsed.searchParams.get('furl');
    let filePath = furl || parsed.pathname.replace(/^\//, '');
    if (filePath.startsWith('https://file.5gzhike.com/')) filePath = filePath.slice('https://file.5gzhike.com/'.length);
    else if (filePath.startsWith('/')) filePath = filePath.slice(1);
    const fileName = filePath.split('/').pop();
    if (!filePath || !fileName || filePath.includes('..')) throw new ApiError('讲义文件路径无效');
    return this.getPreviewToken(filePath, fileName);
  }

  async makeClassroomAnalysis(lessonId) {
    if (!lessonId || this.classroomClosed) throw new ApiError('生成课堂分析缺少有效课堂 ID');
    if (this.classroomAnalysisWriteUncertain) throw new ApiError('上次课堂分析生成结果未知，请先到网页核对');
    let data;
    try { data = await this.client.request('/tea/test/inlesson/make_lesson_analysis/', { body: { lesson_id: lessonId } }); }
    catch (error) {
      if (Number(error.code) === 50) throw new ApiError('课堂已结束，无法生成分析', 50);
      if (error?.uncertain) this.classroomAnalysisWriteUncertain = true;
      throw error;
    }
    this.classroomLive.analysis = data && typeof data === 'object' ? data : null;
    return data;
  }

  async readClassroomDraw({ classId, objectId, materialId }) {
    const params = { class_id: String(classId), object_id: String(objectId), object_type: '3', material_type: 2, material_id: String(materialId) };
    return this.client.request('/tea/test/draw/get/', { body: params });
  }

  async loadClassroomDraw({ classId, objectId, materialId }) {
    const params = { class_id: String(classId), object_id: String(objectId), object_type: '3', material_type: 2, material_id: String(materialId) };
    const [students, draw] = await Promise.all([
      this.client.request('/tea/test/draw/get_stu_list/', { body: params }),
      this.readClassroomDraw({ classId, objectId, materialId }),
    ]);
    this.classroomLive.drawStudents = Array.isArray(students) ? students : [];
    this.classroomLive.draw = draw && typeof draw === 'object' ? draw : null;
    return this.classroomLive.draw;
  }

  async saveClassroomDraw({ classId, objectId, materialId, drawData }) {
    const params = { class_id: String(classId), object_id: String(objectId), object_type: '3', material_type: 2, material_id: String(materialId), draw_data: drawData };
    return this.client.request('/tea/test/draw/save/', { body: params, writeIntent: true });
  }

  async getPreviewToken(filePath, fileName) {
    return this.client.request('/public/get_preview_token/', { publicApi: true, body: { file_path: filePath, file_name: fileName } });
  }

  async refreshPreviewToken(accessToken, refreshToken) {
    return this.client.request('/public/refresh_preview_token/', { publicApi: true, body: { access_token: accessToken, refresh_token: refreshToken } });
  }

  async ensureClassroomPreviewToken(now = Date.now()) {
    const token = this.classroomPreviewToken;
    if (!token?.access_token || !token?.refresh_token) throw new ApiError('WPS 预览令牌不可用，请重新获取');
    const expiresAt = Date.parse(token.access_token_expired_time);
    if (!Number.isFinite(expiresAt)) throw new ApiError('WPS 预览令牌缺少有效期，请重新获取');
    if (expiresAt - now > 5 * 60 * 1000) return token;
    if (Date.parse(token.refresh_token_expired_time) <= now) {
      this.classroomPreviewToken = null;
      throw new ApiError('WPS 刷新令牌已过期，请重新获取预览链接');
    }
    try {
      const refreshed = await this.refreshPreviewToken(token.access_token, token.refresh_token);
      if (!refreshed?.access_token) throw new ApiError('WPS 续期响应缺少 access_token');
      this.classroomPreviewToken = { ...token, ...refreshed, weboffice_url: token.weboffice_url };
      return this.classroomPreviewToken;
    } catch (error) {
      this.classroomPreviewToken = null;
      throw new ApiError(`WPS 续期失败，请重新获取预览链接：${error.message}`);
    }
  }

  async getOssToken() {
    return this.client.request('/public/get_oss_token/', { publicApi: true });
  }

  async uploadCorrectionImage(filePath, { clientFactory, now, studentId, questionId, askId, imageIndex = 0 } = {}) {
    if (this.correctionImageUploadUncertain) throw new ApiError('上次批注图片上传结果未知，请核对 OSS 后再继续');
    const { uploadCorrectionImage } = require('./oss-upload');
    const credentials = await this.client.request('/public/get_oss_token/', { publicApi: true, params: { type: 1 } });
    this.correctionImageUploadUncertain = true;
    try {
      const factory = clientFactory || (options => new (require('ali-oss'))(options));
      const url = await uploadCorrectionImage(credentials, filePath, { clientFactory: factory, now, studentId, questionId, askId, imageIndex });
      this.correctionImageUploadUncertain = false;
      return url;
    } catch (error) {
      if (/仅支持有效 PNG\/JPG|20MB|无法读取|凭证不完整|目标无效|CDN (?:无效|不可信)|缺少网页要求/.test(error.message || '')) this.correctionImageUploadUncertain = false;
      throw new ApiError(error.message || '批注图片上传失败');
    }
  }

  async uploadPaperScanAnswerImage(filePath, { clientFactory } = {}) {
    if (this.paperScanImageUploadUncertain) throw new ApiError('上次扫描图片上传结果未知，请到网页与 OSS 核对后再继续');
    const { uploadScanAnswerImage } = require('./oss-upload');
    const credentials = await this.client.request('/public/get_oss_token/', { publicApi: true, params: { type: 2 } });
    this.paperScanImageUploadUncertain = true;
    try {
      const factory = clientFactory || (options => { const OSS = require('ali-oss'); return new OSS(options); });
      const url = await uploadScanAnswerImage(credentials, filePath, { clientFactory: factory });
      this.paperScanImageUploadUncertain = false;
      return url;
    } catch (error) {
      if (/有效 PNG\/JPG|20MB|无法读取|凭证不完整|目标无效|CDN (?:无效|不可信)/.test(error.message || '')) this.paperScanImageUploadUncertain = false;
      throw new ApiError(error.message || '扫描图片上传失败');
    }
  }

  async uploadAiAttachmentFile(filePath) {
    if (this.aiAttachmentUploadUncertain) throw new ApiError('上次 AI 附件上传结果未知，请到网页与 OSS 核对后再继续');
    const { uploadAiAttachment } = require('./oss-upload');
    const credentials = await this.getOssToken();
    this.aiAttachmentUploadUncertain = true;
    try {
      const { Upload } = require('ali-oss');
      const item = await uploadAiAttachment(credentials, filePath, { clientFactory: options => new Upload(options) });
      this.aiAttachmentUploadUncertain = false;
      return item;
    } catch (error) {
      if (!/格式不受支持|小于 100MB|无法读取|OSS 目标无效|CDN/.test(error.message || '')) this.aiAttachmentUploadUncertain = true;
      throw new ApiError(error.message || 'AI 附件上传失败');
    }
  }

  async parseAiAttachment(item, assistantId = 0) {
    if (this.aiAttachmentParseUncertain) throw new ApiError('上次 AI 附件解析结果未知，请核对后再继续');
    if (!item?.file_url || !['image', 'pdf', 'word', 'ppt'].includes(item.fileType)) throw new ApiError('当前附件类型不支持网页解析');
    const useOcr = ['image', 'pdf'].includes(item.fileType) || (item.fileType === 'word' && Number(assistantId) === 51);
    this.aiAttachmentParseUncertain = true;
    try {
      const data = await this.client.request(useOcr ? '/public/file_parse_ocr/' : '/public/file_parse/', {
        apiHost: useOcr ? 'ai' : 'ai-public',
        body: useOcr ? { file_url: item.file_url, file_type: item.fileType } : { file_url: item.file_url },
      });
      if (!useOcr && Number(data?.result) === 0) {
        item.parseFail = true;
        this.aiAttachmentParseUncertain = false;
        throw new ApiError('网页解析未能提取附件文本；可确认后重新解析或直接发送原附件');
      }
      if (!data || typeof data.md_content !== 'string') {
        item.parseFail = true;
        this.aiAttachmentParseUncertain = true;
        throw new ApiError('附件解析响应缺少有效 md_content，结果需核对');
      }
      item.extract_text = data.md_content;
      item.parseFail = false;
      this.aiAttachmentParseUncertain = false;
      return item;
    } catch (error) {
      if (error?.uncertain || /响应缺少/.test(error.message || '')) this.aiAttachmentParseUncertain = true;
      else this.aiAttachmentParseUncertain = false;
      throw error;
    }
  }

  async uploadPhotoAnswerFile(filePath) {
    const { readPhotoPng, uploadPhotoPng } = require('./oss-upload');
    const buffer = await readPhotoPng(filePath);
    const credentials = await this.getOssToken();
    return uploadPhotoPng(credentials, buffer);
  }

  async finishClassroomMaterial({ objectId, lessonId, fileType = -1 }) {
    if (!objectId || !lessonId) throw new ApiError('结束讲义发送缺少讲义或课堂 ID');
    if (fileType === null || fileType === undefined) throw new ApiError('结束讲义发送缺少文件类型');
    const key = `${Number(lessonId)}:${Number(objectId)}:${fileType}`;
    if (this.classroomMaterialEndUncertain.has(key)) throw new ApiError('该讲义收尾结果未知，请到网页核对后再继续');
    if (this.classroomMaterialEndPending.has(key)) throw new ApiError('该讲义收尾请求正在处理，请勿重复提交');
    this.classroomMaterialEndPending.add(key);
    try {
      return await this.client.request('/tea/test/classroom/handouts/send_material/end/', { params: { object_id: objectId, lesson_id: lessonId, file_type: fileType }, writeIntent: true });
    } catch (error) {
      if (error?.uncertain) this.classroomMaterialEndUncertain.add(key);
      throw error;
    } finally {
      this.classroomMaterialEndPending.delete(key);
    }
  }

  // HAR 证据：/inlesson/down/?lesson_id=...&user_id=0，客户端传 0 而非教师 ID。
  async endClassroom(lessonId, userId = 0, { force = false } = {}) {
    if (!lessonId) throw new ApiError('结束课堂缺少课堂 ID');
    const id = Number(lessonId);
    if (!force && this.classroomEndUncertain) throw new ApiError('上次结束课堂结果未知，请到网页核对后再继续');
    if (!force && this.classroomEndPending) throw new ApiError('结束课堂请求正在处理，请勿重复提交');
    if (!force && this.classroomEndRequested.has(id)) throw new ApiError('该课堂已请求结束，请勿重复提交');
    this.classroomEndPending = true;
    try {
      const result = await this.client.request('/tea/test/inlesson/down/', { params: { lesson_id: id, user_id: userId ?? 0 }, writeIntent: true });
      this.classroomEndRequested.add(id);
      this.classroomEndUncertain = false;
      return result;
    } catch (error) {
      if (error?.uncertain) this.classroomEndUncertain = true;
      throw error;
    } finally {
      this.classroomEndPending = false;
    }
  }

  // 网页版 handouts_index 先取 TEACHING_CURRENT_CATALOG，再用其 catalog_id/book_id
  // 调列表；catalog_id=0 表示“全部章节”，仍需带 book_id。参数缺省时按此链路补全。
  async loadHandouts({ catalogId, bookId, curPage = 1, perPage = 12, status = 2 } = {}) {
    let catalog = this.currentCatalog;
    if (catalogId === undefined || bookId === undefined) catalog = catalog || await this.loadCurrentCatalog();
    const resolvedCatalogId = catalogId ?? (Number(catalog?.catalog_id) || 0);
    const resolvedBookId = bookId ?? (Number(catalog?.book_id || catalog?.id) || 0);
    const data = await this.client.request('/tea/test/teaching/handouts/info/list/', { params: { catalog_id: resolvedCatalogId, book_id: resolvedBookId, per_page: perPage, cur_page: curPage, status } });
    this.handouts = checkedArray(data, 'object_list', '讲义列表');
    this.handoutMeta = { catalogId: resolvedCatalogId, bookId: resolvedBookId, status, count: Number(data.count) || 0, curPage, perPage };
    return this.handouts;
  }

  async copyResourceToHandout(handoutId, resource) {
    if (!Number(handoutId) || !resource || !Number(resource.resource_id) || ![1, 2].includes(Number(resource.resource_type))) throw new ApiError('复制目标讲义或资源字段无效');
    if (this.resourceWriteUncertain) throw new ApiError('上次资源写入结果未知，请到网页核对后再继续');
    const item = { resource_id: Number(resource.resource_id), resource_type: Number(resource.resource_type), name: String(resource.name || ''), level: Number(resource.level) || 0 };
    try {
      return await this.client.request('/tea/test/common/copy/resource/to/handouts/', { body: { tea_handouts_id: Number(handoutId), resource_list: [item] } });
    } catch (error) {
      if (error?.uncertain) this.resourceWriteUncertain = true;
      throw error;
    }
  }

  // 教材章节树：网页 left_catalog 用 book/catalog 渲染章节并取 is_node 章节 id。
  async loadBookCatalog(bookId) {
    if (!bookId) throw new ApiError('缺少教材 ID，无法读取章节');
    const data = await this.client.request('/tea/test/teaching/book/catalog/', { params: { book_id: bookId } });
    this.bookCatalog = checkedArray(data, 'catalog_list', '教材章节');
    return this.bookCatalog;
  }

  async loadAiBookKnowledgeGraph(book = this.currentCatalog) {
    if (!book || !Number(book.subject_id) || !Number(book.press_id)) throw new ApiError('教材缺少学科或出版社上下文');
    const stageId = Number(await this.loadStage());
    if (![1, 2, 3].includes(stageId)) throw new ApiError('教材知识图谱缺少有效学段');
    if (!this.teacherInfo?.tea_name && !this.teacherName) {
      const profile = await this.client.request('/tea/test/teaching/tea/info/');
      if (typeof profile?.tea_name !== 'string' || !profile.tea_name.trim()) throw new ApiError('教师资料缺少资源域请求所需的姓名');
      this.teacherInfo = profile;
    }
    const params = { all: 1, cur_page: 1, per_page: 10, press_id: Number(book.press_id), grade_id: stageId === 3 ? '12' : Number(book.grade_id), volume_id: stageId === 3 ? '' : Number(book.volume_id), c_id: Number(book.catalog_id) || 0, content: '' };
    if (stageId === 3) params.book_id = Number(book.book_id || book.id);
    if (!params.press_id || (stageId === 3 ? !params.book_id : !params.grade_id || !params.volume_id)) throw new ApiError('教材上下文缺少知识图谱筛选 ID');
    const data = await this.client.request('/book/graph/', {
      apiHost: 'material',
      context: { name: String(this.teacherInfo?.tea_name || this.teacherName || ''), _from: 2, stage_id: stageId, subject_id: Number(book.subject_id), uuid: this.client.uuid },
      body: params,
    });
    if (!Array.isArray(data?.graph_list) || data.graph_list.some(node => !node || typeof node !== 'object' || Array.isArray(node))) throw new ApiError('教材知识图谱响应格式不符合预期');
    const flattened = [];
    const visit = (nodes, depth = 0) => nodes.forEach(node => {
      const id = Number(node.k_id ?? node.id);
      if (!Number.isSafeInteger(id) || id <= 0 || typeof node.name !== 'string' || !node.name) throw new ApiError('教材知识图谱节点缺少有效 ID 或名称');
      flattened.push({ id, name: node.name, depth, isNode: node.is_node === true || Number(node.is_node) === 1 });
      const children = node.children;
      if (children !== undefined && !Array.isArray(children)) throw new ApiError('教材知识图谱子节点格式无效');
      if (children?.length) visit(children, depth + 1);
    });
    visit(data.graph_list);
    this.aiBookKnowledgeGraph = flattened;
    return flattened;
  }

  async loadHandoutCatalog(bookId, teaHandoutsId) {
    const id = Number(bookId) || 0, handoutId = Number(teaHandoutsId) || 0;
    if (!id || !handoutId) throw new ApiError('读取目标章节缺少教材或讲义 ID');
    const data = await this.client.request('/rs/get_catalog_handouts/', { params: { book_id: id, tea_handouts_id: handoutId } });
    if (!Array.isArray(data)) throw new ApiError('讲义目标章节响应格式不符合预期');
    return data.map(item => ({ ...item, is_node: Number(item.node_type) === 3 ? 1 : 0 }));
  }

  async loadStage() {
    if (this.stageId) return this.stageId;
    const data = await this.client.request('/tea/stage/', { params: { stage_id: 0 } });
    this.stageId = Number(data?.stage_id) || 0;
    return this.stageId;
  }

  async addMaterial(material, { catalogId, gradeId, teacherName = '' } = {}) {
    if (!Array.isArray(material) || !material.length || material.some(item => !item.file_url)) throw new ApiError('素材未全部上传，未提交登记');
    if (material.some(item => !String(item.name || '').trim() || ![1, 2, 3, 4, 5, 6].includes(Number(item.material_type)) || ![1, 2].includes(Number(item.share)) || !Number.isFinite(Number(item.size)) || Number(item.size) < 0)) throw new ApiError('素材名称、分类、共享或大小字段无效，未提交登记');
    if (!Number(catalogId) || !Number(gradeId)) throw new ApiError('当前教材章节缺少登记所需 ID');
    if (this.materialAddUncertain) throw new ApiError('上次素材登记结果未知，请到网页核对后再继续');
    const context = { name: teacherName, _from: 2, stage_id: await this.loadStage(), subject_id: Number(this.currentCatalog?.subject_id) || 0, uuid: this.client.uuid };
    this.materialAddUncertain = true;
    try {
      const result = await this.client.request('/material/add/', { apiHost: 'material', context, body: { material_list: material.map(item => { const copy = { ...item }; delete copy.id; delete copy.progress; return copy; }), c_id: Number(catalogId), grade_id: Number(gradeId) } });
      this.materialAddUncertain = false;
      return result;
    } catch (error) {
      if (!error?.uncertain) this.materialAddUncertain = false;
      throw error;
    }
  }

  async loadMaterialOssToken() {
    return this.client.request('/public/get_oss_token/', { apiHost: 'material', params: { type: 2 } });
  }

  async uploadMaterialFile(filePath, { progress } = {}) {
    const { uploadMaterialFile } = require('./oss-upload');
    const credentials = await this.loadMaterialOssToken();
    return uploadMaterialFile(credentials, filePath, {
      progress,
      clientFactory: options => {
        const OSS = require('ali-oss');
        return new OSS(options);
      },
    });
  }

  async loadMaterialDetail(materialId) {
    const id = Number(materialId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('素材 ID 无效');
    return this.client.request('/material/detail/', { apiHost: 'material', params: { m_id: id } });
  }

  async loadMaterialPlaybackInfo(resourceId) {
    const id = Number(resourceId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('素材资源 ID 无效');
    const data = await this.client.request('/rs/get_material/', { body: { ids: [id] } });
    if (!Array.isArray(data) || !data.length || (data[0]?.id != null && Number(data[0].id) !== id)) throw new ApiError('素材播放信息未返回所请求资源');
    const item = data[0];
    if (typeof item.file_url !== 'string' || !item.file_url) throw new ApiError('素材播放信息缺少 file_url');
    return item;
  }

  async editMaterialMetadata(material) {
    const id = Number(material?.m_id), cId = Number(material?.c_id), oldCid = Number(material?.old_cid), gradeId = Number(material?.grade_id);
    const type = Number(material?.material_type), size = Number(material?.size), share = Number(material?.share);
    const name = String(material?.name ?? '').trim();
    if (![id, cId, oldCid].every(value => Number.isSafeInteger(value) && value > 0) || !Number.isSafeInteger(gradeId) || gradeId < 0) throw new ApiError('素材章节或年级原值不完整，拒绝编辑');
    if (![1, 2, 3, 4, 5, 6].includes(type) || !Number.isFinite(size) || ![0, 1].includes(share) || !name) throw new ApiError('素材编辑字段无效');
    if (this.resourceWriteUncertain) throw new ApiError('上次资源写入结果未知，请到网页核对后再继续');
    this.resourceWriteUncertain = true;
    const body = { m_id: id, c_id: cId, old_cid: oldCid, grade_id: gradeId, name, material_type: type, size, share };
    try {
      return await this.client.request('/material/edit/', { apiHost: 'material', body });
    } catch (error) {
      if (!error?.uncertain) this.resourceWriteUncertain = false;
      throw error;
    }
  }

  async deleteMaterialTranscode(transcodeTaskId) {
    const id = Number(transcodeTaskId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('转码任务 ID 无效');
    if (this.resourceWriteUncertain) throw new ApiError('上次资源写入结果未知，请到网页核对后再继续');
    try {
      return await this.client.request('/material/transcode/delete/', { apiHost: 'material', body: { transcode_task_id: id } });
    } catch (error) {
      if (error?.uncertain) this.resourceWriteUncertain = true;
      throw error;
    }
  }

  // 资源库检索：网页 RS_GET_RESOURCE 的字段契约（resource_type 1 习题 / 2 素材）。
  async loadHandoutResources({ resourceType = 2, catalogId, bookId, curPage = 1, perPage = 20, keyword = '', stageId, fromPlatform = 2, fromType, teacherId, searchTeacher, searchSchool, materialType = 0, qTypeId = 0, abilityId = 0, askType = 0, excludeCorrect = 0 } = {}) {
    const catalog = this.currentCatalog || await this.loadCurrentCatalog();
    const stage = stageId ?? await this.loadStage();
    const body = {
      stage_id: stage, book_id: bookId ?? (Number(catalog.book_id || catalog.id) || 0),
      subject_id: Number(catalog.subject_id) || 0, press_id: Number(catalog.press_id) || 0,
      grade_id: Number(catalog.grade_id) || 0, catalog_id: catalogId ?? (Number(catalog.catalog_id) || 0),
      resource_type: resourceType, key_words: keyword, per_page: perPage, cur_page: curPage,
      order_by: 1, k_ids: [], from_platform: fromPlatform, school_id: Number(this.client.schoolId) || 0,
    };
    if (fromType !== undefined) body.from_type = fromType;
    if (teacherId !== undefined) body.tea_id = teacherId;
    if (fromPlatform === 1) {
      if (searchTeacher !== undefined) body.search_tea = Number(searchTeacher) || 0;
      if (searchSchool !== undefined) body.search_school = Number(searchSchool) || 0;
    }
    if (resourceType === 1) Object.assign(body, { q_type_id: Number(qTypeId) || 0, ability_id: Number(abilityId) || 0, ask_type: Number(askType) || 0, exclude_correct: Number(excludeCorrect) || 0 });
    else body.material_type = Number(materialType) || 0;
    const data = await this.client.request('/rs/get_resource/', { body });
    this.handoutResources = checkedArray(data, 'object_list', '资源列表');
    this.handoutResourceMeta = { count: Number(data.count) || 0, curPage: Number(data.cur_page) || curPage, numPages: Number(data.num_pages) || Math.max(1, Math.ceil((Number(data.count) || 0) / perPage)), perPage, resourceType };
    return this.handoutResources;
  }

  async loadResourceQuestionFilters({ stageId, subjectId } = {}) {
    const stage = Number(stageId ?? await this.loadStage()) || 0;
    const catalog = this.currentCatalog || await this.loadCurrentCatalog();
    const subject = Number(subjectId ?? catalog.subject_id) || 0;
    const params = { stage_id: stage, subject_id: subject };
    const [types, abilities] = await Promise.all([
      this.client.request('/config/q_type/subject/list/', { publicApi: true, params }),
      this.client.request('/config/ability/subject/list/', { publicApi: true, params }),
    ]);
    const typeList = types?.subject_list?.[0]?.type_list;
    const abilityList = abilities?.subject_list?.[0]?.ability_list;
    if (!Array.isArray(typeList) || !Array.isArray(abilityList)) throw new ApiError('习题筛选配置响应格式不符合预期');
    this.resourceQuestionFilters = {
      types: [{ id: 0, name: '全部' }, ...typeList.map(item => ({ id: Number(item.type_id), name: String(item.type_name || '') })).filter(item => Number.isFinite(item.id) && item.id > 0)],
      abilities: [{ id: 0, name: '全部' }, ...abilityList.map(item => ({ id: Number(item.ability_id), name: String(item.ability_name || '') })).filter(item => Number.isFinite(item.id) && item.id > 0)],
    };
    return this.resourceQuestionFilters;
  }

  async loadResourceSearchTeachers(searchSid = 0) {
    const data = await this.client.request('/tea/test/common/school/teacher/list/', { params: { search_sid: Number(searchSid) || 0 } });
    if (!Array.isArray(data)) throw new ApiError('教师列表响应格式不符合预期');
    this.resourceSearchTeachers = [{ id: 0, name: '全部' }, ...data.map(item => ({ id: Number(item.id), name: String(item.name || '') })).filter(item => item.id > 0)];
    return this.resourceSearchTeachers;
  }

  async loadResourceSearchSchools() {
    const data = await this.client.request('/tea/test/common/school/list/');
    if (!Array.isArray(data?.school_list)) throw new ApiError('学校列表响应格式不符合预期');
    this.resourceSearchSchools = [{ id: 0, name: '全部' }, ...data.school_list.map(item => ({ id: Number(item.id), name: String(item.name || '') })).filter(item => Number.isFinite(item.id) && item.id > 0 && item.name)];
    return this.resourceSearchSchools;
  }

  async loadExternalQuestionSources(stageId) {
    const stage = Number(stageId) || await this.loadStage();
    const data = await this.client.request('/rs/zy_21/get_question_source_type/', { params: { stage_id: stage } });
    if (!Array.isArray(data)) throw new ApiError('外部题目来源响应格式不符合预期');
    this.externalQuestionSources = [{ id: 0, name: '全部' }, ...data.map(item => ({ id: Number(item.id), name: String(item.name || '') })).filter(item => Number.isFinite(item.id) && item.id > 0)];
    return this.externalQuestionSources;
  }

  async loadExternalProvinces() {
    const data = await this.client.request('/rs/zy_21/get_provinces/');
    if (!Array.isArray(data)) throw new ApiError('省份列表响应格式不符合预期');
    this.externalProvinces = [{ id: 0, name: '全部' }, ...data.map(item => ({ id: Number(item.id), name: String(item.name || '') })).filter(item => Number.isFinite(item.id) && item.id > 0)];
    return this.externalProvinces;
  }

  async loadExternalKnowledgeTree() {
    const catalog = this.externalCatalog || this.currentCatalog || await this.loadCurrentCatalog();
    const bookId = Number(catalog.book_id || catalog.id) || 0;
    if (!bookId) throw new ApiError('当前教材缺少 book_id，无法读取知识点');
    const data = await this.client.request('/rs/graph/', { params: { book_id: bookId } });
    if (!Array.isArray(data?.graph_list)) throw new ApiError('外部资源知识点响应缺少 graph_list');
    this.externalKnowledgeTree = data.graph_list;
    return this.externalKnowledgeTree;
  }

  async loadExternalResources({ resourceType = 1, curPage = 1, perPage = 20, keyword = '', qType = 0, sourceType = 0, provinceId = 0, year = 0, baseType = 0, onlyKnowledge = 0, knowledgeIds = [] } = {}) {
    const catalog = this.externalCatalog || this.currentCatalog || await this.loadCurrentCatalog();
    const stageId = await this.loadStage();
    const bookId = Number(catalog.book_id || catalog.id) || 0;
    const volumeId = Number(catalog.volume_id) || 0;
    const pressId = Number(catalog.press_id) || 0;
    const subjectId = Number(catalog.subject_id) || 0;
    const gradeId = Number(catalog.grade_id) || 0;
    const catalogId = Number(catalog.catalog_id) || 0;
    const isQuestion = Number(resourceType) === 1;
    if (!stageId || !subjectId || !pressId || (stageId === 3 ? !bookId : !gradeId || !volumeId)) throw new ApiError('外部资源查询条件不足：请先选择学段、学科、出版社及适用的年级/册次或教材');
    if (!Array.isArray(knowledgeIds) || knowledgeIds.length > 10) throw new ApiError('最多选择10个知识点');
    const params = {
      stage_id: stageId, subject_id: subjectId, grade_id: gradeId, catalog_id: catalogId,
      press_id: pressId, keyword: String(keyword || ''), book_id: bookId, volume_id: volumeId,
      per_page: Number(perPage) || 20, cur_page: Number(curPage) || 1,
      province_id: Number(provinceId) || 0, year: Number(year) || 0,
    };
    let path;
    if (isQuestion) {
      params.q_type = Number(qType) || 0;
      params.k_ids = knowledgeIds.map(Number).filter(id => id > 0).join(',');
      params.q_source_type = Number(sourceType) || 0;
      params.only_knowledge = params.k_ids && Number(onlyKnowledge) ? 1 : 0;
      params.base_type = Number(baseType) || 0;
      path = '/rs/zy_21/question_list/';
    } else {
      params.type = Number(qType) || 0;
      params.sub_type = 0;
      params.file_type = Number(baseType) || 0;
      path = '/rs/zy_21/material_list/';
    }
    const data = await this.client.request(path, { params });
    if (!Array.isArray(data?.data)) throw new ApiError('外部资源列表响应缺少 data 数组');
    this.externalResourceRows = data.data;
    this.externalResourceMeta = { count: Number(data.count) || 0, curPage: Number(data.cur_page) || params.cur_page, numPages: Number(data.num_pages) || 1, perPage: params.per_page, resourceType: isQuestion ? 1 : 2 };
    return this.externalResourceRows;
  }

  async loadExternalBooks() {
    const stageId = await this.loadStage();
    const data = await this.client.request('/tea/test/teaching/book/', { params: { stage_id: stageId } });
    if (!Array.isArray(data)) throw new ApiError('教材列表响应格式不符合预期');
    this.externalBooks = data.map(book => ({ ...book, book_id: Number(book.book_id || book.id) || 0 }));
    return this.externalBooks;
  }

  async loadExternalCatalogTree() {
    const catalog = this.externalCatalog || this.currentCatalog || await this.loadCurrentCatalog();
    const stageId = await this.loadStage();
    const bookId = Number(catalog.book_id || catalog.id) || 0;
    const params = { exclude_last: 0 };
    const context = { stage_id: Number(stageId), subject_id: Number(catalog.subject_id) || 0 };
    if (Number(stageId) === 3) {
      if (!bookId) throw new ApiError('当前教材缺少 book_id，无法读取章节');
      params.book_id = bookId;
    } else {
      const pressId = Number(catalog.press_id) || 0;
      const gradeId = Number(catalog.grade_id) || 0;
      const volumeId = Number(catalog.volume_id) || 0;
      const subjectId = Number(catalog.subject_id) || 0;
      if (!pressId || !gradeId || !volumeId || !subjectId) throw new ApiError('当前教材缺少出版社、年级、册次或学科，无法读取章节');
      Object.assign(params, { press_id: pressId, grade_id: gradeId, volume_id: volumeId });
      context.subject_id = subjectId;
    }
    const resourceContext = {
      name: String(this.teacherInfo?.tea_name || this.teacherName || ''),
      _from: '2',
      stage_id: Number(stageId),
      ...(context.subject_id ? { subject_id: context.subject_id } : {}),
      uuid: this.client.uuid,
    };
    const data = await this.client.request('/public/catalog/search/', { apiHost: 'material', context: resourceContext, params });
    if (!Array.isArray(data?.c_list)) throw new ApiError('外部教材章节响应缺少 c_list');
    this.externalCatalogTree = data.c_list;
    return this.externalCatalogTree;
  }

  setExternalBook(book) {
    const bookId = Number(book?.book_id || book?.id) || 0;
    if (!bookId || !Number(book.subject_id) || !Number(book.press_id)) throw new ApiError('所选教材缺少网页筛选所需字段');
    const catalog = {
      ...book,
      id: bookId,
      book_id: bookId,
      catalog_id: 0,
      catalog_name: book.book_name || book.name || `教材 ${bookId}`,
      subject_id: Number(book.subject_id),
      press_id: Number(book.press_id),
      grade_id: Number(book.grade_id) || 0,
      volume_id: Number(book.volume_id) || 0,
    };
    this.externalCatalog = catalog;
    this.externalKnowledgeTree = null;
    return catalog;
  }

  async loadExternalQuestionDetail(questionId) {
    const qId = Number(questionId);
    if (!qId) throw new ApiError('外部题目缺少有效题目 ID');
    const data = await this.client.request('/rs/zy_21/question_detail/', { params: { q_id: qId } });
    if (!data || typeof data !== 'object' || !data.q) throw new ApiError('外部题目详情响应格式不符合预期');
    return data.q;
  }

  async prepareExternalQuestionCopy(questionIds, catalogId) {
    if (this.resourceWriteUncertain) throw new ApiError('上次资源写入结果未知，请到网页核对后再继续');
    const ids = [...new Set((questionIds || []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
    const chapterId = Number(catalogId);
    if (!ids.length || ids.length !== (questionIds || []).length) throw new ApiError('外部题目复制缺少有效且唯一的题目 ID');
    if (!Number.isSafeInteger(chapterId) || chapterId <= 0) throw new ApiError('请选择有效的目标章节');
    const data = await this.client.request('/rs/zy_21/question_copy_pref/', {
      params: { q_ids: ids.join(','), c_id: chapterId },
    });
    if (!data || !['switch_info', 'no_switch_info', 'already_switch_info'].every(key => Array.isArray(data[key]))) throw new ApiError('外部题目复制预检响应缺少完整分组');
    const returnedIds = [...data.switch_info, ...data.no_switch_info, ...data.already_switch_info].map(item => Number(item?.origin_id));
    if (returnedIds.length !== ids.length || new Set(returnedIds).size !== ids.length || ids.some(id => !returnedIds.includes(id))) throw new ApiError('预检分组与请求题目不匹配');
    return data;
  }

  async copyExternalQuestions({ questionIds, catalogId, pref, questionTypes } = {}) {
    if (this.resourceWriteUncertain) throw new ApiError('上次资源写入结果未知，请到网页核对后再继续');
    const ids = [...new Set((questionIds || []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
    const chapterId = Number(catalogId);
    if (!ids.length || ids.length !== (questionIds || []).length || !Number.isSafeInteger(chapterId) || chapterId <= 0) throw new ApiError('外部题目或目标章节无效');
    if (!pref || !['switch_info', 'no_switch_info', 'already_switch_info'].every(key => Array.isArray(pref[key]))) throw new ApiError('缺少有效的外部题目复制预检结果');
    const qInfo = [...pref.switch_info, ...pref.no_switch_info, ...pref.already_switch_info].map(item => {
      const originId = Number(item?.origin_id);
      if (!ids.includes(originId)) throw new ApiError('预检题目与当前选择不匹配');
      const qTypeId = Number(item.q_type_id);
      const type = (questionTypes || []).find(option => Number(option.id) === qTypeId);
      const knowledgeIds = (item.k_ids || []).map(knowledge => Number(typeof knowledge === 'object' ? knowledge.k_id : knowledge));
      if (!Number.isSafeInteger(qTypeId) || qTypeId <= 0 || !type) throw new ApiError(`题目 ${originId} 缺少有效题型`);
      if (!knowledgeIds.length || knowledgeIds.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new ApiError(`题目 ${originId} 缺少有效知识点`);
      return { ...item, k_ids: knowledgeIds, q_type_name_local: type.name };
    });
    if (qInfo.length !== ids.length || new Set(qInfo.map(item => Number(item.origin_id))).size !== ids.length) throw new ApiError('复制预检分组未覆盖全部选中题目');
    try {
      const result = await this.client.request('/rs/zy_21/question_copy/', { body: { q_info: qInfo, c_id: chapterId } });
      if (!Array.isArray(result)) throw new ApiError('复制响应不是映射数组；结果未知，请到网页核对');
      const mapped = new Map(result.map(item => [Number(item?.origin_id), item]));
      if (result.length !== ids.length || ids.some(id => !Number.isSafeInteger(Number(mapped.get(id)?.local_id)) || Number(mapped.get(id).local_id) <= 0 || !mapped.get(id).q_type_name)) throw new ApiError('复制响应未完整映射所有题目；结果未知，请到网页核对');
      return ids.map(originId => ({ origin_id: originId, local_id: Number(mapped.get(originId).local_id), q_type_name: String(mapped.get(originId).q_type_name) }));
    } catch (error) {
      if (error?.uncertain || /响应|映射/.test(error.message || '')) this.resourceWriteUncertain = true;
      throw error;
    }
  }

  async loadExternalMaterialDetail(itemId) {
    const id = Number(itemId);
    if (!id) throw new ApiError('外部素材缺少有效 itemId');
    const data = await this.client.request('/rs/zy_21/material_detail/', { params: { item_id: id } });
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.subsets)) throw new ApiError('外部素材详情响应缺少 subsets 数组');
    return data;
  }

  async loadExternalMaterialDownload(itemId) {
    const id = Number(itemId);
    if (!id) throw new ApiError('外部素材缺少有效 itemId');
    const data = await this.client.request('/rs/zy_21/material_download/', { params: { item_id: id } });
    if (!data || typeof data !== 'object' || typeof data.download !== 'string') throw new ApiError('外部素材下载响应缺少 download 地址');
    const url = parseSafeExternalUrl(data.download);
    if (!url) throw new ApiError('外部素材下载仅允许安全 HTTP(S) 地址');
    return url.toString();
  }

  async loadResourcePlazaDetail(row) {
    if (!row || !Number(row.resource_type) || !Number(row.resource_id)) throw new ApiError('资源缺少有效类型或 ID');
    const data = await this.client.request('/rs/get_resource_info/', { body: { resource_type: Number(row.resource_type), resource_id: Number(row.resource_id), show_group: 1 } });
    if (!Array.isArray(data)) throw new ApiError('资源详情响应格式不符合预期');
    this.resourcePlazaDetail = data;
    return data;
  }

  async loadResourceSource(resourceId, resourceType) {
    const objectId = Number(resourceId);
    const resType = Number(resourceType);
    if (!objectId || !resType) throw new ApiError('资源来源查询缺少有效类型或 ID');
    const data = await this.client.request('/tea/get_res_from/', { params: { object_id: objectId, res_type: resType, user_id: 0 } });
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.res_from)) throw new ApiError('资源来源响应缺少 res_from 数组');
    return data.res_from;
  }

  async loadResourceErrorFilters({ stageId } = {}) {
    const stage = Number(stageId ?? await this.loadStage()) || 0;
    const [types, abilities, subjects] = await Promise.all([
      this.client.request('/config/q_type/subject/list/', { publicApi: true, params: { stage_id: stage } }),
      this.client.request('/config/ability/subject/list/', { publicApi: true, params: { stage_id: stage } }),
      this.client.request('/tea/test/common/tea/subject_list/', { params: { stage_id: stage } }),
    ]);
    const typeList = types?.subject_list?.[0]?.type_list;
    const abilityList = abilities?.subject_list?.[0]?.ability_list;
    if (!Array.isArray(typeList) || !Array.isArray(abilityList) || !Array.isArray(subjects?.subject_list)) throw new ApiError('报错资源筛选配置响应格式不符合预期');
    this.resourceErrorFilters = {
      types: [{ id: 0, name: '全部' }, ...typeList.map(item => ({ id: Number(item.type_id), name: String(item.type_name || '') })).filter(item => Number.isFinite(item.id) && item.id > 0)],
      abilities: [{ id: 0, name: '全部' }, ...abilityList.map(item => ({ id: Number(item.ability_id), name: String(item.ability_name || '') })).filter(item => Number.isFinite(item.id) && item.id > 0)],
    };
    this.resourceErrorSubjects = subjects.subject_list.map(item => ({ id: Number(item.subject_id), name: String(item.subject_name || '') })).filter(item => Number.isFinite(item.id) && item.id > 0 && item.name);
    return { ...this.resourceErrorFilters, subjects: [{ id: 0, name: '全部' }, ...this.resourceErrorSubjects] };
  }

  async loadResourceErrors({ curPage = 1, perPage = 20, type = 0, errorType = 0, dealStatus = 0, qTypeId = 0, abilityId = 0, subjectId = 0, stageId } = {}) {
    const stage = stageId ?? await this.loadStage();
    const data = await this.client.request('/rs/get_qerror_resoure/', { body: {
      per_page: perPage, cur_page: curPage, type, error_type: errorType || 0, deal_status: dealStatus,
      q_type_id: qTypeId, ability_id: abilityId, subject_id: subjectId, stage_id: stage,
    } });
    if (!data || !Array.isArray(data.infolist)) throw new ApiError('报错资源响应格式不符合预期');
    this.resourceErrors = data.infolist;
    this.resourceErrorMeta = { count: Number(data.error_num) || 0, curPage: Number(data.cur_page) || curPage, numPages: Number(data.total_page) || 1, perPage, type: Number(type) || 0, errorType: Number(errorType) || 0, dealStatus: Number(dealStatus) || 0, qTypeId: Number(qTypeId) || 0, abilityId: Number(abilityId) || 0, subjectId: Number(subjectId) || 0 };
    return this.resourceErrors;
  }

  async loadResourceErrorInfo(questionId) {
    const qId = Number(questionId);
    if (!qId) throw new ApiError('报错资源缺少有效题目 ID');
    const data = await this.client.request('/rs/get_err_info/', { params: { q_id: qId } });
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ApiError('报错资源详情响应格式不符合预期');
    return { error_status: data.error_status, zy_from: data.zy_from, create_user: data.create_user };
  }

  async loadResourceQuestionPreview(questionId) {
    const id = Number(questionId);
    if (!id) throw new ApiError('题目预览缺少有效题目 ID');
    const data = await this.client.request('/question/preview/', { publicApi: true, params: { q_id: id, stage_id: 1, subject_id: 1 } });
    if (!data || typeof data !== 'object' || !data.q || typeof data.q !== 'object') throw new ApiError('题目预览响应缺少 q 对象');
    return data.q;
  }

  async resolveQuestionEditorContext({ stageId, subjectId } = {}) {
    const stage = Number(stageId) || await this.loadStage();
    let subject = Number(subjectId) || 0;
    if (!subject) {
      const catalog = this.currentCatalog || await this.loadCurrentCatalog();
      subject = Number(catalog?.subject_id) || 0;
    }
    return questionContext({ stageId: stage, subjectId: subject });
  }

  async loadQuestionForEdit(questionId, { stageId, subjectId } = {}) {
    const id = Number(questionId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('题目编辑缺少有效 q_id');
    const context = await this.resolveQuestionEditorContext({ stageId, subjectId });
    const data = await this.client.request('/question/preview/', {
      publicApi: true, params: { q_id: id, stage_id: context.stage_id, subject_id: context.subject_id },
    });
    let question;
    try { question = normalizeQuestionPreview(data, id); }
    catch (error) { throw new ApiError(error.message); }
    const original = cloneQuestion(question);
    this.questionEditorSources.set(question, { id, context, original, fingerprint: questionFingerprint(original) });
    return question;
  }

  async loadQuestionKnowledge({ curPage = 1, perPage = 10, content = '' } = {}) {
    const page = Number(curPage), size = Number(perPage), keyword = String(content ?? '').trim();
    if (!Number.isSafeInteger(page) || page <= 0) throw new ApiError('知识点页码无效');
    if (!Number.isSafeInteger(size) || size <= 0 || size > 50) throw new ApiError('知识点每页数量无效');
    if (keyword.length > 100) throw new ApiError('知识点关键词不得超过 100 字');
    const book = this.currentCatalog || await this.loadCurrentCatalog();
    const stageId = Number(await this.loadStage());
    if (![1, 2, 3].includes(stageId)) throw new ApiError('知识点列表缺少有效学段');
    const subjectId = Number(book?.subject_id);
    if (!Number.isSafeInteger(subjectId) || subjectId <= 0) throw new ApiError('知识点列表缺少有效学科');
    const pressId = Number(book?.press_id), gradeId = Number(book?.grade_id), volumeId = Number(book?.volume_id), bookId = Number(book?.book_id || book?.id);
    const params = { all: 1, cur_page: page, per_page: size, press_id: pressId, grade_id: stageId === 3 ? '12' : gradeId, volume_id: stageId === 3 ? '' : volumeId, c_id: Number(book?.catalog_id) || 0, content: keyword };
    if (stageId === 3) params.book_id = bookId;
    if (!pressId || (stageId === 3 ? !bookId : !gradeId || !volumeId)) throw new ApiError('知识点列表缺少教材上下文');
    const data = await this.client.request('/knowledge/dlg/index/', {
      apiHost: 'material', type: 2,
      context: { stage_id: stageId, subject_id: subjectId },
      body: params,
    });
    if (!Array.isArray(data?.object_list)) throw new ApiError('知识点列表响应缺少 object_list');
    const items = data.object_list.map((item, index) => {
      const id = Number(item?.k_id ?? item?.id);
      const name = String(item?.name ?? item?.k_name ?? '').trim();
      if (!Number.isSafeInteger(id) || id <= 0 || !name) throw new ApiError(`知识点第 ${index + 1} 项缺少有效 ID 或名称`);
      return { ...item, k_id: id, name };
    });
    const count = Number(data.count);
    if (!Number.isSafeInteger(count) || count < 0) throw new ApiError('知识点列表响应缺少有效 count');
    const selectedIds = new Set(selectedKnowledgeIds(this.questionEditorDraft));
    items.forEach(item => { item.selected = selectedIds.has(item.k_id); });
    return { items, count, curPage: page, perPage: size, keyword };
  }

  setQuestionEditorDraft(question) {
    this.questionEditorDraft = question ? cloneQuestion(question) : null;
  }

  async checkQuestionKnowledge(question, sourceQuestion = question) {
    const source = this.questionEditorSources.get(sourceQuestion) || this.questionEditorSources.get(question);
    const id = Number(source?.id || question?.q_id);
    if (!id) throw new ApiError('知识点校验缺少编辑器读入的题目');
    if (this.questionKnowledgeLocks.has(id)) throw new ApiError('该题知识点校验已在进行，请勿重复提交');
    let payload;
    try { payload = buildKnowledgeCheckPayload(question); }
    catch (error) { throw new ApiError(error.message); }
    const context = source?.context || await this.resolveQuestionEditorContext();
    this.questionKnowledgeLocks.add(id);
    try {
      const data = await this.client.request('/question/k/check/', { apiHost: 'material', context, body: payload });
      try { return applyKnowledgeCheckResult(question, data); }
      catch (error) { throw new ApiError(error.message); }
    } finally { this.questionKnowledgeLocks.delete(id); }
  }

  async saveEditedQuestion(question, editedQuestion, { isCurrent = () => true } = {}) {
    const source = this.questionEditorSources.get(question);
    if (!source) throw new ApiError('题目不是本次编辑器读入的数据，请重新读取');
    const id = source.id;
    if (this.questionEditLocks.has(id)) throw new ApiError('该题保存已在进行，请勿重复提交');
    let payload;
    try { payload = buildQuestionSavePayload(editedQuestion); }
    catch (error) { throw new ApiError(error.message); }
    if (Number(payload.q_id) !== id) throw new ApiError('编辑题目 ID 与读取题目不一致');
    const context = source.context;
    this.questionEditLocks.add(id);
    try {
      const preview = await this.client.request('/question/preview/', {
        publicApi: true, params: { q_id: id, stage_id: context.stage_id, subject_id: context.subject_id },
      });
      if (!isCurrent()) throw new ApiError('页面已切换，未保存题目');
      const current = normalizeQuestionPreview(preview, id);
      if (questionFingerprint(current) !== source.fingerprint) throw new ApiError('题目已在网页或其他会话修改，请重新读取后再编辑');
      const result = await this.client.request('/question/edit/', { apiHost: 'material', context, body: payload });
      const readback = await this.client.request('/question/preview/', {
        publicApi: true, params: { q_id: id, stage_id: context.stage_id, subject_id: context.subject_id },
      });
      const saved = normalizeQuestionPreview(readback, id);
      const expected = buildQuestionSavePayload(editedQuestion);
      if (!questionSaveMatches(expected, saved)) throw new ApiError('保存请求已响应，但回读题目与提交内容不一致，请到网页核对');
      this.questionEditorSources.set(saved, { id, context, original: cloneQuestion(saved), fingerprint: questionFingerprint(saved) });
      return saved;
    } catch (error) {
      if (error?.uncertain) this.questionEditUncertain = true;
      throw error;
    } finally { this.questionEditLocks.delete(id); }
  }

  async bulkAddQuestions(questions, { stageId, subjectId, isCurrent = () => true } = {}) {
    if (this.questionBulkAddUncertain) throw new ApiError('上次题库批量入库结果未知，请到网页核对后再继续');
    let qList;
    try { qList = buildBulkAddQuestions(questions); }
    catch (error) { throw new ApiError(error.message); }
    const stage = Number(stageId), subject = Number(subjectId);
    if (![1, 2, 3].includes(stage) || !Number.isSafeInteger(subject) || subject <= 0) throw new ApiError('题库批量入库缺少有效学段或学科');
    const key = questionFingerprint({ stage, subject, qList });
    if (this.questionBulkAddLocks.has(key)) throw new ApiError('相同题目已提交批量入库，请到网页核对');
    this.questionBulkAddLocks.add(key);
    this.questionBulkAddUncertain = true;
    try {
      const result = await this.client.request('/question/bulk_add/', {
        apiHost: 'material', context: { stage_id: stage, subject_id: subject }, body: { q_list: qList },
      });
      if (!isCurrent()) throw new ApiError('页面已切换；题库入库结果未知，请到网页核对');
      if (!isObjectValue(result) || !Array.isArray(result.q_list)) throw new ApiError('题库入库响应缺少 q_list，结果未知');
      this.questionBulkAddUncertain = false;
      return result.q_list;
    } catch (error) {
      if (error instanceof ApiError && !error.uncertain && /结果未知/.test(error.message)) throw error;
      this.questionBulkAddUncertain = true;
      throw error;
    }
  }

  async createResourceQuestionAudio(text) {
    if (this.resourceTtsCreateUncertain) throw new ApiError('上次语音生成结果未知，请先核对网页状态；不会自动重试');
    const content = String(text || '').trim();
    if (!content || content.length > 5000) throw new ApiError('朗读文本不能为空且不得超过 5000 字');
    const catalog = this.externalCatalog || this.currentCatalog;
    const stageId = Number(this.stageId);
    const subjectId = Number(catalog?.subject_id) || 0;
    if (!subjectId || ![1, 2, 3].includes(stageId)) throw new ApiError('当前教材缺少有效学段/学科上下文，无法生成语音');
    this.resourceTtsCreateUncertain = true;
    try {
      const taskId = await this.client.request('/public/tts/create/', { apiHost: 'material', context: { stage_id: stageId, subject_id: subjectId }, body: { text: content } });
      if (!(typeof taskId === 'string' && taskId.trim()) && !(Number.isSafeInteger(taskId) && taskId > 0)) throw new ApiError('语音生成响应缺少有效任务 ID，结果未知');
      const id = String(taskId);
      this.resourceTtsTasks.set(id, { text: content, status: 'pending', url: '' });
      this.resourceTtsCreateUncertain = false;
      return id;
    } catch (error) {
      this.resourceTtsCreateUncertain = Boolean(error?.uncertain || /结果未知/.test(error?.message || ''));
      throw error;
    }
  }

  async loadResourceQuestionAudio(taskId) {
    const id = String(taskId || '').trim();
    const task = this.resourceTtsTasks.get(id);
    if (!task) throw new ApiError('语音任务不是本次会话创建的任务');
    const catalog = this.externalCatalog || this.currentCatalog;
    const stageId = Number(this.stageId);
    const subjectId = Number(catalog?.subject_id) || 0;
    if (!subjectId || ![1, 2, 3].includes(stageId)) throw new ApiError('当前教材缺少有效学段/学科上下文');
    const data = await this.client.request('/public/tts/result/', { apiHost: 'material', context: { stage_id: stageId, subject_id: subjectId }, body: { task_id: id } });
    const url = typeof data === 'string' ? data.trim() : '';
    if (!url) return '';
    const parsed = parseSafeExternalUrl(url, ['https:']);
    if (!parsed) throw new ApiError('语音结果 URL 不安全，拒绝打开');
    task.url = parsed.toString();
    task.status = 'complete';
    return task.url;
  }

  async loadResourceErrorTypes() {
    const data = await this.client.request('/rs/get_qerror_type/');
    if (!Array.isArray(data?.type_list)) throw new ApiError('报错类型响应格式不符合预期');
    this.resourceErrorTypes = data.type_list.map(item => ({ id: Number(item.id), name: String(item.name || item.label || '') })).filter(item => Number.isFinite(item.id) && item.id > 0 && item.name);
    return this.resourceErrorTypes;
  }

  async submitResourceError({ questionId, errorType, content = '' } = {}) {
    if (this.resourceErrorWriteUncertain) throw new ApiError('上次报错反馈结果未知，请到网页核对后再继续');
    const qId = Number(questionId), typeId = Number(errorType);
    if (!qId || !typeId) throw new ApiError('请选择有效题目和报错类型');
    try {
      return await this.client.request('/rs/submit_ques_error/', { body: { question_id: qId, error_type: typeId, content: String(content) } });
    } catch (error) {
      if (error.uncertain) this.resourceErrorWriteUncertain = true;
      throw error;
    }
  }

  async toggleResourceCollection(row) {
    if (this.resourceWriteUncertain) throw new ApiError('上次资源写入结果未知，请到网页核对后再继续');
    if (!row || !Number(row.resource_id) || !Number(row.resource_type)) throw new ApiError('资源缺少有效类型或 ID');
    try {
      return await this.client.request('/tea/test/common/collect/toggle/', { body: { resource_id: Number(row.resource_id), resource_type: Number(row.resource_type) } });
    } catch (error) {
      if (error.uncertain) this.resourceWriteUncertain = true;
      throw error;
    }
  }

  async removeResource(row) {
    if (this.resourceWriteUncertain) throw new ApiError('上次资源写入结果未知，请到网页核对后再继续');
    if (!row || !Number(row.resource_id) || !Number(row.resource_type) || ![1, 2].includes(Number(row.opt_type))) throw new ApiError('资源缺少网页提供的有效移除类型');
    const resourceType = Number(row.resource_type);
    if (Number(row.opt_type) === 2 && [1, 2].includes(resourceType)) {
      const check = await this.client.request('/rs/bind/check/', { params: { rs_id: Number(row.resource_id), rs_type: resourceType } });
      if (Number(check?.is_bind) === 1) throw new ApiError('该习题已被老师引用，请联系管理员进行删除操作，如仅自己引用则删除引用后即可删除该习题。');
    }
    try {
      return await this.client.request('/rs/remove/', { body: { opt_type: Number(row.opt_type), resource_id: Number(row.resource_id), resource_type: resourceType } });
    } catch (error) {
      if (error.uncertain) this.resourceWriteUncertain = true;
      throw error;
    }
  }

  // 作业列表与讲义同为“当前教材 + 章节 + 状态”链路；catalog_id=0 需带 book_id，
  // 否则服务端返回空 count（线上实测）。publish_status 3 全部 / 2 已截止 / "0,1" 未截止。
  async loadTasks({ catalogId, bookId, curPage = 1, perPage = 12, publishStatus = 3 } = {}) {
    let catalog = null;
    if (catalogId === undefined || bookId === undefined) catalog = this.currentCatalog || await this.loadCurrentCatalog();
    const resolvedCatalogId = catalogId ?? (Number(catalog?.catalog_id) || 0);
    const resolvedBookId = bookId ?? (Number(catalog?.book_id || catalog?.id) || 0);
    const data = await this.client.request('/tea/test/teaching/task/info/list/', { params: { catalog_id: resolvedCatalogId, book_id: resolvedBookId, per_page: perPage, cur_page: curPage, publish_status: publishStatus } });
    this.tasks = checkedArray(data, 'object_list', '作业列表');
    this.taskMeta = { catalogId: resolvedCatalogId, bookId: resolvedBookId, publishStatus, count: Number(data.count) || 0, curPage, perPage, numPages: Number(data.num_pages) || 1 };
    return this.tasks;
  }

  // 考试列表：旧的 /teaching/exam/info/list/ 线上返回“服务器开小差了”，
  // 网页版实际走 POST /tea/test/v2/exam/index/，body 带筛选条件、分页在 query。
  async loadExams({ curPage = 1, perPage = 12, from = 0, sendStatus = 2, classIds = [], keyword = '', timeList = [] } = {}) {
    const stageId = await this.loadStage();
    const data = await this.client.request('/tea/test/v2/exam/index/', {
      params: { cur_page: curPage, per_page: perPage },
      body: { from, time_list: timeList, cls_ids: classIds, subject_id: 0, kwarg: keyword, stage_id: stageId, send_status: sendStatus },
    });
    this.exams = checkedArray(data, 'exam_list', '考试列表');
    const numPages = Number(data.num_pages) || 0, pageSize = Number(data.per_page) || perPage;
    this.examMeta = { count: numPages * pageSize, numPages, curPage: Number(data.cur_page) || curPage, perPage: pageSize, from, sendStatus };
    return this.exams;
  }

  // 发布状态由服务端时间与起止时间比较得出（网页 publish-remind 用 PUBLIC_GET_TIME）。
  async loadServerTime() {
    const data = await this.client.request('/public/get_time/', { publicApi: true });
    const value = Number(data?.time_now_int) || 0;
    if (!value) throw new ApiError('服务器时间响应格式不符合预期');
    this.serverTime = value;
    return value;
  }

  // 与网页 c466 模块一致：早于开始 0，进行中 1，到了结束 2。
  static publishStatus(nowMs, begin, end) {
    const parse = value => {
      if (value instanceof Date) return value.getTime();
      if (typeof value === 'number' && Number.isFinite(value)) return Math.abs(value) < 1e12 ? value * 1000 : value;
      const text = String(value ?? '').trim();
      if (!text) return NaN;
      const normalized = text.replace(/-/g, '/').replace(/[Tt]/, ' ');
      if (/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(normalized)) return new Date(`${normalized} 00:00:00`).getTime();
      if (/^\d{4}\/\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}$/.test(normalized)) return new Date(`${normalized}:00`).getTime();
      return new Date(normalized).getTime();
    };
    const beginMs = parse(begin), endMs = parse(end);
    if (!Number.isFinite(beginMs) || !Number.isFinite(endMs)) return 0;
    if (nowMs < beginMs) return 0;
    if (nowMs < endMs) return 1;
    return 2;
  }

  // ===== 作业 / 考试详情、发布、催交、删除、移动 =====

  async loadTaskDetail({ taskId, classId, isFilter = 0 } = {}) {
    if (!taskId) throw new ApiError('请选择作业');
    const data = await this.client.request('/tea/test/common/task/info/', { params: { tea_task_id: taskId, class_id: classId || 0, is_filter: isFilter } });
    if (!data || typeof data !== 'object') throw new ApiError('作业详情响应格式不符合预期');
    return data;
  }

  async loadPaperScanStudents({ objectId, classId } = {}) {
    const objId = Number(objectId) || 0, clsId = Number(classId) || 0;
    if (!objId || !clsId) throw new ApiError('扫描名单缺少有效作业或班级 ID');
    const data = await this.client.request('/tea/test/no_pad/get_task_stu/', { params: { obj_id: objId, class_id: clsId } });
    if (!Array.isArray(data?.stu_list)) throw new ApiError('扫描名单响应缺少 stu_list');
    this.paperScanStudents = data.stu_list;
    return this.paperScanStudents;
  }

  async loadPaperScanStudentDetail({ objectId, studentId, classId } = {}) {
    const objId = Number(objectId) || 0, stuId = Number(studentId) || 0, clsId = Number(classId) || 0;
    if (!objId || !stuId || !clsId) throw new ApiError('扫描详情缺少有效作业、学生或班级 ID');
    const data = await this.client.request('/tea/test/no_pad/get_stu_scan_detail/', { params: { obj_id: objId, stu_id: stuId, class_id: clsId } });
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ApiError('学生扫描详情响应格式不符合预期');
    this.paperScanStudentDetail = data;
    return data;
  }

  async savePaperScanStudentAnswers({ objectId, studentId, classId, answers } = {}) {
    const objId = Number(objectId) || 0, stuId = Number(studentId) || 0, clsId = Number(classId) || 0;
    if (!objId || !stuId || !clsId || !Array.isArray(answers) || !answers.length) throw new ApiError('扫描作答保存缺少有效作业、学生、班级或答案列表');
    const key = `${objId}:${clsId}:${stuId}`;
    if (this.paperScanAnswerWriteUncertain.has(key)) throw new ApiError('该学生上次扫描作答保存结果未知，请到网页核对后再继续');
    if (answers.some(answer => !answer || typeof answer !== 'object' || Array.isArray(answer) || !answer.q_id)) throw new ApiError('扫描作答列表包含无效题目对象，未提交');
    if (this.paperScanAnswerWritePending.has(key)) throw new ApiError('该学生扫描作答保存正在提交，请勿重复确认');
    if (this.paperScanAnswerWrites.has(key)) throw new ApiError('该学生扫描作答已请求保存，请先到网页核对');
    const qList = answers.map(({ points, ...answer }) => answer);
    this.paperScanAnswerWritePending.add(key);
    try {
      await this.client.request('/tea/test/no_pad/resave_stu_answer/', { body: { stu_id: stuId, obj_id: objId, class_id: clsId, q_list: qList }, writeIntent: true });
      this.paperScanAnswerWrites.add(key);
      return true;
    } catch (error) {
      if (error?.uncertain) this.paperScanAnswerWriteUncertain.add(key);
      throw error;
    } finally {
      this.paperScanAnswerWritePending.delete(key);
    }
  }

  async reparsePaperScanStudent({ objectId, studentId, classId } = {}) {
    if (this.paperScanReparseUncertain) throw new ApiError('上次重新解析结果未知，请到网页核对后再继续');
    const objId = Number(objectId) || 0, stuId = Number(studentId) || 0, clsId = Number(classId) || 0;
    if (!objId || !stuId || !clsId) throw new ApiError('重新解析缺少有效作业、学生或班级 ID');
    const key = `${objId}:${clsId}:${stuId}`;
    if (this.paperScanAnswerWriteUncertain.has(key)) throw new ApiError('该学生扫描作答保存结果未知，请先到网页核对后再继续');
    if (this.paperScanAnswerWrites.has(key)) throw new ApiError('该学生扫描作答已请求保存，请先到网页核对后再继续');
    if (this.paperScanReparsedStudents.has(key)) throw new ApiError('该学生已发起重新解析，请先到网页核对结果');
    try {
      const data = await this.client.request('/tea/test/no_pad/reparse_answer/', { params: { obj_id: objId, class_id: clsId, stu_id: stuId }, writeIntent: true });
      this.paperScanReparsedStudents.add(key);
      return data;
    } catch (error) {
      if (error?.uncertain) this.paperScanReparseUncertain = true;
      throw error;
    }
  }

  async deletePaperScanStudent({ objectId, studentId, classId } = {}) {
    if (this.paperScanDeleteUncertain) throw new ApiError('上次删除扫描作答结果未知，请到网页核对后再继续');
    const objId = Number(objectId) || 0, stuId = Number(studentId) || 0, clsId = Number(classId) || 0;
    if (!objId || !stuId || !clsId) throw new ApiError('删除扫描作答缺少有效作业、学生或班级 ID');
    const key = `${objId}:${clsId}:${stuId}`;
    if (this.paperScanAnswerWriteUncertain.has(key)) throw new ApiError('该学生扫描作答保存结果未知，请先到网页核对后再继续');
    if (this.paperScanAnswerWrites.has(key)) throw new ApiError('该学生扫描作答已请求保存，请先到网页核对后再继续');
    if (this.paperScanDeletedStudents.has(key)) throw new ApiError('该学生扫描作答已请求删除，请先到网页核对');
    try {
      await this.client.request('/tea/test/no_pad/del_stu_answer/', { body: { obj_id: objId, class_id: clsId, stu_id: stuId } });
      this.paperScanDeletedStudents.add(key);
      return true;
    } catch (error) {
      if (error?.uncertain) this.paperScanDeleteUncertain = true;
      throw error;
    }
  }

  async loadPaperScanBatch({ objectId, classId, identifier = '' } = {}) {
    const objId = Number(objectId) || 0, clsId = Number(classId) || 0;
    if (!objId || !clsId) throw new ApiError('扫描进度缺少有效作业或班级 ID');
    const data = await this.client.request('/tea/test/no_pad/get_scan_stu/', { params: { obj_id: objId, class_id: clsId, identifier: String(identifier) } });
    if (!data || typeof data !== 'object' || Array.isArray(data) || !('parsed_num' in data) || !('page_num' in data)) throw new ApiError('扫描进度响应缺少 parsed_num/page_num');
    this.paperScanBatch = data;
    return data;
  }

  async assignPaperScanStudents({ objectId, classId, identifier = '', students, autoCorrect = false } = {}) {
    const objId = Number(objectId) || 0, clsId = Number(classId) || 0;
    if (!objId || !clsId || !Array.isArray(students) || !students.length) throw new ApiError('扫描学生指派缺少作业、班级或识别学生列表');
    const batchKey = `${objId}:${clsId}:${String(identifier)}`;
    if (this.paperScanAssignmentUncertain.has(batchKey)) throw new ApiError('该扫描批次上次指派结果未知，请到网页核对后再继续');
    if (this.paperScanAssignmentPending.has(batchKey)) throw new ApiError('该扫描批次指派正在提交，请勿重复确认');
    if (this.paperScanAssignedBatches.has(batchKey)) throw new ApiError('该扫描批次已提交指派，请先到网页核对后再继续');
    const pageInfo = students.filter(student => !student.graded).map(student => ({
      id: Number(student.id),
      name: String(student.name || ''),
      pages: Number(student.pages),
      graded: false,
      other_info: student.other_info && typeof student.other_info === 'object' ? student.other_info : {},
      images: Array.isArray(student.images) ? student.images : [],
    }));
    if (!pageInfo.length) throw new ApiError('没有待提交的未批改识别学生');
    for (const student of pageInfo) {
      if (!student || !Number(student.id) || !Number.isFinite(Number(student.pages)) || Number(student.pages) < 0) throw new ApiError('待指派学生数据无效，未提交');
    }
    const body = { obj_id: objId, class_id: clsId, page_info: pageInfo, correct_display_6: autoCorrect ? 1 : 0, identifier: String(identifier) };
    this.paperScanAssignmentPending.add(batchKey);
    try {
      await this.client.request('/tea/test/no_pad/deal_not_stu_data/', { body, writeIntent: true });
      this.paperScanAssignedBatches.add(batchKey);
      return true;
    } catch (error) {
      if (error?.uncertain) this.paperScanAssignmentUncertain.add(batchKey);
      throw error;
    } finally {
      this.paperScanAssignmentPending.delete(batchKey);
    }
  }

  async loadPaperParseResults({ objectId, classId } = {}) {
    const objId = Number(objectId) || 0, clsId = Number(classId) || 0;
    if (!objId || !clsId) throw new ApiError('解析状态查询缺少有效作业或班级 ID');
    const data = await this.client.request('/tea/test/no_pad/refresh_parse_result/', { params: { obj_id: objId, class_id: clsId } });
    if (!Array.isArray(data)) throw new ApiError('解析状态响应格式不符合预期');
    this.paperParseResults = data;
    return data;
  }

  async loadPaperCorrectionProgress({ objectId, classId } = {}) {
    const objId = Number(objectId) || 0, clsId = Number(classId) || 0;
    if (!objId || !clsId) throw new ApiError('扫描批改进度查询缺少有效作业或班级 ID');
    const data = await this.client.request('/tea/test/no_pad/refresh_correct_result/', {
      params: { obj_id: objId, class_id: clsId },
    });
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ApiError('扫描批改进度响应格式不符合预期');
    if (data.stu_data !== undefined && !Array.isArray(data.stu_data)) throw new ApiError('扫描批改进度 stu_data 格式不符合预期');
    if (data.complete_num !== undefined && !Number.isFinite(Number(data.complete_num))) throw new ApiError('扫描批改总完成数格式不符合预期');
    if (data.all_num !== undefined && !Number.isFinite(Number(data.all_num))) throw new ApiError('扫描批改总题数格式不符合预期');
    this.paperCorrectionProgress = data;
    return data;
  }

  async generateTaskPaperPdf({ taskId } = {}) {
    if (this.paperPdfWriteUncertain) throw new ApiError('上次试卷生成结果未知，请到网页核对后再继续');
    const id = Number(taskId) || 0;
    if (!id) throw new ApiError('缺少有效作业 ID');
    if (this.paperPdfGeneratedTasks.has(id)) throw new ApiError('该作业已请求生成 PDF；请勿重复生成，核对网页或使用已返回的下载地址');
    const body = { html_url: `https://tea.5gzhike.com/b/paper-print?tea_task_id=${id}&save=1`, obj_id: id };
    try {
      const data = await this.client.request('/tea/test/no_pad/print_pdf/', { body });
      this.paperPdfGeneratedTasks.add(id);
      if (typeof data?.download_url !== 'string' || !data.download_url) {
        this.paperPdfWriteUncertain = true;
        throw new ApiError('试卷生成响应缺少 download_url；生成结果未知，请到网页核对');
      }
      let url;
      try { url = new URL(data.download_url); } catch { throw new ApiError('试卷下载地址无效'); }
      if (url.protocol !== 'https:' || !['tea.5gzhike.com', 'file.5gzhike.com'].includes(url.hostname.toLowerCase())) {
        this.paperPdfWriteUncertain = true;
        throw new ApiError('试卷生成已响应但下载地址域名不受信任；请到网页核对，程序不会重放');
      }
      return url;
    } catch (error) {
      if (error?.uncertain) this.paperPdfWriteUncertain = true;
      else if (!(error instanceof ApiError) || /下载地址无效/.test(error.message)) this.paperPdfWriteUncertain = true;
      throw error;
    }
  }

  async downloadTaskPaperPdf(url, filePath) {
    const { writeFile } = require('node:fs/promises');
    if (typeof filePath !== 'string' || !filePath.trim()) throw new ApiError('请输入本地 PDF 保存路径');
    const target = new URL(url);
    if (target.protocol !== 'https:' || !['tea.5gzhike.com', 'file.5gzhike.com'].includes(target.hostname.toLowerCase())) throw new ApiError('试卷下载地址域名不受信任');
    const response = await this.client.fetch(target, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new ApiError('试卷 PDF 下载失败');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 8 || bytes.subarray(0, 5).toString('ascii') !== '%PDF-') throw new ApiError('下载响应不是有效 PDF，未写入文件');
    await writeFile(filePath, bytes, { flag: 'wx', mode: 0o600 });
    return { filePath, size: bytes.length };
  }

  // 网页版新编辑页用 common/exam/info/new；旧初始化接口字段不同，读取失败时按旧接口兜底。
  async loadExamDetail(teaExamId) {
    if (!teaExamId) throw new ApiError('请选择考试');
    try {
      const data = await this.client.request('/tea/test/common/exam/info/new/', { params: { tea_exam_id: teaExamId } });
      if (data && typeof data === 'object') return data;
    } catch (error) {
      if (!/开小差|格式/.test(error.message)) throw error;
    }
    const fallback = await this.client.request('/tea/test/common/exam/info/', { params: { exam_id: teaExamId } });
    if (!fallback || typeof fallback !== 'object') throw new ApiError('考试详情响应格式不符合预期');
    return fallback;
  }

  async loadExamScoreOptions(stageId) {
    const id = Number(stageId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('考试成绩查询缺少有效学段');
    const data = await this.client.request('/exam/common/info/', { params: { stage_id: id } });
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ApiError('考试成绩筛选项响应格式不符合预期');
    if (!Array.isArray(data.grade_list) || !Array.isArray(data.subject_list)) throw new ApiError('考试成绩筛选项缺少年级或学科列表');
    this.examScoreOptions = data;
    return data;
  }

  async loadCurrentExamList({ page = 1 } = {}) {
    const stageId = currentExamId(await this.loadStage(), '学段');
    const current = currentExamId(page, '页码');
    const data = await this.client.request('/exam/exam_paper/list/', { params: { stage_id: stageId, cur_page: current, per_page: 10 } });
    const rows = uniqueCurrentExamRows(checkedArray(data, 'exam_paper_list', '考试列表'), row => ({
      id: currentExamId(row?.id, '考试'), gradeId: examScoreNumber(row.grade_id), stageId, name: String(row.name || ''), grade: String(row.grade_name || ''),
      subjectIds: Object.freeze(Array.isArray(row.subject_ids) ? row.subject_ids.map(Number).filter(id => Number.isSafeInteger(id) && id > 0) : []),
      type: String(row.exam_type_name || ''), start: String(row.start_date || ''), end: String(row.end_date || ''),
      subjects: Array.isArray(row.subject_names) ? row.subject_names.filter(name => typeof name === 'string') : [],
    }));
    for (const exam of rows) this.examListSources.add(Object.freeze(exam));
    return { rows, page: examScoreNumber(data.cur_page) || current, totalPage: examScoreNumber(data.total_page) || 1 };
  }

  async loadCurrentExamCreationOptions() {
    const stageId = currentExamId(await this.loadStage(), '学段');
    const data = await this.client.request('/exam/common/info/', { params: { stage_id: stageId } });
    const grades = uniqueCurrentExamRows(checkedArray(data, 'grade_list', '考试年级'), row => ({ id: currentExamId(row?.id, '年级'), name: String(row.name || '') }));
    const subjects = uniqueCurrentExamRows(checkedArray(data, 'subject_list', '考试科目'), row => ({ id: currentExamId(row?.id, '学科'), name: String(row.name || '') }));
    if (!grades.length || !subjects.length) throw new ApiError('当前学段缺少可用年级或考试科目');
    const snapshot = Object.freeze({ stageId, grades: Object.freeze(grades), subjects: Object.freeze(subjects), types: Object.freeze([
      { id: 'weekly', name: '周考' }, { id: 'monthly', name: '月考' }, { id: 'midterm', name: '期中考试' }, { id: 'finals', name: '期末考试' },
    ]) });
    this.examCreationSources.set(snapshot, { version: examMarkingVersion({ grades, subjects }), stageId });
    return snapshot;
  }

  registerCurrentExamCreation(snapshot, input) {
    if (!snapshot || !this.examCreationSources.has(snapshot)) throw new ApiError('请从当前学段选项启动考试创建');
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    const gradeId = currentExamId(input?.gradeId, '年级');
    const type = snapshot.types.find(item => item.id === input?.type);
    const subjects = [...new Set((Array.isArray(input?.subjectIds) ? input.subjectIds : []).map(Number))];
    const dates = [input?.startDate, input?.endDate];
    if (!name || name.length > 100) throw new ApiError('考试名称不能为空且不能超过 100 个字符');
    if (!snapshot.grades.some(item => item.id === gradeId) || !type || !subjects.length || subjects.some(id => !snapshot.subjects.some(item => item.id === id))) throw new ApiError('年级、考试类型或科目不在当前学段选项中');
    if (dates.some(date => !validExamDate(date)) || dates[1] < dates[0]) throw new ApiError('考试日期无效或结束日期早于开始日期');
    const context = Object.freeze({ snapshot, body: Object.freeze({ id: 0, name, exam_type: type.id, grade_id: gradeId, subject_ids: Object.freeze(subjects), start_date: dates[0], end_date: dates[1] }) });
    this.examCreationSources.set(context, { snapshot, source: this.examCreationSources.get(snapshot) });
    return context;
  }

  async createCurrentExam(context, isCurrent) {
    if (context?.snapshot && this.examCreationLocks.has(context.snapshot.stageId)) throw new ApiError('上次考试创建结果尚待核对，已锁定当前学段');
    const registered = context && this.examCreationSources.get(context);
    if (!registered || registered.snapshot !== context.snapshot || registered.source !== this.examCreationSources.get(context.snapshot) || !isCurrent()) throw new ApiError('当前考试创建选项已失效或操作结果尚待核对');
    this.examCreationSources.delete(context);
    this.examCreationLocks.add(context.snapshot.stageId);
    let uncertain = false;
    try {
      const fresh = await this.loadCurrentExamCreationOptions();
      if (!isCurrent() || fresh.stageId !== context.snapshot.stageId || this.examCreationSources.get(fresh).version !== registered.source.version) throw new ApiError('考试年级、科目或类型选项已变化，未创建');
      await this.client.request('/exam/exam_paper/save/', { body: context.body });
    } catch (error) {
      uncertain = !(error instanceof ApiError && !error.uncertain);
      if (uncertain) throw new ApiError('考试创建结果未知，本次会话已锁定该学段，请到网页核对；不会自动重试', undefined, true);
      throw error;
    } finally {
      if (!uncertain) this.examCreationLocks.delete(context.snapshot.stageId);
    }
  }

  async loadCurrentExamSubjects(exam) {
    const examId = currentExamId(exam?.id, '考试');
    const data = await this.client.request('/exam/exam_paper/detail/', { params: { exam_id: examId } });
    if (!Array.isArray(data)) throw new ApiError('考试科目响应格式不符合预期');
    const subjects = uniqueCurrentExamRows(data, row => {
      if (currentExamId(row?.exam_id, '考试') !== examId) throw new ApiError('考试科目不属于当前考试');
      const published = [row.marking_status, row.maring_config_status, row.marking_config?.status].some(status => ['publish', 'published'].includes(status)) || ['processing', 'done'].includes(row.correct_status?.status);
      return {
        id: currentExamId(row.exam_subject_id, '考试科目'), examId, name: String(row.subject_name || ''),
        startTime: String(row.start_time || ''), endTime: String(row.end_time || ''),
        paperId: examScoreNumber(row.paper_id), subjectId: examScoreNumber(row.subject_id), paperStatus: String(row.paper_status || ''), venue: String(row.venue_name || ''), venueRooms: examScoreNumber(row.venue_rooms),
        collection: String(row.answer_sheet_collect?.status || ''), marking: String(row.maring_config_status || row.marking_config?.status || ''),
        grading: String(row.correct_status?.status || ''), canViewIntake: row.paper_status === 'done' && !published,
        published, paperTeacherId: examScoreNumber(row.make_paper_tea_id), paperTeacherName: String(row.make_paper_tea_name || ''),
        venuePlanId: examScoreNumber(row.venue_plan_id),
        venueBindingLocked: published || ['assigning', 'assigned'].includes(row.answer_sheet_collect?.status) || Number(row.answer_sheet_collect?.done_num) > 0,
      };
    });
    for (const subject of subjects) this.examSubjectSources.set(Object.freeze(subject), exam);
    return subjects;
  }

  registerCurrentExamSchedule(exam, subjects, rows) {
    if (!this.examListSources.has(exam) || !Array.isArray(subjects) || !Array.isArray(rows) || !subjects.length || rows.length !== subjects.length || subjects.some(subject => this.examSubjectSources.get(subject) !== exam)) throw new ApiError('请选择当前考试的完整科目列表');
    if (this.examScheduleLocks.has(exam.id)) throw new ApiError('上次考试时间设置结果尚待核对，请到网页查看');
    const dates = [exam.start, exam.end];
    if (!validExamDate(dates[0]) || !validExamDate(dates[1]) || dates[1] < dates[0]) throw new ApiError('当前考试日期范围无效');
    const byId = new Map(subjects.map(subject => [subject.id, subject]));
    const normalized = rows.filter(row => row.date || row.start || row.end).map(row => {
      const subject = byId.get(currentExamId(row.subjectId, '考试科目'));
      if (!subject || row.examId !== exam.id) throw new ApiError('科目不属于当前考试');
      if (!validExamDate(row.date)) throw new ApiError('请输入有效的考试日期');
      if (row.date < dates[0] || row.date > dates[1]) throw new ApiError('科目考试日期超出考试日期范围');
      if (!validExamTime(row.start) || !validExamTime(row.end)) throw new ApiError('请输入有效的开始和结束时间');
      if (row.end <= row.start) throw new ApiError('结束时间须晚于开始时间');
      return Object.freeze({ subjectId: subject.id, date: row.date, start: row.start, end: row.end });
    });
    if (!normalized.length) throw new ApiError('请至少完整设置一个科目的考试时间');
    const context = Object.freeze({ exam, subjects: Object.freeze([...subjects]), rows: Object.freeze(normalized) });
    this.examScheduleSources.set(context, context);
    return context;
  }

  async saveCurrentExamSchedule(context, isCurrent) {
    if (this.examScheduleSources.get(context) !== context || !isCurrent() || this.examScheduleLocks.has(context.exam.id)) throw new ApiError('当前考试排期已失效或有未核实写入');
    const subjects = await this.loadCurrentExamSubjects(context.exam);
    const current = new Map(subjects.map(subject => [subject.id, subject]));
    if (!isCurrent() || subjects.length !== context.subjects.length || context.subjects.some(subject => {
      const row = current.get(subject.id);
      return !row || row.name !== subject.name || row.examId !== subject.examId || row.paperId !== subject.paperId || row.subjectId !== subject.subjectId;
    })) throw new ApiError('考试科目已变化，未保存排期；请重新打开');
    const body = { exam_subject_list: context.rows.map(row => ({ exam_subject_id: row.subjectId, exam_date: row.date,
      start_time: `${row.date} ${row.start}:00`, end_time: `${row.date} ${row.end}:00` })) };
    this.examScheduleSources.delete(context);
    this.examScheduleLocks.add(context.exam.id);
    try {
      await this.client.request('/exam/exam_paper/time/set/', { body });
      this.examScheduleLocks.delete(context.exam.id);
    } catch (error) {
      if (error instanceof ApiError && !error.uncertain) { this.examScheduleLocks.delete(context.exam.id); throw error; }
      throw new ApiError('考试时间设置结果未知，本次会话已锁定该考试，请到网页核对', undefined, true);
    }
  }

  async loadCurrentExamPaperTeacherOptions(exam, subject) {
    if (!subject || !this.examListSources.has(exam) || this.examSubjectSources.get(subject) !== exam || subject.published) throw new ApiError('请选择当前考试中尚未发布阅卷的科目');
    if (this.examPaperTeacherLocks.has(subject.id)) throw new ApiError('上次组卷人设置尚待核对，请到网页查看');
    return this.readCurrentExamPaperTeacherOptions(exam, subject);
  }

  async readCurrentExamPaperTeacherOptions(exam, subject) {
    const gradeId = currentExamId(exam.gradeId, '年级');
    const info = await this.client.request('/exam/common/info/', { params: { stage_id: exam.stageId } });
    const matches = checkedArray(info, 'subject_list', '考试科目选项').filter(row => row?.name === subject.name && exam.subjectIds.includes(Number(row.id)));
    if (matches.length !== 1 || (subject.subjectId !== null && subject.subjectId !== Number(matches[0].id))) throw new ApiError('无法唯一确定当前考试科目');
    const scopeId = currentExamId(matches[0].id, '学科');
    const data = await this.client.request('/exam/common/teacher/', { params: { grade_id: gradeId, subject_id: scopeId, origin: 'make_paper_tea', exam_id: exam.id } });
    if (!Array.isArray(data)) throw new ApiError('组卷人候选响应格式不符合预期');
    const rows = uniqueCurrentExamRows(data, row => {
      if (typeof row?.name !== 'string' || !row.name.trim()) throw new ApiError('候选组卷人缺少姓名');
      return Object.freeze({ id: currentExamId(row.id, '教师'), name: row.name, configured: Boolean(row.is_configured) || Number(row.id) === subject.paperTeacherId });
    });
    const options = Object.freeze(rows);
    this.examPaperTeacherSources.set(options, { exam, subject, scopeId });
    return options;
  }

  async saveCurrentExamPaperTeacher(options, teacher, isCurrent) {
    const source = this.examPaperTeacherSources.get(options);
    if (!source || !options.includes(teacher) || teacher.configured) throw new ApiError('请选择当前名单中尚未配置的教师');
    const { exam, subject, scopeId } = source;
    if (this.examPaperTeacherLocks.has(subject.id)) throw new ApiError('上次组卷人设置尚待核对，请到网页查看');
    this.examPaperTeacherSources.delete(options);
    this.examPaperTeacherLocks.add(subject.id);
    let uncertain = false;
    try {
      const freshSubject = (await this.loadCurrentExamSubjects(exam)).find(row => row.id === subject.id);
      if (!freshSubject || freshSubject.published || ['name', 'subjectId', 'paperId', 'paperStatus', 'paperTeacherId', 'paperTeacherName'].some(key => freshSubject[key] !== subject[key])) throw new ApiError('科目或组卷状态已变化，未提交；请返回刷新');
      const fresh = await this.readCurrentExamPaperTeacherOptions(exam, freshSubject);
      if (!isCurrent() || this.examPaperTeacherSources.get(fresh).scopeId !== scopeId || !fresh.some(row => row.id === teacher.id && row.name === teacher.name && !row.configured)) throw new ApiError('操作范围或候选教师已变化，未提交');
      try {
        await this.client.request('/exam/exam_paper/make_paper_teacher/', { body: { exam_subject_id: subject.id, teacher_id: teacher.id } });
      } catch (error) {
        if (error instanceof ApiError && !error.uncertain) throw error;
        uncertain = true;
        throw new ApiError('分配结果未知，本次会话已锁定该科目，请到网页核对', undefined, true);
      }
    } finally {
      if (!uncertain) this.examPaperTeacherLocks.delete(subject.id);
    }
  }

  async loadCurrentExamMarkingConfig(exam, subject) {
    if (!subject || this.examSubjectSources.get(subject) !== exam) throw new ApiError('请选择当前考试返回的科目');
    const paperId = currentExamId(subject.paperId, '试卷');
    const data = await this.client.request('/exam/exam_paper/marking_config/', { params: { paper_id: paperId } });
    if (Number(data?.paper_id) !== paperId || typeof data.maring_config_status !== 'string' || !data.maring_config_status.trim()) throw new ApiError('阅卷配置与当前试卷不符或状态缺失');
    const questions = uniqueCurrentExamRows(checkedArray(data, 'q_list', '阅卷配置'), row => {
      const teachers = checkedArray(row, 'tea_correct_info', '题目分配').map(item => Object.freeze({
        id: examScoreNumber(item?.tea_id), name: examMarkingText(item?.tea_name), need: examScoreNumber(item?.need_num), done: examScoreNumber(item?.finished_num),
      }));
      return Object.freeze({ id: currentExamId(row.q_id, '题目'), no: examMarkingText(row.q_no), name: examMarkingText(row.q_type_name),
        mode: examMarkingText(row.mode), rule: typeof row.rule === 'string' ? row.rule : '', total: examScoreNumber(row.need_all_num),
        done: teachers.reduce((sum, item) => sum + (item.done ?? 0), 0), teachers: Object.freeze(teachers) });
    });
    const config = Object.freeze({ paperId, status: data.maring_config_status, questions: Object.freeze(questions) });
    this.examMarkingConfigSources.set(config, { subject, version: examMarkingVersion(data) });
    return config;
  }

  async loadCurrentExamMarkingCheck(config) {
    if (!this.examMarkingConfigSources.has(config) || !['pending', 'processing', 'done'].includes(config.status) || config.questions.some(row => !row.no)) {
      throw new ApiError('当前阅卷配置不可执行发布检查');
    }
    const data = await this.client.request('/exam/exam_paper/marking_config/check/', { params: { paper_id: config.paperId } });
    if (Number(data?.paper_id) !== config.paperId || ![data.sheet_status, data.tea_status].every(status => status === 0 || status === 1)) throw new ApiError('发布检查与当前试卷不符或状态缺失');
    const format = (status, label, field) => {
      const details = checkedArray(data, field, '发布检查');
      if (details.some(item => typeof item !== 'string')) throw new ApiError('发布检查明细不完整');
      return [`${label}：${status === 0 ? '通过' : '未通过'}`, ...details.map(examMarkingText).filter(Boolean)];
    };
    const rows = [...format(data.sheet_status, '答题卡录入', 'check_info'), ...format(data.tea_status, '教师分配', 'tea_check_info')];
    const check = Object.freeze({ ok: data.sheet_status === 0 && data.tea_status === 0, rows: Object.freeze(rows) });
    this.examMarkingPublicationChecks.set(check, { config, version: examMarkingVersion(data) });
    return check;
  }

  async loadCurrentExamMarkingAssignment(exam, subject, config, question) {
    if (!subject || !config || this.examSubjectSources.get(subject) !== exam || this.examMarkingConfigSources.get(config)?.subject !== subject || !config.questions.includes(question)) throw new ApiError('请选择当前科目返回的题目');
    if (!['pending', 'processing', 'done', 'published'].includes(config.status)) throw new ApiError('当前阅卷状态不可调整分配');
    if (this.currentExamAssignmentLocked(config) || this.currentExamPublicationState(subject) === 'unknown') throw new ApiError('该试卷有未核实的写入，请到网页核对');
    const teachers = await this.loadCurrentExamMarkingTeachers(exam, subject);
    const draft = Object.freeze({ teachers, transfer: config.status === 'published' });
    this.examMarkingAssignmentSources.set(draft, { exam, subject, config, question });
    return draft;
  }

  async loadCurrentExamMarkingTeachers(exam, subject) {
    const params = { grade_id: currentExamId(exam.gradeId, '年级'), subject_id: currentExamId(subject.subjectId, '学科') };
    const data = await this.client.request('/exam/common/teacher/', { params });
    if (!Array.isArray(data)) throw new ApiError('候选教师响应格式不符合预期');
    return Object.freeze(uniqueCurrentExamRows(data, row => {
      if (typeof row?.name !== 'string' || !row.name.trim()) throw new ApiError('候选教师缺少姓名');
      return Object.freeze({ id: currentExamId(row.id, '教师'), name: row.name });
    }));
  }

  currentExamAssignmentLocked(config) {
    return this.examMarkingAssignmentLocks.has(config?.paperId);
  }

  currentExamAssignmentPayload(draft, mode, rule, source, entries) {
    const scope = this.examMarkingAssignmentSources.get(draft);
    if (!scope || !Array.isArray(entries) || !entries.length || entries.some(item => !draft.teachers.includes(item?.teacher) || !Number.isSafeInteger(item.count) || item.count <= 0) || new Set(entries.map(item => item.teacher)).size !== entries.length) throw new ApiError('请从候选教师名单选择且每人仅出现一次，份数须为正整数');
    const { config, question } = scope;
    const total = entries.reduce((sum, item) => sum + item.count, 0);
    if (!Number.isSafeInteger(total)) throw new ApiError('份数合计无效');
    const body = { paper_id: config.paperId, q_id: question.id };
    if (draft.transfer) {
      if (!question.teachers.includes(source) || !Number.isSafeInteger(source.id) || source.id <= 0 || entries.some(item => item.teacher.id === source.id)) throw new ApiError('转出教师无效，不能转给本人');
      if (source.need === null || total > source.need - (source.done ?? 0)) throw new ApiError('转交份数不能超过剩余批改量');
      return { ...body, tea_id: source.id, tea_info: entries.map(item => ({ tea_id: item.teacher.id, num: item.count })) };
    }
    if (!['tea', 'ai'].includes(mode) || (mode === 'ai' && entries.length !== 1)) throw new ApiError('AI 批改必须且只能分配一位复核教师');
    if (total !== question.total || typeof rule !== 'string' || rule.length > 4096) throw new ApiError('请检查阅卷规则长度，且份数合计必须等于待批总数');
    return { ...body, mode, rule, need_all_num: total, tea_correct_info: entries.map(item => ({ tea_id: item.teacher.id, tea_name: item.teacher.name, need_num: item.count })) };
  }

  async saveCurrentExamMarkingAssignment(draft, mode, rule, source, entries, isCurrent) {
    const body = this.currentExamAssignmentPayload(draft, mode, rule, source, entries);
    const { exam, subject, config } = this.examMarkingAssignmentSources.get(draft);
    if (this.currentExamAssignmentLocked(config) || ['pending', 'unknown'].includes(this.currentExamPublicationState(subject))) throw new ApiError('该试卷有未核实的写入，请到网页核对');
    this.examMarkingAssignmentSources.delete(draft);
    this.examMarkingAssignmentLocks.add(config.paperId);
    let uncertain = false;
    try {
      const freshSubject = (await this.loadCurrentExamSubjects(exam)).find(item => item.id === subject.id);
      if (freshSubject?.paperId !== config.paperId || freshSubject.subjectId !== subject.subjectId) throw new ApiError('科目或试卷已变化，未提交');
      const fresh = await this.loadCurrentExamMarkingConfig(exam, freshSubject);
      if (this.examMarkingConfigSources.get(fresh).version !== this.examMarkingConfigSources.get(config).version) throw new ApiError('阅卷配置已变化，未提交；请返回刷新');
      const teachers = await this.loadCurrentExamMarkingTeachers(exam, freshSubject);
      if (!isCurrent() || entries.some(({ teacher }) => !teachers.some(row => row.id === teacher.id && row.name === teacher.name))) throw new ApiError('操作范围或候选教师已变化，未提交');
      try {
        await this.client.request(`/exam/exam_paper/marking_config/${draft.transfer ? 'switch' : 'edit'}/`, { body });
      } catch (error) {
        if (error instanceof ApiError && !error.uncertain) throw error;
        uncertain = true;
        throw new ApiError('保存结果未知，本次会话已锁定该试卷的分配和发布，请到网页核对', undefined, true);
      }
    } finally {
      if (!uncertain) this.examMarkingAssignmentLocks.delete(config.paperId);
    }
  }

  currentExamPublicationState(subject) {
    return this.examMarkingPublicationLocks.get(subject?.paperId) || '';
  }

  async publishCurrentExamMarking(exam, subject, check, isCurrent) {
    const previous = this.examMarkingPublicationChecks.get(check);
    const configSource = this.examMarkingConfigSources.get(previous?.config);
    if (!check?.ok || !previous || configSource?.subject !== subject || this.examSubjectSources.get(subject) !== exam) throw new ApiError('只可发布当前通过预检的科目');
    if (this.currentExamPublicationState(subject) || this.currentExamAssignmentLocked(previous.config)) throw new ApiError('本次会话已锁定该试卷的发布，请到网页核对');
    const paperId = previous.config.paperId;
    this.examMarkingPublicationChecks.delete(check);
    this.examMarkingPublicationLocks.set(paperId, 'pending');
    try {
      const freshSubject = (await this.loadCurrentExamSubjects(exam)).find(item => item.id === subject.id);
      if (freshSubject?.paperId !== paperId) throw new ApiError('科目试卷已变化，未提交；请返回科目列表刷新');
      const config = await this.loadCurrentExamMarkingConfig(exam, freshSubject);
      const fresh = await this.loadCurrentExamMarkingCheck(config);
      const latest = this.examMarkingPublicationChecks.get(fresh);
      if (!isCurrent() || !fresh.ok || latest.version !== previous.version || this.examMarkingConfigSources.get(config).version !== configSource.version) {
        throw new ApiError('发布预检或配置已变化，未提交；请按 r 重查');
      }
      try {
        await this.client.request('/exam/exam_paper/marking_config/publish/', { body: { paper_id: paperId } });
      } catch (error) {
        if (error instanceof ApiError && !error.uncertain) throw error;
        this.examMarkingPublicationLocks.set(paperId, 'unknown');
        throw new ApiError('发布结果未知，本次会话已锁定该试卷；请到网页核对，不会自动重试', undefined, true);
      }
      this.examMarkingPublicationLocks.set(paperId, 'published');
    } finally {
      if (this.currentExamPublicationState(subject) === 'pending') this.examMarkingPublicationLocks.delete(paperId);
    }
  }

  async loadCurrentExamMarkingVenues(config, question) {
    if (!this.examMarkingConfigSources.has(config) || config.status !== 'published' || !config.questions.includes(question)) throw new ApiError('请选择已发布阅卷配置中的题目');
    const data = await this.client.request('/exam/exam_paper/marking_config/venue/', { params: { paper_id: config.paperId } });
    if (Number(data?.paper_id) !== config.paperId) throw new ApiError('阅卷考场与当前试卷不符');
    const rooms = uniqueCurrentExamRows(checkedArray(data, 'venue_list', '阅卷考场'), row => {
      const id = row?.venue_id;
      if (!['number', 'string'].includes(typeof id) || !String(id).trim()) throw new ApiError('阅卷考场 ID 无效');
      const seats = uniqueCurrentExamRows(checkedArray(row, 'seat_list', '阅卷座位').filter(seat => Number.isSafeInteger(Number(seat?.stu_id)) && Number(seat.stu_id) > 0), seat => Object.freeze({
        id: Number(seat.stu_id), name: examMarkingText(seat.stu_name), group: examMarkingText(seat.cls_name), seat: examMarkingText(seat.seat_no),
      }));
      return Object.freeze({ id: String(id), name: examMarkingText(row.venue_name), seats: Object.freeze(seats) });
    });
    for (const room of rooms) this.examMarkingVenueSources.set(room, { config, question });
    return rooms;
  }

  async loadCurrentExamMarkingVenueResults(config, question, room) {
    const source = this.examMarkingVenueSources.get(room);
    if (!source || source.config !== config || source.question !== question) throw new ApiError('请选择当前题目返回的阅卷考场');
    const data = await this.client.request('/exam/exam_paper/marking_config/detail/', { params: { paper_id: config.paperId, q_id: question.id, venue_id: room.id } });
    if (Number(data?.paper_id) !== config.paperId || Number(data.q_id) !== question.id || (data.venue_id != null && String(data.venue_id) !== room.id)) throw new ApiError('阅卷结果与当前试卷、题目或考场不符');
    const parts = checkedArray(data.q_info, 'ask_list', '阅卷小问').map(part => {
      const score = examScoreNumber(part?.score ?? part?.full_score);
      if (score === null || score < 0) throw new ApiError('阅卷小问满分字段无效，不能修改成绩');
      return score;
    });
    const seatIds = new Set(room.seats.map(seat => seat.id));
    const results = uniqueCurrentExamRows(checkedArray(data, 'stu_list', '阅卷结果'), row => {
      const id = currentExamId(row?.stu_id, '学生');
      if (!seatIds.has(id)) throw new ApiError('阅卷结果包含当前考场名单之外的学生，请返回刷新');
      const scores = checkedArray(row, 'stu_score', '小问得分');
      const responseId = Number(row.response_id);
      const student = { id, status: String(row.sub_status ?? ''), responseId: Number.isSafeInteger(responseId) && responseId > 0 ? responseId : null,
        hasResponse: Number.isSafeInteger(responseId) && responseId > 0, scores: parts.map((_, index) => examScoreNumber(scores[index])),
        maxScores: [...parts], teacher: examMarkingText(row.currect_tea_name), savedAt: examMarkingText(row.currect_time) };
      this.examMarkingResultSources.set(student, { config, question, room, version: examMarkingVersion(row) });
      return student;
    });
    const byStudent = new Map(results.map(row => [row.id, row]));
    return room.seats.map(seat => ({ ...seat, result: byStudent.get(seat.id) || null }));
  }

  validateCurrentExamRescore(student, values) {
    if (!this.examMarkingResultSources.has(student) || !student.hasResponse || !Array.isArray(values) || values.length !== student.maxScores.length) throw new ApiError('仅可修改当前试卷中已有作答且小问数完整的学生成绩');
    return values.map((value, index) => {
      const score = Number(value);
      if (!Number.isFinite(score) || score < 0 || score > student.maxScores[index]) throw new ApiError(`第 ${index + 1} 小问得分须在 0 至 ${student.maxScores[index]} 之间`);
      return score;
    });
  }

  currentExamRescoreState(student) {
    const source = student && this.examMarkingResultSources.get(student);
    if (student && Number.isSafeInteger(student.responseId) && this.examMarkingResubmitLocks.has(student.responseId)) return 'locked';
    return !source || !student.hasResponse ? 'unavailable' : 'ready';
  }

  async rescoreCurrentExamStudent(student, scores, isCurrent) {
    const source = student && this.examMarkingResultSources.get(student);
    if (!source || this.currentExamRescoreState(student) !== 'ready' || !isCurrent()) throw new ApiError('当前学生成绩不可修改或上次修改结果尚待核对');
    const validated = this.validateCurrentExamRescore(student, scores);
    this.examMarkingResultSources.delete(student);
    this.examMarkingResubmitLocks.add(student.responseId);
    try {
      const fresh = await this.client.request('/exam/exam_paper/marking_config/detail/', { params: {
        paper_id: source.config.paperId, q_id: source.question.id, venue_id: source.room.id,
      } });
      if (!isCurrent() || Number(fresh?.paper_id) !== source.config.paperId || Number(fresh?.q_id) !== source.question.id ||
        (fresh.venue_id != null && String(fresh.venue_id) !== source.room.id)) throw new ApiError('试卷、题目或考场已变化，未修改成绩');
      const row = checkedArray(fresh, 'stu_list', '阅卷结果').find(item => Number(item.stu_id) === student.id);
      const freshParts = checkedArray(fresh.q_info, 'ask_list', '阅卷小问');
      const responseId = Number(row?.response_id);
      if (!row || responseId !== student.responseId || examMarkingVersion(row) !== source.version || freshParts.length !== student.maxScores.length) throw new ApiError('学生作答或当前成绩已变化，未修改；请刷新结果');
      if (!isCurrent()) throw new ApiError('当前页面已变化，未提交成绩');
      try {
        await this.client.request('/exam/exam_paper/marking_config/re_submit/', { body: {
          paper_id: source.config.paperId, q_id: source.question.id, response_id: student.responseId, stu_score: validated,
        } });
        this.examMarkingResubmitLocks.delete(student.responseId);
      } catch (error) {
        if (error instanceof ApiError && !error.uncertain) { this.examMarkingResubmitLocks.delete(student.responseId); throw error; }
        throw new ApiError('改分结果未知，本次会话已锁定该答卷，请到网页核对', undefined, true);
      }
    } catch (error) {
      if (error instanceof ApiError && !error.uncertain) this.examMarkingResubmitLocks.delete(student.responseId);
      throw error;
    }
  }

  async loadCurrentExamIntakeRooms(subject) {
    if (!subject?.canViewIntake) throw new ApiError('当前科目未开放答题卡收录');
    const subjectId = currentExamId(subject.id, '考试科目');
    const data = await this.client.request('/exam/exam_paper/sheet/venue/', { params: { exam_subject_id: subjectId } });
    return uniqueCurrentExamRows(checkedArray(data, 'rooms', '答题卡考场'), row => ({
      id: currentExamId(row?.room_id, '考场'), planId: currentExamId(row.plan_id, '考场方案'), subjectId,
      name: String(row.room_name || ''), total: examScoreNumber(row.all_num), collected: examScoreNumber(row.collect_num), absent: examScoreNumber(row.absent_num),
    }), row => `${row.planId}:${row.id}`);
  }

  async loadCurrentExamIntakeStudents(subject, room) {
    if (!subject?.canViewIntake || !room || room.subjectId !== subject.id) throw new ApiError('请从当前科目选择考场');
    this.examIntakeRosters.delete(room);
    const data = await this.client.request('/exam/exam_paper/sheet/venue/stu/', { params: {
      exam_subject_id: currentExamId(subject.id, '考试科目'), plan_id: currentExamId(room.planId, '考场方案'), room_id: currentExamId(room.id, '考场'),
    } });
    const labels = new Map([['done', '已录入'], ['absent', '缺考'], ['recognizing', '识别中'], ['failed', '识别失败'], ['', '未录入']]);
    const rows = uniqueCurrentExamRows(checkedArray(data, 'stu_list', '考场学生收录'), row => Object.freeze({
      id: currentExamId(row?.stu_id, '学生'), name: String(row.stu_name || ''), examNo: String(row.exam_no ?? ''),
      subStatus: row.sub_status ?? '', status: labels.get(row.sub_status ?? '') || '未知状态',
      hasCard: ['done', 'recognizing', 'failed'].includes(row.sub_status) || (Array.isArray(row.scan_pages) && row.scan_pages.length > 0),
      processed: examScoreNumber(row.processed_pages), total: examScoreNumber(row.all_pages),
    }));
    this.examIntakeRosters.set(room, { subject, students: new Set(rows) });
    return rows;
  }

  async refreshCurrentExamIntakeBatch(subject, batchId) {
    if (!subject?.canViewIntake) throw new ApiError('当前科目未开放答题卡收录批次刷新');
    const subjectId = currentExamId(subject.id, '考试科目');
    const scanBatchId = currentExamId(batchId, '扫描批次');
    const data = await this.client.request('/exam/exam_paper/sheet/task/refresh/', { params: { exam_subject_id: subjectId, scan_batch_id: scanBatchId }, writeIntent: true });
    const result = data?.data && typeof data.data === 'object' ? data.data : data;
    if (!result || typeof result !== 'object' || Number(result.exam_subject_id) !== subjectId || String(result.scan_batch_id) !== String(scanBatchId)) throw new ApiError('扫描批次刷新响应与当前考试不匹配');
    const statuses = new Set(['pending', 'processing', 'done', 'partial', 'failed']);
    if (typeof result.scan_status !== 'string' || !statuses.has(result.scan_status)) throw new ApiError('扫描批次返回了未知状态，未更新本地结果');
    if (result.error_list != null && !Array.isArray(result.error_list)) throw new ApiError('扫描批次错误列表格式无效');
    if (result.stu_list != null && !Array.isArray(result.stu_list)) throw new ApiError('扫描批次学生列表格式无效');
    return {
      batchId: scanBatchId, subjectId, status: String(result.scan_status || ''),
      errors: (result.error_list || []).map(row => row && typeof row === 'object' ? {
        studentId: row.stu_id == null ? null : Number(row.stu_id), reason: String(row.err_info || row.error || row.message || ''),
      } : { studentId: null, reason: String(row) }),
      students: (result.stu_list || []).map(row => ({
        studentId: currentExamId(row.stu_id, '扫描结果学生'), status: String(row.sub_status || ''),
        processedPages: examScoreNumber(row.processed_pages), totalPages: examScoreNumber(row.all_pages),
      })),
    };
  }

  async collectCurrentExamIntake(subject, room, upload, isCurrent, beforeSubmit = async () => {}) {
    if (!subject?.canViewIntake || !room || room.subjectId !== subject.id || !upload || !isCurrent()) throw new ApiError('当前考试或考场收录上下文已失效');
    const pageCount = currentExamId(upload.totalPages, '扫描页数');
    if (pageCount < 2 || pageCount % 2 !== 0 || typeof upload.url !== 'string' || !upload.url.startsWith('https://file.5gzhike.com/')) throw new ApiError('考试扫描 ZIP 或页数无效，未提交收录');
    const subjectId = currentExamId(subject.id, '考试科目');
    const rooms = await this.loadCurrentExamIntakeRooms(subject);
    if (!isCurrent() || !rooms.some(row => row.id === room.id && row.planId === room.planId)) throw new ApiError('考试科目或考场已变化，未提交收录');
    const students = await this.loadCurrentExamIntakeStudents(subject, room);
    const eligible = students.filter(row => ['', 'failed'].includes(row.subStatus));
    if (students.some(row => row.subStatus === 'recognizing' || row.subStatus === 'done')) throw new ApiError('当前考场已有识别中或已完成答题卡，须先核对名单，禁止重复提交整场扫描');
    if (!isCurrent() || !eligible.length || eligible.some(row => row.total < 1 || row.total !== pageCount)) throw new ApiError('扫描页数与当前考场待收录考生配置不一致，未提交');
    const key = `${subjectId}:${room.planId}:${room.id}`;
    if (this.examIntakeWriteLocks.has(key)) throw new ApiError('该考试考场的上次扫描提交结果尚待核对');
    this.examIntakeWriteLocks.add(key);
    this.examIntakeWriteUncertain.delete(key);
    let uncertain = false;
    try {
      const freshRooms = await this.loadCurrentExamIntakeRooms(subject);
      const freshStudents = await this.loadCurrentExamIntakeStudents(subject, room);
      const freshEligible = freshStudents.filter(row => ['', 'failed'].includes(row.subStatus));
      if (!isCurrent() || !freshRooms.some(row => row.id === room.id && row.planId === room.planId) ||
        freshEligible.length !== eligible.length || freshEligible.some(row => row.total !== pageCount)) throw new ApiError('提交前考试考场或待收录学生配置已变化，未提交');
      await beforeSubmit();
      if (!isCurrent()) throw new ApiError('当前考试收录页面已变化，未提交');
      try {
        const result = await this.client.request('/exam/exam_paper/sheet/collect/', { body: {
          exam_subject_id: subjectId, room_id: room.id, file_url: upload.url, total_pages: pageCount,
        } });
        const batchId = currentExamId(result?.scan_batch_id ?? result?.data?.scan_batch_id, '扫描批次');
        return batchId;
      } catch (error) {
        if (error instanceof ApiError && !error.uncertain) {
          this.examIntakeWriteLocks.delete(key);
          throw error;
        }
        uncertain = true;
        this.examIntakeWriteUncertain.add(key);
        throw new ApiError('收录提交结果未知；已锁定该考场，请在网页核对，禁止重复提交', undefined, true);
      }
    } catch (error) {
      this.examIntakeRosters.delete(room);
      if (!uncertain) this.examIntakeWriteLocks.delete(key);
      throw error;
    }
  }

  currentExamIntakeAction(subject, room, student, key) {
    const roster = this.examIntakeRosters.get(room);
    if (!subject?.canViewIntake || roster?.subject !== subject || !roster.students.has(student)) return '';
    if (this.examIntakeWriteLocks.has(`${subject.id}:${student.id}`)) return '';
    if (key === 'a') {
      if (student.subStatus === 'absent') return 'restore';
      if (['', 'done', 'recognizing', 'failed'].includes(student.subStatus)) return 'absent';
    }
    if (key === 'd' && student.subStatus !== 'absent' && student.hasCard) return 'delete';
    return '';
  }

  async mutateCurrentExamIntakeStudent(exam, subject, room, student, action, isCurrent) {
    const actionKey = action === 'delete' ? 'd' : 'a';
    if (!action || subject?.examId !== exam?.id || this.currentExamIntakeAction(subject, room, student, actionKey) !== action) throw new ApiError('当前学生状态不可操作，或上次操作尚待核对');
    const key = `${subject.id}:${student.id}`;
    this.examIntakeWriteLocks.add(key);
    let posted = false;
    let uncertain = false;
    try {
      const freshSubject = (await this.loadCurrentExamSubjects(exam)).find(item => item.id === subject.id);
      if (!freshSubject?.canViewIntake) throw new ApiError('科目已锁定或未开放答题卡收录，未提交');
      const freshRooms = await this.loadCurrentExamIntakeRooms(freshSubject);
      if (!freshRooms.some(item => item.id === room.id && item.planId === room.planId)) throw new ApiError('当前科目的考场已变化，未提交；请返回上级刷新');
      const fresh = (await this.loadCurrentExamIntakeStudents(freshSubject, room)).find(item => item.id === student.id);
      if (!isCurrent() || !fresh || ['name', 'examNo', 'subStatus', 'hasCard', 'processed', 'total'].some(field => fresh[field] !== student[field])) {
        throw new ApiError('当前考场或学生状态已变化，未提交；请按 r 刷新');
      }
      this.examIntakeRosters.delete(room);
      const body = { exam_subject_id: freshSubject.id, stu_id: fresh.id };
      if (action === 'absent' && fresh.examNo) body.exam_no = fresh.examNo;
      const endpoint = action === 'absent' ? 'set_absent' : 'delete';
      posted = true;
      await this.client.request(`/exam/exam_paper/sheet/stu/${endpoint}/`, { body });
    } catch (error) {
      this.examIntakeRosters.delete(room);
      uncertain = posted && (!(error instanceof ApiError) || error.uncertain);
      if (uncertain) throw new ApiError('操作结果未知，本次会话已锁定该学生，请到网页核对；不会自动重试', undefined, true);
      throw error;
    } finally {
      if (!uncertain) this.examIntakeWriteLocks.delete(key);
    }
  }

  async loadCurrentExamVenuePlans(page = 1, stage = null) {
    const current = currentExamId(page, '页码'), stageId = currentExamId(stage ?? await this.loadStage(), '学段');
    const perPage = 10;
    const data = await this.client.request('/exam/venue_plan/list/', { params: { stage_id: stageId, page: current, per_page: perPage } });
    const result = data?.data ?? data;
    const totalPage = Array.isArray(result) ? Math.ceil(result.length / perPage)
      : examScoreNumber(result?.total_page) ?? Math.ceil((examScoreNumber(result?.total_count) ?? 0) / perPage);
    const actualPage = Array.isArray(result) ? Math.min(current, totalPage || 1) : examScoreNumber(result?.cur_page) || current;
    const items = Array.isArray(result) ? result.slice((actualPage - 1) * perPage, actualPage * perPage) : checkedArray(result, 'venue_plan_list', '考场方案');
    return { page: actualPage, totalPage: totalPage || 1, rows: uniqueCurrentExamRows(items, row => ({
      id: currentExamId(row?.id, '考场方案'), name: String(row.venue_name || ''), grade: String(row.grade_name || ''), gradeId: examScoreNumber(row.grade_id),
      classes: Array.isArray(row.class_names) ? row.class_names.filter(name => typeof name === 'string') : [],
      time: String(row.add_time || ''), author: String(row.add_user_name || ''),
    })) };
  }

  async loadCurrentExamVenueClasses(stage, grade, classType) {
    const stageId = currentExamId(stage, '学段');
    const gradeId = currentExamId(grade, '年级');
    if (![1, 3].includes(classType)) throw new ApiError('仅支持行政班或教学班');
    const data = await this.client.request('/exam/common/class/', { params: { grade_id: gradeId, class_type: classType } });
    if (!Array.isArray(data)) throw new ApiError('班级列表响应格式不符合预期');
    return uniqueCurrentExamRows(data, row => {
      const id = currentExamId(row?.id, '班级');
      const studentCount = Number(row?.stu_num);
      if (!Number.isSafeInteger(studentCount) || studentCount < 0 || String(row.grade_id) !== String(gradeId) || Number(row.class_type) !== classType) throw new ApiError('班级与年级、类型或人数不匹配');
      return Object.freeze({ id, name: String(row.name || ''), gradeId, classType, studentCount });
    });
  }

  registerCurrentExamVenueCreation(stage, grade, classType, classes, spec) {
    const stageId = currentExamId(stage, '学段');
    const gradeId = currentExamId(grade, '年级');
    if (![1, 3].includes(classType) || !Array.isArray(classes) || !classes.length || !spec || typeof spec.name !== 'string' || !spec.name.trim() || spec.name.trim().length > 100 || !Array.isArray(spec.classIds) || !spec.classIds.length) throw new ApiError('请提供有效的方案名和班级');
    const ids = spec.classIds.map(id => currentExamId(id, '班级'));
    if (new Set(ids).size !== ids.length || classes.length !== ids.length || classes.some(row => row.gradeId !== gradeId || row.classType !== classType || !ids.includes(row.id) || !Number.isSafeInteger(row.studentCount)) || ids.some(id => !classes.some(row => row.id === id && row.studentCount > 0))) throw new ApiError('班级超出当前年级和类型范围，或存在空班');
    if (!Number.isSafeInteger(spec.perRoom) || spec.perRoom < 1 || spec.perRoom > 999 || !Number.isSafeInteger(spec.startRoom) || spec.startRoom < 1 || spec.startRoom > 999 || typeof spec.prefix !== 'string' || !/^\d*$/.test(spec.prefix) || spec.prefix.length > 16) throw new ApiError('考场人数、起始考场号或考号前缀不符合规则');
    const context = Object.freeze({ stageId, gradeId, classType, classes: Object.freeze([...classes]), name: spec.name.trim(), classIds: Object.freeze(ids),
      perRoom: spec.perRoom, prefix: spec.prefix, startRoom: spec.startRoom, studentCount: classes.reduce((sum, row) => sum + row.studentCount, 0) });
    this.examVenueClassSources.set(context, context.classes);
    return context;
  }

  async createCurrentExamVenuePlan(context, isCurrent) {
    if (!this.examVenueClassSources.has(context) || !isCurrent() || this.examVenuePlanCreationLocks.has(context.gradeId)) throw new ApiError('当前方案或年级范围无效，或已有未知结果操作');
    const selected = new Map(context.classes.map(row => [row.id, row]));
    const fresh = await this.loadCurrentExamVenueClasses(context.stageId, context.gradeId, context.classType);
    if (!isCurrent() || [...selected].some(([id, previous]) => {
      const current = fresh.find(row => row.id === id);
      return !current || current.studentCount !== previous.studentCount || current.name !== previous.name;
    })) throw new ApiError('班级名单或人数已变化，未生成；请重新选择');
    this.examVenueClassSources.delete(context);
    this.examVenuePlanCreationLocks.add(context.gradeId);
    try {
      await this.client.request('/exam/venue_plan/add/', { body: { name: context.name, grade_id: context.gradeId, class_type: context.classType,
        class_ids: context.classIds, stu_num_per: context.perRoom, pref: context.prefix, begin_no: context.startRoom, rule: 'random' } });
      this.examVenuePlanCreationLocks.delete(context.gradeId);
    } catch (error) {
      if (error instanceof ApiError && !error.uncertain) { this.examVenuePlanCreationLocks.delete(context.gradeId); throw error; }
      throw new ApiError('生成结果未知，本次会话已锁定该年级方案生成，请到网页核对', undefined, true);
    }
  }

  async loadCurrentExamVenueBinding(exam, subject, page = 1) {
    if (!subject || !this.examListSources.has(exam) || this.examSubjectSources.get(subject) !== exam || subject.venueBindingLocked) throw new ApiError('请选择当前尚未发布阅卷且未开始收录的科目');
    if (this.examVenueBindingLocks.has(subject.id)) throw new ApiError('上次考场方案关联尚待核对，请到网页查看');
    const result = await this.loadCurrentExamVenuePlans(page, exam.stageId);
    const rows = Object.freeze(result.rows.map(row => Object.freeze({ ...row, configured: row.id === subject.venuePlanId })));
    this.examVenueBindingSources.set(rows, { exam, subject, page: result.page });
    return { ...result, rows };
  }

  async saveCurrentExamVenueBinding(options, plan, isCurrent) {
    const scope = this.examVenueBindingSources.get(options);
    if (!scope || !options.includes(plan) || plan.configured) throw new ApiError('请选择当前列表中的其他考场方案');
    const { exam, subject, page } = scope;
    if (this.examVenueBindingLocks.has(subject.id)) throw new ApiError('上次考场方案关联尚待核对，请到网页查看');
    this.examVenueBindingSources.delete(options);
    this.examVenueBindingLocks.add(subject.id);
    let uncertain = false;
    try {
      const freshSubject = (await this.loadCurrentExamSubjects(exam)).find(row => row.id === subject.id);
      if (!freshSubject || freshSubject.venueBindingLocked || freshSubject.venuePlanId !== subject.venuePlanId) throw new ApiError('原绑定或收录状态已变化，未提交；请返回刷新');
      const fresh = await this.loadCurrentExamVenuePlans(page, exam.stageId);
      if (!isCurrent() || fresh.page !== page || !fresh.rows.some(row => row.id === plan.id && row.name === plan.name && row.gradeId === plan.gradeId && JSON.stringify(row.classes) === JSON.stringify(plan.classes))) throw new ApiError('考场方案已变化，未提交；请返回刷新');
      try {
        await this.client.request('/exam/exam_paper/venue_plan/set/', { body: { exam_subject_id: subject.id, venue_plan_id: plan.id } });
      } catch (error) {
        if (error instanceof ApiError && !error.uncertain) throw error;
        uncertain = true;
        throw new ApiError('关联结果未知，本次会话已锁定该科目，请到网页核对', undefined, true);
      }
    } finally {
      if (!uncertain) this.examVenueBindingLocks.delete(subject.id);
    }
  }

  async loadCurrentExamMarkingTasks() {
    const stageId = currentExamId(await this.loadStage(), '学段');
    const data = await this.client.request('/exam/my_task/list/', { params: { stage_id: stageId } });
    return uniqueCurrentExamRows(examMarkingArray(data, '本人阅卷任务'), row => {
      if (!['tea', 'ai'].includes(row?.model) || !['pending', 'processing', 'done'].includes(row.correct_status)) throw new ApiError('本人阅卷任务字段无效');
      return {
        id: currentExamId(row.paper_id, '试卷'), model: row.model, status: row.correct_status,
        name: examMarkingText(row.exam_name), subject: examMarkingText(row.subject_name),
        publishedAt: examMarkingText(row.add_time), publisher: examMarkingText(row.add_user_name),
        questions: examMarkingQuestions(checkedArray(row, 'q_list', '任务题目摘要'), false),
      };
    }, task => `${task.id}:${task.model}`);
  }

  async loadCurrentExamMyPapers(page = 1) {
    const current = currentExamId(page, '页码');
    const stageId = currentExamId(await this.loadStage(), '学段');
    const data = await this.client.request('/exam/my_paper/list/', { params: { stage_id: stageId, page: current, per_page: 10 } });
    const result = data?.data ?? data;
    const rows = uniqueCurrentExamRows(Array.isArray(result) ? result : checkedArray(result, 'paper_list', '本人组卷任务'), row => {
      const examId = currentExamId(row?.exam_id, '考试'), subjectId = currentExamId(row.exam_subject_id, '考试科目');
      const paperId = Number(row.paper_id);
      return {
        id: `${examId}:${subjectId}`, subjectId, paperId: Number.isSafeInteger(paperId) && paperId > 0 ? paperId : null,
        locked: Boolean(row.locked),
        name: examMarkingText(row.exam_name), subject: examMarkingText(row.subject_name), grade: examMarkingText(row.grade_name),
        status: row.status, assignedBy: examMarkingText(row.pc_add_user), assignedAt: examMarkingText(row.pc_add_time), savedAt: examMarkingText(row.paper_last_update),
      };
    });
    for (const row of rows) {
      this.currentExamPaperSources.add(row);
      const generatedId = this.currentExamPaperGeneratedTasks.get(row.id);
      if (generatedId) { row.pendingGeneratedPaperId = generatedId; row.paperId = generatedId; }
    }
    return { rows, page: Array.isArray(result) ? 1 : examScoreNumber(result.cur_page) || current, totalPage: Array.isArray(result) ? 1 : examScoreNumber(result.total_page) || 1 };
  }

  async loadCurrentExamPaperView(paper, kind) {
    if (!this.currentExamPaperSources.has(paper) || !paper.paperId || !['paper-preview', 'paper-sheet'].includes(kind)) throw new ApiError('请从本人组卷任务选择已有试卷');
    const sheet = kind === 'paper-sheet';
    const data = await this.client.request(sheet ? '/exam/my_paper/answersheet/' : '/exam/my_paper/preview/', { params: { paper_id: paper.paperId } });
    const result = data?.data ?? data;
    if ((result?.paper_id != null && Number(result.paper_id) !== paper.paperId) || (result?.exam_subject_id != null && Number(result.exam_subject_id) !== paper.subjectId)) throw new ApiError('返回内容不属于当前试卷或科目');
    const text = examMarkingText;
    const present = (name, value) => value == null || value === '' ? '' : `${name}：${text(value)}`;
    if (sheet) {
      const layout = result?.base_config ?? result?.layoutSettings ?? {};
      const area = result?.html_config ?? result?.answerAreaSettings ?? result;
      if (result?.saved === false || !Array.isArray(area?.source) || !area.source.length || !area.signature) throw new ApiError('当前试卷没有可用的已保存答题卡');
      return [text(layout.title) || '答题卡', present('纸型', layout.paper), present('分栏', layout.columns), present('考号方式', layout.identity), present('考号位数', layout.digits), present('注意事项', layout.notice),
        ...area.source.map(part => {
          const setting = area.settings && Object.hasOwn(area.settings, part.key) ? area.settings[part.key] : null;
          return [text(part.no) ? `题号 ${text(part.no)}` : '答题区域', text(part.type), present('分值', part.score),
            present('选项', Array.isArray(part.options) ? part.options.map(option => option?.label ?? option) : ''),
            part.blanks > 0 ? present('空格', part.blanks) : '', part.lines > 0 ? present('行数', setting?.lines ?? part.lines) : ''].filter(Boolean).join(' · ');
        }),
      ].filter(Boolean);
    }
    if (!result?.base_config || !Array.isArray(result.questions)) throw new ApiError('试卷预览数据不完整');
    let number = 0;
    const lines = result.questions.flatMap(group => [
      `${text(group?.group_name) || `题组 ${text(group?.group_no)}`} ${present('分值', group?.group_score)}`.trim(),
      ...checkedArray(group, 'q_list', '试卷题组').flatMap(question => {
        const parts = checkedArray(question, 'ask_list', '试卷题目');
        if (!parts.length) throw new ApiError('试卷题目缺少小问');
        return [`第 ${++number} 题 ${text(question.content)}`, ...parts.flatMap((part, index) => {
          const options = Array.isArray(part.options) ? part.options : Array.isArray(part.option_list) ? part.option_list : [];
          const answer = text(part.answer ?? part.right_ans_content) || options.filter(option => Number(option?.is_right) === 1).map(option => text(option.option || option.content)).join('、');
          return [`  小问 ${index + 1} ${text(part.content)} ${present('分值', part.score)}`.trimEnd(),
            ...options.map((option, optionIndex) => `  ${text(option?.option) || String.fromCharCode(65 + optionIndex)}. ${text(option)}`), present('参考答案', answer), present('解析', part.parse)];
        })];
      }),
    ]);
    if (!number) throw new ApiError('当前试卷没有可预览的题目');
    return [text(result.name), text(result.subtitle), present('时长（分钟）', result.minutes), present('注意事项', result.notices), ...lines].filter(Boolean);
  }

  async loadCurrentExamPaperEditor(paper, isCurrent = () => true) {
    if (!this.currentExamPaperSources.has(paper) || !paper.paperId) throw new ApiError('请从本人组卷任务选择已有试卷');
    if (!['draft', 'papering', 'done'].includes(paper.status) || paper.status === 'examed' || paper.locked) throw new ApiError('当前组卷任务不允许修改');
    if (this.currentExamPaperEditLocks.has(paper.paperId)) throw new ApiError('该试卷保存结果待核对，请到网页查看');
    const data = await this.client.request('/exam/my_paper/preview/', { params: { paper_id: paper.paperId } });
    const result = data?.data ?? data;
    if (Number(result?.paper_id) !== paper.paperId || (result.exam_subject_id != null && Number(result.exam_subject_id) !== paper.subjectId) || !isCurrent()) {
      throw new ApiError('试卷预览不属于当前任务或页面已变化');
    }
    const draft = buildCurrentExamEditorDraft(result, { ...paper, exam_subject_id: paper.subjectId });
    return { draft, version: examMarkingVersion(result), sourceVersion: JSON.stringify(result) };
  }

  async currentExamPaperTask(paper, isCurrent = () => true) {
    const stageId = currentExamId(await this.loadStage(), '学段');
    const pages = new Set();
    let totalPages = 1;
    for (let page = 1; page <= totalPages && page <= 100; page += 1) {
      if (pages.has(page)) throw new ApiError('本人组卷任务分页异常');
      pages.add(page);
      const lists = await this.client.request('/exam/my_paper/list/', { params: { stage_id: stageId, page, per_page: 10 } });
      const records = lists?.data ?? lists;
      const rows = Array.isArray(records) ? records : checkedArray(records, 'paper_list', '本人组卷任务');
      const match = rows.find(row => Number(row.exam_subject_id) === paper.subjectId && Number(row.paper_id) === paper.paperId);
      if (match) {
        if (!isCurrent()) throw new ApiError('页面已变化，未提交');
        return match;
      }
      totalPages = Array.isArray(records) ? 1 : currentExamId(records.total_page ?? 1, '本人组卷任务总页数');
    }
    throw new ApiError('本人组卷任务已变化，未找到当前试卷');
  }

  async saveCurrentExamPaperEditor(paper, draft, isCurrent = () => true) {
    if (!this.currentExamPaperSources.has(paper) || !paper.paperId) throw new ApiError('请从本人组卷任务选择已有试卷');
    if (!['draft', 'papering', 'done'].includes(paper.status) || paper.status === 'examed' || paper.locked) throw new ApiError('当前组卷任务不允许修改');
    if (this.currentExamPaperEditLocks.has(paper.paperId)) throw new ApiError('该试卷保存结果待核对，请到网页查看');
    draft.task = { ...draft.task, exam_subject_id: paper.subjectId, paper_id: paper.paperId };
    const payload = buildCurrentExamMakePaperPayload(draft);
    const paperId = paper.paperId;
    this.currentExamPaperEditLocks.add(paperId);
    let posted = false, confirmed = false, uncertain = false;
    try {
      const freshPaper = await this.currentExamPaperTask(paper, isCurrent);
      if (freshPaper.locked || !['draft', 'papering', 'done'].includes(freshPaper.status) || freshPaper.status === 'examed') throw new ApiError('本人组卷任务状态已变化，未保存');
      const data = await this.client.request('/exam/my_paper/preview/', { params: { paper_id: paperId } });
      const preview = data?.data ?? data;
      if (Number(preview?.paper_id) !== paperId || (preview.exam_subject_id != null && Number(preview.exam_subject_id) !== paper.subjectId) || !isCurrent()) throw new ApiError('试卷已变化，未保存；请重新打开编辑');
      if (examMarkingVersion(preview) !== draft.version) throw new ApiError('试卷已被修改，未保存；请重新打开编辑');
      if (JSON.stringify(preview) !== draft.sourceVersion) throw new ApiError('试卷已被修改，未保存；请重新打开编辑');
      posted = true;
      const response = await this.client.request('/exam/my_paper/make_paper/', { body: payload });
      const responseData = response?.data ?? response;
      const savedId = currentExamId(responseData?.paper_id ?? responseData, '保存试卷');
      if (savedId !== paperId) throw new ApiError('保存返回的试卷 ID 与当前试卷不一致');
      confirmed = true;
      const refreshed = await this.client.request('/exam/my_paper/preview/', { params: { paper_id: paperId } });
      const result = refreshed?.data ?? refreshed;
      if (Number(result?.paper_id) !== paperId || (result.exam_subject_id != null && Number(result.exam_subject_id) !== paper.subjectId)) throw new ApiError('试卷已保存，但回读内容不一致');
      buildCurrentExamEditorDraft(result, { ...paper, exam_subject_id: paper.subjectId });
      return result;
    } catch (error) {
      uncertain = posted && !confirmed;
      if (uncertain) throw new ApiError('保存结果未知，本次会话已锁定该试卷，请到网页核对；不会自动重试', undefined, true);
      throw error;
    } finally {
      if (!uncertain) this.currentExamPaperEditLocks.delete(paperId);
    }
  }

  async loadCurrentExamAnswerSheetDraft(paper, isCurrent = () => true) {
    if (!this.currentExamPaperSources.has(paper) || !paper.paperId || paper.status !== 'papering' || paper.locked) throw new ApiError('仅可为已保存且正在组卷的本人试卷设计答题卡');
    if (this.currentExamAnswerSheetLocks.has(paper.paperId)) throw new ApiError('该答题卡上次保存结果未知，请到网页核对后再继续');
    const previewData = await this.client.request('/exam/my_paper/preview/', { params: { paper_id: paper.paperId } });
    const preview = previewData?.data ?? previewData;
    if (Number(preview?.paper_id) !== paper.paperId || (preview.exam_subject_id != null && Number(preview.exam_subject_id) !== paper.subjectId) || !isCurrent()) throw new ApiError('试卷预览不属于当前任务或页面已变化');
    let existing = null;
    try {
      const savedData = await this.client.request('/exam/my_paper/answersheet/', { params: { paper_id: paper.paperId } });
      const result = savedData?.data ?? savedData;
      if (result?.saved !== false && result?.base_config && result?.html_config && (result.point || result.coordinates)) existing = result;
    } catch {
      existing = null;
    }
    const draft = buildAnswerSheetDraft(preview, existing ? {
      ...(existing.base_config || existing.layoutSettings || {}),
      settings: existing.html_config?.settings || existing.answerAreaSettings?.settings || {},
    } : {});
    return { draft, preview, version: examMarkingVersion(preview), sourceVersion: JSON.stringify(preview), contentVersion: draft.contentVersion };
  }

  async saveCurrentExamAnswerSheet(paper, draft, expected, isCurrent = () => true) {
    if (!this.currentExamPaperSources.has(paper) || !paper.paperId || paper.status !== 'papering' || paper.locked) throw new ApiError('仅可保存已保存且正在组卷的本人试卷答题卡');
    const paperId = paper.paperId;
    if (this.currentExamAnswerSheetLocks.has(paperId)) throw new ApiError('该答题卡上次保存结果未知，请到网页核对后再继续');
    if (!expected || typeof expected.sourceVersion !== 'string' || typeof expected.contentVersion !== 'string') throw new ApiError('答题卡预览版本不完整，请重新打开');
    if (draft.contentVersion !== expected.contentVersion || examMarkingVersion(buildAnswerSheetPayload(paperId, draft)) !== expected.contentVersion) throw new ApiError('答题卡草稿已变化，请重新设计');
    const payload = draft?.payload;
    if (!payload || Number(payload.paper_id) !== paperId || !payload.base_config || !payload.html_config || !payload.point) throw new ApiError('答题卡请求数据不完整');
    this.currentExamAnswerSheetLocks.add(paperId);
    let posted = false, confirmed = false, uncertain = false;
    try {
      const freshPaper = await this.currentExamPaperTask(paper, isCurrent);
      if (freshPaper.locked || freshPaper.status !== 'papering' || Number(freshPaper.paper_id) !== paperId) throw new ApiError('本人组卷任务状态已变化，未保存答题卡');
      const data = await this.client.request('/exam/my_paper/preview/', { params: { paper_id: paperId } });
      const preview = data?.data ?? data;
      if (Number(preview?.paper_id) !== paperId || (preview.exam_subject_id != null && Number(preview.exam_subject_id) !== paper.subjectId) || !isCurrent()) throw new ApiError('试卷预览不属于当前任务或页面已变化');
      if (examMarkingVersion(preview) !== expected.version || JSON.stringify(preview) !== expected.sourceVersion) throw new ApiError('试卷已被修改，未保存答题卡；请重新打开');
      const regenerated = buildAnswerSheetDraft(preview, optionsFromDraft(draft));
      const currentDraftVersion = examMarkingVersion(buildAnswerSheetPayload(paperId, draft));
      if (currentDraftVersion !== expected.contentVersion || JSON.stringify(regenerated.answerAreaSettings.signature) !== JSON.stringify(draft.answerAreaSettings.signature)) throw new ApiError('试卷题目签名已变化，未保存答题卡');
      posted = true;
      await this.client.request('/exam/my_paper/submit_sheet/', { body: payload });
      confirmed = true;
      try {
        const response = await this.client.request('/exam/my_paper/answersheet/', { params: { paper_id: paperId } });
        const saved = response?.data ?? response;
        if (Number(saved?.paper_id) !== paperId || (saved.exam_subject_id != null && Number(saved.exam_subject_id) !== paper.subjectId)) throw new Error('returned identity changed');
        const layout = saved.base_config ?? saved.layoutSettings;
        const area = saved.html_config ?? saved.answerAreaSettings;
        const point = saved.point ?? saved.coordinates;
        const settings = draft.layoutSettings;
        const expectedArea = draft.answerAreaSettings;
        if (!layout || typeof layout !== 'object' || Array.isArray(layout) || Object.keys(settings).some(key => !Object.hasOwn(layout, key) || !isDeepStrictEqual(layout[key], settings[key]))) throw new Error('returned layout changed');
        if (!area || typeof area !== 'object' || Array.isArray(area) || area.signature !== expectedArea.signature ||
            JSON.stringify(area.source) !== area.signature || !isDeepStrictEqual(area.source, expectedArea.source) || !isDeepStrictEqual(area.settings || {}, expectedArea.settings || {})) throw new Error('returned answer areas changed');
        if (!Array.isArray(point) || !isDeepStrictEqual(point, draft.coordinates)) throw new Error('returned coordinates changed');
        return saved;
      } catch {
        throw new ApiError('答题卡已保存，但回读失败；请按 v 核对待保存结构或刷新页面，不会重复提交', undefined, false);
      }
    } catch (error) {
      uncertain = posted && !confirmed;
      if (uncertain) throw new ApiError('答题卡保存结果未知，本次会话已锁定该试卷，请到网页核对；不会自动重试', undefined, true);
      throw error;
    } finally {
      if (!uncertain) this.currentExamAnswerSheetLocks.delete(paperId);
    }
  }

  async loadCurrentExamPaperFinishOptions(paper) {
    if (!this.currentExamPaperSources.has(paper) || !paper.paperId || paper.status !== 'papering') throw new ApiError('仅可完成本人已保存且正在组卷的试卷');
    if (this.currentExamPaperFinishLocks.has(paper.paperId)) throw new ApiError('该试卷完成结果待核对，请到网页查看');
    const stageId = currentExamId(await this.loadStage(), '学段');
    const books = await this.client.request('/tea/test/teaching/book/', { params: { stage_id: stageId } });
    if (!Array.isArray(books)) throw new ApiError('当前学段教材列表响应格式不符合预期');
    const options = books.filter(book => Number(book.stage_id) === stageId && Number(book.subject_id) > 0 && Number(book.id || book.book_id) > 0)
      .map(book => ({ id: currentExamId(book.id || book.book_id, '教材'), subjectId: currentExamId(book.subject_id, '教材学科'), subject: examMarkingText(book.subject_name),
        gradeId: Number(book.grade_id) || 0, grade: examMarkingText(book.grade_name), pressId: Number(book.press_id) || 0, press: examMarkingText(book.press_name),
        volumeId: Number(book.volume_id) || 0, volume: examMarkingText(book.volume_name), name: examMarkingText(book.book_name || book.name) }));
    const matches = options.filter(book => book.subject === paper.subject);
    if (!matches.length) throw new ApiError('当前学段未找到与组卷任务学科匹配的教材');
    return matches;
  }

  async loadCurrentExamPaperGenerationOptions(paper) {
    if (!this.currentExamPaperSources.has(paper) || paper.status !== 'papering' || !paper.paperId) throw new ApiError('仅可为当前正在组卷的本人试卷配置 AI 组卷');
    const stageId = currentExamId(await this.loadStage(), '学段');
    const books = await this.client.request('/tea/test/teaching/book/', { params: { stage_id: stageId } });
    if (!Array.isArray(books)) throw new ApiError('当前学段教材列表响应格式不符合预期');
    const matchedBooks = books.filter(book => Number(book.stage_id) === stageId && Number(book.subject_id) > 0 && Number(book.id || book.book_id) > 0 && examMarkingText(book.subject_name) === paper.subject)
      .map(book => ({ id: currentExamId(book.id || book.book_id, '教材'), subjectId: currentExamId(book.subject_id, '教材学科'), subject: examMarkingText(book.subject_name), gradeId: Number(book.grade_id) || 0, grade: examMarkingText(book.grade_name), pressId: Number(book.press_id) || 0, press: examMarkingText(book.press_name), volumeId: Number(book.volume_id) || 0, volume: examMarkingText(book.volume_name), name: examMarkingText(book.book_name || book.name) }));
    const typeData = await this.client.request('/config/q_type/subject/list/', { publicApi: true, params: { stage_id: stageId, subject_id: matchedBooks[0]?.subjectId || paper.subjectId } });
    const subject = typeData?.subject_list?.find(row => Number(row.subject_id ?? row.id) === Number(matchedBooks[0]?.subjectId || paper.subjectId)) || (typeData?.subject_list?.length === 1 ? typeData.subject_list[0] : null);
    if (!matchedBooks.length || !Array.isArray(subject?.type_list)) throw new ApiError('缺少当前学科教材或网页题型配置');
    const types = subject.type_list.filter(row => Number.isSafeInteger(Number(row.type_id)) && Number(row.type_id) > 0 && typeof row.type_name === 'string' && row.type_name.trim())
      .map(row => ({ id: Number(row.type_id), name: row.type_name.trim() }));
    if (!types.length || new Set(types.map(row => row.id)).size !== types.length) throw new ApiError('网页题型配置为空或包含重复题型');
    return { stageId, books: matchedBooks, types };
  }

  async loadCurrentExamPaperGenerationScope(paper, book, kind = 'chapters') {
    if (!this.currentExamPaperSources.has(paper) || paper.status !== 'papering' || !Number.isSafeInteger(book?.id) || book.subject !== paper.subject || !['chapters', 'knowledge'].includes(kind)) throw new ApiError('教材或组卷任务来源无效');
    if (kind === 'chapters') {
      const data = await this.client.request('/tea/test/teaching/book/catalog/', { params: { book_id: book.id } });
      return checkedArray(data, 'catalog_list', '教材章节').filter(row => Number(row.is_node) === 0).map(row => ({ id: currentExamId(row.id, '章节'), name: examMarkingText(row.name), level: Number(row.level) || 0 }));
    }
    const body = { grade_id: Number(book.gradeId) || 0, subject_id: book.subjectId, book_id: book.id, catalog_id: 0, degree: 0, class_ids: [], begin_date: '', end_date: '', object_types: [] };
    const graph = await this.client.request('/tea/study/new/k/graph/', { body });
    const rows = checkedArray(graph, 'tree_list', '教材知识点');
    const flatten = (items, parent = '') => items.flatMap(row => {
      const id = currentExamId(row.k_id ?? row.id, '知识点');
      const name = examMarkingText(row.k_name || row.name);
      const children = Array.isArray(row.children) ? flatten(row.children, `${parent}${name} / `) : [];
      return [...(Number(row.is_node) === 1 ? [{ id, name: `${parent}${name}` }] : []), ...children];
    });
    const points = flatten(rows);
    if (!points.length || new Set(points.map(row => row.id)).size !== points.length) throw new ApiError('知识点图谱为空或包含重复标识');
    return points;
  }

  async generateCurrentExamPaper(paper, book, configuration, isCurrent = () => true) {
    if (!this.currentExamPaperSources.has(paper) || paper.status !== 'papering' || !paper.paperId || paper.pendingGeneratedPaperId || this.currentExamPaperGeneratedTasks.has(paper.id) || this.currentExamPaperGenerationLocks.has(paper.paperId)) throw new ApiError('仅可为尚未生成 AI 试卷的本人组卷任务生成；已生成任务请刷新或编辑网页试卷');
    const selected = configuration?.entries;
    const ratios = configuration?.ratios;
    const quantities = configuration?.quantities;
    const sources = configuration?.sources;
    if (!Array.isArray(selected) || !selected.length || selected.some(row => !['chapter', 'knowledge'].includes(row.kind) || !Number.isSafeInteger(Number(row.id)) || Number(row.id) <= 0 || !row.name)) throw new ApiError('出题范围无效');
    if (!Array.isArray(ratios) || ratios.length !== 5 || ratios.some(value => !Number.isFinite(value) || value < 0 || value > 100) || Math.abs(ratios.reduce((sum, value) => sum + value, 0) - 100) > 1e-6) throw new ApiError('五档难度比例合计必须为 100%');
    if (!Array.isArray(quantities) || !quantities.length || quantities.some(row => !Number.isSafeInteger(Number(row.typeId)) || Number(row.typeId) <= 0 || !Number.isInteger(row.count) || row.count < 0 || row.count > 50) || !quantities.some(row => row.count > 0) || new Set(quantities.map(row => Number(row.typeId))).size !== quantities.length) throw new ApiError('题型数量须为 0～50 整数且至少一种大于 0');
    if (!Array.isArray(sources) || !sources.length || sources.some(value => !['本校资源', '平台资源', '我的资源'].includes(value)) || new Set(sources).size !== sources.length) throw new ApiError('至少选择一个有效资源来源');
    const paperId = paper.paperId;
    this.currentExamPaperGenerationLocks.add(paperId);
    let posted = false, generatedId = null, generationConfirmed = false, uncertain = false;
    try {
      const options = await this.loadCurrentExamPaperGenerationOptions(paper);
      const freshBook = options.books.find(row => row.id === book.id && row.subjectId === book.subjectId && row.name === book.name);
      if (!freshBook || quantities.some(item => !options.types.some(type => type.id === Number(item.typeId))) || !isCurrent()) throw new ApiError('教材、题型或任务上下文已变化，未生成');
      const [chapters, knowledge] = await Promise.all([
        this.loadCurrentExamPaperGenerationScope(paper, freshBook, 'chapters'),
        this.loadCurrentExamPaperGenerationScope(paper, freshBook, 'knowledge'),
      ]);
      const chapterIds = new Set(chapters.map(row => row.id));
      const knowledgeIds = new Set(knowledge.map(row => row.id));
      const chapterSelection = [...new Set(selected.filter(row => row.kind === 'chapter').map(row => Number(row.id)))];
      const knowledgeSelection = [...new Set(selected.filter(row => row.kind === 'knowledge').map(row => Number(row.id)))];
      if (selected.some(row => row.kind === 'chapter' ? !chapterIds.has(Number(row.id)) : !knowledgeIds.has(Number(row.id))) || !chapterSelection.length && !knowledgeSelection.length) throw new ApiError('所选章节或知识点已变化，未生成');
      const body = { exam_subject_id: paper.subjectId, c_ids: chapterSelection, k_ids: knowledgeSelection,
        difficulty: Object.fromEntries(ratios.map((ratio, index) => [`degree_${index + 1}`, Number((ratio / 100).toFixed(8))])),
        display_q_num: quantities.filter(row => row.count > 0).map(row => ({ q_type_id: Number(row.typeId), num: row.count })),
        q_range: ['本校资源', '平台资源', '我的资源'].map(value => sources.includes(value) ? 1 : 0) };
      const stageId = currentExamId(await this.loadStage(), '学段');
      let row = null;
      let page = 1;
      let totalPages = 1;
      while (page <= totalPages && page <= 100) {
        const lists = await this.client.request('/exam/my_paper/list/', { params: { stage_id: stageId, page, per_page: 10 } });
        const records = lists?.data ?? lists;
        const rows = Array.isArray(records) ? records : checkedArray(records, 'paper_list', '本人组卷任务');
        row = rows.find(item => Number(item.paper_id) === paperId && Number(item.exam_subject_id) === paper.subjectId) || null;
        if (row) break;
        totalPages = Array.isArray(records) ? 1 : currentExamId(records.total_page ?? 1, '本人组卷任务总页数');
        page += 1;
      }
      if (!row && page > 100 && totalPages > 100) throw new ApiError('本人组卷任务页数超过安全核验上限，未生成');
      if (!row || row.status !== 'papering' || !isCurrent()) throw new ApiError('本人组卷任务已变化，未生成');
      posted = true;
      const response = await this.client.request('/exam/my_paper/make_ai/', { body });
      const responseData = response?.data ?? response;
      generatedId = currentExamId(responseData?.paper_id ?? responseData, '生成试卷');
      generationConfirmed = true;
      paper.pendingGeneratedPaperId = generatedId;
      paper.paperId = generatedId;
      this.currentExamPaperGeneratedTasks.set(paper.id, generatedId);
      const rows = await this.loadCurrentExamGeneratedPaperPreview(paper);
      return { paperId: generatedId, preview: rows };
    } catch (error) {
      uncertain = posted && !generationConfirmed;
      if (uncertain) throw new ApiError('AI 组卷结果未知，本次会话已锁定该试卷，请到网页核对；不会自动重试', undefined, true);
      if (generatedId) throw new ApiError(`AI 试卷已生成并锁定重复生成；预览读取失败（${error.message || '未知错误'}），可在预览页按 r 只读重试`, undefined, false);
      throw error;
    } finally {
      if (!uncertain && !generationConfirmed) this.currentExamPaperGenerationLocks.delete(paperId);
    }
  }

  async loadCurrentExamGeneratedPaperPreview(paper) {
    const generatedId = paper?.pendingGeneratedPaperId || this.currentExamPaperGeneratedTasks.get(paper?.id);
    if (!this.currentExamPaperSources.has(paper) || paper.status !== 'papering' || !Number.isSafeInteger(generatedId) || generatedId <= 0 || paper.paperId !== generatedId) throw new ApiError('没有可恢复读取的 AI 生成试卷');
    const data = await this.client.request('/exam/my_paper/preview/', { params: { paper_id: generatedId } });
    const result = data?.data ?? data;
    if (Number(result?.paper_id) !== generatedId || !result.base_config || !Array.isArray(result.questions) || !result.questions.length) throw new ApiError('AI 试卷预览响应缺少对应试卷或题目');
    const base = result.base_config;
    if (!['easy_hard', 'hard_easy', 'custom'].includes(base.group_type)) throw new ApiError('AI 试卷模板分组排序配置无效');
    const templateFields = ['title', 'subtitle', 'line', 'secrecy', 'paper_info', 'stu_input', 'score', 'notice', 'ques_desc', 'ques_score'];
    if (templateFields.some(key => ![0, 1].includes(Number(base[key])))) throw new ApiError('AI 试卷模板配置不完整');
    return this.normalizeCurrentExamPaperPreview(result);
  }

  normalizeCurrentExamPaperPreview(data) {
    const text = examMarkingText;
    const rows = [];
    const groups = new Set();
    for (const group of checkedArray(data, 'questions', 'AI 试卷题组')) {
      if (!Number.isSafeInteger(Number(group.group_no)) || Number(group.group_no) <= 0 || groups.has(String(group.group_no))) throw new ApiError('AI 试卷题组编号无效或重复');
      groups.add(String(group.group_no));
      const questions = checkedArray(group, 'q_list', 'AI 试卷题目');
      if (!questions.length) throw new ApiError('AI 试卷题组没有题目');
      rows.push(`${text(group.group_name) || `题组 ${text(group.group_no)}`} · ${text(group.group_score)} 分`);
      for (const question of questions) {
        if (!Number.isSafeInteger(Number(question.q_id)) || Number(question.q_id) <= 0 || !Number.isSafeInteger(Number(question.q_type_id)) || Number(question.q_type_id) <= 0 || !Array.isArray(question.ask_list) || !question.ask_list.length) throw new ApiError('AI 试卷题目缺少有效题目 ID、题型或小问');
        const askIds = new Set();
        rows.push(`第 ${text(question.q_no)} 题 ${text(question.content)}`);
        for (const [index, ask] of question.ask_list.entries()) {
          const askId = Number(ask.ask_id ?? ask.id), display = Number(ask.display), score = Number(Array.isArray(ask.score) ? ask.score.reduce((sum, part) => sum + Number(part), 0) : ask.score);
          if (!Number.isSafeInteger(askId) || askId <= 0 || askIds.has(askId) || !Number.isSafeInteger(display) || display < 1 || display > 7 || !Number.isFinite(score) || score < 0) throw new ApiError('AI 试卷小问标识、展示形式或分值无效');
          askIds.add(askId);
          rows.push(`  小问 ${index + 1} · ${text(ask.content)} · ${text(ask.score)} 分 · 答案 ${text(ask.answer ?? ask.right_ans_content)}`);
        }
      }
    }
    if (!groups.size) throw new ApiError('AI 试卷没有可编辑题组');
    return rows;
  }

  async loadCurrentExamPaperFinishChapters(paper, book) {
    if (!this.currentExamPaperSources.has(paper) || paper.status !== 'papering' || !Number.isSafeInteger(book?.id) || book.id <= 0 || !Number.isSafeInteger(book?.subjectId) || book.subject !== paper.subject) throw new ApiError('教材或组卷任务来源无效');
    const data = await this.client.request('/tea/test/teaching/book/catalog/', { params: { book_id: book.id } });
    const rows = checkedArray(data, 'catalog_list', '教材章节').filter(row => Number(row.is_node) === 0).map(row => ({
      id: currentExamId(row.id, '章节'), name: examMarkingText(row.name), level: Number(row.level) || 0,
    }));
    if (!rows.length || new Set(rows.map(row => row.id)).size !== rows.length) throw new ApiError('教材没有有效且唯一的可关联叶子章节');
    return rows;
  }

  async finishCurrentExamPaper(paper, book, chapters, isCurrent = () => true) {
    if (!this.currentExamPaperSources.has(paper) || !paper.paperId || paper.status !== 'papering' || this.currentExamPaperFinishLocks.has(paper.paperId)) throw new ApiError('仅可完成本人已保存且正在组卷的试卷，或该试卷结果待核对');
    if (!Number.isSafeInteger(book?.id) || !Number.isSafeInteger(book?.subjectId) || book.subject !== paper.subject || !Array.isArray(chapters) || !chapters.length) throw new ApiError('请先选择相符教材和至少一个章节');
    const selected = [...new Map(chapters.map(row => [Number(row.id), { id: Number(row.id), name: String(row.name || '') }])).values()];
    if (selected.length !== chapters.length || selected.some(row => !Number.isSafeInteger(row.id) || row.id <= 0 || !row.name)) throw new ApiError('章节选择无效或重复');
    const paperId = paper.paperId;
    this.currentExamPaperFinishLocks.add(paperId);
    let posted = false, uncertain = false;
    try {
      const currentStage = currentExamId(await this.loadStage(), '学段');
      const freshBooks = await this.client.request('/tea/test/teaching/book/', { params: { stage_id: currentStage } });
      const freshBook = Array.isArray(freshBooks) && freshBooks.find(row => Number(row.id || row.book_id) === book.id && Number(row.subject_id) === book.subjectId && examMarkingText(row.subject_name) === paper.subject);
      if (!isCurrent() || !freshBook) throw new ApiError('教材或任务上下文已变化，未提交');
      const catalog = await this.client.request('/tea/test/teaching/book/catalog/', { params: { book_id: book.id } });
      const available = new Map(checkedArray(catalog, 'catalog_list', '教材章节').filter(row => Number(row.is_node) === 0).map(row => [Number(row.id), examMarkingText(row.name)]));
      if (selected.some(row => available.get(row.id) !== row.name)) throw new ApiError('章节列表已变化，未提交；请重新选择');
      let fresh = null;
      let page = 1;
      let totalPages = 1;
      while (page <= totalPages && page <= 100) {
        const lists = await this.client.request('/exam/my_paper/list/', { params: { stage_id: currentStage, page, per_page: 10 } });
        const records = lists?.data ?? lists;
        const rows = Array.isArray(records) ? records : checkedArray(records, 'paper_list', '本人组卷任务');
        const match = rows.find(row => Number(row.paper_id) === paperId && Number(row.exam_subject_id) === paper.subjectId);
        if (match) { fresh = match; break; }
        totalPages = Array.isArray(records) ? 1 : currentExamId(records.total_page ?? 1, '本人组卷任务总页数');
        page += 1;
      }
      if (!fresh && page > 100 && totalPages > 100) throw new ApiError('本人组卷任务页数超过安全核验上限，未提交');
      if (!fresh || fresh.status !== 'papering' || Number(fresh.paper_id) !== paperId || !isCurrent()) throw new ApiError('本人组卷任务状态已变化，未提交');
      posted = true;
      await this.client.request('/exam/my_paper/finished/', { body: { paper_id: paperId, c_ids: selected.map(row => row.id) } });
      paper.status = 'done';
      return true;
    } catch (error) {
      uncertain = posted && (!(error instanceof ApiError) || error.uncertain);
      if (uncertain) throw new ApiError('完成组卷结果未知，本次会话已锁定该试卷，请到网页核对；不会自动重试', undefined, true);
      throw error;
    } finally {
      if (!uncertain) this.currentExamPaperFinishLocks.delete(paperId);
    }
  }

  async loadCurrentExamMarkingQuestions(task) {
    if (!['tea', 'ai'].includes(task?.model)) throw new ApiError('请从本人阅卷任务选择试卷');
    const data = await this.client.request('/exam/my_task/q_list/', { params: { paper_id: currentExamId(task.id, '试卷'), model: task.model } });
    return examMarkingQuestions(examMarkingArray(data, '阅卷题目'), true);
  }

  async loadCurrentExamMarkingResponses(task, questions, question) {
    if (!['tea', 'ai'].includes(task?.model) || !question || !questions.includes(question) || question.done >= question.total) throw new ApiError('请从当前任务选择仍有待批作答的题目');
    const data = await this.client.request('/exam/my_task/detail/', { params: { paper_id: task.id, q_id: question.id } });
    const rows = examMarkingArray(data, '阅卷作答');
    if (rows.length > 20) throw new ApiError('单批阅卷作答不能超过 20 份');
    const responses = uniqueCurrentExamRows(rows, row => {
      if (Number(row?.paper_id) !== task.id || Number(row?.q_id) !== question.id || (row.q_info?.q_id != null && Number(row.q_info.q_id) !== question.id)) throw new ApiError('阅卷作答不属于当前试卷题目');
      const scores = row.ask_scores;
      if (scores != null && scores !== '' && (!Array.isArray(scores) || (scores.length && scores.length !== question.parts.length))) throw new ApiError('阅卷作答小问得分数量不符');
      const rowParts = Array.isArray(row.q_info?.ask_list) ? row.q_info.ask_list : [];
      const partScores = question.parts.map((part, index) => examScoreNumber(Object.hasOwn(row, 'ask_scores') ? scores?.[index] :
        (part.id != null && rowParts.some(item => item?.ask_id != null) ? rowParts.find(item => Number(item?.ask_id) === Number(part.id)) : rowParts[index])?.stu_score));
      return {
        id: currentExamId(row.response_id, '作答'), studentId: currentExamId(row.stu_id, '学生'), image: examMarkingImage(row.answer_img),
        score: examScoreNumber(row.stu_score ?? row.q_info?.stu_score) ?? (task.model === 'ai' ? examScoreNumber(row.ai_score) : null),
        partScores, rule: question.rule || examMarkingText(row.rule),
        aiBy: examMarkingText(row.ai_correct_res?.score_by), aiReason: examMarkingText(row.ai_correct_res?.reason),
      };
    });
    for (const response of responses) this.examMarkingSources.set(response, { task, question });
    return responses;
  }

  validateCurrentExamMarkingScores(question, values) {
    const limits = question.parts.length ? question.parts.map(part => part.full) : [question.full];
    if (!Number.isFinite(question.full) || question.full < 0 || limits.some(limit => !Number.isFinite(limit) || limit < 0)) throw new ApiError('题目满分不完整，不能评分');
    if (!Array.isArray(values) || values.length !== limits.length) throw new ApiError(`请输入 ${limits.length} 个得分`);
    const scores = values.map((value, index) => {
      const score = examScoreNumber(value);
      if (score === null || score < 0 || score > limits[index] || Math.abs(score * 10 - Math.round(score * 10)) > 1e-6) throw new ApiError(`第 ${index + 1} 项须为 0～${limits[index]} 分，最多一位小数`);
      return score;
    });
    if (Math.round(scores.reduce((sum, score) => sum + score, 0) * 10) / 10 > question.full) throw new ApiError('得分合计超过题目满分');
    return scores;
  }

  currentExamMarkingWriteState(task, question, response) {
    const key = `${task.id}:${question.id}`;
    if (this.examMarkingWriteLocks.has(key)) return 'locked';
    if (response && this.examMarkingSubmitted.has(`${key}:${response.id}`)) return 'submitted';
    return '';
  }

  async submitCurrentExamMarkingScores(task, question, drafts) {
    if (!['tea', 'ai'].includes(task?.model) || !question || question.done >= question.total) throw new ApiError('当前题目不可提交评分');
    const key = `${task.id}:${question.id}`;
    if (this.examMarkingWriteLocks.has(key)) throw new ApiError('本题评分提交受锁定，请到网页核对');
    if (!Array.isArray(drafts) || !drafts.length || drafts.length > 20) throw new ApiError('每批须提交 1～20 份评分');
    const seen = new Set();
    const items = drafts.map(({ response, scores }) => {
      const source = this.examMarkingSources.get(response);
      if (!source || source.task !== task || source.question !== question || seen.has(response.id) || this.currentExamMarkingWriteState(task, question, response)) throw new ApiError('评分不属于当前待批记录，或已提交');
      seen.add(response.id);
      return { response_id: response.id, stu_score: this.validateCurrentExamMarkingScores(question, scores) };
    });
    this.examMarkingWriteLocks.add(key);
    const malformed = () => new ApiError('评分提交结果不完整，本次会话已锁定该题，请到网页核对', undefined, true);
    try {
      const data = await this.client.request('/exam/my_task/submit_batch/', { body: { paper_id: task.id, q_id: question.id, items } });
      const result = data?.data ?? data;
      const success = result?.success_num, changed = result?.changed_num;
      if (!Number.isSafeInteger(success) || success < 0 || success > items.length || !Number.isSafeInteger(changed) || changed < 0 || changed > success) throw malformed();
      const failures = new Map();
      const failList = result.fail_list ?? [];
      if (!Array.isArray(failList)) throw malformed();
      for (const failure of failList) {
        const index = failure?.response_id == null ? failure?.index : items.findIndex(item => item.response_id === Number(failure.response_id));
        if (!Number.isSafeInteger(index) || index < 0 || index >= items.length || (failure.index != null && failure.index !== index) || failures.has(items[index].response_id)) throw malformed();
        failures.set(items[index].response_id, examMarkingText(failure.reason || failure.message) || '服务端未保存本份评分');
      }
      if (success !== items.length - failures.size) throw malformed();
      for (const item of items) if (!failures.has(item.response_id)) this.examMarkingSubmitted.add(`${key}:${item.response_id}`);
      this.examMarkingWriteLocks.delete(key);
      return { success, changed, failures };
    } catch (error) {
      if (error instanceof ApiError && !error.uncertain) this.examMarkingWriteLocks.delete(key);
      else throw new ApiError('评分提交结果未知，本次会话已锁定该题，请到网页核对；不会自动重试', undefined, true);
      throw error;
    }
  }

  async loadCurrentExamVenueExportOptions(plan, mode) {
    if (!['class', 'room'].includes(mode)) throw new ApiError('未知考场导出范围');
    const data = await this.client.request('/exam/venue_plan/brief_info/', { params: { plan_id: currentExamId(plan?.id, '考场方案'), type: mode === 'class' ? 1 : 2 } });
    return uniqueCurrentExamRows(checkedArray(data, 'data_list', '考场导出范围'), row => {
      const id = String(row?.id ?? '');
      if (!id.trim() || /[|\x00-\x1f\x7f]/.test(id)) throw new ApiError('考场导出范围 ID 无效');
      return { id, name: String(row.name || ''), count: examScoreNumber(row.stu_num) };
    });
  }

  async loadCurrentExamVenueDetail(plan, scope = null) {
    const params = { plan_id: currentExamId(plan?.id, '考场方案') };
    if (scope) {
      const { mode, options, selected } = scope;
      if (!['class', 'room'].includes(mode) || !selected?.size || [...selected].some(id => !options.some(row => row.id === id))) throw new ApiError('请从当前考场方案选择导出范围');
      params[mode === 'class' ? 'class_ids' : 'rooms'] = [...selected].join('|');
    }
    const data = await this.client.request('/exam/venue_plan/detail/', { params });
    const text = value => typeof value === 'string' || Number.isFinite(value) ? String(value) : '';
    return checkedArray(data, 'venue_rooms_list', '考场方案详情').map((group, index) => ({
      id: index, name: text(group?.name), count: examScoreNumber(group?.stu_num),
      students: checkedArray(group, 'stu_list', '考场分组').map(row => ({
        no: text(row?.no), name: text(row?.stu_name), className: text(row?.class_name), examNo: text(row?.exam_no), roomNo: text(row?.room_no), seatNo: text(row?.seat_no),
      })),
    }));
  }

  async loadExamScoreList({ stageId, page = 1, perPage = 10, gradeId = '', subjectId = '', startDate = '', endDate = '' } = {}) {
    const stage = Number(stageId), current = Number(page), size = Number(perPage);
    if (!Number.isSafeInteger(stage) || stage <= 0) throw new ApiError('考试成绩查询缺少有效学段');
    if (!Number.isSafeInteger(current) || current <= 0 || !Number.isSafeInteger(size) || size <= 0 || size > 100) throw new ApiError('考试成绩分页参数无效');
    const params = { stage_id: stage, page: current, per_page: size };
    for (const [key, value] of [['grade_id', gradeId], ['subject_id', subjectId]]) {
      if (value === '' || value === null || value === undefined) continue;
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new ApiError(`${key} 参数无效`);
      params[key] = parsed;
    }
    const datePattern = /^\d{4}-\d{2}-\d{2}$/;
    const validDate = value => !value || (datePattern.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value);
    if (!validDate(startDate) || !validDate(endDate) || (startDate && endDate && startDate > endDate)) throw new ApiError('考试成绩日期范围无效');
    if (startDate) params.start_date = startDate;
    if (endDate) params.end_date = endDate;
    const data = await this.client.request('/exam/score/list/', { params });
    const result = data?.data && !Array.isArray(data.data) ? data.data : data;
    if (!result || !Array.isArray(result.exam_list)) throw new ApiError('考试成绩列表响应格式不符合预期');
    const examIds = new Set();
    for (const exam of result.exam_list) {
      const examId = Number(exam?.exam_id);
      if (!Number.isSafeInteger(examId) || examId <= 0 || examIds.has(examId) || !Array.isArray(exam.subject_list)) throw new ApiError('考试成绩列表字段无效');
      examIds.add(examId);
      const subjectIds = new Set();
      for (const subject of exam.subject_list) {
        const subjectId = Number(subject?.exam_subject_id);
        if (!Number.isSafeInteger(subjectId) || subjectId <= 0 || subjectIds.has(subjectId)) throw new ApiError('考试科目列表字段无效');
        subjectIds.add(subjectId);
      }
    }
    this.examScores = result.exam_list;
    this.examScoreMeta = { page: Number(result.cur_page) || current, perPage: Number(result.per_page) || size, total: Number(result.total_count) || 0, totalPage: Number(result.total_page) || 0 };
    return this.examScores;
  }

  async loadExamScoreClasses({ venuePlanId } = {}) {
    const id = Number(venuePlanId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('读取考试统计缺少有效考场方案');
    const loadClassType = async classType => {
      const data = await this.client.request('/exam/score/venue_plan_cls/', { params: { venue_plan_id: id, class_type: classType } });
      const rows = data && Object.hasOwn(data, 'data') ? data.data : data;
      if (!Array.isArray(rows)) throw new ApiError('考试统计班级列表响应格式不符合预期');
      const seen = new Set();
      return rows.map(row => {
        const classId = Number(row?.class_id);
        if (!Number.isSafeInteger(classId) || classId <= 0 || seen.has(classId)) throw new ApiError('考试统计班级列表字段无效');
        seen.add(classId);
        return { id: classId, name: String(row.class_name || `班级 ${classId}`) };
      });
    };
    const [admin, teaching] = await Promise.all([loadClassType(1), loadClassType(3)]);
    this.examScoreClasses = { admin, teaching };
    return this.examScoreClasses;
  }

  async loadExamScoreAdminClassesForExport({ examId, examSubjectId, venuePlanId } = {}) {
    const exam = currentExamId(examId, '考试');
    const subject = currentExamId(examSubjectId, '考试科目');
    const venue = currentExamId(venuePlanId, '考场方案');
    const data = await this.client.request('/exam/score/make_admin_cls_list/', { params: { exam_id: exam } });
    const rows = checkedArray(data, 'cls_list', '全科成绩行政班');
    const seen = new Set();
    const classes = rows.map(row => {
      const id = currentExamId(row?.cls_id, '行政班');
      if (seen.has(id)) throw new ApiError('全科成绩行政班重复');
      seen.add(id);
      return { id, name: String(row.cls_name || `班级 ${id}`), studentCount: Math.max(0, Number(row.stu_num) || 0) };
    });
    const source = Object.freeze({ examId: exam, examSubjectId: subject, venuePlanId: venue, classes: Object.freeze(classes) });
    this.examScoreAdminClassSources.add(source);
    return source;
  }

  async loadExamScoreAllSubjects(source, classIds = []) {
    if (!source || !this.examScoreAdminClassSources.has(source)) throw new ApiError('请从当前考试成绩导出流程选择范围');
    const selected = [...new Set(classIds.map(Number))];
    if (!selected.length || selected.some(id => !source.classes.some(row => row.id === id))) throw new ApiError('请选择当前考试的行政班');
    const data = await this.client.request('/exam/score/stu_subject_score/', { params: {
      exam_subject_id: source.examSubjectId, venue_plan_id: source.venuePlanId, class_ids: selected.join('|'),
    } });
    if (!Array.isArray(data)) throw new ApiError('全科成绩响应格式不符合预期');
    const classMap = new Map(source.classes.map(row => [row.id, row]));
    const returned = new Map();
    const subjectNames = new Map();
    for (const item of data) {
      const classId = currentExamId(item?.cls_id, '全科成绩行政班');
      if (!selected.includes(classId) || returned.has(classId) || !Array.isArray(item.stu_list)) throw new ApiError('全科成绩包含所选范围外、重复或无效的班级');
      const students = new Set();
      const rows = item.stu_list.map(student => {
        const studentId = currentExamId(student?.stu_id, '学生');
        if (students.has(studentId) || !Array.isArray(student.subject_list)) throw new ApiError('全科成绩学生行无效');
        students.add(studentId);
        const scores = new Map();
        for (const subject of student.subject_list) {
          const subjectId = currentExamId(subject?.subject_id, '学科');
          if (scores.has(subjectId)) throw new ApiError('学生全科成绩包含重复学科');
          scores.set(subjectId, subject.score == null || subject.score === '' ? null : examScoreNumber(subject.score));
          if (scores.get(subjectId) === null && subject.score != null && subject.score !== '') throw new ApiError('学生全科成绩分数无效');
          if (!subjectNames.has(subjectId)) subjectNames.set(subjectId, String(subject.subject_name || `学科 ${subjectId}`));
        }
        return { studentId, name: String(student.stu_name || ''), examNo: String(student.exam_no ?? ''), total: student.score == null || student.score === '' ? null : examScoreNumber(student.score), scores };
      });
      returned.set(classId, { class: classMap.get(classId), rows });
    }
    return { source, classes: selected.map(id => returned.get(id) || { class: classMap.get(id), rows: [] }), subjects: [...subjectNames].map(([id, name]) => ({ id, name })) };
  }

  async loadExamScoreReport({ examSubjectId, venuePlanId, classIds = [], tab = 'distribution' } = {}) {
    const subject = Number(examSubjectId), venue = Number(venuePlanId);
    const classes = [...new Set(classIds.map(Number))];
    if (![subject, venue].every(value => Number.isSafeInteger(value) && value > 0) || !classes.length || classes.some(value => !Number.isSafeInteger(value) || value <= 0)) throw new ApiError('读取考试统计缺少有效科目、考场方案或班级');
    const route = new Map([
      ['distribution', '/exam/score/class_score/'], ['questions', '/exam/score/question_score_rate/'],
      ['knowledge', '/exam/score/knowledge_score_rate/'], ['students', '/exam/score/student_score/'],
    ]).get(tab);
    if (!route) throw new ApiError('未知考试统计类型');
    const data = await this.client.request(route, { params: { exam_subject_id: subject, venue_plan_id: venue, class_ids: classes.join('|') } });
    const result = data?.data && !Array.isArray(data.data) ? data.data : data;
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new ApiError('考试统计响应格式不符合预期');
    let report;
    if (tab === 'distribution') {
      if (!Array.isArray(result.cls_list)) throw new ApiError('考试班级分布缺少 cls_list');
      const seen = new Set();
      const rows = result.cls_list.map(row => {
        const classId = Number(row?.class_id);
        if (!Number.isSafeInteger(classId) || classId <= 0 || seen.has(classId) || !Array.isArray(row.score_list)) throw new ApiError('考试班级分布行字段无效');
        seen.add(classId);
        return { classId, className: String(row.class_name || ''), bands: row.score_list.map(value => value === null || value === '' ? null : Number.isFinite(Number(value)) ? Number(value) : null) };
      });
      report = { tab, studentCount: Number(result.stu_num) || 0, average: result.avg_score ?? null, median: result.mid_score ?? null, rows };
    } else if (tab === 'questions') {
      if (!Array.isArray(result.q_list)) throw new ApiError('题目得分率缺少 q_list');
      const seen = new Set();
      const rows = result.q_list.map(row => {
        const id = Number(row?.q_id);
        if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) throw new ApiError('题目得分率行字段无效');
        seen.add(id);
        return { id, no: row.q_no ?? null, type: String(row.q_type_name || ''), score: row.score ?? null, average: row.avg_score ?? null, rate: row.score_rate ?? null };
      });
      report = { tab, averageRate: result.avg_score ?? null, lowestRate: result.low_score ?? null, lowestQuestionNo: result.low_score_q_no ?? null, rows };
    } else if (tab === 'knowledge') {
      if (!Array.isArray(result.k_list)) throw new ApiError('知识点掌握率缺少 k_list');
      const seen = new Set();
      const rows = result.k_list.map(row => {
        const id = Number(row?.k_id);
        if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) throw new ApiError('知识点掌握率行字段无效');
        seen.add(id);
        return { id, name: String(row.k_name || ''), rate: row.score_rate ?? null };
      });
      report = { tab, averageRate: result.cls_avg_score ?? null, below70: result.lt_70 ?? null, above85: result.gt_85 ?? null, rows };
    } else {
      const roster = Array.isArray(result.stu_list) ? result.stu_list : checkedArray(result, 'cls_list', '考试学生成绩');
      const seen = new Set();
      const rows = roster.map(row => {
        const id = Number(row?.stu_id), classId = Number(row?.class_id);
        if (![id, classId].every(value => Number.isSafeInteger(value) && value > 0) || seen.has(id)) throw new ApiError('考试学生成绩行字段无效');
        seen.add(id);
        const absent = row.is_absent === true;
        return {
          id, classId, className: String(row.class_name || ''), name: String(row.stu_name || ''), examNo: String(row.exam_no ?? ''),
          total: absent ? null : examScoreNumber(row.stu_score), absent,
          classRank: examScoreNumber(row.cls_rank), gradeRank: examScoreNumber(row.grade_rank),
        };
      });
      report = { tab, examSubjectId: subject, venuePlanId: venue, rows, average: examScoreNumber(result.cls_avg_score), highest: examScoreNumber(result.high_score), notPassCount: examScoreNumber(result.not_pass_num) };
    }
    this.examScoreReport = report;
    return report;
  }

  async loadExamScoreStudentDetail(report, student) {
    if (!report || report !== this.examScoreReport || report.tab !== 'students' || !student || !report.rows.includes(student)) throw new ApiError('请从当前考试成绩名单选择学生');
    const data = await this.client.request('/exam/score/student_score_detail/', { params: {
      exam_subject_id: report.examSubjectId, venue_plan_id: report.venuePlanId, stu_id: student.id,
    } });
    const result = data?.data && !Array.isArray(data.data) ? data.data : data;
    const seen = new Set();
    return checkedArray(result, 'q_list', '考试学生逐题成绩').map(question => {
      const id = Number(question?.q_id);
      if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) throw new ApiError('考试学生逐题成绩行字段无效');
      seen.add(id);
      const scores = Array.isArray(question.stu_score) ? question.stu_score : [question.stu_score];
      const parts = Array.isArray(question.ask_list) ? question.ask_list : Array.isArray(question.part_list) ? question.part_list : [];
      const partScores = (parts.length ? parts.map((_, index) => scores[index]) : scores.length ? scores : [null]).map(examScoreNumber);
      const initial = Array.isArray(question.init_score) ? question.init_score.map(examScoreNumber) : [];
      const correction = question.correct && typeof question.correct === 'object' ? question.correct : {};
      return {
        id, no: examScoreNumber(question.q_no), type: String(question.q_type_name || ''), fullScore: examScoreNumber(question.score),
        partScores, partFullScores: parts.map(part => examScoreNumber(part?.score ?? part?.full_score)),
        total: partScores.every(Number.isFinite) ? Number(partScores.reduce((sum, score) => sum + score, 0).toFixed(6)) : null,
        initialScore: initial.length && initial.every(Number.isFinite) ? Number(initial.reduce((sum, score) => sum + score, 0).toFixed(6)) : examScoreNumber(question.init_score),
        model: String(correction.model || ''), firstTeacher: String(correction.first_correct_tea_name || ''), firstTime: String(correction.first_correct_time || ''),
        lastTeacher: String(correction.update_tea_name || ''), lastTime: String(correction.update_time || ''), comment: String(correction.comment || ''),
      };
    });
  }

  async changeExamCorrector({ examId, classId } = {}) {
    return this.assignExamCorrector({ examId, classId, teacherId: this.client.uid });
  }

  async loadExamCorrectorTeachers() {
    const data = await this.client.request('/tea/test/common/school/tea/list/');
    const grades = checkedArray(data, 'grade_list', '教师列表');
    return grades.map(grade => ({
      id: Number(grade.grade_id) || 0,
      name: String(grade.grade_name || ''),
      teachers: Array.isArray(grade.tea_list) ? grade.tea_list.map(teacher => ({
        id: Number(teacher.tea_id) || 0,
        name: String(teacher.tea_name || ''),
      })).filter(teacher => teacher.id > 0) : [],
    })).filter(grade => grade.teachers.length);
  }

  async assignExamCorrector({ examId, classId, teacherId } = {}) {
    if (this.examCorrectorWriteUncertain) throw new ApiError('上次更换批改人结果未知，请到网页核对后再继续');
    const id = Number(examId) || 0, clsId = Number(classId) || 0, teaId = Number(teacherId) || 0;
    if (!id || !clsId || !teaId) throw new ApiError('指派批改人缺少考试、班级或教师 ID');
    const key = `${id}:${clsId}`;
    if (this.examCorrectorChangedClasses.has(key) || this.examCorrectorPendingVerification.has(key)) throw new ApiError('该考试班级已有批改人变更请求，请刷新列表核对后再操作');
    try {
      const data = await this.client.request('/tea/test/v2/change_correct/', { body: { exam_id: id, cls_list: [{ cls_id: clsId, teacher_id: teaId }] }, writeIntent: true });
      this.examCorrectorChangedClasses.add(key);
      this.examCorrectorPendingVerification.add(key);
      this.examCorrectorTargets.set(key, teaId);
      return data;
    } catch (error) {
      if (error?.uncertain) this.examCorrectorWriteUncertain = true;
      throw error;
    }
  }

  verifyExamCorrector({ examId, classId, teacherId } = {}) {
    const key = `${Number(examId) || 0}:${Number(classId) || 0}`;
    const rows = Array.isArray(this.exams) ? this.exams : [];
    const exam = rows.find(item => Number(item.exam_id ?? item.id) === Number(examId));
    const cls = exam?.correct_info?.find(item => Number(item.cls_id ?? item.class_id) === Number(classId));
    const actual = Number(cls?.teacher_id ?? cls?.tea_id ?? cls?.correct_teacher_id) || 0;
    if (actual !== Number(teacherId)) return false;
    this.examCorrectorPendingVerification.delete(key);
    this.examCorrectorTargets.delete(key);
    this.examCorrectorChangedClasses.delete(key);
    return true;
  }

  verifyPendingExamCorrectors() {
    for (const key of this.examCorrectorPendingVerification) {
      const [examId, classId] = key.split(':').map(Number);
      this.verifyExamCorrector({ examId, classId, teacherId: this.examCorrectorTargets.get(key) });
    }
    return this.examCorrectorPendingVerification.size;
  }

  async loadExamPublishInfo(examId) {
    const id = Number(examId) || 0;
    if (!id) throw new ApiError('查看考试发布信息缺少考试 ID');
    const data = await this.client.request('/tea/test/v2/exam/info/', { params: { tea_exam_id: id } });
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ApiError('考试发布信息响应格式不符合预期');
    return data;
  }

  // 发布：网页 sendTask/sendExam 都是 {object_id, object_type, send_type}；
  // 作业 object_type 1、考试 2；send_type 1 定时、2 立即。
  async publishObject({ objectId, objectType, sendType }) {
    if (!objectId) throw new ApiError('发布缺少资源 ID');
    if (![1, 2].includes(Number(objectType))) throw new ApiError('发布对象类型需为 1 作业 / 2 考试');
    if (![1, 2].includes(Number(sendType))) throw new ApiError('发布方式需为 1 定时 / 2 立即');
    return this.client.request('/tea/test/common/send/teaching/object/info/', { body: { object_id: objectId, object_type: Number(objectType), send_type: Number(sendType) } });
  }

  async publishTask({ taskId, sendType }) {
    return this.publishObject({ objectId: taskId, objectType: 1, sendType });
  }

  async publishExam({ examId, sendType }) {
    return this.publishObject({ objectId: examId, objectType: 2, sendType });
  }

  // 催交仅对已发布且未交齐的作业显示（send_status=1 且 stu_num < total_num）。
  async urgeTask({ classId, taskId, taskName, taskType }) {
    if (!classId || !taskId) throw new ApiError('催交缺少班级或作业 ID');
    return this.client.request('/tea/test/homework_reminder/', { body: { class_id: classId, task_id: taskId, task_name: taskName || '', task_type: taskType ?? 1 } });
  }

  // 删除资源：作业 object_type 4 并带 cls_ids，考试 object_type 5 只带 cls_id。
  async deleteTask({ taskId, classId, clsIds = [] }) {
    if (!taskId) throw new ApiError('请选择作业');
    return this.client.request('/tea/test/common/delete/resource/', { params: { object_id: taskId, object_type: 4, cls_id: classId || 0 }, body: { cls_ids: clsIds } });
  }

  async deleteExam({ examId, classId = 0 }) {
    if (!examId) throw new ApiError('请选择考试');
    return this.client.request('/tea/test/common/delete/resource/', { params: { object_id: examId, object_type: 5, cls_id: classId || 0 }, body: {} });
  }

  // 移动：作业 object_type 2、考试 3；type 1 移动（网页 dialogConfirm 固定 type 1）。
  async moveObject({ objectId, objectType, catalogIds, type = 1 }) {
    if (!objectId) throw new ApiError('移动缺少资源 ID');
    if (!Array.isArray(catalogIds) || !catalogIds.length) throw new ApiError('请选择目标章节');
    return this.client.request('/tea/test/common/move/object/info/', { body: { object_id: objectId, object_type: Number(objectType), catalog_ids: catalogIds.map(Number).filter(id => id > 0), type: Number(type) } });
  }

  // ===== 作业 / 考试结果与批改列表（object_type 1 作业 / 2 考试） =====

  async loadObjectResultClasses({ objectId, objectType }) {
    if (!objectId) throw new ApiError('查看结果缺少资源 ID');
    const data = await this.client.request('/tea/test/teaching/object/class/list/', { params: { object_id: objectId, object_type: objectType } });
    if (!Array.isArray(data)) throw new ApiError('结果班级响应格式不符合预期');
    return data;
  }

  async loadExamCorrectionClasses(examId) {
    const id = Number(examId) || 0;
    if (!id) throw new ApiError('考试批改班级查询缺少考试 ID');
    const data = await this.client.request('/tea/test/v2/get_exam_cls/', { params: { exam_id: id } });
    return checkedArray(data, 'cls_list', '考试批改班级');
  }

  async loadObjectResults({ objectId, objectType, classId }) {
    if (!objectId) throw new ApiError('查看结果缺少资源 ID');
    if (!classId) throw new ApiError('查看结果缺少班级');
    const data = await this.client.request('/tea/test/teaching/object/result/', { params: { object_id: objectId, object_type: objectType, class_id: classId } });
    if (!data || !Array.isArray(data.stu_list)) throw new ApiError('结果响应格式不符合预期');
    return data;
  }

  async loadObjectQuestions({ objectId, objectType, classId }) {
    if (!objectId) throw new ApiError('查看题目结果缺少资源 ID');
    const data = await this.client.request('/tea/test/teaching/object/question/list/', { params: { object_id: objectId, object_type: objectType, class_id: classId || 0 } });
    if (!data || !Array.isArray(data.q_list)) throw new ApiError('题目结果响应格式不符合预期');
    return data;
  }

  // ===== 作业 / 考试创建编辑（网页 make_task / exam_make 的 dataSave） =====

  // 题目小问：网页 addTask 用 RS_GET_QUESTION(ids) 取 ask_list，只有习题（type 1）需要。
  async loadQuestionAskLists(ids = []) {
    const questionIds = (ids || []).map(Number).filter(id => id > 0);
    if (!questionIds.length) return [];
    const data = await this.client.request('/rs/get_question/', { body: { ids: questionIds } });
    if (!Array.isArray(data)) throw new ApiError('题目详情响应格式不符合预期');
    return data;
  }

  async loadQuestionReplacementCandidates({ questionId, catalogId, excludeQuestionIds } = {}) {
    const qId = Number(questionId), chapterId = Number(catalogId);
    if (!Number.isSafeInteger(qId) || qId <= 0 || !Number.isSafeInteger(chapterId) || chapterId <= 0) throw new ApiError('替换题目缺少有效题目或章节 ID');
    if (!Array.isArray(excludeQuestionIds)) throw new ApiError('替换题目缺少已选题目列表');
    const excluded = [...new Set(excludeQuestionIds.map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
    if (!excluded.includes(qId)) excluded.push(qId);
    const data = await this.client.request('/tea/test/no_pad/change_question_preview/', { body: { q_id: qId, catalog_id: chapterId, exclude_q_ids: excluded } });
    if (!Array.isArray(data?.resource_list)) throw new ApiError('替换题目候选响应格式不符合预期');
    return data.resource_list.map(item => {
      const id = Number(item?.id);
      if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('替换题目候选缺少有效题目 ID');
      if (excluded.includes(id)) throw new ApiError('替换题目候选包含已选题目，拒绝展示');
      return { ...item, id };
    });
  }

  // 保存作业：POST /tea/test/teaching/create/update/task/info/。
  // web dataSave：毫秒时间戳除以 1000；resource_list 只留 resource_id/resource_type/ask_list，
  // 小问去掉 fill_num/score_status/showDetail；未开启分值设置时清空 score/fill_score。
  async saveTask(entry = {}) {
    const name = String(entry.name || '').trim();
    if (!entry.catalogId) throw new ApiError('请选择目录');
    if (!name || [...name].length > 40) throw new ApiError('请输入作业名称，不超过 40 个字');
    if (!entry.startTime) throw new ApiError('请选择发布时间');
    if (!entry.endTime) throw new ApiError('请选择截止时间');
    const startMs = Date.parse(String(entry.startTime).replace(/-/g, '/'));
    const endMs = Date.parse(String(entry.endTime).replace(/-/g, '/'));
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) throw new ApiError('时间格式应为 YYYY-MM-DD HH:mm');
    if (endMs <= startMs) throw new ApiError('截止时间不能小于等于发布时间');
    const answerOpenType = Number(entry.answerOpenType ?? 1);
    if (answerOpenType === 3 && !entry.answerOpenTime) throw new ApiError('请设置答案开放时间');
    const clsIds = (entry.clsIds || []).map(Number).filter(id => id > 0);
    const groupList = entry.groupList || [];
    const stuList = entry.stuList || [];
    if (!clsIds.length && !groupList.length && !stuList.length) throw new ApiError('请选择作业接收对象');
    const scoreSet = Number(entry.scoreSet) === 1 ? 1 : 0;
    const resources = entry.resources || [];
    if (!resources.length) throw new ApiError('作业内容不能为空');
    if (scoreSet) {
      const missing = resources.some(item => Number(item.resource_type) === 1
        && (item.ask_list || []).some(ask => !Number(ask.score)));
      if (missing) throw new ApiError('请输入题目分值');
    }
    const standardSet = Number(entry.standardSet) === 1 ? 1 : 0;
    const standardValue = Number(entry.standardValue) || 0;
    const standardReward = Number(entry.standardReward) || 0;
    if (standardSet && (!standardValue || standardValue > 100)) throw new ApiError('作业达标率设置有误');
    if (standardSet && (!standardReward || standardReward > 100)) throw new ApiError('作业达标奖励设置有误');
    const body = {
      name,
      share_type: Number(entry.shareType) || 1,
      receive_type: Number(entry.receiveType) || 1,
      select_class_list: entry.selectClassList || [],
      cls_ids: clsIds,
      group_list: groupList,
      stu_list: stuList,
      start_time: Math.floor(startMs / 1000),
      end_time: Math.floor(endMs / 1000),
      answer_open_type: answerOpenType,
      // 网页 type 4 手动推送用 -1，type 3 用自填分钟，其余 0。
      answer_open_time: answerOpenType === 4 ? -1 : answerOpenType === 3 ? Number(entry.answerOpenTime) || 0 : 0,
      score_show_type: Number(entry.scoreShowType) || 1,
      standard_set: standardSet,
      standard_value: standardSet ? standardValue : 0,
      standard_reward: standardSet ? standardReward : 0,
      correct_type: Number(entry.correctType) || 1,
      demand: String(entry.demand || '').trim(),
      resource_list: resources.map(item => ({
        resource_id: Number(item.resource_id) || 0,
        resource_type: Number(item.resource_type) || 1,
        ask_list: (item.ask_list || []).map(ask => ({
          ask_id: Number(ask.ask_id ?? ask.id) || 0,
          score: scoreSet ? (ask.score === '' || ask.score === undefined ? '' : Number(ask.score)) : '',
          fill_score: scoreSet && ask.score_status ? (ask.fill_score || []) : [],
        })),
      })),
      tea_rs_id: Number(entry.teaRsId) || 0,
      old_catalog_id: Number(entry.oldCatalogId || entry.catalogId) || 0,
      catalog_id: Number(entry.catalogId),
      score_set: scoreSet,
      task_type: Number(entry.taskType) || 1,
    };
    return this.client.request('/tea/test/teaching/create/update/task/info/', { body });
  }

  // 保存考试：POST /tea/test/teaching/create/update/exam/info/。
  // web saveSure：开始/结束时间由 exam_date + 开始时刻 + 时长换算成秒；
  // group_list 项 {name,desc,question_list:[{id,ask_id,score,fill_score}]}。
  async saveExam(entry = {}) {
    const name = String(entry.name || '').trim();
    if (!name || [...name].length > 40) throw new ApiError('请输入考试名称，不超过 40 个字');
    if (!entry.examDate) throw new ApiError('请选择考试日期');
    const duration = Number(entry.duration);
    if (!duration) throw new ApiError('请输入考试时长');
    if (duration > 720) throw new ApiError('考试时长不能大于 12 个小时');
    const receiveClass = (entry.receiveClass || []).map(Number).filter(id => id > 0);
    if (!receiveClass.length) throw new ApiError('请选择参与班级');
    const catalogIds = (entry.catalogIds || []).map(Number).filter(id => id > 0);
    if (!catalogIds.length) throw new ApiError('请关联章节');
    const answerOpenType = Number(entry.answerOpenType ?? 1);
    if (answerOpenType === 3 && !entry.answerOpenTime) throw new ApiError('请输入答案开放时间');
    const groups = (entry.groups || []).filter(group => (group.question_list || []).length);
    if (!groups.length) throw new ApiError('请添加题目');
    const missingScore = groups.some(group => group.question_list.some(q => (q.ask_list || []).some(ask => !Number(ask.score))));
    if (missingScore) throw new ApiError('请输入题目分值');
    const standardSet = Number(entry.standardSet) === 1 ? 1 : 0;
    const standardValue = Number(entry.standardValue) || 0;
    const standardReward = Number(entry.standardReward) || 0;
    if (standardSet && !standardValue) throw new ApiError('考试达标分数设置有误');
    if (standardSet && !standardReward) throw new ApiError('请输入考试达标后奖励分数');
    const base = Date.parse(`${entry.examDate} ${entry.startTime || '00:00'}`.replace(/-/g, '/'));
    if (!Number.isFinite(base)) throw new ApiError('考试日期或开始时间格式有误');
    const startSeconds = Math.floor(base / 1000);
    const body = {
      id: Number(entry.teaExamId) || 0,
      tea_rs_id: Number(entry.teaExamId) || 0,
      catalog_ids: catalogIds,
      name,
      share_type: Number(entry.shareType) || 1,
      receive_class: receiveClass,
      exam_date: entry.examDate,
      duration,
      start_time: startSeconds,
      end_time: startSeconds + duration * 60,
      answer_open_type: answerOpenType,
      // 网页 type 4 手动推送用 -1，type 3 用自填分钟，其余 0。
      answer_open_time: answerOpenType === 4 ? -1 : answerOpenType === 3 ? Number(entry.answerOpenTime) || 0 : 0,
      score_show_type: Number(entry.scoreShowType) || 1,
      standard_set: standardSet,
      standard_value: standardSet ? standardValue : 0,
      standard_reward: standardSet ? standardReward : 0,
      correct_type: Number(entry.correctType) || 1,
      group_list: groups.map(group => ({
        name: group.name || '',
        desc: group.desc || '',
        question_list: group.question_list.flatMap(q => (q.ask_list || []).map(ask => ({
          id: Number(q.id) || 0,
          ask_id: Number(ask.ask_id ?? ask.id) || 0,
          score: ask.score === '' || ask.score === undefined ? '' : Number(ask.score),
          fill_score: ask.score_status ? (ask.fill_score || []) : [],
        }))),
      })),
    };
    return this.client.request('/tea/test/teaching/create/update/exam/info/', { body });
  }

  // 批改列表只读视图：作业 pageType 2，考试 pageType 3（网页阅卷页）。
  async loadTaskCorrection({ taskId, receiveType = 0, classId = 0 } = {}) {
    if (!taskId) throw new ApiError('请选择作业');
    const data = await this.client.request('/tea/test/teaching/task/correction/', { params: { tea_task_id: taskId, receive_type: receiveType, receive_class_id: classId } });
    return data && typeof data === 'object' ? data : {};
  }

  async loadExamCorrection({ examId, classId = 0 } = {}) {
    if (!examId) throw new ApiError('请选择考试');
    const data = await this.client.request('/tea/test/teaching/exam/correction/', { params: { tea_exam_id: examId, receive_class_id: classId } });
    return data && typeof data === 'object' ? data : {};
  }

  async loadCorrectionQuestion({ kind, taskId, examId, question, ask, classId, receiveType = 1, type = 0 } = {}) {
    if (!question?.q_id || !ask?.ask_id || !Number(classId)) throw new ApiError('批改作答查询缺少题目、小问或班级 ID');
    const params = {
      q_id: Number(question.q_id), q_no: question.q_no ?? '', ask_id: Number(ask.ask_id),
      receive_class_id: Number(classId), type: Number(type) || 0,
    };
    let path;
    if (kind === 'task') {
      if (!Number(taskId)) throw new ApiError('批改作答查询缺少作业 ID');
      path = '/tea/test/teaching/task/correction/question/';
      params.tea_task_id = Number(taskId);
      params.receive_type = Number(receiveType) || 0;
    } else if (kind === 'exam') {
      if (!Number(examId)) throw new ApiError('批改作答查询缺少考试 ID');
      path = '/tea/test/teaching/exam/correction/question/';
      params.tea_exam_id = Number(examId);
    } else throw new ApiError('未知批改对象类型');
    const data = await this.client.request(path, { params });
    if (!data || !Array.isArray(data.ask_list)) throw new ApiError('学生作答响应格式不符合预期');
    return data;
  }

  async loadAiCorrectionRecords({ objectType, objectIds, classId = 0 } = {}) {
    const ids = (Array.isArray(objectIds) ? objectIds : [objectIds]).map(Number).filter(id => id > 0);
    if (!ids.length || ![1, 2].includes(Number(objectType))) throw new ApiError('AI 批改记录查询缺少有效对象类型或 ID');
    const data = await this.client.request('/tea/test/teaching/correction/ai/record/', { params: {
      object_type: Number(objectType), object_id: ids.join('|'), class_id: Number(classId) || 0,
    } });
    if (!Array.isArray(data)) throw new ApiError('AI 批改记录响应格式不符合预期');
    return data;
  }

  async loadAiCorrectionDetail(taskDetailId) {
    const id = Number(taskDetailId) || 0;
    if (!id) throw new ApiError('AI 批改详情缺少 task_detail_id');
    const data = await this.client.request('/tea/test/teaching/correction/ai/detail/', { params: { task_detail_id: id } });
    if (!data || typeof data !== 'object' || !Array.isArray(data.result)) throw new ApiError('AI 批改详情响应缺少 result');
    return data.result;
  }

  async saveAiCorrectionDetail(taskDetailId, item) {
    const id = Number(taskDetailId) || 0;
    const title = String(item?.title || '');
    if (!id || !title || !item || typeof item !== 'object' || Array.isArray(item)) throw new ApiError('AI 批改保存缺少详情 ID 或结果项');
    if (this.aiCorrectionWriteUncertain) throw new ApiError('上次 AI 批改保存结果未知，请到网页核对后再继续');
    const key = `${id}:${title}`;
    if (this.aiCorrectionSavedDetails.has(key)) throw new ApiError('该 AI 批改项已提交，请重新读取并核对');
    if (this.aiCorrectionWriteInFlight.has(key)) throw new ApiError('该 AI 批改项正在提交，请勿重复确认');
    const source = { ...item };
    const body = { task_detail_id: id, title, content: [], other: {} };
    if (title === '综合评价' || title === '作文润色') {
      delete source.title;
      delete source.content;
      body.other = source;
    } else {
      delete source.other;
      if (!Array.isArray(source.content)) throw new ApiError('AI 批改项缺少 content，不能安全保存');
      body.content = source.content;
    }
    this.aiCorrectionWriteInFlight.add(key);
    try {
      const data = await this.client.request('/tea/test/teaching/correction/ai/detail/save/', { body, writeIntent: true });
      this.aiCorrectionSavedDetails.add(key);
      return data;
    } catch (error) {
      if (error?.uncertain) this.aiCorrectionWriteUncertain = true;
      throw error;
    } finally {
      this.aiCorrectionWriteInFlight.delete(key);
    }
  }

  async submitAiCorrectionStudent({ objectType, objectId, subjectId, classId = 0, stageId, question, ask, student, standardId, questionTypeId } = {}) {
    if (this.aiCorrectionWriteUncertain) throw new ApiError('上次 AI 批改结果未知，请到网页核对后再继续');
    const type = Number(objectType), id = Number(objectId), subject = Number(subjectId), stage = Number(stageId);
    const qId = Number(question?.q_id), askId = Number(ask?.ask_id), stuId = Number(student?.stu_id), detailId = Number(student?.detail_id);
    const standard = Number(standardId), qType = Number(questionTypeId);
    if (![1, 2].includes(type) || ![id, subject, stage, qId, askId, stuId, detailId, standard, qType].every(value => Number.isSafeInteger(value) && value > 0)) throw new ApiError('AI 批改缺少有效对象、题目、小问、学生明细、标准或题型');
    if (Number(student?.correct_status) !== 2 && Number(student?.current_status) !== 2) throw new ApiError('当前学生作答不是网页标记的待审状态');
    const key = [type, id, Number(classId) || 0, qId, askId, stuId, detailId].join(':');
    if (this.aiCorrectionSubmittedStudents.has(key)) throw new ApiError('该学生题目已提交 AI 批改，请重新读取并核对');
    if (this.aiCorrectionWriteInFlight.has(key)) throw new ApiError('该学生题目 AI 批改正在提交，请勿重复确认');
    const body = {
      subject_id: subject, object_id: id, object_type: type,
      q_list: [{ q_id: qId, ask_id: askId, stu_list: [{ stu_id: stuId, detail_id: detailId }], std_id: standard, q_type_id: qType }],
      class_id: Number(classId) || 0, stage_id: stage,
    };
    this.aiCorrectionWriteInFlight.add(key);
    try {
      const result = await this.client.request('/tea/test/teaching/correction/ai/submit/', { body, writeIntent: true });
      this.aiCorrectionSubmittedStudents.add(key);
      return result;
    } catch (error) {
      if (error?.uncertain) this.aiCorrectionWriteUncertain = true;
      throw error;
    } finally {
      this.aiCorrectionWriteInFlight.delete(key);
    }
  }

  async submitAiCorrectionBatch({ objectType, objectId, subjectId, classId = 0, stageId, questions } = {}) {
    if (this.aiCorrectionWriteUncertain) throw new ApiError('上次 AI 批改结果未知，请到网页核对后再继续');
    const type = Number(objectType), id = Number(objectId), subject = Number(subjectId), stage = Number(stageId);
    if (![1, 2].includes(type) || ![id, subject, stage].every(value => Number.isSafeInteger(value) && value > 0) || !Array.isArray(questions) || !questions.length) throw new ApiError('AI 批量批改缺少有效对象或题目');
    const seenQuestions = new Set();
    const qList = questions.map(item => {
      const qId = Number(item?.question?.q_id), askId = Number(item?.ask?.ask_id), standard = Number(item?.standardId), qType = Number(item?.questionTypeId);
      const key = `${qId}:${askId}`;
      if (![qId, askId, standard, qType].every(value => Number.isSafeInteger(value) && value > 0) || seenQuestions.has(key) || !Array.isArray(item.students) || !item.students.length) throw new ApiError('AI 批量批改题目、小问、标准或学生选择无效');
      seenQuestions.add(key);
      const students = new Set();
      const stuList = item.students.map(student => {
        const stuId = Number(student?.stu_id), detailId = Number(student?.detail_id);
        if (![stuId, detailId].every(value => Number.isSafeInteger(value) && value > 0) || students.has(`${stuId}:${detailId}`) || Number(student.correct_status) !== 2 && Number(student.current_status) !== 2 || Number(student.current_status) === 3 || Number(student.current_status) === 4 || Number(student.back_status) === 1) throw new ApiError('AI 批量批改包含无效、重复、已完成或已退回学生');
        students.add(`${stuId}:${detailId}`);
        return { stu_id: stuId, detail_id: detailId };
      });
      return { q_id: qId, ask_id: askId, stu_list: stuList, std_id: standard, q_type_id: qType };
    });
    const key = `${type}:${id}:${Number(classId) || 0}:${qList.map(item => `${item.q_id}:${item.ask_id}:${item.stu_list.map(student => `${student.stu_id}:${student.detail_id}`).join(',')}`).join('|')}`;
    if (this.aiCorrectionSubmittedBatches.has(key)) throw new ApiError('该 AI 批量任务已提交，请重新读取并核对');
    if (this.aiCorrectionWriteInFlight.has(key)) throw new ApiError('该 AI 批量任务正在提交，请勿重复确认');
    this.aiCorrectionWriteInFlight.add(key);
    try {
      const result = await this.client.request('/tea/test/teaching/correction/ai/submit/', { body: {
        subject_id: subject, object_id: id, object_type: type, q_list: qList, class_id: Number(classId) || 0, stage_id: stage,
      }, writeIntent: true });
      this.aiCorrectionSubmittedBatches.add(key);
      return result;
    } catch (error) {
      if (error?.uncertain) this.aiCorrectionWriteUncertain = true;
      throw error;
    } finally {
      this.aiCorrectionWriteInFlight.delete(key);
    }
  }

  async loadAiCorrectionStandards({ subjectId, classId = 0 } = {}) {
    const subject = Number(subjectId);
    const stage = Number(await this.loadStage()) || 0;
    if (!subject || !stage) throw new ApiError('AI 批改标准查询缺少有效学段或学科');
    const data = await this.client.request('/tea/test/teaching/correction/ai/standard/', { params: {
      stage_id: stage, subject_id: subject, receive_class_id: Number(classId) || 0,
    } });
    if (!Array.isArray(data?.standard_list)) throw new ApiError('AI 批改标准响应缺少 standard_list');
    return data.standard_list.map(item => ({
      name: String(item.name || ''),
      modelList: Array.isArray(item.model_list) ? item.model_list.map(model => ({ id: model.id, name: String(model.name || '') })) : [],
    }));
  }

  async searchCustomCorrectionStandards({ name = '', qTypeId = '', subjectId = 0, stageId = 0, gradeId = 0, page = 1, pageSize = 20 } = {}) {
    const teacherId = Number(this.client.uid);
    const query = {
      name: String(name), q_type_id: String(qTypeId), subject_id: Number(subjectId) || 0,
      stage_id: Number(stageId) || 0, grade_id: Number(gradeId) || 0, type: 3,
      cur_page: Math.max(1, Number(page) || 1), per_page: Math.max(1, Math.min(100, Number(pageSize) || 20)), tea_id: teacherId,
    };
    const data = await this.client.request(`/setting_manage/aic/search_correct_standard/${encodeURIComponent(JSON.stringify(query))}`, { apiHost: 'school' });
    if (!Array.isArray(data?.standard_list)) throw new ApiError('自定义批改标准响应缺少 standard_list');
    return { standards: data.standard_list, total: Number(data.total_num) || 0, totalPage: Number(data.total_page) || 1, page: Number(data.cur_page) || 1, pageSize: Number(data.per_page) || 20 };
  }

  async loadCustomCorrectionStandardDictionaries() {
    const [questionTypes, subjects, stageGrades] = await Promise.all([
      this.client.request('/setting_manage/aic/get_q_type/', { apiHost: 'school' }),
      this.client.request('/setting_manage/aic/get_subject/', { apiHost: 'school' }),
      this.client.request('/setting_manage/aic/get_stage_grade/', { apiHost: 'school' }),
    ]);
    if (!Array.isArray(questionTypes?.q_types) || !Array.isArray(subjects?.s_list) || !Array.isArray(stageGrades?.stage_info)) throw new ApiError('自定义批改标准筛选字典响应格式不符合预期');
    return { questionTypes: questionTypes.q_types, subjects: subjects.s_list, stageGrades: stageGrades.stage_info };
  }

  async loadCustomCorrectionStandardModels(type = 2) {
    const data = await this.client.request(`/setting_manage/aic/get_model/${encodeURIComponent(JSON.stringify({ type: Number(type) || 2 }))}`, { apiHost: 'school' });
    if (!Array.isArray(data?.standard_list)) throw new ApiError('自定义批改标准模板响应缺少 standard_list');
    return data.standard_list;
  }

  async loadCustomCorrectionArticleStyles(questionTypeId) {
    const id = Number(questionTypeId);
    if (!id) throw new ApiError('读取作文评分样式缺少有效题型 ID');
    const data = await this.client.request(`/setting_manage/aic/get_article_style/${encodeURIComponent(JSON.stringify({ q_type_id: id }))}`, { apiHost: 'school' });
    if (!Array.isArray(data?.style_list)) throw new ApiError('作文评分样式响应缺少 style_list');
    return data.style_list;
  }

  async deleteCustomCorrectionStandard(id) {
    if (this.customStandardWriteUncertain) throw new ApiError('上次自定义批改标准删除结果未知，请到网页核对后再继续');
    const standardId = Number(id), userId = Number(this.client.uid);
    if (!standardId || !userId) throw new ApiError('删除自定义批改标准缺少有效标准或用户 ID');
    try {
      return await this.client.request('/setting_manage/aic/del_standard/', { apiHost: 'school', body: { ids: [standardId], user_id: userId, user_from: 2 } });
    } catch (error) {
      if (error?.uncertain) this.customStandardWriteUncertain = true;
      throw error;
    }
  }

  async editCustomCorrectionStandard(modeInfo) {
    if (this.customStandardWriteUncertain) throw new ApiError('上次自定义批改标准写入结果未知，请到网页核对后再继续');
    const info = modeInfo && typeof modeInfo === 'object' && !Array.isArray(modeInfo) ? structuredClone(modeInfo) : null;
    const userId = Number(this.client.uid);
    if (!info || !Number(info.standard_id) || !userId || !Array.isArray(info.rating_dimension) || !Array.isArray(info.stage_grade_ids) || info.stage_grade_ids.length === 0 || !String(info.name || '').trim()) throw new ApiError('标准详情缺少保存必需的原始字段，拒绝写入');
    let total = 0;
    for (const dimension of info.rating_dimension) {
      if (!String(dimension?.title || '').trim() || !String(dimension?.content || '').trim() || !/^\d+$/.test(String(dimension?.weight ?? ''))) throw new ApiError('每项评分维度必须包含名称、描述和整数权重');
      total += Number(dimension.weight);
    }
    if (!info.rating_dimension.length || total !== 100) throw new ApiError('评分维度权重总和必须为 100');
    const body = { ...info, user_id: userId, user_from: 2, school_id: Number(this.client.schoolId) || 0, standard_id: Number(info.standard_id) };
    this.customStandardWriteUncertain = true;
    try {
      const result = await this.client.request('/setting_manage/aic/edit_standard/', { apiHost: 'school', body });
      return result;
    } catch (error) {
      if (!error?.uncertain) this.customStandardWriteUncertain = false;
      throw error;
    }
  }

  async loadCustomCorrectionStandard(id) {
    const standardId = Number(id);
    if (!standardId) throw new ApiError('读取自定义批改标准缺少有效 ID');
    const data = await this.client.request(`/setting_manage/aic/preview_standard/${encodeURIComponent(JSON.stringify({ id: standardId }))}`, { apiHost: 'school' });
    if (!data || typeof data !== 'object' || !Array.isArray(data.correct_res)) throw new ApiError('自定义批改标准详情响应缺少 correct_res');
    return data;
  }

  async loadAiCorrectionQuestions({ objectType, objectId, receiveType = 0, classId = 0, completeList = [0, 1] } = {}) {
    const type = Number(objectType);
    const id = Number(objectId);
    const stage = Number(await this.loadStage()) || 0;
    if (![1, 2].includes(type) || !id || !stage) throw new ApiError('AI 批改候选查询缺少有效学段、对象类型或 ID');
    if (!Array.isArray(completeList) || completeList.some(value => ![0, 1, 2].includes(Number(value)))) throw new ApiError('AI 批改状态筛选无效');
    const data = await this.client.request('/tea/test/teaching/correction/ai/q_list/', { body: {
      stage_id: stage, object_type: type, object_id: id, complete_list: completeList.map(Number),
      receive_type: Number(receiveType) || 0, receive_class_id: Number(classId) || 0,
    } });
    if (!Array.isArray(data?.q_list) || !Array.isArray(data?.standard_list)) throw new ApiError('AI 批改候选响应缺少 q_list 或 standard_list');
    return { questions: data.q_list, standards: data.standard_list.map(item => ({ name: String(item.name || ''), modelList: Array.isArray(item.model_list) ? item.model_list.map(model => ({ id: model.id, name: String(model.name || '') })) : [] })), subjectId: data.subject_id };
  }

  async submitCorrection({ kind, taskId, examId, question, ask, student, result, score, remark = '', imageUrl = '' } = {}) {
    if (this.correctionWriteUncertain) throw new ApiError('上次批改结果未知，请到网页核对后再继续');
    const objectId = Number(kind === 'task' ? taskId : (student?.tea_exam_id || examId));
    if (!['task', 'exam'].includes(kind) || !objectId) throw new ApiError('提交批改缺少有效作业或考试 ID');
    if (!question?.q_id || !ask?.ask_id || !student?.stu_id) throw new ApiError('提交批改缺少题目、小问或学生');
    if (imageUrl && (typeof imageUrl !== 'string' || !/^https:\/\/file\.5gzhike\.com\//.test(imageUrl))) throw new ApiError('批注图片 URL 不可信');
    if (!Number(student.task_detail_id)) throw new ApiError('学生作答缺少 task_detail_id，不能安全提交批改');
    const verdict = Number(result);
    if (![1, 2, 3].includes(verdict)) throw new ApiError('批改结论无效');
    const originScore = Number(ask.ask_score) || 0;
    const finalScore = Number(score);
    if (!Number.isFinite(finalScore) || finalScore < 0 || (originScore > 0 ? finalScore > originScore : finalScore > 99)) throw new ApiError(originScore > 0 ? `得分需在 0 到 ${originScore} 之间` : '无分值题得分/正确率需在 0 到 99 之间');
    const answerNew = (student.answer_new || [])
      .filter(item => Number(item.r_type) === 2)
      .map(item => { const copy = { ...item }; delete copy.preview_url; return copy; });
    try {
      return await this.client.request('/tea/test/teaching/correction/submit/', { body: {
        object_id: objectId,
        object_type: kind === 'task' ? 1 : 2,
        stu_id: Number(student.stu_id),
        q_id: Number(question.q_id),
        ask_id: Number(ask.ask_id),
        result: verdict,
        score: finalScore,
        origin_score: originScore,
        task_detail_id: Number(student.task_detail_id),
        image_url: String(imageUrl || ''),
        remake: String(remark || ''),
        answer_new: answerNew,
        mark_review: Number(student.correct_status) === 2 ? 1 : 0,
      } });
    } catch (error) {
      if (error.uncertain) this.correctionWriteUncertain = true;
      throw error;
    }
  }

  async returnTaskQuestion({ taskId, student, question, ask, reason = '' } = {}) {
    if (this.correctionWriteUncertain) throw new ApiError('上次批改或退回结果未知，请到网页核对后再继续');
    if (!Number(taskId) || !Number(student?.stu_id) || !Number(question?.q_id) || !Number(ask?.ask_id)) throw new ApiError('退回缺少作业、学生、题目或小问 ID');
    try {
      return await this.client.request('/tea/test/v2/task/question/back/', { body: {
        tea_task_id: Number(taskId), stu_id: Number(student.stu_id), q_id: Number(question.q_id), ask_id: Number(ask.ask_id), mark: String(reason || ''), imgs: [],
      } });
    } catch (error) {
      if (error?.uncertain) this.correctionWriteUncertain = true;
      throw error;
    }
  }

  // 列表：网页 classAnalysis 的筛选表单。cls_id 由 UI 的 class_id 映射而来，
  // 默认 per_page 20、近 30 天，响应带回 count/num_pages 供分页控件使用。
  async loadLessonAnalyses({ gradeId = 0, clsId = 0, subjectId = 0, teaId, lessonType = -1, startDate = '', endDate = '', curPage = 1, perPage = 20, stageId } = {}) {
    if (!teaId) throw new ApiError('缺少教师 ID，无法查询课堂分析');
    const stage = stageId ?? await this.loadStage();
    const data = await this.client.request('/tea/lesson_analysis/list/', { body: { grade_id: gradeId, cls_id: clsId, subject_id: subjectId, tea_id: teaId, lesson_type: lessonType, lesson_start_date: startDate, lesson_end_date: endDate, per_page: perPage, cur_page: curPage, stage_id: stage } });
    this.lessonAnalyses = checkedArray(data, 'lesson_list', '课堂分析列表');
    const count = Number(data?.count) || 0;
    const pageSize = Number(data?.per_page) || perPage;
    this.lessonAnalysisMeta = {
      count, curPage: Number(data?.cur_page) || curPage, perPage: pageSize,
      numPages: Number(data?.num_pages) || (count ? Math.max(1, Math.ceil(count / pageSize)) : 1),
      gradeId, clsId, subjectId, teaId, lessonType, startDate, endDate, stageId: stage,
    };
    return this.lessonAnalyses;
  }

  // 筛选数据源：班级来自 study/new/class/list/v2（role 1 教师视角），含 duty 用于“全部教师”选项。
  async loadLessonAnalysisClasses() {
    const data = await this.client.request('/tea/study/new/class/list/v2/', { params: { role: 1, query_book: 1 } });
    this.lessonAnalysisClasses = checkedArray(data, 'class_list', '课堂分析班级');
    this.lessonAnalysisDuty = Number(data?.duty) || 0;
    return this.lessonAnalysisClasses;
  }

  // 本校教师列表：网页 getLessonTea(user_id) → GET /tea/lesson_analysis/get_school_tea/?tea_id=<uid>。
  async loadLessonAnalysisTeachers(teaId) {
    const data = await this.client.request('/tea/lesson_analysis/get_school_tea/', { params: { tea_id: teaId } });
    this.lessonAnalysisTeachers = checkedArray(data, 'tea_list', '本校教师');
    return this.lessonAnalysisTeachers;
  }

  async loadLessonAnalysisDetail(analysisId) {
    if (!analysisId) throw new ApiError('请选择课堂分析记录');
    const data = await this.client.request('/tea/lesson_analysis/detail/', { params: { lesson_analysis_id: analysisId } });
    if (!data || typeof data !== 'object') throw new ApiError('课堂分析详情响应格式不符合预期');
    this.lessonAnalysisDetail = {
      base: data.base_data && typeof data.base_data === 'object' ? data.base_data : {},
      participation: Array.isArray(data.participation_list) ? data.participation_list : [],
      scores: Array.isArray(data.kt_score_list) ? data.kt_score_list : [],
      questions: Array.isArray(data.question_rate_list) ? data.question_rate_list : [],
      raw: data,
    };
    return this.lessonAnalysisDetail;
  }

  // 工具使用：GET tool_use，读取 all_times 与 tool_list（name/num/tool_type）。
  async loadLessonAnalysisToolUse(analysisId) {
    if (!analysisId) throw new ApiError('请选择课堂分析记录');
    const data = await this.client.request('/tea/lesson_analysis/tool_use/', { params: { lesson_analysis_id: analysisId } });
    this.lessonAnalysisToolUse = {
      allTimes: Number(data?.all_times) || 0,
      tools: Array.isArray(data?.tool_list) ? data.tool_list : [],
    };
    return this.lessonAnalysisToolUse;
  }

  // 评分详情：学生 rank_type 3、小组 rank_type 4，读取 rank_list。
  async loadLessonAnalysisRanks({ classId, subjectId, lessonId, type = 1 }) {
    if (!classId || !lessonId) throw new ApiError('评分详情缺少班级或课堂 ID');
    const rankType = Number(type) === 2 ? 4 : 3;
    const data = await this.client.request('/tea/test/common/rank/list/', { params: { class_id: classId, subject_id: subjectId || 0, rank_type: rankType, lesson_id: lessonId, start_date: '', end_date: '', _from_l_a: 1 } });
    this.lessonAnalysisRanks = checkedArray(data, 'rank_list', '评分详情');
    return this.lessonAnalysisRanks;
  }

  // 得分明细：GET score_detail，读取 kt_score_list（time/name/value）。
  async loadLessonAnalysisScoreDetail({ lessonId, objectId, type = 1 }) {
    if (!lessonId || !objectId) throw new ApiError('得分明细缺少课堂或对象 ID');
    const data = await this.client.request('/tea/lesson_analysis/score_detail/', { params: { lesson_id: lessonId, obj_id: objectId, type: Number(type) === 2 ? 2 : 1 } });
    this.lessonAnalysisScoreDetail = Array.isArray(data?.kt_score_list) ? data.kt_score_list : [];
    return this.lessonAnalysisScoreDetail;
  }

  // ===== 学情分析（网页 AnalysisNew）：筛选、知识点、图谱、成绩表、任务统计 =====
  // 网页 STUDY_CLASS_LIST_NEW_V2(1,1) 同时返回 duty 与 book_list，年级/班级/学科/教材选项都由此生成。
  async loadStudyClasses() {
    const data = await this.client.request('/tea/study/new/class/list/v2/', { params: { role: 1, query_book: 1 } });
    this.studyClasses = checkedArray(data, 'class_list', '学情班级');
    this.studyBooks = Array.isArray(data?.book_list) ? data.book_list : [];
    this.studyRole = Number(data?.role) || 1;
    this.studyDuty = Number(data?.duty) || 0;
    return this.studyClasses;
  }

  async loadLegacyStudyWrongClasses() {
    const data = await this.client.request('/tea/study/class/list/', { params: { role: 0, query_book: 0 } });
    const classes = checkedArray(data, 'class_list', '错题分析班级');
    this.studyWrongClasses = classes;
    const unique = new Map();
    for (const row of classes) {
      const id = Number(row.subject_id);
      if (id > 0 && !unique.has(id)) unique.set(id, { id, name: String(row.subject_name || id) });
    }
    this.studyWrongSubjects = [...unique.values()];
    return classes;
  }

  async loadLegacyStudyWrong({ subjectId, classId, objectType = 401, orderBy = 'asc', orderByTime = 'asc', beginDate = '', endDate = '', curPage = 1 } = {}) {
    const subject = Number(subjectId) || 0;
    const classValue = Number(classId) || 0;
    if (!subject || !classValue) throw new ApiError('请选择错题分析的学科和班级');
    if (!['asc', 'desc'].includes(orderBy) || !['asc', 'desc'].includes(orderByTime)) throw new ApiError('错题排序值无效');
    const body = {
      subject_id: subject, class_id: classValue, object_type: Number(objectType),
      order_by: orderBy, order_by_time: orderByTime,
      begin_date: String(beginDate || ''), end_date: String(endDate || ''), cur_page: Math.max(1, Number(curPage) || 1),
    };
    const data = await this.client.request('/tea/study/wrong/', { body });
    if (!data || !Array.isArray(data.object_list)) throw new ApiError('错题分析响应缺少 object_list');
    this.studyWrongPages = {
      count: Number(data.count) || 0,
      numPages: Math.max(1, Number(data.num_pages) || 1),
      curPage: Number(data.cur_page) || body.cur_page,
      perPage: Math.max(1, Number(data.per_page) || 10),
      objectList: data.object_list,
    };
    return this.studyWrongPages.objectList;
  }

  async loadLegacyWrongScanClasses() {
    const data = await this.client.request('/tea/study/class/list/');
    this.studyWrongScanClasses = checkedArray(data, 'class_list', '错题重扫班级');
    const subjects = new Map();
    for (const row of this.studyWrongScanClasses) {
      const id = Number(row.subject_id);
      if (id > 0 && !subjects.has(id)) subjects.set(id, { id, name: String(row.subject_name || id) });
    }
    this.studyWrongScanSubjects = [...subjects.values()];
    return this.studyWrongScanClasses;
  }

  async loadLegacyWrongScanStudents({ classIds = [], gradeId = 0 } = {}) {
    const ids = classIds.map(Number).filter(id => id > 0);
    const data = await this.client.request('/tea/study/class/stu/', { body: { class_ids: ids, grade_id: Number(gradeId) || 0 } });
    this.studyWrongScanStudents = Array.isArray(data?.class_list) ? data.class_list : [];
    this.studyWrongScanFollow = Array.isArray(data?.follow_list) ? data.follow_list : [];
    return this.studyWrongScanStudents;
  }

  async loadLegacyWrongScan({ type = 1, subjectId, studentId, beginDate = '', endDate = '', curPage = 1, perPage = 20 } = {}) {
    const body = {
      type: Number(type), subject_id: Number(subjectId) || 0, stu_id: Number(studentId) || 0,
      begin_date: String(beginDate || ''), end_date: String(endDate || ''),
      cur_page: Math.max(1, Number(curPage) || 1), per_page: Math.max(1, Number(perPage) || 20),
    };
    if (![1, 2, 3].includes(body.type) || !body.subject_id || !body.stu_id) throw new ApiError('请选择学科和学生');
    if (!body.begin_date || !body.end_date) throw new ApiError('请选择开始和结束日期');
    const data = await this.client.request('/tea/study/wrong_scan/list/', { body });
    if (!data || !Array.isArray(data.obj_list)) throw new ApiError('错题重扫响应缺少 obj_list');
    this.studyWrongScanPages = {
      count: Number(data.count) || 0, numPages: Math.max(1, Number(data.num_pages) || 1),
      curPage: Number(data.cur_page) || body.cur_page, perPage: Number(data.per_page) || body.per_page,
      objectList: data.obj_list,
    };
    return this.studyWrongScanPages.objectList;
  }

  async loadLegacyWrongScanDetail({ qIds = [], type = 1, id, curPage = 1, perPage = 20 } = {}) {
    const ids = Array.isArray(qIds) ? qIds : [];
    if (!ids.length || !Number(id) || ![1, 2, 3].includes(Number(type))) throw new ApiError('错题重扫详情缺少题目或记录 ID');
    const data = await this.client.request('/tea/study/wrong_scan/detail/', { body: {
      q_ids: ids, type: Number(type), id: Number(id), cur_page: Math.max(1, Number(curPage) || 1), per_page: Math.max(1, Number(perPage) || 20),
    } });
    if (!data || !Array.isArray(data.object_list)) throw new ApiError('错题重扫详情响应缺少 object_list');
    this.studyWrongScanDetails = {
      count: Number(data.count) || 0, numPages: Math.max(1, Number(data.num_pages) || 1),
      curPage: Number(data.cur_page) || Number(curPage) || 1, perPage: Number(data.per_page) || Number(perPage) || 20,
      objectList: data.object_list,
    };
    return this.studyWrongScanDetails.objectList;
  }

  // 网页 validForm：grade_id/catalog_id/degree/class_ids/begin_date/end_date/object_types/subject_id/book_id。
  // 学生视图把 class_ids 收窄到该生班级并加 stu_id。
  studyKnowledgeBody(form = {}) {
    const body = {
      grade_id: Number(form.gradeId) || 0,
      catalog_id: Number(form.catalogId) || 0,
      degree: Number(form.degree) || 0,
      class_ids: (form.classIds || []).map(Number).filter(id => id > 0),
      begin_date: form.beginDate || '',
      end_date: form.endDate || '',
      object_types: (form.objectTypes || []).map(Number),
      subject_id: Number(form.subjectId) || 0,
      book_id: Number(form.bookId) || 0,
    };
    if (form.student && Number(form.student.id)) {
      body.class_ids = [Number(form.student.class_id)].filter(id => id > 0);
      body.stu_id = Number(form.student.id);
    }
    if (!body.class_ids.length) throw new ApiError('请选择班级');
    if (!body.book_id) throw new ApiError('请选择教材');
    return body;
  }

  // 知识点得分率：POST knowledge/list，读取 cls_list / k_list / rate_list。
  async loadStudyKnowledgeList(form) {
    const data = await this.client.request('/tea/study/new/knowledge/list/', { body: this.studyKnowledgeBody(form) });
    this.studyKnowledge = {
      classes: Array.isArray(data?.cls_list) ? data.cls_list : [],
      points: Array.isArray(data?.k_list) ? data.k_list : [],
      rates: Array.isArray(data?.rate_list) ? data.rate_list : [],
    };
    return this.studyKnowledge;
  }

  // 学习目标图谱：POST knowledge/graph，读取 book/summary/good_list/bad_list/tree_list/rate_list。
  async loadStudyGraph(form) {
    const data = await this.client.request('/tea/study/new/knowledge/graph/', { body: this.studyKnowledgeBody(form) });
    return this.normalizeStudyGraph(data);
  }

  // 知识图谱：POST k/graph，读取同样的节点树。
  async loadStudyKGraph(form) {
    const data = await this.client.request('/tea/study/new/k/graph/', { body: this.studyKnowledgeBody(form) });
    return this.normalizeStudyGraph(data);
  }

  normalizeStudyGraph(data) {
    const info = data && typeof data === 'object' ? data : {};
    return {
      book: info.book && typeof info.book === 'object' ? info.book : {},
      summary: info.summary && typeof info.summary === 'object' ? info.summary : {},
      good: Array.isArray(info.good_list) ? info.good_list : [],
      bad: Array.isArray(info.bad_list) ? info.bad_list : [],
      tree: Array.isArray(info.tree_list) ? info.tree_list : [],
      rates: Array.isArray(info.rate_list) ? info.rate_list : [],
    };
  }

  // 知识点详情：POST knowledge/detail，读取年级均分、得分率分布与逐生统计。
  // 参数 = 列表筛选参数 + ask_list（该知识点的题目 ID 列表）。
  async loadStudyKnowledgeDetail(form, point) {
    const body = { ...this.studyKnowledgeBody(form), ask_list: Array.isArray(point?.ask_list) ? point.ask_list : [] };
    const data = await this.client.request('/tea/study/new/knowledge/detail/', { body });
    return {
      gradeAvgScore: Number(data?.grade_avg_score) || 0,
      gradeAvgCount: Number(data?.grade_avg_count) || 0,
      sections: Array.isArray(data?.section_list) ? data.section_list : [],
      students: Array.isArray(data?.stu_list) ? data.stu_list : [],
    };
  }

  // 知识点试题：POST knowledge/detail/ques，同一组 ask_list 读取题目得分率。
  async loadStudyKnowledgeQuestions(form, point) {
    const body = { ...this.studyKnowledgeBody(form), ask_list: Array.isArray(point?.ask_list) ? point.ask_list : [] };
    const data = await this.client.request('/tea/study/new/knowledge/detail/ques/', { body });
    return Array.isArray(data?.q_list) ? data.q_list : [];
  }

  // 成绩表：POST score/list，读取 subject_list / class_score_list（每班按学科顺序的 score_list）。
  async loadStudyScoreList(form, subjectIds) {
    const body = {
      class_ids: (form.classIds || []).map(Number).filter(id => id > 0),
      begin_date: form.beginDate || '', end_date: form.endDate || '',
      subject_ids: (subjectIds || form.subjectIds || []).map(Number),
      object_types: (form.objectTypes || []).map(Number),
    };
    const data = await this.client.request('/tea/study/new/score/list/', { body });
    return {
      subjects: Array.isArray(data?.subject_list) ? data.subject_list : [],
      classes: Array.isArray(data?.class_score_list) ? data.class_score_list : [],
    };
  }

  // 班级成绩详情：按学科的任务成绩列表。
  async loadStudyScoreSubject(form, classId) {
    const data = await this.client.request('/tea/study/new/score/subject/', { body: { ...this.studyScoreBody(form), class_ids: [Number(classId)] } });
    return Array.isArray(data?.score_list) ? data.score_list : [];
  }

  // 班级成绩详情：按学生的综合成绩。
  async loadStudyScoreStudents(form, classId) {
    const data = await this.client.request('/tea/study/new/score/stu/', { body: { ...this.studyScoreBody(form), class_ids: [Number(classId)] } });
    return {
      subjects: Array.isArray(data?.subject_list) ? data.subject_list : [],
      students: Array.isArray(data?.stu_list) ? data.stu_list : [],
    };
  }

  studyScoreBody(form) {
    return {
      begin_date: form.beginDate || '', end_date: form.endDate || '',
      subject_ids: (form.subjectIds || []).map(Number),
      object_types: (form.objectTypes || []).map(Number),
    };
  }

  // 某次任务成绩单：POST score/subject/detail，读取得分分布 section_list 与逐生排名。
  async loadStudyScoreObjectDetail(test) {
    const body = {
      object_id: Number(test.object_id) || 0, cls_id: Number(test.class_id) || 0,
      object_type: Number(test.object_type) || 0, per_id: Number(test.per_id) || 0,
    };
    const data = await this.client.request('/tea/study/new/score/subject/detail/', { body });
    return {
      sections: Array.isArray(data?.section_list) ? data.section_list : [],
      students: Array.isArray(data?.stu_list) ? data.stu_list : [],
    };
  }

  // 学生成绩单：POST score/stu/detail，读取该生各任务成绩与平均分。
  async loadStudyScoreStudentDetail(form, student) {
    const body = {
      begin_date: form.beginDate || '', end_date: form.endDate || '',
      object_types: (form.objectTypes || []).map(Number),
      class_id: Number(student.class_id) || 0, stu_id: Number(student.stu_id) || 0,
      subject_ids: (form.subjectIds || []).map(Number),
    };
    const data = await this.client.request('/tea/study/new/score/stu/detail/', { body });
    return Array.isArray(data?.score_list) ? data.score_list : [];
  }

  // 任务统计概览：POST work，读取总任务数、完成率、题量、得分率与图表序列。
  async loadStudyWork(form) {
    const data = await this.client.request('/tea/study/new/work/', { body: this.studyWorkBody(form) });
    return this.normalizeStudyWork(data);
  }

  // 任务统计明细：POST work/detail，读取 type_list 与逐学科工作列表。
  async loadStudyWorkDetail(form) {
    const data = await this.client.request('/tea/study/new/work/detail/', { body: this.studyWorkBody(form) });
    const info = this.normalizeStudyWork(data);
    info.types = Array.isArray(data?.type_list) ? data.type_list : [];
    info.subjects = Array.isArray(data?.work_list) ? data.work_list : [];
    return info;
  }

  studyWorkBody(form) {
    return {
      grade_id: Number(form.gradeId) || 0,
      class_ids: (form.classIds || []).map(Number).filter(id => id > 0),
      begin_date: form.beginDate || '', end_date: form.endDate || '',
      subject_ids: (form.subjectIds || []).map(Number),
      object_types: (form.objectTypes || []).map(Number),
    };
  }

  normalizeStudyWork(data) {
    const info = data && typeof data === 'object' ? data : {};
    return {
      totalWork: Number(info.total_work_count) || 0,
      avgWork: Number(info.avg_work_count) || 0,
      finishPercent: info.finish_work_percent,
      totalAsk: Number(info.total_ask_count) || 0,
      avgAsk: Number(info.avg_ask_count) || 0,
      rightPercent: info.right_percent,
      correctCount: Number(info.correct_count) || 0,
      teacherCorrectPercent: info.teacher_correct_percent,
      days: Array.isArray(info.day_count_list) ? info.day_count_list : [],
      types: Array.isArray(info.type_count_list) ? info.type_count_list : [],
      subjects: Array.isArray(info.subject_count_list) ? info.subject_count_list : [],
      classes: Array.isArray(info.class_count_list) ? info.class_count_list : [],
    };
  }

  // 知识图谱的学生选择与特别关注：GET class/stu 取班级学生，POST follow/set 写入关注。
  async loadStudyClassStudents(classIds) {
    const data = await this.client.request('/tea/study/class/stu/', { body: { class_ids: (classIds || []).map(Number).filter(id => id > 0) } });
    return {
      classes: Array.isArray(data?.class_list) ? data.class_list : [],
      follow: Array.isArray(data?.follow_list) ? data.follow_list : [],
    };
  }

  async loadLegacyStudyStudent({ subjectId, classId, studentId, beginDate, endDate, format = 'day' } = {}) {
    const body = {
      subject_id: Number(subjectId) || 0,
      class_id: Number(classId) || 0,
      stu_id: Number(studentId) || 0,
      format: String(format),
      begin_date: String(beginDate || ''),
      end_date: String(endDate || ''),
    };
    if (!body.subject_id || !body.class_id || !body.stu_id || body.format !== 'day' || !/^\d{4}-\d{2}-\d{2}$/.test(body.begin_date) || !/^\d{4}-\d{2}-\d{2}$/.test(body.end_date) || body.begin_date > body.end_date) throw new ApiError('旧版学生学情筛选不完整或无效');
    const data = await this.client.request('/tea/study/stu/', { body });
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.count_list) || !Array.isArray(data.score_list) || !Array.isArray(data.right_list)) throw new ApiError('旧版学生学情响应缺少 count_list/score_list/right_list');
    const lists = [['count_list', 'count'], ['score_list', 'score'], ['right_list', 'right']];
    for (const [key, metric] of lists) {
      if (data[key].some(item => !item || typeof item !== 'object' || !Object.hasOwn(item, 'cell') || !Object.hasOwn(item, metric))) throw new ApiError(`旧版学生学情 ${key} 数据结构无效`);
    }
    return { count: data.count_list, score: data.score_list, right: data.right_list };
  }

  async loadLegacyStudyGroups({ subjectId, classIds } = {}) {
    const ids = (classIds || []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0);
    const subject = Number(subjectId) || 0;
    if (!subject || !ids.length) throw new ApiError('旧版小组列表缺少学科或班级');
    const data = await this.client.request('/tea/study/class/group_label/', { body: { class_ids: ids, subject_id: subject } });
    if (!Array.isArray(data?.group_list) || data.group_list.some(item => !item || !Number(item.id) || !Number(item.class_id) || !Number(item.type))) throw new ApiError('旧版小组列表响应结构无效');
    return data.group_list;
  }

  async loadLegacyStudyGroup({ subjectId, classId, groupId, type, beginDate, endDate, format = 'day' } = {}) {
    const body = { subject_id: Number(subjectId) || 0, class_id: Number(classId) || 0, group_id: Number(groupId) || 0, type: Number(type) || 0, format: String(format), begin_date: String(beginDate || ''), end_date: String(endDate || '') };
    if (!body.subject_id || !body.class_id || !body.group_id || !body.type || body.format !== 'day' || !/^\d{4}-\d{2}-\d{2}$/.test(body.begin_date) || !/^\d{4}-\d{2}-\d{2}$/.test(body.end_date) || body.begin_date > body.end_date) throw new ApiError('旧版小组学情筛选不完整或无效');
    const data = await this.client.request('/tea/study/group/', { body });
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.count_list) || !Array.isArray(data.score_list) || !Array.isArray(data.right_list)) throw new ApiError('旧版小组学情响应缺少 count_list/score_list/right_list');
    for (const [key, metric] of [['count_list', 'count'], ['score_list', 'score'], ['right_list', 'right']]) if (data[key].some(item => !item || typeof item !== 'object' || !Object.hasOwn(item, 'cell') || !Object.hasOwn(item, metric))) throw new ApiError(`旧版小组学情 ${key} 数据结构无效`);
    return { count: data.count_list, score: data.score_list, right: data.right_list };
  }

  async loadLegacyStudyKnowledgeGraph(form = {}) {
    const body = {
      grade_id: Number(form.gradeId) || 0,
      class_ids: (form.classIds || []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0),
      begin_date: String(form.beginDate || ''),
      end_date: String(form.endDate || ''),
      object_types: (form.objectTypes || []).map(Number).filter(Number.isFinite),
      subject_id: Number(form.subjectId) || 0,
      book_id: Number(form.bookId) || 0,
    };
    if (!body.grade_id || !body.class_ids.length || !body.subject_id || !body.book_id || !body.object_types.length || !/^\d{4}-\d{2}-\d{2}$/.test(body.begin_date) || !/^\d{4}-\d{2}-\d{2}$/.test(body.end_date) || body.begin_date > body.end_date) throw new ApiError('旧版知识图谱筛选不完整或无效');
    if (form.student) {
      const classId = Number(form.student.class_id) || 0;
      const studentId = Number(form.student.id) || 0;
      if (!body.class_ids.includes(classId) || !studentId) throw new ApiError('旧版知识图谱学生不属于已选班级');
      body.class_ids = [classId];
      body.stu_id = studentId;
    }
    const data = await this.client.request('/tea/study/knowledge/graph/', { body });
    if (!data || typeof data !== 'object' || Array.isArray(data) || !data.book || typeof data.book !== 'object' || !data.summary || typeof data.summary !== 'object' || !Array.isArray(data.good_list) || !Array.isArray(data.bad_list) || !Array.isArray(data.tree_list)) throw new ApiError('旧版知识图谱响应结构无效');
    const walk = nodes => nodes.every(node => node && typeof node === 'object' && !Array.isArray(node) && Object.hasOwn(node, 'id') && (node.children === undefined || Array.isArray(node.children) && walk(node.children)));
    if (!walk(data.tree_list) || [...data.good_list, ...data.bad_list].some(item => !item || typeof item !== 'object' || !Object.hasOwn(item, 'name'))) throw new ApiError('旧版知识图谱节点结构无效');
    return { book: data.book, summary: data.summary, good: data.good_list, bad: data.bad_list, tree: data.tree_list };
  }

  async loadLegacyStudyKnowledgeList(form = {}) {
    const body = {
      grade_id: Number(form.gradeId) || 0,
      class_ids: (form.classIds || []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0),
      begin_date: String(form.beginDate || ''), end_date: String(form.endDate || ''),
      object_types: (form.objectTypes || []).map(Number).filter(Number.isFinite),
      subject_id: Number(form.subjectId) || 0, book_id: Number(form.bookId) || 0,
    };
    if (!body.grade_id || !body.class_ids.length || !body.subject_id || !body.book_id || !body.object_types.length || !/^\d{4}-\d{2}-\d{2}$/.test(body.begin_date) || !/^\d{4}-\d{2}-\d{2}$/.test(body.end_date) || body.begin_date > body.end_date) throw new ApiError('旧版知识点筛选不完整或无效');
    const data = await this.client.request('/tea/study/knowledge/list/', { body });
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.cls_list) || !Array.isArray(data.k_list)) throw new ApiError('旧版知识点响应缺少 cls_list/k_list');
    if (data.k_list.some(item => !item || typeof item !== 'object' || !Object.hasOwn(item, 'name') || !Array.isArray(item.score_list) || item.score_list.length !== data.cls_list.length)) throw new ApiError('旧版知识点得分率行结构无效');
    return { classes: data.cls_list, points: data.k_list, params: data.params || {} };
  }

  async loadLegacyStudyKnowledgeDetail(form = {}, point = {}) {
    const source = form.params && typeof form.params === 'object' ? form.params : form;
    const params = source.grade_id !== undefined ? { ...source } : {
      grade_id: Number(source.gradeId) || 0,
      class_ids: (source.classIds || []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0),
      begin_date: String(source.beginDate || ''), end_date: String(source.endDate || ''),
      object_types: (source.objectTypes || []).map(Number).filter(Number.isFinite),
      subject_id: Number(source.subjectId) || 0, book_id: Number(source.bookId) || 0,
    };
    const qList = Array.isArray(point.q_list) ? point.q_list : null;
    if (!params.grade_id || !Array.isArray(params.class_ids) || !params.class_ids.length || !params.subject_id || !params.book_id || !Array.isArray(params.object_types) || !params.object_types.length || !/^\d{4}-\d{2}-\d{2}$/.test(params.begin_date || '') || !/^\d{4}-\d{2}-\d{2}$/.test(params.end_date || '') || params.begin_date > params.end_date || !qList) throw new ApiError('旧版知识点详情参数缺少网页筛选或 q_list');
    const data = await this.client.request('/tea/study/knowledge/detail/', { body: { ...params, q_list: qList } });
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Object.hasOwn(data, 'grade_avg_score') || !Object.hasOwn(data, 'grade_avg_count') || !Array.isArray(data.section_list) || !Array.isArray(data.stu_list)) throw new ApiError('旧版知识点详情响应结构无效');
    if (data.section_list.some(item => !item || typeof item !== 'object' || !Object.hasOwn(item, 'section') || !Object.hasOwn(item, 'count')) || data.stu_list.some(item => !item || typeof item !== 'object' || !['stu_name', 'grade_name', 'class_name', 'count', 'right_count', 'wrong_count', 'score'].every(key => Object.hasOwn(item, key)))) throw new ApiError('旧版知识点详情区间或学生结构无效');
    return { gradeAvgScore: data.grade_avg_score, gradeAvgCount: data.grade_avg_count, sections: data.section_list, students: data.stu_list };
  }

  async loadLegacyStudyScoreList(form = {}) {
    const body = {
      class_ids: (form.classIds || []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0),
      begin_date: String(form.beginDate || ''), end_date: String(form.endDate || ''),
      subject_ids: (form.subjectIds || []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0),
      object_types: (form.objectTypes || []).map(Number).filter(Number.isFinite),
    };
    if (!body.class_ids.length || !body.subject_ids.length || !body.object_types.length || !/^\d{4}-\d{2}-\d{2}$/.test(body.begin_date) || !/^\d{4}-\d{2}-\d{2}$/.test(body.end_date) || body.begin_date > body.end_date) throw new ApiError('旧版成绩表筛选不完整或无效');
    const data = await this.client.request('/tea/study/score/list/', { body });
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.subject_list) || !Array.isArray(data.class_score_list)) throw new ApiError('旧版成绩表响应缺少 subject_list/class_score_list');
    if (data.class_score_list.some(row => !row || typeof row !== 'object' || !Object.hasOwn(row, 'class_name') || !Array.isArray(row.score_list) || row.score_list.length !== data.subject_list.length || row.score_list.some(score => !score || typeof score !== 'object' || !Object.hasOwn(score, 'score')))) throw new ApiError('旧版成绩表班级/学科列结构无效');
    return { subjects: data.subject_list, classes: data.class_score_list };
  }

  async loadLegacyStudyScoreClass(form = {}, classId) {
    const id = Number(classId);
    if (!Number.isSafeInteger(id) || id <= 0 || !(form.classIds || []).map(Number).includes(id)) throw new ApiError('旧版成绩详情班级不在已选范围');
    const body = {
      class_ids: [id], begin_date: String(form.beginDate || ''), end_date: String(form.endDate || ''),
      subject_ids: (form.subjectIds || []).map(Number).filter(value => Number.isSafeInteger(value) && value > 0),
      object_types: (form.objectTypes || []).map(Number).filter(Number.isFinite),
    };
    if (!body.subject_ids.length || !body.object_types.length || !/^\d{4}-\d{2}-\d{2}$/.test(body.begin_date) || !/^\d{4}-\d{2}-\d{2}$/.test(body.end_date) || body.begin_date > body.end_date) throw new ApiError('旧版成绩详情筛选无效');
    const [subjectData, studentData] = await Promise.all([
      this.client.request('/tea/study/score/subject/', { body }),
      this.client.request('/tea/study/score/stu/', { body }),
    ]);
    if (!subjectData || !Array.isArray(subjectData.score_list) || subjectData.score_list.some(row => !row || typeof row !== 'object' || !Object.hasOwn(row, 'subject_id') || !Object.hasOwn(row, 'object_name') || !Object.hasOwn(row, 'avg_score'))) throw new ApiError('旧版班级学科成绩响应结构无效');
    if (!studentData || !Array.isArray(studentData.subject_list) || !Array.isArray(studentData.stu_list) || studentData.stu_list.some(row => !row || typeof row !== 'object' || !Object.hasOwn(row, 'stu_id') || !Object.hasOwn(row, 'stu_name') || !Array.isArray(row.score_list) || row.score_list.length !== studentData.subject_list.length || !Object.hasOwn(row, 'sum_score'))) throw new ApiError('旧版班级学生成绩响应结构无效');
    return { subjects: subjectData.score_list, subjectList: studentData.subject_list, students: studentData.stu_list };
  }

  async loadLegacyStudyScoreStudent(form = {}, classId, student) {
    const id = Number(classId);
    const studentId = Number(student?.stu_id);
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(studentId) || studentId <= 0 || !Array.isArray(form.classIds) || !form.classIds.map(Number).includes(id)) throw new ApiError('旧版学生成绩详情目标无效');
    const body = { begin_date: String(form.beginDate || ''), end_date: String(form.endDate || ''), object_types: (form.objectTypes || []).map(Number).filter(Number.isFinite), class_id: id, stu_id: studentId };
    if (!body.object_types.length || !/^\d{4}-\d{2}-\d{2}$/.test(body.begin_date) || !/^\d{4}-\d{2}-\d{2}$/.test(body.end_date) || body.begin_date > body.end_date) throw new ApiError('旧版学生成绩详情筛选无效');
    const data = await this.client.request('/tea/study/score/stu/detail/', { body });
    if (!data || !Array.isArray(data.subject_list) || !Array.isArray(data.score_list) || data.score_list.some(item => !item || typeof item !== 'object' || !Object.hasOwn(item, 'subject_id') || !Object.hasOwn(item, 'object_id') || !Object.hasOwn(item, 'object_name') || !Object.hasOwn(item, 'score'))) throw new ApiError('旧版学生成绩单响应结构无效');
    return { subjects: data.subject_list, scores: data.score_list };
  }

  async loadLegacyStudyScoreDistribution(test) {
    const ids = Array.isArray(test?.test_ids) ? test.test_ids.map(Number).filter(id => Number.isSafeInteger(id) && id > 0) : [];
    if (!ids.length || ids.length !== test.test_ids.length) throw new ApiError('旧版成绩分布缺少网页返回的 test_ids');
    const data = await this.client.request('/tea/study/score/subject/detail/', { body: { test_ids: ids } });
    if (!data || !Array.isArray(data.section_list) || data.section_list.some(item => !item || typeof item !== 'object' || !Object.hasOwn(item, 'section') || !Object.hasOwn(item, 'count'))) throw new ApiError('旧版成绩分布响应缺少 section_list');
    return data.section_list;
  }

  buildLegacyStudyScoreCsv(detail, { className = '', beginDate = '', endDate = '' } = {}) {
    if (!detail || !Array.isArray(detail.subjectList) || !Array.isArray(detail.students) || !detail.students.length) throw new ApiError('没有可导出的旧版班级成绩');
    if (detail.students.some(student => !student || typeof student.stu_name !== 'string' || !Array.isArray(student.score_list) || student.score_list.length !== detail.subjectList.length)) throw new ApiError('旧版班级学生成绩列结构无效');
    const rows = [
      [`${beginDate}~${endDate} ${className}综合成绩单`],
      ['姓名', ...detail.subjectList.map(subject => subject.name), '综合成绩'],
      ...detail.students.map(student => [student.stu_name, ...student.score_list.map(score => `${score.score} (${score.sequence})`), String(student.sum_score)]),
    ];
    const cell = value => {
      let text = String(value ?? '');
      if (/^[=+@]/.test(text)) text = `'${text}`;
      return `"${text.replaceAll('"', '""')}"`;
    };
    return `\uFEFF${rows.map(row => row.map(cell).join(',')).join('\r\n')}\r\n`;
  }

  buildLegacyStudySubjectScoreCsv(detail, { className = '', subjectName = '', beginDate = '', endDate = '' } = {}) {
    if (!detail || !Array.isArray(detail.subjects) || !detail.subjects.length) throw new ApiError('没有可导出的旧版学科任务成绩');
    if (detail.subjects.some(item => !item || typeof item !== 'object' || !Object.hasOwn(item, 'object_name') || !Object.hasOwn(item, 'avg_score'))) throw new ApiError('旧版学科任务成绩列结构无效');
    const rows = [
      [`${beginDate}~${endDate} ${className}${subjectName}成绩`],
      ['时间', '标题', '类型', '提交人数', '平均成绩'],
      ...detail.subjects.map(item => [item.object_time ?? '', item.object_name, item.object_display ?? '', String(item.count ?? ''), String(item.avg_score ?? '')]),
    ];
    const cell = value => {
      let text = String(value ?? '');
      if (/^[=+@]/.test(text)) text = `'${text}`;
      return `"${text.replaceAll('"', '""')}"`;
    };
    return `\uFEFF${rows.map(row => row.map(cell).join(',')).join('\r\n')}\r\n`;
  }

  async saveLegacyStudyScoreCsv(content, filePath) {
    const { writeFile } = require('node:fs/promises');
    if (typeof content !== 'string' || !content.startsWith('\uFEFF')) throw new ApiError('旧版班级成绩 CSV 内容无效');
    if (typeof filePath !== 'string' || !filePath.trim()) throw new ApiError('请输入本地 CSV 保存路径');
    const bytes = Buffer.from(content, 'utf8');
    await writeFile(filePath, bytes, { flag: 'wx', mode: 0o600 });
    return { filePath, size: bytes.length };
  }

  async loadLegacyStudyWork(form = {}) {
    const body = this.studyWorkBody(form);
    if (!body.grade_id || !body.class_ids.length || !body.subject_ids.length || !body.object_types.length || !/^\d{4}-\d{2}-\d{2}$/.test(body.begin_date) || !/^\d{4}-\d{2}-\d{2}$/.test(body.end_date) || body.begin_date > body.end_date) throw new ApiError('旧版任务统计筛选不完整或无效');
    const data = await this.client.request('/tea/study/work/', { body });
    const arrays = ['day_count_list', 'type_count_list', 'subject_count_list', 'class_count_list'];
    if (!data || typeof data !== 'object' || Array.isArray(data) || arrays.some(key => !Array.isArray(data[key]))) throw new ApiError('旧版任务统计响应缺少图表数据');
    for (const key of arrays) if (data[key].some(item => !item || typeof item !== 'object' || Array.isArray(item))) throw new ApiError(`旧版任务统计 ${key} 结构无效`);
    return data;
  }

  async loadLegacyStudyWorkDetail(form = {}) {
    const body = this.studyWorkBody(form);
    if (!body.grade_id || !body.class_ids.length || !body.subject_ids.length || !body.object_types.length || !/^\d{4}-\d{2}-\d{2}$/.test(body.begin_date) || !/^\d{4}-\d{2}-\d{2}$/.test(body.end_date) || body.begin_date > body.end_date) throw new ApiError('旧版任务统计筛选不完整或无效');
    const data = await this.client.request('/tea/study/work/detail/', { body });
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.type_list) || !Array.isArray(data.work_list)) throw new ApiError('旧版任务统计明细响应缺少 type_list/work_list');
    const keys = ['subject_name', 'total_work_count', 'extend_object_list', 'finish_work_percent', 'total_ask_count', 'right_percent', 'correct_count', 'correct_percent', 'teacher_correct_percent'];
    if (data.work_list.some(row => !row || typeof row !== 'object' || Array.isArray(row) || keys.some(key => !Object.hasOwn(row, key)) || !Array.isArray(row.extend_object_list))) throw new ApiError('旧版任务统计学科行结构无效');
    return { types: data.type_list, subjects: data.work_list };
  }

  buildLegacyStudyWorkCsv(detail, { gradeName = '', classNames = [], beginDate = '', endDate = '' } = {}) {
    if (!detail || !Array.isArray(detail.types) || !Array.isArray(detail.subjects) || !detail.subjects.length) throw new ApiError('没有可导出的旧版任务统计明细');
    if (detail.subjects.some(row => !row || typeof row !== 'object' || !Array.isArray(row.extend_object_list))) throw new ApiError('旧版任务统计明细结构无效');
    const title = `${gradeName}${classNames.length ? classNames.join('、') : ''}${beginDate}~${endDate}学科任务统计`;
    const percent = value => typeof value === 'string' ? '/' : `${value ?? ''}%`;
    const count = (values, index) => {
      const item = values[index];
      return item && typeof item === 'object' ? item.count ?? '' : item ?? '';
    };
    const rows = [
      [title],
      ['学科', '任务数', ...detail.types, '完成率', '习题量', '得分率', '主观题数', '阅卷率', '师阅率'],
      ...detail.subjects.map(row => [
        row.subject_name, row.total_work_count,
        ...detail.types.map((_, index) => count(row.extend_object_list, index)),
        percent(row.finish_work_percent), row.total_ask_count, percent(row.right_percent), row.correct_count,
        percent(row.correct_percent), percent(row.teacher_correct_percent),
      ]),
    ];
    const cell = value => {
      let text = String(value ?? '');
      if (/^[=+@]/.test(text)) text = `'${text}`;
      return `"${text.replaceAll('"', '""')}"`;
    };
    return `\uFEFF${rows.map(row => row.map(cell).join(',')).join('\r\n')}\r\n`;
  }

  async saveLegacyStudyWorkCsv(content, filePath) {
    const { writeFile } = require('node:fs/promises');
    if (typeof content !== 'string' || !content.startsWith('\uFEFF')) throw new ApiError('旧版任务统计 CSV 内容无效');
    if (typeof filePath !== 'string' || !filePath.trim()) throw new ApiError('请输入本地 CSV 保存路径');
    const bytes = Buffer.from(content, 'utf8');
    await writeFile(filePath, bytes, { flag: 'wx', mode: 0o600 });
    return { filePath, size: bytes.length };
  }

  async setStudyFollow({ classId, stuId, status = 1, legacy = false }) {
    const classNumber = Number(classId), studentNumber = Number(stuId);
    if (!Number.isSafeInteger(classNumber) || classNumber <= 0 || !Number.isSafeInteger(studentNumber) || studentNumber <= 0 || ![1, -1].includes(Number(status))) throw new ApiError('设置关注缺少有效的班级、学生或状态');
    const version = legacy ? 'legacy' : 'modern';
    if (this.studyFollowWriteUncertain[version]) throw new ApiError('上次特别关注写入结果未知，请先到网页核对');
    const body = { class_id: classNumber, stu_id: studentNumber, ...(Number(status) === -1 ? { status: -1 } : {}) };
    try {
      return await this.client.request(legacy ? '/tea/study/follow/set/' : '/tea/study/new/follow/set/', { body });
    } catch (error) {
      if (error?.uncertain) this.studyFollowWriteUncertain[version] = true;
      throw error;
    }
  }

  // ===== 历年学情（网页 HistoricalAnalysis step 301/302/303）=====
  // 页签与级别：grade/class 有 总览/学习目标/知识图谱，student 另有 个性错题。
  async loadStudyHistoryOptions() {
    const data = await this.client.request('/tea/study/history/options/', { body: {} });
    const info = data && typeof data === 'object' ? data : {};
    this.studyHistoryOptions = {
      years: Array.isArray(info.year_list) ? info.year_list : [],
      semesters: Array.isArray(info.semester_list) ? info.semester_list : [],
      rates: Array.isArray(info.rate_list) ? info.rate_list : [],
      grades: Array.isArray(info.grade_list) ? info.grade_list : [],
      sources: Array.isArray(info.object_type_list) ? info.object_type_list : [],
      subjects: Array.isArray(info.subject_list) ? info.subject_list : [],
      qTypes: Array.isArray(info.q_type_list) ? info.q_type_list : [],
      defaultYear: Number(info.default_year) || 0,
    };
    return this.studyHistoryOptions;
  }

  // 统计范围：年级视图用所选班级类型的全部班级，班级/学生视图用单个班级。
  studyHistoryScope(form = {}) {
    const sourceIds = Array.isArray(form.sourceTypes) && form.sourceTypes.length
      ? form.sourceTypes.map(Number).filter(id => id > 0) : [];
    const scope = {
      school_year: Number(form.schoolYear) || 0,
      semester: Number(form.semester) || 0,
      grade_id: Number(form.gradeId) || 0,
      class_ids: (form.classIds || []).map(Number).filter(id => id > 0),
      raw_object_types: sourceIds,
    };
    if (form.studentId) { scope.stu_id = Number(form.studentId); scope.cross_class = Boolean(form.crossClass); }
    else scope.view_type = form.viewType || 'grade';
    return scope;
  }

  async loadStudyHistoryOverview(form) {
    const data = await this.client.request('/tea/study/history/overview/', { body: this.studyHistoryScope(form) });
    this.studyHistoryOverview = this.normalizeHistoryOverview(data);
    return this.studyHistoryOverview;
  }

  normalizeHistoryOverview(data) {
    const info = data && typeof data === 'object' ? data : {};
    return {
      avgScore: info.avg_score,
      subjectCount: info.subject_count,
      classCount: info.class_count,
      stuCount: info.stu_count,
      workCount: info.work_count,
      types: Array.isArray(info.type_list) ? info.type_list : [],
      subjects: Array.isArray(info.subject_list) ? info.subject_list : [],
      classes: Array.isArray(info.class_list) ? info.class_list : [],
      students: Array.isArray(info.stu_list) ? info.stu_list : [],
    };
  }

  // 年级视图的班级各学科概况；sort_by 由表头排序决定，默认综合得分降序。
  async loadStudyHistoryClasses(form) {
    const body = {
      school_year: Number(form.schoolYear) || 0, semester: Number(form.semester) || 0,
      grade_id: Number(form.gradeId) || 0, class_ids: (form.classIds || []).map(Number).filter(id => id > 0),
      subject_id: Number(form.subjectId) || 0,
      raw_object_types: (form.sourceTypes || []).map(Number).filter(id => id > 0),
      sort_by: form.sortBy || 'comprehensive_score', sort_order: form.sortOrder || 'desc',
    };
    const data = await this.client.request('/tea/study/history/classes/', { body });
    return {
      subjects: Array.isArray(data?.subject_list) ? data.subject_list : [],
      classes: Array.isArray(data?.class_list) ? data.class_list : [],
    };
  }

  async loadStudyHistoryStudents(form) {
    const body = {
      school_year: Number(form.schoolYear) || 0, semester: Number(form.semester) || 0,
      grade_id: Number(form.gradeId) || 0, class_ids: (form.classIds || []).map(Number).filter(id => id > 0),
      subject_id: Number(form.subjectId) || 0,
      raw_object_types: (form.sourceTypes || []).map(Number).filter(id => id > 0),
      sort_by: form.sortBy || 'comprehensive_score', sort_order: form.sortOrder || 'desc',
    };
    const data = await this.client.request('/tea/study/history/students/', { body });
    return {
      subjects: Array.isArray(data?.subject_list) ? data.subject_list : [],
      students: Array.isArray(data?.stu_list) ? data.stu_list : [],
    };
  }

  // 学生选项：学年 + 年级 + 班级列表；学生项兼容 id/stu_id 与 name/stu_name。
  async loadStudyHistoryStuOptions(form) {
    const data = await this.client.request('/tea/study/history/stu/options/', { body: {
      school_year: Number(form.schoolYear) || 0, grade_id: Number(form.gradeId) || 0,
      class_ids: (form.classIds || []).map(Number).filter(id => id > 0),
    } });
    return (Array.isArray(data?.stu_list) ? data.stu_list : []).map(stu => ({
      id: Number(stu.id || stu.stu_id) || 0,
      name: stu.name || stu.stu_name || '',
      classId: Number(stu.class_id || stu.cls_id) || 0,
    })).filter(stu => stu.id);
  }

  // 教材选项：学科 → 出版社 → 教材；历史学情按学年 + 年级 + 班级范围取。
  async loadStudyHistoryBooks(form) {
    const data = await this.client.request('/tea/study/history/book/options/', { body: {
      school_year: Number(form.schoolYear) || 0, grade_id: Number(form.gradeId) || 0,
      class_ids: (form.classIds || []).map(Number).filter(id => id > 0),
    } });
    return (Array.isArray(data?.subject_list) ? data.subject_list : []).map(subject => ({
      id: Number(subject.id) || 0,
      name: subject.name || '',
      presses: (Array.isArray(subject.press_list) ? subject.press_list : []).map(press => ({
        id: Number(press.id) || 0,
        name: press.name || '',
        books: (Array.isArray(press.book_list) ? press.book_list : []).map(book => ({
          id: Number(book.id) || 0, name: book.name || '',
        })).filter(book => book.id),
      })).filter(press => press.books.length),
    })).filter(subject => subject.presses.length);
  }

  // 图谱：学习目标 graph_type=target，知识图谱 graph_type=knowledge；章节仅学习目标带 chapter_ids。
  async loadStudyHistoryGraph(form) {
    const scope = this.studyHistoryScope(form);
    const body = {
      ...scope,
      subject_id: Number(form.subjectId) || 0,
      book_id: Number(form.bookId) || 0,
      chapter_ids: form.graphType === 'target' && Number(form.chapterId) ? [Number(form.chapterId)] : [],
      graph_type: form.graphType === 'knowledge' ? 'knowledge' : 'target',
      view_type: form.studentId ? 'student' : (form.viewType || 'grade'),
    };
    const data = await this.client.request('/tea/study/history/graph/', { body });
    const info = data && typeof data === 'object' ? data : {};
    const rates = Array.isArray(info.rate_list) ? info.rate_list : [];
    const rawSummary = info.summary && typeof info.summary === 'object' ? info.summary : {};
    // 网页 p()：把五档计数与得分率区间组成卡片数据；区间需要 5 个阈值。
    const hasRates = rates.length >= 5;
    const band = (count, range) => ({ count: Number(count) || 0, range: hasRates ? range : '' });
    return {
      summary: {
        ...rawSummary,
        weak: band(rawSummary.weak_count, `[${rates[0]}%,${rates[1]}%)`),
        pass: band(rawSummary.pass_count, `[${rates[1]}%,${rates[2]}%)`),
        good: band(rawSummary.good_count, `[${rates[2]}%,${rates[3]}%)`),
        excellent: band(rawSummary.excellent_count, `[${rates[3]}%,${rates[4]}%]`),
        unlearned: band(rawSummary.unlearned_count, ''),
      },
      rates,
      tree: Array.isArray(info.tree_list) ? info.tree_list : [],
      bad: Array.isArray(info.bad_list) ? info.bad_list : [],
      book: info.book && typeof info.book === 'object' ? info.book : {},
    };
  }

  // 年级视图的班级掌握情况：固定 view_type=grade。
  async loadStudyHistoryClassKnowledge(form) {
    const scope = this.studyHistoryScope({ ...form, viewType: 'grade', studentId: 0 });
    const data = await this.client.request('/tea/study/history/class_knowledge/', { body: {
      ...scope,
      subject_id: Number(form.subjectId) || 0,
      book_id: Number(form.bookId) || 0,
      graph_type: form.graphType === 'knowledge' ? 'knowledge' : 'target',
      view_type: 'grade',
    } });
    return Array.isArray(data?.class_list) ? data.class_list : [];
  }

  // 个性错题：数组或 {q_list,count,cur_page,per_page}；得分率区间默认 0~60。
  async loadStudyHistoryQuestions(form) {
    const body = this.studyHistoryScope({ ...form, studentId: form.studentId });
    Object.assign(body, {
      class_id: Number(form.classId) || 0,
      class_ids: (form.classIds || []).map(Number).filter(id => id > 0),
      subject_id: Number(form.subjectId) || 0,
      q_type_id: Number(form.qTypeId) || 0,
      score_rate_min: Number(form.scoreMin) || 0,
      // 网页 wrongFilter 默认 score_rate_min=0、score_rate_max=60，缺省时补 60。
      score_rate_max: form.scoreMax === undefined || form.scoreMax === null || form.scoreMax === '' ? 60 : Number(form.scoreMax),
      cur_page: Number(form.curPage) || 1,
    });
    const data = await this.client.request('/tea/study/history/questions/', { body });
    const rows = Array.isArray(data) ? data : (Array.isArray(data?.q_list) ? data.q_list : []);
    return {
      questions: rows,
      count: Number(data?.count) || rows.length,
      curPage: Number(data?.cur_page) || Number(form.curPage) || 1,
      perPage: Number(data?.per_page) || 20,
    };
  }

  // ===== 智能推送（网页 SmartPush，证据等级：静态前端证据，无真实抓包样本）=====
  // 班级下拉：STUDY_CLASS_LIST_NEW_V2(1,1) 同时带年级与教材信息，用于组织创建页。
  async loadPushClasses() {
    const data = await this.client.request('/tea/study/new/class/list/v2/', { params: { role: 1, query_book: 1 } });
    this.pushClasses = checkedArray(data, 'class_list', '智能推送班级');
    return this.pushClasses;
  }

  // 知识点 × 班级得分率矩阵：网页 RS_GET_BOOK_KNOWLEDGE_SCORE(book_id, stage 3 时带 grade_id)。
  // k_list 项带 level/type/checked/score_list；cls_list 项带 id/name/grade_name/type/is_select。
  async loadBookKnowledgeScore({ bookId, gradeId = 0 } = {}) {
    if (!bookId) throw new ApiError('请先选择教材');
    const params = { book_id: Number(bookId) };
    if (Number(gradeId)) params.grade_id = Number(gradeId);
    const data = await this.client.request('/rs/get_book_knowledge_score/', { params });
    const info = data && typeof data === 'object' ? data : {};
    // 网页表格列：知识点 + 每个班级得分率 + 年级得分率。score_list 比 cls_list 多一项，
    // 多出的末项没有 class_id，就是年级列；只有数量吻合时才这样取，避免把班级列当成年级。
    const classCount = Array.isArray(info.cls_list) ? info.cls_list.length : 0;
    this.pushKnowledge = {
      bookId: Number(bookId),
      knowledge: (Array.isArray(info.k_list) ? info.k_list : []).map(item => {
        const cells = (Array.isArray(item.score_list) ? item.score_list : []).map(cell => ({
          classId: Number(cell.class_id) || 0,
          score: cell.score === null || cell.score === undefined ? '' : cell.score,
        }));
        const gradeCell = classCount > 0 && cells.length === classCount + 1 ? cells[cells.length - 1] : null;
        return {
          id: Number(item.id) || 0,
          name: item.name || '',
          level: Number(item.level) || 1,
          type: Number(item.type) || 0,
          scoreList: gradeCell ? cells.slice(0, classCount) : cells,
          gradeScore: gradeCell ? gradeCell.score : '',
        };
      }).filter(item => item.id),
      classes: (Array.isArray(info.cls_list) ? info.cls_list : []).map(cls => ({
        id: Number(cls.id) || 0,
        name: cls.name || '',
        gradeName: cls.grade_name || '',
        type: Number(cls.type) || 0,
        // 网页把行政班（type 1）默认勾选，其余班级默认不选。
        selected: Number(cls.type) === 1,
      })).filter(cls => cls.id),
    };
    return this.pushKnowledge;
  }

  // 立即推送：网页 goPush 只提交已勾选的叶子知识点与已选班级。
  // 服务端仍会按学生掌握情况生成个性作业，因此这里保持 kids/cls_ids 原顺序。
  async submitIntelPush({ bookId, kids = [], clsIds = [] } = {}) {
    if (!Number(bookId)) throw new ApiError('请先选择教材');
    const knowledgeIds = (kids || []).map(Number).filter(id => id > 0);
    const classIds = (clsIds || []).map(Number).filter(id => id > 0);
    if (!knowledgeIds.length) throw new ApiError('请至少勾选一个知识点');
    if (!classIds.length) throw new ApiError('请至少选择一个推送班级');
    return this.client.request('/rs/intel_push/', { body: { book_id: Number(bookId), kids: knowledgeIds, cls_ids: classIds } });
  }

  // 记录结果：网页 goResult 对 301 用 object_type 6，其余按资源类型换算。
  async loadPushRecordResults({ objectId, objectType = 6, classId = 0 } = {}) {
    if (!objectId) throw new ApiError('查看推送结果缺少记录 ID');
    const params = { object_id: Number(objectId), object_type: Number(objectType) || 6 };
    if (Number(classId)) params.class_id = Number(classId);
    const data = await this.client.request('/tea/test/teaching/object/result/', { params });
    if (!data || !Array.isArray(data.stu_list)) throw new ApiError('推送结果响应格式不符合预期');
    return data;
  }

  // 学生作答详情：TEACHING_OBJECT_STU_RESULT(object_id, object_type, stu_id)，q_list[].ask_list[]。
  async loadPushStudentDetail({ objectId, objectType = 6, stuId } = {}) {
    if (!objectId || !stuId) throw new ApiError('查看学生详情缺少对象或学生 ID');
    const data = await this.client.request('/tea/test/teaching/object/stu/detail/', {
      params: { object_id: Number(objectId), object_type: Number(objectType) || 6, stu_id: Number(stuId) },
    });
    if (!data || !Array.isArray(data.q_list)) throw new ApiError('学生作答响应格式不符合预期');
    return data;
  }

  // 催交：网页 urgePush → POST /tea/test/personalise_reminder/ {per_id}。
  async remindPush(perId) {
    if (!Number(perId)) throw new ApiError('请选择要催交的推送');
    return this.client.request('/tea/test/personalise_reminder/', { body: { per_id: Number(perId) } });
  }

  // 删除推送：网页 delete_obj → GET /tea/test/v2/del/personalise/?per_id=，删除后学生不可见。
  async deletePush(perId) {
    if (!Number(perId)) throw new ApiError('请选择要删除的推送');
    return this.client.request('/tea/test/v2/del/personalise/', { params: { per_id: Number(perId) } });
  }

  // 推送批改列表：网页 /correct_list?pageType=4 → TEACHING_PUSH_CORRECT_LIST(per_id)。
  async loadPushCorrection(perId) {
    if (!Number(perId)) throw new ApiError('请选择要批改的推送');
    const data = await this.client.request('/tea/test/v2/push/correct/list/', { params: { per_id: Number(perId) } });
    if (!data || typeof data !== 'object') throw new ApiError('推送批改响应格式不符合预期');
    return data;
  }

  // 推送批改单个题目：网页 CorrectPage.getData 走
  // /tea/test/v2/push/correct/question/?per_id=&q_id=&ask_id=&type=（type 0 全部 / 1 未批 / 2 待审 / 3 已审）。
  async loadPushCorrectionQuestion({ perId, qId, askId, type = 0 } = {}) {
    if (!perId || !qId || !askId) throw new ApiError('批改题目缺少 per_id/q_id/ask_id');
    const data = await this.client.request('/tea/test/v2/push/correct/question/', {
      params: { per_id: Number(perId), q_id: Number(qId), ask_id: Number(askId), type: Number(type) || 0 },
    });
    if (!data || !Array.isArray(data.ask_list) || !data.ask_list.length) throw new ApiError('批改题目响应格式不符合预期');
    return data;
  }

  // 提交批改：网页 submitCorrectionData 的 pageType 4 分支。
  // result 1 答对 / 2 答错 / 3 半对；有分值（ask_score>0）时 score 为实际分，否则为 1-99 的百分比。
  async submitPushCorrection({ perId, question, ask, student, result, score = 0, remark = '', imageUrl = '' } = {}) {
    if (!Number(perId)) throw new ApiError('提交批改缺少推送记录 ID');
    if (!student || !student.stu_id) throw new ApiError('提交批改缺少学生');
    if (!question || !question.q_id || !ask || !ask.ask_id) throw new ApiError('提交批改缺少题目或小问');
    if (imageUrl && (typeof imageUrl !== 'string' || !/^https:\/\/file\.5gzhike\.com\//.test(imageUrl))) throw new ApiError('批注图片 URL 不可信');
    const verdict = Number(result);
    if (![1, 2, 3].includes(verdict)) throw new ApiError('请先选择批改结论（1 答对 / 2 答错 / 3 半对）');
    const askScore = Number(question.ask_score) || 0;
    let finalScore = 0;
    if (verdict === 1) finalScore = askScore;
    if (verdict === 3) {
      const value = Number(score);
      if (askScore) {
        if (!Number.isInteger(value) || value < 1 || value > askScore - 1) throw new ApiError(`半对分数需为 1-${askScore - 1} 的整数`);
      } else if (!Number.isInteger(value) || value < 1 || value > 99) {
        throw new ApiError('该题没有分值，半对需填写 1-99 的正确率');
      }
      finalScore = value;
    }
    // 网页把 answer_new 里 r_type 2（图片）的项去掉 preview_url 后回传，服务端据此保留批注。
    const answerNew = (student.answer_new || [])
      .filter(item => Number(item.r_type) === 2)
      .map(item => { const copy = { ...item }; delete copy.preview_url; return copy; });
    return this.client.request('/tea/test/v2/push/correct/submit/', { body: {
      per_id: Number(perId),
      test_id: Number(student.test_id) || 0,
      test_detail_id: Number(student.test_detail_id) || 0,
      q_id: Number(question.q_id),
      ask_id: Number(ask.ask_id),
      result: verdict,
      remake: remark || '',
      // 终端不做图片批注，image_url 保持空串，服务端按无批注保存。
      image_url: String(imageUrl || ''),
      task_detail_id: Number(student.task_detail_id) || 0,
      answer_new: answerNew,
      // 网页 mark_review：学生当前处于 AI 批改待审核（correct_status 2）时标记为复核。
      mark_review: Number(student.correct_status) === 2 ? 1 : 0,
      score: finalScore,
      origin_score: askScore,
    } });
  }

  // 推送历史（v2）：begin_time/end_time 为秒级时间戳，object_type 0 全部 / 3 讲义 / 1 作业 / 2 考试 / 4 智能。
  // 服务端 push_time 是秒级时间戳，网页 formatTime 转成 YYYY-MM-DD HH:mm；这里同步归一化，避免各页面重复换算。
  async loadPushHistory({ beginTime, endTime, objectType = 0, curPage = 1, perPage = 5 } = {}) {
    if (!beginTime || !endTime) throw new ApiError('请先选择时间范围');
    const data = await this.client.request('/tea/test/v2/push/list/', {
      params: { begin_time: Number(beginTime), end_time: Number(endTime), object_type: objectType, per_page: perPage, cur_page: curPage },
    });
    const rows = checkedArray(data, 'push_list', '推送历史');
    this.pushHistory = rows.map(row => {
      const seconds = Number(row.push_time);
      const date = Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : null;
      const pad = value => String(value).padStart(2, '0');
      return {
        ...row,
        pushTime: date
          ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
          : (row.push_time ?? ''),
        pushStudents: Array.isArray(row.push_stu_list) ? row.push_stu_list.filter(Boolean) : [],
      };
    });
    const count = Number(data?.count) || 0;
    const pageSize = Number(data?.per_page) || perPage;
    this.pushHistoryMeta = {
      count, curPage: Number(data?.cur_page) || curPage, perPage: pageSize,
      numPages: Number(data?.num_pages) || (count ? Math.max(1, Math.ceil(count / pageSize)) : 1),
      objectType,
    };
    return this.pushHistory;
  }

  async loadMoralEvaluations({ type = 0, teaId, beginTime = '', endTime = '', curPage = 1, perPage = 10 } = {}) {
    if (!teaId) throw new ApiError('缺少教师 ID，无法查询德育考评');
    const data = await this.client.request('/moral/evaluate/list/', { params: { type, tea_id: teaId, begin_time: beginTime, end_time: endTime, cur_page: curPage, per_page: perPage } });
    this.moralEvaluations = checkedArray(data, 'evaluate_list', '德育考评列表');
    // 网页列表返回 total_num/cur_page；缺省时按当前页条数估算，避免分页控件失效。
    const count = Number(data?.total_num) || 0;
    this.moralMeta = {
      count, curPage: Number(data?.cur_page) || curPage, perPage,
      numPages: count ? Math.max(1, Math.ceil(count / perPage)) : 1,
      type, beginTime, endTime,
    };
    return this.moralEvaluations;
  }

  async loadMoralEvaluateEdit(eid = 0, date = '') {
    const data = await this.client.request('/moral/evaluate/edit/', { params: { eid: Number(eid) || 0, date } });
    const info = data && typeof data === 'object' ? data : {};
    return {
      eid: Number(info.eid) || 0,
      name: info.e_name || '',
      date: info.date || date,
      tmpName: info.tmp_name || '',
      tmpId: Number(info.tmp_id) || 0,
      tmpStatus: Number(info.tmp_status) || 0,
      pwNum: Number(info.pw_num) || 0,
      targets: Array.isArray(info.target_list) ? info.target_list : [],
      classes: Array.isArray(info.grade_cls_list) ? info.grade_cls_list : [],
      details: Array.isArray(info.e_detail_list) ? info.e_detail_list : [],
    };
  }

  async loadMoralEvaluateDetail(eid) {
    if (!Number(eid)) throw new ApiError('请选择考评记录');
    const data = await this.client.request('/moral/evaluate/detail/', { params: { eid: Number(eid) } });
    const info = data && typeof data === 'object' ? data : {};
    return {
      eid: Number(eid),
      name: info.e_name || '',
      type: Number(info.type) || 0,
      date: info.date || '',
      tmpName: info.tmp_name || '',
      pwNum: Number(info.pw_num) || 0,
      classes: Array.isArray(info.cls_list) ? info.cls_list : [],
      targets: Array.isArray(info.target_list) ? info.target_list : [],
    };
  }

  // 导出表格：网页 AssessmentDetails.exportTable 调 export_table，再把
  // (target_list, cls_list, e_name, desc) 交给 templateView 预览；接口返回 JSON，不是 XLSX 文件。
  async loadMoralEvaluateExport(eid) {
    if (!Number(eid)) throw new ApiError('请选择考评记录');
    const data = await this.client.request('/moral/evaluate/export_table/', { params: { eid: Number(eid) } });
    const info = data && typeof data === 'object' ? data : {};
    return {
      eid: Number(eid),
      name: info.e_name || '',
      desc: info.desc || '',
      targets: Array.isArray(info.target_list) ? info.target_list : [],
      classes: Array.isArray(info.cls_list) ? info.cls_list : [],
    };
  }

  async loadMoralEvaluateClassDetail(eid, clsId) {
    if (!Number(eid) || !Number(clsId)) throw new ApiError('请选择考评记录与班级');
    const data = await this.client.request('/moral/evaluate/cls_detail/', { params: { eid: Number(eid), cls_id: Number(clsId) } });
    const info = data && typeof data === 'object' ? data : {};
    return {
      date: info.date || '',
      type: Number(info.type) || 0,
      sumScore: info.sum_score === undefined || info.sum_score === null ? '' : info.sum_score,
      targets: Array.isArray(info.target_list) ? info.target_list : [],
    };
  }

  async saveMoralEvaluate(entry) {
    const eid = Number(entry?.eid) || 0;
    const name = String(entry?.name || '').trim();
    const details = (Array.isArray(entry?.details) ? entry.details : []).map(item => ({
      cls_id: Number(item.cls_id) || 0,
      target_id: Number(item.target_id) || 0,
      score: Number(item.score) || 0,
      desc: String(item.desc || ''),
    }));
    if (!name) throw new ApiError('考评名称不能为空');
    if (!details.length || details.some(item => !item.cls_id || !item.target_id)) throw new ApiError('请填写至少一个班级的指标分数');
    return this.client.request('/moral/evaluate/save/', { body: { eid, e_name: name, e_detail_list: details } });
  }

  async loadMoralTemplates({ name = '', curPage = 1, perPage = 10 } = {}) {
    const data = await this.client.request('/moral/temp/list/', { params: { name, cur_page: curPage, per_page: perPage } });
    this.moralTemplates = checkedArray(data, 'tmp_list', '德育模板列表');
    return this.moralTemplates;
  }

  async loadMoralPraiseWarn({ type = 0, clsId = 0, beginTime = '', endTime = '', curPage = 1, perPage = 10 } = {}) {
    const data = await this.client.request('/moral/praise_warn/list/', { params: { type, cls_id: clsId, begin_time: beginTime, end_time: endTime, cur_page: curPage, per_page: perPage } });
    this.moralPraiseWarn = checkedArray(data, 'pw_list', '表扬警示列表');
    return this.moralPraiseWarn;
  }

  async loadMoralPraiseWarnClasses() {
    const data = await this.client.request('/moral/praise_warn/cls_list/');
    return checkedArray(data, 'cls_list', '表扬警示班级列表');
  }

  async loadMoralPraiseWarnStudents(clsId) {
    if (!Number(clsId)) throw new ApiError('请选择班级');
    const data = await this.client.request('/moral/praise_warn/stu_list/', { params: { cls_id: Number(clsId) } });
    return checkedArray(data, 'stu_list', '班级学生列表');
  }

  async loadMoralPraiseWarnEdit(pwId = 0, date = '') {
    const data = await this.client.request('/moral/praise_warn/edit/', { params: { pw_id: Number(pwId) || 0, date } });
    const info = data && typeof data === 'object' ? data : {};
    return {
      pwId: Number(info.pw_id) || 0,
      pwType: Number(info.pw_type) || 1,
      classId: Number(info.cls_id) || 0,
      studentId: Number(info.stu_id) || 0,
      targetId: Number(info.relate_target_id) || 0,
      date: info.date || date,
      desc: info.desc || '',
      classes: Array.isArray(info.cls_list) ? info.cls_list : [],
      targets: Array.isArray(info.target_list) ? info.target_list : [],
    };
  }

  async deleteMoralPraiseWarn(pwId) {
    if (!Number(pwId)) throw new ApiError('请选择有效记录');
    return this.client.request('/moral/praise_warn/delete/', { params: { pw_id: Number(pwId) } });
  }

  async loadMoralSettings() {
    const data = await this.client.request('/moral/set/get/');
    if (!data?.set_info) throw new ApiError('德育设置响应格式不符合预期');
    this.moralSettings = data;
    return data;
  }

  async saveMoralPraiseWarn(entry) {
    const body = {
      pw_id: Number(entry?.pwId) || 0,
      pw_type: Number(entry?.pwType) || 0,
      cls_id: Number(entry?.classId) || 0,
      stu_id: Number(entry?.studentId) || 0,
      relate_target_id: Number(entry?.targetId) || 0,
      date: String(entry?.date || ''),
      desc: String(entry?.desc || '').trim(),
    };
    if (![1, 2].includes(body.pw_type)) throw new ApiError('请选择表扬或警示类型');
    if (!body.cls_id || !body.relate_target_id || !body.date) throw new ApiError('请选择班级、指标和日期');
    if (!body.desc) throw new ApiError('请填写描述');
    if ([...body.desc].length > 20) throw new ApiError('描述最多 20 个字符');
    return this.client.request('/moral/praise_warn/save/', { body });
  }

  async loadMoralTemplateDetail(tmpId = 0) {
    const data = await this.client.request('/moral/temp/edit/', { params: { tmp_id: Number(tmpId) || 0 } });
    const info = data && typeof data === 'object' ? data : {};
    return {
      tmpId: Number(info.tmp_id) || 0,
      curTmpId: Number(info.cur_tmp_id) || 0,
      name: info.tmp_name || '',
      desc: info.desc || '',
      status: Number(info.status) || 0,
      targets: Array.isArray(info.target_list) ? info.target_list : [],
    };
  }

  async addMoralTemplateTarget({ tmpId, name, desc = '', parentId, score = 0, type = 'leaf' } = {}) {
    const targetName = String(name || '').trim();
    if (!Number(tmpId)) throw new ApiError('请先保存模板再添加指标');
    if (!targetName || [...targetName].length > 40) throw new ApiError('指标名称需 1～40 个字符');
    if (!Number(parentId)) throw new ApiError('请选择上级指标');
    const body = type === 'group'
      ? { tmp_id: Number(tmpId), target_name: targetName, target_desc: String(desc || ''), level: 2, is_node: 0, target_score: 0, parent_id: Number(parentId) }
      : { tmp_id: Number(tmpId), target_name: targetName, target_desc: String(desc || ''), level: 3, is_node: 1, target_score: Number(score) || 0, parent_id: Number(parentId) };
    const data = await this.client.request('/moral/temp/add_target/', { body });
    return { targetId: Number(data?.target_id) || 0, status: Number(data?.status) || 0 };
  }

  async saveMoralTemplate(entry) {
    const body = {
      tmp_id: Number(entry?.tmpId) || 0,
      cur_tmp_id: Number(entry?.curTmpId) || 0,
      desc: String(entry?.desc || ''),
      tmp_name: String(entry?.name || '').trim(),
      status: Number(entry?.status) ? 1 : 0,
      statusSwitch: Boolean(entry?.statusSwitch),
      is_change: Number(entry?.isChange) || 0,
      target_list: Array.isArray(entry?.targets) ? entry.targets : [],
      del_target_list: Array.isArray(entry?.delTargets) ? entry.delTargets : [],
    };
    if (!body.tmp_name || [...body.tmp_name].length > 20) throw new ApiError('模板名称需 1～20 个字符');
    return this.client.request('/moral/temp/save/', { body });
  }

  async loadMoralTeachers() {
    const data = await this.client.request('/moral/set/tea_list/');
    return checkedArray(data, 'tea_list', '德育教师列表');
  }

  async saveMoralSettings({ daySet, weekSet, moonSet, teaIds = [] } = {}) {
    const day = String(daySet || '').trim();
    const week = String(weekSet || '').trim();
    const moon = String(moonSet || '').trim();
    if (!day || !week || !moon) throw new ApiError('日/周/月命名串都不能为空');
    return this.client.request('/moral/set/save/', { body: { day_set: day, week_set: week, moon_set: moon, tea_list: teaIds.map(Number).filter(id => id > 0) } });
  }

  async deleteMoralTemplate(tmpId) {
    if (!tmpId) throw new ApiError('请选择要删除的模板');
    return this.client.request('/moral/temp/delete/', { params: { tmp_id: tmpId } });
  }

  // ===== 讲义创建 / 编辑 / 删除 / 撤回 / 发送（前端源码确认的字段契约） =====

  async loadCurrentCatalog() {
    const data = await this.client.request('/tea/test/teaching/user/current/catalog/');
    if (!data || typeof data !== 'object') throw new ApiError('当前目录响应格式不符合预期');
    this.currentCatalog = data;
    return data;
  }
  async loadHandoutDetail(teaHandoutsId) {
    if (!teaHandoutsId) throw new ApiError('请选择要查看的讲义');
    const data = await this.client.request('/tea/test/common/handouts/info/', { params: { tea_handouts_id: teaHandoutsId } });
    if (!data || typeof data !== 'object') throw new ApiError('讲义详情响应格式不符合预期');
    this.handoutDetail = data;
    return data;
  }

  // 前端 dataSave 构建：id/old_catalog_id/catalog_id/name/share_type/cls_ids/start_time/resource_list；
  // resource_list 逐项只保留 id/resource_id/resource_type/name/level，仅 resource_type===0 的分组保留 name。
  // start_time 原样发送（日期串），不套用作业的毫秒转秒规则。
  async saveHandout({ id = 0, catalogId, oldCatalogId, name, shareType = 0, clsIds = [], startTime = '', resources = [] } = {}) {
    if (!catalogId) throw new ApiError('讲义缺少教材目录，无法保存');
    if (!name || !name.trim()) throw new ApiError('请填写讲义名称（1-40 字）');
    const trimmed = name.trim();
    if ([...trimmed].length < 1 || [...trimmed].length > 40) throw new ApiError('讲义名称需在 1-40 字之间');
    if (!Array.isArray(clsIds) || !clsIds.length) throw new ApiError('请至少选择一个适用班级');
    if (!startTime) throw new ApiError('请填写上课时间');
    if (!Array.isArray(resources) || !resources.length) throw new ApiError('讲义内容不能为空，请先选择素材或习题');
    const body = {
      id: id || 0,
      old_catalog_id: oldCatalogId || catalogId,
      catalog_id: catalogId,
      name: trimmed,
      share_type: shareType,
      cls_ids: clsIds,
      start_time: startTime,
      resource_list: resources.map(item => ({
        id: item.id || 0,
        resource_id: item.resource_id || 0,
        resource_type: item.resource_type ?? 0,
        name: Number(item.resource_type) === 0 ? (item.name || '') : '',
        level: item.level ?? 0,
      })),
    };
    return this.client.request('/tea/test/teaching/make/handouts/info/', { body });
  }

  // delRS：COMMON_DELETE_RESOURCE(object_id, 3)，讲义 object_type=3，cls_id 缺省 0。
  async deleteHandout(teaHandoutsId) {
    if (!teaHandoutsId) throw new ApiError('请选择要删除的讲义');
    return this.client.request('/tea/test/common/delete/resource/', { params: { object_id: teaHandoutsId, object_type: 3, cls_id: 0 }, body: {} });
  }

  // recallRS：撤回已发送的讲义。
  async recallHandout(teaHandoutsId) {
    if (!teaHandoutsId) throw new ApiError('请选择要撤回的讲义');
    return this.client.request('/tea/test/common/send/teaching/handouts/back/', { body: { tea_handouts_id: teaHandoutsId } });
  }

  // 发送弹窗收件人：网页 send_dialog 用 TEACHING_CLASS_GROUP_STU(subject_id)，
  // 响应 class_list[].group_list / stu_list 供按班级、按小组、按学生三种方式勾选。
  async loadHandoutSendTargets(subjectId) {
    const id = Number(subjectId) || Number(this.currentCatalog?.subject_id) || 0;
    if (!id) throw new ApiError('缺少学科 ID，无法读取发送对象');
    const data = await this.client.request('/tea/test/teaching/class/group/stu/list/', { params: { subject_id: id } });
    this.handoutSendTargets = checkedArray(data, 'class_list', '发送对象').map(cls => ({
      id: Number(cls.id),
      name: cls.name || '',
      gradeName: cls.grade_name || '',
      groups: (cls.group_list || []).map(g => ({ id: Number(g.id), name: g.name || '', type: Number(g.type) || 0 })),
      students: (cls.stu_list || []).map(s => ({ id: Number(s.id), name: s.name || '' })),
    }));
    return this.handoutSendTargets;
  }

  // send_type：1 全部班级、2 按组、3 按学生；class_list 项 {id,name,group_list,stu_list}，仅选中目标进入对应数组。
  async sendHandout({ teaHandoutsId, sendType, classList = [] } = {}) {
    if (!teaHandoutsId) throw new ApiError('请选择要发送的讲义');
    if (![1, 2, 3].includes(sendType)) throw new ApiError('发送类型需为 1 班级 / 2 小组 / 3 学生');
    if (!Array.isArray(classList) || !classList.length) throw new ApiError('请选择发送目标');
    const payload = classList.map(item => ({
      id: item.id,
      name: item.name || '',
      group_list: sendType === 2 ? (item.group_list || []).map(g => ({ id: g.id, name: g.name || '', type: g.type ?? 0 })) : [],
      stu_list: sendType === 3 ? (item.stu_list || []).map(s => ({ id: s.id, name: s.name || '' })) : [],
    }));
    return this.client.request('/tea/test/common/send/teaching/handouts/info/', { body: { tea_handouts_id: teaHandoutsId, send_type: sendType, class_list: payload } });
  }


  // 复制/移动讲义：网页 COMMON_COPY_HANOUTS_INFO(tea_handouts_id, catalog_id, type)，
  // type 2=复制到、1=移动到；目标章节由 catalog-dialog 的教材 + 章节树选择。
  async copyHandout({ teaHandoutsId, catalogId, type }) {
    if (!teaHandoutsId) throw new ApiError('请选择要复制或移动的讲义');
    if (!catalogId) throw new ApiError('请选择目标章节');
    if (![1, 2].includes(Number(type))) throw new ApiError('类型需为 1 移动 / 2 复制');
    return this.client.request('/tea/test/common/copy/handouts/info/', {
      params: { tea_handouts_id: teaHandoutsId, catalog_id: Number(catalogId), type: Number(type) },
    });
  }

  // 网页教材选择器（change_book）使用 TEACHING_BOOK_ALL；资源筛选仍走 TEACHING_BOOK。
  async loadBooks() {
    const stageId = await this.loadStage();
    const data = await this.client.request('/tea/test/teaching/book_all/', { params: { stage_id: stageId } });
    if (!Array.isArray(data)) throw new ApiError('教材列表响应格式不符合预期');
    this.books = data;
    return data;
  }

  async loadBookTree() {
    const stageId = Number(await this.loadStage());
    if (![1, 2, 3].includes(stageId)) throw new ApiError('教材树读取缺少有效学段');
    const data = await this.client.request('/tea/test/common/book/tree/', { body: { stage_id: stageId } });
    if (!Array.isArray(data?.book_tree) || data.book_tree.some(item => !item || typeof item !== 'object' || Array.isArray(item) || !Number.isSafeInteger(Number(item.value)) || Number(item.value) <= 0 || typeof item.prefix !== 'string')) throw new ApiError('教材树响应缺少有效学科 value/prefix');
    return data.book_tree;
  }

  paperContext() {
    return {
      uid: this.client.uid || '',
      name: String(this.teacherInfo?.tea_name || this.teacherName || ''),
      _from: 2,
      stage_id: Number(this.stageId || 0),
      subject_id: Number(this.currentCatalog?.subject_id) || 0,
      uuid: this.client.uuid,
    };
  }

  async loadPaperContext() {
    const context = this.paperContext();
    if (!context.name) {
      const profile = await this.client.request('/tea/test/teaching/tea/info/');
      context.name = String(profile?.tea_name || '');
      if (context.name) this.teacherInfo = profile;
    }
    if (!context.stage_id) context.stage_id = await this.loadStage();
    if (!context.subject_id) {
      const catalog = this.currentCatalog || await this.loadCurrentCatalog();
      context.subject_id = Number(catalog.subject_id) || 0;
    }
    if (!context.uid || !context.name || !context.stage_id || !context.subject_id) throw new ApiError('试卷解析资源上下文不完整：需要登录教师、学段和学科信息');
    return context;
  }

  async loadPaperTasks({ fileName = '', status = '', startDate = '', endDate = '', page = 1, pageSize = 10 } = {}) {
    const context = await this.loadPaperContext();
    const data = await this.client.request('/api/tasks', {
      apiHost: 'paper', context,
      params: { file_name: String(fileName), status: String(status), start_date: String(startDate), end_date: String(endDate), page: Number(page) || 1, page_size: Number(pageSize) || 10 },
    });
    if (!data || !Array.isArray(data.items)) throw new ApiError('解析任务列表响应缺少 items 数组');
    this.paperTasks = data.items;
    this.paperTaskMeta = { page: Number(data.page) || 1, totalPage: Number(data.total_page) || 1, total: Number(data.total) || 0, pageSize: Number(data.page_size) || Number(pageSize) || 10 };
    return this.paperTasks;
  }

  async loadPaperTaskDetail(taskId) {
    const id = Number(taskId);
    if (!id) throw new ApiError('解析任务缺少有效 task_id');
    const data = await this.client.request('/api/extract/detail', { apiHost: 'paper', context: await this.loadPaperContext(), params: { task_id: id } });
    if (!data || typeof data !== 'object' || Array.isArray(data) || !('status' in data)) throw new ApiError('解析任务详情响应缺少 status');
    this.paperTaskDetail = data;
    return data;
  }

  async createPaperParseTask({ mode, urls, book } = {}) {
    if (this.paperTaskCreateUncertain) throw new ApiError('上次试卷解析创建结果未知，请先到网页核对；不会重试');
    const context = await this.loadPaperContext();
    if (!book || Number(book.stage_id) !== Number(context.stage_id) || Number(book.subject_id) !== Number(context.subject_id) || !Number(book.press_id) || !Number(book.grade_id) || !Number(book.volume_id) || !Number(book.book_id)) throw new ApiError('请从当前教师教材目录选择完整教材信息后再上传');
    if (!Array.isArray(urls) || !urls.length || urls.some(url => { try { const parsed = new URL(url); return parsed.protocol !== 'https:' || parsed.hostname !== 'gxketang.oss-cn-beijing.aliyuncs.com' || !parsed.pathname.startsWith('/paper_cutting/'); } catch { return true; } })) throw new ApiError('试卷文件地址不符合网页 OSS 上传规则');
    if (mode === 'pdf' && urls.length !== 1 || mode === 'image' && urls.length > 20 || !['pdf', 'image'].includes(mode)) throw new ApiError('试卷文件类型或数量不符合网页限制');
    const key = `${mode}:${urls.join('|')}`;
    if (this.paperTaskCreateStarted.has(key)) throw new ApiError('这些试卷文件已提交创建请求，请先刷新任务列表核对');
    const body = Object.fromEntries(['stage_id', 'subject_id', 'press_id', 'grade_id', 'volume_id', 'book_id'].map(field => [field, Number(field === 'stage_id' || field === 'subject_id' ? context[field] : book[field])]));
    if (mode === 'pdf') body.pdf_url = urls[0];
    else body.image_url = urls;
    this.paperTaskCreateStarted.add(key);
    this.paperTaskCreateUncertain = true;
    try {
      const data = await this.client.request('/api/extract', { apiHost: 'paper', context, body });
      const taskId = Number(data?.task_id);
      if (!Number.isSafeInteger(taskId) || taskId <= 0) throw new ApiError('解析任务创建响应缺少有效 task_id，结果未知');
      this.paperTaskCreateUncertain = false;
      return taskId;
    } catch (error) {
      this.paperTaskCreateUncertain = Boolean(error?.uncertain || /结果未知/.test(error?.message || ''));
      throw error;
    }
  }

  async uploadAndCreatePaperParseTask({ filePaths, book, progress, clientFactory, now } = {}) {
    if (this.paperTaskCreateUncertain) throw new ApiError('上次试卷解析创建结果未知，请先到网页核对；不会重试');
    const { readPaperParseFiles, uploadPaperParseFiles } = require('./oss-upload');
    let prepared;
    try { prepared = await readPaperParseFiles(filePaths); }
    catch (error) { throw new ApiError(error.message); }
    const context = await this.loadPaperContext();
    if (!book || Number(book.stage_id) !== Number(context.stage_id) || Number(book.subject_id) !== Number(context.subject_id) || !Number(book.press_id) || !Number(book.grade_id) || !Number(book.volume_id) || !Number(book.book_id)) throw new ApiError('请从当前教师教材目录选择完整教材信息后再上传');
    const credentials = await this.client.request('/public/get_oss_token/', { apiHost: 'material', context, params: { type: 2 } });
    let urls;
    try {
      const factory = clientFactory || (options => { const { Upload } = require('ali-oss'); return new Upload(options); });
      urls = await uploadPaperParseFiles(credentials, prepared.files, { clientFactory: factory, progress, now });
    } catch (error) {
      this.paperTaskCreateUncertain = true;
      throw new ApiError(error.message || '试卷 OSS 上传失败');
    }
    return this.createPaperParseTask({ mode: prepared.mode, urls, book });
  }

  async loadPaperTaskParse({ taskId, questionIndex = '' } = {}) {
    const id = Number(taskId);
    if (!id) throw new ApiError('解析结果查询缺少有效 task_id');
    const index = questionIndex === '' || questionIndex === null || questionIndex === undefined ? '' : String(questionIndex);
    if (index && !/^\d+(,\d+)*$/.test(index)) throw new ApiError('题目序号必须是网页返回的数字索引');
    const data = await this.client.request('/api/extract/parse', {
      apiHost: 'paper', context: await this.loadPaperContext(),
      params: { task_id: id, question_indexs: index },
    });
    if (!data || typeof data !== 'object' || Array.isArray(data) || !('status' in data)) throw new ApiError('解析结果响应缺少 status');
    this.paperTaskParseResult = data;
    return data;
  }

  async loadPrintablePaper(paperId) {
    const id = Number(paperId) || 0;
    if (!id) throw new ApiError('缺少有效试卷 ID');
    const data = await this.client.request('/tea/serve/get/html/data/', { params: { paper_id: id, is_top: 1 } });
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.group)) throw new ApiError('试卷预览响应缺少 group 列表');
    this.printablePaper = { paperId: id, name: String(data.name || ''), top: data.top ?? null, groups: data.group };
    return this.printablePaper;
  }

  async createPrintablePaperPdf({ paperId, paperName, answer } = {}) {
    if (this.paperPdfTaskWriteUncertain) throw new ApiError('上次 PDF 生成结果未知，请到网页核对后再继续');
    const id = Number(paperId) || 0;
    if (!id || typeof paperName !== 'string' || !paperName.trim() || ![0, 1].includes(Number(answer))) throw new ApiError('PDF 生成参数不完整');
    const key = `${id}:${Number(answer)}`;
    if (this.paperPdfTasks.has(key)) throw new ApiError('该试卷和答案选项已请求生成，请使用已有任务或到网页核对');
    try {
      const data = await this.client.request('/tea/serve/make/pdf/', { body: { paper_id: id, paper_name: paperName, answer: Number(answer) } });
      const taskId = Number(data?.task_id) || 0;
      if (!taskId) { this.paperPdfTaskWriteUncertain = true; throw new ApiError('PDF 生成响应缺少 task_id，结果未知，请到网页核对'); }
      this.paperPdfTasks.set(key, { taskId, paperId: id, answer: Number(answer), status: 'pending' });
      return taskId;
    } catch (error) {
      if (error?.uncertain) this.paperPdfTaskWriteUncertain = true;
      else if (!(error instanceof ApiError) || /缺少 task_id/.test(error.message)) this.paperPdfTaskWriteUncertain = true;
      throw error;
    }
  }

  async loadPrintablePaperPdfStatus(taskId) {
    const id = Number(taskId) || 0;
    if (!id) throw new ApiError('PDF 状态查询缺少 task_id');
    const data = await this.client.request('/tea/serve/check/pdf/status/', { params: { task_id: id } });
    const status = Number(data?.status);
    if (![0, 1, 2].includes(status)) throw new ApiError('PDF 状态响应缺少有效 status');
    let downloadUrl = '';
    if (status === 1) {
      try {
        const url = new URL(data.download_url);
        if (url.protocol !== 'https:' || !['tea.5gzhike.com', 'file.5gzhike.com'].includes(url.hostname.toLowerCase()) || url.username || url.password) throw new Error('unsafe');
        downloadUrl = url.toString();
      } catch { throw new ApiError('PDF 已完成但下载地址无效或不受信任；请到网页核对'); }
    }
    const current = [...this.paperPdfTasks.values()].find(task => task.taskId === id);
    if (current) Object.assign(current, { status, downloadUrl });
    return { taskId: id, status, downloadUrl };
  }

  async loadPrintablePaperPdfStatusByTask(taskId) {
    const status = await this.loadPrintablePaperPdfStatus(taskId);
    if (status.status === 0) return { ...status, label: '生成中' };
    if (status.status === 1) return { ...status, label: '已完成' };
    return { ...status, label: '生成失败' };
  }

  async deletePaperTaskQuestion({ taskId, questionIndex, questionCount } = {}) {
    if (this.paperQuestionDeleteUncertain) throw new ApiError('上次切题删除结果未知，请到网页核对后再继续');
    const id = Number(taskId) || 0;
    const index = Number(questionIndex);
    const count = Number(questionCount) || 0;
    if (!id || !Number.isSafeInteger(index) || index < 0) throw new ApiError('删除切题缺少有效任务或题目索引');
    if (count <= 1) throw new ApiError('至少保留一道题，不能删除最后一道题');
    const key = `${id}:${index}`;
    if (this.paperDeletedQuestions.has(key)) throw new ApiError('该题删除请求已发送，请先到网页核对');
    try {
      const data = await this.client.request('/api/extract/question/delete', { apiHost: 'paper', context: await this.loadPaperContext(), body: { task_id: id, question_index: index } });
      this.paperDeletedQuestions.add(key);
      return data;
    } catch (error) {
      if (error?.uncertain) this.paperQuestionDeleteUncertain = true;
      throw error;
    }
  }

  async reparsePaperTaskQuestion({ taskId, questionIndex } = {}) {
    if (this.paperQuestionParseUncertain) throw new ApiError('上次题目重新解析结果未知，请到网页核对后再继续');
    const id = Number(taskId) || 0;
    const index = Number(questionIndex);
    if (!id || !Number.isSafeInteger(index) || index < 0) throw new ApiError('重新解析缺少有效任务或题目索引');
    const key = `${id}:${index}`;
    if (this.paperParsedQuestions.has(key)) throw new ApiError('该题已请求重新解析，请先刷新任务详情核对');
    try {
      const data = await this.client.request('/api/question-parse', {
        apiHost: 'paper', context: await this.loadPaperContext(),
        body: { task_id: id, questions: [{ question_index: index }] },
      });
      this.paperParsedQuestions.add(key);
      return data;
    } catch (error) {
      if (error?.uncertain) this.paperQuestionParseUncertain = true;
      throw error;
    }
  }

  async verifyPaperTaskQuestion({ taskId, question } = {}) {
    if (this.paperQuestionVerifyUncertain) throw new ApiError('上次题目校验结果未知，请到网页核对后再继续');
    const id = Number(taskId) || 0;
    const questionIndex = Number(question?.id);
    if (!id || !Number.isSafeInteger(questionIndex) || questionIndex < 0) throw new ApiError('题目校验缺少有效任务或网页题目 ID');
    if (typeof question?.text !== 'string' || question.question_mode === undefined || question.question_mode === null) throw new ApiError('题目详情未提供网页校验所需的 text/question_mode，未发送请求');
    const key = `${id}:${questionIndex}`;
    if (this.paperVerifiedQuestions.has(key)) throw new ApiError('该题已请求校验，请先刷新任务详情核对');
    try {
      const data = await this.client.request('/api/extract/questions', {
        apiHost: 'paper', context: await this.loadPaperContext(),
        body: { task_id: id, question_index: questionIndex, text: question.text, question_mode: question.question_mode },
      });
      this.paperVerifiedQuestions.add(key);
      return data;
    } catch (error) {
      if (error?.uncertain) this.paperQuestionVerifyUncertain = true;
      throw error;
    }
  }

  async savePaperParsedQuestion({ taskId, question } = {}) {
    if (this.paperParseResultWriteUncertain) throw new ApiError('上次解析题目保存结果未知，请到网页核对后再继续');
    const id = Number(taskId);
    const questionIndex = Number(question?.id);
    if (!id || !Number.isSafeInteger(questionIndex) || questionIndex < 0) throw new ApiError('解析题目保存缺少网页返回的任务/题目 ID');
    const key = `${id}:${questionIndex}`;
    if (this.paperSavedQuestions.has(key)) throw new ApiError('该题保存请求已响应，请先到网页核对');
    const required = ['category', 'degree', 'q_type_id', 'q_type_name', 'ability_id_list', 'ability_list', 'qk_list', 'ask_list', 'content', 'c_id'];
    if (!required.every(field => Object.hasOwn(question, field))) throw new ApiError('解析结果缺少网页保存所需字段，未发送请求');
    if (!Array.isArray(question.ability_id_list) || !Array.isArray(question.ability_list) || !Array.isArray(question.qk_list) || !Array.isArray(question.ask_list) || typeof question.content !== 'string') throw new ApiError('解析题目字段类型不符合网页保存契约');
    const normalized = Object.fromEntries(required.map(field => [field, question[field]]));
    this.paperParseResultWriteUncertain = true;
    try {
      const data = await this.client.request('/api/extract/parse-result', {
        apiHost: 'paper', context: await this.loadPaperContext(),
        body: { task_id: id, question_index: questionIndex, question: normalized },
      });
      this.paperSavedQuestions.add(key);
      this.paperParseResultWriteUncertain = false;
      this.paperSavedQuestionIndexes.add(key);
      question.ai_status = 'saved';
      return data;
    } catch (error) {
      if (error?.uncertain) this.paperParseResultWriteUncertain = true;
      else this.paperParseResultWriteUncertain = false;
      throw error;
    }
  }

  async verifyAllPaperTaskQuestions(taskId) {
    if (this.paperVerifyAllUncertain) throw new ApiError('上次全题校验结果未知，请到网页核对后再继续');
    const id = Number(taskId) || 0;
    if (!id) throw new ApiError('全题校验缺少有效任务 ID');
    if (this.paperVerifiedTasks.has(id)) throw new ApiError('该任务已请求全题校验，请先刷新详情核对');
    try {
      const data = await this.client.request('/api/extract/questions', {
        apiHost: 'paper', context: await this.loadPaperContext(), body: { task_id: id },
      });
      this.paperVerifiedTasks.add(id);
      return data;
    } catch (error) {
      if (error?.uncertain) this.paperVerifyAllUncertain = true;
      throw error;
    }
  }

  async submitPaperParseVerification(taskId, parseResult) {
    const id = Number(taskId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('解析校验提交缺少有效 task_id');
    if (!parseResult || parseResult.status !== 'pending_upload' || !Array.isArray(parseResult.parse_result)) throw new ApiError('仅 pending_upload 且含题目列表的解析结果可提交校验');
    const questions = parseResult.parse_result;
    if (!questions.length) throw new ApiError('解析结果没有可校验题目');
    if (questions.some(question => !['verified', '校验通过'].includes(String(question?.status ?? '待校验')))) {
      throw new ApiError('请先校验所有题目，存在未校验题目');
    }
    const payload = { task_id: id, questions: questions.map(question => ({ question_index: Number(question.id) })) };
    if (payload.questions.some(question => !Number.isSafeInteger(question.question_index) || question.question_index < 0)) throw new ApiError('解析题目缺少有效索引');
    if (this.paperParseVerifySubmitLocks.has(id)) throw new ApiError('该解析任务的校验结果已提交，请刷新核对');
    this.paperParseVerifySubmitLocks.add(id);
    try {
      return await this.client.request('/api/question-parse', { apiHost: 'paper', context: await this.loadPaperContext(), body: payload });
    } catch (error) {
      if (error?.uncertain) this.paperParseVerifySubmitUncertain = true;
      throw error;
    }
  }

  async uploadPaperParsedQuestions(taskId, parseResult, { stageId, subjectId, isCurrent = () => true } = {}) {
    const id = Number(taskId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('解析题库入库缺少有效 task_id');
    if (!parseResult || parseResult.status !== 'pending_upload' || !Array.isArray(parseResult.parse_result)) throw new ApiError('仅 pending_upload 的解析结果可上传题库');
    const stage = Number(stageId), subject = Number(subjectId);
    if (![1, 2, 3].includes(stage) || !Number.isSafeInteger(subject) || subject <= 0) throw new ApiError('解析题库入库缺少有效学段或学科');
    const saved = parseResult.parse_result.filter(question => question?.ai_status === 'saved');
    const unsaved = parseResult.parse_result.filter(question => question?.ai_status !== 'saved');
    if (!saved.length) throw new ApiError('没有已保存的解析题目可上传题库');
    if (unsaved.length) throw new ApiError(`尚有 ${unsaved.length} 道解析题目未保存；网页会丢弃未保存题目，TUI 要求先逐题保存`);
    let qList;
    try { qList = buildBulkAddQuestions(saved); }
    catch (error) { throw new ApiError(error.message); }
    if (this.paperBulkUploadLocks.has(id)) throw new ApiError('该解析任务已提交题库入库，请到网页核对');
    this.paperBulkUploadLocks.add(id);
    this.paperBulkUploadUncertain = true;
    try {
      const result = await this.client.request('/question/bulk_add/', {
        apiHost: 'material', context: { stage_id: stage, subject_id: subject }, body: { q_list: qList },
      });
      if (!isCurrent()) throw new ApiError('页面已切换；题库入库结果未知，请到网页核对');
      if (!isObjectValue(result) || !Array.isArray(result.q_list)) throw new ApiError('题库入库响应缺少 q_list，结果未知');
      this.paperBulkUploadUncertain = false;
      this.paperBulkUploadedTasks.add(id);
      return result.q_list;
    } catch (error) {
      if (error instanceof ApiError && !error.uncertain && /结果未知/.test(error.message)) throw error;
      this.paperBulkUploadUncertain = true;
      throw error;
    }
  }

  async completePaperParseUpload(taskId, { isCurrent = () => true } = {}) {
    const id = Number(taskId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('解析完成缺少有效 task_id');
    if (this.paperUploadCompleteUncertain) throw new ApiError('上次解析完成结果未知，请到网页核对后再继续');
    if (!this.paperBulkUploadedTasks.has(id)) throw new ApiError('题目尚未完成题库入库，不能提交解析完成');
    if (this.paperUploadCompleteTasks.has(id)) throw new ApiError('该解析任务已完成，请勿重复提交');
    this.paperUploadCompleteTasks.add(id);
    this.paperUploadCompleteUncertain = true;
    try {
      const result = await this.client.request('/api/extract/upload-complete', {
        apiHost: 'paper', context: await this.loadPaperContext(), body: { task_id: id },
      });
      if (!isCurrent()) throw new ApiError('页面已切换；解析完成结果未知，请到网页核对');
      this.paperUploadCompleteUncertain = false;
      return result;
    } catch (error) {
      if (!(error instanceof ApiError) || error.uncertain) this.paperUploadCompleteUncertain = true;
      throw error;
    }
  }

  // 分享给老师：COMMON_SCHOOL_TEA_LIST 返回 grade_list[].tea_list[]；
  // COMMON_SHARE_RESOURCE 提交 {object_id, object_type:3, user_list}，exist_user_list 表示对方资源库已有同名资源。
  async loadShareTeachers() {
    const data = await this.client.request('/tea/test/common/school/tea/list/');
    const grades = checkedArray(data, 'grade_list', '教师列表');
    this.shareTeachers = grades.map(grade => ({
      id: Number(grade.grade_id),
      name: grade.grade_name || '',
      teachers: (grade.tea_list || []).map(tea => ({ id: Number(tea.tea_id), name: tea.tea_name || '' })),
    }));
    return this.shareTeachers;
  }

  async shareHandout({ resourceId, objectType = 3, teacherIds = [], allowResourceType = false }) {
    if (!resourceId) throw new ApiError('请选择要分享的资源');
    if (![3, 4, 5].includes(Number(objectType)) && !(allowResourceType && [1, 2].includes(Number(objectType)))) throw new ApiError('分享对象类型需为 3 讲义 / 4 作业 / 5 考试');
    if (!Array.isArray(teacherIds) || !teacherIds.length) throw new ApiError('请至少选择一位老师');
    if (this.resourceWriteUncertain) throw new ApiError('上次资源写入结果未知，请到网页核对后再继续');
    try {
      const data = await this.client.request('/tea/test/common/share/resource/', {
        body: { object_id: resourceId, object_type: Number(objectType), user_list: teacherIds.map(Number).filter(id => id > 0) },
      });
      return data || {};
    } catch (error) {
      if (error.uncertain) this.resourceWriteUncertain = true;
      throw error;
    }
  }

  // 考试收藏：COMMON_COLLECT_TOGGLE，resource_type 5，is_collection 传目标值。
  async toggleExamCollection({ examId, collect }) {
    if (!examId) throw new ApiError('请选择考试');
    return this.client.request('/tea/test/common/collect/toggle/', { body: { resource_id: examId, resource_type: 5, is_collection: collect ? 1 : 0 } });
  }

  // 通知发卷人：网页在批改完成后弹出确认，POST /tea/test/v2/send_message/。
  async notifyExamCorrector({ examId, name, clsName }) {
    if (!examId) throw new ApiError('请选择考试');
    return this.client.request('/tea/test/v2/send_message/', { body: { teacher_exam_id: examId, name: name || '', cls_name: clsName || '' } });
  }

  // 站内通知：HAR 抓到 GET /msg/unread/?stage_id=3 返回 unread:[{id:1,title:"报错资源",children:[]},{id:2,...}]。
  // 网页 header-section 把每个分组 id 当作 msg_type，children 才是该分组的未读条目。
  async loadMsgUnread({ stageId } = {}) {
    const stage = stageId ?? await this.loadStage();
    const data = await this.client.request('/msg/unread/', { params: { stage_id: stage } });
    this.msgUnread = checkedArray(data, 'unread', '站内通知分组');
    this.msgUnreadTotal = this.msgUnread.reduce((sum, group) => sum + (Array.isArray(group.children) ? group.children.length : 0), 0);
    return this.msgUnread;
  }

  // 网页 notice_param 初值 msg_type=1/per_page=20/cur_page=1，请求时用当前页签覆盖 msg_type 并附 stage_id。
  async loadMsgList({ msgType = 1, curPage = 1, perPage = 20, stageId } = {}) {
    const stage = stageId ?? await this.loadStage();
    const data = await this.client.request('/msg/all/', { params: { msg_type: msgType, per_page: perPage, cur_page: curPage, stage_id: stage } });
    this.msgList = checkedArray(data, 'info_list', '通知列表');
    const count = Number(data?.count) || 0;
    this.msgMeta = {
      msgType, count, curPage, perPage, stageId: stage,
      numPages: count ? Math.max(1, Math.ceil(count / perPage)) : 1,
    };
    return this.msgList;
  }

  // 标记已读：网页 noticeOption 用 GET 写状态，成功后重取未读。
  // id=0 + isAll 表示整组全标已读，服务端据此处理；不能当作无副作用的查询。
  async markMsgRead({ id = 0, isAll = false, msgType = 1, stageId } = {}) {
    const stage = stageId ?? await this.loadStage();
    const result = await this.client.request('/msg/read/', {
      params: { id: Number(id) || 0, is_all: isAll ? 1 : 0, msg_type: msgType, stage_id: stage },
      writeIntent: true,
    });
    await this.loadMsgUnread({ stageId: stage });
    return result;
  }

  // 课堂录播：网页 ClassroomRecording.loadList 构建 stage_id/scope/page/page_size
  // 与筛选字段；mine 标签额外带 is_reviewed/transcode_status。空串通过 J 函数跳过。
  // 读取 video_list/total/my_video_count/my_transcoding_count。
  async loadRecordedCourses({
    scope = 'public', page = 1, pageSize = 20, gradeId = 0, subjectId = 0,
    courseType = 0, teachingTag = '', keyword = '', isReviewed = '', transcodeStatus = '', stageId,
  } = {}) {
    if (!['public', 'mine'].includes(scope)) throw new ApiError('录播范围无效');
    const stage = stageId ?? await this.loadStage();
    const params = {
      stage_id: stage, scope, page: Number(page) || 1, page_size: Number(pageSize) || 20,
      grade_id: Number(gradeId) || 0, subject_id: Number(subjectId) || 0,
      course_type: Number(courseType) || 0, teaching_tag: String(teachingTag || '').trim(),
      keyword: String(keyword || '').trim(),
    };
    // 网页 J 函数跳过空串：未选评课/转码筛选时不带这两个参数。
    if (scope === 'mine') {
      if (isReviewed !== '' && isReviewed !== null) params.is_reviewed = Number(isReviewed) ? 1 : 0;
      if (transcodeStatus !== '' && transcodeStatus !== null) params.transcode_status = Number(transcodeStatus);
    }
    const data = await this.client.request('/tea/recorded-course/video/list/', { params });
    this.recordedCourses = checkedArray(data, 'video_list', '课堂录播');
    this.recordedMeta = {
      scope, page: params.page, pageSize: params.page_size,
      total: Number(data?.total) || 0,
      myVideoCount: Number(data?.my_video_count) || 0,
      myTranscodingCount: Number(data?.my_transcoding_count) || 0,
      stageId: stage,
      numPages: data?.total ? Math.max(1, Math.ceil(Number(data.total) / params.page_size)) : 1,
    };
    return this.recordedCourses;
  }

  // 年级/学科筛选：网页 loadOptions 并行取 COMMON_SCHOOL_GRADE/SUBJECT，
  // 学科响应既可能是平铺项，也可能是 {stage_id, subject_list:[...]} 分组。
  async loadRecordedOptions({ stageId } = {}) {
    const stage = stageId ?? await this.loadStage();
    const [grades, subjects] = await Promise.all([
      this.client.request('/tea/test/common/school/grade/list/').catch(() => null),
      this.client.request('/tea/test/common/school/subject/list/').catch(() => null),
    ]);
    const dedupe = list => {
      const seen = new Set();
      return list.filter(item => item && item.id && !seen.has(String(item.id)) && seen.add(String(item.id)));
    };
    const gradeRows = (grades?.grade_list || [])
      .map(item => ({ id: Number(item.id) || 0, name: item.name || '', stageId: Number(item.stage_id) || 0 }))
      .filter(item => item.id);
    const stageGrades = stage ? gradeRows.filter(item => !item.stageId || item.stageId === Number(stage)) : [];
    this.recordedGrades = dedupe(stageGrades.length ? stageGrades : gradeRows);
    const subjectRows = [];
    for (const group of subjects?.subject_list || []) {
      const list = group?.subject_list || group?.list;
      if (Array.isArray(list)) {
        for (const item of list) subjectRows.push({ id: Number(item.id) || 0, name: item.name || '', stageId: Number(item.stage_id || group.stage_id) || 0 });
      } else {
        subjectRows.push({ id: Number(group.id) || 0, name: group.name || '', stageId: Number(group.stage_id) || 0 });
      }
    }
    const filtered = stage ? subjectRows.filter(item => !item.stageId || item.stageId === Number(stage)) : subjectRows;
    this.recordedSubjects = dedupe(filtered.length ? filtered : subjectRows);
    return { grades: this.recordedGrades, subjects: this.recordedSubjects };
  }

  // 播放即计数：网页 handlePlayed 每个视频每次会话只上报一次，读取 view_count。
  async countRecordedView(videoId) {
    if (!videoId) throw new ApiError('请选择录播');
    const data = await this.client.request('/tea/recorded-course/video/view/count/', { body: { video_id: Number(videoId) } });
    return Number(data?.view_count) || 0;
  }

  // 删除：网页 confirmDeleteRecording 先按 canDeleteRecording 门控，再 POST {video_id}。
  async deleteRecordedCourse(videoId) {
    const id = Number(videoId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('请选择有效录播');
    if (this.recordedWriteUncertain) throw new ApiError('上次录播删除结果未知，请到网页核对后再继续');
    try {
      return await this.client.request('/tea/recorded-course/video/delete/', { body: { video_id: id } });
    } catch (error) {
      if (error?.uncertain) this.recordedWriteUncertain = true;
      throw error;
    }
  }

  // 上传链路（网页 UploadRecording + RecordedUploadTask）：先建任务拿到对象路径，
  // 再取 STS 凭证，分片直传 OSS，最后按状态同步进度。
  async createRecordedUpload({
    title, gradeId, subjectId, courseType, teachingConcept = '',
    originalFilename, originalFileSize, duration = 0, fileLastModified = 0,
  } = {}) {
    const name = String(title || '').trim();
    if (!name) throw new ApiError('请输入课堂名称');
    if (!Number(gradeId)) throw new ApiError('请选择年级');
    if (!Number(subjectId)) throw new ApiError('请选择学科');
    if (!Number(courseType)) throw new ApiError('请选择课堂类型');
    const filename = String(originalFilename || '').trim();
    const size = Number(originalFileSize) || 0;
    if (!filename || size <= 0) throw new ApiError('录播文件信息无效');
    const data = await this.client.request('/tea/recorded-course/video/create/', {
      body: {
        title: name,
        grade_id: Number(gradeId),
        subject_id: Number(subjectId),
        course_type: Number(courseType),
        teaching_concept: String(teachingConcept || '').trim(),
        original_filename: filename,
        original_file_size: size,
        duration: Number(duration) || 0,
        file_last_modified: Number(fileLastModified) || 0,
      },
    });
    const videoId = Number(data?.video_id) || 0;
    const taskId = Number(data?.task_id) || 0;
    if (!videoId || !taskId || !data?.object_key) throw new ApiError('建任务响应缺少 video_id/task_id/object_key');
    return {
      videoId,
      taskId,
      objectKey: data.object_key,
      partSize: Number(data.part_size) || 0,
      status: Number(data.status) || 0,
      progress: Number(data.progress) || 0,
      checkpoint: data.checkpoint || null,
    };
  }

  async fetchRecordedUploadCredentials(taskId) {
    if (!taskId) throw new ApiError('缺少上传任务 ID');
    const data = await this.client.request('/tea/recorded-course/video/oss/credentials/', { body: { task_id: Number(taskId) } });
    if (!data?.accessKeyId || !data?.accessKeySecret || !data?.stsToken || !data?.endpoint || !data?.bucket) {
      throw new ApiError('STS 凭证响应字段不完整');
    }
    return {
      accessKeyId: data.accessKeyId,
      accessKeySecret: data.accessKeySecret,
      stsToken: data.stsToken,
      endpoint: data.endpoint,
      bucket: data.bucket,
      objectKey: data.object_key || '',
      videoId: Number(data.video_id) || 0,
      partSize: Number(data.part_size) || 0,
      progress: Number(data.progress) || 0,
      status: Number(data.status) || 0,
      checkpoint: data.checkpoint || null,
    };
  }

  async syncRecordedUploadStatus({ taskId, status, uploadedSize = 0, uploadId = '', checkpoint = null, errorMessage = '' } = {}) {
    if (!taskId) throw new ApiError('缺少上传任务 ID');
    return this.client.request('/tea/recorded-course/video/upload/status/', {
      body: {
        task_id: Number(taskId),
        status: Number(status),
        uploaded_size: Math.max(0, Number(uploadedSize) || 0),
        upload_id: uploadId || '',
        checkpoint: checkpoint || null,
        error_message: errorMessage || '',
      },
    });
  }

  // 本地断点持久化键与网页一致：recorded-course-video-upload:<school_id>:<uid>。
  // 文件不落地，续传时必须重新选择同一路径。
  recordedUploadKey() {
    return `recorded-course-video-upload:${this.client.schoolId || 'school'}:${this.client.uid || 'user'}`;
  }

  async loadOnlineStudents(lessonId) {
    if (!lessonId) throw new ApiError('课堂信息中缺少课堂 ID');
    const data = await this.client.request('/tea/test/inlesson/online/stu/list/', { params: { lesson_id: lessonId } });
    const students = checkedArray(data, 'stu_list', '在线学生列表');
    if (!this.classroomWorkspace || Number(this.classroomInfo?.lesson_id) === Number(lessonId)) this.onlineStudents = students;
    return students;
  }

  // 查看结果：网页 handouts_result 先 GET_HANDOUT_CLS 取已发送班级，
  // 再按班级 GET_RESULT_STU(tea_handout_id, class_id, lesson_id) 取学生分数与提交情况。
  async loadHandoutResultClasses(teaHandoutsId) {
    if (!teaHandoutsId) throw new ApiError('请选择要查看结果的讲义');
    const data = await this.client.request('/tea/test/v2/get_handout_cls/', { params: { tea_handout_id: teaHandoutsId } });
    this.handoutResultClasses = checkedArray(data, 'cls_info', '讲义班级');
    return this.handoutResultClasses;
  }

  async loadHandoutLessons({ teaHandoutId, classId } = {}) {
    if (!Number(teaHandoutId) || !Number(classId)) throw new ApiError('讲义课次列表缺少讲义或班级 ID');
    const data = await this.client.request('/tea/test/v2/handout/result/get_handout_lesson/', {
      params: { tea_handout_id: Number(teaHandoutId), cls_id: Number(classId) },
    });
    if (!Array.isArray(data)) throw new ApiError('讲义课次响应格式不符合预期');
    const lessons = data.map(item => ({ ...item, lesson_id: Number(item.lesson_id) || 0 }));
    if (lessons.length > 1 && !lessons.some(item => item.lesson_id === 0)) lessons.unshift({ lesson_id: 0, title: '全部', date: '', time: '', add_time: '', down_time: '' });
    return lessons;
  }

  async loadHandoutResults({ teaHandoutsId, classId, lessonId = 0 }) {
    if (!teaHandoutsId || !classId) throw new ApiError('查看结果缺少讲义或班级');
    const data = await this.client.request('/tea/test/v2/handout/result/stu/', {
      params: { tea_handout_id: teaHandoutsId, class_id: classId, lesson_id: lessonId },
    });
    if (!data || !Array.isArray(data.stu_list)) throw new ApiError('讲义结果响应格式不符合预期');
    this.handoutResult = data;
    return data;
  }

  async loadHandoutStudentDetail({ teaHandoutId, studentId, lessonId = 0 } = {}) {
    if (!Number(teaHandoutId) || !Number(studentId)) throw new ApiError('讲义学生明细缺少讲义或学生 ID');
    const data = await this.client.request('/tea/test/v2/handout/result/stu/detail/', {
      params: { tea_handout_id: Number(teaHandoutId), stu_id: Number(studentId), lesson_id: Number(lessonId) || 0 },
    });
    if (!data || !Array.isArray(data.q_list)) throw new ApiError('讲义学生明细响应格式不符合预期');
    return data;
  }

  async loadHandoutRateList(teaHandoutId) {
    if (!Number(teaHandoutId)) throw new ApiError('得分率分布缺少讲义 ID');
    const data = await this.client.request('/tea/test/v2/handout/graph/area/', { params: { tea_handout_id: Number(teaHandoutId) } });
    if (!data || !Array.isArray(data.rate_list)) throw new ApiError('讲义得分率分布响应格式不符合预期');
    return data.rate_list;
  }

  async loadObjectRateList({ objectType, objectId } = {}) {
    if (![1, 2, 3].includes(Number(objectType)) || !Number(objectId)) throw new ApiError('得分率分布缺少有效资源类型或 ID');
    const data = await this.client.request('/tea/test/v2/object/graph/area/', { params: { object_type: Number(objectType), object_id: Number(objectId) } });
    if (!data || !Array.isArray(data.rate_list)) throw new ApiError('对象得分率分布响应格式不符合预期');
    return data.rate_list;
  }

  async loadObjectPushHistory({ objectId, objectType } = {}) {
    const id = Number(objectId) || 0, type = Number(objectType) || 0;
    if (!id || ![1, 2].includes(type)) throw new ApiError('推送记录缺少有效作业/考试 ID 或类型');
    const data = await this.client.request('/tea/test/teaching/push/list/', { params: { object_id: id, object_type: type } });
    if (!Array.isArray(data?.push_list)) throw new ApiError('推送记录响应缺少 push_list');
    return data.push_list;
  }

  async loadHandoutQuestionStats({ teaHandoutId, classId, lessonId = 0 } = {}) {
    if (!Number(teaHandoutId) || !Number(classId)) throw new ApiError('逐题统计缺少讲义或班级 ID');
    const data = await this.client.request('/tea/test/v2/handout/result/question/list/', {
      params: { tea_handout_id: Number(teaHandoutId), class_id: Number(classId), lesson_id: Number(lessonId) || 0 },
    });
    if (!data || !Array.isArray(data.q_list)) throw new ApiError('逐题统计响应格式不符合预期');
    return data.q_list;
  }

  async loadHandoutKnowledgeStats({ teaHandoutId, classId, lessonId = 0 } = {}) {
    if (!Number(teaHandoutId) || !Number(classId)) throw new ApiError('知识点统计缺少讲义或班级 ID');
    const data = await this.client.request('/tea/test/v2/handout/result/knowledge/detail/', {
      params: { tea_handout_id: Number(teaHandoutId), class_id: Number(classId), lesson_id: Number(lessonId) || 0 },
    });
    if (!data || !Array.isArray(data.k_list)) throw new ApiError('知识点统计响应格式不符合预期');
    return data.k_list;
  }

  async loadEvaluationOptions() {
    const data = await this.client.request('/tea/study/new/class/list/v2/', { params: { role: 1, query_book: 1 } });
    this.evalOptions = checkedArray(data, 'class_list', '综合评价班级选项');
    return this.evalOptions;
  }

  async loadEvaluation({ classId, subjectId = 0, keyword = '', sort = 'score_desc', startDate, endDate }) {
    if (!classId) throw new ApiError('请选择班级');
    if (!['score_desc', 'score_asc', 'name_asc', 'count_desc'].includes(sort)) throw new ApiError('排序条件无效');
    if ((startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) || (endDate && !/^\d{4}-\d{2}-\d{2}$/.test(endDate))) throw new ApiError('日期格式应为 YYYY-MM-DD');
    if (startDate && endDate && startDate > endDate) throw new ApiError('开始日期不能晚于结束日期');
    const params = { class_id: classId, subject_id: subjectId, keyword: keyword.trim(), sort };
    if (startDate && endDate) { params.start_date = startDate; params.end_date = endDate; }
    const data = await this.client.request('/tea/test/common/score/summary/', { params });
    if (!Array.isArray(data?.student_list) || !Array.isArray(data?.group_list)) throw new ApiError('综合评价报表响应格式不符合预期');
    this.report = data;
    this.evalContext = { class_id: data.class_info?.id ?? classId, subject_id: data.subject_id ?? subjectId, start_date: data.start_date, end_date: data.end_date };
    return data;
  }

  async loadEvaluationDetail(type, row) {
    if (!this.evalContext || !['student', 'group'].includes(type) || !row?.id) throw new ApiError('请选择有效的学生或小组');
    const params = { ...this.evalContext, type: type === 'group' ? 2 : 1, obj_id: row.id };
    if (!params.start_date || !params.end_date) throw new ApiError('报表缺少服务端日期范围，请重新查询');
    const data = await this.client.request('/tea/test/common/score/detail/', { params });
    if (!Array.isArray(data?.detail_list) || !data.summary) throw new ApiError('评价明细响应格式不符合预期');
    this.detail = data;
    return data;
  }

  async exportEvaluation({ mode = 'summary', type = 'student', row = null, filePath } = {}) {
    const { writeFile } = require('node:fs/promises');
    if (!this.report || !this.evalContext) throw new ApiError('请先加载综合评价报表');
    if (!['summary', 'current', 'detail'].includes(mode)) throw new ApiError('综合评价导出模式无效');
    if (!['student', 'group'].includes(type)) throw new ApiError('综合评价对象类型无效');
    if (mode === 'detail' && (!row || !Number.isSafeInteger(Number(row.id)) || Number(row.id) <= 0)) throw new ApiError('请选择有效的学生或小组');
    if (mode === 'detail' && (!Array.isArray(this.detail?.detail_list) || !this.detail.detail_list.length)) throw new ApiError('当前没有可导出的评价明细');
    if (mode === 'current' && !Array.isArray(this.report[`${type}_list`])) throw new ApiError('当前报表对象列表无效');
    if (typeof filePath !== 'string' || !filePath.trim()) throw new ApiError('请输入 XLSX 保存路径');
    const report = this.report;
    const params = {
      class_id: Number(report.class_info?.id ?? this.evalContext.class_id),
      subject_id: Number(report.subject_id ?? this.evalContext.subject_id) || 0,
      start_date: report.start_date,
      end_date: report.end_date,
      mode,
      keyword: report.keyword || '',
      sort: report.sort || 'score_desc',
    };
    if (!params.class_id || !params.start_date || !params.end_date) throw new ApiError('报表缺少导出所需班级或日期范围');
    if (mode === 'current') params.type = type === 'group' ? 2 : 1;
    if (mode === 'detail') { params.type = type === 'group' ? 2 : 1; params.obj_id = Number(row.id); delete params.sort; }
    const url = new URL('/tea/test/common/score/export/', 'https://teaapi.5gzhike.com');
    url.search = new URLSearchParams({
      sessionid: this.client.sessionid || 'null', u: this.client.uid || 'null', device: '66666',
      login_client: '6', school_id: this.client.schoolId || 0, from_xf: '0', uuid: this.client.uuid,
      ...params,
    }).toString();
    const response = await this.client.fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new ApiError(`综合评价 XLSX 下载失败（HTTP ${response.status}）`);
    const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
    if (contentType && !contentType.includes('spreadsheetml') && !contentType.includes('application/octet-stream') && !contentType.includes('application/zip')) throw new ApiError('导出响应不是 XLSX 文件');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || ![0x03, 0x05, 0x07].includes(bytes[2]) || ![0x04, 0x06, 0x08].includes(bytes[3])) throw new ApiError('导出响应不是有效的 XLSX/ZIP 文件，未写入本地');
    await writeFile(filePath, bytes, { flag: 'wx', mode: 0o600 });
    return { filePath, size: bytes.length };
  }

  async changeTeacherName(name) {
    const newName = String(name || '').trim();
    if (this.profileWriteUncertain) throw new ApiError('上次个人设置写入结果未知，请到网页核对后再继续');
    if ([...newName].length < 2 || [...newName].length > 5 || !/^\p{Script=Han}+$/u.test(newName)) throw new ApiError('姓名需为 2～5 个汉字');
    try {
      await this.client.request('/base/mySetting/change_name/', { publicApi: true, body: { new_name: newName } });
      return newName;
    } catch (error) {
      if (error.uncertain) this.profileWriteUncertain = true;
      throw error;
    }
  }

  async loadSchoolPermissions() {
    const data = await this.client.request('/base/get_school_permisions/', { publicApi: true });
    const permissionData = data?.[1] ?? data;
    if (!Array.isArray(permissionData?.modules) || permissionData.modules.some(item => !item || item.module_id == null || item.is_open == null)) throw new ApiError('学校模块权限响应缺少 modules/module_id/is_open');
    this.schoolPermissions = permissionData.modules;
    return this.schoolPermissions;
  }

  async getTeacherHeadSignature() {
    const data = await this.client.request('/tea/oss/sign/');
    if (!data || typeof data.host !== 'string' || typeof data.oss_cdn !== 'string' || typeof data.policy !== 'string' || typeof data.accessid !== 'string' || typeof data.signature !== 'string' || typeof data.dir !== 'string') throw new ApiError('头像签名响应缺少必要字段');
    const host = new URL(data.host);
    if (host.protocol !== 'https:' || !/(^|\.)aliyuncs\.com$/i.test(host.hostname)) throw new ApiError('头像上传目标不受信任');
    return data;
  }

  async uploadTeacherHead(filePath) {
    const { readTeacherHead, uploadTeacherHead } = require('./oss-upload');
    const image = await readTeacherHead(filePath);
    const signature = await this.getTeacherHeadSignature();
    return uploadTeacherHead(signature, image, this.client.fetch);
  }

  async registerTeacherHead(headUrl) {
    if (this.profileHeadWriteUncertain) throw new ApiError('上次头像登记结果未知，请到网页核对后再继续');
    const url = new URL(String(headUrl || ''));
    if (url.protocol !== 'https:' || !/^file\.5gzhike\.com$/i.test(url.hostname)) throw new ApiError('头像地址不符合签名上传的 CDN 域名');
    try {
      await this.client.request('/base/mySetting/change_head/', { publicApi: true, body: { head_url: url.toString() } });
      return url.toString();
    } catch (error) {
      if (error.uncertain) this.profileHeadWriteUncertain = true;
      throw error;
    }
  }

  async changeTeacherPassword(password) {
    const newPassword = String(password || '');
    if (this.profileWriteUncertain) throw new ApiError('上次个人设置写入结果未知，请到网页核对后再继续');
    if (newPassword.length < 6 || newPassword.length > 16 || /[^$_0-9a-z]/.test(newPassword)) throw new ApiError('密码需为 6～16 位，仅允许网页支持的数字、小写字母、下划线和美元符号');
    try {
      await this.client.request('/base/mySetting/change_psw/', { publicApi: true, body: { new_psw: newPassword } });
      return true;
    } catch (error) {
      if (error.uncertain) this.profileWriteUncertain = true;
      if (String(error.message || '').includes(newPassword)) throw new ApiError(error.message.replaceAll(newPassword, '[已隐藏]'), error.code, error.uncertain);
      throw error;
    }
  }

  async cancelTeacherAccount() {
    if (this.accountCancelWriteUncertain) throw new ApiError('上次注销请求结果未知，请联系平台核实；程序不会再次请求');
    try {
      return await this.client.request('/tea/test/center/cancellation/', { writeIntent: true });
    } catch (error) {
      if (error.uncertain) this.accountCancelWriteUncertain = true;
      throw error;
    }
  }

  async logoutTeacherSession() {
    if (this.logoutWriteUncertain) throw new ApiError('上次服务端退出结果未知，请核实会话状态；程序不会再次请求');
    try {
      return await this.client.request('/base/account/logout/', { publicApi: true, writeIntent: true });
    } catch (error) {
      if (error.uncertain) this.logoutWriteUncertain = true;
      throw error;
    }
  }
}

module.exports = { FeatureStore, buildCurrentExamMakePaperPayload, buildCurrentExamEditorDraft, currentExamId };
