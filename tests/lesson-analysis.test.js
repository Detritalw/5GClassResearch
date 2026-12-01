'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient } = require('../api');
const { FeatureStore } = require('../features');
const { App } = require('../tui');
const { textWidth } = require('../ui');

// 课堂分析模块：网页 classAnalysis 的筛选、报告、评分详情、工具使用与讲义跳转。
const REPORT = {
  base_data: {
    grade_name: '高二', class_name: '17班', subject_name: '思想政治', tea_name: '陶婉',
    lesson_start_time: '2026-11-27 08:00', lesson_end_time: '2026-11-27 08:40',
    lesson_obj: { H: 0, M: 40, S: 12 }, online_stu_num: 42, stu_num: 45, lesson_type: 1,
    lesson_type_name: '交互课堂', participation_score: 0, question_rate: null, knowledge_rate: 93,
    class_id: 39834, subject_id: 20, lesson_id: 1025465,
    handout_info: [{ tea_handout_id: 600445, handout_name: '公开课讲义' }],
  },
  participation_list: [
    { stu_name: '林同学', value: 99 },
    { stu_name: '周同学', value: 88 },
  ],
  kt_score_list: [{ stu_name: '林同学', value: 6 }, { stu_name: '周同学', value: 4 }],
  question_rate_list: [{ stu_name: '林同学', value: 80, all_num: 10, wrong_num: 2, half_num: 1 }],
};

const ROWS = [
  {
    lesson_analysis_id: 9001, grade_name: '高二', class_name: '17班', class_type: 1,
    subject_name: '思想政治', tea_name: '陶婉', lesson_type: 1, lesson_type_name: '交互课堂',
    online_stu_num: 42, stu_num: 45, participation_score: 0, question_rate: null, knowledge_rate: 93,
    lesson_start_time: '2026-11-27 08:00', lesson_end_time: '2026-11-27 08:40',
    class_id: 39834, subject_id: 20, lesson_id: 1025465,
  },
];

function analysisApp(overrides = {}) {
  const calls = [];
  const client = new ApiClient({ uid: '74099', sessionid: 'analysis-session', uuid: '1795833890', fetchImpl: async (url, options) => {
    const path = url.pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, path, options, body });
    let data;
    switch (path) {
      case '/tea/stage/': data = { stage_id: 2 }; break;
      case '/tea/lesson_analysis/list/':
        data = overrides.list ? overrides.list(body, url) : {
          lesson_list: ROWS, count: 41, per_page: 20, cur_page: Number(body.cur_page) || 1, num_pages: 3,
        };
        break;
      case '/tea/study/new/class/list/v2/':
        data = {
          duty: 1,
          class_list: [
            { class_id: 39834, class_name: '17班', grade_id: 7, grade_name: '高二', subject_id: 20, subject_name: '思想政治', stage_id: 2 },
            { class_id: 39835, class_name: '18班', grade_id: 7, grade_name: '高二', subject_id: 21, subject_name: '历史', stage_id: 2 },
            { class_id: 40001, class_name: '1班', grade_id: 8, grade_name: '高三', subject_id: 20, subject_name: '思想政治', stage_id: 2 },
          ],
        };
        break;
      case '/tea/lesson_analysis/get_school_tea/':
        data = {
          tea_list: [
            { tea_id: 74099, tea_name: '陶婉', grade_id: 7, cls_id: 39834, subject_id: 20 },
            ...(overrides.teachers || []),
          ],
        };
        break;
      case '/tea/lesson_analysis/detail/': data = overrides.detail || REPORT; break;
      case '/tea/lesson_analysis/tool_use/':
        data = { all_times: 14, tool_list: [{ name: '快速作答', num: 6, tool_type: 6 }, { name: 'AI 助教', num: 3, tool_type: 4 }] };
        break;
      case '/tea/test/common/rank/list/': data = { rank_list: [{ id: 7, name: '林同学', score: 6 }, { id: 8, name: '周同学', score: 4 }] }; break;
      case '/tea/lesson_analysis/score_detail/': data = { kt_score_list: [{ time: '08:10', name: '课堂答题', value: 2 }, { time: '08:20', name: '抢答', value: -1 }] }; break;
      case '/tea/test/v2/get_handout_cls/': data = { cls_info: [{ id: 39834, name: '17班', grade_name: '高二' }] }; break;
      case '/tea/test/v2/handout/result/get_handout_lesson/': data = [{ lesson_id: 27, title: '周一课堂' }]; break;
      case '/tea/test/v2/handout/result/stu/':
        data = { stu_list: [{ stu_id: 7, stu_name: '林同学', score: 90 }] };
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
  app.browsePage = 'lesson-analysis';
  app.onChange = () => {};
  return { app, calls, client };
}

const clean = (app, width = 120, height = 36) => app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');

test('lesson analysis list follows web body: filters, stage, paging meta', async () => {
  const { app, calls } = analysisApp();
  await app.handle('4');
  const listCall = calls.find(call => call.path === '/tea/lesson_analysis/list/');
  assert.ok(listCall, 'list request missing');
  assert.deepEqual(listCall.body, {
    grade_id: 0, cls_id: 0, subject_id: 0, tea_id: 74099, lesson_type: -1,
    lesson_start_date: listCall.body.lesson_start_date, lesson_end_date: listCall.body.lesson_end_date,
    per_page: 20, cur_page: 1, stage_id: 2,
  });
  const start = new Date(listCall.body.lesson_start_date);
  const end = new Date(listCall.body.lesson_end_date);
  assert.equal(Math.round((end - start) / 86400000), 29, '近 30 天含首尾');
  assert.equal(calls.filter(call => call.path === '/tea/lesson_analysis/get_school_tea/')[0].url.searchParams.get('tea_id'), '74099');
  assert.equal(app.features.lessonAnalysisMeta.numPages, 3);
  assert.match(clean(app), /课堂分析 41 条 · 第 1\/3 页/);
  // 翻页走服务端 cur_page，不重发筛选以外的参数。
  await app.handle(']');
  assert.equal(app.lessonAnalysisPage, 2);
  const paged = calls.filter(call => call.path === '/tea/lesson_analysis/list/').at(-1);
  assert.equal(paged.body.cur_page, 2);
  assert.equal(app.browseIndex, 0);
});

test('lesson analysis list shows rates with empty values as -- and keeps 0%', async () => {
  const { app } = analysisApp();
  await app.handle('4');
  const frame = clean(app, 140, 36);
  assert.match(frame, /参与 0%/);
  assert.match(frame, /正确 --/);
  assert.match(frame, /掌握 93%/);
});

test('lesson analysis filters cascade grade/class/subject and apply to list', async () => {
  const { app, calls } = analysisApp();
  await app.handle('4');
  await app.handle('F');
  assert.ok(app.lessonAnalysisFilters, 'filter picker opens');
  const picker = app.lessonAnalysisFilters;
  assert.deepEqual(picker.fields.map(field => field.field), ['grade', 'class', 'subject', 'teacher', 'type', 'range']);
  // 选年级：班级/学科选项收敛到该年级。
  app.lessonAnalysisFilters.optionIndex = app.lessonAnalysisFilters.fields[0].options.findIndex(option => option.id === 7);
  await app.handle(' ');
  assert.equal(app.lessonAnalysisFilters.gradeId, 7);
  assert.deepEqual(app.lessonAnalysisFilters.fields[1].options.map(o => o.id), [0, 39834, 39835]);
  // 选班级：学科只剩该班学科。
  app.lessonAnalysisFilters.fieldIndex = 1;
  app.lessonAnalysisFilters.optionIndex = app.lessonAnalysisFilters.fields[1].options.findIndex(o => o.id === 39835);
  await app.handle(' ');
  assert.equal(app.lessonAnalysisFilters.classId, 39835);
  assert.deepEqual(app.lessonAnalysisFilters.fields[2].options.map(o => o.id), [0, 21]);
  // 通过 Enter 应用并重查。
  await app.handle('', { name: 'return' });
  assert.equal(app.lessonAnalysisFilters, null);
  const body = calls.filter(call => call.path === '/tea/lesson_analysis/list/').at(-1).body;
  assert.equal(body.grade_id, 7);
  assert.equal(body.cls_id, 39835);
  assert.equal(body.subject_id, 0);
  assert.match(app.message, /筛选已应用/);
});

test('lesson analysis report renders base data, TOP5 tabs and escapes', async () => {
  const { app, calls } = analysisApp();
  await app.handle('4');
  await app.handle('', { name: 'return' });
  assert.ok(app.lessonAnalysisReport, 'report opens');
  assert.equal(calls.find(call => call.path === '/tea/lesson_analysis/detail/').url.searchParams.get('lesson_analysis_id'), '9001');
  const base = clean(app, 120, 36);
  assert.match(base, /课堂分析报告/);
  assert.match(base, /课堂参与度：0%/);
  assert.match(base, /试题正确率：--/);
  assert.match(base, /40分钟/);
  await app.handle('l');
  const participation = clean(app, 120, 36);
  assert.match(participation, /NO\.1 林同学 99%/);
  await app.handle('l');
  assert.match(clean(app, 120, 36), /林同学 6分/);
  await app.handle('l');
  assert.match(clean(app, 120, 36), /错题 2（半对 1）/);
  await app.handle('v');
  const raw = clean(app, 80, 24);
  assert.ok(raw.split('\r\n').every(line => textWidth(line) <= 79));
  for (const [width, height] of [[64, 20], [100, 30], [120, 36]]) {
    const frame = clean(app, width, height);
    assert.ok(frame.split('\r\n').every(line => textWidth(line) <= width - 1));
  }
  for (let index = 0; index < 60; index += 1) await app.handle('j');
  const rawBottom = clean(app, 80, 24);
  assert.match(rawBottom, /question_rate_list/);
  assert.match(rawBottom, /half_num/);
  assert.ok(rawBottom.split('\r\n').every(line => textWidth(line) <= 79));
  await app.handle('l');
  assert.equal(app.lessonAnalysisReport.tab, 'questions', 'raw view prevents accidental tab changes');
  await app.handle('v');
  assert.match(clean(app, 120, 36), /错题 2（半对 1）/);
  await app.handle('', { name: 'escape' });
  assert.equal(app.lessonAnalysisReport, null);
});

test('lesson analysis score picker reads rank_type 3/4 and score detail timeline', async () => {
  const { app, calls } = analysisApp();
  await app.handle('4');
  await app.handle('s');
  assert.ok(app.lessonAnalysisScorePicker, 'score picker opens');
  const rank = calls.filter(call => call.path === '/tea/test/common/rank/list/').at(-1);
  assert.equal(rank.url.searchParams.get('rank_type'), '3');
  assert.equal(rank.url.searchParams.get('lesson_id'), '1025465');
  assert.equal(rank.url.searchParams.get('class_id'), '39834');
  assert.match(clean(app), /学生评分/);
  await app.handle('', { name: 'tab' });
  const groupRank = calls.filter(call => call.path === '/tea/test/common/rank/list/').at(-1);
  assert.equal(groupRank.url.searchParams.get('rank_type'), '4');
  await app.handle('1');
  assert.equal(app.lessonAnalysisScorePicker.type, 1);
  await app.handle('', { name: 'return' });
  assert.ok(app.lessonAnalysisScoreDetailView, 'score detail opens');
  const detail = calls.find(call => call.path === '/tea/lesson_analysis/score_detail/');
  assert.deepEqual(Object.fromEntries(detail.url.searchParams), {
    sessionid: 'analysis-session', u: '74099', device: '66666', login_client: '6', school_id: '110',
    from_xf: '0', uuid: '1795833890', lesson_id: '1025465', obj_id: '7', type: '1',
  });
  const frame = clean(app);
  assert.match(frame, /\+2/);
  assert.match(frame, /-1/);
  await app.handle('', { name: 'escape' });
  await app.handle('', { name: 'escape' });
  assert.equal(app.lessonAnalysisScorePicker, null);
});

test('score picker resolves IDs from detail when list rows omit them', async () => {
  const rowWithoutIds = {
    lesson_analysis_id: 9001, grade_name: '高二', class_name: '17班', subject_name: '思想政治',
    tea_name: '陶婉', lesson_type: 1, lesson_type_name: '交互课堂',
    online_stu_num: 42, stu_num: 45, participation_score: 0, question_rate: null, knowledge_rate: 93,
    lesson_start_time: '2026-11-27 08:00', lesson_end_time: '2026-11-27 08:40',
  };
  const { app, calls } = analysisApp({
    list: () => ({ lesson_list: [rowWithoutIds], count: 1, per_page: 20, cur_page: 1, num_pages: 1 }),
  });
  await app.handle('4');
  await app.handle('s');
  assert.ok(app.lessonAnalysisScorePicker, 'score picker opens via detail fallback');
  assert.equal(calls.find(call => call.path === '/tea/lesson_analysis/detail/').url.searchParams.get('lesson_analysis_id'), '9001');
  const rank = calls.filter(call => call.path === '/tea/test/common/rank/list/').at(-1);
  assert.equal(rank.url.searchParams.get('class_id'), '39834');
  assert.equal(rank.url.searchParams.get('lesson_id'), '1025465');
  assert.equal(app.lessonAnalysisScorePicker.subjectId, 20);
});

test('lesson analysis tool use lists counts and hints', async () => {
  const { app, calls } = analysisApp();
  await app.handle('4');
  await app.handle('t');
  assert.equal(calls.find(call => call.path === '/tea/lesson_analysis/tool_use/').url.searchParams.get('lesson_analysis_id'), '9001');
  const frame = clean(app);
  assert.match(frame, /共使用课堂工具 \[14\] 次/);
  assert.match(frame, /快速作答  6 次/);
  assert.match(frame, /有学生提交次数\+1/);
  assert.match(frame, /使用AI助教功能次数\+1/);
});

test('lesson analysis handout jump uses tea_handout_id and base class_id', async () => {
  const { app, calls } = analysisApp();
  await app.handle('4');
  await app.handle('', { name: 'return' });
  await app.handle('w');
  assert.ok(app.handoutResultView, 'handout result opens');
  const cls = calls.find(call => call.path === '/tea/test/v2/get_handout_cls/');
  assert.equal(cls.url.searchParams.get('tea_handout_id'), '600445');
  const stu = calls.find(call => call.path === '/tea/test/v2/handout/result/stu/');
  assert.equal(stu.url.searchParams.get('class_id'), '39834');
  assert.match(clean(app), /林同学/);
});

test('lesson analysis frames stay within bounds at 64x20, 80x24, 100x30 and 120x36', async () => {
  const { app } = analysisApp();
  await app.handle('4');
  const check = (label) => {
    for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
      const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
      assert.equal(lines.length, height - 1, `${label} ${width}x${height} line count`);
      assert.ok(lines.every(line => textWidth(line) <= width - 1), `${label} ${width}x${height} width`);
    }
  };
  check('list');
  await app.handle('F'); check('filters'); await app.handle('', { name: 'escape' });
  await app.handle('', { name: 'return' }); check('report');
  await app.handle('s'); check('scores');
  await app.handle('', { name: 'return' }); check('score detail');
  await app.handle('', { name: 'escape' }); await app.handle('', { name: 'escape' });
  await app.handle('t'); check('tool use');
});

test('lesson analysis mouse row click opens report and page hits change page', async () => {
  const { app } = analysisApp();
  await app.handle('4');
  app.render(120, 36);
  const row = app.hits.find(hit => hit.action === 'browse-row' && hit.data === 0);
  assert.ok(row, 'row hit missing');
  await app.mouse({ action: 'click', x: row.x, y: row.y });
  assert.ok(app.lessonAnalysisReport, 'row click opens report');
  await app.handle('', { name: 'escape' });
  app.render(120, 36);
  const next = app.hits.find(hit => hit.action === 'lesson-analysis-page' && hit.data === 1);
  assert.ok(next, 'next page hit missing');
  await app.mouse({ action: 'click', x: next.x, y: next.y });
  assert.equal(app.lessonAnalysisPage, 2);
});
