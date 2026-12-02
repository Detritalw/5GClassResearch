'use strict';

const { writeFile } = require('node:fs/promises');
const { extname } = require('node:path');
const { Workbook } = require('exceljs');

function validateWorkbookPath(filePath) {
  if (extname(filePath).toLowerCase() !== '.xlsx') throw new Error('请输入以 .xlsx 结尾的保存路径');
}

async function writeLocalWorkbook(workbook, filePath) {
  validateWorkbookPath(filePath);
  const buffer = await workbook.xlsx.writeBuffer();
  try { await writeFile(filePath, buffer, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('目标文件已存在，未覆盖；请使用新路径');
    if (error.code === 'ENOENT') throw new Error('保存目录不存在，请检查路径');
    throw error;
  }
  return buffer.length;
}

async function saveExamVenueWorkbook(groups, filePath) {
  if (!groups.some(group => group.students.length)) throw new Error('所选范围暂无可导出的学生');
  const workbook = new Workbook();
  const used = new Set(['history']);
  for (const [index, group] of groups.entries()) {
    const prefix = group.name.replace(/[\\/?*\[\]:\x00-\x1f\x7f]/g, '_').replace(/^'+|'+$/g, '').trim() || `分组 ${index + 1}`;
    let name;
    for (let attempt = 1; !name; attempt += 1) {
      const suffix = attempt === 1 ? '' : ` (${attempt})`;
      const candidate = prefix.slice(0, 31 - suffix.length).replace(/[\ud800-\udbff]$/, '').replace(/'+$/g, '') + suffix;
      if (!used.has(candidate.toLowerCase())) name = candidate;
    }
    used.add(name.toLowerCase());
    const sheet = workbook.addWorksheet(name);
    [8, 18, 24, 24, 22, 12, 12].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
    sheet.addRow(['序号', '学生姓名', '行政班', '教学班', '考号', '考场号', '座位号']).font = { bold: true };
    for (const student of group.students) {
      const row = sheet.addRow([student.no, student.name, student.className, '', student.examNo, student.roomNo, student.seatNo]);
      row.numFmt = '@';
    }
  }
  return writeLocalWorkbook(workbook, filePath);
}

async function saveExamAllSubjectsWorkbook(report, filePath) {
  if (!report?.classes?.some(group => group.rows.length) || !report.subjects?.length) throw new Error('所选范围暂无可导出的成绩');
  const workbook = new Workbook();
  const used = new Set();
  for (const [index, group] of report.classes.entries()) {
    const prefix = group.class.name.replace(/[\\/?*\[\]:\x00-\x1f\x7f]/g, '_').replace(/^'+|'+$/g, '').trim() || `班级 ${index + 1}`;
    let name;
    for (let attempt = 1; !name; attempt += 1) {
      const suffix = attempt === 1 ? '' : ` (${attempt})`;
      const candidate = prefix.slice(0, 31 - suffix.length).replace(/[\ud800-\udbff]$/, '').replace(/'+$/g, '') + suffix;
      if (!used.has(candidate.toLowerCase())) name = candidate;
    }
    used.add(name.toLowerCase());
    const sheet = workbook.addWorksheet(name);
    const headers = ['序号', '行政班名称', '学生姓名', '考号', ...report.subjects.map(subject => subject.name), '总分'];
    sheet.addRow(headers).font = { bold: true };
    sheet.columns = headers.map((_, column) => ({ width: [1, 2].includes(column) ? 22 : [0, 3].includes(column) ? 12 : 14 }));
    for (const [rowIndex, student] of group.rows.entries()) {
      const row = sheet.addRow([rowIndex + 1, group.class.name, student.name, student.examNo, ...report.subjects.map(subject => student.scores.get(subject.id) ?? ''), student.total ?? '']);
      row.eachCell(cell => { cell.numFmt = '@'; });
    }
  }
  return writeLocalWorkbook(workbook, filePath);
}

module.exports = { validateWorkbookPath, writeLocalWorkbook, saveExamVenueWorkbook, saveExamAllSubjectsWorkbook };
