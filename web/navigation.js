'use strict';

const TABS = {
  roster: [['roster','我的班级'], ['school-roster','学校班级']],
  evaluation: [['evaluation','综合评价'],['moral','德育考评'],['moral-templates','考评模板'],['moral-praise','表扬与预警'],['moral-settings','德育设置']],
  resources: [['handouts','讲义'],['resource-plaza','资源广场'],['resource-external','外部资源'],['paper-tasks','试卷解析']],
  exams: [['tasks','作业'],['exams','考试'],['current-exams','新版考务'],['current-exam-papers','组卷任务'],['current-exam-marking','阅卷任务'],['current-exam-venues','考场方案']],
  analysis: [['lessons','课堂分析'],['study-wrong','错题管理'],['study-options','历年学情选项'],['study-classes','学情班级']],
  push: [['push-create','创建推送'],['push-history','推送记录']], ai: [['assistants','助手目录'],['ai-plans','教案模板'],['ai-reports','学情报告']], notices: [['notices','站内通知']], recorded: [['recordings','课堂录播']], settings: [['permissions','学校权限']], catalog: [['catalog','接口处置目录']],
};

function tabsForPage(page) {
  return Object.hasOwn(TABS, page) ? TABS[page] : [];
}

function selectedTab(page, allowed, requested) {
  const keys = allowed.map(entry => entry[0]);
  return keys.includes(requested) ? requested : keys[0] || 'score-list';
}

function pageHash(page, tab) {
  if (!tab || page === 'classroom' || tab === 'score-list') return '#' + encodeURIComponent(page);
  return '#' + encodeURIComponent(page) + '/' + encodeURIComponent(tab);
}

function tabFromHash(hash) {
  try { return decodeURIComponent(String(hash || '').replace(/^#/, '')).split('/')[1] || ''; }
  catch { return ''; }
}

function parsePageHash(hash, knownPages, tabsForPage) {
  let decoded;
  try { decoded = decodeURIComponent(String(hash || '').replace(/^#/, '')); }
  catch { return { page: 'classroom', tab: '' }; }
  const [requestedPage, requestedTab = ''] = decoded.split('/');
  const page = knownPages.includes(requestedPage) ? requestedPage : 'classroom';
  return { page, tab: page === 'classroom' ? '' : selectedTab(page, tabsForPage(page), requestedTab) };
}

function reconcilePageHash(page, tab, knownPages, tabsForPage) {
  const parsed = parsePageHash('#' + encodeURIComponent(page || 'classroom') + (tab ? '/' + encodeURIComponent(tab) : ''), knownPages, tabsForPage);
  if (parsed.page !== page || parsed.tab !== tab) return parsed;
  return null;
}

function sameText(left, right) {
  return String(left || '').trim() === String(right || '').trim();
}

function detailMatches(kind, expected, requestedId, detail, aliases = []) {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return false;
  const identities = ['id','object_id','tea_task_id','tea_exam_id','task_id','exam_id','rs_id','tea_rs_id'];
  const ids = identities.map(key => Number(detail[key])).filter(Number.isSafeInteger);
  const accepted = [requestedId, ...aliases].map(Number).filter(Number.isSafeInteger);
  if (accepted.length && ids.length && !ids.some(value => accepted.includes(value))) return false;
  if (!sameText(expected.name, detail.name)) return false;
  const expectedCatalog = Number(expected.catalogId) || 0;
  if (kind === 'task' && expectedCatalog && Number(detail.catalog_id ?? detail.catalogId) !== expectedCatalog) return false;
  if (kind === 'exam' && Array.isArray(expected.catalogIds) && expected.catalogIds.length) {
    const returned = new Set([
      ...(Array.isArray(detail.select_catalog_list) ? detail.select_catalog_list : [])
        .map(row => Number(row?.catalog_id ?? row?.c_id ?? row?.id)).filter(Boolean),
      ...(Array.isArray(detail.catalog_ids) ? detail.catalog_ids : []).map(Number).filter(Boolean),
    ]);
    if (returned.size && !expected.catalogIds.map(Number).every(id => returned.has(id))) return false;
  }
  let received;
  if (kind === 'task') {
    received = Object.keys(detail.class_dict || {}).map(Number).filter(Boolean);
    if (!received.length) received.push(Number(detail.class_id) || 0);
  } else {
    received = (Array.isArray(detail.receive_class) ? detail.receive_class : []).map(row => Number(row?.id ?? row?.class_id ?? row)).filter(Boolean);
  }
  const expectedClasses = (Array.isArray(expected.classIds) ? expected.classIds : [expected.classId]).map(Number).filter(Boolean);
  return expectedClasses.every(id => received.includes(id));
}

module.exports = { selectedTab, pageHash, parsePageHash, tabFromHash, reconcilePageHash, detailMatches, tabsForPage };
