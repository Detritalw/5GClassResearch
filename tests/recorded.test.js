'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient } = require('../api');
const { FeatureStore } = require('../features');
const { App } = require('../tui');

// 课堂录播回归：依据 HAR 内嵌 chunk-c96a5a4c（网页 ClassroomRecording）。
// 列表参数 stage_id/scope/page/page_size/grade_id/subject_id/course_type/
// teaching_tag/keyword，mine 另带 is_reviewed/transcode_status；读取
// video_list/total/my_video_count/my_transcoding_count。
const RECORDING = {
  id: 9001, teacher_name: '张老师', title: '第三章 电化学', grade_name: '高二', subject_name: '化学',
  course_type_name: '公开课', teaching_tag: ['电化学', '实验'], duration: 3725, upload_time: '2026-11-27 15:00',
  upload_status: 2, transcode_status: 3, transcode_status_name: '转码完成', is_reviewed: 0,
  is_public: 1, view_count: 42, video_url: 'https://file.5gzhike.com/video/9001.mp4',
  origin_file_url: 'https://file.5gzhike.com/origin/9001.mp4', transcoded_file_size: 1024 * 1024 * 300,
  review_list: [],
};
const REVIEWED = {
  ...RECORDING, id: 9002, title: '第四章 化学平衡', is_reviewed: 1, rating: 4, view_count: 7,
  review_list: [{ rating: 4, review_text: '讲解清晰', review_user_name: '李督导', review_time: '2026-11-28 09:00',
    review_attachments: [{ name: '评课表.pdf', type: 'pdf', url: 'https://file.5gzhike.com/r.pdf' }] }],
};

function fixture(overrides = {}) {
  const calls = [];
  const client = new ApiClient({ uid: '71', sessionid: 'rec-session', fetchImpl: async (url, options) => {
    const path = url.pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, path, options, body });
    let data;
    switch (path) {
      case '/tea/stage/': data = { stage_id: 3 }; break;
      case '/tea/recorded-course/video/list/': data = {
        video_list: [RECORDING, REVIEWED], total: 2, my_video_count: 12, my_transcoding_count: 1,
      }; break;
      case '/tea/test/common/school/grade/list/': data = {
        grade_list: [{ id: 7, name: '高一', stage_id: 3 }, { id: 8, name: '高二', stage_id: 3 }, { id: 9, name: '初一', stage_id: 2 }],
      }; break;
      case '/tea/test/common/school/subject/list/': data = {
        subject_list: [
          { stage_id: 3, subject_list: [{ id: 3, name: '数学' }, { id: 4, name: '化学' }] },
          { id: 5, name: '物理', stage_id: 3 },
          { id: 6, name: '生物', stage_id: 2 },
        ],
      }; break;
      case '/tea/recorded-course/video/view/count/': data = { view_count: 43 }; break;
      case '/tea/recorded-course/video/delete/': data = ''; break;
      default: data = overrides[path] ?? '';
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  const app = new App({ client, classes: new Map(), subjects: [] });
  app.live = true;
  app.features = new FeatureStore(client);
  app.page = 'browse';
  app.browsePage = 'recorded';
  app.onChange = () => {};
  return { app, calls };
}

test('recorded list sends documented params and renders cards in bounds', async () => {
  const { app, calls } = fixture();
  await app.loadBrowsePage();
  const call = calls.find(item => item.path === '/tea/recorded-course/video/list/');
  assert.equal(call.url.searchParams.get('scope'), 'public');
  assert.equal(call.url.searchParams.get('stage_id'), '3');
  assert.equal(call.url.searchParams.get('page'), '1');
  assert.equal(call.url.searchParams.get('page_size'), '20');
  assert.equal(call.url.searchParams.get('grade_id'), '0');
  assert.equal(call.url.searchParams.get('course_type'), '0');
  // 公开列表不发送评课/转码筛选。
  assert.equal(call.url.searchParams.has('is_reviewed'), false);
  assert.equal(call.url.searchParams.has('transcode_status'), false);
  assert.equal(app.features.recordedMeta.total, 2);
  assert.equal(app.features.recordedMeta.myVideoCount, 12);
  assert.equal(app.features.recordedMeta.numPages, 1);
  for (const [w, h] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(w, h);
    assert.equal(frame.split('\r\n').length <= h, true);
    frame.split('\r\n').forEach(line => assert.equal(line.replace(/\x1b\[[0-9;]*m/g, '').length <= w, true));
  }
  assert.match(app.render(100, 30), /电化学/);
  assert.match(app.render(100, 30), /公开课堂/);
});

test('recorded mine scope adds review/transcode filters and paginates', async () => {
  const { app, calls } = fixture();
  await app.handle('v');
  const mine = calls.filter(item => item.path === '/tea/recorded-course/video/list/').pop();
  assert.equal(mine.url.searchParams.get('scope'), 'mine');
  assert.equal(mine.url.searchParams.get('is_reviewed'), null);
  const scope = app.features.recordedMeta.scope;
  assert.equal(scope, 'mine');
  await app.handle('v');
  assert.equal(app.features.recordedMeta.scope, 'public');
});

test('recorded view count posts video_id and only for ready videos', async () => {
  const { app, calls } = fixture();
  await app.loadBrowsePage();
  await app.handle('p');
  const call = calls.find(item => item.path === '/tea/recorded-course/video/view/count/');
  assert.deepEqual(call.body, { video_id: 9001 });
  assert.equal(app.features.recordedCourses[0].view_count, 43);
  // 转码中的录播不发起计数请求。
  app.features.recordedCourses = [{ ...RECORDING, transcode_status: 2, transcode_status_name: '转码中', video_url: '' }];
  calls.length = 0;
  await app.handle('p');
  assert.equal(calls.length, 0);
  assert.match(app.message, /转码中/);
});

test('recorded delete follows canDeleteRecording and needs confirmation', async () => {
  const { app, calls } = fixture();
  await app.loadBrowsePage();
  await app.handle('d');
  assert.equal(app.confirmAction?.type, 'recorded-delete');
  assert.equal(calls.some(item => item.path === '/tea/recorded-course/video/delete/'), false);
  await app.handle('y');
  const call = calls.find(item => item.path === '/tea/recorded-course/video/delete/');
  assert.deepEqual(call.body, { video_id: 9001 });
  // 已评课且转码完成的录播：网页不提供删除。
  assert.equal(app.canDeleteRecorded(REVIEWED), false);
  assert.equal(app.canDeleteRecorded({ upload_status: 2, transcode_status: 2, is_reviewed: 0 }), false);
  assert.equal(app.canDeleteRecorded({ upload_status: 2, transcode_status: 4, is_reviewed: 1 }), true);
  assert.equal(app.canDeleteRecorded({ upload_status: 0, transcode_status: 0, is_reviewed: 0 }), true);
});

test('unknown recorded deletion result locks further delete attempts without replay', async () => {
  const { app, calls } = fixture();
  await app.loadBrowsePage();
  const deleteOriginal = app.features.deleteRecordedCourse.bind(app.features);
  app.features.deleteRecordedCourse = async id => {
    if (calls.some(item => item.path === '/tea/recorded-course/video/delete/')) throw new Error('网络状态未知');
    return deleteOriginal(id);
  };
  const originalFetch = app.features.client.fetch;
  app.features.client.fetch = async (url, options) => {
    if (url.pathname === '/tea/recorded-course/video/delete/') {
      calls.push({ url, path: url.pathname, options });
      throw new Error('offline');
    }
    return originalFetch(url, options);
  };
  await app.handle('d');
  await app.handle('y');
  assert.equal(app.features.recordedWriteUncertain, true);
  assert.equal(calls.filter(item => item.path === '/tea/recorded-course/video/delete/').length, 1);
  await app.handle('d');
  assert.match(app.message, /结果未知/);
  assert.equal(calls.filter(item => item.path === '/tea/recorded-course/video/delete/').length, 1);
});

test('recorded filter picker loads stage options and applies grade/subject/type', async () => {
  const { app, calls } = fixture();
  await app.loadBrowsePage();
  await app.handle('F');
  assert.ok(app.recordedFilterPicker);
  assert.deepEqual(app.features.recordedGrades.map(g => g.name), ['高一', '高二']);
  assert.deepEqual(app.features.recordedSubjects.map(s => s.name), ['数学', '化学', '物理']);
  // 年级选高二：从「全部年级」向下两格。
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'down' });
  await app.handle(' ');
  await app.handle('', { name: 'tab' });
  // 学科选化学：从「全部学科」向下两格。
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'down' });
  await app.handle(' ');
  await app.handle('', { name: 'tab' });
  // 课堂类型选公开课：从「全部类型」向下两格。
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'down' });
  await app.handle(' ');
  calls.length = 0;
  await app.handle('', { name: 'return' });
  const call = calls.find(item => item.path === '/tea/recorded-course/video/list/');
  assert.equal(call.url.searchParams.get('grade_id'), '8');
  assert.equal(call.url.searchParams.get('subject_id'), '4');
  assert.equal(call.url.searchParams.get('course_type'), '2');
  assert.equal(app.recordedFilterPicker, null);
});

test('recorded detail shows review fields and stays inside terminal bounds', async () => {
  const { app } = fixture();
  await app.loadBrowsePage();
  app.browseIndex = 1;
  await app.handle('', { name: 'return' });
  assert.ok(app.recordedDetail);
  const frame = app.render(100, 30);
  assert.match(frame, /李督导/);
  assert.match(frame, /讲解清晰/);
  assert.match(frame, /评课表附件 1 份/);
  for (const [w, h] of [[64, 22], [80, 24], [120, 36]]) app.render(w, h).split('\r\n').forEach(line => assert.equal(line.replace(/\x1b\[[0-9;]*m/g, '').length <= w, true));
  await app.handle('b');
  assert.equal(app.recordedDetail, null);
});

test('recorded keyword input searches only on Enter', async () => {
  const { app, calls } = fixture();
  await app.loadBrowsePage();
  await app.handle('/');
  assert.equal(app.recordedKeywordInput, '');
  await app.handle('电');
  await app.handle('化');
  assert.equal(app.recordedKeywordInput, '电化');
  calls.length = 0;
  await app.handle('', { name: 'return' });
  const call = calls.find(item => item.path === '/tea/recorded-course/video/list/');
  assert.equal(call.url.searchParams.get('keyword'), '电化');
});

test('recorded tag input and reset filters follow the web filter bar', async () => {
  const { app, calls } = fixture();
  await app.loadBrowsePage();
  await app.handle('T');
  assert.equal(app.recordedTagInput, '');
  await app.handle('实');
  await app.handle('验');
  calls.length = 0;
  await app.handle('', { name: 'return' });
  const tagCall = calls.find(item => item.path === '/tea/recorded-course/video/list/');
  assert.equal(tagCall.url.searchParams.get('teaching_tag'), '实验');
  assert.equal(app.recordedTagInput, null);
  // 标签输入不会改写关键词。
  assert.equal(app.recordedKeyword, '');
  await app.handle('/');
  await app.handle('电');
  await app.handle('', { name: 'return' });
  app.recordedGradeId = 8;
  await app.handle('F');
  await app.handle('', { name: 'escape' });
  await app.handle('R');
  assert.equal(app.recordedTeachingTag, '');
  assert.equal(app.recordedKeyword, '');
  assert.equal(app.recordedGradeId, 0);
  const resetCall = calls.filter(item => item.path === '/tea/recorded-course/video/list/').pop();
  assert.equal(resetCall.url.searchParams.get('teaching_tag'), '');
  assert.equal(resetCall.url.searchParams.get('keyword'), '');
  assert.equal(resetCall.url.searchParams.get('grade_id'), '0');
});

test('recorded mine filter picker exposes review and transcode fields', async () => {
  const { app, calls } = fixture();
  await app.loadBrowsePage();
  await app.handle('v');
  await app.handle('F');
  const labels = app.recordedFilterPicker.fields.map(field => field.label);
  assert.deepEqual(labels, ['年级', '学科', '课堂类型', '评课状态', '处理结果']);
  // Tab 依次前进到评课状态、处理结果。
  for (let i = 0; i < 3; i++) await app.handle('', { name: 'tab' });
  assert.equal(app.recordedFilterPicker.fields[app.recordedFilterPicker.fieldIndex].label, '评课状态');
  await app.handle('', { name: 'down' });
  await app.handle(' ');
  await app.handle('', { name: 'tab' });
  assert.equal(app.recordedFilterPicker.fields[app.recordedFilterPicker.fieldIndex].label, '处理结果');
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'down' });
  await app.handle('', { name: 'down' });
  await app.handle(' ');
  calls.length = 0;
  await app.handle('', { name: 'return' });
  const call = calls.find(item => item.path === '/tea/recorded-course/video/list/');
  assert.equal(call.url.searchParams.get('is_reviewed'), '1');
  assert.equal(call.url.searchParams.get('transcode_status'), '3');
  assert.match(app.message, /已评课/);
  assert.match(app.message, /转码成功/);
});

test('recorded tab is reachable with 9 and click hit region', async () => {
  const { app } = fixture();
  app.browsePage = 'handouts';
  await app.handle('9');
  assert.equal(app.browsePage, 'recorded');
  app.recordedDetail = null;
  await app.handle('1');
  assert.equal(app.browsePage, 'handouts');
});
