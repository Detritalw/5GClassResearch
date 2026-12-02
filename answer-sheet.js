// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

const { ApiError } = require('./api');
const { createHash } = require('node:crypto');

const REGISTRATION = Object.freeze({ inset: 10, size: 3, topLeftWidth: 4.5, clearance: 1.5 });
const COLUMN_GAP = 8;
const FOOTER_HEIGHT = 9;
const BLOCK_GAP = 2;
const CHOICE_GAP = 4;
const OPTION_GAP = 0.7;
const CHOICE_ROW_HEIGHT = 7;
const DEFAULT_CHOICE_COLUMNS = 5;
const DEFAULT_CHOICE_GROUP_SIZE = 5;
const DEFAULT_LINES = 4;
const IDENTITY_MODES = Object.freeze(['填涂', '条码+填涂']);
const TYPE_LABELS = Object.freeze({ 1: '单选题', 2: '多选题', 3: '判断题', 4: '连线题', 5: '填空题', 6: '主观题', 7: '语音题' });
const DEFAULT_NOTICE = [
  '1. 答题前，请将姓名、班级、准考证号填写清楚，并认真核对条形码上的信息。',
  '2. 选择题必须使用2B铅笔填涂；非选择题必须使用0.5毫米黑色签字笔书写，字体工整，笔迹清楚。',
  '3. 严格按照题号在相应答题区域内作答，超出答题区域书写的答案无效；在草稿纸、试题卷上答题无效。',
  '4. 保持卡面清洁，不折叠，不破损，不要打孔，不要使用涂改液、修正带。',
].join('\n');

const fail = message => { throw new ApiError(message); };
const clone = value => JSON.parse(JSON.stringify(value));
const round = value => Math.round(Number(value) * 1000) / 1000 || 0;
const integer = (value, fallback, min, max) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.round(number))) : fallback;
};

function plainText(value) {
  return String(value == null ? '' : value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:nbsp|amp|lt|gt|quot);/g, entity => ({ '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' })[entity])
    .replace(/\s+/g, ' ')
    .trim();
}

function previewData(preview) {
  const data = preview?.data?.questions ? preview.data : preview;
  if (!data || !Array.isArray(data.questions) || !data.questions.length) fail('试卷没有可用于答题卡的题目');
  return data;
}

function answerQuestions(preview) {
  const data = previewData(preview);
  const rows = [];
  let questionNumber = 0;
  for (const group of data.questions) {
    if (!Array.isArray(group?.q_list)) fail('试卷题组数据不完整');
    for (const question of group.q_list) {
      if (!question || !Array.isArray(question.ask_list) || !question.ask_list.length) fail('试卷题目或小问数据不完整');
      const questionId = Number(question.q_id ?? question.id);
      if (!Number.isSafeInteger(questionId) || questionId <= 0) fail('答题卡试题 ID 无效');
      questionNumber += 1;
      const parentId = String(questionId), asks = question.ask_list;
      for (const [askIndex, ask] of asks.entries()) {
        const askId = Number(ask.ask_id ?? ask.id);
        if (!Number.isSafeInteger(askId) || askId <= 0) fail(`第 ${questionNumber} 题的答题卡小问 ID 无效`);
        const rawDisplay = Number(ask.display || (ask.type === '连线题' ? 4 : asks.length > 1 ? 6 : 1));
        const display = [61, 62].includes(rawDisplay) ? 6 : rawDisplay;
        const type = TYPE_LABELS[display] || plainText(ask.type || question.type) || (ask.linkOptions || question.linkOptions ? '连线题' : '主观题');
        const rawOptions = Array.isArray(ask.options) ? ask.options : Array.isArray(ask.option_list) ? ask.option_list : [];
        const options = rawOptions.map((option, index) => ({
          label: plainText(typeof option === 'string' ? ask.optionLabels?.[index] || String.fromCharCode(65 + index) : option?.option) || String.fromCharCode(65 + index),
        }));
        const answer = ask.right_ans_content ?? ask.answer ?? '';
        const answerList = Array.isArray(answer) ? answer.map(plainText) : String(answer).split(/[;；]/).map(plainText).filter(Boolean);
        const inferredBlanks = Array.isArray(ask.fill_score)
          ? ask.fill_score.length
          : (String(ask.content || '').match(/_{2,}/g) || []).length || answerList.length || 1;
        const score = Number(ask.score ?? ask.full ?? question.score ?? 0);
        if (!Number.isFinite(score) || score < 0) fail(`第 ${questionNumber} 题分值无效`);
        rows.push({
          key: asks.length > 1 ? `${parentId}:${askId}` : parentId,
          parentId,
          no: asks.length > 1 ? `${questionNumber}（${askIndex + 1}）` : String(questionNumber),
          type, display, score,
          options: type === '判断题' ? [{ label: '√' }, { label: '×' }] : options,
          blanks: type === '填空题' ? Math.max(1, inferredBlanks) : 0,
          blankWidths: Array.from({ length: type === '填空题' ? Math.max(1, inferredBlanks) : 1 }, (_, index) => {
            const value = plainText(answerList[index] || '');
            return Math.max(20, Math.min(75, Array.from(value).reduce((sum, char) => sum + (/[\u3400-\u9fff]/.test(char) ? 5 : 2.5), 0)));
          }),
          lines: integer(ask.lines, 6, 2, 50),
        });
      }
    }
  }
  if (!rows.length) fail('试卷没有可生成答题卡的小问');
  return rows;
}

function measure(value) {
  return Array.from(String(value)).reduce((sum, char) => sum + (char.codePointAt(0) > 127 ? 3 : 1.8), 0);
}

function settingsFor(source) {
  const setting = {
    style: 'ruled', height: Math.max(55, 10 * source.lines + 10), lineHeight: 10,
    blankPerRow: 3, blankWidth: 0, blankWidths: [], words: 600, image: null, breakBefore: false,
  };
  if (setting.style === 'english') setting.style = 'ruled';
  return setting;
}

function layoutHeader(config, columnWidth) {
  const narrow = columnWidth < 145;
  const mode = IDENTITY_MODES.includes(config.identity) ? config.identity : '填涂';
  const hasBarcode = mode === '条码+填涂';
  const sideNotice = !narrow;
  const noticeFont = sideNotice ? 2.2 : 2.35;
  const lineWidth = sideNotice ? 0.25 * (columnWidth - 4) : columnWidth - 13;
  const charsPerLine = (lineWidth - 6) / noticeFont;
  const lines = String(config.notice || '').split('\n').reduce((total, line) => {
    const width = Array.from(line).reduce((sum, char) => sum + (/[\u3400-\u9fff]/.test(char) ? 1 : 0.6), 0);
    return total + Math.max(1, Math.ceil(width / charsPerLine));
  }, 0);
  const noticeHeight = Math.max(narrow ? 32 : 24, lines * noticeFont * 1.45 + (sideNotice ? 10 : 4));
  let columns, rows, areas;
  if (narrow) {
    columns = hasBarcode ? '1.2fr 1fr' : '1fr';
    rows = [hasBarcode ? 24 : 8, 64, noticeHeight, 7];
    areas = hasBarcode ? ['personal barcode', 'number number', 'notice notice', 'guide guide'] : ['personal', 'number', 'notice', 'guide'];
  } else if (mode === '填涂') {
    columns = '3fr 1fr';
    rows = [8, Math.max(58, noticeHeight), 7];
    areas = ['personal personal', 'number notice', 'guide guide'];
  } else {
    columns = '1.6fr 1.4fr 1fr';
    rows = [24, Math.max(58, noticeHeight - 26), 7];
    areas = ['personal barcode notice', 'number number notice', 'guide guide guide'];
  }
  return { mode, narrow, hasBarcode, sideNotice, noticeFont, noticeHeight, columns, rows, areas, height: rows.reduce((sum, value) => sum + value, 0) + 2 * (rows.length - 1) };
}

function geometryFor(config) {
  const columns = config.paper === 'A3' ? (Number(config.columns) === 2 ? 2 : 3) : 1;
  const width = config.paper === 'A3' ? 420 : 210;
  const height = 297;
  const margin = Math.max(12, REGISTRATION.inset + Math.max(REGISTRATION.size, REGISTRATION.topLeftWidth) + REGISTRATION.clearance);
  const columnWidth = (width - 2 * margin - COLUMN_GAP * (columns - 1)) / columns;
  const header = layoutHeader(config, columnWidth);
  const titleFont = columnWidth < 145 ? 3.7 : 4.6;
  const titleWidth = Array.from(String(config.title || '')).reduce((sum, char) => sum + titleFont * (char.codePointAt(0) > 127 ? 1 : /[MWmw]/.test(char) ? 0.95 : 0.7), 0);
  const titleLines = Math.max(1, Math.ceil(titleWidth / (columnWidth - 4)));
  const titleHeight = Math.max(8, titleLines * titleFont * 1.4 + 0.8);
  return {
    width, height, margin, gap: COLUMN_GAP, footer: FOOTER_HEIGHT, columns, columnWidth,
    usableHeight: height - 2 * margin - FOOTER_HEIGHT, header, titleHeight,
    fullHeader: titleHeight + 5 + header.height, compactHeader: 0,
  };
}

function validateQuestions(config, questions, geometry) {
  const errors = [];
  if (!String(config.title || '').trim()) errors.push('请填写答题卡标题');
  if (String(config.title || '').length > 60) errors.push('答题卡标题最多 60 个字');
  if (String(config.notice || '').length > 500) errors.push('注意事项最多 500 个字');
  if (!questions.length) errors.push('试卷中尚无试题，请先完成组卷');
  if (!Number.isInteger(config.digits) || config.digits < 5 || config.digits > 14) errors.push('准考证号位数须为 5～14 位');
  if (new Set(questions.map(question => question.key)).size !== questions.length) errors.push('试卷中存在重复的题目标识');
  for (const question of questions) {
    if (!Number.isFinite(question.score) || question.score < 0) errors.push(`第 ${question.no} 题分值无效`);
    if (['单选题', '多选题'].includes(question.type) && !question.options.length) errors.push(`第 ${question.no} 题缺少选项`);
    if (question.type === '连线题') errors.push(`第 ${question.no} 题为连线题，当前制卡器尚不支持完整选项排版，不能保存`);
  }
  if (geometry.fullHeader > geometry.usableHeight) errors.push('卡头内容过长，请缩短注意事项');
  return errors;
}

function blankWidth(source, index) {
  const setting = settingsFor(source);
  const configured = Number((setting.blankWidths || [])[index]);
  const inherited = Number((source.blankWidths || [])[index]) || 20;
  const value = Number.isFinite(configured) && configured > 0 ? configured : inherited;
  return Math.max(20, Math.min(100, Number.isFinite(value) ? value : 20));
}

function layoutAnswerSheet(config, questions) {
  const geometry = geometryFor(config);
  const errors = validateQuestions(config, questions, geometry);
  const pages = [];
  let pageIndex = 0, columnIndex = 0;
  const addPage = () => pages.push({
    number: pages.length + 1,
    columns: Array.from({ length: geometry.columns }, (_, index) => ({
      fullHeader: pages.length === 0 && index === 0,
      used: pages.length === 0 && index === 0 ? geometry.fullHeader : geometry.compactHeader,
      blocks: [],
    })),
  });
  addPage();
  const current = () => pages[pageIndex].columns[columnIndex];
  const available = () => geometry.usableHeight - current().used;
  const nextColumn = force => {
    const column = current(), last = column.blocks[column.blocks.length - 1];
    if (force && last) { last.height = geometry.usableHeight - last.top; column.used = geometry.usableHeight + 2; }
    columnIndex += 1;
    if (columnIndex >= geometry.columns) { columnIndex = 0; pageIndex += 1; addPage(); }
  };
  const addBlock = block => {
    block.top = current().used;
    block.key = `${block.questionKey}-${pageIndex}-${columnIndex}-${current().blocks.length}`;
    current().blocks.push(block);
    current().used += block.height + BLOCK_GAP;
  };
  const addRows = (block, rows, rowHeight, allowSplit) => {
    const heading = 7;
    const numberHeight = block.kind === 'subjective' ? (block.style === 'composition' ? 0 : block.style === 'ruled' ? rowHeight : 7) : 0;
    const contentTopGap = block.style === 'composition' ? 2 : 0;
    const fixed = heading + DEFAULT_LINES + numberHeight + contentTopGap;
    let offset = 0;
    const total = fixed + rows.length * rowHeight;
    if (allowSplit && total <= geometry.usableHeight - geometry.compactHeader && total > available()) nextColumn(false);
    while (offset < rows.length) {
      let count = Math.floor((available() - fixed) / rowHeight);
      if (count < 1) { nextColumn(true); count = Math.floor((available() - fixed) / rowHeight); }
      const part = Math.min(rows.length - offset, count);
      addBlock({ ...block, rows: rows.slice(offset, offset + part), continuation: offset > 0, startRow: offset, height: fixed + part * rowHeight, rowHeight, headingHeight: heading, numberHeight, contentTopGap });
      offset += part;
      if (offset < rows.length) nextColumn(true);
    }
  };
  const addChoice = list => {
    const auto = config.choiceAutoLayout === true;
    const groupSize = integer(config.choiceGroupSize, DEFAULT_CHOICE_GROUP_SIZE, 1, 5);
    const groups = [];
    for (let index = 0; index < list.length; index += groupSize) {
      const items = list.slice(index, index + groupSize).map(item => ({
        ...item, numberWidth: Math.max(6, measure(item.no)),
        optionWidth: Math.max(6.6, ...item.options.map(option => measure(option.label) + 3)),
      }));
      const width = Math.max(...items.map(item => item.numberWidth + item.options.length * (item.optionWidth + OPTION_GAP)));
      if (width > geometry.columnWidth - 8.8) errors.push(`第 ${items[0].no} 题所在题组选项过多，请使用更宽的纸张分栏`);
      groups.push({ items, width });
    }
    const columns = [];
    for (const group of groups) {
      let column = columns[columns.length - 1];
      if (!column || (!auto && column.groups.length >= integer(config.choiceColumns, DEFAULT_CHOICE_COLUMNS, 1, 4)) || column.width + CHOICE_GAP + group.width > geometry.columnWidth - 8.8) {
        column = { groups: [], width: 0 }; columns.push(column);
      }
      column.width += (column.groups.length ? CHOICE_GAP : 0) + group.width;
      column.groups.push(group);
    }
    for (const column of columns) {
      const total = column.groups.reduce((sum, group) => sum + group.width, 0);
      column.columnGap = auto && column.groups.length > 1 ? Math.max(CHOICE_GAP, (geometry.columnWidth - 8.8 - total) / (column.groups.length - 1)) : CHOICE_GAP;
    }
    let cursor = 0, continuation = 0;
    while (cursor < columns.length) {
      const rows = [];
      let height = 7 + DEFAULT_LINES;
      while (cursor < columns.length) {
        const column = columns[cursor], count = Math.max(...column.groups.map(group => group.items.length));
        const gap = rows.length ? CHOICE_ROW_HEIGHT : 0;
        if (height + gap + count * CHOICE_ROW_HEIGHT > available()) break;
        for (let index = 0; index < count; index += 1) {
          rows.push({ questions: column.groups.map(group => group.items[index]).filter(Boolean), widths: column.groups.map(group => group.width), columnGap: column.columnGap, gapBefore: index === 0 ? gap : 0 });
        }
        height += gap + count * CHOICE_ROW_HEIGHT; cursor += 1;
      }
      if (!rows.length) nextColumn(true);
      else {
        addBlock({ kind: 'choice', questionKey: list[0].key, rows, height, rowHeight: CHOICE_ROW_HEIGHT, headingHeight: 7, numberHeight: 0, continuation: continuation++ > 0 });
        if (cursor < columns.length) nextColumn(true);
      }
    }
  };
  let index = 0;
  while (index < questions.length) {
    const source = questions[index], setting = settingsFor(source);
    if (setting.breakBefore && current().blocks.length) nextColumn(false);
    if (['单选题', '多选题', '判断题'].includes(source.type)) {
      const group = [source];
      while (index + group.length < questions.length) {
        const item = questions[index + group.length];
        if (item.type !== source.type || settingsFor(item).breakBefore) break;
        group.push(item);
      }
      addChoice(group); index += group.length; continue;
    }
    if (source.type === '填空题') {
      const group = [source];
      while (index + group.length < questions.length) {
        const item = questions[index + group.length];
        if (item.type !== source.type || settingsFor(item).breakBefore) break;
        group.push(item);
      }
      const rows = [];
      for (const item of group) {
        const perRow = integer(settingsFor(item).blankPerRow, 3, 1, 4);
        let blanks = [], width = 0, continued = false;
        const flush = () => { if (!blanks.length) return; rows.push({ question: item, blanks, continued }); blanks = []; width = 0; continued = true; };
        for (let blank = 0; blank < item.blanks; blank += 1) {
          const size = Math.min(geometry.columnWidth - 22, blankWidth(item, blank));
          if (blanks.length && (blanks.length >= perRow || width + size + 3 > geometry.columnWidth - 18)) flush();
          blanks.push({ index: blank + 1, width: size }); width += size + 3;
        }
        flush();
      }
      addRows({ kind: 'fill', questionKey: source.key, question: source, label: '填空题', totalQuestions: group.length, totalScore: group.reduce((sum, item) => sum + item.score, 0), uniformScore: group.every(item => item.score === group[0].score) ? group[0].score : null }, rows, 10, true);
      index += group.length; continue;
    }
    const composition = setting.style === 'composition';
    const words = integer(setting.words, 600, 100, 1600);
    const rowHeight = composition || setting.style === 'grid' ? 2 : integer(setting.lineHeight, 10, 6, 15);
    const cells = Math.floor((geometry.columnWidth - 6.4) / 2);
    const heading = 7 + DEFAULT_LINES + (composition ? 0 : setting.style === 'ruled' ? rowHeight : 7) + (composition ? 2 : 0);
    const count = composition ? Math.ceil(words / cells) : Math.max(1, Math.ceil((integer(setting.height, 65, 20, 1000) - heading) / rowHeight));
    const rows = Array.from({ length: count }, (_, row) => ({ index: row, cells: composition ? Math.min(cells, words - row * cells) : setting.style === 'grid' ? cells : 0 }));
    addRows({ kind: 'subjective', questionKey: source.key, question: source, label: composition ? '作文' : source.type, style: setting.style, cellColumns: cells, cellSize: 2, image: setting.image, words, totalRows: count }, rows, rowHeight, false);
    index += 1;
  }
  const blocks = pages.flatMap(page => page.columns.flatMap(column => column.blocks));
  for (const block of blocks) {
    const parts = blocks.filter(item => item.questionKey === block.questionKey);
    block.partIndex = parts.indexOf(block) + 1; block.partCount = parts.length;
  }
  let number = 0;
  for (const page of pages) for (const column of page.columns) {
    column.number = column.fullHeader || column.blocks.length ? ++number : 0;
    const last = column.blocks[column.blocks.length - 1];
    if (last?.style === 'composition') last.height = geometry.usableHeight - last.top;
  }
  if (pages.length > 2) errors.push('答题卡不得超过两页');
  return { pages, geometry, errors, columnCount: number };
}

function questionKeys(source) {
  const result = new Map();
  let largest = 0;
  for (const item of source) {
    const match = /^q([1-9]\d*)$/.exec(item.parentId);
    if (match) largest = Math.max(largest, Number(match[1]));
  }
  for (const item of source) if (!result.has(item.parentId)) result.set(item.parentId, `q${++largest}`);
  return Object.fromEntries(result);
}

function normalizedAnswer(question) {
  const answer = question.answer ?? question.answerList ?? '';
  if (question.display <= 3) {
    const raw = Array.isArray(answer) ? answer : [answer];
    const values = raw.flatMap(item => {
      const text = plainText(item).toUpperCase();
      if (question.display === 3) return ['√', '✓', '正确', '对', '是', 'TRUE'].includes(text) ? ['A'] : ['B'];
      return /^[A-Z]+$/.test(text) ? Array.from(text) : text.split(/[\s,，、;；]+/).filter(Boolean);
    });
    if (!values.length) fail(`第 ${question.no} 题缺少标准答案`);
    if (new Set(values).size !== values.length) fail(`第 ${question.no} 题的标准答案重复`);
    if (question.display !== 2 && values.length !== 1) fail(`第 ${question.no} 题只能有一个正确选项`);
    if (values.some(value => !/^[A-Z]$/.test(value))) fail(`第 ${question.no} 题标准答案格式无效`);
    return values;
  }
  if (question.display === 5) {
    const values = Array.isArray(answer) ? answer.map(plainText) : String(answer).split(/[;；]/).map(plainText).filter(Boolean);
    if (!values.length) fail(`第 ${question.no} 题缺少标准答案`);
    return values;
  }
  return Array.isArray(answer) ? answer.map(plainText).join('；') : plainText(answer);
}

function addElement(pageNumber, elements, type, rect, extra = {}) {
  const { parentId = null, ...fields } = extra;
  const id = `p${pageNumber}-e${elements.length + 1}`;
  elements.push({
    id, parent_id: parentId, type,
    corners: [[rect.x, rect.y], [rect.x + rect.w, rect.y], [rect.x + rect.w, rect.y + rect.h], [rect.x, rect.y + rect.h]].map(pair => pair.map(round)),
    ...fields,
  });
  return id;
}

function mergeRects(rects) {
  const x = Math.min(...rects.map(rect => rect.x));
  const y = Math.min(...rects.map(rect => rect.y));
  const right = Math.max(...rects.map(rect => rect.x + rect.w));
  const bottom = Math.max(...rects.map(rect => rect.y + rect.h));
  return { x, y, w: right - x, h: bottom - y };
}

function buildCoordinates(layout, questions, digits) {
  const geometry = layout.geometry;
  return layout.pages.map((physicalPage, pageOffset) => {
    const pageNumber = pageOffset + 1;
    const elements = [];
    const page = {
      page_index: pageNumber, width_mm: geometry.width, height_mm: geometry.height,
      origin_element_id: '', origin_on_paper_mm: [0, 0], marks: {}, candidate_number: [], elements,
    };
    const add = (type, rect, extra) => addElement(pageNumber, elements, type, rect, extra);
    const corners = {
      tl: { x: 0, y: 0, w: REGISTRATION.topLeftWidth, h: REGISTRATION.topLeftWidth },
      tr: { x: geometry.width - 2 * geometry.margin - REGISTRATION.topLeftWidth, y: 0, w: REGISTRATION.topLeftWidth, h: REGISTRATION.topLeftWidth },
      br: { x: geometry.width - 2 * geometry.margin - REGISTRATION.topLeftWidth, y: geometry.height - 2 * geometry.margin - REGISTRATION.topLeftWidth, w: REGISTRATION.topLeftWidth, h: REGISTRATION.topLeftWidth },
      bl: { x: 0, y: geometry.height - 2 * geometry.margin - REGISTRATION.topLeftWidth, w: REGISTRATION.topLeftWidth, h: REGISTRATION.topLeftWidth },
    };
    for (const corner of ['tl', 'tr', 'br', 'bl']) {
      const shape = corner === 'tr' || corner === 'bl' ? 'triangle' : 'rectangle';
      const rect = corners[corner];
      const id = add('registration_mark', rect, { registration_corner: corner, shape });
      page.marks[corner] = { shape, rect: [round(rect.x), round(rect.y), round(rect.w), round(rect.h)] };
      if (corner === 'tl') page.origin_element_id = id;
    }
    if (pageOffset === 0 && geometry.header.hasBarcode) {
      const rect = { x: geometry.width - geometry.margin - 56, y: 1, w: 51, h: 17 };
      page.paper_barcode_rect = [rect.x, rect.y, rect.w, rect.h];
      add('paper_barcode', rect);
    }
    for (let digitColumn = 1; digitColumn <= digits; digitColumn += 1) {
      const digitMap = {};
      for (let digit = 0; digit <= 9; digit += 1) {
        const rect = { x: 8 + (digitColumn - 1) * 7, y: 22 + digit * 5, w: 3, h: 3 };
        add('candidate_number_option', rect, { digit_column: digitColumn, digit_value: digit });
        digitMap[digit] = [rect.x, rect.y, rect.w, rect.h];
      }
      page.candidate_number.push(digitMap);
    }
    for (let columnIndex = 0; columnIndex < physicalPage.columns.length; columnIndex += 1) {
      const column = physicalPage.columns[columnIndex];
      const x = columnIndex * (geometry.columnWidth + geometry.gap);
      for (const block of column.blocks) {
        const y = block.top;
        const first = block.rows?.[0]?.questions?.[0] || block.question;
        const blockId = add('question_block', { x, y, w: geometry.columnWidth, h: block.height }, {
          block_key: block.key, block_type: block.kind,
          question_key: first?.key || block.questionKey, question_no: first?.no || '', column_index: columnIndex + 1,
        });
        let cursorY = y + block.headingHeight + DEFAULT_LINES;
        if (block.kind === 'choice') {
          for (const row of block.rows) {
            cursorY += row.gapBefore;
            let cursorX = x + 2;
            for (let groupIndex = 0; groupIndex < row.questions.length; groupIndex += 1) {
              const item = row.questions[groupIndex];
              const itemWidth = Math.min(row.widths[groupIndex], item.numberWidth + item.options.length * (item.optionWidth + OPTION_GAP));
              const questionId = add('choice_question', { x: cursorX, y: cursorY, w: itemWidth, h: block.rowHeight }, {
                parentId: blockId, block_key: block.key, question_key: item.key, question_no: item.no, column_index: columnIndex + 1,
              });
              let optionX = cursorX + item.numberWidth;
              for (const option of item.options) {
                add('choice_option', { x: optionX, y: cursorY + 1.5, w: 3, h: 3 }, {
                  parentId: questionId, block_key: block.key, question_key: item.key, question_no: item.no,
                  column_index: columnIndex + 1, option_label: option.label,
                });
                optionX += item.optionWidth + OPTION_GAP;
              }
              cursorX += row.widths[groupIndex] + row.columnGap;
            }
            cursorY += block.rowHeight;
          }
        } else if (block.kind === 'fill') {
          for (const row of block.rows) {
            const rowId = add('fill_row', { x: x + 2, y: cursorY, w: geometry.columnWidth - 4, h: 10 }, {
              parentId: blockId, block_key: block.key, question_key: row.question.key, question_no: row.question.no, column_index: columnIndex + 1,
            });
            let blankX = x + 4;
            for (const blank of row.blanks) {
              add('fill_blank', { x: blankX, y: cursorY + 2, w: blank.width, h: 6 }, {
                parentId: rowId, block_key: block.key, question_key: row.question.key, question_no: row.question.no,
                column_index: columnIndex + 1, blank_index: blank.index,
              });
              blankX += blank.width + 3;
            }
            cursorY += 10;
          }
          const blockRows = page.elements.filter(item => item.type === 'fill_row' && item.block_key === block.key);
          if (blockRows.length > 1) {
            const blockElement = page.elements.find(item => item.id === blockId);
            const rects = blockRows.map(item => {
              const xs = item.corners.map(pair => pair[0]), ys = item.corners.map(pair => pair[1]);
              return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
            });
            const merged = mergeRects(rects);
            blockElement.corners = [[merged.x, merged.y], [merged.x + merged.w, merged.y], [merged.x + merged.w, merged.y + merged.h], [merged.x, merged.y + merged.h]].map(pair => pair.map(round));
          }
        } else {
          for (const row of block.rows) {
            if (cursorY + block.rowHeight > geometry.height - geometry.margin - geometry.footer) break;
            add('writing_row', { x: x + 2, y: cursorY, w: geometry.columnWidth - 4, h: block.rowHeight }, {
              parentId: blockId, block_key: block.key, question_key: block.question.key, question_no: block.question.no,
              column_index: columnIndex + 1, row_index: row.index,
            });
            cursorY += block.rowHeight;
          }
        }
      }
    }
    return page;
  });
}

function buildAnswerSheetPayload(paperId, draft) {
  const id = Number(paperId);
  if (!Number.isSafeInteger(id) || id <= 0) fail('请先保存试卷，再保存答题卡');
  if (!draft?.layoutSettings || !draft?.answerAreaSettings || !draft?.coordinates) fail('答题卡配置或坐标不完整');
  return { paper_id: id, base_config: clone(draft.layoutSettings), point: clone(draft.coordinates), html_config: clone(draft.answerAreaSettings) };
}

function validateAnswerSheetCoordinates(layout, source, coordinates, digits) {
  if (!Array.isArray(coordinates) || coordinates.length < 1 || coordinates.length > 2) fail('答题卡页数必须为一页或两页');
  const items = new Map(source.map(item => [item.key, item]));
  const covered = new Set();
  const rectOf = element => {
    if (!Array.isArray(element?.corners) || element.corners.length !== 4 || element.corners.some(pair => !Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isFinite))) fail('答题卡区域坐标无效');
    const xs = element.corners.map(pair => pair[0]), ys = element.corners.map(pair => pair[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  };
  const inside = (inner, outer) => inner.x >= outer.x - 0.005 && inner.y >= outer.y - 0.005 &&
    inner.x + inner.w <= outer.x + outer.w + 0.005 && inner.y + inner.h <= outer.y + outer.h + 0.005;
  coordinates.forEach((page, index) => {
    if (page.page_index !== index + 1 || !Number.isFinite(page.width_mm) || !Number.isFinite(page.height_mm)) fail('答题卡页面信息无效');
    if (!Array.isArray(page.origin_on_paper_mm) || page.origin_on_paper_mm.length !== 2 || page.origin_on_paper_mm.some(value => !Number.isFinite(value) || value < 0)) fail('答题卡页面原点无效');
    for (const corner of ['tl', 'tr', 'br', 'bl']) if (!page.marks?.[corner] || !['rectangle', 'triangle'].includes(page.marks[corner].shape)) fail('答题卡缺少有效的四角定位标记');
    if (page.marks.tl.shape !== 'rectangle' || page.marks.tl.rect[0] !== 0 || page.marks.tl.rect[1] !== 0) fail('左上定位矩形必须为坐标原点');
    if (!Array.isArray(page.elements)) fail('答题卡页面元素无效');
    const elements = new Map(page.elements.map(element => [element.id, element]));
    const paper = { x: 0, y: 0, w: page.width_mm, h: page.height_mm };
    for (const element of page.elements) {
      const rect = rectOf(element);
      if (!inside(rect, paper)) fail('答题卡元素超出纸张范围');
      if (element.type === 'choice_question') {
        const item = items.get(element.question_key);
        if (!item || (element.question_no && element.question_no !== item.no) || item.display > 3) fail('选择题坐标与题目不匹配');
        covered.add(item.key);
      } else if (element.type === 'choice_option') {
        const item = items.get(element.question_key);
        const parent = elements.get(element.parent_id);
        if (!item || item.display > 3 || parent?.type !== 'choice_question' || parent.question_key !== item.key) fail('选择题选项坐标无效');
      } else if (element.type === 'fill_blank') {
        const item = items.get(element.question_key);
        let parent = elements.get(element.parent_id);
        while (parent && parent.type !== 'fill_row') parent = elements.get(parent.parent_id);
        if (!item || item.display !== 5 || !Number.isInteger(element.blank_index) || element.blank_index < 1 || !parent || parent.question_key !== item.key || !inside(rect, rectOf(parent))) fail('填空题空白坐标无效');
      } else if (element.type === 'question_block' && element.block_type === 'subjective') {
        const item = items.get(element.question_key);
        if (!item || item.display <= 5) fail('主观题坐标与题目不匹配');
        covered.add(item.key);
      }
    }
    const rows = page.elements.filter(element => element.type === 'fill_row');
    for (const row of rows) {
      const item = items.get(row.question_key);
      if (!item || item.display !== 5) fail('填空题作答行与题目不匹配');
      covered.add(item.key);
    }
    if (!Array.isArray(page.candidate_number) || page.candidate_number.length !== digits) fail('考号涂卡位数与配置不一致');
    if (page.candidate_number.some(column => !column || Object.keys(column).length !== 10 || Object.keys(column).some(key => !/^\d$/.test(key)))) fail('考号涂卡坐标不完整');
  });
  for (const item of source) {
    if (!covered.has(item.key)) fail(`第 ${item.no} 题缺少作答区域`);
    if (item.display <= 3) {
      const labels = coordinates.flatMap(page => page.elements.filter(element => element.type === 'choice_option' && element.question_key === item.key).map(element => normalizedAnswer({ ...item, display: item.display, answer: element.option_label })[0]));
      const expected = item.options.map(option => item.display === 3 ? normalizedAnswer({ ...item, answer: option.label })[0] : option.label.toUpperCase());
      if (new Set(labels).size !== labels.length || labels.length !== expected.length || expected.some(label => !labels.includes(label))) fail(`第 ${item.no} 题选项坐标不完整`);
    }
    if (item.display === 5) {
      const blanks = coordinates.flatMap(page => page.elements.filter(element => element.type === 'fill_blank' && element.question_key === item.key));
      if (blanks.length !== item.blanks || blanks.map(item => item.blank_index).sort((a, b) => a - b).some((value, index) => value !== index + 1)) fail(`第 ${item.no} 题填空坐标不完整`);
    }
  }
  return true;
}

function buildAnswerSheetDraft(preview, options = {}) {
  const source = answerQuestions(preview);
  const data = previewData(preview);
  const config = {
    paper: options.paper === 'A3' ? 'A3' : 'A4',
    columns: Number(options.columns) === 2 ? 2 : 3,
    identity: IDENTITY_MODES.includes(options.identity) ? options.identity : '填涂',
    digits: integer(options.digits, 9, 5, 14), ink: options.ink === 'black' ? 'black' : 'red',
    title: String(options.title || `${data.name || '试卷'}答题卡`).slice(0, 60),
    notice: options.notice == null ? DEFAULT_NOTICE : String(options.notice).slice(0, 500),
    paperText: clone(options.paperText || data.paperText || {}),
    choiceColumns: integer(options.choiceColumns, 4, 1, 4),
    choiceGroupSize: integer(options.choiceGroupSize, DEFAULT_CHOICE_GROUP_SIZE, 1, 5),
    choiceAutoLayout: options.choiceAutoLayout === true,
    source: clone(source), signature: JSON.stringify(source), settings: clone(options.settings || {}),
  };
  const layout = layoutAnswerSheet(config, source);
  if (layout.errors.length) fail(layout.errors[0]);
  const coordinates = options.coordinates == null ? buildCoordinates(layout, source, config.digits) : clone(options.coordinates);
  validateAnswerSheetCoordinates(layout, source, coordinates, config.digits);
  const answerAreaSettings = {
    source: clone(config.source), settings: clone(config.settings), signature: config.signature,
    questionKeys: questionKeys(source),
  };
  const draft = {
    layoutSettings: {
      paper: config.paper, columns: config.columns, identity: config.identity, digits: config.digits,
      ink: config.ink, title: config.title, notice: config.notice, choiceColumns: config.choiceColumns,
      choiceGroupSize: config.choiceGroupSize, choiceAutoLayout: config.choiceAutoLayout,
      paperText: config.paperText,
    },
    answerAreaSettings, coordinates, layout,
    previewSignature: JSON.stringify(source),
  };
  draft.payload = buildAnswerSheetPayload(data.paper_id, draft);
  draft.contentVersion = createHash('sha256').update(JSON.stringify(draft.payload)).digest('hex');
  return draft;
}

function optionsFromDraft(draft) {
  const layout = draft?.layoutSettings || {};
  return {
    paper: layout.paper, columns: layout.columns, identity: layout.identity,
    digits: layout.digits, ink: layout.ink, title: layout.title, notice: layout.notice,
    paperText: layout.paperText, choiceColumns: layout.choiceColumns,
    choiceGroupSize: layout.choiceGroupSize, choiceAutoLayout: layout.choiceAutoLayout,
    settings: draft?.answerAreaSettings?.settings || {},
  };
}

module.exports = {
  answerQuestions, buildAnswerSheetDraft, buildAnswerSheetPayload, layoutAnswerSheet,
  geometryFor, normalizedAnswer, optionsFromDraft, validateAnswerSheetCoordinates,
};
