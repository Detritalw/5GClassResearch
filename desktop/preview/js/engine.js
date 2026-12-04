/* 引擎层：会话 / 环境 / 写入门禁与确认回读 / 下载与打开 / 账号隔离
   SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
window.ENGINE = (function () {
  const { el, icon, esc, store, audio, toast, modal, log, emit, clamp, mb, sleep, rng } = FG;
  const MAX_DOWNLOAD = 400 * 1024 * 1024;
  const MAX_INTERNAL = 120 * 1024 * 1024;

  const defaultEnv = {
    res: '1920x1080', dpi: 125, font: 100, contrast: 0, dual: false, slideDisplay: 'b',
    barH: 116, net: true, office: 'system', hasPpt: true, hasWps: false, lo: true, watch: true,
    gate: 'strict', fault: false,
  };

  const S = {
    env: Object.assign({}, defaultEnv, store.get('env', {})),
    mode: 'client',
    view: 'login',                 // login | start | classroom | office | present
    account: null,
    sessionAccounts: [],           // 已登录到本工作台的账号
    vault: store.get('vault', ['a-wangmin', 'a-chenyu', 'a-liuxia']),
    prefs: store.get('prefs', {}),
    lesson: null,
    handout: null,
    tab: 'handouts',
    present: null,                 // {mode, deckId, page, name, converted, lostMedia}
    office: null,                  // {app, name, deckId, slide, showing}
    cache: [],                     // 已下载课件（带 account）
    job: null,
    uncertain: [],
    starting: false,
    tool: null,                    // 进行中互动
    toolPanel: null,
    barCollapsed: false,
    barDetail: false,
    scan: null,
    busy: false,
    lastError: '',
    accDone: store.get('accDone', {}),
    releaseDone: store.get('releaseDone', {}),
    parityOverride: store.get('parityOverride', {}),
    lessonSeq: store.get('lessonSeq', 4100),
    serverLessons: store.get('serverLessons', {}),
    startedAt: 0,
    residues: [],
  };

  const saveEnv = () => store.set('env', S.env);
  const savePrefs = () => store.set('prefs', S.prefs);
  const prefsFor = key => Object.assign({ autoStart: false, classId: 0, subjectId: 0, office: 'system' }, S.prefs[key] || {});
  const setPrefs = (key, patch) => { S.prefs[key] = Object.assign(prefsFor(key), patch); savePrefs(); emit('prefs'); };

  const resOf = () => S.env.res.split('x').map(Number);
  const logical = () => { const [w, h] = resOf(); const k = S.env.dpi / 100; return [Math.round(w / k), Math.round(h / k)]; };

  /* ================= 讲义：跨接口补时间 + 稳定 ID 排序 ================= */
  function handoutRows() {
    if (!S.lesson) return [];
    const teaching = new Map(DATA.teachingHandouts.map(h => [h.object_id, h.update_time]));
    return DATA.classroomHandouts.map(h => {
      const own = h.update_time || null;
      const joined = own ? null : (teaching.get(h.object_id) || null);
      return {
        id: Number(h.object_id), name: h.name, book: h.book_name,
        updated: own || joined, source: own ? 'classroom' : joined ? 'teaching' : 'unknown',
      };
    }).sort((a, b) => {
      const ta = a.updated ? Date.parse(a.updated.replace(/-/g, '/')) : -1;
      const tb = b.updated ? Date.parse(b.updated.replace(/-/g, '/')) : -1;
      if (ta !== tb) return tb - ta;
      return a.id - b.id;                       // 稳定 ID 兜底，绝不按标题猜测
    });
  }
  const materialsOf = id => (DATA.materials[id] || []).map(m => Object.assign({}, m));
  const questionsOf = id => DATA.questions[id] || [];

  /* ================= 写入门禁 · 确认 · 回读 ================= */
  function gateReason(spec) {
    if (!S.env.net && !spec.offline) return '当前处于断网状态，无法提交业务写入。';
    if (spec.lesson !== false) {
      if (!S.lesson) return '请先打开课堂。';
      if (S.lesson.closed) return '当前课堂已结束或处于回看模式，不可写入。';
    }
    const acctKey = S.account ? S.account.key : null;
    const lock = S.uncertain.find(u => u.domain === (spec.domain || 'classroom') && u.account === acctKey);
    if (lock) return '有 ' + lock.label + ' 的提交结果未知，已暂停该域写入。请先人工核对。';
    if (S.env.gate === 'strict' && spec.real !== false) {
      if (!S.account || !S.account.authorized) return '严格门禁：真实写入仅允许授权测试账号（当前：' + (S.account ? S.account.name : '未登录') + '）。';
      const cls = DATA.classes.find(c => c.id === (S.lesson && S.lesson.classId));
      if (spec.lesson !== false && (!cls || !cls.test)) return '严格门禁：真实写入仅允许测试班（当前：' + (cls ? cls.name : '未选') + '）。';
    }
    return '';
  }

  async function write(spec) {
    const domain = spec.domain || 'classroom';
    const reason = gateReason(spec);
    if (reason) {
      log('deny', '写入被拒绝 · ' + spec.label, reason);
      toast(reason, 'warn', 3600); audio.play('warn');
      return { ok: false, denied: true, reason };
    }
    const idem = spec.idem || (domain + ':' + spec.action + ':' + (S.lesson ? S.lesson.id : 0) + ':' + Date.now().toString(36));
    log('confirm', '请求确认 · ' + spec.label, (spec.method || 'POST') + ' ' + spec.endpoint);

    let injectTimeout = S.env.fault && spec.method === 'GET';
    if (spec.confirmText !== null) {
      const body = el('div', { class: 'col' }, [
        el('p', { text: spec.confirmText || ('确认执行「' + spec.label + '」？') }),
        el('dl', { class: 'kv' }, [
          el('dt', { text: '接口' }), el('dd', { text: (spec.method || 'POST') + ' ' + spec.endpoint }),
          el('dt', { text: '参数' }), el('dd', { text: JSON.stringify(spec.payload || {}) }),
          el('dt', { text: '幂等键' }), el('dd', { text: idem }),
          el('dt', { text: '影响面' }), el('dd', { text: spec.impact || '改变课堂业务数据，学生端可见' }),
          el('dt', { text: '回读' }), el('dd', { text: spec.readbackText || '提交后重新读取课堂状态并比对' }),
        ]),
        el('div', { class: 'note info' }, [icon('shield'), el('span', { text: '本地模拟：不会向学校真实服务发出请求。超时不会自动重放。' })]),
        spec.method === 'GET' ? el('label', { class: 'chk', style: { marginTop: '2px' } }, [
          el('input', { type: 'checkbox', id: 'injTo', checked: S.env.fault }), el('i'),
          '本次注入超时（演示 GET 写入的结果未知锁）',
        ]) : null,
      ]);
      const yes = await modal({
        title: '写入确认 · ' + spec.label, icon: 'shield', body,
        actions: [{ label: '取消', value: false }, { label: '确认提交', value: true, kind: 'primary', icon: 'check' }],
      });
      const inj = FG.$('#injTo');
      if (inj) injectTimeout = inj.checked;
      if (!yes) { log('info', '已取消 · ' + spec.label, '用户取消，未发出请求'); return { ok: false, cancelled: true }; }
    }

    S.busy = true; emit('busy');
    log('write', '提交中 · ' + spec.label, idem);
    await sleep(260 + Math.random() * 420);

    if (injectTimeout) {
      const u = { id: FG.uid('u'), domain, label: spec.label, endpoint: spec.endpoint, at: new Date(), idem, account: S.account ? S.account.key : null };
      S.uncertain.push(u);
      S.busy = false; emit('busy'); emit('uncertain');
      log('unknown', '结果未知 · ' + spec.label, '请求超时，服务端是否已写入无法判定；已锁定 ' + domain + ' 域写入');
      toast('提交结果未知，已暂停相关写入，请人工核对', 'warn', 4200);
      return { ok: false, unknown: true, uncertain: u };
    }

    let value;
    try { value = spec.apply ? spec.apply() : true; }
    catch (e) {
      S.busy = false; emit('busy');
      log('error', '写入失败 · ' + spec.label, e.message);
      toast(e.message, 'bad');
      return { ok: false, error: e.message };
    }
    await sleep(180);
    const read = spec.readback ? spec.readback() : null;
    log('read', '回读一致 · ' + spec.label, read == null ? '状态已刷新' : String(read));
    S.busy = false; emit('busy'); emit('change');
    if (spec.sound !== false) audio.play(spec.sound || 'ding');
    return { ok: true, value, readback: read };
  }

  async function resolveUncertain(id, verdict) {
    const u = S.uncertain.find(x => x.id === id);
    if (!u) return;
    if (verdict === 'done') {
      log('read', '人工核对：服务端已生效 · ' + u.label, '按核对结果补齐本地状态并解锁');
      if (u.apply) u.apply();
    } else {
      log('info', '人工核对：服务端未生效 · ' + u.label, '本地状态回滚，解锁后可重新提交');
    }
    S.uncertain = S.uncertain.filter(x => x.id !== id);
    emit('uncertain'); emit('change');
    toast('已解锁 ' + u.domain + ' 域写入', 'ok');
  }

  /* ================= 会话 / 账号隔离 ================= */
  function purgeAccountData(keepKey) {
    const before = S.cache.length;
    S.cache = S.cache.filter(c => c.account === keepKey);
    const removed = before - S.cache.length;
    if (S.job && S.job.account !== keepKey) cancelDownload(true);
    const residueCount = S.residues.length;
    S.residues = [];
    if (removed || residueCount) log('info', '账号切换清理', '移除其他账号课件 ' + removed + ' 个，清理残留 .part 目录 ' + residueCount + ' 个');
    S.tool = null; S.toolPanel = null; S.handout = null; S.present = null; S.office = null;
    S.barDetail = false; S.barCollapsed = false;
    if (window.TOOLS) TOOLS.reset();   // 清除旧账号的进行中互动 / 名册 / 分析，避免串号
  }

  function login(key, method) {
    const acc = DATA.accounts.find(a => a.key === key);
    if (!acc) return { ok: false, reason: '账号不存在' };
    if (acc.expired) {
      log('deny', '保存的会话已失效 · ' + acc.name, '请重新扫码或登录');
      return { ok: false, reason: '无法使用保存的会话。请重新扫码或登录。' };
    }
    if (S.account && S.account.key !== key) purgeAccountData(key);
    S.account = acc;
    if (!S.sessionAccounts.some(a => a.key === key)) S.sessionAccounts.push(acc);
    if (!S.vault.includes(key)) { S.vault.unshift(key); store.set('vault', S.vault); }
    S.lesson = null; S.view = 'start'; S.tab = 'handouts'; S.scan = null;
    // 结果未知锁按账号保留：切换/重新登录不清空，避免借切换账号绕过未核对的写入。
    log('read', '登录成功 · ' + acc.name, '方式：' + method + ' · uid ' + acc.uid + ' · 凭据经 DPAPI 加密，未保存密码');
    audio.play('login');
    emit('session'); emit('change');
    const p = prefsFor(key);
    if (p.autoStart && p.classId && p.subjectId) {
      setTimeout(() => { autoStart(); }, 420);
    }
    return { ok: true };
  }

  function logout(remote) {
    const name = S.account ? S.account.name : '';
    if (S.job) cancelDownload(true);
    S.sessionAccounts = remote ? [] : S.sessionAccounts.filter(a => a.key !== (S.account && S.account.key));
    S.lesson = null; S.handout = null; S.present = null; S.office = null; S.tool = null;
    S.view = 'login';
    purgeAccountData(null);
    S.account = null;
    log('info', remote ? '已注销服务端会话 · ' + name : '已退出本工作台 · ' + name, remote ? '同账号其他设备也会退出' : '仅本机退出，不影响教师 APP');
    audio.play('end');
    emit('session'); emit('change');
  }

  function switchAccount(key) {
    if (!S.account || S.account.key === key) return;
    const from = S.account.name;
    const r = login(key, '切换账号');
    if (r.ok) { log('info', '切换账号', from + ' → ' + S.account.name + '；旧课堂工具条、课件与学生数据已清除'); toast('已切换到 ' + S.account.name, 'ok'); }
    else toast(r.reason, 'warn');
  }

  function forget(key) {
    S.vault = S.vault.filter(k => k !== key); store.set('vault', S.vault);
    const a = DATA.accounts.find(x => x.key === key);
    log('info', '从本机移除账号 · ' + (a ? a.name : key), '保险库条目已删除并重新加密落盘');
    emit('change');
  }

  /* ================= 开课（幂等） =================
     用按账号持久化的「服务端课堂登记」模拟真实服务端状态：重启 / 重新登录 /
     多窗口都读取同一登记，进行中的课堂只恢复、不重复创建；已下课的课堂不会被
     自动开课复活。登记只存 lesson_id / 班级 / 学科 / 日期 / 是否结束，不含学生数据。 */
  const today = () => new Date().toISOString().slice(0, 10);
  const saveServerLessons = () => store.set('serverLessons', S.serverLessons);
  const ongoingOf = key => { const rec = key ? S.serverLessons[key] : null; return rec && !rec.closed ? rec : null; };
  function existingLesson() {
    const rec = ongoingOf(S.account && S.account.key);
    return rec ? Object.assign({}, rec, { restored: true }) : null;
  }
  function restoreLesson(rec) {
    S.lesson = {
      id: rec.id, classId: rec.classId, subjectId: rec.subjectId, date: rec.date, closed: false,
      students: DATA.makeRoster(rec.classId), sentHandout: null,
      permissions: [{ id: 10, status: 1 }, { id: 11, status: 1 }, { id: 12, status: 0 }],
      assistant: false, analysis: null,
    };
    S.startedAt = Date.now(); S.view = 'classroom'; S.tab = 'handouts';
    log('read', '恢复进行中的课堂', 'lesson_id ' + rec.id + '（服务端登记，未新建）');
    audio.play('bell'); emit('change');
    return S.lesson;
  }

  async function startLesson(classId, subjectId, silent) {
    if (S.starting) { log('deny', '重复开课被拦截', '已有开课请求在进行中（幂等保护）'); return { ok: false, reason: '正在开课' }; }
    if (S.lesson && !S.lesson.closed) {
      log('info', '恢复已有课堂', 'lesson_id ' + S.lesson.id + ' 未结束，直接恢复而不新建');
      S.view = 'classroom'; emit('change'); return { ok: true, restored: true };
    }
    const ongoing = ongoingOf(S.account && S.account.key);
    if (ongoing) { restoreLesson(ongoing); return { ok: true, restored: true }; }
    const cls = DATA.classes.find(c => c.id === classId);
    if (!cls) return { ok: false, reason: '请选择班级' };
    if (!subjectId) return { ok: false, reason: '请选择学科' };
    S.starting = true; emit('busy');
    const r = await write({
      action: 'start', label: '开始上课', endpoint: '/tea/test/classroom/start/', method: 'POST',
      domain: 'classroom', lesson: false, real: true,
      payload: { classId, subjectId }, idem: 'start:' + S.account.key + ':' + classId + ':' + subjectId + ':' + today(),
      confirmText: silent ? null : '确认为「' + cls.name + ' · ' + subjectName(subjectId) + '」开始一堂课？',
      impact: '创建课堂并使学生端进入课堂状态',
      readbackText: '回读 lesson_id 与班级学科，确认未重复创建',
      apply: () => {
        S.lessonSeq += 1; store.set('lessonSeq', S.lessonSeq);
        S.lesson = {
          id: S.lessonSeq, classId, subjectId, date: today(), closed: false,
          students: DATA.makeRoster(classId), sentHandout: null,
          permissions: [{ id: 10, status: 1 }, { id: 11, status: 1 }, { id: 12, status: 0 }],
          assistant: false, analysis: null,
        };
        S.serverLessons[S.account.key] = { id: S.lesson.id, classId, subjectId, date: S.lesson.date, closed: false };
        saveServerLessons();
        S.startedAt = Date.now(); S.view = 'classroom'; S.tab = 'handouts';
        return S.lesson.id;
      },
      readback: () => 'lesson_id=' + S.lesson.id + ' · ' + cls.name + ' · ' + subjectName(subjectId),
      sound: 'bell',
    });
    S.starting = false; emit('busy'); emit('change');
    return r;
  }
  const subjectName = id => (DATA.subjects.find(s => s.id === id) || { name: '—' }).name;

  async function autoStart() {
    if (!S.account) return;
    const p = prefsFor(S.account.key);
    const existing = existingLesson();
    if (existing) { restoreLesson(existing); return; }
    if (!p.classId || !p.subjectId) return;
    const r = await startLesson(p.classId, p.subjectId, true);
    if (!r.ok && !r.cancelled) toast('自动开课未完成：' + (r.reason || '请手动开课'), 'warn');
  }

  async function endLesson() {
    if (S.tool) { toast('请先结束进行中的互动', 'warn'); return { ok: false }; }
    const r = await write({
      action: 'end', label: '下课', endpoint: '/tea/test/classroom/end/', method: 'POST',
      payload: { lessonId: S.lesson.id }, confirmText: '确认下课？下课后课堂进入回看模式，不可再写入。',
      impact: '结束课堂，学生端退出课堂',
      apply: () => {
        S.lesson.closed = true; S.present = null; S.office = null; S.view = 'start';
        const rec = S.serverLessons[S.account.key];
        if (rec && rec.id === S.lesson.id) { rec.closed = true; saveServerLessons(); }
        return true;
      },
      readback: () => '课堂 ' + S.lesson.id + ' closed=true',
      sound: 'end',
    });
    if (r.ok) { toast('已下课', 'ok'); emit('change'); }
    return r;
  }

  /* ================= 下载 ================= */
  function cacheOf(handoutId, key) { return S.cache.find(c => c.handoutId === handoutId && c.key === key && c.account === (S.account && S.account.key)); }

  function download(handoutId, key) {
    if (!S.account) return;
    if (S.job) { toast('当前已有下载任务，请等待或先取消', 'warn'); log('deny', '重复下载被拦截', '同一时刻只允许一个下载任务'); return; }
    if (!S.env.net) { toast('断网状态无法下载，可直接放映已下载课件', 'warn'); return; }
    const m = materialsOf(handoutId).find(x => x.key === key);
    if (!m) { toast('课件已改变，请重新选择', 'bad'); return; }
    if (m.oversize || m.size > MAX_DOWNLOAD) {
      log('error', '下载被拒绝 · ' + m.name, '课件超过 400 MB 上限');
      toast('课件超过 400 MB，请改用在线预览或应用内静态版', 'bad', 3600);
      return;
    }
    const cached = cacheOf(handoutId, key);
    if (cached) { toast('课件已在本机缓存，直接打开', 'info'); openAsset(cached); return; }

    const job = S.job = {
      account: S.account.key, handoutId, key, m, received: 0,
      total: m.unknownSize ? 0 : m.size, stage: 'downloading', name: m.name,
      aborted: false, failedOnce: false, startedAt: Date.now(), speed: 0,
    };
    log('write', '开始下载 · ' + m.name, 'GET /api/courseware/' + handoutId + '/' + key + (job.total ? ' · ' + mb(job.total) : ' · 无 content-length'));
    emit('download');
    const r = rng(handoutId * 31 + key + 7);
    const tick = () => {
      if (!S.job || S.job !== job || job.aborted) return;
      const chunk = Math.round((0.55 + r() * 2.1) * 1048576);
      job.received = Math.min(job.total || Infinity, job.received + chunk);
      job.speed = chunk / 0.14;
      if (S.env.fault && !job.failedOnce && job.total && job.received > job.total * 0.55) {
        job.failedOnce = true; finishJob('error', '网络连接中断，课件未下载完整'); return;
      }
      const target = job.total || m.size || 12 * 1048576;
      if (job.received >= target) { job.received = target; verify(); return; }
      emit('download');
      job.timer = setTimeout(tick, 140);
    };
    const verify = async () => {
      job.stage = 'verifying'; emit('download');
      log('write', '校验课件 · ' + m.name, '检查文件头签名与长度');
      await sleep(520);
      if (job.aborted) return;
      if (m.corrupt) { finishJob('error', '课件文件格式与下载内容不符（签名校验失败）'); return; }
      job.stage = 'downloaded';
      S.cache.push({
        account: job.account, handoutId, key, name: m.name, ext: m.ext, size: job.received,
        deck: m.deck, at: new Date(), file: '%APPDATA%/fiveg-classroom/courseware/' + FG.uid('u') + '/' + m.name,
        animated: !!m.animated, media: !!m.media,
      });
      log('read', '下载完成并校验通过 · ' + m.name, mb(job.received) + ' · 已写入本机缓存');
      audio.play('pop'); emit('download');
      await sleep(240);
      if (job.aborted) return;
      const entry = cacheOf(handoutId, key);
      S.job = null; emit('download');
      openAsset(entry);
    };
    job.timer = setTimeout(tick, 160);
  }

  function finishJob(stage, message) {
    const job = S.job; if (!job) return;
    job.aborted = true; clearTimeout(job.timer);
    S.residues.push({ account: job.account, name: job.name + '.part' });
    S.job = null;
    S.residues = S.residues.filter(x => x.account !== job.account);
    log(stage === 'cancelled' ? 'info' : 'error', (stage === 'cancelled' ? '下载已取消 · ' : '下载失败 · ') + job.name, message + '（已清理 download.part 临时目录）');
    if (stage === 'cancelled') toast('下载已取消，临时文件已清理', 'info');
    else { toast(message, 'bad', 4000); audio.play('error'); }
    S.lastDownloadError = { handoutId: job.handoutId, key: job.key, message };
    emit('download'); emit('change');
  }
  function cancelDownload(silent) {
    if (!S.job) return;
    if (silent) { const j = S.job; j.aborted = true; clearTimeout(j.timer); S.job = null; emit('download'); return; }
    finishJob('cancelled', '用户取消');
  }
  function retryDownload() {
    const e = S.lastDownloadError; if (!e) return;
    S.lastDownloadError = null;
    download(e.handoutId, e.key);
  }
  function clearCache(entry) {
    S.cache = S.cache.filter(c => c !== entry);
    log('info', '清理本机课件 · ' + entry.name, '已删除缓存目录');
    toast('已清理 ' + entry.name, 'ok'); emit('change');
  }

  /* ================= 打开课件 ================= */
  function openAsset(entry, forcePref) {
    if (!entry) return;
    const pref = forcePref || S.env.office;
    if (entry.ext === '.pdf' || pref === 'internal') return openInternal(entry);
    if (pref === 'system') {
      if (!S.env.hasPpt && !S.env.hasWps) {
        log('error', '系统无法打开课件 · ' + entry.name, '没有可用的文件关联，可使用应用内放映');
        toast('系统无法打开课件，可使用应用内放映', 'bad', 3600);
        S.lastDownloadError = null; emit('change'); return;
      }
      return openOffice(entry, S.env.hasPpt ? 'PowerPoint' : 'WPS 演示');
    }
    if (pref === 'powerpoint' && !S.env.hasPpt) { toast('PowerPoint 未找到，可切换系统默认或应用内放映', 'bad', 3800); log('error', 'PowerPoint 未找到', 'App Paths 与 Program Files 均未命中 POWERPNT.EXE'); emit('change'); return; }
    if (pref === 'wps' && !S.env.hasWps) { toast('WPS 未找到，可切换系统默认或应用内放映', 'bad', 3800); log('error', 'WPS 未找到', 'App Paths 未命中 wpp.exe'); emit('change'); return; }
    return openOffice(entry, pref === 'powerpoint' ? 'PowerPoint' : 'WPS 演示');
  }

  function openOffice(entry, app) {
    S.office = { app, name: entry.name, deckId: entry.deck, slide: 1, showing: false, entry };
    S.present = null; S.view = 'office';
    log('write', '已交给本地应用 · ' + entry.name, app + ' 打开（编辑窗口，不显示课堂浮条）');
    emit('change');
    if (!S.env.watch) {
      setTimeout(() => {
        log('error', '无法监测放映窗口', 'PowerShell 监测不可用；你仍可切换应用内放映');
        toast('无法监测 Office 放映窗口，可改用应用内放映', 'warn', 4200);
        emit('change');
      }, 900);
      return;
    }
    setTimeout(() => { log('read', 'PowerShell 已附着 Office 窗口', '当前为编辑状态，浮条保持隐藏'); emit('change'); }, 900);
  }

  function officeShow(on) {
    if (!S.office) return;
    S.office.showing = on;
    if (on) {
      S.view = 'present';
      S.present = { mode: 'office', deckId: S.office.deckId, page: S.office.slide, name: S.office.name, converted: false, lostMedia: false, app: S.office.app };
      log('read', '检测到放映窗口 · ' + S.office.app, '浮条已出现在实际放映屏幕底部');
      audio.play('nav');
    } else {
      S.office.slide = S.present ? S.present.page : S.office.slide;
      S.present = null; S.view = 'office';
      log('info', '退出放映', '浮条已隐藏，回到编辑窗口');
    }
    emit('change');
  }

  async function openInternal(entry) {
    entry = entry || S.cache.filter(c => c.account === (S.account && S.account.key)).slice(-1)[0];
    if (!entry) { toast('请先下载课件', 'warn'); return; }
    if (S.account && entry.account !== S.account.key) { toast('请下载当前账号的课件', 'bad'); return; }
    if (entry.size > MAX_INTERNAL) { toast('课件过大，请使用 Office 放映', 'bad'); return; }
    let converted = false, lost = false;
    if (entry.ext !== '.pdf') {
      if (!S.env.lo) {
        log('error', '应用内放映不可用 · ' + entry.name, '未安装 LibreOffice 转换器');
        toast('应用内播放 PPT 需要安装 LibreOffice；也可以直接打开 PDF 课件', 'bad', 4600);
        emit('change'); return;
      }
      S.converting = { name: entry.name }; emit('download');
      log('write', 'LibreOffice 转换 · ' + entry.name, 'soffice --headless --convert-to pdf');
      await sleep(1300);
      S.converting = null;
      if (S.env.fault) {
        log('error', '转换失败 · ' + entry.name, 'soffice 返回非零退出码，可改用 Office 放映');
        toast('转换失败，请改用 Office 放映或下载 PDF 版本', 'bad', 4000); emit('download'); emit('change'); return;
      }
      converted = true; lost = !!(entry.animated || entry.media);
      log('read', '转换完成 · ' + entry.name, lost ? '静态 PDF：动画与嵌入媒体不可播放' : '静态 PDF 就绪');
    }
    S.office = null;
    S.present = { mode: 'internal', deckId: entry.deck, page: 1, name: entry.name, converted, lostMedia: lost, entry };
    S.view = 'present';
    audio.play('nav');
    emit('download'); emit('change');
  }

  function closePresent() {
    if (S.present && S.present.mode === 'office' && S.office) { officeShow(false); return; }
    S.present = null; S.view = S.lesson ? 'classroom' : 'start';
    log('info', '退出应用内放映', '浮条已隐藏');
    emit('change');
  }

  /* ================= 环境 ================= */
  function setEnv(patch) {
    Object.assign(S.env, patch);
    if (!S.env.dual) S.env.slideDisplay = 'a';
    else if (S.env.slideDisplay === 'a' && patch.dual) S.env.slideDisplay = 'b';
    saveEnv(); emit('env'); emit('change');
  }
  function resetEnv() { S.env = Object.assign({}, defaultEnv); saveEnv(); emit('env'); emit('change'); toast('显示与运行环境已重置', 'ok'); }
  function randomEnv() {
    const r = Math.random;
    const res = FG.pick(['1920x1080', '2560x1440', '3840x2160', '1366x768'], r);
    setEnv({
      res, dpi: FG.pick([100, 125, 150, 175], r), dual: r() > 0.4,
      office: FG.pick(['system', 'powerpoint', 'wps', 'internal'], r),
      hasPpt: r() > 0.25, hasWps: r() > 0.5, lo: r() > 0.3, watch: r() > 0.2,
      net: r() > 0.15, font: 100, contrast: 0,
    });
    toast('已随机生成验收场景，请留意环境与提示', 'info', 3200);
  }

  const slideMonitor = () => (S.env.dual ? S.env.slideDisplay : 'a');
  const appMonitor = () => (S.env.dual && S.view === 'present' ? (S.env.slideDisplay === 'a' ? 'b' : 'a') : 'a');

  return {
    S, prefsFor, setPrefs, resOf, logical, handoutRows, materialsOf, questionsOf, subjectName,
    write, resolveUncertain, gateReason, login, logout, switchAccount, forget, purgeAccountData,
    startLesson, endLesson, autoStart, existingLesson, restoreLesson, ongoingOf, today,
    download, cancelDownload, retryDownload, clearCache, cacheOf, openAsset, openInternal, openOffice, officeShow, closePresent,
    setEnv, resetEnv, randomEnv, slideMonitor, appMonitor, MAX_DOWNLOAD,
  };
})();