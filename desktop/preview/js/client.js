/* 客户端界面：登录 / 开课 / 课堂 / Office 窗口 / 应用内放映 / 演讲者视图 / 课堂浮条
   SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
window.CLIENT = (function () {
  const { el, icon, esc, audio, toast, modal, log, emit, store, mb, mmss, hhmmss, avatarColor, clamp } = FG;
  const S = ENGINE.S, T = TOOLS.T;

  /* ===================== 扫码状态 ===================== */
  const L = { mode: 'scan', scan: null, tick: null, poll: null, busy: false, msg: '', logging: false };

  function newScan() {
    cancelScan(true);
    const code = Math.random().toString(36).slice(2, 10).toUpperCase();
    L.scan = { code, expires: Date.now() + 90000, state: 'pending' };
    log('write', '生成扫码授权码', 'auth/scan · code ' + code + ' · 90 秒有效');
    audio.play('qr');
    L.tick = setInterval(() => {
      if (!L.scan) return;
      if (Date.now() >= L.scan.expires && L.scan.state === 'pending') {
        L.scan.state = 'expired'; clearInterval(L.poll); L.poll = null;
        log('info', '二维码已过期', '需刷新后重新扫码');
      }
      paintLogin();
    }, 1000);
    L.poll = setInterval(() => {
      if (!L.scan || L.scan.state !== 'pending') return;
      log('info', '扫码轮询', 'auth/scan-poll · pending');
    }, 12000);
    paintLogin();
  }
  function cancelScan(silent) {
    if (L.tick) clearInterval(L.tick);
    if (L.poll) clearInterval(L.poll);
    L.tick = L.poll = null;
    if (L.scan && !silent) log('info', '取消扫码授权', 'auth/scan-cancel · code ' + L.scan.code);
    L.scan = null;
  }
  function scanSuccess() {
    if (!L.scan || L.scan.state !== 'pending') { toast('二维码已过期，请先刷新', 'warn'); return; }
    if (L.logging) { log('deny', '扫码回调被丢弃', '已有登录流程在进行中（竞态保护）'); return; }
    L.logging = true;
    L.scan.state = 'scanned';
    cancelScan(true);
    const r = ENGINE.login('a-wangmin', '教师 APP 扫码');
    L.logging = false;
    if (!r.ok) { toast(r.reason, 'warn'); paintLogin(); }
  }
  function useSaved(key) {
    if (L.logging) { log('deny', '选账号被丢弃', '扫码登录已完成，忽略重复登录（竞态保护）'); return; }
    L.logging = true;
    if (L.scan) { log('info', '选账号优先，取消进行中的扫码', '避免扫码与选账号同时产生两个会话'); cancelScan(false); }
    const r = ENGINE.login(key, '本机保存账号');
    L.logging = false;
    if (!r.ok) { L.msg = r.reason; toast(r.reason, 'warn', 3600); paintLogin(); }
  }

  /* ===================== 登录页 ===================== */
  function loginView() {
    const root = el('div', { class: 'login' });
    const left = el('div', { class: 'login-left' });
    left.appendChild(el('div', { class: 'brandline' }, [el('span', { class: 'logo', text: '5G' }), el('div', null, [el('div', { class: 'eyebrow', text: 'TEACHER DESKTOP' }), el('div', { class: 'muted', text: '教室大屏客户端 v0.9.0-dev' })])]));
    left.appendChild(el('h1', { html: '高效课堂<em>·</em>大屏' }));
    left.appendChild(el('p', { class: 'login-tag', text: '面向教室一体机的教师工作台：登录即开课，讲义一键下载放映，课堂互动浮条跟随实际放映屏幕。' }));
    const saved = el('div', { class: 'saved' }, [el('h2', { text: '本机已保存账号' })]);
    if (!S.vault.length) saved.appendChild(el('p', { class: 'empty', text: '还没有保存的账号。完成登录后，账号会出现在这里。' }));
    S.vault.forEach(k => {
      const a = DATA.accounts.find(x => x.key === k); if (!a) return;
      saved.appendChild(el('div', { class: 'acct' + (a.expired ? ' expired' : '') }, [
        el('span', { class: 'av', style: { background: avatarColor(a.name) }, text: a.name.slice(-2) }),
        el('button', { class: 'who', onclick: () => useSaved(k), title: '使用保存的会话登录' }, [
          el('b', { text: a.name + (a.expired ? '（已失效）' : '') }),
          el('small', { text: a.school + ' · ' + a.subject + ' · uid ' + a.uid }),
        ]),
        a.authorized ? el('span', { class: 'chip li', text: '测试授权' }) : null,
        el('button', { class: 'go', onclick: () => useSaved(k) }, '进入'),
        el('button', {
          class: 'rm', title: '从这台电脑移除', onclick: async () => {
            const ok = await modal({ title: '移除账号', body: '从这台电脑移除「' + a.name + '」？保险库中的加密条目会被删除，不影响服务端会话。', actions: [{ label: '取消', value: false }, { label: '移除', value: true, kind: 'danger' }] });
            if (ok) { ENGINE.forget(k); paintLogin(); }
          },
        }, '移除'),
      ]));
    });
    left.appendChild(saved);
    left.appendChild(el('div', { class: 'vault' }, [icon('lock'), el('span', { html: '凭据经 <b>Windows DPAPI</b>（safeStorage）加密后写入 teacher-vault.bin，权限 0600。<b>不保存密码</b>；保险库损坏时可扫码恢复。' })]));

    const right = el('div', { class: 'login-right' });
    right.appendChild(el('h2', { style: { fontSize: '18px' }, text: '登录教师账号' }));
    const modes = [['scan', 'APP 扫码'], ['password', '密码'], ['link', '入口链接'], ['session', '业务会话']];
    right.appendChild(el('div', { class: 'tabs' }, modes.map(([k, label]) =>
      el('button', {
        class: k === L.mode ? 'on' : '', onclick: () => {
          if (L.mode === k) return;
          if (L.scan) cancelScan(false);
          L.mode = k; L.msg = ''; audio.play('tap'); paintLogin();
          if (k === 'scan') newScan();
        },
      }, label))));

    if (L.mode === 'scan') {
      const remain = L.scan ? Math.max(0, Math.ceil((L.scan.expires - Date.now()) / 1000)) : 0;
      const dead = !L.scan || L.scan.state === 'expired';
      const qr = el('div', { class: 'qr' + (dead ? ' dead' : '') }, [el('canvas')]);
      if (dead) qr.appendChild(el('div', { class: 'over' }, [icon('refresh'), el('span', { text: L.scan ? '二维码已过期，请刷新' : '生成二维码后使用教师 APP 扫码' })]));
      const side = el('div', { class: 'scan-side' }, [
        el('div', { class: 'countdown' + (remain < 20 ? ' low' : ''), text: L.scan ? remain + ' 秒' : '— —' }),
        el('div', { class: 'scan-steps', html: '<b>1</b> 打开教师 APP → 扫一扫<br><b>2</b> 在手机上确认授权<br><b>3</b> 大屏自动进入开课区' }),
        el('div', { class: 'row' }, [
          el('button', { class: 'btn primary', onclick: newScan }, [icon('refresh'), L.scan ? '刷新二维码' : '生成二维码']),
          L.scan ? el('button', { class: 'btn', onclick: () => { cancelScan(false); paintLogin(); } }, [icon('close'), '取消']) : null,
        ]),
        el('button', { class: 'btn hot', onclick: scanSuccess, disabled: dead }, [icon('qr'), '模拟 APP 确认授权']),
        el('p', { class: 'race-hint', text: '扫码可能影响其他设备会话；扫码与左侧选账号同时发生时，只保留先完成的一个。' }),
      ]);
      right.appendChild(el('div', { class: 'scanbox' }, [qr, side]));
      requestAnimationFrame(() => drawQR(qr.querySelector('canvas'), L.scan ? L.scan.code : 'EMPTY'));
    } else {
      const form = el('div', { class: 'col', style: { maxWidth: '420px' } });
      const f = (label, name, type, ph, val) => el('label', { class: 'field' }, [el('span', { text: label }), el('input', { name, type: type || 'text', placeholder: ph || '', value: val || '', autocomplete: 'off' })]);
      if (L.mode === 'password') { form.append(f('手机号', 'username', 'tel', '11 位手机号', '13800000001'), f('密码', 'password', 'password', '登录密码')); form.appendChild(el('p', { class: 'muted', text: '演示环境：尾号 1 → 王敏（授权测试账号），2 → 陈宇，3 → 刘霞（会话已过期）。密码不会被保存。' })); }
      if (L.mode === 'link') { form.append(f('教师端入口链接', 'link', 'password', 'https://tea.5gzhike.com/?...')); form.appendChild(el('p', { class: 'muted', text: '演示：任意链接均登录为王敏；链接只在本机解析，不外发。' })); }
      if (L.mode === 'session') { form.append(f('教师 UID', 'uid', 'text', '20481', '20481'), f('业务会话 sessionid', 'sessionid', 'password', '会话令牌')); form.appendChild(el('p', { class: 'muted', text: '演示：20481 → 王敏，20492 → 陈宇，20503 → 刘霞。' })); }
      form.appendChild(el('button', {
        class: 'btn primary big', onclick: async () => {
          const get = n => (form.querySelector('[name=' + n + ']') || {}).value || '';
          let key = 'a-wangmin';
          if (L.mode === 'password') key = ({ '1': 'a-wangmin', '2': 'a-chenyu', '3': 'a-liuxia' })[get('username').trim().slice(-1)] || 'a-wangmin';
          if (L.mode === 'session') key = ({ '20481': 'a-wangmin', '20492': 'a-chenyu', '20503': 'a-liuxia' })[get('uid').trim()] || 'a-wangmin';
          if (L.mode === 'password' && (!get('username') || !get('password'))) { toast('请填写手机号与密码', 'warn'); return; }
          const ok = await modal({ title: '确认登录', icon: 'shield', body: '此操作可能影响同账号在其他设备上的会话，确认继续登录？', actions: [{ label: '取消', value: false }, { label: '确认登录', value: true, kind: 'primary' }] });
          if (!ok) return;
          const r = ENGINE.login(key, { password: '密码', link: '入口链接', session: '业务会话' }[L.mode]);
          if (!r.ok) { toast(r.reason, 'warn', 3600); paintLogin(); }
        },
      }, [icon('power'), '登录']));
      right.appendChild(form);
    }
    if (L.msg) right.appendChild(el('div', { class: 'note bad' }, [icon('alert'), el('span', { text: L.msg })]));
    right.appendChild(el('div', { class: 'note info', style: { marginTop: 'auto' } }, [icon('shield'), el('span', { text: '本地模拟环境：不会向学校真实服务发起登录，也不会发送短信。' })]));
    root.append(left, right);
    return root;
  }

  function drawQR(canvas, seed) {
    const n = 29, size = 348, dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size * dpr; canvas.height = size * dpr;
    const ctx = canvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    /* 二维码保持白底深码的高对比（可扫描性优先）；中心徽标用当前强调色 */
    const bg = '#fff', fg = FG.cssVar('--slide-ink', '#1a2530'), accent = FG.cssVar('--accent', '#3a6a7a');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, size, size);
    const cell = size / n;
    let h = 0; for (let i = 0; i < seed.length; i++) h = (h * 131 + seed.charCodeAt(i)) >>> 0;
    const r = FG.rng(h || 7);
    ctx.fillStyle = fg;
    const finder = (ox, oy) => {
      ctx.fillStyle = fg; ctx.fillRect(ox * cell, oy * cell, 7 * cell, 7 * cell);
      ctx.fillStyle = bg; ctx.fillRect((ox + 1) * cell, (oy + 1) * cell, 5 * cell, 5 * cell);
      ctx.fillStyle = fg; ctx.fillRect((ox + 2) * cell, (oy + 2) * cell, 3 * cell, 3 * cell);
    };
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const inF = (x < 8 && y < 8) || (x > n - 9 && y < 8) || (x < 8 && y > n - 9);
      if (inF) continue;
      ctx.fillStyle = fg;
      if (r() > 0.52) ctx.fillRect(x * cell, y * cell, cell, cell);
    }
    finder(0, 0); finder(n - 7, 0); finder(0, n - 7);
    ctx.fillStyle = accent; ctx.fillRect(12 * cell, 12 * cell, 5 * cell, 5 * cell);
    ctx.fillStyle = '#fff'; ctx.font = '800 ' + (cell * 2.4) + 'px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('5G', 14.5 * cell, 14.6 * cell);
  }

  /* ===================== 顶部栏 ===================== */
  function topbar(title, sub) {
    const a = S.account;
    return el('div', { class: 'cl-top' }, [
      el('span', { class: 'logo', text: '5G' }),
      el('div', null, [el('h1', { text: title }), el('div', { class: 'sub', text: sub })]),
      el('div', { class: 'spacer' }),
      el('span', { class: 'chip ' + (S.env.net ? 'li' : 'rd') }, S.env.net ? '在线' : '断网'),
      a ? el('button', { class: 'btn mini', onclick: settingsModal }, [icon('settings'), '大屏设置']) : null,
      a ? el('button', { class: 'btn mini', onclick: accountModal }, [icon('user'), a.name]) : null,
    ]);
  }

  async function accountModal() {
    const body = el('div', { class: 'col' }, [
      el('label', { class: 'field' }, [el('span', { text: '切换账号（旧课堂数据将被清除）' }),
      el('select', { id: 'accSel' }, S.sessionAccounts.concat(DATA.accounts.filter(a => !S.sessionAccounts.some(x => x.key === a.key))).map(a =>
        el('option', { value: a.key, selected: a.key === S.account.key, disabled: a.expired }, a.name + (a.expired ? '（已失效）' : '') + (a.authorized ? ' · 授权测试' : ''))))]),
      el('p', { class: 'muted', text: '切换账号会中止下载、清理其他账号课件与残留文件，并隐藏旧课堂工具条。' }),
    ]);
    const r = await modal({
      title: '账号与会话', icon: 'user', body,
      actions: [
        { label: '退出本工作台', value: 'leave' },
        { label: '注销服务端会话', value: 'remote', kind: 'danger' },
        { label: '切换账号', value: 'switch', kind: 'primary' },
      ],
    });
    if (r === 'switch') { const v = FG.$('#accSel').value; ENGINE.switchAccount(v); }
    if (r === 'leave') ENGINE.logout(false);
    if (r === 'remote') {
      const ok = await modal({ title: '注销服务端会话', icon: 'alert', body: '服务端注销可能影响同账号在其他设备（含教师 APP）上的会话，继续？', actions: [{ label: '取消', value: false }, { label: '继续注销', value: true, kind: 'danger' }] });
      if (ok) ENGINE.logout(true);
    }
  }

  async function settingsModal() {
    const key = S.account.key, p = ENGINE.prefsFor(key);
    const cls = DATA.classes;
    const subjFor = cid => (DATA.classSubjects[cid] || []).map(id => DATA.subjects.find(s => s.id === id));
    const body = el('div', { class: 'col' }, [
      el('div', { class: 'grid2' }, [
        el('label', { class: 'field' }, [el('span', { text: '默认班级（课堂专用接口）' }),
        el('select', { id: 'pCls' }, [el('option', { value: '0' }, '未设置')].concat(cls.map(c => el('option', { value: c.id, selected: c.id === p.classId }, c.name + (c.test ? ' · 测试班' : '')))))]),
        el('label', { class: 'field' }, [el('span', { text: '默认学科' }), el('select', { id: 'pSub' })]),
      ]),
      el('label', { class: 'chk' }, [el('input', { type: 'checkbox', id: 'pAuto', checked: p.autoStart }), el('i'), '登录后自动开课（有进行中的课则优先恢复）']),
      el('label', { class: 'field' }, [el('span', { text: '默认放映方式' }),
      el('select', { id: 'pOffice' }, [['system', '跟随 Windows 系统默认'], ['powerpoint', 'Microsoft PowerPoint'], ['wps', 'WPS 演示'], ['internal', '应用内放映']].map(([v, t]) => el('option', { value: v, selected: v === p.office }, t)))]),
      el('div', { class: 'note info' }, [icon('lock'), el('span', { text: '偏好按账号保存在本机保险库中，与 DPAPI 加密的凭据一同落盘。' })]),
    ]);
    const fillSub = () => {
      const cid = Number(FG.$('#pCls').value);
      const sel = FG.$('#pSub'); sel.innerHTML = '';
      sel.appendChild(el('option', { value: '0' }, '未设置'));
      subjFor(cid).forEach(s => sel.appendChild(el('option', { value: s.id, selected: s.id === p.subjectId }, s.name)));
    };
    const done = modal({
      title: '大屏与开课设置', icon: 'settings', body,
      actions: [{ label: '取消', value: false }, { label: '保存设置', value: true, kind: 'primary' }],
    });
    setTimeout(() => { fillSub(); FG.$('#pCls').addEventListener('change', fillSub); }, 40);
    if (await done) {
      const classId = Number(FG.$('#pCls').value), subjectId = Number(FG.$('#pSub').value);
      const autoStart = FG.$('#pAuto').checked;
      if (autoStart && (!classId || !subjectId)) { toast('自动开课需同时设置默认班级与学科', 'warn'); return; }
      ENGINE.setPrefs(key, { classId, subjectId, autoStart, office: FG.$('#pOffice').value });
      ENGINE.setEnv({ office: FG.$('#pOffice').value });
      log('read', '保存开课设置 · ' + S.account.name, 'classId=' + classId + ' subjectId=' + subjectId + ' autoStart=' + autoStart);
      toast('开课设置已保存到本机', 'ok');
    }
  }

  /* ===================== 开课区 ===================== */
  function startView() {
    const p = ENGINE.prefsFor(S.account.key);
    const root = el('div', { class: 'cl' });
    root.appendChild(topbar('开课区', S.account.school + ' · ' + S.account.name + ' · ' + ENGINE.today()));
    const body = el('div', { class: 'cl-body' });
    let classId = p.classId || DATA.classes[0].id;
    let subjectId = p.subjectId || (DATA.classSubjects[classId] || [])[0] || 0;

    const hero = el('div', { class: 'hero' });
    hero.appendChild(el('h2', { text: '开始一堂课' }));
    hero.appendChild(el('p', { text: '选择班级与学科后开课。班级与学科来自课堂专用接口，只列出与你有课务关系的选项；自动开课时会优先恢复进行中的课堂。' }));
    const selCls = el('select', null, DATA.classes.map(c => el('option', { value: c.id, selected: c.id === classId }, c.name + (c.test ? ' · 测试班' : ''))));
    const selSub = el('select');
    const fillSub = () => {
      selSub.innerHTML = '';
      (DATA.classSubjects[classId] || []).forEach(id => {
        const s = DATA.subjects.find(x => x.id === id);
        selSub.appendChild(el('option', { value: s.id, selected: s.id === subjectId }, s.name));
      });
      subjectId = Number(selSub.value) || 0;
    };
    selCls.addEventListener('change', () => { classId = Number(selCls.value); subjectId = 0; fillSub(); });
    selSub.addEventListener('change', () => { subjectId = Number(selSub.value); });
    fillSub();
    hero.appendChild(el('div', { class: 'selector' }, [
      el('label', { class: 'field' }, [el('span', { text: '班级' }), selCls]),
      el('label', { class: 'field' }, [el('span', { text: '学科' }), selSub]),
    ]));
    const auto = el('div', { class: 'switchbox' + (p.autoStart ? ' on' : ''), role: 'switch', tabindex: '0', 'aria-checked': String(p.autoStart) });
    const toggleAuto = () => {
      const next = !ENGINE.prefsFor(S.account.key).autoStart;
      if (next && (!classId || !subjectId)) { toast('请先选择班级与学科', 'warn'); return; }
      ENGINE.setPrefs(S.account.key, { autoStart: next, classId, subjectId });
      auto.classList.toggle('on', next); auto.setAttribute('aria-checked', String(next));
      toast(next ? '已开启自动开课' : '已关闭自动开课', 'ok');
    };
    auto.addEventListener('click', toggleAuto);
    auto.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleAuto(); } });
    hero.appendChild(el('div', { class: 'toggle-line' }, [auto, el('span', { text: '登录后自动开课（有进行中的课则恢复）' })]));
    hero.appendChild(el('div', { class: 'row', style: { marginTop: '16px' } }, [
      el('button', { class: 'btn primary big', onclick: () => ENGINE.startLesson(classId, subjectId) }, [icon('play'), '开始上课']),
      el('button', { class: 'btn big', onclick: settingsModal }, [icon('settings'), '默认班级与学科']),
    ]));

    const side = el('div', { class: 'col' });
    const gate = ENGINE.gateReason({ lesson: false });
    side.appendChild(el('div', { class: 'panel' }, [
      el('h2', null, [icon('shield-20'), '写入门禁']),
      el('div', { class: 'note ' + (gate ? 'warn' : 'good') }, [icon(gate ? 'alert' : 'check'), el('span', { text: gate || '当前账号与班级满足真实写入门禁（授权测试账号 + 测试班）。' })]),
      el('p', { class: 'muted', style: { marginTop: '8px' }, text: '门禁模式：' + (S.env.gate === 'strict' ? '严格' : '宽松（仅演示）') + '。所有写入仍为本地模拟。' }),
    ]));
    const rec = S.serverLessons[S.account.key];
    const recent = el('div', { class: 'col' });
    if (rec) {
      const rcls = DATA.classes.find(c => c.id === rec.classId);
      recent.appendChild(el('div', { class: 'lesson-card' }, [
        el('span', { class: 'chip ' + (rec.closed ? '' : 'cy'), text: rec.closed ? '已结束' : '进行中' }),
        el('div', null, [
          el('b', { text: (rcls ? rcls.name : '班级 ' + rec.classId) + ' · ' + ENGINE.subjectName(rec.subjectId) }),
          el('div', { class: 'when', text: 'lesson_id ' + rec.id + ' · ' + rec.date }),
        ]),
        rec.closed
          ? el('span', { class: 'chip', style: { marginLeft: 'auto' }, text: '回看（禁写）' })
          : el('button', { class: 'btn mini primary', style: { marginLeft: 'auto' }, onclick: () => ENGINE.restoreLesson(rec) }, [icon('play'), '恢复课堂']),
      ]));
    } else {
      recent.appendChild(el('p', { class: 'empty', text: '暂无课堂记录。开课后会出现在这里；重启或重新登录会优先恢复进行中的课堂，不重复创建。' }));
    }
    side.appendChild(el('div', { class: 'panel' }, [el('h2', null, [icon('clock'), '最近课堂']), recent]));
    const cache = S.cache.filter(c => c.account === S.account.key);
    side.appendChild(el('div', { class: 'panel' }, [
      el('h2', null, [icon('download'), '本机课件缓存']),
      cache.length ? el('div', { class: 'col' }, cache.map(c => el('div', { class: 'lesson-card' }, [
        el('span', { class: 'ext ' + c.ext.slice(1), style: { width: '34px', height: '34px', borderRadius: 'var(--radius-md)', display: 'grid', placeItems: 'center', fontSize: '10px', fontWeight: '700', color: 'var(--text-2)', background: 'var(--surface-3)', border: '1px solid var(--line)' }, text: c.ext.slice(1).toUpperCase() }),
        el('div', { style: { minWidth: '0' } }, [el('b', { text: c.name }), el('div', { class: 'when', text: mb(c.size) + ' · ' + hhmmss(c.at) })]),
        el('button', { class: 'btn mini', style: { marginLeft: 'auto' }, onclick: () => ENGINE.openAsset(c) }, '打开'),
        el('button', { class: 'btn mini ghost', onclick: () => ENGINE.clearCache(c) }, [icon('trash')]),
      ]))) : el('p', { class: 'empty', text: '暂无缓存。断网时只能放映已下载的课件。' }),
    ]));
    body.appendChild(el('div', { class: 'start-wrap' }, [hero, side]));
    root.appendChild(body);
    return root;
  }

  /* ===================== 课堂 ===================== */
  function classroomView() {
    const root = el('div', { class: 'cl' });
    const cls = DATA.classes.find(c => c.id === S.lesson.classId);
    root.appendChild(topbar('上课工作台', cls.name + ' · ' + ENGINE.subjectName(S.lesson.subjectId) + ' · lesson_id ' + S.lesson.id));
    const tabs = [['handouts', '讲义', 'book'], ['roster', '在线名册', 'users'], ['live', '课中互动', 'bolt'], ['analysis', '课堂分析', 'chart'], ['perm', '权限', 'shield']];
    root.appendChild(el('div', { class: 'cl-tabs' }, tabs.map(([k, label, ic]) =>
      el('button', { class: S.tab === k ? 'on' : '', onclick: () => { S.tab = k; audio.play('tap'); emit('change'); } },
        [icon(ic), label, k === 'live' && T.active ? el('span', { class: 'badge', text: '进行中' }) : null]))));
    root.appendChild(el('div', { class: 'lesson-strip' }, [
      el('span', { class: 'live' }, [el('span', { class: 'pulse' }), '课堂进行中']),
      el('span', { class: 'muted', text: '已上课 ' + mmss(Math.floor((Date.now() - S.startedAt) / 1000)) }),
      el('span', { class: 'chip ' + (cls.test ? 'li' : 'am'), text: cls.test ? '测试班（允许真实写入）' : '非测试班（严格门禁下禁写）' }),
      S.lesson.sentHandout ? el('span', { class: 'chip cy', text: '正在下发：' + (DATA.classroomHandouts.find(h => h.object_id === S.lesson.sentHandout) || {}).name }) : el('span', { class: 'chip', text: '未下发讲义' }),
      el('span', { style: { marginLeft: 'auto' } }),
      el('button', { class: 'btn mini', onclick: () => ENGINE.endLesson() }, [icon('power'), '下课']),
    ]));
    const body = el('div', { class: 'cl-body' });
    if (S.tab === 'handouts') body.appendChild(handoutsTab());
    if (S.tab === 'roster') body.appendChild(rosterTab());
    if (S.tab === 'live') body.appendChild(liveTab());
    if (S.tab === 'analysis') body.appendChild(analysisTab());
    if (S.tab === 'perm') body.appendChild(permTab());
    root.appendChild(body);
    return root;
  }

  function handoutsTab() {
    const rows = ENGINE.handoutRows();
    const wrap = el('div', { class: 'handout-grid' });
    const list = el('div', { class: 'panel' }, [
      el('h2', null, [icon('book-20'), '全部讲义']),
      el('p', { class: 'muted', style: { marginBottom: '9px' }, text: '按最近更新倒序；未知时间排末尾。缺时间的条目按稳定 object_id 从教学列表补齐。' }),
      el('div', { class: 'hlist' }, rows.map(h =>
        el('button', {
          class: 'hitem' + (S.handout && S.handout.id === h.id ? ' on' : ''),
          onclick: () => { S.handout = h; audio.play('tap'); emit('change'); },
        }, [
          el('b', { text: h.name }),
          el('small', null, [
            h.book, ' · ',
            h.updated ? el('span', { class: 'num', text: h.updated }) : el('span', { class: 'unk', text: '更新时间未知' }),
            h.source === 'teaching' ? el('span', { class: 'chip cy', text: '教学列表补齐' }) : null,
            S.lesson.sentHandout === h.id ? el('span', { class: 'chip mg', text: '下发中' }) : null,
          ]),
        ]))),
    ]);
    const detail = el('div', { class: 'panel accent' });
    if (!S.handout) {
      detail.appendChild(el('h2', null, [icon('doc-20'), '讲义详情']));
      detail.appendChild(el('p', { class: 'empty', text: '从左侧选择一份讲义，查看课件、原文件地址与题目。' }));
    } else {
      const h = S.handout;
      detail.appendChild(el('h2', null, [icon('doc-20'), h.name]));
      detail.appendChild(el('div', { class: 'row', style: { marginBottom: '10px' } }, [
        el('button', {
          class: 'btn primary', disabled: S.lesson.closed || S.lesson.sentHandout === h.id,
          onclick: () => ENGINE.write({
            action: 'send', label: '下发讲义', endpoint: '/tea/test/common/send/teaching/handouts/info/', method: 'POST',
            payload: { objectId: h.id }, confirmText: '确认把「' + h.name + '」下发到学生端？这与「下载并打开」是两个独立动作。',
            impact: '学生端切换到该讲义',
            apply: () => { S.lesson.sentHandout = h.id; return h.id; },
            readback: () => 'sentHandout=' + S.lesson.sentHandout,
          }),
        }, [icon('send'), '下发讲义']),
        el('button', {
          class: 'btn', disabled: S.lesson.closed || S.lesson.sentHandout !== h.id,
          onclick: () => ENGINE.write({
            action: 'send-end', label: '结束下发', endpoint: '/tea/test/common/send/teaching/handouts/end/', method: 'POST',
            payload: { objectId: h.id }, confirmText: '确认结束这份讲义的下发？',
            apply: () => { S.lesson.sentHandout = null; return true; }, readback: () => 'sentHandout=null',
          }),
        }, [icon('stop'), '结束下发']),
        el('span', { class: 'muted', text: '下发不会触发下载；下载也不会自动下发。' }),
      ]));
      detail.appendChild(el('h3', { style: { fontSize: '12px', letterSpacing: '.1em', color: 'var(--accent-ink)', margin: '6px 0 8px' }, text: '课件' }));
      ENGINE.materialsOf(h.id).forEach(m => detail.appendChild(materialRow(h, m)));
      if (S.lastDownloadError) detail.appendChild(el('div', { class: 'note bad', style: { marginTop: '8px' } }, [icon('alert'),
      el('span', { text: S.lastDownloadError.message }), el('button', { class: 'btn mini', style: { marginLeft: 'auto' }, onclick: () => ENGINE.retryDownload() }, [icon('refresh'), '手动重试'])]));
      if (S.converting) detail.appendChild(el('div', { class: 'note info', style: { marginTop: '8px' } }, [icon('refresh'), el('span', { text: '正在用 LibreOffice 转换「' + S.converting.name + '」为静态 PDF…' })]));
      detail.appendChild(el('h3', { style: { fontSize: '12px', letterSpacing: '.1em', color: 'var(--accent-ink)', margin: '14px 0 8px' }, text: '题目' }));
      ENGINE.questionsOf(h.id).forEach((q, i) => detail.appendChild(el('p', { style: { fontSize: '12.5px', marginBottom: '6px' }, text: (i + 1) + '. ' + q })));
    }
    wrap.append(list, detail);
    return wrap;
  }

  function materialRow(h, m) {
    const cached = ENGINE.cacheOf(h.id, m.key);
    const job = S.job && S.job.handoutId === h.id && S.job.key === m.key ? S.job : null;
    const box = el('div', { class: 'mat' }, [
      el('span', { class: 'ext ' + m.ext.slice(1), text: m.ext.slice(1).toUpperCase() }),
      el('div', { class: 'mi' }, [
        el('b', { text: m.name }),
        el('small', { text: (m.unknownSize ? '大小未知（无 content-length）' : mb(m.size)) + ' · materialId ' + m.id + ' · key ' + m.key }),
      ]),
      el('div', { class: 'row' }, [
        el('a', { class: 'btn mini', href: m.preview, target: '_blank', rel: 'noopener noreferrer' }, [icon('ext'), '在线预览']),
        cached ? el('span', { class: 'chip li', text: '已缓存' }) : null,
        el('button', {
          class: 'btn mini primary', disabled: !!S.job || m.oversize,
          onclick: () => ENGINE.download(h.id, m.key),
        }, [icon('download'), cached ? '打开课件' : '下载并打开']),
        cached ? el('button', { class: 'btn mini', onclick: () => ENGINE.openInternal(cached) }, [icon('play'), '应用内放映']) : null,
      ]),
    ]);
    const urls = el('div', { style: { flexBasis: '100%', marginTop: '8px' } }, [
      el('div', { class: 'urlbox', html: '<b>预览</b> ' + esc(m.preview) }),
      el('div', { class: 'urlbox', style: { marginTop: '4px' }, html: '<b>原文件（ow365 furl 解析）</b> ' + esc(m.original) }),
    ]);
    const outer = el('div', { style: { marginBottom: '10px' } }, [box, urls]);
    if (m.oversize) outer.appendChild(el('div', { class: 'note warn' }, [icon('alert'), el('span', { text: '该课件 400 MB，达到下载上限，请使用在线预览或静态 PDF 版本。' })]));
    if (job) {
      const pct = job.total ? Math.round(job.received / job.total * 100) : 0;
      outer.appendChild(el('div', { class: 'dl' }, [
        el('div', { class: 'bar' + (job.total ? '' : ' indet') }, el('i', { style: { width: (job.total ? pct : 34) + '%' } })),
        el('div', { class: 'dl-meta' }, [
          el('span', { text: job.stage === 'verifying' ? '正在校验文件签名…' : (job.total ? pct + '% · ' : '总大小未知 · ') + mb(job.received) }),
          el('span', { text: job.stage === 'verifying' ? '校验中' : (job.speed ? mb(job.speed) + '/s' : '准备中') }),
        ]),
        el('div', { class: 'row', style: { marginTop: '6px' } }, [
          el('button', { class: 'btn mini danger', onclick: () => ENGINE.cancelDownload() }, [icon('close'), '取消下载']),
          el('span', { class: 'muted', text: '取消会清理 download.part 临时目录；重复点击不会产生第二个任务。' }),
        ]),
      ]));
    }
    return outer;
  }

  function rosterTab() {
    const st = TOOLS.students(), on = TOOLS.online();
    return el('div', { class: 'panel' }, [
      el('h2', null, [icon('users'), '在线名册']),
      el('div', { class: 'row', style: { marginBottom: '10px' } }, [
        el('span', { class: 'chip li', text: '在线 ' + on.length }),
        el('span', { class: 'chip', text: '离线 ' + (st.length - on.length) }),
        el('span', { class: 'muted', text: '每 10 秒轮询一次；切账号后名册立即清空重建。' }),
      ]),
      el('div', { class: 'roster' }, st.map(s => el('div', { class: 'stu' + (s.online ? '' : ' off') }, [
        el('span', { class: 'av', style: { background: avatarColor(s.name) }, text: s.name.slice(-2) }),
        el('span', { class: 'nm', text: s.name }),
        el('span', { class: 'pt', text: String(s.points) }),
        el('span', { class: 'on-dot' }),
      ]))),
    ]);
  }

  function liveTab() {
    const kinds = ['roll', 'race', 'quick', 'photo', 'score', 'more'];
    const box = el('div', { class: 'col' });
    box.appendChild(el('div', { class: 'row' }, kinds.map(k =>
      el('button', {
        class: 'btn' + (S.toolPanel === k ? ' primary' : ''),
        onclick: () => { S.toolPanel = S.toolPanel === k ? null : k; audio.play('tap'); emit('change'); },
      }, [icon(TOOLS.ICON[k]), TOOLS.LABEL[k]]))));
    const host = el('div', { class: 'panel', id: 'clToolHost' });
    if (S.toolPanel) host.appendChild(TOOLS.render(S.toolPanel));
    else host.appendChild(el('p', { class: 'empty', text: '选择一种课堂互动。同一时刻只允许一个进行中的互动。' }));
    box.appendChild(host);
    return box;
  }

  function analysisTab() {
    S.toolPanel = 'more'; T.more = 'analysis';
    return el('div', { class: 'panel' }, [el('h2', null, [icon('chart-20'), '课堂分析']), TOOLS.render('more')]);
  }
  function permTab() {
    return el('div', { class: 'panel' }, [
      el('h2', null, [icon('shield-20'), '课堂权限']),
      el('div', { class: 'col' }, S.lesson.permissions.map(p => el('div', { class: 'lesson-card' }, [
        el('span', { class: 'chip ' + (p.status === 1 ? 'li' : ''), text: 'id=' + p.id }),
        el('b', { text: { 10: '教学工具（教具）', 11: '吉仔助手与学生对话', 12: 'AI 助学授权状态' }[p.id] || '权限' }),
        el('span', { class: 'chip ' + (p.status === 1 ? 'li' : 'rd'), style: { marginLeft: 'auto' }, text: p.status === 1 ? '已授权' : '未授权' }),
      ]))),
      el('p', { class: 'muted', style: { marginTop: '10px' }, text: 'id=12 仅展示授权状态，不凭权限 ID 推断业务接口；未授权入口在浮条与工作台中都会隐藏。' }),
    ]);
  }

  /* ===================== Office 窗口（编辑态，无浮条） ===================== */
  function officeView() {
    const o = S.office;
    const isPpt = o.app === 'PowerPoint';
    const root = el('div', { class: 'office' });
    root.appendChild(el('div', { class: 'of-title ' + (isPpt ? 'ppt' : 'wps') }, [
      icon('doc'), el('b', { text: o.name + ' - ' + o.app }),
      el('span', { style: { marginLeft: 'auto' }, class: 'row' }, [
        el('span', { text: S.env.watch ? 'PowerShell 已附着窗口' : '放映监测不可用' }),
      ]),
    ]));
    root.appendChild(el('div', { class: 'of-ribbon' }, ['文件', '开始', '插入', '设计', '切换', '动画', '幻灯片放映', '审阅', '视图'].map((t, i) =>
      el('span', { class: i === 6 ? 'on' : '', text: t }))));
    const thumbs = el('div', { class: 'of-thumbs' });
    const edit = el('div', { class: 'of-edit' }, el('canvas'));
    root.appendChild(el('div', { class: 'of-main' }, [thumbs, edit]));
    root.appendChild(el('div', { class: 'of-foot' }, [
      el('span', { text: '幻灯片 ' + o.slide + ' / ' + SLIDES.count(o.deckId) }),
      el('span', { text: '编辑模式 · 课堂浮条保持隐藏' }),
      el('span', { class: 'spacer' }),
      el('button', { class: 'btn mini primary', onclick: () => ENGINE.officeShow(true) }, [icon('play'), '从头开始放映 (F5)']),
      el('button', { class: 'btn mini', onclick: () => ENGINE.openInternal(o.entry) }, [icon('layers'), '改用应用内放映']),
      el('button', { class: 'btn mini ghost', onclick: () => { S.office = null; S.view = 'classroom'; log('info', '关闭 Office 窗口', o.name); emit('change'); } }, '关闭'),
    ]));
    requestAnimationFrame(() => {
      const n = SLIDES.count(o.deckId);
      for (let i = 1; i <= n; i++) {
        const cv = el('canvas', { class: i === o.slide ? 'on' : '', onclick: () => { o.slide = i; emit('change'); } });
        thumbs.appendChild(cv); SLIDES.thumb(cv, o.deckId, i, 60);
      }
      const box = edit.getBoundingClientRect();
      const zoom = currentZoom();
      SLIDES.paint(edit.querySelector('canvas'), o.deckId, o.slide, box.width / zoom - 24, box.height / zoom - 24, window.devicePixelRatio * zoom);
    });
    return root;
  }

  /* ===================== 放映（应用内 / Office） ===================== */
  function presentView() {
    const p = S.present;
    const root = el('div', { class: 'stage' });
    const total = SLIDES.count(p.deckId);
    root.appendChild(el('div', { class: 'stage-head' }, [
      icon(p.mode === 'internal' ? 'layers' : 'film'),
      el('b', { text: p.name }),
      el('span', { class: 'chip ' + (p.mode === 'internal' ? 'cy' : 'am'), text: p.mode === 'internal' ? (p.converted ? '应用内 · LibreOffice 静态转换' : '应用内 · PDF.js') : p.app + ' 放映' }),
      p.lostMedia ? el('span', { class: 'chip am', text: '动画与媒体已丢失' }) : null,
      el('span', { class: 'spacer' }),
      el('span', { class: 'pg', text: p.page + ' / ' + total }),
      el('button', { class: 'btn mini', onclick: () => page(-1), disabled: p.page <= 1 }, [icon('left')]),
      el('button', { class: 'btn mini', onclick: () => page(1), disabled: p.page >= total }, [icon('right')]),
      el('button', { class: 'btn mini', onclick: toggleFullscreen }, [icon('max-20'), '全屏']),
      el('button', { class: 'btn mini ghost', onclick: () => ENGINE.closePresent() }, [icon('close'), '退出放映']),
    ]));
    const canvasBox = el('div', { class: 'stage-canvas' }, [
      el('canvas', { 'aria-label': '第 ' + p.page + ' 页' }),
      el('button', { class: 'slide-nav prev', title: '上一页', onclick: () => page(-1) }, icon('left-32')),
      el('button', { class: 'slide-nav next', title: '下一页', onclick: () => page(1) }, icon('right-32')),
    ]);
    root.appendChild(canvasBox);
    if (!S.env.net) root.appendChild(el('div', { class: 'note warn', style: { position: 'absolute', top: '52px', left: '12px', zIndex: 6 } }, [icon('wifioff'), el('span', { text: '断网中：正在放映本机已下载课件' })]));
    root.appendChild(toolbar());
    requestAnimationFrame(() => {
      const box = canvasBox.getBoundingClientRect(), zoom = currentZoom();
      const barH = S.barCollapsed ? 0 : (S.barDetail && S.toolPanel ? (S.barExpanded ? 400 : S.env.barH) : 62);
      SLIDES.paint(canvasBox.querySelector('canvas'), p.deckId, p.page, box.width / zoom - 20, (box.height - barH) / zoom - 16, window.devicePixelRatio * zoom);
    });
    return root;
  }

  function page(d) {
    if (!S.present) return;
    const total = SLIDES.count(S.present.deckId);
    const next = clamp(S.present.page + d, 1, total);
    if (next === S.present.page) return;
    S.present.page = next;
    if (S.office) S.office.slide = next;
    audio.play('page');
    emit('change');
  }
  function gotoPage(n) { if (S.present) { S.present.page = clamp(n, 1, SLIDES.count(S.present.deckId)); if (S.office) S.office.slide = S.present.page; audio.play('page'); emit('change'); } }

  let fsOn = false;
  function toggleFullscreen() {
    fsOn = !fsOn;
    document.body.classList.toggle('fullscreen-stage', fsOn);
    const vp = FG.$('#viewport');
    vp.classList.toggle('fs', fsOn);
    FG.$('#dock').hidden = fsOn;
    FG.$('.titlebar').hidden = fsOn;
    FG.$('#statusbar').hidden = fsOn;
    toast(fsOn ? '已进入全屏放映（Esc 退出）' : '已退出全屏', 'info', 1800);
    emit('change');
  }

  /* ===================== 课堂浮条 ===================== */
  function toolbar() {
    const bar = el('div', { class: 'floatbar' + (S.barCollapsed ? ' collapsed' : '') });
    const acts = el('div', { class: 'fb-actions' });
    if (!S.barCollapsed) {
      ['roll', 'race', 'quick', 'photo', 'score'].forEach(k => {
        acts.appendChild(el('button', {
          class: 'fb-btn' + (S.toolPanel === k ? ' on' : '') + (k === 'race' ? ' hot' : ''),
          onclick: () => choosePanel(k),
        }, [icon(TOOLS.ICON[k] + '-20'), TOOLS.LABEL[k], T.active && T.active.kind === k ? el('span', { class: 'live-dot' }) : null]));
      });
      acts.appendChild(el('span', { class: 'fb-sep' }));
      acts.appendChild(el('button', { class: 'fb-btn' + (S.toolPanel === 'more' ? ' on' : ''), onclick: () => choosePanel('more') }, [icon('more-20'), '更多']));
    }
    const right = el('div', { class: 'fb-right' });
    if (!S.barCollapsed) {
      right.appendChild(el('span', { class: 'fb-status', text: TOOLS.summaryText() }));
      if (S.toolPanel) right.appendChild(el('button', { class: 'fb-mini', onclick: () => { S.barExpanded = !S.barExpanded; emit('change'); } }, [icon(S.barExpanded ? 'down' : 'up'), S.barExpanded ? '收起详情' : '展开详情']));
    }
    right.appendChild(el('button', { class: 'fb-mini', onclick: () => { S.barCollapsed = !S.barCollapsed; if (S.barCollapsed) S.barDetail = false; audio.play('tap'); emit('change'); } },
      [icon(S.barCollapsed ? 'up' : 'down'), S.barCollapsed ? '展开课堂工具' : '收起']));
    acts.appendChild(right);
    bar.appendChild(acts);
    if (!S.barCollapsed && S.toolPanel) {
      const summary = el('div', { class: 'fb-summary' }, [
        el('b', { text: TOOLS.LABEL[S.toolPanel] }),
        el('span', { text: TOOLS.summaryText() }),
        S.lesson && S.lesson.closed ? el('span', { class: 'chip rd', text: '课堂已结束，只读' }) : null,
      ]);
      bar.appendChild(summary);
      const detail = el('div', { class: 'fb-detail', id: 'fbDetail', style: { maxHeight: (S.barExpanded ? 380 : Math.max(64, S.env.barH - 62)) + 'px' } });
      detail.appendChild(TOOLS.render(S.toolPanel));
      bar.appendChild(detail);
    }
    return bar;
  }
  function choosePanel(k) {
    S.toolPanel = S.toolPanel === k ? null : k;
    S.barDetail = !!S.toolPanel;
    audio.play('tap'); emit('change');
  }

  /* ===================== 演讲者视图 ===================== */
  function presenterView() {
    const p = S.present;
    const total = SLIDES.count(p.deckId);
    const root = el('div', { class: 'presenter' });
    root.appendChild(el('div', { class: 'pr-head' }, [
      icon('monitors'), el('b', { text: '演讲者视图' }),
      el('span', { class: 'muted', text: p.name }),
      el('span', { style: { marginLeft: 'auto' } }),
      el('button', { class: 'btn mini ghost', onclick: () => ENGINE.closePresent() }, '结束放映'),
    ]));
    const nextCv = el('canvas');
    const timer = el('div', { class: 'pr-timer', text: mmss(Math.floor((Date.now() - S.startedAt) / 1000)) });
    const notesBox = el('div', { class: 'pr-notes' }, [el('h4', { text: '本页备注' }), el('div', { text: SLIDES.notes(p.deckId, p.page) })]);
    const thumbs = el('div', { class: 'pr-thumbs' });
    root.appendChild(el('div', { class: 'pr-body' }, [
      el('div', { class: 'pr-next' }, [nextCv, el('div', { class: 'col' }, [
        el('span', { class: 'muted', text: '下一页 · ' + Math.min(total, p.page + 1) + '/' + total }),
        timer,
        el('div', { class: 'row' }, [
          el('button', { class: 'btn mini', onclick: () => page(-1), disabled: p.page <= 1 }, [icon('left'), '上一页']),
          el('button', { class: 'btn mini primary', onclick: () => page(1), disabled: p.page >= total }, ['下一页', icon('right')]),
        ]),
        el('span', { class: 'chip cy', text: TOOLS.summaryText() }),
      ])]),
      notesBox,
      thumbs,
    ]));
    requestAnimationFrame(() => {
      SLIDES.thumb(nextCv, p.deckId, Math.min(total, p.page + 1), 110);
      for (let i = 1; i <= total; i++) {
        const cv = el('canvas', { class: i === p.page ? 'on' : '', onclick: () => gotoPage(i) });
        thumbs.appendChild(cv); SLIDES.thumb(cv, p.deckId, i, 52);
      }
    });
    return root;
  }

  function idleView(label) {
    return el('div', { class: 'cl', style: { justifyContent: 'center', alignItems: 'center', gap: '10px' } }, [
      el('span', { class: 'logo', style: { width: '54px', height: '54px', fontSize: '20px' }, text: '5G' }),
      el('h2', { style: { fontSize: '18px' }, text: label }),
      el('p', { class: 'muted', style: { maxWidth: '38ch', textAlign: 'center' }, text: '开始放映后，课件会出现在这块屏幕上，课堂浮条也会跟随到这里。' }),
    ]);
  }

  /* ===================== 渲染调度 ===================== */
  let zoomA = 1, zoomB = 1;
  const currentZoom = () => zoomA;
  function setZoom(a, b) { zoomA = a; zoomB = b; }

  function build() {
    const A = FG.$('#stageA'), B = FG.$('#stageB');
    A.innerHTML = ''; B.innerHTML = '';
    const dual = S.env.dual;
    FG.$('#monB').hidden = !dual;
    const [lw, lh] = ENGINE.logical();
    A.style.width = lw + 'px'; A.style.height = lh + 'px';
    B.style.width = lw + 'px'; B.style.height = lh + 'px';
    A.classList.toggle('contrast', S.env.contrast >= 50);
    B.classList.toggle('contrast', S.env.contrast >= 50);
    A.style.fontSize = (15 * S.env.font / 100) + 'px';
    B.style.fontSize = (15 * S.env.font / 100) + 'px';

    const slideMon = ENGINE.slideMonitor();
    const presenting = S.view === 'present' && S.present;
    const appTarget = presenting ? (slideMon === 'a' ? A : B) : A;
    const slideTarget = slideMon === 'a' ? A : B;

    let appNode;
    if (S.view === 'login') appNode = loginView();
    else if (S.view === 'start') appNode = startView();
    else if (S.view === 'office') appNode = officeView();
    else if (S.view === 'present') appNode = presenting ? presenterView() : classroomView();
    else appNode = classroomView();
    appTarget.appendChild(appNode);

    if (presenting) slideTarget.appendChild(presentView());
    else if (dual) B.appendChild(idleView('扩展桌面 · 等待放映'));

    FG.$('#monARole').textContent = presenting ? (slideMon === 'a' ? '投影放映' : '演讲者视图') : (S.view === 'office' ? 'Office 编辑' : '工作台');
    FG.$('#monBRole').textContent = presenting ? (slideMon === 'b' ? '投影放映' : '演讲者视图') : '扩展桌面';
    const meta = ENGINE.resOf().join('×') + ' · ' + S.env.dpi + '%';
    FG.$('#monAMeta').textContent = meta; FG.$('#monBMeta').textContent = meta;
    FG.$('#viewportNote').innerHTML = '';
    const note = noteText();
    if (note) FG.$('#viewportNote').append(icon('alert'), el('span', { text: note }));
    fit();
  }

  function noteText() {
    const [lw] = ENGINE.logical();
    if (S.view === 'office' && !S.env.watch) return 'PowerShell 放映监测不可用：浮条不会出现，请改用应用内放映。';
    if (S.view === 'present' && S.present && S.present.lostMedia) return 'LibreOffice 静态转换后，原课件的动画与嵌入媒体不可播放；需要动画请改用 Office 放映。';
    if (lw >= 2400) return '当前逻辑宽度 ' + lw + ' DIP，界面元素相对偏小；大屏建议提高系统缩放或使用应用字号补偿。';
    if (S.view === 'office') return 'Office 处于编辑窗口，课堂浮条按规则保持隐藏；点击「从头开始放映 (F5)」后浮条才会出现。';
    if (!S.env.net) return '断网演练中：无法登录/下载/写入，但可以放映已下载课件。';
    return '';
  }

  function fit() {
    [['#stageA', 'a'], ['#stageB', 'b']].forEach(([sel]) => {
      const inner = FG.$(sel); if (!inner || !inner.parentElement) return;
      const box = inner.parentElement.getBoundingClientRect();
      const w = parseFloat(inner.style.width) || 1920;
      const z = Math.min(box.width / w, box.height / (parseFloat(inner.style.height) || 1080));
      inner.style.zoom = String(z);
      if (sel === '#stageA') zoomA = z; else zoomB = z;
    });
  }

  function paintLogin() { if (S.view === 'login') build(); }
  function refreshTool() {
    const host = FG.$('#clToolHost');
    if (host && S.toolPanel) { host.innerHTML = ''; host.appendChild(TOOLS.render(S.toolPanel)); }
    const det = FG.$('#fbDetail');
    if (det && S.toolPanel) { const sc = det.scrollTop; det.innerHTML = ''; det.appendChild(TOOLS.render(S.toolPanel)); det.scrollTop = sc; }
    FG.$$('.fb-status').forEach(n => { n.textContent = TOOLS.summaryText(); });
  }

  return { build, fit, page, gotoPage, toggleFullscreen, refreshTool, newScan, cancelScan, setZoom, currentZoom, get fsOn() { return fsOn; }, L };
})();