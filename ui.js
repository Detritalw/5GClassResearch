// SPDX-License-Identifier: GPL-3.0-or-later
// Blora layout and Coral theme adapted from Blora Agent contributors (2026).
// Sources and license details: THIRD_PARTY_NOTICES.md.
'use strict';

const themes = {
  dark: { bg: '17161c', raised: '2c2931', select: '3a363f', fg: 'f8f2f4', dim: 'a1979d', muted: '786f75', accent: 'd18a94', good: '86a399', amber: 'bba27b', border: '413c41' },
  light: { bg: 'faf7f8', raised: 'f4ecee', select: 'e9dee1', fg: '303143', dim: '555565', muted: '74717c', accent: '9f5964', good: '5b756b', amber: '806c4f', border: 'd9d2d6' },
};

function charWidth(char) {
  if (/\p{Mark}/u.test(char)) return 0;
  const code = char.codePointAt(0);
  return code >= 0x1100 && (code <= 0x115f || (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) || (code >= 0xff01 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) || code >= 0x1f300) ? 2 : 1;
}

function clip(text, width) {
  let result = '', used = 0;
  for (const char of String(text).replace(/[\x00-\x1f\x7f-\x9f]/g, '')) {
    used += charWidth(char);
    if (used > width) break;
    result += char;
  }
  return result;
}

const textWidth = text => [...text].reduce((sum, char) => sum + charWidth(char), 0);
function wrapTerminalLine(line, width) {
  const segments = [];
  let current = '', used = 0;
  for (const char of line.replace(/[\x00-\x1f\x7f-\x9f]/g, '')) {
    const size = charWidth(char);
    if (used + size > width) { segments.push(current); current = ''; used = 0; }
    current += char;
    used += size;
  }
  if (current) segments.push(current);
  return segments;
}
const signed = value => value >= 0 ? `+${value}` : String(value);

class Canvas {
  constructor(width, height, theme) {
    this.width = Math.max(1, width - 1); // Leave the last column free to avoid terminal autowrap.
    this.height = Math.max(1, height - 1);
    this.theme = theme;
    this.cells = Array.from({ length: this.height }, () => Array.from({ length: this.width }, () => ({ char: ' ', fg: theme.fg, bg: theme.bg, bold: false })));
  }

  fill(x, y, width, height, bg) {
    for (let row = Math.max(0, y); row < Math.min(this.height, y + height); row++) {
      // Erase both halves when an overlay intersects a full-width glyph.
      if (x > 0 && x < this.width && this.cells[row][x].char === '') this.cells[row][x - 1].char = ' ';
      const end = Math.min(this.width, x + width);
      if (end > 0 && end < this.width && this.cells[row][end].char === '') this.cells[row][end].char = ' ';
      for (let col = Math.max(0, x); col < end; col++) this.cells[row][col] = { char: ' ', fg: this.theme.fg, bg, bold: false };
    }
  }

  text(x, y, text, fg = this.theme.fg, bg = null, bold = false, maxWidth = this.width - x) {
    if (y < 0 || y >= this.height) return;
    let col = x;
    for (const char of clip(text, Math.min(maxWidth, this.width - x))) {
      const size = charWidth(char);
      if (!size) continue;
      if (col >= 0 && col + size <= this.width) {
        const color = bg || this.cells[y][col].bg;
        this.cells[y][col] = { char, fg, bg: color, bold };
        if (size === 2) this.cells[y][col + 1] = { char: '', fg, bg: color, bold };
      }
      col += size;
    }
  }

  box(x, y, width, height, title) {
    this.fill(x, y, width, height, this.theme.bg);
    this.text(x, y, `╭${'─'.repeat(width - 2)}╮`, this.theme.border);
    this.text(x, y + height - 1, `╰${'─'.repeat(width - 2)}╯`, this.theme.border);
    for (let row = y + 1; row < y + height - 1; row++) {
      this.text(x, row, '│', this.theme.border);
      this.text(x + width - 1, row, '│', this.theme.border);
    }
    this.text(x + 2, y + 1, `● ● ●   ${title}`, this.theme.accent, null, true, width - 4);
  }

  output() {
    const rgb = (hex, bg) => `\x1b[${bg ? 48 : 38};2;${parseInt(hex.slice(0, 2), 16)};${parseInt(hex.slice(2, 4), 16)};${parseInt(hex.slice(4, 6), 16)}m`;
    return this.cells.map(row => {
      let out = '', previous = '';
      for (const cell of row) {
        if (!cell.char) continue;
        const style = `${cell.fg}/${cell.bg}/${cell.bold}`;
        if (style !== previous) {
          out += `\x1b[${cell.bold ? 1 : 22}m${rgb(cell.fg, false)}${rgb(cell.bg, true)}`;
          previous = style;
        }
        out += cell.char;
      }
      return `${out}\x1b[0m`;
    }).join('\r\n');
  }
}

// Shared left navigation: business tabs live in the fixed sidebar on every page.
function drawSidebar(app, canvas, t, tools, height) {
  canvas.fill(0, 0, 28, height - 1, t.raised);
  for (let y = 0; y < height - 1; y++) canvas.text(27, y, '│', t.border);
  canvas.text(3, 1, '✦ 5G 课堂', t.accent, null, true);
  const navTabs = app.live ? [
    ['score', '学生评分'], ['classes', '班级/学生'], ['evaluation', '综合评价'],
    ['classroom', '上课'], ['browse', '教学资源'], ['study', '学情分析'], ['notice', app.noticeBadge ? `通知 (${app.noticeBadge})` : '通知'], ['history', '评分记录'], ['workspace', 'API 工作台'],
  ] : [['score', '学生评分'], ['history', '评分记录']];
  let navY = 3;
  // 20 行是各页最低高度，侧栏共 9 个业务入口，默认排布会与班级/学科区重叠。
  // 高度不足以放下完整区块时，上移入口并压缩班级/学科列表，保证每个入口都可点击。
  const compact = height < 28;
  if (compact) navY = 2;
  for (const [id, label] of navTabs) {
    const active = (id === 'score' && app.page === 'score' && !app.history) ||
      (id === 'history' && app.page === 'score' && app.history) ||
      (id === 'classes' && app.page === 'features' && (app.featurePage === 'classes' || app.featurePage === 'students')) ||
      (id === 'evaluation' && app.page === 'features' && app.featurePage === 'evaluation') ||
      (id === 'classroom' && app.page === 'features' && app.featurePage === 'classroom') ||
      (id === 'browse' && app.page === 'browse') ||
      (id === 'study' && app.page === 'browse' && app.browsePage === 'study') ||
      (id === 'notice' && app.page === 'notice') ||
      (id === 'workspace' && app.page === 'workspace');
    if (active) canvas.fill(1, navY, 25, 1, t.select);
    canvas.text(2, navY, clip(`${active ? '›' : ' '} ${label}`, 23), active ? t.accent : t.dim, null, active);
    tools.hit(1, navY, 25, 'main-tab', id);
    navY += 1;
  }
  const classLabelY = compact ? navY : navY + 1;
  canvas.text(3, classLabelY, '班级 ›  [c 切换]', t.muted);
  const classY = classLabelY + 1;
  const classRows = compact
    ? 1
    : Math.max(1, Math.min(3, Math.floor((height - classY - 8) / 2)));
  const classStart = Math.max(0, app.classIndex - classRows + 1);
  [...app.store.classes.keys()].slice(classStart, classStart + classRows).forEach((name, visible) => {
    const index = classStart + visible, active = index === app.classIndex;
    if (active) canvas.fill(1, classY + visible, 25, 1, t.select);
    canvas.text(2, classY + visible, clip(`${active ? '›' : ' '} ${name}`, 23), active ? t.accent : t.dim, null, active);
    tools.hit(1, classY + visible, 25, 'class', index);
  });
  app.classRegion = { x: 0, y: classY, w: 27, h: classRows };
  const subjectY = classY + classRows + 1;
  canvas.text(3, subjectY, '学科 ›  [Tab 切换]', t.muted);
  const subjectRows = Math.max(1, height - subjectY - 5);
  const subjectStart = Math.max(0, app.subjectIndex - subjectRows + 1);
  app.store.subjects.slice(subjectStart, subjectStart + subjectRows).forEach((name, visible) => {
    const index = subjectStart + visible;
    canvas.text(3, subjectY + 1 + visible, clip(`${index === app.subjectIndex ? '›' : ' '} ${name}`, 22), index === app.subjectIndex ? t.accent : t.dim);
    tools.hit(1, subjectY + 1 + visible, 25, 'subject', index);
  });
  app.subjectRegion = { x: 0, y: subjectY + 1, w: 27, h: subjectRows };
  tools.button(3, height - 4, '◐ 主题  [t 切换]', 'key', 't');
  canvas.text(3, height - 3, app.live ? `● ${app.store.user}` : '○ 测试模式', t.muted);
  if (app.live) {
    canvas.text(3, height - 2, '⇄ 账号  [U 切换]', t.muted);
    tools.hit(3, height - 2, 18, 'account-open');
  }
}

function contentTools(app, canvas, t) {
  return {
    hit: (x, y, w, action, data) => app.hits.push({ x, y, w, h: 1, action, data }),
    button: (x, y, text, action, data) => {
      const shown = clip(text, canvas.width - x - 1);
      canvas.text(x, y, shown, t.accent);
      app.hits.push({ x, y, w: textWidth(shown), h: 1, action, data });
    },
  };
}

function renderWorkspace(app, width = 100, height = 30) {
  app.hits = [];
  app.classRegion = null;
  app.subjectRegion = null;
  const t = themes[app.theme], canvas = new Canvas(width, height, t);
  if (width < 64 || height < 20) { canvas.text(1, 0, '请将终端放大至至少 64 列 × 20 行；按 q 退出。', t.accent); return canvas.output(); }
  const sidebar = width >= 100 ? 28 : 0, x = sidebar + 2;
  if (sidebar) drawSidebar(app, canvas, t, contentTools(app, canvas, t), height);
  const entries = require('./api-catalog.json').entries;
  if (app.catalogDetail) {
    const { entry, treatment } = app.catalogDetail;
    const contentWidth = canvas.width - x - 2;
    canvas.text(x, 1, '5G 高效课堂 / 接口功能对应', t.accent, null, true);
    canvas.text(x, 2, `${entry.module} · ${entry.id} · ${treatment.statusLabel}`, t.muted);
    const lines = [
      `路由：${entry.template}`,
      `方法 / 风险 / 域：${entry.methods?.join('/') || '未知'} · ${entry.risk || '未知'} · ${entry.origin || '未知'}`,
      `处置：${treatment.action}`,
      `功能对应：${entry.coverage?.reason || '目录尚未记录覆盖理由'}`,
    ];
    if (treatment.status === 'blocked') {
      lines.push(`阻断原因：${treatment.blockingReason}`);
      lines.push(`解除条件：${treatment.neededEvidence}`);
    } else if (treatment.executable) {
      lines.push('可执行操作：按 x 发起已核验的无参数只读请求；Enter 返回目录');
    } else {
      lines.push('说明：请从对应业务页面操作；工作台不绕过参数、确认或响应校验。');
    }
    const wrapped = lines.flatMap(line => wrapTerminalLine(line, contentWidth));
    wrapped.slice(0, Math.max(1, height - 8)).forEach((line, i) => canvas.text(x, 5 + i, line, i < 3 ? t.fg : t.dim));
    canvas.text(x, height - 3, app.message, treatment.status === 'blocked' ? t.amber : t.good);
    canvas.text(x, height - 1, 'Enter / Esc 返回 · x 仅执行已核验只读接口', t.muted);
    drawAccountPicker(app, canvas, t, width);
    return canvas.output();
  }
  const rows = Math.max(1, height - 11), start = Math.max(0, Math.min(app.catalogIndex - Math.floor(rows / 2), entries.length - rows));
  canvas.text(x, 1, '5G 高效课堂 / API 工作台', t.accent, null, true);
  canvas.text(x, 2, '每条接口均有处置说明；Enter 查看功能对应，x 执行已核验只读查询。', t.dim);
  canvas.text(x, 3, `接口定义 ${entries.length} 项 · 当前选中 ${app.catalogIndex + 1}/${entries.length}`, t.muted);
  canvas.text(x, 5, '↑↓ / j k 选择 · Enter 功能对应 · x 已核验只读 · y 固定字典 · Esc 返回', t.dim);
  entries.slice(start, start + rows).forEach((e, i) => {
    const idx = start + i, active = idx === app.catalogIndex, treatment = require('./api').catalogTreatment(e);
    const line = `${active ? '›' : ' '} ${treatment.executable ? '可查询' : treatment.statusLabel} ${e.module}  ${e.id}  ${e.template}`;
    canvas.text(x, 7 + i, clip(line, width - x - 3), active ? t.accent : treatment.executable ? t.fg : t.muted, null, active);
  });
  canvas.text(x, height - 3, app.message, t.good);
  if (app.catalogResult) canvas.text(x, height - 2, `结果：${clip(app.catalogResult.replace(/\\s+/g, ' '), width - x - 8)}`, t.dim);
  canvas.text(x, height - 1, '接口参数和调用证据：docs/全量接口目录.md · api-catalog.json', t.muted);
  drawAccountPicker(app, canvas, t, width);
  return canvas.output();
}

function renderNotice(app, width = 100, height = 30) {
  app.hits = [];
  app.classRegion = null;
  app.subjectRegion = null;
  const t = themes[app.theme], canvas = new Canvas(width, height, t);
  if (width < 64 || height < 20) { canvas.text(1, 0, '请将终端放大至至少 64 列 × 20 行；按 q 退出。', t.accent); return canvas.output(); }
  const sidebar = width >= 100 ? 28 : 0;
  const tools = contentTools(app, canvas, t);
  if (sidebar) drawSidebar(app, canvas, t, tools, height);
  const x = sidebar + 2, contentWidth = canvas.width - x - 2;
  const tabs = app.noticeTabs();
  const activeTab = tabs.find(tab => tab.id === app.noticeType) || tabs[0] || { id: 1, title: '报错资源', unread: 0 };
  canvas.text(x, 1, '5G 高效课堂 / 站内通知', t.accent, null, true);
  canvas.text(x, 2, '未读 /msg/unread/ · 列表 /msg/all/ · 标已读会写服务端', t.dim);
  let tabX = x;
  if (!app.noticeDetail) tabs.forEach((tab, i) => {
    const label = `[${i + 1} ${tab.title}${tab.unread ? `(${tab.unread})` : ''}]`;
    if (tabX > x && tabX + textWidth(label) > x + contentWidth) return;
    const shownLabel = clip(label, Math.max(0, x + contentWidth - tabX));
    canvas.text(tabX, 4, shownLabel, tab.id === activeTab.id ? t.accent : t.dim, null, tab.id === activeTab.id);
    app.hits.push({ x: tabX, y: 4, w: textWidth(shownLabel), h: 1, action: 'notice-tab', data: tab.id });
    tabX += textWidth(label) + 2;
  });
  if (!app.noticeDetail) {
    canvas.text(width - 20, 3, '[r 刷新]', t.accent);
    app.hits.push({ x: width - 20, y: 3, w: 8, h: 1, action: 'notice-key', data: 'r' });
  }
  canvas.text(width - 12, 3, '[b 返回]', t.accent);
  app.hits.push({ x: width - 12, y: 3, w: 8, h: 1, action: 'notice-back' });
  if (app.noticeDetail) {
    const { row } = app.noticeDetail;
    canvas.text(x, 6, clip(`通知详情 · #${row.id} · ${app.noticeTabTitle(app.noticeType)}`, contentWidth), t.accent, null, true);
    const lines = [];
    if (app.noticeDetailRaw) {
      const sanitize = (value, key = '') => {
        if (/token|secret|authorization|credential|signature|password|session|cookie/i.test(key)) return '[已隐藏]';
        if (Array.isArray(value)) return value.map(item => sanitize(item));
        if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, sanitize(item, field)]));
        if (typeof value === 'string') {
          try { const url = new URL(value); if (url.protocol === 'http:' || url.protocol === 'https:') { url.username = ''; url.password = ''; url.search = ''; url.hash = ''; return url.toString(); } } catch {}
        }
        return value;
      };
      lines.push(...JSON.stringify(sanitize(row), null, 2).split('\n'));
    } else if (app.noticeType === 1) {
      if (row.subject) lines.push(`标题：${String(row.subject).replace(/<[^>]*>/g, '')}`);
      if (row.time) lines.push(`时间：${row.time}`);
      if (row.err_type !== undefined) lines.push(`报错类型：#${row.err_type}`);
      if (row.content) lines.push(`内容：${String(row.content).replace(/<[^>]*>/g, '')}`);
      if (row.sponsor_user) lines.push(`发起人：${row.sponsor_user}`);
    } else {
      if (row.name) lines.push(`名称：${row.name}`);
      if (row.add_time) lines.push(`时间：${row.add_time}`);
      if (row.q_num !== undefined) lines.push(`题目数量：${row.q_num} 道`);
      if (Array.isArray(row.correct_info)) lines.push(`批改情况：${row.correct_info[0] ?? '-'}/${row.correct_info[1] ?? '-'}`);
    }
    if (!lines.length) lines.push('接口未返回可展示字段');
    const wrappedLines = lines.flatMap(line => {
      const parts = [];
      let part = '', used = 0;
      for (const char of line) {
        const charSize = charWidth(char);
        if (used + charSize > contentWidth && part) { parts.push(part); part = ''; used = 0; }
        part += char;
        used += charSize;
      }
      parts.push(part);
      return parts;
    });
    const bodyHeight = Math.max(1, height - 16);
    const maxScroll = Math.max(0, wrappedLines.length - bodyHeight);
    app.noticeDetailScroll = Math.min(Math.max(0, app.noticeDetailScroll || 0), maxScroll);
    wrappedLines.slice(app.noticeDetailScroll, app.noticeDetailScroll + bodyHeight).forEach((line, i) => canvas.text(x, 8 + i, line, t.fg));
    if (maxScroll) canvas.text(x, height - 6, `↑↓ / j k 滚动 · ${app.noticeDetailScroll + 1}-${Math.min(wrappedLines.length, app.noticeDetailScroll + bodyHeight)}/${wrappedLines.length}`, t.dim);
    canvas.text(x, height - 5, 'v 原始字段 · Enter/r 标记已读（需确认）· Esc/b 返回列表', t.dim, null, false, contentWidth);
    canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
    drawConfirmDialog(app, canvas, t, width);
    drawAccountPicker(app, canvas, t, width);
    return canvas.output();
  }
  const rows = app.noticeRows;
  const meta = app.features?.msgMeta;
  const pages = Math.max(1, meta?.numPages || 1);
  canvas.text(x, 6, `共 ${meta?.count ?? rows.length} 条 · 未读 ${app.features?.msgUnreadTotal || 0} 条 · 第 ${app.noticePage}/${pages} 页`, t.dim, null, false, contentWidth);
  const visible = Math.max(1, height - 13);
  const start = Math.max(0, Math.min(app.noticeIndex - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
  rows.slice(start, start + visible).forEach((row, i) => {
    const idx = start + i, active = idx === app.noticeIndex;
    const text = app.noticeType === 1
      ? `${clip(String(row.subject || '').replace(/<[^>]*>/g, ''), Math.max(8, contentWidth - 42))}  ${row.time ? String(row.time).slice(5) : ''}  #${row.err_type ?? '-'}  ${clip(String(row.content || '').replace(/<[^>]*>/g, ''), 24)}`
      : `${clip(String(row.name || ''), Math.max(8, contentWidth - 40))}  ${row.add_time || ''}  ${row.q_num ?? '-'} 道  ${Array.isArray(row.correct_info) ? `${row.correct_info[0] ?? '-'}/${row.correct_info[1] ?? '-'}` : '-'}`;
    canvas.text(x, 8 + i, `${active ? '›' : ' '} ${text}`, active ? t.accent : t.fg, null, active, contentWidth);
    app.hits.push({ x, y: 8 + i, w: contentWidth, h: 1, action: 'notice-row', data: idx });
  });
  if (!rows.length) canvas.text(x, 8, app.busy ? '正在读取…' : '当前分组暂无通知', t.dim);
  canvas.text(x, height - 4, `↑↓ 选择 · Enter/v 详情 · ${tabs.map((tab, i) => `${i + 1} ${tab.title}`).join(' / ')} · a 全部已读`, t.dim, null, false, contentWidth);
  canvas.text(x, height - 3, `[ ] 翻页 · ${app.message}`, t.good, null, false, contentWidth);
  canvas.text(x, height - 2, '来源：HAR /msg/unread/ + 网页 header-section 的 MSG_ALL / MSG_READ', t.muted, null, false, contentWidth);
  canvas.text(x, height - 1, `Coral ${app.theme} · 站内通知 · U 切换账号`, t.muted);
  drawConfirmDialog(app, canvas, t, width);
  drawAccountPicker(app, canvas, t, width);
  return canvas.output();
}

function renderFeatures(app, width = 100, height = 30) {
  app.hits = [];
  app.classRegion = null;
  app.subjectRegion = null;
  const t = themes[app.theme], canvas = new Canvas(width, height, t);
  if (width < 64 || height < 20) { canvas.text(1, 0, '请将终端放大至至少 64 列 × 20 行；按 q 退出。', t.accent); return canvas.output(); }
  const sidebar = width >= 100 ? 28 : 0;
  const tools = contentTools(app, canvas, t);
  if (sidebar) drawSidebar(app, canvas, t, tools, height);
  const x = sidebar + 2, contentWidth = canvas.width - x - 2;
  const button = tools.button;
  if (app.featurePage === 'classroom' && app.classroomStudentMessages) {
    const view = app.classroomStudentMessages;
    const lines = [];
    for (const message of view.rows) {
      const role = { 2: '学生', 3: '助手' }[message.role] || '未知角色';
      lines.push(`${role} · ${message.time || '时间未知'} · 类型 ${Number.isFinite(message.type) ? message.type : '未知'} · 附件 ${message.imageCount}`);
      const content = message.content.replace(/<[^>]*>/g, '').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
      for (const paragraph of content.split('\n')) {
        let line = '', used = 0;
        for (const char of paragraph) {
          const size = charWidth(char);
          if (used + size > contentWidth) { lines.push(line); line = ''; used = 0; }
          line += char;
          used += size;
        }
        lines.push(line);
      }
      lines.push('');
    }
    const visible = height - 9;
    view.scroll = Math.min(view.scroll, Math.max(0, lines.length - visible));
    canvas.text(x, 1, '课堂学生对话 · 只读', t.accent, null, true);
    canvas.text(x, 2, `${view.student.stu_name || '当前学生'} · ${view.rows.length} 条消息`, t.dim);
    button(x, 4, '[b 返回名册]', 'classroom-message-key', 'b');
    button(x + 16, 4, '[r 刷新]', 'classroom-message-key', 'r');
    lines.slice(view.scroll, view.scroll + visible).forEach((line, index) => canvas.text(x, 6 + index, line, t.fg, null, false, contentWidth));
    if (!lines.length) canvas.text(x, 6, '暂无对话消息', t.dim);
    canvas.text(x, height - 3, '↑↓/jk 滚动 · 不下载附件', t.dim);
    return canvas.output();
  }
  const title = app.featureDetail ? '综合评价 / 评分明细' : ({ classes: '班级与学生', students: '班级与学生', evaluation: '综合评价', classroom: '上课' }[app.featurePage] || '业务工作台');
  canvas.text(x, 1, `5G 高效课堂 / ${title}`, t.accent, null, true);
  canvas.text(x, 2, app.live ? '生产数据来自教师账号授权 API · 写操作需逐项确认' : '测试数据模式 · 不连接生产业务 API', t.dim);
  let toolX = x;
  if (app.featurePage === 'evaluation') {
    button(toolX, 4, '[g 学生/小组]', 'feature-toggle');
    button(toolX + 16, 4, '[s 排序]', 'feature-key', 's');
    toolX += 34;
  }
  button(width - 20, 4, '[r 刷新]', 'feature-key', 'r');
  button(width - 12, 4, '[b 返回评分]', 'feature-back');
  app.featureTableRegion = { x, y: 9, w: contentWidth, h: height - 12 };
  let rows = app.featureRows || [];
  if (app.featurePage === 'classroom' && app.features?.classroomWorkspace && app.classroomView === 'analysis') {
    const analysis = app.lessonAnalysisDetail || app.features.classroomLive?.analysis;
    rows = analysis?.participation_list || [];
    if (analysis) {
      canvas.text(x, 8, `${analysis.grade_name || ''}${analysis.class_name || ''} · ${analysis.subject_name || ''} · 教师 ${analysis.tea_name || ''}`, t.good);
      canvas.text(x, 9, `时长 ${analysis.lesson_long_obj?.H ?? 0}时${analysis.lesson_long_obj?.M ?? 0}分${analysis.lesson_long_obj?.S ?? 0}秒 · 人数 ${analysis.stu_num ?? '-'} · 在线 ${analysis.online_stu_num ?? '-'}`, t.dim);
      canvas.text(x, 10, `参与度 ${analysis.participation_score ?? '-'} · 答题率 ${analysis.question_rate ?? '-'} · 知识点掌握率 ${analysis.knowledge_rate ?? '-'}`, t.dim);
    } else canvas.text(x, 9, '暂无已生成的课堂分析；按 a 发起生成', t.dim);
  }
  if (app.featurePage === 'classes') {
    canvas.text(x, 6, '班级列表 · Enter 查看班级学生 · G 班级/小组/标签管理', t.dim);
  } else if (app.featurePage === 'students') {
    canvas.text(x, 6, `${app.selectedFeatureClass?.grade_name || ''} ${app.selectedFeatureClass?.name || app.selectedFeatureClass?.class_name || ''} · 班级学生名册`, t.dim);
  } else if (app.featurePage === 'classroom' && !app.features.classroomWorkspace) {
    canvas.text(x, 6, '↑↓ 选择班级 · Enter 初始化/进入课堂工作台（需确认）· 标记「进行中」的班级已有课堂', t.dim);
  } else if (app.featurePage === 'classroom') {
    const info = app.features.classroomInfo || {};
    if (app.features.classroomWorkspace) {
      const online = Number(info.online_num) || 0;
      canvas.text(x, 6, `${info.class_name || '课堂信息'} · 课堂 ID ${info.lesson_id ?? '-'} · ${app.features.classroomDate || info.date_time || ''} · 在线 ${online}/${info.total_num ?? '-'} · ${info.tea_name || ''}`, t.dim);
      // 工作台视图切换：学生名册 / 课堂内容
      const studentsLabel = `${app.classroomView === 'students' ? '›' : ' '} [s 学生名册]`;
      const contentLabel = `${app.classroomView === 'content' ? '›' : ' '} [c 课堂内容]`;
      const primaryNav = app.classroomView === 'analysis' ? clip(`${studentsLabel}  ${contentLabel}  › 课堂分析`, canvas.width - x - 2) : clip(studentsLabel + '  ' + contentLabel, canvas.width - x - 2);
      canvas.text(x, 7, primaryNav, app.classroomView === 'analysis' ? t.accent : app.classroomView === 'students' ? t.accent : t.good);
      app.hits.push({ x, y: 7, w: Math.min(textWidth(studentsLabel), textWidth(primaryNav)), h: 1, action: 'classroom-view', data: 's' });
      const contentHitX = x + textWidth(studentsLabel) + 2;
      if (contentHitX < x + textWidth(primaryNav)) app.hits.push({ x: contentHitX, y: 7, w: Math.min(textWidth(contentLabel), x + textWidth(primaryNav) - contentHitX), h: 1, action: 'classroom-view', data: 'c' });
      // 操作按钮右对齐，窄屏时按「结束课堂 > 生成分析 > 刷新」优先级从右往左排布，避免互相覆盖。
      let bx = canvas.width - 2;
      if (canvas.width >= 100) {
        for (const [label, action, data] of [['[x 结束课堂]', 'feature-key', 'x'], ['[a 生成分析]', 'feature-key', 'a'], ['[r 刷新学生]', 'classroom-refresh', null]]) {
          const w = textWidth(label);
          bx -= w;
          if (bx <= x + textWidth(studentsLabel) + textWidth(contentLabel) + 6) break;
          button(bx, 7, label, action, data);
          bx -= 1;
        }
      }
      const liveLabel = `${app.classroomView === 'live' ? '›' : ' '} [l 课中互动]`;
      const navX = x + textWidth(studentsLabel) + textWidth(contentLabel) + 5;
      if (app.classroomView !== 'analysis') {
        canvas.text(navX, 7, liveLabel, app.classroomView === 'live' ? t.accent : t.dim);
        app.hits.push({ x: navX, y: 7, w: textWidth(liveLabel), h: 1, action: 'classroom-view', data: 'l' });
      }
      if (app.classroomView === 'content') {
        const contentTabs = [['handouts', '讲义'], ['tasks', '作业'], ['exams', '考试'], ['permissions', '权限']];
        let cx = x;
        for (const [id, label] of contentTabs) {
          const shown = `${id === app.classroomContentTab ? '›' : ' '}${label}`;
          canvas.text(cx, 8, shown, id === app.classroomContentTab ? t.accent : t.dim, null, id === app.classroomContentTab);
          app.hits.push({ x: cx, y: 8, w: textWidth(shown), h: 1, action: 'classroom-content-tab', data: id });
          cx += textWidth(shown) + 2;
        }
        canvas.text(cx + 1, 8, app.classroomContentTab === 'handouts' ? 'Enter 打开讲义 · p WPS预览 · e 结束下发（需确认）' : '内容来自课堂初始化响应', t.muted);
        rows = app.classroomContentRows;
      } else if (app.classroomView === 'live') {
        const live = app.features.classroomLive || {};
        let liveX = x;
        const permissions = app.features.classroomPermissions || [];
        const permissionEntry = id => permissions.find(item => Number(item.id) === id);
        const toolPermission = permissionEntry(10);
        const assistantPermission = permissionEntry(11);
        const buttons = [['[p 点名]', 'classroom-key', 'p'], ['[z 抢答]', 'classroom-key', 'z'], ['[v 快速作答]', 'classroom-key', 'v'], ['[o 拍照作答]', 'classroom-key', 'o'], ['[m 课堂排名]', 'classroom-key', 'm']];
        if (live.active?.kind === 'photo') buttons.push([`[c ${live.active.correcting ? '结束批改' : '开始批改'}]`, 'classroom-key', 'c'], ['[s 刷新批改状态]', 'classroom-key', 's']);
        if (Number(toolPermission?.status) === 1) buttons.push(['[i 教学工具]', 'classroom-key', 'i']);
        if (Number(assistantPermission?.status) === 1) buttons.push([`[g 吉仔助手 ${live.aiActive ? '结束' : '开始'}]`, 'classroom-key', 'g']);
        buttons.push(['[e 结束工具]', 'classroom-key', 'e']);
        for (const [label, action, data] of buttons) {
          const w = textWidth(label);
          if (liveX + w >= canvas.width - 1) break;
          button(liveX, 8, label, action, data);
          liveX += w + 1;
        }
        rows = app.classroomQuickDetail && live.active?.kind === 'quick' ? app.featureRows : app.classroomRankingRows;
        if (live.active?.kind === 'race') canvas.text(x, 9, `抢答：${live.active.studentName || (live.active.studentId ? '学生已抢到' : '等待中')} · 1/2 评分`, t.accent);
        if (live.active?.kind === 'roll') {
          const calls = Array.isArray(live.rollCalls) ? live.rollCalls : [];
          const waiting = calls.filter(item => item.status === '待评分').length;
          canvas.text(x, 9, `点名记录 ${calls.length} 次 · 待评分 ${waiting} 次 · 本次：${live.active.studentName || '学生'}（${live.active.timedOut ? '已超时，仍可处理' : '进行中'}）`, t.accent);
        } else if (live.rollCalls?.length) {
          const latest = live.rollCalls[live.rollCalls.length - 1];
          canvas.text(x, 9, `最近点名：${latest.studentName || `学生 ${latest.studentId}`} · ${latest.status}`, t.accent);
        }
        if (live.active?.kind === 'quick') {
          const answers = live.results?.result_list || [];
          canvas.text(x, 9, `快速作答 · 已答 ${answers.reduce((sum, row) => sum + (Number(row.stu_num) || 0), 0)} 人 · d 切换${app.classroomQuickDetail ? '选项汇总' : '学生明细'}`, t.accent);
          if (!app.classroomQuickDetail) answers.slice(0, 6).forEach((row, idx) => canvas.text(x + idx * 10, 10, `${row.answer ?? '-'} ${row.stu_num || 0} (${row.rate || 0}%)`, t.fg));
          else if (!app.featureRows.length) canvas.text(x, 10, '暂无学生作答明细', t.dim);
        }
        if (Number(permissionEntry(10)?.status) === 0) canvas.text(x, 11, '学校尚未开通教学工具', t.muted);
        if (Number(permissionEntry(11)?.status) === 0) canvas.text(x, 12, '学校尚未开通吉仔助手', t.muted);
        if (Number(permissionEntry(12)?.status) === 0) canvas.text(x, 13, '学校尚未开通 AI 助学', t.muted);
        if (live.tools?.length) {
          const toolTop = 13;
          const toolVisible = Math.max(0, height - toolTop - 4);
          const toolStart = Math.max(0, Math.min(app.featureIndex - Math.floor(toolVisible / 2), Math.max(0, live.tools.length - toolVisible)));
          const selectedTool = live.tools[app.featureIndex];
          const groupCount = live.toolGroups?.find(group => group.subject_name === selectedTool?.subject_name)?.tools.length || 0;
          canvas.text(x, 12, `${selectedTool?.subject_name || '教学工具'} · ${groupCount} 项`, t.muted);
          live.tools.slice(toolStart, toolStart + toolVisible).forEach((tool, offset) => {
            const index = toolStart + offset;
            canvas.text(x, toolTop + offset, clip(`${index === app.featureIndex ? '›' : ' '} ${tool.subject_name} · ${tool.name} · ${tool.file_url} · Enter 打开`, contentWidth), index === app.featureIndex ? t.accent : t.dim);
          });
        } else if (live.assistant) {
          canvas.text(x, 13, `吉仔助手：${live.assistant.name || live.assistant.assistant_name || ''}`, t.good);
          canvas.text(x, 14, String(live.assistant.description || live.assistant.introduction || '').slice(0, 100), t.dim);
        } else if (live.rollCalls?.length) {
          const latest = live.rollCalls[live.rollCalls.length - 1];
          canvas.text(x, 9, `最近点名：${latest.studentName || `学生 ${latest.studentId}`} · ${latest.status}`, t.accent);
        } else if (!live.ranking.length && live.active?.kind !== 'quick') canvas.text(x, 9, '当前暂无课堂排名 · 按 m 读取 · p/z/v 发起互动工具', t.dim);
        if (live.ranking.length && live.active?.kind !== 'quick') canvas.text(x, 10, `课堂排名 · ${app.classroomRankDescending ? '分数降序' : '分数升序'} · O 切换排序`, t.muted);
        if (live.active?.kind === 'photo') {
          const counts = live.results?.counts;
          canvas.text(x, 10, `拍照作答 · 已提交 ${counts?.submitted ?? 0}/${counts?.total ?? 0} 人 · 已批 ${counts?.corrected ?? 0} · 批改中 ${counts?.correcting ?? 0} · ${live.active.correcting ? '正在批改' : '未开始批改'}`, t.accent);
          if (live.active.correctionStatus) canvas.text(x, 11, `批改完成 ${live.active.correctionStatus.complete} · 未完成 ${live.active.correctionStatus.incomplete} · 未提交 ${live.active.correctionStatus.notSubmitted}`, t.dim);
        }
      } else if (app.classroomView === 'handout-detail') {
        const detail = app.features.classroomHandoutDetail || {};
        canvas.text(x, 8, `讲义：${detail.name || '-'} · ${detail.book_name || ''} · p 获取 WPS · w 打开 · c 复制 · [/] 翻页`, t.good);
        const material = (detail.q_list || []).find(item => Number(item.resource_type) === 2);
        if (material) canvas.text(x, 9, clip(`PPT：${material.file_name || material.name || material.q_id || '-'} · Enter 打开原始预览 · ${material.file_url || ''}`, contentWidth), t.dim);
        const pages = app.features.classroomHandoutDraw?.draw_data || {};
        const pageNames = Object.keys(pages).filter(name => /^page_\d+$/.test(name)).sort((a,b) => Number(a.slice(5))-Number(b.slice(5)));
        const selectedPage = `page_${app.features.classroomDrawPage || Number(pageNames[0]?.slice(5) || 1)}`;
        const sourceStrokes = Array.isArray(pages[selectedPage]) ? pages[selectedPage] : [];
        const draftStrokes = app.classroomDrawDraft(selectedPage);
        const strokes = [...sourceStrokes, ...draftStrokes];
        canvas.text(x, 10, `批注页：${pageNames.length ? pageNames.join('、') : '无'} · 当前 ${selectedPage}`, t.accent);
        canvas.text(x, 11, `学生批注：${(app.features.classroomLive.drawStudents || []).length} 人 · 当前页笔画 ${strokes.length}${strokes.length ? '' : ' · 本页无批注'}`, t.dim);
        const gridWidth = Math.max(12, Math.min(contentWidth - 4, 52));
        const gridHeight = Math.max(3, Math.min(height - 17, 12));
        const gridX = x + Math.max(0, Math.floor((contentWidth - gridWidth) / 2));
        const gridY = 13;
        canvas.box(gridX, gridY, gridWidth, gridHeight, selectedPage);
        app.hits.push({ x: gridX + 1, y: gridY + 1, w: gridWidth - 2, h: gridHeight - 2, action: 'classroom-draw-canvas', data: { page: selectedPage } });
        canvas.text(x, 12, `本地草稿 ${draftStrokes.length} 笔 · 鼠标拖动绘制 · u 撤销 · U 清空 · 不保存`, t.muted);
        const colorFor = value => /^(#?[0-9a-f]{6})$/i.test(String(value || '')) ? String(value).replace(/^#/, '') : t.accent;
        const allPoints = strokes.flatMap(stroke => Array.isArray(stroke) ? stroke : []);
        const maxX = Math.max(1, ...allPoints.map(point => Number(point.x) || 0));
        const maxY = Math.max(1, ...allPoints.map(point => Number(point.y) || 0));
        for (const stroke of strokes) {
          if (!Array.isArray(stroke) || !stroke.length) continue;
          const color = colorFor(stroke[0]?.c);
          for (let i = 0; i < stroke.length; i++) {
            const point = stroke[i];
            const px = gridX + 1 + Math.round((Number(point.x) || 0) / maxX * (gridWidth - 3));
            const py = gridY + 1 + Math.round((Number(point.y) || 0) / maxY * (gridHeight - 3));
            canvas.text(px, py, '•', color);
            if (i > 0) {
              const previous = stroke[i - 1];
              const x0 = gridX + 1 + Math.round((Number(previous.x) || 0) / maxX * (gridWidth - 3));
              const y0 = gridY + 1 + Math.round((Number(previous.y) || 0) / maxY * (gridHeight - 3));
              const steps = Math.max(Math.abs(px - x0), Math.abs(py - y0));
              for (let step = 1; step < steps; step++) canvas.text(Math.round(x0 + (px - x0) * step / steps), Math.round(y0 + (py - y0) * step / steps), '·', color);
            }
          }
        }
        if (app.features.classroomPreviewToken?.weboffice_url) canvas.text(x, height - 5, clip(`WPS URL：${app.features.classroomPreviewToken.weboffice_url}`, contentWidth), t.good);
        rows = [];
      } else if (app.classroomView === 'analysis') {
        const a = app.lessonAnalysisDetail || app.features.classroomLive.analysis;
        if (a) {
          canvas.text(x, 8, `${a.grade_name || ''}${a.class_name || ''} · ${a.subject_name || ''} · 教师 ${a.tea_name || ''}`, t.good);
          canvas.text(x, 9, `时长 ${a.lesson_long_obj?.H ?? 0}时${a.lesson_long_obj?.M ?? 0}分${a.lesson_long_obj?.S ?? 0}秒 · 人数 ${a.stu_num ?? '-'} · 在线 ${a.online_stu_num ?? '-'}`, t.dim);
          canvas.text(x, 10, `参与度 ${a.participation_score ?? '-'} · 答题率 ${a.question_rate ?? '-'} · 知识点掌握率 ${a.knowledge_rate ?? '-'}`, t.dim);
          // 字段名与 make_lesson_analysis 的响应一致：kt_score_list / question_rate_list。
          const analysisTabs = [['participation', '参与度', 'participation_list'], ['score', '课堂得分', 'kt_score_list'], ['accuracy', '答题正确率', 'question_rate_list']];
          const [tabId, tabName, field] = analysisTabs.find(([id]) => id === (app.classroomAnalysisTab || 'participation')) || analysisTabs[0];
          const list = Array.isArray(a[field]) ? a[field] : [];
          const pageSize = 10, pageCount = Math.max(1, Math.ceil(list.length / pageSize));
          const page = Math.max(0, Math.min(pageCount - 1, app.classroomAnalysisPage || 0));
          app.classroomAnalysisPage = page;
          rows = list.slice(page * pageSize, (page + 1) * pageSize);
          canvas.text(x, 11, `分析列表：${analysisTabs.map(([id, label]) => `${id === tabId ? '›' : ' '}${label}`).join('  ')} · 第 ${page + 1}/${pageCount} 页 · h/l 切换 [/] 翻页 ${app.classroomAnalysisRaw ? '' : 'v原始字段'}`, t.accent);
          if (app.classroomAnalysisRaw) {
            const selected = rows[app.featureIndex] || {};
            const entries = Object.entries(selected).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
            const rawVisible = Math.max(1, height - 17);
            const rawStart = Math.max(0, Math.min(app.classroomAnalysisRawScroll || 0, Math.max(0, entries.length - rawVisible)));
            canvas.text(x, 12, `原始字段 ${entries.length ? rawStart + 1 : 0}-${Math.min(entries.length, rawStart + rawVisible)}/${entries.length} · v返回摘要 · ↑↓/j/k滚动`, t.muted);
            entries.slice(rawStart, rawStart + rawVisible).forEach((entry, index) => canvas.text(x, 13 + index, clip(entry, contentWidth), t.fg));
            rows = [];
          }
          if (!rows.length) canvas.text(x, 12, `${tabName}暂无学生数据`, t.dim);
        } else { rows = []; canvas.text(x, 9, '暂无已生成的课堂分析；按 a 发起生成', t.dim); }
      } else {
        rows = app.features.onlineStudents;
        if (!app.features.classroomClosed && app.features.classroomLive.aiActive && app.features.classroomPermissions.some(item => Number(item.id) === 11 && Number(item.status) === 1)) {
          button(x, 8, '[M 查看所选学生的吉仔对话]', 'classroom-key', 'M');
        }
      }
    }
  } else if (app.featurePage === 'evaluation' && !app.features.report && !app.featureDetail) {
    canvas.text(x, 6, '选班级 Enter 查询 · /关键词 · d日期范围 · s排序', t.dim);
    rows = app.evaluationClasses;
  } else if (app.featurePage === 'evaluation' && app.features.report && !app.featureDetail) {
    const r = app.features.report;
    canvas.text(x, 5, `关键词：${app.evalKeyword || '无'} · 日期：${app.evalStartDate || '默认'} 至 ${app.evalEndDate || '默认'} · /筛选 d日期 s排序 g切换学生/小组 x导出模式 X当前列表`, t.muted);
    canvas.text(x, 6, `${r.class_info?.grade_name || ''}${r.class_info?.name || ''} · ${r.subject_name || '全部学科'} · ${r.start_date} 至 ${r.end_date} · ${app.featureType === 'student' ? '学生' : '小组'}`, t.dim);
    const stats = r[`${app.featureType}_summary`] || {};
    canvas.text(x, 7, `累计 ${stats.total_score ?? '-'} 分  加分 ${stats.add_score ?? '-'}  扣分 ${stats.deduct_score ?? '-'}  评价 ${stats.evaluation_count ?? '-'}`, t.good);
  } else if (app.featureDetail) {
    const s = app.features.detail?.summary || {};
    canvas.text(x, 6, `累计 ${s.total_score ?? '-'} 分  加分 ${s.add_score ?? '-'}  扣分 ${s.deduct_score ?? '-'}  次数 ${s.evaluation_count ?? '-'}`, t.good);
    canvas.text(x, 7, `${app.featureType === 'student' ? '学生' : '小组'}评分明细 · ↑↓ 选择 · X导出该对象 XLSX · v 查看原始字段 · ${app.featureDetailRaw ? 'j/k 滚动字段 · v 返回摘要' : 'b 返回'}`, t.dim);
  }
  if (app.classroomPhotoPathInput !== null && app.page === 'features' && app.featurePage === 'classroom' && app.classroomView === 'live') {
    const value = `${' '.repeat(1)}图片路径：${app.classroomPhotoPathInput}`;
    canvas.text(x, 12, clip(value, contentWidth), t.accent);
  }
  const rowY = app.featurePage === 'classroom' && app.classroomView === 'analysis' ? 13 : app.featurePage === 'classroom' && app.classroomView === 'live' && app.classroomQuickDetail && app.features.classroomLive?.active?.kind === 'quick' ? 11 : app.featurePage === 'classroom' && app.classroomView === 'live' && app.features.classroomLive?.active?.kind === 'roll' ? 10 : 9;
  const visibleRows = Math.max(1, height - rowY - 3);
  const start = Math.max(0, Math.min(app.featureIndex - Math.floor(visibleRows / 2), Math.max(0, rows.length - visibleRows)));
  const detailRaw = app.featureDetail && app.featureDetailRaw;
  const selectedDetail = detailRaw ? rows[app.featureIndex] : null;
  const rawEntries = selectedDetail && typeof selectedDetail === 'object' ? Object.entries(selectedDetail).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`) : [];
  const listRows = detailRaw ? [] : rows.slice(start, start + visibleRows);
  listRows.forEach((row, i) => {
    const idx = start + i, active = idx === app.featureIndex;
    let text;
    if (app.featurePage === 'classes' || (app.featurePage === 'evaluation' && !app.features.report) || (app.featurePage === 'classroom' && !app.features.classroomWorkspace)) {
      if (app.featurePage === 'classroom') {
        const live = Number(row.lesson_id) > 0;
        text = `${row.grade_name || ''} ${row.class_name || row.name || ''}  学科 ${row.subject_name || row.subject_id || '-'}  ${live ? `进行中 · 课堂 ${row.lesson_id}` : '未开课'}`;
      } else {
        text = `${row.grade_name || ''} ${row.name || row.class_name || ''}  班级ID ${row.id ?? row.class_id}`;
      }
    }
    else if (app.featurePage === 'students') text = `${row.stu_name || row.name || ''}  学生ID ${row.stu_id ?? row.id}  账号 ${row.username || ''}`;
    else if (app.featurePage === 'classroom' && app.classroomView === 'content') {
      if (app.classroomContentTab === 'handouts') text = `${row.name || ''}  ${row.book_name || ''}  发送状态 ${row.send_status ?? '-'}  讲义 ${row.object_id ?? '-'}`;
      else if (app.classroomContentTab === 'tasks') text = `${row.name || ''}  作业 ${row.object_id ?? row.id ?? '-'}  状态 ${row.send_status ?? '-'}`;
      else if (app.classroomContentTab === 'exams') text = `${row.name || ''}  考试 ${row.object_id ?? row.id ?? '-'}  状态 ${row.send_status ?? '-'}`;
      else text = `${row.name || ''}  状态 ${row.status ?? '-'}  权限 ${row.id ?? '-'}`;
    }
    else if (app.featurePage === 'classroom' && app.classroomView === 'live') text = app.features.classroomLive?.active?.kind === 'quick' && app.classroomQuickDetail
      ? `${idx + 1}. ${row.stu_name || row.name || '学生'}  作答 ${row.answer ?? '-'}  ID ${row.stu_id ?? row.id ?? '-'}`
      : `${idx + 1}. ${row.name || row.stu_name || ''}  ${row.group_name || ''}  ${row.score ?? ''}分`;
    else if (app.featurePage === 'classroom' && app.classroomView === 'analysis') text = `${row.stu_name || ''}  ${row.value ?? '-'}  ${row.all_num !== undefined ? `答题 ${row.all_num} 错 ${row.wrong_num ?? 0} 半对 ${row.half_num ?? 0}` : ''}`;
    else if (app.featurePage === 'classroom') text = `${app.classroomScoreSelection?.has(Number(row.stu_id)) ? '[x]' : '[ ]'} ${row.stu_name || ''}  状态 ${Number(row.online_status) === 1 ? '在线' : '离线'}  学生ID ${row.stu_id ?? '-'}`;
    else if (app.featureDetail) text = `${row.add_time || ''}  ${row.subject_name || ''}  ${Number(row.score) > 0 ? '+' : ''}${row.score ?? ''}  ${row.content || ''}  ${row.teacher_name || ''}`;
    else text = `${row.name || ''}  总分 ${row.total_score ?? ''}  加 ${row.add_score ?? ''}  扣 ${row.deduct_score ?? ''}  评价 ${row.evaluation_count ?? ''}${row.member_count ? `  成员 ${row.member_count}` : ''}`;
    canvas.text(x, rowY + i, `${active ? '›' : ' '} ${text}`, active ? t.accent : t.fg, null, active);
    app.hits.push({ x, y: rowY + i, w: contentWidth, h: 1, action: 'feature-row', data: idx });
  });
  if (detailRaw) {
    const rawVisible = Math.max(1, height - rowY - 3);
    const rawStart = Math.max(0, Math.min(app.featureDetailRawScroll || 0, Math.max(0, rawEntries.length - rawVisible)));
    rawEntries.slice(rawStart, rawStart + rawVisible).forEach((entry, index) => canvas.text(x, rowY + index, clip(entry, contentWidth), t.fg));
    if (rawEntries.length > rawVisible) canvas.text(x, height - 3, `原始字段 ${rawStart + 1}-${Math.min(rawEntries.length, rawStart + rawVisible)}/${rawEntries.length}`, t.dim);
    if (!rawEntries.length) canvas.text(x, rowY, '选中记录没有原始字段', t.dim);
  }
  if (!rows.length) {
    const empty = app.busy ? '正在读取…' : app.featurePage === 'classroom' && app.classroomView === 'live' && app.classroomViewMode === 'ranking' ? '当前暂无课堂排名' : '暂无数据。按 r 重试或切换页面。';
    const emptyY = app.featurePage === 'classroom' && app.classroomView === 'live' && (app.features.classroomLive?.active?.kind === 'roll' || app.features.classroomLive?.rollCalls?.length) ? 10 : 9;
    canvas.text(x, emptyY, empty, t.dim);
  }
  canvas.text(x, height - 3, app.message, t.good);
  canvas.text(x, height - 2, app.featurePage === 'classroom' ? '课堂接口来源：抓包静态研究 · 在线名单不含头像与个人账号信息' : '查询接口不会改变学生/评分数据；评分提交仍需单独确认', t.muted);
  canvas.text(x, height - 1, `Coral ${app.theme} · ${app.live ? '只显示已接入真实 API 的查询功能 · U 账号' : '测试状态不可用于生产操作'}`, t.muted);
  drawAccountPicker(app, canvas, t, width);
  return canvas.output();
}

// 确认生产操作对话框：所有页面共用，点击 y/n 行等效按键。
function drawConfirmDialog(app, canvas, t, width) {
  if (!app.confirmAction) return;
  if (app.confirmAction.type === 'paper-scan-assign') {
    const action = app.confirmAction;
    const dialogWidth = Math.min(72, width - 6);
    const dialogHeight = Math.min(canvas.height - 2, 16);
    const dx = Math.floor((canvas.width - dialogWidth) / 2), dy = Math.floor((canvas.height - dialogHeight) / 2);
    canvas.box(dx, dy, dialogWidth, dialogHeight, '确认扫描学生指派');
    const students = Array.isArray(action.params?.students) ? action.params.students : [];
    const visible = Math.max(1, dialogHeight - 7);
    const start = Math.max(0, Math.min(app.paperScanAssignConfirmScroll || 0, Math.max(0, students.length - visible)));
    const lines = [
      `作业 ${action.params?.objectId} · 班级 ${action.params?.classId} · 批次 ${action.params?.identifier || '(空)'}`,
      `待处理学生 ${students.length} 人 · 自动批改关闭`,
      ...students.slice(start, start + visible).map((student, index) => `${start + index + 1}/${students.length} ${student.name || student.id} · ${student.pages} 页`),
    ];
    lines.slice(0, dialogHeight - 4).forEach((line, index) => canvas.text(dx + 2, dy + 2 + index, clip(line, dialogWidth - 4), t.accent));
    canvas.text(dx + 2, dy + dialogHeight - 2, '↑↓/jk浏览名单 · y 提交 · n/Esc取消', t.dim);
    app.hits.push({ x: dx, y: dy + dialogHeight - 1, w: dialogWidth, h: 1, action: 'confirm-action', data: 'y' });
    app.hits.push({ x: dx, y: dy + dialogHeight, w: dialogWidth, h: 1, action: 'cancel-action', data: 'n' });
    return;
  }
  if (app.confirmAction.type === 'teaching-plan-template-save') {
    const action = app.confirmAction;
    const dialogWidth = Math.min(72, width - 6);
    const dialogHeight = Math.min(canvas.height - 2, 14);
    const dx = Math.floor((canvas.width - dialogWidth) / 2), dy = Math.floor((canvas.height - dialogHeight) / 2);
    canvas.box(dx, dy, dialogWidth, dialogHeight, '确认保存教案模板');
    const lines = [
      `教材：${action.info.book_name || ''}`,
      `课文：${action.info.catalog_name || ''}`,
      `教学目标：${action.info.target || ''}`,
      `课程流程名称：${action.info.course_name || ''}`,
      `流程阶段：${action.info.course_step || ''}`,
      `其他要求：${action.info.other_require || ''}`,
      `保留网页模板资源 ${Array.isArray(action.info.res_list) ? action.info.res_list.length : 0} 项`,
    ];
    const visible = Math.max(1, Math.min(lines.length, dialogHeight - 5));
    lines.slice(0, visible).forEach((line, index) => canvas.text(dx + 2, dy + 2 + index, clip(line, dialogWidth - 4), t.accent));
    canvas.text(dx + 2, dy + dialogHeight - 2, 'y 确认保存 · n / Esc 取消', t.dim);
    app.hits.push({ x: dx, y: dy + dialogHeight - 1, w: dialogWidth, h: 1, action: 'confirm-action', data: 'y' });
    app.hits.push({ x: dx, y: dy + dialogHeight, w: dialogWidth, h: 1, action: 'cancel-action', data: 'n' });
    return;
  }
  const dialogWidth = Math.min(72, width - 6), dialogHeight = 8;
  const dx = Math.floor((canvas.width - dialogWidth) / 2), dy = Math.floor((canvas.height - dialogHeight) / 2);
  canvas.box(dx, dy, dialogWidth, dialogHeight, '确认生产操作');
  canvas.text(dx + 3, dy + 2, clip(app.message, dialogWidth - 6), t.accent);
  canvas.text(dx + 3, dy + 4, 'y 确认执行 · n / Esc 取消', t.dim);
  app.hits.push({ x: dx, y: dy + 5, w: dialogWidth, h: 1, action: 'confirm-action', data: 'y' });
  app.hits.push({ x: dx, y: dy + 6, w: dialogWidth, h: 1, action: 'cancel-action', data: 'n' });
}

function renderMoralEvaluateEdit(app, canvas, t, x, contentWidth, height) {
  const edit = app.moralEvaluateEdit;
  const mark = field => edit.field === field ? '→' : ' ';
  // 网格列宽：班级名列固定，指标列按可用宽度均分，避免窄终端把分数挤掉。
  const rowTop = 11;
  const available = Math.max(1, height - 5 - rowTop);
  const showDesc = available >= 2;
  const showCount = available >= 3;
  const visible = Math.max(1, available - (showDesc ? 1 : 0) - (showCount ? 1 : 0));
  canvas.text(x, 6, `德育考评 · ${edit.isNew ? '新建' : `ID ${edit.eid}`} · ${edit.tmpName || '模板'} · ${edit.date}`, t.accent);
  canvas.text(x, 8, `${mark('name')} 名称：${edit.name || '（输入，最多 30 字）'}`, edit.field === 'name' ? t.accent : t.fg);
  const nameWidth = Math.min(14, Math.max(6, Math.floor(contentWidth * 0.24)));
  const colWidth = Math.max(3, Math.floor((contentWidth - nameWidth - 2) / Math.max(1, edit.leaves.length)));
  const fit = value => clip(String(value ?? ''), colWidth);
  const header = [clip('班级', nameWidth), ...edit.leaves.map(node => fit(node.target_name))].join(' ');
  canvas.text(x, 9, clip(header, contentWidth), t.dim);
  const start = Math.max(0, Math.min(edit.classIndex - Math.floor(visible / 2), Math.max(0, edit.classes.length - visible)));
  edit.classes.slice(start, start + visible).forEach((cls, i) => {
    const classIndex = start + i;
    const cells = edit.cells[classIndex].map((cell, targetIndex) => {
      const value = fit(cell.score || '·');
      return targetIndex === edit.targetIndex && classIndex === edit.classIndex ? `[${value}]` : ` ${value}`;
    });
    const line = `${classIndex === edit.classIndex ? '›' : ' '} ${clip(cls.cls_name || cls.name || cls.cls_id, nameWidth)} ${cells.join(' ')}`;
    canvas.text(x, rowTop + i, clip(line, contentWidth), classIndex === edit.classIndex ? t.accent : t.dim);
    app.hits.push({ x, y: rowTop + i, w: contentWidth, h: 1, action: 'moral-eval-row', data: classIndex });
  });
  const cell = edit.cells[edit.classIndex]?.[edit.targetIndex];
  const infoY = rowTop + visible;
  if (showDesc && cell) canvas.text(x, infoY, `${mark('desc')} 说明（${edit.leaves[edit.targetIndex]?.target_name || ''}）：${cell.desc || '（Tab 到说明后输入，最多 20 字）'}`, edit.field === 'desc' ? t.accent : t.dim, null, false, contentWidth);
  canvas.text(x, Math.min(infoY + (showDesc ? 1 : 0), height - 6), `共 ${edit.classes.length} 班 × ${edit.leaves.length} 项 · 当前位置 ${edit.classes[edit.classIndex]?.cls_name || edit.classes[edit.classIndex]?.name || edit.classIndex + 1} / ${edit.leaves[edit.targetIndex]?.target_name || edit.targetIndex + 1}`, t.dim);
  canvas.text(x, height - 5, 'Tab 切字段 · 方向键移动 · 数字输分数 · - 正负 · Enter 保存 · Esc 退出', t.dim, null, false, contentWidth);
  canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
  drawConfirmDialog(app, canvas, t, canvas.width);
  return canvas.output();
}

function renderMoralEvaluateExport(app, canvas, t, x, contentWidth, height) {
  const { info, index } = app.moralEvaluateExport;
  canvas.text(x, 6, clip(`导出预览 · ${info.name || info.eid} · JSON 表格（网页亦为预览，非 XLSX）`, contentWidth), t.accent, null, false, contentWidth);
  if (info.desc) canvas.text(x, 7, clip(`说明：${info.desc}`, contentWidth), t.dim, null, false, contentWidth);
  const top = 9;
  const first = info.classes[index] || {};
  const cells = info.targets.map(target => {
    const value = first[`target_prop${target.target_id}`];
    return `${target.target_name || target.target_id}=${value ?? '-'}`;
  });
  const head = info.targets.map(target => target.target_name || target.target_id).join(' | ');
  canvas.text(x, top, clip(`指标：${head || '接口未返回指标'}`, contentWidth), t.dim, null, false, contentWidth);
  const visible = Math.max(1, height - top - 6);
  const start = Math.max(0, Math.min(index - Math.floor(visible / 2), Math.max(0, info.classes.length - visible)));
  info.classes.slice(start, start + visible).forEach((cls, i) => {
    const rowIndex = start + i;
    const label = cls.cls_name || cls.grade_name || cls.cls_id;
    const scores = info.targets.map(target => `${target.target_name || target.target_id}:${cls[`target_prop${target.target_id}`] ?? '-'}`).join('  ');
    canvas.text(x, top + 2 + i, clip(`${rowIndex === index ? '›' : ' '} ${label}  ${scores}`, contentWidth), rowIndex === index ? t.accent : t.dim);
    app.hits.push({ x, y: top + 2 + i, w: contentWidth, h: 1, action: 'moral-export-row', data: rowIndex });
  });
  if (!info.classes.length) canvas.text(x, top + 2, '接口未返回班级数据', t.dim);
  if (first.cls_name) canvas.text(x, height - 6, clip(`当前班级：${cells.join('  ') || '-'}`, contentWidth), t.good, null, false, contentWidth);
  canvas.text(x, height - 5, '↑↓ 选择班级 · Esc/b 返回考评详情 · 导出文件请在网页版保存', t.dim, null, false, contentWidth);
  canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
  return canvas.output();
}

function renderMoralEvaluateDetail(app, canvas, t, x, contentWidth, height) {
  const { info, index } = app.moralEvaluateDetail;
  const typeLabel = { 1: '日考评', 2: '周汇总', 3: '月汇总' }[info.type] || '';
  canvas.text(x, 6, `考评详情 · ${info.name || info.eid} · ${info.date} · ${info.tmpName || ''}${typeLabel ? ` · ${typeLabel}` : ''}`, t.accent, null, false, contentWidth);
  canvas.text(x, 8, `班级 ${info.classes.length} 个 · 指标 ${info.targets.length} 项 · ↑↓ 选班级 · Enter/v 查看细项`, t.dim, null, false, contentWidth);
  const nameWidth = Math.min(14, Math.max(6, Math.floor(contentWidth * 0.24)));
  const colWidth = Math.max(3, Math.floor((contentWidth - nameWidth - 10) / Math.max(1, info.targets.length)));
  const fit = value => clip(String(value ?? ''), colWidth);
  const header = [clip('班级', nameWidth), ...info.targets.map(node => fit(node.target_name)), clip('合计', 5)].join(' ');
  canvas.text(x, 9, clip(header, contentWidth), t.dim);
  const visible = Math.max(1, height - 16);
  const start = Math.max(0, Math.min(index - Math.floor(visible / 2), Math.max(0, info.classes.length - visible)));
  info.classes.slice(start, start + visible).forEach((cls, i) => {
    const rowIndex = start + i;
    const scores = info.targets.map(target => {
      const hit = (cls.target_list || []).find(item => Number(item.target_id) === Number(target.target_id));
      return fit(hit ? hit.score : '·');
    });
    const line = `${rowIndex === index ? '›' : ' '} ${clip(cls.cls_name || cls.cls_id, nameWidth)} ${scores.join(' ')} ${clip(cls.sum_score ?? '-', 5)}`;
    canvas.text(x, 11 + i, clip(line, contentWidth), rowIndex === index ? t.accent : t.dim);
    app.hits.push({ x, y: 11 + i, w: contentWidth, h: 1, action: 'moral-eval-class-row', data: rowIndex });
  });
  if (!info.classes.length) canvas.text(x, 11, '暂无班级数据', t.dim);
  canvas.text(x, height - 5, '↑↓ 选择班级 · Enter/v 查看细项 · x 导出预览 · Esc/b 返回列表', t.dim, null, false, contentWidth);
  canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
  return canvas.output();
}

function renderMoralEvaluateClassDetail(app, canvas, t, x, contentWidth, height) {
  const { info, clsName, rank } = app.moralEvaluateClassDetail;
  const typeLabel = { 1: '日考评', 2: '周汇总', 3: '月汇总' }[info.type] || '';
  canvas.text(x, 6, `班级细项 · ${clsName} · ${info.date || ''}${typeLabel ? ` · ${typeLabel}` : ''}`, t.accent, null, false, contentWidth);
  canvas.text(x, 8, `合计 ${info.sumScore === '' ? '-' : info.sumScore}${rank ? ` · 名次 ${rank}` : ''} · 指标 ${info.targets.length} 项`, t.dim, null, false, contentWidth);
  const lines = [];
  const walk = (nodes, depth) => (nodes || []).forEach(node => {
    const score = node.is_node === 1 ? ` · ${node.score ?? 0} 分` : '';
    const desc = node.is_node === 1 && node.target_desc ? ` · ${node.target_desc}` : '';
    lines.push(`${'  '.repeat(depth)}${node.is_node === 1 ? '·' : '▸'} ${node.target_name || node.target_id}${score}${desc}`);
    walk(node.children, depth + 1);
  });
  walk(info.targets, 0);
  lines.slice(0, Math.max(1, height - 13)).forEach((line, i) => canvas.text(x, 10 + i, clip(line, contentWidth), t.dim));
  if (!lines.length) canvas.text(x, 10, '接口未返回指标明细', t.dim);
  canvas.text(x, height - 5, 'Esc/b 返回考评详情', t.dim, null, false, contentWidth);
  canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
  return canvas.output();
}

function renderMoralTemplateEdit(app, canvas, t, x, contentWidth, height) {
  const edit = app.moralTemplateEdit;
  const rows = app.moralTemplateRows();
  const mark = field => edit.field === field ? '→' : ' ';
  canvas.text(x, 6, `德育模板 · ${edit.tmpId ? `ID ${edit.tmpId}` : '新建'} · Tab 切换字段 · Enter 保存`, t.accent);
  canvas.text(x, 8, `${mark('name')} 名称：${edit.name || '（输入，最多 20 字）'}`, edit.field === 'name' ? t.accent : t.fg);
  canvas.text(x, 9, `${mark('desc')} 说明：${edit.desc || '（可选）'}`, edit.field === 'desc' ? t.accent : t.fg);
  canvas.text(x, 10, `${mark('enable')} 启用：${edit.status ? '是' : '否'}（空格切换；启用可能禁用当前模板）`, edit.field === 'enable' ? t.accent : t.fg);
  canvas.text(x, 11, `${mark('targets')} 指标树（${rows.length} 项）· a 新增子指标 · d 删除`, edit.field === 'targets' ? t.accent : t.fg);
  rows.slice(0, Math.max(1, height - 19)).forEach((row, i) => {
    const node = row.node;
    const label = `${'  '.repeat(row.depth)}${node.is_node === 1 ? '·' : '▸'} ${node.target_name}${node.is_node === 1 ? ` · ${node.target_score ?? 0} 分` : ''}`;
    canvas.text(x, 13 + i, clip(`${i === edit.index && edit.field === 'targets' ? '›' : ' '} ${label}`, contentWidth), i === edit.index && edit.field === 'targets' ? t.accent : t.dim);
  });
  if (!rows.length) canvas.text(x, 13, edit.tmpId ? '暂无指标，按 a 添加' : '新模板保存后才能添加指标', t.dim);
  if (edit.addTarget) {
    const form = edit.addTarget;
    const at = `${form.field === 'type' ? '→' : ' '} 类型 ${form.type === 'group' ? '指标组' : '评分项'}（空格切换）  ${form.field === 'name' ? '→' : ' '} 名称 ${form.name || '（输入）'}  ${form.field === 'score' ? '→' : ' '} 分值 ${form.score}`;
    canvas.text(x, height - 6, clip(`新增指标 · 上级 ID ${form.parentId} · ${at}`, contentWidth), t.accent);
    canvas.text(x, height - 5, 'Tab 切换 · 空格切类型 · Enter 提交（需确认）· Esc 取消', t.dim);
  } else {
    canvas.text(x, height - 5, 'Tab 切换 · ↑↓ 选指标 · a 新增 · d 删除（保存后生效）· Enter 保存模板 · Esc 退出', t.dim);
  }
  canvas.text(x, height - 3, app.message, t.good);
  drawConfirmDialog(app, canvas, t, canvas.width);
  return canvas.output();
}

function renderMoralSettingsEdit(app, canvas, t, x, contentWidth, height) {
  const edit = app.moralSettingsEdit;
  const mark = field => edit.field === field ? '→' : ' ';
  canvas.text(x, 6, '德育设置 · 日/周/月命名串与授权教师 · Tab 切换 · Enter 保存', t.accent);
  canvas.text(x, 8, `${mark('day')} 日考评：${edit.daySet || '（输入）'}`, edit.field === 'day' ? t.accent : t.fg);
  canvas.text(x, 9, `${mark('week')} 周汇总：${edit.weekSet || '（输入）'}`, edit.field === 'week' ? t.accent : t.fg);
  canvas.text(x, 10, `${mark('moon')} 月汇总：${edit.moonSet || '（输入）'}`, edit.field === 'moon' ? t.accent : t.fg);
  canvas.text(x, 11, `${mark('teachers')} 授权教师（已选 ${edit.selected.size} 人）· ↑↓ 选择 · 空格授权/取消`, edit.field === 'teachers' ? t.accent : t.fg);
  edit.teachers.slice(0, Math.max(1, height - 18)).forEach((row, i) => {
    const id = Number(row.tea_id ?? row.id);
    canvas.text(x, 13 + i, clip(`${i === edit.index && edit.field === 'teachers' ? '›' : ' '} ${edit.selected.has(id) ? '[x]' : '[ ]'} ${row.tea_name || row.name || ''} · ID ${id}`, contentWidth), i === edit.index && edit.field === 'teachers' ? t.accent : t.dim);
  });
  canvas.text(x, height - 5, 'Tab 切换 · 空格授权/取消 · Enter 保存（需确认）· Esc 退出', t.dim);
  canvas.text(x, height - 3, app.message, t.good);
  drawConfirmDialog(app, canvas, t, canvas.width);
  return canvas.output();
}

function renderMoralEdit(app, canvas, t, x, contentWidth, height) {
  const edit = app.moralEdit;
  const cls = edit.classes.find(row => Number(row.cls_id ?? row.id) === Number(edit.classId));
  const student = edit.students.find(row => Number(row.stu_id ?? row.id) === Number(edit.studentId));
  const target = edit.targets[edit.targetIndex];
  const mark = field => edit.field === field ? '→' : ' ';
  canvas.text(x, 6, `表扬警示 · ${edit.isNew ? '新建' : `编辑 ID ${edit.pwId}`} · Tab 切换字段 · Enter 保存`, t.accent);
  canvas.text(x, 8, `${mark('type')} 类型：${edit.pwType === 1 ? '表扬' : '警示'}（←/→ 切换）`, edit.field === 'type' ? t.accent : t.fg);
  canvas.text(x, 9, `${mark('class')} 班级：${cls?.cls_name || cls?.name || edit.classId || '未选择'}（←/→ 切换，学生随之重载）`, edit.field === 'class' ? t.accent : t.fg);
  canvas.text(x, 10, `${mark('student')} 学生：${student ? `${student.stu_name} · ID ${edit.studentId}` : '全班 / 未指定'}（↑↓ 选择，0 表示全班）`, edit.field === 'student' ? t.accent : t.fg);
  canvas.text(x, 11, `${mark('target')} 指标：${target?.target_name || '未选择'} · ID ${target?.target_id ?? '-'}（↑↓ 选择叶子指标）`, edit.field === 'target' ? t.accent : t.fg);
  canvas.text(x, 12, `${mark('date')} 日期：${edit.date || '（输入 YYYY-MM-DD）'}（不可选未来日期）`, edit.field === 'date' ? t.accent : t.fg);
  canvas.text(x, 13, `${mark('desc')} 描述：${edit.desc || '（输入，最多 20 字）'}`, edit.field === 'desc' ? t.accent : t.fg);
  canvas.text(x, 15, `保存内容：${edit.pwType === 1 ? '表扬' : '警示'} · ${cls?.cls_name || edit.classId} · ${student?.stu_name || '全班'} · ${target?.target_name || '未选指标'} · ${edit.date}`, t.dim);
  canvas.text(x, height - 5, 'Tab 切换 · ←/→ 切类型/班级 · ↑↓ 选学生/指标 · 直接输入日期与描述 · Esc 取消', t.dim);
  canvas.text(x, height - 3, app.message, t.good);
  drawConfirmDialog(app, canvas, t, canvas.width);
  return canvas.output();
}

function renderRosterTool(app, canvas, t, x, contentWidth, height) {
  const state = app.rosterTool;
  const rows = app.rosterRows();
  if (state.mode === 'group-edit') {
    const group = state.group;
    canvas.text(x, 6, `小组编辑 · ${group.groupId ? `ID ${group.groupId}` : '新建'} · 名称 ${group.name || '（输入）'} · ${group.field === 'name' ? '← 名称' : '→ 成员'}`, t.accent);
    canvas.text(x, 7, '成员：空格切换 未选 → 组员 → 组长；Enter 保存', t.dim);
    state.students.slice(0, Math.max(1, height - 13)).forEach((student, i) => {
      const id = Number(student.stu_id ?? student.id);
      const member = group.students.find(item => item.id === id);
      const mark = !member ? '[ ]' : member.role === 2 ? '[长]' : '[员]';
      canvas.text(x, 9 + i, clip(`${i === group.cursor ? '›' : ' '} ${mark} ${student.stu_name || student.name || ''}`, contentWidth), i === group.cursor ? t.accent : t.dim);
    });
    canvas.text(x, height - 3, app.message, t.good);
    drawConfirmDialog(app, canvas, t, canvas.width);
    return canvas.output();
  }
  if (state.form === 'label-edit') {
    const label = state.label;
    canvas.text(x, 6, `标签编辑 · ${label.labelId ? `ID ${label.labelId}` : '新建'} · 名称 ${label.name || '（输入）'} · 已选 ${label.studentIds.size} 人 · ${state.field === 'name' ? '← 名称' : '→ 学生'}`, t.accent);
    state.students.slice(0, Math.max(1, height - 12)).forEach((student, i) => {
      const id = Number(student.stu_id ?? student.id);
      canvas.text(x, 8 + i, clip(`${i === state.index ? '›' : ' '} ${label.studentIds.has(id) ? '[x]' : '[ ]'} ${student.stu_name || ''}`, contentWidth), i === state.index ? t.accent : t.dim);
    });
    canvas.text(x, height - 3, app.message, t.good);
    drawConfirmDialog(app, canvas, t, canvas.width);
    return canvas.output();
  }
  if (state.form === 'student-label') {
    const view = state.studentLabel;
    const marks = view.labels.filter(label => label.selected);
    canvas.text(x, 6, `个人标签 · ${view.studentName} · 已选 ${marks.length} 个 · 空格切换 · Enter 保存`, t.accent);
    view.labels.slice(0, Math.max(1, height - 12)).forEach((label, i) => {
      canvas.text(x, 8 + i, clip(`${i === state.index ? '›' : ' '} ${label.selected ? '[x]' : '[ ]'} ${label.subjectName} · ${label.name}${label.original ? ' · 原有' : ''}`, contentWidth), i === state.index ? t.accent : t.dim);
      app.hits.push({ x, y: 8 + i, w: contentWidth, h: 1, action: 'roster-row', data: i });
    });
    if (!view.labels.length) canvas.text(x, 8, '当前班级学科下暂无可用标签', t.dim);
    canvas.text(x, height - 5, '↑↓ 选择 · 空格勾选 · Enter 保存（需确认）· Esc 取消', t.dim);
    canvas.text(x, height - 3, app.message, t.good);
    drawConfirmDialog(app, canvas, t, canvas.width);
    return canvas.output();
  }
  if (state.form === 'add-student') {
    const field = state.studentField === 'name' ? '← 姓名' : '→ 账号';
    canvas.text(x, 6, `添加学生 · 姓名 ${state.studentName || '（输入）'} · 账号 ${state.studentUsername || '（输入）'} · ${field}`, t.accent);
    canvas.text(x, 8, '姓名 2～5 个字符；账号 11 位数字或字母；Tab 切换；Enter 提交。', t.dim);
    canvas.text(x, height - 5, 'Esc 取消 · Enter 确认（需二次确认）', t.dim);
    canvas.text(x, height - 3, app.message, t.good);
    drawConfirmDialog(app, canvas, t, canvas.width);
    return canvas.output();
  }
  if (state.importPicker) {
    const picker = state.importPicker;
    if (picker.field === 'grade') {
      canvas.text(x, 6, '从其他班级加入 · 选择来源年级（Enter 查看班级）', t.accent);
      picker.grades.slice(0, Math.max(1, height - 12)).forEach((row, i) => {
        canvas.text(x, 8 + i, clip(`${i === picker.gradeIndex ? '›' : ' '} ${row.name || ''} · ID ${row.id}`, contentWidth), i === picker.gradeIndex ? t.accent : t.dim);
        app.hits.push({ x, y: 8 + i, w: contentWidth, h: 1, action: 'roster-row', data: i });
      });
      if (!picker.grades.length) canvas.text(x, 8, '没有可用年级', t.dim);
    } else if (picker.field === 'class') {
      canvas.text(x, 6, '从其他班级加入 · 选择来源班级（Enter 查看学生）', t.accent);
      picker.classes.slice(0, Math.max(1, height - 12)).forEach((row, i) => {
        canvas.text(x, 8 + i, clip(`${i === picker.classIndex ? '›' : ' '} ${row.name || ''} · ID ${row.id}`, contentWidth), i === picker.classIndex ? t.accent : t.dim);
        app.hits.push({ x, y: 8 + i, w: contentWidth, h: 1, action: 'roster-row', data: i });
      });
      if (!picker.classes.length) canvas.text(x, 8, '该年级没有可加入的其他班级', t.dim);
    } else {
      const source = picker.classes.find(row => Number(row.id) === Number(picker.classId));
      canvas.text(x, 6, `从 ${source?.name || picker.classId} 加入 · 已选 ${picker.selected.size} 人 · 空格选择 · b 换班级`, t.accent);
      picker.students.slice(0, Math.max(1, height - 12)).forEach((row, i) => {
        const id = Number(row.stu_id ?? row.id);
        canvas.text(x, 8 + i, clip(`${i === picker.classIndex ? '›' : ' '} ${picker.selected.has(id) ? '[x]' : '[ ]'} ${row.stu_name || ''} · ID ${id}`, contentWidth), i === picker.classIndex ? t.accent : t.dim);
        app.hits.push({ x, y: 8 + i, w: contentWidth, h: 1, action: 'roster-row', data: i });
      });
      if (!picker.students.length) canvas.text(x, 8, '来源班级暂无学生', t.dim);
    }
    canvas.text(x, height - 5, picker.field === 'students' ? '↑↓ 选择 · 空格勾选 · Enter 加入（需确认）· b 换班级 · Esc 取消' : '↑↓ 选择 · Enter 下一步 · b 上一步 · Esc 取消', t.dim);
    canvas.text(x, height - 3, app.message, t.good);
    drawConfirmDialog(app, canvas, t, canvas.width);
    return canvas.output();
  }
  const modeLabel = { classes: '班级列表', students: '学生名册', groups: '小组', labels: '标签' }[state.mode] || state.mode;
  const classRow = state.mode === 'classes' ? null : state.classes.find(row => Number(row.id) === Number(state.classId));
  canvas.text(x, 6, state.form === 'create-class' ? `创建虚拟班 · 年级 ${state.gradeId} · 名称 ${state.name || '（输入）'} · Tab 切换字段` : `班级与学生 · ${modeLabel}${classRow ? ` · ${classRow.name}` : ''} · 班级 ${state.classId || '-'}`, t.accent);
  if (state.form === 'create-class') {
    canvas.text(x, 8, '学科（空格切换）：', t.dim);
    state.subjects.slice(0, Math.max(1, height - 15)).forEach((subject, i) => canvas.text(x, 9 + i, `${state.subjectIds.has(Number(subject.id)) ? '[x]' : '[ ]'} ${subject.name}`, i === state.index ? t.accent : t.dim));
  } else {
    rows.slice(0, Math.max(1, height - 14)).forEach((row, i) => {
      const selected = state.selected?.has(Number(row.stu_id ?? row.id));
      const text = state.mode === 'classes' ? `${row.name} · ${row.grade_name || ''} · ${row.stu_num ?? '-'} 人 · ID ${row.id}` : state.mode === 'students' ? `${selected ? '[x]' : '[ ]'} ${row.stu_name} · ${row.username || '无账号'} · ID ${row.stu_id}` : state.mode === 'groups' ? `${row.name} · ${row.stu_list?.length || 0} 人 · ID ${row.id}` : `${row.name} · ${row.stu_list?.length || 0} 人 · ID ${row.id}`;
      canvas.text(x, 8 + i, clip(text, contentWidth), i === state.index ? t.accent : t.dim);
      app.hits.push({ x, y: 8 + i, w: contentWidth, h: 1, action: 'roster-row', data: i });
    });
    if (!rows.length) canvas.text(x, 8, '暂无数据', t.dim);
    canvas.text(x, height - 5, state.mode === 'classes' ? 'c 创建虚拟班 · Enter/s 查看名册 · d 删除虚拟班（确认）· G 打开 · Esc 返回' : state.mode === 'students' ? '空格选择 · a 添加 · i 从班级加入 · t 个人标签 · p 重置密码 · d 移出 · g 小组 · l 标签 · b 返回' : state.mode === 'groups' ? 'e 编辑 · d 删除（确认）· n 新建 · b 返回' : 'n 新建 · e 编辑 · d 删除（确认）· v 换学科 · b 返回', t.dim);
  }
  canvas.text(x, height - 3, app.message, t.good);
  drawConfirmDialog(app, canvas, t, canvas.width);
  return canvas.output();
}

function browseTabList(width) {
  const tabs = [
    ['handouts', '[1 讲义]'], ['tasks', '[2 作业]'], ['exams', '[3 考试]'],
    ['resources', '[R 资源]'],
    ['legacy-wrong', '[W 错题]'], ['legacy-wrong-scan', '[B 重扫]'],
    ['lesson-analysis', '[4 课堂分析]'], ['moral', '[5 德育考评]'],
    ['moral-templates', '[6 模板]'], ['moral-praise', '[7 表扬警示]'],
  ];
  if (width >= 80) tabs.push(['moral-settings', '[8 设置]']);
  tabs.push(['recorded', '[9 录播]']);
  tabs.push(['study', '[0 学情]']);
  tabs.push(['smart-push', '[P 智能推送]']);
  tabs.push(['paper-tasks', '[I 试卷解析]']);
  tabs.push(['exam-scores', '[E 成绩查询]']);
  tabs.push(['current-exams', '[J 新版考务]']);
  tabs.push(['ai-assistants', '[A AI 助手]']);
  return tabs;
}

// 页签超出内容宽度时折行；返回每项坐标和最后一行，页面正文据此让位，避免压到页签。
function layoutBrowseTabs(tabs, x, contentWidth, startY) {
  const items = [];
  let tabX = x, tabY = startY;
  for (const [id, label] of tabs) {
    const tabWidth = textWidth(label);
    if (tabX > x && tabX + tabWidth > x + contentWidth) { tabX = x; tabY += 1; }
    items.push({ id, label, x: tabX, y: tabY });
    tabX += tabWidth + 2;
  }
  return { items, bottom: tabY };
}

function renderBrowse(app, width = 100, height = 30) {
  app.hits = [];
  app.classRegion = null;
  app.subjectRegion = null;
  const t = themes[app.theme], canvas = new Canvas(width, height, t);
  if (width < 64 || height < 20) { canvas.text(1, 0, '请将终端放大至至少 64 列 × 20 行；按 q 退出。', t.accent); return canvas.output(); }
  const sidebar = width >= 100 ? 28 : 0;
  const tools = contentTools(app, canvas, t);
  if (sidebar) drawSidebar(app, canvas, t, tools, height);
  const x = sidebar + 2, contentWidth = canvas.width - x - 2;
  const button = tools.button;
  const tabs = browseTabList(width);
  const title = app.rosterTool ? '班级与学生' : ({ handouts: '讲义', tasks: '作业', exams: '考试', resources: '资源广场', 'legacy-wrong': '旧版错题分析', 'legacy-wrong-scan': '错题重扫', 'lesson-analysis': '课堂分析', study: '学情分析', moral: '德育考评', 'moral-templates': '德育模板', 'moral-praise': '表扬警示', 'moral-settings': '德育设置', recorded: '课堂录播', 'smart-push': '智能推送', 'paper-tasks': '试卷解析任务', 'exam-scores': '考试成绩列表（只读）', 'ai-assistants': 'AI 助手' }[app.browsePage] || '教学资源');
  canvas.text(x, 1, `5G 高效课堂 / ${title}`, t.accent, null, true);
  canvas.text(x, 2, app.live ? '生产数据来自教师账号授权 API · 删除与保存操作需逐项确认' : '测试数据模式 · 不连接生产业务 API', t.dim);
  const layout = layoutBrowseTabs(tabs, x, contentWidth, 4);
  layout.items.forEach(item => {
    canvas.text(item.x, item.y, item.label, item.id === app.browsePage ? t.accent : t.dim, null, item.id === app.browsePage);
    app.hits.push({ x: item.x, y: item.y, w: textWidth(item.label), h: 1, action: 'browse-tab', data: item.id });
  });
  const tabBottom = layout.bottom;
  // 刷新/返回放在标题行右侧，避免与底部 tabs 在窄屏重叠。
  app.hits.push({ x: width - 20, y: 3, w: 8, h: 1, action: 'browse-key', data: 'r' });
  canvas.text(width - 20, 3, '[r 刷新]', t.accent);
  app.hits.push({ x: width - 12, y: 3, w: 8, h: 1, action: 'browse-back' });
  canvas.text(width - 12, 3, '[b 返回]', t.accent);
  // 账号面板打开时压在最上层，覆盖层暂时让位，关闭后回到原状态。
  if (!app.accountPicker) {
    if (app.browsePage === 'current-exams') {
      const frame = app.currentExamFrames.at(-1);
      const kind = frame?.kind || 'exams';
      const markingTitle = { 'exam-marking-config': `阅卷配置 · ${frame?.config?.status || '—'}`, 'exam-marking-check': '阅卷发布前检查', 'exam-marking-assignment': '题目教师分配', 'exam-marking-venues': '阅卷考场', 'exam-marking-results': '考场阅卷名单', 'exam-marking-student': '学生批改结果' }[kind];
      const title = { exams: '新版考务 · 考试列表', 'exam-create-input': '创建考试', 'exam-create-confirm': '确认创建考试', subjects: '考试科目', rooms: '答题卡收录 · 考场', students: '答题卡收录 · 学生状态', 'venue-plans': '考场方案', 'venue-detail': '考场分组', 'venue-seats': '考场座位', 'venue-export': `导出考场分配 · 按${frame?.mode === 'class' ? '班级' : '考场'}`, 'venue-create-grades': '选择年级和班型', 'venue-create-classes': '选择生成考场的班级', 'venue-create-review': '考场方案生成预览', 'venue-create-name': '设置考场方案名称', 'venue-create-input': '设置考场编号和考号前缀', 'exam-schedule-input': '考试科目时间设置', 'exam-schedule-confirm': '确认保存考试时间', 'marking-tasks': '本人阅卷任务', 'marking-questions': '阅卷题目', 'marking-responses': `阅卷作答 ${frame?.rows.length ? frame.index + 1 : 0}/${frame?.rows.length || 0}`, 'my-papers': '本人组卷任务', 'paper-preview': '试卷文本预览', 'paper-sheet': '答题卡结构预览', 'paper-sheet-editor': '设计并保存答题卡', 'paper-editor': '编辑本人试卷' }[kind];
      const scope = [frame?.exam?.name, frame?.subject?.name, frame?.room?.name, frame?.plan?.name, frame?.group?.name, frame?.task?.name, frame?.task?.subject].filter(Boolean).join(' / ');
      const top = tabBottom + 1;
      const editTitle = frame?.draft?.transfer ? '转交剩余阅卷任务' : '编辑阅卷配置';
      canvas.text(x, top, clip(`${kind === 'exam-marking-edit' ? editTitle : kind === 'exam-paper-teacher' ? '分配组卷人' : kind === 'exam-venue-binding' ? '关联考场方案' : markingTitle || title}${scope ? ` · ${scope}` : ''}${frame?.page ? ` · 第 ${frame.page}/${frame.totalPage} 页` : ''}`, contentWidth), t.accent);
      if (kind === 'exam-marking-edit') {
        const { draft, question, source, counts, mode } = frame;
        const selectSource = draft.transfer && !source;
        const hint = frame.confirm ? '↑↓ 审核 · y 提交 / n 取消' : frame.input !== undefined ? 'Enter 保存草稿 · Esc 取消输入'
          : selectSource ? '选择转出教师 · Enter 下一步 · Esc 返回'
            : draft.transfer ? 'Enter 编辑份数 · S 审核 · Esc 返回' : 'Enter 份数 · m 模式 · r 规则 · S 审核';
        const capacity = draft.transfer ? (source ? `源：${source.name} · 剩余 ${source.need - (source.done ?? 0)}` : '选择转出教师') : `${mode === 'ai' ? 'AI 复核' : '教师批改'} · 总份数 ${question.total ?? '—'}`;
        canvas.text(x, top + 1, clip(hint, contentWidth), t.muted);
        canvas.text(x, top + 2, clip(`第 ${question.no || '—'} 题 · ${capacity}`, contentWidth), t.accent);
        const list = frame.confirm ? [...counts].map(([teacher, count]) => `${teacher.name} · ${count} 份`).concat(draft.transfer ? [] : [`规则：${frame.rule || '未填写'}`])
          : selectSource ? question.teachers.map(teacher => `${teacher.name || '未命名教师'} · 剩余 ${Math.max(0, (teacher.need ?? 0) - (teacher.done ?? 0))}`)
            : draft.teachers.map(teacher => `${teacher.name} · ${counts.get(teacher) ?? 0} 份`);
        const lines = frame.confirm ? list.flatMap(line => wrapTerminalLine(line, contentWidth)) : list;
        const visible = Math.max(1, height - top - 6);
        const index = Math.min(frame.index, Math.max(0, lines.length - (frame.confirm ? visible : 1)));
        if (frame.confirm) frame.index = index;
        const start = frame.confirm ? index : Math.max(0, Math.min(index - Math.floor(visible / 2), Math.max(0, lines.length - visible)));
        lines.slice(start, start + visible).forEach((line, offset) => canvas.text(x, top + 3 + offset, clip(frame.confirm ? line : `${start + offset === index ? '›' : ' '} ${line}`, contentWidth), start + offset === index ? t.accent : t.fg));
        if (!lines.length) canvas.text(x, top + 3, '暂无教师', t.dim);
        if (frame.input !== undefined) canvas.text(x, height - 3, clip(`${frame.editRule ? '规则' : '份数（0 移除）'}：${frame.input}`, contentWidth), t.accent);
        canvas.text(x, height - 2, clip(app.message, contentWidth), t.good);
        return canvas.output();
      }
      if (kind === 'exam-create-input') {
        const formVisible = Math.max(1, height - top - 5);
        const selectedType = frame.options.types[frame.values.typeIndex];
        const selectedGrade = frame.options.grades[frame.values.gradeIndex];
        const lines = [
          `考试名称：${frame.values.name || '（未填写）'}${frame.index === 0 ? '  ← 当前' : ''}`,
          `考试类型：${selectedType?.name || '—'}${frame.index === 1 ? '  ← 当前 · ↑↓选择' : ''}`,
          `年级：${selectedGrade?.name || '—'}${frame.index === 2 ? '  ← 当前 · ↑↓选择' : ''}`,
          `开始日期：${frame.values.startDate || '（未填写）'}${frame.index === 3 ? '  ← 当前' : ''}`,
          `结束日期：${frame.values.endDate || '（未填写）'}${frame.index === 4 ? '  ← 当前' : ''}`,
          `考试科目：${frame.options.subjects.map((subject, index) => `${index === frame.subjectIndex ? '›' : ' '} ${frame.values.subjectIds.has(subject.id) ? '[x]' : '[ ]'}${subject.name}`).join('  ')}`,
        ];
        lines.slice(0, formVisible).forEach((line, offset) => canvas.text(x, top + 3 + offset, clip(line, contentWidth), frame.index === offset ? t.accent : t.fg, null, false, contentWidth));
        if (frame.editing) canvas.text(x, height - 3, clip(`输入：${frame.input}▏ · Enter 完成 · Esc取消向导`, contentWidth), t.accent);
        canvas.text(x, height - 2, clip(app.message, contentWidth), t.good);
        return canvas.output();
      }
      if (kind === 'exam-create-confirm') {
        frame.rows.flatMap(line => wrapTerminalLine(line, contentWidth)).slice(0, Math.max(1, height - top - 5)).forEach((line, offset) => canvas.text(x, top + 3 + offset, line, t.amber));
        canvas.text(x, height - 2, 'y 创建考试 / n 或 Esc 取消；提交前会重核选项', t.good);
        return canvas.output();
      }
      if (kind === 'paper-finish-confirm') {
        const lines = [`试卷：${frame.paper.name} · ${frame.paper.subject}`, `教材：${frame.book.name} · ${frame.book.grade} · ${frame.book.volume}`, `关联章节 ${frame.review.length} 个：`, ...frame.review.map(chapter => `${chapter.name} · ID ${chapter.id}`)];
        lines.flatMap(line => wrapTerminalLine(line, contentWidth)).slice(0, Math.max(1, height - top - 5)).forEach((line, offset) => canvas.text(x, top + 3 + offset, line, t.amber));
        canvas.text(x, height - 2, 'y 完成组卷 / n 或 Esc 取消 · 提交前会复核任务和章节', t.good);
        return canvas.output();
      }
      if (kind === 'paper-ai-confirm') {
        frame.rows.flatMap(line => wrapTerminalLine(line, contentWidth)).slice(0, Math.max(1, height - top - 5)).forEach((line, offset) => canvas.text(x, top + 3 + offset, line, t.amber));
        canvas.text(x, height - 2, 'y 生成 AI 试卷 / n 或 Esc 取消；未知结果锁定重试', t.good);
        return canvas.output();
      }
      if (kind === 'paper-ai-config') {
        const lines = [...frame.ratios.map((value, index) => ({ label: `难度 ${index + 1} · ${value}%`, index })),
          ...frame.quantities.map((row, index) => ({ label: `${row.name} · ${row.count} 题`, index: index + 5 })),
          ...['本校资源', '平台资源', '我的资源'].map((source, index) => ({ label: `${frame.sources.includes(source) ? '[x]' : '[ ]'} ${source}`, index: frame.quantities.length + 5 + index }))];
        const start = Math.max(0, Math.min(frame.index - Math.floor(visible / 2), Math.max(0, lines.length - visible)));
        lines.slice(start, start + visible).forEach((row, offset) => canvas.text(x, top + 3 + offset, clip(`${row.index === frame.index ? '› ' : '  '}${row.label}`, contentWidth), row.index === frame.index ? t.accent : t.fg));
        canvas.text(x, height - 2, '↑↓ 选择 · ←→ 调比例/题量 · Space 来源 · s 审核', t.good);
        return canvas.output();
      }
      const hint = frame?.pathInput !== undefined ? 'Enter 保存 XLSX · Esc 取消' : ({
        exams: 'n 创建考试 · v 考场 · m 阅卷 · p 组卷 · [ ] 翻页 · Enter 打开',
        'my-papers': 'Enter 试卷 · e 编辑 · a 答题卡设计 · v 查看答题卡 · g AI组卷 · f 完成组卷 · [ ] 翻页',
        'paper-ai-books': '↑↓ 选教材 · Enter 下一步 · Esc 取消',
        'paper-ai-scope': 'Space 选择 · Tab 章节/知识点 · s 下一步',
        'paper-ai-config': '↑↓ 选择 · ←→ 调整 · Space 切来源 · s 审核',
        'paper-ai-confirm': 'y 生成 · n/Esc 取消',
        'paper-finish-books': '↑↓ 选教材 · Enter 下一步 · Esc 取消',
        'paper-finish-chapters': '↑↓ 浏览 · 空格勾选 · s 复核 · Esc 取消',
        'paper-finish-confirm': 'y 完成组卷 · n/Esc 取消',
        'paper-preview': '↑↓ 浏览题面 · r 刷新 · Esc 返回',
        'paper-sheet': '↑↓ 浏览答题区域 · r 刷新 · Esc 返回',
        'paper-sheet-editor': frame?.answerSheetConfirm ? 'y 保存 · n 取消' : '↑↓ 选择 · ←→ 调整 · Space 切换自动铺满 · s 审核保存',
        'paper-editor': frame?.paperEditorInput ? '输入新值 · Enter 应用 · Esc 取消' : frame?.paperEditorConfirm ? 'y 保存 · n 取消' : '↑↓ 选择 · Enter 编辑 · Space 开关 · ←→ 排序 · J/K 移动题 · s 审核',
        'venue-plans': 'X 导出 · [ ] 翻页 · Enter 打开 · r 刷新',
        'venue-detail': 'X 导出 · Enter 查看座位 · r 刷新',
        'venue-seats': '↑↓/jk 浏览 · Esc/b 返回',
        'venue-export': 't 切班级/考场 · 空格选择 · a/A 全选/清空 · Enter 保存',
        'marking-responses': 's 录分 · S 审核 · [ ] 作答 · n 取下一批 · o 作答图',
        students: 's 扫描 · f 刷新批次 · a 缺考 · d 删除 · Esc 返回',
        subjects: 's 排期 · v 考场 · t 组卷人 · m 阅卷 · Enter 收录',
        'venue-plans': 'n 生成方案 · X 导出 · [ ] 翻页 · Enter 打开',
        'venue-create-grades': `年级 · ${frame?.classType === 3 ? '教学班' : '行政班（按 1/3 切换）'} · Enter 继续`,
        'venue-create-classes': `↑↓ 选择 · Space 勾选 · 当前 ${frame?.selected?.size || 0} 个 · s 下一步`,
        'venue-create-review': '1 行政班 · 3 教学班 · p/n 调人数 · f/r 调起始号 · y 命名',
        'venue-create-name': '输入名称 · Enter 设置参数',
        'venue-create-input': frame?.edit ? '输入数字 · Enter 应用 · Esc 取消' : 'e 编辑 · n 预览并确认',
        'exam-schedule-input': '↑↓/[] 选择字段 · e 编辑 · s 审核',
        'exam-schedule-confirm': 'y 保存 · n 或 Esc 取消',
        'exam-paper-teacher': '↑↓ 选择 · Enter 审核 · Esc 返回',
        'exam-venue-binding': '[ ] 翻页 · Enter 审核 · Esc 返回',
        'exam-marking-config': frame?.config?.status === 'published' ? 'e 转交 · a 分配 · Enter 结果 · r 刷新' : 'e 编辑 · a 分配 · c 发布预检 · r 刷新',
        'exam-marking-check': frame?.publicationCheck?.ok && !app.features?.currentExamPublicationState(frame.subject) ? 'P 确认发布 · r 重查 · Esc 返回' : '↑↓ 浏览 · r 重查 · Esc 返回',
        'exam-marking-assignment': '↑↓ 浏览 · Esc 返回',
        'exam-marking-student': '↑↓ 浏览 · Esc 返回',
      }[kind] || `↑↓/jk 浏览 · ${kind !== 'students' ? 'Enter 打开 · ' : ''}r 刷新 · Esc/b 返回`);
      canvas.text(x, top + 1, clip(hint, contentWidth), t.muted);
      if (kind === 'students' && !app.examScan) canvas.text(x, top + 2, clip('s扫描整场 · f刷新识别批次（手动）', contentWidth), t.accent);
      const rows = frame?.rows || [], index = frame?.index ?? 0;
      const visible = Math.max(1, height - top - 5);
      if (frame?.subjectChoiceConfirm) {
        const lines = kind === 'exam-venue-binding'
          ? [`确认关联考场方案：${frame.subjectChoiceConfirm.name}`, `当前方案：${frame.subject.venue || '未分配'}`, '更换仅影响当前科目场次。']
          : [`确认分配组卷人：${frame.subjectChoiceConfirm.name}`, `当前组卷人：${frame.subject.paperTeacherName || '未分配'}`];
        lines.flatMap(line => wrapTerminalLine(line, contentWidth)).slice(0, visible).forEach((line, offset) => canvas.text(x, top + 3 + offset, line, t.amber));
        canvas.text(x, height - 2, 'y 提交 / n 或 Esc 取消', t.good);
        return canvas.output();
      }
      if (kind === 'venue-create-input') {
        const lines = [`方案：${frame.spec.name}`, `年级：${frame.grade.name} · ${frame.spec.classType === 3 ? '教学班' : '行政班'}`,
          `班级 ${frame.spec.classIds.length} 个 · 每场 ${frame.spec.perRoom} 人`, `起始考场号：${String(frame.spec.startRoom).padStart(3, '0')}`,
          `考号数字前缀：${frame.spec.prefix || '（无）'}`, 'e 依次编辑考场号及前缀，n 预览并确认'];
        lines.slice(0, visible).forEach((line, offset) => canvas.text(x, top + 3 + offset, line, t.fg));
        if (frame.confirm) canvas.text(x, height - 2, '将随机编排所选学生；y 生成 / n 取消', t.amber);
        else canvas.text(x, height - 2, clip(frame.edit ? `${frame.field === 'startRoom' ? '起始考场号' : '前缀'}：${frame.input} · Enter 确认` : app.message, contentWidth), t.good);
        return canvas.output();
      }
      if (kind === 'venue-create-confirm') {
        const context = frame.context;
        const lines = [`确认随机生成考场方案：${context.name}`, `年级 ${context.gradeId} · 班级 ${context.classIds.length} 个 · 学生 ${context.studentCount} 人`, `每场 ${context.perRoom} 人 · 考场号从 ${String(context.startRoom).padStart(3, '0')} 开始`, `考号数字前缀：${context.prefix || '（无）'}`, '提交前会重新核对班级名单和人数。'];
        lines.slice(0, visible).forEach((line, offset) => canvas.text(x, top + 3 + offset, clip(line, contentWidth), t.amber));
        canvas.text(x, height - 2, 'y 生成 / n 或 Esc 取消', t.good);
        return canvas.output();
      }
      if (kind === 'exam-schedule-input') {
        const lines = frame.rows.flatMap((row, index) => [
          `${index === Math.floor(frame.index / 3) ? '›' : ' '} ${row.subject}`,
          `  日期 ${row.date} · 开始 ${row.start || '未设'} · 结束 ${row.end || '未设'}`,
        ]);
        lines.slice(0, visible).forEach((line, offset) => canvas.text(x, top + 3 + offset, clip(line, contentWidth), t.fg));
        const field = ['日期', '开始', '结束'][frame.index % 3];
        canvas.text(x, height - 2, clip(frame.edit ? `${field}：${frame.input} · Enter 应用` : '↑↓/[] 选择字段 · e 编辑 · s 审核 · Esc 取消', contentWidth), t.good);
        return canvas.output();
      }
      if (kind === 'exam-schedule-confirm') {
        const lines = frame.context.rows.map((row, index) => `${frame.context.subjects[index].name} · ${row.date} ${row.start}–${row.end}`);
        lines.slice(0, visible).forEach((line, offset) => canvas.text(x, top + 3 + offset, clip(line, contentWidth), t.amber));
        canvas.text(x, height - 2, '确认保存全部科目时间？y 保存 / n 或 Esc 取消', t.good);
        return canvas.output();
      }
      if (kind === 'venue-create-name') {
        canvas.text(x, top + 3, '输入方案名称，最多 100 字：', t.dim);
        canvas.text(x, top + 5, clip(frame.value, contentWidth), t.accent);
        canvas.text(x, height - 2, 'Enter 设置考场号和考号前缀 · Esc 返回', t.good);
        return canvas.output();
      }
      if (kind === 'venue-create-review') {
        (frame.summaryRows || []).slice(0, visible).forEach((line, offset) => canvas.text(x, top + 3 + offset, clip(line, contentWidth), t.fg));
        canvas.text(x, height - 2, 'p/n 调每场人数 · f/r 调起始号 · y 设置方案名 · Esc 取消', t.good);
        return canvas.output();
      }
      if (kind === 'venue-create-grades') {
        rows.slice(0, visible).forEach((row, offset) => canvas.text(x, top + 3 + offset, clip(`${offset === index ? '›' : ' '} ${row.name} · ${row.id}`, contentWidth), offset === index ? t.accent : t.fg));
        canvas.text(x, height - 2, '1 行政班 · 3 教学班 · Enter 加载名单', t.good);
        return canvas.output();
      }
      if (frame?.publicationConfirm) {
        const lines = ['确认发布并开始阅卷？', `${scope} · 试卷 ${frame.subject.paperId}`, '提交前会重新检查答题卡和教师分配。'];
        lines.flatMap(line => wrapTerminalLine(line, contentWidth)).slice(0, visible).forEach((line, offset) => canvas.text(x, top + 3 + offset, line, t.amber));
        canvas.text(x, height - 2, 'y 发布 / n 或 Esc 取消', t.good);
        return canvas.output();
      }
      if (frame?.intakeConfirm) {
        const { title: confirmation, student, warning } = frame.intakeConfirm;
        const lines = [`确认${confirmation}：${student.name || `学生 ${student.id}`} · 考号 ${student.examNo || '—'}`, warning];
        lines.flatMap(line => wrapTerminalLine(line, contentWidth)).slice(0, visible).forEach((line, offset) => canvas.text(x, top + 3 + offset, line, t.amber));
        canvas.text(x, height - 2, 'y 确认 / n 或 Esc 取消', t.good);
        return canvas.output();
      }
      if (kind === 'paper-editor') {
        const offset = Math.min(frame.scroll || 0, Math.max(0, rows.length - visible));
        frame.scroll = offset;
        rows.slice(offset, offset + visible).forEach((line, rowIndex) => {
          const display = offset + rowIndex;
          const active = display === index;
          canvas.text(x, top + 3 + rowIndex, clip(`${active ? '›' : ' '} ${line}`, contentWidth), active ? t.accent : t.fg);
        });
        if (frame.paperEditorConfirm) canvas.text(x, height - 3, '确认保存？提交前会重新核验预览版本和任务状态', t.amber);
        else if (frame.paperEditorInput) canvas.text(x, height - 3, clip(`输入：${frame.paperEditorInput.value}▏`, contentWidth), t.accent);
        canvas.text(x, height - 2, clip(app.message, contentWidth), t.good);
        return canvas.output();
      }
      if (['marking-responses', 'paper-preview', 'paper-sheet', 'exam-marking-check', 'exam-marking-assignment', 'exam-marking-student'].includes(kind)) {
        const marking = kind === 'marking-responses';
        const preview = frame.scoreConfirm ? frame.rows.flatMap((row, index) => frame.drafts.has(row.id) ? [`第 ${index + 1} 份：${frame.drafts.get(row.id).join(' / ')}`] : []) : null;
        const lines = (marking ? preview || app.currentExamMarkingLines(frame) : rows).flatMap(line => wrapTerminalLine(line, contentWidth));
        const offset = Math.min(frame.scroll, Math.max(0, lines.length - visible));
        frame.scroll = offset;
        lines.slice(offset, offset + visible).forEach((line, index) => canvas.text(x, top + 3 + index, line, t.fg));
        if (!lines.length) canvas.text(x, top + 3, app.busy ? '正在读取…' : '暂无可显示的内容。', t.dim);
        if (frame.rescoreInput !== undefined) canvas.text(x, height - 3, clip(`新得分：${frame.rescoreInput} · Enter 校验 / Esc 取消`, contentWidth), t.accent);
        if (frame.rescoreConfirm) {
          const scores = frame.rescoreScores || [];
          canvas.text(x, height - 3, clip(`确认改分：${scores.join('、')}`, contentWidth), t.amber);
        }
        if (frame.scoreInput !== undefined) canvas.text(x, height - 3, clip(`得分：${frame.scoreInput} · Enter 暂存 / Esc 取消`, contentWidth), t.accent);
        canvas.text(x, height - 2, clip(frame.scoreConfirm ? '↑↓ 审核 · y 提交 / n 取消' : frame.rescoreConfirm ? 'y 提交 / n 或 Esc 取消' : kind === 'exam-marking-student' ? `${frame.rescoreInput !== undefined ? 'Enter 校验 · ' : ''}e 改分 · r 刷新 · Esc 返回` : app.message, contentWidth), t.good);
        return canvas.output();
      }
      const start = Math.max(0, Math.min(index - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
      if (kind === 'students' && app.examScan?.frame === frame && app.examScan.phase === 'device') {
        canvas.text(x, top + 2, clip('考试扫描仪 · ↑↓选择设备 · Enter 连接并扫描 · Esc 取消', contentWidth), t.accent);
        const devices = app.examScanner?.deviceNames || [];
        devices.slice(0, Math.max(1, height - top - 7)).forEach((name, offset) => canvas.text(x, top + 4 + offset, clip(`${offset === (app.examScan.deviceIndex || 0) ? '›' : ' '} ${name}`, contentWidth), offset === (app.examScan.deviceIndex || 0) ? t.accent : t.fg));
        if (!devices.length) canvas.text(x, top + 4, '未发现可用扫描仪', t.dim);
        canvas.text(x, height - 2, clip(app.message, contentWidth), t.good);
        return canvas.output();
      }
      rows.slice(start, start + visible).forEach((row, offset) => {
        const label = row.name || `#${row.id}`;
        const text = kind === 'paper-ai-scope' ? [`${frame.selected.has(`${frame.rangeKind}:${row.id}`) ? '[x]' : '[ ]'} ${label}`, `${frame.rangeKind === 'chapters' ? '章节' : '知识点'} ${row.id}`]
          : kind === 'paper-ai-books' ? [label, row.grade, row.volume, row.press, `学科 ${row.subject}`]
          : kind === 'paper-finish-chapters' ? [`${frame.selected.has(row.id) ? '[x]' : '[ ]'} ${label}`, `层级 ${row.level}`, `章节 ${row.id}`]
          : kind === 'paper-finish-books' ? [label, row.grade, row.volume, row.press, `学科 ${row.subject}`]
          : kind === 'exam-venue-binding' ? [label, row.grade, row.configured ? '当前方案' : '', row.classes.join('、')]
          : kind === 'venue-create-classes' ? [`${frame.selected.has(row.id) ? '[x]' : '[ ]'} ${label}`, `学生 ${row.studentCount}`, row.gradeId]
          : kind === 'exam-paper-teacher' ? [label, row.configured ? '已配置' : '可选择']
          : kind === 'exam-marking-config' ? [`第 ${row.no || '—'} 题`, row.name, `已批 ${row.done}/${row.total ?? '—'}`, `${row.teachers.length} 位教师`]
          : kind === 'exam-marking-venues' ? [label, `${row.seats.length} 人`]
          : kind === 'exam-marking-results' ? [label, row.group, `座位 ${row.seat || '—'}`, !row.result ? '暂无结果' : row.result.status === 'absent' ? '缺考' : row.result.scores.some(score => score !== null) ? '有得分' : '未出分']
        : kind === 'my-papers' ? [label, row.subject, row.grade, new Map([['draft', '待组卷'], ['papering', '组卷中'], ['done', '组卷完成'], ['examed', '已开始考试']]).get(row.status) || '未知状态', row.savedAt || row.assignedAt, row.assignedBy]
          : kind === 'marking-tasks' ? [label, row.subject, row.model === 'ai' ? 'AI 复核' : '教师阅卷', ({ pending: '待批改', processing: '批改中', done: '已完成' })[row.status], `${row.questions.length} 题`, row.publisher, row.publishedAt]
          : kind === 'marking-questions' ? [`第 ${row.no} 题`, row.type, `已批 ${row.done}/${row.total}`, `满分 ${row.full ?? '—'}`]
            : kind === 'venue-plans' ? [label, row.grade, row.classes.join('、'), row.time, row.author]
          : kind === 'venue-detail' ? [label, `${row.count ?? row.students.length} 人`]
            : kind === 'venue-export' ? [frame.selected.has(row.id) ? '[x]' : '[ ]', label, `${row.count ?? '—'} 人`]
              : kind === 'venue-seats' ? [row.name || '—', row.className, `考号 ${row.examNo || '—'}`, `考场 ${row.roomNo || '—'}`, `座位 ${row.seatNo || '—'}`]
                : kind === 'exams' ? [label, row.grade, row.type, [row.start, row.end].filter(Boolean).join('～'), row.subjects.join('、')]
          : kind === 'subjects' ? [label, row.paperTeacherName ? `组卷 ${row.paperTeacherName}` : '', row.venue, row.venueRooms === null ? '' : `${row.venueRooms} 个考场`, `试卷 ${row.paperStatus || '—'}`, `收录 ${row.collection || '—'}`, `阅卷 ${row.marking || '—'}`, `批改 ${row.grading || '—'}`]
            : kind === 'rooms' ? [label, `应到 ${row.total ?? '—'}`, `已录 ${row.collected ?? '—'}`, `缺考 ${row.absent ?? '—'}`]
              : [label, row.status, `页数 ${row.processed ?? '—'}/${row.total ?? '—'}`, row.examNo ? `考号 ${row.examNo}` : ''];
        const active = start + offset === index;
        canvas.text(x, top + 3 + offset, clip(`${active ? '›' : ' '} ${text.filter(Boolean).join(' · ')}`, contentWidth), active ? t.accent : t.fg);
      });
      if (!rows.length) canvas.text(x, top + 3, app.busy ? '正在读取…' : '当前没有可显示的记录。', t.dim);
      canvas.text(x, height - 2, clip(app.message, contentWidth), t.good);
      return canvas.output();
    }
    if (app.browsePage === 'exam-scores' && app.examScoreReportView) {
      const view = app.examScoreReportView;
      if (view.studentDetail) {
        const { student, index } = view.studentDetail;
        const lines = app.examScoreStudentDetailLines;
        const visible = Math.max(1, height - 16);
        const start = Math.max(0, Math.min(index - Math.floor(visible / 2), Math.max(0, lines.length - visible)));
        canvas.text(x, 7, clip(`逐题成绩 · ${student.name || `学生 ${student.id}`} · ${student.className}`, contentWidth), t.accent);
        canvas.text(x, 8, '只读 · ↑↓/jk 滚动 · r 刷新 · Esc/b 返回', t.muted, null, false, contentWidth);
        lines.slice(start, start + visible).forEach((line, offset) => canvas.text(x, 11 + offset, clip(line, contentWidth), start + offset === index ? t.accent : t.fg));
        if (!lines.length) canvas.text(x, 11, app.busy ? '正在读取逐题成绩…' : '暂无逐题成绩。', t.dim);
        canvas.text(x, height - 2, app.message, t.good, null, false, contentWidth);
        return canvas.output();
      }
      if (view.stage === 'classes') {
        if (view.exportStage === 'classes') {
          canvas.text(x, 7, clip(`${view.row.exam_name} · ${view.row.subject_name} · 全科成绩导出 · 行政班`, contentWidth), t.dim);
          canvas.text(x, 8, clip('↑↓/jk移动 · 空格勾选 · a全选 · A清空 · Enter读取成绩 · b返回', contentWidth), t.muted, null, false, contentWidth);
          const options = view.exportClasses || [];
          const visible = Math.max(1, height - 15);
          const start = Math.max(0, Math.min(view.exportIndex - Math.floor(visible / 2), Math.max(0, options.length - visible)));
          options.slice(start, start + visible).forEach((item, offset) => {
            const index = start + offset;
            canvas.text(x, 10 + offset, clip(`${index === view.exportIndex ? '›' : ' '} ${view.exportSelected.includes(item.id) ? '[x]' : '[ ]'} ${item.name} · ${item.studentCount} 人`, contentWidth), index === view.exportIndex ? t.accent : t.fg);
          });
          if (!options.length) canvas.text(x, 10, '没有可选行政班。', t.dim);
          canvas.text(x, height - 2, clip(app.message, contentWidth), t.good, null, false, contentWidth);
          drawAccountPicker(app, canvas, t, width);
          return canvas.output();
        }
        if (['preview', 'path'].includes(view.exportStage)) {
          const groups = view.exportReport.classes;
          const group = groups[view.exportIndex] || { class: { name: '' }, rows: [] };
          canvas.text(x, 7, clip(`${view.row.exam_name} · 全科成绩预览 · ${group.class.name} · ${group.rows.length} 人`, contentWidth), t.dim);
          canvas.text(x, 8, clip('↑↓切换班级 · [ ]翻成绩行 · x 输入 XLSX 路径导出 · b返回班级 · 分数只读', contentWidth), t.muted, null, false, contentWidth);
          const columns = ['学生姓名', '考号', ...view.exportReport.subjects.map(subject => subject.name), '总分'];
          canvas.text(x, 10, clip(columns.join(' │ '), contentWidth), t.accent);
          const rows = group.rows || [];
          const visible = Math.max(1, height - 15);
          const start = Math.max(0, Math.min(view.exportIndexRow || 0, Math.max(0, rows.length - visible)));
          rows.slice(start, start + visible).forEach((student, offset) => {
            const values = [student.name, student.examNo, ...view.exportReport.subjects.map(subject => student.scores.get(subject.id) ?? '—'), student.total ?? '—'];
            canvas.text(x, 11 + offset, clip(values.join(' │ '), contentWidth), t.fg, null, false, contentWidth);
          });
          if (!rows.length) canvas.text(x, 11, '该班没有成绩记录。', t.dim);
          if (view.exportStage === 'path') canvas.text(x, height - 3, clip(`保存路径：${view.exportPathInput}▏ · Enter 保存 · Esc 取消`, contentWidth), t.accent, null, false, contentWidth);
          canvas.text(x, height - 2, clip(app.message, contentWidth), t.good, null, false, contentWidth);
          drawAccountPicker(app, canvas, t, width);
          return canvas.output();
        }
        canvas.text(x, 7, clip(`${view.row.exam_name} · ${view.row.subject_name} · 选择${view.classType === 'admin' ? '行政' : '教学'}班统计范围`, contentWidth), t.dim);
        canvas.text(x, 8, '↑↓/jk移动 · 空格勾选 · a全选 · A清空 · t切换班型 · Enter查询 · x全科导出 · b返回', t.muted, null, false, contentWidth);
        const options = view.classOptions || [];
        const visible = Math.max(1, height - 15);
        const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, options.length - visible)));
        options.slice(start, start + visible).forEach((item, offset) => {
          const index = start + offset;
          const selected = view.selectedClasses.includes(item.id);
          canvas.text(x, 10 + offset, clip(`${index === view.index ? '›' : ' '} ${selected ? '[x]' : '[ ]'} ${item.name}`, contentWidth), index === view.index ? t.accent : t.fg);
        });
        if (!options.length) canvas.text(x, 10, '该类型没有可选班级。', t.dim);
        canvas.text(x, height - 2, app.message, t.good, null, false, contentWidth);
        drawAccountPicker(app, canvas, t, width);
        return canvas.output();
      }
      const report = view.report || { rows: [] };
      const labels = { distribution: '班级分数段分布', questions: '题目得分率', knowledge: '知识点掌握率', students: '学生成绩' };
      canvas.text(x, 7, clip(`${view.row.exam_name} · ${view.row.subject_name} · ${labels[view.tab]} · ${view.selectedClasses.length} 个班`, contentWidth), t.dim);
      canvas.text(x, 8, `1 分布 · 2 题目 · 3 知识点 · 4 学生${view.tab === 'students' ? ' · Enter 逐题' : ''} · r 刷新 · b 范围`, t.muted, null, false, contentWidth);
      if (view.tab === 'distribution') canvas.text(x, 9, `学生 ${report.studentCount ?? '—'} · 平均 ${report.average ?? '—'} · 中位 ${report.median ?? '—'}`, t.dim);
      else if (view.tab === 'questions') canvas.text(x, 9, `平均得分率 ${report.averageRate ?? '—'} · 最低 ${report.lowestRate ?? '—'} · 最低题号 ${report.lowestQuestionNo ?? '—'}`, t.dim);
      else if (view.tab === 'knowledge') canvas.text(x, 9, `平均掌握率 ${report.averageRate ?? '—'} · 低于70% ${report.below70 ?? '—'} · 高于85% ${report.above85 ?? '—'}`, t.dim);
      else canvas.text(x, 9, `平均 ${report.average ?? '—'} · 最高 ${report.highest ?? '—'} · 未达标 ${report.notPassCount ?? '—'}`, t.dim);
      const rows = report.rows || [];
      const visible = Math.max(1, height - 16);
      const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
      rows.slice(start, start + visible).forEach((row, offset) => {
        const index = start + offset;
        const detail = view.tab === 'distribution' ? `${row.className || `班级 ${row.classId}`} · 分数段 ${row.bands.join(' / ')}`
          : view.tab === 'questions' ? `第 ${row.no ?? '—'} 题 ${row.type} · 满分 ${row.score ?? '—'} · 平均 ${row.average ?? '—'} · 得分率 ${row.rate ?? '—'}`
            : view.tab === 'knowledge' ? `${row.name || `知识点 ${row.id}`} · 掌握率 ${row.rate ?? '—'}`
              : `${row.name || `学生 ${row.id}`} · ${row.absent ? '缺考' : row.total ?? '未出分'} · 班/年级排名 ${row.classRank ?? '—'}/${row.gradeRank ?? '—'} · ${row.className}${row.examNo ? ` · 考号 ${row.examNo}` : ''}`;
        canvas.text(x, 11 + offset, clip(`${index === view.index ? '›' : ' '} ${detail}`, contentWidth), index === view.index ? t.accent : t.fg);
      });
      if (!rows.length) canvas.text(x, 11, '该统计页暂无数据。', t.dim);
      canvas.text(x, height - 2, app.message, t.good, null, false, contentWidth);
      drawAccountPicker(app, canvas, t, width);
      return canvas.output();
    }
    if (app.printablePaperView) {
      const view = app.printablePaperView;
      const groups = Array.isArray(view.paper?.groups) ? view.paper.groups : [];
      const lines = [`试卷：${view.paper.name || view.paperId}`, `答案：${view.answer ? '包含' : '隐藏'}`, `PDF 任务：${view.taskId || '尚未创建'} · 状态 ${view.taskStatus === 0 ? '生成中' : view.taskStatus === 1 ? '完成' : view.taskStatus === 2 ? '失败' : '未查询'}`];
      groups.forEach((group, index) => {
        lines.push(`题组 ${index + 1} · ${group.title || group.name || ''}`);
        (Array.isArray(group.ques_list) ? group.ques_list : []).forEach((question, questionIndex) => {
          const text = String(question.content || question.text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
          lines.push(`  题目 ${question.no ?? questionIndex + 1} · ${question.q_type_name || ''}${text ? ` · ${text.slice(0, 100)}` : ''}`);
        });
      });
      const visible = Math.max(1, height - 15);
      const start = Math.max(0, Math.min(view.scroll || 0, Math.max(0, lines.length - visible)));
      canvas.text(x, 8, '打印预览 · 只读', t.accent);
      lines.slice(start, start + visible).forEach((line, index) => canvas.text(x, 10 + index, clip(line, contentWidth), t.fg));
      canvas.text(x, height - 3, app.message, t.good);
      if (view.downloadPathInput !== undefined) canvas.text(x, 8, clip(`PDF 保存路径：${view.downloadPathInput}▏`, contentWidth), t.accent);
      canvas.text(x, height - 2, 'a 答案 · g 生成(确认) · r 查状态 · d 本地保存 · o 浏览器打开 · Esc 返回', t.dim);
      drawConfirmDialog(app, canvas, t, width);
      drawAccountPicker(app, canvas, t, width);
      return canvas.output();
    }
    if (app.paperQuestionPicker) {
      const picker = app.paperQuestionPicker;
      const visible = Math.max(1, height - 15);
      const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.questions.length - visible)));
      const title = picker.mode === 'verify' ? '选择单题校验' : picker.mode === 'reparse' ? '选择单题重新解析' : picker.mode === 'parse' ? '选择单题解析查询' : picker.mode === 'save-parse' ? '选择保存解析结构题目' : '选择待删除切题 · 删除后至少保留一道';
      canvas.text(x, 9, `${title} · ${picker.questions.length} 项`, t.accent);
      picker.questions.slice(start, start + visible).forEach((question, offset) => {
        const index = start + offset;
        const questionId = question.id ?? question.question_index ?? '索引缺失';
        const text = String(question.content || question.text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        canvas.text(x, 11 + offset, clip(`${index === picker.index ? '›' : ' '} ${questionId} · ${text.slice(0, 100)}`, contentWidth), index === picker.index ? t.accent : t.fg);
      });
      canvas.text(x, height - 3, '↑↓/j/k 选择 · Enter 继续确认 · Esc 取消', t.dim);
      drawAccountPicker(app, canvas, t, width);
      return canvas.output();
    }
    if (app.resourceExternalBookPicker) {
      const picker = app.resourceExternalBookPicker;
      canvas.text(x, 9, `外部资源${picker.label} · ${picker.options.length} 项`, t.accent);
      const visible = Math.max(1, height - 15);
      const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.options.length - visible)));
      picker.options.slice(start, start + visible).forEach((option, offset) => {
        const index = start + offset;
        canvas.text(x, 11 + offset, clip(`${index === picker.index ? '›' : ' '} ${option.name} · ${picker.label} ID ${option.id} · ${option.book.book_name || option.book.name || option.book_id || option.book.id}`, contentWidth), index === picker.index ? t.accent : t.fg);
      });
      canvas.text(x, height - 3, '↑↓/j/k 选择 · Enter 应用 · Esc 取消', t.dim);
      drawAccountPicker(app, canvas, t, width);
      return canvas.output();
    }
    if (app.materialAddFlow) {
      const flow = app.materialAddFlow;
      if (flow.step === 'catalog') {
        const visible = Math.max(1, height - 15);
        const start = Math.max(0, Math.min(flow.index - Math.floor(visible / 2), Math.max(0, flow.catalogs.length - visible)));
        canvas.text(x, 9, `素材登记 · 章节 ${flow.catalogs.length} 项`, t.accent);
        flow.catalogs.slice(start, start + visible).forEach((row, offset) => {
          const index = start + offset;
          canvas.text(x, 11 + offset, clip(`${index === flow.index ? '›' : ' '}${'  '.repeat(row.depth)} ${row.name}${row.children.length ? ' · 目录' : ''}`, contentWidth), index === flow.index ? t.accent : t.fg);
        });
        canvas.text(x, height - 3, '↑↓/jk选章节叶节点 · Enter继续 · Esc取消', t.dim);
      } else if (flow.step === 'path') {
        canvas.text(x, 9, `素材登记 · 目标章节 ${flow.catalogName}`, t.accent);
        canvas.text(x, 12, clip(`本地文件：${flow.pathInput || '（输入路径）'}▏`, contentWidth), t.fg);
        canvas.text(x, height - 3, '输入单个本地文件路径 · Enter上传 · Esc取消', t.dim);
      } else if (flow.step === 'review' || flow.step === 'edit') {
        canvas.text(x, 9, `素材登记复核 · ${flow.items.length} 项 · 章节 ${flow.catalogName}`, t.accent);
        const visible = Math.max(1, height - 15);
        flow.items.slice(0, visible).forEach((item, index) => canvas.text(x, 11 + index, clip(`${index === flow.index ? '›' : ' '} ${item.name} · 分类${item.material_type} · 共享${item.share === 2 ? '本校' : '自己'} · ${item.transcode_status}`, contentWidth), index === flow.index ? t.accent : t.fg));
        if (flow.step === 'edit') canvas.text(x, height - 3, `编辑${flow.field} · Tab切字段 · ↑↓分类/←→共享 · Enter完成`, t.dim);
        else canvas.text(x, height - 3, '↑↓选择 · e编辑 · a加文件 · n移除 · Enter登记确认 · Esc退出', t.dim);
      }
      canvas.text(x, height - 2, app.message, t.good);
      drawConfirmDialog(app, canvas, t, width);
      drawAccountPicker(app, canvas, t, width);
      return canvas.output();
    }
    if (app.resourceExternalCatalogPicker) {
      const picker = app.resourceExternalCatalogPicker;
      const visible = Math.max(1, height - 15);
      const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.rows.length - visible)));
      canvas.text(x, 9, `外部教材章节 · ${picker.rows.length} 项`, t.accent);
      picker.rows.slice(start, start + visible).forEach((row, offset) => {
        const index = start + offset;
        const label = row.name || row.c_name || `章节 ${row.id ?? row.c_id}`;
        canvas.text(x, 11 + offset, clip(`${index === picker.index ? '›' : ' '}${'  '.repeat(row.depth)} ${label}${row.children.length ? ' · 目录' : ''}`, contentWidth), index === picker.index ? t.accent : t.fg);
      });
      canvas.text(x, height - 3, '↑↓/j/k 选择 · Enter 选叶节点 · Esc 取消', t.dim);
      drawAccountPicker(app, canvas, t, width);
      return canvas.output();
    }
    if (app.externalQuestionCopy?.step === 'catalog') {
      const picker = app.externalQuestionCopy;
      const visible = Math.max(1, height - 15);
      const start = Math.max(0, Math.min(picker.catalogIndex - Math.floor(visible / 2), Math.max(0, picker.rows.length - visible)));
      canvas.text(x, 9, `外部题目复制目标章节 · ${picker.rows.length} 项`, t.accent);
      picker.rows.slice(start, start + visible).forEach((row, offset) => {
        const index = start + offset;
        const label = row.name || row.c_name || `章节 ${row.id ?? row.c_id}`;
        canvas.text(x, 11 + offset, clip(`${index === picker.catalogIndex ? '›' : ' '}${'  '.repeat(row.depth)} ${label}${row.children.length ? ' · 目录' : ''}`, contentWidth), index === picker.catalogIndex ? t.accent : t.fg);
      });
      canvas.text(x, height - 3, '↑↓/j/k 选择叶节点 · Enter 继续 · Esc 取消', t.dim);
      drawConfirmDialog(app, canvas, t, width);
      drawAccountPicker(app, canvas, t, width);
      return canvas.output();
    }
    if (app.externalQuestionCopy?.step === 'convert') {
      const copy = app.externalQuestionCopy;
      const question = copy.question || {};
      const visible = Math.max(1, height - 17);
      const start = Math.max(0, Math.min(copy.knowledgeIndex, Math.max(0, copy.knowledge.length - visible)));
      canvas.text(x, 8, `外部题目转换 ${copy.unconverted.indexOf(question) + 1}/${copy.unconverted.length} · ${question.origin_id}`, t.accent);
      canvas.text(x, 10, clip(`题型：${copy.questionTypes[copy.typeIndex]?.name || '请选择'} · ←→/t 切换`, contentWidth), t.fg);
      canvas.text(x, 11, '知识点：空格勾选/取消（至少一个，最多十个）', t.dim);
      copy.knowledge.slice(start, start + visible).forEach((item, offset) => {
        const index = start + offset;
        canvas.text(x, 13 + offset, clip(`${index === copy.knowledgeIndex ? '›' : ' '}[${copy.selectedKnowledge.includes(item.id) ? 'x' : ' '}] ${item.name} · ${item.id}`, contentWidth), index === copy.knowledgeIndex ? t.accent : t.fg);
      });
      canvas.text(x, height - 3, '↑↓/jk知识点 · 空格勾选 · ←→/t题型 · n下一题/完成 · Esc取消', t.dim);
      drawConfirmDialog(app, canvas, t, width);
      drawAccountPicker(app, canvas, t, width);
      return canvas.output();
    }
    if (app.resourceCopyPicker) {
      const picker = app.resourceCopyPicker;
      const visible = Math.max(1, height - 15);
      const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.handouts.length - visible)));
      canvas.text(x, 9, `目标讲义 ${picker.handouts.length} 项 · 选择后仍需确认复制`, t.accent);
      picker.handouts.slice(start, start + visible).forEach((handout, offset) => {
        const index = start + offset;
        const name = handout.name || handout.title || `讲义 ${handout.id}`;
        canvas.text(x, 11 + offset, clip(`${index === picker.index ? '›' : ' '} ${name}`, contentWidth), index === picker.index ? t.accent : t.fg);
      });
      canvas.text(x, height - 3, `${Math.min(start + 1, picker.handouts.length)}-${Math.min(start + visible, picker.handouts.length)}/${picker.handouts.length} · ↑↓选 [ ]翻页 Enter继续 Esc退`, t.dim);
      drawAccountPicker(app, canvas, t, width);
      drawConfirmDialog(app, canvas, t, width);
      return canvas.output();
    }
    if (app.browsePage === 'paper-tasks' && app.paperUploadFlow) {
      const flow = app.paperUploadFlow;
      if (flow.step === 'book') {
        const visible = Math.max(1, height - 15);
        const start = Math.max(0, Math.min(flow.index - Math.floor(visible / 2), Math.max(0, flow.books.length - visible)));
        canvas.text(x, 9, `选择试卷解析教材 · ${flow.books.length} 项`, t.accent);
        flow.books.slice(start, start + visible).forEach((book, offset) => {
          const index = start + offset;
          const label = `${book.subject_name || book.subject_id} · ${book.press_name || book.press_id} · ${book.grade_name || book.grade_id} · ${book.volume_name || book.volume_id} · ${book.book_name || book.name || book.book_id || book.id}`;
          canvas.text(x, 11 + offset, clip(`${index === flow.index ? '›' : ' '} ${label}`, contentWidth), index === flow.index ? t.accent : t.fg);
        });
        canvas.text(x, height - 3, '↑↓/jk 选择 · Enter 确认教材 · Esc 取消', t.dim);
        drawConfirmDialog(app, canvas, t, width);
        return canvas.output();
      }
      if (flow.step === 'paths') {
        canvas.text(x, 9, '输入本地试卷路径', t.accent);
        canvas.text(x, 11, clip(`${flow.input || ''}▏`, contentWidth), t.fg);
        canvas.text(x, height - 3, '单 PDF 或 PNG/JPG 路径；多图用英文逗号分隔 · Enter 继续 · Esc 取消', t.dim);
        return canvas.output();
      }
    }
    if (app.recordedDetail) return renderRecordedDetail(app, canvas, t, x, width, height);
    if (app.questionEditor) return renderQuestionEditor(app, canvas, t, x, width, height);
    if (app.browsePage === 'paper-tasks' && app.paperTaskDetail) {
      const detail = app.paperTaskDetail;
      canvas.text(x, 7, `解析任务 ${detail.task_id} · ${detail.file_name || ''} · 状态 ${detail.status}`, t.accent, null, true);
      const parse = app.paperTaskParseResult;
      const savedCount = parse?.parse_result?.filter(question => question?.ai_status === 'saved').length || 0;
      const totalCount = parse?.parse_result?.length || 0;
      canvas.text(x, 9, '↑↓滚动 · q解析 · A全题校验 · V单题校验 · R重解析 · K提交AI解析 · S逐题保存 · U全部入库 · C完成 · v原始 · r刷新', t.dim);
      canvas.text(x, 10, `流程：1校验 · 2全题保存${totalCount ? ` ${savedCount}/${totalCount}` : ''} · 3题库入库${app.features?.paperBulkUploadedTasks?.has(Number(detail.task_id)) ? ' 已完成' : ''} · 4完成任务${app.features?.paperUploadCompleteTasks?.has(Number(detail.task_id)) ? ' 已完成' : ''}`, t.muted);
      let lines;
      if (app.paperTaskRawDetail) {
        const sanitize = (value, key = '') => {
          if (/token|secret|authorization|credential|signature|policy|accesskey|security/i.test(key)) return '[已隐藏]';
          if (Array.isArray(value)) return value.map(item => sanitize(item));
          if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, sanitize(item, field)]));
          if (typeof value === 'string') {
            try { const url = new URL(value); if (url.protocol === 'http:' || url.protocol === 'https:') { url.search = ''; url.hash = ''; return url.toString(); } } catch {}
          }
          return value;
        };
        lines = JSON.stringify(sanitize(app.paperTaskParseResult ? { ...detail, manual_parse_result: app.paperTaskParseResult } : detail), null, 2).split('\n');
      }
      else {
        const structure = detail.structure_result && typeof detail.structure_result === 'object' ? detail.structure_result : {};
        const questions = Array.isArray(structure.questions) ? structure.questions : [];
        const files = Array.isArray(structure.files) ? structure.files : [];
        const pages = Array.isArray(structure.pages) ? structure.pages : [];
        lines = [`解析状态：${detail.status ?? '-'}`, `结构结果：${detail.structure_result ? '已提供' : '未提供'}`, `题目：${questions.length} 项`, `文件：${files.length} 项`, `页面：${pages.length} 项`];
        questions.forEach((question, index) => {
          const text = String(question.content || question.text || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
          lines.push(`题目 ${question.id ?? question.question_index ?? index + 1} · ${question.q_type_name || question.type_name || '类型未标注'}${text ? ` · ${text.slice(0, 100)}` : ''}`);
        });
        files.forEach((file, index) => {
          const label = file.name || file.file_name || file.type || file.file_type || `附件 ${index + 1}`;
          const url = file.url || file.file_url || file.image_url;
          let host = '';
          try { host = new URL(url).host; } catch {}
          lines.push(`附件 ${index + 1} · ${label}${host ? ` · ${host}` : ''}`);
        });
        pages.forEach((page, index) => {
          const label = page.page_no ?? page.page ?? page.index ?? index + 1;
          const url = page.image_url || page.file_url || page.url;
          let host = '';
          try { host = new URL(url).host; } catch {}
          lines.push(`页面 ${label}${host ? ` · ${host}` : ''}`);
        });
        if (app.paperTaskParseResult) {
          lines.push('手动解析结果（只读）：');
          const parse = app.paperTaskParseResult;
          lines.push(`状态：${parse.status ?? '-'}`);
          const parsedQuestions = Array.isArray(parse.parse_result) ? parse.parse_result : [];
          if (parsedQuestions.length) parsedQuestions.forEach((question, index) => {
            const questionId = question.id ?? question.question_index ?? index + 1;
            const text = String(question.content || question.text || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
            lines.push(`解析题目 ${questionId}${text ? ` · ${text.slice(0, 100)}` : ''}`);
          });
          else lines.push('解析结果：暂无题目列表');
        }
        if (!detail.structure_result) lines.push('当前状态未返回可展示的切题结构');
      }
      const visible = Math.max(1, height - 15);
      const maxScroll = Math.max(0, lines.length - visible);
      const start = Math.max(0, Math.min(app.paperTaskDetailScroll || 0, maxScroll));
      lines.slice(start, start + visible).forEach((line, index) => canvas.text(x, 12 + index, clip(line, contentWidth), t.fg));
      canvas.text(x, height - 3, app.message, t.good);
      canvas.text(x, height - 2, '接口：PAPER_CUT /api/extract/detail', t.muted);
      drawAccountPicker(app, canvas, t, width);
      drawConfirmDialog(app, canvas, t, width);
      return canvas.output();
    }
    if (app.lessonAnalysisFilters) return renderLessonAnalysisFilters(app, canvas, t, x, width, height);
    if (app.lessonAnalysisReport) return renderLessonAnalysisReport(app, canvas, t, x, width, height);
    if (app.lessonAnalysisToolView) return renderLessonAnalysisToolUse(app, canvas, t, x, width, height);
    if (app.lessonAnalysisScoreDetailView) return renderLessonAnalysisScoreDetail(app, canvas, t, x, width, height);
    if (app.lessonAnalysisScorePicker) return renderLessonAnalysisScores(app, canvas, t, x, width, height);
    if (app.recordedFilterPicker) return renderRecordedFilters(app, canvas, t, x, width, height);
    if (app.recordedUploadForm) return renderRecordedUploadForm(app, canvas, t, x, width, height);
    if (app.recordedUploadPanel) return renderRecordedUploadPanel(app, canvas, t, x, width, height);
    if (app.rosterTool) return renderRosterTool(app, canvas, t, x, contentWidth, height);
    if (app.moralEdit) return renderMoralEdit(app, canvas, t, x, contentWidth, height);
    if (app.moralTemplateEdit) return renderMoralTemplateEdit(app, canvas, t, x, contentWidth, height);
    if (app.moralSettingsEdit) return renderMoralSettingsEdit(app, canvas, t, x, contentWidth, height);
    if (app.moralEvaluateExport) return renderMoralEvaluateExport(app, canvas, t, x, contentWidth, height);
    if (app.moralEvaluateClassDetail) return renderMoralEvaluateClassDetail(app, canvas, t, x, contentWidth, height);
    if (app.moralEvaluateDetail) return renderMoralEvaluateDetail(app, canvas, t, x, contentWidth, height);
    if (app.moralEvaluateEdit) return renderMoralEvaluateEdit(app, canvas, t, x, contentWidth, height);
    // 讲义内容选择器覆盖列表区
    if (app.browsePage === 'handouts' && app.handoutPicker) return renderHandoutPicker(app, canvas, t, x, width, height);
    // 讲义结果 / 分享 / 复制移动 / 发送 / 章节 / 编辑 / 详情覆盖列表区
    if (app.browsePage === 'handouts' && app.handoutResultView) return renderHandoutResult(app, canvas, t, x, width, height);
    // 课堂分析报告跳讲义结果时复合同一个结果视图。
    if (app.browsePage === 'lesson-analysis' && app.handoutResultView) return renderHandoutResult(app, canvas, t, x, width, height);
    if (['handouts', 'resources'].includes(app.browsePage) && app.handoutSharePicker) return renderHandoutShare(app, canvas, t, x, width, height);
    if (app.browsePage === 'handouts' && app.handoutCatalogDialog) return renderHandoutCatalogDialog(app, canvas, t, x, width, height);
    if (app.browsePage === 'handouts' && app.handoutSendPicker) return renderHandoutSendPicker(app, canvas, t, x, width, height);
    // 讲义章节选择器覆盖列表区
    if (app.browsePage === 'handouts' && app.handoutChapterPicker) return renderHandoutChapterPicker(app, canvas, t, x, width, height);
    // 讲义编辑表单覆盖列表区
    if (app.browsePage === 'handouts' && app.handoutEdit) return renderHandoutEdit(app, canvas, t, x, width, height);
    // 讲义只读详情覆盖列表区
    if (app.browsePage === 'handouts' && app.handoutDetail) return renderHandoutDetail(app, canvas, t, x, width, height);
    // 作业 / 考试覆盖层：编辑、结果、发布、移动、详情、阅卷、章节
    if (app.taskEdit) return renderTaskEdit(app, canvas, t, x, width, height);
    if (app.examEdit) return renderExamEdit(app, canvas, t, x, width, height);
    if (app.examCorrectorPicker) return renderExamCorrectorPicker(app, canvas, t, x, width, height);
    if (app.correctionView) return renderCorrection(app, canvas, t, x, width, height);
    if (app.publishPicker) return renderPublishPicker(app, canvas, t, x, width, height);
    if (app.objectResultView) return renderObjectResult(app, canvas, t, x, width, height);
    if (app.moveChapterPicker) return renderMoveChapterPicker(app, canvas, t, x, width, height);
    if (app.taskChapterPicker) return renderTaskChapterPicker(app, canvas, t, x, width, height);
    if (app.taskDetail) return renderTaskDetail(app, canvas, t, x, width, height);
    if (app.examDetail) return renderExamDetail(app, canvas, t, x, width, height);
  }
  if (app.browsePage === 'paper-tasks') {
    const meta = app.features?.paperTaskMeta || {};
    canvas.text(x, 7, `解析任务 ${meta.total || 0} 项 · 第 ${meta.page || app.paperTaskPage}/${meta.totalPage || 1} 页 · 文件名 ${app.paperTaskFileNameInput ?? (app.paperTaskFileName || '全部')} · 日期 ${app.paperTaskStartDate || '开始'}~${app.paperTaskEndDate || '结束'} · 只读`, t.dim);
    canvas.text(x, 8, app.paperTaskDateInput !== null ? `输入日期：${app.paperTaskDateInput}▏ · Enter 查询 · Esc 取消` : 'I 入口 · u上传解析 · /文件名 · d日期 · Enter详情 · [ ]翻页 · 题库入库尚未实现', t.muted);
  } else if (app.browsePage === 'exam-scores') {
    const meta = app.features?.examScoreMeta || {};
    const options = app.features?.examScoreOptions || {};
    const grade = app.examScoreGradeIndex === 0 ? '全部年级' : options.grade_list?.[app.examScoreGradeIndex - 1]?.name || options.grade_list?.[app.examScoreGradeIndex - 1]?.grade_name || '年级';
    const subject = app.examScoreSubjectIndex === 0 ? '全部学科' : options.subject_list?.[app.examScoreSubjectIndex - 1]?.name || options.subject_list?.[app.examScoreSubjectIndex - 1]?.subject_name || '学科';
    canvas.text(x, 7, `考试成绩列表 · 共 ${meta.total || 0} 场 · 第 ${meta.page || app.examScorePage}/${meta.totalPage || 1} 页 · 仅元数据`, t.dim);
    canvas.text(x, 8, clip(`${grade} · ${subject} · ${app.examScoreStartDate || '开始日期'}~${app.examScoreEndDate || '结束日期'} · g年级 s学科 d日期 c清筛 · [ ]翻页`, contentWidth), t.muted, null, false, contentWidth);
    if (app.examScoreDateInput !== null) canvas.text(x, 9, `输入日期：${app.examScoreDateInput}▏ (可留空一侧) · Enter 查询 · Esc 取消`, t.accent, null, false, contentWidth);
    const rows = app.browseRows || [];
    const visible = Math.max(1, height - 15);
    const start = Math.max(0, Math.min(app.browseIndex - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
    rows.slice(start, start + visible).forEach((row, offset) => {
      const index = start + offset;
      const dateRange = [row.start_date, row.end_date].filter(Boolean).join(' 至 ');
      const label = `${row.exam_name || `考试 ${row.exam_id}`} · ${row.grade_name || ''} · ${dateRange} · ${row.subject_name || ''} · 满分 ${row.full_score ?? '—'}`;
      canvas.text(x, (app.examScoreDateInput !== null ? 11 : 10) + offset, clip(`${index === app.browseIndex ? '›' : ' '} ${label}`, contentWidth), index === app.browseIndex ? t.accent : t.fg);
    });
    if (!rows.length) canvas.text(x, app.examScoreDateInput !== null ? 11 : 10, '当前页暂无考试科目记录。', t.dim);
  } else if (app.browsePage === 'ai-assistants') {
    const history = app.assistantHistoryView;
    if (app.teachingToolView) {
      const view = app.teachingToolView;
      if (view.result) {
        canvas.text(x, 7, `${view.names[view.assistantId]} 已生成 · chat_id ${view.result.chatId}`, t.accent, null, true);
        canvas.text(x, 9, `生成页面链接：${clip(view.result.html, contentWidth)}`, t.dim);
        canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
        canvas.text(x, height - 2, 'o安全外开 · c复制链接 · Esc返回助手目录', t.muted);
      } else if (view.step === 'mode') {
        canvas.text(x, 7, '选择 AI 教学工具生成器', t.accent, null, true);
        view.modes.forEach((id, index) => canvas.text(x, 9 + index, `${index === view.index ? '›' : ' '} ${view.names[id]} · assistant_id=${id}`, index === view.index ? t.accent : t.fg));
        canvas.text(x, height - 2, '↑↓选择 · Enter继续 · Esc取消', t.muted);
      } else {
        canvas.text(x, 7, `${view.names[view.assistantId]} · 专用参数表`, t.accent, null, true);
        const visible = Math.max(1, height - 13);
        const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, view.fields.length - visible)));
        view.fields.slice(start, start + visible).forEach((field, offset) => {
          const index = start + offset;
          let value;
          if (field === 'pairs') value = view.pairs.map((pair, row) => `${row === view.pairIndex ? '›' : ' '} ${pair[0]} ${row === view.pairIndex && view.pairField === 0 ? '▏' : ''} → ${pair[1]} ${row === view.pairIndex && view.pairField === 1 ? '▏' : ''}`).join(' | ');
          else if (field === 'generate') value = '确认生成互动 HTML';
          else value = view[field] || '';
          canvas.text(x, 9 + offset, clip(`${index === view.index ? '›' : ' '} ${field === 'pairs' ? (view.assistantId === 46 ? '问题/答案' : '英文/中文') : field === 'rule' ? '匹配规则' : field}：${value}`, contentWidth), index === view.index ? t.accent : t.fg);
        });
        canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
        canvas.text(x, height - 2, '词条左右选列 · 输入文字 · Enter切换词条/确认 · Esc取消', t.muted, null, false, contentWidth);
      }
      canvas.text(x, height - 1, `Coral ${app.theme} · AI 教学工具 · U 切换账号`, t.muted);
      drawAccountPicker(app, canvas, t, width); drawConfirmDialog(app, canvas, t, width);
      return canvas.output();
    }
    if (app.aiBookGraphView) {
      const view = app.aiBookGraphView;
      const visible = Math.max(1, height - 15);
      const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, view.nodes.length - visible)));
      canvas.text(x, 8, `当前教材知识图谱 · ${view.nodes.length} 个节点 · 只读`, t.accent, null, true);
      view.nodes.slice(start, start + visible).forEach((node, offset) => {
        const index = start + offset;
        canvas.text(x, 10 + offset, clip(`${index === view.index ? '›' : ' '}${'  '.repeat(node.depth)} ${node.name}${node.isNode ? ` [${node.id}]` : ''}`, contentWidth), index === view.index ? t.accent : t.fg);
      });
      if (!view.nodes.length) canvas.text(x, 10, '该教材没有图谱节点', t.dim);
      canvas.text(x, height - 3, '↑↓/jk 浏览 · r 刷新 · b/Esc 返回 · 不编辑题目或知识点', t.muted, null, false, contentWidth);
      canvas.text(x, height - 2, app.message, t.good, null, false, contentWidth);
      drawAccountPicker(app, canvas, t, width);
      return canvas.output();
    }
    if (app.bookAssistantContextPicker) {
      const picker = app.bookAssistantContextPicker;
      const rows = picker.step === 'book' ? picker.books : picker.catalogs;
      const visible = Math.max(1, height - 15);
      const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
      canvas.text(x, 8, picker.step === 'book' ? `「${picker.assistant.assistant_name}」选择教材 · ${rows.length} 项` : `选择教材章节 · ${rows.length} 项`, t.accent);
      rows.slice(start, start + visible).forEach((row, offset) => {
        const index = start + offset;
        const label = picker.step === 'book'
          ? `${row.subject_name || ''} ${row.press_name || ''} ${row.grade_name || ''} ${row.volume_name || ''} ${row.book_name || row.name || row.id}`
          : `${'  '.repeat(row.depth)}${row.label}`;
        canvas.text(x, 10 + offset, clip(`${index === picker.index ? '›' : ' '} ${label}`, contentWidth), index === picker.index ? t.accent : t.fg);
      });
      canvas.text(x, height - 3, '↑↓/jk选择 · Enter下一步/开始 · Esc取消', t.dim);
      canvas.text(x, height - 2, app.message, t.good);
      drawAccountPicker(app, canvas, t, width);
      return canvas.output();
    }
    if (app.analysisReportView) {
      const view = app.analysisReportView;
      if (view.kind === 'assistant') {
        canvas.text(x, 6, `分析报告 ${view.type}/6 · 选择 AI 助手`, t.accent, null, true);
        canvas.text(x, 8, clip(view.prompt, contentWidth), t.fg);
        const visible = Math.max(1, height - tabBottom - 13);
        const start = Math.max(0, Math.min(view.assistantIndex || 0, Math.max(0, app.browseRows.length - visible)));
        app.browseRows.slice(start, start + visible).forEach((assistant, offset) => { const index = start + offset; canvas.text(x, tabBottom + 3 + offset, clip(`${index === view.assistantIndex ? '›' : ' '} ${assistant.assistant_name || assistant.assistant_id}`, contentWidth), index === view.assistantIndex ? t.accent : t.fg); });
        if (!app.browseRows.length) canvas.text(x, tabBottom + 3, '暂无可选助手', t.dim);
        canvas.text(x, height - 2, '↑↓选择 · Enter进入对话 · 数字1-6修改类型 · Esc取消', t.muted, null, false, contentWidth);
      } else {
        const labels = { dateRange: '日期范围', moduleNames: '分析模块', className: '班级', student: '学生', subject: '学科', grade: '年级', rankCount: '排名人数', classCount: '班级数', requirement: '额外要求' };
        canvas.text(x, 6, `分析报告类型 ${view.type}/6 · ←→切换类型`, t.accent, null, true);
        const visibleFields = Math.max(1, Math.min(view.fields.length, height - tabBottom - 13));
        const fieldStart = Math.max(0, Math.min(view.fieldIndex - Math.floor(visibleFields / 2), Math.max(0, view.fields.length - visibleFields)));
        view.fields.slice(fieldStart, fieldStart + visibleFields).forEach((field, offset) => {
          const index = fieldStart + offset;
          let value = view.form[field];
          if (field === 'dateRange') value = value.join(' ～ ');
          else if (field === 'moduleNames') value = ['讲义', '作业', '考试'].map(name => `${value.includes(name) ? '☑' : '☐'}${name}`).join(' ');
          else if (field === 'className') { const selected = view.options.classes[view.selection]; value = `${value || '请选择'} · ${selected ? `${selected.gradeName || ''} ${selected.name} [${selected.id}]` : ''}`; }
          else if (field === 'subject') value = `${value || '请选择'} · ${view.options.subjects[view.selection] || ''}`;
          else if (field === 'grade') value = `${value || '请选择'} · ${view.options.grades[view.selection] || ''}`;
          else if (field === 'student') value = `${value || '请选择'} · ${view.students[view.selection] || ''}`;
          canvas.text(x, tabBottom + 2 + offset, clip(`${index === view.fieldIndex ? '›' : ' '} ${labels[field]}：${value}${index === view.fieldIndex && !['className', 'student', 'subject', 'grade'].includes(field) ? '▏' : ''}`, contentWidth), index === view.fieldIndex ? t.accent : t.fg);
        });
        canvas.text(x, height - 2, 'Tab切字段 · 选项↑↓/Enter · 模块空格 · Enter预览 · Esc取消', t.muted, null, false, contentWidth);
      }
      canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
      canvas.text(x, height - 1, `Coral ${app.theme} · 学情分析`, t.muted);
      drawAccountPicker(app, canvas, t, width); drawConfirmDialog(app, canvas, t, width);
      return canvas.output();
    }
    if (app.teachingPlanView) {
      const view = app.teachingPlanView;
      if (view.kind === 'generate') {
        canvas.text(x, 6, '一键生成教案 · 选择 AI 助手', t.accent, null, true);
        canvas.text(x, 8, clip(view.prompt, contentWidth), t.fg);
        const visible = Math.max(1, height - tabBottom - 13);
        const start = Math.max(0, Math.min(view.assistantIndex || 0, Math.max(0, app.browseRows.length - visible)));
        app.browseRows.slice(start, start + visible).forEach((assistant, offset) => {
          const index = start + offset;
          canvas.text(x, tabBottom + 3 + offset, clip(`${index === view.assistantIndex ? '›' : ' '} ${assistant.assistant_name || assistant.assistant_id}${[12, 51, 52, 55].includes(Number(assistant.assistant_id)) ? ' · 不支持此快捷生成' : ''}`, contentWidth), index === view.assistantIndex ? t.accent : t.fg);
        });
        if (!app.browseRows.length) canvas.text(x, tabBottom + 3, '暂无可选助手', t.dim);
        canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
        canvas.text(x, height - 2, '↑↓/jk 选择 · Enter 继续 · Esc 返回', t.muted, null, false, contentWidth);
        canvas.text(x, height - 1, `Coral ${app.theme} · AI 教案`, t.muted);
        drawAccountPicker(app, canvas, t, width);
        drawConfirmDialog(app, canvas, t, width);
        return canvas.output();
      }
      if (view.editor) {
        const editor = view.editor;
        const labels = { book_name: '教材', catalog_name: '课文', target: '教学目标', course_name: '课程流程名称', course_step: '流程阶段', other_require: '其他要求' };
        canvas.text(x, 6, '新建 AI 教案模板 · 仅编辑网页证实字段', t.accent, null, true);
        editor.fields.forEach((field, index) => {
          const prefix = index === editor.fieldIndex ? '›' : ' ';
          const value = editor.info[field] || '';
          canvas.text(x, 8 + index, clip(`${prefix} ${labels[field]}：${value}${index === editor.fieldIndex ? '▏' : ''}`, contentWidth), index === editor.fieldIndex ? t.accent : t.fg);
        });
        canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
        canvas.text(x, height - 2, '输入文字 · Tab切字段 · Enter确认保存 · Esc取消', t.muted, null, false, contentWidth);
        canvas.text(x, height - 1, `Coral ${app.theme} · AI 教案模板`, t.muted);
        drawAccountPicker(app, canvas, t, width);
        drawConfirmDialog(app, canvas, t, width);
        return canvas.output();
      }
      const rows = view.kind === 'templates' ? (app.features?.teachingPlanTemplates || []) : (app.features?.teachingPlanRecommendations || []);
      canvas.text(x, 6, `AI 教案${view.kind === 'templates' ? '模板' : '推荐课程'} · ${rows.length} 项 · 原始只读字段`, t.accent, null, true);
      const visible = Math.max(1, height - tabBottom - 12);
      const start = Math.max(0, Math.min(view.index || 0, Math.max(0, rows.length - visible)));
      rows.slice(start, start + visible).forEach((item, offset) => {
        const index = start + offset;
        let text;
        try { text = JSON.stringify(item); } catch { text = String(item); }
        canvas.text(x, tabBottom + 2 + offset, clip(`${index === (view.index || 0) ? '›' : ' '} ${index + 1}. ${text}`, contentWidth), index === (view.index || 0) ? t.accent : t.fg);
      });
      if (!rows.length) canvas.text(x, tabBottom + 2, '暂无数据', t.dim);
      canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
      canvas.text(x, height - 2, '↑↓/j 选择 · g生成教案 · k推荐课 · r刷新 · 模板 N新建/n复制/d删除 · b返回', t.muted, null, false, contentWidth);
      canvas.text(x, height - 1, `Coral ${app.theme} · AI 教案只读 · U 切换账号`, t.muted);
      drawAccountPicker(app, canvas, t, width);
      drawConfirmDialog(app, canvas, t, width);
      return canvas.output();
    }
    if (history?.compose) {
      const messages = Array.isArray(history.messages) ? history.messages : [];
      canvas.text(x, 6, `${history.assistant.assistant_name} · ${history.chatId ? `会话 ${history.chatId}` : '新会话'} · ${history.running ? '生成中' : history.completed ? '回复完成' : '就绪'}`, t.dim, null, false, contentWidth);
      const lines = messages.flatMap(message => {
        const role = message.role === 3 ? 'AI' : '你';
        const body = [message.reasoning_content ? `思考：${message.reasoning_content}` : '', message.content || ''].filter(Boolean).join(' ');
        return (body || (history.running && message.role === 3 ? '正在等待回复…' : '（空消息）')).split(/\r?\n/).map(line => `${role}：${line.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()}`);
      });
      const visible = Math.max(1, height - tabBottom - 13);
      const start = Math.max(0, Math.min(history.scroll || 0, Math.max(0, lines.length - visible)));
      lines.slice(start, start + visible).forEach((line, index) => canvas.text(x, tabBottom + 2 + index, clip(line, contentWidth), t.fg));
      if (!lines.length) canvas.text(x, tabBottom + 2, '输入问题开始与助手对话', t.dim);
      canvas.text(x, height - 3, app.assistantPromptInput !== null ? `输入：${app.assistantPromptInput}▏` : app.message, app.assistantPromptInput !== null ? t.accent : t.good, null, false, contentWidth);
      const resource = history.resources?.[history.resourceIndex || 0];
      if (resource && height > 10) canvas.text(x, height - 4, `附件 ${history.resourceIndex + 1}/${history.resources.length}：${resource.name} · ${resource.parseing ? '解析中' : resource.extract_text ? '已解析' : '已上传'}${resource.extract_text ? ` · ${resource.extract_text.slice(0, 35)}` : ''}`, t.dim, null, false, contentWidth);
      canvas.text(x, height - 2, history.running ? 'x 停止 · Esc 中断 · 未完成回复不保存' : history.completed && !history.saved ? 'x 确认保存回复 · ↑↓/j/k 滚动 · b 返回' : 's 输入/发送 · f附件 · p解析 · j/k选附件 · ↑↓滚动 · b返回', t.muted, null, false, contentWidth);
      canvas.text(x, height - 1, `Coral ${app.theme} · AI 对话流 · U 切换账号`, t.muted);
      drawAccountPicker(app, canvas, t, width);
      drawConfirmDialog(app, canvas, t, width);
      return canvas.output();
    }
    if (history?.messages) {
      const messages = history.messages;
      canvas.text(x, 6, `${history.chat?.title || `会话 ${history.chat?.chat_id}`} · 历史消息 ${messages.length} 条 · 只读`, t.dim, null, false, contentWidth);
      const visible = Math.max(1, height - tabBottom - 12);
      const start = Math.max(0, Math.min(history.scroll, Math.max(0, messages.length - visible)));
      messages.slice(start, start + visible).forEach((message, offset) => {
        const role = message.role === 3 ? '助手' : message.role === 2 ? '你' : `角色 ${message.role}`;
        const body = [message.content, message.reasoning_content ? `思考：${message.reasoning_content}` : ''].filter(Boolean).join(' ')
          .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        canvas.text(x, tabBottom + 2 + offset, clip(`${role}：${body || '（空消息）'}`, contentWidth), message.role === 3 ? t.fg : t.dim);
      });
      canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
      canvas.text(x, height - 2, '↑↓/j/k 滚动 · g赞/v踩（需确认）· w导出Word · b返回', t.muted, null, false, contentWidth);
      canvas.text(x, height - 1, `Coral ${app.theme} · AI 历史消息 · U 切换账号`, t.muted);
      drawAccountPicker(app, canvas, t, width);
      drawConfirmDialog(app, canvas, t, width);
      return canvas.output();
    }
    if (history) {
      const rows = app.features?.assistantHistory || [];
      canvas.text(x, 6, `${history.assistant.assistant_name} · 会话 ${rows.length} 条 · ${app.features?.assistantHistoryHasMore ? '] 读取更多' : '已到末尾'} · 只读`, t.dim, null, false, contentWidth);
      const visible = Math.max(1, height - tabBottom - 12);
      const start = Math.max(0, Math.min(history.index - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
      rows.slice(start, start + visible).forEach((chat, offset) => {
        const index = start + offset;
        canvas.text(x, tabBottom + 2 + offset, clip(`${index === history.index ? '›' : ' '} ${chat.title || `会话 ${chat.chat_id}`} · ${chat.update_time || ''}`, contentWidth), index === history.index ? t.accent : t.fg);
      });
      if (!rows.length) canvas.text(x, tabBottom + 2, '暂无历史会话', t.dim);
      canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
      canvas.text(x, height - 2, this.assistantHistoryTitleInput !== null ? `新标题：${this.assistantHistoryTitleInput} · Enter 确认 / Esc 取消` : '↑↓ 选择 · Enter 查看 · n 续写 · e 改名 · d 删除 · ] 更多 · b 返回', t.muted, null, false, contentWidth);
      canvas.text(x, height - 1, `Coral ${app.theme} · AI 会话 · U 切换账号`, t.muted);
      drawAccountPicker(app, canvas, t, width);
      drawConfirmDialog(app, canvas, t, width);
      return canvas.output();
    }
    canvas.text(x, 6, '目录来自教师 AI 服务 · a 分析报告 · T教学工具 · ↑↓ 选择 · Enter对话/外链 · n新对话 · h历史 · P教案模板', t.dim, null, false, contentWidth);
    const rows = app.browseRows || [];
    const visible = Math.max(1, height - tabBottom - 12);
    const start = Math.max(0, Math.min(app.browseIndex - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
    rows.slice(start, start + visible).forEach((assistant, offset) => {
      const index = start + offset;
      const line = `${index === app.browseIndex ? '›' : ' '} ${Number(assistant.collect) === 1 ? '★' : '☆'} ${assistant.group_name} · ${assistant.assistant_name} · ${assistant.desc || (assistant.link ? '网页链接' : '仅网页内打开')}`;
      canvas.text(x, tabBottom + 2 + offset, clip(line, contentWidth), index === app.browseIndex ? t.accent : t.fg);
      app.hits.push({ x, y: tabBottom + 2 + offset, w: contentWidth, h: 1, action: 'browse-row', data: index });
    });
    if (!rows.length) canvas.text(x, tabBottom + 2, '目录为空或尚未载入；可按 r 重试。', t.dim);
    canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
    canvas.text(x, height - 2, 'G教材知识图谱 · a分析报告 · Enter外链 · h历史 · P教案 · c收藏（确认）· Esc返回', t.muted, null, false, contentWidth);
    canvas.text(x, height - 1, `Coral ${app.theme} · AI 助手目录 · U 切换账号`, t.muted);
    drawAccountPicker(app, canvas, t, width);
    drawConfirmDialog(app, canvas, t, width);
    return canvas.output();
  }
  // 讲义页操作提示行
  if (app.browsePage === 'handouts') {
    const statusLabel = { 2: '全部', 1: '已发送', 0: '未发送' }[app.handoutStatus] ?? '全部';
    const chapter = clip(app.handoutCatalogName || '当前教材章节', 24);
    canvas.text(x, 6, `${chapter} · ${statusLabel}　c 章节 · v 状态 · n 新建 · s 发送`, t.dim, null, false, width - x - 2);
    renderHandoutCards(app, canvas, t, x, width, height);
    canvas.text(x, height - 3, app.message, t.good);
    canvas.text(x, height - 2, '卡片按钮：结果 / 分享 / 修改 / 发送 / 复制 / 移动 / 撤回 / 删除 · 点卡片或 Enter 看详情 · [ ] 翻页', t.muted, null, false, width - x - 2);
    canvas.text(x, height - 1, `Coral ${app.theme} · 讲义卡片 · U 切换账号`, t.muted);
    drawAccountPicker(app, canvas, t, width);
    drawConfirmDialog(app, canvas, t, width);
    return canvas.output();
  } else if (app.browsePage === 'tasks' || app.browsePage === 'exams') {
    const kind = app.browsePage;
    const taskStatusLabel = { 3: '全部', 2: '已截止', '0,1': '未截止' }[app.taskStatus] || '全部';
    const examStatusLabel = { 2: '全部', 1: '已发布', 0: '未发布' }[app.examSendStatus] || '全部';
    const viewLabel = kind === 'tasks'
      ? `${clip(app.taskCatalogName || '当前教材章节', 22)} · 状态 ${taskStatusLabel}`
      : `${['', '我的班级', '我的试卷', '我的任务'][app.examView] || '我的班级'} · 发布状态 ${examStatusLabel}`;
    const keysHint = kind === 'tasks'
      ? 'n 新建 · e 编辑 · c 章节 · v 状态 · Enter 详情 · p 发布 · x 结果 · s 分享 · m 移动 · k 批改 · u 催交 · d 删除'
      : 'n 新建 · e 编辑 · f 视图 · v 状态 · Enter 详情 · p 发布 · x 结果 · s 分享 · m 移动 · k 批改 · t 通知 · o 收藏 · d 删除';
    canvas.text(x, 6, `${viewLabel}　${keysHint}`, t.dim, null, false, width - x - 2);
    renderTaskExamCards(app, canvas, t, x, width, height, kind);
    canvas.text(x, height - 3, app.message, t.good);
    canvas.text(x, height - 2, kind === 'tasks'
      ? '作业卡片对应网页 task_index：完成情况、催交、发布/再次发布、移动、批改、删除 · [ ] 翻页'
      : '考试卡片对应网页 exam_index：班级、阅卷老师、考试时间、完成情况 · [ ] 翻页', t.muted, null, false, width - x - 2);
    canvas.text(x, height - 1, `Coral ${app.theme} · ${kind === 'tasks' ? '作业' : '考试'}卡片 · U 切换账号`, t.muted);
    drawAccountPicker(app, canvas, t, width);
    drawConfirmDialog(app, canvas, t, width);
    return canvas.output();
  } else if (app.browsePage === 'lesson-analysis') {
    renderLessonAnalysisList(app, canvas, t, x, width, height);
    drawAccountPicker(app, canvas, t, width);
    drawConfirmDialog(app, canvas, t, width);
    return canvas.output();
  } else if (app.browsePage === 'study') {
    return renderStudy(app, canvas, t, x, width, height, tabBottom);
  } else if (app.browsePage === 'legacy-wrong') {
    const subjects = app.features?.studyWrongSubjects || [];
    const classes = app.features?.studyWrongClasses || [];
    const subject = subjects.find(item => item.id === app.legacyWrongSubjectId)?.name || '请选择';
    const cls = classes.find(item => Number(item.class_id) === app.legacyWrongClassId)?.class_name || classes.find(item => Number(item.class_id) === app.legacyWrongClassId)?.name || '请选择';
    const sources = ['全部', '课堂练习', '课后作业', '考试试题'];
    canvas.text(x, 6, `学科 ${subject} · 班级 ${cls} · 来源 ${sources[app.legacyWrongObjectTypeIndex]} · 日期 ${app.legacyWrongBeginDate || '—'} 至 ${app.legacyWrongEndDate || '—'}`, t.dim, null, false, contentWidth);
    canvas.text(x, 7, `s学科 c班级 o来源 d日期 O正确率${app.legacyWrongOrderIndex ? '降序' : '升序'} T时间${app.legacyWrongTimeOrderIndex ? '降序' : '升序'} q查询 [ ]翻页 · 只读`, t.muted, null, false, contentWidth);
    const meta = app.features?.studyWrongPages;
    canvas.text(x, 8, meta ? `共 ${meta.count} 条 · 第 ${meta.curPage}/${meta.numPages} 页 · 每页 ${meta.perPage}` : '尚未查询 · 选择学科/班级后按 q', t.dim, null, false, contentWidth);
    const rows = app.browseRows || [];
    const visible = Math.max(1, height - 13);
    const start = Math.max(0, Math.min(app.browseIndex - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
    rows.slice(start, start + visible).forEach((row, offset) => {
      const index = start + offset;
      const title = plainText(row.content || row.name || row.q_content || `题目 ${row.id ?? ''}`);
      const asks = Array.isArray(row.ask_list) ? row.ask_list : [];
      const answerStats = asks.map(ask => `正确率 ${ask.wrong_percent ?? '—'}% 答 ${ask.count ?? '—'} 对 ${ask.right_count ?? '—'} 错 ${ask.wrong_count ?? '—'}`).join('; ');
      canvas.text(x, 10 + offset, clip(`${index === app.browseIndex ? '›' : ' '} ${row.q_type_name || ''} ${title}`, contentWidth), index === app.browseIndex ? t.accent : t.fg);
      canvas.text(x, 11 + offset, clip(`  ${answerStats || '无统计'}`, contentWidth), t.dim);
    });
    if (!rows.length) canvas.text(x, 10, '暂无错题或尚未查询；按 q 读取。', t.dim);
    canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
    canvas.text(x, height - 2, '接口：GET /tea/study/class/list/ · POST /tea/study/wrong/；仅展示网页读取字段', t.muted, null, false, contentWidth);
    drawAccountPicker(app, canvas, t, width);
    drawConfirmDialog(app, canvas, t, width);
    return canvas.output();
  } else if (app.browsePage === 'legacy-wrong-scan') {
    const subjects = app.features?.studyWrongScanSubjects || [];
    const classes = app.features?.studyWrongScanClasses || [];
    const subject = subjects.find(item => item.id === app.legacyWrongScanSubjectId)?.name || '请选择';
    const cls = classes.find(item => Number(item.grade_id) === app.legacyWrongScanGradeId && Number(item.subject_id) === app.legacyWrongScanSubjectId)?.grade_name || '请选择';
    const student = app.legacyWrongScanStudent;
    if (app.legacyWrongScanDateInput !== null) {
      canvas.text(x, 6, '输入开始、结束日期：YYYY-MM-DD,YYYY-MM-DD', t.accent, null, false, contentWidth);
      canvas.text(x, 8, app.legacyWrongScanDateInput || '▏', t.fg, null, false, contentWidth);
      canvas.text(x, height - 3, 'Enter 应用日期 · Esc 取消', t.dim);
      canvas.text(x, height - 2, app.message, t.good);
      drawAccountPicker(app, canvas, t, width);
      return canvas.output();
    }
    if (app.legacyWrongScanStudentRows?.length) {
      canvas.text(x, 6, `选择学生 · ${app.legacyWrongScanStudentRows.length} 人 · ↑↓ 选择 · Enter 确认 · Esc 返回`, t.accent, null, false, contentWidth);
      const rows = app.legacyWrongScanStudentRows;
      rows.slice(0, Math.max(1, height - 13)).forEach((item, index) => {
        const name = item.name || item.stu_name || `学生 ${item.id ?? item.stu_id ?? ''}`;
        canvas.text(x, 8 + index, clip(`${index === app.legacyWrongScanStudentIndex ? '›' : ' '} ${item.class_name || ''} ${name}`, contentWidth), index === app.legacyWrongScanStudentIndex ? t.accent : t.fg);
      });
      canvas.text(x, height - 3, app.message, t.good);
      canvas.text(x, height - 2, '学生名册来自 /tea/study/class/stu/ · Esc 返回筛选', t.muted);
      drawAccountPicker(app, canvas, t, width);
      return canvas.output();
    }
    const typeNames = { 1: '错题本', 2: '巩固本', 3: '归档本' };
    const meta = app.legacyWrongScanDetailOpen ? app.features?.studyWrongScanDetails : app.features?.studyWrongScanPages;
    const rows = app.browseRows || [];
    canvas.text(x, 6, `学科 ${subject} · 年级 ${cls} · 学生 ${student?.name || student?.stu_name || '未选择'} · ${typeNames[app.legacyWrongScanType]} · ${app.legacyWrongScanBeginDate || '—'} 至 ${app.legacyWrongScanEndDate || '—'}`, t.dim, null, false, contentWidth);
    canvas.text(x, 7, 's学科 g年级 c选择学生 t错题本类型 d日期 q查询 [ ]翻页 · Enter详情 · 只读', t.muted, null, false, contentWidth);
    canvas.text(x, 8, meta ? `共 ${meta.count} 条 · 第 ${meta.curPage}/${meta.numPages} 页 · 每页 ${meta.perPage}` : '选择学生并设置日期后按 q 查询', t.dim, null, false, contentWidth);
    const visible = Math.max(1, height - 13);
    const start = Math.max(0, Math.min(app.browseIndex - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
    rows.slice(start, start + visible).forEach((row, offset) => {
      const index = start + offset;
      const text = app.legacyWrongScanDetailOpen
        ? `【${row.q_type_name || ''}】${plainText(row.content || '')} · ${Number(row.rate_info?.zy_from) === 1 ? '全国' : '本校'} ${row.rate_info?.num ?? '—'}人 · 正确率 ${row.rate_info?.rate ?? '—'}% · 难度 ${row.degree ?? '—'} · ${row.update_date || ''} · ${row.catalog_name || ''}`
        : `${row.obj_name || `记录 ${row.id ?? ''}`} · ${row.subject_name || ''} · ${row.q_num ?? '—'} 题`;
      canvas.text(x, 10 + offset, clip(`${index === app.browseIndex ? '›' : ' '} ${text}`, contentWidth), index === app.browseIndex ? t.accent : t.fg);
    });
    if (!rows.length) canvas.text(x, 10, app.legacyWrongScanDetailOpen ? '暂无详情' : '暂无重扫记录；请先选择学生并按 q 查询。', t.dim);
    canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
    canvas.text(x, height - 2, app.legacyWrongScanDetailOpen ? '详情接口：POST /tea/study/wrong_scan/detail/ · 本页只读' : '接口：GET /tea/study/class/list/ · POST /tea/study/class/stu/ · POST /tea/study/wrong_scan/list/', t.muted, null, false, contentWidth);
    drawAccountPicker(app, canvas, t, width);
    return canvas.output();
  } else if (app.browsePage === 'smart-push') {
    return renderSmartPush(app, canvas, t, x, width, height, tabBottom);
  } else if (app.browsePage === 'recorded') {
    const meta = app.features?.recordedMeta || {};
    const scopeLabel = app.recordedScope === 'mine' ? '我的录播' : '公开课堂';
    const gradeName = app.features?.recordedGrades?.find(g => Number(g.id) === Number(app.recordedGradeId))?.name || '全部年级';
    const subjectName = app.features?.recordedSubjects?.find(s => Number(s.id) === Number(app.recordedSubjectId))?.name || '全部学科';
    const typeLabel = { 0: '全部类型', 1: '常态课', 2: '公开课', 3: '示范课', 4: '教研课' }[Number(app.recordedCourseType)] || '全部类型';
    const keyword = app.recordedKeywordInput !== null ? `${app.recordedKeywordInput}_` : (app.recordedKeyword || '—');
    const tag = app.recordedTagInput !== null ? `${app.recordedTagInput}_` : (app.recordedTeachingTag || '—');
    const mineExtra = app.recordedScope === 'mine'
      ? ` · 评课 ${({ 1: '已评课', 0: '待评课' })[app.recordedIsReviewed] || '全部'} · 处理 ${({ 1: '排队中', 2: '转码中', 3: '转码成功', 4: '转码失败' })[Number(app.recordedTranscodeStatus)] || '全部'}`
      : '';
    canvas.text(x, 6, clip(`${scopeLabel} · ${gradeName} · ${subjectName} · ${typeLabel}${mineExtra} · 标签 ${tag} · 关键词 ${keyword}`, contentWidth), t.dim, null, false, contentWidth);
    canvas.text(x, 7, clip('v 公开/我的 · F 筛选 · R 重置 · / 关键词 · T 标签 · u 上传 · p 播放 · d 删除 · [ ] 翻页', contentWidth), t.muted, null, false, contentWidth);
    renderRecordedCards(app, canvas, t, x, width, height, meta);
    drawAccountPicker(app, canvas, t, width);
    drawConfirmDialog(app, canvas, t, width);
    return canvas.output();
  } else if (app.browsePage === 'paper-tasks') {
    const tasks = app.browseRows || [];
    const visible = Math.max(1, height - 15);
    const start = Math.max(0, Math.min(app.browseIndex - Math.floor(visible / 2), Math.max(0, tasks.length - visible)));
    tasks.slice(start, start + visible).forEach((row, index) => {
      const label = `${row.file_name || row.name || '未命名文件'} · ${row.status || '-'} · ${row.created_at || row.create_time || ''} · ID ${row.task_id ?? '-'}`;
      canvas.text(x, 10 + index, clip(`${start + index === app.browseIndex ? '›' : ' '} ${label}`, contentWidth), start + index === app.browseIndex ? t.accent : t.fg);
      app.hits.push({ x, y: 10 + index, w: contentWidth, h: 1, action: 'browse-row', data: start + index });
    });
    if (!tasks.length) canvas.text(x, 10, app.busy ? '正在读取解析任务…' : '暂无任务', t.dim);
  } else if (app.browsePage === 'resources') {
    if (app.resourceDetail) {
      const row = app.resourceDetail.row || {};
      if (app.resourceDetail.externalQuestion) {
        const question = app.resourceDetail.externalQuestion;
        if (app.resourceDetail.externalQuestionRaw) {
          const lines = JSON.stringify(question, null, 2).split('\n');
          const visible = Math.max(1, height - 14);
          const maxScroll = Math.max(0, lines.length - visible);
          app.resourceDetail.externalQuestionScroll = Math.max(0, Math.min(Number(app.resourceDetail.externalQuestionScroll) || 0, maxScroll));
          canvas.text(x, 6, `外部题目原始字段 ${row.name || row.title || row.q_type_name || row.q_id || ''} · 只读`, t.dim);
          lines.slice(app.resourceDetail.externalQuestionScroll, app.resourceDetail.externalQuestionScroll + visible)
            .forEach((line, index) => canvas.text(x, 8 + index, clip(line, contentWidth), t.fg));
          canvas.text(x, height - 4, `显示 ${app.resourceDetail.externalQuestionScroll + 1}-${Math.min(app.resourceDetail.externalQuestionScroll + visible, lines.length)}/${lines.length} · ↑↓/j/k 滚动`, t.muted);
          canvas.text(x, height - 3, 'v 返回摘要 · Esc 返回列表', t.good);
          drawAccountPicker(app, canvas, t, width);
          return canvas.output();
        }
        canvas.text(x, 6, `外部题目 ${row.name || row.title || row.q_type_name || row.q_id || ''} · 只读 · Esc 返回`, t.dim);
        const safeText = value => String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        const asks = Array.isArray(question.ask_list) ? question.ask_list : [];
        const lines = [`题干：${safeText(question.content || question.title || '')}`];
        for (const [index, ask] of asks.entries()) {
          lines.push(`${index + 1}. ${safeText(ask.content || ask.question || '')}`);
          for (const option of ask.option_list || []) lines.push(`  ${option.option || ''} ${safeText(option.content || '')}`);
        }
        const visible = Math.max(1, height - 14);
        const maxScroll = Math.max(0, lines.length - visible);
        app.resourceDetail.externalQuestionScroll = Math.max(0, Math.min(Number(app.resourceDetail.externalQuestionScroll) || 0, maxScroll));
        lines.slice(app.resourceDetail.externalQuestionScroll, app.resourceDetail.externalQuestionScroll + visible)
          .forEach((line, index) => canvas.text(x, 8 + index, clip(line, contentWidth), index === 0 && app.resourceDetail.externalQuestionScroll === 0 ? t.accent : t.fg));
        if (lines.length > visible) canvas.text(x, height - 4, `显示 ${app.resourceDetail.externalQuestionScroll + 1}-${Math.min(app.resourceDetail.externalQuestionScroll + visible, lines.length)}/${lines.length} · ↑↓/j/k 滚动`, t.muted);
        canvas.text(x, height - 3, 'v原始字段 · ↑↓/j/k滚动 · c复制全文 · Esc返回', t.good);
        drawAccountPicker(app, canvas, t, width);
        return canvas.output();
      }
      if (app.resourceDetail.externalMaterial) {
        const detail = app.resourceDetail.externalMaterial;
        const subsets = detail.subsets || [];
        canvas.text(x, 6, `外部素材 ${row.name || row.title || row.itemId || ''} · 只读 · Esc 返回`, t.dim);
        canvas.text(x, 8, clip(`名称：${String(detail.name || row.name || '').replace(/<[^>]*>/g, ' ').trim()}`, contentWidth), t.fg);
        const selectedIndex = Math.max(0, Math.min(Number(app.resourceDetail.externalSubsetIndex) || 0, Math.max(0, subsets.length - 1)));
        const selected = subsets[selectedIndex];
        if (selected) {
          canvas.text(x, 9, clip(`分集 ${selectedIndex + 1}/${subsets.length} · ${selected.name || selected.title || selected.fileName || ''}`, contentWidth), t.accent);
          canvas.text(x, 10, clip(`${selected.fileType || selected.file_type || '文件'} · ${selected.transcode_status || selected.transcodeStatus || ''} · ${selected.size || ''}`, contentWidth), t.fg);
          const previewFiles = (Array.isArray(selected.previewFiles) ? selected.previewFiles : []).filter(file => typeof file?.fileUrl === 'string' && file.fileUrl);
          if (previewFiles.length) {
            const previewIndex = Math.max(0, Math.min(Number(app.resourceDetail.externalPreviewIndex) || 0, previewFiles.length - 1));
            const preview = previewFiles[previewIndex];
            canvas.text(x, 11, clip(`预览文件 ${previewIndex + 1}/${previewFiles.length} · ${preview.name || preview.fileName || preview.fileType || '文件'}`, contentWidth), t.dim);
          }
        }
        if (!subsets.length) canvas.text(x, 9, '暂无素材分集', t.dim);
        canvas.text(x, height - 3, '↑↓/jk选分集 · ←→/[]选预览文件 · c复制 · o打开 · d下载', t.good);
        drawAccountPicker(app, canvas, t, width);
        return canvas.output();
      }
      if (app.resourceDetail.materialDetail) {
        const detail = app.resourceDetail.materialDetail;
        if (app.resourceDetail.playbackInfo) {
          const playback = app.resourceDetail.playbackInfo;
          let host = '';
          try { host = new URL(playback.file_url).host; } catch {}
          canvas.text(x, 6, clip(`素材播放信息 · ${playback.name || playback.id} · 只读`, contentWidth), t.accent, null, true);
          canvas.text(x, 8, clip(`文件类型：${playback.file_type ?? '未知'}`, contentWidth), t.fg);
          canvas.text(x, 9, clip(`文件主机：${host || '无效地址'}`, contentWidth), t.fg);
          canvas.text(x, 11, '不自动播放；o安全打开 · c复制净化链接 · Esc/b返回', t.good, null, false, contentWidth);
          drawAccountPicker(app, canvas, t, width);
          return canvas.output();
        }
        if (app.materialEditInput) {
          const edit = app.materialEditInput;
          const categories = ['微课', '影音', '课件', '教案', '其它', '工具'];
          canvas.text(x, 6, clip('编辑我的素材元数据 · 文件替换不可用', contentWidth), t.accent, null, true);
          canvas.text(x, 9, clip(`名称：${edit.name}${app.materialEditField === 'name' ? '▏' : ''}`, contentWidth), t.fg);
          canvas.text(x, 11, clip(`分类：${categories[edit.material_type - 1]} · ${edit.material_type}`, contentWidth), app.materialEditField === 'type' ? t.accent : t.fg);
          canvas.text(x, 13, clip(`分享：${edit.share ? '开启' : '关闭'}`, contentWidth), app.materialEditField === 'share' ? t.accent : t.fg);
          canvas.text(x, height - 3, '名称输入后回车 · 分类↑↓ · Tab切换 · 分享←→ · 最后回车确认 · Esc取消', t.good, null, false, contentWidth);
          drawAccountPicker(app, canvas, t, width);
          return canvas.output();
        }
        if (app.resourceDetail.materialDetailRaw) {
          const sanitize = (value, key = '') => {
            if (/token|secret|authorization|credential|signature|policy|accesskey|security/i.test(key)) return '[已隐藏]';
            if (Array.isArray(value)) return value.map(item => sanitize(item));
            if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, sanitize(item, field)]));
            if (typeof value === 'string') {
              try { const url = new URL(value); if (url.protocol === 'http:' || url.protocol === 'https:') { url.search = ''; url.hash = ''; return url.toString(); } } catch {}
            }
            return value;
          };
          const lines = (JSON.stringify(sanitize(detail), null, 2) || String(detail)).split('\n');
          const visible = Math.max(1, height - 12);
          const maxScroll = Math.max(0, lines.length - visible);
          app.resourceDetail.materialDetailScroll = Math.max(0, Math.min(Number(app.resourceDetail.materialDetailScroll) || 0, maxScroll));
          canvas.text(x, 6, clip('我的素材原始详情 · v返回字段摘要 · 凭证已脱敏', contentWidth), t.accent, null, true);
          lines.slice(app.resourceDetail.materialDetailScroll, app.resourceDetail.materialDetailScroll + visible).forEach((line, index) => canvas.text(x, 8 + index, clip(line, contentWidth), t.fg));
          canvas.text(x, height - 3, `v字段摘要 · ↑↓/jk滚动 ${Math.min(app.resourceDetail.materialDetailScroll + 1, lines.length)}-${Math.min(app.resourceDetail.materialDetailScroll + visible, lines.length)}/${lines.length} · r刷新`, t.good, null, false, contentWidth);
          drawAccountPicker(app, canvas, t, width);
          return canvas.output();
        }
        const material = detail.m || detail.material || {};
        canvas.text(x, 6, clip(`我的素材 ${material.name || row.name || row.resource_id || row.id || ''} · 转码详情`, contentWidth), t.accent, null, true);
        const fields = [
          ['素材 ID', material.id || row.material_id || row.resource_id || row.id],
          ['名称', material.name || row.name],
          ['分类', material.material_type_name || material.material_type],
          ['文件类型', material.file_type || material.fileType],
          ['大小', material.size],
          ['转码状态', material.transcode_status],
          ['转码任务', material.transcode_task_id],
          ['文件地址', material.file_url],
        ].filter(([, value]) => value !== undefined && value !== null && value !== '');
        fields.slice(0, Math.max(1, height - 13)).forEach(([label, value], index) => canvas.text(x, 8 + index, clip(`${label}：${value}`, contentWidth), t.fg));
        if (!fields.length) canvas.text(x, 8, '详情响应未包含已知素材字段', t.dim);
        canvas.text(x, height - 3, 'p读取播放信息 · v原始详情 · r刷新 · e编辑 · d删除转码任务 · Esc返回', t.good, null, false, contentWidth);
        drawAccountPicker(app, canvas, t, width);
        drawConfirmDialog(app, canvas, t, width);
        return canvas.output();
      }
      canvas.text(x, 6, `${row.name || row.resource_name || row.title || `资源 ${row.resource_id}`} · 类型 ${row.resource_type} · Esc 返回`, t.dim);
      if (app.resourceDetail.errorInfo) {
        if (app.resourceDetail.questionPreview) {
          const question = app.resourceDetail.questionPreview;
          const clean = value => String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
          canvas.text(x, 6, clip(`题目预览 ${question.q_type_name || question.display_name || ''} · 只读 · Esc 返回`, contentWidth), t.accent);
          const lines = [clean(question.content || question.title || ''), ...(question.ask_list || []).flatMap((ask, index) => [clean(`${index + 1}. ${ask.content || ask.question || ''}`), ...(ask.option_list || []).map(option => clean(`${option.option || ''} ${option.content || ''}`))])].filter(Boolean);
          lines.slice(0, Math.max(0, height - 12)).forEach((line, index) => canvas.text(x, 8 + index, clip(line, contentWidth), t.fg));
          if (!lines.length) canvas.text(x, 8, '预览未提供题干内容', t.dim);
          const audio = app.resourceDetail.questionAudio;
          canvas.text(x, height - 3, audio?.url ? '公开题目预览 · t生成语音 · r查状态 · c复制HTTPS地址 · Esc返回' : audio ? '语音生成中 · r手动查询 · t新建需核对后再试 · Esc返回' : '公开题目预览 · t生成语音(确认) · 纯文本只读 · Esc返回', t.good);
          drawAccountPicker(app, canvas, t, width);
          return canvas.output();
        }
        const info = app.resourceDetail.errorInfo;
        canvas.text(x, 8, `错误状态：${info.error_status ?? '-'}`, t.fg);
        canvas.text(x, 9, `资源来源：${info.zy_from ?? '-'}`, t.fg);
        canvas.text(x, 10, `创建者：${info.create_user ?? '-'}`, t.fg);
        const feedback = app.resourceErrorFeedback;
        if (feedback) {
          const available = Math.max(1, height - 16);
          feedback.types.slice(0, available).forEach((type, index) => canvas.text(x, 12 + index, `${index === feedback.index ? '›' : ' '} ${type.name} · ${type.id}`, index === feedback.index ? t.accent : t.fg));
          canvas.text(x, Math.min(height - 5, 12 + Math.min(feedback.types.length, available)), clip(`说明：${feedback.input !== null ? `${feedback.input}▏` : feedback.content || '无'}`, contentWidth), t.dim);
          canvas.text(x, height - 3, '↑↓/Tab 选类型 · /说明 · s提交反馈 · Esc返回', t.good);
        } else canvas.text(x, height - 3, '仅显示网页读取字段 · p题目预览 · e提交报错反馈 · Esc返回', t.good);
        drawAccountPicker(app, canvas, t, width);
        return canvas.output();
      }
      const detailRows = app.resourceDetail.data || [];
      const visible = Math.max(1, height - 13);
      let detailIndex = 0;
      if (Array.isArray(app.resourceDetail.resFrom)) {
        canvas.text(x, 7, clip(`资源来源标记：${JSON.stringify(app.resourceDetail.resFrom)}`, contentWidth), t.dim);
        detailIndex = 1;
      }
      detailRows.slice(0, Math.max(0, visible - detailIndex)).forEach((entry, index) => {
        let value;
        try { value = JSON.stringify(entry); } catch { value = String(entry); }
        canvas.text(x, 8 + detailIndex + index, clip(value, contentWidth), t.fg);
      });
      if (!detailRows.length) canvas.text(x, 8, '暂无详情内容', t.dim);
      canvas.text(x, height - 3, '只读详情 · c 复制文件链接 · o 浏览器打开 · Esc 返回', t.good);
      drawAccountPicker(app, canvas, t, width);
      return canvas.output();
    }
    const source = { school: '本校资源', platform: '平台资源', mine: '我的资源', external: '外部资源（只读）', errors: '报错资源（只读）' }[app.resourceSource];
    const meta = app.resourceSource === 'errors' ? (app.features?.resourceErrorMeta || {}) : app.resourceSource === 'external' ? (app.features?.externalResourceMeta || {}) : (app.features?.handoutResourceMeta || {});
    const mineTypes = ['全部', '我上传的', '我收藏的', '发给我的', '我使用过的', '我分享的'];
    const keyword = app.resourceKeywordInput !== null ? `${app.resourceKeywordInput}▏` : (app.resourceKeyword || '无');
    const heading = app.resourceSource === 'errors'
      ? `${source} · 全部类型/状态 · ${meta.count || 0} 条`
      : `${source} · ${app.resourceType === 1 ? '习题库' : '素材库'}${app.resourceSource === 'mine' ? ` · ${mineTypes[app.resourceFromType]}` : ''}${app.resourceSource === 'platform' ? ` · 学校 ${(app.resourceSearchSchools || []).find(item => item.id === app.resourceSearchSchoolId)?.name || '全部'} · 教师 ${(app.resourceSearchTeachers || []).find(item => item.id === app.resourceSearchTeacherId)?.name || '全部'}` : ''}${app.resourceSource === 'external' ? ` · 题源 ${(app.features?.externalQuestionSources || []).find(item => item.id === app.resourceExternalSourceType)?.name || '全部'} · 地区 ${(app.features?.externalProvinces || []).find(item => item.id === app.resourceExternalProvinceId)?.name || '全部'}` : ''} · ${meta.count || 0} 项 · 关键词 ${keyword}`;
    canvas.text(x, 6, clip(heading, contentWidth), t.dim, null, false, contentWidth);
    const keys = app.resourceSource === 'errors' ? 's来源 · t报错类型 · u学科 · q题型 · a能力 · Enter详情/e反馈 · [ ]翻页' : app.resourceSource === 'external' ? `b教材 · e出版社 · n年级 · V册次 · C章节 · v习题/素材 · ${app.resourceType === 1 ? `t题型 · k知识点 · y年份 · m勾选 · X复制(${app.externalQuestionSelection?.size || 0}) · ` : 'm素材分类 · '}x题源 · p地区 · /搜索 · Enter查看 · [ ]翻页（其余只读）` : `R进入 · s来源 · v习题/素材 · ${app.resourceType === 1 ? 't题型 · a能力 · ' : 'm素材分类 · '}${app.resourceSource === 'platform' ? 'H学校 · T教师' : 'f我的资源类型'} · /搜索 · c收藏 · d移除 · S分享 · Enter详情 · [ ]翻页${app.resourceSource === 'mine' && app.resourceType === 2 ? ' · K讲义复制 · u素材上传界面未接' : ''}`;
    canvas.text(x, 7, clip(keys, contentWidth), t.muted, null, false, contentWidth);
    const materialLabels = ['全部', '微课', '影音', '课件', '其它', '工具', '教案'];
    const qFilters = app.features?.resourceQuestionFilters;
    const errorTypeName = (app.features?.resourceErrorTypes || []).find(item => item.id === app.resourceErrorTypeId)?.name || '全部';
    const externalQType = (qFilters?.types || [])[app.resourceExternalQuestionTypeIndex]?.name || '全部';
    const errorFilters = app.features?.resourceErrorFilters;
    const errorSubjectName = (errorFilters?.subjects || []).find(item => item.id === app.resourceErrorSubjectId)?.name || '全部';
    const errorQuestionTypeName = errorFilters?.types?.[app.resourceErrorQuestionTypeIndex]?.name || '全部';
    const errorAbilityName = errorFilters?.abilities?.[app.resourceErrorAbilityIndex]?.name || '全部';
    canvas.text(x, 8, app.resourceSource === 'errors' ? `第 ${meta.curPage || app.resourceErrorPage}/${meta.numPages || 1} 页 · 报错 ${errorTypeName} · 学科 ${errorSubjectName} · 题型 ${errorQuestionTypeName} · 能力 ${errorAbilityName} · 反馈不代表已处理` : `第 ${meta.curPage || app.resourcePage}/${meta.numPages || 1} 页 · ${app.resourceSource === 'external' ? `${app.resourceType === 1 ? `题型 ${externalQType} · 知识点 ${(app.resourceExternalKnowledgeLabels || []).map(item => item.name).join('、') || '全部'} · ` : `素材分类 ${materialLabels[app.resourceMaterialTypeIndex] || '全部'} · `}年份 ${app.resourceExternalYear || '全部'} · ` : app.resourceType === 2 ? `素材分类 ${materialLabels[app.resourceMaterialTypeIndex] || '全部'} · ` : `题型 ${(qFilters?.types || [])[app.resourceQuestionTypeIndex]?.name || '全部'} · 能力 ${(qFilters?.abilities || [])[app.resourceAbilityIndex]?.name || '全部'} · `}Enter 查看只读详情`, t.muted);
    const rows = app.browseRows || [];
    const visibleRows = Math.max(1, height - 16);
    const start = Math.max(0, Math.min(app.browseIndex - Math.floor(visibleRows / 2), Math.max(0, rows.length - visibleRows)));
    rows.slice(start, start + visibleRows).forEach((row, index) => {
      const resourceName = String(app.resourceSource === 'errors' ? (row.content || row.question_name || `题目 ${row.question_id ?? ''}`) : (row.name || row.resource_name || row.title || row.question_name || (app.resourceSource === 'external' && app.resourceType === 1 ? row.content : '') || `资源 ${row.resource_id ?? row.id ?? row.q_id ?? ''}`)).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      const typeName = row.resource_type_name || row.material_type_name || row.q_type_name || '';
      const origin = row.origin_name || row.tea_name || row.school_name || row.sponsor_user || row.zy_from || '';
      const externalId = Number(row.q_id ?? row.question_id ?? row.resource_id ?? row.id);
      const selected = app.resourceSource === 'external' && app.resourceType === 1 && app.externalQuestionSelection?.has(externalId);
      const line = app.resourceSource === 'errors'
        ? `${start + index === app.browseIndex ? '›' : ' '} ${resourceName} · ${row.err_type || typeName} · ${origin} · ${row.time || ''} · ${row.status ?? ''}`
      : `${start + index === app.browseIndex ? '›' : ' '} ${selected ? '[x]' : '[ ]'} ${resourceName} · ${typeName} · ${app.resourceSource === 'external' ? origin : `收藏${row.is_collection ? '是' : '否'} · ${origin}`}`;
      canvas.text(x, 10 + index, clip(line, contentWidth), start + index === app.browseIndex ? t.accent : t.fg);
      app.hits.push({ x, y: 10 + index, w: contentWidth, h: 1, action: 'browse-row', data: start + index });
    });
    if (!rows.length) canvas.text(x, 10, app.busy ? '正在读取资源…' : '暂无资源。调整关键词或来源后按 r 刷新。', t.dim);
    canvas.text(x, height - 3, app.message, t.good);
    canvas.text(x, height - 2, app.resourceSource === 'errors' ? '接口：POST /rs/get_qerror_resoure/ · 类型筛选；e 提交报错反馈需确认' : app.resourceSource === 'external' ? '接口：GET /rs/zy_21/question_list/ 或 material_list/ · 只读' : '接口：POST /rs/get_resource/ · 写入需逐项确认', t.muted);
    drawAccountPicker(app, canvas, t, width);
    drawConfirmDialog(app, canvas, t, width);
    return canvas.output();
  } else {
    canvas.text(x, 6, 'r 刷新 · ↑↓ 选择 · 1-9 切换页面', t.dim);
  }
  const rows = app.browseRows || [];
  // 德育考评多一行筛选提示（height-4），列表让出一行，避免与学生行重叠。
  const footerReserve = app.browsePage === 'moral' ? 13 : 12;
  const visibleRows = Math.max(1, height - footerReserve);
  const start = Math.max(0, Math.min(app.browseIndex - Math.floor(visibleRows / 2), Math.max(0, rows.length - visibleRows)));
  rows.slice(start, start + visibleRows).forEach((row, i) => {
    const idx = start + i, active = idx === app.browseIndex;
    let text;
    if (app.browsePage === 'resources') text = row.name || row.resource_name || row.title || `资源 ${row.resource_id ?? row.id ?? ''}`;
    else if (app.browsePage === 'tasks') text = `${row.name || ''}  状态 ${row.publish_status ?? row.send_status ?? '-'}`;
    else if (app.browsePage === 'exams') text = `${row.name || ''}  考试ID ${row.id ?? row.tea_exam_id ?? '-'}`;
    else if (app.browsePage === 'lesson-analysis') text = `${row.class_name || row.cls_name || ''}  ${row.lesson_date || row.lesson_start_date || ''}  分析ID ${row.lesson_analysis_id ?? '-'}`;
    else if (app.browsePage === 'moral') {
      const typeLabel = { 1: '日考评', 2: '周汇总', 3: '月汇总' }[Number(row.type)] || '-';
      const teaLabel = Number(row.type) === 1 && Array.isArray(row.tea_list) && row.tea_list.length
        ? row.tea_list.map(item => item.tea_name).filter(Boolean).join('|')
        : '系统自动生成';
      text = `${row.e_name || ''}  ${row.date || ''}  ${typeLabel}  ${teaLabel}  ${row.update_time || ''}  编号 ${row.eid ?? '-'}`;
    }
    else if (app.browsePage === 'moral-templates') text = `${row.tmp_name || ''}  状态 ${row.status ?? '-'}  模板ID ${row.tmp_id ?? '-'}`;
    else if (app.browsePage === 'moral-praise') text = `${row.cls_name || ''}  类型 ${row.pw_type ?? '-'}  ${row.date || ''}  ${row.desc || ''}`;
    else text = JSON.stringify(row);
    canvas.text(x, 9 + i, `${active ? '›' : ' '} ${text}`, active ? t.accent : t.fg, null, active);
    app.hits.push({ x, y: 9 + i, w: contentWidth, h: 1, action: 'browse-row', data: idx });
  });
  if (!rows.length) {
    const empty = app.busy ? '正在读取…' : '暂无数据。按 r 重试或切换页面。';
    canvas.text(x, 9, empty, t.dim);
  }
  if (app.browsePage === 'moral-templates') canvas.text(x, height - 3, `n 新建 · e 编辑 · m 删除（需确认） · ${app.message}`, t.good);
  else if (app.browsePage === 'moral-praise') canvas.text(x, height - 3, `n 新建 · e 编辑 · d 删除（需确认） · ${app.message}`, t.good);
  else if (app.browsePage === 'moral') {
    const typeLabel = { 0: '全部', 1: '日考评', 2: '周汇总', 3: '月汇总' }[app.moralType] || '全部';
    const meta = app.features?.moralMeta;
    const pages = Math.max(1, meta?.numPages || 1);
    canvas.text(x, height - 4, `类型 ${typeLabel} · 第 ${app.moralPage}/${pages} 页 · T 切类型 · [ ] 翻页`, t.dim, null, false, contentWidth);
    canvas.text(x, height - 3, `n 新建录入 · e 编辑 · Enter/v 详情 · ${app.message}`, t.good);
  }
  else if (app.browsePage === 'moral-settings') canvas.text(x, height - 3, `e/Enter 编辑设置 · ${app.message}`, t.good);
  else canvas.text(x, height - 3, app.message, t.good);
  canvas.text(x, height - 2, '来源：静态抓包研究的讲义/作业/考试/课堂分析/德育接口', t.muted);
  canvas.text(x, height - 1, `Coral ${app.theme} · 教学资源浏览`, t.muted);
  drawAccountPicker(app, canvas, t, width);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

// ===== 课堂分析（网页 classAnalysis）=====
// 列表列与网页一致：年级/班级、学科、教师、课堂类型、在线/人数、
// 参与度、试题正确率、知识点掌握率、授课时间；比率空值显示 --，绝不写成 0%。
function lessonRate(value, suffix = '%') {
  if (value === null || value === undefined || value === '' || Number.isNaN(Number(value))) return '--';
  return `${value}${suffix}`;
}

// 比率颜色沿用网页 getRateColor：#FD4810 ≤60、#FE9000 ≤75、#ACFC77 ≤90、#068E7C 其余。
function lessonRateColor(t, value) {
  if (value === null || value === undefined || value === '' || Number.isNaN(Number(value))) return t.muted;
  const rate = Number(value);
  return rate <= 60 ? 'fd4810' : rate <= 75 ? 'fe9000' : rate <= 90 ? 'acfc77' : '068e7c';
}

function lessonTimeText(row) {
  const start = String(row.lesson_start_time || row.lesson_date || '');
  const end = String(row.lesson_end_time || '');
  if (!start) return '';
  // 网页显示完整起止时间；终端里压成“日期 时:分~时:分”，避免同一行被裁掉。
  const date = start.slice(0, 10);
  const startClock = start.length > 10 ? start.slice(11, 16) : '';
  const endClock = end.length > 10 ? end.slice(11, 16) : '';
  if (startClock && endClock) return `${date} ${startClock}~${endClock}`;
  return end ? `${start}~${end}` : start;
}

function renderLessonAnalysisList(app, canvas, t, x, width, height) {
  const meta = app.features?.lessonAnalysisMeta || {};
  const rows = app.browseRows || [];
  const contentWidth = canvas.width - x - 2;
  const f = app.features || {};
  const className = (() => {
    const cls = (f.lessonAnalysisClasses || []).find(item => Number(item.class_id ?? item.id) === Number(app.lessonAnalysisClassId));
    return cls ? cls.class_name || cls.name : '全部班级';
  })();
  const gradeName = (() => {
    const item = (f.lessonAnalysisClasses || []).find(cls => Number(cls.grade_id) === Number(app.lessonAnalysisGradeId));
    return item ? item.grade_name : '全部年级';
  })();
  const teacherName = app.lessonAnalysisTeacherId
    ? ((f.lessonAnalysisTeachers || []).find(item => Number(item.tea_id) === Number(app.lessonAnalysisTeacherId))?.tea_name || `教师 ${app.lessonAnalysisTeacherId}`)
    : '全部教师';
  const rangeLabel = { 7: '最近 7 天', 30: '最近 30 天', 90: '最近 90 天' }[Number(app.lessonAnalysisRange)] || '最近 30 天';
  const filter = `${gradeName} · ${className} · 课堂类型 ${lessonTypeLabel(app.lessonAnalysisType)} · ${teacherName} · ${rangeLabel}`;
  canvas.text(x, 6, clip(filter, contentWidth), t.dim, null, false, contentWidth);
  canvas.text(x, 7, clip('F 筛选 · T 课堂类型 · Enter 报告 · s 评分详情 · t 工具使用 · [ ] 翻页', contentWidth), t.muted, null, false, contentWidth);
  const top = 9, bottom = height - 4;
  const pages = Math.max(1, Number(meta.numPages) || 1);
  const page = Number(meta.curPage) || app.lessonAnalysisPage || 1;
  const rowH = 2;
  const visible = Math.max(1, Math.floor((bottom - top) / rowH));
  if (!rows.length) {
    canvas.text(x, top, app.busy ? '正在读取…' : '暂无符合条件的课堂分析。按 F 调整筛选或 r 重试。', t.dim, null, false, contentWidth);
  }
  const start = Math.max(0, Math.min(app.browseIndex - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
  rows.slice(start, start + visible).forEach((row, i) => {
    const idx = start + i, active = idx === app.browseIndex;
    const cls = `${row.class_type === 1 ? '【' : ''}${row.grade_name || ''}${row.class_name || row.cls_name || ''}${row.class_type === 1 ? '】' : ''}`;
    const time = lessonTimeText(row);
    const head = `${cls} · ${row.subject_name || ''} · ${row.tea_name || ''} · ${row.lesson_type_name || lessonTypeLabel(row.lesson_type)}`;
    const metric = `在线 ${row.online_stu_num ?? '-'}/${row.stu_num ?? '-'}　参与 ${lessonRate(row.participation_score)}　正确 ${lessonRate(row.question_rate)}　掌握 ${lessonRate(row.knowledge_rate)}`;
    const y = top + i * rowH;
    canvas.text(x, y, clip(`${active ? '›' : ' '} ${head}`, contentWidth), active ? t.accent : t.fg, null, active, contentWidth);
    canvas.text(x + 2, y + 1, clip(`${metric}　${time}`, contentWidth - 2), active ? t.good : t.dim, null, false, contentWidth - 2);
    app.hits.push({ x, y, w: contentWidth, h: rowH, action: 'browse-row', data: idx });
  });
  const pageY = height - 4;
  const prev = '[ ‹ 上一页 ]', next = '[ 下一页 › ]';
  canvas.text(x, pageY, prev, page > 1 ? t.accent : t.muted);
  canvas.text(x + 13, pageY, next, page < pages ? t.accent : t.muted);
  canvas.text(x + 26, pageY, clip(`第 ${page}/${pages} 页 · 共 ${meta.count ?? rows.length} 条 · 每页 ${meta.perPage || app.lessonAnalysisPerPage} 条`, contentWidth - 26), t.muted, null, false, Math.max(0, contentWidth - 26));
  if (page > 1) app.hits.push({ x, y: pageY, w: textWidth(prev), h: 1, action: 'lesson-analysis-page', data: -1 });
  if (page < pages) app.hits.push({ x: x + 13, y: pageY, w: textWidth(next), h: 1, action: 'lesson-analysis-page', data: 1 });
  canvas.text(x, height - 3, clip(app.message, contentWidth), t.good, null, false, contentWidth);
  canvas.text(x, height - 2, '课堂分析：报告/评分/工具使用均直接读取明细接口 · 比率空值显示 --', t.muted, null, false, contentWidth);
  canvas.text(x, height - 1, `Coral ${app.theme} · 课堂分析 · U 切换账号`, t.muted);
}

function lessonTypeLabel(type) {
  return { '-1': '全部', 1: '交互课堂', 2: '普通课堂' }[String(type)] || '全部';
}

function lessonDuration(obj) {
  if (!obj || typeof obj !== 'object' || !Object.keys(obj).length) return '';
  let text = '';
  if (obj.H) text += `${obj.H}小时`;
  if (obj.M) text += `${obj.M}分钟`;
  else if (obj.S) text += `${obj.S}秒`;
  return text;
}

function renderLessonAnalysisFilters(app, canvas, t, x, width, height) {
  const picker = app.lessonAnalysisFilters;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => {
    canvas.fill(x, y, width - x - 1, 1, t.bg);
    canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  };
  put(4, '课堂分析 / 筛选', t.accent, true);
  put(5, '网页筛选表单：年级、班级、学科、教师、课堂类型、授课时间（默认近 30 天）', t.muted);
  let cursor = 7;
  picker.fields.forEach((field, fieldIdx) => {
    const active = fieldIdx === picker.fieldIndex;
    const chosen = { grade: picker.gradeId, class: picker.classId, subject: picker.subjectId, teacher: picker.teacherId, type: picker.lessonType, range: picker.range }[field.field];
    const current = field.options.find(option => String(option.id) === String(chosen ?? ''));
    put(cursor, `${active ? '›' : ' '} ${field.label}：${field.field === 'type' ? lessonTypeLabel(chosen) : current?.name || '全部'}`, active ? t.accent : t.fg, active);
    cursor += 1;
    if (active) {
      const visible = Math.max(1, Math.min(field.options.length, height - cursor - 6));
      const start = Math.max(0, Math.min(picker.optionIndex - Math.floor(visible / 2), field.options.length - visible));
      field.options.slice(start, start + visible).forEach((option, i) => {
        const idx = start + i;
        const selected = String(option.id) === String(chosen ?? '');
        put(cursor + i, `${idx === picker.optionIndex ? '›' : ' '} ${selected ? '●' : '○'} ${option.name}`, idx === picker.optionIndex ? t.accent : selected ? t.good : t.dim);
      });
      cursor += visible;
    }
  });
  put(height - 3, 'Tab/←→ 切字段 · ↑↓ 选选项 · 空格选中 · Enter 应用 · Esc 取消', t.muted);
  put(height - 2, app.message, t.good);
  return canvas.output();
}

function renderLessonAnalysisReport(app, canvas, t, x, width, height) {
  const view = app.lessonAnalysisReport;
  const detail = view.detail || {};
  const base = detail.base || {};
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => {
    canvas.fill(x, y, width - x - 1, 1, t.bg);
    canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  };
  put(4, `课堂分析报告 · ${base.grade_name || ''}${base.class_name || view.row?.class_name || ''} · ${base.subject_name || ''}`, t.accent, true);
  if (view.raw) {
    const lines = JSON.stringify(detail.raw || {}, null, 2).split('\n');
    const visible = Math.max(1, height - 10);
    const maxScroll = Math.max(0, lines.length - visible);
    view.rawScroll = Math.max(0, Math.min(maxScroll, view.rawScroll || 0));
    lines.slice(view.rawScroll, view.rawScroll + visible).forEach((line, index) => put(6 + index, line, t.fg));
    put(height - 4, `原始响应 ${view.rawScroll + 1}-${Math.min(lines.length, view.rawScroll + visible)}/${lines.length} · ↑↓/j/k 滚动`, t.muted);
    put(height - 3, app.message, t.good);
    put(height - 2, 'v 返回摘要 · Esc 返回列表', t.muted);
    return canvas.output();
  }
  const tabs = [['base', '基础数据'], ['participation', '参与度 TOP5'], ['scores', '课堂得分 TOP5'], ['questions', '试题正确率 TOP5']];
  put(5, tabs.map(([id, label]) => `${id === view.tab ? '›' : ' '}${label}`).join('  '), t.dim);
  if (view.handoutMode) {
    const handouts = Array.isArray(base.handout_info) ? base.handout_info : [];
    put(7, `关联讲义（${handouts.length}）· ↑↓ 选择 · Enter 打开结果 · Esc 取消`, t.accent);
    handouts.slice(0, Math.max(1, height - 12)).forEach((handout, i) => put(9 + i, `${i === (view.handoutIndex || 0) ? '›' : ' '} ${handout.handout_name || handout.tea_handout_id}`, i === (view.handoutIndex || 0) ? t.accent : t.fg));
    put(height - 3, app.message, t.good);
    return canvas.output();
  }
  if (view.tab === 'base') {
    put(7, `教师：${base.tea_name || '-'} · 课堂类型：${base.lesson_type_name || lessonTypeLabel(base.lesson_type)}`, t.fg);
    put(8, `授课时间：${base.lesson_start_time || '-'}${base.lesson_end_time ? ` ~ ${base.lesson_end_time}` : ''}${lessonDuration(base.lesson_obj) ? `（${lessonDuration(base.lesson_obj)}）` : ''}`, t.dim);
    put(9, `在线/人数：${base.online_stu_num ?? '-'}/${base.stu_num ?? '-'} · 班级 ID ${base.class_id ?? '-'} · 课堂 ID ${base.lesson_id ?? '-'}`, t.dim);
    put(11, `课堂参与度：${lessonRate(base.participation_score)}`, lessonRateColor(t, base.participation_score), true);
    put(12, `试题正确率：${lessonRate(base.question_rate)}`, lessonRateColor(t, base.question_rate), true);
    put(13, `知识点掌握率：${lessonRate(base.knowledge_rate)}`, lessonRateColor(t, base.knowledge_rate), true);
    const handouts = Array.isArray(base.handout_info) ? base.handout_info : [];
    put(15, handouts.length ? `关联讲义 ${handouts.length} 份 · w 查看讲义 ${handouts[0].handout_name || ''}` : '关联讲义：无', handouts.length ? t.accent : t.dim);
  } else {
    const list = view.tab === 'participation' ? detail.participation : view.tab === 'scores' ? detail.scores : detail.questions;
    const pageSize = Math.max(1, height - 12);
    const page = view.page || 0;
    const pages = Math.max(1, Math.ceil(list.length / pageSize));
    const current = Math.max(0, Math.min(pages - 1, page));
    view.page = current;
    if (!list.length) put(7, '暂无该维度数据', t.dim);
    list.slice(current * pageSize, (current + 1) * pageSize).forEach((item, i) => {
      const rank = current * pageSize + i + 1;
      let text;
      if (view.tab === 'participation') text = `NO.${rank} ${item.stu_name || ''} ${item.value ?? '-'}%`;
      else if (view.tab === 'scores') text = `NO.${rank} ${item.stu_name || ''} ${item.value ?? '-'}分`;
      else text = `NO.${rank} ${item.stu_name || ''} 正确率 ${lessonRate(item.value)} · 答题 ${item.all_num ?? '-'} · 错题 ${item.wrong_num ?? 0}（半对 ${item.half_num ?? 0}）`;
      put(7 + i, text, i === view.index ? t.accent : t.fg);
    });
    if (list.length) put(height - 5, `第 ${current + 1}/${pages} 页 · 共 ${list.length} 条 · h/l 切换页签 · [ ] 翻页`, t.muted);
  }
  put(height - 3, app.message, t.good);
  put(height - 2, 'v 原始字段 · s 评分详情 · t 工具使用 · w 查看讲义 · h/l 切换页签 · Esc 返回', t.muted);
  return canvas.output();
}

function renderLessonAnalysisToolUse(app, canvas, t, x, width, height) {
  const view = app.lessonAnalysisToolView;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => {
    canvas.fill(x, y, width - x - 1, 1, t.bg);
    canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  };
  const hints = {
    1: '有学生提交次数+1', 2: '有学生抢到次数+1', 3: '有小组提交次数+1', 4: '使用AI助教功能次数+1',
    5: '有学生提交次数+1', 6: '有学生提交次数+1', 7: '停止一次点击次数+1', 8: '拍照投屏一次次数+1',
  };
  put(4, '工具使用', t.accent, true);
  put(6, `本节课教师共使用课堂工具 [${view.allTimes}] 次。以下为详细分类统计。`, t.good);
  if (!view.tools.length) put(8, '暂无工具使用情况', t.dim);
  view.tools.slice(0, Math.max(1, height - 12)).forEach((tool, i) => {
    put(8 + i, `${tool.name || '工具'}  ${tool.num ?? 0} 次 · ${hints[Number(tool.tool_type)] || '—'}`, t.fg);
  });
  put(height - 3, app.message, t.good);
  put(height - 2, 'Esc 返回 · r 重新读取', t.muted);
  return canvas.output();
}

function renderLessonAnalysisScores(app, canvas, t, x, width, height) {
  const view = app.lessonAnalysisScorePicker;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => {
    canvas.fill(x, y, width - x - 1, 1, t.bg);
    canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  };
  put(4, '评分详情', t.accent, true);
  put(6, `${view.type === 1 ? '› 学生评分' : '  学生评分'}  ${view.type === 2 ? '› 小组评分' : '  小组评分'} · Tab/1/2 切换 · n=${view.rows.length}`, t.dim);
  const top = 8, bottom = height - 4;
  const visible = Math.max(1, bottom - top);
  if (!view.rows.length) put(top, view.type === 1 ? '暂无学生评分' : '暂无小组评分', t.dim);
  const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, view.rows.length - visible)));
  view.rows.slice(start, start + visible).forEach((row, i) => {
    const idx = start + i, active = idx === view.index;
    put(top + i, `${active ? '›' : ' '} NO.${idx + 1} ${row.name || ''}  ${row.score ?? '-'} 分`, active ? t.accent : t.fg);
  });
  put(height - 3, app.message, t.good);
  put(height - 2, 'Enter 查看该学生/小组的得分明细 · Esc 返回', t.muted);
  return canvas.output();
}

function renderLessonAnalysisScoreDetail(app, canvas, t, x, width, height) {
  const view = app.lessonAnalysisScoreDetailView;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => {
    canvas.fill(x, y, width - x - 1, 1, t.bg);
    canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  };
  put(4, `获取分值详情 · ${view.row?.name || ''}`, t.accent, true);
  const top = 7, bottom = height - 4;
  const visible = Math.max(1, bottom - top);
  if (!view.entries.length) put(top, '暂无得分详情', t.dim);
  const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, view.entries.length - visible)));
  view.entries.slice(start, start + visible).forEach((entry, i) => {
    const idx = start + i, active = idx === view.index;
    const value = Number(entry.value) || 0;
    put(top + i, `${active ? '›' : ' '} ${entry.time || ''}  ${entry.name || ''}  ${value >= 0 ? '+' : '-'}${Math.abs(value)}`, active ? t.accent : t.fg);
  });
  put(height - 3, app.message, t.good);
  put(height - 2, 'Esc 返回评分详情', t.muted);
  return canvas.output();
}

// 课堂录播卡片：网页 recording-card 展示封面时长、状态徽标、标题、教师年级学科、课堂类型与标签。
function renderRecordedCards(app, canvas, t, x, width, height, meta) {
  const rows = app.browseRows || [];
  const contentWidth = canvas.width - x - 2;
  const top = 9, bottom = height - 4;
  if (!rows.length) {
    canvas.text(x, top, app.busy ? '正在读取…' : '暂无符合条件的课堂录播。按 v 切换公开/我的 · F 调整筛选 · r 重试。', t.dim, null, false, contentWidth);
  } else {
    const cardH = 7, gap = 2;
    const cols = contentWidth >= 96 ? 3 : contentWidth >= 64 ? 2 : 1;
    const cardW = Math.floor((contentWidth - (cols - 1) * gap) / cols);
    const cardRows = Math.max(1, Math.floor((bottom - top) / cardH));
    const totalRows = Math.ceil(rows.length / cols);
    const activeRow = Math.floor(app.browseIndex / cols);
    let firstRow = Math.max(0, activeRow - cardRows + 1);
    firstRow = Math.min(firstRow, Math.max(0, totalRows - cardRows));
    const firstIndex = firstRow * cols;
    const lastIndex = Math.min(rows.length, firstIndex + cardRows * cols);
    for (let idx = firstIndex; idx < lastIndex; idx++) {
      const slot = idx - firstIndex;
      const cx = x + (slot % cols) * (cardW + gap);
      const cy = top + Math.floor(slot / cols) * cardH;
      renderRecordedCard(app, canvas, t, cx, cy, cardW, cardH, rows[idx], idx, idx === app.browseIndex);
    }
  }
  const pages = Math.max(1, meta?.numPages || 1);
  const page = meta?.page || app.recordedPage || 1;
  const pageY = height - 4;
  const prev = '[ ‹ 上一页 ]', next = '[ 下一页 › ]';
  canvas.text(x, pageY, prev, page > 1 ? t.accent : t.muted);
  canvas.text(x + 13, pageY, next, page < pages ? t.accent : t.muted);
  canvas.text(x + 26, pageY, clip(`第 ${page}/${pages} 页 · 共 ${meta?.total ?? rows.length} 节 · 我的 ${meta?.myVideoCount ?? 0} 节 · 处理中 ${meta?.myTranscodingCount ?? 0}`, contentWidth - 26), t.muted, null, false, Math.max(0, contentWidth - 26));
  if (page > 1) app.hits.push({ x, y: pageY, w: textWidth(prev), h: 1, action: 'recorded-page', data: -1 });
  if (page < pages) app.hits.push({ x: x + 13, y: pageY, w: textWidth(next), h: 1, action: 'recorded-page', data: 1 });
  canvas.text(x, height - 3, app.message, t.good, null, false, contentWidth);
  canvas.text(x, height - 2, '录播卡片对应网页 classroom_recording：公开/我的两档、评课结果、播放计数 · Enter 详情', t.muted, null, false, contentWidth);
  canvas.text(x, height - 1, `Coral ${app.theme} · 课堂录播 · U 切换账号`, t.muted);
}

function formatRecordedDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  const pad = value => String(value).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function formatRecordedSize(bytes) {
  const size = Number(bytes) || 0;
  if (!size) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const power = Math.min(Math.floor(Math.log(size) / Math.log(1024)), units.length - 1);
  return `${(size / 1024 ** power).toFixed(power ? 2 : 0)} ${units[power]}`;
}

function recordedStatus(row) {
  const transcode = Number(row.transcode_status);
  if (transcode === 3) return (Number(row.view_count) || 0) + ' 次观看';
  return row.transcode_status_name || { 0: '待转码', 1: '排队中', 2: '转码中', 4: '转码失败' }[transcode] || '处理中';
}

function renderRecordedCard(app, canvas, t, cx, cy, w, h, row, idx, active) {
  const border = active ? t.accent : t.border;
  canvas.fill(cx, cy, w, h, active ? t.select : t.bg);
  canvas.text(cx, cy, `╭${'─'.repeat(Math.max(0, w - 2))}╮`, border);
  for (let r = 1; r < h - 1; r++) {
    canvas.text(cx, cy + r, '│', border);
    canvas.text(cx + w - 1, cy + r, '│', border);
  }
  canvas.text(cx, cy + h - 1, `╰${'─'.repeat(Math.max(0, w - 2))}╯`, border);
  const inner = w - 4;
  const line = (r, text, fg, bold) => canvas.text(cx + 2, cy + r, clip(text, inner), fg, null, bold, inner);
  const ready = Number(row.transcode_status) === 3;
  const tags = Array.isArray(row.teaching_tag) ? row.teaching_tag : String(row.teaching_tag || '').split(/[,，、;；\n]/).filter(Boolean);
  line(1, row.title || row.video_name || `录播 ${row.id}`, active ? t.accent : t.fg, true);
  const scopeBadge = app.recordedScope === 'mine' ? (Number(row.is_public) === 1 ? '已公开' : '未公开') : (row.is_public === undefined ? '' : (Number(row.is_public) === 1 ? '已公开' : '未公开'));
  line(2, `${formatRecordedDuration(row.duration)} · ${ready ? (row.video_spec || '1080P · MP4') : (row.transcode_status_name || '转码中')}${scopeBadge ? ` · ${scopeBadge}` : ''}`, ready ? t.good : t.dim);
  line(3, `教师：${row.teacher_name || '-'} · ${row.grade_name || ''}${row.subject_name || ''}`, t.dim);
  line(4, `类型：${row.course_type_name || '普通课'}${tags.length ? ` · 标签 ${tags.slice(0, 2).join('、')}` : ''}`, t.muted);
  const badge = Number(row.is_reviewed) === 1 ? `评课 ${row.rating ? `${row.rating} 星` : '已完成'}` : (app.recordedScope === 'mine' ? '待评课' : recordedStatus(row));
  line(5, `${badge} · 上传 ${row.upload_time || '-'}`, Number(row.is_reviewed) === 1 ? t.accent : t.muted);
  app.hits.push({ x: cx, y: cy + 1, w: w, h: 4, action: 'recorded-row', data: idx });
}

function renderRecordedDetail(app, canvas, t, x, width, height) {
  const { row } = app.recordedDetail;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => {
    canvas.fill(x, y, width - x - 1, 1, t.bg);
    canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  };
  const ready = Number(row.transcode_status) === 3 && row.video_url;
  put(4, `录播详情 · ${row.title || row.video_name || row.id}`, t.accent, true);
  put(6, `教师：${row.teacher_name || '-'} · 年级：${row.grade_name || '-'} · 学科：${row.subject_name || '-'}`, t.fg);
  put(7, `课堂类型：${row.course_type_name || '普通课'} · 时长 ${formatRecordedDuration(row.duration)} · 大小 ${formatRecordedSize(row.transcoded_file_size)}`, t.dim);
  put(8, `录制时间：${row.upload_time || '-'} · 状态：${row.transcode_status_name || recordedStatus(row)} · 观看 ${Number(row.view_count) || 0} 次`, t.dim);
  const tags = Array.isArray(row.teaching_tag) ? row.teaching_tag : String(row.teaching_tag || '').split(/[,，、;；\n]/).filter(Boolean);
  put(9, `教学标签：${tags.length ? tags.join('、') : '—'} · 评课：${Number(row.is_reviewed) === 1 ? '已评课' : '待评课'}`, t.dim);
  // 评课结果：网页 review_list[0] 的 rating/review_text/review_user_name/review_time。
  const review = (Array.isArray(row.review_list) ? row.review_list : [])[0] || null;
  if (review) {
    const stars = Number(review.rating) >= 1 && Number(review.rating) <= 5 ? '★'.repeat(Number(review.rating)) : '未评分';
    put(11, `评课人：${review.review_user_name || '-'} · ${review.review_time || '-'} · ${stars}`, t.accent);
    put(12, `评课意见：${(review.review_text || '暂无评课意见').replace(/<[^>]*>/g, '')}`, t.fg);
    const attachments = Array.isArray(review.review_attachments) ? review.review_attachments : [];
    if (attachments.length) put(13, `评课表附件 ${attachments.length} 份：${attachments.map(a => a.name || '未命名').slice(0, 3).join('、')}`, t.muted);
  } else {
    put(11, '评课结果：该录播待评课，暂无评课结果', t.dim);
  }
  put(15, ready ? '视频地址：' + clip(row.video_url, contentWidth - 5) : `播放状态：${recordedStatus(row)}，转码完成后可播放`, ready ? t.good : t.amber);
  if (row.origin_file_url) put(16, '原始文件：' + clip(row.origin_file_url, contentWidth - 5), t.muted);
  const deleteHint = app.canDeleteRecorded?.(row)
    ? 'd 删除（需确认） · p 播放/计数 · c 复制链接 · Esc 返回'
    : `该录播${Number(row.is_reviewed) === 1 ? '已评课' : '仍在转码'}，网页不提供删除 · p 播放/计数 · c 复制 · Esc 返回`;
  put(18, deleteHint, t.muted);
  put(height - 3, app.message, t.good);
  drawAccountPicker(app, canvas, t, width);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

function renderRecordedFilters(app, canvas, t, x, width, height) {
  const picker = app.recordedFilterPicker;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => {
    canvas.fill(x, y, width - x - 1, 1, t.bg);
    canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  };
  put(4, '课堂录播 / 筛选', t.accent, true);
  put(5, '网页 filter-bar：年级、学科、课堂类型；我的录播另有评课与转码筛选', t.muted);
  let cursor = 7;
  picker.fields.forEach((field, fieldIdx) => {
    const active = fieldIdx === picker.fieldIndex;
    const chosen = { grade: picker.gradeId, subject: picker.subjectId, course: picker.courseType, review: picker.isReviewed, transcode: picker.transcodeStatus }[field.field];
    const current = field.options.find(option => String(option.id) === String(chosen ?? ''));
    put(cursor, `${active ? '›' : ' '} ${field.label}：${current?.name || '全部'}`, active ? t.accent : t.fg, active);
    cursor += 1;
    if (active) {
      const visible = Math.max(1, Math.min(field.options.length, height - cursor - 5));
      const start = Math.max(0, Math.min(picker.optionIndex - Math.floor(visible / 2), field.options.length - visible));
      field.options.slice(start, start + visible).forEach((option, i) => {
        const idx = start + i;
        const selected = String(option.id) === String(chosen ?? '');
        put(cursor + i, `${idx === picker.optionIndex ? '›' : ' '} ${selected ? '●' : '○'} ${option.name}`, idx === picker.optionIndex ? t.accent : selected ? t.good : t.dim);
      });
      cursor += visible;
    }
  });
  put(height - 3, 'Tab/←→ 切字段 · ↑↓ 选选项 · 空格选中 · Enter 应用 · Esc 取消', t.muted);
  put(height - 2, app.message, t.good);
  drawAccountPicker(app, canvas, t, width);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

function renderQuestionEditor(app, canvas, t, x, width, height) {
  const editor = app.questionEditor;
  const contentWidth = canvas.width - x - 2;
  const put = (y, text, fg = t.fg, bold = false) => {
    if (y < 3 || y >= height - 1) return;
    canvas.fill(x, y, width - x - 1, 1, t.bg);
    canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  };
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  if (editor.knowledge) {
    const picker = editor.knowledge;
    const target = app.questionKnowledgeTargets(editor).find(item => item.key === editor.targetKey);
    put(4, `题目编辑器 / 知识点 · ${target?.label || '整题知识点'}`, t.accent, true);
    put(5, `共 ${picker.count} 项 · 第 ${picker.curPage}/${Math.max(1, Math.ceil(picker.count / picker.perPage))} 页 · 已选 ${picker.selected.size} · 搜索 ${picker.input !== null ? `${picker.input}▏` : picker.keyword || '全部'}`, t.dim);
    const visible = Math.max(1, height - 10);
    picker.items.slice(0, visible).forEach((item, index) => {
      const selected = picker.selected.has(item.k_id);
      put(7 + index, `${index === picker.index ? '›' : ' '} ${selected ? '[x]' : '[ ]'} ${item.name} · ${item.k_id}`, index === picker.index ? t.accent : selected ? t.good : t.fg);
    });
    if (!picker.items.length) put(7, '当前页没有知识点；可按 / 搜索或 [ ] 切换分页', t.dim);
    put(height - 3, editor.message, t.good);
    put(height - 2, '↑↓选择 · 空格勾选 · Enter应用 · /搜索 · [ ]翻页 · Esc返回', t.muted);
    drawAccountPicker(app, canvas, t, width);
    return canvas.output();
  }
  put(4, `完整题目编辑器 · q_id ${editor.draft.q_id} · ${editor.checked ? '已知识点校验' : '待知识点校验'}`, t.accent, true);
  const target = app.questionKnowledgeTargets(editor).find(item => item.key === editor.targetKey);
  put(5, `知识点目标：${target?.label || '整题知识点'} · T切换`, t.dim);
  if (editor.raw) {
    const lines = JSON.stringify(editor.draft, null, 2).split('\n');
    const visible = Math.max(1, height - 11);
    const maxScroll = Math.max(0, lines.length - visible);
    editor.rawScroll = Math.max(0, Math.min(editor.rawScroll || 0, maxScroll));
    lines.slice(editor.rawScroll, editor.rawScroll + visible).forEach((line, index) => put(7 + index, line, t.fg));
    put(height - 3, editor.message, t.good);
    put(height - 2, `↑↓滚动 ${Math.min(editor.rawScroll + 1, lines.length)}-${Math.min(editor.rawScroll + visible, lines.length)}/${lines.length} · v字段编辑 · r重读 · s保存 · Esc返回`, t.muted);
  } else {
    const visible = Math.max(1, height - 11);
    const start = Math.max(0, Math.min(editor.index - Math.floor(visible / 2), Math.max(0, editor.fields.length - visible)));
    editor.fields.slice(start, start + visible).forEach((entry, index) => {
      const active = start + index === editor.index;
      let preview;
      try { preview = entry.value !== null && typeof entry.value === 'object' ? JSON.stringify(entry.value) : String(entry.value ?? ''); } catch { preview = '[数据无法显示]'; }
      put(7 + index, `${active ? '›' : ' '} ${entry.field}: ${preview}`, active ? t.accent : t.fg, active);
    });
    if (editor.editing) put(height - 4, `${editor.field}: ${editor.buffer}▏`, t.accent);
    put(height - 3, editor.message, t.good);
    put(height - 2, '↑↓字段 · Enter编辑 · k知识点 · c校验 · s保存 · r重读 · v原始 · Esc返回', t.muted);
  }
  drawAccountPicker(app, canvas, t, width);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

// 上传表单：对应网页 upload-recording 弹窗。终端用本地路径代替文件选择器。
function renderRecordedUploadForm(app, canvas, t, x, width, height) {
  const form = app.recordedUploadForm;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => {
    if (y < 3 || y >= height - 1) return;
    canvas.fill(x, y, width - x - 1, 1, t.bg);
    canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  };
  put(4, '课堂录播 / 上传录播课堂', t.accent, true);
  put(5, '网页支持 MP4、MOV、AVI、MKV、TS、WMV，单文件上限 20GB；开始后可关闭页面，断点续传需重选同一文件', t.muted);
  const marker = field => form.field === field ? '›' : ' ';
  const grades = app.recordedUploadGrades?.() || [];
  const subjects = app.recordedUploadSubjects?.() || [];
  const grade = grades.find(item => Number(item.id) === Number(form.gradeId));
  const subject = subjects.find(item => Number(item.id) === Number(form.subjectId));
  const courseName = { 1: '常态课', 2: '公开课', 3: '示范课', 4: '教研课' }[Number(form.courseType)] || '—';
  const active = field => form.field === field ? t.accent : t.fg;
  put(7, `${marker('filePath')} 视频文件：${form.filePath || '（未选择，Enter 输入绝对路径）'}`, active('filePath'), form.field === 'filePath');
  put(8, `${marker('title')} 课堂名称：${form.title || '（必填，最多 100 字）'}`, active('title'), form.field === 'title');
  put(9, `${marker('grade')} 年级：${grade?.name || '请选择'}${form.field === 'grade' ? '  ↑↓ 选择' : ''}`, active('grade'));
  put(10, `${marker('subject')} 学科：${subject?.name || '请选择'}${form.field === 'subject' ? '  ↑↓ 选择' : ''}`, active('subject'));
  put(11, `${marker('course')} 课堂类型：${courseName}${form.field === 'course' ? '  ↑↓ 选择' : ''}`, active('course'));
  put(12, `${marker('tags')} 教学标签：${form.teachingConcept || '（可选，逗号分隔）'}`, active('tags'), form.field === 'tags');
  put(13, `${marker('save')} [ 开始上传 ]`, form.field === 'save' ? t.accent : t.good, form.field === 'save');
  const fieldRows = { filePath: 7, title: 8, grade: 9, subject: 10, course: 11, tags: 12 };
  for (const [field, row] of Object.entries(fieldRows)) {
    app.hits.push({ x, y: row, w: contentWidth, h: 1, action: 'recorded-upload-field', data: field });
  }
  app.hits.push({ x, y: 13, w: contentWidth, h: 1, action: 'recorded-upload-submit' });
  if (form.error) put(15, form.error, t.amber);
  put(height - 3, 'Tab 切换字段 · 文本字段直接输入 · 年级/学科/类型用 ↑↓ · Enter 在「开始上传」提交确认', t.muted);
  put(height - 2, app.message, t.good);
  drawAccountPicker(app, canvas, t, width);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

// 上传任务面板：对应网页 active-upload 与弹窗 taskMode 状态。
function renderRecordedUploadPanel(app, canvas, t, x, width, height) {
  const task = app.recordedUploadStatus;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => {
    if (y < 3 || y >= height - 1) return;
    canvas.fill(x, y, width - x - 1, 1, t.bg);
    canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  };
  put(4, '课堂录播 / 上传任务', t.accent, true);
  if (!task) {
    put(6, '当前没有上传任务。按 u 打开上传表单。', t.dim);
    put(height - 2, app.message, t.good);
    return canvas.output();
  }
  const progress = Math.max(0, Math.min(100, Number(task.progress) || 0));
  const barWidth = Math.max(10, Math.min(40, contentWidth - 24));
  const filled = Math.round((progress / 100) * barWidth);
  put(6, `课堂名称：${task.title || '-'}`, t.fg, true);
  put(7, `年级 / 学科：${[task.gradeName, task.subjectName].filter(Boolean).join(' / ') || '—'} · 类型 ${task.courseTypeName || '—'}`);
  put(8, `文件：${task.fileName || '-'} (${formatRecordedSize(task.fileSize)}) · 任务 ${task.taskId ? `#${task.taskId}` : '正在创建'}`);
  put(9, `进度：${'█'.repeat(filled)}${'░'.repeat(barWidth - filled)} ${progress.toFixed(1)}%`, progress >= 100 ? t.good : t.accent);
  put(10, `状态：${task.phaseLabel || task.phase}`, task.phase === 'failed' || task.phase === 'delete-failed' ? t.amber : t.fg);
  if (task.error) put(11, `错误：${task.error}`, t.amber);
  // 动作行：按顺序排版并记录每个按钮的起始列，鼠标点击与键盘键位共用动作名。
  const actions = [];
  if (task.canPause) actions.push({ key: 'p', label: 'p 暂停' });
  if (task.canResume) actions.push({ key: 'r', label: task.needsFile ? 'r 选择原文件续传' : 'r 继续' });
  if (task.canCancel) actions.push({ key: 'c', label: 'c 取消任务（需确认）' });
  const actionText = actions.map(item => item.label).join(' · ');
  put(13, actionText, t.muted);
  let actionX = x;
  for (const item of actions) {
    app.hits.push({ x: actionX, y: 13, w: textWidth(item.label), h: 1, action: 'recorded-upload-action', data: item.key });
    actionX += textWidth(item.label) + 3;
  }
  if (task.needsFile) put(14, `续传需要原文件「${task.fileName}」，名称、大小、修改时间必须一致`, t.amber);
  put(height - 3, '上传中可关闭面板；程序退出后任务记录保留，下次按 u 可续传', t.muted);
  put(height - 2, app.message, t.good);
  drawAccountPicker(app, canvas, t, width);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

// 讲义卡片：网页版 rs_list 每项一张卡片，含名称、发送/分享状态、班级、上课与编辑日期、操作按钮。
function renderHandoutCards(app, canvas, t, x, width, height) {
  const rows = app.browseRows || [];
  const top = 8, bottom = height - 4;
  const contentWidth = canvas.width - x - 2;
  if (!rows.length) {
    canvas.text(x, top, app.busy ? '正在读取…' : '当前章节与状态下暂无讲义。按 c 换章节 · v 切状态 · r 重试 · n 新建。', t.dim);
    return;
  }
  const cardH = 9, gap = 2;
  const cols = contentWidth >= 96 ? 3 : contentWidth >= 66 ? 2 : 1;
  const cardW = Math.floor((contentWidth - (cols - 1) * gap) / cols);
  // 分页行固定在 height-4，卡片区只占其上方，避免与底部提示重叠。
  const cardAreaBottom = height - 5;
  const cardRows = Math.max(1, Math.floor((cardAreaBottom - top) / cardH));
  const totalRows = Math.ceil(rows.length / cols);
  const activeRow = Math.floor(app.browseIndex / cols);
  let firstRow = Math.max(0, activeRow - cardRows + 1);
  firstRow = Math.min(firstRow, Math.max(0, totalRows - cardRows));
  const firstIndex = firstRow * cols;
  const lastIndex = Math.min(rows.length, firstIndex + cardRows * cols);
  for (let idx = firstIndex; idx < lastIndex; idx++) {
    const slot = idx - firstIndex;
    const cx = x + (slot % cols) * (cardW + gap);
    const cy = top + Math.floor(slot / cols) * cardH;
    renderHandoutCard(app, canvas, t, cx, cy, cardW, cardH, rows[idx], idx, idx === app.browseIndex);
  }
  // 服务端分页：网页版每页 12 条，翻页保留章节与状态。
  const page = app.handoutPage || 1;
  const total = app.features?.handoutMeta?.count ?? rows.length;
  const pages = Math.max(1, Math.ceil(total / (app.handoutPerPage || 12)));
  const pageY = height - 4;
  const prev = '[ ‹ 上一页 ]', next = '[ 下一页 › ]';
  canvas.text(x, pageY, prev, page > 1 ? t.accent : t.muted);
  canvas.text(x + 13, pageY, next, page < pages ? t.accent : t.muted);
  canvas.text(x + 26, pageY, `第 ${page}/${pages} 页 · 共 ${total} 条 · 本页 ${rows.length} 条 · P 打印`, t.muted);
  if (page > 1) app.hits.push({ x, y: pageY, w: textWidth(prev), h: 1, action: 'handout-page', data: -1 });
  if (page < pages) app.hits.push({ x: x + 13, y: pageY, w: textWidth(next), h: 1, action: 'handout-page', data: 1 });
}

function renderHandoutCard(app, canvas, t, cx, cy, w, h, row, idx, active) {
  const border = active ? t.accent : t.border;
  canvas.fill(cx, cy, w, h, active ? t.select : t.bg);
  canvas.text(cx, cy, `╭${'─'.repeat(Math.max(0, w - 2))}╮`, border);
  for (let r = 1; r < h - 1; r++) {
    canvas.text(cx, cy + r, '│', border);
    canvas.text(cx + w - 1, cy + r, '│', border);
  }
  canvas.text(cx, cy + h - 1, `╰${'─'.repeat(Math.max(0, w - 2))}╯`, border);
  const inner = w - 4;
  const line = (r, text, fg, bold) => canvas.text(cx + 2, cy + r, clip(text, inner), fg, null, bold, inner);
  const sent = Number(row.send_status) === 1;
  const send = sent ? '已发送' : Number(row.send_status) === 0 ? '未发送' : '状态未知';
  const share = { 1: '个人使用', 2: '本校共享' }[Number(row.share_type)] || '';
  const classes = (row.cls_list || []).map(c => c.name).filter(Boolean).join('、');
  line(1, row.name || `讲义 ${row.tea_handouts_id ?? row.id ?? ''}`, active ? t.accent : t.fg, true);
  line(2, `${send}${share ? ` · ${share}` : ''}${Number(row.push_status) === 2 ? ' · 已推送' : ''}`, sent ? t.good : t.dim);
  line(3, `班级：${classes || '-'}`, t.dim);
  line(4, `上课：${row.start_time || '-'}`, t.dim);
  line(5, `编辑：${row.update_time || '-'}`, t.muted);
  // 操作按钮对应网页卡片：查看结果 / 分享 / 修改 / 发送讲义 / 复制 / 移动 / 撤回 / 删除；
  // 详情由点击卡片正文或 Enter 打开，窄卡片自动换行到第二行。
  const buttons = [['结果', 'result'], ['打印', 'print'], ['分享', 'share'], ['修改', 'edit'], ['发送', 'send'], ['复制', 'copy'], ['移动', 'move']];
  if (sent) buttons.push(['撤回', 'recall']);
  buttons.push(['删除', 'delete']);
  let bx = cx + 2, by = cy + 6;
  const maxY = cy + h - 2;
  for (const [label, action] of buttons) {
    const shown = `[${label}]`, bw = textWidth(shown);
    if (bx + bw > cx + w - 2) {
      bx = cx + 2;
      by += 1;
      if (by > maxY) break;
    }
    canvas.text(bx, by, shown, action === 'delete' ? t.amber : t.accent);
    app.hits.push({ x: bx, y: by, w: bw, h: 1, action: 'handout-action', data: { index: idx, action } });
    bx += bw + 1;
  }
  app.hits.push({ x: cx, y: cy + 1, w: w, h: 5, action: 'browse-row', data: idx });
}

// 发送讲义对话框：对应网页 send_dialog，Tab 切换 按班级/按小组/按学生，空格勾选。
function renderHandoutSendPicker(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const picker = app.handoutSendPicker;
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  if (app.paperPdfPathInput !== null) {
    put(1, '5G 高效课堂 / 保存作业 PDF', t.accent, true);
    put(3, `${app.paperPdfPathInput}▏`, t.fg);
    put(5, '输入本地路径 · Enter 下载（仅 PDF，禁止覆盖）· Esc 取消下载', t.dim);
    put(height - 2, app.message, t.muted);
    put(height - 1, `Coral ${app.theme} · 作业 PDF`, t.muted);
    return canvas.output();
  }
  put(1, '5G 高效课堂 / 发送讲义', t.accent, true);
  put(2, clip(`「${picker.handoutName}」· Tab 切换方式 · 空格勾选 · a 全选 · Enter 确认 · Esc 取消`, width - x - 2), t.dim);
  const types = [[1, '按班级'], [2, '按小组'], [3, '按学生']];
  let tx = x;
  for (const [id, label] of types) {
    const shown = `${picker.type === id ? '›' : ' '}${label}`;
    canvas.text(tx, 4, shown, picker.type === id ? t.accent : t.dim, null, picker.type === id);
    app.hits.push({ x: tx, y: 4, w: textWidth(shown), h: 1, action: 'handout-send-type', data: id });
    tx += textWidth(shown) + 3;
  }
  const rows = app.handoutSendRows(picker);
  const visible = Math.max(1, height - 11);
  const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
  rows.slice(start, start + visible).forEach((row, i) => {
    const idx = start + i, active = idx === picker.index;
    const indent = row.indent ? '    ' : '  ';
    const mark = row.kind === 'class' && picker.type !== 1 ? '▾ ' : '';
    const text = `${indent}${row.kind === 'class' ? (active ? '›' : ' ') : ' '} [${row.checked ? 'x' : ' '}] ${mark}${row.name}`;
    put(6 + i, clip(text, width - x - 3), active ? t.accent : row.checked ? t.good : t.fg, active);
    app.hits.push({ x, y: 6 + i, w: width - x - 2, h: 1, action: 'handout-send-row', data: idx });
  });
  if (!rows.length) put(6, '暂无班级或小组/学生数据，按 Esc 返回', t.dim);
  // 已选摘要与提交按钮
  const clsCount = picker.checkedClasses.size;
  const groupCount = picker.checkedGroups.size;
  const stuCount = picker.checkedStudents.size;
  const summary = picker.type === 1
    ? `已选 ${clsCount} 个班级`
    : picker.type === 2
      ? `已选 ${clsCount} 个班级 · ${groupCount} 个小组`
      : `已选 ${clsCount} 个班级 · ${stuCount} 名学生`;
  canvas.text(x, height - 4, clip(summary, width - x - 2), t.good);
  canvas.text(x, height - 3, clip(app.message, width - x - 2), t.muted);
  const submit = '[ Enter 确认发送 ]';
  canvas.text(x, height - 2, submit, t.accent);
  app.hits.push({ x, y: height - 2, w: textWidth(submit), h: 1, action: 'handout-send-submit' });
  canvas.text(x, height - 1, `Coral ${app.theme} · 发送讲义`, t.muted);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

// 讲义编辑表单：覆盖讲义列表区，Tab 切换字段，Enter/空格操作。
function renderHandoutEdit(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg); // 清掉浏览页 tabs 与列表残留
  const edit = app.handoutEdit;
  // 覆盖层逐行先清空，避免底层标题/提示行尾部残留。
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  put(1, `5G 高效课堂 / ${edit.isNew ? '新建讲义' : '编辑讲义'}`, t.accent, true);
  put(2, 'Tab 切换字段 · Esc 退出 · 写操作在保存字段按 Enter 后仍需确认', t.dim);
  const active = field => edit.field === field;
  put(4, `${active('name') ? '›' : ' '} 名称：${edit.name || ''}${active('name') ? '▏' : ''}（1-40 字）`, active('name') ? t.accent : t.fg, active('name'));
  put(5, `${active('catalog') ? '›' : ' '} 目录：${edit.catalogName || (edit.catalogId ? `目录 ${edit.catalogId}` : '未选择')}（f 选当前教材目录）`, active('catalog') ? t.accent : t.fg, active('catalog'));
  const classEntries = [...app.store.classes.keys()];
  const displayName = name => app.store.metadata?.get(name)?.name || name;
  const selectedNames = classEntries.filter(name => edit.clsIds.includes(app.store.metadata?.get(name)?.id)).map(displayName);
  put(6, `${active('classes') ? '›' : ' '} 班级：${selectedNames.length ? selectedNames.join('、') : '未选择'}（↑↓ 移动 · 空格 勾选）`, active('classes') ? t.accent : t.fg, active('classes'));
  const classRows = Math.min(classEntries.length, height - 12);
  classEntries.slice(0, classRows).forEach((name, i) => {
    const classId = app.store.metadata?.get(name)?.id ?? 0;
    const cursor = i === (edit.clsCursor ?? 0);
    const checked = edit.clsIds.includes(classId) ? '[x]' : '[ ]';
    put(7 + i, `    ${cursor ? '›' : ' '} ${checked} ${displayName(name)}`, cursor && active('classes') ? t.accent : edit.clsIds.includes(classId) ? t.good : t.dim, cursor && active('classes'));
  });
  const timeY = 7 + classRows + 1;
  put(timeY, `${active('time') ? '›' : ' '} 上课时间：${edit.startTime || ''}${active('time') ? '▏' : ''}（原样发送，如 2026-11-28 08:00）`, active('time') ? t.accent : t.fg, active('time'));
  const resources = edit.resources || [];
  // 内容字段：Enter 打开资源库选择；↑↓ 移动光标，x 移除选中项。
  put(timeY + 1, `${active('content') ? '›' : ' '} 内容 ${resources.length} 项：${active('content') ? 'Enter 打开资源库 · ↑↓ 选择 · x 移除' : ''}`, active('content') ? t.accent : t.fg, active('content'));
  const contentRows = Math.max(0, height - timeY - 8);
  resources.slice(0, contentRows).forEach((item, i) => {
    const label = Number(item.resource_type) === 0 ? `分组 ${item.name || ''}` : `${Number(item.resource_type) === 1 ? '习题' : '素材'} ${item.name || item.resource_id || ''}`;
    const cursor = active('content') && i === (edit.contentCursor ?? 0);
    put(timeY + 2 + i, `    ${cursor ? '›' : ' '} · ${label}`, cursor ? t.accent : t.dim);
  });
  if (resources.length > contentRows) put(height - 6, `    … 共 ${resources.length} 项内容`, t.muted);
  put(height - 5, `${active('save') ? '›' : ' '} 保存：${active('save') ? '按 Enter 提交确认' : '切到此字段按 Enter 提交确认'}`, active('save') ? t.accent : t.dim, active('save'));
  put(height - 3, app.message, t.good);
  put(height - 2, '接口：/tea/test/teaching/make/handouts/info/ · 字段契约见 docs/教学与资源接口.md', t.muted);
  put(height - 1, `Coral ${app.theme} · 讲义编辑`, t.muted);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

// 作业创建/编辑：对应网页 task_make。字段固定一行一项，活动字段下方展开候选列表。
function renderTaskEdit(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const edit = app.taskEdit;
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  put(1, `5G 高效课堂 / ${edit.isNew ? '新建作业' : '编辑作业'}`, t.accent, true);
  put(2, 'Tab/←→ 字段 · Enter 下一项 · 空格切换 · Esc 退出', t.dim);
  const on = field => edit.field === field ? t.accent : t.fg;
  const mark = field => edit.field === field ? '›' : ' ';
  let row = 4;
  // 窄终端省略括号内的操作提示，优先保留字段值。
  const hint = text => (width - x >= 92 ? text : '');
  const timeActive = edit.field === 'time';
  const timeMark = f => timeActive && (edit.timeField || 'start') === f ? '›' : '';
  const putField = (field, text) => { put(row, `${mark(field)} ${text}`, on(field), edit.field === field); row += 1; };
  putField('name', `名称：${edit.name || ''}${edit.field === 'name' ? '▏' : ''}${hint(`（${[...(edit.name || '')].length}/40）`)}`);
  putField('time', `发布：${timeMark('start')}${edit.startTime || '-'}　截止：${timeMark('end')}${edit.endTime || '-'}`);
  putField('share', `共享范围：${edit.shareType === 2 ? '本校共享' : '仅自己可见'}${hint('（空格切换）')}`);
  const openLabel = { 1: '完成时', 2: '截止时', 3: `完成后 ${edit.answerOpenMinutes || 0} 分钟`, 4: '手动推送' }[edit.answerOpenType] || '完成时';
  putField('answerOpen', `答案开放：${openLabel}${hint(`（↑↓ 选择${edit.answerOpenType === 3 ? ' · 数字填分钟' : ''}）`)}`);
  putField('scoreShow', `显示成绩：${edit.scoreShowType === 2 ? '答案开放后显示' : '立即显示'}${hint('（空格切换）')}`);
  const standardText = edit.standardSet ? `正确率 ≥ ${edit.standardValue || 0}% 奖励 ${edit.standardReward || 0} 分` : '不设置';
  putField('standard', `达标率：${standardText}${hint(`（空格开关${edit.standardSet ? ' · jk 切换 · 数字填写' : ''}）`)}`);
  const correctLabel = { 1: '老师批改', 2: '组长批改', 3: '学生互批' }[edit.correctType] || '老师批改';
  putField('correct', `批改：${correctLabel}${hint('（↑↓ 选择）')}`);
  putField('demand', `要求：${edit.demand || (width - x >= 92 ? '（可选，100 字内）' : '—')}`);
  const rows = app.taskEditRows(edit);
  const modeLabel = { 1: '按班级', 2: '按小组', 3: '按学生' }[edit.receiveType] || '按班级';
  const chosenText = edit.receiveType === 1
    ? `${edit.checkedClasses.size} 个班级`
    : edit.receiveType === 2
      ? `${edit.checkedGroups.size} 个小组 / ${edit.checkedClasses.size} 个班级`
      : `${edit.checkedStudents.size} 名学生 / ${edit.checkedClasses.size} 个班级`;
  putField('classes', `接收：${modeLabel} ${chosenText}${hint('（t 换方式 · 空格选 · a 全选）')}`);
  putField('content', `内容 ${edit.resources.length} 项 · 分值${edit.scoreSet ? '自定义' : '不设置'}${hint('（Enter 选题 · r 替换习题 · x 移除 · s 填分 · v 开关）')}`);
  const saveY = height - 5;
  // 活动字段的候选列表画在剩余区域，save 行固定在最下方。
  const listTop = row;
  const listBottom = saveY - 1;
  const budget = Math.max(0, listBottom - listTop + 1);
  if (budget > 0) {
    if (edit.field === 'classes' && rows.length) {
      const start = Math.max(0, Math.min((edit.classCursor || 0) - Math.floor(budget / 2), rows.length - budget));
      rows.slice(start, start + budget).forEach((item, i) => {
        const active = start + i === (edit.classCursor || 0);
        const indent = item.indent ? '    ' : '  ';
        const box = item.checked ? '[x]' : '[ ]';
        put(listTop + i, `${indent}${active ? '›' : ' '} ${box} ${clip(item.name || `#${item.id}`, 30)}`, active ? t.accent : item.checked ? t.good : t.dim, active);
      });
    } else if (edit.field === 'content' && edit.resources.length) {
      const start = Math.max(0, Math.min((edit.contentCursor || 0) - Math.floor(budget / 2), edit.resources.length - budget));
      edit.resources.slice(start, start + budget).forEach((item, i) => {
        const active = start + i === (edit.contentCursor || 0);
        const scored = (item.ask_list || []).map(a => a.score).filter(v => v !== '' && v !== undefined);
        const score = scored.length ? ` · 分值 ${scored.slice(0, 6).join('/')}` : '';
        const label = (item.name || `资源 ${item.resource_id}`).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        put(listTop + i, `  ${active ? '›' : ' '} ${clip(label, Math.max(10, width - x - 26))}${score}`, active ? t.accent : t.dim, active);
      });
    } else if (edit.field === 'time') {
      put(listTop, '  ↑↓/jk 切换发布/截止，数字与 - : 空格 可直接修改（YYYY-MM-DD HH:mm）', t.dim);
    } else if (edit.field === 'standard' && edit.standardSet) {
      put(listTop, `  当前编辑：${edit.standardField === 'reward' ? '达标奖励分' : '正确率'} · ↑↓/jk 切换`, t.dim);
    }
  }
  put(saveY, `${mark('save')} 保存：切到此字段按 Enter，二次确认后写入服务端`, on('save'), edit.field === 'save');
  put(height - 3, app.message, t.good);
  put(height - 2, `接口：/tea/test/teaching/create/update/task/info/ · ${edit.isNew ? '新建' : `tea_rs_id=${edit.rsId}`}`, t.muted);
  put(height - 1, `Coral ${app.theme} · 作业编辑`, t.muted);
  if (app.taskReplacementPicker) return renderTaskReplacementPicker(app, canvas, t, x, width, height);
  if (app.editResourcePicker) return renderEditResourcePicker(app, canvas, t, x, width, height);
  if (app.scoreEditor) return renderScoreEditor(app, canvas, t, x, width, height);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

function renderTaskReplacementPicker(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const picker = app.taskReplacementPicker;
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  put(1, '5G 高效课堂 / 替换作业习题', t.accent, true);
  put(2, '↑↓/jk 选择 · Enter 加载并替换 · Esc 取消（仅确认后修改原题）', t.dim);
  put(3, '接口：/tea/test/no_pad/change_question_preview/ · /rs/get_question/', t.muted);
  const visible = Math.max(1, height - 9);
  const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.items.length - visible)));
  picker.items.slice(start, start + visible).forEach((item, i) => {
    const active = start + i === picker.index;
    const label = String(item.content || item.name || item.display_name || `题目 ${item.id}`).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    put(5 + i, `${active ? '›' : ' '} ${clip(label, Math.max(10, width - x - 18))} #${item.id}`, active ? t.accent : t.fg, active);
  });
  if (!picker.items.length) put(5, picker.loading ? '正在读取替换候选…' : '暂无可替换习题', t.dim);
  put(height - 3, app.message, t.good);
  put(height - 1, `Coral ${app.theme} · 题目替换`, t.muted);
  return canvas.output();
}

// 考试创建/编辑：对应网页 exam_make，题目按题组分值提交。
function renderExamEdit(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const edit = app.examEdit;
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  put(1, `5G 高效课堂 / ${edit.isNew ? '新建考试' : '编辑考试'}`, t.accent, true);
  put(2, 'Tab/←→ 字段 · Enter 下一项 · 空格切换 · Esc 退出', t.dim);
  const on = field => edit.field === field ? t.accent : t.fg;
  const mark = field => edit.field === field ? '›' : ' ';
  let row = 4;
  const hint = text => (width - x >= 92 ? text : '');
  const dtActive = edit.field === 'datetime';
  const dateField = edit.dateField || 'date';
  const dm = f => dtActive && dateField === f ? '›' : '';
  const putField = (field, text) => { put(row, `${mark(field)} ${text}`, on(field), edit.field === field); row += 1; };
  putField('name', `名称：${edit.name || ''}${edit.field === 'name' ? '▏' : ''}${hint(`（${[...(edit.name || '')].length}/40）`)}`);
  putField('datetime', `日期：${dm('date')}${edit.examDate || '-'}　开始：${dm('start')}${edit.startTime || '-'}`);
  putField('duration', `时长：${edit.duration || 0} 分钟${hint('（1–720，结束时间自动换算）')}`);
  putField('share', `共享范围：${edit.shareType === 2 ? '本校共享' : '仅自己可见'}${hint('（空格切换）')}`);
  const openLabel = { 1: '完成时', 2: '截止时', 3: `完成后 ${edit.answerOpenMinutes || 0} 分钟`, 4: '手动推送' }[edit.answerOpenType] || '完成时';
  putField('answerOpen', `答案开放：${openLabel}${hint(`（↑↓ 选择${edit.answerOpenType === 3 ? ' · 数字填分钟' : ''}）`)}`);
  putField('scoreShow', `显示成绩：${edit.scoreShowType === 2 ? '答案开放后显示' : '立即显示'}${hint('（空格切换）')}`);
  const standardText = edit.standardSet ? `达标 ${edit.standardValue || 0} 分 奖励 ${edit.standardReward || 0} 分` : '不设置';
  putField('standard', `达标分：${standardText}${hint(`（空格开关${edit.standardSet ? ' · jk 切换 · 数字填写' : ''}）`)}`);
  const correctLabel = { 1: '老师批改', 2: '组长批改', 3: '学生互批' }[edit.correctType] || '老师批改';
  putField('correct', `批改方式：${correctLabel}${hint('（↑↓ 选择）')}`);
  putField('catalog', `章节：${edit.catalogIds.length} 个${hint('（空格加入/移除）')}`);
  putField('classes', `班级：${edit.checkedClasses.size} 个已选${hint('（空格勾选 · a 全选）')}`);
  const totalQuestions = edit.groups.reduce((n, g) => n + (g.question_list || []).length, 0);
  putField('content', `题组 ${edit.groups.length} · ${totalQuestions} 题${hint('（Enter 选题 · s 填分 · x 移除）')}`);
  const saveY = height - 5;
  const listTop = row;
  const budget = Math.max(0, saveY - 1 - listTop + 1);
  if (budget > 0) {
    if (edit.field === 'classes' && edit.classes.length) {
      const start = Math.max(0, Math.min((edit.classCursor || 0) - Math.floor(budget / 2), edit.classes.length - budget));
      edit.classes.slice(start, start + budget).forEach((cls, i) => {
        const active = start + i === (edit.classCursor || 0);
        const box = edit.checkedClasses.has(cls.id) ? '[x]' : '[ ]';
        put(listTop + i, `  ${active ? '›' : ' '} ${box} ${clip(cls.name || `班级 ${cls.id}`, 30)}`, active ? t.accent : edit.checkedClasses.has(cls.id) ? t.good : t.dim, active);
      });
    } else if (edit.field === 'content' && edit.groups.length) {
      const start = Math.max(0, Math.min((edit.contentCursor || 0) - Math.floor(budget / 2), edit.groups.length - budget));
      edit.groups.slice(start, start + budget).forEach((group, i) => {
        const active = start + i === (edit.contentCursor || 0);
        const score = (group.question_list || []).reduce((sum, q) => sum + (q.ask_list || []).reduce((v, a) => v + (Number(a.score) || 0), 0), 0);
        put(listTop + i, `  ${active ? '›' : ' '} ${clip(group.name || `题组 ${start + i + 1}`, Math.max(10, width - x - 28))} · ${(group.question_list || []).length} 题 · ${score} 分`, active ? t.accent : t.dim, active);
      });
    } else if (dtActive) {
      put(listTop, '  jk 切换 日期/开始，数字可修改；结束时间由开始时间 + 时长换算', t.dim);
    } else if (edit.field === 'standard' && edit.standardSet) {
      put(listTop, `  当前编辑：${edit.standardField === 'reward' ? '达标奖励分' : '达标分数'} · ↑↓/jk 切换`, t.dim);
    }
  }
  put(saveY, `${mark('save')} 保存：切到此字段按 Enter，二次确认后写入服务端`, on('save'), edit.field === 'save');
  put(height - 3, app.message, t.good);
  put(height - 2, `接口：/tea/test/teaching/create/update/exam/info/ · ${edit.isNew ? '新建' : `tea_exam_id=${edit.teaExamId}`}`, t.muted);
  put(height - 1, `Coral ${app.theme} · 考试编辑`, t.muted);
  if (app.editResourcePicker) return renderEditResourcePicker(app, canvas, t, x, width, height);
  if (app.scoreEditor) return renderScoreEditor(app, canvas, t, x, width, height);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

// 编辑表单里的资源库：习题 / 素材两类，空格加入或移出。
function renderEditResourcePicker(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const picker = app.editResourcePicker;
  const edit = picker.owner === 'task' ? app.taskEdit : app.examEdit;
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  const chosen = picker.owner === 'task'
    ? (edit.resources || []).map(r => `${r.resource_type}-${r.resource_id}`)
    : (edit.groups || []).flatMap(g => (g.question_list || []).map(q => `1-${q.id}`));
  put(1, `5G 高效课堂 / 资源库 · ${picker.owner === 'task' ? '作业' : '考试'}内容 · ${picker.type === 1 ? '习题' : '素材'}`, t.accent, true);
  put(2, `共 ${picker.items.length} 项 · 已选 ${chosen.length} 项 · 空格/Enter 加入或移出 · Tab 切换类型 · Esc 返回`, t.dim);
  put(3, '接口：/rs/get_resource/ · 习题会按 /rs/get_question/ 补全小问', t.muted);
  const visible = Math.max(1, height - 9);
  const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.items.length - visible)));
  picker.items.slice(start, start + visible).forEach((item, i) => {
    const idx = start + i, active = idx === picker.index;
    const key = `${item.resource_type}-${item.resource_id}`;
    const isChosen = chosen.includes(key);
    const label = (item.name || item.content || item.display_name || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    put(5 + i, `${active ? '›' : ' '} ${isChosen ? '[x]' : '[ ]'} ${clip(label || `资源 ${item.resource_id}`, Math.max(10, width - x - 12))}`, active ? t.accent : isChosen ? t.good : t.fg, active);
    app.hits.push({ x, y: 5 + i, w: width - x - 2, h: 1, action: 'edit-resource', data: idx });
  });
  if (!picker.items.length) put(5, picker.loaded ? '该类型暂无资源，Tab 切换类型' : '正在读取资源库…', t.dim);
  put(height - 3, app.message, t.good);
  put(height - 1, `Coral ${app.theme} · 资源库`, t.muted);
  return canvas.output();
}

// 分值编辑：作业逐题、考试逐题组；数字键填写，Enter 下一个小问。
function renderScoreEditor(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const editor = app.scoreEditor;
  const isTask = editor.owner === 'task';
  const edit = isTask ? app.taskEdit : app.examEdit;
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  const items = isTask ? edit.resources : edit.groups.flatMap(g => g.question_list);
  put(1, `5G 高效课堂 / 填写分值 · ${isTask ? '作业' : '考试'}`, t.accent, true);
  put(2, '数字与小键盘填写 · 退格删除 · Enter 下一个小问 · ←→ 切题 · Esc 完成', t.dim);
  const visible = Math.max(1, height - 9);
  const start = Math.max(0, Math.min(editor.questionIndex - Math.floor(visible / 2), Math.max(0, items.length - visible)));
  items.slice(start, start + visible).forEach((item, i) => {
    const idx = start + i;
    const active = idx === editor.questionIndex;
    const asks = item.ask_list || [];
    const shown = asks.map((a, j) => `${active && j === editor.askIndex ? `「${a.score ?? ''}」` : (a.score ?? '')} 分`).join(' / ');
    const label = isTask
      ? (item.name || `资源 ${item.resource_id}`)
      : (item.name || `第 ${idx + 1} 题`);
    put(4 + i, `${active ? '›' : ' '} ${clip(String(label).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || `第 ${idx + 1} 题`, Math.max(10, width - x - 22))}：${shown || '未设置'}`, active ? t.accent : t.fg, active);
  });
  if (!items.length) put(4, '还没有题目可填分', t.dim);
  const total = items.reduce((sum, item) => sum + (item.ask_list || []).reduce((v, a) => v + (Number(a.score) || 0), 0), 0);
  put(height - 5, `合计 ${total} 分 · 当前第 ${editor.questionIndex + 1}/${items.length} 题`, t.muted);
  put(height - 3, app.message, t.good);
  put(height - 1, `Coral ${app.theme} · 分值`, t.muted);
  return canvas.output();
}

// 章节选择器：对应网页版左栏教材目录，仅列章节节点（is_node=1）。
function renderHandoutChapterPicker(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const picker = app.handoutChapterPicker;
  // 覆盖层逐行先清空，避免底层标题/提示行尾部残留。
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  put(1, '5G 高效课堂 / 讲义章节', t.accent, true);
  put(2, `教材：${app.features?.currentCatalog?.book_name || '-'} · ${picker.items.length} 个章节节点`, t.dim);
  put(3, '↑↓ 移动 · Enter 应用并刷新讲义 · Esc 取消', t.dim);
  const visible = Math.max(1, height - 8);
  const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.items.length - visible)));
  picker.items.slice(start, start + visible).forEach((item, i) => {
    const idx = start + i, active = idx === picker.index;
    const mark = Number(item.id) === Number(app.handoutCatalogId) ? '●' : ' ';
    put(5 + i, `${active ? '›' : ' '} ${mark} ${item.name || `章节 ${item.id}`}${item.id ? ` (#${item.id})` : ''}`, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: 5 + i, w: width - x - 2, h: 1, action: 'handout-chapter', data: idx });
  });
  put(height - 3, app.message, t.good);
  put(height - 2, '接口：/tea/test/teaching/book/catalog/?book_id=…', t.muted);
  put(height - 1, `Coral ${app.theme} · 章节选择`, t.muted);
  return canvas.output();
}

// 讲义内容选择器：检索资源库，空格/Enter 加入或移出，Tab 切换习题/素材。
function renderHandoutPicker(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const picker = app.handoutPicker;
  const edit = app.handoutEdit || {};
  // 覆盖层逐行先清空，避免底层标题/提示行尾部残留。
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  put(1, `5G 高效课堂 / 选择讲义内容 · ${picker.type === 1 ? '习题' : '素材'}`, t.accent, true);
  put(2, `资源库共 ${picker.total ?? picker.items.length} 项 · 已选 ${(edit.resources || []).length} 项 · 空格/Enter 加入或移出 · Tab 切换类型 · Esc 返回`, t.dim);
  const visible = Math.max(1, height - 9);
  const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.items.length - visible)));
  picker.items.slice(start, start + visible).forEach((item, i) => {
    const idx = start + i, active = idx === picker.index;
    const chosen = (edit.resources || []).some(r => Number(r.resource_id) === Number(item.resource_id) && Number(r.resource_type) === Number(item.resource_type));
    const label = picker.type === 1 ? (item.content || item.display_name || '').replace(/<[^>]+>/g, '').slice(0, 48) : (item.name || item.file_type);
    put(4 + i, `${active ? '›' : ' '} ${chosen ? '[x]' : '[ ]'} ${label || `资源 ${item.resource_id}`}`, active ? t.accent : chosen ? t.good : t.fg, active);
    app.hits.push({ x, y: 4 + i, w: width - x - 2, h: 1, action: 'handout-resource', data: idx });
  });
  if (!picker.items.length) put(4, '该类型暂无资源；Tab 切换习题/素材，或 Esc 返回修改章节', t.dim);
  put(height - 3, app.message, t.good);
  put(height - 2, '接口：/rs/get_resource/ · 字段 contract 见 docs/教学与资源接口.md', t.muted);
  put(height - 1, `Coral ${app.theme} · 讲义内容`, t.muted);
  return canvas.output();
}

// 查看结果：对应网页 handouts_result，左列为已发送班级，右侧学生分数与提交情况。
function renderHandoutResult(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const view = app.handoutResultView;
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  if (view.rateListView) {
    const rates = view.rateList || [];
    put(1, `5G 高效课堂 / ${view.handoutName} · 得分率分布`, t.accent, true);
    put(2, '只读 · ↑↓/jk选择 · r刷新 · g/Esc返回', t.dim);
    put(4, `分布区间 ${rates.length} 项 · 当前 ${rates.length ? (view.rateListIndex || 0) + 1 : 0}`, t.good);
    const visible = Math.max(1, height - 13);
    const index = view.rateListIndex || 0;
    const start = Math.max(0, Math.min(index - Math.floor(visible / 2), Math.max(0, rates.length - visible)));
    rates.slice(start, start + visible).forEach((item, offset) => {
      const rowIndex = start + offset;
      const label = Object.entries(item || {}).map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : value}`).join(' · ');
      put(6 + offset, `${rowIndex === index ? '› ' : '  '}${label || `区间 ${rowIndex + 1} · （空数据）`}`, rowIndex === index ? t.accent : t.fg);
    });
    if (!rates.length) put(6, app.busy ? '正在读取…' : '暂无数据', t.dim);
    put(height - 3, app.message, t.good);
    put(height - 2, '接口：/tea/test/v2/handout/graph/area/', t.muted);
    put(height - 1, `Coral ${app.theme} · 讲义结果`, t.muted);
    drawConfirmDialog(app, canvas, t, width);
    return canvas.output();
  }
  if (view.pushHistoryView) {
    const records = view.pushHistory || [];
    put(1, `5G 高效课堂 / ${view.kind === 'task' ? '作业' : '考试'} · 推送记录`, t.accent, true);
    put(2, '只读 · ↑↓/jk选择 · r刷新 · Esc返回结果', t.dim);
    const visible = Math.max(1, height - 11);
    const start = Math.max(0, Math.min(view.pushHistoryIndex - Math.floor(visible / 2), Math.max(0, records.length - visible)));
    records.slice(start, start + visible).forEach((record, offset) => {
      const index = start + offset, active = index === view.pushHistoryIndex;
      const timestamp = Number(record?.push_time);
      const time = Number.isFinite(timestamp) && timestamp > 0 ? new Date(timestamp * 1000).toISOString().replace('T', ' ').slice(0, 19) : (record?.push_time == null ? '-' : String(record.push_time));
      const details = Object.entries(record || {}).filter(([key]) => key !== 'push_time').map(([key, value]) => `${key}=${typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? '')}`).join(' · ');
      const label = `${active ? '›' : ' '} ${time}${details ? ` · ${details}` : ''}`;
      put(5 + offset, label, active ? t.accent : t.fg);
    });
    if (!records.length) put(5, app.busy ? '正在读取…' : '暂无推送记录', t.dim);
    put(height - 3, app.message, t.good);
    put(height - 2, '接口：/tea/test/teaching/push/list/', t.muted);
    put(height - 1, `Coral ${app.theme} · 结果`, t.muted);
    drawConfirmDialog(app, canvas, t, width);
    return canvas.output();
  }
  if (view.statsView) {
    const rows = view.statsRows || [];
    const isQuestion = view.statsView === 'question';
    const title = isQuestion ? '逐题统计' : '知识点统计';
    const visible = Math.max(1, height - 15);
    put(1, `5G 高效课堂 / ${view.handoutName} · ${title}`, t.accent, true);
    const cls = view.classes[view.classIndex];
    const lesson = view.lessons?.[view.lessonIndex || 0];
    put(2, `${cls?.name || '-'} · ${lesson?.title || '全部课次'} · 只读 · ↑↓ 选择 · r 刷新 · q/k/Esc 返回`, t.dim);
    put(4, `${rows.length} 项 · 当前 ${rows.length ? view.statsIndex + 1 : 0}`, t.good);
    const maxStart = Math.max(0, rows.length - visible);
    const start = Math.max(0, Math.min(view.statsIndex - Math.floor(visible / 2), maxStart));
    rows.slice(start, start + visible).forEach((row, offset) => {
      const index = start + offset;
      const label = isQuestion
        ? `第 ${row.q_no ?? index + 1} 题 · ${plainText(row.content || row.q_content || row.title || '')}`
        : `${row.k_name || row.knowledge_name || row.name || `知识点 ${index + 1}`}`;
      const stats = Object.entries(row || {}).filter(([key]) => !['q_list', 'ask_list', 'content', 'q_content'].includes(key)).map(([key, value]) => `${key}=${typeof value === 'object' ? JSON.stringify(value) : value}`).join(' · ');
      put(6 + offset, `${index === view.statsIndex ? '›' : ' '} ${label} · ${stats}`, index === view.statsIndex ? t.accent : t.fg, index === view.statsIndex);
    });
    if (!rows.length) put(6, app.busy ? '正在读取…' : '暂无统计数据', t.dim);
    put(height - 3, app.message, t.good);
    put(height - 2, `接口：${isQuestion ? '/tea/test/v2/handout/result/question/list/' : '/tea/test/v2/handout/result/knowledge/detail/'}`, t.muted);
    put(height - 1, `Coral ${app.theme} · 讲义结果`, t.muted);
    drawConfirmDialog(app, canvas, t, width);
    return canvas.output();
  }
  if (view.studentDetail) {
    const questions = view.studentDetail.q_list || [];
    const selected = questions[view.studentDetailIndex] || {};
    put(1, `5G 高效课堂 / ${view.studentName} · 学生答题明细`, t.accent, true);
    put(2, `只读 · ↑↓ 切题 · ←→附件 · o打开 c复制 · v原始字段 · r刷新 · ${view.lessons?.[view.lessonIndex || 0]?.title || '全部课次'}`, t.dim);
    put(4, `共 ${questions.length} 题 · 第 ${questions.length ? view.studentDetailIndex + 1 : 0} 题`, t.good);
    const visible = Math.max(1, Math.floor((height - 11) / 3));
    const start = Math.max(0, Math.min(view.studentDetailIndex - Math.floor(visible / 2), Math.max(0, questions.length - visible)));
    questions.slice(start, start + visible).forEach((question, offset) => {
      const index = start + offset;
      const top = 6 + offset * 3;
      const asks = Array.isArray(question.ask_list) ? question.ask_list : [];
      const stem = plainText(question.content || question.q_content || question.title || '');
      put(top, `${index === view.studentDetailIndex ? '›' : ' '} 第 ${question.q_no ?? index + 1} 题 ${stem || '（无题干文本）'}`, index === view.studentDetailIndex ? t.accent : t.fg, index === view.studentDetailIndex);
      put(top + 1, asks.map((ask, askIndex) => `小问${ask.ask_no ?? askIndex + 1}：${plainText(ask.content || ask.answer || ask.user_answer || '')}`).join(' · ') || '未返回小问内容', t.dim);
      put(top + 2, asks.map(ask => `得分 ${ask.score ?? '-'} / ${ask.ask_score ?? '-'}`).join(' · ') || `得分 ${question.score ?? '-'}`, t.muted);
    });
    if (view.studentDetailRawQuestion) {
      const rawRows = [];
      const appendRaw = (path, value) => {
        if (Array.isArray(value)) value.forEach((item, index) => appendRaw(`${path}[${index}]`, item));
        else if (value && typeof value === 'object') Object.entries(value).forEach(([field, item]) => appendRaw(path ? `${path}.${field}` : field, item));
        else rawRows.push(`${path}: ${String(value ?? '')}`);
      };
      Object.entries(selected).filter(([field]) => !['ask_list', 'content', 'q_content'].includes(field)).forEach(([field, value]) => appendRaw(field, value));
      (selected.ask_list || []).forEach((ask, index) => Object.entries(ask || {}).filter(([field]) => !['content', 'answer', 'user_answer'].includes(field)).forEach(([field, value]) => appendRaw(`小问${index + 1}.${field}`, value)));
      const visibleRows = Math.max(0, height - 11);
      const rawStart = Math.max(0, Math.min(view.studentDetailRawScroll || 0, Math.max(0, rawRows.length - visibleRows)));
      rawRows.slice(rawStart, rawStart + visibleRows).forEach((row, index) => put(6 + index, row, t.fg));
      if (rawRows.length > visibleRows) put(height - 4, `原始字段 ${rawStart + 1}-${Math.min(rawRows.length, rawStart + visibleRows)}/${rawRows.length} · ↑↓/jk滚动`, t.muted);
    }
    if (!questions.length) put(6, app.busy ? '正在读取…' : '没有题目明细', t.dim);
    put(height - 3, app.message, t.good);
    put(height - 2, '接口：/tea/test/v2/handout/result/stu/detail/', t.muted);
    put(height - 1, `Coral ${app.theme} · 讲义结果`, t.muted);
    drawConfirmDialog(app, canvas, t, width);
    return canvas.output();
  }
  put(1, '5G 高效课堂 / 讲义结果', t.accent, true);
  const cls = view.classes[view.classIndex];
  const lesson = view.lessons?.[view.lessonIndex || 0];
  put(2, clip(`「${view.handoutName}」· ${cls?.name || '-'} · ${lesson?.title || '全部课次'} · l课次 Enter明细 q题统计 n知识点 g得分率`, width - x - 2), t.dim);
  const classes = view.classes;
  let cx = x;
  classes.forEach((item, i) => {
    const shown = `${i === view.classIndex ? '›' : ' '}${clip(item.name, 14)}`;
    canvas.text(cx, 4, shown, i === view.classIndex ? t.accent : t.dim, null, i === view.classIndex);
    app.hits.push({ x: cx, y: 4, w: textWidth(shown), h: 1, action: 'handout-result-class', data: i });
    cx += textWidth(shown) + 2;
    if (cx > x + width - x - 20) return;
  });
  const students = view.result?.stu_list || [];
  const summary = view.result?.summary || {};
  const done = students.filter(s => Number(s.q_all_num) > 0).length;
  put(6, `共 ${students.length} 人 · 已作答 ${done} 人 · 平均 ${summary.average_score ?? '-'} 分`, t.good);
  put(7, ' 学生                分数    答题数   错题', t.muted);
  const visible = Math.max(1, height - 12);
  const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, students.length - visible)));
  students.slice(start, start + visible).forEach((stu, i) => {
    const idx = start + i, active = idx === view.index;
    const name = clip(stu.stu_name || String(stu.stu_id || ''), 16).padEnd(18);
    const answered = Number(stu.q_all_num) > 0;
    const line = `${active ? '›' : ' '} ${name}${String(stu.score ?? '-').padEnd(8)}${String(stu.q_all_num ?? '-').padEnd(9)}${stu.wrong_num ?? '-'}`;
    put(8 + i, line, active ? t.accent : answered ? t.fg : t.muted, active);
    app.hits.push({ x, y: 8 + i, w: width - x - 2, h: 1, action: 'handout-result-row', data: idx });
  });
  if (!students.length) put(8, app.busy ? '正在读取…' : '该班级暂无作答记录', t.dim);
  put(height - 3, app.message, t.good);
  put(height - 2, '接口：/tea/test/v2/get_handout_cls/ · /tea/test/v2/handout/result/stu/', t.muted);
  put(height - 1, `Coral ${app.theme} · 讲义结果`, t.muted);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

// 分享给老师：网页 share_to_teacher，按年级分组列出本校教师，空格多选。
function renderHandoutShare(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const picker = app.handoutSharePicker;
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  put(1, '5G 高效课堂 / 分享给老师', t.accent, true);
  put(2, clip(`「${picker.handoutName}」· ↑↓ 移动 · 空格勾选 · a 全选 · Enter 确认 · Esc 取消`, width - x - 2), t.dim);
  const visible = Math.max(1, height - 11);
  const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.rows.length - visible)));
  picker.rows.slice(start, start + visible).forEach((row, i) => {
    const idx = start + i, active = idx === picker.index;
    if (row.kind === 'grade') {
      put(5 + i, `  ${clip(row.name, 20)}`, t.muted, true);
      app.hits.push({ x, y: 5 + i, w: width - x - 2, h: 1, action: 'handout-share-row', data: idx });
      return;
    }
    const checked = picker.checked.has(row.id);
    put(5 + i, `    ${active ? '›' : ' '} [${checked ? 'x' : ' '}] ${clip(row.name, 24)}`, active ? t.accent : checked ? t.good : t.fg, active);
    app.hits.push({ x, y: 5 + i, w: width - x - 2, h: 1, action: 'handout-share-row', data: idx });
  });
  if (!picker.rows.length) put(5, '暂无本校教师数据，按 Esc 返回', t.dim);
  put(height - 4, `已选 ${picker.checked.size} 位老师`, t.good);
  put(height - 3, clip(app.message, width - x - 2), t.muted);
  const submit = '[ Enter 确认分享 ]';
  canvas.text(x, height - 2, submit, t.accent);
  app.hits.push({ x, y: height - 2, w: textWidth(submit), h: 1, action: 'handout-share-submit' });
  put(height - 1, `Coral ${app.theme} · 分享资源`, t.muted);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

// 复制/移动：对应网页 catalog-dialog，先选教材，再选该教材章节树里的章节节点。
function renderHandoutCatalogDialog(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const dialog = app.handoutCatalogDialog;
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  const verb = dialog.type === 2 ? '复制' : '移动';
  put(1, `5G 高效课堂 / ${verb}讲义`, t.accent, true);
  put(2, clip(`「${dialog.handoutName}」· ${dialog.step === 'book' ? '选择目标教材' : '选择目标章节'} · ${dialog.step === 'book' ? '↑↓ 移动 · Enter 进入章节 · a 全部/筛选' : '↑↓ 移动 · Enter 确认 · b 返回教材'} · Esc 取消`, width - x - 2), t.dim);
  const items = dialog.step === 'book' ? dialog.books : dialog.chapters;
  const index = dialog.step === 'book' ? dialog.bookIndex : dialog.chapterIndex;
  const bookScope = dialog.step === 'book' ? (dialog.filtered ? '同科同年级' : '全部') : '';
  put(4, dialog.step === 'book' ? `教材 ${dialog.books.length} 本 · ${bookScope}` : `教材章节 ${dialog.chapters.length} 个`, t.muted);
  const visible = Math.max(1, height - 10);
  const start = Math.max(0, Math.min(index - Math.floor(visible / 2), Math.max(0, items.length - visible)));
  items.slice(start, start + visible).forEach((item, i) => {
    const idx = start + i, active = idx === index;
    const mark = dialog.step === 'book' ? (item.id === dialog.bookId ? '●' : ' ') : ' ';
    put(6 + i, `${active ? '›' : ' '} ${mark} ${clip(item.name, width - x - 10)}${dialog.step === 'chapter' ? ` (#${item.id})` : ''}`, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: 6 + i, w: width - x - 2, h: 1, action: 'handout-catalog-pick', data: { step: dialog.step, index: idx } });
  });
  if (!items.length) put(6, dialog.step === 'book' ? '暂无可用教材' : '该教材暂无章节节点', t.dim);
  put(height - 3, app.message, t.good);
  put(height - 2, '接口：/tea/test/teaching/book/ · /tea/test/teaching/book/catalog/ · /tea/test/common/copy/handouts/info/', t.muted);
  put(height - 1, `Coral ${app.theme} · ${verb}讲义`, t.muted);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

// 账号切换面板：覆盖在所有页面之上，列出本机保存的账号，Enter 立即切换。
function drawAccountPicker(app, canvas, t, width) {
  if (!app.accountPicker) return;
  // 确认框与评分弹窗是模态的，此时不画账号面板，避免两层浮窗叠在一起。
  if (app.confirmAction || app.pending || app.input !== null) return;
  const picker = app.accountPicker;
  const rows = picker.items.length;
  // 面板优先落在内容区，避免盖住侧栏导航；无侧栏时退回整屏居中。
  const contentX = width >= 100 ? 30 : 2, available = width - contentX;
  const wide = available >= 44;
  const boxWidth = wide ? Math.min(72, available - 2) : Math.min(72, width - 4);
  const dx = wide ? contentX + Math.floor((available - boxWidth) / 2) : Math.floor((canvas.width - boxWidth) / 2);
  const boxHeight = Math.min(15, 8 + Math.min(rows, 6));
  const dy = Math.floor((canvas.height - boxHeight) / 2);
  canvas.box(dx, dy, boxWidth, boxHeight, '账号管理');
  const put = (row, text, fg = t.fg, bold = false) => canvas.text(dx + 3, dy + row, clip(text, boxWidth - 6), fg, null, bold, boxWidth - 6);
  put(2, `本机 ${rows} 个账号 · ↑↓ 选择 · Enter 切换`, t.dim);
  const permissionView = app.schoolPermissionView;
  const visibleRows = Math.max(1, boxHeight - 7);
  const start = Math.max(0, Math.min(picker.index - Math.floor(visibleRows / 2), Math.max(0, rows - visibleRows)));
  picker.items.slice(start, start + visibleRows).forEach((item, i) => {
    const idx = start + i;
    const active = idx === picker.index, current = item.uid === app.currentAccountUid;
    const label = `${active ? '›' : ' '} ${current ? '●' : ' '} ${item.name || `教师 ${item.uid}`}${item.schoolName ? ` · ${item.schoolName}` : ''}`;
    put(3 + i, `${label}${current ? '（当前）' : ''}`, active ? t.accent : current ? t.good : t.fg, active);
    app.hits.push({ x: dx + 2, y: dy + 3 + i, w: boxWidth - 4, h: 1, action: 'account-row', data: idx });
  });
  if (permissionView) {
    const list = permissionView.rows || [];
    put(2, `学校模块授权 · ↑↓滚动 · ${list.length} 项`, t.dim);
    const permissionRows = Math.max(1, boxHeight - 7);
    const permissionStart = Math.min(permissionView.offset || 0, Math.max(0, list.length - permissionRows));
    list.slice(permissionStart, permissionStart + permissionRows).forEach((item, index) => {
      const open = Number(item.isOpen) === 1;
      put(3 + index, `${open ? '已开通' : '未开通'} (${item.isOpen}) · 模块 ${item.moduleId}${item.name ? ` · ${item.name}` : ''}`, open ? t.good : t.dim);
    });
  }
  const footerY = dy + boxHeight - 3;
  const add = '[a添加]', del = '[d移除]', logout = '[l注销]', permissions = '[p权限]', close = '[Esc关闭]';
  canvas.text(dx + 3, footerY, add, t.accent);
  canvas.text(dx + 3 + textWidth(add) + 2, footerY, del, t.amber);
  const logoutX = dx + 3 + textWidth(add) + textWidth(del) + 4;
  canvas.text(logoutX, footerY, logout, t.amber);
  const permissionsX = logoutX + textWidth(logout) + 2;
  canvas.text(permissionsX, footerY, permissions, t.accent);
  canvas.text(permissionsX + textWidth(permissions) + 1, footerY, close, t.dim);
  app.hits.push({ x: dx + 3, y: footerY, w: textWidth(add), h: 1, action: 'account-key', data: 'a' });
  app.hits.push({ x: dx + 3 + textWidth(add) + 2, y: footerY, w: textWidth(del), h: 1, action: 'account-key', data: 'd' });
  app.hits.push({ x: logoutX, y: footerY, w: textWidth(logout), h: 1, action: 'account-key', data: 'l' });
  app.hits.push({ x: permissionsX, y: footerY, w: textWidth(permissions), h: 1, action: 'account-key', data: 'p' });
  app.hits.push({ x: permissionsX + textWidth(permissions) + 1, y: footerY, w: textWidth(close), h: 1, action: 'account-key', data: 'b' });
  canvas.text(dx + 3, dy + boxHeight - 2, clip(app.message, boxWidth - 6), t.muted, null, false, boxWidth - 6);
}

// 讲义只读详情：覆盖讲义列表区，Esc/b 返回。
function renderHandoutDetail(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg); // 清掉浏览页 tabs 与列表残留
  const detail = app.handoutDetail || {};
  // 覆盖层逐行先清空，避免底层标题/提示行尾部残留。
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  put(1, '5G 高效课堂 / 讲义详情', t.accent, true);
  put(2, '只读视图 · ↑↓/jk 浏览内容 · Esc 或 b 返回讲义列表', t.dim);
  put(4, `名称：${detail.name || '-'}`, t.fg, true);
  const share = { 1: '个人使用', 2: '本校共享' }[Number(detail.share_type)] || '未设置';
  const classes = (detail.class_list || []).map(c => c.name || `班级 ${c.id}`).filter(Boolean);
  put(5, `讲义 ID：${detail.id ?? detail.tea_handouts_id ?? '-'}  目录 ${detail.catalog_id ?? '-'}  分享 ${share}  上课时间 ${detail.start_time || '-'}`, t.muted);
  put(6, `适用班级：${classes.length ? classes.join('、') : '未设置'}`, t.fg);
  const resources = detail.resource_list || detail.resourceList || [];
  put(8, `内容 ${resources.length} 项：`, t.fg, true);
  const visible = Math.max(1, height - 12);
  const maxScroll = Math.max(0, resources.length - visible);
  const scroll = Math.max(0, Math.min(app.handoutDetailScroll || 0, maxScroll));
  resources.slice(scroll, scroll + visible).forEach((item, i) => {
    const type = ({ 0: '分组', 1: '习题', 2: '素材' })[Number(item.resource_type)] || `类型 ${item.resource_type}`;
    const label = item.name || (item.content ? String(item.content).replace(/<[^>]+>/g, '').slice(0, 40) : item.resource_id);
    put(9 + i, `  ${scroll + i + 1}/${resources.length} ${type}  ${label || '-'}  level ${item.level ?? 0}`, t.fg);
  });
  put(height - 3, app.message, t.good);
  put(height - 2, '接口：/tea/test/common/handouts/info/ · 编辑按列表页 e 键', t.muted);
  put(height - 1, `Coral ${app.theme} · 讲义详情`, t.muted);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

// ===== 作业 / 考试卡片（对应网页 task_index / exam_index 的 rs_list）=====
function renderTaskExamCards(app, canvas, t, x, width, height, kind) {
  const rows = app.browseRows || [];
  const top = 8, bottom = height - 5;
  const contentWidth = canvas.width - x - 2;
  if (!rows.length) {
    const empty = app.busy ? '正在读取…' : (kind === 'tasks'
      ? '当前章节与状态下暂无作业。c 换章节 · v 切状态 · r 重试。'
      : '暂无考试数据。f 切视图 · v 切发布状态 · r 重试。');
    canvas.text(x, top, empty, t.dim, null, false, contentWidth);
    return;
  }
  // 作业一行三卡；考试有班级/阅卷/时间三列信息，最多两列。
  const cardH = 10, gap = 2;
  const cols = kind === 'tasks'
    ? (contentWidth >= 96 ? 3 : contentWidth >= 66 ? 2 : 1)
    : (contentWidth >= 80 ? 2 : 1);
  const cardW = Math.floor((contentWidth - (cols - 1) * gap) / cols);
  const cardRows = Math.max(1, Math.floor((bottom - top) / cardH));
  const totalRows = Math.ceil(rows.length / cols);
  const activeRow = Math.floor(app.browseIndex / cols);
  let firstRow = Math.max(0, activeRow - cardRows + 1);
  firstRow = Math.min(firstRow, Math.max(0, totalRows - cardRows));
  const firstIndex = firstRow * cols;
  const lastIndex = Math.min(rows.length, firstIndex + cardRows * cols);
  for (let idx = firstIndex; idx < lastIndex; idx++) {
    const slot = idx - firstIndex;
    const cx = x + (slot % cols) * (cardW + gap);
    const cy = top + Math.floor(slot / cols) * cardH;
    if (kind === 'tasks') renderTaskCard(app, canvas, t, cx, cy, cardW, cardH, rows[idx], idx, idx === app.browseIndex);
    else renderExamCard(app, canvas, t, cx, cy, cardW, cardH, rows[idx], idx, idx === app.browseIndex);
  }
  // 服务端分页：作业任务按 count/per_page，考试按 num_pages。
  const page = kind === 'tasks' ? (app.taskPage || 1) : (app.examPage || 1);
  const total = kind === 'tasks' ? (app.features?.taskMeta?.count ?? rows.length) : (app.features?.examMeta?.numPages ?? 1) * (app.features?.examMeta?.perPage || 12);
  const pages = kind === 'tasks'
    ? Math.max(1, Math.ceil(total / (app.taskPerPage || 12)))
    : Math.max(1, app.features?.examMeta?.numPages || 1);
  const pageY = height - 4;
  const prev = '[ ‹ 上一页 ]', next = '[ 下一页 › ]';
  canvas.text(x, pageY, prev, page > 1 ? t.accent : t.muted);
  canvas.text(x + 13, pageY, next, page < pages ? t.accent : t.muted);
  canvas.text(x + 26, pageY, `第 ${page}/${pages} 页 · ${kind === 'tasks' ? `共 ${total} 条` : `约 ${total} 条`} · 本页 ${rows.length} 条`, t.muted);
  if (page > 1) app.hits.push({ x, y: pageY, w: textWidth(prev), h: 1, action: 'list-page', data: { kind, delta: -1 } });
  if (page < pages) app.hits.push({ x: x + 13, y: pageY, w: textWidth(next), h: 1, action: 'list-page', data: { kind, delta: 1 } });
}

// 作业卡片：状态、分享范围、线上/纸质、接收方式、完成情况（含催交）、发布时间、截止时间。
function renderTaskCard(app, canvas, t, cx, cy, w, h, row, idx, active) {
  const border = active ? t.accent : t.border;
  canvas.fill(cx, cy, w, h, active ? t.select : t.bg);
  canvas.text(cx, cy, `╭${'─'.repeat(Math.max(0, w - 2))}╮`, border);
  for (let r = 1; r < h - 1; r++) {
    canvas.text(cx, cy + r, '│', border);
    canvas.text(cx + w - 1, cy + r, '│', border);
  }
  canvas.text(cx, cy + h - 1, `╰${'─'.repeat(Math.max(0, w - 2))}╯`, border);
  const inner = w - 4;
  const line = (r, text, fg, bold) => canvas.text(cx + 2, cy + r, clip(text, inner), fg, null, bold, inner);
  const publish = { '-1': '未开始', 0: '未发布', 1: '进行中', 2: '已截止' }[String(row.publish_status)] || '状态未知';
  const sent = Number(row.send_status) === 1;
  const share = { 1: '个人使用', 2: '本校共享' }[Number(row.share_type)] || '';
  const mode = Number(row.task_type) === 2 ? '纸质' : '线上';
  const receive = Number(row.receive_type) === 1 ? (row.class_name || (row.cls_list || []).map(c => c.name).join('、') || '按班级')
    : Number(row.receive_type) === 2 ? '按小组' : '按学生';
  // 整卡命中先登记，后续“催交/按钮”命中后登记，反向查找时按钮优先。
  app.hits.push({ x: cx, y: cy + 1, w: w, h: 6, action: 'browse-row', data: idx });
  line(1, row.name || `作业 ${row.id ?? ''}`, active ? t.accent : t.fg, true);
  line(2, `${publish}${share ? ` · ${share}` : ''} · ${mode}`, Number(row.publish_status) === 2 ? t.muted : sent ? t.good : t.dim);
  line(3, `班级：${receive}`, t.dim);
  const complete = `完成情况：${row.stu_num ?? 0}/${row.total_num ?? 0}`;
  line(4, complete, t.fg);
  const urge = sent && Number(row.stu_num) < Number(row.total_num);
  if (urge) {
    const urgeX = cx + 2 + textWidth(complete) + 2, label = '[催交]';
    if (urgeX + textWidth(label) <= cx + w - 2) {
      canvas.text(urgeX, cy + 4, label, t.accent);
      app.hits.push({ x: urgeX, y: cy + 4, w: textWidth(label), h: 1, action: 'task-urge', data: idx });
    }
  }
  line(5, `发布：${row.start_time || '-'}`, t.dim);
  line(6, `截止：${row.end_time || '-'}`, t.muted);
  // 按钮对应网页卡片：查看结果/发布、分享、修改或查看、再次发布、移动、批改、删除。
  const buttons = [];
  buttons.push(sent ? ['结果', 'result'] : ['发布', 'publish']);
  if (Number(row.send_status) !== 1 || Number(row.task_type) !== 2) buttons.push(['分享', 'share']);
  buttons.push(['移动', 'move']);
  buttons.push(Number(row.correction_status) === 1 ? ['批改', 'correct'] : Number(row.correction_status) === 2 ? ['批改完成', 'correct'] : ['批改', 'correct']);
  buttons.push(['再次发布', 'republish']);
  buttons.push(['删除', 'delete']);
  let bx = cx + 2, by = cy + 7;
  const maxY = cy + h - 2;
  for (const [label, action] of buttons) {
    const shown = `[${label}]`, bw = textWidth(shown);
    if (bx + bw > cx + w - 2) {
      bx = cx + 2;
      by += 1;
      if (by > maxY) break;
    }
    canvas.text(bx, by, shown, action === 'delete' ? t.amber : t.accent);
    app.hits.push({ x: bx, y: by, w: bw, h: 1, action: 'task-action', data: { index: idx, action } });
    bx += bw + 1;
  }
}

// 考试卡片：班级与阅卷老师、考试时间、完成情况、待批/完成标记、操作按钮。
function renderExamCard(app, canvas, t, cx, cy, w, h, row, idx, active) {
  const border = active ? t.accent : t.border;
  canvas.fill(cx, cy, w, h, active ? t.select : t.bg);
  canvas.text(cx, cy, `╭${'─'.repeat(Math.max(0, w - 2))}╮`, border);
  for (let r = 1; r < h - 1; r++) {
    canvas.text(cx, cy + r, '│', border);
    canvas.text(cx + w - 1, cy + r, '│', border);
  }
  canvas.text(cx, cy + h - 1, `╰${'─'.repeat(Math.max(0, w - 2))}╯`, border);
  const inner = w - 4;
  const line = (r, text, fg, bold) => canvas.text(cx + 2, cy + r, clip(text, inner), fg, null, bold, inner);
  const status = { 0: '未发布', 1: '已发布', 2: '已结束' }[Number(row.send_status)] || (Number(row.send_status) === 3 ? '待批' : '状态未知');
  const correctInfo = row.correct_info || [];
  const classNames = correctInfo.map(c => c.cls_name).filter(Boolean).join('、') || row.class_name || '-';
  const teachers = Number(row.correct_type) === 2 ? '组长批改' : Number(row.correct_type) === 3 ? '学生自批'
    : [...new Set(correctInfo.flatMap(c => c.teachers || []))].join('、') || '-';
  const complete = row.complete_info ? `${row.complete_info.complete_num ?? 0}/${row.complete_info.all_num ?? 0}` : '-';
  // 同作业卡片：整卡命中先登记，按钮命中优先。
  app.hits.push({ x: cx, y: cy + 1, w: w, h: 5, action: 'browse-row', data: idx });
  line(1, row.name || `考试 ${row.id ?? ''}`, active ? t.accent : t.fg, true);
  line(2, `${status} · ${row.subject_name || '考试'}${row.book_info ? ` · ${row.book_info}` : ''}`, Number(row.send_status) === 1 ? t.good : t.dim);
  line(3, `班级：${classNames}`, t.dim);
  line(4, `阅卷：${teachers}`, t.dim);
  const examTime = `考试时间：${row.exam_time || '-'}`;
  line(5, textWidth(examTime) <= inner ? examTime : `时间：${row.exam_time || '-'}`, t.muted);
  line(6, `完成情况：${complete}${Number(row.correct_status) === 2 ? ' · 已完成' : Number(row.correct_status) === 1 ? ' · 待批' : ''}`, t.fg);
  const buttons = [];
  if (Number(row.send_status) === 0) buttons.push(['发布', 'publish']);
  if (Number(row.send_status) === 1) buttons.push(['结果', 'result']);
  buttons.push(['分享', 'share'], ['移动', 'move']);
  buttons.push(['批改人', 'corrector']);
  buttons.push(Number(row.correct_status) === 2 ? ['批改完成', 'correct'] : ['批改', 'correct']);
  if (Number(row.correct_status) === 2) buttons.push([Number(row.display_notice) === 0 ? '通知' : '已通知', 'notice']);
  buttons.push([Number(row.is_collection) === 1 ? '取消收藏' : '收藏', 'collect']);
  buttons.push(['删除', 'delete']);
  let bx = cx + 2, by = cy + 7;
  const maxY = cy + h - 2;
  for (const [label, action] of buttons) {
    const shown = `[${label}]`, bw = textWidth(shown);
    if (bx + bw > cx + w - 2) {
      bx = cx + 2;
      by += 1;
      if (by > maxY) break;
    }
    canvas.text(bx, by, shown, action === 'delete' ? t.amber : t.accent);
    app.hits.push({ x: bx, y: by, w: bw, h: 1, action: 'exam-action', data: { index: idx, action } });
    bx += bw + 1;
  }
}

// 发布弹窗：对应网页 publish-remind，展示时间窗与服务端发布状态，选择定时/立即。
function renderPublishPicker(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const picker = app.publishPicker;
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  const kindLabel = picker.kind === 'task' ? '作业' : '考试';
  const status = { 0: '未开始', 1: '进行中', 2: '已结束' }[picker.status] || '状态未知';
  put(1, `5G 高效课堂 / 发布${kindLabel}`, t.accent, true);
  put(2, clip(`「${picker.name}」· ${status} · ${picker.begin || '-'} ~ ${picker.end || '-'}`, width - x - 2), t.dim);
  put(4, `${kindLabel === '作业' ? '发布时间' : '考试开始'}：${picker.begin || '-'}`, t.fg);
  put(5, `${kindLabel === '作业' ? '截止时间' : '考试结束'}：${picker.end || '-'}`, t.fg);
  put(6, picker.kind === 'exam' ? '按网页 publish-remind：未开始为定时发布，否则立即发布' : '作业未开始可选定时发布；已开始或截止仅可立即发布', t.muted);
  picker.options.forEach((option, i) => {
    const active = i === picker.index;
    const shown = `${active ? '›' : ' '} [${option.label}]`;
    put(8 + i, shown, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: 8 + i, w: textWidth(shown), h: 1, action: 'publish-option', data: i });
  });
  put(height - 3, app.message, t.good);
  put(height - 2, '接口：/tea/test/common/send/teaching/object/info/ · object_type 1 作业 / 2 考试 · send_type 1 定时 / 2 立即', t.muted);
  put(height - 1, `Coral ${app.theme} · 发布${kindLabel}`, t.muted);
  return canvas.output();
}

// 作业/考试结果：班级横向切换，学生模式列出分数与提交，题目模式列出正确率。
function renderObjectResult(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const view = app.objectResultView;
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  if (view.rateListView) {
    const rates = view.rateList || [];
    put(1, `5G 高效课堂 / ${view.kind === 'task' ? '作业' : '考试'} · 得分率分布`, t.accent, true);
    put(2, '只读 · ↑↓/jk选择 · r刷新 · g/Esc返回', t.dim);
    const index = view.rateListIndex || 0;
    put(4, `${rates.length} 个区间 · 当前 ${rates.length ? index + 1 : 0}`, t.good);
    const visible = Math.max(1, height - 13);
    const start = Math.max(0, Math.min(index - Math.floor(visible / 2), Math.max(0, rates.length - visible)));
    rates.slice(start, start + visible).forEach((item, offset) => {
      const rowIndex = start + offset;
      const label = Object.entries(item || {}).map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : value}`).join(' · ');
      put(6 + offset, `${rowIndex === index ? '› ' : '  '}${label || `区间 ${rowIndex + 1}`}`, rowIndex === index ? t.accent : t.fg);
    });
    if (!rates.length) put(6, app.busy ? '正在读取…' : '暂无数据', t.dim);
    put(height - 3, app.message, t.good);
    put(height - 2, '接口：/tea/test/v2/object/graph/area/', t.muted);
    put(height - 1, `Coral ${app.theme} · 结果`, t.muted);
    drawConfirmDialog(app, canvas, t, width);
    return canvas.output();
  }
  if (view.pushHistoryView) {
    const records = view.pushHistory || [];
    put(1, `5G 高效课堂 / ${view.kind === 'task' ? '作业' : '考试'} · 推送记录`, t.accent, true);
    put(2, '只读 · ↑↓/jk选择 · r刷新 · Esc返回结果', t.dim);
    const visible = Math.max(1, height - 11);
    const start = Math.max(0, Math.min(view.pushHistoryIndex - Math.floor(visible / 2), Math.max(0, records.length - visible)));
    records.slice(start, start + visible).forEach((record, offset) => {
      const index = start + offset, active = index === view.pushHistoryIndex;
      const timestamp = Number(record?.push_time);
      const time = Number.isFinite(timestamp) && timestamp > 0 ? new Date(timestamp * 1000).toISOString().replace('T', ' ').slice(0, 19) : (record?.push_time == null ? '-' : String(record.push_time));
      const details = Object.entries(record || {}).filter(([key]) => key !== 'push_time').map(([key, value]) => `${key}=${typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? '')}`).join(' · ');
      put(5 + offset, `${active ? '›' : ' '} ${time}${details ? ` · ${details}` : ''}`, active ? t.accent : t.fg);
    });
    if (!records.length) put(5, app.busy ? '正在读取…' : '暂无推送记录', t.dim);
    put(height - 3, app.message, t.good);
    put(height - 2, '接口：/tea/test/teaching/push/list/', t.muted);
    put(height - 1, `Coral ${app.theme} · 结果`, t.muted);
    drawConfirmDialog(app, canvas, t, width);
    return canvas.output();
  }
  put(1, `5G 高效课堂 / ${view.kind === 'task' ? '作业' : '考试'}结果${view.mode === 'questions' ? ' · 题目正确率' : ''}`, t.accent, true);
  const cls = view.classes[view.classIndex];
  put(2, clip(`「${view.name}」· ${cls?.name || '-'} · Tab班级 · q ${view.mode === 'questions' ? '回学生' : '看题目'} · g得分率 · p推送记录 · r刷新`, width - x - 2), t.dim);
  let cx = x;
  view.classes.forEach((item, i) => {
    const shown = `${i === view.classIndex ? '›' : ' '}${clip(item.name, 14)}`;
    canvas.text(cx, 4, shown, i === view.classIndex ? t.accent : t.dim, null, i === view.classIndex);
    app.hits.push({ x: cx, y: 4, w: textWidth(shown), h: 1, action: 'object-result-class', data: i });
    cx += textWidth(shown) + 2;
  });
  if (view.mode === 'questions') {
    const questions = view.questions?.q_list || [];
    put(6, `共 ${questions.length} 题 · 平均 ${view.questions?.average_score ?? '-'} 分 · 平均用时 ${view.questions?.average_time ?? '-'} 分钟`, t.good);
    put(7, ' 题号  题型        正确率   答对   答错   半对', t.muted);
    const visible = Math.max(1, height - 12);
    const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, questions.length - visible)));
    questions.slice(start, start + visible).forEach((q, i) => {
      const idx = start + i, active = idx === view.index;
      const ask = q.ask_list?.[0] || {};
      const line = `${active ? '›' : ' '} ${String(q.q_no ?? '-').padEnd(6)}${clip(q.q_type_name || ask.display_name || '-', 10).padEnd(12)}${String(ask.rate === -1 || q.rate === -1 ? '/' : `${ask.rate ?? q.rate ?? '-'}%`).padEnd(9)}${String(ask.stu_num ?? '-').padEnd(7)}${String(ask.stu_error_num ?? '-').padEnd(7)}${ask.stu_half_num ?? '-'}`;
      put(8 + i, line, active ? t.accent : t.fg, active);
      app.hits.push({ x, y: 8 + i, w: width - x - 2, h: 1, action: 'object-result-row', data: idx });
    });
    if (!questions.length) put(8, app.busy ? '正在读取…' : '该班级暂无题目统计', t.dim);
  } else {
    const students = view.result?.stu_list || [];
    put(6, view.empty ? '该班级暂无答题记录' : `共 ${students.length} 人 · 平均 ${view.result?.average_score ?? '-'} 分 · 平均用时 ${view.result?.average_time ?? '-'} 分钟`, view.empty ? t.dim : t.good);
    put(7, ' 学生                状态     分数    提交时间', t.muted);
    const visible = Math.max(1, height - 12);
    const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, students.length - visible)));
    students.slice(start, start + visible).forEach((stu, i) => {
      const idx = start + i, active = idx === view.index;
      const done = Number(stu.status) === 2;
      const submit = stu.submit_time ? new Date(Number(stu.submit_time) * 1000).toISOString().slice(5, 16).replace('T', ' ') : '-';
      const line = `${active ? '›' : ' '} ${clip(stu.stu_name || String(stu.stu_id || ''), 16).padEnd(18)}${(done ? '已提交' : '未提交').padEnd(8)}${String(stu.score ?? '-').padEnd(8)}${submit}`;
      put(8 + i, line, active ? t.accent : done ? t.fg : t.muted, active);
      app.hits.push({ x, y: 8 + i, w: width - x - 2, h: 1, action: 'object-result-row', data: idx });
    });
    if (!students.length) put(8, app.busy ? '正在读取…' : '该班级暂无作答记录', t.dim);
  }
  put(height - 3, app.message, t.good);
  put(height - 2, '接口：/tea/test/teaching/object/class/list/ · /object/result/ · /object/question/list/', t.muted);
  put(height - 1, `Coral ${app.theme} · 结果`, t.muted);
  return canvas.output();
}

// 作业/考试移动：只列当前教材章节节点，确认后 POST move/object/info。
function renderMoveChapterPicker(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const picker = app.moveChapterPicker;
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  put(1, `5G 高效课堂 / 移动${picker.kind === 'task' ? '作业' : '考试'}`, t.accent, true);
  put(2, clip(`「${picker.name}」· 教材：${picker.bookName} · 章节 ${picker.items.length} 个`, width - x - 2), t.dim);
  put(3, '↑↓ 移动 · Enter 确认 · Esc 取消', t.dim);
  const visible = Math.max(1, height - 8);
  const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.items.length - visible)));
  picker.items.slice(start, start + visible).forEach((item, i) => {
    const idx = start + i, active = idx === picker.index;
    put(5 + i, `${active ? '›' : ' '} ${item.name || `章节 ${item.id}`} (#${item.id})`, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: 5 + i, w: width - x - 2, h: 1, action: 'move-chapter', data: idx });
  });
  if (!picker.items.length) put(5, '该教材暂无章节节点', t.dim);
  put(height - 3, app.message, t.good);
  put(height - 2, '接口：POST /tea/test/common/move/object/info/ · object_type 2 作业 / 3 考试', t.muted);
  put(height - 1, `Coral ${app.theme} · 移动`, t.muted);
  return canvas.output();
}

// 作业章节选择：与讲义一致的当前教材章节树。
function renderTaskChapterPicker(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const picker = app.taskChapterPicker;
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  put(1, '5G 高效课堂 / 作业章节', t.accent, true);
  put(2, `教材：${app.features?.currentCatalog?.book_name || '-'} · ${picker.items.length} 个章节节点`, t.dim);
  put(3, '↑↓ 移动 · Enter 应用并刷新作业 · Esc 取消', t.dim);
  const visible = Math.max(1, height - 8);
  const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.items.length - visible)));
  picker.items.slice(start, start + visible).forEach((item, i) => {
    const idx = start + i, active = idx === picker.index;
    const mark = Number(item.id) === Number(app.taskCatalogId) ? '●' : ' ';
    put(5 + i, `${active ? '›' : ' '} ${mark} ${item.name || `章节 ${item.id}`}${item.id ? ` (#${item.id})` : ''}`, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: 5 + i, w: width - x - 2, h: 1, action: 'task-chapter', data: idx });
  });
  put(height - 3, app.message, t.good);
  put(height - 2, '接口：/tea/test/teaching/book/catalog/?book_id=…', t.muted);
  put(height - 1, `Coral ${app.theme} · 章节选择`, t.muted);
  return canvas.output();
}

// 作业详情：读取 /tea/test/common/task/info/，展示时间、收件方式、批改规则与题目内容。
function renderTaskDetail(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const view = app.taskDetail;
  const detail = view.detail || {};
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  if (app.paperScanDetail) {
    put(1, `5G 高效课堂 / ${app.message}`, t.accent, true);
    put(2, app.paperScanImagePathInput !== null ? '输入 PNG/JPG 路径 · Enter上传 · Esc取消' : app.paperScanAnswerEdit ? '答案文本编辑 · Enter复核保存 · Esc取消' : app.paperScanScoreEdit ? '评分编辑 · Enter确认 · Esc取消' : '↑↓/jk题目 · [/ ]小问/图片 · i替换图 · e编辑答案 · s编辑评分 · c复制 / o打开 · d删除 · r重解析 · v原始', t.dim);
    const detail = app.paperScanDetail;
    const rows = [];
    if (app.paperScanRawDetail) {
      const sanitize = (value, key = '') => {
        if (/token|secret|authorization|credential|signature|policy|accesskey|security/i.test(key)) return '[已隐藏]';
        if (Array.isArray(value)) return value.map(item => sanitize(item));
        if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, sanitize(item, field)]));
        if (typeof value === 'string') {
          try { const url = new URL(value); if (url.protocol === 'http:' || url.protocol === 'https:') { url.search = ''; url.hash = ''; return url.toString(); } } catch {}
        }
        return value;
      };
      rows.push(...JSON.stringify(sanitize(detail), null, 2).split('\n'));
    }
    else {
      rows.push(`学生：${detail.student_name || detail.user_name || detail.user_id || '-'}`);
      rows.push(`已完成题数：${detail.complete_num ?? '-'} / ${detail.all_num ?? '-'}`);
      const images = Array.isArray(detail.img_info) ? [...detail.img_info].sort((left, right) => Number(left.page) - Number(right.page)) : [];
      rows.push(`扫描图片页：${images.length ? images.map((item, index) => {
        let source = '';
        try { source = new URL(item.image_url || item.url).host; } catch {}
        return `${index === (app.paperScanImageIndex || 0) ? '›' : ''}${item.page ?? '?'}${source ? ` · ${source}` : ''}`;
      }).join('、') : '无'}`);
      const answers = Array.isArray(detail.user_answer) ? detail.user_answer : [];
      const visibleAnswers = Math.max(0, height - 15);
      const answerStart = Math.max(0, Math.min(app.paperScanAnswerIndex || 0, Math.max(0, answers.length - visibleAnswers)));
      for (const [offset, answer] of answers.slice(answerStart, answerStart + visibleAnswers).entries()) {
        const content = String(answer.answer ?? answer.content ?? answer.user_answer ?? '').replace(/\s+/g, ' ').slice(0, 120);
        const editing = app.paperScanAnswerEdit?.index === answerStart + offset;
        rows.push(`${editing ? '✎ ' : ''}第 ${answer.q_no ?? answer.question_no ?? answerStart + offset + 1} 题 · ${editing ? app.paperScanAnswerEdit.value : content || '无答案文本'}`);
        const asks = Array.isArray(answer.ask_list) ? answer.ask_list : [];
        asks.forEach((ask, askIndex) => {
          const selected = answerStart + offset === (app.paperScanAnswerIndex || 0) && askIndex === (app.paperScanAskIndex || 0);
          const score = ask.score == null || ask.score === '' ? `${ask.scoring_rate ?? '-'}%` : `${ask.user_score ?? '-'}/${ask.score}`;
          rows.push(`${selected ? '  ›' : '   '} 小问 ${ask.ask_no ?? askIndex + 1} · ${score}${selected && app.paperScanScoreEdit ? ` · 输入 ${app.paperScanScoreEdit.value}` : ''}`);
        });
      }
      if (!detail.img_info && !detail.user_answer) rows.push('详情字段未包含已知扫描图片或答案列表');
    }
    const visible = Math.max(1, height - 5);
    const start = app.paperScanRawDetail ? Math.max(0, Math.min(app.paperScanAnswerIndex || 0, Math.max(0, rows.length - visible))) : 0;
    rows.slice(start, start + visible).forEach((line, index) => put(4 + index, line, t.fg));
    if (app.paperScanRawDetail && rows.length > visible) put(height - 4, `脱敏原始字段 ${start + 1}-${Math.min(rows.length, start + visible)}/${rows.length} · ↑↓/jk滚动`, t.muted);
    put(height - 3, app.message, t.good);
    put(height - 2, app.paperScanImagePathInput !== null ? `扫描图片路径：${app.paperScanImagePathInput}▏ · Enter 上传 · Esc取消` : 'i替换图片 · 接口：/tea/test/no_pad/get_stu_scan_detail/ · r重新解析需确认', t.muted);
    put(height - 1, `Coral ${app.theme} · 扫描详情`, t.muted);
    return canvas.output();
  }
  if (app.paperScanPicker) {
    if (app.paperCorrectionProgressView) {
      const progress = app.features?.paperCorrectionProgress || {};
      put(1, '5G 高效课堂 / 扫描批改进度', t.accent, true);
      put(2, `${progress.complete_num ?? 0} / ${progress.all_num ?? 0} · 只读 · r手动刷新 · Esc/g返回名单`, t.dim);
      const students = app.paperScanPicker.students || [];
      const visible = Math.max(1, height - 11);
      const start = Math.max(0, Math.min(app.paperScanPicker.index - Math.floor(visible / 2), Math.max(0, students.length - visible)));
      students.slice(start, start + visible).forEach((student, offset) => {
        const index = start + offset;
        const name = student.name || student.stu_name || `学生 ${student.user_id || student.id || ''}`;
        put(4 + offset, `${index === app.paperScanPicker.index ? '›' : ' '} ${name} · ${student.complete_num ?? 0}/${student.all_num ?? 0}`, index === app.paperScanPicker.index ? t.accent : t.fg);
      });
      if (!students.length) put(4, '当前作业没有扫描学生', t.dim);
      put(height - 3, app.message, t.good);
      put(height - 2, '接口：GET /tea/test/no_pad/refresh_correct_result/', t.muted);
      return canvas.output();
    }
    if (app.paperParseResultsView) {
      put(1, '5G 高效课堂 / 扫描解析状态', t.accent, true);
      put(2, '只读 · ↑↓/jk选择 · r刷新 · 不自动轮询 · Esc/p返回', t.dim);
      const rows = app.features?.paperParseResults || [];
      const visible = Math.max(1, height - 10);
      const start = Math.max(0, Math.min(app.paperParseResultsIndex - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
      put(3, `${rows.length} 项 · 当前 ${rows.length ? app.paperParseResultsIndex + 1 : 0}`, t.good);
      rows.slice(start, start + visible).forEach((row, offset) => {
        const index = start + offset;
        const status = String(row.status ?? '');
        const label = status === '3' ? '等待中' : status === '4' ? '成功' : status === '5' ? '失败' : `状态 ${status || '-'}`;
        put(4 + offset, `${index === app.paperParseResultsIndex ? '›' : ' '} ${row.user_name || row.name || '学生'} · ${label} · ${JSON.stringify(row)}`, status === '5' ? t.warn : index === app.paperParseResultsIndex ? t.accent : t.fg);
      });
      if (!rows.length) put(4, '暂无解析状态项', t.dim);
      put(height - 3, app.message, t.good);
      put(height - 2, '接口：/tea/test/no_pad/refresh_parse_result/', t.muted);
      put(height - 1, `Coral ${app.theme} · 扫描解析状态`, t.muted);
      return canvas.output();
    }
    if (app.paperScanBatchView && app.paperScanBatch) {
      const batch = app.paperScanBatch;
      put(1, '5G 高效课堂 / 扫描识别进度', t.accent, true);
      const recognized = batch.identifyed_stu || [];
      const unrecognized = Array.isArray(batch.not_identifyed_stu) ? batch.not_identifyed_stu : [];
      const rows = app.paperScanBatchMode === 'unrecognized' ? unrecognized : recognized;
      put(2, `${batch.parsed_num} / ${batch.page_num} 页 · Tab切换已识别/未识别 · ↑↓/jk浏览 · i/Esc返回`, t.dim);
      put(4, `${app.paperScanBatchMode === 'unrecognized' ? `未识别 ${unrecognized.length} 项` : `已识别 ${recognized.length} 人`} · 当前 ${rows.length ? app.paperScanBatchIndex + 1 : 0}`, t.good);
      const visible = Math.max(1, height - 12);
      const start = Math.max(0, Math.min(app.paperScanBatchIndex - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
      rows.slice(start, start + visible).forEach((student, offset) => {
        const index = start + offset;
        let imageHost = '';
        try { imageHost = new URL(student.user_img_correction?.[0]?.img_url || '').host; } catch {}
        const name = app.paperScanBatchMode === 'unrecognized' ? (student.reason || '未识别') : (student.user_name || '学生');
        const mapped = app.paperScanAssignments?.get(index);
        put(6 + offset, `${index === app.paperScanBatchIndex ? '›' : ' '} ${name} · ID ${student.user_id ?? '-'} · 扫描页 ${Array.isArray(student.user_img_correction) ? student.user_img_correction.length : '-'}${mapped ? ` · →${mapped.name || mapped.studentId}` : ''}${imageHost ? ` · ${imageHost}` : ''}`, index === app.paperScanBatchIndex ? t.accent : t.fg);
      });
      if (!rows.length) put(6, app.paperScanBatchMode === 'unrecognized' ? '当前查询没有未识别学生' : '当前查询没有已识别学生', t.dim);
      put(height - 3, app.message, t.good);
      put(height - 2, app.paperScanBatchMode === 'unrecognized' ? 'm选择未满页且未批改学生 · a确认提交映射项 · 接口：/tea/test/no_pad/deal_not_stu_data/' : '接口：/tea/test/no_pad/get_scan_stu/', t.muted);
      if (app.confirmAction?.type === 'paper-scan-assign') drawConfirmDialog(app, canvas, t, width);
      return canvas.output();
    }
    put(1, '5G 高效课堂 / 纸质作业扫描名单', t.accent, true);
    const scannerStatus = app.paperScannerReachable === true ? '服务 HTTP 可达（WebSocket 未验证）' : app.paperScannerReachable === false ? '服务不可达' : '设备未检测';
    put(2, app.paperScanIdentifierInput !== null ? `输入 identifier：${app.paperScanIdentifierInput}▏ · Enter 查询 · Esc 取消` : `扫描设备：${scannerStatus}`, t.dim);
    put(3, app.paperScanIdentifierInput !== null ? '输入期间其余功能暂停' : '↑↓选择 · Enter详情 · c检测 · w连接扫描(确认) · i查最近批次 · p解析 · g进度', t.muted);
    const students = app.paperScanPicker.students || [];
    const visible = Math.max(1, height - 12);
    const start = Math.max(0, Math.min(app.paperScanPicker.index - Math.floor(visible / 2), Math.max(0, students.length - visible)));
    students.slice(start, start + visible).forEach((student, offset) => {
      const index = start + offset;
      const name = student.name || student.stu_name || `学生 ${student.id ?? student.stu_id ?? ''}`;
      put(4 + offset, `${index === app.paperScanPicker.index ? '›' : ' '} ${name} · ID ${student.id ?? student.stu_id ?? '-'} · 完成 ${student.complete_num ?? 0}/${student.all_num ?? 0}`, index === app.paperScanPicker.index ? t.accent : t.fg);
    });
    if (!students.length) put(4, '当前作业没有扫描学生', t.dim);
    put(height - 3, app.message, t.good);
    put(height - 2, app.paperScannerSession ? `接收中 ${app.paperScannerSession.identifier} · 已登记 ${app.paperScannerSession.registered} 张 · q/Esc停止` : 'w启动本机扫描接收；每张图片单独确认，自动批改关闭', t.muted);
    put(height - 1, `Coral ${app.theme} · 扫描名单`, t.muted);
    return canvas.output();
  }
  put(1, '5G 高效课堂 / 作业详情', t.accent, true);
  put(2, '只读视图 · ↑↓/j浏览题目 · p发布 · x结果 · k批改 · z扫描名单 · Esc返回', t.dim);
  put(4, `名称：${detail.name || view.row?.name || '-'}`, t.fg, true);
  const receive = { 1: '按班级', 2: '按小组', 3: '按学生' }[Number(detail.receive_type)] || '按班级';
  const correction = { 1: '老师批改', 2: '组长批改', 3: '学生互批' }[Number(detail.correction_type)] || '-';
  const share = { 1: '个人使用', 2: '本校共享' }[Number(detail.share_type)] || '未设置';
  const classes = Object.values(detail.class_dict || {}).map(c => c.name || c.class_name).filter(Boolean);
  put(5, `任务 ID：${detail.tea_task_id ?? detail.id ?? '-'}  分享：${share}  收件：${receive}  批改：${correction}`, t.muted);
  put(6, `发布：${detail.start_time || '-'}  截止：${detail.end_time || '-'}`, t.fg);
  put(7, `班级：${classes.length ? classes.join('、') : (view.row?.class_name || '-')}`, t.fg);
  const resources = detail.resource_list || [];
  put(9, `内容 ${resources.length} 项：${resources.length ? `当前 ${Math.min((app.taskDetailScroll || 0) + 1, resources.length)}/${resources.length}` : ''}`, t.fg, true);
  const visible = Math.max(1, height - 13);
  const start = Math.max(0, Math.min(Number(app.taskDetailScroll) || 0, Math.max(0, resources.length - visible)));
  resources.slice(start, start + visible).forEach((item, offset) => {
    const i = start + offset;
    const label = (item.content || item.display_name || item.name || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, Math.max(8, width - x - 16));
    put(10 + offset, `${i === app.taskDetailScroll ? '›' : ' '} ${i + 1}. ${label || `资源 ${item.resource_id}`}`, i === app.taskDetailScroll ? t.accent : t.fg);
  });
  if (!resources.length) put(10, '该作业没有题目内容', t.dim);
  put(height - 3, app.message, t.good);
  put(height - 2, '↑↓/j 浏览完整内容 · 接口：/tea/test/common/task/info/', t.muted);
  put(height - 1, `Coral ${app.theme} · 作业详情`, t.muted);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

// 考试详情：读取 /tea/test/common/exam/info/new/，展示班级、阅卷老师、考试时间与目录。
function renderExamDetail(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const view = app.examDetail;
  const detail = view.detail || {};
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  put(1, '5G 高效课堂 / 考试详情', t.accent, true);
  put(2, '只读视图 · p 发布 · x 结果 · k 批改 · c 更换班级批改人 · Esc 返回', t.dim);
  put(4, `名称：${detail.name || view.row?.name || '-'}`, t.fg, true);
  const receive = (detail.receive_class || detail.correct_info || []).map(c => c.name || c.cls_name).filter(Boolean);
  const date = detail.exam_date || '-', begin = detail.begin_time || '', end = detail.end_time || '';
  put(5, `考试 ID：${view.row?.id ?? detail.id ?? '-'}  日期：${date}  时间：${begin || '-'} ~ ${end || '-'}${detail.duration ? `  时长 ${detail.duration} 分钟` : ''}`, t.fg);
  put(6, `班级：${receive.length ? receive.join('、') : (view.row?.class_name || '-')}`, t.fg);
  const catalogs = detail.select_catalog_list || [];
  put(7, `目录：${catalogs.length ? catalogs.map(c => c.name).filter(Boolean).slice(0, 6).join('、') : (detail.book_info || '-')}`, t.dim);
  const groups = detail.group_list || [];
  put(9, `题组 ${groups.length}：`, t.fg, true);
  const visible = Math.max(1, height - 14);
  groups.slice(0, visible).forEach((group, i) => {
    const qs = group.q_list || [];
    put(10 + i, `  ${group.group_name || `题组 ${i + 1}`} · ${qs.length} 题`, t.fg);
  });
  if (!groups.length) put(10, '详情未返回题组，可在网页版查看完整试卷', t.dim);
  put(height - 3, app.message, t.good);
  put(height - 2, '接口：/tea/test/common/exam/info/new/?tea_exam_id=', t.muted);
  put(height - 1, `Coral ${app.theme} · 考试详情`, t.muted);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

function renderExamCorrectorPicker(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const picker = app.examCorrectorPicker;
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  put(1, `5G 高效课堂 / 更换考试批改人：${picker.examName}`, t.accent, true);
  put(2, picker.step === 'class' ? '步骤 1/2 · 选择一个班级' : `步骤 2/2 · ${picker.classes[picker.classIndex]?.name || '班级'} · 选择批改教师`, t.dim);
  const rows = picker.step === 'class' ? picker.classes : picker.teachers;
  const activeIndex = picker.step === 'class' ? picker.classIndex : picker.teacherIndex;
  const visibleRows = Math.max(0, height - 11);
  const start = Math.min(Math.max(0, activeIndex - visibleRows + 1), Math.max(0, rows.length - visibleRows));
  rows.slice(start, start + visibleRows).forEach((item, offset) => {
    const index = start + offset;
    const name = picker.step === 'class' ? `${item.name} · 班级 ID ${item.id}` : `${item.name} · ${item.gradeName} · 教师 ID ${item.id}`;
    put(5 + index, `${index === activeIndex ? '›' : ' '} ${name}`, index === activeIndex ? t.accent : t.fg, index === activeIndex);
  });
  put(height - 3, app.message, t.good);
  put(height - 2, picker.step === 'class' ? 'Enter 选择班级 · ↑↓ 移动 · Esc 取消' : 'Enter 选择教师 · ↑↓ 移动 · Esc 返回班级', t.muted);
  put(height - 1, `Coral ${app.theme} · 考试批改人`, t.muted);
  return canvas.output();
}

// 阅卷列表：网页 correct_list 只读视图，按班级列出题目与作答情况。
function renderCorrection(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const view = app.correctionView;
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  if (view.aiRecords) {
    if (view.aiRecordDetail) {
      put(1, `5G 高效课堂 / ${view.kind === 'task' ? '作业' : '考试'} AI 批改详情`, t.accent, true);
      const activeResult = view.aiRecordDetail[view.aiRecordDetailIndex || 0];
      put(2, `结果 ${Math.min(view.aiRecordDetailIndex || 0, Math.max(0, view.aiRecordDetail.length - 1)) + (view.aiRecordDetail.length ? 1 : 0)}/${view.aiRecordDetail.length}「${activeResult?.title || '-'}」· [ ]切项 · S确认保存原AI结果 · v原始 · r刷新`, t.dim);
      const details = view.aiRecordDetailRaw
        ? view.aiRecordDetail.flatMap((item, itemIndex) => [`详情 ${itemIndex + 1}`, ...Object.entries(item || {}).map(([field, value]) => `${field}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)])
        : view.aiRecordDetail.flatMap((item, itemIndex) => {
        const rows = [`${item.title || `详情 ${itemIndex + 1}`}`];
        if (Array.isArray(item.eval_detail)) for (const evaluation of item.eval_detail) rows.push(`  ${evaluation.name || evaluation.title || ''}：${evaluation.value ?? ''}`);
        return rows;
      });
      const visible = Math.max(1, height - 10);
      const maxScroll = Math.max(0, details.length - visible);
      view.aiRecordDetailScroll = Math.min(Math.max(0, view.aiRecordDetailScroll || 0), maxScroll);
      details.slice(view.aiRecordDetailScroll, view.aiRecordDetailScroll + visible).forEach((line, index) => put(4 + index, line, t.fg));
      if (!details.length) put(4, '暂无详情', t.dim);
      if (details.length > visible) put(3, `显示 ${view.aiRecordDetailScroll + 1}-${Math.min(view.aiRecordDetailScroll + visible, details.length)}/${details.length} · ↑↓/j/k 滚动`, t.muted);
      put(height - 3, app.message, t.good);
      put(height - 2, '↑↓/j/k滚动 · [ ]切结果 · S保存(需确认) · v摘要/原始 · b返回 · r刷新', t.muted);
      put(height - 1, `Coral ${app.theme} · 阅卷详情`, t.muted);
      return canvas.output();
    }
    put(1, `5G 高效课堂 / ${view.kind === 'task' ? '作业' : '考试'} AI 批改历史`, t.accent, true);
    put(2, '↑↓/j/k 选择 · Enter 查看 AI 详情 · r 刷新 · Esc 返回 · 只读', t.dim);
    const visibleRecords = Math.max(1, height - 8);
    const startRecord = Math.max(0, Math.min(view.aiRecordIndex - Math.floor(visibleRecords / 2), Math.max(0, view.aiRecords.length - visibleRecords)));
    view.aiRecords.slice(startRecord, startRecord + visibleRecords).forEach((record, index) => {
      const selected = startRecord + index === view.aiRecordIndex;
      const questions = Array.isArray(record.q_list) ? record.q_list.length : 0;
      const line = `${selected ? '›' : ' '} ${record.name || record.title || record.create_time || record.add_time || `记录 ${startRecord + index + 1}`} · ${record.status ?? record.correct_status ?? ''} · ${questions} 题`;
      put(4 + index, line, selected ? t.accent : t.fg, selected);
      app.hits.push({ x, y: 4 + index, w: width - x - 2, h: 1, action: 'correction-ai-record', data: startRecord + index });
    });
    if (!view.aiRecords.length) put(4, '暂无 AI 批改记录', t.dim);
    put(height - 3, app.message, t.good);
    put(height - 2, '接口：GET /tea/test/teaching/correction/ai/record/ · 只读', t.muted);
    put(height - 1, `Coral ${app.theme} · 阅卷详情`, t.muted);
    return canvas.output();
  }
  if (view.aiStandards) {
    put(1, `5G 高效课堂 / ${view.kind === 'task' ? '作业' : '考试'} AI 批改标准`, t.accent, true);
    put(2, '↑↓/j/k 选择 · r 刷新 · Esc 返回 · 只读（不发起批改）', t.dim);
    const standards = view.aiStandards.flatMap(standard => [
      { label: standard.name || '未命名题型', type: 'standard' },
      ...standard.modelList.map(model => ({ label: `  ${model.name || '未命名模型'} · ${model.id ?? '-'}`, type: 'model' })),
    ]);
    const visibleStandards = Math.max(1, height - 8);
    const startStandard = Math.max(0, Math.min(view.aiStandardIndex - Math.floor(visibleStandards / 2), Math.max(0, standards.length - visibleStandards)));
    standards.slice(startStandard, startStandard + visibleStandards).forEach((item, index) => {
      const selected = startStandard + index === view.aiStandardIndex;
      put(4 + index, `${selected ? '›' : ' '} ${item.label}`, selected ? t.accent : item.type === 'standard' ? t.good : t.fg, selected);
      app.hits.push({ x, y: 4 + index, w: width - x - 2, h: 1, action: 'correction-ai-standard', data: startStandard + index });
    });
    if (!standards.length) put(4, '暂无 AI 批改标准', t.dim);
    put(height - 3, app.message, t.good);
    put(height - 2, '接口：GET /tea/test/teaching/correction/ai/standard/ · 只读', t.muted);
    put(height - 1, `Coral ${app.theme} · 阅卷详情`, t.muted);
    return canvas.output();
  }
  if (view.customStandards) {
    const auxiliary = view.customStandardModels || view.customArticleStyles;
    if (auxiliary) {
      const isModels = Boolean(view.customStandardModels);
      const rows = auxiliary.map(item => typeof item === 'string' ? item : JSON.stringify(item));
      const index = isModels ? view.customStandardModelsIndex : view.customArticleStylesIndex;
      put(1, isModels ? '自定义标准模板' : '作文评分样式', t.accent, true);
      put(2, '↑↓/j/k 浏览 · r 刷新 · b/Esc 返回 · 只读', t.dim);
      const visible = Math.max(1, height - 8);
      const start = Math.max(0, Math.min(index, Math.max(0, rows.length - visible)));
      rows.slice(start, start + visible).forEach((line, offset) => put(4 + offset, `${start + offset === index ? '›' : ' '} ${line}`, start + offset === index ? t.accent : t.fg));
      if (!rows.length) put(4, '暂无数据', t.dim);
      put(height - 2, app.message, t.good);
      put(height - 1, `Coral ${app.theme} · 只读字典`, t.muted);
      return canvas.output();
    }
    const detail = view.customStandardDetail;
    put(1, '5G 高效课堂 / 自定义 AI 批改标准', t.accent, true);
    if (detail) {
      if (view.customStandardNameEdit !== undefined && view.customStandardNameEdit !== null) {
        put(2, '编辑标准名称 · 原评分树与其它字段均保留', t.dim);
        put(5, `名称：${view.customStandardNameEdit}▏`, t.accent, true);
        put(height - 3, '最多 20 字 · Enter 确认 · Esc 取消', t.good);
        put(height - 2, app.message, t.good);
        put(height - 1, `Coral ${app.theme} · 编辑自定义标准`, t.muted);
        return canvas.output();
      }
      put(2, '标准详情 · ↑↓/jk滚动 [ ]翻页 · b/Esc 返回 · 只读', t.dim);
      const lines = [];
      for (const [key, value] of Object.entries(detail)) {
        const text = typeof value === 'string' ? value : JSON.stringify(value);
        lines.push(`${key}: ${text}`);
      }
      const visible = Math.max(1, height - 9);
      const maxScroll = Math.max(0, lines.length - visible);
      const start = Math.max(0, Math.min(view.customStandardDetailScroll || 0, maxScroll));
      lines.slice(start, start + visible).forEach((line, index) => put(4 + index, line, t.fg));
      if (lines.length > visible) put(height - 4, `详情字段 ${start + 1}-${Math.min(lines.length, start + visible)}/${lines.length}`, t.muted);
      put(height - 3, 'e仅改名称并保留原始评分树 · 结果未知/列表刷新失败时锁定写入', t.good);
    } else {
      const filter = view.customStandardFilter || {};
      const stageRows = view.customStandardDictionaries?.stageGrades || [];
      const stage = stageRows.find(item => Number(item.id ?? item.value ?? item.stage_id) === Number(filter.stageId));
      const gradeRows = stage?.grade_list || [];
      const grade = gradeRows.find(item => Number(item.id ?? item.value ?? item.grade_id) === Number(filter.gradeId));
      put(2, `↑↓选择 · Enter详情 · d删除(危险确认) · /名称:${filter.name || '全部'} · t题型 · s学科 · g学段 · G年级:${grade?.name || '全部'} · m模板 · a作文样式 · [ ]翻页`, t.dim);
      const visible = Math.max(1, height - 8);
      const start = Math.max(0, Math.min(view.customStandardIndex - Math.floor(visible / 2), Math.max(0, view.customStandards.length - visible)));
      view.customStandards.slice(start, start + visible).forEach((item, index) => {
        const selected = start + index === view.customStandardIndex;
        put(4 + index, `${selected ? '›' : ' '} ${item.name || '未命名标准'} · ${item.subject_name || item.subject_id || '-'} · ${item.q_type_name || item.q_type_id || '-'} · ${item.id ?? '-'}`, selected ? t.accent : t.fg, selected);
      });
      if (!view.customStandards.length) put(4, '暂无自定义批改标准', t.dim);
    }
    put(height - 3, app.message, t.good);
    put(height - 2, '接口：schoolapi / SEARCH_CORRECT_STANDARD、PREVIEW_STANDARD · 只读', t.muted);
    put(height - 1, `Coral ${app.theme} · 阅卷详情`, t.muted);
    return canvas.output();
  }
  if (view.aiCandidates) {
    put(1, `5G 高效课堂 / ${view.kind === 'task' ? '作业' : '考试'} AI 批改候选`, t.accent, true);
    put(2, '↑↓/j/k选学生 · 空格勾选 · m 同题批量确认 AI · Enter 单人提交 · [ ]翻页 · r刷新 · Esc返回', t.dim);
    const candidates = view.aiCandidates.flatMap(question => {
      const students = Array.isArray(question.correct_list) ? question.correct_list : [];
      return students.flatMap(item => {
          const groupName = item.type_name || item.correct_status || '候选';
          const rows = Array.isArray(item.stu_list) ? item.stu_list : [];
          return rows.length
            ? rows.map(student => ({ question, group: item, student, line: `第 ${question.q_no ?? '-'} 题 · ${question.q_type_name || '未命名题型'} · ${groupName} · ${student.stu_name || student.stu_id || '-'} · 明细 ${student.detail_id ?? '-'}` }))
            : [];
        });
    });
    const visible = Math.max(1, height - 8);
    const start = Math.min(Math.max(0, Number(view.aiCandidateScroll) || 0), Math.max(0, candidates.length - visible));
    candidates.slice(start, start + visible).forEach((item, index) => {
      const selected = start + index === Number(view.aiCandidateScroll || 0);
      const selectedKey = `${Number(item.question.q_id)}:${Number(item.student.stu_id)}:${Number(item.student.detail_id)}`;
      const checked = view.aiBatchSelected?.has(selectedKey) ? '☑' : '☐';
      put(4 + index, `${selected ? '›' : ' '} ${checked} ${item.line}`, selected ? t.accent : t.fg);
    });
    if (!candidates.length) put(4, '当前筛选没有 AI 批改学生候选', t.dim);
    put(height - 3, app.message, t.good);
    put(height - 2, '批量范围限单题 · 提交前重读候选及默认题型标准 · 未知结果锁定', t.muted);
    put(height - 1, `Coral ${app.theme} · 阅卷详情`, t.muted);
    return canvas.output();
  }
  if (view.studentQuestion) {
    const result = view.studentQuestion.data;
    const ask = result.ask_list[0] || {};
    const students = ask.stu_list || [];
    const statusLabels = ['全部', '未批', '待审', '已审'];
    put(1, `5G 高效课堂 / ${view.kind === 'task' ? '作业' : '考试'}学生作答`, t.accent, true);
    put(2, `第 ${view.studentQuestion.question.q_no ?? '-'} 题 · ${ask.display_name || ask.ask_name || '小问'} · ${statusLabels[view.studentType] || '全部'} · [ ]图片答案 · c复制 o打开 · i批注图 · a小问 t状态 · 1对 2错 3半对 r评语${view.kind === 'task' ? ' B退回' : ''}`, t.dim);
    if (app.correctionImagePathInput !== null) {
      put(4, '批注图片本地路径（PNG/JPG，≤20MB）· Enter继续 · Esc取消', t.accent, true);
      put(5, clip(`${app.correctionImagePathInput}▏`, width - x - 4), t.fg);
    } else if (view.gradeDraft?.remarkInput !== undefined) {
      put(4, '批改评语（最多 200 字）', t.accent, true);
      put(5, clip(`${view.gradeDraft.remarkInput}▏`, width - x - 4), t.fg);
    } else if (view.gradeDraft?.input !== undefined) {
      put(4, '半对分数/正确率', t.accent, true);
      put(5, `${view.gradeDraft.input || '（输入数字）'}▏`, t.fg);
    }
    const visible = Math.max(1, height - 12);
    const studentIndex = Number(view.studentIndex) || 0;
    const start = Math.max(0, Math.min(studentIndex - Math.floor(visible / 2), Math.max(0, students.length - visible)));
    students.slice(start, start + visible).forEach((student, index) => {
      const idx = start + index;
      const answer = Array.isArray(student.answer_new)
        ? student.answer_new.map(item => item.content || item.answer || item.file_name || item.file_url || item.preview_url || '').filter(Boolean).join(' | ')
        : student.answer ?? student.content ?? '';
      const verdict = ({ 1: '答对', 2: '答错', 3: '半对' })[Number(student.result)] || '未判';
      const maximum = Number(ask.ask_score) > 0 ? `/${ask.ask_score}` : '%';
      const line = `${idx === studentIndex ? '›' : ' '} ${student.stu_name || student.student_name || student.stu_id || '-'} · ${verdict} · ${student.score ?? '-'}${maximum} · ${plainText(answer) || '（无文本作答）'}`;
      put(5 + index, line, idx === studentIndex ? t.accent : t.fg, idx === studentIndex);
      app.hits.push({ x, y: 5 + index, w: width - x - 2, h: 1, action: 'correction-student', data: idx });
    });
    if (!students.length) put(5, '该筛选条件下没有学生作答', t.dim);
    put(height - 3, app.message, t.good);
  put(height - 2, `1答对 · 2答错 · 3半对 · r评语 · [ ]图片 · c复制 o打开 · j/k选学生 · 逐人确认 · ${view.kind === 'task' ? 'B退回' : ''} · Esc返回`, t.muted);
    put(height - 1, `Coral ${app.theme} · 阅卷详情`, t.muted);
    return canvas.output();
  }
  put(1, `5G 高效课堂 / ${view.kind === 'task' ? '作业' : '考试'}阅卷`, t.accent, true);
  const cls = view.classes[view.classIndex];
  put(2, clip(`「${view.name}」· ${cls?.name || '-'} · Enter学生作答 · g AI历史 · G AI标准 · C自定义标准 · A AI候选 · Tab班级 · r刷新 · Esc返回`, width - x - 2), t.dim);
  let cx = x;
  view.classes.forEach((item, i) => {
    const shown = `${i === view.classIndex ? '›' : ' '}${clip(item.name, 14)}`;
    canvas.text(cx, 4, shown, i === view.classIndex ? t.accent : t.dim, null, i === view.classIndex);
    app.hits.push({ x: cx, y: 4, w: textWidth(shown), h: 1, action: 'correction-class', data: i });
    cx += textWidth(shown) + 2;
  });
  put(6, `题目 ${view.questions.length} 道 · 批改状态 ${view.data?.correct_status ?? '-'} · 待批 ${view.data?.wait_num ?? '-'} 人`, t.good);
  put(7, ' 题号  题型         题组  阶段', t.muted);
  const visible = Math.max(1, height - 12);
  const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, view.questions.length - visible)));
  view.questions.slice(start, start + visible).forEach((q, i) => {
    const idx = start + i, active = idx === view.index;
    const ask = q.ask_list?.[0] || {};
    const line = `${active ? '›' : ' '} ${String(q.q_no ?? '-').padEnd(6)}${clip(q.q_type_name || ask.display_name || '-', 11).padEnd(13)}${String(q.group_no ?? '-').padEnd(6)}${ask.correct_type ?? q.correct_type ?? '-'}`;
    put(8 + i, line, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: 8 + i, w: width - x - 2, h: 1, action: 'correction-row', data: idx });
  });
  if (!view.questions.length) put(8, app.busy ? '正在读取…' : '该班级暂无待阅卷题目', t.dim);
  put(height - 3, app.message, t.good);
  put(height - 2, '接口：/tea/test/teaching/task/correction/ · /tea/test/teaching/exam/correction/', t.muted);
  put(height - 1, `Coral ${app.theme} · 阅卷列表 · 只读`, t.muted);
  return canvas.output();
}

// ===== 智能推送（网页 SmartPush / Record_v2）=====
// 证据等级：静态前端证据（module 95aa / 6037 / 53e4），三份抓包未命中，页面底部标注。
function plainText(value) {
  return String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

// 表格列按终端列宽补齐：padEnd 数的是码点，中文占两列会错位。
function padDisplay(value, width) {
  const text = clip(value, width);
  return text + ' '.repeat(Math.max(0, width - textWidth(text)));
}

function pushPercent(value) {
  return value === null || value === undefined || value === '' ? '/' : `${value}%`;
}

function answerText(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (Array.isArray(value)) return value.map(item => plainText(item)).filter(Boolean).join('、') || '—';
  if (typeof value === 'object') {
    const option = Array.isArray(value.option) ? value.option : value.option ? [value.option] : [];
    const content = Array.isArray(value.content) ? value.content : value.content ? [value.content] : [];
    const text = [...option, ...content].map(item => plainText(item)).filter(Boolean).join(' ');
    return text || '—';
  }
  return plainText(value) || '—';
}

function renderSmartPush(app, canvas, t, x, width, height, tabBottom = 4) {
  const contentWidth = canvas.width - x - 2;
  const put = (y, text, fg = t.fg, bold = false) => {
    canvas.fill(x, y, width - x - 1, 1, t.bg);
    canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  };
  if (!app.accountPicker) {
    if (app.smartPushBookPicker) return renderSmartPushBooks(app, canvas, t, x, width, height);
    if (app.smartPushStudent) return renderSmartPushStudent(app, canvas, t, x, width, height);
    if (app.smartPushResult) return renderSmartPushResult(app, canvas, t, x, width, height);
    if (app.smartPushCorrection) return renderSmartPushCorrection(app, canvas, t, x, width, height);
  }
  const tabsTop = tabBottom + 1;
  const tabs = [['create', '1 智能推送'], ['records', '2 推送记录']];
  let tabX = x;
  tabs.forEach(([id, label]) => {
    canvas.text(tabX, tabsTop, label, id === app.smartPushTab ? t.accent : t.dim, null, id === app.smartPushTab);
    app.hits.push({ x: tabX, y: tabsTop, w: textWidth(label), h: 1, action: 'push-tab', data: id });
    tabX += textWidth(label) + 2;
  });
  const top = tabsTop + 1;
  if (app.smartPushTab === 'records') return renderSmartPushRecords(app, canvas, t, x, width, height, top, put);
  return renderSmartPushCreate(app, canvas, t, x, width, height, top, put);
}

// 创建页：教材 + 知识点 × 班级得分率矩阵 + 班级勾选 + 立即推送。
function renderSmartPushCreate(app, canvas, t, x, width, height, top, put) {
  const contentWidth = canvas.width - x - 2;
  const book = app.smartPushBook || {};
  const bookLabel = `教材《${book.bookName || '未选择'}》` +
    (Number(app.smartPushStageId) === 3 && app.smartPushGrades.length ? ` · ${app.smartPushGrades.find(g => g.id === Number(app.smartPushGradeId))?.name || '年级'}` : '');
  canvas.text(x, top, clip(`${bookLabel}  [B 换教材${Number(app.smartPushStageId) === 3 && app.smartPushGrades.length > 1 ? ' · g 换年级' : ''}]`, contentWidth), t.fg, null, true, contentWidth);
  app.hits.push({ x, y: top, w: Math.min(contentWidth, textWidth(`${bookLabel}  [B 换教材]`)), h: 1, action: 'push-book' });
  put(top + 1, '勾选叶子知识点后系统按学生掌握情况生成个性作业；仅已选班级有得分率时可推送', t.muted);
  const rows = app.smartPushKnowledge;
  const classes = app.smartPushClasses;
  const listTop = top + 2;
  const listBottom = height - 8;
  const visible = Math.max(1, listBottom - listTop);
  const start = Math.max(0, Math.min(app.smartPushCursor - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
  // 列宽：知识点名 + 班级得分率若干列 + 年级得分率。窄屏只放得下少数班级列。
  const nameWidth = contentWidth >= 76 ? 24 : contentWidth >= 66 ? 18 : 14;
  const cellWidth = 7;
  const gradeWidth = 9;
  const maxCols = Math.max(1, Math.floor((contentWidth - nameWidth - gradeWidth) / cellWidth));
  const shownClasses = classes.slice(0, maxCols);
  const headerCells = shownClasses.map(cls => padDisplay(app.pushClassName(cls), cellWidth)).join('');
  const header = `  ${''.padEnd(Math.max(0, nameWidth - 2))}${headerCells}${padDisplay('年级', gradeWidth)}`;
  put(listTop, clip(header, contentWidth), t.muted);
  if (!rows.length) {
    put(listTop + 1, app.busy ? '正在读取知识点…' : '暂无知识点数据。B 换教材或 r 重试。', t.dim);
  }
  rows.slice(start, start + visible).forEach((row, i) => {
    const idx = start + i, active = idx === app.smartPushCursor && app.smartPushFocus === 'knowledge';
    const checked = app.smartPushChecked.has(row.id);
    const indent = '  '.repeat(Math.max(0, Number(row.level) - 1));
    const name = clip(`${indent}${row.name || '未命名'}`, Math.max(6, nameWidth - 5));
    const scores = shownClasses.map(cls => {
      const cell = (row.scoreList || []).find(item => item.classId === cls.id);
      return padDisplay(pushPercent(cell?.score), cellWidth);
    }).join('');
    const gradeCell = padDisplay(pushPercent(row.gradeScore), gradeWidth);
    const line = `${active ? '›' : ' '}${checked ? '[x]' : '[ ]'} ${name}`;
    const pad = ' '.repeat(Math.max(0, nameWidth - textWidth(line.slice(2)) - 3));
    canvas.text(x, listTop + 1 + i, clip(`${line}${pad}${scores}${gradeCell}`, contentWidth), active ? t.accent : t.fg, null, active, contentWidth);
    app.hits.push({ x, y: listTop + 1 + i, w: contentWidth, h: 1, action: 'push-knowledge', data: idx });
  });
  if (classes.length > shownClasses.length) {
    put(listBottom, `表格仅显示前 ${shownClasses.length} 个班级，其余 ${classes.length - shownClasses.length} 个班级可在下方勾选`, t.muted);
  }
  // 推送班级勾选行（网页 push-calss）。
  const chipY = height - 6;
  canvas.fill(x, chipY, width - x - 1, 1, t.bg);
  canvas.text(x, chipY, '班级：', t.dim);
  let chipX = x + textWidth('班级：');
  classes.forEach((cls, i) => {
    const label = `${cls.selected ? '[x]' : '[ ]'}${clip(app.pushClassName(cls), 10)}`;
    if (chipX + textWidth(label) > x + contentWidth) return;
    const active = i === app.smartPushClassCursor && app.smartPushFocus === 'classes';
    canvas.text(chipX, chipY, label, active ? t.accent : cls.selected ? t.good : t.dim, null, active);
    app.hits.push({ x: chipX, y: chipY, w: textWidth(label), h: 1, action: 'push-class', data: i });
    chipX += textWidth(label) + 1;
  });
  if (!classes.length) canvas.text(chipX, chipY, '暂无班级', t.muted);
  const readiness = app.smartPushReadiness();
  const button = `[立即推送]`;
  canvas.text(x, height - 5, button, readiness.ready ? t.good : t.muted, null, true);
  app.hits.push({ x, y: height - 5, w: textWidth(button), h: 1, action: 'push-submit' });
  canvas.text(x + textWidth(button) + 2, height - 5, clip(readiness.ready
    ? `已选 ${classes.filter(c => c.selected).length} 班 · ${app.smartPushKnowledge.filter(item => item.type === 1 && app.smartPushChecked.has(item.id)).length} 个叶子知识点`
    : readiness.reason, contentWidth - textWidth(button) - 2), readiness.ready ? t.dim : t.amber);
  put(height - 4, '空格 勾选 · Tab 切焦点 · a 全选 · B 教材 · p/Enter 推送 · 1/2 切页签 · Esc 返回', t.muted);
  put(height - 3, app.message, t.good);
  put(height - 2, '证据等级：静态前端证据，无真实抓包样本 · /rs/get_book_knowledge_score/ · /rs/intel_push/', t.muted);
  put(height - 1, `Coral ${app.theme} · 智能推送 · U 切换账号`, t.muted);
  drawAccountPicker(app, canvas, t, width);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

// 推送记录：来源 + 时间范围 + 分页 + 选中行动作。
function renderSmartPushRecords(app, canvas, t, x, width, height, top, put) {
  const contentWidth = canvas.width - x - 2;
  const sources = [[0, '全部'], [3, '讲义'], [1, '作业'], [2, '考试'], [4, '智能']];
  const ranges = [[7, '7天'], [30, '30天'], [90, '90天'], [180, '180天']];
  let cursorX = x;
  canvas.text(cursorX, top, '来源', t.muted);
  cursorX += textWidth('来源') + 1;
  sources.forEach(([value, label]) => {
    const shown = `[${label}]`;
    const active = Number(app.smartPushSource) === value;
    canvas.text(cursorX, top, shown, active ? t.accent : t.dim, null, active);
    app.hits.push({ x: cursorX, y: top, w: textWidth(shown), h: 1, action: 'push-source', data: value });
    cursorX += textWidth(shown) + 1;
  });
  const { beginDate, endDate } = app.smartPushRangeDates();
  canvas.text(cursorX, top, clip(` ${beginDate}~${endDate}`, contentWidth - (cursorX - x)), t.fg);
  app.hits.push({ x: cursorX, y: top, w: Math.min(contentWidth - (cursorX - x), textWidth(` ${beginDate}~${endDate}`)), h: 1, action: 'push-date' });
  // 时间快捷档与自定义输入放在下一行，避免窄屏挤掉来源。
  let rangeX = x;
  canvas.text(rangeX, top + 1, '范围', t.muted);
  rangeX += textWidth('范围') + 1;
  ranges.forEach(([value, label]) => {
    const shown = `[${label}]`;
    const active = Number(app.smartPushRange) === value && !app.smartPushBegin;
    canvas.text(rangeX, top + 1, shown, active ? t.accent : t.dim, null, active);
    app.hits.push({ x: rangeX, y: top + 1, w: textWidth(shown), h: 1, action: 'push-range', data: value });
    rangeX += textWidth(shown) + 1;
  });
  const meta = app.features?.pushHistoryMeta || {};
  canvas.text(rangeX, top + 1, clip(`D 自定义 · 第 ${meta.curPage || app.smartPushPage}/${meta.numPages || 1} 页 · 共 ${meta.count ?? app.smartPushRows.length} 条`, contentWidth - (rangeX - x)), t.dim);
  if (app.smartPushDateInput !== null) {
    canvas.text(rangeX, top + 1, clip(`输入 ${app.smartPushDateInput}_  Enter 查询 · Esc 取消`, contentWidth - (rangeX - x)), t.accent);
  }
  const rows = app.smartPushRows;
  const listTop = top + 3;
  const listBottom = height - 6;
  const visible = Math.max(1, listBottom - listTop);
  const start = Math.max(0, Math.min(app.smartPushIndex - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
  rows.slice(start, start + visible).forEach((row, i) => {
    const idx = start + i, active = idx === app.smartPushIndex;
    const done = `${row.stu_num ?? '-'}/${row.total_num ?? '-'}`;
    // 窄屏压缩类型与时间列，保证完成情况不被裁掉。
    const compact = contentWidth < 76;
    const typeW = compact ? 6 : 14;
    const nameW = compact ? 18 : 21;
    const timeW = compact ? 13 : 17;
    const typeLabel = compact ? app.pushTypeFamily(row.push_type) : app.pushTypeLabel(row.push_type);
    const timeLabel = compact ? String(row.pushTime || '-').slice(5, 16) : (row.pushTime || '-');
    const line = `${active ? '›' : ' '} ${padDisplay(typeLabel, typeW)}${padDisplay(plainText(row.obj_name) || '-', nameW)}${padDisplay(timeLabel, timeW)}完成 ${done}`;
    canvas.text(x, listTop + i, clip(line, contentWidth), active ? t.accent : t.fg, null, active, contentWidth);
    app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'push-row', data: idx });
  });
  if (!rows.length) put(listTop, app.busy ? '正在读取推送记录…' : '未查询到相关数据。v 换来源，T 换时间范围，r 重试。', t.dim);
  // 选中行动作：查看结果恒可用；批改、催交、删除按网页条件显示。
  const row = rows[app.smartPushIndex];
  const actionY = height - 5;
  const actions = row ? [
    ['result', 'Enter 查看结果'],
    ...(app.pushSupportsCorrection(row.push_type) ? [['correct', `c 批改${Number(row.correct_status) === 2 ? '完成' : ''}`]] : []),
    ...(app.pushCanRemind(row) ? [['remind', 'u 催交']] : []),
    ['delete', 'd 删除'],
  ] : [];
  let ax = x;
  canvas.fill(x, actionY, width - x - 1, 1, t.bg);
  actions.forEach(([action, label]) => {
    const shown = `[${label}]`;
    canvas.text(ax, actionY, shown, action === 'delete' ? t.accent : t.good);
    app.hits.push({ x: ax, y: actionY, w: textWidth(shown), h: 1, action: 'push-action', data: { index: app.smartPushIndex, action } });
    ax += textWidth(shown) + 2;
  });
  if (row) {
    const students = (row.pushStudents || []).join('、');
    put(height - 6, `${clip(row.obj_name || '-', 30)} · 推送对象：${clip(students || '—', contentWidth - 46)}`, t.dim);
  }
  put(height - 4, 'v 来源 · T 时间 · D 自定义 · [ ] 翻页 · Enter 结果 · c 批改 · u 催交 · d 删除 · 1/2 切页签', t.muted);
  put(height - 3, app.message, t.good);
  put(height - 2, '证据等级：静态前端证据，无真实抓包样本 · /tea/test/v2/push/list/', t.muted);
  put(height - 1, `Coral ${app.theme} · 推送记录 · U 切换账号`, t.muted);
  drawAccountPicker(app, canvas, t, width);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

function renderSmartPushBooks(app, canvas, t, x, width, height) {
  const picker = app.smartPushBookPicker;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => {
    canvas.fill(x, y, width - x - 1, 1, t.bg);
    canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  };
  put(1, '5G 高效课堂 / 智能推送 / 选择教材', t.accent, true);
  put(2, `共 ${picker.items.length} 本教材 · ↑↓ 选择 · Enter 应用并重载得分率 · Esc 取消`, t.dim);
  const visible = Math.max(1, height - 9);
  const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.items.length - visible)));
  picker.items.slice(start, start + visible).forEach((book, i) => {
    const idx = start + i, active = idx === picker.index;
    const chosen = Number(book.id) === Number(app.smartPushBook?.bookId) ? '●' : ' ';
    put(4 + i, `${active ? '›' : ' '} ${chosen} ${book.name}`, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: 4 + i, w: contentWidth, h: 1, action: 'push-book-row', data: idx });
  });
  if (!picker.items.length) put(4, '没有可用教材', t.dim);
  put(height - 3, app.message, t.good);
  put(height - 2, '接口：/tea/test/teaching/book/?stage_id=', t.muted);
  put(height - 1, `Coral ${app.theme} · 智能推送教材`, t.muted);
  return canvas.output();
}

// 推送结果：班级横向切换，学生行可 Enter 查看作答。
function renderSmartPushResult(app, canvas, t, x, width, height) {
  const view = app.smartPushResult;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => {
    canvas.fill(x, y, width - x - 1, 1, t.bg);
    canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  };
  put(1, `5G 高效课堂 / ${app.pushTypeLabel(view.row.push_type)}结果`, t.accent, true);
  const cls = view.classes[view.classIndex];
  put(2, clip(`「${view.name}」· ${cls?.name || '-'} · ${view.row.pushTime || ''} · Tab 切换班级 · Enter 学生作答 · Esc 返回`, contentWidth), t.dim);
  let cx = x;
  view.classes.forEach((item, i) => {
    const shown = `${i === view.classIndex ? '›' : ' '}${clip(item.name, 14)}`;
    canvas.text(cx, 4, shown, i === view.classIndex ? t.accent : t.dim, null, i === view.classIndex);
    app.hits.push({ x: cx, y: 4, w: textWidth(shown), h: 1, action: 'push-result-class', data: i });
    cx += textWidth(shown) + 2;
  });
  const students = view.result?.stu_list || [];
  const summary = view.kind === 'handout'
    ? `共 ${students.length} 人 · 平均正确率 ${pushPercent(view.result?.average_score)} · 讲义题量 ${view.result?.handout_q_num ?? '-'}`
    : `共 ${students.length} 人 · 平均 ${view.result?.average_score ?? '-'} 分 · 平均用时 ${view.result?.average_time ?? '-'} 分钟`;
  put(6, view.empty ? '该班级暂无作答记录' : summary, view.empty ? t.dim : t.good);
  put(7, view.kind === 'handout'
    ? ' 学生                状态     正确率   错题    用时'
    : ' 学生                状态     分数    提交时间          用时', t.muted);
  const visible = Math.max(1, height - 12);
  const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, students.length - visible)));
  students.slice(start, start + visible).forEach((stu, i) => {
    const idx = start + i, active = idx === view.index;
    const done = Number(stu.status) === 2 || Number(stu.q_all_num) > 0;
    const submit = stu.submit_time ? new Date(Number(stu.submit_time) * 1000).toISOString().slice(5, 16).replace('T', ' ') : '-';
    const wrong = Number(stu.wrong_num) || 0;
    const half = Number(stu.half_num) || 0;
    const line = view.kind === 'handout'
      ? `${active ? '›' : ' '} ${padDisplay(stu.stu_name || String(stu.stu_id || ''), 18)}${padDisplay(done ? '已提交' : '未提交', 8)}${padDisplay(pushPercent(stu.score), 9)}${padDisplay(`${wrong}${half > 0 ? `(${half})` : ''}`, 8)}${done ? `${stu.use_time ?? '-'}分` : '-'}`
      : `${active ? '›' : ' '} ${padDisplay(stu.stu_name || String(stu.stu_id || ''), 18)}${padDisplay(done ? '已提交' : '未提交', 8)}${padDisplay(Number(stu.status) === 2 ? `${stu.score}分` : '-', 8)}${padDisplay(submit, 18)}${done ? `${stu.use_time ?? '-'}分` : '-'}`;
    put(8 + i, line, active ? t.accent : done ? t.fg : t.muted, active);
    app.hits.push({ x, y: 8 + i, w: contentWidth, h: 1, action: 'push-student-row', data: idx });
  });
  if (!students.length) put(8, app.busy ? '正在读取结果…' : '该班级暂无学生数据', t.dim);
  put(height - 3, app.message, t.good);
  put(height - 2, view.kind === 'handout'
    ? '接口：/tea/test/v2/get_handout_cls/ · /tea/test/v2/handout/result/stu/'
    : '接口：/tea/test/teaching/object/class/list/ · /object/result/（object_type 6 智能推送）', t.muted);
  put(height - 1, `Coral ${app.theme} · 推送结果`, t.muted);
  drawAccountPicker(app, canvas, t, width);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

// 学生作答：q_list[].ask_list[] 展平后逐题列出题干、学生答案与正确答案。
function renderSmartPushStudent(app, canvas, t, x, width, height) {
  const view = app.smartPushStudent;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => {
    canvas.fill(x, y, width - x - 1, 1, t.bg);
    canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  };
  put(1, `5G 高效课堂 / 推送结果 / ${view.name} 作答`, t.accent, true);
  put(2, `共 ${view.rows.length} 问 · ↑↓ 逐题查看 · Esc 返回结果`, t.dim);
  const row = view.rows[view.index] || {};
  const question = row.question || {}, ask = row.ask || {};
  const qNo = `${question.q_no ?? view.index + 1}${(question.ask_list || []).length > 1 ? `（${ask.ask_no ?? row.askIndex + 1}）` : ''}`;
  put(4, `第 ${qNo} 题 【${question.q_type_name || '题型未标注'}】${question.category === 2 ? '（大题）' : ''}`, t.fg, true);
  put(5, `结果：${Number(ask.result) === 1 ? '正确' : Number(ask.result) === 2 ? '错误' : Number(ask.result) === 3 ? '半对' : '未判定'} · 批改：${({ 0: '待批改', 1: '批改中', 2: '已批改' })[Number(ask.correction_status)] || '-'} · 正确率 ${ask.rate ?? '-'}%`, t.dim);
  let y = 7;
  const line = (label, value, fg = t.fg) => {
    if (y >= height - 6) return;
    put(y, `${label}${value}`, fg);
    y += 1;
  };
  line('题干：', plainText(question.content || ask.content) || '—');
  const options = Array.isArray(ask.option_list) ? ask.option_list : (Array.isArray(question.option_list) ? question.option_list : []);
  if (options.length) {
    // 题型 2 的选项在题干内，题型 3 是判断题，网页只对选择题渲染 option_list。
    if (Number(ask.display) === 3) line('选项：', options.map(o => `${o.option}.${plainText(o.content)}`).join('   '));
    else line('选项：', options.map(o => `${o.option}.${clip(plainText(o.content), 14)}`).join('  '));
  }
  line('学生答案：', answerText(ask.answer), t.good);
  const right = Array.isArray(ask.rightAnswer) && ask.rightAnswer.length
    ? ask.rightAnswer
    : options.filter(o => Number(o.is_right) === 1).map(o => Number(ask.display) === 3 ? (o.option === 'A' ? '正确' : '错误') : o.option);
  line('正确答案：', answerText(right.length ? right : undefined), t.amber);
  if (ask.parse) line('解析：', plainText(ask.parse), t.dim);
  put(height - 4, '↑↓ 逐题 · Esc 返回 · 结果来自 /tea/test/teaching/object/stu/detail/', t.muted);
  put(height - 3, app.message, t.good);
  put(height - 2, '证据等级：静态前端证据，无真实抓包样本', t.muted);
  put(height - 1, `Coral ${app.theme} · 学生作答`, t.muted);
  drawAccountPicker(app, canvas, t, width);
  return canvas.output();
}

// 推送批改：网页 /correct_list?pageType=4 的只读视图，列出逐题逐问批改状态。
function renderSmartPushCorrection(app, canvas, t, x, width, height) {
  const view = app.smartPushCorrection;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => {
    canvas.fill(x, y, width - x - 1, 1, t.bg);
    canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  };
  put(1, `5G 高效课堂 / 个性推送批改`, t.accent, true);
  put(2, clip(`「${view.row.obj_name || view.row.id}」· ${app.pushTypeLabel(view.row.push_type)} · ${view.row.pushTime || ''} · Esc 返回`, contentWidth), t.dim);
  if (view.grading) return renderPushGrading(app, canvas, t, x, width, height, view, put);
  put(4, `题目 ${view.questions.length} 道 · 待批改 ${view.pending} 问 · 批改状态 ${view.data.correct_status ?? '-'}`, t.good);
  put(5, ' 题号    题型          批改进度      审核进度', t.muted);
  const visible = Math.max(1, height - 12);
  const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, view.questions.length - visible)));
  view.questions.slice(start, start + visible).forEach((q, i) => {
    const idx = start + i, active = idx === view.index;
    const ask = (q.ask_list || [])[0] || {};
    const correct = q.correct_info ? `${q.correct_info.complete_num ?? '-'}/${q.correct_info.all_num ?? '-'}` : '-';
    const review = q.review_info && Number(q.review_info.all_num) ? `${q.review_info.complete_num ?? '-'}/${q.review_info.all_num}` : '—';
    const status = ({ 0: '未批改', 1: '批改中', 2: '完成' })[Number(ask.correction_status)] || '-';
    put(6 + i, `${active ? '›' : ' '} 第${padDisplay(q.q_no ?? '-', 5)} ${padDisplay(q.q_type_name || ask.display_name || '-', 14)}${padDisplay(correct, 14)}${review}  ${status}`, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: 6 + i, w: contentWidth, h: 1, action: 'push-correct-row', data: idx });
  });
  if (!view.questions.length) put(6, app.busy ? '正在读取批改列表…' : '该推送暂无可批改题目', t.dim);
  put(height - 4, '↑↓ 逐题 · Enter 进入批改 · r 刷新 · Esc 返回', t.muted);
  put(height - 3, app.message, t.good);
  put(height - 2, '接口：/tea/test/v2/push/correct/list/?per_id=', t.muted);
  put(height - 1, `Coral ${app.theme} · 推送批改`, t.muted);
  drawAccountPicker(app, canvas, t, width);
  return canvas.output();
}

// 逐题批改：左侧学生列表（全部/未批/待审/已审），右侧题干、正确答案与学生作答。
function renderPushGrading(app, canvas, t, x, width, height, view, put) {
  const grading = view.grading;
  const contentWidth = canvas.width - x - 2;
  const tabs = ['全部', '未批', '待审', '已审'];
  let tabX = x;
  tabs.forEach((label, i) => {
    const shown = `[${label}]`;
    canvas.text(tabX, 4, shown, Number(grading.tab) === i ? t.accent : t.dim, null, Number(grading.tab) === i);
    app.hits.push({ x: tabX, y: 4, w: textWidth(shown), h: 1, action: 'push-grade-tab', data: i });
    tabX += textWidth(shown) + 2;
  });
  const question = grading.question;
  const ask = grading.ask;
  const list = app.pushGradingList(grading);
  const active = list[grading.index];
  // 左栏学生花名册，右栏题干与判定。
  const leftWidth = contentWidth >= 86 ? 30 : 22;
  const rightX = x + leftWidth + 2;
  const rightWidth = contentWidth - leftWidth - 2;
  put(6, `第${question.q_no ?? '-'}题【${question.q_type_name || ask.display_name || '-'}】${Number(question.ask_score) ? `满分 ${question.ask_score} 分` : '无分值 · 按百分比'} · 学生 ${list.length} 名`, t.fg, true);
  const rows = Math.max(1, height - 14);
  const start = Math.max(0, Math.min(grading.index - Math.floor(rows / 2), Math.max(0, list.length - rows)));
  list.slice(start, start + rows).forEach((stu, i) => {
    const idx = start + i, selected = idx === grading.index;
    const done = app.pushGraded(stu);
    const tag = stu.isSubmitting ? '存' : Number(stu.current_status) === 2 ? 'AI' : Number(stu.current_status) === 3 ? '审' : Number(stu.back_status) === 2 ? '补' : '';
    const line = `${selected ? '›' : ' '} ${padDisplay(stu.stu_name || String(stu.stu_id || ''), Math.max(8, leftWidth - 10))}${tag} ${done ? '已批' : '未批'}`;
    canvas.fill(x, 8 + i, leftWidth, 1, t.bg);
    canvas.text(x, 8 + i, clip(line, leftWidth), selected ? t.accent : done ? t.muted : t.fg, null, selected, leftWidth);
    app.hits.push({ x, y: 8 + i, w: leftWidth, h: 1, action: 'push-grade-row', data: idx });
  });
  if (!list.length) put(8, '该分组暂无学生', t.dim);
  // 右侧：题干、正确答案、学生答案、判定状态。
  let y = 8;
  const line = (label, value, fg = t.fg) => {
    if (y >= height - 6) return;
    canvas.fill(rightX, y, rightWidth, 1, t.bg);
    canvas.text(rightX, y, clip(`${label}${value}`, rightWidth), fg, null, false, rightWidth);
    y += 1;
  };
  line('题干：', plainText(ask.content || question.content) || '—');
  const options = Array.isArray(ask.option_list) ? ask.option_list : [];
  if (options.length) line('选项：', options.map(o => `${o.option}.${clip(plainText(o.content), 12)}`).join('  '));
  const right = Array.isArray(ask.rightAnswer) && ask.rightAnswer.length
    ? ask.rightAnswer
    : Array.isArray(ask.right_answer) && ask.right_answer.length
      ? ask.right_answer
      : options.filter(o => Number(o.is_right) === 1).map(o => o.option);
  line('正确答案：', answerText(right.length ? right : undefined), t.amber);
  if (ask.parse) line('解析：', plainText(ask.parse), t.dim);
  if (active) {
    line('当前学生：', active.stu_name || active.stu_id, t.accent);
    line('学生答案：', answerText(active.answer || active.user_answer || active.answer_new), t.good);
    const status = ({ 0: '未批改', 1: '批改中', 2: '已批改' })[Number(active.correct_status)] || '-';
    line('批改状态：', `${status} · 当前判定 ${({ 1: '答对', 2: '答错', 3: '半对' })[Number(active.result)] || '未判定'}`, t.dim);
  }
  if (grading.choosing) {
    const options2 = app.pushHalfOptions(question.ask_score);
    put(height - 6, options2.length
      ? `半对分值：${options2.join(' ')} · 输入 ${grading.score || '_'} 后 Enter · Esc 取消`
      : `半对正确率：1-99 · 输入 ${grading.score || '_'} 后 Enter · Esc 取消`, t.accent);
  } else {
    put(height - 6, '1 答对 · 2 答错 · 3 半对 · j/k 换学生 · Tab/[] 切分组 · Esc 返回题目', t.muted);
  }
  put(height - 5, app.pushGraded(active) ? '该学生已批改或待审核，不能重复批改' : (app.message || ''), app.pushGraded(active) ? t.amber : t.good);
  put(height - 4, '接口：/tea/test/v2/push/correct/question/ · /tea/test/v2/push/correct/submit/', t.muted);
  put(height - 3, '证据等级：静态前端证据，无真实抓包样本', t.muted);
  put(height - 2, '批改结果会写回学生推送，需按 y 逐人确认', t.muted);
  put(height - 1, `Coral ${app.theme} · 推送批改`, t.muted);
  drawConfirmDialog(app, canvas, t, width);
  drawAccountPicker(app, canvas, t, width);
  return canvas.output();
}

// ===== 学情分析（网页 AnalysisNew）=====
// 网页用 g2-pie / g2-column 画图；终端只展示同一数组的数值，空值显示 --，不补造数据。
function studyPercent(value, suffix = '%') {
  if (value === null || value === undefined || value === '' || Number.isNaN(Number(value))) return '--';
  return `${value}${suffix}`;
}

function studyRateColor(t, value) {
  if (value === null || value === undefined || value === '' || Number.isNaN(Number(value))) return t.muted;
  const rate = Number(value);
  return rate <= 60 ? 'fd4810' : rate <= 75 ? 'fe9000' : rate <= 90 ? 'acfc77' : '068e7c';
}

// 节点色块沿用网页 colorHndle：未练习灰、≤60 红、≤75 橙、≤90 绿、>90 青。
function studyAreaTag(area) {
  return { 1: '·', 2: '■', 3: '◆', 4: '▲', 5: '●' }[Number(area)] || '·';
}

function studyBar(value, total, width = 8) {
  const max = Math.max(1, ...total);
  const filled = Math.max(0, Math.min(width, Math.round((Number(value) || 0) / max * width)));
  return `${'█'.repeat(filled)}${'·'.repeat(width - filled)}`;
}

function studyChartRows(list, labelKey, valueKey) {
  const rows = Array.isArray(list) ? list : [];
  const totals = rows.map(item => Number(item[valueKey]) || 0);
  return rows.map(item => ({ label: item[labelKey] ?? item.name ?? item.item ?? '-', value: Number(item[valueKey]) || 0, bar: studyBar(item[valueKey], totals) }));
}

function renderStudy(app, canvas, t, x, width, height, tabBottom = 4) {
  const contentWidth = canvas.width - x - 2;
  const put = (y, text, fg = t.fg, bold = false) => canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  // 历年学情是学情页的子模式，覆盖层与页签都独立渲染。
  if (app.studyHistoryMode) return renderStudyHistory(app, canvas, t, x, width, height, tabBottom);
  if (app.legacyStudyScoreExportPathInput !== null) {
    put(1, '旧版成绩 / 导出 CSV', t.accent, true);
    put(3, '输入本地保存路径', t.dim);
    put(4, `${app.legacyStudyScoreExportPathInput}▏`, t.fg);
    put(6, 'Enter 导出当前成绩表 · UTF-8 CSV · 禁止覆盖', t.accent);
    put(height - 2, 'Esc 取消', t.muted);
    return canvas.output();
  }
  if (app.legacyStudyWorkExportPathInput !== null) {
    put(1, '旧版任务统计 / 导出 CSV', t.accent, true);
    put(3, '输入本地保存路径', t.dim);
    put(4, `${app.legacyStudyWorkExportPathInput}▏`, t.fg);
    put(6, 'Enter 导出当前筛选的学科任务明细 · UTF-8 CSV · 禁止覆盖', t.accent);
    put(height - 2, 'Esc 取消', t.muted);
    return canvas.output();
  }
  if (!app.accountPicker) {
    if (app.legacyStudyKnowledgeDetail) {
      const { point, data } = app.legacyStudyKnowledgeDetail;
      put(1, `旧版知识点详情 · ${point.name}`, t.accent, true);
      put(3, `年级平均得分率 ${data.gradeAvgScore}% · 年级人均题量 ${data.gradeAvgCount}`);
      const distribution = (data.sections || []).map(item => `${item.section}:${item.count}`).join(' · ');
      put(4, `得分率分布 ${distribution || '暂无'}`, t.dim);
      const available = Math.max(0, height - 9);
      data.students.slice(app.studyIndex, app.studyIndex + available).forEach((student, index) => {
        put(5 + index, `${student.stu_name} · ${student.grade_name} ${student.class_name} · 题${student.count} 对${student.right_count} 错${student.wrong_count} · 得分率${student.score}`);
      });
      put(height - 2, '旧版知识点学生明细 · ↑↓浏览 · b/Esc 返回知识点表', t.muted);
      return canvas.output();
    }
    if (app.studyFilters) return renderStudyFilters(app, canvas, t, x, width, height);
    if (app.studyChapterPicker) return renderStudyChapterPicker(app, canvas, t, x, width, height);
    if (app.studyStudentPicker) return renderStudyStudentPicker(app, canvas, t, x, width, height);
    if (app.legacyStudyGroupPicker) {
      put(1, '选择旧版学情小组（服务端返回项）', t.accent, true);
      const picker = app.legacyStudyGroupPicker;
      picker.groups.slice(0, Math.max(1, height - 5)).forEach((group, index) => {
        const selected = index === picker.index;
        put(3 + index, `${selected ? '› ' : '  '}${group.group_name || group.name || `小组 ${group.id}`} · ${group.class_name || group.class_id} · type=${group.type}`, selected ? t.accent : t.fg);
        app.hits.push({ x, y: 3 + index, w: contentWidth, h: 1, action: 'study-legacy-group-row', data: index });
      });
      put(height - 2, '↑↓/jk 移动 · Enter 查询 · Esc 取消', t.muted);
      return canvas.output();
    }
    if (app.legacyStudyScoreClass) {
      const { row, detail } = app.legacyStudyScoreClass;
      put(1, `旧版班级成绩详情 · ${row.class_name}`, t.accent, true);
      if (app.legacyStudyScoreStudent) {
        const { student, data } = app.legacyStudyScoreStudent;
        put(3, `${student.stu_name} · 个人成绩单（${data.scores.length} 条）`, t.accent);
        data.scores.slice(app.studyIndex, app.studyIndex + Math.max(0, height - 8)).forEach((score, index) => put(4 + index, `${score.object_time || ''} ${score.object_name} · ${score.object_display || ''} · 成绩 ${score.score} · 排名 ${score.sequence ?? '--'} · 均分 ${score.avg_score ?? '--'}`, t.fg));
        put(height - 2, '只读学生成绩单 · b/Esc 返回班级详情', t.muted);
        return canvas.output();
      }
      if (app.legacyStudyScoreDistribution) {
        const { test, sections } = app.legacyStudyScoreDistribution;
        put(3, `${test.object_name || test.subject_name || ''} · 成绩区间人数（${sections.length} 项）`, t.accent);
        sections.slice(app.studyIndex, app.studyIndex + Math.max(0, height - 8)).forEach((section, index) => put(4 + index, `${section.section} 分 · ${section.count} 人`, t.fg));
        put(height - 2, '只读成绩分布 · b/Esc 返回班级详情', t.muted);
        return canvas.output();
      }
      let line = 3;
      if (app.legacyStudyScoreClass.mode === 'subjects') {
        put(line++, `学科任务成绩（${detail.subjects.length} 项）`, t.accent);
        for (const [index, item] of detail.subjects.slice(app.studyIndex, app.studyIndex + Math.max(0, height - 7)).entries()) {
          const selected = index + app.studyIndex === app.studyIndex;
          put(line++, `${selected ? '› ' : '  '}${item.object_time || ''} ${item.subject_name || ''} ${item.object_name} · ${item.object_display || ''} · 平均 ${item.avg_score} · ${item.count} 人`, selected ? t.accent : t.fg);
        }
      } else {
        put(line++, `学生综合成绩（${detail.students.length} 人）`, t.accent);
        for (const [index, student] of detail.students.slice(app.studyIndex, app.studyIndex + Math.max(0, height - line - 4)).entries()) {
          const scores = student.score_list.map((score, index) => `${detail.subjectList[index]?.name || `科${index + 1}`} ${score.score}(${score.sequence})`).join(' · ');
          const selected = index === 0;
          put(line++, `${selected ? '› ' : '  '}${student.stu_name} · ${scores} · 综合 ${student.sum_score}`, selected ? t.accent : t.fg);
        }
      }
      put(height - 2, app.legacyStudyScoreClass.mode === 'subjects' ? '↑↓选择任务 · Enter 看区间 · t切学生 · e导出学科任务CSV · b返回' : '↑↓选择学生 · Enter个人成绩 · t切任务 · e导出全班CSV · b返回', t.muted);
      return canvas.output();
    }
    if (app.studyKnowledgeDetail) return renderStudyPointDetail(app, canvas, t, x, width, height);
    if (app.studyScoreObject) return renderStudyScoreObject(app, canvas, t, x, width, height);
    if (app.studyScoreStudent) return renderStudyScoreStudent(app, canvas, t, x, width, height);
    if (app.studyScoreClass) return renderStudyScoreClass(app, canvas, t, x, width, height);
    if (app.studyWorkDetail) return renderStudyWorkDetail(app, canvas, t, x, width, height);
  }
  const viewsTop = tabBottom + 1;
  const views = [['graph', '1 目标图谱'], ['kgraph', '2 知识图谱'], ['knowledge', '3 知识点'], ['score', '4 成绩表'], ['work', '5 任务统计'], ['legacy-student', '6 旧版学生'], ['legacy-group', '7 旧版小组'], ['legacy-knowledge-graph', '8 旧版图谱'], ['legacy-knowledge-list', '9 旧版知识点'], ['legacy-score', '0 旧版成绩'], ['legacy-work', 'v 旧版任务']];
  let tabX = x;
  views.forEach(([id, label]) => {
    canvas.text(tabX, viewsTop, label, id === app.studyView ? t.accent : t.dim, null, id === app.studyView, contentWidth - (tabX - x));
    app.hits.push({ x: tabX, y: viewsTop, w: textWidth(label), h: 1, action: 'study-view', data: id });
    tabX += textWidth(label) + 2;
  });
  const infoTop = viewsTop + 1;
  const f = app.features || {};
  const gradeName = app.studyGradeOptions().find(item => item.id === Number(app.studyGradeId))?.name || '全部年级';
  const classNames = (f.studyClasses || []).filter(cls => app.studyClassIds.map(Number).includes(Number(cls.class_id)))
    .map(cls => cls.class_name).filter(Boolean).join('、') || '未选班级';
  const subjectName = app.studySubjectOptions().find(item => item.id === Number(app.studySubjectId))?.name || '全部学科';
  const bookName = (f.studyBooks || []).find(book => Number(book.id) === Number(app.studyBookId))?.book_name || '未选教材';
  const { beginDate, endDate } = app.studyRangeDates();
  const who = app.studyStudent ? `${app.studyStudent.name}（单人）` : '全班';
  const isLegacy = ['legacy-student', 'legacy-group', 'legacy-knowledge-graph', 'legacy-knowledge-list', 'legacy-score', 'legacy-work'].includes(app.studyView);
  const legacyDates = isLegacy && app.studyBegin && app.studyEnd ? `${app.studyBegin}~${app.studyEnd}` : isLegacy ? '近7日' : `${app.studyBegin || beginDate}~${app.studyEnd || endDate}`;
  put(infoTop, `${gradeName} · ${classNames} · ${subjectName} · ${legacyDates} · ${who}`, t.dim);
  const degreeName = { 0: '全部', 1: '一颗星', 2: '二颗星', 3: '三颗星', 4: '四颗星', 5: '五颗星' }[Number(app.studyDegree)] || '全部';
  put(infoTop + 1, `教材 ${bookName}${app.studyChapterName ? ` / ${app.studyChapterName}` : ''} · 难度 ${degreeName} · 类型 ${app.studyTypes.map(id => app.studyTypeLabel(id)).join('、') || '未选'}`, t.muted);
  const top = infoTop + 2;
  let rows = 0;
  if (app.studyView === 'legacy-knowledge-list' && app.legacyStudyKnowledgeDetail) {
    const { point, data } = app.legacyStudyKnowledgeDetail;
    put(1, `旧版知识点详情 · ${point.name}`, t.accent, true);
    put(3, `年级平均得分率 ${data.gradeAvgScore}% · 年级人均题量 ${data.gradeAvgCount}`);
    const distribution = (data.sections || []).map(item => `${item.section}:${item.count}`).join(' · ');
    put(4, `得分率区间/人数 ${distribution || '暂无'}`, t.dim);
    const students = data.students || [];
    students.slice(app.studyIndex, app.studyIndex + Math.max(0, height - top - 6)).forEach((student, index) => {
      put(top + index, `${student.stu_name} · ${student.grade_name} ${student.class_name} · 题${student.count} 对${student.right_count} 错${student.wrong_count} · 得分率${student.score}`);
    });
    rows = students.length;
  } else if (app.studyView === 'legacy-score') {
    const data = app.legacyStudyScore;
    const available = Math.max(0, height - top - 6);
    const classes = data?.classes || [];
    classes.slice(app.studyIndex, app.studyIndex + available).forEach((row, index) => {
      const scores = row.score_list.map((score, subjectIndex) => `${data.subjects[subjectIndex]?.name || `科${subjectIndex + 1}`} ${score.score}`).join(' · ');
      put(top + index, `${row.class_name} · ${scores}`, t.fg);
    });
    rows = classes.length;
  } else if (app.studyView === 'legacy-work') {
    const data = app.legacyStudyWork || {};
    if (app.legacyStudyWorkMode === 'detail' && app.legacyStudyWorkDetail) {
      const detail = app.legacyStudyWorkDetail;
      const detailRows = detail.subjects || [];
      detailRows.slice(app.studyIndex, app.studyIndex + Math.max(0, height - top - 6)).forEach((row, offset) => {
        const types = (detail.types || []).map((type, index) => {
          const cell = row.extend_object_list[index];
          return `${type}:${cell && typeof cell === 'object' ? cell.count ?? '--' : cell ?? '--'}`;
        }).join(' ');
        put(top + offset, `${row.subject_name} · ${row.total_work_count}次 · ${types} · 完成${row.finish_work_percent}% · 题${row.total_ask_count} · 得分${row.right_percent}% · 主观${row.correct_count} · 阅卷${row.correct_percent}% · 师阅${row.teacher_correct_percent}%`);
      });
      rows = detailRows.length;
    } else {
      const entries = [
        ['任务', data.total_work_count, '次'], ['日均任务', data.avg_work_count, '次'], ['完成率', data.finish_work_percent, '%'],
        ['习题量', data.total_ask_count, '道'], ['日均习题', data.avg_ask_count, '道'], ['得分率', data.right_percent, '%'],
        ['主观题', data.correct_count, '道'], ['阅卷率', data.correct_percent, '%'], ['师阅率', data.teacher_correct_percent, '%'],
      ];
      entries.forEach(([label, value, unit], index) => put(top + index, `${label}：${value ?? '--'}${unit}`));
      [['任务量按天', data.day_count_list], ['任务类型占比', data.type_count_list], ['学科占比', data.subject_count_list], ['班级占比', data.class_count_list]].forEach(([label, items], index) => {
        const summary = (items || []).slice(0, 3).map(item => `${item.name || item.date || item.label || '--'} ${item.count ?? item.value ?? '--'}`).join(' · ');
        put(top + 9 + index, `${label}：${summary || '暂无'}`);
      });
      rows = 1;
    }
  } else if (app.studyView === 'legacy-knowledge-list') {
    const data = app.legacyStudyKnowledgeList;
    const available = Math.max(0, height - top - 6);
    const points = data?.points || [];
    points.slice(app.studyIndex, app.studyIndex + available).forEach(point => {
      const scores = (point.score_list || []).map((score, index) => `${data.classes[index]?.name || `班${index + 1}`} ${studyPercent(score.score)}`).join(' · ');
      put(top + points.indexOf(point) - app.studyIndex, `${point.name} · ${scores}`, t.fg);
    });
    rows = points.length;
  } else if (app.studyView === 'legacy-knowledge-graph') {
    const data = app.legacyStudyKnowledgeGraph;
    let row = top;
    if (data) {
      const summary = data.summary;
      put(row++, `旧版班级均分率 ${studyPercent(summary.class_avg_score)} · 班级人均题量 ${studyPercent(summary.class_avg_count, '')}`, t.accent);
      put(row++, `年级均分率 ${studyPercent(summary.grade_avg_score)} · 年级人均题量 ${studyPercent(summary.grade_avg_count, '')}`, t.accent);
      for (const [label, items] of [['优势', data.good], ['待提升', data.bad]]) {
        put(row++, `${label}知识点（${items.length}）`, t.accent, true);
        for (const item of items.slice(0, 2)) put(row++, `${item.name} · ${studyPercent(item.score)}`, t.dim);
      }
      put(row++, `知识树：${data.tree.length} 个一级节点 · 教材 ${data.book.name || data.book.label || app.studyBookId}`, t.dim);
      const available = Math.max(0, height - row - 6);
      const nodes = app.legacyStudyKnowledgeRows();
      nodes.slice(app.studyIndex, app.studyIndex + available).forEach(({ node, depth }) => put(row++, `${'  '.repeat(Math.min(depth, 8))}${node.name || node.label || node.id} · 题量 ${node.count ?? '--'} · 得分率 ${studyPercent(node.score)}`, t.fg));
      rows = data.tree.length + 1;
    }
  } else if (isLegacy) {
    const series = app.studyView === 'legacy-student' ? app.legacyStudyStudent : app.legacyStudyGroup?.series;
    const lines = series ? [
      ['count', '题量序列', 'count'], ['score', '得分序列', 'score'], ['right', '正确率序列', 'right'],
    ] : [];
    let row = top;
    const seriesHeight = Math.max(1, Math.floor((height - top - 6) / 3));
    for (const [key, label, metric] of lines) {
      put(row++, `${label}（${series[key].length} 条）`, t.accent, true);
      for (const item of series[key].slice(0, seriesHeight - 1)) put(row++, `${item.cell} · ${item.stu_name || item.group_name || (app.studyView === 'legacy-student' ? app.studyStudent?.name : app.legacyStudyGroup?.group_name) || ''} · ${item[metric]}`);
      row = top + (lines.indexOf(lines.find(line => line[0] === key)) + 1) * seriesHeight;
    }
    rows = series ? 1 : 0;
  } else if (app.studyView === 'graph' || app.studyView === 'kgraph') rows = renderStudyGraphList(app, canvas, t, x, contentWidth, height, top);
  else if (app.studyView === 'knowledge') rows = renderStudyKnowledgeList(app, canvas, t, x, contentWidth, height, top);
  else if (app.studyView === 'score') rows = renderStudyScoreTable(app, canvas, t, x, contentWidth, height, top);
  else rows = renderStudyWorkOverview(app, canvas, t, x, contentWidth, height, top);
  if (!rows) put(top, app.busy ? '正在读取…' : '暂无数据。F 调整筛选，r 重试。', t.dim);
  put(height - 4, app.studyView === 'legacy-score' ? 'Enter 班级详情 · ↑↓选择 · b/Esc 返回 · r 刷新' : '1-9/0/v 切换视图 · F 筛选 · c 章节 · s 选学生 · g选小组 · D日期 · r刷新 · H历年 · Esc返回', t.muted);
  put(height - 3, app.message, t.good);
  put(height - 2, app.studyView === 'legacy-student' ? '旧版学生趋势：POST /tea/study/stu/ · format=day · 只读' : app.studyView === 'legacy-group' ? '旧版小组趋势：POST /tea/study/group/ · format=day · 只读' : app.studyView === 'legacy-knowledge-graph' ? '旧版知识图谱：POST /tea/study/knowledge/graph/ · 只读' : app.studyView === 'legacy-knowledge-list' ? '旧版知识点得分率：POST /tea/study/knowledge/list/ · 只读' : app.studyView === 'legacy-score' ? '旧版成绩表：POST /tea/study/score/list/ · 只读' : '学情数据来自 /tea/study/new/*（静态前端证据，无真实抓包样本）', t.muted);
  put(height - 1, `Coral ${app.theme} · 学情分析 · U 切换账号`, t.muted);
  drawAccountPicker(app, canvas, t, width);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

function renderStudyGraphList(app, canvas, t, x, contentWidth, height, top) {
  const data = app.studyView === 'kgraph' ? app.studyKGraph : app.studyGraph;
  const nodes = app.studyNodes();
  const book = data?.book || {};
  const summary = data?.summary || {};
  canvas.text(x, top, clip(`概述：《${book.name || '未指定教材'}》 综合得分率 ${studyPercent(book.score)} · 答题量 ${book.count ?? '--'} 道`, contentWidth), t.fg, null, true, contentWidth);
  canvas.text(x, top + 1, clip(`年级平均得分率 ${studyPercent(summary.grade_avg_score)} · 人均题量 ${summary.grade_avg_count ?? '--'} 道 · 班级平均 ${studyPercent(summary.class_avg_score)}`, contentWidth), t.dim, null, false, contentWidth);
  const good = (data?.good || []).slice(0, 3).map(item => `${item.name} ${studyPercent(item.score)}`).join('  ') || '--';
  const bad = (data?.bad || []).slice(0, 3).map(item => `${item.name} ${studyPercent(item.score)}`).join('  ') || '--';
  canvas.text(x, top + 2, clip(`优势：${good}`, contentWidth), t.good, null, false, contentWidth);
  canvas.text(x, top + 3, clip(`劣势：${bad}`, contentWidth), t.accent, null, false, contentWidth);
  canvas.text(x, top + 4, '色标：■ ≤60%  ◆ 60~75%  ▲ 75~90%  ● >90%  · 未练习', t.muted);
  const listTop = top + 6, bottom = height - 5;
  const visible = Math.max(1, bottom - listTop);
  const start = Math.max(0, Math.min(app.studyIndex - Math.floor(visible / 2), Math.max(0, nodes.length - visible)));
  nodes.slice(start, start + visible).forEach((entry, i) => {
    const idx = start + i, node = entry.node, active = idx === app.studyIndex;
    const indent = '  '.repeat(Math.max(0, entry.depth));
    const score = node.score === '' || node.score === null || node.score === undefined ? '--' : `${node.score}%`;
    const line = `${active ? '›' : ' '} ${indent}${studyAreaTag(node.area)} ${node.name || '未命名'}  ${score}${node.count !== undefined ? `  ${node.count}题` : ''}`;
    canvas.text(x, listTop + i, clip(line, contentWidth), active ? t.accent : studyRateColor(t, node.score), null, active, contentWidth);
    app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'study-row', data: idx });
  });
  if (nodes.length) canvas.text(x, height - 5, clip(`节点 ${nodes.length} 个 · 仅已练习的叶子知识点可 Enter 查看详情`, contentWidth), t.muted);
  return nodes.length;
}

function renderStudyKnowledgeList(app, canvas, t, x, contentWidth, height, top) {
  const knowledge = app.studyKnowledge || {};
  const classes = knowledge.classes || [];
  const points = knowledge.points || [];
  const classHeader = classes.map(cls => clip(cls.name || `班级 ${cls.class_id}`, 8).padEnd(9)).join('');
  canvas.text(x, top, clip(`知识点${''.padEnd(18)}${classHeader}`, contentWidth), t.muted);
  const listTop = top + 1, bottom = height - 5;
  const visible = Math.max(1, bottom - listTop);
  const start = Math.max(0, Math.min(app.studyIndex - Math.floor(visible / 2), Math.max(0, points.length - visible)));
  points.slice(start, start + visible).forEach((row, i) => {
    const idx = start + i, active = idx === app.studyIndex;
    const indent = '  '.repeat(Math.max(0, Number(row.level) - 1));
    const scores = (row.score_list || []).map(cell => clip(studyPercent(cell?.score), 8).padEnd(9)).join('');
    const tail = classes.length ? scores : studyPercent((row.score_list || []).at(-1)?.score);
    const line = `${active ? '›' : ' '} ${indent}${clip(row.name || '未命名', 30).padEnd(20)}${tail}`;
    canvas.text(x, listTop + i, clip(line, contentWidth), active ? t.accent : t.fg, null, active, contentWidth);
    app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'study-row', data: idx });
  });
  if (points.length) canvas.text(x, height - 5, clip(`知识点 ${points.length} 项 · 叶子知识点按 Enter 查看学生/试题明细`, contentWidth), t.muted);
  return points.length;
}

function renderStudyScoreTable(app, canvas, t, x, contentWidth, height, top) {
  const data = app.studyScore || {};
  const subjects = data.subjects || [];
  const classes = data.classes || [];
  const header = subjects.map(subject => clip(subject.name || '学科', 8).padEnd(9)).join('');
  canvas.text(x, top, clip(`班级${''.padEnd(16)}${header}`, contentWidth), t.muted);
  const listTop = top + 1, bottom = height - 5;
  const visible = Math.max(1, bottom - listTop);
  const start = Math.max(0, Math.min(app.studyIndex - Math.floor(visible / 2), Math.max(0, classes.length - visible)));
  classes.slice(start, start + visible).forEach((row, i) => {
    const idx = start + i, active = idx === app.studyIndex;
    const scores = subjects.map((subject, si) => {
      const cell = (row.score_list || [])[si];
      return clip(studyPercent(cell?.score), 8).padEnd(9);
    }).join('');
    const line = `${active ? '›' : ' '} ${clip(row.class_name || `班级 ${row.class_id}`, 16).padEnd(18)}${scores}`;
    canvas.text(x, listTop + i, clip(line, contentWidth), active ? t.accent : t.fg, null, active, contentWidth);
    app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'study-row', data: idx });
  });
  if (classes.length) canvas.text(x, height - 5, clip(`班级 ${classes.length} 个 · 空格值对应网页 formatPercent 的 / · Enter 查看班级成绩`, contentWidth), t.muted);
  return classes.length;
}

function renderStudyWorkOverview(app, canvas, t, x, contentWidth, height, top) {
  const data = app.studyWork || {};
  const detail = app.studyWorkDetail;
  if (detail) return renderStudyWorkTable(app, canvas, t, x, contentWidth, height, top);
  canvas.text(x, top, clip(`主旨数据：任务 ${data.totalWork ?? 0} 次（日均 ${data.avgWork ?? 0}）· 完成率 ${studyPercent(data.finishPercent)} · 总题量 ${data.totalAsk ?? 0} 道`, contentWidth), t.fg, null, true, contentWidth);
  canvas.text(x, top + 1, clip(`得分率 ${studyPercent(data.rightPercent)} · 主观题 ${data.correctCount ?? 0} 道 · 师阅率 ${studyPercent(data.teacherCorrectPercent)}`, contentWidth), t.dim, null, false, contentWidth);
  let y = top + 3;
  const section = (title, list, labelKey, valueKey) => {
    const rows = studyChartRows(list, labelKey, valueKey).slice(0, 8);
    canvas.text(x, y, clip(`${title}（${rows.length}）`, contentWidth), t.accent, null, true);
    y += 1;
    if (!rows.length) { canvas.text(x, y, '暂无数据', t.muted); y += 1; return; }
    rows.forEach(row => { canvas.text(x, y, clip(`  ${clip(row.label, 10).padEnd(12)}${row.bar} ${row.value}`, contentWidth), t.dim); y += 1; });
    y += 1;
  };
  const half = Math.floor((height - 5 - y) / 2);
  section('任务量（按天）', data.days, 'date', 'count');
  section('任务类型占比', data.types, 'name', 'count');
  if (y < height - 5 && half > 4) section('学科占比', data.subjects, 'name', 'count');
  if (y < height - 5 && half > 4) section('班级占比', data.classes, 'name', 'count');
  canvas.text(x, height - 5, clip('Enter/d 查看学科任务明细（含完成率/得分率/阅卷率）', contentWidth), t.muted);
  return 1;
}

function renderStudyWorkTable(app, canvas, t, x, contentWidth, height, top) {
  const detail = app.studyWorkDetail;
  const types = detail.types || [];
  const rows = detail.subjects || [];

  canvas.text(x, top, clip(`学科   任务数 ${types.map(label => clip(label, 6).padEnd(7)).join('')}完成率 习题量 得分率 主观题 阅卷率 师阅率`, contentWidth), t.muted);
  const listTop = top + 1, bottom = height - 5;
  const visible = Math.max(1, bottom - listTop);
  const start = Math.max(0, Math.min(app.studyIndex - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
  rows.slice(start, start + visible).forEach((row, i) => {
    const idx = start + i, active = idx === app.studyIndex;
    const extend = types.map((label, ti) => {
      const cell = Array.isArray(row.extend_object_list) ? row.extend_object_list[ti] : null;
      const value = cell && typeof cell === 'object' ? cell.count : cell;
      return clip(value === undefined || value === null ? '--' : String(value), 6).padEnd(7);
    }).join('');
    const line = `${active ? '›' : ' '} ${clip(row.subject_name || '学科', 8).padEnd(8)} ${String(row.total_work_count ?? 0).padEnd(6)} ${extend}${clip(studyPercent(row.finish_work_percent), 6).padEnd(7)}${String(row.total_ask_count ?? 0).padEnd(7)}${clip(studyPercent(row.right_percent), 6).padEnd(7)}${String(row.correct_count ?? 0).padEnd(7)}${clip(studyPercent(row.correct_percent), 6).padEnd(7)}${studyPercent(row.teacher_correct_percent)}`;
    canvas.text(x, listTop + i, clip(line, contentWidth), active ? t.accent : t.fg, null, active, contentWidth);
    app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'study-row', data: idx });
  });
  if (rows.length) canvas.text(x, height - 5, clip(`学科 ${rows.length} 个 · e 导出 CSV · Esc 返回任务统计概览`, contentWidth), t.muted);
  return rows.length;
}

function renderStudyFilters(app, canvas, t, x, width, height) {
  const picker = app.studyFilters;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => { canvas.fill(x, y, width - x - 1, 1, t.bg); canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth); };
  put(4, '学情分析 / 筛选', t.accent, true);
  put(5, '网页 AnalysisNew 筛选：年级、班级（可多选）、学科、教材、难度、时间、任务类型', t.muted);
  let cursor = 7;
  picker.fields.forEach((field, fieldIdx) => {
    const active = fieldIdx === picker.fieldIndex;
    const chosen = { grade: picker.gradeId, class: picker.classIds, subject: picker.subjectId, book: picker.bookId, degree: picker.degree, range: picker.range, types: picker.types }[field.field];
    const current = field.multi
      ? (field.field === 'class' ? `${chosen.length} 个班级` : `${chosen.length} 类`)
      : field.options.find(option => String(option.id) === String(chosen ?? ''))?.name || '未选';
    put(cursor, `${active ? '›' : ' '} ${field.label}：${current}`, active ? t.accent : t.fg, active);
    cursor += 1;
    if (active) {
      const visible = Math.max(1, Math.min(field.options.length, height - cursor - 6));
      const start = Math.max(0, Math.min(picker.cursor - Math.floor(visible / 2), field.options.length - visible));
      field.options.slice(start, start + visible).forEach((option, i) => {
        const idx = start + i;
        const selected = field.multi ? chosen.includes(option.id) : String(option.id) === String(chosen ?? '');
        const mark = field.multi ? (selected ? '[x]' : '[ ]') : (selected ? '●' : '○');
        put(cursor + i, `${idx === picker.cursor ? '›' : ' '} ${mark} ${option.name}`, idx === picker.cursor ? t.accent : selected ? t.good : t.dim);
      });
      cursor += visible;
    }
  });
  put(height - 3, 'Tab/←→ 切字段 · ↑↓ 选选项 · 空格 选中/多选 · a 全选班级 · Enter 应用 · Esc 取消', t.muted);
  put(height - 2, app.message, t.good);
  return canvas.output();
}

function renderStudyChapterPicker(app, canvas, t, x, width, height) {
  const picker = app.studyChapterPicker;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => { canvas.fill(x, y, width - x - 1, 1, t.bg); canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth); };
  put(4, '学情分析 / 选择教材章节', t.accent, true);
  put(5, `共 ${picker.items.length} 项 · ↑↓ 移动 · Enter 应用 · Esc 取消`, t.dim);
  const top = 7, visible = Math.max(1, height - 10);
  const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.items.length - visible)));
  picker.items.slice(start, start + visible).forEach((item, i) => {
    const idx = start + i, active = idx === picker.index;
    put(top + i, `${active ? '›' : ' '} ${'  '.repeat(Math.max(0, item.depth))}${item.name}${item.id ? ` (#${item.id})` : ''}`, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: top + i, w: contentWidth, h: 1, action: 'study-chapter-row', data: idx });
  });
  put(height - 2, app.message, t.good);
  return canvas.output();
}

function renderStudyStudentPicker(app, canvas, t, x, width, height) {
  const picker = app.studyStudentPicker;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => { canvas.fill(x, y, width - x - 1, 1, t.bg); canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth); };
  put(4, '学情分析 / 选择学生', t.accent, true);
  put(5, `${picker.students.length} 人 · ↑↓ 移动 · Enter 查看单人 · f 特别关注 · Esc 取消`, t.dim);
  const top = 7, visible = Math.max(1, height - 10);
  const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.students.length - visible)));
  let lastClass = '';
  picker.students.slice(start, start + visible).forEach((stu, i) => {
    const idx = start + i, active = idx === picker.index;
    const followed = picker.follow.has(`${stu.class_id}:${stu.stu_id}`);
    const prefix = stu.class_name !== lastClass ? `${stu.class_name} ` : '';
    put(top + i, `${active ? '›' : ' '} ${prefix}${stu.stu_name}${followed ? '  ★关注' : ''}`, active ? t.accent : followed ? t.amber : t.fg, active);
    app.hits.push({ x, y: top + i, w: contentWidth, h: 1, action: 'study-student-row', data: idx });
  });
  put(height - 2, app.message, t.good);
  return canvas.output();
}

function renderStudyPointDetail(app, canvas, t, x, width, height) {
  const view = app.studyKnowledgeDetail;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => { canvas.fill(x, y, width - x - 1, 1, t.bg); canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth); };
  put(4, `知识点：${view.name}（得分率 ${studyPercent(view.score)}）`, t.accent, true);
  put(5, `年级平均 ${view.detail.gradeAvgScore ?? '--'} 分 · 人均题量 ${view.detail.gradeAvgCount ?? '--'} 道 · a/Tab 切换 学生/试题 · Esc 返回`, t.dim);
  put(6, `${view.tab === 'students' ? '›按学生查看' : ' 按学生查看'}   ${view.tab === 'questions' ? '›按试题查看' : ' 按试题查看'}`, t.dim);
  const top = 8, bottom = height - 4;
  if (view.tab === 'students') {
    const students = view.detail.students || [];
    const listTop = top + 1;
    put(top, `学生                班级        题量  答对  半对  答错  得分率`, t.muted);
    const visible = Math.max(1, bottom - listTop);
    const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, students.length - visible)));
    students.slice(start, start + visible).forEach((stu, i) => {
      const idx = start + i, active = idx === view.index;
      const line = `${active ? '›' : ' '} ${clip(stu.stu_name || '', 16).padEnd(18)}${clip(stu.class_name || '', 10).padEnd(10)}${String(stu.count ?? 0).padEnd(6)}${String(stu.right_count ?? 0).padEnd(6)}${String(stu.half_count ?? 0).padEnd(6)}${String(stu.wrong_count ?? 0).padEnd(6)}${studyPercent(stu.score)}`;
      put(listTop + i, line, active ? t.accent : studyRateColor(t, stu.score), active);
      app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'study-detail-row', data: idx });
    });
    if (!students.length) put(listTop, '暂无学生数据', t.muted);
  } else {
    const questions = view.questions || [];
    const listTop = top + 1;
    put(top, `试题                       上传人     答题数  得分率`, t.muted);
    const visible = Math.max(1, bottom - listTop);
    const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, questions.length - visible)));
    questions.slice(start, start + visible).forEach((q, i) => {
      const idx = start + i, active = idx === view.index;
      const line = `${active ? '›' : ' '} ${clip(q.content || q.q_id || '', 26).padEnd(26)}${clip(q.add_user || '-', 10).padEnd(10)}${String(q.q_num ?? 0).padEnd(8)}${studyPercent(q.rate)}`;
      put(listTop + i, line, active ? t.accent : studyRateColor(t, q.rate), active);
      app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'study-detail-row', data: idx });
    });
    if (!questions.length) put(listTop, '暂无试题数据', t.muted);
  }
  put(height - 2, app.message, t.good);
  return canvas.output();
}

function renderStudyScoreClass(app, canvas, t, x, width, height) {
  const view = app.studyScoreClass;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => { canvas.fill(x, y, width - x - 1, 1, t.bg); canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth); };
  put(4, `${view.row.class_name || '班级'}成绩 · Tab/a 切换 按学科/按学生 · Enter 下钻 · Esc 返回成绩表`, t.accent, true);
  put(5, `${view.tab === 'subject' ? '›按学科查看' : ' 按学科查看'}   ${view.tab === 'student' ? '›按学生查看' : ' 按学生查看'}`, t.dim);
  const top = 7, bottom = height - 4;
  if (view.tab === 'subject') {
    put(top, '时间        标题                   类型     提交人数  平均分', t.muted);
    const rows = view.tasks || [];
    const listTop = top + 1, visible = Math.max(1, bottom - listTop);
    const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
    rows.slice(start, start + visible).forEach((row, i) => {
      const idx = start + i, active = idx === view.index;
      const line = `${active ? '›' : ' '} ${clip(row.object_time || '-', 12).padEnd(12)}${clip(row.object_name || '-', 22).padEnd(23)}${clip(row.object_display || '-', 8).padEnd(9)}${String(row.count ?? 0).padEnd(9)}${row.avg_score ?? '-'}`;
      put(listTop + i, line, active ? t.accent : t.fg, active);
      app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'study-score-row', data: idx });
    });
    if (!rows.length) put(listTop, '暂无任务成绩', t.muted);
  } else {
    const subjects = view.subjects || [];
    const header = subjects.map(subject => clip(subject.name || '', 6).padEnd(8)).join('');
    put(top, `学生${''.padEnd(14)}${header}综合`, t.muted);
    const rows = view.students || [];
    const listTop = top + 1, visible = Math.max(1, bottom - listTop);
    const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
    rows.slice(start, start + visible).forEach((row, i) => {
      const idx = start + i, active = idx === view.index;
      const scores = (row.score_list || []).map(cell => clip(cell?.score ?? '-', 6).padEnd(8)).join('');
      const line = `${active ? '›' : ' '} ${clip(row.stu_name || '', 14).padEnd(15)}${scores}${row.sum_score ?? '-'}`;
      put(listTop + i, line, active ? t.accent : t.fg, active);
      app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'study-score-row', data: idx });
    });
    if (!rows.length) put(listTop, '暂无学生成绩', t.muted);
  }
  put(height - 2, app.message, t.good);
  return canvas.output();
}

function renderStudyScoreObject(app, canvas, t, x, width, height) {
  const view = app.studyScoreObject;
  const test = view.test;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => { canvas.fill(x, y, width - x - 1, 1, t.bg); canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth); };
  put(4, `任务成绩 · ${test.object_name || test.object_id} · ${test.class_name || view.class?.class_name || ''}`, t.accent, true);
  const sections = (view.detail.sections || []).map(sec => `${sec.section || '-'} ${sec.count ?? 0}人`).join('  ');
  put(5, clip(`班级平均 ${test.avg_score ?? '-'} 分 · 分段：${sections || '暂无分布'}`, contentWidth), t.dim);
  put(7, '姓名                      成绩   排名', t.muted);
  const rows = view.detail.students || [];
  const listTop = 8, bottom = height - 4;
  const visible = Math.max(1, bottom - listTop);
  const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
  rows.slice(start, start + visible).forEach((stu, i) => {
    const idx = start + i, active = idx === view.index;
    put(listTop + i, `${active ? '›' : ' '} ${clip(stu.stu_name || '', 22).padEnd(24)}${String(stu.score ?? '-').padEnd(7)}${stu.sequence ?? '-'}`, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'study-score-row', data: idx });
  });
  if (!rows.length) put(listTop, '暂无作答记录', t.muted);
  put(height - 2, app.message, t.good);
  return canvas.output();
}

function renderStudyScoreStudent(app, canvas, t, x, width, height) {
  const view = app.studyScoreStudent;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => { canvas.fill(x, y, width - x - 1, 1, t.bg); canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth); };
  put(4, `${view.row.stu_name || '学生'}的成绩单`, t.accent, true);
  put(5, '↑↓ 浏览 · Esc 返回班级成绩', t.dim);
  put(7, '时间        标题                   类型     成绩  排名  平均', t.muted);
  const rows = view.entries || [];
  const listTop = 8, bottom = height - 4;
  const visible = Math.max(1, bottom - listTop);
  const start = Math.max(0, Math.min(view.index - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
  rows.slice(start, start + visible).forEach((row, i) => {
    const idx = start + i, active = idx === view.index;
    const line = `${active ? '›' : ' '} ${clip(row.object_time || '-', 12).padEnd(12)}${clip(row.object_name || '-', 22).padEnd(23)}${clip(row.object_display || '-', 8).padEnd(9)}${String(row.dis_score ?? row.score ?? '-').padEnd(6)}${String(row.sequence ?? '-').padEnd(6)}${row.avg_score ?? '-'}`;
    put(listTop + i, line, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'study-score-row', data: idx });
  });
  if (!rows.length) put(listTop, '暂无成绩记录', t.muted);
  put(height - 2, app.message, t.good);
  return canvas.output();
}

function renderStudyWorkDetail(app, canvas, t, x, width, height) {
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => { canvas.fill(x, y, width - x - 1, 1, t.bg); canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth); };
  put(4, '任务统计明细 · 按学科', t.accent, true);
  put(5, `${(app.studyWorkDetail.subjects || []).length} 个学科 · ↑↓ 浏览 · Esc 返回概览`, t.dim);
  const top = 7, bottom = height - 3;
  const types = app.studyWorkDetail.types || [];
  const rows = app.studyWorkDetail.subjects || [];
  const header = `学科     任务数 ${types.map(label => clip(label, 6).padEnd(7)).join('')}完成率 习题量 得分率 主观题 阅卷率 师阅率`;
  put(top, header, t.muted);
  const listTop = top + 1, visible = Math.max(1, bottom - listTop);
  const start = Math.max(0, Math.min(app.studyIndex - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
  rows.slice(start, start + visible).forEach((row, i) => {
    const idx = start + i, active = idx === app.studyIndex;
    const extend = types.map((label, ti) => {
      const cell = Array.isArray(row.extend_object_list) ? row.extend_object_list[ti] : null;
      const value = cell && typeof cell === 'object' ? cell.count : cell;
      return clip(value === undefined || value === null ? '--' : String(value), 6).padEnd(7);
    }).join('');
    const line = `${active ? '›' : ' '} ${clip(row.subject_name || '学科', 8).padEnd(8)} ${String(row.total_work_count ?? 0).padEnd(6)} ${extend}${clip(studyPercent(row.finish_work_percent), 6).padEnd(7)}${String(row.total_ask_count ?? 0).padEnd(7)}${clip(studyPercent(row.right_percent), 6).padEnd(7)}${String(row.correct_count ?? 0).padEnd(7)}${clip(studyPercent(row.correct_percent), 6).padEnd(7)}${studyPercent(row.teacher_correct_percent)}`;
    put(listTop + i, line, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'study-row', data: idx });
  });
  if (!rows.length) put(listTop, '暂无学科任务数据', t.muted);
  put(height - 2, app.message, t.good);
  return canvas.output();
}

function renderStudyHistory(app, canvas, t, x, width, height, tabBottom = 4) {
  const contentWidth = canvas.width - x - 2;
  const put = (y, text, fg = t.fg, bold = false) => { canvas.fill(x, y, width - x - 1, 1, t.bg); canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth); };
  if (!app.accountPicker) {
    if (app.studyHistoryFilters) return renderStudyHistoryFilters(app, canvas, t, x, width, height);
    if (app.studyHistoryStudentPicker) return renderStudyHistoryStudentPicker(app, canvas, t, x, width, height);
    if (app.studyHistoryBookPicker) return renderStudyHistoryBookPicker(app, canvas, t, x, width, height);
    if (app.studyHistoryChapterPicker) return renderStudyHistoryChapterPicker(app, canvas, t, x, width, height);
    if (app.studyHistoryQuestion) return renderStudyHistoryQuestion(app, canvas, t, x, width, height);
  }
  const tabsTop = tabBottom + 1;
  const tabs = app.studyHistoryTabs();
  let tabX = x;
  tabs.forEach(([id, label], i) => {
    const text = `${i + 1} ${label}`;
    canvas.text(tabX, tabsTop, text, id === app.studyHistoryTab ? t.accent : t.dim, null, id === app.studyHistoryTab, contentWidth - (tabX - x));
    app.hits.push({ x: tabX, y: tabsTop, w: textWidth(text), h: 1, action: 'history-tab', data: id });
    tabX += textWidth(text) + 2;
  });
  // 级别切换提示放在页签行右侧，窄屏自动让位。
  canvas.text(Math.max(tabX + 1, x), tabsTop, clip(`L ${app.studyHistoryLabel()}`, contentWidth - (tabX + 1 - x)), t.muted);
  const infoTop = tabsTop + 1;
  const options = app.features?.studyHistoryOptions || {};
  const yearName = (options.years || []).find(item => Number(item.id) === Number(app.studyHistoryYear))?.name || '未选学年';
  const semesterName = (options.semesters || []).find(item => Number(item.id) === Number(app.studyHistorySemester))?.name || '未选学期';
  const gradeName = (options.grades || []).find(item => Number(item.grade_id) === Number(app.studyHistoryGradeId))?.name || '未选年级';
  const classInfo = app.studyHistoryLevel === 'grade'
    ? `${app.studyHistoryClassTypes().find(type => type.id === Number(app.studyHistoryClassType))?.name || '班级类型'} ${app.studyHistoryClassesOfType().length} 个班`
    : (app.studyHistoryClassList().find(cls => cls.id === Number(app.studyHistoryClassId))?.name || '未选班级');
  const who = app.studyHistoryLevel === 'student' ? ` · 学生 ${app.studyHistoryStudentName || app.studyHistoryStudentId || '未选'}` : '';
  const sourceIds = app.studyHistorySourceIds();
  const sourceNames = (options.sources || []).filter(item => sourceIds.includes(Number(item.id))).map(item => item.name).join('、') || '全部';
  put(infoTop, `${yearName} · ${semesterName} · ${gradeName} · ${classInfo}${who}`, t.dim);
  put(infoTop + 1, `学情来源：${sourceNames}${app.studyHistoryLevel === 'student' ? ` · 跨班 ${app.studyHistoryCrossClass ? '开' : '关'}` : ''}`, t.muted);
  const top = infoTop + 2;
  let rows = 0;
  if (app.studyHistoryTab === 'overview') rows = renderStudyHistoryOverview(app, canvas, t, x, contentWidth, height, top);
  else if (app.studyHistoryTab === 'wrong') rows = renderStudyHistoryQuestions(app, canvas, t, x, contentWidth, height, top);
  else rows = renderStudyHistoryGraph(app, canvas, t, x, contentWidth, height, top);
  if (!rows) put(top, app.busy ? '正在读取…' : '暂无数据。F 调整筛选，r 重试。', t.dim);
  const exportHint = app.currentStudyHistoryExport() ? 'X 导出 XLSX · ' : '';
  put(height - 4, app.studyHistoryExportInput ? 'Enter 保存 XLSX · Esc 取消' : `${exportHint}1-4/v 切页签 · L 切级别 · F 筛选 · B 教材 · C 章节 · s 学生 · Enter 下钻 · o 排序 · Esc/b 返回`, t.muted);
  put(height - 3, app.message, t.good);
  put(height - 2, '历年学情来自 /tea/study/history/*（静态前端证据，无真实抓包样本）', t.muted);
  put(height - 1, `Coral ${app.theme} · 历年学情 · U 切换账号`, t.muted);
  drawAccountPicker(app, canvas, t, width);
  drawConfirmDialog(app, canvas, t, width);
  return canvas.output();
}

function renderStudyHistoryOverview(app, canvas, t, x, contentWidth, height, top) {
  const info = app.studyHistoryInfo || {};
  const table = app.studyHistoryTable || {};
  const subjects = table.subjects || [];
  const show = value => (value === null || value === undefined || value === '' ? '--' : value);
  const put = (y, text, fg = t.fg, bold = false) => canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  put(top, `综合平均成绩 ${show(info.avgScore)} · 有效学科 ${show(info.subjectCount)} · ${app.studyHistoryLevel === 'grade' ? '班级数' : '学生数'} ${show(app.studyHistoryLevel === 'grade' ? info.classCount : info.stuCount)} · 任务总数 ${show(info.workCount)}`, t.fg, true);
  const typeText = (info.types || []).map(item => `${item.name} ${item.count ?? 0}`).join('  ') || '无任务分类';
  put(top + 1, `任务分类：${typeText}`, t.dim);
  const listTop = top + 3;
  const isGrade = app.studyHistoryLevel === 'grade';
  // 得分单元要容纳 "88(88.4%)"，列宽按可用宽度在 8~11 之间伸缩。
  const cellWidth = Math.max(8, Math.min(11, Math.floor((contentWidth - 15) / Math.max(1, subjects.length))));
  const scoreCell = value => clip(value, cellWidth - 1).padEnd(cellWidth);
  const header = `${(isGrade ? '班级' : '学生').padEnd(13)}${subjects.map(subject => scoreCell(subject.name || '学科')).join('')}综合`;
  put(listTop, clip(header, contentWidth), t.muted);
  const rows = isGrade ? (table.classes || []) : (table.students || []);
  const bottom = height - 5;
  const visible = Math.max(1, bottom - (listTop + 1));
  const start = Math.max(0, Math.min(app.studyHistoryIndex - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
  rows.slice(start, start + visible).forEach((row, i) => {
    const idx = start + i, active = idx === app.studyHistoryIndex;
    const scores = subjects.map(subject => {
      const cell = (row.score_list || []).find(item => Number(item.subject_id) === Number(subject.id));
      const text = cell && cell.score !== null && cell.score !== undefined && cell.score_rate !== null && cell.score_rate !== undefined
        ? `${cell.score}(${cell.score_rate}%)` : '--';
      return scoreCell(text);
    }).join('');
    const name = clip(row.name || row.class_name || row.stu_name || '—', 12).padEnd(13);
    const line = `${active ? '›' : ' '} ${name}${scores}${show(row.comprehensive_score ?? row.total_score)}`;
    put(listTop + 1 + i, line, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: listTop + 1 + i, w: contentWidth, h: 1, action: 'history-row', data: idx });
  });
  if (!rows.length) put(listTop + 1, app.busy ? '正在读取…' : '当前范围暂无成绩数据', t.muted);
  const tail = `排序：综合得分 ${app.studyHistorySortOrder === 'desc' ? '降序' : '升序'} · 共 ${rows.length} 项${isGrade ? ' · Enter 查看班级' : ' · Enter 查看学生'}`;
  put(height - 5, clip(tail, contentWidth), t.muted);
  return rows.length || 1;
}

function renderStudyHistoryGraph(app, canvas, t, x, contentWidth, height, top) {
  const put = (y, text, fg = t.fg, bold = false) => canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  const data = app.studyHistoryGraph || {};
  const summary = data.summary || {};
  const label = app.studyHistoryTab === 'knowledge' ? '知识图谱' : '学习目标图谱';
  // 图谱响应自带教材名时以它为准；否则用教材选择器里已应用的名称。
  const bookName = data.book?.name || app.studyHistoryBooks.find(book => book.id === Number(app.studyHistoryBookId))?.name || '未选教材';
  put(top, `${label} · ${bookName}${app.studyHistoryChapterName ? ` / ${app.studyHistoryChapterName}` : ''}`, t.fg, true);
  // summary 是 weak/pass/good/excellent/unlearned 五档计数与区间，网页用卡片展示。
  const bands = [['薄弱', 'weak'], ['及格', 'pass'], ['良好', 'good'], ['优秀', 'excellent'], ['未学习', 'unlearned']];
  const cards = bands.map(([name, key]) => {
    const cell = summary[key] || {};
    return `${name} ${cell.count ?? 0}${cell.range ? ` ${cell.range}` : ''}`;
  }).join('  ');
  put(top + 1, cards, t.dim);
  const bad = (data.bad || []).slice(0, 3).map(item => `${item.name} ${item.score === null || item.score === undefined ? '--' : `${item.score}%`}`).join('  ');
  put(top + 2, `薄弱知识点：${bad || '--'}`, t.accent);
  const listTop = top + 4;
  const nodes = app.studyHistoryTreeNodes();
  const bottom = height - 5;
  const visible = Math.max(1, bottom - listTop);
  const start = Math.max(0, Math.min(app.studyHistoryIndex - Math.floor(visible / 2), Math.max(0, nodes.length - visible)));
  nodes.slice(start, start + visible).forEach((entry, i) => {
    const idx = start + i, node = entry.node, active = idx === app.studyHistoryIndex;
    const indent = '  '.repeat(Math.max(0, entry.depth));
    const rate = node.score === null || node.score === undefined || node.score === '' ? '--' : `${node.score}%`;
    const line = `${active ? '›' : ' '} ${indent}${studyAreaTag(node.area)} ${node.name || '未命名'}  ${rate}`;
    put(listTop + i, line, active ? t.accent : studyRateColor(t, node.score), active);
    app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'history-row', data: idx });
  });
  if (!nodes.length) put(listTop, app.busy ? '正在读取…' : '当前范围暂无图谱数据（按 B 选择教材）', t.muted);
  if (app.studyHistoryLevel === 'grade' && (app.studyHistoryClassKnowledge || []).length) {
    const mastery = app.studyHistoryClassKnowledge;
    const row = mastery[app.studyHistoryIndex] || mastery[0];
    if (row) put(height - 5, clip(`班级掌握：${row.name || ''} 薄弱 ${row.weak_count ?? 0} 及格 ${row.pass_count ?? 0} 良好 ${row.good_count ?? 0} 优秀 ${row.excellent_count ?? 0}`, contentWidth), t.muted);
  } else if (nodes.length) {
    put(height - 5, clip(`节点 ${nodes.length} 个 · 数据来自 /tea/study/history/graph`, contentWidth), t.muted);
  }
  return nodes.length || 1;
}

function renderStudyHistoryQuestions(app, canvas, t, x, contentWidth, height, top) {
  const put = (y, text, fg = t.fg, bold = false) => canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth);
  const data = app.studyHistoryQuestions || {};
  const rows = data.questions || [];
  put(top, `个性错题 · 得分率 0~60% · 共 ${data.count ?? rows.length} 题 · 第 ${data.curPage || 1} 页`, t.fg, true);
  const listTop = top + 2, bottom = height - 5;
  const visible = Math.max(1, bottom - listTop);
  const start = Math.max(0, Math.min(app.studyHistoryIndex - Math.floor(visible / 2), Math.max(0, rows.length - visible)));
  rows.slice(start, start + visible).forEach((row, i) => {
    const idx = start + i, active = idx === app.studyHistoryIndex;
    const type = row.q_type_name || '题目';
    const rate = row.score_rate === null || row.score_rate === undefined ? '--' : `${row.score_rate}%`;
    const content = String(row.q_content || row.content || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    const stars = '★'.repeat(Math.max(0, Math.min(5, Number(row.degree) || 0))) || '—';
    const line = `${active ? '›' : ' '} ${clip(type, 8).padEnd(9)}${stars.padEnd(6)} ${clip(rate, 5).padEnd(6)}${content || '（无题干）'}`;
    put(listTop + i, line, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'history-row', data: idx });
  });
  if (!rows.length) put(listTop, app.busy ? '正在读取…' : '当前学生暂无符合条件的错题', t.muted);
  if (rows.length) put(height - 5, clip('Enter 展开答案/解析/知识点', contentWidth), t.muted);
  return rows.length || 1;
}

function renderStudyHistoryQuestion(app, canvas, t, x, width, height) {
  const row = app.studyHistoryQuestion;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => { canvas.fill(x, y, width - x - 1, 1, t.bg); canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth); };
  put(4, '历年学情 / 错题详情', t.accent, true);
  const strip = value => String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  let y = 6;
  const write = (label, value, fg = t.fg) => {
    const text = `${label}${strip(value) || '—'}`;
    // 题干/解析可能很长，按内容宽度折行，避免被裁掉。
    for (let i = 0; i < text.length && y < height - 4; i += contentWidth) {
      put(y, text.slice(i, i + contentWidth), fg);
      y += 1;
    }
  };
  write('题型：', row.q_type_name);
  write('难度：', '★'.repeat(Math.max(0, Math.min(5, Number(row.degree) || 0))) || '—');
  write('得分率：', row.score_rate === null || row.score_rate === undefined ? '--' : `${row.score_rate}%`);
  write('题干：', row.q_content || row.content);
  if (Array.isArray(row.option_list) && row.option_list.length) {
    row.option_list.forEach(option => { if (y < height - 4) write('  ', `${option.option || ''}、${strip(option.content)}`); });
  }
  const answers = Array.isArray(row.answer) ? row.answer : [];
  const answerText = Number(row.display) === 3
    ? (answers[0] === 'A' ? '正确' : '错误')
    : answers.map(item => Array.isArray(item) ? item.join('、') : item).join('；') || '--';
  write('答案：', answerText, t.good);
  write('解析：', row.parse || '暂无解析');
  write('知识点：', (row.knowledge_list || []).join('；') || '暂无知识点');
  canvas.text(x, height - 2, 'Enter/Esc/b 返回错题列表', t.muted);
  return canvas.output();
}

function renderStudyHistoryFilters(app, canvas, t, x, width, height) {
  const picker = app.studyHistoryFilters;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => { canvas.fill(x, y, width - x - 1, 1, t.bg); canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth); };
  put(4, `历年学情 / 筛选 · ${app.studyHistoryLabel()}`, t.accent, true);
  put(5, '网页 HistoricalAnalysis 筛选：学年、学期、年级、班级（年级视图为班级类型）、学情来源', t.muted);
  let cursor = 7;
  picker.fields.forEach((field, fieldIdx) => {
    const active = fieldIdx === picker.fieldIndex;
    const chosen = { year: picker.year, semester: picker.semester, grade: picker.gradeId, classType: picker.classType, class: picker.classId, sources: picker.sources }[field.field];
    const current = field.multi
      ? (chosen.length === field.options.length ? '全部' : `${chosen.length} 项`)
      : field.options.find(option => String(option.id) === String(chosen ?? ''))?.name || '未选';
    put(cursor, `${active ? '›' : ' '} ${field.label}：${current}`, active ? t.accent : t.fg, active);
    cursor += 1;
    if (active) {
      const visible = Math.max(1, Math.min(field.options.length, height - cursor - 6));
      const offset = Math.max(0, Math.min(picker.cursor - Math.floor(visible / 2), Math.max(0, field.options.length - visible)));
      field.options.slice(offset, offset + visible).forEach((option, i) => {
        const marked = field.multi ? (picker.sources.includes(option.id) ? '☑' : '☐') : (String(option.id) === String(chosen) ? '●' : '○');
        const rowActive = offset + i === picker.cursor;
        put(cursor + i, `  ${rowActive ? '›' : ' '} ${marked} ${option.name}`, rowActive ? t.accent : t.dim, rowActive);
      });
      cursor += visible;
    }
  });
  put(height - 2, 'Tab/←→ 切字段 · ↑↓ 选值 · 空格 多选来源 · Enter 应用 · Esc 取消', t.muted);
  return canvas.output();
}

function renderStudyHistoryStudentPicker(app, canvas, t, x, width, height) {
  const picker = app.studyHistoryStudentPicker;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => { canvas.fill(x, y, width - x - 1, 1, t.bg); canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth); };
  put(4, '历年学情 / 选择学生', t.accent, true);
  put(5, `${picker.students.length} 人 · 跳转学生学情总览`, t.muted);
  const listTop = 7, bottom = height - 4;
  const visible = Math.max(1, bottom - listTop);
  const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.students.length - visible)));
  picker.students.slice(start, start + visible).forEach((student, i) => {
    const active = start + i === picker.index;
    put(listTop + i, `${active ? '›' : ' '} ${student.name || student.id}${student.classId ? `  (班级 ${student.classId})` : ''}`, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'history-picker-row', data: start + i });
  });
  put(height - 2, '↑↓ 移动 · Enter 选择 · Esc 取消', t.muted);
  return canvas.output();
}

function renderStudyHistoryBookPicker(app, canvas, t, x, width, height) {
  const picker = app.studyHistoryBookPicker;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => { canvas.fill(x, y, width - x - 1, 1, t.bg); canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth); };
  put(4, '历年学情 / 选择教材', t.accent, true);
  put(5, `${picker.items.length} 本 · 来自 /tea/study/history/book/options`, t.muted);
  const listTop = 7, bottom = height - 4;
  const visible = Math.max(1, bottom - listTop);
  const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.items.length - visible)));
  picker.items.slice(start, start + visible).forEach((book, i) => {
    const active = start + i === picker.index;
    put(listTop + i, `${active ? '›' : ' '} ${book.name}`, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'history-picker-row', data: start + i });
  });
  put(height - 2, '↑↓ 移动 · Enter 应用 · Esc 取消', t.muted);
  return canvas.output();
}

function renderStudyHistoryChapterPicker(app, canvas, t, x, width, height) {
  const picker = app.studyHistoryChapterPicker;
  const contentWidth = canvas.width - x - 2;
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const put = (y, text, fg = t.fg, bold = false) => { canvas.fill(x, y, width - x - 1, 1, t.bg); canvas.text(x, y, clip(text, contentWidth), fg, null, bold, contentWidth); };
  put(4, '历年学情 / 选择章节', t.accent, true);
  put(5, `${picker.items.length} 项 · 学习目标图谱按章节过滤`, t.muted);
  const listTop = 7, bottom = height - 4;
  const visible = Math.max(1, bottom - listTop);
  const start = Math.max(0, Math.min(picker.index - Math.floor(visible / 2), Math.max(0, picker.items.length - visible)));
  picker.items.slice(start, start + visible).forEach((item, i) => {
    const active = start + i === picker.index;
    put(listTop + i, `${active ? '›' : ' '} ${'  '.repeat(item.depth || 0)}${item.name}`, active ? t.accent : t.fg, active);
    app.hits.push({ x, y: listTop + i, w: contentWidth, h: 1, action: 'history-picker-row', data: start + i });
  });
  put(height - 2, '↑↓ 移动 · Enter 应用 · Esc 取消', t.muted);
  return canvas.output();
}

function render(app, width = 100, height = 30) {
  if (app.page === 'notice') return renderPasswordOverlay(app, renderNotice(app, width, height), width, height);
  if (app.page === 'features') return renderPasswordOverlay(app, renderFeatures(app, width, height), width, height);
  if (app.page === 'browse') {
    if (app.correctionView) {
      const canvas = new Canvas(width, height, themes[app.theme]);
      const t = themes[app.theme], sidebar = width >= 100 ? 28 : 0, x = sidebar + 2;
      app.hits = [];
      if (sidebar) drawSidebar(app, canvas, t, contentTools(app, canvas, t), height);
      renderCorrection(app, canvas, t, x, width, height);
      drawAccountPicker(app, canvas, t, width);
      drawConfirmDialog(app, canvas, t, width);
      return renderPasswordOverlay(app, canvas.output(), width, height);
    }
    return renderPasswordOverlay(app, renderBrowse(app, width, height), width, height);
  }
  if (app.page === 'workspace') return renderPasswordOverlay(app, renderWorkspace(app, width, height), width, height);
  app.hits = [];
  app.classRegion = null;
  app.subjectRegion = null;
  app.tableRegion = null;
  const t = themes[app.theme];
  const canvas = new Canvas(width, height, t);
  if (width < 64 || height < 22) {
    canvas.text(1, 0, '请将终端放大至至少 64 列 × 22 行；按 q 退出。', t.accent);
    return canvas.output();
  }
  const hit = (x, y, w, action, data) => app.hits.push({ x, y, w, h: 1, action, data });
  const button = (x, y, text, action, data) => {
    const shown = clip(text, canvas.width - x - 1);
    canvas.text(x, y, shown, t.accent);
    hit(x, y, textWidth(shown), action, data);
  };
  app.classRegion = null;
  app.subjectRegion = null;
  const sidebar = width >= 100 ? 28 : 0;
  if (sidebar) drawSidebar(app, canvas, t, contentTools(app, canvas, t), height);
  const x = sidebar + 2, contentWidth = canvas.width - x - 2;
  const put = (row, text, fg = t.fg, bold = false) => canvas.text(x, row, text, fg, null, bold, contentWidth);
  put(1, `5G 高效课堂 / ${app.scoreGroupMode ? '小组评分' : '学生评分'}`, t.accent, true);
  put(2, `${app.className || '暂无班级'}  /  ${app.subject}  /  ${app.history ? '评分记录' : app.scoreGroupMode ? '小组列表' : '学生列表'}`, t.dim);
  button(x, 3, '[班级 ›]', 'key', 'c');
  button(x + 10, 3, '[学科 ›]', 'key', 'tab');
  button(x + 20, 3, '[刷新]', 'key', 'r');
  button(x + 29, 3, '[退出]', 'key', 'q');
  put(4, app.live ? (app.busy ? '● 真实 API · 请求处理中…' : '● 真实 API · 本周评分 · 提交将修改真实成绩') : '[测试模式] 离线数据', t.good);
  if (app.scoreDateInput !== null) put(5, `日期范围：${app.scoreDateInput}▏`, t.accent);
  else if (app.scoreSearch !== null || app.scoreSearchText) put(5, `姓名筛选：${app.scoreSearchText}${app.scoreSearch !== null ? '▏' : ''}`, t.accent);
  put(6, app.history ? '评分记录 · 当前班级与学科' : '学生名单', t.fg, true);
  const rows = height - 19;
  app.tableRegion = { x, y: 9, w: contentWidth, h: rows };
  if (app.history) {
    const records = app.store.records.filter(r => r.className === app.className && r.subject === app.subject);
    put(7, `共 ${records.length} 条 · ${app.store.historyTitle || '当前学科'}`, t.muted);
    if (!records.length) put(9, '暂无记录。按 h 返回列表，选择学生后加减分。', t.dim);
    records.slice().reverse().slice(app.historyOffset, app.historyOffset + rows).forEach((r, i) => put(9 + i, `${r.time}  ${r.name}  ${signed(r.delta)} 分`, r.delta > 0 ? t.good : t.accent));
  } else {
    const scoreRows = app.scoreRows;
    if (!scoreRows.length) put(9, app.busy ? '正在读取数据…' : app.scoreSearchText ? '没有匹配的姓名。按 / 修改筛选。' : '暂无数据或未加载，请按 r 刷新。', t.dim);
    put(8, app.scoreGroupMode ? '小组名称          小组 ID       积分' : '选择   姓名              学生 ID       积分', t.muted);
    const start = Math.max(0, app.cursor - rows + 1);
    scoreRows.slice(start, start + rows).forEach((student, index) => {
      const active = index + start === app.cursor;
      if (!app.scoreGroupMode) { hit(x, 9 + index, contentWidth, 'student', index + start); hit(x + 2, 9 + index, 3, 'check', index + start); }
      if (active) canvas.fill(x, 9 + index, contentWidth, 1, t.select);
      const name = student.name + ' '.repeat(Math.max(0, 14 - textWidth(student.name)));
      const score = app.scoreGroupMode ? (student.score || 0) : (student.scores[app.subject] || 0);
      put(9 + index, `${active ? '›' : ' '} ${app.scoreGroupMode ? '     ' : `${app.selected.has(student.id) ? '[x]' : '[ ]'}  `}${name}  ${student.id}        ${signed(score)}`, active ? t.accent : t.fg, active);
    });
  }
  button(x, height - 9, '[全选]', 'key', 'a');
  button(x + 9, height - 9, '[-1]', 'key', '-');
  button(x + 16, height - 9, '[+1]', 'key', '+');
  button(x + 23, height - 9, '[+2]', 'key', '2');
  button(x + 30, height - 9, '[+3]', 'key', '3');
  button(x + 37, height - 9, '[分数]', 'key', 's');
  button(x + 46, height - 9, '[明细]', 'key', 'h');
  put(height - 8, `已选 ${app.selected.size} 人 · 未勾选时对光标所在学生操作`, t.dim);
  put(height - 7, '─'.repeat(contentWidth), t.border);
  put(height - 6, `› ${app.message}`, t.dim);
  put(height - 5, '─'.repeat(contentWidth), t.border);
  put(height - 4, '↑↓移动 空格选择 a全选 +/-加减分 2/3加分 g小组 /姓名筛选 D日期', t.dim);
  put(height - 3, 's分数 h明细 c班级 Tab学科 r刷新 t主题 U账号 N通知 q退出', t.muted);
  put(height - 2, `Coral ${app.theme} · Node.js · ${app.live ? '真实 API / 凭据仅存内存' : '测试数据'}`, t.muted);

  drawConfirmDialog(app, canvas, t, width);
  if (app.pending || app.input !== null) {
    const dialogWidth = Math.min(68, width - 6);
    const names = app.pending ? app.students.filter(s => app.pending.ids.has(s.id)).map(s => s.name) : [];
    const nameLines = [];
    for (const name of names) {
      const last = nameLines.length - 1;
      if (last >= 0 && textWidth(`${nameLines[last]}、${name}`) <= dialogWidth - 8) nameLines[last] += `、${name}`;
      else nameLines.push(name);
    }
    const visibleNames = nameLines.slice(0, Math.max(1, height - 14));
    if (visibleNames.length < nameLines.length) visibleNames[visibleNames.length - 1] = `另有目标未显示，共 ${names.length} 人（Esc 取消后核对选择）`;
    const dialogHeight = app.pending ? 9 + visibleNames.length : 9;
    const dx = Math.floor((canvas.width - dialogWidth) / 2);
    const dy = Math.floor((canvas.height - dialogHeight) / 2);
    app.hits = []; // Modal owns all pointer input, including clicks outside its frame.
    canvas.box(dx, dy, dialogWidth, dialogHeight, app.pending ? '确认评分' : '自定义分数');
    hit(dx + 2, dy + 1, 1, 'cancel');
    const label = (row, text, fg = t.fg) => canvas.text(dx + 3, dy + row, text, fg, null, false, dialogWidth - 6);
    if (app.pending) {
      label(3, `${app.className} / ${app.subject}`);
      label(4, `${app.pending.ids.size} 人 · 每人 ${signed(app.pending.delta)} 分`, t.accent);
      visibleNames.forEach((line, index) => label(5 + index, line, t.dim));
      button(dx + 3, dy + 6 + visibleNames.length, '[y] 确认', 'confirm');
      button(dx + 16, dy + 6 + visibleNames.length, '[n / Esc] 取消', 'cancel');
      label(7 + visibleNames.length, app.live ? '此操作将修改真实成绩，提交后无法在此撤销' : '仅修改测试数据', t.muted);
    } else {
      label(3, '请输入 -999 到 999 之间的非零整数', t.dim);
      label(4, `› ${app.input}▏`, t.accent);
      button(dx + 3, dy + 6, '[Enter] 继续', 'continue');
      button(dx + 20, dy + 6, '[Esc] 取消', 'cancel');
    }
  }
  drawAccountPicker(app, canvas, t, width);
  return renderPasswordOverlay(app, canvas.output(), width, height);
}

function renderPasswordOverlay(app, frame, width, height) {
  if (app.profilePasswordInput === null && app.profilePasswordAgainInput === null && app.profileHeadPathInput === null) return frame;
  const canvas = new Canvas(width, height, themes[app.theme]);
  if (app.profileHeadPathInput !== null) {
    canvas.text(2, 1, '设置教师头像', themes[app.theme].accent, null, true);
    canvas.text(2, 3, '本地图片路径', themes[app.theme].fg);
    canvas.text(2, 4, app.profileHeadPathInput, themes[app.theme].dim, null, false, width - 4);
    canvas.text(2, 6, 'JPEG/PNG，最大 1MB；路径仅本地使用', themes[app.theme].accent);
  } else {
    canvas.text(2, 1, '修改登录密码', themes[app.theme].accent, null, true);
    canvas.text(2, 3, app.profilePasswordAgainInput === null ? '输入新密码' : '再次输入新密码', themes[app.theme].fg);
    canvas.text(2, 4, '密码不会显示在屏幕上；6～16 位，网页限制为数字、小写字母、_、$', themes[app.theme].dim);
    canvas.text(2, 6, `已输入 ${(app.profilePasswordAgainInput ?? app.profilePasswordInput).length} 位`, themes[app.theme].accent);
  }
  canvas.text(2, height - 3, app.message, themes[app.theme].muted, null, false, width - 4);
  return canvas.output();
}

module.exports = { render, clip, themes, Canvas, textWidth };
