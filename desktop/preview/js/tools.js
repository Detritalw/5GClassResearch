/* 课中互动：点名 / 抢答 / 快速作答 / 拍照作答 / 加减分 / 更多（名册·排名·教具·助手·分析·下课）
   SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
window.TOOLS = (function () {
  const { el, icon, esc, audio, toast, log, emit, clamp, mmss, avatarColor, rng } = FG;
  const S = ENGINE.S;
  const LABEL = { roll: '点名', race: '抢答', quick: '快速作答', photo: '拍照作答', score: '加减分', more: '更多' };
  const ICON = { roll: 'hand', race: 'bolt', quick: 'clipboard-task', photo: 'camera', score: 'star', more: 'more' };

  const T = {
    active: null, results: null, poll: null, spin: null,
    roll: { name: '', spinning: false, picked: null },
    race: { entries: [] },
    quick: { q: DATA.quickQuestions[0], answers: [], closed: false },
    photo: { subs: [], correcting: false, grades: {} },
    score: { selected: new Set(), points: 1 },
    more: null,
    rankAsc: false,
    timer: { total: 60, left: 60, running: false, handle: null },
    groups: [], dice: 0,
    ai: { text: '', streaming: false, handle: null, asked: '' },
    analysis: null,
  };

  const students = () => (S.lesson ? S.lesson.students : []);
  const online = () => students().filter(s => s.online);
  const mayWrite = () => S.lesson && !S.lesson.closed;
  const perm = id => S.lesson && S.lesson.permissions.some(p => p.id === id && p.status === 1);

  function reset() {
    stopPoll(); clearInterval(T.spin); clearTimeout(T.ai.handle);
    T.active = null; T.results = null; T.roll = { name: '', spinning: false, picked: null };
    T.race = { entries: [] }; T.quick = { q: DATA.quickQuestions[0], answers: [], closed: false };
    T.photo = { subs: [], correcting: false, grades: {} };
    T.score = { selected: new Set(), points: 1 }; T.more = null; T.analysis = null;
    T.groups = []; T.ai = { text: '', streaming: false, handle: null, asked: '' };
    stopTimer();
  }
  function stopPoll() { if (T.poll) { clearInterval(T.poll); T.poll = null; } }
  function stopTimer() { if (T.timer.handle) clearInterval(T.timer.handle); T.timer.handle = null; T.timer.running = false; }

  /* ---------------- 发起 / 结束 ---------------- */
  async function start(kind) {
    if (T.active) { toast('已有进行中的互动，请先结束', 'warn'); return; }
    if (!mayWrite()) { toast('课堂已结束或处于回看模式', 'warn'); return; }
    const r = await ENGINE.write({
      action: 'tool-start', label: '发起' + LABEL[kind], endpoint: '/tea/test/classroom/tool/start/', method: 'POST',
      payload: { kind, lessonId: S.lesson.id }, idem: 'tool:' + S.lesson.id + ':' + kind + ':' + Date.now().toString(36),
      confirmText: '确认向「' + className() + '」发起' + LABEL[kind] + '？学生端会立即收到。',
      impact: '学生端弹出' + LABEL[kind] + '界面',
      readbackText: '回读 objectId 与 status，确认只有一个进行中互动',
      apply: () => {
        T.active = { kind, objectId: 60000 + Math.floor(Math.random() * 9000), startedAt: Date.now(), stopped: false, timedOut: false };
        T.results = null;
        if (kind === 'roll') startRoll();
        if (kind === 'race') startRace();
        if (kind === 'quick') startQuick();
        if (kind === 'photo') startPhoto();
        return T.active.objectId;
      },
      readback: () => 'objectId=' + T.active.objectId + ' · kind=' + kind + ' · status=进行中',
      sound: kind === 'race' ? 'buzz' : 'nav',
    });
    if (r.ok) { emit('tool'); startWatchdog(); }
    return r;
  }

  function startWatchdog() {
    stopPoll();
    T.poll = setInterval(() => {
      if (!T.active || T.active.stopped) { stopPoll(); return; }
      const el2 = (Date.now() - T.active.startedAt) / 1000;
      if (el2 > 120 && !T.active.timedOut) {
        T.active.timedOut = true;
        log('unknown', '互动等待超时 · ' + LABEL[T.active.kind], '已等待 120 秒，请结束互动');
        toast('等待已到时限，请结束互动', 'warn'); emit('tool');
      }
    }, 1000);
  }

  async function end() {
    if (!T.active) return;
    const kind = T.active.kind;
    const oid = T.active.objectId;
    const r = await ENGINE.write({
      action: 'tool-end', label: '结束' + LABEL[kind], endpoint: '/tea/test/classroom/tool/end/', method: 'POST',
      payload: { objectId: oid }, confirmText: '确认结束当前' + LABEL[kind] + '？结束后学生端关闭作答。',
      impact: '停止学生作答并固化结果',
      apply: () => {
        T.active.stopped = true; T.quick.closed = true; T.roll.spinning = false;
        clearInterval(T.spin); stopPoll();
        T.results = snapshot(kind);
        return true;
      },
      readback: () => 'objectId=' + oid + ' · status=已结束',
      sound: 'pop',
    });
    // 结束后清空进行中互动（保留 T.results 供结果展示），否则同一堂课无法再发起新互动。
    if (r.ok) { T.active = null; emit('change'); }
    return r;
  }

  function snapshot(kind) {
    if (kind === 'quick') return { kind, answers: T.quick.answers.slice(), q: T.quick.q };
    if (kind === 'race') return { kind, entries: T.race.entries.slice() };
    if (kind === 'photo') return { kind, subs: T.photo.subs.slice() };
    if (kind === 'roll') return { kind, picked: T.roll.picked };
    return { kind };
  }
  const className = () => { const c = DATA.classes.find(x => S.lesson && x.id === S.lesson.classId); return c ? c.name : '—'; };

  /* ---------------- 点名 ---------------- */
  function startRoll() {
    T.roll.spinning = true; T.roll.picked = null;
    const pool = online().length ? online() : students();
    let n = 0;
    T.spin = setInterval(() => {
      T.roll.name = FG.pick(pool).name; audio.play('roll'); n++;
      emit('tool');
      if (n > 22) {
        clearInterval(T.spin);
        const chosen = FG.pick(pool);
        T.roll.name = chosen.name; T.roll.picked = chosen; T.roll.spinning = false;
        T.active.studentId = chosen.id; T.active.studentName = chosen.name;
        audio.play('buzz');
        log('read', '点名命中 · ' + chosen.name, 'objectId=' + T.active.objectId + ' · 等待教师判定');
        emit('tool');
      }
    }, 78);
  }
  async function markRoll(state) {
    if (!T.roll.picked) return;
    const st = T.roll.picked;
    const oid = T.active.objectId;
    const r = await ENGINE.write({
      action: 'roll-mark', label: '点名判定：' + state, endpoint: '/tea/test/classroom/tool/end/', method: 'POST',
      payload: { objectId: oid, stuId: st.id, result: state },
      confirmText: '确认将 ' + st.name + ' 的点名结果记为「' + state + '」？',
      apply: () => { T.active.stopped = true; T.results = { kind: 'roll', picked: st, state }; stopPoll(); return true; },
      readback: () => st.name + ' → ' + state,
      sound: state === '已到' ? 'ding' : 'thud',
    });
    if (r.ok) {
      if (state === '已到') await award([st.id], 1, '点名积极参与');
      T.active = null;   // 判定完成即结束本轮点名，允许继续发起新互动
    }
    emit('change');
  }

  /* ---------------- 抢答 ---------------- */
  function startRace() {
    T.race.entries = [];
    const pool = online().slice();
    const r = rng(T.active.objectId);
    const count = Math.min(pool.length, 5 + Math.floor(r() * 4));
    const chosen = pool.sort(() => r() - 0.5).slice(0, count);
    chosen.forEach((st, i) => {
      const delay = 700 + r() * 5200 + i * 120;
      setTimeout(() => {
        if (!T.active || T.active.kind !== 'race' || T.active.stopped) return;
        T.race.entries.push({ id: st.id, name: st.name, ms: Math.round(delay) });
        T.race.entries.sort((a, b) => a.ms - b.ms);
        if (T.race.entries.length === 1) {
          T.active.studentId = st.id; T.active.studentName = st.name;
          audio.play('buzz');
          log('read', '抢答第一名 · ' + st.name, (delay / 1000).toFixed(2) + 's · objectId=' + T.active.objectId);
        } else audio.play('tick');
        emit('tool');
      }, delay);
    });
  }

  /* ---------------- 快速作答 ---------------- */
  function startQuick() {
    T.quick.answers = []; T.quick.closed = false;
    const q = T.quick.q;
    const pool = online().slice();
    const r = rng(T.active.objectId + 13);
    pool.forEach(st => {
      if (r() < 0.08) return;                       // 少数未作答
      const delay = 1200 + r() * 13000;
      const correct = r() < 0.68;
      let opt = q.answer;
      if (!correct) { const others = q.options.map((_, i) => i).filter(i => i !== q.answer); opt = FG.pick(others, r); }
      setTimeout(() => {
        if (!T.active || T.active.kind !== 'quick' || T.active.stopped) return;
        if (T.quick.answers.some(a => a.id === st.id)) return;
        T.quick.answers.push({ id: st.id, name: st.name, opt, correct, ms: Math.round(delay) });
        audio.play('tick'); emit('tool');
      }, delay);
    });
  }
  function quickStats() {
    const q = T.quick.q, total = online().length || 1;
    const counts = q.options.map((_, i) => T.quick.answers.filter(a => a.opt === i).length);
    const done = T.quick.answers.length;
    const right = T.quick.answers.filter(a => a.correct).length;
    return { counts, done, total, right, rate: done ? Math.round(right / done * 100) : 0 };
  }

  /* ---------------- 拍照作答 ---------------- */
  function startPhoto() {
    T.photo.subs = []; T.photo.grades = {}; T.photo.correcting = false;
    const pool = online().slice();
    const r = rng(T.active.objectId + 29);
    const chosen = pool.sort(() => r() - 0.5).slice(0, Math.min(8, pool.length));
    chosen.forEach((st, i) => {
      setTimeout(() => {
        if (!T.active || T.active.kind !== 'photo' || T.active.stopped) return;
        T.photo.subs.push({ id: st.id, name: st.name, seed: T.active.objectId + i * 7, at: Date.now() });
        audio.play('pop');
        log('read', '收到拍照作答 · ' + st.name, '3 秒轮询命中新提交，立即补一次短轮询');
        emit('tool');
      }, 1500 + i * (1100 + r() * 900));
    });
  }
  async function grade(sub, verdict) {
    const pts = verdict === 'ok' ? 2 : verdict === 'half' ? 1 : 0;
    const vlabel = { ok: '正确', half: '部分正确', no: '错误' }[verdict];
    const r = await ENGINE.write({
      action: 'correction', label: '拍照批改：' + sub.name, endpoint: '/tea/test/teaching/correction/submit/', method: 'POST',
      payload: { objectId: T.active ? T.active.objectId : 0, stuId: sub.id, verdict, score: pts },
      confirmText: '确认将 ' + sub.name + ' 的拍照作答判为「' + vlabel + '」（' + (pts > 0 ? '+' : '') + pts + ' 分）？批改写入会记录到该生成绩。',
      impact: '写入该生批改结果与得分',
      apply: () => { T.photo.grades[sub.id] = verdict; return verdict; },
      readback: () => sub.name + ' → ' + vlabel + ' ' + (pts > 0 ? '+' : '') + pts,
      sound: verdict === 'no' ? 'thud' : 'ding',
    });
    if (r.ok && pts) addPoints([sub.id], pts);
    emit('tool');
  }
  async function toggleCorrecting() {
    const next = !T.photo.correcting;
    const r = await ENGINE.write({
      action: 'correction-state', label: next ? '开始拍照批改' : '结束拍照批改',
      endpoint: '/tea/test/classroom/screenshot/correction/', method: 'GET',
      payload: { objectId: T.active.objectId, active: next, correctType: 1 },
      confirmText: '确认' + (next ? '开始' : '结束') + '拍照批改？该接口为 GET 写入，超时会进入结果未知锁。',
      impact: '切换学生端批改状态',
      apply: () => { T.photo.correcting = next; return next; },
      readback: () => 'correcting=' + next,
    });
    if (r.ok) emit('tool');
  }

  /* ---------------- 加减分 ---------------- */
  function addPoints(ids, delta) {
    students().forEach(s => { if (ids.includes(s.id)) s.points = clamp(s.points + delta, -999, 999); });
  }
  async function award(ids, delta, reason) {
    if (!ids.length) { toast('请先选择学生', 'warn'); return; }
    const names = students().filter(s => ids.includes(s.id)).map(s => s.name);
    const r = await ENGINE.write({
      action: 'score', label: '课中' + (delta >= 0 ? '加' : '减') + '分', endpoint: '/tea/test/classroom/score/', method: 'POST',
      payload: { students: ids, score: delta, objectId: T.active ? T.active.objectId : undefined, reason },
      confirmText: '确认给 ' + names.slice(0, 6).join('、') + (names.length > 6 ? ' 等 ' + names.length + ' 名学生' : '') + ' 记 ' + (delta > 0 ? '+' : '') + delta + ' 分？',
      impact: '写入学生课堂积分，学生端即时可见',
      readbackText: '回读学生分数并与本地比对',
      apply: () => { addPoints(ids, delta); return delta; },
      readback: () => names.slice(0, 3).map(n => { const s = students().find(x => x.name === n); return n + '=' + (s ? s.points : '?'); }).join(' · '),
      sound: delta >= 0 ? 'ding' : 'thud',
    });
    if (r.ok) { T.score.selected.clear(); emit('tool'); emit('change'); }
    else if (r.denied) toast('评分未提交，已保留选择', 'warn');
    return r;
  }

  /* ---------------- 教具 ---------------- */
  function startTimer(sec) {
    stopTimer(); T.timer.total = sec; T.timer.left = sec; T.timer.running = true;
    audio.play('nav');
    T.timer.handle = setInterval(() => {
      T.timer.left--;
      if (T.timer.left <= 5 && T.timer.left > 0) audio.play('tick');
      if (T.timer.left <= 0) { stopTimer(); T.timer.left = 0; audio.play('bell'); toast('计时结束', 'ok'); }
      emit('tool');
    }, 1000);
    emit('tool');
  }
  function makeGroups(n) {
    const pool = online().slice().sort(() => Math.random() - 0.5);
    const g = Array.from({ length: n }, () => []);
    pool.forEach((s, i) => g[i % n].push(s));
    T.groups = g; audio.play('pop'); emit('tool');
  }

  /* ---------------- 吉仔助手（模拟 SSE） ---------------- */
  const AI_ANSWER = '【吉仔助手 · 本地模拟流】\n\n围绕「一次函数的图象与性质」，建议这样收口：\n\n1. 先让两名学生分别说出 k 与 b 的几何意义，教师板书 y = kx + b。\n2. 用同一直线族的平移动画追问：b 从 1 变到 −2，图象怎么动？\n3. 针对本节课快速作答正确率偏低的选项，回到「经过象限」的表格逐行核对。\n4. 布置分层作业：基础层完成课本 P93 练习 1、2；提升层完成习题 19.2 第 4 题并说明理由。\n\n可直接生成教案片段或课堂报告；真实环境需 assistant SSE 接口与教材上下文授权。';
  function askAI(q) {
    clearTimeout(T.ai.handle);
    T.ai.asked = q; T.ai.text = ''; T.ai.streaming = true;
    log('write', '吉仔助手请求（模拟 SSE）', q);
    let i = 0;
    const step = () => {
      if (!T.ai.streaming) return;
      i += 2 + Math.floor(Math.random() * 4);
      T.ai.text = AI_ANSWER.slice(0, i);
      emit('tool');
      if (i < AI_ANSWER.length) T.ai.handle = setTimeout(step, 34);
      else { T.ai.streaming = false; log('read', '吉仔助手流结束', '共 ' + AI_ANSWER.length + ' 字符'); emit('tool'); }
    };
    step();
  }
  async function toggleAssistant() {
    const next = !S.lesson.assistant;
    const r = await ENGINE.write({
      action: 'assistant', label: next ? '开启吉仔助手' : '关闭吉仔助手', endpoint: '/tea/test/classroom/ai/' + (next ? 'begin' : 'end') + '/', method: 'POST',
      payload: { lessonId: S.lesson.id, active: next },
      confirmText: '确认' + (next ? '开启' : '关闭') + '吉仔助手？开启后学生可与助手对话。',
      impact: '改变学生端 AI 助手可用状态（需权限 id=11）',
      apply: () => { S.lesson.assistant = next; return next; },
      readback: () => 'aiActive=' + next,
    });
    if (r.ok) emit('tool');
  }

  /* ---------------- 课堂分析 ---------------- */
  async function makeAnalysis() {
    const r = await ENGINE.write({
      action: 'analysis', label: '生成课堂分析', endpoint: '/tea/test/classroom/make_lesson_analysis/', method: 'POST',
      payload: { lessonId: S.lesson.id }, confirmText: '确认生成本节课的课堂分析？',
      impact: '生成分析报告，教师端可见',
      apply: () => {
        const st = students(), on = st.filter(s => s.online).length;
        const r2 = rng(S.lesson.id);
        T.analysis = {
          online: on, total: st.length,
          participation: Math.round(on / st.length * 100),
          timeline: Array.from({ length: 12 }, (_, i) => ({ t: i * 4, v: Math.round(45 + r2() * 52) })),
          knowledge: [
            { name: '一次函数图象', v: 82 }, { name: 'k、b 的符号', v: 61 },
            { name: '图象平移', v: 74 }, { name: '数形结合解不等式', v: 55 }, { name: '两点法作图', v: 91 },
          ],
          tools: [{ name: '点名', v: 3 }, { name: '抢答', v: 2 }, { name: '快速作答', v: 4 }, { name: '拍照作答', v: 1 }, { name: '加减分', v: 9 }],
          groups: Array.from({ length: 7 }, (_, i) => ({ name: '第' + (i + 1) + '组', v: st.filter(s => s.group === i + 1).reduce((a, b) => a + b.points, 0) })),
          answers: T.quick.answers.length,
        };
        S.lesson.analysis = T.analysis;
        return true;
      },
      readback: () => '分析已生成 · 参与率 ' + T.analysis.participation + '%',
    });
    if (r.ok) { T.more = 'analysis'; emit('tool'); }
  }

  /* ---------------- SVG 图表 ---------------- */
  const NS = 'http://www.w3.org/2000/svg';
  const sv = (tag, attrs, kids) => {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs || {}) n.setAttribute(k, attrs[k]);
    (kids || []).forEach(c => n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c));
    return n;
  };
  function tipFor(box) {
    const tip = el('div', { class: 'chart-tip' });
    box.appendChild(tip);
    return {
      show(e, text) {
        tip.textContent = text; tip.style.opacity = '1';
        const r = box.getBoundingClientRect();
        tip.style.left = Math.min(r.width - 140, Math.max(0, e.clientX - r.left + 12)) + 'px';
        tip.style.top = (e.clientY - r.top - 34) + 'px';
      },
      hide() { tip.style.opacity = '0'; },
    };
  }
  function hbars(data, unit) {
    const box = el('div', { class: 'chartbox' });
    const max = Math.max(1, ...data.map(d => d.v));
    const rowH = 26, w = 460, h = data.length * rowH + 8;
    const svg = sv('svg', { viewBox: '0 0 ' + w + ' ' + h, height: h });
    const tip = tipFor(box);
    data.forEach((d, i) => {
      const y = i * rowH + 4, bw = (w - 190) * d.v / max;
      const c = 'var(--chart-' + (i % 6 + 1) + ')';
      svg.appendChild(sv('text', { x: 0, y: y + 15, 'font-size': 12, fill: 'var(--text-2)' }, [d.name]));
      svg.appendChild(sv('rect', { x: 128, y: y + 3, width: w - 190, height: 15, rx: 5, fill: 'var(--surface-3)', stroke: 'var(--line)' }));
      const bar = sv('rect', { x: 128, y: y + 3, width: Math.max(3, bw), height: 15, rx: 5, fill: c });
      bar.style.cursor = 'pointer';
      bar.addEventListener('mousemove', e => tip.show(e, d.name + '：' + d.v + (unit || '')));
      bar.addEventListener('mouseleave', () => tip.hide());
      svg.appendChild(bar);
      svg.appendChild(sv('text', { x: w - 52, y: y + 15, 'font-size': 12, fill: c, 'font-weight': 700 }, [d.v + (unit || '')]));
    });
    box.appendChild(svg); return box;
  }
  function donut(data) {
    const box = el('div', { class: 'chartbox', style: { display: 'flex', gap: '16px', alignItems: 'center' } });
    const total = data.reduce((a, b) => a + b.v, 0) || 1;
    const svg = sv('svg', { viewBox: '0 0 120 120', width: 120, height: 120 });
    const tip = tipFor(box);
    let acc = 0;
    data.forEach((d, i) => {
      const frac = d.v / total, a0 = acc * 2 * Math.PI - Math.PI / 2;
      acc += frac; const a1 = acc * 2 * Math.PI - Math.PI / 2;
      const R = 52, r2 = 32, cx = 60, cy = 60;
      const p = (ang, rad) => [cx + rad * Math.cos(ang), cy + rad * Math.sin(ang)];
      const [x0, y0] = p(a0, R), [x1, y1] = p(a1, R), [x2, y2] = p(a1, r2), [x3, y3] = p(a0, r2);
      const large = frac > 0.5 ? 1 : 0;
      const path = sv('path', {
        d: `M${x0} ${y0} A${R} ${R} 0 ${large} 1 ${x1} ${y1} L${x2} ${y2} A${r2} ${r2} 0 ${large} 0 ${x3} ${y3} Z`,
        fill: 'var(--chart-' + (i % 6 + 1) + ')', opacity: .92,
      });
      path.style.cursor = 'pointer';
      path.addEventListener('mousemove', e => tip.show(e, d.name + '：' + d.v + ' 次（' + Math.round(frac * 100) + '%）'));
      path.addEventListener('mouseleave', () => tip.hide());
      svg.appendChild(path);
    });
    svg.appendChild(sv('text', { x: 60, y: 57, 'text-anchor': 'middle', 'font-size': 19, 'font-weight': 800, fill: 'var(--text)' }, [String(total)]));
    svg.appendChild(sv('text', { x: 60, y: 73, 'text-anchor': 'middle', 'font-size': 9, fill: 'var(--text-3)' }, ['互动次数']));
    const legend = el('div', { class: 'col', style: { gap: '5px', fontSize: '11.5px' } },
      data.map((d, i) => el('div', { class: 'row', style: { gap: '7px' } }, [
        el('i', { style: { width: '9px', height: '9px', borderRadius: '3px', background: 'var(--chart-' + (i % 6 + 1) + ')', display: 'inline-block' } }),
        el('span', { text: d.name }), el('b', { class: 'num', style: { marginLeft: 'auto', color: 'var(--chart-' + (i % 6 + 1) + ')' }, text: String(d.v) }),
      ])));
    box.append(svg, legend); return box;
  }
  function area(points) {
    const box = el('div', { class: 'chartbox' });
    const w = 460, h = 130, pad = 22;
    const max = 100, n = points.length;
    const X = i => pad + i * (w - pad * 2) / (n - 1);
    const Y = v => h - 20 - (v / max) * (h - 40);
    const svg = sv('svg', { viewBox: `0 0 ${w} ${h}`, height: h });
    const tip = tipFor(box);
    const defs = sv('defs');
    const lg = sv('linearGradient', { id: 'ag' + Math.random().toString(36).slice(2, 6), x1: 0, y1: 0, x2: 0, y2: 1 });
    lg.appendChild(sv('stop', { offset: '0%', 'stop-color': 'var(--accent)', 'stop-opacity': .35 }));
    lg.appendChild(sv('stop', { offset: '100%', 'stop-color': 'var(--accent)', 'stop-opacity': .04 }));
    defs.appendChild(lg); svg.appendChild(defs);
    [0, 50, 100].forEach(v => {
      svg.appendChild(sv('line', { x1: pad, y1: Y(v), x2: w - pad, y2: Y(v), stroke: 'var(--line)' }));
      svg.appendChild(sv('text', { x: 0, y: Y(v) + 4, 'font-size': 9, fill: 'var(--text-3)' }, [v + '%']));
    });
    let d = `M${X(0)} ${Y(points[0].v)}`, up = '';
    points.forEach((p, i) => { if (i) { d += ` L${X(i)} ${Y(p.v)}`; } });
    up = d + ` L${X(n - 1)} ${h - 20} L${X(0)} ${h - 20} Z`;
    svg.appendChild(sv('path', { d: up, fill: 'url(#' + lg.id + ')' }));
    svg.appendChild(sv('path', { d, fill: 'none', stroke: 'var(--accent)', 'stroke-width': 2.4, 'stroke-linejoin': 'round' }));
    points.forEach((p, i) => {
      const c = sv('circle', { cx: X(i), cy: Y(p.v), r: 4, fill: 'var(--surface)', stroke: 'var(--accent)', 'stroke-width': 2 });
      c.style.cursor = 'pointer';
      c.addEventListener('mousemove', e => tip.show(e, '第 ' + p.t + ' 分钟 · 参与度 ' + p.v + '%'));
      c.addEventListener('mouseleave', () => tip.hide());
      svg.appendChild(c);
      if (i % 3 === 0) svg.appendChild(sv('text', { x: X(i) - 6, y: h - 5, 'font-size': 9, fill: 'var(--text-3)' }, [p.t + '′']));
    });
    box.appendChild(svg); return box;
  }

  /* ---------------- 面板渲染 ---------------- */
  function head(kind, extra) {
    return el('div', { class: 'tool-head' }, [
      el('div', { class: 'tool-title' }, [icon((ICON[kind] || 'grid') + '-20'), LABEL[kind] || kind]),
      extra || null,
    ]);
  }
  function startBtn(kind) {
    return el('button', {
      class: 'btn primary', disabled: !mayWrite() || !!T.active,
      onclick: () => start(kind),
    }, [icon('play'), '发起' + LABEL[kind]]);
  }
  function endBtn() {
    return el('button', { class: 'btn danger', disabled: !mayWrite(), onclick: () => end() }, [icon('stop'), '结束' + LABEL[T.active.kind]]);
  }
  function activeBar(kind) {
    if (!T.active || T.active.kind !== kind) return null;
    return el('div', { class: 'row', style: { marginBottom: '10px' } }, [
      el('span', { class: 'chip mg' }, '进行中 · objectId ' + T.active.objectId),
      T.active.timedOut ? el('span', { class: 'chip am' }, '等待超时，请结束') : el('span', { class: 'chip cy' }, '已等待 ' + Math.floor((Date.now() - T.active.startedAt) / 1000) + 's'),
      endBtn(),
    ]);
  }

  function panelRoll() {
    const box = el('div');
    box.appendChild(head('roll', startBtn('roll')));
    const ab = activeBar('roll'); if (ab) box.appendChild(ab);
    if (T.active && T.active.kind === 'roll') {
      box.appendChild(el('div', { class: 'rollstage' }, [
        el('div', { class: 'rollname ' + (T.roll.spinning ? 'spinning' : 'picked'), text: T.roll.name || '准备中' }),
        el('div', { class: 'col', style: { gap: '6px' } }, [
          el('span', { class: 'muted', text: T.roll.spinning ? '正在随机抽取在线学生…' : '请判定该生到场情况' }),
          T.roll.picked ? el('div', { class: 'row' }, ['已到', '未到', '请假'].map(st =>
            el('button', { class: 'btn ' + (st === '已到' ? 'good' : ''), onclick: () => markRoll(st) }, st))) : null,
        ]),
      ]));
    } else if (T.results && T.results.kind === 'roll') {
      box.appendChild(el('div', { class: 'note good' }, [icon('check'), el('span', { text: '点名结果：' + T.results.picked.name + ' → ' + (T.results.state || '已完成') })]));
    } else box.appendChild(el('p', { class: 'empty', text: '发起点名后，系统会从在线学生中随机抽取一名。' }));
    return box;
  }

  function panelRace() {
    const box = el('div');
    box.appendChild(head('race', startBtn('race')));
    const ab = activeBar('race'); if (ab) box.appendChild(ab);
    const entries = T.race.entries;
    if (!entries.length) box.appendChild(el('p', { class: 'empty', text: '发起抢答后，学生端会出现抢答按钮，这里按抢到顺序实时排列。' }));
    else {
      box.appendChild(el('div', { class: 'racelist' }, entries.map((e, i) =>
        el('div', { class: 'racerow' + (i === 0 ? ' win' : '') }, [
          el('span', { class: 'rk', text: String(i + 1) }),
          el('b', { text: e.name }),
          el('span', { class: 't', text: (e.ms / 1000).toFixed(2) + 's' }),
          i === 0 ? el('span', { style: { marginLeft: 'auto' }, class: 'row' }, [
            el('button', { class: 'btn mini good', onclick: () => award([e.id], 2, '抢答正确') }, '+2'),
            el('button', { class: 'btn mini', onclick: () => award([e.id], 1, '抢答参与') }, '+1'),
            el('button', { class: 'btn mini danger', onclick: () => award([e.id], -1, '抢答违纪') }, '−1'),
          ]) : null,
        ]))));
    }
    return box;
  }

  function panelQuick() {
    const box = el('div');
    const sel = el('select', {
      onchange: e => { T.quick.q = DATA.quickQuestions.find(q => q.id === e.target.value); T.quick.answers = []; emit('tool'); },
      disabled: !!T.active,
    }, DATA.quickQuestions.map(q => el('option', { value: q.id, selected: q.id === T.quick.q.id }, q.text.slice(0, 22) + '…')));
    box.appendChild(head('quick', el('div', { class: 'row' }, [el('label', { class: 'field', style: { minWidth: '210px' } }, [el('span', { text: '题目' }), sel]), startBtn('quick')])));
    const ab = activeBar('quick'); if (ab) box.appendChild(ab);
    box.appendChild(el('div', { class: 'note info', style: { marginBottom: '10px' } }, [icon('clipboard-task'), el('span', { text: T.quick.q.text })]));
    const st = quickStats();
    box.appendChild(el('div', { class: 'optbars' }, T.quick.q.options.map((o, i) => {
      const c = st.counts[i], pct = st.done ? Math.round(c / st.done * 100) : 0;
      const right = i === T.quick.q.answer;
      const bg = right ? 'var(--success-soft)' : 'var(--chart-' + ((i + 2) % 6 + 1) + ')';
      const ink = right ? 'var(--success)' : 'var(--on-accent-soft)';
      const fill = right ? 'var(--success)' : bg;
      return el('div', { class: 'optbar' }, [
        el('span', { class: 'lab', style: { background: bg, color: ink }, text: String.fromCharCode(65 + i) }),
        el('div', { class: 'track' }, el('i', { class: 'fill', style: { width: pct + '%', background: fill } })),
        el('span', { class: 'val', text: c + ' 人 · ' + pct + '%' }),
      ]);
    })));
    box.appendChild(el('div', { class: 'row', style: { margin: '10px 0' } }, [
      el('span', { class: 'chip cy' }, '已作答 ' + st.done + '/' + st.total),
      el('span', { class: 'chip li' }, '正确率 ' + st.rate + '%'),
      el('span', { class: 'chip am' }, '正确答案 ' + String.fromCharCode(65 + T.quick.q.answer)),
      el('span', { class: 'chip' }, '知识点：' + T.quick.q.knowledge),
    ]));
    box.appendChild(el('h4', { style: { fontSize: '11px', letterSpacing: '.12em', color: 'var(--accent-ink)', margin: '8px 0 6px' }, text: '学生明细（可直接加分）' }));
    const rows = students().filter(s => s.online).map(s => {
      const a = T.quick.answers.find(x => x.id === s.id);
      return el('tr', null, [
        el('td', { text: s.name }),
        el('td', { class: a ? (a.correct ? 'ok' : 'no') : 'wait', text: a ? String.fromCharCode(65 + a.opt) : '未作答' }),
        el('td', { class: 'num', text: a ? (a.ms / 1000).toFixed(1) + 's' : '—' }),
        el('td', { class: a ? (a.correct ? 'ok' : 'no') : 'wait', text: a ? (a.correct ? '正确' : '错误') : '—' }),
        el('td', null, el('div', { class: 'row', style: { gap: '4px' } }, [
          el('button', { class: 'btn mini', disabled: !mayWrite(), onclick: () => award([s.id], 1, '快速作答') }, '+1'),
          el('button', { class: 'btn mini', disabled: !mayWrite(), onclick: () => award([s.id], 2, '快速作答正确') }, '+2'),
        ])),
      ]);
    });
    box.appendChild(el('div', { style: { maxHeight: '210px', overflow: 'auto', border: '1px solid var(--line)', borderRadius: '10px' } },
      el('table', { class: 'detail-table' }, [
        el('thead', null, el('tr', null, ['学生', '选项', '用时', '判定', '加分'].map(h => el('th', { text: h })))),
        el('tbody', null, rows),
      ])));
    return box;
  }

  function panelPhoto() {
    const box = el('div');
    box.appendChild(head('photo', el('div', { class: 'row' }, [
      startBtn('photo'),
      T.active && T.active.kind === 'photo' ? el('button', { class: 'btn', onclick: toggleCorrecting }, [icon('pen'), T.photo.correcting ? '结束批改' : '开始批改']) : null,
    ])));
    const ab = activeBar('photo'); if (ab) box.appendChild(ab);
    if (!T.photo.subs.length) box.appendChild(el('p', { class: 'empty', text: '发起拍照作答后，学生在平板上拍照提交；这里按提交顺序显示，可逐份批改。' }));
    else {
      const grid = el('div', { class: 'photo-grid' });
      T.photo.subs.forEach(sub => {
        const cv = el('canvas');
        const g = T.photo.grades[sub.id];
        const card = el('div', { class: 'photo' + (g ? ' done' : '') }, [
          cv,
          el('div', { class: 'pm' }, [el('b', { text: sub.name }), g ? el('span', { class: 'chip ' + (g === 'ok' ? 'li' : g === 'half' ? 'am' : 'rd'), text: g === 'ok' ? '正确' : g === 'half' ? '半对' : '错误' }) : el('span', { class: 'chip', text: '待批改' })]),
          el('div', { class: 'grade-btns' }, [
            el('button', { class: 'g-ok' + (g === 'ok' ? ' on' : ''), onclick: () => grade(sub, 'ok') }, '✓ 正确'),
            el('button', { class: 'g-half' + (g === 'half' ? ' on' : ''), onclick: () => grade(sub, 'half') }, '◐ 半对'),
            el('button', { class: 'g-no' + (g === 'no' ? ' on' : ''), onclick: () => grade(sub, 'no') }, '✕ 错误'),
          ]),
        ]);
        grid.appendChild(card);
        requestAnimationFrame(() => SLIDES.photo(cv, sub, sub.seed, 300));
      });
      box.appendChild(grid);
      box.appendChild(el('p', { class: 'muted', style: { marginTop: '8px' }, text: '已提交 ' + T.photo.subs.length + ' 份 · 已批改 ' + Object.keys(T.photo.grades).length + ' 份 · 批改写入使用 correction/submit 语义' }));
    }
    return box;
  }

  function panelScore() {
    const box = el('div');
    box.appendChild(head('score', el('div', { class: 'row' }, [
      el('label', { class: 'field', style: { width: '96px' } }, [el('span', { text: '分值' }),
      el('input', { type: 'number', min: -999, max: 999, value: T.score.points, oninput: e => { T.score.points = Number(e.target.value) || 0; } })]),
      el('button', { class: 'btn primary', disabled: !mayWrite() || !T.score.selected.size, onclick: () => award([...T.score.selected], T.score.points, '课中评分') }, [icon('star'), '提交评分（' + T.score.selected.size + '）']),
    ])));
    box.appendChild(el('div', { class: 'row', style: { marginBottom: '9px' } }, [
      el('button', { class: 'btn mini', onclick: () => { online().forEach(s => T.score.selected.add(s.id)); emit('tool'); } }, '全选在线'),
      el('button', { class: 'btn mini', onclick: () => { T.score.selected.clear(); emit('tool'); } }, '清空'),
      ...[1, 2, 5, -1].map(n => el('button', { class: 'btn mini', onclick: () => { T.score.points = n; emit('tool'); } }, (n > 0 ? '+' : '') + n)),
      el('span', { class: 'muted', text: '失败时保留已选学生，避免重复提交' }),
    ]));
    box.appendChild(el('div', { class: 'roster' }, students().map(s =>
      el('button', {
        class: 'stu' + (T.score.selected.has(s.id) ? ' sel' : '') + (s.online ? '' : ' off'),
        onclick: () => { T.score.selected.has(s.id) ? T.score.selected.delete(s.id) : T.score.selected.add(s.id); emit('tool'); },
      }, [
        el('span', { class: 'av', style: { background: avatarColor(s.name) }, text: s.name.slice(-2) }),
        el('span', { class: 'nm', text: s.name }),
        el('span', { class: 'pt', text: String(s.points) }),
        el('span', { class: 'on-dot' }),
      ]))));
    return box;
  }

  function panelMore() {
    const box = el('div');
    const items = [
      ['roster', '在线名册', 'users', true],
      ['rank', '课堂排名', 'trophy', true],
      ['tools', '教学工具', 'grid', perm(10)],
      ['ai', '吉仔助手', 'spark', perm(11)],
      ['analysis', '课堂分析', 'chart', true],
      ['end', '下课', 'power', true],
    ];
    box.appendChild(el('div', { class: 'row', style: { marginBottom: '10px' } },
      items.filter(i => i[3]).map(([k, label, ic]) =>
        el('button', { class: 'btn' + (T.more === k ? ' primary' : '') + (k === 'end' ? ' danger' : ''), onclick: () => moreAction(k) }, [icon(ic), label]))));
    if (!perm(10)) box.appendChild(el('p', { class: 'muted', text: '教学工具未授权（权限 id=10 未开启），入口已隐藏。' }));
    if (!perm(11)) box.appendChild(el('p', { class: 'muted', text: '吉仔助手未授权（权限 id=11 未开启），入口已隐藏。' }));

    if (T.more === 'roster') {
      const on = online();
      box.appendChild(el('div', { class: 'row', style: { marginBottom: '8px' } }, [
        el('span', { class: 'chip li' }, '在线 ' + on.length), el('span', { class: 'chip' }, '离线 ' + (students().length - on.length)),
        el('span', { class: 'muted', text: '名册每 10 秒轮询一次（抓包实测中位数 10.08s）' }),
      ]));
      box.appendChild(el('div', { class: 'roster' }, students().map(s =>
        el('div', { class: 'stu' + (s.online ? '' : ' off') }, [
          el('span', { class: 'av', style: { background: avatarColor(s.name) }, text: s.name.slice(-2) }),
          el('span', { class: 'nm', text: s.name }), el('span', { class: 'on-dot' }),
        ]))));
    }
    if (T.more === 'rank') {
      const list = students().slice().sort((a, b) => (b.points - a.points) * (T.rankAsc ? -1 : 1) || a.name.localeCompare(b.name, 'zh-CN'));
      const max = Math.max(1, ...list.map(s => Math.abs(s.points)));
      box.appendChild(el('div', { class: 'row', style: { marginBottom: '8px' } }, [
        el('button', { class: 'btn mini', onclick: () => { T.rankAsc = !T.rankAsc; emit('tool'); } }, T.rankAsc ? '分数升序' : '分数降序'),
        el('span', { class: 'muted', text: '服务端原始响应不变，仅本地排序；并列按姓名排序' }),
      ]));
      box.appendChild(el('div', { class: 'ranklist' }, list.slice(0, 14).map((s, i) =>
        el('div', { class: 'rankrow top' + (i + 1) }, [
          el('span', { class: 'no', text: String(i + 1) }),
          el('span', { text: s.name }),
          el('div', { class: 'track' }, el('i', { class: 'fill', style: { width: Math.abs(s.points) / max * 100 + '%', background: 'var(--accent)' } })),
          el('span', { class: 'sc', text: s.points + ' 分' }),
        ]))));
      if (!list.length) box.appendChild(el('p', { class: 'empty', text: '暂无排名' }));
    }
    if (T.more === 'tools') {
      box.appendChild(el('div', { class: 'row', style: { marginBottom: '8px' } }, [
        el('span', { class: 'chip cy' }, '权限 id=10 已授权'),
        el('span', { class: 'muted', text: 'H5 教具只提供真实链接；计时器/分组/骰子为本地可用工具' }),
      ]));
      box.appendChild(el('div', { class: 'col' }, DATA.tools.map(t =>
        el('div', { class: 'mat' }, [
          el('span', { class: 'ext ppt', text: 'H5' }),
          el('div', { class: 'mi' }, [el('b', { text: t.name }), el('small', { text: t.url })]),
          el('div', { class: 'row' }, [
            t.local ? el('button', { class: 'btn mini primary', onclick: () => { T.more = 'local-' + t.local; emit('tool'); } }, '本地打开') : null,
            el('a', { class: 'btn mini', href: t.url, target: '_blank', rel: 'noopener noreferrer' }, '新窗口'),
          ]),
        ]))));
    }
    if (T.more === 'local-timer') {
      box.appendChild(el('div', { class: 'col', style: { alignItems: 'center' } }, [
        el('div', { class: 'timerface' + (T.timer.left <= 10 ? (T.timer.left ? ' warn' : ' done') : ''), text: mmss(T.timer.left) }),
        el('div', { class: 'row' }, [30, 60, 120, 180].map(s => el('button', { class: 'btn mini', onclick: () => startTimer(s) }, s + ' 秒'))),
        el('div', { class: 'row' }, [
          el('button', { class: 'btn', onclick: () => { T.timer.running ? stopTimer() : startTimer(T.timer.left || T.timer.total); emit('tool'); } }, T.timer.running ? '暂停' : '继续'),
          el('button', { class: 'btn ghost', onclick: () => { stopTimer(); T.timer.left = T.timer.total; emit('tool'); } }, '重置'),
          el('button', { class: 'btn ghost', onclick: () => { T.more = 'tools'; emit('tool'); } }, '返回教具'),
        ]),
      ]));
    }
    if (T.more === 'local-group') {
      box.appendChild(el('div', { class: 'row', style: { marginBottom: '8px' } }, [
        ...[4, 6, 7, 8].map(n => el('button', { class: 'btn mini', onclick: () => makeGroups(n) }, n + ' 组')),
        el('button', { class: 'btn ghost mini', onclick: () => { T.more = 'tools'; emit('tool'); } }, '返回教具'),
      ]));
      if (!T.groups.length) box.appendChild(el('p', { class: 'empty', text: '选择组数后，系统会把在线学生随机均分。' }));
      else box.appendChild(el('div', { class: 'groups' }, T.groups.map((g, i) =>
        el('div', { class: 'groupcard' }, [
          el('h4', null, [el('i', { style: { width: '9px', height: '9px', borderRadius: '3px', background: 'var(--chart-' + (i % 6 + 1) + ')', display: 'inline-block' } }), '第 ' + (i + 1) + ' 组（' + g.length + '）']),
          el('ul', null, g.map(s => el('li', { text: s.name }))),
        ]))));
    }
    if (T.more === 'local-dice') {
      box.appendChild(el('div', { class: 'col', style: { alignItems: 'center', gap: '12px' } }, [
        el('div', { class: 'timerface', text: T.dice ? String(T.dice) : '—' }),
        el('div', { class: 'row' }, [
          el('button', { class: 'btn hot', onclick: () => { T.dice = 1 + Math.floor(Math.random() * 6); audio.play('buzz'); emit('tool'); } }, [icon('board-games'), '掷骰子']),
          el('button', { class: 'btn', onclick: () => { const p = online(); const s = FG.pick(p.length ? p : students()); T.roll.picked = s; toast('抽中：' + s.name, 'ok'); emit('tool'); } }, '抽一名学生'),
          el('button', { class: 'btn ghost', onclick: () => { T.more = 'tools'; emit('tool'); } }, '返回教具'),
        ]),
        T.roll.picked ? el('div', { class: 'note good' }, [icon('check'), el('span', { text: '当前抽中：' + T.roll.picked.name })]) : null,
      ]));
    }
    if (T.more === 'ai') {
      box.appendChild(el('div', { class: 'row', style: { marginBottom: '8px' } }, [
        el('span', { class: 'chip ' + (S.lesson.assistant ? 'li' : '') }, S.lesson.assistant ? '助手已开启' : '助手未开启'),
        el('button', { class: 'btn ' + (S.lesson.assistant ? 'danger' : 'primary'), disabled: !mayWrite(), onclick: toggleAssistant }, S.lesson.assistant ? '关闭吉仔助手' : '开启吉仔助手'),
        el('button', { class: 'btn', disabled: !S.lesson.assistant || T.ai.streaming, onclick: () => askAI('围绕本节课生成收口建议与分层作业') }, [icon('spark'), '生成教学建议']),
      ]));
      box.appendChild(el('p', { class: 'muted', style: { marginBottom: '6px' }, text: '附件 / 教材上下文 / 教案模板 / 报告导出属于 P1 待实现项；此处只演示已确认的 assistant_info、ai_begin、ai_end 与流式渲染。' }));
      box.appendChild(el('div', { class: 'ai-stream' }, [T.ai.text || '（等待生成）', T.ai.streaming ? el('span', { class: 'cursor' }) : null]));
    }
    if (T.more === 'analysis') {
      if (!T.analysis) {
        box.appendChild(el('div', { class: 'row' }, [
          el('button', { class: 'btn primary', disabled: !mayWrite(), onclick: makeAnalysis }, [icon('chart'), '生成课堂分析']),
          el('span', { class: 'muted', text: '生成属写入操作，需确认并回读' }),
        ]));
      } else {
        const a = T.analysis;
        box.appendChild(el('div', { class: 'stat-tiles', style: { marginBottom: '12px' } }, [
          el('div', { class: 'stat cy' }, [el('div', { class: 'k', text: '在线学生' }), el('div', { class: 'v', text: a.online + '/' + a.total })]),
          el('div', { class: 'stat li' }, [el('div', { class: 'k', text: '课堂参与度' }), el('div', { class: 'v', text: a.participation + '%' })]),
          el('div', { class: 'stat am' }, [el('div', { class: 'k', text: '作答提交' }), el('div', { class: 'v', text: String(a.answers) })]),
        ]));
        box.appendChild(el('h4', { style: { fontSize: '11px', letterSpacing: '.12em', color: 'var(--accent-ink)', margin: '10px 0 4px' }, text: '参与度时间线' }));
        box.appendChild(area(a.timeline));
        box.appendChild(el('div', { class: 'grid2', style: { marginTop: '10px' } }, [
          el('div', null, [el('h4', { style: { fontSize: '11px', letterSpacing: '.12em', color: 'var(--accent-ink)', margin: '0 0 4px' }, text: '知识点掌握率' }), hbars(a.knowledge, '%')]),
          el('div', null, [el('h4', { style: { fontSize: '11px', letterSpacing: '.12em', color: 'var(--accent-ink)', margin: '0 0 4px' }, text: '互动构成' }), donut(a.tools)]),
        ]));
        box.appendChild(el('h4', { style: { fontSize: '11px', letterSpacing: '.12em', color: 'var(--accent-ink)', margin: '10px 0 4px' }, text: '小组积分' }));
        box.appendChild(hbars(a.groups, ' 分'));
        box.appendChild(el('p', { class: 'muted', style: { marginTop: '8px' }, text: '未配备平板的学校不统计课堂学生数量与讲义答题次数（原系统课堂分析文案）。' }));
      }
    }
    return box;
  }

  function moreAction(k) {
    if (k === 'end') { ENGINE.endLesson(); return; }
    T.more = T.more === k ? null : k;
    audio.play('tap'); emit('tool');
  }

  const builders = { roll: panelRoll, race: panelRace, quick: panelQuick, photo: panelPhoto, score: panelScore, more: panelMore };
  function render(kind) { return (builders[kind] || panelMore)(); }

  function summaryText() {
    if (!T.active) return '无进行中互动';
    const k = T.active.kind;
    if (k === 'quick') { const s = quickStats(); return '快速作答 ' + s.done + '/' + s.total + ' · 正确率 ' + s.rate + '%'; }
    if (k === 'race') return '抢答 ' + T.race.entries.length + ' 人' + (T.active.studentName ? ' · 第一 ' + T.active.studentName : '');
    if (k === 'photo') return '拍照 ' + T.photo.subs.length + ' 份 · 已批 ' + Object.keys(T.photo.grades).length;
    if (k === 'roll') return '点名 ' + (T.roll.name || '抽取中');
    return LABEL[k];
  }

  return { T, LABEL, ICON, render, start, end, award, reset, summaryText, quickStats, mayWrite, perm, students, online, moreAction, hbars, donut, area };
})();