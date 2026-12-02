'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm, stat } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { Workbook } = require('exceljs');
const { ApiClient } = require('../api');
const { FeatureStore } = require('../features');
const { App } = require('../tui');
const { textWidth } = require('../ui');

// 历年学情：网页 HistoricalAnalysis，step 301/302/303 = 年级/班级/学生。
const OPTIONS = {
  year_list: [{ id: 2025, name: '2025-2026 学年' }, { id: 2024, name: '2024-2025 学年' }],
  semester_list: [{ id: 1, name: '上学期' }, { id: 2, name: '下学期' }],
  rate_list: [0, 60, 75, 90, 100],
  default_year: 2024,
  grade_list: [
    { grade_id: 7, name: '高二', cls_list: [
      { cls_id: 39834, name: '17班', sequence: 2, class_type: 1 },
      { cls_id: 39835, name: '18班', sequence: 1, class_type: 1 },
      { cls_id: 39836, name: '虚拟一班', sequence: 1, class_type: 2 },
      { cls_id: 39837, name: '思政教学班', sequence: 1, class_type: 3 },
    ] },
    { grade_id: 8, name: '高三', cls_list: [
      { cls_id: 40001, name: '1班', sequence: 1, class_type: 1 },
    ] },
  ],
  object_type_list: [{ id: 401, name: '随堂测验' }, { id: 100, name: '作业' }, { id: 200, name: '考试' }],
  subject_list: [{ id: 20, name: '思想政治' }, { id: 21, name: '历史' }],
  q_type_list: [{ id: 1, name: '单选题' }],
};

const SUBJECTS = [{ id: 20, name: '思想政治' }, { id: 21, name: '历史' }];

const CLASS_ROWS = [
  { class_id: 39834, name: '17班', comprehensive_score: 512.4, score_list: [
    { subject_id: 20, score: 88, score_rate: 88.4 }, { subject_id: 21, score: 79, score_rate: 79.2 },
  ] },
  { class_id: 39835, name: '18班', comprehensive_score: 500.1, score_list: [
    { subject_id: 20, score: 82, score_rate: 82.1 }, { subject_id: 21, score: null, score_rate: null },
  ] },
];

const STUDENT_ROWS = [
  { stu_id: 7, name: '林同学', comprehensive_score: 520, score_list: [{ subject_id: 20, score: 90, score_rate: 90 }] },
  { stu_id: 8, name: '周同学', comprehensive_score: 480, score_list: [{ subject_id: 20, score: 70, score_rate: 70 }] },
];

const HISTORY_GRAPH = {
  book: { id: 601, name: '思想政治必修一', score: 76 },
  summary: { weak_count: 4, pass_count: 6, good_count: 5, excellent_count: 3, unlearned_count: 2 },
  rate_list: [0, 60, 75, 90, 100],
  bad_list: [{ id: 21, name: '民主制度', score: 48 }],
  tree_list: [{ id: 11, name: '第一单元', is_node: 0, area: 2, score: 68, count: 7, rate: 69.5, children: [
    { id: 111, name: '国家性质', is_node: 1, area: 4, score: 92, count: 3, rate: 94 },
    { id: 112, name: '民主制度', is_node: 1, area: 2, score: 48, count: 4, rate: 51 },
  ] }],
};

const WRONG_QUESTIONS = {
  q_list: [{
    ask_id: 9001, q_type_name: '单选题', degree: 3, score_rate: 40, display: 1,
    q_content: '<p>我国的国体是？</p>', option_list: [{ option: 'A', content: '人民民主专政' }, { option: 'B', content: '君主立宪' }],
    answer: ['A'], parse: '宪法第一条规定。', knowledge_list: ['国家性质'],
  }],
  count: 1, cur_page: 1, per_page: 20,
};

function historyApp() {
  const calls = [];
  const client = new ApiClient({ uid: '74099', sessionid: 'history-session', uuid: '1795833890', fetchImpl: async (url, options) => {
    const path = url.pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, path, options, body });
    let data;
    switch (path) {
      case '/tea/stage/': data = { stage_id: 2 }; break;
      case '/tea/study/history/options/': data = OPTIONS; break;
      case '/tea/study/history/overview/':
        data = {
          avg_score: 81.5, subject_count: 2,
          class_count: 2, stu_count: 30, work_count: 42,
          type_list: [{ object_type: 401, name: '随堂测验', count: 20 }, { object_type: 100, name: '作业', count: 22 }],
          subject_list: body.stu_id ? [
            { name: '=1+1', score: 0, score_rate: 0, work_count: 0, score_level: '薄弱' },
            { name: '历史', score: null, score_rate: null, work_count: 2, score_level: null },
          ] : SUBJECTS.slice(),
        };
        break;
      case '/tea/study/history/classes/': data = { subject_list: SUBJECTS, class_list: CLASS_ROWS }; break;
      case '/tea/study/history/students/': data = { subject_list: SUBJECTS, stu_list: STUDENT_ROWS }; break;
      case '/tea/study/history/stu/options/': data = { stu_list: [
        { id: 7, name: '林同学', class_id: 39835 }, { id: 8, name: '周同学', class_id: 39835 },
      ] }; break;
      case '/tea/study/history/book/options/': data = { subject_list: [{
        id: 20, name: '思想政治',
        press_list: [{ id: 3, name: '人教版', book_list: [{ id: 601, name: '必修一' }, { id: 602, name: '必修二' }] }],
      }] }; break;
      case '/tea/study/history/graph/': data = HISTORY_GRAPH; break;
      case '/tea/study/history/class_knowledge/': data = { class_list: [
        { name: '17班', weak_count: 1, pass_count: 2, good_count: 3, excellent_count: 4 },
      ] }; break;
      case '/tea/study/history/questions/': data = WRONG_QUESTIONS; break;
      case '/tea/test/teaching/book/catalog/':
        data = { catalog_list: [{ id: 1, name: '第一课', is_node: 1, parent: 0, children: [{ id: 2, name: '1.1 国家性质', is_node: 1, parent: 1 }] }] };
        break;
      default: throw new Error(`unknown request ${path}`);
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  client.schoolId = 110;
  const app = new App({ client, classes: new Map([['高二17班', []]]), subjects: ['思想政治'] });
  app.live = true;
  app.features = new FeatureStore(client);
  app.page = 'browse';
  app.browsePage = 'study';
  app.studyHistoryMode = true;
  app.onChange = () => {};
  return { app, calls, client };
}

const clean = (app, width = 120, height = 36) => app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');

async function workbookSheet(filePath) {
  const book = new Workbook();
  await book.xlsx.readFile(filePath);
  assert.equal(book.worksheets.length, 1);
  return book.worksheets[0];
}

async function saveHistory(app, filePath) {
  await app.handle('X');
  assert.ok(app.studyHistoryExportInput);
  await app.handle(filePath);
  await app.handle('', { name: 'return' });
}

test('student overview exports a private local workbook of literal subject values without extra API calls', async context => {
  const temp = await mkdtemp(join(tmpdir(), 'tui-history-export-'));
  context.after(() => rm(temp, { recursive: true, force: true }));
  const { app, calls } = historyApp();
  const filePath = join(temp, '学生学情 report.xlsx');
  await app.loadStudyHistoryPage();
  await app.handle('X');
  assert.equal(app.studyHistoryExportInput, null, 'the website only exports overview at student scope');
  await app.handle('', { name: 'return' });
  await app.handle('', { name: 'return' });
  assert.equal(app.studyHistoryLevel, 'student');
  const count = calls.length;
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    assert.match(clean(app, width, height), /X 导出 XLSX/);
  }
  await app.handle('X');
  assert.match(clean(app, 64, 20), /Enter 保存 XLSX · Esc 取消/);
  await app.handle(filePath);
  await app.handle('', { name: 'escape' });
  await assert.rejects(stat(filePath), { code: 'ENOENT' });
  await saveHistory(app, filePath);
  assert.match(app.message, /已保存/);
  const initial = await readFile(filePath);
  const sheet = await workbookSheet(filePath);
  assert.equal(sheet.name, '学情总览');
  assert.match(sheet.getCell('A1').text, /林同学.*学情总览/);
  assert.equal(sheet.getCell('E1').master.address, 'A1');
  assert.deepEqual(sheet.getRow(2).values.slice(1), ['学科名称', '成绩（标准分折合）', '平均得分率', '任务总数', '学科评级']);
  assert.deepEqual(sheet.getRow(3).values.slice(1), ['=1+1', 0, '0%', '0', '薄弱']);
  assert.deepEqual(sheet.getRow(4).values.slice(1), ['历史', '--', '--', '2', '--']);
  if (process.platform !== 'win32') assert.equal((await stat(filePath)).mode & 0o777, 0o600);
  await saveHistory(app, filePath);
  assert.match(app.message, /已存在，未覆盖/);
  assert.deepEqual(await readFile(filePath), initial);
  assert.equal(calls.length, count);
});

test('both historical graphs export their complete hierarchy using count and rate, not score', async context => {
  const temp = await mkdtemp(join(tmpdir(), 'tui-history-export-'));
  context.after(() => rm(temp, { recursive: true, force: true }));
  const { app, calls } = historyApp();
  await app.loadStudyHistoryPage();
  for (const [key, title] of [['2', '学习目标图谱'], ['3', '知识图谱']]) {
    await app.handle(key);
    const filePath = join(temp, `${title}.xlsx`);
    const count = calls.length;
    await saveHistory(app, filePath);
    assert.equal(calls.length, count);
    const sheet = await workbookSheet(filePath);
    assert.equal(sheet.name, title);
    assert.match(sheet.getCell('A1').text, new RegExp(`思想政治必修一.*${title}`));
    assert.deepEqual(sheet.getRow(2).values.slice(1), ['一级', '二级', '三级', '四级', '五级', '题目数量', '平均得分率']);
    assert.equal(sheet.rowCount, 5);
    assert.equal(sheet.getCell('A5').master.address, 'A3');
    assert.equal(sheet.getCell('A3').text, '● 第一单元');
    assert.equal(sheet.getCell('B4').text, '● 国家性质');
    assert.equal(sheet.getCell('B5').text, '● 民主制度');
    assert.deepEqual([3, 4, 5].map(row => [sheet.getCell(row, 6).value, sheet.getCell(row, 7).value]), [[7, 69.5], [3, 94], [4, 51]]);
  }
});

test('historical export refuses stale filters, changed account, invalid path and failed page load', async context => {
  const temp = await mkdtemp(join(tmpdir(), 'tui-history-export-'));
  context.after(() => rm(temp, { recursive: true, force: true }));
  const { app, client } = historyApp();
  await app.loadStudyHistoryPage();
  await app.handle('2');
  const filePath = join(temp, 'stale.xlsx');
  await app.handle('X');
  await app.handle(filePath);
  app.studyHistorySources = [100];
  await app.handle('', { name: 'return' });
  assert.match(app.message, /范围已变化/);
  await assert.rejects(stat(filePath), { code: 'ENOENT' });
  await app.handle('r');
  await saveHistory(app, join(temp, 'not-a-workbook.txt'));
  assert.match(app.message, /以 .xlsx 结尾/);
  await app.handle('X');
  const snapshot = app.studyHistoryExportSnapshot;
  app.installSession(app.store, null, 'other-account');
  assert.equal(app.studyHistoryExportInput, null);
  assert.equal(app.studyHistoryExportSnapshot, null);
  app.page = 'browse';
  app.browsePage = 'study';
  app.studyHistoryMode = true;
  app.studyHistoryExportSnapshot = snapshot;
  assert.equal(app.currentStudyHistoryExport(), null);
  await app.handle('r');
  assert.ok(app.currentStudyHistoryExport());
  const originalFetch = client.fetch;
  client.fetch = (url, options) => {
    if (url.pathname.endsWith('/class_knowledge/')) throw new Error('partial page failure');
    return originalFetch(url, options);
  };
  await app.handle('r');
  assert.match(app.message, /请求中断/);
  await app.handle('X');
  assert.equal(app.studyHistoryExportInput, null);
});

test('history options drive year, semester, grade and class type defaults', async () => {
  const { app, calls } = historyApp();
  await app.loadStudyHistoryPage();
  const optionCall = calls.find(item => item.path === '/tea/study/history/options/');
  assert.equal(optionCall.options.method, 'POST', 'options 用 POST');
  assert.deepEqual(optionCall.body, {}, 'options 请求体为空');
  // 网页优先级：query 学年 > 已存学年 > default_year > 列表首项。
  assert.equal(app.studyHistoryYear, 2024, 'default_year 优先于列表首项');
  assert.equal(app.studyHistorySemester, 1);
  assert.equal(app.studyHistoryGradeId, 7, '年级取列表第一项');
  assert.equal(app.studyHistoryClassType, 1, '默认行政班');
  const overview = calls.filter(item => item.path === '/tea/study/history/overview/').at(-1);
  assert.equal(overview.body.school_year, 2024);
  assert.equal(overview.body.semester, 1);
  assert.equal(overview.body.grade_id, 7);
  assert.equal(overview.body.view_type, 'grade');
  assert.deepEqual(overview.body.class_ids, [39835, 39834], '年级视图只含行政班，按 sequence 排序');
  assert.deepEqual(overview.body.raw_object_types, [401, 100, 200], '未筛来源时展开全部');
  const frame = clean(app);
  assert.match(frame, /2024-2025 学年/);
  assert.match(frame, /行政班 2 个班/);
  assert.match(frame, /综合平均成绩 81\.5/);
  assert.match(frame, /任务分类：随堂测验 20 {2}作业 22/);
  assert.match(frame, /17班/);
  assert.match(frame, /88\(88\.4%\)/);
  assert.match(frame, /18班/);
  assert.match(frame, /--/, '空成绩显示 --');
});

test('overview drills from grade to class to student', async () => {
  const { app, calls } = historyApp();
  await app.loadStudyHistoryPage();
  // 第一行是接口返回顺序的首个班级 17班，Enter 进入班级视图。
  await app.handle('', { name: 'return' });
  assert.equal(app.studyHistoryLevel, 'class');
  assert.equal(app.studyHistoryClassId, 39834);
  const classOverview = calls.filter(item => item.path === '/tea/study/history/overview/').at(-1);
  assert.equal(classOverview.body.view_type, 'class');
  assert.deepEqual(classOverview.body.class_ids, [39834]);
  assert.ok(calls.some(item => item.path === '/tea/study/history/students/'), '班级视图取学生成绩');
  // 班级视图第一行学生 7 林同学，Enter 进入学生视图。
  await app.handle('', { name: 'return' });
  assert.equal(app.studyHistoryLevel, 'student');
  assert.equal(app.studyHistoryStudentId, 7);
  assert.equal(app.studyHistoryStudentName, '林同学');
  const stuOverview = calls.filter(item => item.path === '/tea/study/history/overview/').at(-1);
  assert.equal(stuOverview.body.stu_id, 7);
  assert.equal(stuOverview.body.cross_class, false);
  assert.equal(stuOverview.body.view_type, undefined, '学生视图不带 view_type');
  assert.match(clean(app), /学生 林同学/);
  // Esc 逐级回退。
  await app.handle('', { name: 'escape' });
  assert.equal(app.studyHistoryLevel, 'class');
  await app.handle('', { name: 'escape' });
  assert.equal(app.studyHistoryLevel, 'grade');
  await app.handle('', { name: 'escape' });
  assert.equal(app.studyHistoryMode, false, '年级视图再返回退出历年学情');
});

test('history level, tab and source filters reach their endpoints', async () => {
  const { app, calls } = historyApp();
  await app.loadStudyHistoryPage();
  await app.handle('L');
  assert.equal(app.studyHistoryLevel, 'class');
  assert.equal(app.studyHistoryClassId, 39835, '切级别时落到该类型首个班级');
  await app.handle('L');
  assert.equal(app.studyHistoryLevel, 'student');
  assert.ok(app.message.includes('学生'), '学生视图缺学生时提示选择');
  // 学生视图页签多出个性错题。
  const tabs = app.studyHistoryTabs();
  assert.deepEqual(tabs.map(([id]) => id), ['overview', 'target', 'knowledge', 'wrong']);
  await app.handle('L');
  assert.equal(app.studyHistoryLevel, 'grade');
  // 切到学习目标：自动加载教材并请求图谱，年级视图额外取班级掌握。
  await app.handle('2');
  assert.equal(app.studyHistoryTab, 'target');
  const graph = calls.filter(item => item.path === '/tea/study/history/graph/').at(-1);
  assert.equal(graph.body.graph_type, 'target');
  assert.equal(graph.body.view_type, 'grade');
  assert.equal(graph.body.book_id, 601);
  assert.deepEqual(graph.body.chapter_ids, []);
  const mastery = calls.filter(item => item.path === '/tea/study/history/class_knowledge/').at(-1);
  assert.equal(mastery.body.view_type, 'grade');
  assert.equal(mastery.body.graph_type, 'target');
  assert.match(clean(app), /学习目标图谱 · 思想政治必修一/);
  assert.match(clean(app), /薄弱 4 \[0%,60%\)  及格 6/);
  assert.match(clean(app), /薄弱知识点：民主制度 48%/);
  assert.match(clean(app), /国家性质 {2}92%/);
  // 知识图谱不带章节。
  await app.handle('C');
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'return' });
  assert.equal(app.studyHistoryChapterId, 2);
  await app.handle('3');
  const knowledge = calls.filter(item => item.path === '/tea/study/history/graph/').at(-1);
  assert.equal(knowledge.body.graph_type, 'knowledge');
  assert.deepEqual(knowledge.body.chapter_ids, [], '知识图谱不带 chapter_ids');
  // 来源筛选：只勾作业。
  await app.handle('F');
  const picker = app.studyHistoryFilters;
  picker.fieldIndex = picker.fields.findIndex(field => field.field === 'sources');
  picker.cursor = picker.fields[picker.fieldIndex].options.findIndex(option => option.id === 100);
  await app.handle(' ');
  await app.handle('', { name: 'return' });
  const filtered = calls.filter(item => item.path === '/tea/study/history/graph/').at(-1);
  assert.deepEqual(filtered.body.raw_object_types, [100]);
  assert.equal(app.studyHistoryFilters, null);
});

test('student view lists personal wrong questions with pagination and detail', async () => {
  const { app, calls } = historyApp();
  await app.loadStudyHistoryPage();
  await app.handle('L'); await app.handle('L');
  await app.handle('s');
  assert.ok(app.studyHistoryStudentPicker, '学生选择器打开');
  await app.handle('', { name: 'return' });
  assert.equal(app.studyHistoryStudentId, 7);
  assert.equal(app.studyHistoryStudentName, '林同学');
  await app.handle('4');
  assert.equal(app.studyHistoryTab, 'wrong');
  const body = calls.filter(item => item.path === '/tea/study/history/questions/').at(-1).body;
  assert.equal(body.stu_id, 7);
  assert.equal(body.class_id, 39835, '错题带当前班级 ID');
  assert.deepEqual(body.class_ids, [39835]);
  assert.equal(body.score_rate_min, 0);
  assert.equal(body.score_rate_max, 60, '网页默认得分率区间 0~60');
  assert.equal(body.cur_page, 1);
  const frame = clean(app);
  assert.match(frame, /个性错题 · 得分率 0~60% · 共 1 题/);
  assert.match(frame, /单选题/);
  assert.match(frame, /我国的国体是/);
  // Enter 打开错题详情，答案与知识点按网页 formatAnswer/getKnowledgeNames 渲染。
  await app.handle('', { name: 'return' });
  assert.ok(app.studyHistoryQuestion);
  const detail = clean(app);
  assert.match(detail, /题型：单选题/);
  assert.match(detail, /难度：★★★/);
  assert.match(detail, /答案：A/);
  assert.match(detail, /解析：宪法第一条规定。/);
  assert.match(detail, /知识点：国家性质/);
  await app.handle('', { name: 'escape' });
  assert.equal(app.studyHistoryQuestion, null);
});

test('history book picker switches subject and resets chapter', async () => {
  const { app, calls } = historyApp();
  await app.loadStudyHistoryPage();
  await app.handle('2');
  await app.handle('C');
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'return' });
  assert.equal(app.studyHistoryChapterId, 2);
  await app.handle('B');
  const picker = app.studyHistoryBookPicker;
  assert.equal(picker.items.length, 2);
  assert.match(picker.items[0].name, /思想政治 · 人教版 · 必修一/);
  picker.index = 1;
  await app.handle('', { name: 'return' });
  assert.equal(app.studyHistoryBookId, 602);
  assert.equal(app.studyHistorySubjectId, 20);
  assert.equal(app.studyHistoryChapterId, 0, '换教材重置章节');
  const graph = calls.filter(item => item.path === '/tea/study/history/graph/').at(-1);
  assert.equal(graph.body.book_id, 602);
  assert.equal(graph.body.subject_id, 20);
});

test('history auto-selects the first book then reloads the graph', async () => {
  const { app, calls } = historyApp();
  await app.loadStudyHistoryPage();
  await app.handle('3');
  assert.ok(calls.some(item => item.path === '/tea/study/history/book/options/'), '首次进图谱自动取教材');
  const graph = calls.filter(item => item.path === '/tea/study/history/graph/').at(-1);
  assert.equal(graph.body.book_id, 601);
  assert.equal(graph.body.subject_id, 20);
  assert.equal(app.studyHistoryBookId, 601);
});

test('history filters cascade grade and class types', async () => {
  const { app, calls } = historyApp();
  await app.loadStudyHistoryPage();
  await app.handle('F');
  const picker = app.studyHistoryFilters;
  assert.deepEqual(picker.fields.map(field => field.field), ['year', 'semester', 'grade', 'classType', 'sources']);
  // 切到 2025 学年的高三年级。
  picker.fieldIndex = 0;
  picker.cursor = picker.fields[0].options.findIndex(option => option.id === 2025);
  await app.handle('', { name: 'return' });
  await app.handle('F');
  const second = app.studyHistoryFilters;
  second.fieldIndex = 2;
  second.cursor = second.fields[2].options.findIndex(option => option.id === 8);
  await app.handle('', { name: 'return' });
  assert.equal(app.studyHistoryYear, 2025);
  assert.equal(app.studyHistoryGradeId, 8);
  assert.equal(app.studyHistoryClassType, 1);
  assert.equal(app.studyHistoryClassId, 40001, '高三只有 1 班');
  const overview = calls.filter(item => item.path === '/tea/study/history/overview/').at(-1);
  assert.equal(overview.body.school_year, 2025);
  assert.equal(overview.body.grade_id, 8);
  assert.deepEqual(overview.body.class_ids, [40001]);
  // 班级视图的筛选项用具体班级替代班级类型。
  await app.handle('L');
  await app.handle('F');
  assert.deepEqual(app.studyHistoryFilters.fields.map(field => field.field), ['year', 'semester', 'grade', 'class', 'sources']);
  await app.handle('', { name: 'escape' });
});

test('history views stay within bounds at 64x20, 80x24, 100x30 and 120x36', async () => {
  const { app } = historyApp();
  await app.loadStudyHistoryPage();
  const check = (label) => {
    for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
      const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
      assert.equal(lines.length, height - 1, `${label} ${width}x${height} line count`);
      assert.ok(lines.every(line => textWidth(line) <= width - 1), `${label} ${width}x${height} width`);
    }
  };
  check('overview');
  await app.handle('2'); check('target');
  await app.handle('3'); check('knowledge');
  await app.handle('L'); await app.handle('L');
  await app.handle('s'); await app.handle('', { name: 'return' });
  await app.handle('4'); check('wrong');
  await app.handle('', { name: 'return' }); check('question');
  await app.handle('', { name: 'escape' });
  await app.handle('F'); check('filters'); await app.handle('', { name: 'escape' });
  await app.handle('B'); check('books'); await app.handle('', { name: 'escape' });
  await app.handle('C'); check('chapters'); await app.handle('', { name: 'escape' });
});

test('history rows and tabs respond to mouse', async () => {
  const { app } = historyApp();
  await app.loadStudyHistoryPage();
  app.render(120, 36);
  const row = app.hits.find(hit => hit.action === 'history-row');
  assert.ok(row, 'overview rows expose hit regions');
  await app.mouse({ action: 'click', x: row.x, y: row.y });
  assert.equal(app.studyHistoryLevel, 'class');
  const targetTab = app.hits.find(hit => hit.action === 'history-tab' && hit.data === 'target');
  assert.ok(targetTab, '学习目标页签可点击');
  await app.mouse({ action: 'click', x: targetTab.x, y: targetTab.y });
  assert.equal(app.studyHistoryTab, 'target');
});

test('history picker rows respond to mouse', async () => {
  const { app } = historyApp();
  await app.loadStudyHistoryPage();
  await app.handle('L'); await app.handle('L');
  await app.handle('s');
  assert.ok(app.studyHistoryStudentPicker, '学生选择器打开');
  app.render(120, 36);
  const rows = app.hits.filter(hit => hit.action === 'history-picker-row');
  assert.equal(rows.length, 2, '两名学生各一行命中区');
  // 点第二行即选中周同学（id 8），与键盘 Enter 行为一致。
  await app.mouse({ action: 'click', x: rows[1].x, y: rows[1].y });
  assert.equal(app.studyHistoryStudentId, 8);
  assert.equal(app.studyHistoryStudentName, '周同学');
  assert.equal(app.studyHistoryStudentPicker, null, '选中后关闭选择器');
  // 教材选择器同样逐行命中。
  await app.handle('B');
  app.render(120, 36);
  const bookRows = app.hits.filter(hit => hit.action === 'history-picker-row');
  assert.equal(bookRows.length, 2, '两本教材各一行命中区');
  await app.mouse({ action: 'click', x: bookRows[1].x, y: bookRows[1].y });
  assert.equal(app.studyHistoryBookId, 602);
  assert.equal(app.studyHistoryChapterId, 0);
});

test('H toggles between current-term and historical analysis', async () => {
  const { app } = historyApp();
  app.studyHistoryMode = false;
  await app.loadStudyPage();
  await app.handle('H');
  assert.equal(app.studyHistoryMode, true);
  assert.match(clean(app), /历年学情|年级学情/);
  await app.handle('H');
  assert.equal(app.studyHistoryMode, false, 'H 回到本期学情');
});
