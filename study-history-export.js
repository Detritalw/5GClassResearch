'use strict';

const { Workbook } = require('exceljs');
const { writeLocalWorkbook } = require('./local-workbook');

const OVERVIEW_HEADERS = ['学科名称', '成绩（标准分折合）', '平均得分率', '任务总数', '学科评级'];
const GRAPH_HEADERS = ['一级', '二级', '三级', '四级', '五级', '题目数量', '平均得分率'];
const literal = value => ['string', 'boolean'].includes(typeof value) || Number.isFinite(value) ? value : null;

function addOverview(sheet, rows) {
  const colors = new Map([['优秀', '068E7C'], ['良好', 'ACFC77'], ['及格', 'FE9000'], ['薄弱', 'FD4810']]);
  for (const subject of rows) {
    const rate = literal(subject.score_rate);
    const count = literal(subject.work_count);
    const row = sheet.addRow([
      literal(subject.name), literal(subject.score) ?? '--',
      rate === null ? '--' : `${rate}%`, count === null ? '--' : String(count),
      literal(subject.score_level) ?? '--',
    ]);
    row.getCell(5).font = { color: { argb: `FF${colors.get(subject.score_level) || '333333'}` } };
  }
}

function nodeLabel(node) {
  const rate = Number.parseFloat(literal(node.rate));
  const color = Number.isNaN(rate) ? 'DDDDDD' : rate < 60 ? 'FD4810' : rate < 75 ? 'FE9000' : rate < 90 ? 'ACFC77' : '068E7C';
  return { richText: [{ text: '●', font: { color: { argb: `FF${color}` } } }, { text: ` ${literal(node.name) ?? ''}` }] };
}

function addGraph(sheet, nodes, depth = 0) {
  for (const node of nodes) {
    const column = depth + 1;
    const row = sheet.addRow([...Array(5).fill(null), literal(node.count) ?? '', literal(node.rate) ?? '']);
    if (depth < 5) row.getCell(column).value = nodeLabel(node);
    if (Array.isArray(node.children) && node.children.length) addGraph(sheet, node.children, depth + 1);
    if (depth < 5 && sheet.rowCount > row.number) sheet.mergeCells(row.number, column, sheet.rowCount, column);
  }
}

async function saveStudyHistoryExport({ tab, title, rows }, filePath) {
  const overview = tab === 'overview';
  const workbook = new Workbook();
  const sheet = workbook.addWorksheet(overview ? '学情总览' : tab === 'target' ? '学习目标图谱' : '知识图谱');
  const headers = overview ? OVERVIEW_HEADERS : GRAPH_HEADERS;
  sheet.addRow([title]);
  sheet.mergeCells(1, 1, 1, headers.length);
  sheet.getRow(1).height = 30;
  sheet.getCell('A1').font = { bold: true, size: 18 };
  sheet.addRow(headers).font = { bold: true };
  const widths = overview ? [24, 24, 17, 14, 14] : [24, 24, 24, 24, 24, 14, 17];
  widths.forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
  if (overview) addOverview(sheet, rows);
  else addGraph(sheet, rows);
  sheet.eachRow(row => row.eachCell(cell => { cell.alignment = { vertical: 'middle', wrapText: true }; }));
  return writeLocalWorkbook(workbook, filePath);
}

module.exports = { saveStudyHistoryExport };
