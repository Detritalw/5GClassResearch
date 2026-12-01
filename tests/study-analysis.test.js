'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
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
      case '/tea/study/work/':
        data = overrides.legacyWork || { total_work_count: 9, avg_work_count: 1, finish_work_percent: 80, total_ask_count: 20, avg_ask_count: 2, right_percent: 75, correct_count: 3, correct_percent: 70, teacher_correct_percent: 60, day_count_list: [{ date: '11-30', count: 2 }], type_count_list: [{ name: '作业', count: 4 }], subject_count_list: [{ name: '语文', count: 5 }], class_count_list: [{ name: '17班', count: 4 }] };
        break;
      case '/tea/study/work/detail/':
        data = overrides.legacyWorkDetail || { type_list: ['作业', '考试'], work_list: [{ subject_name: '语文', total_work_count: 4, extend_object_list: [{ count: 3 }, { count: 1 }], finish_work_percent: 80, total_ask_count: 20, right_percent: 75, correct_count: 3, correct_percent: 70, teacher_correct_percent: 60 }] };
        break;
      case '/tea/study/class/stu/':
        data = {
          class_list: [{ class_id: 39834, class_name: '17班', stu_list: [{ id: 7, stu_name: '林同学' }, { id: 8, stu_name: '周同学' }] }],
          follow_list: [{ class_id: 39834, id: 8 }],
        };
        break;
      case '/tea/study/new/follow/set/': data = {}; break;
      case '/tea/study/stu/': data = { count_list: [{ cell: '2026-11-25', stu_name: '林同学', count: 4 }], score_list: [{ cell: '2026-11-25', stu_name: '林同学', score: 82 }], right_list: [{ cell: '2026-11-25', stu_name: '林同学', right: 75 }] }; break;
      case '/tea/study/class/group_label/': data = { group_list: [{ id: 12, class_id: 39834, class_name: '17班', group_name: '第一组', type: 2 }] }; break;
      case '/tea/study/group/': data = { count_list: [{ cell: '2026-11-25', group_name: '第一组', count: 12 }], score_list: [{ cell: '2026-11-25', group_name: '第一组', score: 82 }], right_list: [{ cell: '2026-11-25', group_name: '第一组', type_name: '作业', right: 75 }] }; break;
      case '/tea/study/knowledge/graph/': data = {
        book: { name: '思想政治必修一', label: '思想政治必修一' },
        summary: { class_avg_score: 78, class_avg_count: 12, grade_avg_score: 72, grade_avg_count: 10 },
        good_list: [{ id: 31, name: '国家制度', score: 91 }], bad_list: [{ id: 32, name: '经济制度', score: 53 }],
        tree_list: [{ id: 1, name: '中国特色社会主义', count: 12, score: 78, children: [{ id: 2, name: '国家制度', count: 4, score: 91 }] }],
      }; break;
      case '/tea/study/knowledge/list/': data = {
        cls_list: [{ id: 39834, name: '高二17班' }],
        k_list: [{ id: 32, name: '经济制度', type: 1, level: 2, score_list: [{ score: 67 }], q_list: [501, 502] }],
        params: { grade_id: 7, class_ids: [39834], begin_date: '2026-11-01', end_date: '2026-12-01', object_types: [100], subject_id: 20, book_id: 501 },
      }; break;
      case '/tea/study/knowledge/detail/': data = { grade_avg_score: 72, grade_avg_count: 10, section_list: [{ section: '60-80', count: 4 }], stu_list: [{ stu_name: '林同学', grade_name: '高二', class_name: '17班', count: 5, right_count: 4, wrong_count: 1, score: 80 }] }; break;
      case '/tea/study/score/list/': data = {
        subject_list: [{ id: 20, name: '思想政治' }, { id: 21, name: '历史' }],
        class_score_list: [{ class_id: 39834, class_name: '高二17班', score_list: [{ score: 82 }, { score: 76 }] }],
      }; break;
      case '/tea/study/score/subject/': data = { score_list: [{ subject_id: 20, subject_name: '思想政治', object_name: '月考', object_time: '2026-11-20', object_display: '考试', avg_score: 78, count: 30, test_ids: [501, 502] }] }; break;
      case '/tea/study/score/stu/': data = { subject_list: [{ id: 20, name: '思想政治' }, { id: 21, name: '历史' }], stu_list: [{ stu_id: 7, stu_name: '林同学', score_list: [{ score: 82, sequence: 3 }, { score: 76, sequence: 8 }], sum_score: 158 }] }; break;
      case '/tea/study/score/stu/detail/': data = { subject_list: [{ id: 20, name: '思想政治' }], score_list: [{ subject_id: 20, object_id: 88, object_name: '月考', object_time: '2026-11-20', score: 82, sequence: 3, avg_score: 78 }] }; break;
      case '/tea/study/score/subject/detail/': data = { section_list: [{ section: '80-100', count: 18 }, { section: '60-80', count: 9 }] }; break;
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
  await app.handle('8'); check('legacy knowledge graph');
  await app.handle('9'); check('legacy knowledge list');
  await app.handle('', { name: 'return' }); check('legacy knowledge detail');
  await app.handle('', { name: 'escape' });
  await app.handle('9'); check('legacy knowledge list');
  await app.handle('0'); check('legacy score');
  await app.handle('v'); check('legacy work');
  await app.handle('', { name: 'return' }); check('legacy work detail');
  await app.handle('e'); check('legacy work export path');
  for (const character of 'x.csv') await app.handle(character);
  await app.handle('', { name: 'escape' });
  assert.equal(app.legacyStudyWorkExportPathInput, null);
  await app.handle('', { name: 'escape' });
  await app.handle('0'); check('legacy score');
  await app.handle('', { name: 'return' }); check('legacy score class');
  await app.handle('t'); check('legacy score subjects');
  await app.handle('', { name: 'return' }); check('legacy score distribution');
  await app.handle('', { name: 'escape' });
  await app.handle('t');
  await app.handle('', { name: 'return' }); check('legacy score student');
  await app.handle('', { name: 'escape' });
  await app.handle('', { name: 'escape' });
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

test('legacy student study uses its own exact read-only contract and renders all three time series', async () => {
  const calls = [];
  const client = new ApiClient({ uid: '71', sessionid: 'study-session', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ response: 'ok', data: {
      count_list: [{ cell: '2026-11-25', stu_name: '陈雨菲', count: 4 }],
      score_list: [{ cell: '2026-11-25', stu_name: '陈雨菲', score: 82 }],
      right_list: [{ cell: '2026-11-25', stu_name: '陈雨菲', right: 75 }],
    } }) };
  } });
  const features = new FeatureStore(client);
  const result = await features.loadLegacyStudyStudent({ subjectId: 20, classId: 39834, studentId: 101, beginDate: '2026-11-25', endDate: '2026-12-01' });
  assert.deepEqual(JSON.parse(calls[0].options.body), { subject_id: 20, class_id: 39834, stu_id: 101, format: 'day', begin_date: '2026-11-25', end_date: '2026-12-01' });
  assert.equal(calls[0].url.pathname, '/tea/study/stu/');
  assert.deepEqual(result.right, [{ cell: '2026-11-25', stu_name: '陈雨菲', right: 75 }]);
  await assert.rejects(features.loadLegacyStudyStudent({ subjectId: 20, classId: 39834, studentId: 101, beginDate: '2026-12-02', endDate: '2026-12-01' }), /无效/);
  assert.equal(calls.length, 1);
});

test('legacy student trend is a separate view with explicit student and date controls', async () => {
  const { app, calls } = studyApp();
  app.studyView = 'legacy-student';
  await app.ensureStudyBase();
  app.studyStudent = { id: 7, class_id: 39834, name: '林同学' };
  await app.loadStudyPage();
  const request = calls.find(call => call.path === '/tea/study/stu/');
  assert.equal(request.body.format, 'day');
  assert.equal(request.body.stu_id, 7);
  assert.match(app.message, /旧版学生学情趋势已加载/);
  let frame = clean(app, 64, 20);
  assert.match(frame, /题量序列/);
  assert.match(frame, /得分序列/);
  assert.match(frame, /正确率序列/);
  await app.handleStudy('D');
  for (const char of '2026-11-20,2026-11-27') await app.handleStudy(char);
  await app.handleStudy('', { name: 'enter' });
  assert.equal(calls.filter(call => call.path === '/tea/study/stu/').length, 2);
  assert.equal(calls.filter(call => call.path === '/tea/study/new/knowledge/graph/').length, 0);
});

test('legacy group trends use server-provided group identity and exact old endpoints', async () => {
  const { app, calls } = studyApp();
  app.studyView = 'legacy-group';
  app.studyClassIds = [39834];
  app.studySubjectId = 20;
  await app.openLegacyStudyGroupPicker();
  const pickerRequest = calls.find(call => call.path === '/tea/study/class/group_label/');
  assert.deepEqual(pickerRequest.body, { class_ids: [39834], subject_id: 20 });
  assert.ok(app.legacyStudyGroupPicker);
  await app.handleLegacyStudyGroupPicker('', { name: 'enter' });
  const trendRequest = calls.find(call => call.path === '/tea/study/group/');
  assert.deepEqual(trendRequest.body, {
    subject_id: 20, class_id: 39834, group_id: 12, type: 2, format: 'day', begin_date: trendRequest.body.begin_date, end_date: trendRequest.body.end_date,
  });
  assert.equal(app.legacyStudyGroup.group_name, '第一组');
  assert.match(clean(app, 80, 24), /旧版小组趋势/);
  await app.handleStudy('D');
  for (const character of '2026-11-20,2026-11-27') await app.handleStudy(character);
  await app.handleStudy('', { name: 'enter' });
  assert.equal(calls.filter(call => call.path === '/tea/study/group/').length, 2);
  assert.equal(calls.some(call => call.path === '/tea/study/new/score/list/'), false);
});

test('legacy knowledge graph uses the separate old endpoint and exact filters', async () => {
  const { app, calls } = studyApp();
  app.studyView = 'legacy-knowledge-graph';
  app.studyClassIds = [39834];
  app.studySubjectId = 20;
  await app.loadStudyPage();
  const request = calls.find(call => call.path === '/tea/study/knowledge/graph/');
  assert.deepEqual(request.body, {
    grade_id: app.studyGradeId, class_ids: [39834], begin_date: request.body.begin_date, end_date: request.body.end_date,
    object_types: [401, 100, 200, 1020, 1030, 1010, 1000], subject_id: 20, book_id: app.studyBookId,
  });
  assert.equal(calls.some(call => call.path === '/tea/study/new/knowledge/graph/'), false);
  assert.match(clean(app, 100, 30), /旧版班级均分率/);
  assert.match(clean(app, 100, 30), /中国特色社会主义/);
  assert.match(clean(app, 64, 20), /旧版知识图谱/);
});

test('legacy knowledge rate table uses the old list response and renders per-class columns', async () => {
  const { app, calls } = studyApp();
  app.studyView = 'legacy-knowledge-list';
  await app.loadStudyPage();
  const request = calls.find(call => call.path === '/tea/study/knowledge/list/');
  assert.deepEqual(request.body.class_ids, app.studyClassIds);
  assert.equal(request.body.book_id, app.studyBookId);
  assert.deepEqual(app.legacyStudyKnowledgeList.classes.map(item => item.name), ['高二17班']);
  const frame = clean(app, 100, 30);
  assert.match(frame, /经济制度/);
  assert.match(frame, /高二17班 67%/);
  assert.equal(calls.some(call => call.path === '/tea/study/new/knowledge/list/'), false);
  await app.handle('', { name: 'return' });
  const detailRequest = calls.find(call => call.path === '/tea/study/knowledge/detail/');
  assert.deepEqual(detailRequest.body, {
    ...app.legacyStudyKnowledgeList.params, q_list: [501, 502],
  });
  assert.match(clean(app, 64, 20), /林同学/);
  assert.match(clean(app, 100, 30), /60-80/);
  await app.handle('', { name: 'escape' });
  assert.equal(app.legacyStudyKnowledgeDetail, null);
});

test('legacy knowledge detail requires captured question IDs and validates student rows', async () => {
  const form = { gradeId: 7, classIds: [39834], beginDate: '2026-11-01', endDate: '2026-12-01', objectTypes: [100], subjectId: 20, bookId: 501 };
  const calls = [];
  const features = new FeatureStore({ request: async (path, { body }) => { calls.push({ path, body }); return { grade_avg_score: 75, grade_avg_count: 8, section_list: [], stu_list: [] }; } });
  await assert.rejects(features.loadLegacyStudyKnowledgeDetail(form, {}), /q_list/);
  assert.equal(calls.length, 0);
  await features.loadLegacyStudyKnowledgeDetail(form, { q_list: [501] });
  assert.deepEqual(calls[0].body, { grade_id: 7, class_ids: [39834], begin_date: '2026-11-01', end_date: '2026-12-01', object_types: [100], subject_id: 20, book_id: 501, q_list: [501] });
  const invalid = new FeatureStore({ request: async () => ({ grade_avg_score: 75, grade_avg_count: 8, section_list: [], stu_list: [{ stu_name: '缺字段' }] }) });
  await assert.rejects(invalid.loadLegacyStudyKnowledgeDetail(form, { q_list: [501] }), /学生结构无效/);
});

test('legacy and current study follow writes use separate exact routes and lock uncertain retries', async () => {
  const calls = [];
  const features = new FeatureStore({ request: async (path, options) => { calls.push({ path, body: options.body }); return {}; } });
  await features.setStudyFollow({ classId: 39834, stuId: 7, legacy: true });
  await features.setStudyFollow({ classId: 39834, stuId: 8, status: -1, legacy: true });
  await features.setStudyFollow({ classId: 39834, stuId: 7 });
  assert.deepEqual(calls, [
    { path: '/tea/study/follow/set/', body: { class_id: 39834, stu_id: 7 } },
    { path: '/tea/study/follow/set/', body: { class_id: 39834, stu_id: 8, status: -1 } },
    { path: '/tea/study/new/follow/set/', body: { class_id: 39834, stu_id: 7 } },
  ]);
  const uncertain = new FeatureStore({ request: async () => { const error = new Error('timeout'); error.uncertain = true; throw error; } });
  await assert.rejects(uncertain.setStudyFollow({ classId: 1, stuId: 2, legacy: true }), /timeout/);
  await assert.rejects(uncertain.setStudyFollow({ classId: 1, stuId: 2, legacy: true }), /结果未知/);
  await assert.rejects(uncertain.setStudyFollow({ classId: 0, stuId: 2 }), /有效/);
});

test('legacy follow picker requires confirmation and posts to legacy endpoint', async () => {
  const { app, calls } = studyApp();
  app.studyView = 'legacy-knowledge-list';
  await app.loadStudyPage();
  await app.handle('s');
  await app.handle('f');
  assert.equal(app.confirmAction?.type, 'study-follow');
  assert.equal(app.confirmAction?.legacy, true);
  await app.handle('n');
  assert.equal(calls.some(call => call.path === '/tea/study/follow/set/'), false);
  await app.handle('f');
  await app.handle('y');
  assert.deepEqual(calls.find(call => call.path === '/tea/study/follow/set/').body, { class_id: 39834, stu_id: 7 });
  assert.equal(calls.some(call => call.path === '/tea/study/new/follow/set/'), false);
});

test('legacy knowledge endpoints reject malformed node and class score structures', async () => {
  const client = { request: async path => path.endsWith('/graph/') ? {
    book: {}, summary: {}, good_list: [], bad_list: [], tree_list: [{ id: 1, children: 'not-an-array' }],
  } : { cls_list: [{ id: 1 }], k_list: [{ name: '知识点', score_list: [] }] } };
  const features = new FeatureStore(client);
  const form = { gradeId: 1, classIds: [1], beginDate: '2026-01-01', endDate: '2026-01-02', objectTypes: [100], subjectId: 1, bookId: 1 };
  await assert.rejects(features.loadLegacyStudyKnowledgeGraph(form), /节点结构无效/);
  await assert.rejects(features.loadLegacyStudyKnowledgeList(form), /行结构无效/);
});

test('legacy score distribution requires server test IDs and validates its section list', async () => {
  const calls = [];
  const features = new FeatureStore({ request: async (path, { body }) => { calls.push({ path, body }); return { section_list: [{ section: '0-20', count: 2 }] }; } });
  await assert.rejects(features.loadLegacyStudyScoreDistribution({ object_name: 'No IDs' }), /test_ids/);
  assert.equal(calls.length, 0);
  assert.deepEqual(await features.loadLegacyStudyScoreDistribution({ test_ids: [11] }), [{ section: '0-20', count: 2 }]);
  assert.deepEqual(calls, [{ path: '/tea/study/score/subject/detail/', body: { test_ids: [11] } }]);
  const malformed = new FeatureStore({ request: async () => ({ section_list: [{ count: 2 }] }) });
  await assert.rejects(malformed.loadLegacyStudyScoreDistribution({ test_ids: [11] }), /section_list/);
});

test('legacy score list uses its historical route and validates the class-subject matrix', async () => {
  const { app, calls } = studyApp();
  app.studyView = 'legacy-score';
  await app.loadStudyPage();
  const request = calls.find(call => call.path === '/tea/study/score/list/');
  assert.deepEqual(Object.keys(request.body).sort(), ['begin_date', 'class_ids', 'end_date', 'object_types', 'subject_ids']);
  assert.deepEqual(request.body.class_ids, app.studyClassIds);
  assert.deepEqual(app.legacyStudyScore.subjects.map(item => item.name), ['思想政治', '历史']);
  assert.match(clean(app, 100, 30), /高二17班/);
  assert.match(clean(app, 100, 30), /思想政治 82/);
  assert.equal(calls.some(call => call.path === '/tea/study/new/score/list/'), false);
  await app.handle('', { name: 'return' });
  assert.ok(app.legacyStudyScoreClass);
  assert.deepEqual(calls.filter(call => ['/tea/study/score/subject/', '/tea/study/score/stu/'].includes(call.path)).map(call => call.body.class_ids), [[39834], [39834]]);
  assert.match(clean(app, 100, 30), /林同学/);
  await app.handle('t');
  assert.equal(app.studyIndex, 0);
  await app.handle('', { name: 'return' });
  assert.ok(app.legacyStudyScoreDistribution);
  const distribution = calls.find(call => call.path === '/tea/study/score/subject/detail/');
  assert.deepEqual(distribution.body, { test_ids: [501, 502] });
  assert.match(clean(app, 100, 30), /80-100/);
  await app.handle('', { name: 'escape' });
  assert.equal(app.legacyStudyScoreDistribution, null);
  await app.handle('t');
  await app.handle('', { name: 'return' });
  assert.ok(app.legacyStudyScoreStudent);
  const personal = calls.find(call => call.path === '/tea/study/score/stu/detail/');
  assert.deepEqual(personal.body, { begin_date: request.body.begin_date, end_date: request.body.end_date, object_types: request.body.object_types, class_id: 39834, stu_id: 7 });
  assert.match(clean(app, 100, 30), /月考/);
  await app.handle('', { name: 'escape' });
  assert.equal(app.legacyStudyScoreStudent, null);
  await app.handle('', { name: 'escape' });
  assert.equal(app.legacyStudyScoreClass, null);
});

test('legacy class score export matches historical student columns and refuses overwrite', async () => {
  const { app } = studyApp();
  app.studyView = 'legacy-score';
  await app.loadStudyPage();
  await app.handle('', { name: 'return' });
  app.legacyStudyScoreClass.mode = 'students';
  await app.handle('e');
  assert.ok(app.legacyStudyScoreExportPathInput !== null);
  assert.match(clean(app, 64, 20), /导出 CSV/);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'legacy-score-'));
  try {
    const filePath = path.join(directory, '成绩.csv');
    for (const character of filePath) await app.handle(character);
    await app.handle('', { name: 'return' });
    const csv = await fs.readFile(filePath, 'utf8');
    assert.ok(csv.startsWith('\uFEFF'));
    assert.match(csv, /\"姓名\",\"思想政治\",\"历史\",\"综合成绩\"/);
    assert.match(csv, /\"林同学\",\"82 \(3\)\",\"76 \(8\)\",\"158\"/);
    await assert.rejects(app.features.saveLegacyStudyScoreCsv(csv, filePath), { code: 'EEXIST' });
    assert.match(app.message, /已导出/);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('legacy subject score export matches historical task columns and refuses overwrite', async () => {
  const { app } = studyApp();
  app.studyView = 'legacy-score';
  await app.loadStudyPage();
  await app.handle('', { name: 'return' });
  app.legacyStudyScoreClass.mode = 'subjects';
  await app.handle('e');
  assert.match(clean(app, 64, 20), /导出当前成绩表/);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'legacy-subject-score-'));
  try {
    const filePath = path.join(directory, '学科成绩.csv');
    for (const character of filePath) await app.handle(character);
    await app.handle('', { name: 'return' });
    const csv = await fs.readFile(filePath, 'utf8');
    assert.ok(csv.startsWith('\uFEFF'));
    assert.match(csv, /"时间","标题","类型","提交人数","平均成绩"/);
    assert.match(csv, /"2026-11-20","月考","考试","30","78"/);
    await assert.rejects(app.features.saveLegacyStudyScoreCsv(csv, filePath), { code: 'EEXIST' });
    assert.match(app.message, /学科任务成绩已导出/);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('AI teaching tool generation projects the exact web body and locks unknown results', async () => {
  const calls = [];
  const features = new FeatureStore({ request: async (route, options) => { calls.push({ route, options }); return { chat_id: 95, html: 'https://tools.example.edu/generated/95' }; } });
  const result = await features.generateTeachingTool({ assistantId: 46, prompt: '问题描述', params: { q_list: ['题一', '题二'], ans_list: ['答一', '答二'], rule: '同义词', en: ['ignore'], cn: ['ignore'] } });
  assert.deepEqual(result, { chatId: 95, html: 'https://tools.example.edu/generated/95' });
  assert.equal(calls[0].route, '/tea/test/AI/make_tool/');
  assert.deepEqual(calls[0].options.body, { assistant_id: 46, q_list: ['题一', '题二'], ans_list: ['答一', '答二'], rule: '同义词', en: ['ignore'], cn: ['ignore'] });
  assert.equal(calls[0].options.writeIntent, true);
  await assert.rejects(features.generateTeachingTool({ assistantId: 46, params: { q_list: ['孤项'], ans_list: [], rule: '' } }), /问题\/答案和匹配规则/);
  await assert.rejects(features.generateTeachingTool({ assistantId: 4, params: {} }), /仅允许 45、46、47/);
  const unsafe = new FeatureStore({ request: async () => ({ chat_id: 96, html: 'javascript:alert(1)' }) });
  await assert.rejects(unsafe.generateTeachingTool({ assistantId: 47, params: { en: ['cat'], cn: ['猫'] } }), /有效 chat_id\/html URL/);
  await assert.rejects(unsafe.generateTeachingTool({ assistantId: 47, params: { en: ['cat'], cn: ['猫'] } }), /结果未知/);

  let attempts = 0;
  const interrupted = new FeatureStore({ request: async () => { attempts++; const error = new Error('断连'); error.uncertain = true; throw error; } });
  await assert.rejects(interrupted.generateTeachingTool({ assistantId: 45, params: { en: ['book'], cn: ['书'] } }), /断连/);
  await assert.rejects(interrupted.generateTeachingTool({ assistantId: 45, params: { en: ['book'], cn: ['书'] } }), /结果未知/);
  assert.equal(attempts, 1);
});

test('legacy work statistics use their historical read routes and exact filter body', async () => {
  const { app, calls } = studyApp();
  app.studyView = 'legacy-work';
  await app.loadStudyPage();
  const request = calls.find(call => call.path === '/tea/study/work/');
  assert.deepEqual(Object.keys(request.body).sort(), ['begin_date', 'class_ids', 'end_date', 'grade_id', 'object_types', 'subject_ids']);
  assert.deepEqual(request.body.class_ids, app.studyClassIds);
  assert.match(clean(app, 64, 20), /旧版任务统计/);
  assert.match(clean(app, 100, 30), /完成率/);
  await app.handle('', { name: 'return' });
  assert.equal(app.legacyStudyWorkMode, 'detail');
  const detail = calls.find(call => call.path === '/tea/study/work/detail/');
  assert.deepEqual(detail.body, request.body);
  assert.match(clean(app, 100, 30), /语文/);
  await app.handle('', { name: 'escape' });
  assert.equal(app.legacyStudyWorkMode, 'overview');
  assert.equal(calls.some(call => call.path.includes('/new/work/')), false);
});

test('legacy work rejects missing chart arrays and malformed subject details', async () => {
  const invalidOverview = new FeatureStore({ request: async () => ({ total_work_count: 3 }) });
  await assert.rejects(invalidOverview.loadLegacyStudyWork({ gradeId: 7, classIds: [1], subjectIds: [2], objectTypes: [100], beginDate: '2026-11-01', endDate: '2026-12-01' }), /图表数据/);
  const invalidDetail = new FeatureStore({ request: async () => ({ type_list: [], work_list: [{ subject_name: '语文' }] }) });
  await assert.rejects(invalidDetail.loadLegacyStudyWorkDetail({ gradeId: 7, classIds: [1], subjectIds: [2], objectTypes: [100], beginDate: '2026-11-01', endDate: '2026-12-01' }), /结构无效/);
});

test('legacy work detail exports web-shaped UTF-8 CSV without overwriting files', async () => {
  const { app } = studyApp();
  app.studyView = 'legacy-work';
  app.legacyStudyWorkMode = 'detail';
  app.studyGradeId = 7;
  app.studyClassIds = [39834];
  app.studyBegin = '2026-11-01'; app.studyEnd = '2026-12-01';
  app.legacyStudyWorkDetail = {
    types: ['作业', '考试'],
    subjects: [{ subject_name: '=恶意', total_work_count: 4, extend_object_list: [{ count: 3 }, { count: 1 }], finish_work_percent: 80, total_ask_count: 20, right_percent: 75, correct_count: 3, correct_percent: 70, teacher_correct_percent: 60 }],
  };
  await app.handle('e');
  assert.ok(app.legacyStudyWorkExportPathInput !== null);
  assert.match(clean(app, 80, 24), /导出 CSV/);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'study-work-'));
  try {
    const filePath = path.join(directory, '统计.csv');
    for (const character of filePath) await app.handle(character, { name: character === ' ' ? 'space' : undefined });
    await app.handle('', { name: 'return' });
    const content = await fs.readFile(filePath, 'utf8');
    assert.ok(content.startsWith('\uFEFF'));
    assert.match(content, /\"学科\",\"任务数\",\"作业\",\"考试\",\"完成率\"/);
    assert.match(content, /\"'=恶意\",\"4\",\"3\",\"1\",\"80%\"/);
    await assert.rejects(app.features.saveLegacyStudyWorkCsv(content, filePath), { code: 'EEXIST' });
    assert.match(app.message, /已导出/);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('study view key 0 always selects the legacy score view', async () => {
  const { app } = studyApp();
  app.studyView = 'graph';
  await app.handle('0');
  assert.equal(app.studyView, 'legacy-score');
  app.studyView = 'legacy-knowledge-list';
  await app.handle('0');
  assert.equal(app.studyView, 'legacy-score');
});
