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
  const rows = Math.max(1, height - 11), start = Math.max(0, Math.min(app.catalogIndex - Math.floor(rows / 2), entries.length - rows));
  canvas.text(x, 1, '5G 高效课堂 / API 工作台', t.accent, null, true);
  canvas.text(x, 2, '仅开放 allowlist 中已核对的无参数 GET；其余接口只展示目录证据。', t.dim);
  canvas.text(x, 3, `接口定义 ${entries.length} 项 · 当前选中 ${app.catalogIndex + 1}/${entries.length}`, t.muted);
  canvas.text(x, 5, '↑↓ / j k 选择 · Enter 查询（仅只读）· / 清筛选 · b 返回评分 · q 退出', t.dim);
  entries.slice(start, start + rows).forEach((e, i) => {
    const idx = start + i, active = idx === app.catalogIndex, safe = e.methods?.length === 1 && e.methods[0] === 'GET' && e.risk === 'read' && ['teacher', 'public'].includes(e.origin) && !/\{[^}]+\}/.test(e.template);
    const line = `${active ? '›' : ' '} ${safe ? 'READ' : '目录'} ${e.module}  ${e.id}  ${e.template}`;
    canvas.text(x, 7 + i, clip(line, width - x - 3), active ? t.accent : safe ? t.fg : t.muted, null, active);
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
  tabs.forEach((tab, i) => {
    const label = `[${i + 1} ${tab.title}${tab.unread ? `(${tab.unread})` : ''}]`;
    if (tabX > x && tabX + textWidth(label) > x + contentWidth) return;
    const shownLabel = clip(label, Math.max(0, x + contentWidth - tabX));
    canvas.text(tabX, 4, shownLabel, tab.id === activeTab.id ? t.accent : t.dim, null, tab.id === activeTab.id);
    app.hits.push({ x: tabX, y: 4, w: textWidth(shownLabel), h: 1, action: 'notice-tab', data: tab.id });
    tabX += textWidth(label) + 2;
  });
  canvas.text(width - 20, 3, '[r 刷新]', t.accent);
  app.hits.push({ x: width - 20, y: 3, w: 8, h: 1, action: 'notice-key', data: 'r' });
  canvas.text(width - 12, 3, '[b 返回]', t.accent);
  app.hits.push({ x: width - 12, y: 3, w: 8, h: 1, action: 'notice-back' });
  if (app.noticeDetail) {
    const { row } = app.noticeDetail;
    canvas.text(x, 6, clip(`通知详情 · #${row.id} · ${app.noticeTabTitle(app.noticeType)}`, contentWidth), t.accent, null, true);
    const lines = [];
    if (app.noticeType === 1) {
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
    lines.forEach((line, i) => canvas.text(x, 8 + i, clip(line, contentWidth), t.fg));
    if (!lines.length) canvas.text(x, 8, '接口未返回可展示字段', t.dim);
    canvas.text(x, height - 5, 'Enter/r 标记已读（需确认）· Esc/b 返回列表', t.dim, null, false, contentWidth);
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
        const permission = id => app.features.classroomPermissions.find(item => Number(item.id) === id)?.status === 1;
        let liveX = x;
        for (const [label, action, data] of [['[p 点名]', 'classroom-key', 'p'], ['[z 抢答]', 'classroom-key', 'z'], ['[v 快速作答]', 'classroom-key', 'v'], ['[o 拍照作答]', 'classroom-key', 'o'], ['[m 课堂排名]', 'classroom-key', 'm'], ['[i 教学工具]', 'classroom-key', 'i'], [`[g 吉仔助手 ${live.aiActive ? '结束' : '开始'}]`, 'classroom-key', 'g'], ['[e 结束工具]', 'classroom-key', 'e']]) {
          const w = textWidth(label);
          if (liveX + w >= canvas.width - 1) break;
          button(liveX, 8, label, action, data);
          liveX += w + 1;
        }
        rows = live.ranking;
        if (live.active?.kind === 'race') canvas.text(x, 9, `抢答：${live.active.studentName || (live.active.studentId ? '学生已抢到' : '等待中')} · 1/2 评分`, t.accent);
        if (live.active?.kind === 'roll') canvas.text(x, 9, `点名：${live.active.studentName} · 1/2 评分`, t.accent);
        if (live.active?.kind === 'quick') {
          const answers = live.results?.result_list || [];
          canvas.text(x, 9, `快速作答 · 已答 ${answers.reduce((sum, row) => sum + (Number(row.stu_num) || 0), 0)} 人`, t.accent);
          answers.slice(0, 6).forEach((row, idx) => canvas.text(x + idx * 10, 10, `${row.answer} ${row.stu_num || 0} (${row.rate || 0}%)`, t.fg));
        }
        if (!permission(10)) canvas.text(x, 11, '学校尚未开通教学工具', t.muted);
        if (!permission(11)) canvas.text(x, 12, '学校尚未开通吉仔助手', t.muted);
        if (live.tools?.length) {
          live.tools.slice(0, 10).forEach((tool, idx) => canvas.text(x, 13 + idx, clip(`${idx === app.featureIndex ? '›' : ' '} ${tool.subject_name} · ${tool.name} · ${tool.file_url} · Enter 打开`, contentWidth), idx === app.featureIndex ? t.accent : t.dim));
        } else if (live.assistant) {
          canvas.text(x, 13, `吉仔助手：${live.assistant.name || live.assistant.assistant_name || ''}`, t.good);
          canvas.text(x, 14, String(live.assistant.description || live.assistant.introduction || '').slice(0, 100), t.dim);
        } else if (!live.ranking.length) canvas.text(x, 9, '按 m 读取课堂排名，p/z/v 发起真实互动工具', t.dim);
        if (live.active?.kind === 'photo') {
          const students = live.results?.stu_list || [];
          const submitted = students.filter(student => Number(student.status) === 1);
          canvas.text(x, 10, `拍照作答 · 已提交 ${submitted.length}/${students.length} 人`, t.accent);
          submitted.slice(0, 5).forEach((student, idx) => canvas.text(x, 11 + idx, `${student.stu_name} · ${student.answer?.image?.split('/').pop() || ''}`, t.dim));
        }
      } else if (app.classroomView === 'handout-detail') {
        const detail = app.features.classroomHandoutDetail || {};
        canvas.text(x, 8, `讲义：${detail.name || '-'} · ${detail.book_name || ''} · p 获取 WPS · w 打开 · c 复制 · [/] 翻页`, t.good);
        const material = (detail.q_list || []).find(item => Number(item.resource_type) === 2);
        if (material) canvas.text(x, 9, clip(`PPT：${material.file_name || material.name || material.q_id || '-'} · Enter 打开原始预览 · ${material.file_url || ''}`, contentWidth), t.dim);
        const pages = app.features.classroomHandoutDraw?.draw_data || {};
        const pageNames = Object.keys(pages).filter(name => /^page_\d+$/.test(name)).sort((a,b) => Number(a.slice(5))-Number(b.slice(5)));
        const selectedPage = `page_${app.features.classroomDrawPage || Number(pageNames[0]?.slice(5) || 1)}`;
        const strokes = Array.isArray(pages[selectedPage]) ? pages[selectedPage] : [];
        canvas.text(x, 10, `批注页：${pageNames.length ? pageNames.join('、') : '无'} · 当前 ${selectedPage}`, t.accent);
        canvas.text(x, 11, `学生批注：${(app.features.classroomLive.drawStudents || []).length} 人 · 当前页笔画 ${strokes.length}${strokes.length ? '' : ' · 本页无批注'}`, t.dim);
        const gridWidth = Math.max(12, Math.min(contentWidth - 4, 52));
        const gridHeight = Math.max(3, Math.min(height - 17, 12));
        const gridX = x + Math.max(0, Math.floor((contentWidth - gridWidth) / 2));
        const gridY = 13;
        canvas.box(gridX, gridY, gridWidth, gridHeight, selectedPage);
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
          canvas.text(x, 11, `分析列表：${analysisTabs.map(([id, label]) => `${id === tabId ? '›' : ' '}${label}`).join('  ')} · 第 ${page + 1}/${pageCount} 页 · h/l 切换 [/] 翻页`, t.accent);
          rows = list.slice(page * pageSize, (page + 1) * pageSize);
          if (!rows.length) canvas.text(x, 12, `${tabName}暂无学生数据`, t.dim);
        } else { rows = []; canvas.text(x, 9, '暂无已生成的课堂分析；按 a 发起生成', t.dim); }
      } else {
        rows = app.features.onlineStudents;
      }
    }
  } else if (app.featurePage === 'evaluation' && !app.features.report && !app.featureDetail) {
    canvas.text(x, 6, '选择班级后按 Enter 读取综合评价；排序键 s 可切换', t.dim);
    rows = app.evaluationClasses;
  } else if (app.featurePage === 'evaluation' && app.features.report && !app.featureDetail) {
    const r = app.features.report;
    canvas.text(x, 6, `${r.class_info?.grade_name || ''}${r.class_info?.name || ''} · ${r.subject_name || '全部学科'} · ${r.start_date} 至 ${r.end_date} · ${app.featureType === 'student' ? '学生' : '小组'}`, t.dim);
    const stats = r[`${app.featureType}_summary`] || {};
    canvas.text(x, 7, `累计 ${stats.total_score ?? '-'} 分  加分 ${stats.add_score ?? '-'}  扣分 ${stats.deduct_score ?? '-'}  评价 ${stats.evaluation_count ?? '-'}`, t.good);
  } else if (app.featureDetail) {
    const s = app.features.detail?.summary || {};
    canvas.text(x, 6, `累计 ${s.total_score ?? '-'} 分  加分 ${s.add_score ?? '-'}  扣分 ${s.deduct_score ?? '-'}  次数 ${s.evaluation_count ?? '-'}`, t.good);
  }
  if (app.classroomPhotoPathInput !== null && app.page === 'features' && app.featurePage === 'classroom' && app.classroomView === 'live') {
    const value = `${' '.repeat(1)}图片路径：${app.classroomPhotoPathInput}`;
    canvas.text(x, 12, clip(value, contentWidth), t.accent);
  }
  const rowY = app.featurePage === 'classroom' && app.classroomView === 'analysis' ? 13 : 9;
  const visibleRows = Math.max(1, height - rowY - 3);
  const start = Math.max(0, Math.min(app.featureIndex - Math.floor(visibleRows / 2), Math.max(0, rows.length - visibleRows)));
  rows.slice(start, start + visibleRows).forEach((row, i) => {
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
    else if (app.featurePage === 'classroom' && app.classroomView === 'live') text = `${idx + 1}. ${row.name || row.stu_name || ''}  ${row.group_name || ''}  ${row.score ?? ''}分`;
    else if (app.featurePage === 'classroom' && app.classroomView === 'analysis') text = `${row.stu_name || ''}  ${row.value ?? '-'}  ${row.all_num !== undefined ? `答题 ${row.all_num} 错 ${row.wrong_num ?? 0} 半对 ${row.half_num ?? 0}` : ''}`;
    else if (app.featurePage === 'classroom') text = `${app.classroomScoreSelection?.has(Number(row.stu_id)) ? '[x]' : '[ ]'} ${row.stu_name || ''}  状态 ${Number(row.online_status) === 1 ? '在线' : '离线'}  学生ID ${row.stu_id ?? '-'}`;
    else if (app.featureDetail) text = `${row.add_time || ''}  ${row.subject_name || ''}  ${Number(row.score) > 0 ? '+' : ''}${row.score ?? ''}  ${row.content || ''}  ${row.teacher_name || ''}`;
    else text = `${row.name || ''}  总分 ${row.total_score ?? ''}  加 ${row.add_score ?? ''}  扣 ${row.deduct_score ?? ''}  评价 ${row.evaluation_count ?? ''}${row.member_count ? `  成员 ${row.member_count}` : ''}`;
    canvas.text(x, rowY + i, `${active ? '›' : ' '} ${text}`, active ? t.accent : t.fg, null, active);
    app.hits.push({ x, y: rowY + i, w: contentWidth, h: 1, action: 'feature-row', data: idx });
  });
  if (!rows.length) {
    // 功能页与讲义浏览页共用行 9，这里只给通用空态，讲义提示只在浏览页出现。
    const empty = app.busy ? '正在读取…' : '暂无数据。按 r 重试或切换页面。';
    canvas.text(x, 9, empty, t.dim);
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
    ['lesson-analysis', '[4 课堂分析]'], ['moral', '[5 德育考评]'],
    ['moral-templates', '[6 模板]'], ['moral-praise', '[7 表扬警示]'],
  ];
  if (width >= 80) tabs.push(['moral-settings', '[8 设置]']);
  tabs.push(['recorded', '[9 录播]']);
  tabs.push(['study', '[0 学情]']);
  tabs.push(['smart-push', '[P 智能推送]']);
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
  const title = app.rosterTool ? '班级与学生' : ({ handouts: '讲义', tasks: '作业', exams: '考试', 'lesson-analysis': '课堂分析', study: '学情分析', moral: '德育考评', 'moral-templates': '德育模板', 'moral-praise': '表扬警示', 'moral-settings': '德育设置', recorded: '课堂录播', 'smart-push': '智能推送' }[app.browsePage] || '教学资源');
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
    if (app.recordedDetail) return renderRecordedDetail(app, canvas, t, x, width, height);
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
    if (app.browsePage === 'handouts' && app.handoutSharePicker) return renderHandoutShare(app, canvas, t, x, width, height);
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
    if (app.correctionView) return renderCorrection(app, canvas, t, x, width, height);
    if (app.publishPicker) return renderPublishPicker(app, canvas, t, x, width, height);
    if (app.objectResultView) return renderObjectResult(app, canvas, t, x, width, height);
    if (app.moveChapterPicker) return renderMoveChapterPicker(app, canvas, t, x, width, height);
    if (app.taskChapterPicker) return renderTaskChapterPicker(app, canvas, t, x, width, height);
    if (app.taskDetail) return renderTaskDetail(app, canvas, t, x, width, height);
    if (app.examDetail) return renderExamDetail(app, canvas, t, x, width, height);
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
    if (app.browsePage === 'tasks') text = `${row.name || ''}  状态 ${row.publish_status ?? row.send_status ?? '-'}`;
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
  put(height - 2, 's 评分详情 · t 工具使用 · w 查看讲义 · h/l 切换页签 · Esc 返回', t.muted);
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
  canvas.text(x + 26, pageY, `第 ${page}/${pages} 页 · 共 ${total} 条 · 本页 ${rows.length} 条`, t.muted);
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
  const buttons = [['结果', 'result'], ['分享', 'share'], ['修改', 'edit'], ['发送', 'send'], ['复制', 'copy'], ['移动', 'move']];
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
  putField('content', `内容 ${edit.resources.length} 项 · 分值${edit.scoreSet ? '自定义' : '不设置'}${hint('（Enter 选题 · x 移除 · s 填分 · v 开关）')}`);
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
  if (app.editResourcePicker) return renderEditResourcePicker(app, canvas, t, x, width, height);
  if (app.scoreEditor) return renderScoreEditor(app, canvas, t, x, width, height);
  drawConfirmDialog(app, canvas, t, width);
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
  put(1, '5G 高效课堂 / 讲义结果', t.accent, true);
  const cls = view.classes[view.classIndex];
  put(2, clip(`「${view.handoutName}」· ${cls?.name || '-'} · Tab 切换班级 · r 刷新 · Esc 返回`, width - x - 2), t.dim);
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
  put(height - 1, `Coral ${app.theme} · 分享讲义`, t.muted);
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
  canvas.box(dx, dy, boxWidth, boxHeight, '切换账号');
  const put = (row, text, fg = t.fg, bold = false) => canvas.text(dx + 3, dy + row, clip(text, boxWidth - 6), fg, null, bold, boxWidth - 6);
  put(2, `本机 ${rows} 个账号 · ↑↓ 选择`, t.dim);
  const visibleRows = Math.max(1, boxHeight - 7);
  const start = Math.max(0, Math.min(picker.index - Math.floor(visibleRows / 2), Math.max(0, rows - visibleRows)));
  picker.items.slice(start, start + visibleRows).forEach((item, i) => {
    const idx = start + i;
    const active = idx === picker.index, current = item.uid === app.currentAccountUid;
    const label = `${active ? '›' : ' '} ${current ? '●' : ' '} ${item.name || `教师 ${item.uid}`}${item.schoolName ? ` · ${item.schoolName}` : ''}`;
    put(3 + i, `${label}${current ? '（当前）' : ''}`, active ? t.accent : current ? t.good : t.fg, active);
    app.hits.push({ x: dx + 2, y: dy + 3 + i, w: boxWidth - 4, h: 1, action: 'account-row', data: idx });
  });
  const footerY = dy + boxHeight - 3;
  const add = '[a 添加账号]', del = '[d 移除]', close = '[Esc 关闭]';
  canvas.text(dx + 3, footerY, add, t.accent);
  canvas.text(dx + 3 + textWidth(add) + 2, footerY, del, t.amber);
  canvas.text(dx + 3 + textWidth(add) + textWidth(del) + 4, footerY, close, t.dim);
  app.hits.push({ x: dx + 3, y: footerY, w: textWidth(add), h: 1, action: 'account-key', data: 'a' });
  app.hits.push({ x: dx + 3 + textWidth(add) + 2, y: footerY, w: textWidth(del), h: 1, action: 'account-key', data: 'd' });
  app.hits.push({ x: dx + 3 + textWidth(add) + textWidth(del) + 4, y: footerY, w: textWidth(close), h: 1, action: 'account-key', data: 'b' });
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
  put(2, '只读视图 · Esc 或 b 返回讲义列表', t.dim);
  put(4, `名称：${detail.name || '-'}`, t.fg, true);
  const share = { 1: '个人使用', 2: '本校共享' }[Number(detail.share_type)] || '未设置';
  const classes = (detail.class_list || []).map(c => c.name || `班级 ${c.id}`).filter(Boolean);
  put(5, `讲义 ID：${detail.id ?? detail.tea_handouts_id ?? '-'}  目录 ${detail.catalog_id ?? '-'}  分享 ${share}  上课时间 ${detail.start_time || '-'}`, t.muted);
  put(6, `适用班级：${classes.length ? classes.join('、') : '未设置'}`, t.fg);
  const resources = detail.resource_list || detail.resourceList || [];
  put(8, `内容 ${resources.length} 项：`, t.fg, true);
  resources.slice(0, Math.max(1, height - 12)).forEach((item, i) => {
    const type = ({ 0: '分组', 1: '习题', 2: '素材' })[Number(item.resource_type)] || `类型 ${item.resource_type}`;
    const label = item.name || (item.content ? String(item.content).replace(/<[^>]+>/g, '').slice(0, 40) : item.resource_id);
    put(9 + i, `  ${type}  ${label || '-'}  level ${item.level ?? 0}`, t.fg);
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
  put(1, `5G 高效课堂 / ${view.kind === 'task' ? '作业' : '考试'}结果${view.mode === 'questions' ? ' · 题目正确率' : ''}`, t.accent, true);
  const cls = view.classes[view.classIndex];
  put(2, clip(`「${view.name}」· ${cls?.name || '-'} · Tab 切换班级 · q ${view.mode === 'questions' ? '回学生' : '看题目'} · r 刷新 · Esc 返回`, width - x - 2), t.dim);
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
  put(1, '5G 高效课堂 / 作业详情', t.accent, true);
  put(2, '只读视图 · p 发布 · x 结果 · k 批改 · Esc 或 b 返回作业列表', t.dim);
  put(4, `名称：${detail.name || view.row?.name || '-'}`, t.fg, true);
  const receive = { 1: '按班级', 2: '按小组', 3: '按学生' }[Number(detail.receive_type)] || '按班级';
  const correction = { 1: '老师批改', 2: '组长批改', 3: '学生互批' }[Number(detail.correction_type)] || '-';
  const share = { 1: '个人使用', 2: '本校共享' }[Number(detail.share_type)] || '未设置';
  const classes = Object.values(detail.class_dict || {}).map(c => c.name || c.class_name).filter(Boolean);
  put(5, `任务 ID：${detail.tea_task_id ?? detail.id ?? '-'}  分享：${share}  收件：${receive}  批改：${correction}`, t.muted);
  put(6, `发布：${detail.start_time || '-'}  截止：${detail.end_time || '-'}`, t.fg);
  put(7, `班级：${classes.length ? classes.join('、') : (view.row?.class_name || '-')}`, t.fg);
  const resources = detail.resource_list || [];
  put(9, `内容 ${resources.length} 项：`, t.fg, true);
  const visible = Math.max(1, height - 13);
  resources.slice(0, visible).forEach((item, i) => {
    const label = (item.content || item.display_name || item.name || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, Math.max(8, width - x - 16));
    put(10 + i, `  ${i + 1}. ${label || `资源 ${item.resource_id}`}`, t.fg);
  });
  if (!resources.length) put(10, '该作业没有题目内容', t.dim);
  put(height - 3, app.message, t.good);
  put(height - 2, '接口：/tea/test/common/task/info/?tea_task_id=&class_id=&is_filter=0', t.muted);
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
  put(2, '只读视图 · p 发布 · x 结果 · k 批改 · Esc 或 b 返回考试列表', t.dim);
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

// 阅卷列表：网页 correct_list 只读视图，按班级列出题目与作答情况。
function renderCorrection(app, canvas, t, x, width, height) {
  canvas.fill(x, 3, width - x - 1, height - 4, t.bg);
  const view = app.correctionView;
  const put = (row, text, fg = t.fg, bold = false) => {
    canvas.fill(x, row, width - x - 1, 1, t.bg);
    canvas.text(x, row, text, fg, null, bold, width - x - 2);
  };
  put(1, `5G 高效课堂 / ${view.kind === 'task' ? '作业' : '考试'}阅卷`, t.accent, true);
  const cls = view.classes[view.classIndex];
  put(2, clip(`「${view.name}」· ${cls?.name || '-'} · Tab 切换班级 · r 刷新 · Esc 返回`, width - x - 2), t.dim);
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
  if (!view.questions.length) put(8, app.busy ? '正在读取…' : '该班级暂无待阅卷题目（批改数据在网页端完成）', t.dim);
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
  if (!app.accountPicker) {
    if (app.studyFilters) return renderStudyFilters(app, canvas, t, x, width, height);
    if (app.studyChapterPicker) return renderStudyChapterPicker(app, canvas, t, x, width, height);
    if (app.studyStudentPicker) return renderStudyStudentPicker(app, canvas, t, x, width, height);
    if (app.studyKnowledgeDetail) return renderStudyPointDetail(app, canvas, t, x, width, height);
    if (app.studyScoreObject) return renderStudyScoreObject(app, canvas, t, x, width, height);
    if (app.studyScoreStudent) return renderStudyScoreStudent(app, canvas, t, x, width, height);
    if (app.studyScoreClass) return renderStudyScoreClass(app, canvas, t, x, width, height);
    if (app.studyWorkDetail) return renderStudyWorkDetail(app, canvas, t, x, width, height);
  }
  const viewsTop = tabBottom + 1;
  const views = [['graph', '1 目标图谱'], ['kgraph', '2 知识图谱'], ['knowledge', '3 知识点'], ['score', '4 成绩表'], ['work', '5 任务统计']];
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
  put(infoTop, `${gradeName} · ${classNames} · ${subjectName} · ${app.studyBegin || beginDate}~${app.studyEnd || endDate} · ${who}`, t.dim);
  const degreeName = { 0: '全部', 1: '一颗星', 2: '二颗星', 3: '三颗星', 4: '四颗星', 5: '五颗星' }[Number(app.studyDegree)] || '全部';
  put(infoTop + 1, `教材 ${bookName}${app.studyChapterName ? ` / ${app.studyChapterName}` : ''} · 难度 ${degreeName} · 类型 ${app.studyTypes.map(id => app.studyTypeLabel(id)).join('、') || '未选'}`, t.muted);
  const top = infoTop + 2;
  let rows = 0;
  if (app.studyView === 'graph' || app.studyView === 'kgraph') rows = renderStudyGraphList(app, canvas, t, x, contentWidth, height, top);
  else if (app.studyView === 'knowledge') rows = renderStudyKnowledgeList(app, canvas, t, x, contentWidth, height, top);
  else if (app.studyView === 'score') rows = renderStudyScoreTable(app, canvas, t, x, contentWidth, height, top);
  else rows = renderStudyWorkOverview(app, canvas, t, x, contentWidth, height, top);
  if (!rows) put(top, app.busy ? '正在读取…' : '暂无数据。F 调整筛选，r 重试。', t.dim);
  put(height - 4, '1-5/v 切换视图 · F 筛选 · c 章节 · s 选择学生 · Enter 下钻 · r 刷新 · H 历年学情 · Esc/b 返回', t.muted);
  put(height - 3, app.message, t.good);
  put(height - 2, '学情数据来自 /tea/study/new/*（静态前端证据，无真实抓包样本）', t.muted);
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
  if (rows.length) canvas.text(x, height - 5, clip(`学科 ${rows.length} 个 · Esc 返回任务统计概览`, contentWidth), t.muted);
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
  put(height - 4, '1-4/v 切页签 · L 切级别 · F 筛选 · B 教材 · C 章节 · s 学生 · Enter 下钻 · o 排序 · Esc/b 返回', t.muted);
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
  if (app.page === 'notice') return renderNotice(app, width, height);
  if (app.page === 'features') return renderFeatures(app, width, height);
  if (app.page === 'browse') return renderBrowse(app, width, height);
  if (app.page === 'workspace') return renderWorkspace(app, width, height);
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
  put(1, '5G 高效课堂 / 学生评分', t.accent, true);
  put(2, `${app.className || '暂无班级'}  /  ${app.subject}  /  ${app.history ? '评分记录' : '学生列表'}`, t.dim);
  button(x, 3, '[班级 ›]', 'key', 'c');
  button(x + 10, 3, '[学科 ›]', 'key', 'tab');
  button(x + 20, 3, '[刷新]', 'key', 'r');
  button(x + 29, 3, '[退出]', 'key', 'q');
  put(4, app.live ? (app.busy ? '● 真实 API · 请求处理中…' : '● 真实 API · 本周评分 · 提交将修改真实成绩') : '[测试模式] 离线数据', t.good);
  put(6, app.history ? '评分记录 · 当前班级与学科' : '学生名单', t.fg, true);
  const rows = height - 19;
  app.tableRegion = { x, y: 9, w: contentWidth, h: rows };
  if (app.history) {
    const records = app.store.records.filter(r => r.className === app.className && r.subject === app.subject);
    put(7, `共 ${records.length} 条 · ${app.store.historyTitle || '当前学科'}`, t.muted);
    if (!records.length) put(9, '暂无记录。按 h 返回列表，选择学生后加减分。', t.dim);
    records.slice().reverse().slice(app.historyOffset, app.historyOffset + rows).forEach((r, i) => put(9 + i, `${r.time}  ${r.name}  ${signed(r.delta)} 分`, r.delta > 0 ? t.good : t.accent));
  } else {
    if (!app.students.length) put(9, app.busy ? '正在读取学生…' : '暂无学生或数据未加载，请按 r 刷新。', t.dim);
    put(8, '选择   姓名              学生 ID       积分', t.muted);
    const start = Math.max(0, app.cursor - rows + 1);
    app.students.slice(start, start + rows).forEach((student, index) => {
      const active = index + start === app.cursor;
      hit(x, 9 + index, contentWidth, 'student', index + start);
      hit(x + 2, 9 + index, 3, 'check', index + start);
      if (active) canvas.fill(x, 9 + index, contentWidth, 1, t.select);
      const name = student.name + ' '.repeat(Math.max(0, 14 - textWidth(student.name)));
      put(9 + index, `${active ? '›' : ' '} ${app.selected.has(student.id) ? '[x]' : '[ ]'}  ${name}  ${student.id}        ${signed(student.scores[app.subject] || 0)}`, active ? t.accent : t.fg, active);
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
  put(height - 4, '↑↓ 移动  空格 选择  a 全选  + / - 加减分  2 / 3 加分', t.dim);
  put(height - 3, 's 分数  h 明细  c 班级  Tab 学科  r 刷新  t 主题  U 账号  N 通知  q 退出', t.muted);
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
  return canvas.output();
}

module.exports = { render, clip, themes, Canvas, textWidth };
