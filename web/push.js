// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

const { randomUUID } = require('node:crypto');
const { ApiError } = require('../api');

const TTL = 30 * 60 * 1000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// 网页 get_objtype：101-103 作业 → 3，201-203 考试 → 4，301 智能 → 6，701-703 讲义 → 5。
const OBJECT_TYPE = { 101: 3, 102: 3, 103: 3, 201: 4, 202: 4, 203: 4, 301: 6, 701: 5, 702: 5, 703: 5 };
const TYPE_LABEL = {
  101: '作业-系统推送', 102: '作业-老师推送', 103: '作业-错题推送',
  201: '考试-系统推送', 202: '考试-老师推送', 203: '考试-错题推送',
  301: '智能推送',
  701: '讲义-系统推送', 702: '讲义-老师推送', 703: '讲义-错题推送',
};
// 网页 support_correct_type 只对老师/错题推送开放批改入口。
const CORRECTABLE = new Set([102, 103, 202, 203, 702, 703]);

const read = run => ({ run });
const write = (lock, run) => ({ write: true, lock, run });
const list = value => Array.isArray(value) ? value : [];
const plainText = value => String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const texts = value => (Array.isArray(value) ? value : [value]).map(plainText).filter(Boolean).join('、');
const number = (value, label, min = 1) => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min) throw new ApiError(`${label}无效`);
  return parsed;
};
const idList = (value, label, max) => {
  if (!Array.isArray(value) || !value.length || value.length > max) throw new ApiError(`请选择 1～${max} 个${label}`);
  const ids = [...new Set(value.map(Number))];
  if (ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new ApiError(`${label}无效`);
  return ids;
};
const className = cls => {
  const name = String(cls.name ?? cls.class_name ?? '').trim();
  const grade = String(cls.grade_name ?? cls.gradeName ?? '').trim();
  return !grade || name.startsWith(grade) ? (name || `班级 ${cls.id}`) : `${grade}${name}`;
};
// 网页 canGradeStudent 的反面：已批改、已退回、AI 待审且已确认都不能再批。
const graded = student => Boolean(student) && (Number(student.correct_status) === 1 || Number(student.back_status) === 1
  || (Number(student.correct_status) === 2 && Number(student.current_status) === 2));
const canRemind = row => row.can_remind === null || row.can_remind === undefined
  ? Number(row.stu_num) < Number(row.total_num) : Number(row.can_remind) === 1;

function contextStore() {
  const values = new Map();
  return {
    put(account, kind, value) {
      const token = randomUUID();
      values.set(token, Object.freeze({ account, kind, value, expires: Date.now() + TTL }));
      return token;
    },
    get(account, kind, token) {
      const entry = values.get(token);
      if (!entry || entry.expires < Date.now() || entry.account !== account || entry.kind !== kind) throw new ApiError('批改上下文已失效，请重新打开题目');
      return entry.value;
    },
    drop(token) {
      values.delete(token);
    },
    clear(account) {
      for (const [token, entry] of values) if (!account || entry.account === account) values.delete(token);
    },
  };
}

function range(b) {
  const start = String(b.startDate || ''), end = String(b.endDate || '');
  const begin = new Date(`${start}T00:00:00`).getTime(), finish = new Date(`${end}T23:59:59`).getTime();
  if (!DATE.test(start) || !DATE.test(end) || start > end || !Number.isFinite(begin) || !Number.isFinite(finish)) throw new ApiError('请选择有效的起止日期');
  return { beginTime: Math.floor(begin / 1000), endTime: Math.floor(finish / 1000) };
}

// 推送记录来源筛选的数值含义在接口文档与 TUI 之间不一致，网页固定使用 0（全部），不猜测映射。
async function history(a, b, curPage = 1) {
  const rows = await a.features.loadPushHistory({ ...range(b), objectType: 0, curPage, perPage: 5 });
  return { rows, meta: a.features.pushHistoryMeta || {} };
}

async function findRow(a, b) {
  const perId = number(b.id, '推送记录');
  for (let curPage = 1, pages = 1; curPage <= pages && curPage <= 20; curPage += 1) {
    const { rows, meta } = await history(a, b, curPage);
    const row = rows.find(item => Number(item.id) === perId);
    if (row) return row;
    pages = Math.max(1, Number(meta.numPages) || 1);
  }
  throw new ApiError('推送记录已变化，请刷新列表');
}

const objectTypeOf = row => OBJECT_TYPE[Number(row.push_type)] || 6;
const rowView = row => ({
  id: Number(row.id), name: row.obj_name || TYPE_LABEL[Number(row.push_type)] || `推送 ${row.id}`,
  pushType: Number(row.push_type) || 0, typeLabel: TYPE_LABEL[Number(row.push_type)] || `推送 ${row.push_type ?? '-'}`,
  pushTime: row.pushTime ?? '', done: Number(row.stu_num) || 0, total: Number(row.total_num) || 0,
  canRemind: canRemind(row), correctable: CORRECTABLE.has(Number(row.push_type)),
  students: list(row.push_stu_list).filter(Boolean).map(String),
});

async function resultClasses(a, row) {
  const objectType = objectTypeOf(row);
  if (objectType === 5) {
    const handoutId = Number(row.object_id) || Number(row.id);
    const classes = await a.features.loadHandoutResultClasses(handoutId);
    return { kind: 'handout', classes: classes.map(cls => ({ id: Number(cls.id), objectId: handoutId, name: className(cls) })) };
  }
  const classes = await a.features.loadObjectResultClasses({ objectId: Number(row.id), objectType });
  return { kind: 'object', classes: classes.map(cls => ({ id: Number(cls.id), objectId: Number(cls.object_id) || Number(row.id), name: className(cls) })) };
}

async function resultStudents(a, row, classId) {
  const { kind, classes } = await resultClasses(a, row);
  const cls = classes.find(item => item.id === classId);
  if (!cls) throw new ApiError('所选班级已变化，请刷新');
  let result;
  try {
    result = kind === 'handout'
      ? await a.features.loadHandoutResults({ teaHandoutsId: cls.objectId, classId })
      : await a.features.loadPushRecordResults({ objectId: cls.objectId, objectType: objectTypeOf(row), classId });
  } catch (error) {
    if (!/无答题记录|暂无/.test(error.message)) throw error;
    result = { stu_list: [] };
  }
  const students = list(result.stu_list).map(student => ({
    id: Number(student.stu_id), name: student.stu_name || `学生 ${student.stu_id}`, score: student.score ?? null,
    answered: Number(student.q_all_num) || 0, wrong: student.wrong_num ?? null, half: student.half_num ?? null,
    status: student.status ?? null, objectId: Number(student.obj_id) || 0,
  }));
  return { name: result.name || row.obj_name || '', average: result.average_score ?? null, averageTime: result.average_time ?? null, students };
}

function pushModules() {
  const contexts = contextStore();
  const accountKey = a => String(a.key || a.client?.uid || '');
  const modules = {
    'push-options': read(async a => {
      const stageId = Number(await a.features.loadStage()) || 0;
      const classes = await a.features.loadPushClasses();
      const catalog = await a.features.loadCurrentCatalog();
      const books = await a.features.loadBooks();
      const grades = new Map();
      for (const cls of classes) {
        const gradeId = Number(cls.grade_id) || 0;
        if (gradeId && (!stageId || Number(cls.stage_id) === stageId)) grades.set(gradeId, cls.grade_name || `年级 ${gradeId}`);
      }
      return {
        stageId, currentBookId: Number(catalog.id || catalog.book_id) || 0,
        grades: [...grades].map(([id, name]) => ({ id, name })),
        books: books.map(book => ({ id: Number(book.id), name: [book.subject_name, book.grade_name, book.press_name, book.volume_name, book.book_name].filter(Boolean).join(' · ') || `教材 ${book.id}` })).filter(book => book.id > 0),
      };
    }),
    'push-knowledge': read(async (a, b) => {
      const bookId = number(b.bookId, '教材');
      const stageId = Number(await a.features.loadStage()) || 0;
      const gradeId = stageId === 3 ? Number(b.gradeId) || 0 : 0;
      const info = await a.features.loadBookKnowledgeScore({ bookId, gradeId });
      return { bookId, knowledge: info.knowledge, classes: info.classes };
    }),
    'push-create': write('push-create', async (a, b) => {
      const bookId = number(b.bookId, '教材');
      const kids = idList(b.knowledgeIds, '知识点', 500), classIds = idList(b.classIds, '班级', 100);
      const stageId = Number(await a.features.loadStage()) || 0;
      const info = await a.features.loadBookKnowledgeScore({ bookId, gradeId: stageId === 3 ? Number(b.gradeId) || 0 : 0 });
      const leaves = new Map(info.knowledge.filter(item => item.type === 1).map(item => [item.id, item]));
      if (kids.some(id => !leaves.has(id))) throw new ApiError('所选知识点已变化，请重新选择');
      const classes = new Map(info.classes.map(cls => [cls.id, cls]));
      if (classIds.some(id => !classes.has(id))) throw new ApiError('所选班级已变化，请重新选择');
      const scored = kids.some(id => leaves.get(id).scoreList.some(cell => classIds.includes(cell.classId) && cell.score !== '' && cell.score !== null));
      if (!scored) throw new ApiError('所选班级在这些知识点上暂无得分率，无法推送');
      const response = await a.features.submitIntelPush({ bookId, kids, clsIds: classIds });
      const pushId = Number(response?.push_id ?? response?.id ?? response?.per_id) || 0;
      const now = Math.floor(Date.now() / 1000);
      try {
        const rows = await a.features.loadPushHistory({ beginTime: now - 86400, endTime: now + 60, objectType: 0, curPage: 1, perPage: 20 });
        if (pushId && rows.some(row => [row.id, row.object_id].map(Number).includes(pushId))) return { submitted: true, readback: true, message: '' };
        return { submitted: true, readback: false, message: pushId ? '推送已提交，但记录列表尚未回读到该推送；请刷新推送记录核对，不要重复提交' : '推送已提交，但未取得记录 ID；请到推送记录核对，不要重复提交' };
      } catch (error) {
        return { submitted: true, readback: false, message: `推送已提交，但记录回读失败：${error.message || '未知错误'}；请刷新核对，不要重复提交` };
      }
    }),
    'push-history': read(async (a, b) => {
      const { rows, meta } = await history(a, b, number(b.page, '页码'));
      return { rows: rows.map(rowView), meta: { count: Number(meta.count) || rows.length, curPage: Number(meta.curPage) || 1, numPages: Number(meta.numPages) || 1 } };
    }),
    'push-result-classes': read(async (a, b) => {
      const row = await findRow(a, b);
      const { kind, classes } = await resultClasses(a, row);
      return { kind, name: row.obj_name || '', classes };
    }),
    'push-result-students': read(async (a, b) => {
      const row = await findRow(a, b);
      const { name, average, averageTime, students } = await resultStudents(a, row, number(b.classId, '班级'));
      return { name, average, averageTime, students, summary: { total: students.length, done: students.filter(student => student.answered > 0).length } };
    }),
    'push-student': read(async (a, b) => {
      const row = await findRow(a, b);
      const classId = number(b.classId, '班级'), stuId = number(b.studentId, '学生');
      const { students } = await resultStudents(a, row, classId);
      const student = students.find(item => item.id === stuId);
      if (!student) throw new ApiError('该学生作答已变化，请刷新');
      const detail = await a.features.loadPushStudentDetail({ objectId: student.objectId || Number(row.id), objectType: objectTypeOf(row), stuId });
      return {
        name: student.name,
        questions: list(detail.q_list).map((question, index) => ({
          no: question.q_no ?? index + 1, type: question.q_type_name || '', stem: plainText(question.content),
          options: list(question.option_list).map(option => ({ label: String(option.option ?? ''), content: plainText(option.content), right: Number(option.is_right) === 1 })),
          asks: list(question.ask_list).map((ask, askIndex) => ({
            no: ask.ask_no ?? askIndex + 1, content: plainText(ask.content), answer: texts(ask.answer), rightAnswer: texts(ask.rightAnswer), parse: plainText(ask.parse),
            result: ask.result ?? null, status: ask.correction_status ?? null, rate: ask.rate ?? null,
            images: list(ask.answer_new).filter(item => Number(item.r_type) === 2).length,
          })),
        })),
      };
    }),
    'push-correction': read(async (a, b) => {
      const row = await findRow(a, b);
      if (!CORRECTABLE.has(Number(row.push_type))) throw new ApiError('该推送类型不提供批改');
      const data = await a.features.loadPushCorrection(Number(row.id));
      return {
        name: data.name || row.obj_name || '', correctStatus: data.correct_status ?? null,
        questions: list(data.q_list).map(question => ({
          qId: Number(question.q_id), no: question.q_no, type: question.q_type_name || '',
          asks: list(question.ask_list).map(ask => ({ askId: Number(ask.ask_id), no: ask.ask_no, status: Number(ask.correction_status) || 0 })),
        })).filter(question => question.qId > 0),
      };
    }),
    'push-correction-question': read(async (a, b) => {
      const row = await findRow(a, b);
      if (!CORRECTABLE.has(Number(row.push_type))) throw new ApiError('该推送类型不提供批改');
      const qId = number(b.qId, '题目'), askId = number(b.askId, '小问');
      const type = [0, 1, 2, 3].includes(Number(b.type)) ? Number(b.type) : 0;
      const listData = await a.features.loadPushCorrection(Number(row.id));
      const listRow = list(listData.q_list).find(question => Number(question.q_id) === qId);
      if (!listRow || !list(listRow.ask_list).some(ask => Number(ask.ask_id) === askId)) throw new ApiError('题目或小问不属于当前推送');
      const data = await a.features.loadPushCorrectionQuestion({ perId: Number(row.id), qId, askId, type });
      const ask = data.ask_list[0];
      const students = list(ask.stu_list);
      return {
        questionToken: contexts.put(accountKey(a), 'grade', { perId: Number(row.id), qId, askId }),
        no: data.q_no ?? listRow.q_no, type: data.q_type_name || listRow.q_type_name || '', stem: plainText(data.content),
        rightAnswer: texts(ask.right_answer), askScore: Number(ask.ask_score) || 0,
        students: students.map(student => ({
          id: Number(student.stu_id), name: student.stu_name || `学生 ${student.stu_id}`,
          answer: texts(student.answer), images: list(student.answer_new).filter(item => Number(item.r_type) === 2).length,
          aiReview: Number(student.correct_status) === 2, graded: graded(student),
        })),
      };
    }),
    'push-grade': write('push-grade', async (a, b) => {
      const token = String(b.questionToken || '');
      const context = contexts.get(accountKey(a), 'grade', token);
      const verdict = number(b.result, '批改结论');
      if (![1, 2, 3].includes(verdict)) throw new ApiError('请先选择批改结论（1 答对 / 2 答错 / 3 半对）');
      const stuId = number(b.studentId, '学生');
      const load = () => a.features.loadPushCorrectionQuestion({ perId: context.perId, qId: context.qId, askId: context.askId, type: 0 });
      const fresh = await load();
      const ask = fresh.ask_list[0];
      const student = list(ask.stu_list).find(item => Number(item.stu_id) === stuId);
      if (!student) throw new ApiError('该学生作答已变化，请刷新题目');
      if (graded(student)) throw new ApiError('该学生已批改或已退回，不能重复批改');
      await a.features.submitPushCorrection({
        perId: context.perId, question: { ...fresh, q_id: context.qId, ask_score: Number(ask.ask_score) || 0 }, ask, student,
        result: verdict, score: Number(b.score) || 0, remark: typeof b.remark === 'string' ? b.remark.trim().slice(0, 500) : '',
      });
      contexts.drop(token);
      try {
        const after = await load();
        const saved = list(after.ask_list[0]?.stu_list).find(item => Number(item.stu_id) === stuId);
        if (saved && (Number(saved.correct_status) === 1 || Number(saved.result) === verdict)) return { saved: true, readback: true, message: '' };
        return { saved: true, readback: false, message: '批改已提交，但回读未确认该学生状态；请刷新题目核对，不要重复提交' };
      } catch (error) {
        return { saved: true, readback: false, message: `批改已提交，但回读失败：${error.message || '未知错误'}；请刷新题目核对，不要重复提交` };
      }
    }),
    'push-remind': write('push-remind', async (a, b) => {
      const row = await findRow(a, b);
      if (!canRemind(row)) throw new ApiError('该推送已完成或网页不提供催交');
      await a.features.remindPush(Number(row.id));
      await findRow(a, b);
      return { reminded: true, message: '催交提醒已提交，记录已回读；完成情况请刷新后查看' };
    }),
    'push-delete': write('push-delete', async (a, b) => {
      const row = await findRow(a, b);
      await a.features.deletePush(Number(row.id));
      try {
        await findRow(a, b);
        return { deleted: true, readback: false, message: '删除已提交，但列表中仍能回读到该记录；请刷新核对，不要重复提交' };
      } catch (error) {
        if (/已变化/.test(error.message)) return { deleted: true, readback: true, message: '' };
        return { deleted: true, readback: false, message: `删除已提交，但回读失败：${error.message || '未知错误'}；请刷新核对，不要重复提交` };
      }
    }),
  };
  return { modules, clear: account => contexts.clear(account) };
}

module.exports = { pushModules, canRemind, graded, OBJECT_TYPE };
