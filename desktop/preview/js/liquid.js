/* 晶液 Liquid · 行为层（壁纸 / 折射 lens / 水滴行程与拖动）
 * 迁移自 BloraDesign3-ARCHIVE/themes/skins/liquid/liquid.js，适配验收台既有 class。
 * 选中几何由 FG.syncIndicators 写到容器（--ind-*），本层负责折射、行程拉伸与拖动落点。
 * SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
(function () {
  const { $, $$, el } = FG;
  const ROOT = document.documentElement, NS = 'http://www.w3.org/2000/svg';
  const LENS = /Chrome\/\d/.test(navigator.userAgent) && !/Firefox\//.test(navigator.userAgent);
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- 壁纸：产品「青灰」构图，换配色只换颜色 ---------- */
  const WALLPAPER = `<svg viewBox="0 0 1800 1200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <rect width="1800" height="1200" class="wp-bg"/>
    <path class="wp-1" d="M-180-100H1120C997 91 844 230 613 332L-180 686Z"/>
    <path class="wp-2" d="M-160 1200V884L514 545C835 384 1021 191 1120-100H1287C1207 255 1008 475 666 664L-160 1121Z"/>
    <path class="wp-3" d="M-160 1200V1121L666 664C998 480 1203 260 1287-100H1370C1310 272 1112 537 765 743L-20 1200Z"/>
    <path class="wp-4" d="M-160 1200H-20L765 743C1061 567 1246 347 1332 68C1283 398 1080 666 790 850L237 1200Z"/>
    <path class="wp-5" d="M237 1200 790 850C983 727 1138 566 1236 374C1170 601 1012 792 817 926L419 1200Z"/>
    <path class="wp-6" d="M1800 1200H885C1027 1098 1168 992 1311 909C1477 813 1644 774 1800 779Z"/>
  </svg>`;
  function mountWallpaper() {
    if ($('.wallpaper')) return;
    const wall = el('div', { class: 'wallpaper', 'aria-hidden': 'true', html: WALLPAPER });
    document.body.prepend(wall);
  }

  /* ---------- 折射 lens 引擎 ---------- */
  const PROFILES = {
    window: { bezel: 28, depth: 28, blur: 3, sat: 1.8, bright: 1.02, disp: [1, 1.07, 1.14], res: .5 },
    capsule: { bezel: 16, depth: 16, blur: 1.4, sat: 1.9, bright: 1.03, disp: [1, 1.07, 1.14], res: 1 },
    dock: { bezel: 16, depth: 14, blur: 1.4, sat: 2, bright: 1.04, disp: [1, 1.07, 1.14], res: 1 },
    menu: { bezel: 16, depth: 16, blur: 3, sat: 2, bright: 1.03, disp: [1, 1.07, 1.14], res: 1 },
    panel: { bezel: 26, depth: 24, blur: 3, sat: 1.9, bright: 1.02, disp: [1, 1.07, 1.14], res: .5 },
    rim: { bezel: 7, depth: 3, blur: 0, sat: 1.3, bright: 1.03, disp: null, res: 1 },
  };
  const TARGETS = [
    ['.titlebar', 'capsule'], ['.dock', 'window'], ['.statusbar', 'capsule'],
    ['.floatbar', 'dock'], ['.modal', 'panel'], ['.drawer', 'panel'], ['.toast', 'menu'],
  ];
  const maps = new Map();
  let serial = 0, defs = null, ro = null;
  const lenses = new Map();

  function displacementMap(w, h, r, bezel, res) {
    const key = [w, h, r, bezel, res].join('|');
    if (maps.has(key)) return maps.get(key);
    const W = Math.max(2, Math.round(w * res)), H = Math.max(2, Math.round(h * res));
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const ctx = c.getContext('2d'); if (!ctx) return '';
    const img = ctx.createImageData(W, H), d = img.data;
    const hw = w / 2, hh = h / 2, rr = Math.min(r, hw, hh);
    for (let y = 0; y < H; y++) {
      const py = (y + .5) / res - hh, ay = Math.abs(py), sy = py < 0 ? -1 : 1;
      for (let x = 0; x < W; x++) {
        const px = (x + .5) / res - hw, ax = Math.abs(px), sx = px < 0 ? -1 : 1;
        const qx = ax - (hw - rr), qy = ay - (hh - rr);
        let dist, nx, ny;
        if (qx > 0 && qy > 0) { const L = Math.hypot(qx, qy) || 1; dist = rr - L; nx = qx / L; ny = qy / L; }
        else if (qx > qy) { dist = rr - qx; nx = 1; ny = 0; }
        else { dist = rr - qy; nx = 0; ny = 1; }
        let t = 1 - dist / bezel; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const m = Math.pow(t, 1.6), i = (y * W + x) * 4;
        d[i] = 128 - sx * nx * m * 127; d[i + 1] = 128 - sy * ny * m * 127; d[i + 2] = 128; d[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const url = c.toDataURL(); maps.set(key, url); return url;
  }
  function filterMarkup(url, w, h, p) {
    const disp = (k, out) => `<feDisplacementMap in="blur" in2="map" scale="${(2 * p.depth * k).toFixed(2)}" xChannelSelector="R" yChannelSelector="G" result="${out}"/>`;
    const only = (inp, row, out) => `<feColorMatrix in="${inp}" type="matrix" values="${row}" result="${out}"/>`;
    const body = !p.disp ? disp(1, 'disp') : disp(p.disp[0], 'dr') + disp(p.disp[1], 'dg') + disp(p.disp[2], 'db')
      + only('dr', '1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0', 'r') + only('dg', '0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0', 'g') + only('db', '0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 1 0', 'b')
      + '<feBlend in="r" in2="g" mode="screen" result="rg"/><feBlend in="rg" in2="b" mode="screen" result="disp"/>';
    return `<feGaussianBlur in="SourceGraphic" stdDeviation="${p.blur}" edgeMode="duplicate" result="blur"/>
      <feImage href="${url}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>
      ${body}
      <feColorMatrix in="disp" type="saturate" values="${p.sat}" result="sat"/>
      <feComponentTransfer in="sat"><feFuncR type="linear" slope="${p.bright}"/><feFuncG type="linear" slope="${p.bright}"/><feFuncB type="linear" slope="${p.bright}"/></feComponentTransfer>`;
  }
  function updateLens(elm) {
    const lens = lenses.get(elm); if (!lens) return;
    if (!elm.isConnected) { lens.filter.remove(); lenses.delete(elm); return; }
    const w = elm.offsetWidth, h = elm.offsetHeight; if (!w || !h) return;
    const r = Math.min(parseFloat(getComputedStyle(elm).borderTopLeftRadius) || 0, w / 2, h / 2);
    const p = PROFILES[lens.profile], dark = ROOT.dataset.theme === 'dark';
    const key = [w, h, r, dark].join('|'); if (lens.key === key) return;
    lens.key = key;
    const prof = dark ? Object.assign({}, p, { bright: p.bright * .8 }) : p;
    lens.filter.setAttribute('width', w); lens.filter.setAttribute('height', h);
    lens.filter.innerHTML = filterMarkup(displacementMap(w, h, Math.round(r), Math.min(p.bezel, w / 2, h / 2), p.res), w, h, prof);
    elm.style.setProperty('--lens', `url(#${lens.filter.id})`);
  }
  function register(elm, profile) {
    if (!LENS || lenses.has(elm) || !defs) return;
    const filter = document.createElementNS(NS, 'filter');
    filter.id = 'liquid-lens-' + (++serial);
    for (const [k, v] of Object.entries({ x: 0, y: 0, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' })) filter.setAttribute(k, v);
    defs.append(filter);
    lenses.set(elm, { filter, profile, key: '' });
    ro && ro.observe(elm); updateLens(elm);
  }
  function scanGlass() { if (!LENS) return; TARGETS.forEach(([sel, profile]) => $$(sel).forEach(elm => register(elm, profile))); }
  function rebuildLenses() { lenses.forEach((_, elm) => { const l = lenses.get(elm); if (l) { l.key = ''; updateLens(elm); } }); }

  /* ---------- 水滴行程：FG.syncIndicators 写容器 --ind-*，这里做拉伸与抬起 ---------- */
  const last = new WeakMap(), timers = new WeakMap();
  function travel(box) {
    const x = parseFloat(box.style.getPropertyValue('--ind-x')) || 0, y = parseFloat(box.style.getPropertyValue('--ind-y')) || 0;
    const prev = last.get(box); last.set(box, { x, y });
    if (!prev || !box.hasAttribute('data-ind-ready') || reduced() || box.classList.contains('ind-drag')) return;
    const dx = x - prev.x, dy = y - prev.y;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    box.classList.remove('ind-moving-x', 'ind-moving-y'); void box.offsetWidth;
    box.classList.add(Math.abs(dx) >= Math.abs(dy) ? 'ind-moving-x' : 'ind-moving-y');
    const t = timers.get(box) || {};
    clearTimeout(t.move); t.move = setTimeout(() => box.classList.remove('ind-moving-x', 'ind-moving-y'), 210);
    box.classList.add('ind-bloom');
    clearTimeout(t.bloom); t.bloom = setTimeout(() => box.classList.remove('ind-bloom'), 360);
    timers.set(box, t);
  }
  function watchIndicator(box) {
    if (box.hasAttribute('data-liquid')) return;
    box.setAttribute('data-liquid', '');
    const rim = el('span', { class: 'ind-rim', 'aria-hidden': 'true' });
    box.append(rim); register(rim, 'rim');
    last.set(box, { x: parseFloat(box.style.getPropertyValue('--ind-x')) || 0, y: parseFloat(box.style.getPropertyValue('--ind-y')) || 0 });
    const mo = new MutationObserver(recs => recs.forEach(r => { if (r.type === 'attributes' && r.attributeName === 'style' && r.target === box) travel(box); }));
    mo.observe(box, { attributes: true, attributeFilter: ['style'] });
  }
  function scanIndicators() { $$('[data-indicator]').forEach(watchIndicator); }

  /* ---------- 拖动水滴 ---------- */
  let drag = null, swallowClick = false;
  const geometry = elm => ({ x: elm.offsetLeft, y: elm.offsetTop, w: elm.offsetWidth, h: elm.offsetHeight });
  function wireDrag() {
    document.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const box = e.target.closest && e.target.closest('[data-indicator]');
      if (!box) return;
      const items = $$(':scope > button', box).filter(elm => elm.offsetWidth);
      if (items.length < 2 || !items.some(elm => elm.contains(e.target))) return;
      drag = { box, items, id: e.pointerId, x0: e.clientX, y0: e.clientY, vertical: box.classList.contains('sidebar-list'), active: false, v: 0 };
    });
    document.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      const { box, items, vertical } = drag;
      if (!drag.active) {
        if (Math.abs(vertical ? e.clientY - drag.y0 : e.clientX - drag.x0) < 5) return;
        drag.active = true; drag.geo = items.map(geometry);
        drag.centres = drag.geo.map(g => vertical ? g.y + g.h / 2 : g.x + g.w / 2);
        box.classList.remove('ind-moving-x', 'ind-moving-y'); box.classList.add('ind-drag');
        getSelection() && getSelection().removeAllRanges();
      }
      e.preventDefault();
      const r = box.getBoundingClientRect(), geo = drag.geo, centres = drag.centres;
      const p = vertical ? e.clientY - r.top - box.clientTop : e.clientX - r.left - box.clientLeft;
      const c = Math.min(Math.max(p, centres[0]), centres[centres.length - 1]);
      let i = 0; while (i < centres.length - 2 && c > centres[i + 1]) i++;
      const f = (c - centres[i]) / (centres[i + 1] - centres[i] || 1), a = geo[i], b = geo[i + 1];
      const mix = k => a[k] + (b[k] - a[k]) * f, w = mix('w'), h = mix('h');
      box.style.setProperty('--ind-w', w + 'px'); box.style.setProperty('--ind-h', h + 'px');
      box.style.setProperty('--ind-x', (vertical ? mix('x') : c - w / 2) + 'px');
      box.style.setProperty('--ind-y', (vertical ? c - h / 2 : mix('y')) + 'px');
      const now = performance.now();
      if (drag.t) drag.v = drag.v * .6 + (c - drag.c) / Math.max(8, now - drag.t) * .4;
      drag.c = c; drag.t = now;
      const k = reduced() ? 0 : Math.min(Math.abs(drag.v) * .1, .12);
      box.style.setProperty('--ind-along', 1 + k); box.style.setProperty('--ind-across', 1 - k * .5);
    });
    const endDrag = e => {
      if (!drag || e.pointerId !== drag.id) return;
      const { box, items, active, centres, c } = drag; drag = null;
      if (!active) return;
      box.classList.remove('ind-drag'); box.style.removeProperty('--ind-along'); box.style.removeProperty('--ind-across');
      let n = 0; centres.forEach((v, j) => { if (Math.abs(v - c) < Math.abs(centres[n] - c)) n = j; });
      const target = items[n]; swallowClick = true;
      setTimeout(() => {
        swallowClick = false;
        if (!target.matches('.on, [aria-pressed="true"], .selected')) target.click();
        FG.syncIndicators();
      });
    };
    document.addEventListener('pointerup', endDrag);
    document.addEventListener('pointercancel', endDrag);
    document.addEventListener('click', e => { if (swallowClick) { e.stopPropagation(); e.preventDefault(); } }, true);
  }

  /* ---------- 启动 ---------- */
  function boot() {
    mountWallpaper();
    if (LENS) {
      defs = document.createElementNS(NS, 'svg');
      defs.setAttribute('width', '0'); defs.setAttribute('height', '0'); defs.setAttribute('aria-hidden', 'true');
      defs.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
      document.body.append(defs);
      ro = new ResizeObserver(entries => entries.forEach(en => { if (!en.target.hasAttribute('data-indicator')) updateLens(en.target); }));
    }
    scanGlass(); scanIndicators(); wireDrag();
    new MutationObserver(() => { scanGlass(); scanIndicators(); }).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', rebuildLenses);
    FG.on('change', () => { scanGlass(); rebuildLenses(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();