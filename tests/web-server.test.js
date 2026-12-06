'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createWebServer } = require('../web/server');

const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());

function upstream({ existingSheet = null, mutateSheet = null } = {}) {
  const requests = [];
  let workspaceCalls = 0;
  let savedSheet = existingSheet ? JSON.parse(JSON.stringify(existingSheet)) : null;
  let gradedPush = false, deletedPush = 0;
  const fetchImpl = async (url, options = {}) => {
    if (!(url instanceof URL)) url = new URL(String(url));
    const path = url.pathname;
    if (url.host.endsWith('.aliyuncs.com')) {
      if (options.method === 'POST' && url.searchParams.has('uploads')) return { ok: true, text: async () => '<InitiateMultipartUploadResult><UploadId>UP-LOAD-1</UploadId></InitiateMultipartUploadResult>' };
      if (options.method === 'PUT') return { ok: true, headers: { get: () => '"0123456789abcdef0123456789abcdef"' } };
      if (options.method === 'POST') return { ok: true, text: async () => '<CompleteMultipartUploadResult><ETag>x</ETag></CompleteMultipartUploadResult>' };
      if (options.method === 'DELETE') return { ok: true, text: async () => '' };
      return { ok: false };
    }
    requests.push({ url, options });
    let data;
    switch (path) {
      case '/base/account/auth/': data = { uid: 71, sessionid: 'test-session' }; break;
      case '/base/account/check/': data = { status: 1 }; break;
      case '/tea/test/teaching/tea/info/': data = { id: 10, tea_name: '接入测试教师' }; break;
      case '/tea/test/common/class/list/': data = { class_list: [{ id: 20, grade_name: '七年级', name: '一班', subject_list: [{ id: 3, name: '数学' }, { id: 4, name: '语文' }] }] }; break;
      case '/tea/test/common/get_class_subject/': data = [{ id: 3, name: '数学' }, { id: 4, name: '语文' }]; break;
      case '/tea/study/new/class/list/v2/': data = { class_list: [{ class_id: 20, class_name: '七年级一班', grade_name: '七年级', subject_id: 3, subject_name: '数学' }] }; break;
      case '/tea/test/classroom/class/list/': data = { class_list: [{ class_id: 20, class_name: '七年级一班', subject_id: 3, subject_name: '数学', lesson_id: 0, date: today, study_type: 0, object_id: 0, ip_ads: 'null' }] }; break;
      case '/tea/test/classroom/lesson/info/': data = { lesson_id: 0, tea_client_id: '', date: today, study_type: 0, object_id: 0, ip_ads: 'null' }; break;
      case '/tea/test/classroom/index/':
        workspaceCalls += 1;
        data = {
          info: { lesson_id: 1024701, class_id: 20, class_name: '七年级一班', date_time: today, stu_list: [{ stu_id: 100, stu_name: '测试学生', online_status: 1 }] },
          handouts_list: [{ object_id: 900, name: '下载测试讲义', book_name: '七年级上册' }], task_list: [], exam_list: [], permission: [],
        };
        break;
      case '/tea/test/common/rank/list/': data = { rank_list: [{ id: 100, name: '测试学生', score: 1 }] }; break;
      case '/tea/test/common/rank/detail/': data = {}; break;
      case '/tea/test/common/grade/submit/': data = {}; break;
      case '/tea/test/teaching/create/update/task/info/': data = { tea_task_id: 500001 }; break;
      case '/tea/stage/': data = { stage_id: 2 }; break;
      case '/exam/common/info/': data = { grade_list: [{ id: 7, name: '七年级' }], subject_list: [{ id: 2, name: '数学' }, { id: 3, name: '语文' }] }; break;
      case '/exam/exam_paper/list/': data = { cur_page: Number(url.searchParams.get('cur_page')) || 1, total_page: 1, exam_paper_list: [{ id: 52, name: '阶段考试', grade_id: 7, grade_name: '七年级', subject_ids: [2], subject_names: ['数学'], start_date: '2026-12-10', end_date: '2026-12-12' }] }; break;
      case '/exam/exam_paper/save/': data = ''; break;
      case '/exam/exam_paper/detail/': data = [{ exam_id: 52, exam_subject_id: 96, subject_id: 2, subject_name: '数学', start_time: '2026-12-10 09:00:00', end_time: '2026-12-10 10:00:00', paper_status: 'done' }]; break;
      case '/exam/exam_paper/time/set/': data = ''; break;
      case '/tea/test/classroom/get/handouts/info/': data = { object_id: 900, name: '下载测试讲义', q_list: [{ resource_type: 2, q_id: 1, file_name: '课堂课件.pptx', file_url: 'https://file.5gzhike.com/private/lesson.pptx' }] }; break;
      case '/exam/my_paper/list/': data = { cur_page: Number(url.searchParams.get('page')) || 1, total_page: 1, paper_list: [{ exam_id: 61, exam_subject_id: 71, paper_id: 81, status: 'papering', exam_name: '阶段组卷', subject_name: '数学', grade_name: '七年级' }] }; break;
      case '/exam/my_paper/preview/': data = { data: { paper_id: 81, exam_subject_id: 71, name: '期末试卷', subtitle: '', input_cols: '', notices: '', base_config: { group_type: 'easy_hard', title: 1, subtitle: 0, line: 0, secrecy: 0, paper_info: 1, stu_input: 0, score: 0, notice: 0, ques_desc: 1, ques_score: 0 }, questions: [{ group_no: 1, group_name: '选择题', q_list: [{ q_id: 671, q_type_id: 11, content: '题干', ask_list: [{ ask_id: 672, display: 1, score: 3, options: [{ option: 'A', content: '选项', is_right: 1 }] }] }] }] } }; break;
      case '/exam/my_paper/answersheet/': data = savedSheet
        ? { paper_id: 81, exam_subject_id: 71, ...(mutateSheet ? mutateSheet(JSON.parse(JSON.stringify(savedSheet))) : savedSheet) }
        : { paper_id: 81, exam_subject_id: 71, base_config: { title: '数学答题卡', paper: 'A4', columns: 2 }, html_config: { signature: 'old', source: [] }, point: [] };
        break;
      case '/exam/my_paper/make_paper/': data = { paper_id: 81 }; break;
      case '/exam/my_paper/submit_sheet/': savedSheet = JSON.parse(JSON.stringify(JSON.parse(options.body))); data = ''; break;
      case '/tea/test/teaching/book/': data = [{ id: 91, stage_id: 2, subject_id: 2, subject_name: '数学', grade_id: 7, grade_name: '七年级', press_id: 3, press_name: '人教版', volume_id: 4, volume_name: '上册', book_name: '数学七年级上册' }]; break;
      case '/tea/test/teaching/book/catalog/': data = { catalog_list: [{ id: 501, name: '第一章', is_node: 0, level: 1 }] }; break;
      case '/exam/my_paper/finished/': data = ''; break;
      case '/exam/my_task/list/': data = { data: [{ model: 'ai', correct_status: 'processing', paper_id: 52, exam_name: '期末阅卷', subject_name: '数学', q_list: [] }] }; break;
      case '/exam/my_task/q_list/': data = [{ q_id: 7, q_no: 2, q_type_name: '填空题', need_num: 1, finished_num: 0, q_info: { q_id: 7, score: 5, content: '计算', ask_list: [{ ask_id: 8, score: 5, content: '结果' }] } }]; break;
      case '/exam/my_task/detail/': data = [{ paper_id: 52, q_id: 7, response_id: 91, stu_id: 95, ask_scores: [null], answer_img: 'marks/a.png' }]; break;
      case '/exam/my_task/submit_batch/': data = { success_num: 1, changed_num: 1, fail_list: [] }; break;
      case '/tea/test/v2/get_handout_cls/': data = { cls_info: [{ id: 20, name: '一班', grade_name: '七年级' }, { id: 21, name: '七年级二班', grade_name: '七年级' }] }; break;
      case '/tea/test/v2/handout/result/get_handout_lesson/': data = [{ lesson_id: 11, title: '第 1 课', date: '2026-12-01' }, { lesson_id: 12, title: '第 2 课', date: '2026-12-03' }]; break;
      case '/tea/test/v2/handout/result/stu/': data = { stu_list: [{ stu_id: 100, stu_name: '测试学生', score: 80, q_all_num: 5, wrong_num: 1 }, { stu_id: 101, stu_name: '未答学生', score: 0, q_all_num: 0, wrong_num: 0 }], summary: { average_score: 40 } }; break;
      case '/tea/test/v2/handout/result/stu/detail/': data = { q_list: [{ q_no: 1, content: '<p>题干</p>', score: 3, ask_list: [{ ask_no: 1, content: '小问', answer: 'A', score: 3, ask_score: 3, answer_img: 'https://file.5gzhike.com/private/answer.png?signature=secret', other_url: 'http://127.0.0.1/internal', page_url: 'https://file.5gzhike.com/private/page.html' }] }] }; break;
      case '/tea/test/v2/handout/result/question/list/': data = { q_list: [{ q_no: 1, content: '题干', right_percent: 80 }, { q_no: 2, content: '题干二', right_percent: 60 }] }; break;
      case '/tea/test/v2/handout/result/knowledge/detail/': data = { k_list: [{ k_name: '知识点', right_percent: 70, q_list: [{ q_no: 1, right_percent: 80 }] }] }; break;
      case '/tea/test/v2/handout/graph/area/': data = { rate_list: [{ name: '0-60', num: 2, rate: 50 }, { name: '60-100', num: 2, rate: 50 }] }; break;
      case '/tea/test/teaching/user/current/catalog/': data = { id: 91, book_id: 91, book_name: '数学七年级上册', subject_id: 2, grade_id: 7 }; break;
      case '/public/get_oss_token/': data = {}; break;
      case '/rs/get_book_knowledge_score/': data = { k_list: [
        { id: 11, name: '第一单元', level: 1, type: 0, score_list: [{ class_id: 20, score: 82 }, { class_id: 21, score: '' }, { score: 82 }] },
        { id: 111, name: '有理数', level: 2, type: 1, score_list: [{ class_id: 20, score: 95 }, { class_id: 21, score: '' }, { score: 95 }] },
      ], cls_list: [{ id: 20, name: '一班', grade_name: '七年级', type: 1 }, { id: 21, name: '虚拟班', grade_name: '七年级', type: 2 }] }; break;
      case '/rs/intel_push/': data = { push_id: 9001 }; break;
      case '/tea/test/v2/push/list/': data = { count: 2, num_pages: 1, cur_page: 1, per_page: 5, push_list: [
        { id: 9001, object_id: 501, obj_name: '第一单元个性练习', push_type: 301, push_time: 1764201600, stu_num: 1, total_num: 2, can_remind: 1, correct_status: 0, push_stu_list: ['七年级一班'] },
        { id: 9002, object_id: 502, obj_name: '第二单元作业', push_type: 102, push_time: 1764115200, stu_num: 1, total_num: 2, can_remind: null, correct_status: 1, push_stu_list: ['七年级一班'] },
      ].filter(row => row.id !== deletedPush) }; break;
      case '/tea/test/teaching/object/class/list/': data = [{ id: 20, name: '一班', grade_name: '七年级', object_id: 700 }]; break;
      case '/tea/test/teaching/object/result/': data = { name: '第一单元个性练习', average_score: 86, stu_list: [{ stu_id: 100, stu_name: '测试学生', score: 92, q_all_num: 10, wrong_num: 1, half_num: 0, obj_id: 7001 }, { stu_id: 101, stu_name: '未答学生', score: 0, q_all_num: 0, obj_id: 0 }] }; break;
      case '/tea/test/teaching/object/stu/detail/': data = { q_list: [{ q_no: 1, q_type_name: '单选题', content: '<p>题干</p>', option_list: [{ option: 'A', content: '选项', is_right: 1 }], ask_list: [{ ask_no: 1, answer: ['A'], rightAnswer: ['A'], parse: '解析', result: 1, correction_status: 1, rate: 100 }] }] }; break;
      case '/tea/test/v2/push/correct/list/': data = { name: '第二单元作业', correct_status: 1, q_list: [{ q_id: 88, q_no: 1, q_type_name: '简答题', ask_list: [{ ask_id: 881, ask_no: 1, correction_status: 0 }] }] }; break;
      case '/tea/test/v2/push/correct/question/': data = { q_no: 1, q_type_name: '简答题', content: '<p>题干</p>', ask_list: [{ ask_id: 881, ask_no: 1, ask_score: 5, right_answer: ['答案'], stu_list: [{ stu_id: 100, stu_name: '测试学生', correct_status: gradedPush ? 1 : 0, current_status: gradedPush ? 3 : 1, result: gradedPush ? 1 : 0, answer: ['实践'], answer_new: [], test_id: 11, test_detail_id: 12, task_detail_id: 13 }] }] }; break;
      case '/tea/test/v2/push/correct/submit/': gradedPush = true; data = {}; break;
      case '/tea/test/personalise_reminder/': data = {}; break;
      case '/tea/test/v2/del/personalise/': deletedPush = Number(url.searchParams.get('per_id')); data = {}; break;
      case '/tea/test/common/school/grade/list/': data = { grade_list: [{ id: 7, name: '七年级', stage_id: 2 }] }; break;
      case '/tea/test/common/school/subject/list/': data = { subject_list: [{ stage_id: 2, subject_list: [{ id: 3, name: '数学' }] }] }; break;
      case '/tea/recorded-course/video/list/': data = { video_list: [], total: 0, my_video_count: 0, my_transcoding_count: 0 }; break;
      case '/tea/recorded-course/video/create/':
        data = { video_id: 9100, task_id: 6100, object_key: 'recorded/9100/lesson.mp4', part_size: 64, status: 0, progress: 0, checkpoint: null };
        break;
      case '/tea/recorded-course/video/oss/credentials/':
        data = { endpoint: 'oss-cn-beijing.aliyuncs.com', bucket: 'gxketang', accessKeyId: 'AK', accessKeySecret: 'SK', stsToken: 'TOKEN', object_key: 'recorded/9100/lesson.mp4', video_id: 9100, part_size: 64, progress: 0, status: 0, checkpoint: null };
        break;
      case '/tea/recorded-course/video/upload/status/': data = ''; break;
      case '/tea/recorded-course/video/delete/': data = ''; break;
      case '/tea/test/teaching/book_all/': data = [{ id: 91, stage_id: 2, subject_id: 2, subject_name: '数学', grade_id: 7, grade_name: '七年级', press_id: 3, press_name: '人教版', volume_id: 4, volume_name: '上册', book_name: '数学七年级上册' }]; break;
      case '/private/answer.png': return new Response(Buffer.from('89504e470d0a1a0a', 'hex'), { headers: { 'content-type': 'image/png' } });
      case '/private/page.html': return new Response('<b>x</b>', { headers: { 'content-type': 'text/html' } });
      default: throw new Error('unexpected upstream request ' + path);
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  };
  return { requests, fetchImpl, workspaceCalls: () => workspaceCalls };
}

function memoryDesktop() {
  const entries = new Map();
  const blank = value => ({ autoStart: value?.autoStart === true, classId: Number(value?.classId) || 0, subjectId: Number(value?.subjectId) || 0, office: ['system', 'powerpoint', 'wps', 'internal'].includes(value?.office) ? value.office : 'system' });
  const zeroPrefs = () => blank(null);
  return {
    token: 'desktop-test-token',
    accounts: {
      async load() {},
      list: () => [...entries.values()].filter(e => e.id !== '__device__').map(({ id, name }) => ({ id, name })),
      lookup: id => id === '__device__' ? undefined : entries.get(id),
      get: id => blank(entries.get(id)?.prefs),
      device: () => ({ classId: Number(entries.get('__device__')?.classId) || 0 }),
      async setDevice(value) { entries.set('__device__', { classId: blank(value).classId }); return { classId: blank(value).classId }; },
      async remember(a) {
        const existing = entries.get(a.key);
        entries.set(a.key, { ...(existing || {}), id: a.key, name: a.store.user, uid: a.client.uid, sessionid: a.client.sessionid, uuid: a.client.uuid, prefs: blank(existing?.prefs?.classId ? existing.prefs : { ...existing?.prefs, classId: Number(entries.get('__device__')?.classId) || 0 }) });
      },
      async set(id, value) { const entry = entries.get(id); if (!entry) throw new Error('missing account'); entry.prefs = blank(value); return entry.prefs; },
      async forget(id) { entries.delete(id); },
    },
  };
}

async function listen(t, { desktop = null, fetchImpl = upstream().fetchImpl, assetDir, uploadDir } = {}) {
  const server = createWebServer({ origin: null, desktop, fetchImpl, assetDir, uploadDir, log: () => {} });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

async function request(base, path, { method = 'GET', body, cookie = '', headers = {} } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      Origin: base,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const raw = await response.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  return { response, data };
}

function cookieFrom(response) {
  const value = response.headers.getSetCookie?.()[0] || response.headers.get('set-cookie');
  assert.ok(value, 'session response did not set a cookie');
  return value.split(';')[0];
}

async function login(base, extras = {}, account = { username:'13800000000', password:'test-only' }) {
  const first = await request(base, '/api/session', { headers: extras });
  const cookie = cookieFrom(first.response);
  const signed = await request(base, '/api/auth/login', {
    method: 'POST', cookie,
    headers: { 'X-Classroom-Confirm': 'yes', ...extras },
    body: { mode: 'password', ...account },
  });
  assert.equal(signed.response.status, 200, JSON.stringify(signed.data));
  return { cookie, session: signed.data };
}

test('health check answers without a session and sets no session cookie', async t => {
  const base = await listen(t);
  const health = await request(base, '/api/health');
  assert.equal(health.response.status, 200);
  assert.equal(health.data.status, 'ok');
  assert.match(health.data.time, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(health.response.headers.get('set-cookie'), null);
});

test('web server creates an isolated anonymous session and requires same-origin confirmation', async t => {
  const base = await listen(t);
  const first = await request(base, '/api/session');
  assert.equal(first.response.status, 200);
  assert.match(first.response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal(first.data.account, null);
  const cookie = cookieFrom(first.response);
  const unconfirmed = await request(base, '/api/auth/login', { method: 'POST', cookie, body: { mode: 'password', username: '13800000000', password: 'test-only' } });
  assert.equal(unconfirmed.response.status, 409);
  const crossSite = await request(base, '/api/auth/login', {
    method: 'POST', cookie, headers: { Origin: 'https://attacker.invalid' },
    body: { mode: 'session', uid: '71', sessionid: 'test-session' },
  });
  assert.equal(crossSite.response.status, 403);
});

test('desktop QR scan cannot let an older generation replace a newly selected account', async t => {
  let polls = 0;
  const f = upstream();
  const fetchImpl = async (url, options) => {
    if (url.pathname === '/tea/account/auth/scan/code/check/') {
      polls += 1;
      return { ok: true, json: async () => ({ response: 'ok', data: { uid: 71, sessionid: 'scanned-' + polls, uuid: 'scan-device' } }) };
    }
    return f.fetchImpl(url, options);
  };
  const base = await listen(t, { desktop: memoryDesktop(), fetchImpl });
  const desktopHeaders = { 'X-Fiveg-Desktop': 'desktop-test-token' };
  const first = await request(base, '/api/session', { headers: desktopHeaders });
  const cookie = cookieFrom(first.response);
  const confirmed = { 'X-Fiveg-Desktop': 'desktop-test-token', 'X-Classroom-Confirm': 'yes' };
  const oldScan = await request(base, '/api/auth/scan', { method: 'POST', cookie, headers: confirmed, body: {} });
  const replacement = await request(base, '/api/auth/scan', { method: 'POST', cookie, headers: confirmed, body: {} });
  assert.notEqual(oldScan.data.generation, replacement.data.generation);
  const stale = await request(base, '/api/auth/scan-poll', { method: 'POST', cookie, headers: confirmed, body: { generation: oldScan.data.generation } });
  assert.deepEqual(stale.data, { pending: true });
  assert.equal(polls, 0);
  const accepted = await request(base, '/api/auth/scan-poll', { method: 'POST', cookie, headers: confirmed, body: { generation: replacement.data.generation } });
  assert.equal(accepted.response.status, 200);
  assert.equal(accepted.data.account.id, '10:71');
  assert.equal(accepted.data.accounts.length, 1);
});

test('default class options use the classroom endpoint and preferences are scoped to the desktop account', async t => {
  const f = upstream(), desktop = memoryDesktop();
  const base = await listen(t, { desktop, fetchImpl: f.fetchImpl });
  const { cookie } = await login(base, { 'X-Fiveg-Desktop': 'desktop-test-token' });
  const desktopHeaders = { 'X-Fiveg-Desktop': 'desktop-test-token' };
  const options = await request(base, '/api/desktop/classroom-options', { cookie, headers: desktopHeaders });
  assert.equal(options.response.status, 200, JSON.stringify(options.data));
  assert.deepEqual(options.data, [{ classId: 20, className: '七年级一班', subjectId: 3, subjectName: '数学', lessonId: 0, date: today, studyType: 0, objectId: 0, ipAds: 'null', teaClientId: '' }]);
  assert.ok(f.requests.some(c => c.url.pathname === '/tea/test/classroom/class/list/'));
  const saved = await request(base, '/api/auth/preferences', {
    method: 'POST', cookie, headers: desktopHeaders,
    body: { autoStart: true, classId: 20, subjectId: 3, office: 'wps' },
  });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
  assert.deepEqual(saved.data.desktop.prefs, { autoStart: true, classId: 20, subjectId: 3, office: 'wps' });
  assert.equal(desktop.accounts.lookup('10:71').prefs.office, 'wps');
});

test('start-default restores an existing lesson without opening another classroom', async t => {
  const f = upstream(), desktop = memoryDesktop();
  const base = await listen(t, { desktop, fetchImpl: f.fetchImpl });
  const { cookie } = await login(base, { 'X-Fiveg-Desktop': 'desktop-test-token' });
  const headers = { 'X-Fiveg-Desktop': 'desktop-test-token', 'X-Classroom-Confirm': 'yes' };
  const noPrefs = await request(base, '/api/auth/start-default', { method: 'POST', cookie, headers, body: {} });
  assert.equal(noPrefs.response.status, 409);
  await request(base, '/api/auth/preferences', { method: 'POST', cookie, headers, body: { autoStart: true, classId: 20, subjectId: 3, office: 'system' } });
  const opened = await request(base, '/api/auth/start-default', { method: 'POST', cookie, headers, body: {} });
  assert.equal(opened.response.status, 200, JSON.stringify(opened.data));
  assert.equal(opened.data.lesson.info.id, 1024701);
  assert.equal(f.workspaceCalls(), 1);
  const restored = await request(base, '/api/auth/start-default', { method: 'POST', cookie, headers, body: {} });
  assert.equal(restored.response.status, 200);
  assert.equal(restored.data.lesson.info.id, 1024701);
  assert.equal(f.workspaceCalls(), 1);
});

test('desktop preferences follow the selected account across switches', async t => {
  const f = upstream(), desktop = memoryDesktop();
  const base = await listen(t, { desktop, fetchImpl: f.fetchImpl });
  const { cookie } = await login(base, { 'X-Fiveg-Desktop': 'desktop-test-token' });
  const headers = { 'X-Fiveg-Desktop': 'desktop-test-token', 'X-Classroom-Confirm': 'yes' };
  await request(base, '/api/auth/preferences', { method: 'POST', cookie, headers, body: { autoStart: true, classId: 20, subjectId: 3, office: 'wps' } });
  const { session: second } = await login(base, { 'X-Fiveg-Desktop': 'desktop-test-token' }, { username:'13900000000', password:'test-only' });
  assert.equal(second.account.id, '10:71');
  await desktop.accounts.remember({ key:'10:72', store:{ user:'第二教师' }, client:{ uid:72, sessionid:'second', uuid:'second-device', expired:false } });
  await desktop.accounts.set('10:72', { autoStart:false, classId:0, subjectId:0, office:'internal' });
  const selected = await request(base, '/api/auth/select', { method: 'POST', cookie, headers, body: { id: '10:71' } });
  assert.equal(selected.response.status, 200, JSON.stringify(selected.data));
  assert.equal(selected.data.account.id, '10:71');
  assert.equal(selected.data.desktop.prefs.office, 'wps');
  assert.equal(selected.data.lesson.info.id, 1024701);
  assert.equal(f.workspaceCalls(), 1);
});

test('failed automatic start leaves the current account selected', async t => {
  const f = upstream(), desktop = memoryDesktop();
  const base = await listen(t, { desktop, fetchImpl: f.fetchImpl });
  const headers = { 'X-Fiveg-Desktop': 'desktop-test-token', 'X-Classroom-Confirm': 'yes' };
  const { cookie } = await login(base, { 'X-Fiveg-Desktop': 'desktop-test-token' });
  await desktop.accounts.set('10:71', { autoStart:true, classId:0, subjectId:0, office:'system' });
  const failed = await request(base, '/api/auth/select', { method:'POST', cookie, headers, body:{ id:'10:71' } });
  assert.equal(failed.response.status, 409);
  const current = await request(base, '/api/session', { cookie, headers });
  assert.equal(current.data.account.id, '10:71');
  assert.equal(current.data.account.name, '接入测试教师');
});

test('POST writes require account and current revision while GET reads do not', async t => {
  const f = upstream();
  const base = await listen(t, { fetchImpl: f.fetchImpl });
  const { cookie, session } = await login(base);
  const read = await request(base, '/api/workbench/score-list', {
    method: 'POST', cookie,
    body: { classId: 20, subjectId: 3 },
  });
  assert.equal(read.response.status, 409);
  const write = await request(base, '/api/workbench/score-add', {
    method: 'POST', cookie,
    headers: { 'X-Classroom-Account': session.account.id, 'X-Classroom-Revision': String(session.revision), 'X-Classroom-Confirm': 'yes' },
    body: { classId: 20, subjectId: 3, selected: [100], delta: 1, type: 'student' },
  });
  assert.equal(write.response.status, 200, JSON.stringify(write.data));
});

test('parameterized web reads require the current account header while session reads do not', async t => {
  const f = upstream();
  const base = await listen(t, { fetchImpl: f.fetchImpl });
  const { cookie, session } = await login(base);
  const missing = await request(base, '/api/workbench/handout-result-classes', { method: 'POST', cookie, body: { id: 55 } });
  assert.equal(missing.response.status, 409);
  assert.match(missing.data.error, /账号/);
  const stale = await request(base, '/api/workbench/handout-result-classes', { method: 'POST', cookie, headers: { 'X-Classroom-Account': '10:999' }, body: { id: 55 } });
  assert.equal(stale.response.status, 409);
  const ok = await request(base, '/api/workbench/handout-result-classes', { method: 'POST', cookie, headers: { 'X-Classroom-Account': session.account.id }, body: { id: 55 } });
  assert.equal(ok.response.status, 200, JSON.stringify(ok.data));
  const sessionRead = await request(base, '/api/session', { cookie });
  assert.equal(sessionRead.response.status, 200);
});

test('object editor writes require confirmation, the current revision and lock unknown results in place', async t => {
  const f = upstream();
  let fail = false;
  f.fetchImpl = (original => async (url, options) => {
    if (url.pathname === '/tea/test/teaching/create/update/task/info/') {
      if (fail) return { ok: false, status: 500, json: async () => ({ response: 'error', message: 'network stopped' }) };
    }
    return original(url, options);
  })(f.fetchImpl);
  const base = await listen(t, { fetchImpl: f.fetchImpl });
  const { cookie, session } = await login(base);
  const body = { name:'编辑器测试', catalogId:7, startTime:'2026-12-04 08:00', endTime:'2026-12-04 20:00', clsIds:[20], resources:[{ resource_id:1, resource_type:1, ask_list:[{ ask_id:2, score:1 }] }] };
  const headers = { 'X-Classroom-Account':session.account.id, 'X-Classroom-Revision':String(session.revision) };
  const unconfirmed = await request(base, '/api/workbench/task-editor-save', { method:'POST', cookie, headers, body });
  assert.equal(unconfirmed.response.status, 409);
  const stale = await request(base, '/api/workbench/task-editor-save', { method:'POST', cookie, headers:{ ...headers, 'X-Classroom-Confirm':'yes', 'X-Classroom-Revision':String(session.revision - 1) }, body });
  assert.equal(stale.response.status, 409);
  const saved = await request(base, '/api/workbench/task-editor-save', { method:'POST', cookie, headers:{ ...headers, 'X-Classroom-Confirm':'yes' }, body });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
  const revision = saved.response.headers.get('x-classroom-revision');
  assert.notEqual(revision, String(session.revision));
  fail = true;
  const unknown = await request(base, '/api/workbench/task-editor-save', { method:'POST', cookie, headers:{ ...headers, 'X-Classroom-Confirm':'yes', 'X-Classroom-Revision':revision }, body });
  assert.notEqual(unknown.response.status, 200);
});

test('current exam creation consumes its server snapshot and enforces confirmation revision and one-time use', async t => {
  const f = upstream();
  let fail = false;
  f.fetchImpl = (original => async (url, options) => {
    if (url.pathname === '/exam/exam_paper/save/') {
      if (fail) throw new Error('network interrupted');
      f.requests.push({ url, options });
      return { ok: true, json: async () => ({ response: 'ok', data: '' }) };
    }
    return original(url, options);
  })(f.fetchImpl);
  const base = await listen(t, { fetchImpl: f.fetchImpl });
  const { cookie, session } = await login(base);
  const headers = { 'X-Classroom-Account': session.account.id, 'X-Classroom-Revision': String(session.revision), 'X-Classroom-Confirm': 'yes' };
  const options = await request(base, '/api/exam/current-exam-options', { cookie });
  assert.equal(options.response.status, 200, JSON.stringify(options.data));
  assert.ok(options.data.source);
  assert.deepEqual(options.data.subjects.map(row => row.name), ['数学', '语文']);
  const body = { source: options.data.source, name: '期末考务', gradeId: 7, type: 'finals', subjectIds: [2], startDate: '2026-12-10', endDate: '2026-12-12' };
  const unconfirmed = await request(base, '/api/exam/current-exam-create', { method: 'POST', cookie, headers: { ...headers, 'X-Classroom-Confirm': '' }, body });
  assert.equal(unconfirmed.response.status, 409);
  const saved = await request(base, '/api/exam/current-exam-create', { method: 'POST', cookie, headers, body });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
  assert.equal(f.requests.filter(call => call.url.pathname === '/exam/exam_paper/save/').length, 1);
  const replay = await request(base, '/api/exam/current-exam-create', { method: 'POST', cookie, headers: { ...headers, 'X-Classroom-Revision': saved.response.headers.get('x-classroom-revision') }, body });
  assert.equal(replay.response.status, 422);
  assert.match(replay.data.error, /选项已失效|重新打开/);

  const next = await request(base, '/api/exam/current-exam-options', { cookie });
  fail = true;
  const unknown = await request(base, '/api/exam/current-exam-create', { method: 'POST', cookie, headers: { ...headers, 'X-Classroom-Revision': replay.response.headers.get('x-classroom-revision') }, body: { ...body, source: next.data.source } });
  assert.equal(unknown.response.status, 422);
  assert.equal(unknown.data.uncertain, true);
  const revision = unknown.response.headers.get('x-classroom-revision');
  const locked = await request(base, '/api/exam/current-exam-create', { method: 'POST', cookie, headers: { ...headers, 'X-Classroom-Revision': revision }, body: { ...body, source: next.data.source } });
  assert.equal(locked.response.status, 409);
  assert.match(locked.data.error, /结果未知/);
});

test('current exam scheduling rechecks the selected exam and saves only the staged subject rows', async t => {
  const f = upstream();
  const base = await listen(t, { fetchImpl: f.fetchImpl });
  const { cookie, session } = await login(base);
  const headers = { 'X-Classroom-Account': session.account.id, 'X-Classroom-Revision': String(session.revision), 'X-Classroom-Confirm': 'yes' };
  const subjects = await request(base, '/api/exam/current-exam-subjects', { method: 'POST', cookie, headers: { ...headers, 'X-Classroom-Confirm': '' }, body: { id: 52 } });
  assert.equal(subjects.response.status, 200, JSON.stringify(subjects.data));
  assert.equal(subjects.data[0].id, 96);
  const denied = await request(base, '/api/exam/current-exam-schedule', { method: 'POST', cookie, headers: { ...headers, 'X-Classroom-Confirm': '' }, body: { id: 52, rows: [] } });
  assert.equal(denied.response.status, 409);
  const saved = await request(base, '/api/exam/current-exam-schedule', { method: 'POST', cookie, headers, body: { id: 52, rows: [{ subjectId: 96, date: '2026-12-10', start: '09:00', end: '10:00' }] } });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
  const write = f.requests.find(call => call.url.pathname === '/exam/exam_paper/time/set/');
  assert.deepEqual(JSON.parse(write.options.body), { exam_subject_list: [{ exam_subject_id: 96, exam_date: '2026-12-10', start_time: '2026-12-10 09:00:00', end_time: '2026-12-10 10:00:00' }] });
});

test('leaving a browser account removes its lesson and rejects its old account header', async t => {
  const f = upstream();
  const base = await listen(t, { fetchImpl: f.fetchImpl });
  const { cookie, session } = await login(base);
  const left = await request(base, '/api/auth/leave', { method: 'POST', cookie, body: {} });
  assert.equal(left.response.status, 200, JSON.stringify(left.data));
  assert.equal(left.data.account, null);
  assert.equal(left.data.lesson, null);
  const oldAccount = await request(base, '/api/workbench/score-list', {
    method: 'POST', cookie,
    headers: { 'X-Classroom-Account': session.account.id },
    body: { classId: 20, subjectId: 3 },
  });
  assert.equal(oldAccount.response.status, 401);
});

test('photo tool start accepts the raw PNG body and reaches the photo answer task', async t => {
  const f = upstream();
  const fetchImpl = async (url, options) => {
    if (url.pathname === '/public/get_oss_token/') return { ok: true, json: async () => ({ response: 'ok', data: { accesskeyid: 'AK', accesskeysecret: 'SK', securitytoken: 'TOKEN', endpoint: 'oss-cn-beijing.aliyuncs.com', bucket: 'gxketang', oss_cdn: 'https://file.5gzhike.com/' } }) };
    if (url.pathname === '/tea/test/inlesson/screenshot/create/') return { ok: true, json: async () => ({ response: 'ok', data: { object_id: 7176114, status: 0 } }) };
    return f.fetchImpl(url, options);
  };
  const base = await listen(t, { fetchImpl });
  const { cookie, session } = await login(base);
  const headers = { 'X-Classroom-Account': session.account.id, 'X-Classroom-Confirm': 'yes', 'X-Classroom-Revision': String(session.revision) };
  const started = await request(base, '/api/classroom/start', { method: 'POST', cookie, headers, body: { classId: 20, subjectId: 3 } });
  assert.equal(started.response.status, 200, JSON.stringify(started.data));
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from([0, 0, 0, 0])]);
  const response = await fetch(base + '/api/classroom/tool-start', {
    method: 'POST',
    headers: {
      Origin: base,
      Cookie: cookie,
      'Content-Type': 'image/png',
      'X-Classroom-Account': session.account.id,
      'X-Classroom-Confirm': 'yes',
      'X-Classroom-Revision': started.response.headers.get('x-classroom-revision'),
    },
    body: png,
  });
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  assert.equal(data.active.kind, 'photo');
  assert.equal(data.active.objectId, 7176114);
});

test('photo upload failure does not lock other classroom tools and uncertain tool failure stays scoped to tools', async t => {
  const f = upstream();
  let mode = 'oss-fail';
  const fetchImpl = async (url, options) => {
    if (url.pathname === '/public/get_oss_token/') return { ok: true, json: async () => ({ response: 'ok', data: { accesskeyid: 'AK', accesskeysecret: 'SK', securitytoken: 'TOKEN', endpoint: 'oss-cn-beijing.aliyuncs.com', bucket: 'gxketang', oss_cdn: 'https://file.5gzhike.com/' } }) };
    if (String(url).includes('gxketang.oss-cn-beijing.aliyuncs.com')) {
      if (mode === 'oss-fail') return { ok: false, status: 403, text: async () => 'Forbidden' };
      return f.fetchImpl(url, options);
    }
    if (url.pathname === '/tea/test/inlesson/screenshot/create/') {
      if (mode === 'create-uncertain') throw new Error('network timeout');
      return { ok: true, json: async () => ({ response: 'ok', data: { object_id: 7176114, status: 0 } }) };
    }
    if (url.pathname === '/tea/test/inlesson/random/roll/call/create/') return { ok: true, json: async () => ({ response: 'ok', data: { object_id: 7176115 } }) };
    if (url.pathname === '/tea/test/inlesson/tool/end/') return { ok: true, json: async () => ({ response: 'ok', data: {} }) };
    if (url.pathname === '/tea/test/inlesson/online/stu/list/') return { ok: true, json: async () => ({ response: 'ok', data: { stu_list: [{ stu_id: 101, stu_name: '学生甲', online_status: 1 }] } }) };
    if (url.pathname === '/tea/test/common/grade/submit/') return { ok: true, json: async () => ({ response: 'ok', data: {} }) };
    if (url.pathname === '/tea/test/inlesson/down/') return { ok: true, json: async () => ({ response: 'ok', data: '' }) };
    return f.fetchImpl(url, options);
  };
  const base = await listen(t, { fetchImpl });
  const { cookie, session } = await login(base);
  const headers = { 'X-Classroom-Account': session.account.id, 'X-Classroom-Confirm': 'yes', 'X-Classroom-Revision': String(session.revision) };
  const started = await request(base, '/api/classroom/start', { method: 'POST', cookie, headers, body: { classId: 20, subjectId: 3 } });
  assert.equal(started.response.status, 200);
  let rev = started.response.headers.get('x-classroom-revision');

  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from([0, 0, 0, 0])]);
  const failedUpload = await fetch(base + '/api/classroom/tool-start', {
    method: 'POST',
    headers: { Origin: base, Cookie: cookie, 'Content-Type': 'image/png', 'X-Classroom-Account': session.account.id, 'X-Classroom-Confirm': 'yes', 'X-Classroom-Revision': rev },
    body: png,
  });
  const failedUploadData = await failedUpload.json();
  assert.equal(failedUpload.status, 422);
  assert.equal(failedUploadData.uncertain, false);
  rev = failedUpload.headers.get('x-classroom-revision');

  const roll = await request(base, '/api/classroom/tool-start', { method: 'POST', cookie, headers: { ...headers, 'X-Classroom-Revision': rev }, body: { kind: 'roll' } });
  assert.equal(roll.response.status, 200, JSON.stringify(roll.data));
  rev = roll.response.headers.get('x-classroom-revision');
  const endedRoll = await request(base, '/api/classroom/tool-end', { method: 'POST', cookie, headers: { ...headers, 'X-Classroom-Revision': rev }, body: { objectId: 7176115 } });
  assert.equal(endedRoll.response.status, 200);
  rev = endedRoll.response.headers.get('x-classroom-revision');

  mode = 'create-uncertain';
  const uncertainPhoto = await fetch(base + '/api/classroom/tool-start', {
    method: 'POST',
    headers: { Origin: base, Cookie: cookie, 'Content-Type': 'image/png', 'X-Classroom-Account': session.account.id, 'X-Classroom-Confirm': 'yes', 'X-Classroom-Revision': rev },
    body: png,
  });
  const uncertainPhotoData = await uncertainPhoto.json();
  assert.equal(uncertainPhoto.status, 422);
  assert.equal(uncertainPhotoData.uncertain, true);
  rev = uncertainPhoto.headers.get('x-classroom-revision');

  // Other classroom tools like score still work even when tool-start is uncertain
  const scored = await request(base, '/api/classroom/score', { method: 'POST', cookie, headers: { ...headers, 'X-Classroom-Revision': rev }, body: { students: [101], score: 1 } });
  assert.equal(scored.response.status, 200, JSON.stringify(scored.data));
  rev = scored.response.headers.get('x-classroom-revision');

  // Ending the lesson clears classroom-scoped locks
  const ended = await request(base, '/api/classroom/end', { method: 'POST', cookie, headers: { ...headers, 'X-Classroom-Revision': rev }, body: { force: true } });
  assert.equal(ended.response.status, 200);
  const afterEnd = await request(base, '/api/session', { cookie });
  assert.deepEqual(afterEnd.data.uncertain, []);
});

test('forced lesson end bypasses the stale revision guard', async t => {
  const f = upstream();
  const fetchImpl = async (url, options) => {
    if (url.pathname === '/tea/test/inlesson/down/') return { ok: true, json: async () => ({ response: 'ok', data: '' }) };
    return f.fetchImpl(url, options);
  };
  const base = await listen(t, { fetchImpl });
  const { cookie, session } = await login(base);
  const headers = { 'X-Classroom-Account': session.account.id, 'X-Classroom-Confirm': 'yes', 'X-Classroom-Revision': String(session.revision) };
  const started = await request(base, '/api/classroom/start', { method: 'POST', cookie, headers, body: { classId: 20, subjectId: 3 } });
  assert.equal(started.response.status, 200, JSON.stringify(started.data));
  const stale = { ...headers, 'X-Classroom-Revision': '999' };
  const blocked = await request(base, '/api/classroom/end', { method: 'POST', cookie, headers: stale, body: {} });
  assert.equal(blocked.response.status, 409);
  const forced = await request(base, '/api/classroom/end', { method: 'POST', cookie, headers: stale, body: { force: true } });
  assert.equal(forced.response.status, 200, JSON.stringify(forced.data));
  assert.equal(forced.data.closed, true);
  assert.equal(forced.data.active, null);
});

test('courseware proxy requires the current handout material and returns no-store attachment headers', async t => {
  const f = upstream();
  f.fetchImpl = (original => async (url, options) => {
    if (url.hostname === 'file.5gzhike.com') return {
      ok: true,
      headers: new Headers({ 'content-length': '12' }),
      body: ReadableStream.from([Buffer.alloc(12, 1)]),
    };
    return original(url, options);
  })(f.fetchImpl);
  const base = await listen(t, { fetchImpl: f.fetchImpl });
  const { cookie, session } = await login(base);
  const headers = { 'X-Classroom-Account': session.account.id, 'X-Classroom-Confirm': 'yes', 'X-Classroom-Revision': String(session.revision) };
  const started = await request(base, '/api/classroom/start', { method: 'POST', cookie, headers, body: { classId: 20, subjectId: 3 } });
  assert.equal(started.response.status, 200, JSON.stringify(started.data));
  const wrong = await request(base, '/api/courseware/900/0', { cookie });
  assert.equal(wrong.response.status, 404);
  const handout = await request(base, '/api/classroom/handout', { method: 'POST', cookie, headers, body: { objectId: 900 } });
  assert.equal(handout.response.status, 200, JSON.stringify(handout.data));
  assert.equal(handout.data.materials[0].name, '课堂课件.pptx');
  assert.equal(handout.data.materials[0].downloadable, true);
  const download = await request(base, '/api/courseware/900/0', { cookie });
  assert.equal(download.response.status, 200);
  assert.equal(download.response.headers.get('content-type'), 'application/octet-stream');
  assert.match(download.response.headers.get('content-disposition'), /filename\*=UTF-8''lesson\.pptx/);
  assert.equal(download.response.headers.get('cache-control'), 'no-store');
  assert.equal(download.data.length, 12);
});

test('current exam paper editor and answer sheet writes use server task context and read back the saved structure', async t => {
  const f = upstream();
  const base = await listen(t, { fetchImpl: f.fetchImpl });
  const { cookie, session } = await login(base);
  const headers = { 'X-Classroom-Account': session.account.id, 'X-Classroom-Revision': String(session.revision), 'X-Classroom-Confirm': 'yes' };
  const listed = await request(base, '/api/exam/current-exam-paper-list', { method: 'POST', cookie, headers: { 'X-Classroom-Account': session.account.id }, body: { page: 1 } });
  assert.equal(listed.response.status, 200, JSON.stringify(listed.data));
  const paper = listed.data.rows[0];
  assert.ok(paper.token);
  const loaded = await request(base, '/api/exam/current-exam-paper-editor-load', { method: 'POST', cookie, headers: { 'X-Classroom-Account': session.account.id }, body: { token: paper.token } });
  assert.equal(loaded.response.status, 200, JSON.stringify(loaded.data));
  assert.equal(loaded.data.editor.draft.text.title, '期末试卷');
  const denied = await request(base, '/api/exam/current-exam-paper-editor-save', { method: 'POST', cookie, headers: { ...headers, 'X-Classroom-Confirm': '' }, body: { token: paper.token, text: { title: '更新试卷' } } });
  assert.equal(denied.response.status, 409);
  const saved = await request(base, '/api/exam/current-exam-paper-editor-save', { method: 'POST', cookie, headers, body: { token: paper.token, text: { title: '更新试卷', subtitle: '副标题', studentInfo: '', notice: '' }, sort: '由易到难', template: ['主标题'], groups: [{ index: 0, title: '综合题', order: [0] }] } });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
  const make = f.requests.find(call => call.url.pathname === '/exam/my_paper/make_paper/');
  assert.deepEqual(JSON.parse(make.options.body).questions[0].group_name, '综合题');
  assert.equal(JSON.parse(make.options.body).name, '更新试卷');

  const sheet = await request(base, '/api/exam/current-exam-paper-sheet-save', { method: 'POST', cookie, headers: { ...headers, 'X-Classroom-Revision': saved.response.headers.get('x-classroom-revision') }, body: { token: paper.token, settings: { title: '新答题卡', paper: 'A4', columns: 3, identity: '填涂', digits: 9, ink: 'red', choiceColumns: 4, choiceGroupSize: 5 } } });
  assert.equal(sheet.response.status, 200, JSON.stringify(sheet.data));
  const body = JSON.parse(f.requests.find(call => call.url.pathname === '/exam/my_paper/submit_sheet/').options.body);
  assert.equal(body.paper_id, 81);
  assert.equal(body.base_config.title, '新答题卡');
  assert.ok(body.point.length >= 1);
  assert.ok(body.html_config.signature);
  assert.equal(sheet.data.saved, true);
  assert.deepEqual(sheet.data.settings, body.base_config);
  assert.deepEqual(sheet.data.areas, body.html_config.source);
  assert.equal(sheet.data.pages, body.point.length);
});

for (const [label, mutateSheet] of [
  ['base_config', saved => ({ ...saved, base_config: { ...saved.base_config, title: '被改写的标题' } })],
  ['answer area signature', saved => ({ ...saved, html_config: { ...saved.html_config, signature: 'stale-signature' } })],
  ['answer area source', saved => ({ ...saved, html_config: { ...saved.html_config, source: [] } })],
  ['coordinates', saved => ({ ...saved, point: saved.point.slice(0, -1) })],
]) {
  test(`current exam answer sheet readback rejects a changed ${label} without replaying the write`, async t => {
    const f = upstream({ mutateSheet });
    const base = await listen(t, { fetchImpl: f.fetchImpl });
    const { cookie, session } = await login(base);
    const headers = { 'X-Classroom-Account': session.account.id, 'X-Classroom-Revision': String(session.revision), 'X-Classroom-Confirm': 'yes' };
    const listed = await request(base, '/api/exam/current-exam-paper-list', { method: 'POST', cookie, headers: { 'X-Classroom-Account': session.account.id }, body: { page: 1 } });
    const sheet = await request(base, '/api/exam/current-exam-paper-sheet-save', { method: 'POST', cookie, headers, body: { token: listed.data.rows[0].token, settings: { title: '新答题卡' } } });
    assert.equal(sheet.response.status, 422, JSON.stringify(sheet.data));
    assert.match(sheet.data.error, /已保存，但回读失败/);
    assert.equal(sheet.data.uncertain, false);
    assert.equal(f.requests.filter(call => call.url.pathname === '/exam/my_paper/submit_sheet/').length, 1);
  });
}

test('current exam answer sheet save keeps notice, paper text and auto layout unless the web user changes them', async t => {
  const f = upstream({ existingSheet: {
    base_config: { title: '数学答题卡', paper: 'A4', columns: 2, identity: '填涂', digits: 9, ink: 'red', notice: '原有注意事项', paperText: { header: '原有页眉' }, choiceColumns: 4, choiceGroupSize: 5, choiceAutoLayout: true },
    html_config: { signature: 'old', source: [], settings: { keep: 1 } },
    point: [],
  } });
  const base = await listen(t, { fetchImpl: f.fetchImpl });
  const { cookie, session } = await login(base);
  const headers = { 'X-Classroom-Account': session.account.id, 'X-Classroom-Revision': String(session.revision), 'X-Classroom-Confirm': 'yes' };
  const listed = await request(base, '/api/exam/current-exam-paper-list', { method: 'POST', cookie, headers: { 'X-Classroom-Account': session.account.id }, body: { page: 1 } });
  const token = listed.data.rows[0].token;
  const rejected = await request(base, '/api/exam/current-exam-paper-sheet-save', { method: 'POST', cookie, headers, body: { token, settings: { title: '新答题卡', digits: 3 } } });
  assert.equal(rejected.response.status, 422, JSON.stringify(rejected.data));
  assert.match(rejected.data.error, /考号位数/);
  assert.equal(f.requests.filter(call => call.url.pathname === '/exam/my_paper/submit_sheet/').length, 0);

  const sheet = await request(base, '/api/exam/current-exam-paper-sheet-save', { method: 'POST', cookie, headers: { ...headers, 'X-Classroom-Revision': rejected.response.headers.get('x-classroom-revision') }, body: { token, settings: { title: '新答题卡', ink: 'black' } } });
  assert.equal(sheet.response.status, 200, JSON.stringify(sheet.data));
  const body = JSON.parse(f.requests.find(call => call.url.pathname === '/exam/my_paper/submit_sheet/').options.body);
  assert.equal(body.base_config.title, '新答题卡');
  assert.equal(body.base_config.ink, 'black');
  assert.equal(body.base_config.notice, '原有注意事项');
  assert.deepEqual(body.base_config.paperText, { header: '原有页眉' });
  assert.equal(body.base_config.choiceAutoLayout, true);
  assert.equal(body.base_config.columns, 2);
  assert.deepEqual(body.html_config.settings, { keep: 1 });
});

test('current exam paper finish and marking use opaque task and response scopes', async t => {
  const f = upstream();
  const base = await listen(t, { fetchImpl: f.fetchImpl });
  const { cookie, session } = await login(base);
  const headers = { 'X-Classroom-Account': session.account.id, 'X-Classroom-Revision': String(session.revision), 'X-Classroom-Confirm': 'yes' };
  const papers = await request(base, '/api/exam/current-exam-paper-list', { method: 'POST', cookie, headers: { 'X-Classroom-Account': session.account.id }, body: { page: 1 } });
  const token = papers.data.rows[0].token;
  const books = await request(base, '/api/exam/current-exam-paper-finish-options', { method: 'POST', cookie, headers: { 'X-Classroom-Account': session.account.id }, body: { token } });
  assert.equal(books.response.status, 200, JSON.stringify(books.data));
  const chapters = await request(base, '/api/exam/current-exam-paper-finish-chapters', { method: 'POST', cookie, headers: { 'X-Classroom-Account': session.account.id }, body: { token, bookId: 91 } });
  assert.equal(chapters.data.chapters[0].id, 501);
  const finished = await request(base, '/api/exam/current-exam-paper-finish', { method: 'POST', cookie, headers, body: { token, bookId: 91, chapterIds: [501] } });
  assert.equal(finished.response.status, 200, JSON.stringify(finished.data));
  assert.deepEqual(JSON.parse(f.requests.find(call => call.url.pathname === '/exam/my_paper/finished/').options.body), { paper_id: 81, c_ids: [501] });

  const tasks = await request(base, '/api/exam/current-exam-marking-list', { cookie });
  assert.equal(tasks.response.status, 200, JSON.stringify(tasks.data));
  const taskToken = tasks.data.rows[0].token;
  const questions = await request(base, '/api/exam/current-exam-marking-questions', { method: 'POST', cookie, headers: { 'X-Classroom-Account': session.account.id }, body: { taskToken } });
  const questionToken = questions.data.rows[0].token;
  const responses = await request(base, '/api/exam/current-exam-marking-responses', { method: 'POST', cookie, headers: { 'X-Classroom-Account': session.account.id }, body: { taskToken, questionToken } });
  const responseToken = responses.data.rows[0].token;
  const stale = await request(base, '/api/exam/current-exam-marking-submit', { method: 'POST', cookie, headers: { ...headers, 'X-Classroom-Revision': finished.response.headers.get('x-classroom-revision') }, body: { questionToken, scores: [{ responseToken, values: ['6'] }] } });
  assert.equal(stale.response.status, 422);
  assert.equal(f.requests.filter(call => call.url.pathname === '/exam/my_task/submit_batch/').length, 0);
  const marked = await request(base, '/api/exam/current-exam-marking-submit', { method: 'POST', cookie, headers: { ...headers, 'X-Classroom-Revision': stale.response.headers.get('x-classroom-revision') }, body: { questionToken, scores: [{ responseToken, values: ['4.5'] }] } });
  assert.equal(marked.response.status, 200, JSON.stringify(marked.data));
  assert.deepEqual(JSON.parse(f.requests.find(call => call.url.pathname === '/exam/my_task/submit_batch/').options.body), { paper_id: 52, q_id: 7, items: [{ response_id: 91, stu_score: [4.5] }] });
});

test('handout results drill from class and lesson to student, question, knowledge and rate views', async t => {
  const f = upstream();
  const base = await listen(t, { fetchImpl: f.fetchImpl });
  const { cookie, session } = await login(base);
  const account = { 'X-Classroom-Account': session.account.id };
  const read = (name, body) => request(base, '/api/workbench/' + name, { method: 'POST', cookie, headers: account, body });
  const classes = await read('handout-result-classes', { id: 55 });
  assert.equal(classes.response.status, 200, JSON.stringify(classes.data));
  assert.deepEqual(classes.data, [{ id: 20, name: '七年级一班' }, { id: 21, name: '七年级二班' }]);
  const lessons = await read('handout-result-lessons', { id: 55, classId: 20 });
  assert.deepEqual(lessons.data.map(row => row.lesson_id), [0, 11, 12]);
  assert.equal(lessons.data[0].title, '全部');
  const students = await read('handout-result-students', { id: 55, classId: 20, lessonId: 0 });
  assert.deepEqual(students.data.summary, { total: 2, done: 1, average: 40 });
  assert.deepEqual(students.data.students[1], { id: 101, name: '未答学生', score: 0, answered: 0, wrong: 0 });
  const detail = await read('handout-result-student', { id: 55, studentId: 100, lessonId: 0 });
  assert.equal(detail.response.status, 200, JSON.stringify(detail.data));
  const question = detail.data.questions[0];
  assert.equal(question.stem, '题干');
  assert.equal(question.asks[0].answer, 'A');
  assert.deepEqual(question.asks[0].attachments.map(item => item.kind), ['png', 'html']);
  assert.match(question.asks[0].attachments[0].preview, /^\/api\/handout-answer\/55\/100\/0\/0\/0$/);
  assert.ok(!JSON.stringify(detail.data).includes('signature=secret'), 'signed upstream URL must not reach the browser');
  assert.ok(!JSON.stringify(detail.data).includes('127.0.0.1'), 'unsafe URL must not reach the browser');
  assert.ok(!JSON.stringify(detail.data).includes('file.5gzhike.com'), 'upstream host must not reach the browser');
  const questions = await read('handout-result-questions', { id: 55, classId: 20, lessonId: 11 });
  assert.deepEqual(questions.data.columns, ['q_no', 'right_percent']);
  assert.deepEqual(questions.data.rows[1], { label: '题干二', cells: ['2', '60'], nested: null });
  const knowledge = await read('handout-result-knowledge', { id: 55, classId: 20, lessonId: 11 });
  assert.deepEqual(knowledge.data.rows[0].nested, { columns: ['q_no', 'right_percent'], rows: [{ label: '', cells: ['1', '80'], nested: null }] });
  const rates = await read('handout-result-rates', { id: 55 });
  assert.deepEqual(rates.data.columns, ['name', 'num', 'rate']);
  const missing = await read('handout-result-students', { id: 55, classId: 20, lessonId: -1 });
  assert.equal(missing.response.status, 422);
});

test('answer attachments are previewed through the current account without exposing upstream links', async t => {
  const f = upstream();
  const base = await listen(t, { fetchImpl: f.fetchImpl });
  const anonymous = await request(base, '/api/handout-answer/55/100/0/0/0');
  assert.equal(anonymous.response.status, 401);
  const { cookie } = await login(base);
  const image = await request(base, '/api/handout-answer/55/100/0/0/0', { cookie });
  assert.equal(image.response.status, 200);
  assert.equal(image.response.headers.get('content-type'), 'image/png');
  assert.equal(image.response.headers.get('content-disposition'), 'inline');
  assert.equal(image.response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(image.data.length, 8);
  const upstreamCall = f.requests.find(call => call.url.pathname === '/private/answer.png');
  assert.equal(upstreamCall.url.searchParams.get('signature'), 'secret');
  const html = await request(base, '/api/handout-answer/55/100/0/0/1', { cookie });
  assert.equal(html.response.status, 502);
  const missing = await request(base, '/api/handout-answer/55/100/0/0/9', { cookie });
  assert.equal(missing.response.status, 422);
  assert.equal(f.requests.filter(call => call.url.pathname === '/private/answer.png').length, 1);
});

test('smart push creation, completion, correction and deletion run through confirmed writes with readback', async t => {
  const f = upstream();
  const base = await listen(t, { fetchImpl: f.fetchImpl });
  const { cookie, session } = await login(base);
  const account = { 'X-Classroom-Account': session.account.id };
  const read = (name, body) => request(base, '/api/workbench/' + name, { method: 'POST', cookie, headers: account, body });
  const scope = { startDate: '2026-11-01', endDate: '2026-11-30' };
  const options = await read('push-options', {});
  assert.equal(options.data.currentBookId, 91);
  const matrix = await read('push-knowledge', { bookId: 91 });
  assert.deepEqual(matrix.data.knowledge.map(row => [row.id, row.type, row.gradeScore]), [[11, 0, 82], [111, 1, 95]]);
  assert.deepEqual(matrix.data.classes.map(row => row.selected), [true, false]);

  const create = { bookId: 91, knowledgeIds: [111], classIds: [20] };
  const denied = await request(base, '/api/workbench/push-create', { method: 'POST', cookie, headers: account, body: create });
  assert.equal(denied.response.status, 409);
  const headers = revision => ({ ...account, 'X-Classroom-Confirm': 'yes', 'X-Classroom-Revision': revision });
  const created = await request(base, '/api/workbench/push-create', { method: 'POST', cookie, headers: headers(String(session.revision)), body: create });
  assert.equal(created.response.status, 200, JSON.stringify(created.data));
  assert.deepEqual(created.data, { submitted: true, readback: true, message: '' });
  assert.deepEqual(JSON.parse(f.requests.find(call => call.url.pathname === '/rs/intel_push/').options.body), { book_id: 91, kids: [111], cls_ids: [20] });
  const stale = await request(base, '/api/workbench/push-create', { method: 'POST', cookie, headers: headers(String(session.revision)), body: create });
  assert.equal(stale.response.status, 409);
  assert.equal(f.requests.filter(call => call.url.pathname === '/rs/intel_push/').length, 1);

  const history = await read('push-history', { ...scope, page: 1 });
  assert.deepEqual(history.data.rows.map(row => [row.id, row.typeLabel, row.canRemind, row.correctable]), [[9001, '智能推送', true, false], [9002, '作业-老师推送', true, true]]);
  const classes = await read('push-result-classes', { ...scope, id: 9001 });
  assert.deepEqual(classes.data.classes, [{ id: 20, objectId: 700, name: '七年级一班' }]);
  const students = await read('push-result-students', { ...scope, id: 9001, classId: 20 });
  assert.deepEqual(students.data.summary, { total: 2, done: 1 });
  const answer = await read('push-student', { ...scope, id: 9001, classId: 20, studentId: 100 });
  assert.equal(answer.data.questions[0].asks[0].answer, 'A');
  await assert.equal((await read('push-correction', { ...scope, id: 9001 })).response.status, 422);

  const list = await read('push-correction', { ...scope, id: 9002 });
  assert.deepEqual(list.data.questions[0].asks, [{ askId: 881, no: 1, status: 0 }]);
  const question = await read('push-correction-question', { ...scope, id: 9002, qId: 88, askId: 881 });
  assert.equal(question.data.students[0].graded, false);
  const grade = { questionToken: question.data.questionToken, studentId: 100, result: 1 };
  const graded = await request(base, '/api/workbench/push-grade', { method: 'POST', cookie, headers: headers(created.response.headers.get('x-classroom-revision')), body: grade });
  assert.equal(graded.response.status, 200, JSON.stringify(graded.data));
  assert.deepEqual(graded.data, { saved: true, readback: true, message: '' });
  assert.deepEqual(JSON.parse(f.requests.find(call => call.url.pathname === '/tea/test/v2/push/correct/submit/').options.body), { per_id: 9002, test_id: 11, test_detail_id: 12, q_id: 88, ask_id: 881, result: 1, remake: '', image_url: '', task_detail_id: 13, answer_new: [], mark_review: 0, score: 5, origin_score: 5 });
  const replay = await request(base, '/api/workbench/push-grade', { method: 'POST', cookie, headers: headers(graded.response.headers.get('x-classroom-revision')), body: grade });
  assert.equal(replay.response.status, 422);
  assert.equal(f.requests.filter(call => call.url.pathname === '/tea/test/v2/push/correct/submit/').length, 1);

  const reminded = await request(base, '/api/workbench/push-remind', { method: 'POST', cookie, headers: headers(replay.response.headers.get('x-classroom-revision')), body: { ...scope, id: 9001 } });
  assert.equal(reminded.response.status, 200, JSON.stringify(reminded.data));
  assert.deepEqual(JSON.parse(f.requests.find(call => call.url.pathname === '/tea/test/personalise_reminder/').options.body), { per_id: 9001 });
  const deleted = await request(base, '/api/workbench/push-delete', { method: 'POST', cookie, headers: headers(reminded.response.headers.get('x-classroom-revision')), body: { ...scope, id: 9002 } });
  assert.equal(deleted.response.status, 200, JSON.stringify(deleted.data));
  assert.deepEqual(deleted.data, { deleted: true, readback: true, message: '' });
  const after = await read('push-history', { ...scope, page: 1 });
  assert.deepEqual(after.data.rows.map(row => row.id), [9001]);
});

test('recorded upload streams slices through an authenticated chunk route and completes with readback', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fiveg-web-server-upload-'));
  t.after(() => fs.rmSync(uploadDir, { recursive: true, force: true }));
  const f = upstream();
  const base = await listen(t, { fetchImpl: f.fetchImpl, uploadDir });
  const { cookie, session } = await login(base);
  const account = { 'X-Classroom-Account': session.account.id };
  const headers = { ...account, 'X-Classroom-Confirm': 'yes', 'X-Classroom-Revision': String(session.revision) };
  const prepared = await request(base, '/api/workbench/recorded-upload-prepare', { method: 'POST', cookie, headers, body: { fileName: 'lesson.mp4', fileSize: 132, title: '公开课', gradeId: 7, subjectId: 3, courseType: 1 } });
  assert.equal(prepared.response.status, 200, JSON.stringify(prepared.data));
  const uploadId = prepared.data.uploadId;
  const put = (offset, bytes, extra = {}) => fetch(base + '/api/upload/recorded/' + uploadId + '/' + offset, {
    method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', Origin: base, Cookie: cookie, ...headers, ...extra }, body: bytes,
  });
  const crossSite = await put(0, Buffer.alloc(132), { Origin: 'https://attacker.invalid' });
  assert.equal(crossSite.status, 403);
  const unconfirmed = await put(0, Buffer.alloc(132), { 'X-Classroom-Confirm': '' });
  assert.equal(unconfirmed.status, 409);
  const wrongOffset = await put(5, Buffer.alloc(127));
  assert.equal(wrongOffset.status, 422);
  const last = await put(0, Buffer.alloc(132));
  const lastBody = await last.text();
  assert.equal(last.status, 200, lastBody);
  assert.deepEqual(JSON.parse(lastBody), { received: true, resuming: false });
  const replayed = await put(0, Buffer.alloc(132));
  assert.equal(replayed.status, 422);
  let completed;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    completed = await request(base, '/api/workbench/recorded-upload-status', { method: 'POST', cookie, headers: account, body: {} });
    if (completed.data.task === null) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(completed.response.status, 200);
  assert.equal(completed.data.task, null);
  assert.equal(f.requests.some(call => call.url.pathname === '/tea/recorded-course/video/create/'), true);
  assert.equal(f.requests.filter(call => call.url.pathname === '/tea/recorded-course/video/upload/status/' && JSON.parse(call.options.body).status === 2).length, 1);
  assert.deepEqual(fs.readdirSync(uploadDir).length, 1, 'only the persisted task directory remains');
  const anonymous = await fetch(base + '/api/upload/recorded/' + uploadId + '/0', { method: 'PUT', headers: { Origin: base }, body: Buffer.alloc(1) });
  assert.equal(anonymous.status, 401);
});

test('assistant attachment chunks require the current account, same origin and confirmation', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fiveg-web-server-ai-'));
  t.after(() => fs.rmSync(uploadDir, { recursive: true, force: true }));
  const f = upstream();
  const base = await listen(t, { fetchImpl: f.fetchImpl, uploadDir });
  const { cookie, session } = await login(base);
  const account = { 'X-Classroom-Account': session.account.id };
  const headers = { ...account, 'X-Classroom-Confirm': 'yes', 'X-Classroom-Revision': String(session.revision) };
  const prepared = await request(base, '/api/workbench/assistant-attachment-prepare', { method: 'POST', cookie, headers, body: { fileName: '课件.pdf', size: 8 } });
  assert.equal(prepared.response.status, 200, JSON.stringify(prepared.data));
  const uploadId = prepared.data.uploadId;
  const put = (extra = {}, bytes = Buffer.alloc(8)) => fetch(base + '/api/upload/assistant/' + uploadId + '/0', {
    method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', Origin: base, Cookie: cookie, ...headers, ...extra }, body: bytes,
  });
  const anonymous = await fetch(base + '/api/upload/assistant/' + uploadId + '/0', { method: 'PUT', headers: { Origin: base }, body: Buffer.alloc(8) });
  assert.equal(anonymous.status, 401);
  const crossSite = await put({ Origin: 'https://attacker.invalid' });
  assert.equal(crossSite.status, 403);
  const unconfirmed = await put({ 'X-Classroom-Confirm': '' });
  assert.equal(unconfirmed.status, 409);
  const staleAccount = await put({ 'X-Classroom-Account': '99:99' });
  assert.equal(staleAccount.status, 409);
  const accepted = await put();
  assert.equal(accepted.status, 200, await accepted.text());
  let listed;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    listed = await request(base, '/api/workbench/assistant-attachment-status', { method: 'POST', cookie, headers: account, body: {} });
    if (listed.data.attachments[0]?.state !== 'uploading' && listed.data.attachments[0]?.state !== 'receiving') break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(listed.data.attachments.length, 1);
  assert.equal(listed.data.attachments[0].name, '课件.pdf');
  assert.equal(['uncertain', 'failed'].includes(listed.data.attachments[0].state), true, JSON.stringify(listed.data));
  const removed = await request(base, '/api/workbench/assistant-attachment-remove', { method: 'POST', cookie, headers: { ...headers, 'X-Classroom-Revision': listed.response.headers.get('x-classroom-revision') }, body: { uploadId } });
  assert.equal(removed.response.status, 200, JSON.stringify(removed.data));
});

test('two teachers cannot reuse each other web tokens or upload sessions', async t => {
  const f = upstream();
  const fetchImpl = async (url, options = {}) => {
    if (url.pathname === '/base/account/auth/') {
      const input = JSON.parse(options.body || '{}');
      const uid = input.username === '13800000002' ? 72 : 71;
      return { ok: true, json: async () => ({ response: 'ok', data: { uid, sessionid: 'session-' + uid } }) };
    }
    return f.fetchImpl(url, options);
  };
  const base = await listen(t, { fetchImpl });
  const first = await login(base);
  const second = await login(base, {}, { username: '13800000002', password: 'test-only' });
  assert.notEqual(first.session.account.id, second.session.account.id);
  const accountA = { 'X-Classroom-Account': first.session.account.id }, accountB = { 'X-Classroom-Account': second.session.account.id };
  const listed = await request(base, '/api/exam/current-exam-paper-list', { method: 'POST', cookie: first.cookie, headers: accountA, body: { page: 1 } });
  assert.equal(listed.response.status, 200, JSON.stringify(listed.data));
  const token = listed.data.rows[0].token;
  const stolen = await request(base, '/api/exam/current-exam-paper-editor-load', { method: 'POST', cookie: second.cookie, headers: accountB, body: { token } });
  assert.equal(stolen.response.status, 422);
  assert.match(stolen.data.error, /失效/);
  const own = await request(base, '/api/exam/current-exam-paper-editor-load', { method: 'POST', cookie: first.cookie, headers: accountA, body: { token } });
  assert.equal(own.response.status, 200, JSON.stringify(own.data));

  const prepared = await request(base, '/api/workbench/assistant-attachment-prepare', { method: 'POST', cookie: first.cookie, headers: { ...accountA, 'X-Classroom-Confirm': 'yes', 'X-Classroom-Revision': String(first.session.revision) }, body: { fileName: '课件.pdf', size: 8 } });
  assert.equal(prepared.response.status, 200, JSON.stringify(prepared.data));
  const uploadId = prepared.data.uploadId;
  const putA = (session, account) => fetch(base + '/api/upload/assistant/' + uploadId + '/0', { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', Origin: base, Cookie: session.cookie, ...account, 'X-Classroom-Confirm': 'yes' }, body: Buffer.alloc(8) });
  const foreign = await putA(second, accountB);
  assert.equal(foreign.status, 422);
  assert.match((await foreign.json()).error, /会话已失效/);
  const accepted = await putA(first, accountA);
  assert.equal(accepted.status, 200, await accepted.text());
});

test('malformed upstream responses become generic 422 errors without echoing the payload', async t => {
  const f = upstream();
  const fetchImpl = async (url, options = {}) => {
    if (url.pathname === '/tea/test/v2/get_handout_cls/') return { ok: true, json: async () => ({ response: 'ok', data: { cls_info: 'broken' } }) };
    if (url.pathname === '/tea/test/v2/push/list/') return { ok: true, json: async () => ({ response: 'ok', data: null }) };
    return f.fetchImpl(url, options);
  };
  const base = await listen(t, { fetchImpl });
  const { cookie, session } = await login(base);
  const account = { 'X-Classroom-Account': session.account.id };
  const read = (name, body) => request(base, '/api/workbench/' + name, { method: 'POST', cookie, headers: account, body });
  const classes = await read('handout-result-classes', { id: 55 });
  assert.equal(classes.response.status, 422);
  assert.equal(classes.data.error, '讲义班级响应格式不符合预期');
  assert.ok(!JSON.stringify(classes.data).includes('broken'), 'upstream payload must not be echoed');
  const history = await read('push-history', { startDate: '2026-11-01', endDate: '2026-11-30', page: 1 });
  assert.equal(history.response.status, 422);
  assert.equal(history.data.error, '推送历史响应格式不符合预期');
});

test('desktop device class is stored per machine and prefills accounts', async t => {
  const f = upstream(), desktop = memoryDesktop();
  const base = await listen(t, { desktop, fetchImpl: f.fetchImpl });
  const { cookie } = await login(base, { 'X-Fiveg-Desktop': 'desktop-test-token' });
  const desktopHeaders = { 'X-Fiveg-Desktop': 'desktop-test-token' };
  const saved = await request(base, '/api/auth/device-preferences', { method: 'POST', cookie, headers: { ...desktopHeaders, 'X-Classroom-Confirm': 'yes' }, body: { classId: 20 } });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
  assert.deepEqual(saved.data.desktop.device, { classId: 20 });
  const unconfirmed = await request(base, '/api/auth/device-preferences', { method: 'POST', cookie, headers: desktopHeaders, body: { classId: 20 } });
  assert.equal(unconfirmed.response.status, 409);
  const invalid = await request(base, '/api/auth/device-preferences', { method: 'POST', cookie, headers: { ...desktopHeaders, 'X-Classroom-Confirm': 'yes' }, body: { classId: 999 } });
  assert.equal(invalid.response.status, 422);
  const overviewAgain = await request(base, '/api/session', { cookie, headers: desktopHeaders });
  assert.equal(overviewAgain.data.desktop.device.classId, 20);
});

test('a fresh desktop session exposes saved accounts and auto-scan data', async t => {
  const f = upstream(), desktop = memoryDesktop();
  const base = await listen(t, { desktop, fetchImpl: f.fetchImpl });
  const desktopHeaders = { 'X-Fiveg-Desktop': 'desktop-test-token' };
  const first = await login(base, desktopHeaders);
  assert.equal(first.session.desktop.saved.length, 1);
  const id = first.session.desktop.saved[0].id;

  // Simulate a client restart: no browser cookie, but the same DPAPI account vault.
  const fresh = await request(base, '/api/session', { headers: desktopHeaders });
  assert.equal(fresh.response.status, 200);
  assert.ok(fresh.data.desktop, 'fresh desktop session must expose desktop data');
  assert.deepEqual(fresh.data.desktop.saved.map(a => a.id), [id]);
  const freshCookie = cookieFrom(fresh.response);

  const scan = await request(base, '/api/auth/scan', { method: 'POST', headers: { ...desktopHeaders, 'X-Classroom-Confirm': 'yes' }, body: {} });
  assert.equal(scan.response.status, 200, JSON.stringify(scan.data));
  assert.match(scan.data.image, /^data:image\/png;base64,/);
  assert.ok(scan.data.generation);

  const saved = await request(base, '/api/auth/saved', { method: 'POST', cookie: freshCookie, headers: { ...desktopHeaders, 'X-Classroom-Confirm': 'yes' }, body: { id } });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.account.id, id);
  assert.equal(saved.data.desktop.saved.length, 1);
});
