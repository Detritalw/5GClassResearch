// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const http = require('node:http');
const https = require('node:https');
const { randomUUID } = require('node:crypto');
const { readFile, stat } = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { ApiError } = require('../api');
const auth = require('./auth');
const { classroom, lessonState } = require('./classroom');
const { modules } = require('./modules');
const { currentExamModules } = require('./current-exam');
const { handoutResultModules, answerAttachmentUrl } = require('./handout-results');
const { pushModules } = require('./push');
const { uploadManager } = require('./uploads');
const { aiModules } = require('./ai');
const { beginAssistant, streamAssistant } = require('./assistant');

const assets = new Map([['/', ['index.html', 'text/html; charset=utf-8']], ['/app.js', ['app.js', 'text/javascript; charset=utf-8', true]], ['/app.css', ['app.css', 'text/css; charset=utf-8']], ['/readable.css', ['readable.css', 'text/css; charset=utf-8']], ['/blora.css', ['blora.css', 'text/css; charset=utf-8']], ['/icon.png', ['icon.png', 'image/png']], ['/pdf.worker.mjs', ['pdf.worker.mjs', 'text/javascript; charset=utf-8', true]]]);
const sameOrigin = (req, origin) => req.headers.origin === origin && req.headers['sec-fetch-site'] !== 'cross-site';
const fail = (status, message) => Object.assign(new Error(message), { status });
const confirm = (req, b) => { if (req.headers['x-classroom-confirm'] !== 'yes' && b.confirmed !== true) throw fail(409, '请确认后再提交'); };
const sessionId = req => /(?:^|;\s*)fiveg_web=([a-f0-9-]{36})(?:;|$)/i.exec(req.headers.cookie || '')?.[1];
const MAX_JSON = 96 * 1024;

function json(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value ?? null));
}

async function body(req, binary = false, limit = binary ? 10 * 1024 * 1024 : MAX_JSON) {
  if (Number(req.headers['content-length']) > limit) throw fail(413, '提交内容过大');
  const type = String(req.headers['content-type'] || '').split(';')[0].trim();
  if (!(binary ? ['image/png', 'application/octet-stream'].includes(type) : type === 'application/json')) throw fail(415, '不支持的请求格式');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw fail(413, '提交内容过大');
    chunks.push(chunk);
  }
  const buffer = Buffer.concat(chunks);
  if (binary) return { image: buffer };
  let data;
  try { data = JSON.parse(buffer.toString('utf8')); } catch { throw fail(400, 'JSON 格式无效'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail(400, '请求参数必须为对象');
  return data;
}

function enqueue(obj, run) {
  const next = obj.queue.then(run, run);
  obj.queue = next.catch(() => {});
  return next;
}

function accountPublic(a) { return { id: a.key, name: a.store.user, expired: a.client.expired }; }
function desktopView(s) {
  if (!s?.desktop) return null;
  return s.desktop.data;
}
function overview(s) {
  const a = s?.accounts.get(s.active);
  return { account: a && !a.client.expired ? accountPublic(a) : null, accounts: [...(s?.accounts.values() || [])].map(accountPublic), classes: a && !a.client.expired ? [...a.store.metadata].map(([name, cls]) => ({ id: Number(cls.id), name })) : [], lesson: a && !a.client.expired ? lessonState(a) : null, revision: a?.revision ?? 0, uncertain: a ? [...a.uncertain] : [], desktop: desktopView(s) };
}

async function download(req, res, a, url) {
  const [, , , object, key] = url.pathname.split('/');
  const material = a.materials.find(item => item.key === Number(key));
  if (a.handoutPublic?.id !== Number(object) || !material?.original) throw fail(404, '请重新打开讲义并选择可下载的原文件');
  const abort = new AbortController();
  res.once('close', () => abort.abort());
  const upstream = await a.client.fetch(material.original, { redirect: 'error', signal: AbortSignal.any([abort.signal, AbortSignal.timeout(300000)]) });
  if (!upstream.ok || !upstream.body) throw fail(502, '课件下载失败');
  const file = decodeURIComponent(material.original.pathname.split('/').at(-1) || 'courseware').slice(0, 180).replace(/[\x00-\x1f\x7f/\\]/g, '_');
  const headers = { 'Content-Type': 'application/octet-stream', 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(file).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16)) };
  const length = upstream.headers.get('content-length');
  if (length && /^[0-9]+$/.test(length) && !upstream.headers.get('content-encoding')) headers['Content-Length'] = length;
  res.writeHead(200, headers);
  await pipeline(Readable.fromWeb(upstream.body), res);
}

const ANSWER_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']);
async function handoutAnswer(req, res, a, url) {
  const target = await enqueue(a, async () => {
    if (a.client.expired) throw fail(401, '登录已变化，请刷新');
    return answerAttachmentUrl(a, url.pathname.split('/').slice(3));
  });
  const abort = new AbortController();
  res.once('close', () => abort.abort());
  const upstream = await a.client.fetch(new URL(target), { redirect: 'error', signal: AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]) }).catch(() => null);
  const type = String(upstream?.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!upstream?.ok || !upstream.body || !ANSWER_TYPES.has(type)) throw fail(502, '答案附件暂时无法预览');
  const length = Number(upstream.headers.get('content-length'));
  if (Number.isFinite(length) && length > 20 * 1024 * 1024) throw fail(413, '答案附件过大，无法预览');
  res.writeHead(200, { 'Content-Type': type, 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff' });
  await pipeline(Readable.fromWeb(upstream.body), res);
}

function createWebServer({ origin = 'http://127.0.0.1:4173', tls, fetchImpl = fetch, assetDir = join(__dirname, 'dist'), uploadDir, log = console.error, desktop = null } = {}) {
  const configuredOrigin = origin ? new URL(origin).origin : null;
  const secure = configuredOrigin?.startsWith('https:');
  const browsers = new Map(), teachers = new Map(), sms = new Map();
  const exams = currentExamModules();
  const push = pushModules();
  const uploadDirResolved = uploadDir || process.env.FIVEG_UPLOAD_DIR || join(tmpdir(), 'fiveg-web-uploads');
  const uploads = uploadManager({ baseDir: uploadDirResolved });
  const ai = aiModules({ baseDir: uploadDirResolved, chunkBytes: 8 * 1024 * 1024 });
  const workbench = { ...modules, ...handoutResultModules, ...push.modules, ...uploads.modules, ...ai.modules };
  const ttl = 12 * 60 * 60 * 1000;
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, s] of browsers) if (s.expires <= now) browsers.delete(key);
    const referenced = new Set([...browsers.values()].flatMap(s => [...s.accounts.keys()]));
    for (const [key, a] of teachers) if (!referenced.has(key) && a.touched + ttl <= now && !a.uncertain.size) teachers.delete(key);
    for (const [key, s] of sms) if (s.cooldown + ttl <= now && !s.uncertainCode && !s.uncertainSubmit) sms.delete(key);
  }, 60000);
  sweep.unref();
  function newBrowser(res) {
    const value = { accounts: new Map(), active: null, scan: null, expires: Date.now() + ttl, queue: Promise.resolve(), desktop: desktop ? { data: null, accounts: desktop.accounts } : null };
    if (desktop) refreshDesktop(value);
    const key = randomUUID();
    browsers.set(key, value);
    res.setHeader('Set-Cookie', 'fiveg_web=' + key + '; Path=/; HttpOnly; SameSite=Strict' + (secure ? '; Secure' : ''));
    return value;
  }
  async function add(s, fresh) {
    const key = String(fresh.client.schoolId) + ':' + String(fresh.client.uid);
    const prior = teachers.get(key);
    if (prior) await enqueue(prior, () => {
      Object.assign(prior.client, { sessionid: fresh.client.sessionid, uuid: fresh.client.uuid, expired: false });
      prior.store.user = fresh.store.user;
      prior.store.metadata = fresh.store.metadata;
      prior.touched = Date.now();
    });
    const a = prior || Object.assign(fresh, { key, touched: Date.now() });
    teachers.set(key, a); s.accounts.set(key, a); s.active = key; s.scan = null;
    if (desktop) {
      try { await desktop.accounts.remember(a); } catch { s.storageError = '此电脑的安全存储不可用，账号仅在本次使用中有效。'; }
      if (!s.desktop) s.desktop = { data: null };
      refreshDesktop(s);
    }
  }
  const devicePrefs = () => typeof desktop?.accounts.device === 'function' ? desktop.accounts.device() : { classId: 0 };
  const refreshDesktop = s => {
    if (!s.desktop) return;
    s.desktop.data = { saved: desktop.accounts.list(), prefs: s.active ? desktop.accounts.get(s.active) : null, device: devicePrefs(), storageError: s.storageError || '' };
  };
  const handler = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://file.5gzhike.com; connect-src 'self'; media-src 'self' https://file.5gzhike.com; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    let route = '';
    try {
      const origin = configuredOrigin || 'http://127.0.0.1:' + req.socket.localPort;
      const url = new URL(req.url, origin);
      route = url.pathname;
      if (url.origin !== origin) throw fail(400, '请求地址无效');
      if (route === '/api/health' && req.method === 'GET') return json(res, { status: 'ok', time: new Date().toISOString() });
      if (desktop && req.headers['x-fiveg-desktop'] !== desktop.token) throw fail(403, '请从 Windows 客户端打开');
      if (req.method === 'GET' && assets.has(route)) {
        const [file, type, built] = assets.get(route);
        const path = join(built ? assetDir : __dirname, file);
        const size = await stat(path).catch(() => null);
        if (!size?.isFile()) throw fail(503, '请先执行 npm run web:build');
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': size.size });
        await pipeline(createReadStream(path), res);
        return;
      }
      if (!route.startsWith('/api/')) throw fail(404, '页面不存在');
      let s = browsers.get(sessionId(req));
      if (s?.expires <= Date.now()) s = undefined;
      if (s) s.expires = Date.now() + ttl;
      if (route === '/api/session' && req.method === 'GET') {
        if (!s) s = newBrowser(res);
        if (s.desktop && !s.desktop.accounts) s.desktop.accounts = desktop.accounts;
        return json(res, overview(s));
      }
      if ((req.method === 'POST' || req.method === 'PUT') && !sameOrigin(req, origin)) throw fail(403, '请求必须来自当前网站');
      if (req.method === 'POST' && route.startsWith('/api/auth/')) {
        if (!s) s = newBrowser(res);
        if (s.desktop && !s.desktop.accounts) s.desktop.accounts = desktop.accounts;
        const input = await body(req);
        const action = route.slice('/api/auth/'.length);
        const result = await enqueue(s, async () => {
          if (action === 'login') { if (input.mode !== 'session') confirm(req, input); await add(s, await auth.login(input, fetchImpl)); }
          else if (action === 'saved' && desktop) {
            const saved = desktop.accounts.lookup(input.id);
            if (!saved) throw fail(404, '没有找到这个账号');
            await add(s, await auth.login({ mode: 'session', uid: saved.uid, sessionid: saved.sessionid, uuid: saved.uuid }, fetchImpl));
          } else if (action === 'forget-saved' && desktop) {
            confirm(req, input);
            if (input.id === s.active) throw fail(409, '请先退出此账号');
            await desktop.accounts.forget(input.id);
          } else if (action === 'preferences' && desktop) {
            const a = s.accounts.get(s.active);
            if (!a || a.client.expired) throw fail(401, '请先登录');
            if (input.autoStart && !(await enqueue(a, () => classroom.subjects.run(a, { classId: input.classId }))).some(row => Number(row.id) === Number(input.subjectId))) throw fail(422, '请选择正确的默认学科');
            await desktop.accounts.set(a.key, input);
            refreshDesktop(s);
          } else if (action === 'device-preferences' && desktop) {
            const a = s.accounts.get(s.active);
            if (!a || a.client.expired) throw fail(401, '请先登录');
            confirm(req, input);
            const classId = Number(input.classId) || 0;
            if (classId && !(await enqueue(a, () => auth.classroomOptions(a))).some(row => Number(row.classId) === classId)) throw fail(422, '请选择当前账号可见的班级');
            await desktop.accounts.setDevice({ classId });
            refreshDesktop(s);
          } else if (action === 'classroom-options' && desktop) {
            const a = s.accounts.get(s.active);
            if (!a || a.client.expired) throw fail(401, '请先登录');
            return enqueue(a, () => auth.classroomOptions(a));
          } else if (action === 'start-default' && desktop) {
            const a = s.accounts.get(s.active);
            const prefs = desktop.accounts.get(s.active);
            if (!a || a.client.expired) throw fail(401, '请先登录');
            if (!prefs.autoStart || !prefs.classId || !prefs.subjectId) throw fail(409, '请先设置自动开课的班级和学科');
            const existing = lessonState(a);
            if (existing && !existing.closed) return overview(s);
            confirm(req, input);
            await enqueue(a, () => classroom.start.run(a, prefs));
          }
          else if (action === 'scan') { confirm(req, input); s.scan = await auth.createScan(); return { generation: s.scan.generation, image: s.scan.image, expires: s.scan.expires }; }
          else if (action === 'scan-poll') {
            const scan = s.scan;
            if (!scan || typeof input.generation !== 'string' || scan.generation !== input.generation) return { pending: true };
            const a = await auth.pollScan(scan, fetchImpl);
            if (a && s.scan === scan) await add(s, a);
            else return { pending: true };
          }
          else if (action === 'scan-cancel') { s.scan = null; return {}; }
          else if (action === 'recovery' || action === 'register') { confirm(req, input); return auth.recover(input, fetchImpl, sms, action === 'register'); }
          else if (action === 'registration-options') return auth.registrationOptions(fetchImpl);
          else if (action === 'select') {
            const a = s.accounts.get(input.id);
            if (!a || a.client.expired) throw fail(401, '账号需要重新登录');
            const prefs = desktop ? desktop.accounts.get(a.key) : null;
            if (prefs?.autoStart) {
              if (!prefs.classId || !prefs.subjectId) throw fail(409, '默认班级和学科不完整，请先更新开课设置');
              await enqueue(a, () => a.client.request('/tea/test/teaching/tea/info/'));
              const current = lessonState(a);
              if (!current || current.closed) await enqueue(a, () => classroom.start.run(a, prefs));
            } else await enqueue(a, () => a.client.request('/tea/test/teaching/tea/info/'));
            s.active = a.key;
          } else if (action === 'remove') {
            confirm(req, input);
            if (input.id === s.active) throw fail(409, '请先切换账号');
            const removed = s.accounts.get(input.id);
            s.accounts.delete(input.id);
            exams.clear(input.id);
            push.clear(input.id);
            if (removed) await uploads.clear(removed);
            if (removed) await ai.clear(removed);
          }
          else if (action === 'leave') {
            const a = s.accounts.get(s.active);
            if (input.remote === true && a && !a.client.expired) { confirm(req, input); await enqueue(a, () => a.features.logoutTeacherSession()); a.client.expired = true; if (desktop) await desktop.accounts.forget(a.key); }
            if (a) exams.clear(a.key);
            if (a) await uploads.clear(a);
            if (a) await ai.clear(a);
            if (a) push.clear(a.key);
            s.accounts.delete(s.active); s.active = null;
            refreshDesktop(s);
          } else throw fail(404, '操作不存在');
          if (s.desktop && s.active) {
            refreshDesktop(s);
          }
          return overview(s);
        });
        return json(res, result);
      }
      if (req.method === 'GET' && route === '/api/desktop/classroom-options' && desktop) {
        const a = s?.accounts.get(s.active);
        if (!a || a.client.expired) throw fail(401, '请先登录');
        return json(res, await enqueue(a, () => auth.classroomOptions(a)));
      }
      const a = s?.accounts.get(s.active);
      if (!a || a.client.expired) throw fail(401, '登录已失效，请重新登录');
      if (req.headers['x-classroom-account'] !== a.key && (req.method === 'POST' || req.method === 'PUT')) throw fail(409, '当前账号已在其他页面切换，请刷新');
      a.touched = Date.now();
      if (route === '/api/workbench/assistant-stream' && req.method === 'POST') {
        const input = await body(req);
        confirm(req, input);
        if (a.streaming) throw fail(409, '当前账号已有生成中的回复');
        a.streaming = true;
        try {
          a.aiAttachments = (resourceIds, contextToken) => ai.resolveStreamInput(a, resourceIds, contextToken);
          const prepared = await enqueue(a, () => beginAssistant(a, input));
          if (!res.destroyed && s.accounts.get(s.active) === a && !a.client.expired) await streamAssistant(a, prepared, res);
          else if (!res.destroyed) throw fail(401, '登录已变化，请刷新');
        } finally { a.streaming = false; }
        return;
      }
      if (req.method === 'GET' && /^\/api\/courseware\/[0-9]+\/[0-9]+$/.test(route)) { await download(req, res, a, url); return; }
      if (req.method === 'PUT' && /^\/api\/upload\/(recorded|material|assistant)\/[0-9a-f-]{36}\/\d+(\/\d+)?$/.test(route)) {
        if (req.headers['x-classroom-confirm'] !== 'yes') throw fail(409, '请确认后再提交');
        const [, , , kind, uploadId, first, second] = route.split('/');
        if (kind === 'assistant') return json(res, await ai.receive(req, a, uploadId, first));
        return json(res, await uploads.receive(a, req, kind, uploadId, first, second));
      }
      if (req.method === 'GET' && /^\/api\/handout-answer\/[0-9]+\/[0-9]+\/[0-9]+\/[0-9]+\/[0-9]+$/.test(route)) { await handoutAnswer(req, res, a, url); return; }
      const [, , area, name] = route.split('/');
      const group = area === 'classroom' ? classroom : area === 'workbench' ? workbench : area === 'exam' ? exams.modules : null;
      const action = group && Object.hasOwn(group, name) ? group[name] : null;
      if (!action || route !== '/api/' + area + '/' + name) throw fail(404, '操作不存在');
      if (req.method === 'GET' && action.write) throw fail(405, '该操作需要提交');
      if (req.method !== 'GET' && req.method !== 'POST') throw fail(405, '不支持的请求方法');
      if (req.method === 'GET') {
        if (action.write) throw fail(405, '该操作需要提交');
        if (url.search) throw fail(400, '读取参数请通过表单提交');
        res.setHeader('X-Classroom-Revision', String(a.revision));
        return json(res, await enqueue(a, async () => {
          if (s.accounts.get(s.active) !== a || a.client.expired) throw fail(401, '登录已变化，请刷新');
          return action.run(a, {});
        }));
      }
      const input = await body(req, action.binary || route === '/api/classroom/tool-start' && req.headers['content-type'] === 'image/png', action.limit);
      if (req.headers['content-type'] === 'image/png' && route === '/api/classroom/tool-start') input.kind = 'photo';
      const data = await enqueue(a, async () => {
        if (s.accounts.get(s.active) !== a || a.client.expired) throw fail(401, '登录已变化，请刷新');
        if (action.write && req.method === 'POST') {
          confirm(req, input);
          const staleAllowed = action.allowStale && input?.force === true;
          const staleRevision = action.allowStaleRevision === true;
          if (!staleAllowed && !staleRevision && Number(req.headers['x-classroom-revision']) !== a.revision) throw fail(409, '页面状态已变化，请核对后重新操作');
          const key = action.lock || (area === 'classroom' ? 'classroom' : name);
          if (!staleAllowed && a.uncertain.has(key)) throw fail(409, '上次写入结果未知，请先核对实际状态');
          a.revision++;
          try { return await action.run(a, input); }
          catch (error) { if (error.uncertain) a.uncertain.add(key); throw error; }
        }
        return action.run(a, input);
      }).catch(error => {
        if (area === 'classroom' && Number(error.code) === 50) { a.features.classroomClosed = true; a.features.classroomLive.active = null; }
        throw error;
      });
      res.setHeader('X-Classroom-Revision', String(a.revision));
      if (Buffer.isBuffer(data?.bytes)) {
        res.writeHead(200, { 'Content-Type': data.type || 'application/octet-stream', 'Content-Disposition': 'attachment; filename="' + data.name.replace(/[^a-z0-9._-]/gi, '_') + '"' });
        res.end(data.bytes); return;
      }
      return json(res, data);
    } catch (error) {
      if (res.headersSent) { res.destroy(); return; }
      const a = browsers.get(sessionId(req));
      const current = a?.accounts.get(a.active);
      if (current) res.setHeader('X-Classroom-Revision', String(current.revision));
      const expected = error instanceof ApiError || error.status;
      if (!expected) log('Web request failed', { route: assets.has(route) ? 'asset' : 'api', kind: error.name });
      json(res, { error: expected ? error.message : '服务暂时无法处理此请求', code: error.code, uncertain: Boolean(error.uncertain) }, error.status || (error instanceof ApiError ? ([8, 9].includes(Number(error.code)) ? 401 : 422) : 500));
    }
  };
  const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
  server.on('close', () => clearInterval(sweep));
  return server;
}

async function main() {
  const port = Number(process.env.FIVEG_WEB_PORT || 4173), host = process.env.FIVEG_WEB_HOST || '127.0.0.1';
  const origin = process.env.FIVEG_WEB_ORIGIN || 'http://127.0.0.1:' + port;
  const cert = process.env.FIVEG_WEB_TLS_CERT, key = process.env.FIVEG_WEB_TLS_KEY;
  if (!['127.0.0.1', '::1', 'localhost'].includes(host) && !origin.startsWith('https://')) throw new Error('学校内网部署需要 HTTPS 来源');
  if (Boolean(cert) !== Boolean(key)) throw new Error('请同时配置 HTTPS 证书和私钥');
  const tls = cert ? { cert: await readFile(cert), key: await readFile(key) } : null;
  createWebServer({ origin, tls }).listen(port, host, () => process.stdout.write('5G 高效课堂 · ' + origin + '\n'));
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { createWebServer };
