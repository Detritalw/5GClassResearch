// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { ApiError } = require('./api');
const { randomUUID } = require('node:crypto');

function checkedArray(data, key, label) {
  if (!Array.isArray(data?.[key])) throw new ApiError(`${label}响应格式不符合预期`);
  return data[key];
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
    this.handoutSendTargets = [];
    this.handoutDetail = null;
    this.books = [];
    this.shareTeachers = [];
    this.handoutResultClasses = [];
    this.handoutResult = null;
    this.teaId = 0;
    this.classroomLive = { active: null, results: null, ranking: [], analysis: null, tools: [], assistant: null, aiActive: false, pollError: '' };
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

  async addStudent({ classId, name, username, force = false } = {}) {
    const studentName = String(name || '').trim();
    const account = String(username || '').trim();
    if (!Number(classId)) throw new ApiError('请选择班级');
    if ([...studentName].length < 2 || [...studentName].length > 5) throw new ApiError('学生姓名需 2～5 个字符');
    if (account.length !== 11) throw new ApiError('学生账号需 11 个字符');
    const body = { class_id: Number(classId), stu_list: [{ id: 0, name: studentName, username: account }] };
    if (force) body.is_force = 1;
    const data = await this.client.request('/tea/test/common/stu/dlg/', { body });
    return { status: Number(data?.status) || 0, clsName: data?.cls_name || '' };
  }

  async addStudentsFromClass({ classId, studentIds = [] } = {}) {
    if (!Number(classId)) throw new ApiError('请选择班级');
    const ids = studentIds.map(Number).filter(id => id > 0);
    if (!ids.length) throw new ApiError('请选择要加入的学生');
    const data = await this.client.request('/tea/test/common/stu/dlg/', { body: { class_id: Number(classId), stu_list: ids.map(id => ({ id })) } });
    return data?.message || '';
  }

  async removeStudents({ classId, studentIds = [] } = {}) {
    if (!Number(classId)) throw new ApiError('请选择班级');
    const ids = studentIds.map(Number).filter(id => id > 0);
    if (!ids.length) throw new ApiError('请选择要移出的学生');
    return this.client.request('/tea/test/common/stu/remove/', { body: { class_id: Number(classId), stu_ids: ids } });
  }

  async resetStudentPassword(username) {
    const account = String(username || '').trim();
    if (!account) throw new ApiError('该学生缺少登录账号');
    const data = await this.client.request('/base/account/reset_psw/', { publicApi: true, body: { username: account, password: '123456', code: 'jiaohuketang' } });
    if (Number(data?.status) !== 1) throw new ApiError('密码重置未成功，请稍后重试');
    return true;
  }

  async loadSchoolGrades() {
    const data = await this.client.request('/tea/test/common/school/grade/list/');
    return checkedArray(data, 'grade_list', '年级列表');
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
    return this.client.request('/tea/test/common/class/create/', { body: { grade_id: Number(gradeId), name: className, subject_ids: subjects } });
  }

  async deleteVirtualClass(classId) {
    if (!Number(classId)) throw new ApiError('请选择有效班级');
    return this.client.request('/tea/test/common/class/remove/', { body: { class_id: Number(classId) } });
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
    return this.client.request('/tea/test/common/label/save_stu_label/', { body: { stu_id: Number(studentId), cls_id: Number(classId), label_id_list: labelIds.map(Number).filter(id => id > 0) } });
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
    return this.client.request('/tea/test/common/group/create/', { body: { class_id: Number(classId), group_id: Number(groupId) || 0, name: groupName, stu_list: members } });
  }

  async deleteGroup(groupId) {
    if (!Number(groupId)) throw new ApiError('请选择有效小组');
    return this.client.request('/tea/test/common/class/remove/', { body: { group_id: Number(groupId) } });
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
    return this.client.request('/tea/test/common/label/save_label/', { body });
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
    this.classroomContext = { classId: Number(classId), subjectId: Number(subjectId), teaClientId: teaClient };
    this.classroomWorkspace = data;
    this.classroomInfo = data.info;
    this.classroomDate = data.info.date_time || date || new Date().toISOString().slice(0, 10);
    this.classroomClosed = false;
    this.classroomHandouts = Array.isArray(data.handouts_list) ? data.handouts_list : [];
    this.classroomTasks = Array.isArray(data.task_list) ? data.task_list : [];
    this.classroomExams = Array.isArray(data.exam_list) ? data.exam_list : [];
    this.classroomPermissions = Array.isArray(data.permission) ? data.permission : [];
    // HAR 证据：classroom/index 的 info.stu_list 已含全班学生与在线状态，
    // 初始化后直接作为名册展示，按 r 再拉 /inlesson/online/stu/list/ 刷新。
    if (Array.isArray(data.info.stu_list)) this.onlineStudents = data.info.stu_list;
    return data;
  }

  async loadClassroomDate(date) {
    const info = this.classroomInfo;
    const context = this.classroomContext;
    if (!info?.lesson_id || !context?.classId || !context.subjectId) throw new ApiError('课堂回看缺少课堂、班级或学科 ID');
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
    return this.client.request('/tea/test/inlesson/random/roll/call/create/', { params: { lesson_id: lessonId, stu_id: studentId } });
  }

  async createRace(lessonId) {
    if (!lessonId || this.classroomClosed) throw new ApiError('当前课堂已结束，无法发起抢答');
    return this.client.request('/tea/test/inlesson/all/race/create/', { params: { lesson_id: lessonId } });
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
    return this.client.request('/tea/test/inlesson/screenshot/', { params: { lesson_id: lessonId, object_id: objectId } });
  }

  async endClassroomTool(objectId, objectType) {
    if (!objectId || ![5, 6, 7, 8].includes(Number(objectType))) throw new ApiError('课堂工具结束参数无效');
    return this.client.request('/tea/test/inlesson/tool/end/', { params: { object_id: objectId, object_type: Number(objectType) } });
  }

  async submitClassroomScore({ lessonId, studentIds, score, objectId = 0, objectType = 8 }) {
    if (!lessonId || !Array.isArray(studentIds) || !studentIds.length || !Number.isInteger(Number(score)) || !Number(score)) throw new ApiError('课中评分参数无效');
    if (![5, 6, 8].includes(Number(objectType)) || this.classroomClosed) throw new ApiError('当前课堂不可评分');
    return this.client.request('/tea/test/common/grade/submit/', { body: { lesson_id: Number(lessonId), object_id: Number(objectId) || 0, object_type: Number(objectType), group_id: 0, stu_ids: studentIds.map(Number), score: Number(score) } });
  }

  async loadClassroomTools() {
    const data = await this.client.request('/tea/test/AI/get_kt_tool/');
    const groups = checkedArray(data, 'tools', '教学工具');
    this.classroomLive.tools = groups.flatMap(group => (group.tools || []).map(tool => ({ ...tool, subject_name: group.subject_name || '其他' })));
    return this.classroomLive.tools;
  }

  async setClassroomAssistant(lessonId, active) {
    if (!lessonId || this.classroomClosed) throw new ApiError('当前课堂不可操作吉仔助手');
    const data = await this.client.request(`/tea/test/AI/${active ? 'ai_begin' : 'ai_end'}/`, { params: { lesson_id: lessonId } });
    this.classroomLive.aiActive = Boolean(active);
    return data;
  }

  async loadAssistantInfo(subjectName) {
    if (!subjectName) return null;
    const data = await this.client.request('/tea/ai/assistant_info/', { apiHost: 'ai', params: { assistant_name: subjectName, default_assistant_id: 17 } });
    this.classroomLive.assistant = data?.info || null;
    return this.classroomLive.assistant;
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
    let data;
    try { data = await this.client.request('/tea/test/inlesson/make_lesson_analysis/', { body: { lesson_id: lessonId } }); }
    catch (error) {
      if (Number(error.code) === 50) throw new ApiError('课堂已结束，无法生成分析', 50);
      throw error;
    }
    this.classroomLive.analysis = data && typeof data === 'object' ? data : null;
    return data;
  }

  async loadClassroomDraw({ classId, objectId, materialId }) {
    const params = { class_id: String(classId), object_id: String(objectId), object_type: '3', material_type: 2, material_id: String(materialId) };
    const [students, draw] = await Promise.all([
      this.client.request('/tea/test/draw/get_stu_list/', { body: params }),
      this.client.request('/tea/test/draw/get/', { body: params }),
    ]);
    this.classroomLive.drawStudents = Array.isArray(students) ? students : [];
    this.classroomLive.draw = draw && typeof draw === 'object' ? draw : null;
    return this.classroomLive.draw;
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

  async uploadPhotoAnswerFile(filePath) {
    const { readPhotoPng, uploadPhotoPng } = require('./oss-upload');
    const buffer = await readPhotoPng(filePath);
    const credentials = await this.getOssToken();
    return uploadPhotoPng(credentials, buffer);
  }

  async finishClassroomMaterial({ objectId, lessonId, fileType = -1 }) {
    if (!objectId || !lessonId) throw new ApiError('结束讲义发送缺少讲义或课堂 ID');
    if (fileType === null || fileType === undefined) throw new ApiError('结束讲义发送缺少文件类型');
    return this.client.request('/tea/test/classroom/handouts/send_material/end/', { params: { object_id: objectId, lesson_id: lessonId, file_type: fileType } });
  }

  // HAR 证据：/inlesson/down/?lesson_id=...&user_id=0，客户端传 0 而非教师 ID。
  async endClassroom(lessonId, userId = 0) {
    if (!lessonId) throw new ApiError('结束课堂缺少课堂 ID');
    return this.client.request('/tea/test/inlesson/down/', { params: { lesson_id: lessonId, user_id: userId ?? 0 } });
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

  // 教材章节树：网页 left_catalog 用 book/catalog 渲染章节并取 is_node 章节 id。
  async loadBookCatalog(bookId) {
    if (!bookId) throw new ApiError('缺少教材 ID，无法读取章节');
    const data = await this.client.request('/tea/test/teaching/book/catalog/', { params: { book_id: bookId } });
    this.bookCatalog = checkedArray(data, 'catalog_list', '教材章节');
    return this.bookCatalog;
  }

  async loadStage() {
    if (this.stageId) return this.stageId;
    const data = await this.client.request('/tea/stage/', { params: { stage_id: 0 } });
    this.stageId = Number(data?.stage_id) || 0;
    return this.stageId;
  }

  // 资源库检索：网页 RS_GET_RESOURCE 的字段契约（resource_type 1 习题 / 2 素材）。
  async loadHandoutResources({ resourceType = 2, catalogId, bookId, curPage = 1, perPage = 20, keyword = '', stageId } = {}) {
    const catalog = this.currentCatalog || await this.loadCurrentCatalog();
    const stage = stageId ?? await this.loadStage();
    const body = {
      stage_id: stage, book_id: bookId ?? (Number(catalog.book_id || catalog.id) || 0),
      subject_id: Number(catalog.subject_id) || 0, press_id: Number(catalog.press_id) || 0,
      grade_id: Number(catalog.grade_id) || 0, catalog_id: catalogId ?? (Number(catalog.catalog_id) || 0),
      resource_type: resourceType, key_words: keyword, per_page: perPage, cur_page: curPage,
      order_by: 1, k_ids: [], from_platform: 2, school_id: Number(this.client.schoolId) || 0,
    };
    if (resourceType === 1) Object.assign(body, { q_type_id: 0, ability_id: 0, ask_type: 0, exclude_correct: 0 });
    else body.material_type = 0;
    const data = await this.client.request('/rs/get_resource/', { body });
    this.handoutResources = checkedArray(data, 'object_list', '资源列表');
    this.handoutResourceMeta = { count: Number(data.count) || 0, curPage, perPage, resourceType };
    return this.handoutResources;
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
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      const text = String(value ?? '').trim();
      if (!text) return NaN;
      return new Date(`${text.replace(/-/g, '/')}:00`).getTime();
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

  async setStudyFollow({ classId, stuId, status = 1 }) {
    if (!classId || !stuId) throw new ApiError('设置关注缺少班级或学生 ID');
    return this.client.request('/tea/study/new/follow/set/', { body: { class_id: Number(classId), stu_id: Number(stuId), ...(status === -1 ? { status: -1 } : {}) } });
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
  async submitPushCorrection({ perId, question, ask, student, result, score = 0, remark = '' } = {}) {
    if (!Number(perId)) throw new ApiError('提交批改缺少推送记录 ID');
    if (!student || !student.stu_id) throw new ApiError('提交批改缺少学生');
    if (!question || !question.q_id || !ask || !ask.ask_id) throw new ApiError('提交批改缺少题目或小问');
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
      image_url: '',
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

  // 网页 change_book 用 TEACHING_BOOK(stage_id) 取全阶段教材；复制/移动可先换书再选章节。
  async loadBooks() {
    const stageId = await this.loadStage();
    const data = await this.client.request('/tea/test/teaching/book/', { params: { stage_id: stageId } });
    if (!Array.isArray(data)) throw new ApiError('教材列表响应格式不符合预期');
    this.books = data;
    return data;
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

  async shareHandout({ resourceId, objectType = 3, teacherIds = [] }) {
    if (!resourceId) throw new ApiError('请选择要分享的资源');
    if (![3, 4, 5].includes(Number(objectType))) throw new ApiError('分享对象类型需为 3 讲义 / 4 作业 / 5 考试');
    if (!Array.isArray(teacherIds) || !teacherIds.length) throw new ApiError('请至少选择一位老师');
    const data = await this.client.request('/tea/test/common/share/resource/', {
      body: { object_id: resourceId, object_type: Number(objectType), user_list: teacherIds.map(Number).filter(id => id > 0) },
    });
    return data || {};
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
    if (!videoId) throw new ApiError('请选择录播');
    return this.client.request('/tea/recorded-course/video/delete/', { body: { video_id: Number(videoId) } });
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
    this.onlineStudents = checkedArray(data, 'stu_list', '在线学生列表');
    return this.onlineStudents;
  }

  // 查看结果：网页 handouts_result 先 GET_HANDOUT_CLS 取已发送班级，
  // 再按班级 GET_RESULT_STU(tea_handout_id, class_id, lesson_id) 取学生分数与提交情况。
  async loadHandoutResultClasses(teaHandoutsId) {
    if (!teaHandoutsId) throw new ApiError('请选择要查看结果的讲义');
    const data = await this.client.request('/tea/test/v2/get_handout_cls/', { params: { tea_handout_id: teaHandoutsId } });
    this.handoutResultClasses = checkedArray(data, 'cls_info', '讲义班级');
    return this.handoutResultClasses;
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

  async loadEvaluationOptions() {
    const data = await this.client.request('/tea/study/new/class/list/v2/', { params: { role: 1, query_book: 1 } });
    this.evalOptions = checkedArray(data, 'class_list', '综合评价班级选项');
    return this.evalOptions;
  }

  async loadEvaluation({ classId, subjectId = 0, keyword = '', sort = 'score_desc', startDate, endDate }) {
    if (!classId) throw new ApiError('请选择班级');
    if (!['score_desc', 'score_asc', 'name_asc', 'count_desc'].includes(sort)) throw new ApiError('排序条件无效');
    if ((startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) || (endDate && !/^\d{4}-\d{2}-\d{2}$/.test(endDate))) throw new ApiError('日期格式应为 YYYY-MM-DD');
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
}

module.exports = { FeatureStore };
