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
    this.classroomHandouts = [];
    this.classroomTasks = [];
    this.classroomExams = [];
    this.classroomPermissions = [];
    this.handouts = [];
    this.tasks = [];
    this.exams = [];
    this.lessonAnalyses = [];
    this.lessonAnalysisDetail = null;
    this.moralEvaluations = [];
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
  }

  async loadTeacherId() {
    if (this.teaId) return this.teaId;
    const info = await this.client.request('/tea/test/teaching/tea/info/');
    if (!info?.id) throw new ApiError('教师信息缺少教师 ID');
    this.teaId = info.id;
    return this.teaId;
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
    if (!data?.info || typeof data.info !== 'object') throw new ApiError('课堂工作台响应缺少 info');
    this.classroomWorkspace = data;
    this.classroomInfo = data.info;
    this.classroomHandouts = Array.isArray(data.handouts_list) ? data.handouts_list : [];
    this.classroomTasks = Array.isArray(data.task_list) ? data.task_list : [];
    this.classroomExams = Array.isArray(data.exam_list) ? data.exam_list : [];
    this.classroomPermissions = Array.isArray(data.permission) ? data.permission : [];
    // HAR 证据：classroom/index 的 info.stu_list 已含全班学生与在线状态，
    // 初始化后直接作为名册展示，按 r 再拉 /inlesson/online/stu/list/ 刷新。
    if (Array.isArray(data.info.stu_list)) this.onlineStudents = data.info.stu_list;
    return data;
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

  async makeClassroomAnalysis(lessonId) {
    if (!lessonId) throw new ApiError('生成课堂分析缺少课堂 ID');
    return this.client.request('/tea/test/inlesson/make_lesson_analysis/', { body: { lesson_id: lessonId } });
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

  async loadTasks({ catalogId = 0, bookId = 0, curPage = 1, perPage = 12, publishStatus = 3 } = {}) {
    const data = await this.client.request('/tea/test/teaching/task/info/list/', { params: { catalog_id: catalogId, book_id: bookId, per_page: perPage, cur_page: curPage, publish_status: publishStatus } });
    this.tasks = checkedArray(data, 'object_list', '作业列表');
    return this.tasks;
  }

  async loadExams({ curPage = 1, perPage = 12 } = {}) {
    const data = await this.client.request('/tea/test/teaching/exam/info/list/', { params: { per_page: perPage, cur_page: curPage } });
    this.exams = checkedArray(data, 'exam_list', '考试列表');
    return this.exams;
  }

  async loadLessonAnalyses({ gradeId = 0, clsId = 0, subjectId = 0, teaId, lessonType = -1, startDate = '', endDate = '', curPage = 1, perPage = 10, stageId = 0 }) {
    if (!teaId) throw new ApiError('缺少教师 ID，无法查询课堂分析');
    const data = await this.client.request('/tea/lesson_analysis/list/', { body: { grade_id: gradeId, cls_id: clsId, subject_id: subjectId, tea_id: teaId, lesson_type: lessonType, lesson_start_date: startDate, lesson_end_date: endDate, per_page: perPage, cur_page: curPage, stage_id: stageId } });
    this.lessonAnalyses = checkedArray(data, 'lesson_list', '课堂分析列表');
    return this.lessonAnalyses;
  }

  async loadLessonAnalysisDetail(analysisId) {
    if (!analysisId) throw new ApiError('请选择课堂分析记录');
    this.lessonAnalysisDetail = await this.client.request('/tea/lesson_analysis/detail/', { params: { lesson_analysis_id: analysisId } });
    if (!this.lessonAnalysisDetail || typeof this.lessonAnalysisDetail !== 'object') throw new ApiError('课堂分析详情响应格式不符合预期');
    return this.lessonAnalysisDetail;
  }

  async loadMoralEvaluations({ type = 0, teaId, beginTime = '', endTime = '', curPage = 1, perPage = 10 } = {}) {
    if (!teaId) throw new ApiError('缺少教师 ID，无法查询德育考评');
    const data = await this.client.request('/moral/evaluate/list/', { params: { type, tea_id: teaId, begin_time: beginTime, end_time: endTime, cur_page: curPage, per_page: perPage } });
    this.moralEvaluations = checkedArray(data, 'evaluate_list', '德育考评列表');
    return this.moralEvaluations;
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

  async loadMoralSettings() {
    const data = await this.client.request('/moral/set/get/');
    if (!data?.set_info) throw new ApiError('德育设置响应格式不符合预期');
    this.moralSettings = data;
    return data;
  }

  async saveMoralPraiseWarn(entry) {
    if (!entry || typeof entry !== 'object') throw new ApiError('表扬警示内容无效');
    return this.client.request('/moral/praise_warn/save/', { body: entry });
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

  async shareHandout({ resourceId, teacherIds = [] }) {
    if (!resourceId) throw new ApiError('请选择要分享的讲义');
    if (!Array.isArray(teacherIds) || !teacherIds.length) throw new ApiError('请至少选择一位老师');
    const data = await this.client.request('/tea/test/common/share/resource/', {
      body: { object_id: resourceId, object_type: 3, user_list: teacherIds.map(Number).filter(id => id > 0) },
    });
    return data || {};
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
