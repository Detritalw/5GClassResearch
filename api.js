// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { randomUUID } = require('node:crypto');
const CATALOG_READ_ALLOWLIST = new Set(['COMMON_SCHOOL_LIST', 'COMMON_SCHOOL_GRADE', 'COMMON_SCHOOL_SUBJECT', 'TEACHING_CURRENT_CATALOG', 'GET_TEA_INFO', 'GET_TEA_STAGE', 'GET_PROVINCES', 'RS_GET_QERROR_TYPE', 'MORAL_PRAISE_WARN_CLS_LIST', 'MORAL_SET_GET', 'MORAL_SET_TEA_LIST', 'GET_SCHOOL_PERMISIONS', 'GET_SYS_CODE']);

function catalogExecution(entry) {
  const structurallyReadOnly = entry?.methods?.length === 1
    && entry.methods[0] === 'GET'
    && entry.risk === 'read'
    && ['teacher', 'public'].includes(entry.origin)
    && !/\{[^}]+\}/.test(String(entry.template || ''));
  return {
    structurallyReadOnly,
    executable: structurallyReadOnly && CATALOG_READ_ALLOWLIST.has(entry.id),
    needsParams: /\{[^}]+\}/.test(String(entry?.template || '')),
  };
}

function catalogTreatment(entry) {
  if (!entry || typeof entry !== 'object') throw new TypeError('接口目录项无效');
  const status = entry.coverage?.status || 'blocked';
  const execution = catalogExecution(entry);
  if (status === 'implemented' || status === 'covered') {
    const action = status === 'covered' ? '使用替代流程' : '从对应页面操作';
    const availability = execution.executable
      ? '本工作台也提供已核验的只读查询。'
      : '为保留业务校验，本工作台不代发此接口。';
    return {
      ...execution,
      status,
      statusLabel: status === 'covered' ? '替代覆盖' : '已实现',
      action,
      treatment: `${action}。${availability}${entry.coverage?.reason || ''}`,
      blockingReason: '',
      neededEvidence: '',
    };
  }
  if (status === 'out_of_scope') return {
    ...execution,
    status,
    statusLabel: '范围外',
    action: '不纳入教师 TUI',
    treatment: `该静态常量不属于当前教师端范围。${entry.coverage?.reason || ''}`,
    blockingReason: '',
    neededEvidence: '',
  };
  let missing = '缺少可核验的方法、参数或响应字段';
  if (execution.structurallyReadOnly) missing = '路由形态可读，但缺少已核对的业务参数与副作用证据';
  if (entry.methods?.length) missing = `已有 ${entry.methods.join('/')} 调用证据，但缺少完整父流程`;
  return {
    ...execution,
    status: 'blocked',
    statusLabel: '功能缺口',
    action: '暂不执行',
    treatment: `暂不从工作台调用。${entry.coverage?.reason || '尚未完成接口契约审计。'}`,
    blockingReason: missing,
    neededEvidence: '需要从当前网页或其它客户端取得完整请求字段、响应结构及安全业务入口。',
  };
}

class ApiError extends Error {
  constructor(message, code, uncertain = false) {
    super(message);
    this.code = code;
    this.uncertain = uncertain;
  }
}

class ApiClient {
  constructor({ sessionid = '', uid = '', uuid = randomUUID(), fetchImpl = fetch, sessionInvalidHandler = null } = {}) {
    this.sessionid = sessionid;
    this.uid = uid;
    this.uuid = uuid;
    this.schoolId = 0;
    this.fetch = fetchImpl;
    this.expired = false;
    this.sessionInvalidHandler = sessionInvalidHandler;
  }

  async request(path, { publicApi = false, apiHost = '', params = {}, body, writeIntent = false, context = {} } = {}) {
    const origin = apiHost === 'ai' ? 'https://aiapi.5gzhike.com' : apiHost === 'ai-public' ? 'https://publicapi.5gzhike.com' : apiHost === 'material' ? 'https://ktzyapi.5gzhike.com' : apiHost === 'paper' ? 'https://papercut.5gzhike.com' : apiHost === 'school' ? 'https://schoolapi.5gzhike.com' : publicApi ? 'https://publicapi.5gzhike.com' : 'https://teaapi.5gzhike.com';
    const url = new URL(path, origin);
    const query = apiHost === 'ai' ? params : apiHost === 'material' ? { uid: this.uid || 'null', ...context, ...params } : apiHost === 'paper' ? { ...context, ...params } : apiHost === 'school' ? { sessionid: this.sessionid || 'null', u: this.uid || 'null', device: '66666', login_client: '6', school_id: this.schoolId, from_xf: '0', uuid: this.uuid, ...params } : { sessionid: this.sessionid || 'null', u: this.uid || 'null', device: '66666', login_client: '6', school_id: this.schoolId, from_xf: '0', uuid: this.uuid, ...params };
    url.search = new URLSearchParams(query).toString();
    const write = body !== undefined;
    const uncertainWrite = write || writeIntent;
    let response, result;
    try {
      response = await this.fetch(url, {
        method: write ? 'POST' : 'GET',
        headers: { ...(write ? { 'Content-Type': 'application/json' } : {}), ...(apiHost === 'paper' && this.sessionid ? { sessionid: this.sessionid } : {}) },
        body: write ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20000),
        redirect: 'error',
      });
      if (!response.ok) throw new Error('http');
      result = await response.json();
      if (typeof result?.response !== 'string' || !result.response.trim()) throw new Error('invalid response envelope');
    } catch {
      throw new ApiError(uncertainWrite ? '请求中断，结果未知。请查询网页明细核对，程序不会自动重试。' : '读取失败，请检查网络后按 r 重试。', undefined, uncertainWrite);
    }
    if (result.response !== 'ok') {
      if ([8, 9].includes(Number(result.error))) {
        this.expired = true;
        this.sessionInvalidHandler?.();
      }
      throw new ApiError(result.message || '服务端拒绝请求', result.error);
    }
    return result.data;
  }

  async catalogRequest(entry, { params = {}, body, allowWrite = false } = {}) {
    if (!entry || typeof entry.template !== 'string' || !entry.template.startsWith('/')) throw new ApiError('接口目录项无效');
    const method = entry.methods?.length === 1 ? entry.methods[0] : '';
    if (method !== 'GET') throw new ApiError('仅支持方法明确的 GET 读取接口');
    if (entry.risk !== 'read' || !CATALOG_READ_ALLOWLIST.has(entry.id)) throw new ApiError('此接口未列入已核对的只读允许清单');
    if (!['teacher', 'public'].includes(entry.origin)) throw new ApiError('此接口使用特殊域名或请求封装，暂不支持通用调用');
    if (entry.id === 'GET_SYS_CODE') {
      const key = String(params.key || '');
      if (key !== 'AI_SET_QUESTION_YY_YD') throw new ApiError('系统字典 key 不在已核对的只读白名单');
      return this.request('/public/get_sys_code/', { publicApi: true, params: { key } });
    }
    const { publicApi, origin } = entry;
    if (origin && !['teacher', 'public'].includes(origin)) throw new ApiError('此接口使用特殊域名或请求封装，暂不支持通用调用');
    if (/\{[^}]+\}/.test(entry.template)) throw new ApiError('此接口需要业务参数，工作台暂不猜测参数值');
    const [route, query = ''] = entry.template.split('?');
    const merged = { ...Object.fromEntries(new URLSearchParams(query)), ...(entry.staticParams || {}), ...params };
    return this.request(route, { publicApi: publicApi ?? origin === 'public', params: merged, ...(method === 'POST' ? { body } : {}) });
  }

  async login(credentials) {
    const data = await this.request('/base/account/auth/', { publicApi: true, body: { from: 2, ...credentials } });
    if (!data?.sessionid || !(data.uid || this.uid)) throw new ApiError('登录响应缺少会话或用户 ID');
    this.sessionid = data.sessionid;
    this.uid = String(data.uid || this.uid);
    this.expired = false;
  }
}

function dates() {
  const now = new Date(), start = new Date(now);
  start.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  const format = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { start_date: format(start), end_date: format(now) };
}

class RealStore {
  constructor(client) {
    this.client = client;
    this.classes = new Map();
    this.metadata = new Map();
    this.subjects = [];
    this.records = [];
    this.groups = [];
    this.scoreDateRange = null;
    this.user = '';
    this.historyTitle = '';
    this.loaded = false;
    this.uncertain = false;
  }

  async initialize() {
    const info = await this.client.request('/tea/test/teaching/tea/info/');
    if (!info?.id) throw new ApiError('教师信息缺少学校 ID');
    this.client.schoolId = info.id;
    this.user = info.tea_name || '教师';
    const data = await this.client.request('/tea/test/common/class/list/', { params: { subject_id: 0 } });
    if (!Array.isArray(data?.class_list)) throw new ApiError('班级响应格式不符合预期');
    this.classes.clear();
    this.metadata.clear();
    for (const cls of data.class_list) {
      const label = `${cls.grade_name || ''}${cls.name || '班级'} (#${cls.id})`;
      this.classes.set(label, []);
      this.metadata.set(label, { ...cls, subjects: [] });
    }
  }

  async loadSubjects(className) {
    const cls = this.metadata.get(className);
    if (!cls) { this.subjects = []; return; }
    let list = cls.subject_list;
    if (!Array.isArray(list) || !list.length) list = await this.client.request('/tea/test/common/get_class_subject/', { params: { class_id: cls.id } });
    if (!Array.isArray(list)) throw new ApiError('学科响应格式不符合预期');
    cls.subjects = list.map(s => ({ id: s.subject_id ?? s.id, name: s.subject_name ?? s.name })).filter(s => s.id > 0 && s.name);
    this.subjects = cls.subjects.map(s => s.name);
  }

  context(className, subject) {
    const cls = this.metadata.get(className);
    const sub = cls?.subjects.find(s => s.name === subject);
    if (!sub) throw new ApiError('请选择具体学科');
    return { class_id: cls.id, subject_id: sub.id };
  }

  async load(className, subject) {
    this.loaded = false;
    this.records = [];
    const data = await this.client.request('/tea/test/common/rank/list/', { params: { ...this.context(className, subject), rank_type: 1, lesson_id: 0, ...(this.scoreDateRange || dates()), _from_l_a: 0 } });
    if (!Array.isArray(data?.rank_list)) throw new ApiError('评分列表响应格式不符合预期');
    this.classes.set(className, data.rank_list.map(s => ({ id: s.id, name: s.name || String(s.id), scores: { [subject]: Number(s.score) || 0 } })));
    this.loaded = true;
  }

  async loadGroupsForScore(className, subject) {
    const cls = this.metadata.get(className);
    if (!cls) throw new ApiError('请选择班级');
    const { subject_id } = this.context(className, subject);
    const data = await this.client.request('/tea/test/common/rank/list/', { params: { class_id: Number(cls.id), subject_id, rank_type: 2, lesson_id: 0, ...(this.scoreDateRange || dates()), _from_l_a: 0 } });
    if (!Array.isArray(data?.rank_list)) throw new ApiError('小组评分列表响应格式不符合预期');
    this.groups = data.rank_list.map(group => ({ id: Number(group.id), name: group.name || `小组 ${group.id}`, score: Number(group.score) || 0 })).filter(group => group.id > 0);
    return this.groups;
  }

  async detail(className, subject, student, { group = false } = {}) {
    this.records = [];
    this.historyTitle = student.name;
    const data = await this.client.request('/tea/test/common/rank/detail/', { params: { ...this.context(className, subject), obj_id: student.id, type: group ? 2 : 1, ...(this.scoreDateRange || dates()) } });
    if (!data || typeof data !== 'object') throw new ApiError('评分明细响应格式不符合预期');
    for (const [date, entries] of Object.entries(data)) {
      if (!Array.isArray(entries)) throw new ApiError('评分明细日期分组格式不符合预期');
      for (const entry of entries) this.records.push({ className, subject, time: date, name: entry.score_type || student.name, delta: Number(entry.score) || 0 });
    }
  }

  async apply(className, subject, ids, delta) {
    if (this.client.expired) throw new ApiError('会话已失效，请退出并重新登录');
    if (this.uncertain) throw new ApiError('上次提交结果未知，请先到网页核对，核对后重新启动程序');
    if (!this.loaded) throw new ApiError('当前评分尚未加载成功，请按 r 刷新');
    if (!Number.isInteger(delta) || !delta || Math.abs(delta) > 999) throw new ApiError('请输入 -999 到 999 之间的非零整数');
    const students = this.classes.get(className) || [];
    if (!ids.size || students.filter(s => ids.has(s.id)).length !== ids.size) throw new ApiError('学生选择已失效，请刷新');
    try {
      await this.client.request('/tea/test/common/grade/submit/', { body: { ...this.context(className, subject), group_id: 0, stu_ids: [...ids], score: delta, lesson_id: 0, object_id: 0, object_type: 8 } });
    } catch (error) {
      if (error.uncertain) this.uncertain = true;
      throw error;
    }
    return ids.size;
  }

  async applyGroup(className, subject, groupId, delta) {
    if (this.client.expired) throw new ApiError('会话已失效，请退出并重新登录');
    if (this.uncertain) throw new ApiError('上次提交结果未知，请先到网页核对，核对后重新启动程序');
    if (!this.loaded) throw new ApiError('当前评分尚未加载成功，请按 r 刷新');
    if (this.context(className, subject).subject_id <= 0) throw new ApiError('请选择具体学科后再评分');
    if (!Number.isInteger(delta) || !delta || Math.abs(delta) > 999) throw new ApiError('请输入 -999 到 999 之间的非零整数');
    if (!this.groups.some(group => group.id === Number(groupId))) throw new ApiError('小组选择已失效，请重新读取');
    try {
      await this.client.request('/tea/test/common/grade/submit/', { body: { ...this.context(className, subject), group_id: Number(groupId), stu_ids: [], score: delta, lesson_id: 0, object_id: 0, object_type: 8 } });
    } catch (error) {
      if (error.uncertain) this.uncertain = true;
      throw error;
    }
    return 1;
  }
}

module.exports = { ApiClient, ApiError, RealStore, dates, CATALOG_READ_ALLOWLIST, catalogExecution, catalogTreatment };
