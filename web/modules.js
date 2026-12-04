// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { ApiError, catalogTreatment } = require('../api');
const { id, items } = require('./classroom');
const { parseSafeExternalUrl } = require('../safe-url');
const { entries } = require('../api-catalog.json');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

async function tempFile(name, run) {
  const dir = await mkdtemp(join(tmpdir(), 'fiveg-web-'));
  try { return await run(join(dir, name)); } finally { await rm(dir, { recursive: true, force: true }); }
}
const page = value => Math.max(1, Math.min(1000, Math.trunc(Number(value) || 1)));
const word = (value, length = 100) => typeof value === 'string' ? value.trim().slice(0, length) : '';
const read = run => ({ run });
const write = (lock, run) => ({ write: true, lock, run });
const rows = (list, meta) => ({ rows: list, meta });
const safeResourceLink = value => {
  const url = parseSafeExternalUrl(value);
  if (!url || url.username || url.password) return '';
  url.search = '';
  url.hash = '';
  return url.href;
};
const canDeleteRecording = r => [0, 3, 4].includes(Number(r.upload_status)) || Number(r.upload_status) === 2 && (Number(r.transcode_status) === 4 || Number(r.transcode_status) === 3 && Number(r.is_reviewed) !== 1);

async function recordingRows(a, b) {
  return a.features.loadRecordedCourses({ scope: b.scope === 'mine' ? 'mine' : 'public', page: page(b.page), keyword: word(b.keyword), teachingTag: word(b.tag), gradeId: Number(b.gradeId) || 0, subjectId: Number(b.subjectId) || 0, courseType: Number(b.courseType) || 0, isReviewed: word(b.isReviewed), transcodeStatus: word(b.transcodeStatus) });
}

async function taskEditorOptions(a) {
  const catalog = await a.features.loadCurrentCatalog();
  const bookId = Number(catalog.book_id ?? 0) || 0;
  const [books, targets] = await Promise.all([
    a.features.loadBooks(),
    a.features.loadHandoutSendTargets(Number(catalog.subject_id) || 0),
  ]);
  const currentBookId = bookId || Number(books[0]?.book_id ?? books[0]?.id) || 0;
  const chapters = currentBookId ? await a.features.loadBookCatalog(currentBookId) : [];
  return { catalog, books, targets, chapters };
}

function editorAskList(ask) {
  return {
    ask_id: Number(ask.ask_id ?? ask.id) || 0,
    score: ask.score === '' || ask.score === undefined ? '' : Number(ask.score),
    fill_score: items(ask.fill_score),
    score_status: ask.score_status === true,
  };
}

function editorResources(value) {
  return items(value).map(resource => ({
    resource_id: Number(resource.resource_id) || 0,
    resource_type: Number(resource.resource_type) || 1,
    name: word(resource.name, 300),
    ask_list: items(resource.ask_list).map(editorAskList),
  }));
}

function editorGroups(value) {
  return items(value).map(group => ({
    name: word(group.name, 80),
    desc: word(group.desc, 200),
    question_list: items(group.question_list).map(question => ({
      id: Number(question.id) || 0,
      name: word(question.name, 300),
      ask_list: items(question.ask_list).map(editorAskList),
    })),
  }));
}
async function scoreContext(a, b) {
  const classKey = [...a.store.metadata].find(([, cls]) => Number(cls.id) === id(b.classId))?.[0];
  if (!classKey) throw new ApiError('请选择当前账号的班级');
  await a.store.loadSubjects(classKey);
  const subject = a.store.metadata.get(classKey).subjects.find(s => Number(s.id) === id(b.subjectId))?.name;
  if (!subject) throw new ApiError('请选择有效学科');
  const start_date = word(b.startDate), end_date = word(b.endDate);
  const validDate = value => /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) && new Date(value).toJSON()?.slice(0, 10) === value;
  if ((start_date || end_date) && (!validDate(start_date) || !validDate(end_date) || start_date > end_date)) throw new ApiError('请选择有效的日期区间');
  a.store.scoreDateRange = start_date ? { start_date, end_date } : null;
  return { classKey, subject };
}
async function scoreRows(a, b, ctx) {
  await a.store.load(ctx.classKey, ctx.subject);
  if (b.type === 'group') return await a.store.loadGroupsForScore(ctx.classKey, ctx.subject);
  return a.store.classes.get(ctx.classKey).map(s => ({ id: s.id, name: s.name, score: s.scores[ctx.subject] }));
}
const modules = {
  'score-list': read(async (a, b) => scoreRows(a, b, await scoreContext(a, b))),
  'score-history': read(async (a, b) => {
    const ctx = await scoreContext(a, b), row = (await scoreRows(a, b, ctx)).find(s => Number(s.id) === id(b.id));
    if (!row) throw new ApiError('请选择当前名单中的对象');
    await a.store.detail(ctx.classKey, ctx.subject, row, { group: b.type === 'group' });
    return a.store.records;
  }),
  'score-add': write('score', async (a, b) => {
    const ctx = await scoreContext(a, b), selected = [...new Set(items(b.selected).map(id))];
    const list = await scoreRows(a, b, ctx);
    if (!selected.length || selected.some(key => !list.some(s => Number(s.id) === key))) throw new ApiError('请选择当前名单中的评分对象');
    if (b.type === 'group') {
      if (selected.length !== 1) throw new ApiError('每次选择一个小组');
      await a.store.applyGroup(ctx.classKey, ctx.subject, selected[0], Number(b.delta));
    } else await a.store.apply(ctx.classKey, ctx.subject, new Set(list.filter(s => selected.includes(Number(s.id))).map(s => s.id)), Number(b.delta));
    return { saved: true };
  }),
  roster: read((a, b) => a.features.loadStudents(id(b.classId))),
  'school-roster': read((a, b) => a.features.loadSchoolClasses({ gradeId: Number(b.gradeId) || 0, classType: Number(b.classType) || 0 })),
  'roster-add': write('roster', (a, b) => a.features.addStudent({ classId: id(b.classId), name: word(b.name), username: word(b.username), force: b.force === true })),
  'roster-import': write('roster', (a, b) => a.features.addStudentsFromClass({ classId: id(b.classId), studentIds: items(b.studentIds).map(id) })),
  'roster-remove': write('roster', (a, b) => a.features.removeStudents({ classId: id(b.classId), studentIds: items(b.studentIds).map(id) })),
  'roster-reset-password': write('roster', (a, b) => a.features.resetStudentPassword(word(b.username))),
  'school-grades': read(a => a.features.loadSchoolGrades()),
  'school-subjects': read(a => a.features.loadSchoolSubjects()),
  'virtual-class-create': write('roster', (a, b) => a.features.createVirtualClass({ gradeId: id(b.gradeId), name: word(b.name, 10), subjectIds: items(b.subjectIds).map(id) })),
  'virtual-class-delete': write('roster', (a, b) => {
    if (b.classType !== 2) throw new ApiError('只能删除虚拟班级');
    return a.features.deleteVirtualClass(id(b.classId));
  }),
  'roster-groups': read((a, b) => a.features.loadGroups(id(b.classId))),
  'roster-group-save': write('roster-group', (a, b) => a.features.saveGroup({
    classId: id(b.classId),
    groupId: Number(b.groupId) || 0,
    name: word(b.name, 10),
    students: items(b.students).map(student => ({ id: id(student.id), role: Number(student.role) })),
  })),
  'roster-group-delete': write('roster-group', (a, b) => a.features.deleteGroup(id(b.groupId))),
  'roster-labels': read((a, b) => a.features.loadClassLabels(id(b.classId), Number(b.subjectId) || 0)),
  'roster-label-save': write('roster-label', (a, b) => a.features.saveClassLabel({
    labelId: Number(b.labelId) || 0,
    name: word(b.name, 10),
    classId: id(b.classId),
    subjectId: Number(b.subjectId) || 0,
    studentIds: items(b.studentIds).map(id),
  })),
  'roster-label-delete': write('roster-label', (a, b) => a.features.saveClassLabel({ labelId: id(b.labelId), classId: id(b.classId), subjectId: Number(b.subjectId) || 0, remove: true })),
  'roster-student-labels': read((a, b) => a.features.loadStudentLabels(id(b.classId), id(b.studentId))),
  'roster-student-label-save': write('roster-label', (a, b) => a.features.saveStudentLabels({ classId: id(b.classId), studentId: id(b.studentId), labelIds: items(b.labelIds).map(id) })),
  evaluation: read((a, b) => a.features.loadEvaluation({ classId: id(b.classId), subjectId: Number(b.subjectId) || 0, keyword: word(b.keyword), sort: b.sort || 'score_desc', startDate: word(b.startDate), endDate: word(b.endDate) })),
  'evaluation-detail': read(async (a, b) => {
    const report = await modules.evaluation.run(a, b), row = items(report[(b.type === 'group' ? 'group' : 'student') + '_list']).find(s => Number(s.id) === id(b.id));
    return a.features.loadEvaluationDetail(b.type, row);
  }),
  'evaluation-export': read(async (a, b) => {
    await modules.evaluation.run(a, b);
    if (b.mode === 'detail') await modules['evaluation-detail'].run(a, b);
    return tempFile('evaluation.xlsx', async filePath => {
      await a.features.exportEvaluation({ mode: b.mode, type: b.type, row: b.id ? { id: id(b.id) } : null, filePath });
      return { bytes: await readFile(filePath), name: 'evaluation.xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    });
  }),
  moral: read(async (a, b) => a.features.loadMoralEvaluations({
    type: Number(b.moralType) || 0,
    teaId: await a.features.loadTeacherId(),
    curPage: page(b.page),
    beginTime: word(b.startDate),
    endTime: word(b.endDate),
  })),
  'moral-detail': read((a, b) => a.features.loadMoralEvaluateDetail(id(b.id))),
  'moral-evaluate-edit': read((a, b) => a.features.loadMoralEvaluateEdit(Number(b.id) || 0, word(b.date, 10))),
  'moral-evaluate-save': write('moral', (a, b) => a.features.saveMoralEvaluate({
    eid: Number(b.id) || 0, name: word(b.name, 30),
    details: items(b.details).map(item => ({ cls_id: id(item.cls_id), target_id: id(item.target_id), score: Number(item.score) || 0, desc: word(item.desc, 20) })),
  })),
  'moral-evaluate-export': read((a, b) => a.features.loadMoralEvaluateExport(id(b.id))),
  'moral-evaluate-class-detail': read((a, b) => a.features.loadMoralEvaluateClassDetail(id(b.id), id(b.classId))),
  'moral-templates': read((a, b) => a.features.loadMoralTemplates({ name: word(b.keyword), curPage: page(b.page) })),
  'moral-praise': read((a, b) => a.features.loadMoralPraiseWarn({
    type: Number(b.moralType) || 0,
    clsId: Number(b.classId) || 0,
    beginTime: word(b.startDate),
    endTime: word(b.endDate),
    curPage: page(b.page),
  })),
  'moral-praise-edit': read((a, b) => a.features.loadMoralPraiseWarnEdit(Number(b.id) || 0, word(b.date, 10))),
  'moral-praise-save': write('moral', (a, b) => a.features.saveMoralPraiseWarn({
    pwId: Number(b.id) || 0, pwType: Number(b.pwType), classId: id(b.classId), studentId: Number(b.studentId) || 0,
    targetId: id(b.targetId), date: word(b.date, 10), desc: word(b.desc, 20),
  })),
  'moral-praise-delete': write('moral', (a, b) => a.features.deleteMoralPraiseWarn(id(b.id))),
  'moral-praise-classes': read(a => a.features.loadMoralPraiseWarnClasses()),
  'moral-praise-students': read((a, b) => a.features.loadMoralPraiseWarnStudents(id(b.classId))),
  'moral-template-detail': read((a, b) => a.features.loadMoralTemplateDetail(Number(b.id) || 0)),
  'moral-template-save': write('moral-template', (a, b) => a.features.saveMoralTemplate({
    tmpId: Number(b.id) || 0, curTmpId: Number(b.currentId) || 0, name: word(b.name, 20), desc: word(b.desc, 60),
    status: b.status === true, statusSwitch: b.statusSwitch === true, isChange: Number(b.isChange) || 0,
    targets: items(b.targets), delTargets: items(b.delTargets).map(id),
  })),
  'moral-target-add': write('moral-template', (a, b) => a.features.addMoralTemplateTarget({
    tmpId: id(b.id), name: word(b.name, 40), desc: word(b.desc, 100), parentId: id(b.parentId), score: Number(b.score) || 0, type: b.kind === 'group' ? 'group' : 'leaf',
  })),
  'moral-template-delete': write('moral-template', (a, b) => a.features.deleteMoralTemplate(id(b.id))),
  'moral-settings': read(a => a.features.loadMoralSettings()),
  'moral-teachers': read(a => a.features.loadMoralTeachers()),
  'moral-settings-save': write('moral-settings', (a, b) => a.features.saveMoralSettings({
    daySet: word(b.daySet, 100), weekSet: word(b.weekSet, 100), moonSet: word(b.moonSet, 100), teaIds: items(b.teaIds).map(id),
  })),
  handouts: read(async (a, b) => rows(await a.features.loadHandouts({ curPage: page(b.page), status: Number(b.status ?? 2), catalogId: b.catalogId ? id(b.catalogId) : undefined }), a.features.handoutMeta)),
  'handout-detail': read((a, b) => a.features.loadHandoutDetail(id(b.id))),
  'handout-save': write('handouts', async (a, b) => {
    const f = a.features, handoutId = Number(b.id) || 0;
    const source = handoutId ? await f.loadHandoutDetail(id(handoutId)) : null;
    const catalog = source || await f.loadCurrentCatalog();
    return f.saveHandout({ id: handoutId, catalogId: Number(b.catalogId || catalog.catalog_id), oldCatalogId: Number(source?.catalog_id) || 0, name: word(b.name, 40), shareType: Number(b.shareType ?? source?.share_type ?? 0), clsIds: items(b.classIds).map(id), startTime: word(b.startTime, 32), resources: source && b.keepResources ? items(source.resource_list) : items(b.resources) });
  }),
  'handout-delete': write('handouts', (a, b) => a.features.deleteHandout(id(b.id))),
  'handout-recall': write('handouts', (a, b) => a.features.recallHandout(id(b.id))),
  'handout-results': read((a, b) => b.classId ? a.features.loadHandoutResults({ teaHandoutsId: id(b.id), classId: id(b.classId) }) : a.features.loadHandoutResultClasses(id(b.id))),
  'handout-send-targets': read(a => a.features.loadHandoutSendTargets()),
  'handout-send': write('handouts', (a, b) => a.features.sendHandout({ teaHandoutsId: id(b.id), sendType: Number(b.sendType), classList: items(b.classList) })),
  'handout-copy': write('handouts', (a, b) => a.features.copyHandout({ teaHandoutsId: id(b.id), catalogId: id(b.catalogId), type: Number(b.copyMode) })),
  'handout-share': write('handouts', (a, b) => a.features.shareHandout({ resourceId: id(b.id), objectType: 3, teacherIds: items(b.teacherIds).map(id) })),
  'paper-preview': read((a, b) => a.features.loadPrintablePaper(id(b.paperId))),
  'paper-pdf-create': write('paper-pdf', async (a, b) => {
    const taskId = await a.features.createPrintablePaperPdf({ paperId: id(b.paperId), paperName: word(b.paperName, 80), answer: Number(b.answer) });
    return { taskId };
  }),
  'paper-pdf-status': read((a, b) => a.features.loadPrintablePaperPdfStatusByTask(id(b.taskId))),
  'paper-pdf-download': read(async (a, b) => {
    const status = await a.features.loadPrintablePaperPdfStatus(id(b.taskId));
    if (status.status !== 1) throw new ApiError(status.status === 0 ? 'PDF 正在生成，请稍后查询' : 'PDF 生成失败');
    return tempFile('paper.pdf', async filePath => {
      await a.features.downloadTaskPaperPdf(status.downloadUrl, filePath);
      return { bytes: await readFile(filePath), name: 'paper.pdf', type: 'application/pdf' };
    });
  }),
  'resource-plaza': read(async (a, b) => rows((await a.features.loadHandoutResources({ resourceType: Number(b.type) || 2, catalogId: Number(b.catalogId) || undefined, curPage: page(b.page), keyword: word(b.keyword), fromPlatform: Number(b.platform) || 2 })).map(r => ({ ...r, preview: safeResourceLink(r.origin_file_url || r.file_url || r.preview_url) })), a.features.handoutResourceMeta)),
  'resource-detail': read(async (a, b) => {
    const result = await modules['resource-plaza'].run(a, b);
    const row = result.rows.find(r => Number(r.resource_id) === id(b.id) && Number(r.resource_type) === (Number(b.type) || 2));
    if (!row) throw new ApiError('资源列表已变化，请重新查询');
    const [detail, source] = await Promise.allSettled([
      a.features.loadResourcePlazaDetail(row),
      a.features.loadResourceSource(row.resource_id, row.resource_type),
    ]);
    if (detail.status === 'rejected') throw detail.reason;
    return { row, detail: detail.value, source: source.status === 'fulfilled' ? source.value : [] };
  }),
  'resource-collect': write('resources', async (a, b) => {
    const result = await modules['resource-plaza'].run(a, b);
    const row = result.rows.find(r => Number(r.resource_id) === id(b.id) && Number(r.resource_type) === (Number(b.type) || 2));
    if (!row) throw new ApiError('资源列表已变化，请重新查询');
    return a.features.toggleResourceCollection(row);
  }),
  'resource-remove': write('resources', async (a, b) => {
    const result = await modules['resource-plaza'].run(a, b);
    const row = result.rows.find(r => Number(r.resource_id) === id(b.id) && Number(r.resource_type) === (Number(b.type) || 2));
    if (!row) throw new ApiError('资源列表已变化，请重新查询');
    return a.features.removeResource(row);
  }),
  'resource-share': write('resources', async (a, b) => {
    const result = await modules['resource-plaza'].run(a, b);
    const row = result.rows.find(r => Number(r.resource_id) === id(b.id) && Number(r.resource_type) === (Number(b.type) || 2));
    if (!row) throw new ApiError('资源列表已变化，请重新查询');
    return a.features.shareHandout({ resourceId: row.resource_id, objectType: row.resource_type, teacherIds: items(b.teacherIds).map(id), allowResourceType: true });
  }),
  'share-teachers': read(a => a.features.loadShareTeachers()),
  'resource-external': read((a, b) => a.features.loadExternalResources({ resourceType: Number(b.type) || 1, curPage: page(b.page), keyword: word(b.keyword) })),
  tasks: read(async (a, b) => rows(await a.features.loadTasks({ curPage: page(b.page), publishStatus: Number(b.status ?? 3) }), a.features.taskMeta)),
  exams: read(async (a, b) => rows(await a.features.loadExams({ curPage: page(b.page), keyword: word(b.keyword), classIds: b.classId ? [id(b.classId)] : [] }), a.features.examMeta)),
  'task-detail': read((a, b) => a.features.loadTaskDetail({ taskId: id(b.id), classId: Number(b.classId) || 0 })),
  'exam-detail': read((a, b) => a.features.loadExamDetail(id(b.id))),
  'task-editor-options': read(a => taskEditorOptions(a)),
  'task-editor-question-asks': read((a, b) => a.features.loadQuestionAskLists(items(b.ids).map(Number).filter(value => Number.isSafeInteger(value) && value > 0))),
  'task-editor-save': write('objects', (a, b) => a.features.saveTask({
    teaRsId: Number(b.teaRsId) || 0, taskId: Number(b.taskId) || 0,
    name: word(b.name, 40), catalogId: id(b.catalogId), oldCatalogId: Number(b.oldCatalogId) || id(b.catalogId),
    startTime: word(b.startTime, 16), endTime: word(b.endTime, 16), shareType: Number(b.shareType) || 1,
    receiveType: Number(b.receiveType) || 1, selectClassList: items(b.selectClassList),
    clsIds: items(b.clsIds).map(id), groupList: items(b.groupList).map(group => ({ id: id(group.id), cls_id: id(group.cls_id), type: Number(group.type) || 1 })),
    stuList: items(b.stuList).map(student => ({ id: id(student.id), cls_id: id(student.cls_id) })),
    answerOpenType: Number(b.answerOpenType) || 1, answerOpenTime: Number(b.answerOpenTime) || 0,
    scoreShowType: Number(b.scoreShowType) || 1, standardSet: Number(b.standardSet) || 0,
    standardValue: Number(b.standardValue) || 0, standardReward: Number(b.standardReward) || 0,
    scoreSet: Number(b.scoreSet) || 0, correctType: Number(b.correctType) || 1, demand: word(b.demand, 100),
    resources: editorResources(b.resources), taskType: Number(b.taskType) || 1,
  })),
  'exam-editor-save': write('objects', (a, b) => a.features.saveExam({
    teaExamId: Number(b.teaExamId) || 0, examId: Number(b.examId) || 0,
    name: word(b.name, 40), examDate: word(b.examDate, 10), startTime: word(b.startTime, 5), duration: Number(b.duration) || 0,
    catalogIds: items(b.catalogIds).map(Number).filter(value => Number.isSafeInteger(value) && value > 0),
    receiveClass: items(b.receiveClass).map(Number).filter(value => Number.isSafeInteger(value) && value > 0),
    shareType: Number(b.shareType) || 1, correctType: Number(b.correctType) || 1,
    answerOpenType: Number(b.answerOpenType) || 1, answerOpenTime: Number(b.answerOpenTime) || 0,
    scoreShowType: Number(b.scoreShowType) || 1, standardSet: Number(b.standardSet) || 0,
    standardValue: Number(b.standardValue) || 0, standardReward: Number(b.standardReward) || 0,
    groups: editorGroups(b.groups),
  })),
  'exam-publish-info': read((a, b) => a.features.loadExamPublishInfo(id(b.id))),
  'object-publish': write('objects', (a, b) => a.features.publishObject({ objectId: id(b.id), objectType: Number(b.objectType), sendType: Number(b.sendType) })),
  'task-urge': write('objects', (a, b) => a.features.urgeTask({ taskId: id(b.id), classId: id(b.classId), taskName: word(b.name, 100), taskType: Number(b.taskType) || 1 })),
  'object-delete': write('objects', (a, b) => Number(b.objectType) === 1
    ? a.features.deleteTask({ taskId: id(b.id), classId: Number(b.classId) || 0, clsIds: items(b.clsIds).map(id) })
    : a.features.deleteExam({ examId: id(b.id), classId: Number(b.classId) || 0 })),
  'object-move': write('objects', (a, b) => a.features.moveObject({ objectId: id(b.id), objectType: Number(b.objectType), catalogIds: items(b.catalogIds).map(id) })),
  'object-share': write('objects', (a, b) => a.features.shareHandout({ resourceId: id(b.id), objectType: Number(b.objectType), teacherIds: items(b.teacherIds).map(id) })),
  'object-result-classes': read((a, b) => a.features.loadObjectResultClasses({ objectId: id(b.id), objectType: Number(b.objectType) })),
  'object-results': read(async (a, b) => {
    const objectType = Number(b.objectType);
    if (![1, 2].includes(objectType)) throw new ApiError('请选择作业或考试结果');
    const objectId = id(b.id), classId = id(b.classId);
    const details = await a.features.loadObjectResults({ objectId, objectType, classId });
    let questions;
    try { questions = await a.features.loadObjectQuestions({ objectId, objectType, classId }); }
    catch (error) {
      if (!b.allowQuestionsFailure) throw error;
      questions = null;
    }
    return { ...details, questions };
  }),
  'task-correction': read((a, b) => a.features.loadTaskCorrection({ taskId: id(b.id), receiveType: Number(b.receiveType) || 1, classId: Number(b.classId) || 0 })),
  'exam-correction-classes': read((a, b) => a.features.loadExamCorrectionClasses(id(b.id))),
  'exam-correction': read(async (a, b) => {
    const examId = id(b.id), classId = id(b.classId);
    const classes = await a.features.loadExamCorrectionClasses(examId);
    if (!classes.some(row => Number(row.id ?? row.class_id) === classId)) throw new ApiError('所选班级不在当前考试范围内');
    return a.features.loadExamCorrection({ examId, classId });
  }),
  'correction-question': read(async (a, b) => {
    const kind = b.kind === 'exam' ? 'exam' : b.kind === 'task' ? 'task' : '';
    if (!kind) throw new ApiError('未知批改对象类型');
    if (!b.question || typeof b.question !== 'object' || !b.ask || typeof b.ask !== 'object' || !id(b.classId)) throw new ApiError('批改作答查询缺少题目、小问或班级');
    return a.features.loadCorrectionQuestion({
      kind, taskId: kind === 'task' ? id(b.id) : 0, examId: kind === 'exam' ? id(b.id) : 0,
      question: b.question, ask: b.ask, classId: id(b.classId), receiveType: Number(b.receiveType) || 1, type: Number(b.answerType) || 0,
    });
  }),
  'correction-submit': write('correction', async (a, b) => {
    const kind = b.kind === 'exam' ? 'exam' : b.kind === 'task' ? 'task' : '';
    if (!kind) throw new ApiError('未知批改对象类型');
    const question = b.question, ask = b.ask, student = b.student;
    if (!question || !ask || !student || typeof question !== 'object' || typeof ask !== 'object' || typeof student !== 'object') throw new ApiError('批改对象缺少题目、小问或学生');
    if (!Number(student.task_detail_id)) throw new ApiError('学生作答缺少批改记录 ID');
    return a.features.submitCorrection({
      kind, taskId: kind === 'task' ? id(b.id) : 0, examId: kind === 'exam' ? id(b.id) : 0,
      question, ask, student, result: Number(b.result), score: Number(b.score), remark: word(b.remark, 500), imageUrl: '',
    });
  }),
  'catalog-books': read(a => a.features.loadBooks()),
  'catalog-chapters': read((a, b) => a.features.loadBookCatalog(id(b.bookId))),
  'current-exams': read(async (a, b) => { const result = await a.features.loadCurrentExamList({ page: page(b.page) }); a.examRows = result.rows; return result; }),
  'current-exam-subjects': read(async (a, b) => {
    const result = await a.features.loadCurrentExamList({ page: page(b.page) });
    const exam = items(result.rows).find(row => Number(row.id) === id(b.id));
    if (!exam) throw new ApiError('考试列表已变化，请重新查询');
    return a.features.loadCurrentExamSubjects(exam);
  }),
  'current-exam-papers': read((a, b) => a.features.loadCurrentExamMyPapers(page(b.page))),
  'current-exam-marking': read(a => a.features.loadCurrentExamMarkingTasks()),
  'current-exam-venues': read((a, b) => a.features.loadCurrentExamVenuePlans(page(b.page))),
  lessons: read(async (a, b) => {
    const teaId = Number(b.teacherId) || await a.features.loadTeacherId();
    const list = await a.features.loadLessonAnalyses({
      clsId: Number(b.classId) || 0,
      subjectId: Number(b.subjectId) || 0,
      teaId,
      startDate: word(b.startDate),
      endDate: word(b.endDate),
      curPage: page(b.page),
    });
    return rows(list, a.features.lessonAnalysisMeta);
  }),
  'lesson-detail': read((a, b) => a.features.loadLessonAnalysisDetail(id(b.id))),
  'lesson-tool-use': read((a, b) => a.features.loadLessonAnalysisToolUse(id(b.id))),
  'lesson-ranks': read((a, b) => a.features.loadLessonAnalysisRanks({
    classId: id(b.classId),
    subjectId: Number(b.subjectId) || 0,
    lessonId: id(b.lessonId),
    type: Number(b.type) === 2 ? 2 : 1,
  })),
  'lesson-score-detail': read((a, b) => a.features.loadLessonAnalysisScoreDetail({
    lessonId: id(b.lessonId),
    objectId: id(b.objectId),
    type: Number(b.type) === 2 ? 2 : 1,
  })),
  'study-options': read(a => a.features.loadStudyHistoryOptions()),
  'study-classes': read(a => a.features.loadStudyClasses()),
  'study-wrong': read((a, b) => a.features.loadLegacyStudyWrong({ subjectId: id(b.subjectId), classId: id(b.classId), beginDate: word(b.startDate), endDate: word(b.endDate), curPage: page(b.page) })),
  'push-history': read((a, b) => a.features.loadPushHistory({ beginTime: word(b.startDate), endTime: word(b.endDate), objectType: Number(b.type) || 0, curPage: page(b.page) })),
  'push-result': read((a, b) => a.features.loadPushRecordResults({ objectId: id(b.id), objectType: Number(b.type) || 6, classId: Number(b.classId) || 0 })),
  assistants: read(async a => (await a.features.loadAssistantGroups()).flatMap(group => group.assistant_list.map(item => ({ ...item, id: item.assistant_id, name: item.assistant_name, group: group.group_name, link: parseSafeExternalUrl(item.link)?.href || '' })))),
  'assistant-history': read(async (a, b) => {
    const rows = await a.features.loadAssistantHistory({ assistantId: id(b.id), cursor: Number(b.cursor) || 0, title: word(b.keyword) });
    return { rows, more: a.features.assistantHistoryHasMore };
  }),
  'assistant-messages': read((a, b) => a.features.loadAssistantHistoryMessages(id(b.id))),
  'assistant-rename': write('assistant', (a, b) => a.features.renameAssistantChat({ chatId: id(b.id), title: word(b.title) })),
  'assistant-delete': write('assistant', (a, b) => a.features.deleteAssistantChat(id(b.id))),
  'assistant-save': write('assistant', async (a, b) => {
    const draft = a.assistantDrafts?.get(String(b.draft));
    if (!draft || draft.expires < Date.now()) throw new ApiError('没有可保存的完整回复');
    try {
      const msgId = await a.features.saveAssistantCompletion(draft);
      a.assistantDrafts.delete(String(b.draft));
      return { msgId };
    } catch (error) {
      if (a.features.assistantCompletionSaveUncertain) throw new ApiError(error.message, error.code, true);
      throw error;
    }
  }),
  plans: read(a => a.features.loadTeachingPlanTemplates()),
  notices: read(async (a, b) => {
    await a.features.loadMsgUnread();
    return { rows: await a.features.loadMsgList({ msgType: b.type === 2 ? 2 : 1, curPage: page(b.page) }), meta: a.features.msgMeta, unread: a.features.msgUnreadTotal };
  }),
  'notice-read': write('notices', (a, b) => a.features.markMsgRead({ id: b.all ? 0 : id(b.id), isAll: b.all === true, msgType: b.type === 2 ? 2 : 1 })),
  recordings: read(async (a, b) => rows((await recordingRows(a, b)).map(r => ({ ...r, canDelete: b.scope === 'mine' && canDeleteRecording(r), video_url: Number(r.transcode_status) === 3 ? parseSafeExternalUrl(r.video_url)?.href || '' : '' })), a.features.recordedMeta)),
  'recording-view': read(async (a, b) => {
    const key = id(b.id);
    const row = (await recordingRows(a, b)).find(r => Number(r.id) === key);
    if (!row || Number(row.transcode_status) !== 3) throw new ApiError('该录播尚未可播放');
    const url = parseSafeExternalUrl(row.video_url)?.href;
    if (!url) throw new ApiError('录播播放地址不可用');
    const seen = a.viewedRecordings ||= new Set();
    if (!seen.has(key)) {
      seen.add(key);
      await a.features.countRecordedView(key);
    }
    return { url };
  }),
  'recording-delete': write('recordings', async (a, b) => {
    const row = (await recordingRows(a, { ...b, scope: 'mine' })).find(r => Number(r.id) === id(b.id));
    if (!row || !canDeleteRecording(row)) throw new ApiError('不能删除该录播');
    return a.features.deleteRecordedCourse(row.id);
  }),
  'recording-options': read(a => a.features.loadRecordedOptions()),
  'paper-tasks': read((a, b) => a.features.loadPaperTasks({ fileName: word(b.keyword), startDate: word(b.startDate), endDate: word(b.endDate), page: page(b.page) })),
  permissions: read(a => a.features.loadSchoolPermissions()),
  'profile-name': write('profile', async (a, b) => { a.store.user = await a.features.changeTeacherName(b.name); return { name: a.store.user }; }),
  'profile-password': write('profile', (a, b) => a.features.changeTeacherPassword(b.password)),
  'profile-avatar': { ...write('avatar', async (a, b) => {
    const ext = b.image.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'png' : 'jpg';
    if (ext === 'jpg' && !(b.image[0] === 255 && b.image[1] === 216)) throw new ApiError('请选择有效的 PNG 或 JPEG');
    let url;
    try { url = await tempFile('head.' + ext, async path => { await writeFile(path, b.image, { mode: 0o600 }); return a.features.uploadTeacherHead(path); }); }
    catch (e) { throw new ApiError(e.message, undefined, /未知/.test(e.message)); }
    return { head: await a.features.registerTeacherHead(url) };
  }), binary: true, limit: 1024 * 1024 },
  'profile-cancel': write('profile', async (a, b) => {
    if (b.phrase !== '注销账号') throw new ApiError('请输入“注销账号”再次确认');
    await a.features.cancelTeacherAccount(); a.client.expired = true; return { done: true };
  }),
  catalog: read(() => entries.map(e => ({ id: e.id, url: e.template, methods: e.methods, ...catalogTreatment(e) }))),
  'catalog-read': read((a, b) => {
    const entry = entries.find(e => e.id === b.id);
    if (!entry || !catalogTreatment(entry).executable) throw new ApiError('接口不在已核验的只读清单');
    return a.client.catalogRequest(entry, { params: b.id === 'GET_SYS_CODE' ? { key: 'AI_SET_QUESTION_YY_YD' } : {} });
  }),
};
module.exports = { modules };
