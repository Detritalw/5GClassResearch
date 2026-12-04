'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { detailMatches, pageHash, parsePageHash, reconcilePageHash, selectedTab, tabsForPage } = require('../web/navigation');

const pages = ['classroom', 'exams', 'resources'];
const tabs = page => ({
  exams: [['tasks', '作业'], ['exams', '考试'], ['current-exams', '新版考务']],
  resources: [['handouts', '讲义'], ['resource-plaza', '资源广场']],
}[page] || []);

test('business tab hash survives refresh and accepts a valid direct tab', () => {
  assert.deepEqual(parsePageHash('#exams/exams', pages, tabs), { page: 'exams', tab: 'exams' });
  assert.deepEqual(parsePageHash('#exams/not-a-tab', pages, tabs), { page: 'exams', tab: 'tasks' });
  assert.deepEqual(parsePageHash('#unknown', pages, tabs), { page: 'classroom', tab: '' });
  assert.deepEqual(parsePageHash('#%E0%A4%A', pages, tabs), { page: 'classroom', tab: '' });
});

test('the three current exam tabs survive a refresh through the real tab table', () => {
  const pages = ['classroom', 'exams'];
  for (const tab of ['current-exams', 'current-exam-papers', 'current-exam-marking']) {
    assert.deepEqual(parsePageHash(pageHash('exams', tab), pages, tabsForPage), { page: 'exams', tab });
    assert.equal(selectedTab('exams', tabsForPage('exams'), tab), tab);
  }
  assert.deepEqual(parsePageHash('#exams/current-exam-paper', pages, tabsForPage), { page: 'exams', tab: 'tasks' });
  assert.deepEqual(parsePageHash('#score', pages, tabsForPage), { page: 'classroom', tab: '' });
  assert.deepEqual(tabsForPage('score'), []);
  assert.deepEqual(tabsForPage('constructor'), []);
});

test('selectedTab never renders the first tab for a valid second tab', () => {
  assert.equal(selectedTab('exams', tabs('exams'), 'exams'), 'exams');
  assert.equal(selectedTab('exams', tabs('exams'), ''), 'tasks');
  assert.equal(selectedTab('exams', [], 'exams'), 'score-list');
});

test('page hashes preserve a second tab and normalize the default tab', () => {
  assert.equal(pageHash('exams', 'exams'), '#exams/exams');
  assert.equal(pageHash('resources', 'handouts'), '#resources/handouts');
  assert.equal(pageHash('classroom'), '#classroom');
});

test('hash reconciliation catches cross-page and invalid tab drift', () => {
  assert.deepEqual(reconcilePageHash('exams', 'gone', pages, tabs), { page: 'exams', tab: 'tasks' });
  assert.equal(reconcilePageHash('exams', 'exams', pages, tabs), null);
  assert.deepEqual(reconcilePageHash('missing', 'tasks', pages, tabs), { page: 'classroom', tab: '' });
});

test('detail readback requires the saved identity, name and recipient', () => {
  const expected = { name: '单元练习', classId: 20 };
  assert.equal(detailMatches('task', expected, 500001, { tea_task_id:500001, name:'单元练习', class_dict:{ '20':'一班' } }), true);
  assert.equal(detailMatches('task', expected, 500001, { tea_task_id:500002, name:'单元练习', class_dict:{ '20':'一班' } }), false);
  assert.equal(detailMatches('task', expected, 500001, { tea_task_id:500001, name:'其他作业', class_dict:{ '20':'一班' } }), false);
  assert.equal(detailMatches('task', expected, 500001, { tea_task_id:500001, name:'单元练习', class_dict:{ '21':'二班' } }), false);
  assert.equal(detailMatches('exam', expected, 9001, { tea_exam_id:9001, name:'单元练习', receive_class:[{ id:20 }] }), true);
  assert.equal(detailMatches('task', expected, 500001, { id:432510, name:'单元练习', class_dict:{ '20':'一班' } }, [432510]), true);
  assert.equal(detailMatches('task', { name:'多班作业', classIds:[20,21] }, 500001, { tea_task_id:500001, name:'多班作业', class_dict:{ '20':'一班', '21':'二班' } }), true);
  assert.equal(detailMatches('task', { name:'多班作业', classIds:[20,21] }, 500001, { tea_task_id:500001, name:'多班作业', class_dict:{ '20':'一班' } }), false);
  assert.equal(detailMatches('exam', { name:'多班考试', classIds:[20,21] }, 9001, { tea_exam_id:9001, name:'多班考试', receive_class:[20,21] }), true);
  assert.equal(detailMatches('exam', { name:'多班考试', classIds:[20,21] }, 9001, { tea_exam_id:9001, name:'多班考试', receive_class:[20] }), false);
  assert.equal(detailMatches('task', { name:'章节作业', classIds:[20], catalogId:7 }, 500001, { tea_task_id:500001, name:'章节作业', catalog_id:7, class_dict:{ '20':'一班' } }), true);
  assert.equal(detailMatches('task', { name:'章节作业', classIds:[20], catalogId:7 }, 500001, { tea_task_id:500001, name:'章节作业', catalog_id:8, class_dict:{ '20':'一班' } }), false);
  assert.equal(detailMatches('exam', { name:'章节考试', classIds:[20], catalogIds:[7,8] }, 9001, { tea_exam_id:9001, name:'章节考试', receive_class:[20], select_catalog_list:[{ id:7 },{ id:8 }] }), true);
  assert.equal(detailMatches('exam', { name:'章节考试', classIds:[20], catalogIds:[7,8] }, 9001, { tea_exam_id:9001, name:'章节考试', receive_class:[20], select_catalog_list:[{ id:7 }] }), false);
});
