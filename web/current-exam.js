// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { ApiError } = require('../api');
const { buildAnswerSheetDraft } = require('../answer-sheet');

const TTL = 30 * 60 * 1000;
const number = (value, label) => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new ApiError(`${label}无效`);
  return parsed;
};
const text = (value, length = 200) => typeof value === 'string' ? value.trim().slice(0, length) : '';
const items = value => Array.isArray(value) ? value : [];
const examMarkingVersion = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function optionToken(value) {
  const source = text(value, 80);
  if (!source) throw new ApiError('考试创建选项已失效，请刷新后重新打开');
  return source;
}

function contextStore() {
  const values = new Map();
  return {
    put(account, kind, value) {
      const token = randomUUID();
      values.set(token, Object.freeze({ account, kind, value, expires: Date.now() + TTL }));
      return token;
    },
    take(account, kind, token) {
      const entry = values.get(token);
      if (!entry || entry.expires < Date.now() || entry.account !== account || entry.kind !== kind) {
        throw new ApiError('操作选项已失效，请刷新后重新打开');
      }
      values.delete(token);
      return entry.value;
    },
    get(account, kind, token) {
      const entry = values.get(token);
      if (!entry || entry.expires < Date.now() || entry.account !== account || entry.kind !== kind) {
        throw new ApiError('操作上下文已失效，请刷新后重新打开');
      }
      return entry.value;
    },
    clear(account) {
      for (const [token, entry] of values) if (!account || entry.account === account) values.delete(token);
    },
  };
}

async function findExam(features, examId) {
  for (let page = 1, totalPage = 1; page <= totalPage && page <= 100; page += 1) {
    const result = await features.loadCurrentExamList({ page });
    const exam = items(result.rows).find(row => Number(row.id) === examId);
    if (exam) return exam;
    totalPage = Number(result.totalPage) || 1;
  }
  throw new ApiError('考试列表已变化，请重新查询');
}

function currentExamModules() {
  const contexts = contextStore();
  const accountKey = a => String(a.key || a.client?.uid || '');
  const isCurrent = (a, accountUid) => () => Boolean(accountKey(a))
    && String(a.client?.uid || a.key || '') === accountUid
    && a.client?.expired !== true;
  const accountUid = a => String(a.client?.uid || a.key || '');
  const read = run => ({ run });
  const write = (lock, run) => ({ write: true, lock, run });
  const take = (a, kind, token) => contexts.take(accountKey(a), kind, optionToken(token));
  const get = (a, kind, token) => contexts.get(accountKey(a), kind, optionToken(token));
  const context = (a, kind, value) => contexts.put(accountKey(a), kind, value);
  const source = token => text(token, 80);
  const whole = (value, label, min, max) => {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) throw new ApiError(`${label}须为 ${min}～${max} 的整数`);
    return parsed;
  };
  const paperSettings = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError('答题卡设置格式无效');
    const next = {};
    if (value.paper != null) {
      if (!['A4', 'A3'].includes(value.paper)) throw new ApiError('答题卡纸张无效');
      next.paper = value.paper;
    }
    if (value.columns != null) next.columns = whole(value.columns, '答题卡分栏', 2, 3);
    if (value.identity != null) {
      if (!['填涂', '条码+填涂'].includes(value.identity)) throw new ApiError('考号方式无效');
      next.identity = value.identity;
    }
    if (value.digits != null) next.digits = whole(value.digits, '考号位数', 5, 14);
    if (value.ink != null) {
      if (!['red', 'black'].includes(value.ink)) throw new ApiError('答题卡墨色无效');
      next.ink = value.ink;
    }
    if (value.title != null) {
      const title = text(value.title, 60);
      if (!title) throw new ApiError('答题卡标题不能为空');
      next.title = title;
    }
    if (value.notice != null) {
      if (typeof value.notice !== 'string') throw new ApiError('注意事项格式无效');
      next.notice = text(value.notice, 500);
    }
    if (value.choiceColumns != null) next.choiceColumns = whole(value.choiceColumns, '选择题栏数', 1, 4);
    if (value.choiceGroupSize != null) next.choiceGroupSize = whole(value.choiceGroupSize, '每组题数', 1, 5);
    if (value.choiceAutoLayout != null) {
      if (typeof value.choiceAutoLayout !== 'boolean') throw new ApiError('自动铺排设置无效');
      next.choiceAutoLayout = value.choiceAutoLayout;
    }
    return next;
  };
  const findPaper = async (a, token) => {
    const paper = get(a, 'paper-task', source(token));
    if (!paper || !paper.paperId || !a.features.currentExamPaperSources?.has(paper)) throw new ApiError('组卷任务已失效，请刷新列表');
    return paper;
  };
  const findMarkingTask = (a, token) => {
    const task = get(a, 'marking-task', source(token));
    if (!task || !['tea', 'ai'].includes(task.model)) throw new ApiError('阅卷任务已失效，请刷新列表');
    return task;
  };
  const findMarkingQuestion = (a, token) => {
    const value = get(a, 'marking-question', source(token));
    if (!value?.task || !value?.question) throw new ApiError('阅卷题目已失效，请重新读取任务');
    return value;
  };
  const applyEditorOptions = (draft, input) => {
    const next = JSON.parse(JSON.stringify(draft));
    const fields = input?.text;
    if (fields != null) {
      if (typeof fields !== 'object' || Array.isArray(fields)) throw new ApiError('试卷文本设置格式无效');
      next.text.title = text(fields.title, 200);
      next.text.subtitle = text(fields.subtitle, 200);
      next.text.studentInfo = text(fields.studentInfo, 200);
      next.text.notice = text(fields.notice, 2000);
    }
    const labels = ['主标题', '副标题', '装订线', '保密标记', '试卷信息栏', '考生输入栏', '誊分栏', '注意事项', '大题及注释', '大题评分区'];
    if (input?.template != null) {
      if (!Array.isArray(input.template) || input.template.some(value => !labels.includes(value))) throw new ApiError('试卷模板设置无效');
      next.template = labels.filter(value => input.template.includes(value));
    }
    if (input?.sort != null) {
      if (!['由易到难', '由难到易', '自定义'].includes(input.sort)) throw new ApiError('试卷排序设置无效');
      next.sort = input.sort;
    }
    if (input?.groups != null) {
      if (!Array.isArray(input.groups) || input.groups.length !== next.groups.length) throw new ApiError('试卷题组设置不完整');
      const seenGroups = new Set();
      const edited = input.groups.map(value => {
        const index = Number(value?.index);
        if (!Number.isSafeInteger(index) || index < 0 || index >= next.groups.length || seenGroups.has(index)) throw new ApiError('试卷题组顺序无效');
        seenGroups.add(index);
        return { index, title: text(value.title, 200), order: value.order };
      });
      next.groups = edited.map(({ index, title, order }) => {
        const group = next.groups[index];
        group.title = title || `题组 ${index + 1}`;
        if (order != null) {
          if (!Array.isArray(order) || order.length !== group.items.length || new Set(order.map(Number)).size !== order.length ||
              order.map(Number).some(item => !Number.isSafeInteger(item) || item < 0 || item >= group.items.length)) throw new ApiError('试卷题目顺序无效');
          group.items = order.map(item => group.items[Number(item)]);
        }
        return group;
      });
    }
    return next;
  };
  const snapshotAccount = snapshot => {
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw new ApiError('考试选项响应格式不符合预期');
    return Object.freeze({
      ...snapshot,
      grades: Object.freeze([...items(snapshot.grades)]),
      subjects: Object.freeze([...items(snapshot.subjects)]),
      types: Object.freeze([...items(snapshot.types)]),
    });
  };
  const modules = {
    'current-exam-list': read((a, b) => a.features.loadCurrentExamList({ page: number(b.page, '页码') })),
    'current-exam-options': read(async a => {
      const snapshot = await a.features.loadCurrentExamCreationOptions();
      return { stageId: snapshot.stageId, grades: items(snapshot.grades), subjects: items(snapshot.subjects),
        types: items(snapshot.types), source: contexts.put(accountKey(a), 'creation', snapshotAccount(snapshot)) };
    }),
    'current-exam-create': write('current-exam-create', async (a, b) => {
      const currentUid = accountUid(a);
      if (!currentUid) throw new ApiError('当前账号身份不可用，请重新登录');
      const snapshot = take(a, 'creation', b.source);
      a.features.examCreationSources.set(snapshot, {
        version: examMarkingVersion({ grades: snapshot.grades, subjects: snapshot.subjects }),
        stageId: snapshot.stageId,
      });
      const context = a.features.registerCurrentExamCreation(snapshot, {
        name: text(b.name, 100), gradeId: number(b.gradeId, '年级'), type: text(b.type, 30),
        subjectIds: items(b.subjectIds).map(id => number(id, '科目')),
        startDate: text(b.startDate, 10), endDate: text(b.endDate, 10),
      });
      await a.features.createCurrentExam(context, isCurrent(a, currentUid));
      return { created: true };
    }),
    'current-exam-subjects': read(async (a, b) => a.features.loadCurrentExamSubjects(await findExam(a.features, number(b.id, '考试')))),
    'current-exam-schedule': write('current-exam-schedule', async (a, b) => {
      const currentUid = accountUid(a);
      if (!currentUid) throw new ApiError('当前账号身份不可用，请重新登录');
      const exam = await findExam(a.features, number(b.id, '考试'));
      const subjects = await a.features.loadCurrentExamSubjects(exam);
      const context = a.features.registerCurrentExamSchedule(exam, subjects, items(b.rows).map(row => ({
        subjectId: number(row.subjectId, '考试科目'), examId: exam.id,
        date: text(row.date, 10), start: text(row.start, 5), end: text(row.end, 5),
      })));
      await a.features.saveCurrentExamSchedule(context, isCurrent(a, currentUid));
      return { saved: true };
    }),
    'current-exam-venue-list': read((a, b) => a.features.loadCurrentExamVenuePlans(number(b.page, '页码'))),
  };
  const withTokens = (a, kind, rows) => rows.map(row => ({ ...row, token: context(a, kind, row) }));
  modules['current-exam-paper-list'] = read(async (a, b) => {
    const result = await a.features.loadCurrentExamMyPapers(number(b.page, '页码'));
    return { ...result, rows: withTokens(a, 'paper-task', items(result.rows)) };
  });
  modules['current-exam-paper-view'] = read(async (a, b) => {
    const paper = await findPaper(a, b.token);
    const kind = b.kind === 'paper-sheet' ? 'paper-sheet' : b.kind === 'paper-preview' ? 'paper-preview' : '';
    if (!kind) throw new ApiError('试卷预览类型无效');
    return { paper: { ...paper, token: source(b.token) }, kind, rows: await a.features.loadCurrentExamPaperView(paper, kind) };
  });
  modules['current-exam-paper-editor-load'] = read(async (a, b) => {
    const paper = await findPaper(a, b.token);
    const result = await a.features.loadCurrentExamPaperEditor(paper, isCurrent(a, accountUid(a)));
    return { paper: { ...paper, token: source(b.token) }, editor: result };
  });
  modules['current-exam-paper-editor-save'] = write('current-exam-paper-editor', async (a, b) => {
    const paper = await findPaper(a, b.token);
    const loaded = await a.features.loadCurrentExamPaperEditor(paper, isCurrent(a, accountUid(a)));
    const draft = applyEditorOptions(loaded.draft, b);
    draft.version = loaded.version;
    draft.sourceVersion = loaded.sourceVersion;
    const preview = await a.features.saveCurrentExamPaperEditor(paper, draft, isCurrent(a, accountUid(a)));
    let refreshed;
    try { refreshed = await a.features.loadCurrentExamPaperEditor(paper, isCurrent(a, accountUid(a))); }
    catch (error) { return { saved: true, preview, editor: null, message: `试卷已保存，但编辑器回读失败：${error.message || '未知错误'}；请刷新核对，不要重复保存` }; }
    return { saved: true, preview, editor: refreshed };
  });
  modules['current-exam-paper-sheet-load'] = read(async (a, b) => {
    const paper = await findPaper(a, b.token);
    const result = await a.features.loadCurrentExamAnswerSheetDraft(paper, isCurrent(a, accountUid(a)));
    return {
      paper: { ...paper, token: source(b.token) }, settings: result.draft.layoutSettings,
      areas: result.draft.answerAreaSettings.source, pages: result.draft.layout.pages.length,
      version: result.contentVersion,
    };
  });
  modules['current-exam-paper-sheet-save'] = write('current-exam-paper-sheet', async (a, b) => {
    const paper = await findPaper(a, b.token);
    const loaded = await a.features.loadCurrentExamAnswerSheetDraft(paper, isCurrent(a, accountUid(a)));
    const draft = buildAnswerSheetDraft(loaded.preview, {
      ...loaded.draft.layoutSettings,
      ...paperSettings(b.settings),
      settings: loaded.draft.answerAreaSettings.settings,
    });
    const expected = { version: loaded.version, sourceVersion: loaded.sourceVersion, contentVersion: draft.contentVersion };
    const saved = await a.features.saveCurrentExamAnswerSheet(paper, draft, expected, isCurrent(a, accountUid(a)));
    const layout = saved.base_config ?? saved.layoutSettings;
    return { saved: true, settings: layout, areas: (saved.html_config ?? saved.answerAreaSettings)?.source || [], pages: Array.isArray(saved.point ?? saved.coordinates) ? (saved.point ?? saved.coordinates).length : 0 };
  });
  modules['current-exam-paper-finish-options'] = read(async (a, b) => {
    const paper = await findPaper(a, b.token);
    return { paper: { ...paper, token: source(b.token) }, books: await a.features.loadCurrentExamPaperFinishOptions(paper) };
  });
  modules['current-exam-paper-finish-chapters'] = read(async (a, b) => {
    const paper = await findPaper(a, b.token);
    const books = await a.features.loadCurrentExamPaperFinishOptions(paper);
    const book = books.find(row => Number(row.id) === number(b.bookId, '教材'));
    if (!book) throw new ApiError('所选教材已变化，请重新选择');
    return { book, chapters: await a.features.loadCurrentExamPaperFinishChapters(paper, book) };
  });
  modules['current-exam-paper-finish'] = write('current-exam-paper-finish', async (a, b) => {
    const paper = await findPaper(a, b.token);
    const books = await a.features.loadCurrentExamPaperFinishOptions(paper);
    const book = books.find(row => Number(row.id) === number(b.bookId, '教材'));
    if (!book) throw new ApiError('所选教材已变化，请重新选择');
    const available = await a.features.loadCurrentExamPaperFinishChapters(paper, book);
    const chapters = items(b.chapterIds).map(id => available.find(row => Number(row.id) === number(id, '章节')));
    if (!chapters.length || chapters.some(row => !row)) throw new ApiError('请选择当前教材中的章节');
    await a.features.finishCurrentExamPaper(paper, book, chapters, isCurrent(a, accountUid(a)));
    try {
      const fresh = await a.features.currentExamPaperTask(paper, isCurrent(a, accountUid(a)));
      if (fresh.status !== 'done') return { finished: true, readback: false, message: '完成组卷已提交，但列表状态尚未回读为完成；请刷新核对' };
      return { finished: true, readback: true };
    } catch (error) {
      return { finished: true, readback: false, message: `完成组卷已提交，但回读失败：${error.message || '未知错误'}；请刷新核对，不要重复提交` };
    }
  });
  modules['current-exam-marking-list'] = read(async a => ({ rows: withTokens(a, 'marking-task', await a.features.loadCurrentExamMarkingTasks()) }));
  modules['current-exam-marking-questions'] = read(async (a, b) => {
    const task = findMarkingTask(a, b.taskToken);
    const questions = await a.features.loadCurrentExamMarkingQuestions(task);
    const values = questions.map(question => ({ task, question }));
    return { task: { ...task, token: source(b.taskToken) }, rows: questions.map((question, index) => ({ ...question, token: context(a, 'marking-question', values[index]) })) };
  });
  modules['current-exam-marking-responses'] = read(async (a, b) => {
    const { task, question } = findMarkingQuestion(a, b.questionToken);
    if (findMarkingTask(a, b.taskToken) !== task) throw new ApiError('题目不属于当前阅卷任务');
    const questions = await a.features.loadCurrentExamMarkingQuestions(task);
    const fresh = questions.find(row => row.id === question.id) || question;
    const responses = await a.features.loadCurrentExamMarkingResponses(task, questions, fresh);
    return { question: { ...fresh, token: source(b.questionToken) }, rows: responses.map(response => ({ ...response, token: context(a, 'marking-response', { task, question: fresh, response }) })) };
  });
  modules['current-exam-marking-submit'] = write('current-exam-marking-submit', async (a, b) => {
    const { task, question } = findMarkingQuestion(a, b.questionToken);
    if (!Array.isArray(b.scores) || !b.scores.length || b.scores.length > 20) throw new ApiError('每批须提交 1～20 份评分');
    const seen = new Set();
    let scoringQuestion = question;
    const drafts = b.scores.map(value => {
      const source = get(a, 'marking-response', optionToken(value?.responseToken));
      if (!source || source.task !== task || source.question.id !== question.id || seen.has(source.response.id)) throw new ApiError('评分记录已失效或重复');
      scoringQuestion = source.question;
      seen.add(source.response.id);
      return { response: source.response, scores: items(value.values) };
    });
    const result = await a.features.submitCurrentExamMarkingScores(task, scoringQuestion, drafts);
    const failures = [...result.failures.entries()].map(([responseId, reason]) => ({ responseId, reason }));
    return { success: result.success, changed: result.changed, failures };
  });
  return { modules, clear: account => contexts.clear(account) };
}

module.exports = { currentExamModules };
