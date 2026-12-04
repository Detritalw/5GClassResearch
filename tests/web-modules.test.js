'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { modules } = require('../web/modules');

function fixture() {
  const calls = [];
  const features = {
    handoutResourceMeta: { count: 1, curPage: 1, numPages: 1 },
    resourceRows: [{ resource_id: 81, resource_type: 2, name: '资源样本', origin_file_url: 'https://file.example.invalid/a.pptx?signature=private#page=2', is_collection: 0, opt_type: 2 }],
    async loadHandoutResources(input) { calls.push(['resources', input]); return this.resourceRows; },
    async loadResourcePlazaDetail(row) { calls.push(['detail', row]); return [{ name: '资源样本' }]; },
    async loadResourceSource(id, type) { calls.push(['source', id, type]); return [{ type: 'school' }]; },
    async toggleResourceCollection(row) { calls.push(['collect', row]); return { ok: true }; },
    async removeResource(row) { calls.push(['remove', row]); return { ok: true }; },
    async shareHandout(input) { calls.push(['share', input]); return { ok: true }; },
    async loadShareTeachers() { return [{ id: 2, name: '高二', teachers: [{ id: 11, name: '张老师' }] }]; },
    async loadHandoutSendTargets() { return [{ id: 20, name: '一班', groups: [], students: [] }]; },
    async sendHandout(input) { calls.push(['send', input]); return { ok: true }; },
    async copyHandout(input) { calls.push(['copy', input]); return { ok: true }; },
    async loadBooks() { return [{ id: 3, name: '教材' }]; },
    async loadBookCatalog(bookId) { calls.push(['chapters', bookId]); return [{ id: 7, name: '第一章' }]; },
    async loadTasks() { return [{ id: 42, name: '作业' }]; },
    async loadExams() { return [{ id: 43, name: '考试' }]; },
    taskMeta: { numPages: 1 }, examMeta: { numPages: 1 },
    async loadTaskDetail(input) { calls.push(['task-detail', input]); return { id: 42 }; },
    async loadExamDetail(value) { calls.push(['exam-detail', value]); return { id: 43 }; },
    async loadExamPublishInfo(value) { calls.push(['exam-publish-info', value]); return { name: '考试' }; },
    async publishObject(input) { calls.push(['publish', input]); return { ok: true }; },
    async urgeTask(input) { calls.push(['urge', input]); return { ok: true }; },
    async deleteTask(input) { calls.push(['delete-task', input]); return { ok: true }; },
    async deleteExam(input) { calls.push(['delete-exam', input]); return { ok: true }; },
    async moveObject(input) { calls.push(['move', input]); return { ok: true }; },
    async loadObjectResultClasses(input) { calls.push(['result-classes', input]); return [{ id: 20 }]; },
    async loadPrintablePaper(paperId) { calls.push(['paper-preview', paperId]); return { paperId, name: '打印讲义', groups: [] }; },
    async createPrintablePaperPdf(input) { calls.push(['paper-create', input]); return 991; },
    async loadPrintablePaperPdfStatusByTask(taskId) { calls.push(['paper-status', taskId]); return { taskId, status: 1, downloadUrl: 'https://file.5gzhike.com/papers/991.pdf' }; },
    async loadPrintablePaperPdfStatus(taskId) { calls.push(['paper-status-raw', taskId]); return { taskId, status: 1, downloadUrl: 'https://file.5gzhike.com/papers/991.pdf' }; },
    async downloadTaskPaperPdf(url, filePath) { calls.push(['paper-download', url]); require('node:fs').writeFileSync(filePath, '%PDF-test'); return { filePath }; },
  };
  return { account: { features }, calls, features };
}

test('resource web workflows bind selected row to verified actions and strip signed download queries', async () => {
  const f = fixture();
  await modules['resource-plaza'].run(f.account, { type: 1, catalogId: 7, page: 1 });
  assert.equal(f.calls.find(c => c[0] === 'resources')[1].catalogId, 7);
  f.calls.length = 0;
  const list = await modules['resource-plaza'].run(f.account, { type: 2, page: 1 });
  assert.equal(list.rows[0].preview, 'https://file.example.invalid/a.pptx');
  const detail = await modules['resource-detail'].run(f.account, { id: 81, type: 2, startDate: '', endDate: '', keyword: '' });
  assert.deepEqual(detail.source, [{ type: 'school' }]);
  await modules['resource-collect'].run(f.account, { id: 81, type: 2, startDate: '', endDate: '', keyword: '' });
  await modules['resource-remove'].run(f.account, { id: 81, type: 2, startDate: '', endDate: '', keyword: '' });
  await modules['resource-share'].run(f.account, { id: 81, type: 2, teacherIds: [11], startDate: '', endDate: '', keyword: '' });
  assert.deepEqual(f.calls.filter(c => c[0] === 'share'), [['share', { resourceId: 81, objectType: 2, teacherIds: [11], allowResourceType: true }]]);
  assert.equal(f.calls.some(c => c[0] === 'collect'), true);
  assert.equal(f.calls.some(c => c[0] === 'remove'), true);
  await assert.rejects(modules['resource-detail'].run(f.account, { id: 999, type: 2 }), /列表已变化/);
  f.features.resourceRows = [];
  await assert.rejects(modules['resource-detail'].run(f.account, { id: 81, type: 2 }), /列表已变化/);
});

test('handout delivery, copy, sharing, and catalog workflows use id-only payloads', async () => {
  const f = fixture();
  assert.equal((await modules['share-teachers'].run(f.account, {})).length, 1);
  assert.equal((await modules['handout-send-targets'].run(f.account, {})).length, 1);
  await modules['handout-send'].run(f.account, { id: 55, sendType: 3, classList: [{ id: 20, stu_list: [{ id: 1 }] }] });
  await modules['handout-copy'].run(f.account, { id: 55, copyMode: 2, catalogId: 7 });
  await modules['handout-share'].run(f.account, { id: 55, teacherIds: [11] });
  assert.deepEqual(f.calls.find(c => c[0] === 'send')[1], { teaHandoutsId: 55, sendType: 3, classList: [{ id: 20, stu_list: [{ id: 1 }] }] });
  assert.deepEqual(f.calls.find(c => c[0] === 'copy')[1], { teaHandoutsId: 55, catalogId: 7, type: 2 });
  assert.deepEqual(f.calls.find(c => c[0] === 'share')[1], { resourceId: 55, objectType: 3, teacherIds: [11] });
  assert.deepEqual(await modules['catalog-books'].run(f.account, {}), [{ id: 3, name: '教材' }]);
  assert.deepEqual(await modules['catalog-chapters'].run(f.account, { bookId: 3 }), [{ id: 7, name: '第一章' }]);
});

test('task and exam detail and mutations use their separate object type mapping', async () => {
  const f = fixture();
  assert.deepEqual(await modules['task-detail'].run(f.account, { id: 42, classId: 20 }), { id: 42 });
  assert.deepEqual(await modules['exam-detail'].run(f.account, { id: 43 }), { id: 43 });
  assert.deepEqual(await modules['exam-publish-info'].run(f.account, { id: 43 }), { name: '考试' });
  await modules['object-publish'].run(f.account, { id: 42, objectType: 1, sendType: 2 });
  await modules['object-publish'].run(f.account, { id: 43, objectType: 2, sendType: 1 });
  await modules['task-urge'].run(f.account, { id: 42, classId: 20, name: '作业', taskType: 1 });
  await modules['object-delete'].run(f.account, { id: 42, objectType: 1, classId: 20, clsIds: [20] });
  await modules['object-delete'].run(f.account, { id: 43, objectType: 2, classId: 0 });
  await modules['object-move'].run(f.account, { id: 42, objectType: 2, catalogIds: [7] });
  await modules['object-share'].run(f.account, { id: 43, objectType: 5, teacherIds: [11] });
  await modules['object-result-classes'].run(f.account, { id: 42, objectType: 1 });
  assert.deepEqual(f.calls.filter(c => c[0] === 'publish').map(c => c[1]), [
    { objectId: 42, objectType: 1, sendType: 2 }, { objectId: 43, objectType: 2, sendType: 1 },
  ]);
  assert.deepEqual(f.calls.find(c => c[0] === 'delete-exam')[1], { examId: 43, classId: 0 });
  assert.deepEqual(f.calls.find(c => c[0] === 'share' && c[1].objectType === 5)[1], { resourceId: 43, objectType: 5, teacherIds: [11] });
});

test('printable paper PDF workflow exposes preview, confirmed create, status and download', async () => {
  const f = fixture();
  assert.deepEqual(await modules['paper-preview'].run(f.account, { paperId: 880 }), { paperId: 880, name: '打印讲义', groups: [] });
  assert.deepEqual(await modules['paper-pdf-create'].run(f.account, { paperId: 880, paperName: '打印讲义', answer: 1 }), { taskId: 991 });
  assert.deepEqual(await modules['paper-pdf-status'].run(f.account, { taskId: 991 }), { taskId: 991, status: 1, downloadUrl: 'https://file.5gzhike.com/papers/991.pdf' });
  const download = await modules['paper-pdf-download'].run(f.account, { taskId: 991 });
  assert.equal(download.name, 'paper.pdf');
  assert.equal(Buffer.from(download.bytes).toString(), '%PDF-test');
  assert.deepEqual(f.calls.find(c => c[0] === 'paper-create')[1], { paperId: 880, paperName: '打印讲义', answer: 1 });
});

test('roster lifecycle modules preserve confirmed write inputs and virtual class type gate', async () => {
  const calls = [];
  const features = {
    async addStudent(input) { calls.push(['add', input]); return { status: 1 }; },
    async addStudentsFromClass(input) { calls.push(['import', input]); return 'ok'; },
    async removeStudents(input) { calls.push(['remove', input]); return {}; },
    async resetStudentPassword(username) { calls.push(['reset', username]); return true; },
    async loadSchoolGrades() { calls.push(['grades']); return [{ id: 7, name: '七年级' }]; },
    async loadSchoolSubjects() { calls.push(['subjects']); return [{ id: 3, subject_name: '数学' }]; },
    async createVirtualClass(input) { calls.push(['create-virtual', input]); return { id: 88 }; },
    async deleteVirtualClass(classId) { calls.push(['delete-virtual', classId]); return {}; },
    async loadGroups(classId) { calls.push(['groups', classId]); return [{ id: 1, name: '第一组', stu_list: [{ id: 7, role: 2 }, { id: 8, role: 1 }] }]; },
    async saveGroup(input) { calls.push(['group-save', input]); return {}; },
    async deleteGroup(groupId) { calls.push(['group-delete', groupId]); return {}; },
    async loadClassLabels(classId, subjectId) { calls.push(['labels', classId, subjectId]); return [{ id: 9, name: '积极' }]; },
    async saveClassLabel(input) { calls.push(['label-save', input]); return {}; },
    async loadStudentLabels(classId, studentId) { calls.push(['student-labels', classId, studentId]); return [{ subject_name: '数学', label_list: [{ id: 9, name: '积极', status: 1 }] }]; },
    async saveStudentLabels(input) { calls.push(['student-label-save', input]); return {}; },
  };
  const account = { features };
  await modules['roster-add'].run(account, { classId: 20, name: '林同学', username: '13800000001', force: true });
  await modules['roster-import'].run(account, { classId: 20, studentIds: [7, 8] });
  await modules['roster-remove'].run(account, { classId: 20, studentIds: [8] });
  await modules['roster-reset-password'].run(account, { username: '13800000002' });
  assert.deepEqual(await modules['school-grades'].run(account, {}), [{ id: 7, name: '七年级' }]);
  assert.deepEqual(await modules['school-subjects'].run(account, {}), [{ id: 3, subject_name: '数学' }]);
  await modules['virtual-class-create'].run(account, { gradeId: 7, name: '实验班', subjectIds: [3] });
  await modules['virtual-class-delete'].run(account, { classId: 88, classType: 2 });
  assert.throws(() => modules['virtual-class-delete'].run(account, { classId: 20, classType: 1 }), /虚拟班级/);
  assert.deepEqual(await modules['roster-groups'].run(account, { classId: 20 }), [{ id: 1, name: '第一组', stu_list: [{ id: 7, role: 2 }, { id: 8, role: 1 }] }]);
  await modules['roster-group-save'].run(account, { classId: 20, groupId: 1, name: '第一组', students: [{ id: 7, role: 2 }, { id: 8, role: 1 }] });
  await modules['roster-group-delete'].run(account, { groupId: 1 });
  assert.deepEqual(await modules['roster-labels'].run(account, { classId: 20, subjectId: 3 }), [{ id: 9, name: '积极' }]);
  await modules['roster-label-save'].run(account, { classId: 20, subjectId: 3, labelId: 9, name: '积极', studentIds: [7] });
  await modules['roster-label-delete'].run(account, { classId: 20, subjectId: 3, labelId: 9 });
  assert.deepEqual(await modules['roster-student-labels'].run(account, { classId: 20, studentId: 7 }), [{ subject_name: '数学', label_list: [{ id: 9, name: '积极', status: 1 }] }]);
  await modules['roster-student-label-save'].run(account, { classId: 20, studentId: 7, labelIds: [9, 10] });
  assert.deepEqual(calls, [
    ['add', { classId: 20, name: '林同学', username: '13800000001', force: true }],
    ['import', { classId: 20, studentIds: [7, 8] }],
    ['remove', { classId: 20, studentIds: [8] }],
    ['reset', '13800000002'],
    ['grades'],
    ['subjects'],
    ['create-virtual', { gradeId: 7, name: '实验班', subjectIds: [3] }],
    ['delete-virtual', 88],
    ['groups', 20],
    ['group-save', { classId: 20, groupId: 1, name: '第一组', students: [{ id: 7, role: 2 }, { id: 8, role: 1 }] }],
    ['group-delete', 1],
    ['labels', 20, 3],
    ['label-save', { labelId: 9, name: '积极', classId: 20, subjectId: 3, studentIds: [7] }],
    ['label-save', { labelId: 9, classId: 20, subjectId: 3, remove: true }],
    ['student-labels', 20, 7],
    ['student-label-save', { classId: 20, studentId: 7, labelIds: [9, 10] }],
  ]);
});

test('moral modules use verified methods for evaluation, praise templates and school settings', async () => {
  const calls = [];
  const features = {
    async loadTeacherId() { calls.push(['teacher']); return 71; },
    async loadMoralEvaluations(input) { calls.push(['evaluations', input]); return [{ eid: 6 }]; },
    async loadMoralEvaluateEdit(id, date) { calls.push(['evaluate-edit', id, date]); return { eid: id, tmpStatus: 1 }; },
    async saveMoralEvaluate(input) { calls.push(['evaluate-save', input]); return {}; },
    async loadMoralEvaluateExport(id) { calls.push(['evaluate-export', id]); return { eid: id }; },
    async loadMoralEvaluateClassDetail(id, classId) { calls.push(['class-detail', id, classId]); return {}; },
    async loadMoralPraiseWarn(input) { calls.push(['praise-list', input]); return [{ pw_id: 3 }]; },
    async loadMoralPraiseWarnEdit(id, date) { calls.push(['praise-edit', id, date]); return { pwId: id }; },
    async saveMoralPraiseWarn(input) { calls.push(['praise-save', input]); return {}; },
    async deleteMoralPraiseWarn(id) { calls.push(['praise-delete', id]); return {}; },
    async loadMoralPraiseWarnClasses() { calls.push(['praise-classes']); return []; },
    async loadMoralPraiseWarnStudents(classId) { calls.push(['praise-students', classId]); return []; },
    async loadMoralTemplateDetail(id) { calls.push(['template-detail', id]); return { tmpId: id }; },
    async saveMoralTemplate(input) { calls.push(['template-save', input]); return {}; },
    async addMoralTemplateTarget(input) { calls.push(['target-add', input]); return { targetId: 9 }; },
    async deleteMoralTemplate(id) { calls.push(['template-delete', id]); return {}; },
    async loadMoralSettings() { calls.push(['settings']); return { set_info: {} }; },
    async loadMoralTeachers() { calls.push(['teachers']); return []; },
    async saveMoralSettings(input) { calls.push(['settings-save', input]); return {}; },
  };
  const account = { features };
  await modules.moral.run(account, { moralType: 2, startDate: '2026-11-01', endDate: '2026-11-30', page: 2 });
  await modules['moral-evaluate-edit'].run(account, { id: 6, date: '2026-11-28' });
  await modules['moral-evaluate-save'].run(account, { id: 6, name: '周考评', details: [{ cls_id: 20, target_id: 101, score: 0, desc: '已清空' }] });
  await modules['moral-evaluate-export'].run(account, { id: 6 });
  await modules['moral-evaluate-class-detail'].run(account, { id: 6, classId: 20 });
  await modules['moral-praise'].run(account, { moralType: 1, classId: 20, startDate: '2026-11-01', endDate: '2026-11-30', page: 3 });
  await modules['moral-praise-edit'].run(account, { id: 3, date: '2026-11-28' });
  await modules['moral-praise-save'].run(account, { id: 3, pwType: 2, classId: 20, studentId: 0, targetId: 101, date: '2026-11-28', desc: '课堂纪律' });
  await modules['moral-praise-delete'].run(account, { id: 3 });
  await modules['moral-praise-classes'].run(account, {});
  await modules['moral-praise-students'].run(account, { classId: 20 });
  await modules['moral-template-detail'].run(account, { id: 12 });
  const targets = [{ target_id: 101, children: [] }];
  await modules['moral-template-save'].run(account, { id: 12, currentId: 15, name: '纪律模板', desc: '日常', status: true, statusSwitch: true, isChange: 1, targets, delTargets: [102] });
  await modules['moral-target-add'].run(account, { id: 12, name: '纪律', desc: '', parentId: 100, score: 3, kind: 'leaf' });
  await modules['moral-template-delete'].run(account, { id: 12 });
  await modules['moral-settings'].run(account, {});
  await modules['moral-teachers'].run(account, {});
  await modules['moral-settings-save'].run(account, { daySet: '{date}', weekSet: '{week}', moonSet: '{month}', teaIds: [5, 6] });
  assert.deepEqual(calls.find(call => call[0] === 'evaluations')[1], { type: 2, teaId: 71, curPage: 2, beginTime: '2026-11-01', endTime: '2026-11-30' });
  assert.deepEqual(calls.find(call => call[0] === 'evaluate-save')[1], { eid: 6, name: '周考评', details: [{ cls_id: 20, target_id: 101, score: 0, desc: '已清空' }] });
  assert.deepEqual(calls.find(call => call[0] === 'praise-save')[1], { pwId: 3, pwType: 2, classId: 20, studentId: 0, targetId: 101, date: '2026-11-28', desc: '课堂纪律' });
  assert.deepEqual(calls.find(call => call[0] === 'template-save')[1], {
    tmpId: 12, curTmpId: 15, name: '纪律模板', desc: '日常', status: true, statusSwitch: true, isChange: 1, targets, delTargets: [102],
  });
  assert.deepEqual(calls.find(call => call[0] === 'target-add')[1], { tmpId: 12, name: '纪律', desc: '', parentId: 100, score: 3, type: 'leaf' });
  assert.deepEqual(calls.find(call => call[0] === 'settings-save')[1], { daySet: '{date}', weekSet: '{week}', moonSet: '{month}', teaIds: [5, 6] });
});
