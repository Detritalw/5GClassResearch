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
    ['classroom', '上课'], ['browse', '教学资源'], ['history', '评分记录'], ['workspace', 'API 工作台'],
  ] : [['score', '学生评分'], ['history', '评分记录']];
  let navY = 3;
  for (const [id, label] of navTabs) {
    const active = (id === 'score' && app.page === 'score' && !app.history) ||
      (id === 'history' && app.page === 'score' && app.history) ||
      (id === 'classes' && app.page === 'features' && (app.featurePage === 'classes' || app.featurePage === 'students')) ||
      (id === 'evaluation' && app.page === 'features' && app.featurePage === 'evaluation') ||
      (id === 'classroom' && app.page === 'features' && app.featurePage === 'classroom') ||
      (id === 'browse' && app.page === 'browse') ||
      (id === 'workspace' && app.page === 'workspace');
    if (active) canvas.fill(1, navY, 25, 1, t.select);
    canvas.text(2, navY, clip(`${active ? '›' : ' '} ${label}`, 23), active ? t.accent : t.dim, null, active);
    tools.hit(1, navY, 25, 'main-tab', id);
    navY += 1;
  }
  canvas.text(3, navY + 1, '班级 ›  [c 切换]', t.muted);
  const classY = navY + 2;
  const classRows = Math.max(1, Math.min(3, Math.floor((height - classY - 8) / 2)));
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
  if (app.featurePage === 'classes') {
    canvas.text(x, 6, '班级列表 · Enter 查看班级学生 · Tab 切换到学生名册', t.dim);
  } else if (app.featurePage === 'students') {
    canvas.text(x, 6, `${app.selectedFeatureClass?.grade_name || ''} ${app.selectedFeatureClass?.name || app.selectedFeatureClass?.class_name || ''} · 班级学生名册`, t.dim);
  } else if (app.featurePage === 'classroom' && !app.features.classroomWorkspace) {
    canvas.text(x, 6, '↑↓ 选择班级 · Enter 初始化/进入课堂工作台（需确认）· 标记「进行中」的班级已有课堂', t.dim);
  } else if (app.featurePage === 'classroom') {
    const info = app.features.classroomInfo || {};
    if (app.features.classroomWorkspace) {
      const online = Number(info.online_num) || 0;
      canvas.text(x, 6, `${info.class_name || '课堂信息'} · 课堂 ID ${info.lesson_id ?? '-'} · 在线 ${online}/${info.total_num ?? '-'} · ${info.tea_name || ''}`, t.dim);
      // 工作台视图切换：学生名册 / 课堂内容
      const studentsLabel = `${app.classroomView === 'students' ? '›' : ' '} [s 学生名册]`;
      const contentLabel = `${app.classroomView === 'content' ? '›' : ' '} [c 课堂内容]`;
      canvas.text(x, 7, studentsLabel + '  ' + contentLabel, app.classroomView === 'students' ? t.accent : t.good);
      app.hits.push({ x, y: 7, w: textWidth(studentsLabel), h: 1, action: 'classroom-view', data: 's' });
      app.hits.push({ x: x + textWidth(studentsLabel) + 2, y: 7, w: textWidth(contentLabel), h: 1, action: 'classroom-view', data: 'c' });
      // 操作按钮右对齐，窄屏时按「结束课堂 > 生成分析 > 刷新」优先级从右往左排布，避免互相覆盖。
      let bx = canvas.width - 2;
      for (const [label, action, data] of [['[x 结束课堂]', 'feature-key', 'x'], ['[a 生成分析]', 'feature-key', 'a'], ['[r 刷新学生]', 'classroom-refresh', null]]) {
        const w = textWidth(label);
        bx -= w;
        if (bx <= x + textWidth(studentsLabel) + textWidth(contentLabel) + 6) break;
        button(bx, 7, label, action, data);
        bx -= 1;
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
        canvas.text(cx + 1, 8, app.classroomContentTab === 'handouts' ? 'e 结束选中讲义的下发（需确认）' : '内容来自课堂初始化响应', t.muted);
        rows = app.classroomContentRows;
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
  const visibleRows = Math.max(1, height - 12);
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
      if (app.classroomContentTab === 'handouts') text = `${row.name || ''}  ${row.book_name || ''}  内容 ${Array.isArray(row.q_list) ? row.q_list.length : 0} 项  发送状态 ${row.send_status ?? '-'}  讲义 ${row.object_id ?? '-'}`;
      else if (app.classroomContentTab === 'tasks') text = `${row.name || ''}  作业 ${row.object_id ?? row.id ?? '-'}  状态 ${row.send_status ?? '-'}`;
      else if (app.classroomContentTab === 'exams') text = `${row.name || ''}  考试 ${row.object_id ?? row.id ?? '-'}  状态 ${row.send_status ?? '-'}`;
      else text = `${row.name || ''}  状态 ${row.status ?? '-'}  权限 ${row.id ?? '-'}`;
    }
    else if (app.featurePage === 'classroom') text = `${row.stu_name || ''}  状态 ${Number(row.online_status) === 1 ? '在线' : '离线'}  学生ID ${row.stu_id ?? '-'}`;
    else if (app.featureDetail) text = `${row.add_time || ''}  ${row.subject_name || ''}  ${Number(row.score) > 0 ? '+' : ''}${row.score ?? ''}  ${row.content || ''}  ${row.teacher_name || ''}`;
    else text = `${row.name || ''}  总分 ${row.total_score ?? ''}  加 ${row.add_score ?? ''}  扣 ${row.deduct_score ?? ''}  评价 ${row.evaluation_count ?? ''}${row.member_count ? `  成员 ${row.member_count}` : ''}`;
    canvas.text(x, 9 + i, `${active ? '›' : ' '} ${text}`, active ? t.accent : t.fg, null, active);
    app.hits.push({ x, y: 9 + i, w: contentWidth, h: 1, action: 'feature-row', data: idx });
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
  const tabs = [
    ['handouts', '[1 讲义]'], ['tasks', '[2 作业]'], ['exams', '[3 考试]'],
    ['lesson-analysis', '[4 课堂分析]'], ['moral', '[5 德育考评]'],
    ['moral-templates', '[6 模板]'], ['moral-praise', '[7 表扬警示]'],
  ];
  const title = { handouts: '讲义', tasks: '作业', exams: '考试', 'lesson-analysis': '课堂分析', moral: '德育考评', 'moral-templates': '德育模板', 'moral-praise': '表扬警示', 'moral-settings': '德育设置' }[app.browsePage] || '教学资源';
  canvas.text(x, 1, `5G 高效课堂 / ${title}`, t.accent, null, true);
  canvas.text(x, 2, app.live ? '生产数据来自教师账号授权 API · 删除与保存操作需逐项确认' : '测试数据模式 · 不连接生产业务 API', t.dim);
  let tabX = x;
  for (const [id, label] of tabs) {
    canvas.text(tabX, 4, label, id === app.browsePage ? t.accent : t.dim, null, id === app.browsePage);
    app.hits.push({ x: tabX, y: 4, w: textWidth(label), h: 1, action: 'browse-tab', data: id });
    tabX += textWidth(label) + 2;
  }
  // 刷新/返回放在标题行右侧，避免与底部 tabs 在窄屏重叠。
  app.hits.push({ x: width - 20, y: 3, w: 8, h: 1, action: 'browse-key', data: 'r' });
  canvas.text(width - 20, 3, '[r 刷新]', t.accent);
  app.hits.push({ x: width - 12, y: 3, w: 8, h: 1, action: 'browse-back' });
  canvas.text(width - 12, 3, '[b 返回]', t.accent);
  // 账号面板打开时压在最上层，覆盖层暂时让位，关闭后回到原状态。
  if (!app.accountPicker) {
    // 讲义内容选择器覆盖列表区
    if (app.browsePage === 'handouts' && app.handoutPicker) return renderHandoutPicker(app, canvas, t, x, width, height);
    // 讲义结果 / 分享 / 复制移动 / 发送 / 章节 / 编辑 / 详情覆盖列表区
    if (app.browsePage === 'handouts' && app.handoutResultView) return renderHandoutResult(app, canvas, t, x, width, height);
    if (app.browsePage === 'handouts' && app.handoutSharePicker) return renderHandoutShare(app, canvas, t, x, width, height);
    if (app.browsePage === 'handouts' && app.handoutCatalogDialog) return renderHandoutCatalogDialog(app, canvas, t, x, width, height);
    if (app.browsePage === 'handouts' && app.handoutSendPicker) return renderHandoutSendPicker(app, canvas, t, x, width, height);
    // 讲义章节选择器覆盖列表区
    if (app.browsePage === 'handouts' && app.handoutChapterPicker) return renderHandoutChapterPicker(app, canvas, t, x, width, height);
    // 讲义编辑表单覆盖列表区
    if (app.browsePage === 'handouts' && app.handoutEdit) return renderHandoutEdit(app, canvas, t, x, width, height);
    // 讲义只读详情覆盖列表区
    if (app.browsePage === 'handouts' && app.handoutDetail) return renderHandoutDetail(app, canvas, t, x, width, height);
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
  } else {
    canvas.text(x, 6, 'r 刷新 · ↑↓ 选择 · 1-7 切换页面', t.dim);
  }
  const rows = app.browseRows || [];
  const visibleRows = Math.max(1, height - 12);
  const start = Math.max(0, Math.min(app.browseIndex - Math.floor(visibleRows / 2), Math.max(0, rows.length - visibleRows)));
  rows.slice(start, start + visibleRows).forEach((row, i) => {
    const idx = start + i, active = idx === app.browseIndex;
    let text;
    if (app.browsePage === 'tasks') text = `${row.name || ''}  状态 ${row.publish_status ?? row.send_status ?? '-'}`;
    else if (app.browsePage === 'exams') text = `${row.name || ''}  考试ID ${row.id ?? row.tea_exam_id ?? '-'}`;
    else if (app.browsePage === 'lesson-analysis') text = `${row.class_name || row.cls_name || ''}  ${row.lesson_date || row.lesson_start_date || ''}  分析ID ${row.lesson_analysis_id ?? '-'}`;
    else if (app.browsePage === 'moral') text = `${row.e_name || ''}  ${row.date || ''}  考评ID ${row.eid ?? '-'}`;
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
  if (app.browsePage === 'moral-templates') canvas.text(x, height - 3, `m 删除选中模板（需确认） · ${app.message}`, t.good);
  else canvas.text(x, height - 3, app.message, t.good);
  canvas.text(x, height - 2, '来源：静态抓包研究的讲义/作业/考试/课堂分析/德育接口', t.muted);
  canvas.text(x, height - 1, `Coral ${app.theme} · 教学资源浏览`, t.muted);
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

function render(app, width = 100, height = 30) {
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
  put(height - 3, 's 分数  h 明细  c 班级  Tab 学科  r 刷新  t 主题  U 账号  q 退出', t.muted);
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
