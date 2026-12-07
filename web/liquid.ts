/* 晶液 Liquid · 行为层（壁纸 / 折射 lens / 水滴指示器 / 外观持久化）
 * 迁移自 BloraDesign3-ARCHIVE/themes/skins/liquid/liquid.js，按 INTEGRATION.md 合同
 * 只迁变量与规则、适配本产品既有 class，不复制档案产品 class。
 *  · 壁纸：产品「青灰」构图的内联 SVG，颜色由配色表达（换配色只换颜色，不换形状）。
 *  · 折射：逐元素 SVG 位移图作为 backdrop-filter；仅 Chromium 渲染 url() 滤镜，
 *    其它引擎保留 blora.css 的模糊兜底。
 *  · 水滴指示器：选中胶囊沿行程方向拉伸，拖动时跟随指针并在释放时落到最近条目。
 * SPDX-License-Identifier: GPL-3.0-or-later */

const ROOT = document.documentElement;
const NS = 'http://www.w3.org/2000/svg';
// SVG 位移折射在 Windows 版 Chromium/Electron 上会把位移贴图本身渲染出来（侧栏、顶栏变成饱和蓝），
// 大屏客户端与 Windows 浏览器一律退回模糊玻璃。
const LENS = /Chrome\/\d/.test(navigator.userAgent) && !/Firefox\//.test(navigator.userAgent)
  && !/Windows/.test(navigator.userAgent) && !(window as { fivegDesktop?: unknown }).fivegDesktop;

/* ============================ 外观持久化 ============================ */
export type Theme = 'system' | 'light' | 'dark';
export type Palette = 'mineral' | 'ice' | 'sand' | 'sage' | 'iris' | 'rose';
export interface Appearance { theme: Theme; palette: Palette; reduceMotion: boolean }
export const PALETTES: { value: Palette; label: string }[] = [
  { value: 'mineral', label: '青灰（默认）' }, { value: 'ice', label: '冰蓝' }, { value: 'sand', label: '暖砂' },
  { value: 'sage', label: '苔绿' }, { value: 'iris', label: '雾紫' }, { value: 'rose', label: '烟粉' },
];
const KEY = 'fiveg.appearance';
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const reducedQuery = matchMedia('(prefers-reduced-motion: reduce)');
let state: Appearance = { theme: 'system', palette: 'mineral', reduceMotion: false };
const subs = new Set<(a: Appearance) => void>();

function load(): Appearance {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const v = JSON.parse(raw) as Partial<Appearance>;
      return {
        theme: v.theme === 'light' || v.theme === 'dark' ? v.theme : 'system',
        palette: PALETTES.some(p => p.value === v.palette) ? v.palette as Palette : 'mineral',
        reduceMotion: Boolean(v.reduceMotion),
      };
    }
  } catch { /* 隐私模式忽略 */ }
  return { theme: 'system', palette: 'mineral', reduceMotion: false };
}
export const resolvedTheme = (): 'light' | 'dark' => state.theme === 'system' ? (darkQuery.matches ? 'dark' : 'light') : state.theme;
export const getAppearance = (): Appearance => ({ ...state });
export function onAppearance(fn: (a: Appearance) => void): () => void { subs.add(fn); return () => { subs.delete(fn); }; }
function apply(): void {
  ROOT.dataset.theme = resolvedTheme();
  ROOT.dataset.palette = state.palette;
  ROOT.dataset.reduceMotion = String(state.reduceMotion || reducedQuery.matches);
  subs.forEach(fn => fn(getAppearance()));
  rebuildLenses();
}
export function setAppearance(patch: Partial<Appearance>): void {
  state = { ...state, ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* 忽略 */ }
  apply();
}
export function initAppearance(): void {
  state = load();
  apply();
  darkQuery.addEventListener('change', () => { if (state.theme === 'system') apply(); });
  reducedQuery.addEventListener('change', () => apply());
}
const reduced = (): boolean => state.reduceMotion || reducedQuery.matches;

/* ============================ 壁纸 ============================ */
const WALLPAPER = `<svg viewBox="0 0 1800 1200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
  <rect width="1800" height="1200" class="wp-bg"/>
  <path class="wp-1" d="M-180-100H1120C997 91 844 230 613 332L-180 686Z"/>
  <path class="wp-2" d="M-160 1200V884L514 545C835 384 1021 191 1120-100H1287C1207 255 1008 475 666 664L-160 1121Z"/>
  <path class="wp-3" d="M-160 1200V1121L666 664C998 480 1203 260 1287-100H1370C1310 272 1112 537 765 743L-20 1200Z"/>
  <path class="wp-4" d="M-160 1200H-20L765 743C1061 567 1246 347 1332 68C1283 398 1080 666 790 850L237 1200Z"/>
  <path class="wp-5" d="M237 1200 790 850C983 727 1138 566 1236 374C1170 601 1012 792 817 926L419 1200Z"/>
  <path class="wp-6" d="M1800 1200H885C1027 1098 1168 992 1311 909C1477 813 1644 774 1800 779Z"/>
</svg>`;
function mountWallpaper(): void {
  if (document.querySelector('.wallpaper')) return;
  const wall = document.createElement('div');
  wall.className = 'wallpaper';
  wall.setAttribute('aria-hidden', 'true');
  wall.innerHTML = WALLPAPER;
  document.body.prepend(wall);
}

/* ============================ 折射 lens 引擎 ============================ */
interface Profile { bezel: number; depth: number; blur: number; sat: number; bright: number; disp: number[] | null; res: number }
const PROFILES: Record<string, Profile> = {
  window: { bezel: 28, depth: 28, blur: 3, sat: 1.8, bright: 1.02, disp: [1, 1.07, 1.14], res: .5 },
  capsule: { bezel: 16, depth: 16, blur: 1.4, sat: 1.9, bright: 1.03, disp: [1, 1.07, 1.14], res: 1 },
  dock: { bezel: 16, depth: 14, blur: 1.4, sat: 2, bright: 1.04, disp: [1, 1.07, 1.14], res: 1 },
  menu: { bezel: 16, depth: 16, blur: 3, sat: 2, bright: 1.03, disp: [1, 1.07, 1.14], res: 1 },
  panel: { bezel: 26, depth: 24, blur: 3, sat: 1.9, bright: 1.02, disp: [1, 1.07, 1.14], res: .5 },
  rim: { bezel: 7, depth: 3, blur: 0, sat: 1.3, bright: 1.03, disp: null, res: 1 },
};
const TARGETS: [string, string][] = [
  ['.sidebar', 'window'], ['.topbar', 'capsule'], ['.local-head', 'capsule'],
  ['.account-pop', 'menu'], ['.presentation-tools', 'dock'],
];
const maps = new Map<string, string>();
let serial = 0;
let defs: SVGSVGElement | null = null;
interface Lens { filter: SVGFilterElement; profile: string; key: string }
const lenses = new Map<Element, Lens>();
let resizeObserver: ResizeObserver | null = null;

function displacementMap(w: number, h: number, r: number, bezel: number, res: number): string {
  const key = [w, h, r, bezel, res].join('|');
  const cached = maps.get(key);
  if (cached) return cached;
  const W = Math.max(2, Math.round(w * res)), H = Math.max(2, Math.round(h * res));
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  const img = ctx.createImageData(W, H), d = img.data;
  const hw = w / 2, hh = h / 2, rr = Math.min(r, hw, hh);
  for (let y = 0; y < H; y++) {
    const py = (y + .5) / res - hh, ay = Math.abs(py), sy = py < 0 ? -1 : 1;
    for (let x = 0; x < W; x++) {
      const px = (x + .5) / res - hw, ax = Math.abs(px), sx = px < 0 ? -1 : 1;
      const qx = ax - (hw - rr), qy = ay - (hh - rr);
      let dist: number, nx: number, ny: number;
      if (qx > 0 && qy > 0) { const L = Math.hypot(qx, qy) || 1; dist = rr - L; nx = qx / L; ny = qy / L; }
      else if (qx > qy) { dist = rr - qx; nx = 1; ny = 0; }
      else { dist = rr - qy; nx = 0; ny = 1; }
      let t = 1 - dist / bezel;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const m = Math.pow(t, 1.6);
      const i = (y * W + x) * 4;
      d[i] = 128 - sx * nx * m * 127;
      d[i + 1] = 128 - sy * ny * m * 127;
      d[i + 2] = 128; d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const url = c.toDataURL();
  maps.set(key, url);
  return url;
}
function filterMarkup(url: string, w: number, h: number, p: Profile): string {
  const disp = (k: number, out: string) => `<feDisplacementMap in="blur" in2="map" scale="${(2 * p.depth * k).toFixed(2)}" xChannelSelector="R" yChannelSelector="G" result="${out}"/>`;
  const only = (inp: string, row: string, out: string) => `<feColorMatrix in="${inp}" type="matrix" values="${row}" result="${out}"/>`;
  const body = !p.disp ? disp(1, 'disp') : disp(p.disp[0], 'dr') + disp(p.disp[1], 'dg') + disp(p.disp[2], 'db')
    + only('dr', '1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0', 'r') + only('dg', '0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0', 'g') + only('db', '0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 1 0', 'b')
    + '<feBlend in="r" in2="g" mode="screen" result="rg"/><feBlend in="rg" in2="b" mode="screen" result="disp"/>';
  return `<feGaussianBlur in="SourceGraphic" stdDeviation="${p.blur}" edgeMode="duplicate" result="blur"/>
    <feImage href="${url}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>
    ${body}
    <feColorMatrix in="disp" type="saturate" values="${p.sat}" result="sat"/>
    <feComponentTransfer in="sat"><feFuncR type="linear" slope="${p.bright}"/><feFuncG type="linear" slope="${p.bright}"/><feFuncB type="linear" slope="${p.bright}"/></feComponentTransfer>`;
}
function updateLens(el: Element): void {
  const lens = lenses.get(el);
  if (!lens) return;
  if (!el.isConnected) { lens.filter.remove(); lenses.delete(el); return; }
  const html = el as HTMLElement;
  const w = html.offsetWidth, h = html.offsetHeight;
  if (!w || !h) return;
  const r = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, w / 2, h / 2);
  const p = PROFILES[lens.profile];
  const dark = ROOT.dataset.theme === 'dark';
  const key = [w, h, r, dark].join('|');
  if (lens.key === key) return;
  lens.key = key;
  const prof = dark ? { ...p, bright: p.bright * .8 } : p;
  lens.filter.setAttribute('width', String(w));
  lens.filter.setAttribute('height', String(h));
  lens.filter.innerHTML = filterMarkup(displacementMap(w, h, Math.round(r), Math.min(p.bezel, w / 2, h / 2), p.res), w, h, prof);
  html.style.setProperty('--lens', `url(#${lens.filter.id})`);
}
function register(el: Element, profile: string): void {
  if (!LENS || lenses.has(el) || !defs) return;
  const filter = document.createElementNS(NS, 'filter') as SVGFilterElement;
  filter.id = 'liquid-lens-' + (++serial);
  const attrs: Record<string, string | number> = { x: 0, y: 0, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' };
  for (const [k, v] of Object.entries(attrs)) filter.setAttribute(k, String(v));
  defs.append(filter);
  lenses.set(el, { filter, profile, key: '' });
  resizeObserver?.observe(el);
  updateLens(el);
}
function scanGlass(): void {
  if (!LENS) return;
  for (const [sel, profile] of TARGETS) document.querySelectorAll(sel).forEach(el => register(el, profile));
}
function rebuildLenses(): void { lenses.forEach((_, el) => { const l = lenses.get(el); if (l) l.key = ''; updateLens(el); }); }

/* ============================ 水滴指示器 ============================ */
const IND_CONTAINERS = '.sidebar nav, .tabs, .toolbar-actions, .ink-modes, .bubble-choice, .seg';
const last = new WeakMap<Element, { x: number; y: number }>();
const timers = new WeakMap<Element, { move?: number; bloom?: number }>();
function syncIndicator(box: Element): void {
  let ind = box.querySelector(':scope > .indicator') as HTMLElement | null;
  if (!ind) { ind = document.createElement('span'); ind.className = 'indicator'; ind.setAttribute('aria-hidden', 'true'); box.prepend(ind); }
  const sel = box.querySelector(':scope > button.current, :scope > button.selected, :scope > button.on') as HTMLElement | null;
  if (!sel || !sel.offsetWidth) { ind.style.setProperty('--ind-o', '0'); return; }
  ind.style.setProperty('--ind-x', sel.offsetLeft + 'px');
  ind.style.setProperty('--ind-y', sel.offsetTop + 'px');
  ind.style.setProperty('--ind-w', sel.offsetWidth + 'px');
  ind.style.setProperty('--ind-h', sel.offsetHeight + 'px');
  ind.style.setProperty('--ind-o', '1');
  box.setAttribute('data-ind-ready', '');
}
function syncAllIndicators(): void { document.querySelectorAll(IND_CONTAINERS).forEach(syncIndicator); }
function watchIndicator(box: Element): void {
  if (box.hasAttribute('data-indicator')) return;
  box.setAttribute('data-indicator', '');
  const vertical = box.matches('.sidebar nav');
  (box as HTMLElement).style.touchAction = vertical ? 'pan-x' : 'pan-y';
  const rim = document.createElement('span');
  rim.className = 'ind-rim';
  rim.setAttribute('aria-hidden', 'true');
  box.append(rim);
  register(rim, 'rim');
  last.set(box, { x: parseFloat((box as HTMLElement).style.getPropertyValue('--ind-x')) || 0, y: parseFloat((box as HTMLElement).style.getPropertyValue('--ind-y')) || 0 });
  syncIndicator(box);
  const mo = new MutationObserver(records => {
    for (const r of records) {
      if (r.type === 'attributes' && r.attributeName === 'style') { travel(box); }
      else { syncIndicator(box); }
    }
  });
  mo.observe(box, { attributes: true, attributeFilter: ['style'], childList: true, subtree: true, characterData: true });
  // 子按钮 class 变化（选中切换）也要重算几何
  const mo2 = new MutationObserver(() => syncIndicator(box));
  mo2.observe(box, { attributes: true, attributeFilter: ['class'], subtree: true });
  indicatorObservers.push(mo, mo2);
  resizeObserver?.observe(box);
}
const indicatorObservers: MutationObserver[] = [];
function travel(box: Element): void {
  const html = box as HTMLElement;
  const x = parseFloat(html.style.getPropertyValue('--ind-x')) || 0, y = parseFloat(html.style.getPropertyValue('--ind-y')) || 0;
  const prev = last.get(box);
  last.set(box, { x, y });
  if (!prev || !box.hasAttribute('data-ind-ready') || reduced() || box.classList.contains('ind-drag')) return;
  const dx = x - prev.x, dy = y - prev.y;
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
  box.classList.remove('ind-moving-x', 'ind-moving-y');
  void html.offsetWidth;
  box.classList.add(Math.abs(dx) >= Math.abs(dy) ? 'ind-moving-x' : 'ind-moving-y');
  const t = timers.get(box) || {};
  clearTimeout(t.move);
  t.move = window.setTimeout(() => box.classList.remove('ind-moving-x', 'ind-moving-y'), 210);
  box.classList.add('ind-bloom');
  clearTimeout(t.bloom);
  t.bloom = window.setTimeout(() => box.classList.remove('ind-bloom'), 360);
  timers.set(box, t);
}
function scanIndicators(): void { document.querySelectorAll(IND_CONTAINERS).forEach(watchIndicator); syncAllIndicators(); }

/* 拖动水滴：按住条目拖动，水滴跟随指针、随速度拉伸，释放落到最近条目并选中；普通点击仍只是选中。 */
interface Drag { box: Element; items: HTMLElement[]; id: number; x0: number; y0: number; vertical: boolean; active: boolean; v: number; geo?: { x: number; y: number; w: number; h: number }[]; centres?: number[]; c?: number; t?: number }
let drag: Drag | null = null;
let swallowClick = false;
const geometry = (el: HTMLElement) => ({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
function wireDrag(): void {
  document.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const target = e.target as Element | null;
    const box = target?.closest('[data-indicator]');
    if (!box || !target) return;
    const items = Array.from(box.querySelectorAll(':scope > button')) as HTMLElement[];
    const visible = items.filter(el => el.offsetWidth);
    if (visible.length < 2 || !visible.some(el => el.contains(target))) return;
    drag = { box, items: visible, id: e.pointerId, x0: e.clientX, y0: e.clientY, vertical: box.matches('.sidebar nav'), active: false, v: 0 };
  });
  document.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const { box, items, vertical } = drag;
    const html = box as HTMLElement;
    if (!drag.active) {
      if (Math.abs(vertical ? e.clientY - drag.y0 : e.clientX - drag.x0) < 5) return;
      drag.active = true;
      drag.geo = items.map(geometry);
      drag.centres = drag.geo.map(g => vertical ? g.y + g.h / 2 : g.x + g.w / 2);
      box.classList.remove('ind-moving-x', 'ind-moving-y');
      box.classList.add('ind-drag');
      getSelection()?.removeAllRanges();
    }
    e.preventDefault();
    const r = box.getBoundingClientRect();
    const geo = drag.geo!, centres = drag.centres!;
    const p = vertical ? e.clientY - r.top - box.clientTop : e.clientX - r.left - box.clientLeft;
    const c = Math.min(Math.max(p, centres[0]), centres[centres.length - 1]);
    let i = 0;
    while (i < centres.length - 2 && c > centres[i + 1]) i++;
    const f = (c - centres[i]) / (centres[i + 1] - centres[i] || 1), a = geo[i], b = geo[i + 1];
    const mix = (k: 'x' | 'y' | 'w' | 'h') => a[k] + (b[k] - a[k]) * f;
    const w = mix('w'), h = mix('h');
    html.style.setProperty('--ind-w', w + 'px');
    html.style.setProperty('--ind-h', h + 'px');
    html.style.setProperty('--ind-x', (vertical ? mix('x') : c - w / 2) + 'px');
    html.style.setProperty('--ind-y', (vertical ? c - h / 2 : mix('y')) + 'px');
    const now = performance.now();
    if (drag.t) drag.v = drag.v * .6 + (c - (drag.c ?? c)) / Math.max(8, now - drag.t) * .4;
    drag.c = c; drag.t = now;
    const k = reduced() ? 0 : Math.min(Math.abs(drag.v) * .1, .12);
    html.style.setProperty('--ind-along', String(1 + k));
    html.style.setProperty('--ind-across', String(1 - k * .5));
  });
  const endDrag = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { box, items, active, centres, c } = drag;
    drag = null;
    if (!active || !centres || c == null) return;
    const html = box as HTMLElement;
    box.classList.remove('ind-drag');
    html.style.removeProperty('--ind-along');
    html.style.removeProperty('--ind-across');
    let n = 0;
    centres.forEach((v, j) => { if (Math.abs(v - c) < Math.abs(centres[n] - c)) n = j; });
    const target = items[n];
    swallowClick = true;
    setTimeout(() => {
      swallowClick = false;
      if (!target.matches('.selected, .current, .on')) target.click();
      syncAllIndicators();
    });
  };
  document.addEventListener('pointerup', endDrag);
  document.addEventListener('pointercancel', endDrag);
  document.addEventListener('click', e => { if (swallowClick) { e.stopPropagation(); e.preventDefault(); } }, true);
}

/* ============================ 启动 ============================ */
let started = false;
export function initLiquid(): void {
  if (started) return;
  started = true;
  initAppearance();
  mountWallpaper();
  if (LENS) {
    defs = document.createElementNS(NS, 'svg') as SVGSVGElement;
    defs.setAttribute('width', '0'); defs.setAttribute('height', '0'); defs.setAttribute('aria-hidden', 'true');
    defs.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
    document.body.append(defs);
    resizeObserver = new ResizeObserver(entries => entries.forEach(en => {
      if (en.target.hasAttribute('data-indicator')) syncIndicator(en.target);
      else updateLens(en.target);
    }));
  }
  scanGlass();
  scanIndicators();
  wireDrag();
  // React 会动态增删玻璃面与分段控件：扫描新出现的元素
  const mo = new MutationObserver(() => { scanGlass(); scanIndicators(); });
  mo.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('resize', () => { syncAllIndicators(); rebuildLenses(); });
}