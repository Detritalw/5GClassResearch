/* 核心层：DOM / 随机 / 音效 / 存储 / 提示 / 模态 / 日志
   SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
window.FG = (function () {
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const el = (tag, attrs, kids) => {
    const n = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'html') n.innerHTML = v;
      else if (k === 'text') n.textContent = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(n.style, v);
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(n.dataset, v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    if (kids != null) (Array.isArray(kids) ? kids : [kids]).forEach(c => {
      if (c == null || c === false) return;
      n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    });
    return n;
  };
  const icon = (name, cls) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('class', 'ic' + (cls ? ' ' + cls : ''));
    const symbol = document.getElementById('i-' + name);
    const size = Number((symbol?.getAttribute('viewBox') || '').split(/\s+/).pop()) || 20;
    s.setAttribute('width', String(size));
    s.setAttribute('height', String(size));
    const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    u.setAttribute('href', '#i-' + name);
    s.appendChild(u); return s;
  };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const pad = n => String(n).padStart(2, '0');
  const hhmmss = d => pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  const mmss = s => pad(Math.floor(s / 60)) + ':' + pad(Math.floor(s % 60));
  const mb = n => (n / 1048576).toFixed(1) + ' MB';
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const uid = (p) => (p || 'id') + '-' + Math.random().toString(36).slice(2, 9);

  /* 可复现随机（场景可重放） */
  function rng(seed) {
    let s = (seed >>> 0) || 1;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  }
  const pick = (arr, r) => arr[Math.floor((r ? r() : Math.random()) * arr.length)];

  /* ---------- 存储（账号隔离 + 环境持久化） ---------- */
  const store = {
    get(k, d) { try { const v = localStorage.getItem('fg5g.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('fg5g.' + k, JSON.stringify(v)); } catch { /* 隐私模式忽略 */ } },
    del(k) { try { localStorage.removeItem('fg5g.' + k); } catch {} },
  };

  /* ---------- 音效：WebAudio 合成，无外部素材 ---------- */
  const audio = (function () {
    let ctx = null, master = null, on = store.get('sound', true);
    function ready() {
      if (ctx) { if (ctx.state === 'suspended') void ctx.resume(); return ctx; }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC(); master = ctx.createGain(); master.gain.value = 0.16; master.connect(ctx.destination);
      return ctx;
    }
    function tone(freq, dur, type, gain, delay, sweep) {
      if (!on) return; const c = ready(); if (!c) return;
      const t0 = c.currentTime + (delay || 0);
      const o = c.createOscillator(), g = c.createGain();
      o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t0);
      if (sweep) o.frequency.exponentialRampToValueAtTime(Math.max(40, sweep), t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(Math.max(0.001, gain == null ? 0.6 : gain), t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g); g.connect(master); o.start(t0); o.stop(t0 + dur + 0.03);
    }
    function noise(dur, gain) {
      if (!on) return; const c = ready(); if (!c) return;
      const n = Math.floor(c.sampleRate * dur), buf = c.createBuffer(1, n, c.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
      const src = c.createBufferSource(); src.buffer = buf;
      const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1400;
      const g = c.createGain(); g.gain.value = gain == null ? 0.35 : gain;
      src.connect(f); f.connect(g); g.connect(master); src.start();
    }
    const lib = {
      tap: () => tone(760, 0.05, 'triangle', 0.28),
      nav: () => { tone(520, 0.07, 'sine', 0.3); tone(780, 0.08, 'sine', 0.22, 0.05); },
      qr: () => { tone(880, 0.07, 'square', 0.16); tone(1180, 0.09, 'square', 0.13, 0.07); },
      login: () => { [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.34, 'triangle', 0.34, i * 0.075)); },
      bell: () => { tone(1046, 0.9, 'triangle', 0.4); tone(1568, 0.7, 'sine', 0.18, 0.02); tone(784, 1.1, 'sine', 0.16, 0.04); },
      tick: () => tone(1500, 0.028, 'square', 0.13),
      roll: () => tone(300 + Math.random() * 500, 0.04, 'square', 0.14),
      buzz: () => { tone(180, 0.34, 'sawtooth', 0.32, 0, 900); noise(0.2, 0.22); tone(1320, 0.22, 'square', 0.18, 0.14); },
      ding: () => { tone(1318, 0.24, 'sine', 0.34); tone(1760, 0.3, 'sine', 0.2, 0.06); },
      thud: () => { tone(150, 0.26, 'sine', 0.4, 0, 70); noise(0.1, 0.14); },
      pop: () => { tone(660, 0.09, 'sine', 0.3); tone(990, 0.13, 'triangle', 0.24, 0.06); },
      warn: () => { tone(440, 0.14, 'square', 0.22); tone(330, 0.2, 'square', 0.2, 0.14); },
      error: () => { tone(220, 0.3, 'sawtooth', 0.26, 0, 110); },
      page: () => noise(0.07, 0.12),
      end: () => { [784, 659, 523, 392].forEach((f, i) => tone(f, 0.42, 'triangle', 0.3, i * 0.11)); },
    };
    return {
      play(name) { try { (lib[name] || lib.tap)(); } catch {} },
      get on() { return on; },
      set on(v) { on = !!v; store.set('sound', on); if (on) ready(); },
      unlock() { if (on) ready(); },
    };
  })();

  /* ---------- 轻提示 ---------- */
  const toastRoot = () => $('#toasts');
  function toast(msg, kind, ms) {
    const k = kind || 'info';
    const icons = { ok: 'check', warn: 'alert', bad: 'alert', info: 'spark' };
    const n = el('div', { class: 'toast ' + k }, [
      el('span', { class: 'toast-symbol' }, icon(icons[k] || 'spark')),
      el('span', { class: 'toast-body', text: msg }),
      el('button', { class: 'toast-close', title: '关闭', 'aria-label': '关闭', onclick: () => { n.classList.add('out'); setTimeout(() => n.remove(), 220); } }, icon('close')),
    ]);
    toastRoot().appendChild(n);
    if (k === 'bad') audio.play('error'); else if (k === 'warn') audio.play('warn');
    setTimeout(() => { n.classList.add('out'); setTimeout(() => n.remove(), 240); }, ms || 2600);
    return n;
  }

  /* ---------- 模态 ---------- */
  let modalStack = [];
  const modalIcons = { shield: 'shield-20', monitor: 'monitor-20', power: 'power', user: 'user-20', alert: 'alert-20', settings: 'settings-20' };
  function modal(opts) {
    return new Promise(resolve => {
      const root = $('#modalRoot');
      const box = el('div', { class: 'modal' + (opts.wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.title || '确认' });
      const head = el('header', null, [icon(modalIcons[opts.icon] || 'alert-20'), el('h3', { text: opts.title || '请确认' })]);
      const closeBtn = el('button', { class: 'x', title: '关闭', 'aria-label': '关闭' }, icon('close'));
      head.appendChild(closeBtn);
      const body = el('div', { class: 'mbody' });
      if (typeof opts.body === 'string') body.innerHTML = opts.body;
      else if (opts.body) body.appendChild(opts.body);
      const foot = el('footer');
      let done = false;
      const finish = v => {
        if (done) return; done = true;
        // 只隐藏、不立即清空：调用方常在 await modal(...) 之后读取弹窗内的
        // 输入控件（如 #pCls / #accSel / #injTo）。下一次打开弹窗时会统一清空。
        root.hidden = true;
        modalStack = modalStack.filter(m => m !== finish);
        document.removeEventListener('keydown', onKey, true);
        resolve(v);
      };
      (opts.actions || [{ label: '取消', value: false }, { label: '确认', value: true, kind: 'primary' }]).forEach(a => {
        foot.appendChild(el('button', {
          class: 'btn ' + (a.kind || ''), onclick: () => { audio.play('tap'); finish(a.value); },
        }, [a.icon ? icon(a.icon) : null, a.label]));
      });
      closeBtn.addEventListener('click', () => finish(false));
      const onKey = e => {
        if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); finish(false); }
        if (e.key === 'Enter' && opts.enterConfirm !== false && !e.target.matches('textarea,input,select')) {
          e.stopPropagation(); e.preventDefault();
          const last = (opts.actions || [{ value: false }, { value: true }]).slice(-1)[0];
          finish(last.value);
        }
      };
      box.append(head, body, foot);
      root.innerHTML = ''; root.appendChild(box); root.hidden = false;
      modalStack.push(finish);
      document.addEventListener('keydown', onKey, true);
      const focusable = box.querySelector('input,select,textarea,footer button:last-child');
      if (focusable) setTimeout(() => focusable.focus(), 30);
    });
  }
  const modalOpen = () => modalStack.length > 0;

  /* ---------- 事件日志（写入 / 确认 / 回读） ---------- */
  const logs = [];
  const logSubs = [];
  function log(kind, title, detail) {
    const entry = { kind, title, detail: detail || '', at: new Date() };
    logs.unshift(entry);
    if (logs.length > 240) logs.pop();
    logSubs.forEach(f => f(entry, logs));
    return entry;
  }
  const onLog = f => { logSubs.push(f); f(null, logs); };

  /* ---------- 事件总线 ---------- */
  const subs = new Map();
  function on(evt, fn) { if (!subs.has(evt)) subs.set(evt, new Set()); subs.get(evt).add(fn); return () => subs.get(evt).delete(fn); }
  function emit(evt, payload) { (subs.get(evt) || []).forEach(f => { try { f(payload); } catch (e) { console.error(e); } }); }

  /* ---------- 下载 / 导出 ---------- */
  function download(name, text, type) {
    const blob = new Blob([text], { type: type || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast('已复制到剪贴板', 'ok', 1500); }
    catch {
      const ta = el('textarea', { style: { position: 'fixed', opacity: '0' } }); ta.value = text;
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast('已复制到剪贴板', 'ok', 1500); } catch { toast('复制失败，请手动选择文本', 'warn'); }
      ta.remove();
    }
  }

  /* ---------- 颜色：全部读取 Blora 令牌（css/blora.css），不再自带霓虹色 ---------- */
  const cssVar = (name, fallback) => {
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      return v || fallback || '';
    } catch { return fallback || ''; }
  };
  const chart = i => cssVar('--chart-' + ((i % 6) + 6) % 6 + 1, 'currentColor');
  const avatarColor = () => 'var(--avatar-bg)';

  /* ---------- 选中指示器：选中态只由一颗指示器来画（档案第二轮统一修正） ---------- */
  function syncIndicators() {
    $$('[data-indicator]').forEach(box => {
      let ind = box.querySelector(':scope > .indicator');
      if (!ind) { ind = el('span', { class: 'indicator', 'aria-hidden': 'true' }); box.prepend(ind); }
      const sel = box.querySelector(':scope > button.on, :scope > button[aria-pressed="true"], :scope > .selected');
      if (!sel || !sel.offsetWidth) { box.style.setProperty('--ind-o', '0'); return; }
      box.style.setProperty('--ind-x', sel.offsetLeft + 'px');
      box.style.setProperty('--ind-y', sel.offsetTop + 'px');
      box.style.setProperty('--ind-w', sel.offsetWidth + 'px');
      box.style.setProperty('--ind-h', sel.offsetHeight + 'px');
      box.style.setProperty('--ind-o', '1');
      box.setAttribute('data-ind-ready', '');
    });
  }

  return { $, $$, el, icon, esc, clamp, pad, hhmmss, mmss, mb, sleep, uid, rng, pick, store, audio, toast, modal, modalOpen, log, onLog, logs, on, emit, download, copy, cssVar, chart, avatarColor, syncIndicators };
})();