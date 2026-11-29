'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient } = require('../api');
const { FeatureStore } = require('../features');
const { App } = require('../tui');
const { textWidth } = require('../ui');

// 学情分析模块：网页 AnalysisNew 的图谱 / 知识点 / 成绩表 / 任务统计与筛选、下钻。
const BOOKS = [
  { id: 501, book_name: '思想政治必修一', subject_id: 20, grade_id: 7, press_id: 3, volume_id: 1, stage_id: 2, press_name: '人教版', volume_name: '上册' },
  { id: 502, book_name: '历史必修一', subject_id: 21, grade_id: 7, press_id: 3, volume_id: 1, stage_id: 2, press_name: '人教版', volume_name: '上册' },
  { id: 503, book_name: '思想政治必修四', subject_id: 20, grade_id: 8, press_id: 3, volume_id: 2, stage_id: 2, press_name: '人教版', volume_name: '下册' },
];

const CLASSES = [
  { class_id: 39834, class_name: '17班', grade_id: 7, grade_name: '高二', subject_id: 20, subject_name: '思想政治', stage_id: 2 },
  { class_id: 39835, class_name: '18班', grade_id: 7, grade_name: '高二', subject_id: 21, subject_name: '历史', stage_id: 2 },
  { class_id: 40001, class_name: '1班', grade_id: 8, grade_name: '高三', subject_id: 20, subject_name: '思想政治', stage_id: 2 },
];

const GRAPH = {
  book: { name: '思想政治必修一', count: 120, score: 82, area: 4 },
  summary: { grade_avg_score: 78.5, grade_avg_count: 26, class_avg_score: 80.1, class_avg_count: 28 },
  good_list: [{ id: 1, name: '国家性质', score: 95 }],
  bad_list: [{ id: 2, name: '民主制度', score: 52 }],
  tree_list: [
    { id: 11, name: '第一单元', parent: 0, type: 0, area: 3, score: '', children: [
      { id: 111, name: '国家性质', parent: 11, type: 1, area: 4, score: 95, count: 12, is_node: 1, ask_list: [9001] },
      { id: 112, name: '民主制度', parent: 11, type: 1, area: 2, score: 52, count: 8, is_node: 1, ask_list: [9002] },
    ] },
  ],
  rate_list: [0, 60, 75, 90],
};

function studyApp(overrides = {}) {
  const calls = [];
  const client = new ApiClient({ uid: '74099', sessionid: 'study-session', uuid: '1795833890', fetchImpl: async (url, options) => {
    const path = url.pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, path, options, body });
    let data;
    switch (path) {
      case '/tea/stage/': data = { stage_id: 2 }; break;
      case '/tea/study/new/class/list/v2/': data = { role: 1, duty: 1, class_list: CLASSES, book_list: BOOKS }; break;
      case '/tea/study/new/knowledge/graph/': data = overrides.graph || GRAPH; break;
      case '/tea/study/new/k/graph/': data = GRAPH; break;
      case '/tea/study/new/knowledge/list/':
        data = overrides.knowledge || {
          cls_list: [{ class_id: 39834, name: '17班' }, { class_id: 39835, name: '18班' }],
          k_list: [
            { id: 11, name: '第一单元', level: 1, type: 0, score_list: [{ score: 82 }, { score: 80 }] },
            { id: 111, name: '国家性质', level: 2, type: 1, score_list: [{ score: 95 }, { score: 91 }], ask_list: [9001] },
            { id: 112, name: '民主制度', level: 2, type: 1, score_list: [{ score: 52 }, { score: 49 }], ask_list: [9002] },
          ],
        };
        break;
      case '/tea/study/new/knowledge/detail/':
        data = {
          grade_avg_score: 88.2, grade_avg_count: 14,
          section_list: [{ section: '80-100', count: 12 }, { section: '60-80', count: 5 }],
          stu_list: [{ stu_id: 7, stu_name: '林同学', class_id: 39834, class_name: '17班', count: 12, right_count: 10, half_count: 1, wrong_count: 1, score: 92 }],
        };
        break;
      case '/tea/study/new/knowledge/detail/ques/':
        data = { q_list: [{ q_id: 9001, content: '国家性质是什么', add_user: '陶婉', q_num: 40, rate: 90 }] };
        break;
      case '/tea/study/new/score/list/':
        data = {
          subject_list: [{ id: 20, name: '思想政治' }, { id: 21, name: '历史' }],
          class_score_list: [
            { class_id: 39834, class_name: '17班', grade_name: '高二', class_type: 1, score_list: [{ score: 82.4 }, { score: 76 }] },
            { class_id: 39835, class_name: '18班', grade_name: '高二', class_type: 1, score_list: [{ score: '' }, { score: 88 }] },
          ],
        };
        break;
      case '/tea/study/new/score/subject/':
        data = { score_list: [
          { object_id: 9001, object_time: '2026-11-20', object_name: '第一次月考', object_display: '考试', subject_id: 20, count: 45, avg_score: 82, class_id: 39834, object_type: 200, per_id: 7 },
        ] };
        break;
      case '/tea/study/new/score/stu/':
        data = {
          subject_list: [{ id: 20, name: '思想政治' }, { id: 21, name: '历史' }],
          stu_list: [{ stu_id: 7, stu_name: '林同学', score_list: [{ score: 82, sequence: 3 }, { score: 91, sequence: 1 }], sum_score: 173 }],
        };
        break;
      case '/tea/study/new/score/subject/detail/':
        data = { section_list: [{ section: '80-100', count: 20 }], stu_list: [{ stu_name: '林同学', score: 82, sequence: 3 }] };
        break;
      case '/tea/study/new/score/stu/detail/':
        data = { score_list: [{ object_time: '2026-11-20', object_name: '第一次月考', object_display: '考试', subject_id: 20, dis_score: 82, score: 82, sequence: 3, avg_score: 76 }] };
        break;
      case '/tea/study/new/work/':
        data = overrides.work || {
          total_work_count: 42, avg_work_count: 2, finish_work_percent: 88, total_ask_count: 320, avg_ask_count: 8,
          right_percent: 79, correct_count: 24, teacher_correct_percent: 66,
          day_count_list: [{ date: '11-01', count: 6 }, { date: '11-02', count: 4 }],
          type_count_list: [{ name: '作业', count: 20 }, { name: '考试', count: 12 }],
          subject_count_list: [{ name: '思想政治', count: 30 }],
          class_count_list: [{ name: '17班', count: 22 }],
        };
        break;
      case '/tea/study/new/work/detail/':
        data = {
          total_work_count: 42, finish_work_percent: 88, right_percent: 79,
          type_list: ['作业', '考试'],
          work_list: [{
            subject_name: '思想政治', total_work_count: 30, extend_object_list: [{ count: 18 }, { count: 12 }],
            finish_work_percent: 88, total_ask_count: 220, right_percent: 81, correct_count: 16, correct_percent: 70, teacher_correct_percent: 60,
          }],
        };
        break;
      case '/tea/study/class/stu/':
        data = {
          class_list: [{ class_id: 39834, class_name: '17班', stu_list: [{ id: 7, stu_name: '林同学' }, { id: 8, stu_name: '周同学' }] }],
          follow_list: [{ class_id: 39834, id: 8 }],
        };
        break;
      case '/tea/study/new/follow/set/': data = {}; break;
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
  app.onChange = () => {};
  return { app, calls, client };
}

const clean = (app, width = 120, height = 36) => app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');

test('study graph posts the web body with class, book and default last-30-day range', async () => {
  const { app, calls } = studyApp();
  await app.loadStudyPage();
  const call = calls.filter(item => item.path === '/tea/study/new/knowledge/graph/').at(-1);
  assert.ok(call, 'graph request missing');
  assert.equal(call.options.method, 'POST');
  assert.deepEqual(call.body.class_ids, [39834, 39835], '默认年级只含本年级班级');
  assert.equal(call.body.book_id, 501);
  assert.equal(call.body.grade_id, 7);
  assert.equal(call.body.subject_id, 20);
  assert.equal(call.body.catalog_id, 0);
  assert.equal(call.body.degree, 0);
  assert.deepEqual(call.body.object_types, [401, 100, 200, 1020, 1030, 1010, 1000]);
  const begin = new Date(call.body.begin_date), end = new Date(call.body.end_date);
  assert.equal(Math.round((end - begin) / 86400000), 29, '近 30 天含首尾');
  const classCall = calls.find(item => item.path === '/tea/study/new/class/list/v2/');
  assert.deepEqual(classCall.url.searchParams.get('role'), '1');
  assert.equal(classCall.url.searchParams.get('query_book'), '1');
  const frame = clean(app);
  assert.match(frame, /思想政治必修一/);
  assert.match(frame, /年级平均得分率 78.5%/);
  assert.match(frame, /优势：国家性质 95%/);
  assert.match(frame, /劣势：民主制度 52%/);
});

test('study view keys switch endpoints and keep the shared filter body', async () => {
  const { app, calls } = studyApp();
  await app.loadStudyPage();
  await app.handle('2');
  assert.equal(app.studyView, 'kgraph');
  assert.equal(calls.filter(item => item.path === '/tea/study/new/k/graph/').length, 1);
  await app.handle('3');
  assert.equal(app.studyView, 'knowledge');
  const knowledge = calls.filter(item => item.path === '/tea/study/new/knowledge/list/').at(-1);
  assert.equal(knowledge.body.book_id, 501);
  assert.match(clean(app), /知识点得分率|知识点/);
  await app.handle('4');
  assert.equal(app.studyView, 'score');
  const score = calls.filter(item => item.path === '/tea/study/new/score/list/').at(-1);
  assert.deepEqual(score.body.subject_ids, [20, 21]);
  assert.equal(score.body.grade_id, undefined, '成绩表 body 不含 grade_id');
  const frame = clean(app);
  assert.match(frame, /82\.4%/);
  assert.match(frame, /\/ /, '空成绩按网页 formatPercent 显示斜杠');
  await app.handle('5');
  assert.equal(app.studyView, 'work');
  const work = calls.filter(item => item.path === '/tea/study/new/work/').at(-1);
  assert.equal(work.body.grade_id, 7);
  assert.match(clean(app), /任务 42 次/);
});

test('study filters cascade grade, class and subject and apply on enter', async () => {
  const { app, calls } = studyApp();
  await app.loadStudyPage();
  await app.handle('F');
  assert.ok(app.studyFilters, 'filter picker opens');
  const picker = app.studyFilters;
  assert.deepEqual(picker.fields.map(field => field.field), ['grade', 'class', 'subject', 'book', 'degree', 'range', 'types']);
  // 选高三年级：班级收敛到 1 班。
  picker.fieldIndex = 0;
  picker.cursor = picker.fields[0].options.findIndex(option => option.id === 8);
  await app.handle(' ');
  assert.equal(app.studyFilters.gradeId, 8);
  assert.deepEqual(app.studyFilters.fields[1].options.map(option => option.id), [40001]);
  // 单科班级只保留该学科，教材跟着学科走。
  assert.deepEqual(app.studyFilters.fields[2].options.map(option => option.id), [20]);
  assert.equal(app.studyFilters.bookId, 503, '高三教材按年级收敛');
  // 难度沿用网页 degree_list：0 全部，1~5 对应一至五颗星。
  const degreePicker = app.studyFilters;
  degreePicker.fieldIndex = 4;
  degreePicker.cursor = degreePicker.fields[4].options.findIndex(option => option.id === 3);
  await app.handle(' ');
  assert.equal(app.studyFilters.degree, 3);
  await app.handle('', { name: 'return' });
  assert.equal(app.studyFilters, null);
  assert.equal(app.studyGradeId, 8);
  assert.equal(app.studyDegree, 3);
  assert.deepEqual(app.studyClassIds, [40001]);
  const body = calls.filter(item => item.path === '/tea/study/new/knowledge/graph/').at(-1).body;
  assert.equal(body.grade_id, 8);
  assert.equal(body.degree, 3);
  assert.deepEqual(body.class_ids, [40001]);
});

test('study filters support multi-class selection and a class toggle', async () => {
  const { app, calls } = studyApp();
  await app.loadStudyPage();
  await app.handle('F');
  const picker = app.studyFilters;
  picker.fieldIndex = 1;
  picker.cursor = picker.fields[1].options.findIndex(option => option.id === 39835);
  await app.handle(' ');
  // 初始已是全部班级，空格把 18 班取消勾选。
  assert.deepEqual(app.studyFilters.classIds, [39834]);
  // 学科选项随班级并集收敛，只剩 17 班的思想政治。
  assert.deepEqual(app.studyFilters.fields[2].options.map(option => option.id), [20]);
  await app.handle('', { name: 'return' });
  let body = calls.filter(item => item.path === '/tea/study/new/knowledge/graph/').at(-1).body;
  assert.deepEqual(body.class_ids, [39834], '单班级筛选生效');
  // 重新打开筛选补回 18 班，多班级并集一起提交。
  await app.handle('F');
  const again = app.studyFilters;
  again.fieldIndex = 1;
  again.cursor = again.fields[1].options.findIndex(option => option.id === 39835);
  await app.handle(' ');
  await app.handle('', { name: 'return' });
  body = calls.filter(item => item.path === '/tea/study/new/knowledge/graph/').at(-1).body;
  assert.deepEqual(body.class_ids.slice().sort(), [39834, 39835]);
});

test('study graph row opens knowledge detail and question tab', async () => {
  const { app, calls } = studyApp();
  await app.loadStudyPage();
  // 第一行是教材根节点，第二行是第一单元（type 0），第三行才是叶子知识点。
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'down' });
  assert.equal(app.studyIndex, 2);
  await app.handle('', { name: 'return' });
  assert.ok(app.studyKnowledgeDetail, 'detail drawer opens');
  const detail = calls.filter(item => item.path === '/tea/study/new/knowledge/detail/').at(-1);
  assert.deepEqual(detail.body.ask_list, [9001]);
  assert.equal(detail.body.book_id, 501);
  const frame = clean(app);
  assert.match(frame, /知识点：国家性质/);
  assert.match(frame, /年级平均 88.2 分/);
  assert.match(frame, /林同学/);
  await app.handle('a');
  assert.equal(app.studyKnowledgeDetail.tab, 'questions');
  assert.match(clean(app), /国家性质是什么/);
  await app.handle('', { name: 'escape' });
  assert.equal(app.studyKnowledgeDetail, null);
});

test('study graph blocks nodes that are not practiced leaves', async () => {
  const { app } = studyApp();
  await app.loadStudyPage();
  // 教材根节点不是 is_node，网页 onNodeClick 同样不打开详情。
  await app.handle('', { name: 'return' });
  assert.equal(app.studyKnowledgeDetail, null);
  assert.match(app.message, /未练习|叶子/);
});

test('study score table drills into class, task and student details', async () => {
  const { app, calls } = studyApp();
  await app.loadStudyPage();
  await app.handle('4');
  await app.handle('', { name: 'return' });
  assert.ok(app.studyScoreClass, 'class detail opens');
  assert.equal(calls.filter(item => item.path === '/tea/study/new/score/subject/').at(-1).body.class_ids[0], 39834);
  assert.equal(calls.filter(item => item.path === '/tea/study/new/score/stu/').at(-1).body.class_ids[0], 39834);
  const frame = clean(app);
  assert.match(frame, /17班成绩/);
  await app.handle('', { name: 'return' });
  assert.ok(app.studyScoreObject, 'task detail opens');
  const task = calls.filter(item => item.path === '/tea/study/new/score/subject/detail/').at(-1);
  assert.deepEqual(task.body, { object_id: 9001, cls_id: 39834, object_type: 200, per_id: 7 });
  assert.match(clean(app), /第一次月考/);
  await app.handle('', { name: 'escape' });
  await app.handle('a');
  assert.equal(app.studyScoreClass.tab, 'student');
  await app.handle('', { name: 'return' });
  assert.ok(app.studyScoreStudent, 'student transcript opens');
  const stu = calls.filter(item => item.path === '/tea/study/new/score/stu/detail/').at(-1);
  assert.equal(stu.body.stu_id, 7);
  assert.equal(stu.body.class_id, 39834);
  assert.match(clean(app), /林同学的成绩单/);
  await app.handle('', { name: 'escape' });
  await app.handle('', { name: 'escape' });
  assert.equal(app.studyScoreClass, null);
});

test('study work overview lists chart arrays and detail table', async () => {
  const { app, calls } = studyApp();
  await app.loadStudyPage();
  await app.handle('5');
  const frame = clean(app);
  assert.match(frame, /任务量（按天）/);
  assert.match(frame, /11-01/);
  assert.match(frame, /任务类型占比/);
  assert.match(frame, /学科占比/);
  assert.match(frame, /班级占比/);
  await app.handle('', { name: 'return' });
  assert.ok(app.studyWorkDetail, 'work detail opens');
  assert.equal(calls.filter(item => item.path === '/tea/study/new/work/detail/').length, 1);
  const detailFrame = clean(app);
  assert.match(detailFrame, /思想政治/);
  assert.match(detailFrame, /88%/);
  await app.handle('', { name: 'escape' });
  assert.equal(app.studyWorkDetail, null);
});

test('study student picker switches to a single student and follow requires confirmation', async () => {
  const { app, calls } = studyApp();
  await app.loadStudyPage();
  await app.handle('s');
  assert.ok(app.studyStudentPicker, 'student picker opens');
  assert.equal(app.studyStudentPicker.students.length, 2);
  // 第二名学生在 follow_list 中，显示特别关注。
  assert.match(clean(app), /★关注/);
  await app.handle('', { name: 'down' });
  await app.handle('f');
  assert.equal(app.confirmAction?.type, 'study-follow');
  await app.handle('y');
  const follow = calls.filter(item => item.path === '/tea/study/new/follow/set/').at(-1);
  assert.deepEqual(follow.body, { class_id: 39834, stu_id: 8, status: -1 }, '已在关注列表里的学生再按 f 取消关注');
  assert.match(app.message, /取消/);
  await app.handle('', { name: 'up' });
  await app.handle('', { name: 'return' });
  assert.equal(app.studyStudentPicker, null);
  assert.equal(app.studyStudent.id, 7);
  const body = calls.filter(item => item.path === '/tea/study/new/knowledge/graph/').at(-1).body;
  assert.equal(body.stu_id, 7);
  assert.deepEqual(body.class_ids, [39834]);
  await app.handle('S');
  assert.equal(app.studyStudent, null);
});

test('study chapter picker reloads the graph with catalog_id', async () => {
  const { app, calls } = studyApp();
  await app.loadStudyPage();
  await app.handle('c');
  assert.ok(app.studyChapterPicker, 'chapter picker opens');
  assert.equal(app.studyChapterPicker.items[0].name, '全部章节');
  const target = app.studyChapterPicker.items.findIndex(item => item.id === 2);
  app.studyChapterPicker.index = target;
  await app.handle('', { name: 'return' });
  assert.equal(app.studyChapterId, 2);
  const body = calls.filter(item => item.path === '/tea/study/new/knowledge/graph/').at(-1).body;
  assert.equal(body.catalog_id, 2);
  assert.equal(app.studyChapterName, '1.1 国家性质');
});

test('study page is reachable from browse digit 0 and sidebar tab', async () => {
  const { app } = studyApp();
  app.browsePage = 'handouts';
  await app.handle('0');
  assert.equal(app.browsePage, 'study');
  assert.ok(app.studyGraph, 'graph loaded');
  // 学情页 1-5 是视图切换，Esc/b 回到讲义列表。
  await app.handle('', { name: 'escape' });
  assert.equal(app.browsePage, 'handouts');
  await app.handle('0');
  assert.equal(app.browsePage, 'study');
  await app.handle('b');
  assert.equal(app.page, 'browse', 'b 留在浏览页');
  assert.equal(app.browsePage, 'handouts');
  await app.handle('0');
  app.render(120, 36);
  const hit = app.hits.find(item => item.action === 'main-tab' && item.data === 'study');
  assert.ok(hit, 'sidebar study tab missing');
  await app.mouse({ action: 'click', x: hit.x, y: hit.y });
  assert.equal(app.page, 'browse');
  assert.equal(app.browsePage, 'study');
});

test('study overlays stay within bounds at 64x20, 80x24, 100x30 and 120x36', async () => {
  const { app } = studyApp();
  await app.loadStudyPage();
  const check = (label) => {
    for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
      const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
      assert.equal(lines.length, height - 1, `${label} ${width}x${height} line count`);
      assert.ok(lines.every(line => textWidth(line) <= width - 1), `${label} ${width}x${height} width`);
    }
  };
  check('graph');
  for (const [key, label] of [['2', 'kgraph'], ['3', 'knowledge'], ['4', 'score'], ['5', 'work']]) {
    await app.handle(key);
    check(label);
  }
  await app.handle('3'); check('knowledge');
  await app.handle('', { name: 'down' }); await app.handle('', { name: 'down' });
  await app.handle('', { name: 'return' }); check('point detail');
  await app.handle('', { name: 'escape' });
  await app.handle('4'); check('score');
  await app.handle('', { name: 'return' }); check('score class');
  await app.handle('', { name: 'escape' });
  await app.handle('5'); check('work');
  await app.handle('', { name: 'return' }); check('work detail');
  await app.handle('', { name: 'escape' });
  await app.handle('F'); check('filters'); await app.handle('', { name: 'escape' });
  await app.handle('c'); check('chapter'); await app.handle('', { name: 'escape' });
  await app.handle('s'); check('students'); await app.handle('', { name: 'escape' });
});

test('study mouse row click drills down like the keyboard', async () => {
  const { app } = studyApp();
  await app.loadStudyPage();
  app.render(120, 36);
  const rows = app.hits.filter(hit => hit.action === 'study-row');
  assert.ok(rows.length >= 3, 'graph rows expose hit regions');
  // 第三个节点是第一个叶子知识点。
  await app.mouse({ action: 'click', x: rows[2].x, y: rows[2].y });
  assert.ok(app.studyKnowledgeDetail, 'row click opens point detail');
  await app.handle('', { name: 'escape' });
  await app.handle('4');
  app.render(120, 36);
  const scoreRow = app.hits.find(hit => hit.action === 'study-row');
  await app.mouse({ action: 'click', x: scoreRow.x, y: scoreRow.y });
  assert.ok(app.studyScoreClass, 'score row click opens class detail');
});
