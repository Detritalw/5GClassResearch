'use strict';
class DemoStore {
  constructor() {
    this.subjects = ['语文', '数学', '英语'];
    this.classes = new Map([
      ['七年级一班', ['甲', '乙', '丙', '丁', '戊', '己'].map((name, i) => ({ id: 1001 + i, name: `演示学生${name}`, scores: {} }))],
      ['七年级二班', ['甲', '乙', '丙', '丁'].map((name, i) => ({ id: 2001 + i, name: `示例学生${name}`, scores: {} }))],
    ]);
    this.records = [];
  }

  apply(className, subject, ids, delta) {
    const students = this.classes.get(className);
    if (!students || !this.subjects.includes(subject)) throw new Error('请选择有效班级和学科');
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 999) throw new Error('请输入 -999 到 999 之间的非零整数');
    const targets = students.filter(student => ids.has(student.id));
    if (!ids.size || targets.length !== ids.size) throw new Error('请选择有效学生');
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    for (const student of targets) {
      student.scores[subject] = (student.scores[subject] || 0) + delta;
      this.records.push({ time, className, subject, name: student.name, delta });
    }
    return targets.length;
  }
}

module.exports = { DemoStore };
