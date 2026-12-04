'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createWebServer } = require('../web/server');

const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());

function upstream() {
  const requests = [];
  let workspaceCalls = 0;
  const fetchImpl = async (url, options = {}) => {
    const path = url.pathname;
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
      case '/tea/test/classroom/get/handouts/info/': data = { object_id: 900, name: '下载测试讲义', q_list: [{ resource_type: 2, q_id: 1, file_name: '课堂课件.pptx', file_url: 'https://file.5gzhike.com/private/lesson.pptx' }] }; break;
      default: throw new Error('unexpected upstream request ' + path);
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  };
  return { requests, fetchImpl, workspaceCalls: () => workspaceCalls };
}

function memoryDesktop() {
  const entries = new Map();
  const blank = value => ({ autoStart: value?.autoStart === true, classId: Number(value?.classId) || 0, subjectId: Number(value?.subjectId) || 0, office: ['system', 'powerpoint', 'wps', 'internal'].includes(value?.office) ? value.office : 'system' });
  return {
    token: 'desktop-test-token',
    accounts: {
      async load() {},
      list: () => [...entries.values()].map(({ id, name }) => ({ id, name })),
      lookup: id => entries.get(id),
      get: id => blank(entries.get(id)?.prefs),
      async remember(a) { entries.set(a.key, { ...(entries.get(a.key) || {}), id: a.key, name: a.store.user, uid: a.client.uid, sessionid: a.client.sessionid, uuid: a.client.uuid }); },
      async set(id, value) { const entry = entries.get(id); if (!entry) throw new Error('missing account'); entry.prefs = blank(value); return entry.prefs; },
      async forget(id) { entries.delete(id); },
    },
  };
}

async function listen(t, { desktop = null, fetchImpl = upstream().fetchImpl, assetDir } = {}) {
  const server = createWebServer({ origin: null, desktop, fetchImpl, assetDir, log: () => {} });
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
