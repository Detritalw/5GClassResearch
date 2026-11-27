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

function render(app, width = 100, height = 30) {
  const t = themes[app.theme];
  const canvas = new Canvas(width, height, t);
  if (width < 64 || height < 22) {
    canvas.text(1, 0, '请将终端放大至至少 64 列 × 22 行；按 q 退出。', t.accent);
    return canvas.output();
  }
  const sidebar = width >= 100 ? 28 : 0;
  if (sidebar) {
    canvas.fill(0, 0, sidebar, height - 1, t.raised);
    for (let y = 0; y < height - 1; y++) canvas.text(27, y, '│', t.border);
    canvas.text(3, 1, '✦ 5G 课堂', t.accent, null, true);
    canvas.text(3, 3, '学生评分', app.history ? t.dim : t.accent);
    canvas.text(3, 4, '评分记录  [h]', app.history ? t.accent : t.dim);
    canvas.text(3, 6, '班级 ›  [c 切换]', t.muted);
    [...app.store.classes.keys()].forEach((name, index) => {
      const active = index === app.classIndex;
      if (active) canvas.fill(1, 7 + index, 25, 1, t.select);
      canvas.text(2, 7 + index, `${active ? '›' : ' '} ${name}`, active ? t.accent : t.dim, null, active);
    });
    canvas.text(3, 11, '学科 ›  [Tab 切换]', t.muted);
    app.store.subjects.forEach((name, index) => canvas.text(3, 12 + index, `${index === app.subjectIndex ? '›' : ' '} ${name}`, index === app.subjectIndex ? t.accent : t.dim));
    canvas.text(3, height - 4, '◐ 主题  [t 切换]', t.dim);
    canvas.text(3, height - 3, app.live ? `● ${app.store.user}` : '○ 测试模式', t.muted);
  }
  const x = sidebar + 2, contentWidth = canvas.width - x - 2;
  const put = (row, text, fg = t.fg, bold = false) => canvas.text(x, row, text, fg, null, bold, contentWidth);
  put(1, '5G 高效课堂 / 学生评分', t.accent, true);
  put(2, `${app.className}  /  ${app.subject}  /  ${app.history ? '评分记录' : '学生列表'}`, t.dim);
  put(4, app.live ? (app.busy ? '● 真实 API · 请求处理中…' : '● 真实 API · 本周评分 · 提交将修改真实成绩') : '[测试模式] 离线数据', t.good);
  put(6, app.history ? '评分记录 · 当前班级与学科' : '学生名单', t.fg, true);
  const rows = height - 18;
  if (app.history) {
    const records = app.store.records.filter(r => r.className === app.className && r.subject === app.subject);
    put(7, `共 ${records.length} 条 · ${app.store.historyTitle || '当前学科'}`, t.muted);
    if (!records.length) put(9, '暂无记录。按 h 返回列表，选择学生后加减分。', t.dim);
    records.slice(-rows).reverse().forEach((r, i) => put(9 + i, `${r.time}  ${r.name}  ${signed(r.delta)} 分`, r.delta > 0 ? t.good : t.accent));
  } else {
    if (!app.students.length) put(9, app.busy ? '正在读取学生…' : '暂无学生或数据未加载，请按 r 刷新。', t.dim);
    put(7, '选择   姓名              学生 ID       积分', t.muted);
    const start = Math.max(0, app.cursor - rows + 1);
    app.students.slice(start, start + rows).forEach((student, index) => {
      const active = index + start === app.cursor;
      if (active) canvas.fill(x, 9 + index, contentWidth, 1, t.select);
      const name = student.name + ' '.repeat(Math.max(0, 14 - textWidth(student.name)));
      put(9 + index, `${active ? '›' : ' '} ${app.selected.has(student.id) ? '[x]' : '[ ]'}  ${name}  ${student.id}        ${signed(student.scores[app.subject] || 0)}`, active ? t.accent : t.fg, active);
    });
  }
  put(height - 8, `已选 ${app.selected.size} 人 · 未勾选时对光标所在学生操作`, t.dim);
  put(height - 7, '─'.repeat(contentWidth), t.border);
  put(height - 6, `› ${app.message}`, t.dim);
  put(height - 5, '─'.repeat(contentWidth), t.border);
  put(height - 4, '↑↓ 移动  空格 选择  a 全选  + / - 加减分  2 / 3 加分', t.dim);
  put(height - 3, 's 分数  h 明细  c 班级  Tab 学科  r 刷新  t 主题  q 退出', t.muted);
  put(height - 2, `Coral ${app.theme} · Node.js · ${app.live ? '真实 API / 凭据仅存内存' : '测试数据'}`, t.muted);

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
    canvas.box(dx, dy, dialogWidth, dialogHeight, app.pending ? '确认评分' : '自定义分数');
    const label = (row, text, fg = t.fg) => canvas.text(dx + 3, dy + row, text, fg, null, false, dialogWidth - 6);
    if (app.pending) {
      label(3, `${app.className} / ${app.subject}`);
      label(4, `${app.pending.ids.size} 人 · 每人 ${signed(app.pending.delta)} 分`, t.accent);
      visibleNames.forEach((line, index) => label(5 + index, line, t.dim));
      label(6 + visibleNames.length, '[y] 确认    [n / Esc] 取消', t.good);
      label(7 + visibleNames.length, app.live ? '此操作将修改真实成绩，提交后无法在此撤销' : '仅修改测试数据', t.muted);
    } else {
      label(3, '请输入 -999 到 999 之间的非零整数', t.dim);
      label(4, `› ${app.input}▏`, t.accent);
      label(6, '[Enter] 继续    [Esc] 取消', t.good);
    }
  }
  return canvas.output();
}

module.exports = { render, clip, themes };
