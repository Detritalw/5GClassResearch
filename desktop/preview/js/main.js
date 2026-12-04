/* 启动与外壳：模式切换 / 环境控件 / 日志 / 验收清单 / 状态栏 / 键盘 / 尺寸
   SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
(function () {
  const { $, $$, el, icon, audio, toast, modal, log, onLog, emit, on, store, hhmmss } = FG;
  const S = ENGINE.S;

  /* ---------------- 外观（BloraDesign3-ARCHIVE/themes：晶液 Liquid × 明暗 × 六配色） ---------------- */
  const PALETTES = ['mineral', 'ice', 'sand', 'sage', 'iris', 'rose'];
  const appearance = Object.assign({ theme: 'light', palette: 'mineral' }, store.get('appearance', {}));
  function syncAppearanceControls() {
    $$('#ctlTheme button').forEach(b => b.classList.toggle('on', b.dataset.v === appearance.theme));
    const pal = $('#ctlPalette'); if (pal) pal.value = appearance.palette;
  }
  function applyAppearance(patch, silent) {
    Object.assign(appearance, patch);
    const root = document.documentElement;
    root.dataset.theme = appearance.theme;
    root.dataset.palette = appearance.palette;
    store.set('appearance', appearance);
    syncAppearanceControls();
    FG.syncIndicators();
    if (silent) return;
    emit('change');
    if (S.mode === 'parity') { const v = $('#view-parity'); v.innerHTML = ''; v.appendChild(LAB.parityView()); }
    if (S.mode === 'build') { const v = $('#view-build'); v.innerHTML = ''; v.appendChild(LAB.buildView()); }
    FG.syncIndicators();
  }

  /* ---------------- 模式 ---------------- */
  function setMode(mode) {
    S.mode = mode;
    $$('#modeTabs button').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
    ['client', 'parity', 'build'].forEach(m => { $('#view-' + m).hidden = m !== mode; });
    if (mode === 'parity') { const v = $('#view-parity'); v.innerHTML = ''; v.appendChild(LAB.parityView()); }
    if (mode === 'build') { const v = $('#view-build'); v.innerHTML = ''; v.appendChild(LAB.buildView()); }
    if (mode === 'client') requestAnimationFrame(() => { CLIENT.build(); FG.syncIndicators(); });
    FG.syncIndicators();
    audio.play('nav');
  }

  /* ---------------- 环境控件 ---------------- */
  function syncControls() {
    const e = S.env;
    $('#ctlRes').value = e.res;
    $$('#ctlDpi button').forEach(b => b.classList.toggle('on', Number(b.dataset.v) === e.dpi));
    $('#ctlFont').value = e.font; $('#ctlFontVal').textContent = e.font + '%';
    $('#ctlContrast').value = e.contrast; $('#ctlContrastVal').textContent = e.contrast;
    $('#ctlDual').checked = e.dual;
    $('#ctlSlideDisplay').disabled = !e.dual;
    $('#ctlSlideDisplay').value = e.dual ? e.slideDisplay : 'b';
    $('#ctlBar').value = e.barH; $('#ctlBarVal').textContent = e.barH + ' DIP';
    $('#ctlNet').checked = e.net;
    $('#ctlOffice').value = e.office;
    $('#ctlHasPpt').checked = e.hasPpt; $('#ctlHasWps').checked = e.hasWps;
    $('#ctlLo').checked = e.lo; $('#ctlWatch').checked = e.watch;
    $('#ctlGate').value = e.gate; $('#ctlFault').checked = e.fault;
    $('#envSummary').textContent = ({ '1920x1080': '1080p', '2560x1440': '2K', '3840x2160': '4K', '1366x768': '1366×768' })[e.res] + ' · ' + e.dpi + '%';
    const sb = $('#soundBtn');
    sb.setAttribute('aria-pressed', String(audio.on));
    sb.querySelector('use').setAttribute('href', audio.on ? '#i-sound' : '#i-mute');
  }

  function wireControls() {
    $$('#ctlTheme button').forEach(b => b.addEventListener('click', () => { applyAppearance({ theme: b.dataset.v }); audio.play('tap'); }));
    $('#ctlPalette').addEventListener('change', e => { applyAppearance({ palette: e.target.value }); });
    $('#ctlRes').addEventListener('change', e => { ENGINE.setEnv({ res: e.target.value }); log('info', '切换分辨率', e.target.value.replace('x', '×')); });
    $$('#ctlDpi button').forEach(b => b.addEventListener('click', () => { ENGINE.setEnv({ dpi: Number(b.dataset.v) }); audio.play('tap'); log('info', '切换系统缩放', b.dataset.v + '% · 逻辑宽度 ' + ENGINE.logical()[0] + ' DIP'); }));
    $('#ctlFont').addEventListener('input', e => ENGINE.setEnv({ font: Number(e.target.value) }));
    $('#ctlContrast').addEventListener('input', e => ENGINE.setEnv({ contrast: Number(e.target.value) }));
    $('#ctlDual').addEventListener('change', e => { ENGINE.setEnv({ dual: e.target.checked, slideDisplay: e.target.checked ? 'b' : 'a' }); log('info', e.target.checked ? '启用双屏' : '关闭双屏', e.target.checked ? '放映默认在副显示器，浮条随之移动' : '回到单屏'); });
    $('#ctlSlideDisplay').addEventListener('change', e => { ENGINE.setEnv({ slideDisplay: e.target.value }); log('info', '放映屏幕切换', e.target.value === 'a' ? '主显示器' : '副显示器'); });
    $('#ctlBar').addEventListener('input', e => ENGINE.setEnv({ barH: Number(e.target.value) }));
    $('#ctlNet').addEventListener('change', e => { ENGINE.setEnv({ net: e.target.checked }); log(e.target.checked ? 'read' : 'unknown', e.target.checked ? '网络已恢复' : '进入断网演练', e.target.checked ? '' : '登录/下载/写入不可用；已下载课件仍可放映'); });
    $('#ctlOffice').addEventListener('change', e => { ENGINE.setEnv({ office: e.target.value }); if (S.account) ENGINE.setPrefs(S.account.key, { office: e.target.value }); });
    ['ctlHasPpt', 'ctlHasWps', 'ctlLo', 'ctlWatch'].forEach(id => $('#' + id).addEventListener('change', e => {
      const map = { ctlHasPpt: 'hasPpt', ctlHasWps: 'hasWps', ctlLo: 'lo', ctlWatch: 'watch' };
      ENGINE.setEnv({ [map[id]]: e.target.checked });
    }));
    $('#ctlGate').addEventListener('change', e => { ENGINE.setEnv({ gate: e.target.value }); log('info', '写入门禁切换', e.target.value === 'strict' ? '严格：授权测试账号 + 测试班' : '宽松：仅演示，跳过门禁'); });
    $('#ctlFault').addEventListener('change', e => { ENGINE.setEnv({ fault: e.target.checked }); toast(e.target.checked ? '已开启故障注入：下载中断一次、GET 写入超时、转换失败' : '已关闭故障注入', 'info', 3200); });
    $('#ctlReset').addEventListener('click', () => { ENGINE.resetEnv(); syncControls(); });
    $('#ctlRandom').addEventListener('click', () => { ENGINE.randomEnv(); syncControls(); });
    $('#soundBtn').addEventListener('click', () => { audio.on = !audio.on; syncControls(); if (audio.on) audio.play('ding'); toast(audio.on ? '音效已开启' : '音效已静音', 'info', 1400); });
    $('#accExport').addEventListener('click', () => LAB.exportAcceptance());
    $('#logClear').addEventListener('click', () => { FG.logs.length = 0; renderLog(); });
    $$('#modeTabs button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
    $('#wbMin').addEventListener('click', async () => {
      const ok = await modal({ title: '最小化客户端', icon: 'monitor', body: '真实客户端最小化后会保留课堂与下载任务；浮条只在检测到放映窗口时出现。此处以收起工作台模拟。', actions: [{ label: '取消', value: false }, { label: '收起工作台', value: true, kind: 'primary' }] });
      if (ok) { $('#body').classList.toggle('minimized'); toast($('#body').classList.contains('minimized') ? '工作台已收起（再次点击还原）' : '工作台已还原', 'info'); requestAnimationFrame(CLIENT.fit); }
    });
    $('#wbMax').addEventListener('click', () => { document.body.classList.toggle('compact-chrome'); requestAnimationFrame(() => { CLIENT.fit(); }); });
    $('#wbClose').addEventListener('click', async () => {
      const ok = await modal({ title: '关闭客户端', icon: 'power', body: '关闭会中止下载、停止放映监测并退出本工作台。已保存的账号仍留在本机保险库中。', actions: [{ label: '取消', value: false }, { label: '关闭', value: true, kind: 'danger' }] });
      if (ok) { ENGINE.cancelDownload(true); if (S.account) ENGINE.logout(false); else CLIENT.build(); toast('客户端已退出到登录页', 'info'); }
    });
  }

  /* ---------------- 日志 ---------------- */
  function renderLog() {
    const box = $('#log');
    box.innerHTML = '';
    FG.logs.slice(0, 60).forEach(l => box.appendChild(logNode(l)));
    $('#logCount').textContent = String(FG.logs.length);
  }
  function logNode(l) {
    const names = { confirm: '确认', write: '写入', read: '回读', unknown: '未知', deny: '拒绝', error: '失败', info: '信息' };
    const node = el('div', { class: 'le ' + l.kind }, [
      el('span', { class: 't', text: hhmmss(l.at) }),
      el('div', { class: 'm' }, [el('b', { text: (names[l.kind] || l.kind) + ' · ' + l.title }), l.detail ? el('small', { text: l.detail }) : null]),
    ]);
    if (l.kind === 'unknown') {
      const u = S.uncertain.find(x => x.label === l.title.replace('结果未知 · ', ''));
      if (u) node.appendChild(el('div', { style: { gridColumn: '1 / -1', display: 'flex', gap: '6px', marginTop: '4px' } }, [
        el('button', { class: 'btn mini good', onclick: () => ENGINE.resolveUncertain(u.id, 'done') }, '核对：已生效'),
        el('button', { class: 'btn mini', onclick: () => ENGINE.resolveUncertain(u.id, 'fail') }, '核对：未生效'),
      ]));
    }
    return node;
  }

  /* ---------------- 验收清单 ---------------- */
  function renderAcc() {
    const box = $('#acc'); box.innerHTML = '';
    DATA.acceptance.forEach(a => box.appendChild(el('div', {
      class: 'acc-item' + (S.accDone[a.id] ? ' done' : ''),
      onclick: () => { S.accDone[a.id] = !S.accDone[a.id]; store.set('accDone', S.accDone); audio.play('tap'); renderAcc(); },
    }, [el('span', { class: 'box' }), el('span', { class: 'txt', text: a.text }), el('span', { class: 'kind ' + a.kind, text: a.kind === 'hw' ? '真机' : '模拟' })])));
    $('#accCount').textContent = DATA.acceptance.filter(a => S.accDone[a.id]).length + '/' + DATA.acceptance.length;
  }

  /* ---------------- 状态栏 ---------------- */
  function renderStatus() {
    const bar = $('#statusbar'); bar.innerHTML = '';
    const seg = (cls, ic, label, value) => el('div', { class: 'sb ' + (cls || '') }, [ic ? icon(ic) : null, el('span', { text: label }), value != null ? el('b', { text: value }) : null]);
    bar.appendChild(seg('', 'user', '账号', S.account ? S.account.name + (S.account.authorized ? '（授权测试）' : '') : '未登录'));
    const cls = S.lesson ? DATA.classes.find(c => c.id === S.lesson.classId) : null;
    bar.appendChild(seg(S.lesson ? 'ok' : '', 'book', '课堂', S.lesson ? cls.name + ' · ' + ENGINE.subjectName(S.lesson.subjectId) + ' #' + S.lesson.id : '未开课'));
    bar.appendChild(seg(S.env.net ? 'ok' : 'bad', S.env.net ? 'wifi' : 'wifioff', '网络', S.env.net ? '在线' : '断网'));
    bar.appendChild(seg('', 'film', '放映', { system: '系统默认', powerpoint: 'PowerPoint', wps: 'WPS', internal: '应用内' }[S.env.office]));
    bar.appendChild(seg(S.env.lo ? '' : 'warn', 'layers', 'LibreOffice', S.env.lo ? '就绪' : '未安装'));
    bar.appendChild(seg('', 'monitor', '逻辑分辨率', ENGINE.logical().join('×') + ' DIP'));
    const myUncertain = S.uncertain.filter(u => !S.account || u.account === S.account.key).length;
    bar.appendChild(seg(myUncertain ? 'bad' : '', 'lock', '结果未知', String(myUncertain)));
    bar.appendChild(seg('', 'download', '本机课件', String(S.cache.filter(c => c.account === (S.account && S.account.key)).length)));
    bar.appendChild(seg('', 'clock', '', new Date().toLocaleTimeString('zh-CN', { hour12: false })));
  }

  /* ---------------- 渲染 ---------------- */
  let raf = 0;
  function scheduleBuild() {
    if (S.mode !== 'client') { renderStatus(); FG.syncIndicators(); return; }
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => { CLIENT.build(); renderStatus(); FG.syncIndicators(); });
  }

  /* ---------------- 键盘 ---------------- */
  function wireKeys() {
    document.addEventListener('keydown', e => {
      if (FG.modalOpen()) return;
      const tag = (e.target.tagName || '').toLowerCase();
      const typing = ['input', 'select', 'textarea'].includes(tag);
      if (e.key === 'Escape') {
        if (S.mode !== 'client') { LAB.closeDrawer(); return; }
        if (CLIENT.fsOn) { CLIENT.toggleFullscreen(); return; }
        if (S.view === 'present') {
          if (!S.barCollapsed && S.toolPanel) { S.toolPanel = null; emit('change'); return; }
          if (!S.barCollapsed) { S.barCollapsed = true; emit('change'); return; }
          ENGINE.closePresent(); return;
        }
        return;
      }
      if (!typing && !e.altKey && !e.ctrlKey && !e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 'd') { e.preventDefault(); applyAppearance({ theme: appearance.theme === 'light' ? 'dark' : 'light' }); audio.play('tap'); return; }
        if (k === 'p') { e.preventDefault(); applyAppearance({ palette: PALETTES[(PALETTES.indexOf(appearance.palette) + 1) % PALETTES.length] }); audio.play('tap'); return; }
      }
      if (typing || S.mode !== 'client') return;
      if (S.view === 'present') {
        if (['ArrowRight', 'PageDown', ' ', 'Enter'].includes(e.key)) { e.preventDefault(); CLIENT.page(1); }
        if (['ArrowLeft', 'PageUp', 'Backspace'].includes(e.key)) { e.preventDefault(); CLIENT.page(-1); }
        if (e.key === 'Home') { e.preventDefault(); CLIENT.gotoPage(1); }
        if (e.key === 'End') { e.preventDefault(); CLIENT.gotoPage(999); }
        if (e.key.toLowerCase() === 'f') { e.preventDefault(); CLIENT.toggleFullscreen(); }
        if (e.key.toLowerCase() === 'b') { e.preventDefault(); S.barCollapsed = !S.barCollapsed; emit('change'); }
      } else if (S.view === 'office' && e.key === 'F5') { e.preventDefault(); ENGINE.officeShow(true); }
      if (e.key === '1' && e.altKey) setMode('client');
      if (e.key === '2' && e.altKey) setMode('parity');
      if (e.key === '3' && e.altKey) setMode('build');
    });
    const unlock = () => { audio.unlock(); document.removeEventListener('pointerdown', unlock); document.removeEventListener('keydown', unlock); };
    document.addEventListener('pointerdown', unlock);
    document.addEventListener('keydown', unlock);
  }

  /* ---------------- 启动 ---------------- */
  function boot() {
    applyAppearance({}, true);
    syncControls(); wireControls(); wireKeys(); renderAcc(); renderLog(); renderStatus();
    onLog(() => renderLog());
    on('change', scheduleBuild);
    on('env', () => { syncControls(); scheduleBuild(); });
    on('session', () => { syncControls(); scheduleBuild(); });
    on('download', scheduleBuild);
    on('uncertain', () => { renderLog(); renderStatus(); });
    on('tool', () => { CLIENT.refreshTool(); renderStatus(); });
    on('busy', renderStatus);

    const ro = new ResizeObserver(() => { if (S.mode === 'client') CLIENT.fit(); FG.syncIndicators(); });
    ro.observe($('#viewport'));
    window.addEventListener('resize', () => { if (S.mode === 'client') CLIENT.fit(); FG.syncIndicators(); });

    setInterval(() => { renderStatus(); }, 1000);
    setInterval(() => { if (S.mode === 'client' && S.view === 'present') CLIENT.refreshTool(); }, 1000);

    CLIENT.build();
    CLIENT.newScan();
    FG.syncIndicators();
    log('info', '客户端验收台已就绪', '零依赖前端 · 全部业务写入为本地模拟');
    log('info', '当前环境', ENGINE.resOf().join('×') + ' @' + S.env.dpi + '% · 逻辑 ' + ENGINE.logical().join('×') + ' DIP');

    setTimeout(() => toast('提示：右侧验收控制台可切换分辨率、缩放、双屏与 Office 环境', 'info', 4200), 900);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();