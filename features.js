// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { ApiError } = require('./api');

function checkedArray(data, key, label) {
  if (!Array.isArray(data?.[key])) throw new ApiError(`${label}响应格式不符合预期`);
  return data[key];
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

  async loadOnlineStudents(lessonId) {
    if (!lessonId) throw new ApiError('课堂信息中缺少课堂 ID');
    const data = await this.client.request('/tea/test/inlesson/online/stu/list/', { params: { lesson_id: lessonId } });
    this.onlineStudents = checkedArray(data, 'stu_list', '在线学生列表');
    return this.onlineStudents;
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
