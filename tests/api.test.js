'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient, RealStore } = require('../api');
const { App } = require('../tui');
const { textWidth } = require('../ui');
const { entries: apiEntries } = require('../api-catalog.json');

function fixture() {
  const requests = [];
  let score = 4, failWrite = false, failRank = false, expired = false;
  const client = new ApiClient({ uid: '71', sessionid: 'test-session', fetchImpl: async (url, options) => {
    requests.push({ url, options });
    if (expired) return { ok: true, json: async () => ({ response: 'fail', error: 9, message: '会话过期' }) };
    let data;
    switch (url.pathname) {
      case '/base/account/auth/': data = { uid: 71, sessionid: 'new-session' }; break;
      case '/tea/test/teaching/tea/info/': data = { id: 10, tea_name: '测试教师' }; break;
      case '/public/get_sys_code/': data = { result: [{ id: 1, name: '示例载体' }] }; break;
      case '/tea/test/common/class/list/': data = { class_list: [{ id: 20, grade_name: '七年级', name: '一班', subject_list: [{ id: 3, name: '数学' }, { id: 4, name: '语文' }] }] }; break;
      case '/tea/test/common/stu/list/': data = { stu_list: [{ stu_id: 100, stu_name: '测试学生', username: 'test' }] }; break;
      case '/tea/study/new/class/list/v2/': data = { class_list: [{ class_id: 20, class_name: '一班', grade_name: '七年级', stage_id: 2 }] }; break;
      case '/tea/test/common/score/summary/': data = { class_info: { id: 20, name: '一班', grade_name: '七年级' }, subject_id: 0, subject_name: '全部学科', start_date: '2026-11-01', end_date: '2026-11-27', sort: url.searchParams.get('sort'), student_list: [{ id: 100, name: '测试学生', total_score: 2 }], group_list: [{ id: 300, name: '一组', total_score: 7 }], student_summary: {}, group_summary: {} }; break;
      case '/tea/test/common/score/detail/': data = { summary: { total_score: 2 }, detail_list: Array.from({ length: 30 }, (_, index) => ({ id: index + 1, add_time: '2026-11-27', score: 2, content: index === 0 ? '表现良好' : `评价记录${index + 1}`, evidence: { source: '课堂', ordinal: index + 1 } })) }; break;
      case '/tea/test/common/rank/list/':
        if (failRank) throw new Error('offline');
        data = url.searchParams.get('rank_type') === '2'
          ? { rank_list: [{ id: 300, name: '一组', score: 7 }, { id: 301, name: '二组', score: 3 }] }
          : { rank_list: [{ id: 100, name: '测试学生', score }] }; break;
      case '/tea/test/common/rank/detail/': data = { '2026-11-27': [{ score_type: '课堂表现', score: 1 }] }; break;
      case '/tea/test/common/grade/submit/':
        if (failWrite) throw new Error('timeout');
        score += JSON.parse(options.body).score;
        data = {}; break;
      default: throw new Error('unknown request');
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  return { client, requests, store: new RealStore(client), failWrite: () => { failWrite = true; }, failRank: () => { failRank = true; }, expire: () => { expired = true; } };
}

async function setup() {
  const f = fixture();
  await f.store.initialize();
  f.app = new App(f.store);
  await f.app.refresh(true);
  return f;
}

test('expired session invokes persistence cleanup hook', async () => {
  let cleared = 0;
  const client = new ApiClient({ uid: '71', sessionid: 'old', sessionInvalidHandler: () => { cleared++; }, fetchImpl: async () => ({ ok: true, json: async () => ({ response: 'fail', error: 9, message: 'expired' }) }) });
  await assert.rejects(client.request('/tea/test/teaching/tea/info/'), /expired/);
  assert.equal(client.expired, true);
  assert.equal(cleared, 1);
});

test('paper API requests use the dedicated host, session header and resource query context', async () => {
  const calls = [];
  const client = new ApiClient({ uid: '71', sessionid: 'paper-session', uuid: 'uuid-1', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ response: 'ok', data: { items: [], page: 1, total_page: 1, total: 0, page_size: 10 } }) };
  } });
  const { FeatureStore } = require('../features');
  const features = new FeatureStore(client);
  features.teacherInfo = { tea_name: '教师甲' };
  features.currentCatalog = { subject_id: 3 };
  features.stageId = 2;
  await features.loadPaperTasks({ fileName: '试卷.pdf', status: 'pending_verify', startDate: '2026-11-01', endDate: '2026-11-29', page: 2, pageSize: 20 });
  const { url, options } = calls[0];
  assert.equal(url.origin, 'https://papercut.5gzhike.com');
  assert.equal(url.pathname, '/api/tasks');
  assert.deepEqual(Object.fromEntries(url.searchParams), { uid: '71', name: '教师甲', _from: '2', stage_id: '2', subject_id: '3', uuid: 'uuid-1', file_name: '试卷.pdf', status: 'pending_verify', start_date: '2026-11-01', end_date: '2026-11-29', page: '2', page_size: '20' });
  assert.equal(options.headers.sessionid, 'paper-session');
  assert.equal(options.method, 'GET');
});

test('material playback accepts the documented response fields without an undocumented id', async () => {
  const calls = [];
  const client = new ApiClient({ uid: '71', sessionid: 'test-session', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ response: 'ok', data: [{ file_type: 2, name: '视频', file_url: 'https://cdn.example.invalid/video.mp4' }] }) };
  } });
  const { FeatureStore } = require('../features');
  const features = new FeatureStore(client);
  const item = await features.loadMaterialPlaybackInfo(602);
  assert.equal(item.file_url, 'https://cdn.example.invalid/video.mp4');
  assert.deepEqual(JSON.parse(calls[0].options.body), { ids: [602] });
});

const examBusinessParams = url => Object.fromEntries([...url.searchParams].filter(([key]) => !['sessionid', 'u', 'device', 'login_client', 'school_id', 'from_xf', 'uuid'].includes(key)));

test('exam-domain read APIs use the default teacher routing and query authentication', async () => {
  const calls = [];
  const client = new ApiClient({ uid: '71', sessionid: 'exam-session', uuid: 'uuid-exam', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    const data = url.pathname === '/exam/common/info/'
      ? { grade_list: [{ id: 7, name: '七年级' }], subject_list: [{ id: 3, name: '数学' }] }
      : { cur_page: 2, per_page: 10, total_count: 1, total_page: 1, exam_list: [{ exam_id: 81, exam_name: '期中测验', grade_name: '七年级', subject_list: [{ exam_subject_id: 82, subject_id: 3, subject_name: '数学', venue_plan_id: 83 }] }] };
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  const features = new (require('../features').FeatureStore)(client);
  await features.loadExamScoreOptions(2);
  const rows = await features.loadExamScoreList({ stageId: 2, page: 2, perPage: 10, gradeId: 7, subjectId: 3, startDate: '2026-10-01', endDate: '2026-10-31' });
  assert.equal(rows[0].subject_list[0].venue_plan_id, 83);
  assert.equal(features.examScoreMeta.page, 2);
  assert.equal(calls.length, 2);
  for (const { url, options } of calls) {
    assert.equal(url.origin, 'https://teaapi.5gzhike.com');
    assert.deepEqual(Object.fromEntries(url.searchParams), { sessionid: 'exam-session', u: '71', device: '66666', login_client: '6', school_id: '0', from_xf: '0', uuid: 'uuid-exam', ...(url.pathname === '/exam/common/info/'
      ? { stage_id: '2' }
      : { stage_id: '2', page: '2', per_page: '10', grade_id: '7', subject_id: '3', start_date: '2026-10-01', end_date: '2026-10-31' }) });
    assert.equal(options.method, 'GET');
    assert.equal(options.headers.sessionid, undefined);
    assert.equal(options.body, undefined);
  }
  await assert.rejects(features.loadExamScoreList({ stageId: 0 }), /有效学段/);
  await assert.rejects(features.loadExamScoreList({ stageId: 2, page: 0 }), /分页参数/);
  await assert.rejects(features.loadExamScoreList({ stageId: 2, startDate: '2026-13-40' }), /日期范围/);
  await assert.rejects(features.loadExamScoreOptions(2.5), /有效学段/);
  assert.equal(calls.length, 2);
});

test('exam score class reports use only documented read endpoints and selected class IDs', async () => {
  const calls = [];
  const client = new ApiClient({ sessionid: 'exam-session', fetchImpl: async url => {
    calls.push(url);
    const data = url.pathname.endsWith('/venue_plan_cls/') ? { data: [{ class_id: 19, class_name: '一班' }] }
      : url.pathname.endsWith('/class_score/') ? { stu_num: 32, avg_score: 88, mid_score: 90, cls_list: [{ class_id: 19, class_name: '一班', score_list: [2, 4, 8] }] }
        : url.pathname.endsWith('/question_score_rate/') ? { avg_score: 86, low_score: 50, low_score_q_no: 4, q_list: [{ q_id: 101, q_no: 4, q_type_name: '选择题', score: 5, avg_score: 2.5, score_rate: 50 }] }
          : { cls_avg_score: 77, lt_70: 8, gt_85: 12, k_list: [{ k_id: 7, k_name: '一次函数', score_rate: 77 }] };
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  const features = new (require('../features').FeatureStore)(client);
  assert.deepEqual(await features.loadExamScoreClasses({ venuePlanId: 83 }), { admin: [{ id: 19, name: '一班' }], teaching: [{ id: 19, name: '一班' }] });
  const summary = await features.loadExamScoreReport({ examSubjectId: 82, venuePlanId: 83, classIds: [19, 20], tab: 'distribution' });
  const questions = await features.loadExamScoreReport({ examSubjectId: 82, venuePlanId: 83, classIds: [19], tab: 'questions' });
  const knowledge = await features.loadExamScoreReport({ examSubjectId: 82, venuePlanId: 83, classIds: [19], tab: 'knowledge' });
  assert.equal(summary.average, 88);
  assert.equal(questions.rows[0].rate, 50);
  assert.equal(knowledge.rows[0].name, '一次函数');
  assert.deepEqual(calls.map(url => url.pathname), [
    '/exam/score/venue_plan_cls/', '/exam/score/venue_plan_cls/', '/exam/score/class_score/',
    '/exam/score/question_score_rate/', '/exam/score/knowledge_score_rate/',
  ]);
  assert.deepEqual(examBusinessParams(calls[0]), { venue_plan_id: '83', class_type: '1' });
  assert.deepEqual(examBusinessParams(calls[1]), { venue_plan_id: '83', class_type: '3' });
  for (const url of calls.slice(2)) {
    assert.equal(url.searchParams.get('exam_subject_id'), '82');
    assert.equal(url.searchParams.get('venue_plan_id'), '83');
  }
  assert.equal(calls[2].searchParams.get('class_ids'), '19|20');
  assert.ok(calls.every(url => url.origin === 'https://teaapi.5gzhike.com'));
  await assert.rejects(features.loadExamScoreClasses({ venuePlanId: 0 }), /有效考场方案/);
  await assert.rejects(features.loadExamScoreReport({ examSubjectId: 82, venuePlanId: 83, classIds: [] }), /缺少有效/);
  await assert.rejects(features.loadExamScoreReport({ examSubjectId: 82, venuePlanId: 83, classIds: [19], tab: 'unknown' }), /未知考试统计类型/);
  assert.equal(calls.length, 5);
  const malformed = new (require('../features').FeatureStore)({ request: async () => ({ q_list: [{ q_id: 4 }, { q_id: 4 }] }) });
  await assert.rejects(malformed.loadExamScoreReport({ examSubjectId: 82, venuePlanId: 83, classIds: [19], tab: 'questions' }), /题目得分率行字段无效/);
});

test('full-subject exam export follows current exam scope and validates every returned class and score', async () => {
  const calls = [];
  const client = { request: async (path, options = {}) => {
    calls.push({ path, options });
    if (path === '/exam/score/make_admin_cls_list/') return { cls_list: [{ cls_id: 19, cls_name: '一班', stu_num: 32 }, { cls_id: 20, cls_name: '二班', stu_num: 30 }] };
    return [
      { cls_id: 19, stu_list: [{ stu_id: 100, stu_name: '甲同学', exam_no: '001', score: 170, subject_list: [{ subject_id: 3, subject_name: '语文', score: 88 }, { subject_id: 4, subject_name: '数学', score: 82 }] }] },
      { cls_id: 20, stu_list: [] },
    ];
  } };
  const features = new (require('../features').FeatureStore)(client);
  const source = await features.loadExamScoreAdminClassesForExport({ examId: 51, examSubjectId: 82, venuePlanId: 83 });
  const report = await features.loadExamScoreAllSubjects(source, [19, 20]);
  assert.deepEqual(calls, [
    { path: '/exam/score/make_admin_cls_list/', options: { params: { exam_id: 51 } } },
    { path: '/exam/score/stu_subject_score/', options: { params: { exam_subject_id: 82, venue_plan_id: 83, class_ids: '19|20' } } },
  ]);
  assert.deepEqual(report.subjects, [{ id: 3, name: '语文' }, { id: 4, name: '数学' }]);
  assert.deepEqual(report.classes[0].rows[0].scores, new Map([[3, 88], [4, 82]]));
  assert.equal(report.classes[0].rows[0].total, 170);
  assert.deepEqual(report.classes[1].rows, []);
  await assert.rejects(features.loadExamScoreAllSubjects({}, [19]), /当前考试成绩导出流程/);
  await assert.rejects(features.loadExamScoreAllSubjects(source, [99]), /行政班/);
  const malformed = new (require('../features').FeatureStore)({ request: async () => ({ cls_list: [{ cls_id: 19 }] }) });
  const malformedSource = await malformed.loadExamScoreAdminClassesForExport({ examId: 51, examSubjectId: 82, venuePlanId: 83 });
  malformed.client.request = async () => [{ cls_id: 99, stu_list: [] }];
  await assert.rejects(malformed.loadExamScoreAllSubjects(malformedSource, [19]), /范围外/);
});

test('exam score view opens the scoped all-subject export and renders class and result previews', async () => {
  const { FeatureStore } = require('../features');
  const client = { request: async (path) => path === '/exam/score/make_admin_cls_list/'
    ? { cls_list: [{ cls_id: 19, cls_name: '一班', stu_num: 1 }] }
    : [{ cls_id: 19, stu_list: [{ stu_id: 100, stu_name: '甲同学', exam_no: '001', score: 88, subject_list: [{ subject_id: 3, subject_name: '语文', score: 88 }] }] }] };
  const app = new App(new RealStore(new ApiClient({ sessionid: 'test', fetchImpl: async () => ({ ok: true, json: async () => ({ response: 'ok', data: {} }) }) })));
  app.live = true;
  app.page = 'browse';
  app.browsePage = 'exam-scores';
  app.features = new FeatureStore(client);
  app.features.examScores = [{ exam_id: 51, exam_name: '阶段考试', subject_list: [{ exam_subject_id: 82, venue_plan_id: 83, subject_name: '数学' }] }];
  app.examScoreReportView = { row: app.browseRows[0], stage: 'classes', classOptions: [{ id: 19 }], selectedClasses: [19], index: 0 };
  await app.handleBrowse('x');
  assert.equal(app.examScoreReportView.exportStage, 'classes', app.message);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assert.ok(app.render(width, height));
  await app.handleBrowse('', { name: 'enter' });
  assert.equal(app.examScoreReportView.exportStage, 'preview');
  assert.match(app.render(80, 24), /甲同学/);
  assert.match(app.render(64, 20), /语文/);
  await app.handleBrowse('x');
  assert.equal(app.examScoreReportView.exportStage, 'path');
  assert.match(app.render(80, 24), /保存路径/);
  await app.handleBrowse('', { name: 'escape' });
  assert.equal(app.examScoreReportView.exportStage, 'preview');
});

test('full-subject exam workbook writes literal score cells exclusively to a new file', async t => {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const { Workbook } = require('exceljs');
  const { saveExamAllSubjectsWorkbook } = require('../local-workbook');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'exam-all-subjects-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'scores.xlsx');
  const report = { subjects: [{ id: 3, name: '语文' }], classes: [{ class: { id: 19, name: '一班' }, rows: [{ name: '=危险公式', examNo: '001', scores: new Map([[3, 88]]), total: 88 }] }] };
  assert.ok(await saveExamAllSubjectsWorkbook(report, file) > 0);
  const workbook = new Workbook();
  await workbook.xlsx.readFile(file);
  assert.equal(workbook.worksheets[0].getCell('C2').value, '=危险公式');
  assert.equal(workbook.worksheets[0].getCell('C2').type, 3);
  assert.equal(workbook.worksheets[0].getCell('F2').value, 88);
  await assert.rejects(saveExamAllSubjectsWorkbook(report, file), /已存在/);
});

test('exam score browser is a standalone metadata-only GET workflow', async () => {
  const { App } = require('../tui');
  const calls = [];
  const client = new ApiClient({ uid: '71', sessionid: 'score-session', fetchImpl: async url => {
    calls.push(url);
    const data = url.pathname === '/tea/stage/' ? { stage_id: 2 }
      : url.pathname === '/exam/common/info/' ? { grade_list: [{ id: 7, name: '七年级' }], subject_list: [{ id: 3, name: '数学' }] }
        : { cur_page: Number(url.searchParams.get('page')), per_page: 10, total_count: 11, total_page: 2, exam_list: [{ exam_id: 81, exam_name: '阶段测验', grade_name: '七年级', exam_date: '2026-11-30', subject_list: [{ exam_subject_id: 82, subject_name: '数学', full_score: 120 }] }] };
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  const store = new RealStore(client);
  const app = new App(store);
  app.live = true;
  app.features = new (require('../features').FeatureStore)(client);
  app.page = 'browse';
  await app.handleBrowse('E');
  assert.equal(app.browsePage, 'exam-scores');
  app.render(100, 30);
  const tab = app.hits.find(hit => hit.action === 'browse-tab' && hit.data === 'exam-scores');
  assert.ok(tab);
  await app.mouse({ action: 'click', x: tab.x, y: tab.y });
  assert.equal(app.browsePage, 'exam-scores');
  assert.match(app.render(64, 20), /阶段测验/);
  assert.match(app.render(80, 24), /只读/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assert.doesNotThrow(() => app.render(width, height));
  app.features.examScores = [{ exam_id: 99, exam_name: '滚动测试', subject_list: Array.from({ length: 12 }, (_, index) => ({ exam_subject_id: index + 1, subject_name: `科目${index}` })) }];
  app.browseIndex = 7;
  const scrolledFrame = app.render(64, 20);
  assert.match(scrolledFrame, /科目7/);
  assert.doesNotMatch(scrolledFrame, /科目0/);
  app.features.examScores = [{ exam_id: 81, exam_name: '阶段测验', grade_name: '七年级', start_date: '2026-11-30', subject_list: [{ exam_subject_id: 82, subject_name: '数学', full_score: 120 }] }];
  app.browseIndex = 0;
  await app.handleBrowse('g');
  await app.handleBrowse('s');
  await app.handleBrowse('d');
  for (const key of '2026-11-01,2026-11-30') await app.handleBrowse(key);
  await app.handleBrowse('', { name: 'return' });
  const filtered = calls.at(-1);
  assert.deepEqual(examBusinessParams(filtered), { stage_id: '2', page: '1', per_page: '10', grade_id: '7', subject_id: '3', start_date: '2026-11-01', end_date: '2026-11-30' });
  await app.handleBrowse('d');
  for (const key of ',2026-11-30') await app.handleBrowse(key);
  await app.handleBrowse('', { name: 'return' });
  assert.equal(calls.at(-1).searchParams.get('start_date'), null);
  assert.equal(calls.at(-1).searchParams.get('end_date'), '2026-11-30');
  await app.handleBrowse('c');
  assert.deepEqual(examBusinessParams(calls.at(-1)), { stage_id: '2', page: '1', per_page: '10' });
  await app.handleBrowse('d');
  for (const key of '2026-02-30,2026-03-01') await app.handleBrowse(key);
  await app.handleBrowse('', { name: 'return' });
  assert.match(app.message, /日期无效/);
  await app.handleBrowse('', { name: 'escape' });
  await app.handleBrowse(']');
  assert.equal(app.examScorePage, 2);
  assert.deepEqual(calls.slice(0, 2).map(url => [url.pathname, url.searchParams.get('page')]), [['/tea/stage/', null], ['/exam/common/info/', null]]);
  assert.equal(calls.slice(2, -1).length, 7);
  assert.ok(calls.slice(2, -1).every(url => url.pathname === '/exam/score/list/' && url.searchParams.get('page') === '1'));
  assert.deepEqual([calls.at(-1).pathname, calls.at(-1).searchParams.get('page')], ['/exam/score/list/', '2']);
  assert.ok(calls.every(url => url.origin === 'https://teaapi.5gzhike.com'));
});

test('exam score report keeps class selection and loads student detail only from the active roster', async () => {
  const { App } = require('../tui');
  const urls = [], requests = [];
  let denyStudents = false, denyDetail = false;
  const client = new ApiClient({ sessionid: 'score-session', fetchImpl: async (url, options) => {
    urls.push(url);
    requests.push(options);
    let data;
    if (url.pathname === '/tea/stage/') data = { stage_id: 2 };
    else if (url.pathname === '/exam/common/info/') data = { grade_list: [], subject_list: [] };
    else if (url.pathname === '/exam/score/list/') data = { cur_page: 1, per_page: 10, total_count: 1, total_page: 1, exam_list: [{ exam_id: 81, exam_name: '阶段测验', subject_list: [{ exam_subject_id: 82, subject_name: '数学', venue_plan_id: 83, full_score: 120 }] }] };
    else if (url.pathname === '/exam/score/venue_plan_cls/') data = { data: [{ class_id: 19, class_name: '一班' }] };
    else if (url.pathname === '/exam/score/class_score/') data = { stu_num: 30, avg_score: 88, mid_score: 90, cls_list: [{ class_id: 19, class_name: '一班', score_list: [2, 8, 12] }] };
    else if (url.pathname === '/exam/score/question_score_rate/') data = { avg_score: 90, low_score: 70, low_score_q_no: 5, q_list: [{ q_id: 1, q_no: 5, q_type_name: '选择题', score: 10, avg_score: 7, score_rate: 70 }] };
    else if (url.pathname === '/exam/score/knowledge_score_rate/') data = { cls_avg_score: 80, lt_70: 4, gt_85: 12, k_list: [{ k_id: 6, k_name: '一次函数', score_rate: 80 }] };
    else if (url.pathname === '/exam/score/student_score/') {
      if (denyStudents) return { ok: true, json: async () => ({ response: 'fail', message: '无权查看学生成绩' }) };
      data = { data: { cls_avg_score: 0, high_score: 90, not_pass_num: 1, stu_list: [
        { stu_id: 21, class_id: 19, class_name: '一班', stu_name: '甲同学', exam_no: '003', stu_score: 0, cls_rank: 2, grade_rank: 5 },
        { stu_id: 22, class_id: 19, class_name: '一班', stu_name: '乙同学', is_absent: true, stu_score: 10 },
        { stu_id: 23, class_id: 19, class_name: '一班', stu_name: '丙同学', stu_score: '-' },
      ] } };
    } else if (url.pathname === '/exam/score/student_score_detail/') {
      if (denyDetail) return { ok: true, json: async () => ({ response: 'fail', message: '无权查看逐题成绩' }) };
      data = { q_list: [
        { q_id: 41, q_no: 2, q_type_name: '填空题', score: 8, stu_score: [0, 4.5], init_score: [0, 4], part_list: [{ score: 3 }, { full_score: 5 }], correct: { model: '人工', comment: '已复核' } },
        { q_id: 42, q_no: 3, score: 10, stu_score: [2, null], ask_list: [{ score: 5 }, { score: 5 }] },
      ] };
    }
    else throw new Error(url.pathname);
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  const app = new App(new RealStore(client));
  app.live = true;
  app.features = new (require('../features').FeatureStore)(client);
  app.page = 'browse';
  await app.handleBrowse('E');
  await app.handleBrowse('', { name: 'enter' });
  assert.ok(app.examScoreReportView);
  assert.equal(app.examScoreReportView.stage, 'classes');
  assert.equal(urls.filter(url => url.pathname === '/exam/score/class_score/').length, 0);
  await app.handleBrowse('A');
  await app.handleBrowse('', { name: 'enter' });
  assert.match(app.message, /至少选择一个班级/);
  assert.equal(urls.filter(url => url.pathname === '/exam/score/class_score/').length, 0);
  await app.handleBrowse('a');
  await app.handleBrowse(' ');
  await app.handleBrowse('t');
  assert.equal(app.examScoreReportView.classType, 'teaching');
  await app.handleBrowse(' ');
  await app.handleBrowse('', { name: 'enter' });
  assert.equal(app.examScoreReportView.stage, 'report');
  assert.match(app.render(64, 20), /一班/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assert.doesNotThrow(() => app.render(width, height));
  await app.handleBrowse('2');
  assert.match(app.render(80, 24), /第 5 题/);
  await app.handleBrowse('3');
  assert.match(app.render(120, 36), /一次函数/);
  await app.handle('4');
  const roster = app.examScoreReportView.report;
  assert.equal(roster.average, 0);
  assert.deepEqual(roster.rows.map(row => [row.total, row.absent]), [[0, false], [null, true], [null, false]]);
  assert.match(app.render(90, 22), /甲同学.*班\/年级排名 2\/5/);
  assert.match(app.render(90, 22), /乙同学.*缺考/);
  await assert.rejects(app.features.loadExamScoreStudentDetail(roster, { ...roster.rows[0] }), /当前考试成绩名单/);
  assert.equal(urls.filter(url => url.pathname.endsWith('/student_score_detail/')).length, 0);
  await app.handle('', { name: 'enter' });
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assert.match(app.render(width, height), /逐题成绩.*甲同学/);
  assert.match(app.render(100, 30), /第 2 题.*得分 4\.5 \/ 8.*初始 4/);
  assert.match(app.render(100, 30), /小题 1：0 \/ 3/);
  assert.match(app.render(100, 30), /第 3 题.*得分 — \/ 10/);
  assert.match(app.render(100, 30), /评语：已复核/);
  denyDetail = true;
  await app.handle('r');
  assert.match(app.message, /无权查看逐题成绩/);
  assert.deepEqual(app.examScoreReportView.studentDetail.questions, []);
  await app.handle('b');
  denyStudents = true;
  await app.handle('r');
  assert.match(app.message, /无权查看学生成绩/);
  assert.equal(app.examScoreReportView.report, null);
  await app.handle('', { name: 'enter' });
  await app.handle('b');
  assert.equal(app.examScoreReportView.stage, 'classes');
  await assert.rejects(app.features.loadExamScoreStudentDetail(roster, roster.rows[0]), /当前考试成绩名单/);
  await app.handle('', { name: 'escape' });
  assert.equal(app.examScoreReportView, null);
  assert.deepEqual(urls.filter(url => url.pathname.startsWith('/exam/score/')).map(url => url.pathname), [
    '/exam/score/list/', '/exam/score/venue_plan_cls/', '/exam/score/venue_plan_cls/', '/exam/score/venue_plan_cls/', '/exam/score/venue_plan_cls/', '/exam/score/class_score/',
    '/exam/score/question_score_rate/', '/exam/score/knowledge_score_rate/', '/exam/score/student_score/', '/exam/score/student_score_detail/',
    '/exam/score/student_score_detail/', '/exam/score/student_score/',
  ]);
  assert.equal(urls.filter(url => url.pathname === '/exam/score/class_score/')[0].searchParams.get('class_ids'), '19');
  assert.ok(urls.every(url => url.origin === 'https://teaapi.5gzhike.com'));
  const rosterIndex = urls.findIndex(url => url.pathname.endsWith('/student_score/'));
  const detailIndex = urls.findIndex(url => url.pathname.endsWith('/student_score_detail/'));
  assert.deepEqual(examBusinessParams(urls[rosterIndex]), { exam_subject_id: '82', venue_plan_id: '83', class_ids: '19' });
  assert.deepEqual(examBusinessParams(urls[detailIndex]), { exam_subject_id: '82', venue_plan_id: '83', stu_id: '21' });
  assert.equal(urls[detailIndex].searchParams.get('sessionid'), 'score-session');
  assert.equal(requests[detailIndex].headers.sessionid, undefined);
  assert.ok(requests.every(request => request.method === 'GET' && request.body === undefined));
});

test('exam score rows without a venue plan never request class analysis', async () => {
  const { App } = require('../tui');
  const requested = [];
  const app = new App(new RealStore({ request: async path => {
    requested.push(path);
    if (path === '/tea/stage/') return { stage_id: 2 };
    throw new Error(`unexpected ${path}`);
  } }));
  app.live = true;
  app.features = { examScores: [{ exam_name: '未排考场', subject_list: [{ exam_subject_id: 4, subject_name: '语文' }] }], loadExamScoreClasses: async () => { throw new Error('must not request'); } };
  app.browsePage = 'exam-scores';
  app.browseIndex = 0;
  await app.openExamScoreReport();
  assert.match(app.message, /尚未分配考场方案/);
  assert.deepEqual(requested, []);
});

test('paper task detail requires a task id and validates the documented status response', async () => {
  const calls = [];
  const client = { uid: '71', uuid: 'uuid-1', request: async (path, options) => {
    calls.push({ path, options });
    return { status: 'pending_verify', structure_result: { questions: [], files: [], pages: [] } };
  } };
  const { FeatureStore } = require('../features');
  const features = new FeatureStore(client);
  features.teacherInfo = { tea_name: '教师甲' };
  features.currentCatalog = { subject_id: 3 };
  features.stageId = 2;
  await assert.rejects(features.loadPaperTaskDetail(0), /有效 task_id/);
  const detail = await features.loadPaperTaskDetail(15);
  assert.equal(detail.status, 'pending_verify');
  assert.equal(calls[0].path, '/api/extract/detail');
  assert.deepEqual(calls[0].options.params, { task_id: 15 });
  assert.equal(calls[0].options.apiHost, 'paper');
  client.request = async () => ({ unexpected: true });
  await assert.rejects(features.loadPaperTaskDetail(16), /缺少 status/);
});

test('paper parse task creation sends the six web textbook fields and exact file URL fields once', async () => {
  const calls = [];
  const client = { uid: '71', uuid: 'uuid-1', request: async (path, options) => { calls.push({ path, options }); return { task_id: 901 }; } };
  const { FeatureStore } = require('../features');
  const features = new FeatureStore(client);
  features.teacherInfo = { tea_name: '教师甲' };
  features.currentCatalog = { subject_id: 3 };
  features.stageId = 2;
  const book = { stage_id: 2, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6, book_id: 45 };
  const pdfUrl = 'https://gxketang.oss-cn-beijing.aliyuncs.com/paper_cutting/2026/2/2/1_paper.pdf';
  assert.equal(await features.createPaperParseTask({ mode: 'pdf', urls: [pdfUrl], book }), 901);
  assert.equal(calls[0].path, '/api/extract');
  assert.deepEqual(calls[0].options.body, { ...book, pdf_url: pdfUrl });
  await assert.rejects(features.createPaperParseTask({ mode: 'pdf', urls: [pdfUrl], book }), /已提交创建请求/);
  const images = Array.from({ length: 2 }, (_, index) => `https://gxketang.oss-cn-beijing.aliyuncs.com/paper_cutting/2026/2/2/${index}_paper.png`);
  const second = new FeatureStore({ ...client, request: async (path, options) => { calls.push({ path, options }); return { task_id: 902 }; } });
  second.teacherInfo = features.teacherInfo; second.currentCatalog = features.currentCatalog; second.stageId = features.stageId;
  await second.createPaperParseTask({ mode: 'image', urls: images, book });
  assert.deepEqual(calls[1].options.body, { ...book, image_url: images });
  await assert.rejects(second.createPaperParseTask({ mode: 'image', urls: ['https://evil.example/paper.png'], book }), /OSS 上传规则/);
  const uncertain = new FeatureStore({ ...client, request: async () => { const error = new Error('network'); error.uncertain = true; throw error; } });
  uncertain.teacherInfo = features.teacherInfo; uncertain.currentCatalog = features.currentCatalog; uncertain.stageId = features.stageId;
  await assert.rejects(uncertain.createPaperParseTask({ mode: 'pdf', urls: [pdfUrl], book }), /network/);
  await assert.rejects(uncertain.createPaperParseTask({ mode: 'pdf', urls: [pdfUrl], book }), /结果未知/);
});

test('printable paper preview, generation and manual status use captured fields and lock duplicate tasks', async () => {
  const calls = [];
  const responses = [
    { top: { title: '头部' }, name: '单元测试卷', group: [{ ques_list: [{ id: 7 }] }] },
    { task_id: 991 },
    { status: 0 },
    { status: 1, download_url: 'https://file.5gzhike.com/paper/991.pdf' },
    { status: 2 },
  ];
  const client = new ApiClient({ uid: '71', sessionid: 's', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ response: 'ok', data: responses.shift() }) };
  } });
  const { FeatureStore } = require('../features');
  const features = new FeatureStore(client);
  const preview = await features.loadPrintablePaper(880);
  assert.equal(preview.name, '单元测试卷');
  assert.deepEqual(calls[0].url.searchParams.get('paper_id'), '880');
  assert.deepEqual(calls[0].url.searchParams.get('is_top'), '1');
  assert.equal(calls[0].options.method, 'GET');
  const taskId = await features.createPrintablePaperPdf({ paperId: 880, paperName: preview.name, answer: 0 });
  assert.equal(taskId, 991);
  assert.deepEqual(JSON.parse(calls[1].options.body), { paper_id: 880, paper_name: '单元测试卷', answer: 0 });
  assert.equal(calls[1].url.pathname, '/tea/serve/make/pdf/');
  assert.equal((await features.loadPrintablePaperPdfStatusByTask(taskId)).label, '生成中');
  const done = await features.loadPrintablePaperPdfStatusByTask(taskId);
  assert.equal(done.label, '已完成');
  assert.equal(done.downloadUrl, 'https://file.5gzhike.com/paper/991.pdf');
  assert.equal((await features.loadPrintablePaperPdfStatusByTask(taskId)).label, '生成失败');
  await assert.rejects(features.createPrintablePaperPdf({ paperId: 880, paperName: preview.name, answer: 0 }), /已请求生成/);
  assert.equal(calls.filter(call => call.url.pathname === '/tea/serve/make/pdf/').length, 1);
});

test('printable paper PDF status rejects untrusted URLs and unknown generation locks retries', async () => {
  const { FeatureStore } = require('../features');
  const features = new FeatureStore({ request: async path => {
    if (path.endsWith('/check/pdf/status/')) return { status: 1, download_url: 'http://evil.invalid/file.pdf' };
    const error = new Error('uncertain'); error.uncertain = true; throw error;
  } });
  await assert.rejects(features.loadPrintablePaperPdfStatus(2), /不受信任/);
  const params = { paperId: 3, paperName: '卷子', answer: 1 };
  await assert.rejects(features.createPrintablePaperPdf(params), /uncertain/);
  await assert.rejects(features.createPrintablePaperPdf({ ...params, paperId: 4 }), /结果未知/);
});

test('paper parse results are queried manually with the web parameters and remain read-only', async () => {
  const calls = [];
  const client = { uid: '71', uuid: 'uuid-1', sessionid: 'session', request: async (path, options) => {
    calls.push({ path, options });
    return { status: 'pending_upload', task_id: 15, parse_result: [{ id: 1, text: '题目' }] };
  } };
  const { FeatureStore } = require('../features');
  const features = new FeatureStore(client);
  features.teacherInfo = { tea_name: '教师甲' };
  features.currentCatalog = { subject_id: 3 };
  features.stageId = 2;
  await assert.rejects(features.loadPaperTaskParse({ taskId: 0 }), /有效 task_id/);
  await assert.rejects(features.loadPaperTaskParse({ taskId: 15, questionIndex: 'x' }), /数字索引/);
  const result = await features.loadPaperTaskParse({ taskId: 15, questionIndex: 2 });
  assert.equal(result.status, 'pending_upload');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/extract/parse');
  assert.deepEqual(calls[0].options.params, { task_id: 15, question_indexs: '2' });
  assert.equal(calls[0].options.apiHost, 'paper');
  assert.equal(calls[0].options.body, undefined);
  await features.loadPaperTaskParse({ taskId: 15, questionIndex: '1,2' });
  assert.equal(calls[1].options.params.question_indexs, '1,2');
});

test('paper parsed question save projects the exact web fields and locks uncertain outcomes', async () => {
  const calls = [];
  const client = new ApiClient({ uid: '71', uuid: 'uuid-1', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (options.body && JSON.parse(options.body).question_index === 4 && calls.filter(call => call.options.body).length === 2) throw new Error('network');
    return { ok: true, json: async () => ({ response: 'ok', data: {} }) };
  } });
  client.schoolId = 10;
  const { FeatureStore } = require('../features');
  const features = new FeatureStore(client);
  features.teacherInfo = { tea_name: '教师甲' };
  features.currentCatalog = { subject_id: 3 };
  features.stageId = 2;
  const question = { id: 3, category: 2, degree: 1, q_type_id: 9, q_type_name: '选择题', ability_id_list: [1], ability_list: [{ ability_id: 1 }], qk_list: [{ k_id: 2 }], ask_list: [], content: '题干', c_id: 7, ui_state: 'ignored' };
  await features.savePaperParsedQuestion({ taskId: 15, question });
  assert.equal(calls[0].url.pathname, '/api/extract/parse-result');
  assert.equal(calls[0].url.origin, 'https://papercut.5gzhike.com');
  assert.deepEqual(JSON.parse(calls[0].options.body), { task_id: 15, question_index: 3, question: {
    category: 2, degree: 1, q_type_id: 9, q_type_name: '选择题', ability_id_list: [1], ability_list: [{ ability_id: 1 }], qk_list: [{ k_id: 2 }], ask_list: [], content: '题干', c_id: 7,
  } });
  await assert.rejects(features.savePaperParsedQuestion({ taskId: 15, question }), /已响应/);
  await assert.rejects(features.savePaperParsedQuestion({ taskId: 15, question: { id: 5, content: '缺字段' } }), /缺少网页保存所需字段/);
  const uncertainQuestion = { ...question, id: 4 };
  await assert.rejects(features.savePaperParsedQuestion({ taskId: 15, question: uncertainQuestion }), /结果未知/);
  await assert.rejects(features.savePaperParsedQuestion({ taskId: 15, question: { ...question, id: 6 } }), /结果未知/);
  assert.equal(calls.filter(call => call.options.body).length, 2);
});

test('single paper question reparse uses captured payload and locks unknown or duplicate writes', async () => {
  const calls = [];
  const client = { uid: '71', uuid: 'uuid-1', sessionid: 'session', request: async (path, options) => {
    calls.push({ path, options });
    return { accepted: true };
  } };
  const { FeatureStore } = require('../features');
  const features = new FeatureStore(client);
  features.loadPaperContext = async () => ({ uid: 71, name: '教师甲', stage_id: 2, subject_id: 3 });
  await assert.rejects(features.reparsePaperTaskQuestion({ taskId: 15, questionIndex: -1 }), /有效任务或题目索引/);
  await features.reparsePaperTaskQuestion({ taskId: 15, questionIndex: 2 });
  assert.equal(calls[0].path, '/api/question-parse');
  assert.equal(calls[0].options.apiHost, 'paper');
  assert.deepEqual(calls[0].options.body, { task_id: 15, questions: [{ question_index: 2 }] });
  await assert.rejects(features.reparsePaperTaskQuestion({ taskId: 15, questionIndex: 2 }), /已请求重新解析/);

  const uncertain = new FeatureStore({ ...client, request: async () => { const error = new Error('unknown'); error.uncertain = true; throw error; } });
  uncertain.loadPaperContext = features.loadPaperContext;
  await assert.rejects(uncertain.reparsePaperTaskQuestion({ taskId: 16, questionIndex: 1 }), /unknown/);
  await assert.rejects(uncertain.reparsePaperTaskQuestion({ taskId: 16, questionIndex: 2 }), /结果未知/);
});

test('single paper question verification requires exact web fields and locks uncertain writes', async () => {
  const calls = [];
  const { FeatureStore } = require('../features');
  const features = new FeatureStore({ request: async (path, options) => { calls.push({ path, options }); return { status: 'verified' }; } });
  features.loadPaperContext = async () => ({ uid: 71, name: '教师甲', stage_id: 2, subject_id: 3 });
  await assert.rejects(features.verifyPaperTaskQuestion({ taskId: 15, question: { id: 1, content: '题干' } }), /未提供网页校验所需/);
  assert.equal(calls.length, 0);
  await features.verifyPaperTaskQuestion({ taskId: 15, question: { id: 1, text: '题干', question_mode: 2 } });
  assert.equal(calls[0].path, '/api/extract/questions');
  assert.deepEqual(calls[0].options.body, { task_id: 15, question_index: 1, text: '题干', question_mode: 2 });
  await assert.rejects(features.verifyPaperTaskQuestion({ taskId: 15, question: { id: 1, text: '题干', question_mode: 2 } }), /已请求校验/);

  const uncertain = new FeatureStore({ request: async () => { const error = new Error('timeout'); error.uncertain = true; throw error; } });
  uncertain.loadPaperContext = features.loadPaperContext;
  const question = { id: 2, text: '题干', question_mode: 1 };
  await assert.rejects(uncertain.verifyPaperTaskQuestion({ taskId: 15, question }), /timeout/);
  await assert.rejects(uncertain.verifyPaperTaskQuestion({ taskId: 15, question: { ...question, id: 3 } }), /结果未知/);
});

test('whole-paper verification posts only task id and locks duplicate or uncertain requests', async () => {
  const calls = [];
  const { FeatureStore } = require('../features');
  const features = new FeatureStore({ request: async (path, options) => { calls.push({ path, options }); return {}; } });
  features.loadPaperContext = async () => ({ uid: 71, name: '教师甲', stage_id: 2, subject_id: 3 });
  await assert.rejects(features.verifyAllPaperTaskQuestions(0), /有效任务 ID/);
  await features.verifyAllPaperTaskQuestions(15);
  assert.equal(calls[0].path, '/api/extract/questions');
  assert.deepEqual(calls[0].options.body, { task_id: 15 });
  await assert.rejects(features.verifyAllPaperTaskQuestions(15), /已请求全题校验/);

  const uncertain = new FeatureStore({ request: async () => { const error = new Error('network timeout'); error.uncertain = true; throw error; } });
  uncertain.loadPaperContext = features.loadPaperContext;
  await assert.rejects(uncertain.verifyAllPaperTaskQuestions(16), /network timeout/);
  await assert.rejects(uncertain.verifyAllPaperTaskQuestions(17), /结果未知/);
});

test('paper parse verification, bulk registration and completion enforce wizard order', async () => {
  const calls = [];
  const { FeatureStore } = require('../features');
  const features = new FeatureStore({ request: async (path, options = {}) => {
    calls.push({ path, options });
    if (path === '/api/question-parse') return { accepted: true };
    if (path === '/question/bulk_add/') return { q_list: options.body.q_list.map((item, index) => ({ ...item, q_id: 900 + index })) };
    if (path === '/api/extract/upload-complete') return { task_id: 15 };
    throw new Error(path);
  } });
  features.loadPaperContext = async () => ({ uid: 71, name: '教师甲', stage_id: 2, subject_id: 3 });
  const base = { id: 1, status: '待校验', ai_status: 'saved', category: 2, degree: 1, q_type_id: 4, q_type_name: '单选题', ability_id_list: [], ability_list: [], qk_list: [{ k_id: 2 }], ask_list: [], content: '题干', c_id: 7 };
  const parse = { status: 'pending_upload', parse_result: [base, { ...base, id: 2, content: '第二题' }] };
  await assert.rejects(features.submitPaperParseVerification(15, parse), /未校验/);
  assert.equal(calls.length, 0);
  parse.parse_result.forEach(question => { question.status = 'verified'; });
  await features.submitPaperParseVerification(15, parse);
  assert.equal(calls[0].path, '/api/question-parse');
  assert.equal(calls[0].options.apiHost, 'paper');
  assert.deepEqual(calls[0].options.body, { task_id: 15, questions: [{ question_index: 1 }, { question_index: 2 }] });
  await assert.rejects(features.submitPaperParseVerification(15, parse), /已提交/);
  parse.parse_result[1].ai_status = '';
  await assert.rejects(features.uploadPaperParsedQuestions(15, parse, { stageId: 2, subjectId: 3 }), /未保存/);
  assert.equal(calls.filter(call => call.path === '/question/bulk_add/').length, 0);
  parse.parse_result[1].ai_status = 'saved';
  await assert.rejects(features.completePaperParseUpload(15), /尚未完成题库入库/);
  const result = await features.uploadPaperParsedQuestions(15, parse, { stageId: 2, subjectId: 3 });
  assert.equal(result.length, 2);
  const bulk = calls.find(call => call.path === '/question/bulk_add/');
  assert.equal(bulk.options.apiHost, 'material');
  assert.deepEqual(bulk.options.context, { stage_id: 2, subject_id: 3 });
  assert.deepEqual(bulk.options.body.q_list.map(question => question.content), ['题干', '第二题']);
  await features.completePaperParseUpload(15);
  const complete = calls.find(call => call.path === '/api/extract/upload-complete');
  assert.equal(complete.options.apiHost, 'paper');
  assert.deepEqual(complete.options.body, { task_id: 15 });
  await assert.rejects(features.completePaperParseUpload(15), /已完成/);
});

test('paper task page supports listing, search, details, return and bounded rendering', async () => {
  const { FeatureStore } = require('../features');
  const { App } = require('../tui');
  const calls = [];
  const client = {
    uid: '71', uuid: 'uuid-1', sessionid: 'session', schoolId: 12,
    request: async (path, options = {}) => {
      calls.push({ path, options });
      if (path === '/tea/test/teaching/tea/info/') return { tea_name: '教师甲' };
      if (path === '/tea/stage/') return { stage_id: 2 };
      if (path === '/tea/test/teaching/user/current/catalog/') return { subject_id: 3 };
      if (path === '/tea/test/teaching/user/current/catalog/') return { subject_id: 3 };
      if (path === '/api/tasks') return { page: Number(options.params.page), total_page: 1, total: 1, page_size: 10, items: [{ task_id: 15, file_name: '期中试卷.pdf', status: 'pending_verify' }] };
      if (path === '/api/extract/detail') return { task_id: 15, file_name: '期中试卷.pdf', status: 'pending_verify', structure_result: {
        questions: Array.from({ length: 14 }, (_, index) => ({ id: index + 1, q_type_name: '单选题', content: `<p>题目${index + 1}&nbsp;文本</p>` })),
        files: [{ file_name: '答题卡.pdf', file_url: 'https://scan.example.invalid/card.pdf?signature=private&expires=123', access_token: 'private-token' }],
        pages: [{ page_no: 1, image_url: 'https://scan.example.invalid/page-1.jpg' }],
      } };
      if (path === '/api/extract/parse') return { status: 'pending_upload', task_id: 15, parse_result: [{ id: 1, text: '题目结果' }, { id: 2, category: 1, degree: 2, q_type_id: 3, q_type_name: '选择题', ability_id_list: [], ability_list: [], qk_list: [], ask_list: [], content: '解析题干', c_id: 7 }] };
      if (path === '/api/extract/parse-result') return {};
      if (path === '/api/extract/question/delete') return {};
      if (path === '/api/question-parse') return { accepted: true };
      if (path === '/api/extract/questions') return { status: 'verified' };
      if (path === '/api/extract/upload-complete') return {};
      throw new Error(`unexpected request ${path}`);
    },
  };
  const store = { client, classes: new Map(), metadata: new Map(), records: [], subjects: [], loaded: true };
  const app = new App(store);
  app.live = true;
  app.features = new FeatureStore(client);
  app.page = 'browse';
  app.browsePage = 'paper-tasks';
  await app.loadBrowsePage();
  assert.match(app.render(64, 20), /期中试卷/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assert.doesNotThrow(() => app.render(width, height));
  await app.handleBrowse('d');
  for (const key of '2026-02-30,2026-03-01') await app.handleBrowse(key);
  await app.handleBrowse('', { name: 'return' });
  assert.match(app.message, /日期无效/);
  assert.equal(calls.filter(call => call.path === '/api/tasks').length, 1);
  await app.handleBrowse('', { name: 'escape' });
  await app.handleBrowse('d');
  for (const key of '2026-02-01,2026-02-28') await app.handleBrowse(key);
  await app.handleBrowse('', { name: 'return' });
  const filteredRequest = calls.filter(call => call.path === '/api/tasks').at(-1);
  assert.equal(filteredRequest.options.params.start_date, '2026-02-01');
  assert.equal(filteredRequest.options.params.end_date, '2026-02-28');
  await app.handleBrowse('', { name: 'return' });
  assert.match(app.render(64, 22), /题目：14 项/);
  const detailShortcuts = app.render(120, 36);
  assert.match(detailShortcuts, /V单题校验/);
  assert.match(detailShortcuts, /A全题校验/);
  assert.match(detailShortcuts, /R重解析/);
  await app.handleBrowse('A');
  assert.match(app.message, /丢弃未单独校验的修改/);
  assert.equal(app.confirmAction.type, 'paper-verify-all');
  await app.handle('n');
  assert.equal(calls.filter(call => call.path === '/api/extract/questions').length, 0);
  await app.handleBrowse('A');
  await app.handle('y');
  const verifyAll = calls.find(call => call.path === '/api/extract/questions');
  assert.deepEqual(verifyAll.options.body, { task_id: 15 });
  assert.match(app.message, /手动刷新/);
  await app.handleBrowse('A');
  assert.match(app.message, /已请求全题校验/);
  assert.match(app.render(64, 22), /结构结果：已提供/);
  assert.match(app.render(64, 22), /题目 1 · 单选题 · 题目1 文本/);
  assert.doesNotMatch(app.render(64, 22), /<p>|&nbsp;/);
  await app.handleBrowse('', { name: 'down' });
  await app.handleBrowse('', { name: 'down' });
  let scrolled = app.render(64, 22).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(scrolled, /题目 4 · 单选题/);
  for (let index = 0; index < 20; index++) await app.handleBrowse('j');
  scrolled = app.render(64, 22).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(scrolled, /附件 1 · 答题卡\.pdf · scan\.example\.invalid/);
  assert.match(scrolled, /页面 1 · scan\.example\.invalid/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    const lines = frame.split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  await app.handleBrowse('', { name: 'up' });
  await app.handleBrowse('v');
  assert.match(app.paperTaskDetail.structure_result.questions[0].content, /题目1&nbsp;文本/);
  assert.match(app.render(80, 30), /\"questions\"/);
  app.paperTaskDetailScroll = 100;
  const rawFrame = app.render(100, 30);
  assert.match(rawFrame, /已隐藏/);
  assert.match(rawFrame, /card\.pdf/);
  assert.doesNotMatch(rawFrame, /private-token|signature=private|expires=123/);
  await app.handleBrowse('v');
  assert.match(app.render(64, 22), /题目：14 项/);
  await app.handleBrowse('q');
  assert.match(app.message, /解析结果已手动读取/);
  assert.equal(app.paperTaskParseResult.parse_result.length, 2);
  assert.equal(app.paperTaskParseResult.parse_result[0].text, '题目结果');
  assert.equal(calls.filter(call => call.path === '/api/extract/parse').length, 1);
  await app.handleBrowse('i');
  await app.handleBrowse('j');
  await app.handleBrowse('', { name: 'return' });
  assert.match(app.message, /题目 2 解析结果已手动读取/);
  assert.equal(calls.filter(call => call.path === '/api/extract/parse').length, 2);
  assert.equal(calls.filter(call => call.path === '/api/extract/parse').at(-1).options.params.question_indexs, '2');
  await app.handleBrowse('S');
  assert.match(app.message, /选择保存解析结构/);
  await app.handleBrowse('', { name: 'down' });
  await app.handleBrowse('', { name: 'return' });
  assert.equal(app.confirmAction.type, 'paper-parse-question-save');
  await app.handle('n');
  assert.equal(calls.filter(call => call.path === '/api/extract/parse-result').length, 0);
  await app.handleBrowse('S');
  await app.handleBrowse('', { name: 'down' });
  await app.handleBrowse('', { name: 'return' });
  await app.handle('y');
  const parseSave = calls.find(call => call.path === '/api/extract/parse-result');
  assert.deepEqual(parseSave.options.body, {
    task_id: 15, question_index: 2,
    question: { category: 1, degree: 2, q_type_id: 3, q_type_name: '选择题', ability_id_list: [], ability_list: [], qk_list: [], ask_list: [], content: '解析题干', c_id: 7 },
  });
  app.paperTaskDetail.status = 'completed';
  app.paperQuestionPicker = null;
  app.message = '';
  await app.handleBrowse('R');
  assert.match(app.message, /仅待校验/);
  app.paperTaskDetail.status = 'pending_verify';
  await app.handleBrowse('R');
  await app.handleBrowse('', { name: 'down' });
  await app.handleBrowse('', { name: 'return' });
  assert.equal(app.confirmAction.type, 'paper-question-reparse');
  assert.match(app.message, /将覆盖当前解析数据/);
  await app.handle('n');
  assert.equal(calls.filter(call => call.path === '/api/question-parse').length, 0);
  await app.handleBrowse('R');
  await app.handleBrowse('', { name: 'down' });
  await app.handleBrowse('', { name: 'return' });
  await app.handle('y');
  const reparse = calls.find(call => call.path === '/api/question-parse');
  assert.deepEqual(reparse.options.body, { task_id: 15, questions: [{ question_index: 2 }] });
  assert.match(app.message, /手动刷新/);
  await assert.rejects(app.features.reparsePaperTaskQuestion({ taskId: 15, questionIndex: 2 }), /已请求重新解析/);
  await app.handleBrowse('V');
  assert.match(app.render(120, 30), /选择单题校验/);
  await app.handleBrowse('', { name: 'return' });
  assert.match(app.message, /原始 id\/text\/question_mode/);
  assert.equal(calls.filter(call => call.path === '/api/extract/questions').length, 1);
  app.paperTaskDetail.structure_result.questions[0] = { id: 1, text: '原始网页题干', question_mode: 2, content: 'display text' };
  await app.handleBrowse('V');
  await app.handleBrowse('', { name: 'return' });
  assert.equal(app.confirmAction.type, 'paper-question-verify');
  assert.match(app.message, /原始 text\/question_mode/);
  await app.handle('n');
  assert.equal(calls.filter(call => call.path === '/api/extract/questions').length, 1);
  await app.handleBrowse('V');
  await app.handleBrowse('', { name: 'return' });
  await app.handle('y');
  const verify = calls.filter(call => call.path === '/api/extract/questions').at(-1);
  assert.deepEqual(verify.options.body, { task_id: 15, question_index: 1, text: '原始网页题干', question_mode: 2 });
  assert.match(app.message, /手动刷新/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  for (const [width, height] of [[64, 22], [80, 24], [100, 30], [120, 36]]) assert.doesNotThrow(() => app.render(width, height));
  await app.handleBrowse('x');
  assert.match(app.render(64, 20), /选择待删除切题/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => textWidth(line) <= width - 1));
  }
  await app.handleBrowse('', { name: 'down' });
  await app.handleBrowse('', { name: 'return' });
  assert.equal(app.confirmAction.type, 'paper-question-delete');
  assert.match(app.render(64, 20), /确认删除题目索引 2/);
  assert.equal(calls.filter(call => call.path === '/api/extract/question/delete').length, 0);
  await app.handleBrowse('n');
  await app.handleBrowse('x');
  await app.handleBrowse('', { name: 'return' });
  await app.handle('y');
  const deletion = calls.find(call => call.path === '/api/extract/question/delete');
  assert.deepEqual(deletion.options.body, { task_id: 15, question_index: 1 });
  assert.equal(calls.filter(call => call.path === '/api/extract/detail').length, 2);
  await app.handleBrowse('b');
  assert.equal(app.paperTaskDetail, null);
  await app.handleBrowse('/');
  await app.handleBrowse('测');
  await app.handleBrowse('', { name: 'escape' });
  assert.equal(calls.filter(call => call.path === '/api/tasks').length, 2);
});

test('paper切题删除 validates identifiers, preserves the last question, and locks uncertain writes', async () => {
  const { FeatureStore } = require('../features');
  const { ApiError } = require('../api');
  let calls = 0;
  const features = new FeatureStore({ request: async (path, options) => {
    calls++;
    assert.equal(path, '/api/extract/question/delete');
    assert.deepEqual(options.body, { task_id: 4, question_index: 2 });
    const error = new ApiError('timeout'); error.uncertain = true; throw error;
  }, uid: 71, sessionid: 's' });
  features.loadPaperContext = async () => ({ uid: 71, name: '教师', stage_id: 2, subject_id: 3 });
  await assert.rejects(features.deletePaperTaskQuestion({ taskId: 4, questionIndex: 2, questionCount: 1 }), /最后一道题/);
  await assert.rejects(features.deletePaperTaskQuestion({ taskId: 4, questionIndex: 2, questionCount: 2 }), /timeout/);
  await assert.rejects(features.deletePaperTaskQuestion({ taskId: 4, questionIndex: 3, questionCount: 2 }), /结果未知/);
  assert.equal(calls, 1);
});

test('paper切题删除 keeps confirmed success when the follow-up detail refresh fails', async () => {
  const { FeatureStore } = require('../features');
  const f = fixture();
  let detailCalls = 0;
  const originalRequest = f.client.request.bind(f.client);
  f.client.request = async (path, options) => {
    if (path === '/api/extract/detail' && ++detailCalls > 1) throw new Error('refresh failed');
    return originalRequest(path, options);
  };
  const app = new App(f.store);
  app.live = true;
  app.features = new FeatureStore(f.client);
  app.page = 'browse'; app.browsePage = 'paper-tasks';
  app.paperTaskDetail = { task_id: 15, structure_result: { questions: Array.from({ length: 14 }, (_, index) => ({ id: index + 1 })) } };
  await app.handleBrowse('x');
  await app.handleBrowse('', { name: 'return' });
  app.features.loadPaperContext = async () => ({ uid: 71, name: '教师', stage_id: 2, subject_id: 3 });
  const loadDetail = app.features.loadPaperTaskDetail.bind(app.features);
  let refreshCalls = 0;
  app.features.loadPaperTaskDetail = async taskId => {
    if (++refreshCalls > 0) throw new Error('refresh failed');
    return loadDetail(taskId);
  };
  app.features.deletePaperTaskQuestion = async params => {
    app.features.paperDeletedQuestions.add(`${params.taskId}:${params.questionIndex}`);
  };
  await app.handle('y');
  assert.match(app.message, /删除请求已响应，但详情刷新失败/);
  assert.equal(app.features.paperDeletedQuestions.has('15:1'), true);
});

test('paper task manual single-question parse selects an existing question ID', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true;
  app.features = new (require('../features').FeatureStore)(f.client);
  app.page = 'browse'; app.browsePage = 'paper-tasks';
  app.paperTaskDetail = { task_id: 22, structure_result: { questions: [{ id: 9, text: 'Q9' }, { id: 14, text: 'Q14' }] } };
  let requestedIndex = null;
  app.features.loadPaperTaskParse = async ({ taskId, questionIndex }) => { requestedIndex = `${taskId}:${questionIndex}`; return { status: 'ok', parse_result: [] }; };
  await app.handleBrowse('i');
  await app.handleBrowse('j');
  await app.handleBrowse('', { name: 'return' });
  assert.equal(requestedIndex, '22:14');
  assert.match(app.message, /只读/);
});

test('paper task single-question parse refuses to invent an index for an unidentified question', async () => {
  const f = fixture();
  const app = new App(f.store);
  app.live = true;
  app.features = new (require('../features').FeatureStore)(f.client);
  app.page = 'browse'; app.browsePage = 'paper-tasks';
  app.paperTaskDetail = { task_id: 23, structure_result: { questions: [{ text: 'missing id' }] } };
  let requested = false;
  app.features.loadPaperTaskParse = async () => { requested = true; };
  await app.handleBrowse('i');
  await app.handleBrowse('', { name: 'return' });
  assert.equal(requested, false);
  assert.match(app.message, /缺少网页解析查询 ID/);
});

test('catalog runner allows only confirmed safe GET endpoints', async () => {
  const f = fixture();
  const entry = { id: 'GET_TEA_INFO', origin: 'teacher', methods: ['GET'], risk: 'read', template: '/tea/test/teaching/tea/info/' };
  const data = await f.client.catalogRequest(entry);
  assert.equal(data.tea_name, '测试教师');
  assert.equal(f.requests[0].options.method, 'GET');
  await assert.rejects(f.client.catalogRequest({ ...entry, methods: ['POST'] }), /仅支持方法明确的 GET/);
  await assert.rejects(f.client.catalogRequest({ ...entry, risk: 'write' }), /允许清单/);
  await assert.rejects(f.client.catalogRequest({ ...entry, id: 'UNREVIEWED' }), /允许清单/);
  await assert.rejects(f.client.catalogRequest({ ...entry, origin: 'ai' }), /特殊域名/);
  await assert.rejects(f.client.catalogRequest({ ...entry, template: '/path/{id}/' }), /需要业务参数/);
});

test('catalog system dictionary only allows the statically verified read key', async () => {
  const f = fixture();
  const entry = apiEntries.find(item => item.id === 'GET_SYS_CODE');
  assert.ok(require('../api').CATALOG_READ_ALLOWLIST.has('GET_SYS_CODE'));
  await assert.rejects(f.client.catalogRequest(entry), /key 不在已核对/);
  await assert.rejects(f.client.catalogRequest(entry, { params: { key: 'UNKNOWN', other: 'ignored' } }), /key 不在已核对/);
  const data = await f.client.catalogRequest(entry, { params: { key: 'AI_SET_QUESTION_YY_YD', other: 'ignored' } });
  assert.deepEqual(data, { result: [{ id: 1, name: '示例载体' }] });
  assert.equal(f.requests.length, 1);
  assert.match(f.requests[0].url.href, /\/public\/get_sys_code\/\?.*key=AI_SET_QUESTION_YY_YD/);
  assert.equal(f.requests[0].options.method, 'GET');
});

test('MAKE_TOOL coverage is backed by the dedicated AI teaching tool workflow', () => {
  const coverage = require('../api-coverage-overrides.json').MAKE_TOOL;
  assert.equal(coverage.status, 'implemented');
  assert.match(coverage.reason, /仅开放助手 45\/46\/47.*写入前确认.*返回 html 按网页 iframe/);
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'features.js'), 'utf8');
  assert.match(source, /generateTeachingTool\(/);
});

test('catalog risks keep verified read-only POST and progress GET semantics', () => {
  const byId = new Map(apiEntries.map(entry => [entry.id, entry]));
  assert.deepEqual(byId.get('CORRECTION_AI_Q_LIST').methods, ['POST']);
  assert.equal(byId.get('CORRECTION_AI_Q_LIST').risk, 'read');
  assert.equal(byId.get('SCAN_CODE_CHECK').risk, 'read');
  assert.equal(byId.get('CANCELLATION').risk, 'write');
  assert.deepEqual(byId.get('RS_GET_MATERIAL').methods, ['POST']);
  assert.equal(byId.get('RS_GET_MATERIAL').risk, 'read');
  assert.deepEqual(byId.get('GET_BOOK_TREE').methods, ['POST']);
  assert.equal(byId.get('GET_BOOK_TREE').risk, 'read');
  assert.deepEqual(byId.get('BOOK_GRAPH').methods, ['POST']);
  assert.equal(byId.get('BOOK_GRAPH').risk, 'read');
  assert.deepEqual(byId.get('QUESTION_COPY_PREF').methods, ['GET']);
  assert.equal(byId.get('QUESTION_COPY_PREF').risk, 'read');
  assert.deepEqual(byId.get('QUESTION_COPY_OUT').methods, ['POST']);
  assert.equal(byId.get('QUESTION_COPY_OUT').risk, 'write');
  assert.equal(require('../api-coverage-overrides.json').GET_BOOK_TREE.status, 'implemented');
  assert.match(require('../api-coverage-overrides.json').GET_BOOK_TREE.reason, /book_tree.*value=subject_id.*prefix\.slice\(0,2\)/s);
  assert.equal(require('../api-coverage-overrides.json').STUDY_STU.status, 'implemented');
  assert.match(require('../api-coverage-overrides.json').STUDY_STU.reason, /旧版学生趋势独立视图.*format=day/);
  assert.equal(require('../api-coverage-overrides.json').STUDY_GROUP.status, 'implemented');
  assert.equal(require('../api-coverage-overrides.json').STUDY_CLASS_GROUP_LABEL.status, 'implemented');
  assert.equal(require('../api-coverage-overrides.json').STUDY_KNOWLEDGE_GRAPH.status, 'implemented');
  assert.match(require('../api-coverage-overrides.json').STUDY_KNOWLEDGE_GRAPH.reason, /旧版学情知识图谱独立视图.*tree_list/);
  assert.equal(require('../api-coverage-overrides.json').STUDY_KNOWLEDGE_LIST.status, 'implemented');
  assert.match(require('../api-coverage-overrides.json').STUDY_KNOWLEDGE_LIST.reason, /旧版学情知识点独立表格.*score_list/);
  assert.equal(require('../api-coverage-overrides.json').STUDY_SCORE_LIST.status, 'implemented');
  assert.match(require('../api-coverage-overrides.json').STUDY_SCORE_LIST.reason, /旧版学情班级成绩矩阵.*subject_ids/);
  assert.equal(require('../api-coverage-overrides.json').STUDY_SCORE_SUBJECT.status, 'implemented');
  assert.equal(require('../api-coverage-overrides.json').STUDY_SCORE_STU.status, 'implemented');
  assert.equal(require('../api-coverage-overrides.json').STUDY_SCORE_STU_DETAIL.status, 'implemented');
  assert.equal(require('../api-coverage-overrides.json').STUDY_SCORE_SUBJECT_DETAIL.status, 'implemented');
  for (const id of ['STUDY_KNOWLEDGE_GRAPH', 'STUDY_KNOWLEDGE_LIST', 'STUDY_KNOWLEDGE_DETAIL', 'STUDY_SCORE_LIST', 'STUDY_SCORE_SUBJECT', 'STUDY_SCORE_SUBJECT_DETAIL', 'STUDY_SCORE_STU', 'STUDY_SCORE_STU_DETAIL', 'STUDY_WORK', 'STUDY_WORK_DETAIL']) {
    assert.deepEqual(byId.get(id).methods, ['POST'], `${id} static method`);
    assert.equal(byId.get(id).risk, 'read', `${id} query risk`);
    if (!['STUDY_KNOWLEDGE_GRAPH', 'STUDY_KNOWLEDGE_LIST', 'STUDY_KNOWLEDGE_DETAIL', 'STUDY_SCORE_LIST', 'STUDY_SCORE_SUBJECT', 'STUDY_SCORE_SUBJECT_DETAIL', 'STUDY_SCORE_STU', 'STUDY_SCORE_STU_DETAIL', 'STUDY_WORK', 'STUDY_WORK_DETAIL'].includes(id)) assert.equal(require('../api-coverage-overrides.json')[id].status, 'blocked', `${id} UI coverage remains blocked`);
  }
  assert.equal(byId.get('STUDY_FOLLOW_SET').risk, 'write');
  assert.equal(byId.get('STUDY_FOLLOW_SET').coverage.status, 'implemented');
  for (const id of ['REFRESH_CORRECT_RESULT', 'REFRESH_PARSE_RESULT']) {
    assert.deepEqual(byId.get(id).methods, ['GET']);
    assert.equal(byId.get(id).risk, 'read');
  }
  const overrides = require('../api-risk-overrides.json');
  for (const [id, override] of Object.entries(overrides)) {
    assert.ok(byId.has(id), `${id} exists in the catalog`);
    assert.match(override.reason, /.+/);
    assert.ok(['read', 'write'].includes(override.risk));
  }
});

test('catalog preserves verified read-only list and detail GET semantics', () => {
  const byId = new Map(apiEntries.map(entry => [entry.id, entry]));
  const riskOverrides = require('../api-risk-overrides.json');
  for (const id of [
    'TEA_GRADE_LIST',
    'TEACHING_GET_TASK_INFO_LIST',
    'COMMON_RANK_LIST',
    'LESSON_ANALYSIS_RANK_DETAIL',
    'PARSE_TASKS',
  ]) {
    assert.deepEqual(byId.get(id).methods, ['GET'], `${id} static method`);
    assert.equal(byId.get(id).risk, 'read', `${id} catalog risk`);
    assert.equal(riskOverrides[id].risk, 'read', `${id} risk override`);
    assert.match(riskOverrides[id].reason, /.+/, `${id} risk reason`);
  }
  assert.equal(byId.get('QUESTION_COPY_OUT').risk, 'write');
  assert.equal(byId.get('CLEAN_OSS_CDN_CACHE').risk, 'write');
});

test('evaluation API catalog preserves static methods for summary detail and XLSX export', () => {
  const byId = new Map(apiEntries.map(entry => [entry.id, entry]));
  for (const id of ['COMMON_SCORE_SUMMARY', 'COMMON_SCORE_DETAIL']) {
    assert.deepEqual(byId.get(id).methods, ['GET']);
    assert.equal(byId.get(id).risk, 'read');
    assert.ok(byId.get(id).calls.some(call => call.method === 'get' && call.file === 'chunk-1a8efb54.54f3d5f2.js'));
  }
  assert.deepEqual(byId.get('COMMON_SCORE_EXPORT').methods, ['GET']);
  assert.equal(byId.get('COMMON_SCORE_EXPORT').risk, 'read');
  assert.ok(byId.get('COMMON_SCORE_EXPORT').calls.some(call => call.method === 'getFile' && call.file === 'chunk-1a8efb54.54f3d5f2.js'));
});

test('catalog records recorded video GET and keeps assistant SSE routes outside generic execution', () => {
  const byId = new Map(apiEntries.map(entry => [entry.id, entry]));
  const videoList = byId.get('RECORDED_COURSE_VIDEO_LIST');
  assert.deepEqual(videoList.methods, ['GET']);
  assert.ok(videoList.calls.some(call => call.method === 'get' && call.file === 'chunk-c96a5a4c.9bae3320.js'));
  for (const id of ['GET_COMPLETION_V2_OPENAI', 'GET_COMPLETION_V3']) {
    const entry = byId.get(id);
    assert.equal(entry.transport, 'SSE');
    assert.equal(entry.methods.length, 0);
    assert.ok(entry.calls.some(call => call.method === 'stream'));
  }
});

test('catalog covers QR login through the complete poll flow and grading submit follows current public payload evidence', () => {
  const coverage = require('../api-coverage-overrides.json');
  assert.equal(coverage.AUTH_SCAN_CODE.status, 'covered');
  assert.match(coverage.AUTH_SCAN_CODE.reason, /本地生成.*SCAN_CODE_CHECK.*替代项不请求旧路径/);
  assert.equal(coverage.SCAN_CODE_CHECK.status, 'implemented');
  assert.match(coverage.SCAN_CODE_CHECK.reason, /32 位.*追加 2.*每 2 秒 GET.*175 秒过期/);
  for (const id of ['TEACHING_CORRECTION_SUBMIT', 'TEACHING_PUSH_CORRECT_SUBMIT']) {
    assert.equal(coverage[id].status, 'implemented');
    assert.match(coverage[id].reason, /chunk-189e92df\.68413741\.js.*明确构造.*body/);
    assert.match(coverage[id].reason, /无 HAR 在线写入验收/);
  }
});

test('catalog blocks chat send until its message payload and recipient workflow are known', () => {
  const coverage = require('../api-coverage-overrides.json');
  assert.equal(coverage.COMMUNICATE_SEND_MSG.status, 'blocked');
  assert.match(coverage.COMMUNICATE_SEND_MSG.reason, /消息对象字段来源|会话\/收件人流程/);
});

test('catalog documents the MQTT and CDN cache calls in their full parent workflows', () => {
  const coverage = require('../api-coverage-overrides.json');
  assert.equal(coverage.PUBLIC_GET_MQTT_TOKEN.status, 'blocked');
  assert.match(coverage.PUBLIC_GET_MQTT_TOKEN.reason, /HAR H1\/H2\/H3 已实测 GET HTTP 200.*KT_TEST\/<user_id>.*QoS 0.*无帧数据/s);
  assert.equal(coverage.CLEAN_OSS_CDN_CACHE.status, 'blocked');
  assert.match(coverage.CLEAN_OSS_CDN_CACHE.reason, /jssdk\.save\(\).*ok\/nochange.*\{file_path\}.*可信文件路径/);
});

test('catalog maps the complete question editor and parse wizard endpoints', () => {
  const coverage = require('../api-coverage-overrides.json');
  assert.equal(coverage.BOOK_GRAPH.status, 'implemented', 'AI assistant has a distinct read-only textbook graph browser');
  for (const id of ['KNOWLEDGE_DJG_INDEX', 'QUESTION_EDIT', 'QUESTION_K_CHECK', 'QUESTION_BULK_ADD']) {
    assert.equal(coverage[id].status, 'implemented', `${id} is implemented by the complete question editor`);
  }
  assert.match(coverage.QUESTION_EDIT.reason, /逐字段|完整题目编辑器/);
  assert.match(coverage.QUESTION_K_CHECK.reason, /保存前/);
  assert.match(coverage.QUESTION_BULK_ADD.reason, /saved|逐题保存/);
});

test('catalog distinguishes local XLSX and graph coverage from unimplemented endpoints', () => {
  const coverage = require('../api-coverage-overrides.json');
  assert.equal(coverage.STUDY_HISTORY_EXPORT.status, 'covered');
  assert.match(coverage.STUDY_HISTORY_EXPORT.reason, /学生总览、学习目标与知识图谱本地 XLSX 导出.*不请求独立旧常量路由/);
  assert.equal(coverage.STUDY_HISTORY_KNOWLEDGE.status, 'covered');
  assert.match(coverage.STUDY_HISTORY_KNOWLEDGE.reason, /graph_type=knowledge/);
  const fs = require('node:fs');
  const taskList = fs.readFileSync(require('node:path').join(__dirname, '..', 'docs', '剩余功能任务清单.md'), 'utf8');
  assert.match(taskList, /`STUDY_HISTORY_KNOWLEDGE` \| 已由 `\/tea\/study\/history\/graph\/` 的 `graph_type=knowledge` 覆盖/);
  assert.equal(coverage.RECOGNIZE_IMG.status, 'blocked');
  assert.match(coverage.RECOGNIZE_IMG.reason, /没有证据证明.*已实现的教师端功能/);
  assert.equal(coverage.PLAN_CREATE.status, 'covered');
  assert.match(coverage.PLAN_CREATE.reason, /模板.*SSE.*确认保存.*不调用旧独立创建路由/);
});

test('catalog records sanitized HAR response evidence for unread notice categories', () => {
  const coverage = require('../api-coverage-overrides.json').MSG_UNREAD;
  assert.equal(coverage.status, 'implemented');
  assert.match(coverage.reason, /H2 HAR 返回 unread\[\].*id\/title\/children.*Content-Type 为 text\/html.*可解析 JSON/s);
});

test('catalog marks legacy selectors covered only by implemented replacement flows', () => {
  const coverage = require('../api-coverage-overrides.json');
  const replacements = new Map([
    ['COMMON_BOOK', /teaching\/book_all/],
    ['TEA_STU_LIST', /common\/stu\/list.*class_id/],
    ['TEACHING_MAKE_TASK_INFO', /TEACHING_CREATE_UPDATE_TASK_INFO|create\/update\/task\/info/],
    ['TEACHING_MAKE_EXAM_INFO', /TEACHING_CREATE_UPDATE_EXAM_INFO|create\/update\/exam\/info/],
    ['STUDY_CLASS_GROUP', /STUDY_CLASS_GROUP_LABEL|group_label/],
    ['GET_HANDOUT_LIST', /TEACHING_GET_HANOUTS_INFO_LIST.*COMMON_GET_HANOUTS_INFO/],
    ['GRADE_LIST', /EXAM_COMMON_INFO.*COMMON_SCHOOL_GRADE.*grade_list/],
    ['GRADE_LIST_V2', /STUDY_CLASS_LIST_V2.*grade_id.*grade_name/],
    ['RS_GET_KNOWLEDGE', /BOOK_GRAPH.*KNOWLEDGE_DJG_INDEX.*QUESTION_K_CHECK/],
    ['MATERIAL_PREVIEW', /MATERIAL_DETAIL.*subsets.*MATERIAL_DOWNLOAD/],
    ['RS_GET_QERROR_MSG', /RS_GET_ERR_INFO.*QUESTION_PREVIEW/],
    ['RS_SUBMIT_QERROR_MSG', /RS_SUBMIT_QUES_ERROR.*question_id,error_type,content/],
    ['PUBLIC_SEND_SMS', /GET_CHECK_CODE|get_check_code/],
    ['VERIFICATION_CODE', /GET_CHECK_CODE.*ACCOUT_CHECK.*RESET_PSW.*ACCOUNT_REGISTER_NEW/],
    ['PLAN_CREATE', /assistant_id.*res_list.*SSE.*确认保存/],
    ['AUTH_SCAN_CODE', /本地生成.*SCAN_CODE_CHECK/],
  ]);
  for (const [id, replacement] of replacements) {
    assert.equal(coverage[id].status, 'covered', `${id} has a concrete replacement`);
    assert.match(coverage[id].reason, replacement, `${id} names its replacement`);
  }
});

test('catalog marks account registration implemented only with the complete registration workflow', () => {
  const coverage = require('../api-coverage-overrides.json');
  assert.equal(coverage.ACCOUNT_REGISTER_NEW.status, 'implemented');
  assert.match(coverage.ACCOUNT_REGISTER_NEW.reason, /注册模式.*验证码.*未知结果时锁定/);
});

test('catalog maps paper upload completion only after the guarded wizard flow', () => {
  const coverage = require('../api-coverage-overrides.json');
  assert.equal(coverage.PARSE_EXTRACT_UPLOAD_COMPLETE.status, 'implemented');
  assert.match(coverage.PARSE_EXTRACT_UPLOAD_COMPLETE.reason, /全题校验.*逐题保存.*题库入库/);
  assert.match(coverage.PARSE_EXTRACT_UPLOAD_COMPLETE.reason, /unknown|未知结果/);
});

test('catalog does not mark endpoints implemented when the project has no matching request entry', () => {
  const coverage = require('../api-coverage-overrides.json');
  const missingEntrypoint = [
    'GET_SCHOOL_PERMISIONS', 'RS_GET_MATERIAL',
    'PUBLIC_GET_MQTT_TOKEN',
    'GET_SCHOOL_PERMISIONS', 'CLEAN_OSS_CDN_CACHE',
  ];
  for (const id of missingEntrypoint) {
    assert.equal(coverage[id].status, ['RS_GET_MATERIAL', 'GET_SCHOOL_PERMISIONS'].includes(id) ? 'implemented' : 'blocked', `${id} coverage`);
    if (id === 'RS_GET_MATERIAL') {
      assert.match(coverage[id].reason, /body \{ids:\[resource_id\]\}.*按 p 按需读取/);
      continue;
    }
    if (id === 'GET_SCHOOL_PERMISIONS') {
      assert.match(coverage[id].reason, /账号管理面板.*按 p 按需 GET/);
      continue;
    }
    if (['PUBLIC_GET_MQTT_TOKEN', 'CLEAN_OSS_CDN_CACHE'].includes(id)) continue;
    assert.match(coverage[id].reason, /没有该端点的请求入口|暂无对应入口|不调用此学校全局权限端点/);
  }
  assert.equal(coverage.PUBLIC_USAGE_OFFICE_365.status, 'implemented');
  assert.match(coverage.PUBLIC_USAGE_OFFICE_365.reason, /ow365\.cn.*\{is_internal:false\}.*未授权线上验收/);
  assert.equal(coverage.TEACHING_GET_EXAM_INFO_LIST.status, 'covered');
  assert.equal(coverage.STUDY_WORK.status, 'implemented');
  assert.equal(coverage.STUDY_WORK_DETAIL.status, 'implemented');
  assert.equal(coverage.STUDY_KNOWLEDGE_DETAIL.status, 'implemented');
  assert.equal(coverage.STUDY_FOLLOW_SET.status, 'implemented');
  assert.match(coverage.TEACHING_GET_EXAM_INFO_LIST.reason, /v2\/exam\/index/);
});

test('current public exam API supplement tracks implemented workflows outside generic execution', () => {
  const supplement = require('../api-current-exam-catalog.json');
  const { CATALOG_READ_ALLOWLIST } = require('../api');
  assert.equal(supplement.entries.length, 47);
  assert.equal(supplement.source, 'https://tea.5gzhike.com/js/app.21414588.js');
  const implemented = ['EXAM_COMMON_INFO', 'EXAM_SCORE_LIST', 'EXAM_SCORE_CLASSES', 'EXAM_SCORE_CLASS_SUMMARY', 'EXAM_SCORE_QUESTIONS', 'EXAM_SCORE_KNOWLEDGE', 'EXAM_SCORE_STUDENTS', 'EXAM_SCORE_STUDENT_DETAIL'];
  implemented.push('EXAM_PAPER_LIST', 'EXAM_PAPER_DETAIL', 'EXAM_SHEET_VENUE', 'EXAM_SHEET_STUDENTS');
  implemented.push('EXAM_SHEET_SET_ABSENT', 'EXAM_SHEET_DELETE', 'EXAM_SHEET_COLLECT', 'EXAM_SHEET_REFRESH');
  implemented.push('EXAM_VENUE_PLAN_LIST', 'EXAM_VENUE_PLAN_DETAIL', 'EXAM_VENUE_PLAN_BRIEF_INFO');
  implemented.push('EXAM_MY_TASK_LIST', 'EXAM_MY_TASK_QUESTION_LIST', 'EXAM_MY_TASK_DETAIL');
  implemented.push('EXAM_MY_TASK_SUBMIT');
  implemented.push('EXAM_PAPER_MARKING_CONFIG', 'EXAM_PAPER_MARKING_CONFIG_CHECK', 'EXAM_PAPER_MARKING_CONFIG_VENUE', 'EXAM_PAPER_MARKING_CONFIG_DETAIL');
  implemented.push('EXAM_PAPER_MARKING_CONFIG_PUBLISH');
  implemented.push('EXAM_COMMON_TEACHER', 'EXAM_PAPER_MARKING_CONFIG_EDIT', 'EXAM_PAPER_MARKING_CONFIG_SWITCH');
  implemented.push('EXAM_PAPER_MAKE_PAPER_TEACHER');
  implemented.push('EXAM_PAPER_VENUE_PLAN_SET');
  implemented.push('EXAM_COMMON_CLASS', 'EXAM_VENUE_PLAN_ADD', 'EXAM_PAPER_TIME_SET');
  implemented.push('EXAM_MY_PAPER_LIST', 'EXAM_MY_PAPER_PREVIEW', 'EXAM_MY_PAPER_ANSWERSHEET');
  implemented.push('EXAM_PAPER_MARKING_CONFIG_RE_SUBMIT');
  implemented.push('EXAM_SCORE_ADMIN_CLASSES', 'EXAM_SCORE_ALL_SUBJECTS');
  implemented.push('EXAM_PAPER_SAVE', 'EXAM_MY_PAPER_FINISHED');
  implemented.push('EXAM_MY_PAPER_MAKE_AI');
  implemented.push('EXAM_MY_PAPER_MAKE_PAPER', 'EXAM_MY_PAPER_SUBMIT_SHEET');
  for (const entry of supplement.entries) {
    assert.equal(entry.coverage.status, implemented.includes(entry.id) ? 'implemented' : 'blocked', `${entry.id} coverage`);
    assert.ok(entry.origin === 'teacher');
    assert.ok(['read', 'write'].includes(entry.risk));
    assert.ok(!CATALOG_READ_ALLOWLIST.has(entry.id));
    assert.ok(entry.source.includes('app.21414588.js'));
  }
  for (const id of implemented) assert.ok(!CATALOG_READ_ALLOWLIST.has(id));
  const refresh = supplement.entries.find(entry => entry.id === 'EXAM_SHEET_REFRESH');
  assert.deepEqual(refresh.methods, ['GET']);
  assert.equal(refresh.risk, 'write');
  const unmapped = supplement.entries.filter(entry => !entry.methods.length);
  assert.deepEqual(unmapped.map(entry => entry.id).sort(), []);
});

test('every catalog definition has a reasoned coverage status, including duplicate IDs', () => {
  const coverage = require('../api-coverage-overrides.json');
  assert.equal(apiEntries.length, 324);
  for (const entry of apiEntries) {
    const configured = coverage[entry.id];
    const record = Array.isArray(configured) ? configured.find(item => item.template === entry.template) : configured;
    assert.ok(record, `${entry.id} ${entry.template} has a coverage record`);
    assert.ok(['implemented', 'covered', 'blocked', 'out_of_scope'].includes(record.status), `${entry.id} has a valid status`);
    assert.match(record.reason, /.+/, `${entry.id} has a reason`);
    assert.deepEqual(entry.coverage, record, `${entry.id} ${entry.template} catalog coverage matches override`);
    if (Array.isArray(configured)) assert.equal(record.template, entry.template);
  }
  assert.equal(coverage.MATERIAL_DETAIL.length, 2);
  const materialDetails = apiEntries.filter(entry => entry.id === 'MATERIAL_DETAIL');
  for (const entry of materialDetails) {
    const route = String(entry.template).split('?')[0].replace(/\{[^}]+\}/g, '');
    assert.ok(entry.coverage.reason.includes(route), `${entry.template} reason must name its own route`);
  }
});

test('every catalog definition has a concrete TUI treatment and only audited entries execute', () => {
  const { catalogExecution, catalogTreatment, CATALOG_READ_ALLOWLIST } = require('../api');
  const treatments = apiEntries.map(entry => ({ entry, treatment: catalogTreatment(entry), execution: catalogExecution(entry) }));
  assert.equal(treatments.length, 324);
  for (const { entry, treatment, execution } of treatments) {
    assert.ok(['已实现', '替代覆盖', '功能缺口', '范围外'].includes(treatment.statusLabel), `${entry.id} label`);
    assert.ok(treatment.action, `${entry.id} action`);
    assert.ok(treatment.treatment.includes(entry.coverage.reason), `${entry.id} keeps its coverage reason`);
    assert.equal(treatment.executable, execution.executable, `${entry.id} execution follows the allowlist`);
    if (treatment.executable) assert.ok(CATALOG_READ_ALLOWLIST.has(entry.id), `${entry.id} executable allowlist`);
    if (entry.coverage.status === 'blocked') {
      assert.equal(treatment.action, '暂不执行');
      assert.match(treatment.blockingReason, /缺少/);
      assert.match(treatment.neededEvidence, /请求字段|业务入口/);
    }
  }
  assert.equal(new Set(treatments.map(row => row.entry.id)).size, 323);
});

test('remaining feature task matrix tracks every blocked catalog endpoint exactly once', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const document = fs.readFileSync(path.join(__dirname, '..', 'docs', '剩余功能任务清单.md'), 'utf8');
  const section = document.split('## 19. Blocked 接口逐项追踪\n')[1]?.split('\n## ')[0] || '';
  const documented = [...section.matchAll(/^\| `([A-Z][A-Z0-9_]+)` \|/gm)].map(match => match[1]);
  const blocked = [...new Set(apiEntries.filter(entry => entry.coverage.status === 'blocked').map(entry => entry.id))].sort();
  assert.equal(new Set(documented).size, documented.length, 'blocked API IDs appear only once');
  assert.deepEqual([...documented].sort(), blocked);
});

test('catalog documents the complete legacy bundle audit and exact counts', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const document = fs.readFileSync(path.join(__dirname, '..', 'docs', '剩余功能任务清单.md'), 'utf8');
  assert.match(document, /全部 63 个业务分包/);
  assert.match(document, /324 个定义、279 个有方法证据/);
  assert.match(document, /其余 19 个在完整旧版主包和全部业务分包中只有路径定义、无调用点/);
  const withCalls = apiEntries.filter(entry => entry.coverage.status === 'blocked' && entry.calls.length);
  assert.deepEqual(withCalls.map(entry => entry.id).sort(), ['CLEAN_OSS_CDN_CACHE', 'COMMUNICATE_SEND_MSG', 'PUBLIC_GET_MQTT_TOKEN']);
  const counts = apiEntries.reduce((result, entry) => {
    result[entry.coverage.status] = (result[entry.coverage.status] || 0) + 1;
    return result;
  }, {});
  assert.deepEqual(counts, { implemented: 280, covered: 22, blocked: 22 });
});

test('paper scanner image registration coverage requires the guarded per-image flow', () => {
  const coverage = require('../api-coverage-overrides.json');
  assert.equal(coverage.REVICED_TASK_IMG.status, 'implemented');
  assert.match(coverage.REVICED_TASK_IMG.reason, /每张图片单独确认.*关闭自动批改.*未知.*锁定/);
});

test('feature queries build documented requests and load report details', async () => {
  const { FeatureStore } = require('../features');
  const calls = [];
  const client = { request: async (url, opts = {}) => {
    calls.push({ url, opts });
    if (url.endsWith('/classroom/class/list/')) return { class_list: [{ class_id: 3, class_name: '三班', subject_id: 7, subject_name: '数学' }] };
    if (url.endsWith('/classroom/lesson/info/')) return { lesson_id: 99, tea_client_id: 'web', date: '2026-11-27', study_type: 1, object_id: 0, ip_ads: '' };
    if (url.endsWith('/classroom/index/')) return { info: { lesson_id: 99 }, handouts_list: [], task_list: [], exam_list: [], permission: [] };
    if (url.endsWith('/inlesson/online/stu/list/')) return { stu_list: [{ stu_id: 8, stu_name: '小明', online_status: 1 }] };
    if (url.endsWith('/class/list/')) return { class_list: [{ id: 3, name: '三班' }] };
    if (url.endsWith('/stu/list/')) return { stu_list: [{ stu_id: 8, stu_name: '小明' }] };
    if (url.endsWith('/class/list/v2/')) return { class_list: [{ class_id: 3, class_name: '三班', grade_id: 7, grade_name: '七年级', stage_id: 2, subject_id: 0, subject_name: '' }] };
    if (url.endsWith('/score/summary/')) return { class_info: { id: 3, name: '三班' }, subject_id: 0, start_date: '2026-11-01', end_date: '2026-11-27', sort: opts.params.sort, student_list: [{ id: 8, name: '小明' }], group_list: [], student_summary: { total_score: 5 }, group_summary: {} };
    if (url.endsWith('/score/detail/')) return { summary: { total_score: 5 }, detail_list: [{ id: 1, score: 5 }] };
    throw new Error(url);
  } };
  const store = new FeatureStore(client);
  await store.loadClasses();
  await store.loadStudents(3);
  await store.loadEvaluationOptions();
  await store.loadClassroomClasses();
  const classroom = await store.loadClassroomInfo(3, 7);
  const workspace = await store.loadClassroomWorkspace({ classId: 3, subjectId: 7, lessonId: classroom.lesson_id, date: classroom.date, studyType: classroom.study_type, objectId: classroom.object_id, ipAds: classroom.ip_ads, teaClientId: classroom.tea_client_id });
  assert.equal(workspace.info.lesson_id, 99);
  await store.loadOnlineStudents(classroom.lesson_id);
  const report = await store.loadEvaluation({ classId: 3, sort: 'score_desc' });
  await store.loadEvaluationDetail('student', report.student_list[0]);
  const summaryCall = calls.find(call => call.url.endsWith('/score/summary/'));
  const detailCall = calls.find(call => call.url.endsWith('/score/detail/'));
  assert.deepEqual(summaryCall.opts.params, { class_id: 3, subject_id: 0, keyword: '', sort: 'score_desc' });
  assert.deepEqual(detailCall.opts.params, { class_id: 3, subject_id: 0, start_date: '2026-11-01', end_date: '2026-11-27', type: 1, obj_id: 8 });
  assert.equal(store.students[0].stu_name, '小明');
  assert.equal(store.classroomClasses[0].class_id, 3);
  assert.equal(store.classroomInfo.lesson_id, 99);
  assert.equal(store.onlineStudents[0].online_status, 1);
  assert.deepEqual(calls.slice(3, 7).map(call => call.url), [
    '/tea/test/classroom/class/list/',
    '/tea/test/classroom/lesson/info/',
    '/tea/test/classroom/index/',
    '/tea/test/inlesson/online/stu/list/',
  ]);
  assert.deepEqual(calls[3].opts, {});
  assert.deepEqual(calls[4].opts.params, { class_id: 3, subject_id: 7 });
  assert.deepEqual(calls[5].opts.params, { class_id: 3, subject_id: 7, lesson_id: 99, date: '2026-11-27', study_type: 1, object_id: 0, ip_ads: 'null' });
  assert.deepEqual(calls[5].opts.body, { tea_client_id: 'web' });
  assert.deepEqual(calls[6].opts.params, { lesson_id: 99 });
});

test('comprehensive evaluation export follows web query modes and validates XLSX before exclusive save', async () => {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const { FeatureStore } = require('../features');
  const calls = [];
  const client = new ApiClient({ uid: '71', sessionid: 'sid', uuid: 'uuid', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, headers: new Headers({ 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), arrayBuffer: async () => Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]) };
  } });
  const features = new FeatureStore(client);
  features.report = { class_info: { id: 20, name: '一班' }, subject_id: 3, start_date: '2026-11-01', end_date: '2026-11-30', sort: 'score_asc', keyword: '认真', student_list: [{}], group_list: [{}] };
  features.evalContext = { class_id: 20, subject_id: 3 };
  features.detail = { detail_list: [{ id: 5 }] };
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'evaluation-export-'));
  try {
    const modes = [
      { mode: 'summary' },
      { mode: 'current', type: 'group' },
      { mode: 'detail', type: 'student', row: { id: 9 } },
    ];
    for (let index = 0; index < modes.length; index++) {
      const filePath = path.join(directory, `${index}.xlsx`);
      const result = await features.exportEvaluation({ ...modes[index], filePath });
      assert.equal(result.size, 8);
      const request = calls.at(-1);
      const query = request.url.searchParams;
      assert.equal(request.options.method, 'GET');
      assert.equal(request.url.pathname, '/tea/test/common/score/export/');
      assert.equal(query.get('class_id'), '20');
      assert.equal(query.get('subject_id'), '3');
      assert.equal(query.get('start_date'), '2026-11-01');
      assert.equal(query.get('end_date'), '2026-11-30');
      assert.equal(query.get('keyword'), '认真');
      assert.equal(query.get('mode'), modes[index].mode);
      if (modes[index].mode === 'current') {
        assert.equal(query.get('type'), '2');
        assert.equal(query.get('sort'), 'score_asc');
      } else if (modes[index].mode === 'detail') {
        assert.equal(query.get('type'), '1');
        assert.equal(query.get('obj_id'), '9');
        assert.equal(query.has('sort'), false);
      } else {
        assert.equal(query.has('type'), false);
        assert.equal(query.get('sort'), 'score_asc');
      }
      assert.deepEqual(await fs.readFile(filePath), Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]));
      await assert.rejects(features.exportEvaluation({ ...modes[index], filePath }), /已存在|EEXIST/);
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('comprehensive evaluation export rejects invalid ranges and non-XLSX responses without saving', async () => {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const { FeatureStore } = require('../features');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'evaluation-export-invalid-'));
  const filePath = path.join(directory, 'invalid.xlsx');
  const client = new ApiClient({ uid: '71', sessionid: 'sid', uuid: 'uuid', fetchImpl: async () => ({ ok: true, headers: new Headers({ 'content-type': 'application/json' }), arrayBuffer: async () => Buffer.from('{}') }) });
  const features = new FeatureStore(client);
  features.report = { class_info: { id: 20 }, subject_id: 3, start_date: '2026-11-01', end_date: '2026-11-30', student_list: [] };
  features.evalContext = { class_id: 20, subject_id: 3 };
  try {
    await assert.rejects(features.exportEvaluation({ mode: 'summary', filePath }), /不是 XLSX/);
    await assert.rejects(fs.stat(filePath));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('real API feature pages navigate, query, sort, open details and return safely', async () => {
  const f = await setup();
  f.app.page = 'features';
  await f.app.loadFeaturePage();
  assert.equal(f.app.featureRows.length, 1);
  await f.app.handle('', { name: 'return' });
  assert.equal(f.app.featurePage, 'students');
  assert.match(f.app.render(), /测试学生/);
  f.app.featurePage = 'evaluation';
  f.app.featureIndex = 0;
  await f.app.loadFeaturePage();
  await f.app.handle('', { name: 'return' });
  assert.ok(f.app.features.report);
  let exportedEvaluation = null;
  f.app.features.exportEvaluation = async params => { exportedEvaluation = params; return { filePath: params.filePath, size: 8 }; };
  await f.app.handle('x');
  assert.equal(f.app.confirmAction.type, 'evaluation-export');
  await f.app.handle('n');
  assert.equal(exportedEvaluation, null);
  await f.app.handle('x');
  await f.app.handle('y');
  assert.ok(f.app.evaluationExportMode);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assert.doesNotThrow(() => f.app.render(width, height));
  assert.match(f.app.message, /s 汇总表 \/ c 当前列表/);
  await f.app.handle('s');
  for (const char of '/tmp/evaluation_summary') await f.app.handle(char, { name: char });
  await f.app.handle('', { name: 'return' });
  assert.equal(exportedEvaluation.mode, 'summary');
  assert.equal(exportedEvaluation.filePath, '/tmp/evaluation_summary');
  await f.app.handle('X');
  await f.app.handle('y');
  for (const char of '/tmp/evaluation_xlsx') await f.app.handle(char, { name: char });
  assert.match(f.app.render(), /evaluation_xlsx/);
  await f.app.handle('', { name: 'return' });
  assert.equal(exportedEvaluation.mode, 'current');
  assert.equal(exportedEvaluation.type, 'student');
  assert.equal(exportedEvaluation.filePath, '/tmp/evaluation_xlsx');
  f.app.featureIndex = 0;
  await f.app.handle('', { name: 'return' });
  assert.equal(f.app.featureDetail, true);
  await f.app.handle('X');
  assert.equal(f.app.confirmAction.mode, 'detail');
  await f.app.handle('y');
  for (const char of '/tmp/evaluation_detail') await f.app.handle(char, { name: char });
  await f.app.handle('', { name: 'return' });
  assert.equal(exportedEvaluation.mode, 'detail');
  assert.equal(exportedEvaluation.row.id, 100);
  assert.equal(exportedEvaluation.filePath, '/tmp/evaluation_detail');
  await f.app.handle('b');
  await f.app.handle('/');
  for (const char of '课堂') await f.app.handle(char);
  await f.app.handle('', { name: 'return' });
  await f.app.handle('d');
  for (const char of '2026-11-01,2026-11-27') await f.app.handle(char);
  await f.app.handle('', { name: 'return' });
  const evaluationQuery = f.requests.filter(request => request.url.pathname.endsWith('/score/summary/')).at(-1);
  assert.equal(evaluationQuery.url.searchParams.get('keyword'), '课堂');
  assert.equal(evaluationQuery.url.searchParams.get('start_date'), '2026-11-01');
  assert.equal(evaluationQuery.url.searchParams.get('end_date'), '2026-11-27');
  for (const [width, height] of [[64, 22], [80, 24], [100, 30], [120, 36]]) assert.doesNotThrow(() => f.app.render(width, height));
  await f.app.handle('s');
  assert.equal(f.app.features.report.sort, 'score_asc');
  await f.app.handle('', { name: 'return' });
  assert.equal(f.app.featureDetail, true);
  assert.match(f.app.render(), /表现良好/);
  await f.app.handle('v');
  assert.match(f.app.render(), /evidence: \{"source":"课堂","ordinal":1\}/);
  for (let index = 0; index < 30; index++) await f.app.handle('j');
  const rawFrame = f.app.render(80, 24).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(rawFrame, /ordinal/);
  assert.equal(rawFrame.split('\r\n').length, 23);
  assert.ok(rawFrame.split('\r\n').every(line => textWidth(line) <= 79));
  await f.app.handle('g');
  assert.equal(f.app.featureType, 'student');
  await f.app.handle('v');
  assert.match(f.app.render(), /评价记录1/);
  await f.app.handle('v');
  await f.app.handle('', { name: 'tab' });
  assert.equal(f.app.featureDetailRaw, false);
  assert.equal(f.app.featureDetail, false);
  await f.app.handle('', { name: 'return' });
  assert.equal(f.app.featureDetail, true);
  await f.app.handle('g');
  assert.equal(f.app.featureType, 'group');
  assert.equal(f.app.features.detail.detail_list.length, 30);
  const groupDetailRequest = f.requests.filter(request => request.url.pathname.endsWith('/score/detail/')).at(-1);
  assert.deepEqual(Object.fromEntries(['class_id', 'subject_id', 'start_date', 'end_date', 'type', 'obj_id'].map(key => [key, groupDetailRequest.url.searchParams.get(key)])), {
    class_id: '20', subject_id: '0', start_date: '2026-11-01', end_date: '2026-11-27', type: '2', obj_id: '300',
  });
  assert.match(f.app.render(), /小组评分明细/);
  await f.app.handle('b');
  assert.equal(f.app.featureDetail, false);
  assert.equal(f.app.featurePage, 'evaluation');
  const paths = f.requests.map(request => request.url.pathname);
  assert.ok(paths.includes('/tea/test/common/score/summary/'));
  assert.ok(paths.includes('/tea/test/common/score/detail/'));
  assert.equal(f.requests.some(request => request.options.method === 'POST'), false);
});

test('feature mouse navigation opens a report row and handles empty results', async () => {
  const f = await setup();
  f.app.page = 'features';
  f.app.featurePage = 'evaluation';
  await f.app.loadFeaturePage();
  await f.app.render();
  const rowHit = f.app.hits.find(item => item.action === 'feature-row' && item.data === 0);
  await f.app.mouse({ action: 'click', x: rowHit.x, y: rowHit.y });
  assert.ok(f.app.features.report);
  await f.app.render();
  const detailHit = f.app.hits.find(item => item.action === 'feature-row' && item.data === 0);
  await f.app.mouse({ action: 'click', x: detailHit.x, y: detailHit.y });
  assert.equal(f.app.featureDetail, true);
  const empty = new (require('../features').FeatureStore)({ request: async path => path.endsWith('/class/list/v2/') ? { class_list: [] } : { class_list: [], student_list: [], group_list: [] } });
  await empty.loadEvaluationOptions();
  const app = new App(f.store);
  app.live = true; app.features = empty; app.page = 'features'; app.featurePage = 'evaluation';
  assert.match(app.render(), /暂无数据/);
});

test('real API initialization, selection, confirmed submission and server refresh', async () => {
  const { app, requests } = await setup();
  assert.equal(app.students[0].scores.数学, 4);
  app.handle('+');
  assert.equal(requests.filter(r => r.options.method === 'POST').length, 0);
  app.handle('n');
  app.handle('2');
  await app.handle('y');
  const write = requests.find(r => r.url.pathname.endsWith('/grade/submit/'));
  assert.deepEqual(JSON.parse(write.options.body), { class_id: 20, subject_id: 3, group_id: 0, stu_ids: [100], score: 2, lesson_id: 0, object_id: 0, object_type: 8 });
  assert.equal(write.url.origin, 'https://teaapi.5gzhike.com');
  assert.equal(write.url.searchParams.get('school_id'), '10');
  assert.equal(write.url.searchParams.get('u'), '71');
  assert.equal(app.students[0].scores.数学, 6);
  assert.match(app.message, /服务端已确认/);
  await app.handle('h');
  assert.match(app.render(), /课堂表现/);
  await app.handle('', { name: 'tab' });
  assert.equal(app.history, false);
  assert.equal(app.selected.size, 0);
});

test('group score uses rank_type 2 and confirmed group-only payload; search filters visible students', async () => {
  const { app, requests } = await setup();
  await app.handle('/');
  await app.handle('测');
  await app.handle('试');
  await app.handle('', { name: 'return' });
  assert.deepEqual(app.scoreRows.map(row => row.name), ['测试学生']);
  assert.match(app.render(64, 22), /测试学生/);
  assert.match(app.render(80, 24), /测试学生/);
  assert.match(app.render(100, 30), /测试学生/);
  assert.match(app.render(120, 36), /测试学生/);
  app.scoreSearchText = '';
  await app.handle('g');
  const rank = requests.filter(item => item.url.pathname.endsWith('/rank/list/')).at(-1);
  assert.equal(rank.url.searchParams.get('rank_type'), '2');
  assert.deepEqual(app.scoreRows.map(row => row.name), ['一组', '二组']);
  await app.handle('2');
  assert.equal(app.confirmAction.type, 'score-group');
  assert.ok(app.message.includes('七年级一班 (#20)/数学 小组「一组」加 2 分'));
  assert.equal(requests.filter(item => item.url.pathname.endsWith('/grade/submit/')).length, 0);
  await app.handle('y');
  const write = requests.find(item => item.url.pathname.endsWith('/grade/submit/'));
  assert.deepEqual(JSON.parse(write.options.body), { class_id: 20, subject_id: 3, group_id: 300, stu_ids: [], score: 2, lesson_id: 0, object_id: 0, object_type: 8 });
  assert.match(app.message, /已提交小组/);
});

test('score date range validates explicit dates and applies to student and group queries', async () => {
  const { app, requests } = await setup();
  await app.handle('D');
  for (const char of '2026-11-01,2026-11-29') await app.handle(char);
  await app.handle('', { name: 'return' });
  const studentQuery = requests.filter(item => item.url.pathname.endsWith('/rank/list/')).at(-1);
  assert.equal(studentQuery.url.searchParams.get('start_date'), '2026-11-01');
  assert.equal(studentQuery.url.searchParams.get('end_date'), '2026-11-29');
  await app.handle('g');
  const groupQuery = requests.filter(item => item.url.pathname.endsWith('/rank/list/')).at(-1);
  assert.equal(groupQuery.url.searchParams.get('rank_type'), '2');
  assert.equal(groupQuery.url.searchParams.get('start_date'), '2026-11-01');
  assert.equal(groupQuery.url.searchParams.get('end_date'), '2026-11-29');
});

test('unknown write result locks further writes and never automatically retries', async () => {
  const f = await setup();
  f.failWrite();
  f.app.handle('+');
  await f.app.handle('y');
  assert.equal(f.store.uncertain, true);
  assert.match(f.app.message, /结果未知/);
  f.app.handle('+');
  assert.equal(f.app.pending, null);
  assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 1);
});

test('successful write followed by failed refresh keeps explicit success', async () => {
  const f = await setup();
  f.failRank();
  f.app.handle('+');
  await f.app.handle('y');
  assert.match(f.app.message, /服务端已确认.*列表刷新失败/);
  assert.equal(f.store.loaded, false);
  f.app.handle('+');
  assert.equal(f.app.pending, null);
});

test('expired session disables scoring', async () => {
  const f = await setup();
  f.expire();
  await f.app.refresh();
  assert.equal(f.client.expired, true);
  assert.match(f.app.message, /会话过期/);
  f.app.handle('+');
  assert.equal(f.app.pending, null);
});

test('authentication uses public origin and consumes returned session', async () => {
  const f = fixture();
  await f.client.login({ username: 'placeholder', password: 'test-only' });
  const { url, options } = f.requests[0];
  assert.equal(url.origin, 'https://publicapi.5gzhike.com');
  assert.deepEqual(JSON.parse(options.body), { from: 2, username: 'placeholder', password: 'test-only' });
  assert.equal(f.client.sessionid, 'new-session');
});

test('empty account and terminal control sequences are safe', async () => {
  const f = fixture();
  const app = new App(f.store);
  await app.refresh(true);
  app.handle('c');
  assert.equal(app.classIndex, 0);
  assert.doesNotThrow(() => app.render());
  const { clip } = require('../ui');
  assert.ok(!clip('\x1b[2Jname', 30).includes('\x1b'));
});

test('in-flight submission ignores repeated confirmation and navigation', async () => {
  const f = await setup();
  const original = f.client.fetch;
  let release;
  f.client.fetch = async (url, options) => {
    if (url.pathname.endsWith('/grade/submit/')) await new Promise(resolve => { release = resolve; });
    return original(url, options);
  };
  f.app.handle('+');
  const pending = f.app.handle('y');
  assert.equal(f.app.busy, true);
  f.app.handle('y');
  f.app.handle('c');
  f.app.handle('', { name: 'tab' });
  assert.equal(f.app.subject, '数学');
  release();
  await pending;
  assert.equal(f.requests.filter(r => r.options.method === 'POST').length, 1);
  assert.equal(f.app.busy, false);
});

test('paper task upload flow selects a returned book, confirms local files, and opens created task', async () => {
  const { FeatureStore } = require('../features');
  const { App } = require('../tui');
  const calls = [];
  const client = {
    uid: '71', uuid: 'uuid-1', sessionid: 'session',
    request: async (path, options = {}) => {
      calls.push({ path, options });
      if (path === '/tea/test/teaching/tea/info/') return { tea_name: '教师甲' };
      if (path === '/tea/stage/') return { stage_id: 2 };
      if (path === '/tea/test/teaching/user/current/catalog/') return { subject_id: 3 };
      if (path === '/tea/test/teaching/book_all/') return [{ book_id: 45, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6, book_name: '九年级上册' }];
      if (path === '/api/extract') return { task_id: 901 };
      if (path === '/api/extract/detail') return { task_id: 901, file_name: 'paper.pdf', status: 'queued', structure_result: { questions: [], files: [], pages: [] } };
      if (path === '/api/tasks') return { items: [], page: 1, total_page: 1, total: 0, page_size: 10 };
      throw new Error(`unexpected request ${path}`);
    },
  };
  const app = new App({ client, classes: new Map(), metadata: new Map(), records: [], subjects: [], loaded: true });
  app.live = true;
  app.features = new FeatureStore(client);
  app.page = 'browse';
  app.browsePage = 'paper-tasks';
  app.features.uploadAndCreatePaperParseTask = async ({ filePaths, book }) => {
    assert.deepEqual(filePaths, ['/tmp/paper.pdf']);
    assert.deepEqual(book, { stage_id: 2, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6, book_id: 45 });
    return 901;
  };
  await app.handle('u');
  assert.equal(app.paperUploadFlow.step, 'book');
  await app.handle('', { name: 'return' });
  assert.equal(app.paperUploadFlow.step, 'paths');
  for (const key of '/tmp/paper.pdf') await app.handle(key);
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction.type, 'paper-parse-create');
  await app.handle('n');
  assert.equal(app.paperUploadFlow.step, 'paths');
  assert.equal(calls.some(call => call.path === '/api/extract'), false);
  await app.handle('', { name: 'return' });
  assert.equal(app.confirmAction.type, 'paper-parse-create');
  await app.handle('y');
  assert.equal(app.message.includes('901'), true, app.message);
  assert.equal(app.paperTaskDetail.task_id, 901);
  assert.equal(calls.find(call => call.path === '/api/extract/detail').options.params.task_id, 901);
});

test('paper upload pipeline requests type-2 OSS credentials then creates task with uploaded object URL', async (t) => {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'paper-api-upload-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const pdfPath = path.join(dir, 'paper.pdf');
  await fs.writeFile(pdfPath, '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF');
  const calls = [];
  const client = { uid: '71', uuid: 'uuid-1', request: async (route, options = {}) => {
    calls.push({ route, options });
    if (route === '/tea/test/teaching/tea/info/') return { tea_name: '教师甲' };
    if (route === '/public/get_oss_token/') return { endpoint: 'oss-cn-beijing.aliyuncs.com', accesskeyid: 'id', accesskeysecret: 'secret', securitytoken: 'token', bucket: 'gxketang' };
    if (route === '/api/extract') return { task_id: 77 };
    throw new Error(`unexpected request ${route}`);
  } };
  const { FeatureStore } = require('../features');
  const features = new FeatureStore(client);
  features.stageId = 2;
  features.currentCatalog = { subject_id: 3 };
  const taskId = await features.uploadAndCreatePaperParseTask({ filePaths: [pdfPath], book: { stage_id: 2, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6, book_id: 45 }, now: 1770000000000,
    clientFactory: () => ({ multipartUpload: async key => ({ name: key, res: { statusCode: 200 } }) }) });
  assert.equal(taskId, 77);
  assert.deepEqual(calls.find(item => item.route === '/public/get_oss_token/').options, { apiHost: 'material', context: { uid: '71', name: '教师甲', _from: 2, stage_id: 2, subject_id: 3, uuid: 'uuid-1' }, params: { type: 2 } });
  const create = calls.find(item => item.route === '/api/extract');
  assert.deepEqual(create.options.body, { stage_id: 2, subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6, book_id: 45, pdf_url: 'https://gxketang.oss-cn-beijing.aliyuncs.com/paper_cutting/2026/2/2/1770000000000_paper.pdf' });
});
