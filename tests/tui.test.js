'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { App, clip, safeExternalUrl, buildAnalysisReportPrompt } = require('../tui');
const { DemoStore } = require('./demo-store');
const { RealStore } = require('../api');
const { FeatureStore } = require('../features');
const keys = (app, ...values) => values.forEach(value => typeof value === 'string' ? app.handle(value) : app.handle('', value));

test('analysis report prompts match all six web report templates and reject invalid inputs', () => {
  const common = { dateRange: ['2026-10-01', '2026-11-30'], moduleNames: ['讲义', '考试'] };
  const forms = [
    { ...common, className: '一班', student: '小明', subject: '语文' },
    { ...common, className: '一班', student: '小明' },
    { ...common, className: '一班', subject: '语文', rankCount: 5 },
    { ...common, className: '一班', rankCount: 5 },
    { ...common, grade: '七年级', subject: '语文', classCount: 5 },
    { ...common, grade: '七年级', classCount: 5 },
  ];
  const expected = [
    '帮我生成一班【小明】关于【2026-10-01～2026-11-30】期间【语文】【讲义、考试】模块的学生单科学情分析报告，提供成绩名次和薄弱知识点，给予个性化学习提升建议。',
    '帮我生成一班【小明】关于【2026-10-01～2026-11-30】期间【讲义、考试】模块的学生综合学情分析报告，提供学科成绩名次和班级排名，给予学科均衡性分析和个性化学习提升建议。',
    '帮我生成一班关于【2026-10-01～2026-11-30】期间【语文】【讲义、考试】模块的班级单科学情分析报告，并提供前后【5】名学生成绩排名以及薄弱知识点，给予班级学科整体优劣势和班级教学改进建议。',
    '帮我生成一班关于【2026-10-01～2026-11-30】期间【讲义、考试】模块的班级综合学情分析报告，并提供前后【5】名学生成绩排名，给予班级学科均衡性分析和班级综合教学改进建议。',
    '帮我生成【七年级】关于【2026-10-01～2026-11-30】期间【语文】【讲义、考试】模块的年级单科学情分析报告，并提供前后【5】名学生成绩排名，给予年级学科整体优劣势和年级教学改进建议。',
    '帮我生成七年级关于【2026-10-01～2026-11-30】期间【讲义、考试】模块的年级综合学情分析报告，并提供前后【5】名学生成绩排名，给予年级学科均衡性分析和年级综合教学改进建议。',
  ];
  forms.forEach((form, index) => assert.equal(buildAnalysisReportPrompt(index + 1, form), expected[index]));
  assert.throws(() => buildAnalysisReportPrompt(1, { ...forms[0], dateRange: ['2026-02-30', '2026-03-01'] }), /日期范围无效/);
  assert.throws(() => buildAnalysisReportPrompt(1, { ...forms[0], moduleNames: ['陌生模块'] }), /分析模块无效/);
  assert.throws(() => buildAnalysisReportPrompt(3, { ...forms[2], rankCount: 101 }), /1-100/);
});

test('analysis report option readers use verified routes and response fields', async () => {
  const calls = [];
  const features = new FeatureStore({ request: async (path, options = {}) => {
    calls.push({ path, options });
    if (path === '/tea/stage/') return { stage_id: 4 };
    if (path.endsWith('/tea/grade_list/')) return { grade_list: [{ grade_name: '七年级' }] };
    if (path.endsWith('/tea/cls_list/')) return { cls_list: [{ id: 7, name: '一班', grade_name: '七年级', class_type: 0 }] };
    if (path.endsWith('/tea/subject_list/')) return { subject_list: [{ subject_name: '语文' }] };
    if (path.endsWith('/stu/list/')) return { stu_list: [{ stu_name: '小明' }] };
    throw new Error(path);
  } });
  assert.deepEqual(await features.loadAnalysisReportOptions(), { stageId: 4, grades: ['七年级'], classes: [{ id: 7, name: '一班', gradeName: '七年级', classType: 0 }], subjects: ['语文'] });
  assert.deepEqual(await features.loadAnalysisReportStudents(7), ['小明']);
  assert.deepEqual(calls.map(call => call.path), ['/tea/stage/', '/tea/test/common/tea/grade_list/', '/tea/test/common/tea/cls_list/', '/tea/test/common/tea/subject_list/', '/tea/test/common/stu/list/']);
  assert.deepEqual(calls.slice(1, 4).map(call => call.options.params), [{ stage_id: 4 }, { stage_id: 4 }, { stage_id: 4 }]);
  assert.deepEqual(calls[4].options.params, { class_id: 7 });
});

test('analysis report wizard does not advance through empty service option lists', async () => {
  const app = new App(new DemoStore());
  app.page = 'browse'; app.browsePage = 'ai-assistants';
  app.features = new FeatureStore({ request: async () => { throw new Error('not expected'); } });
  app.analysisReportView = { kind: 'edit', type: 5, options: { classes: [], grades: [], subjects: [] }, students: [], fields: ['grade', 'subject'], fieldIndex: 0, selection: 0, form: { dateRange: ['2026-01-01', '2026-01-02'], moduleNames: ['讲义'], grade: '', subject: '', className: '', student: '', classCount: 5, rankCount: 5, requirement: '' } };
  await app.handle('', { name: 'return' });
  assert.equal(app.analysisReportView.fieldIndex, 0);
  assert.match(app.message, /没有可用年级/);
});

test('analysis report date and ranking inputs accept digits without changing report type', async () => {
  const app = new App(new DemoStore());
  app.page = 'browse'; app.browsePage = 'ai-assistants';
  app.analysisReportView = { kind: 'edit', type: 5, options: { classes: [], grades: [], subjects: [] }, students: [], fields: ['dateRange', 'classCount'], fieldIndex: 0, datePart: 0, selection: 0, form: { dateRange: ['', ''], moduleNames: ['讲义'], grade: '', subject: '', className: '', student: '', classCount: '', rankCount: 5, requirement: '' } };
  await app.handle('2');
  assert.equal(app.analysisReportView.type, 5);
  assert.equal(app.analysisReportView.form.dateRange[0], '2');
  app.analysisReportView.fieldIndex = 1;
  await app.handle('6');
  assert.equal(app.analysisReportView.type, 5);
  assert.equal(app.analysisReportView.form.classCount, '6');
});

test('analysis report wizard stores selected values, clears type-specific fields, and primes assistant composer', async () => {
  const calls = [];
  const store = new DemoStore();
  store.client = { request: async (path, options = {}) => {
    calls.push({ path, options });
    if (path === '/tea/stage/') return { stage_id: 4 };
    if (path.endsWith('/tea/grade_list/')) return { grade_list: [{ grade_name: '七年级' }] };
    if (path.endsWith('/tea/cls_list/')) return { cls_list: [{ id: 7, name: '一班', grade_name: '七年级' }] };
    if (path.endsWith('/tea/subject_list/')) return { subject_list: [{ subject_name: '语文' }] };
    if (path.endsWith('/stu/list/')) return { stu_list: [{ stu_name: '小明' }] };
    throw new Error(path);
  } };
  const app = new App(store);
  app.live = true;
  app.page = 'browse';
  app.features = new FeatureStore(store.client);
  app.browsePage = 'ai-assistants';
  app.features.assistantGroups = [{ group_name: '通用', assistant_list: [{ assistant_id: 44, assistant_name: '通用助手', desc: '', link: '', collect: 0 }] }];
  app.handle('a');
  await new Promise(resolve => setImmediate(resolve));
  const view = app.analysisReportView;
  assert.ok(view);
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'tab' });
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'return' });
  assert.equal(view.form.className, '一班');
  assert.equal(view.form.student, '');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(view.students, ['小明']);
  await app.handle('', { name: 'return' });
  assert.equal(view.form.student, '小明');
  await app.handle('', { name: 'return' });
  assert.equal(view.form.subject, '语文');
  await app.handle('', { name: 'return' });
  assert.equal(view.kind, 'assistant');
  await app.handle('', { name: 'return' });
  assert.equal(app.assistantHistoryView.initialPrompt, buildAnalysisReportPrompt(1, view.form));
  assert.equal(app.assistantHistoryView.compose, true);

  app.assistantHistoryView = null;
  app.analysisReportView = { ...view, kind: 'edit', type: 1, form: { ...view.form, className: '陈旧班级', student: '陈旧学生', subject: '语文' } };
  const typeView = app.analysisReportView;
  for (let index = 0; index < 5; index++) await app.handle('', { name: 'right' });
  assert.equal(typeView.type, 6);
  assert.equal(typeView.form.className, '');
  assert.equal(typeView.form.student, '');
  assert.equal(typeView.form.subject, '');
  assert.ok(calls.some(call => call.path.endsWith('/stu/list/')));
  const screens = [];
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.ok(frame.split('\n').length <= height);
    for (const line of frame.split('\n')) assert.ok([...line.replace(/\r$/, '')].length <= width);
    screens.push(frame);
  }
  assert.match(screens[0], /分析报告类型/);
});

test('external browser launcher rejects unsafe URLs before invoking the platform', () => {
  const app = new App(new DemoStore());
  app.onChange = () => {};
  assert.equal(app.openExternal('javascript:alert(1)'), false);
  assert.match(app.message, /不安全/);
  assert.equal(app.openExternal('https://user:pass@example.invalid/file'), false);
  assert.equal(app.openExternal('file:///etc/passwd'), false);
  for (const value of ['http://127.0.0.1/', 'http://10.0.0.1/', 'http://169.254.169.254/', 'http://[::1]/', 'https://printer.local/', 'https://host.internal/', 'https://localhost./']) {
    assert.equal(app.openExternal(value), false, `${value} is rejected`);
    assert.equal(safeExternalUrl(value), '');
  }
  assert.equal(safeExternalUrl('https://example.invalid/a?token=kept'), 'https://example.invalid/a?token=kept');
  assert.equal(safeExternalUrl('http://example.invalid/a'), 'http://example.invalid/a');
  assert.equal(safeExternalUrl('javascript:alert(1)'), '');
  assert.equal(safeExternalUrl('https://user:pass@example.invalid/a'), '');
});

test('sidebar modules are visible and clickable', async () => {
  const store = new DemoStore();
  store.client = { request: async path => path.includes('/class/list/') ? { class_list: [] } : path.includes('/stu/list/') ? { stu_list: [] } : { class_list: [] } };
  const app = new App(store);
  app.live = true;
  app.features = new (require('../features').FeatureStore)(store.client);
  app.page = 'score';
  const sidebar = app.render(100, 30);
  assert.match(sidebar, /班级\/学生/);
  assert.match(sidebar, /综合评价/);
  assert.match(sidebar, /上课/);
  assert.match(sidebar, /教学资源/);
  assert.doesNotMatch(sidebar, /学生名册/);
  await app.handle('f');
  for (const page of ['classes', 'evaluation', 'classroom']) {
    await app.render(100, 30);
    const hit = app.hits.find(item => item.action === 'main-tab' && item.data === page);
    assert.ok(hit, `missing ${page} sidebar hit target`);
    app.features = new (require('../features').FeatureStore)(store.client);
    await app.mouse({ action: 'click', x: hit.x, y: hit.y });
    assert.equal(app.page, 'features');
    assert.equal(app.featurePage, page);
    app.page = 'features';
    app.featurePage = 'classes';
  }
});

test('sidebar tabs expose and open real business modules', async () => {
  const store = new DemoStore();
  store.client = { request: async path => {
    if (path.endsWith('/classroom/class/list/')) return { class_list: [] };
    if (path.endsWith('/class/list/v2/')) return { class_list: [] };
    if (path.endsWith('/common/class/list/')) return { class_list: [] };
    return { stu_list: [] };
  } };
  const app = new App(store);
  app.live = true;
  app.features = new (require('../features').FeatureStore)(store.client);
  let frame = app.render(120, 32);
  for (const [tab, label] of [['classes', '班级/学生'], ['evaluation', '综合评价'], ['classroom', '上课']]) {
    assert.match(frame, new RegExp(label));
    const hit = app.hits.find(item => item.action === 'main-tab' && item.data === tab);
    assert.ok(hit, `missing main tab: ${tab}`);
    await app.mouse({ action: 'click', x: hit.x, y: hit.y });
    assert.equal(app.page, 'features');
    assert.equal(app.featurePage, tab);
    app.page = 'score';
    frame = app.render(120, 32);
  }
});

test('browse tabs load teaching modules and require delete confirmation', async () => {
  const calls = [];
  const store = new DemoStore();
  store.client = { request: async (path, options = {}) => {
    calls.push({ path, options });
    if (path.endsWith('/tea/info/')) return { id: 88 };
    if (path.endsWith('/current/catalog/')) return { catalog_id: 7, catalog_name: '第一章', book_id: 3 };
    if (path.includes('/handouts/info/list/')) return { count: 1, object_list: [{ tea_handouts_id: 5, name: '测试讲义' }] };
    if (path.includes('/task/info/list/')) return { object_list: [{ name: '测试作业', publish_status: 2 }] };
    if (path.includes('/exam/info/list/')) return { exam_list: [{ id: 9, name: '测试考试' }] };
    if (path.endsWith('/lesson_analysis/list/')) return { lesson_list: [{ lesson_analysis_id: 31, class_name: '一班' }] };
    if (path.endsWith('/moral/evaluate/list/')) return { evaluate_list: [{ eid: 6, e_name: '周考评', date: '2026-11-01' }] };
    if (path.endsWith('/moral/temp/list/')) return { tmp_list: [{ tmp_id: 12, tmp_name: '纪律模板', status: 0, is_use: 1 }] };
    if (path.endsWith('/moral/praise_warn/list/')) return { pw_list: [{ pw_id: 3, cls_name: '一班', desc: '主动发言' }] };
    if (path.endsWith('/moral/temp/delete/')) return {};
    throw new Error(path);
  } };
  const app = new App(store);
  app.live = true;
  app.features = new (require('../features').FeatureStore)(store.client);
  await app.handle('g');
  assert.equal(app.page, 'browse');
  assert.equal(app.browseRows[0].name, '测试讲义');
  await app.handle('6');
  assert.equal(app.browseRows[0].tmp_name, '纪律模板');
  await app.handle('m');
  assert.match(app.message, /不可撤销/);
  await app.handle('y');
  assert.match(app.message, /已删除/);
  const deleteCall = calls.find(call => call.path.endsWith('/moral/temp/delete/'));
  assert.ok(deleteCall, 'template delete call missing');
  app.handle('b');
  assert.equal(app.page, 'score');
});

test('API workspace explains every catalog treatment without browsing side effects', async () => {
  const store = new DemoStore();
  const calls = [];
  store.client = { catalogRequest: async entry => { calls.push(entry.id); return { ok: true }; } };
  const app = new App(store);
  app.live = true;
  app.handle('w');
  assert.match(app.render(), /API 工作台/);
  assert.match(app.render(), /接口定义/);
  assert.match(app.render(), /每条接口均有处置说明/);
  const before = app.catalogIndex;
  app.handle('', { name: 'down' });
  assert.equal(app.catalogIndex, before + 1);
  app.catalogIndex = 0;
  await app.handle('', { name: 'return' });
  assert.equal(calls.length, 0, 'Enter inspects an interface without calling it');
  assert.match(app.message, /已实现|替代覆盖|功能缺口/);
  assert.match(app.render(), /接口功能对应/);
  assert.match(app.render(), /功能对应：/);
  await app.handle('', { name: 'return' });
  assert.equal(app.catalogDetail, null);
  const catalog = require('../api-catalog.json').entries;
  app.catalogIndex = catalog.findIndex(entry => entry.id === 'COMMON_SCORE_SUMMARY');
  await app.handle('', { name: 'return' });
  assert.match(app.message, /已实现|替代覆盖|功能缺口/);
  assert.match(app.render(), /说明：请从对应业务页面操作/);
  await app.handle('', { name: 'escape' });
  assert.equal(app.catalogDetail, null);
  assert.equal(app.page, 'workspace');
  app.catalogIndex = catalog.findIndex(entry => entry.id === 'COMMUNICATE_SEND_MSG');
  await app.handle('', { name: 'return' });
  assert.match(app.render(), /功能缺口/);
  assert.match(app.render(), /阻断原因：/);
  await app.handle('x');
  assert.equal(calls.length, 0, 'blocked entry stays inside the inspector');
  await app.handle('', { name: 'escape' });
  app.catalogIndex = catalog.findIndex(entry => entry.id === 'COMMON_SCHOOL_LIST');
  await app.handle('x');
  assert.deepEqual(calls, ['COMMON_SCHOOL_LIST']);
  app.catalogFilter = 'no-such-api-entry';
  app.catalogIndex = 10;
  await app.handle('', { name: 'return' });
  assert.match(app.message, /没有可选接口/);
  app.handle('b');
  assert.equal(app.page, 'score');
});

test('API workspace treatment inspector renders implemented, covered and blocked entries at every supported size', async () => {
  const app = new App(new DemoStore());
  app.live = true;
  await app.handle('w');
  const catalog = require('../api-catalog.json').entries;
  for (const id of ['GET_TEA_INFO', 'TEACHING_GET_EXAM_INFO_LIST', 'COMMUNICATE_SEND_MSG']) {
    app.catalogIndex = catalog.findIndex(entry => entry.id === id);
    await app.handle('', { name: 'return' });
    assert.equal(app.catalogDetail.entry.id, id);
    for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
      const plain = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
      assert.ok(plain.split('\n').length <= height, `${id} ${width}x${height} rows`);
      assert.ok(plain.split('\n').every(line => [...line.replace(/\r$/, '')].length <= width), `${id} ${width}x${height} columns`);
      assert.match(plain, /接口功能对应/);
      assert.match(plain, /功能对应：/);
    }
    await app.handle('', { name: 'escape' });
    assert.equal(app.catalogDetail, null);
  }
});

test('business tabs navigate classroom selection and load online students read-only', async () => {
  const calls = [];
  const store = new DemoStore();
  store.client = { request: async (path, options = {}) => {
    calls.push({ path, options });
    if (path.endsWith('/classroom/class/list/')) return { class_list: [{ class_id: 20, class_name: '一班', subject_id: 3, subject_name: '数学' }] };
    if (path.endsWith('/classroom/lesson/info/')) return { lesson_id: 99, tea_client_id: 'web', date: '2026-11-27', study_type: 1, object_id: 0, ip_ads: '' };
    if (path.endsWith('/classroom/index/')) return { info: { lesson_id: 99, class_name: '一班', tea_id: 5, online_num: 1 }, handouts_list: [], task_list: [], exam_list: [], permission: [] };
    if (path.endsWith('/inlesson/online/stu/list/')) return { stu_list: [{ stu_id: 7, stu_name: '测试学生', online_status: 1 }] };
    throw new Error(path);
  } };
  const app = new App(store);
  app.live = true;
  app.features = new (require('../features').FeatureStore)(store.client);
  app.page = 'features';
  await app.loadFeaturePage();
  await app.handle('', { name: 'tab' });
  assert.equal(app.featurePage, 'evaluation');
  await app.handle('', { name: 'tab' });
  assert.equal(app.featurePage, 'classroom');
  assert.match(app.render(), /上课/);
  await app.handle('', { name: 'return' });
  assert.match(app.message, /按 y 确认/);
  await app.handle('y');
  assert.equal(app.features.classroomInfo.lesson_id, 99);
  assert.equal(app.features.classroomWorkspace.info.class_name, '一班');
  assert.match(app.render(), /课堂 ID 99/);
  await app.handle('r');
  assert.equal(app.features.onlineStudents.length, 1);
  assert.match(app.render(), /测试学生/);
  assert.deepEqual(calls.map(call => call.path), [
    '/tea/test/common/class/list/',
    '/tea/study/new/class/list/v2/',
    '/tea/test/classroom/class/list/',
    '/tea/test/classroom/lesson/info/',
    '/tea/test/classroom/index/',
    '/tea/test/inlesson/online/stu/list/',

  ]);
  assert.deepEqual(calls[3].options.params, { class_id: 20, subject_id: 3 });
  assert.deepEqual(calls[4].options.params, { class_id: 20, subject_id: 3, lesson_id: 99, date: '2026-11-27', study_type: 1, object_id: 0, ip_ads: 'null' });
  assert.deepEqual(calls[4].options.body, { tea_client_id: 'web' });
  assert.deepEqual(calls[5].options.params, { lesson_id: 99 });
});

test('classroom start follows HAR semantics for fresh lessons (lesson_id 0)', async () => {
  const calls = [];
  const store = new DemoStore();
  store.client = { uid: '74112', request: async (path, options = {}) => {
    calls.push({ path, options });
    if (path.endsWith('/tea/info/')) return { id: 74112 };
    if (path.endsWith('/classroom/class/list/')) return { class_list: [{ class_id: 39834, class_name: '高二17班', subject_id: 20, subject_name: '思想政治' }] };
    if (path.endsWith('/classroom/lesson/info/')) return { lesson_id: 0, tea_client_id: '' };
    if (path.endsWith('/classroom/index/')) return { info: { lesson_id: 1024701, class_name: '高二17班', tea_id: 74112, online_num: 0 }, handouts_list: [], task_list: [], exam_list: [], permission: [] };
    throw new Error(path);
  } };
  store.client.uuid = '1795775992';
  const app = new App(store);
  app.live = true;
  app.features = new (require('../features').FeatureStore)(store.client);
  app.page = 'features';
  app.featurePage = 'classroom';
  await app.loadFeaturePage();
  app.render();
  const rowHit = app.hits.find(item => item.action === 'feature-row' && item.data === 0);
  await app.mouse({ action: 'click', x: rowHit.x, y: rowHit.y });
  assert.ok(app.confirmAction, 'row click should raise the start confirmation');
  await app.handle('y');
  assert.equal(app.features.classroomInfo.lesson_id, 1024701, 'workspace info supplies the real lesson id');
  const init = calls.find(call => call.path.endsWith('/classroom/index/'));
  assert.ok(init, 'classroom/index call missing');
  assert.equal(init.options.params.lesson_id, 0);
  assert.equal(init.options.params.study_type, 0);
  assert.match(init.options.params.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(init.options.body, { tea_client_id: 'GID_GXKT@@@d=1795775992&&u=74112&&d_type=5' });
});

test('single score requires confirmation and supports cancel', () => {
  const app = new App(new DemoStore());
  keys(app, '+');
  assert.deepEqual(app.students[0].scores, {});
  keys(app, 'n');
  assert.equal(app.store.records.length, 0);
  keys(app, '+', 'y');
  assert.equal(app.students[0].scores.语文, 1);
});

test('batch scores and subjects remain isolated', () => {
  const app = new App(new DemoStore());
  keys(app, ' ', 'j', ' ', '3', 'y');
  assert.deepEqual(app.students.map(s => s.scores.语文 || 0), [3, 3, 0, 0, 0, 0]);
  keys(app, { name: 'tab' }, 'a', '-', 'y');
  assert.equal(app.students[0].scores.数学, -1);
  assert.equal(app.students[0].scores.语文, 3);
});

test('class switch clears selection and preserves independent scores', () => {
  const app = new App(new DemoStore());
  keys(app, 'a', 'c');
  assert.equal(app.selected.size, 0);
  keys(app, '+', 'y', 'c');
  assert.deepEqual(app.students[0].scores, {});
});

test('custom values, invalid input, backspace and escape', () => {
  const app = new App(new DemoStore());
  keys(app, 's', '-', '1', '2', { name: 'return' }, 'y');
  assert.equal(app.students[0].scores.语文, -12);
  keys(app, 's', '0', { name: 'return' });
  assert.equal(app.pending, null);
  assert.match(app.message, /非零整数/);
  keys(app, 's', '1', { name: 'backspace' });
  assert.equal(app.input, '');
  keys(app, { name: 'escape' });
  assert.equal(app.input, null);
});

test('history is read only and filters class and subject', () => {
  const app = new App(new DemoStore());
  keys(app, 'h', '+', 's');
  assert.equal(app.pending, null);
  assert.equal(app.input, null);
  assert.match(app.render(), /暂无记录/);
  keys(app, 'h', '+', 'y', 'h');
  assert.match(app.render(), /共 1 条/);
  keys(app, { name: 'tab' });
  assert.match(app.render(), /暂无记录/);
});

test('invalid store operations leave no partial updates', () => {
  const store = new DemoStore();
  for (const [ids, delta] of [[[], 1], [[1001, 9999], 1], [[1001], 0], [[1001], 1000], [[1001], true]]) {
    assert.throws(() => store.apply('七年级一班', '语文', new Set(ids), delta));
  }
  assert.equal(store.records.length, 0);
  assert.deepEqual(store.classes.get('七年级一班')[0].scores, {});
});

test('Chinese clipping and small terminals', () => {
  assert.equal(clip('中文abc', 5), '中文a');
  assert.match(new App(new DemoStore()).render(50, 15), /请将终端放大/);
});

test('confirmation locks targets until submitted', () => {
  const app = new App(new DemoStore());
  keys(app, '+', 'c', { name: 'tab' }, 'j', 'y');
  assert.equal(app.className, '七年级一班');
  assert.equal(app.subject, '语文');
  assert.equal(app.students[0].scores.语文, 1);
  assert.equal(app.handle('', { ctrl: true, name: 'c' }), false);
});

test('Blora sidebar breakpoint and light theme', () => {
  const app = new App(new DemoStore());
  const sidebar = app.render(100, 30);
  assert.match(sidebar, /✦ 5G 课堂/);
  assert.match(sidebar, /学生评分/);
  assert.doesNotMatch(sidebar, /学生名册/);
  assert.doesNotMatch(app.render(80, 24), /✦ 5G 课堂/);
  keys(app, 't');
  assert.equal(app.theme, 'light');
  assert.match(app.render(), /Coral light/);
});

test('confirmation dialog displays all selected names at minimum size', () => {
  const app = new App(new DemoStore());
  keys(app, 'a', '3');
  const output = app.render(64, 22).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(output, /确认评分/);
  for (const student of app.students) assert.ok(output.includes(student.name));
  keys(app, 'c', 't', 'h');
  assert.equal(app.theme, 'dark');
  assert.equal(app.history, false);
});

test('frames stay within terminal bounds across sizes and modal states', () => {
  for (const [width, height] of [[64, 22], [80, 24], [100, 30], [140, 40]]) {
    const app = new App(new DemoStore());
    for (const action of [[], ['a', '+'], ['n', 's'], [{ name: 'escape' }, 'h'], ['t']]) {
      keys(app, ...action);
      const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
      assert.equal(lines.length, height - 1);
      for (const line of lines) assert.equal(clip(line, width - 1), line);
    }
  }
});

test('AI assistant attachments require upload and parse confirmation and stay within terminal bounds', async () => {
  const store = new RealStore({ request: async () => { throw new Error('network must not be called'); } });
  const app = new App(store);
  app.page = 'browse'; app.browsePage = 'ai-assistants';
  const calls = [];
  app.features = new FeatureStore({ request: async (route, options) => { calls.push({ route, options }); return { md_content: 'parsed lesson text' }; } });
  app.assistantHistoryView = {
    assistant: { assistant_id: 8, assistant_name: '通用助手' }, messages: [], compose: true, chatId: 0,
    scroll: 0, running: false, completed: false, saved: false, resources: [], resourceIndex: 0,
  };
  await app.handle('f');
  for (const char of '/tmp/lesson.pdf') await app.handle(char);
  await app.handle('', { name: 'return' });
  assert.equal(calls.length, 0);
  await app.handle('n');
  assert.equal(calls.length, 0);
  await app.handle('f');
  for (const char of '/tmp/lesson.pdf') await app.handle(char);
  await app.handle('', { name: 'return' });
  app.features.uploadAiAttachmentFile = async file => ({ id: 'a1', name: file.split('/').at(-1), fileType: 'pdf', file_url: 'https://file.5gzhike.com/a.pdf', extract_text: '', uploadFail: false });
  await app.handle('y');
  assert.equal(app.assistantHistoryView.resources.length, 1);
  await app.handle('p');
  assert.equal(app.confirmAction.type, 'assistant-attachment-parse');
  await app.handle('y');
  assert.equal(calls[0].route, '/public/file_parse_ocr/');
  assert.equal(calls[0].options.body.file_url, 'https://file.5gzhike.com/a.pdf');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    for (const line of lines) assert.equal(clip(line, width - 1), line);
  }
});

test('AI teaching tool uses confirmed dedicated forms and stays within terminal bounds', async () => {
  const calls = [];
  const store = new DemoStore();
  store.client = { request: async (path, options = {}) => { calls.push({ path, options }); return { chat_id: 71, html: 'https://tools.example.edu/generated/71' }; } };
  const app = new App(store);
  app.live = true;
  app.page = 'browse';
  app.browsePage = 'ai-assistants';
  app.features = new FeatureStore(store.client);
  app.handle('T');
  for (const size of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(...size);
    assert.match(frame, /单词 PK/);
    assert.ok(frame.split('\n').length <= size[1]);
  }
  await app.handle('', { name: 'return' });
  app.teachingToolView.pairs = [['book', '书'], ['pen', '笔'], ['desk', '桌子']];
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'return' });
  assert.equal(calls.length, 0, 'generation needs explicit confirmation');
  assert.match(app.message, /按 y 生成/);
  await app.handle('y');
  assert.equal(calls[0].path, '/tea/test/AI/make_tool/');
  assert.deepEqual(calls[0].options.body, { assistant_id: 45, q_list: [], ans_list: [], rule: '', en: ['book', 'pen', 'desk'], cn: ['书', '笔', '桌子'] });
  assert.equal(app.teachingToolView.result.chatId, 71);
  assert.match(app.render(64, 20), /o安全外开/);
});

test('AI assistant directory G opens current textbook graph instead of roster tools', async () => {
  const store = new DemoStore();
  store.client = { request: async path => path === '/tea/test/teaching/tea/info/' ? { tea_name: '测试教师' } : path === '/book/graph/' ? { graph_list: [{ k_id: 11, name: '函数', is_node: true, children: [] }] } : { stage_id: 2 } };
  const app = new App(store);
  app.live = true;
  app.page = 'browse';
  app.browsePage = 'ai-assistants';
  app.features = new FeatureStore(store.client);
  app.features.stageId = 2;
  app.features.teacherInfo = { tea_name: '测试教师' };
  app.features.currentCatalog = { subject_id: 3, press_id: 8, grade_id: 9, volume_id: 6, catalog_id: 7 };
  await app.handle('G');
  assert.equal(app.rosterTool, null);
  assert.equal(app.aiBookGraphView.nodes[0].name, '函数');
  assert.match(app.render(64, 20), /当前教材知识图谱/);
  await app.handle('', { name: 'escape' });
  assert.equal(app.aiBookGraphView, null);
});
