'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient, RealStore } = require('../api');
const { FeatureStore, buildCurrentExamMakePaperPayload, buildCurrentExamEditorDraft } = require('../features');
const { buildAnswerSheetDraft } = require('../answer-sheet');
const { App } = require('../tui');
const { textWidth } = require('../ui');
const { mkdtemp, readFile, rm, stat } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { Workbook } = require('exceljs');

function fixture() {
  const calls = [];
  const state = { denyStudents: false, markingBatch: 0, mismatchedResponses: false, markingSubmit: 'partial', wrongPaper: false, scheduleChanged: false, scheduleDisconnect: false, markingResultDisconnect: false, examCreateDisconnect: false, examCreateOptionsChanged: false, myPaperStatus: 'papering', paperFinishDisconnect: false, aiPreviewDisconnect: false, makePaperDisconnect: false, makePaperPreviewChanged: false, makePaperReturnId: 81, makePaperMultipleTargets: false, answerSheetDisconnect: false, answerSheetReadbackDisconnect: false, answerSheetPreviewChanged: false };
  const client = new ApiClient({ uid: '71', sessionid: 'exam-test', uuid: 'exam-uuid', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    let data;
    switch (url.pathname) {
      case '/tea/stage/': data = { stage_id: 2 }; break;
      case '/exam/exam_paper/list/': {
        const page = Number(url.searchParams.get('cur_page'));
        data = { cur_page: page, total_page: 2, exam_paper_list: [{ id: page + 50, name: `阶段考试 ${page}`, grade_id: 7, grade_name: '七年级', subject_ids: [1, 2], subject_names: ['语文', '数学'], start_date: '2026-12-10', end_date: '2026-12-12' }] };
        break;
      }
      case '/exam/exam_paper/detail/': data = [
        { exam_id: 52, exam_subject_id: 95, subject_name: '语文', start_time: '2026-12-10 09:00:00', end_time: '2026-12-10 10:00:00', paper_status: 'done', marking_config: { status: 'published' } },
        { exam_id: 52, exam_subject_id: 96, paper_id: state.subjectPaperId || 75, subject_id: 2, subject_name: state.scheduleChanged ? '数学（已变）' : '数学', start_time: '2026-12-11 09:00:00', end_time: '2026-12-11 10:00:00', paper_status: 'done', marking_status: state.intakePublished ? 'published' : '', venue_plan_id: state.venuePlanId, venue_name: state.venuePlanId === 72 ? '备用考场' : '教学楼', venue_rooms: 2, answer_sheet_collect: { status: state.venueStatus ?? 'assigning', done_num: state.venueCollected }, make_paper_tea_id: state.paperTeacher, make_paper_tea_name: state.paperTeacher ? '候选教师' : '' },
      ]; break;
      case '/exam/exam_paper/time/set/':
        if (state.scheduleDisconnect) throw new Error('network interrupted');
        state.scheduleSaved = JSON.parse(options.body);
        data = ''; break;
      case '/exam/exam_paper/save/':
        if (state.examCreateDisconnect) throw new Error('network interrupted');
        state.examCreateBody = JSON.parse(options.body);
        data = ''; break;
      case '/exam/common/info/': {
        if (url.searchParams.has('stage_id')) data = { grade_list: [{ id: state.examCreateOptionsChanged ? 8 : 7, name: '七年级' }], subject_list: [{ id: 2, name: state.paperTeacherWrongSubject ? '其他学科' : '数学' }, { id: 3, name: '语文' }] };
        else data = { subject_list: [{ id: 1, name: '语文' }, { id: 2, name: state.paperTeacherWrongSubject ? '其他学科' : '数学' }, { id: 3, name: '数学' }] };
        break;
      }
      case '/exam/common/class/': data = [
        { id: 31, name: '一班', grade_id: 7, class_type: 1, stu_num: state.classStudentCount ?? 36 },
        { id: 32, name: '二班', grade_id: 7, class_type: 1, stu_num: 24 },
        { id: 33, name: '空班', grade_id: 7, class_type: 1, stu_num: 0 },
      ]; break;
      case '/exam/venue_plan/add/':
        if (state.venueCreateDisconnect) throw new Error('network interrupted');
        state.venuePlanCreated = JSON.parse(options.body);
        data = ''; break;
      case '/exam/common/teacher/': data = [{ id: 71, name: '模拟教师', is_configured: url.searchParams.has('origin') }, ...(state.candidateRemoved ? [] : [{ id: 72, name: '候选教师' }])]; break;
      case '/exam/exam_paper/make_paper_teacher/':
        if (state.paperTeacherDisconnect) throw new Error('network interrupted');
        state.paperTeacher = JSON.parse(options.body).teacher_id;
        data = ''; break;
      case '/exam/exam_paper/marking_config/edit/':
      case '/exam/exam_paper/marking_config/switch/':
        if (state.assignmentDisconnect) throw new Error('network interrupted');
        data = ''; break;
      case '/exam/exam_paper/marking_config/':
        if (state.markingConfigUnreadable && state.markingConfigStatus === 'published') throw new Error('network interrupted');
        data = { paper_id: state.markingConfigPaper || 75, maring_config_status: state.markingConfigStatus || 'pending', q_list: [
          { q_id: 901, q_no: '1', q_type_name: '计算题', mode: 'tea', rule: 'random', need_all_num: 5, tea_correct_info: [{ tea_id: state.markingConfigTeacherId || 71, tea_name: '模拟教师', need_num: 5, finished_num: 2 }] },
        ] }; break;
      case '/exam/exam_paper/marking_config/check/': data = { paper_id: 75, sheet_status: state.publicationReady ? 0 : 1, tea_status: 0, check_info: state.publicationReady ? [] : ['第一考场仍有待收录答题卡'], tea_check_info: [] }; break;
      case '/exam/exam_paper/marking_config/publish/':
        if (state.publicationResponse === 'malformed') return { ok: true, json: async () => ({ unexpected: true }) };
        if (state.publicationResponse === 'denied') return { ok: true, json: async () => ({ response: 'fail', message: '无权发布' }) };
        state.markingConfigStatus = 'published';
        data = ''; break;
      case '/exam/exam_paper/marking_config/venue/': data = { paper_id: 75, venue_list: [
        { venue_id: 'R-01', venue_name: '第一考场', seat_list: [{ stu_id: 80, stu_name: '甲同学', cls_name: '一班', seat_no: '001' }, { stu_id: 81, stu_name: '乙同学', seat_no: '002' }, { stu_id: 82, stu_name: '丙同学', seat_no: '003' }] },
      ] }; break;
      case '/exam/exam_paper/marking_config/detail/': data = { paper_id: 75, q_id: state.markingResultQuestion || 901, venue_id: 'R-01', q_info: { ask_list: [{ score: 5 }, { score: 5 }] }, stu_list: [
        { stu_id: 80, response_id: 71, stu_score: state.rescoreChanged ? [1, 2] : state.rescoreReady ? [0, 3] : [0, null], currect_tea_name: '模拟教师' },
        { stu_id: 81, response_id: 0, stu_score: [], sub_status: 'absent' },
      ] }; break;
      case '/exam/exam_paper/marking_config/re_submit/':
        if (state.markingResultDisconnect) throw new Error('network interrupted');
        state.rescoreBody = JSON.parse(options.body);
        state.rescoreChanged = true;
        data = ''; break;
      case '/exam/exam_paper/sheet/venue/': data = { rooms: [
        { room_id: 3, plan_id: 41, room_name: '北楼第一考场', all_num: 8, collect_num: 0, absent_num: 1 },
        { room_id: 3, plan_id: 42, room_name: '南楼第一考场', all_num: 9, collect_num: 3, absent_num: state.intakeStatus === 'absent' ? 1 : 0 },
      ].filter(room => !state.intakeRoomRemoved || room.plan_id !== 42) }; break;
      case '/exam/exam_paper/sheet/venue/stu/':
        if (state.denyStudents) return { ok: true, json: async () => ({ response: 'fail', message: '无权查看该考场' }) };
        data = { stu_list: [
          { stu_id: 80, stu_name: '甲同学', exam_no: state.intakeExamNo ?? '002', sub_status: state.intakeStatus ?? (state.intakeReady ? '' : 'done'), processed_pages: state.intakeReady ? 0 : 2, all_pages: 2, scan_pages: state.intakeStatus === undefined && !state.intakeReady ? [{ original_key: 'https://fixture.invalid/private.png' }] : [] },
          { stu_id: 81, stu_name: '乙同学', exam_no: '003', sub_status: 'absent', processed_pages: 0, all_pages: 2 },
        ] }; break;
      case '/exam/exam_paper/sheet/stu/set_absent/':
      case '/exam/exam_paper/sheet/stu/delete/':
        if (state.intakeDisconnect) throw new Error('network interrupted');
        state.intakeStatus = url.pathname.endsWith('/set_absent/') ? 'absent' : '';
        if (state.failAfterIntakeWrite) state.denyStudents = true;
        data = ''; break;
      case '/exam/exam_paper/sheet/collect/':
        if (state.intakeCollectDisconnect) throw new Error('network interrupted');
        state.intakeCollectBody = JSON.parse(options.body);
        data = { scan_batch_id: 1 };
        break;
      case '/exam/venue_plan/list/': {
        const page = Number(url.searchParams.get('page'));
        const plan = page === 2 ? { id: 72, venue_name: state.venueRenamed ? '已改名考场' : '备用考场', grade_id: 7, grade_name: '七年级', class_names: ['一班'] }
          : { id: 71, venue_name: '期中考场', grade_id: 7, grade_name: '七年级', class_names: ['一班'] };
        data = { data: { cur_page: page, total_page: state.venueMultiplePages ? 2 : 1, venue_plan_list: [plan] } }; break;
      }
      case '/exam/exam_paper/venue_plan/set/':
        if (state.venueDisconnect) throw new Error('network interrupted');
        state.venuePlanId = JSON.parse(options.body).venue_plan_id;
        data = ''; break;
      case '/exam/venue_plan/brief_info/': data = { data_list: url.searchParams.get('type') === '1'
        ? [{ id: 31, name: '一班', stu_num: 1 }, { id: 32, name: '二班', stu_num: 1 }]
        : [{ id: 'R1', name: '第一考场', stu_num: 1 }, { id: 'R2', name: '第二考场', stu_num: 1 }] }; break;
      case '/exam/venue_plan/detail/': {
        const scope = url.searchParams.get('class_ids') || url.searchParams.get('rooms');
        if (scope && !['31', 'R1|R2'].includes(scope)) throw new Error('unexpected export scope');
        const group = { name: '分组/01', stu_num: 1, stu_list: [{ no: '001', stu_name: '=1+1', class_name: '一班', exam_no: '0002', room_no: '01', seat_no: '007' }] };
        data = { venue_rooms_list: scope === 'R1|R2' ? [group, { ...group, name: '分组:01' }] : [group] };
        break;
      }
      case '/exam/my_task/list/': data = { data: [
        { model: 'tea', correct_status: 'done', paper_id: 52, exam_name: '阶段考试', subject_name: '数学', q_list: [] },
        { model: 'ai', correct_status: 'processing', paper_id: 52, exam_name: '阶段考试', subject_name: '数学', q_list: [{ q_id: 7, q_no: 1, need_num: 2, finished_num: 1 }] },
      ] }; break;
      case '/exam/my_task/q_list/': data = [
        { q_id: 6, q_no: 1, need_num: 1, finished_num: 1, q_info: { ask_list: [] } },
        { q_id: 7, q_no: 2, q_type_name: '填空题', need_num: 2, finished_num: 1, q_info: { q_id: 7, score: 5, content: '<p>计算&amp;说明</p>', rule: '分步给分', ask_list: [{ ask_id: 8, score: 5, content: '写出结果', answer: ['4', '四'], parse: '参考解析' }] } },
      ]; break;
      case '/exam/my_task/detail/': {
        const response = { paper_id: 52, q_id: state.mismatchedResponses ? 8 : 7, response_id: 91, stu_id: 95, ai_score: 0, ask_scores: [0], answer_img: { original_key: 'marks/example one.png' }, ai_correct_res: { reason: '未写步骤' } };
        state.markingBatch += 1;
        data = state.markingBatch === 1 ? [response] : [response, { ...response, response_id: 92, stu_id: 96, answer_img: 'https://untrusted.invalid/private.png' }];
        break;
      }
      case '/exam/my_task/submit_batch/': {
        if (state.markingSubmit === 'disconnect') throw new Error('network interrupted');
        if (state.markingSubmit === 'partial') data = { success_num: 1, changed_num: 0, fail_list: [{ index: 1, response_id: 92, reason: '待复核' }] };
        else data = { success_num: 1, changed_num: 1, fail_list: [] };
        break;
      }
      case '/config/q_type/subject/list/': data = { subject_list: [{ subject_id: 2, type_list: [{ type_id: 11, type_name: '选择题' }, { type_id: 12, type_name: '填空题' }] }] }; break;
      case '/tea/study/new/k/graph/': data = { tree_list: [{ k_id: 601, k_name: '代数', is_node: 0, children: [{ k_id: 602, k_name: '函数', is_node: 1 }] }] }; break;
      case '/exam/my_paper/make_ai/':
        if (state.aiPaperDisconnect) throw new Error('network interrupted');
        state.aiPaperBody = JSON.parse(options.body); data = { paper_id: 83 }; break;
      case '/exam/my_paper/list/': {
        const page = Number(url.searchParams.get('page'));
        const rows = page === 1
          ? [{ exam_id: 60, exam_subject_id: 70, status: 'draft', exam_name: '尚未组卷' }]
          : [{ exam_id: 61, exam_subject_id: 71, paper_id: 81, status: state.myPaperStatus, exam_name: '阶段组卷', subject_name: '数学' }];
        data = { cur_page: page, total_page: 2, paper_list: rows };
        break;
      }
      case '/tea/test/teaching/book/': data = [{ id: 91, stage_id: 2, subject_id: 2, subject_name: '数学', grade_id: 7, grade_name: '七年级', press_id: 3, press_name: '人民教育出版社', volume_id: 4, volume_name: '上册', book_name: '数学七年级上册' }, { id: 92, stage_id: 2, subject_id: 1, subject_name: '语文', book_name: '语文教材' }]; break;
      case '/tea/test/teaching/book/catalog/': data = { catalog_list: [{ id: 501, name: '第一章', is_node: 0, level: 1 }, { id: 502, name: '第二章', is_node: 0, level: 1 }] }; break;
      case '/exam/my_paper/finished/':
        if (state.paperFinishDisconnect) throw new Error('network interrupted');
        state.paperFinishBody = JSON.parse(options.body); state.myPaperStatus = 'done'; data = ''; break;
      case '/exam/my_paper/make_paper/':
        state.makePaperBody = JSON.parse(options.body);
        if (state.makePaperDisconnect) throw new Error('network interrupted');
        data = { paper_id: state.makePaperReturnId }; break;
      case '/exam/my_paper/preview/':
        if (url.searchParams.get('paper_id') === '83' && state.aiPreviewDisconnect) { state.aiPreviewDisconnect = false; throw new Error('preview connection interrupted'); }
        if (url.searchParams.get('paper_id') === '81' && state.answerSheetPreviewChanged) { state.answerSheetPreviewChanged = false; throw new Error('paper changed'); }
        data = { data: {
        ...(url.searchParams.get('paper_id') === '83' ? { paper_id: 83, base_config: { group_type: state.badAiPreview ? 'bad' : 'easy_hard', title: 1, subtitle: 1, line: 0, secrecy: 0, paper_info: 1, stu_input: 1, score: 0, notice: 0, ques_desc: 1, ques_score: 1 }, questions: [{ group_no: 1, group_name: 'AI 选择题', group_score: 5, q_list: [{ q_id: 701, q_type_id: 11, q_no: 1, content: '生成题干', ask_list: [{ ask_id: 702, display: 1, content: '选答案', score: 5, answer: 'A' }] }] }] } : {
        paper_id: state.wrongPaper ? 99 : 81, exam_subject_id: 71, base_config: { group_type: 'easy_hard', title: 1, subtitle: 0, line: 0, secrecy: 0, paper_info: 1, stu_input: 0, score: 0, notice: 0, ques_desc: 1, ques_score: 0 },
        name: state.makePaperPreviewChanged ? '网页已修改' : '期末试卷', subtitle: '', input_cols: '', notices: '', questions: [{ group_no: 1, group_name: '选择题', group_score: 3, q_list: [
          { q_id: 671, q_type_id: 11, content: `<p>${'甲'.repeat(120)}题干结尾</p>`, ask_list: state.makePaperMultipleTargets ? [
            { ask_id: 672, display: 1, score: 3, fill_score: [1, 2], options: [{ option: 'A', content: '答案选项', is_right: 1 }], parse: '理由' },
            { ask_id: 673, display: 1, score: 4, fill_score: [2, 2] },
          ] : [{ ask_id: 672, display: 1, score: 3, fill_score: [1, 2], options: [{ option: 'A', content: '答案选项', is_right: 1 }], parse: '理由' }] },
        ] }],
        }),
      } }; break;
      case '/exam/my_paper/answersheet/': data = { paper_id: 81, exam_subject_id: 71, base_config: { title: '数学答题卡', paper: 'A4', columns: 2 }, html_config: {
        signature: 'fixture', source: [{ key: 'q1', no: '1', type: '选择题', score: 3, options: [{ label: 'A' }] }],
      }, point: [] };
      if (state.answerSheetSaved) data = { paper_id: 81, exam_subject_id: 71, ...state.answerSheetSaved };
      if (state.answerSheetReadbackDisconnect) { state.answerSheetReadbackDisconnect = false; throw new Error('readback interrupted'); }
      break;
      case '/exam/my_paper/submit_sheet/':
        state.answerSheetBody = JSON.parse(options.body);
        if (state.answerSheetDisconnect) throw new Error('network interrupted');
        state.answerSheetSaved = state.answerSheetBody;
        data = ''; break;
      default: throw new Error('unexpected request');
    }
    return { ok: true, json: async () => ({ response: 'ok', data }) };
  } });
  const app = new App(new RealStore(client));
  app.page = 'browse';
  app.live = true;
  app.features = new FeatureStore(client);
  return { app, client, calls, state };
}

test('current exam make-paper payload matches the public editor serializer', () => {
  const payload = buildCurrentExamMakePaperPayload({
    task: { exam_subject_id: 71, paper_id: 81 },
    groups: [
      { title: '选择题', items: [{ sourceQuestion: { id: 701, q_type_id: 11, ask_list: [{ id: 702, display: 1 }] }, sourceAskIndex: 0, score: 5 }] },
      { title: '已导入题', items: [{ paperSource: { q_id: 801, q_type_id: 12 }, ask_list: [{ ask_id: 802, display: 6, score: 3 }] }] },
    ],
    template: ['主标题', '试卷信息栏', '大题评分区'], sort: '由易到难',
    text: { title: '期末试卷', subtitle: '七年级', studentInfo: 4, notice: '注意事项' },
  });
  assert.deepEqual(payload, {
    exam_subject_id: 71, paper_id: 81,
    base_config: { title: 1, subtitle: 0, line: 0, secrecy: 0, paper_info: 1, stu_input: 0, score: 0, notice: 0, ques_desc: 0, ques_score: 1, group_type: 'easy_hard' },
    name: '期末试卷', subtitle: '七年级', input_cols: '4', notices: '注意事项',
    questions: [
      { group_no: 1, group_name: '选择题', q_list: [{ q_id: 701, q_no: 1, q_type_id: 11, ask_list: [{ ask_id: 702, ask_no: 1, display: 1, score: 5 }] }] },
      { group_no: 2, group_name: '已导入题', q_list: [{ q_id: 801, q_no: 2, q_type_id: 12, ask_list: [{ ask_id: 802, ask_no: 1, display: 6, score: 3 }] }] },
    ],
  });
});

test('current exam make-paper payload rejects missing source, duplicate asks and inconsistent fill scores', () => {
  const base = { task: { exam_subject_id: 71 }, groups: [], template: [], sort: '自定义', text: { title: '试卷' } };
  assert.throws(() => buildCurrentExamMakePaperPayload({ ...base, groups: [{ title: '题组', items: [{ ask_list: [] }] }] }), /缺少资源标识/);
  assert.throws(() => buildCurrentExamMakePaperPayload({ ...base, groups: [{ title: '题组', items: [{ paperSource: { q_id: 1, q_type_id: 1 }, ask_list: [{ ask_id: 2, display: 1, score: 1 }, { ask_id: 2, display: 1, score: 1 }] }] }] }), /小问标识重复/);
  assert.throws(() => buildCurrentExamMakePaperPayload({ ...base, groups: [{ title: '题组', items: [{ paperSource: { q_id: 1, q_type_id: 1 }, ask_list: [{ ask_id: 2, display: 1, score: 3, fill_score: [1, 1] }] }] }] }), /各空分值/);
  assert.throws(() => buildCurrentExamMakePaperPayload({ ...base, groups: [{ title: '题组', items: [{ paperSource: { q_id: 1, q_type_id: 1 }, ask_list: [{ ask_id: 2, display: 4, score: 3 }] }] }] }), /连线题/);
  assert.throws(() => buildCurrentExamMakePaperPayload({ ...base, groups: [{ title: '题组', items: [{ paperSource: { q_id: 1, q_type_id: 1 }, ask_list: [{ ask_id: 2, display: 1, score: 1 }, { ask_id: 3, display: 2, score: 2 }] }] }] }), /展示形式不一致/);
});

test('my paper editor loads a draft and saves the exact web payload after confirmation and recheck', async () => {
  const { app, calls, state } = fixture();
  await app.handle('J'); await app.handle('p'); await app.handle(']');
  await app.handle('e');
  let frame = app.currentExamFrames.at(-1);
  assert.equal(frame.kind, 'paper-editor');
  assert.ok(frame.draft, app.message);
  assert.equal(frame.draft.text.title, '期末试卷');
  assert.equal(frame.draft.groups[0].items[0].ask_list[0].fill_score[0], 1);
  assert.match(app.render(64, 20), /编辑本人试卷/);
  const target = index => { frame.targetIndex = index; frame.index = app.currentExamPaperEditorDisplayIndex(frame, index); };
  target(0); await app.handle('', { name: 'enter' });
  while (frame.paperEditorInput.value) await app.handle('', { name: 'backspace' });
  await typeExamChars(app, '更新试卷'); await app.handle('', { name: 'enter' });
  assert.equal(frame.draft.text.title, '更新试卷');
  target(15); await app.handle('', { name: 'enter' });
  while (frame.paperEditorInput.value) await app.handle('', { name: 'backspace' });
  await typeExamChars(app, '综合选择题'); await app.handle('', { name: 'enter' });
  target(16);
  await app.handle('s');
  assert.equal(frame.paperEditorConfirm, true);
  await app.handle('n');
  assert.equal(calls.some(call => call.url.pathname === '/exam/my_paper/make_paper/'), false);
  await app.handle('s');
  await app.handle('y');
  assert.deepEqual(state.makePaperBody, {
    exam_subject_id: 71, paper_id: 81,
    base_config: { title: 1, subtitle: 0, line: 0, secrecy: 0, paper_info: 1, stu_input: 0, score: 0, notice: 0, ques_desc: 1, ques_score: 0, group_type: 'easy_hard' },
    name: '更新试卷', subtitle: '', input_cols: '', notices: '',
    questions: [{ group_no: 1, group_name: '综合选择题', q_list: [{ q_id: 671, q_no: 1, q_type_id: 11, ask_list: [{ ask_id: 672, ask_no: 1, display: 1, score: [1, 2] }] }] }],
  });
  assert.match(app.message, /已保存/);
  const writes = calls.filter(call => call.url.pathname === '/exam/my_paper/make_paper/');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].options.method, 'POST');
});

test('my paper editor rejects changed preview or task before writing and locks unknown saves', async () => {
  const changed = fixture();
  await changed.app.handle('J'); await changed.app.handle('p'); await changed.app.handle(']'); await changed.app.handle('e');
  const task = changed.app.currentExamFrames.at(-1);
  changed.state.makePaperPreviewChanged = true;
  await task && changed.app.handle('s'); await changed.app.handle('y');
  assert.match(changed.app.message, /已被修改/);
  assert.equal(changed.calls.some(call => call.url.pathname === '/exam/my_paper/make_paper/'), false);

  const uncertain = fixture();
  await uncertain.app.handle('J'); await uncertain.app.handle('p'); await uncertain.app.handle(']'); await uncertain.app.handle('e');
  uncertain.state.makePaperDisconnect = true;
  await uncertain.app.handle('s'); await uncertain.app.handle('y');
  assert.match(uncertain.app.message, /结果未知/);
  await uncertain.app.handle('s');
  assert.match(uncertain.app.message, /待核对/);
  assert.equal(uncertain.calls.filter(call => call.url.pathname === '/exam/my_paper/make_paper/').length, 1);
});

test('current exam preview initializes an editor draft that round-trips its saved structure', () => {
  const task = { id: '61:71', exam_subject_id: 71, paper_id: 81 };
  const preview = { paper_id: 81, name: '期末试卷', subtitle: '七年级', input_cols: '姓名、班级', notices: '注意事项', base_config: { group_type: 'hard_easy', title: 1, subtitle: 1, line: 0, secrecy: 0, paper_info: 1, stu_input: 1, score: 0, notice: 1, ques_desc: 1, ques_score: 0 }, questions: [{ group_no: 4, group_name: '综合题', q_list: [{ q_id: 701, q_type_id: 11, ask_list: [{ ask_id: 702, display: 5, score: 4, fill_score: [2, 2] }] }] }] };
  const draft = buildCurrentExamEditorDraft(preview, task);
  assert.deepEqual(buildCurrentExamMakePaperPayload(draft), {
    exam_subject_id: 71, paper_id: 81, base_config: { title: 1, subtitle: 1, line: 0, secrecy: 0, paper_info: 1, stu_input: 1, score: 0, notice: 1, ques_desc: 1, ques_score: 0, group_type: 'hard_easy' },
    name: '期末试卷', subtitle: '七年级', input_cols: '姓名、班级', notices: '注意事项',
    questions: [{ group_no: 1, group_name: '综合题', q_list: [{ q_id: 701, q_no: 1, q_type_id: 11, ask_list: [{ ask_id: 702, ask_no: 1, display: 5, score: [2, 2] }] }] }],
  });
});

test('my paper editor navigation maps every ask and blank to its displayed row', async () => {
  const { app } = fixture();
  await app.handle('J'); await app.handle('p'); await app.handle(']'); await app.handle('e');
  const frame = app.currentExamFrames.at(-1);
  frame.draft.groups[0].items[0].ask_list = [
    { ask_id: 672, display: 1, score: 3, fill_score: [1, 2] },
    { ask_id: 673, display: 1, score: 4, fill_score: [2, 2] },
  ];
  app.syncCurrentExamPaperEditor(frame);
  const asks = frame.targets.map((target, index) => ({ target, index })).filter(({ target }) => target.kind === 'ask');
  const fills = frame.targets.map((target, index) => ({ target, index })).filter(({ target }) => target.kind === 'fill');
  assert.deepEqual(asks.map(({ target }) => target.askIndex), [0, 1]);
  assert.deepEqual(fills.map(({ target }) => [target.askIndex, target.fillIndex]), [[0, 0], [0, 1], [1, 0], [1, 1]]);
  assert.deepEqual(asks.map(({ target, index }) => [target.row, app.currentExamPaperEditorDisplayIndex(frame, index)]), [[17, 17], [20, 20]]);
  assert.deepEqual(fills.map(({ target, index }) => [target.row, app.currentExamPaperEditorDisplayIndex(frame, index)]), [[18, 18], [19, 19], [21, 21], [22, 22]]);
});

test('current exam browser follows paginated exam, subject, room and student status with GET only', async () => {
  const { app, calls, state } = fixture();
  await app.handle('J');
  await app.handle(']');
  assert.match(app.render(80, 24), /阶段考试 2/);
  await app.handle('', { name: 'enter' });
  assert.match(app.render(80, 24), /考试科目/);
  await app.handle('', { name: 'return' });
  assert.match(app.message, /未开放答题卡/);
  assert.equal(calls.length, 4);
  await app.handle('j');
  await app.handle('', { name: 'return' });
  assert.match(app.render(80, 24), /北楼第一考场.*已录 0/);
  await app.handle('j');
  await app.handle('', { name: 'return' });
  const active = app.currentExamFrames.at(-1);
  assert.equal(active.rows[0].examNo, '002');
  assert.equal(Object.hasOwn(active.rows[0], 'scan_pages'), false);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const frame = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(frame, /甲同学.*已录入.*2\/2/);
    assert.match(frame, /乙同学.*缺考.*0\/2/);
    assert.ok(frame.split('\r\n').every(line => textWidth(line) < width));
  }
  const run = calls.map(({ url, options }) => {
    assert.equal(url.origin, 'https://teaapi.5gzhike.com');
    assert.equal(url.searchParams.get('sessionid'), 'exam-test');
    assert.equal(options.method, 'GET');
    assert.equal(options.body, undefined);
    return [url.pathname, Object.fromEntries([...url.searchParams].filter(([name]) => !['sessionid', 'u', 'device', 'login_client', 'school_id', 'from_xf', 'uuid'].includes(name)))];
  });
  assert.deepEqual(run, [
    ['/tea/stage/', { stage_id: '0' }],
    ['/exam/exam_paper/list/', { stage_id: '2', cur_page: '1', per_page: '10' }],
    ['/exam/exam_paper/list/', { stage_id: '2', cur_page: '2', per_page: '10' }],
    ['/exam/exam_paper/detail/', { exam_id: '52' }],
    ['/exam/exam_paper/sheet/venue/', { exam_subject_id: '96' }],
    ['/exam/exam_paper/sheet/venue/stu/', { exam_subject_id: '96', plan_id: '42', room_id: '3' }],
  ]);
  state.denyStudents = true;
  await app.handle('r');
  assert.match(app.message, /无权查看该考场/);
  assert.deepEqual(active.rows, []);
  assert.doesNotMatch(app.render(80, 24), /甲同学/);
  await app.handle('b');
  assert.equal(app.currentExamFrames.at(-1).kind, 'rooms');
  assert.equal(app.currentExamFrames.at(-1).index, 1);
  app.installSession(app.store, null, 'other-account');
  assert.deepEqual(app.currentExamFrames, []);
});

test('current exam scope rejects mismatched responses and room selection before student fetch', async () => {
  const requests = [];
  const features = new FeatureStore({ request: async path => { requests.push(path); return [{ exam_id: 55, exam_subject_id: 99 }]; } });
  await assert.rejects(features.loadCurrentExamSubjects({ id: 54 }), /不属于当前考试/);
  await assert.rejects(features.loadCurrentExamIntakeRooms({ id: 99, canViewIntake: false }), /未开放/);
  await assert.rejects(features.loadCurrentExamIntakeStudents({ id: 99, canViewIntake: true }, { id: 5, planId: 8, subjectId: 98 }), /当前科目/);
  assert.deepEqual(requests, ['/exam/exam_paper/detail/']);
});

test('exam intake scan requires explicit confirmation before scanner connection and renders controls safely', async () => {
  const { app, state } = fixture();
  state.intakeReady = true;
  const frame = await openIntakeRoster(app);
  app.examScannerFactory = () => { throw new Error('scanner must not connect before confirmation'); };
  await app.handle('s');
  assert.equal(app.confirmAction.type, 'exam-scan-connect');
  assert.match(app.message, /不提交数据.*按 y 连接/);
  await app.handle('n');
  assert.equal(app.confirmAction, null);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const output = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(output, /s扫描整场.*f刷新识别批次/);
    assert.ok(output.split('\r\n').every(line => textWidth(line) < width));
  }
});

test('intake batch refresh uses the exact subject and batch query and rejects cross-scope results', async () => {
  const requests = [];
  const features = new FeatureStore({ request: async (path, options) => {
    requests.push({ path, options });
    return { scan_batch_id: 8, exam_subject_id: 96, scan_status: 'partial', error_list: [{ stu_id: 80, err_info: '页码不清晰' }], stu_list: [{ stu_id: 80, sub_status: 'failed', processed_pages: 1, all_pages: 2 }] };
  } });
  const subject = { id: 96, canViewIntake: true };
  const result = await features.refreshCurrentExamIntakeBatch(subject, 8);
  assert.deepEqual(requests[0], { path: '/exam/exam_paper/sheet/task/refresh/', options: { params: { exam_subject_id: 96, scan_batch_id: 8 }, writeIntent: true } });
  assert.deepEqual(result, { batchId: 8, subjectId: 96, status: 'partial', errors: [{ studentId: 80, reason: '页码不清晰' }], students: [{ studentId: 80, status: 'failed', processedPages: 1, totalPages: 2 }] });
  const mismatched = new FeatureStore({ request: async () => ({ scan_batch_id: 9, exam_subject_id: 96, scan_status: 'done' }) });
  await assert.rejects(mismatched.refreshCurrentExamIntakeBatch(subject, 8), /不匹配/);
});

test('exam intake collection checks current roster page counts, exact payload and unknown-outcome lock', async () => {
  const { app, calls, state } = fixture();
  state.intakeReady = true;
  const frame = await openIntakeRoster(app);
  const subject = frame.subject;
  const room = frame.room;
  const upload = { url: 'https://file.5gzhike.com/exam/scan.zip', totalPages: 2 };
  let current = true;
  await assert.rejects(app.features.collectCurrentExamIntake(subject, room, { ...upload, totalPages: 4 }, () => current), /页数与当前考场/);
  const batch = await app.features.collectCurrentExamIntake(subject, room, upload, () => current);
  assert.equal(batch, 1);
  const posted = calls.find(call => call.url.pathname.endsWith('/sheet/collect/'));
  assert.deepEqual(JSON.parse(posted.options.body), { exam_subject_id: 96, room_id: 3, file_url: upload.url, total_pages: 2 });
  assert.equal(posted.url.searchParams.get('sessionid'), 'exam-test');

  const unknown = fixture();
  unknown.state.intakeReady = true;
  const unknownFrame = await openIntakeRoster(unknown.app);
  unknown.state.intakeCollectDisconnect = true;
  await assert.rejects(unknown.app.features.collectCurrentExamIntake(unknownFrame.subject, unknownFrame.room, upload, () => true), /结果未知/);
  await assert.rejects(unknown.app.features.collectCurrentExamIntake(unknownFrame.subject, unknownFrame.room, upload, () => true), /尚待核对/);
  assert.equal(unknown.calls.filter(call => call.url.pathname.endsWith('/sheet/collect/')).length, 1);
});

async function openVenuePlanCreation(app) {
  await app.handle('v');
  await app.handle('n');
  await app.handle('1');
  await app.handle('', { name: 'return' });
  await app.handle(' ');
  await app.handle('s');
}

async function typeExamChars(app, value) {
  for (const char of value) await app.handle(char);
}

test('venue plan wizard scopes classes, previews randomized room plan and sends exact confirmed payload', async () => {
  const { app, calls, state } = fixture();
  await app.handle('J');
  await app.handle('v');
  await openVenuePlanCreation(app);
  assert.equal(app.currentExamFrames.at(-1).kind, 'venue-create-review');
  assert.match(app.render(64, 22), /36/);
  await app.handle('p');
  await app.handle('f');
  assert.match(app.render(80, 24), /考场方案生成预览/);
  await app.handle('y');
  await typeExamChars(app, '七年级随机方案');
  await app.handle('', { name: 'return' });
  assert.match(app.render(80, 24), /七年级随机方案/);
  await app.handle('e');
  await typeExamChars(app, '2026');
  await app.handle('', { name: 'return' });
  await app.handle('e');
  await app.handle('', { name: 'backspace' });
  await typeExamChars(app, '5');
  await app.handle('', { name: 'return' });
  await app.handle('n');
  assert.equal(app.currentExamFrames.at(-1).kind, 'venue-create-confirm');
  assert.match(app.render(64, 22), /确认随机生成考场方案/);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    for (const line of lines) assert.equal(line.length <= width - 1, true);
  }
  await app.handle('y');
  assert.match(app.message, /考场方案已生成/);
  assert.equal(calls.filter(call => call.url.pathname === '/exam/venue_plan/add/').length, 1);
  const createIndex = calls.findIndex(call => call.url.pathname === '/exam/venue_plan/add/');
  const body = JSON.parse(calls[createIndex].options.body);
  assert.deepEqual(body, { name: '七年级随机方案', grade_id: 7, class_type: 1, class_ids: [31], stu_num_per: 30, pref: '2026', begin_no: 5, rule: 'random' });
  assert.deepEqual(calls.filter(call => call.options.method === 'GET').map(call => call.url.pathname), [
    '/tea/stage/', '/exam/exam_paper/list/', '/exam/venue_plan/list/', '/exam/common/info/', '/exam/common/class/', '/exam/common/class/', '/exam/venue_plan/list/',
  ]);
  assert.equal(state.venuePlanCreated.name, '七年级随机方案');
});

test('venue creation validates class snapshots and uncertain results cannot trigger a second generation', async () => {
  const { app, calls, state } = fixture();
  await app.handle('J');
  await app.handle('v');
  await openVenuePlanCreation(app);
  const review = app.currentExamFrames.at(-1);
  assert.throws(() => app.features.registerCurrentExamVenueCreation(2, 7, 1, review.classes, { name: 'Bad', classIds: [999], perRoom: 30, startRoom: 1, prefix: '' }), /班级超出/);
  await app.handle('y');
  await typeExamChars(app, '方案');
  await app.handle('', { name: 'return' });
  await app.handle('n');
  state.classStudentCount = 37;
  await app.handle('y');
  assert.match(app.message, /班级名单或人数已变化/);
  assert.equal(calls.some(call => call.url.pathname === '/exam/venue_plan/add/'), false);
  state.classStudentCount = 36;
  await app.handle('b');
  await openVenuePlanCreation(app);
  await app.handle('y');
  await typeExamChars(app, '方案');
  await app.handle('', { name: 'return' });
  await app.handle('n');
  state.classStudentCount = 36;
  state.venueCreateDisconnect = true;
  await app.handle('y');
  assert.match(app.message, /生成结果未知/);
  await app.handle('b');
  await app.handle('n');
  await app.handle('n');
  await app.handle('y');
  assert.match(app.message, /未知结果操作/);
  assert.equal(calls.filter(call => call.url.pathname === '/exam/venue_plan/add/').length, 1);
});

test('venue generation cancellation never sends the create request', async () => {
  const { app, calls } = fixture();
  await app.handle('J');
  await app.handle('v');
  await openVenuePlanCreation(app);
  await app.handle('y');
  await typeExamChars(app, '取消方案');
  await app.handle('', { name: 'return' });
  await app.handle('n');
  await app.handle('n');
  assert.equal(app.currentExamFrames.at(-1).kind, 'venue-create-input');
  assert.equal(calls.some(call => call.url.pathname === '/exam/venue_plan/add/'), false);
});

async function openExamSchedule(app) {
  await app.handle('J');
  while (app.busy) await new Promise(resolve => setImmediate(resolve));
  await app.handle(']');
  await app.handle('', { name: 'return' });
  while (app.busy) await new Promise(resolve => setImmediate(resolve));
  await app.handle('j');
  await app.handle('s');
}

test('exam schedule edits every subject, confirms exact payload, and refreshes current subjects', async () => {
  const { app, calls, state } = fixture();
  await openExamSchedule(app);
  assert.equal(app.currentExamFrames.at(-1).kind, 'exam-schedule-input');
  const frame = app.currentExamFrames.at(-1);
  const editField = async (index, value) => {
    frame.index = index;
    await app.handle('e');
    await typeExamChars(app, value);
    await app.handle('', { name: 'return' });
  };
  await editField(0, '2026-12-10');
  await editField(1, '10:00');
  await editField(2, '11:00');
  await app.handle('s');
  assert.equal(app.currentExamFrames.at(-1).kind, 'exam-schedule-confirm');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    for (const line of lines) assert.equal(line.length <= width - 1, true);
  }
  await app.handle('y');
  assert.match(app.message, /考试时间已保存/);
  assert.deepEqual(state.scheduleSaved, { exam_subject_list: [
    { exam_subject_id: 95, exam_date: '2026-12-10', start_time: '2026-12-10 10:00:00', end_time: '2026-12-10 11:00:00' },
    { exam_subject_id: 96, exam_date: '2026-12-11', start_time: '2026-12-11 09:00:00', end_time: '2026-12-11 10:00:00' },
  ] });
  assert.equal(calls.filter(call => call.url.pathname === '/exam/exam_paper/time/set/').length, 1);
});

test('exam schedule rejects invalid dates and changed subjects; unknown writes lock the exam', async () => {
  const { app, calls, state } = fixture();
  await openExamSchedule(app);
  let frame = app.currentExamFrames.at(-1);
  frame.rows[0].date = '2026-12-01';
  await app.handle('s');
  assert.match(app.message, /日期/);
  frame.rows[0].date = '2026-02-30';
  frame.rows[0].start = '10:00';
  frame.rows[0].end = '11:00';
  await app.handle('s');
  assert.match(app.message, /考试日期/);
  frame.rows[0].date = '2026-12-10';
  frame.rows[0].start = '25:00';
  frame.rows[0].end = '26:00';
  await app.handle('s');
  assert.match(app.message, /开始和结束时间/);
  frame.rows[0].start = '10:00';
  frame.rows[0].end = '11:00';
  frame.rows[1].date = '2026-12-11';
  frame.rows[1].start = '10:00';
  frame.rows[1].end = '11:00';
  await app.handle('s');
  state.scheduleChanged = true;
  await app.handle('y');
  assert.match(app.message, /科目已变化/);
  assert.equal(calls.some(call => call.url.pathname === '/exam/exam_paper/time/set/'), false);
  state.scheduleChanged = false;
  await app.handle('b');
  frame = app.currentExamFrames.at(-1);
  frame.rows = frame.rows.map(row => ({ ...row, start: '10:00', end: '11:00' }));
  await app.handle('s');
  state.scheduleDisconnect = true;
  await app.handle('y');
  assert.match(app.message, /结果未知/);
  assert.equal(app.features.examScheduleLocks.has(52), true);
  assert.equal(calls.filter(call => call.url.pathname === '/exam/exam_paper/time/set/').length, 1);
});

test('exam schedule confirmation cancellation sends no write', async () => {
  const { app, calls } = fixture();
  await openExamSchedule(app);
  const frame = app.currentExamFrames.at(-1);
  for (const row of frame.rows) { row.start = '09:00'; row.end = '10:00'; }
  await app.handle('s');
  assert.equal(app.currentExamFrames.at(-1).kind, 'exam-schedule-confirm');
  await app.handle('n');
  assert.equal(app.currentExamFrames.at(-1), frame);
  assert.equal(calls.some(call => call.url.pathname === '/exam/exam_paper/time/set/'), false);
});

async function openIntakeRoster(app) {
  await app.handle('J');
  await app.handle(']');
  await app.handle('', { name: 'return' });
  await app.handle('j');
  await app.handle('', { name: 'return' });
  await app.handle('j');
  await app.handle('', { name: 'return' });
  return app.currentExamFrames.at(-1);
}

async function openMarkingConfig(app) {
  await app.handle('J');
  await app.handle(']');
  await app.handle('', { name: 'return' });
  await app.handle('j');
  await app.handle('m');
  return app.currentExamFrames.at(-1);
}

async function selectExamSubject(app) {
  await app.handle('J');
  await app.handle(']');
  await app.handle('', { name: 'return' });
  await app.handle('j');
}

test('subject venue binding pages through server plans, confirms replacement, and refreshes the selected subject', async () => {
  const { app, calls, state } = fixture();
  Object.assign(state, { venueStatus: '', venuePlanId: 71, venueMultiplePages: true });
  await selectExamSubject(app);
  await app.handle('v');
  await app.handle('', { name: 'return' });
  assert.match(app.message, /已关联此方案/);
  await app.handle(']');
  await app.handle('', { name: 'return' });
  const dialog = app.render(64, 22);
  assert.match(dialog, /确认关联考场方案.*备用考场/);
  assert.match(dialog, /仅影响当前科目/);
  await app.handle('n');
  assert.ok(calls.every(call => call.options.method === 'GET'));
  await app.handle('', { name: 'return' });
  await app.handle('y');
  assert.match(app.message, /考场方案已关联/);
  assert.match(app.render(80, 24), /数学.*备用考场/);
  const writeIndex = calls.findIndex(call => call.options.method === 'POST');
  assert.equal(calls[writeIndex - 1].url.searchParams.get('page'), '2');
  assert.equal(calls[writeIndex - 1].url.searchParams.get('stage_id'), '2');
  assert.equal(calls[writeIndex].url.pathname, '/exam/exam_paper/venue_plan/set/');
  assert.deepEqual(JSON.parse(calls[writeIndex].options.body), { exam_subject_id: 96, venue_plan_id: 72 });
});

test('subject venue binding refuses new intake activity and changed plans, and locks an uncertain write', async () => {
  const { app, calls, state } = fixture();
  await selectExamSubject(app);
  await app.handle('v');
  assert.match(app.message, /不能更换/);
  Object.assign(state, { venueStatus: '', venueMultiplePages: true });
  const selectPlan = async () => {
    await app.handle('r');
    await app.handle('j');
    await app.handle('v');
    await app.handle(']');
    await app.handle('', { name: 'return' });
  };
  await selectPlan();
  state.venueCollected = 1;
  await app.handle('y');
  assert.match(app.message, /收录状态已变化/);
  state.venueCollected = 0;
  await selectPlan();
  state.venueRenamed = true;
  await app.handle('y');
  assert.match(app.message, /方案已变化/);
  assert.ok(calls.every(call => call.options.method === 'GET'));
  await selectPlan();
  state.venueDisconnect = true;
  await app.handle('y');
  assert.match(app.message, /关联结果未知/);
  await app.handle('r');
  await app.handle('j');
  await app.handle('v');
  assert.match(app.message, /尚待核对/);
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 1);
});

test('paper author selection is scoped, rejects configured teachers and refreshes after explicit confirmation', async () => {
  const { app, calls } = fixture();
  await selectExamSubject(app);
  await app.handle('t');
  const query = calls.at(-1).url.searchParams;
  assert.deepEqual(['grade_id', 'subject_id', 'origin', 'exam_id'].map(key => query.get(key)), ['7', '2', 'make_paper_tea', '52']);
  await app.handle('', { name: 'return' });
  assert.match(app.message, /已配置/);
  await app.handle('j');
  await app.handle('', { name: 'return' });
  assert.match(app.render(64, 22), /确认分配组卷人.*候选教师/);
  await app.handle('n');
  assert.ok(calls.every(call => call.options.method === 'GET'));
  await app.handle('', { name: 'return' });
  await app.handle('y');
  assert.match(app.message, /组卷人已保存/);
  assert.match(app.render(80, 24), /数学.*组卷 候选教师/);
  const write = calls.find(call => call.options.method === 'POST');
  assert.equal(write.url.pathname, '/exam/exam_paper/make_paper_teacher/');
  assert.deepEqual(JSON.parse(write.options.body), { exam_subject_id: 96, teacher_id: 72 });
});

test('paper author write refuses unresolved subjects, stale candidates and published exams; uncertain write is locked', async () => {
  const { app, calls, state } = fixture();
  await selectExamSubject(app);
  state.paperTeacherWrongSubject = true;
  await app.handle('t');
  assert.match(app.message, /无法唯一确定/);
  state.paperTeacherWrongSubject = false;
  async function confirmCandidate() {
    await app.handle('t');
    await app.handle('j');
    await app.handle('', { name: 'return' });
  }
  await confirmCandidate();
  state.candidateRemoved = true;
  await app.handle('y');
  assert.match(app.message, /候选教师已变化/);
  state.candidateRemoved = false;
  await app.handle('r');
  await app.handle('j');
  await confirmCandidate();
  state.intakePublished = true;
  await app.handle('y');
  assert.match(app.message, /科目或组卷状态已变化/);
  assert.ok(calls.every(call => call.options.method === 'GET'));
  state.intakePublished = false;
  await app.handle('r');
  await app.handle('j');
  await confirmCandidate();
  state.paperTeacherDisconnect = true;
  await app.handle('y');
  assert.match(app.message, /分配结果未知/);
  await app.handle('r');
  await app.handle('j');
  await app.handle('t');
  assert.match(app.message, /尚待核对/);
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 1);
});

async function editAssignmentCount(app, digit) {
  await app.handle('', { name: 'return' });
  await app.handle('', { name: 'backspace' });
  await app.handle(digit);
  await app.handle('', { name: 'return' });
}

test('marking edit uses scoped candidates, stages rule and counts, and sends the exact confirmed edit', async () => {
  const { app, calls } = fixture();
  const frame = await openMarkingConfig(app);
  await app.handle('e');
  const candidateRequest = calls.at(-1).url;
  assert.equal(candidateRequest.pathname, '/exam/common/teacher/');
  assert.deepEqual(['grade_id', 'subject_id'].map(key => candidateRequest.searchParams.get(key)), ['7', '2']);
  await editAssignmentCount(app, '3');
  await app.handle('j');
  await editAssignmentCount(app, '2');
  await app.handle('m');
  await app.handle('S');
  assert.match(app.message, /只能分配一位/);
  await app.handle('m');
  await app.handle('r');
  await app.handle(' 分步给分');
  await app.handle('', { name: 'return' });
  await app.handle('S');
  assert.match(app.render(64, 22), /候选教师.*2 份/);
  await app.handle('n');
  assert.ok(calls.every(call => call.options.method === 'GET'));
  await app.handle('S');
  await app.handle('y');
  assert.equal(app.currentExamFrames.at(-1), frame);
  assert.match(app.message, /阅卷配置已保存/);
  const write = calls.find(call => call.options.method === 'POST');
  assert.equal(write.url.pathname, '/exam/exam_paper/marking_config/edit/');
  assert.deepEqual(JSON.parse(write.options.body), { paper_id: 75, q_id: 901, mode: 'tea', rule: 'random 分步给分', need_all_num: 5,
    tea_correct_info: [{ tea_id: 71, tea_name: '模拟教师', need_num: 3 }, { tea_id: 72, tea_name: '候选教师', need_num: 2 }] });
});

test('published workload transfer validates source, remaining count and current candidates', async () => {
  const { app, calls, state } = fixture();
  state.markingConfigStatus = 'published';
  await openMarkingConfig(app);
  await app.handle('e');
  await app.handle('', { name: 'return' });
  await editAssignmentCount(app, '1');
  await app.handle('S');
  assert.match(app.message, /不能转给本人/);
  await editAssignmentCount(app, '0');
  await app.handle('j');
  await editAssignmentCount(app, '4');
  await app.handle('S');
  assert.match(app.message, /超过剩余/);
  await editAssignmentCount(app, '2');
  await app.handle('S');
  state.candidateRemoved = true;
  await app.handle('y');
  assert.match(app.message, /候选教师已变化/);
  assert.ok(calls.every(call => call.options.method === 'GET'));
  state.candidateRemoved = false;
  await app.handle('r');
  await app.handle('e');
  await app.handle('', { name: 'return' });
  await app.handle('j');
  await editAssignmentCount(app, '2');
  await app.handle('S');
  await app.handle('y');
  const write = calls.find(call => call.options.method === 'POST');
  assert.equal(write.url.pathname, '/exam/exam_paper/marking_config/switch/');
  assert.deepEqual(JSON.parse(write.options.body), { paper_id: 75, q_id: 901, tea_id: 71, tea_info: [{ tea_id: 72, num: 2 }] });
});

test('assignment refuses stale configuration and locks further writes after a disconnect', async () => {
  const { app, calls, state } = fixture();
  await openMarkingConfig(app);
  await app.handle('e');
  await app.handle('S');
  state.markingConfigTeacherId = 72;
  await app.handle('y');
  assert.match(app.message, /配置已变化/);
  state.markingConfigTeacherId = 71;
  state.assignmentDisconnect = true;
  await app.handle('r');
  await app.handle('e');
  await app.handle('S');
  await app.handle('y');
  assert.match(app.message, /结果未知.*锁定/);
  await app.handle('r');
  await app.handle('e');
  assert.match(app.message, /未核实的写入/);
  state.publicationReady = true;
  await app.handle('c');
  await app.handle('P');
  await app.handle('y');
  assert.match(app.message, /锁定/);
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 1);
});

test('subject marking config displays teacher allocation and runs only read-only publication checks', async () => {
  const { app, calls, state } = fixture();
  const frame = await openMarkingConfig(app);
  assert.match(app.render(80, 24), /阅卷配置.*pending/);
  assert.match(app.render(80, 24), /已批 2\/5/);
  await app.handle('a');
  assert.match(app.render(64, 22), /模拟教师.*2\/5/);
  await app.handle('b');
  await app.handle('', { name: 'return' });
  assert.match(app.message, /发布后/);
  await app.handle('c');
  assert.match(app.render(80, 24), /答题卡录入：未通过/);
  assert.match(app.render(80, 24), /教师分配：通过/);
  await app.handle('b');
  state.markingConfigStatus = 'published';
  await app.handle('c');
  assert.match(app.message, /不可执行发布检查/);
  assert.equal(calls.filter(call => call.url.pathname.endsWith('/check/')).length, 1);
  assert.equal(calls.filter(call => call.url.pathname.endsWith('/marking_config/')).length, 3);
  assert.ok(calls.every(call => call.options.method === 'GET'));
  await assert.rejects(app.features.loadCurrentExamMarkingConfig(frame.exam, { ...frame.subject }), /当前考试/);
});

test('publication needs passing checks and explicit confirmation, then posts only the proven paper ID', async () => {
  const { app, calls, state } = fixture();
  const config = await openMarkingConfig(app);
  await app.handle('c');
  await app.handle('P');
  assert.match(app.message, /必须通过/);
  state.publicationReady = true;
  await app.handle('r');
  await app.handle('P');
  assert.match(app.render(64, 22), /确认发布并开始阅卷/);
  await app.handle('n');
  await app.handle('y');
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 0);
  await app.handle('P');
  await app.handle('y');
  assert.equal(app.currentExamFrames.at(-1), config);
  assert.equal(config.config.status, 'published');
  assert.match(app.message, /已发布并开始阅卷/);
  assert.deepEqual(calls.slice(-5).map(call => [call.options.method, call.url.pathname]), [
    ['GET', '/exam/exam_paper/detail/'], ['GET', '/exam/exam_paper/marking_config/'], ['GET', '/exam/exam_paper/marking_config/check/'],
    ['POST', '/exam/exam_paper/marking_config/publish/'], ['GET', '/exam/exam_paper/marking_config/'],
  ]);
  assert.deepEqual(JSON.parse(calls.at(-2).options.body), { paper_id: 75 });
});

test('publication rechecks changed paper, hidden teacher assignment and check failures without writing', async () => {
  const { app, calls, state } = fixture();
  state.publicationReady = true;
  await openMarkingConfig(app);
  await app.handle('c');
  await app.handle('P');
  state.markingConfigTeacherId = 72;
  await app.handle('y');
  assert.match(app.message, /配置已变化/);
  await app.handle('r');
  await app.handle('P');
  state.publicationReady = false;
  await app.handle('y');
  assert.match(app.message, /预检或配置已变化/);
  state.publicationReady = true;
  await app.handle('r');
  await app.handle('P');
  state.subjectPaperId = 76;
  await app.handle('y');
  assert.match(app.message, /科目试卷已变化/);
  assert.ok(calls.every(call => call.options.method === 'GET'));
});

test('publication cannot bypass the check, and unknown outcomes remain locked after navigation', async () => {
  const { app, calls, state } = fixture();
  state.publicationReady = true;
  const frame = await openMarkingConfig(app);
  await app.handle('c');
  const { publicationCheck } = app.currentExamFrames.at(-1);
  await assert.rejects(app.features.publishCurrentExamMarking(frame.exam, frame.subject, { ...publicationCheck }, () => true), /通过预检/);
  state.publicationResponse = 'malformed';
  await app.handle('P');
  await app.handle('y');
  assert.match(app.message, /结果未知.*锁定/);
  await app.handle('b');
  await app.handle('b');
  await app.handle('m');
  await app.handle('c');
  await app.handle('P');
  await app.handle('y');
  assert.match(app.message, /锁定/);
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 1);
});

test('publication distinguishes explicit rejection from a successful write followed by a refresh failure', async () => {
  const { app, calls, state } = fixture();
  state.publicationReady = true;
  state.publicationResponse = 'denied';
  await openMarkingConfig(app);
  await app.handle('c');
  await app.handle('P');
  await app.handle('y');
  assert.match(app.message, /无权发布/);
  await app.handle('P');
  assert.match(app.message, /必须通过/);
  state.publicationResponse = '';
  state.markingConfigUnreadable = true;
  await app.handle('r');
  await app.handle('P');
  await app.handle('y');
  assert.match(app.message, /发布已提交.*读取失败/);
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 2);
});

test('published marking results follow current paper, question and venue, preserving zero and missing scores', async () => {
  const { app, calls, state } = fixture();
  state.markingConfigStatus = 'published';
  const frame = await openMarkingConfig(app);
  await app.handle('', { name: 'return' });
  assert.match(app.render(80, 24), /第一考场.*3 人/);
  const venues = app.currentExamFrames.at(-1);
  await assert.rejects(app.features.loadCurrentExamMarkingVenueResults(frame.config, frame.rows[0], { ...venues.rows[0] }), /当前题目/);
  await app.handle('', { name: 'return' });
  const results = app.currentExamFrames.at(-1);
  assert.match(app.render(80, 24), /乙同学.*缺考/);
  assert.match(app.render(80, 24), /丙同学.*暂无结果/);
  await app.handle('', { name: 'return' });
  assert.match(app.render(64, 22), /座位 001/);
  assert.match(app.render(64, 22), /第 1 小问：0/);
  assert.match(app.render(64, 22), /第 2 小问：—/);
  const detail = calls.at(-1).url;
  assert.equal(detail.pathname, '/exam/exam_paper/marking_config/detail/');
  assert.deepEqual(['paper_id', 'q_id', 'venue_id'].map(key => detail.searchParams.get(key)), ['75', '901', 'R-01']);
  await app.handle('b');
  state.markingResultQuestion = 999;
  await app.handle('r');
  assert.match(app.message, /与当前试卷、题目或考场不符/);
  assert.deepEqual(results.rows, []);
  assert.ok(calls.every(call => call.options.method === 'GET'));
});

async function openPublishedStudentResult(app, state) {
  state.markingConfigStatus = 'published';
  state.rescoreReady = true;
  await openMarkingConfig(app);
  await app.handle('', { name: 'return' });
  await app.handle('', { name: 'return' });
  await app.handle('', { name: 'return' });
  return app.currentExamFrames.at(-1);
}

test('exam creation uses published type constants, exact payload and locks changed or unknown outcomes', async () => {
  const { app, calls, state } = fixture();
  const options = await app.features.loadCurrentExamCreationOptions();
  assert.deepEqual(options.types.map(item => item.id), ['weekly', 'monthly', 'midterm', 'finals']);
  const context = app.features.registerCurrentExamCreation(options, { name: '阶段考试', type: 'midterm', gradeId: 7, subjectIds: [2, 3, 2], startDate: '2026-12-10', endDate: '2026-12-12' });
  await app.features.createCurrentExam(context, () => true);
  assert.deepEqual(state.examCreateBody, { id: 0, name: '阶段考试', exam_type: 'midterm', grade_id: 7, subject_ids: [2, 3], start_date: '2026-12-10', end_date: '2026-12-12' });
  assert.deepEqual(calls.filter(call => call.url.pathname === '/exam/exam_paper/save/').map(call => call.options.method), ['POST']);
  assert.throws(() => app.features.registerCurrentExamCreation(options, { name: '错日期', type: 'weekly', gradeId: 7, subjectIds: [2], startDate: '2026-02-30', endDate: '2026-03-01' }), /日期/);
  assert.throws(() => app.features.registerCurrentExamCreation(options, { name: '错类型', type: 'custom', gradeId: 7, subjectIds: [2], startDate: '2026-02-01', endDate: '2026-02-02' }), /考试类型/);

  const changed = fixture();
  const changedOptions = await changed.app.features.loadCurrentExamCreationOptions();
  const changedContext = changed.app.features.registerCurrentExamCreation(changedOptions, { name: '变化考试', type: 'weekly', gradeId: 7, subjectIds: [2], startDate: '2026-12-10', endDate: '2026-12-10' });
  changed.state.examCreateOptionsChanged = true;
  await assert.rejects(changed.app.features.createCurrentExam(changedContext, () => true), /选项已变化/);
  assert.equal(changed.calls.some(call => call.url.pathname === '/exam/exam_paper/save/'), false);

  const unknown = fixture();
  const unknownOptions = await unknown.app.features.loadCurrentExamCreationOptions();
  const unknownContext = unknown.app.features.registerCurrentExamCreation(unknownOptions, { name: '未知结果', type: 'monthly', gradeId: 7, subjectIds: [2], startDate: '2026-12-10', endDate: '2026-12-11' });
  unknown.state.examCreateDisconnect = true;
  await assert.rejects(unknown.app.features.createCurrentExam(unknownContext, () => true), /结果未知.*锁定/);
  await assert.rejects(unknown.app.features.loadCurrentExamCreationOptions().then(next => unknown.app.features.createCurrentExam(unknown.app.features.registerCurrentExamCreation(next, { name: '重发', type: 'weekly', gradeId: 7, subjectIds: [2], startDate: '2026-12-10', endDate: '2026-12-11' }), () => true)), /锁定/);
  assert.equal(unknown.calls.filter(call => call.url.pathname === '/exam/exam_paper/save/').length, 1);
});

test('exam list creation wizard confirms exact fields and cancellation stays read-only', async () => {
  const { app, calls, state } = fixture();
  app.live = true;
  const parent = { kind: 'exams', rows: [], index: 0, page: 1, totalPage: 1 };
  app.currentExamFrames = [parent];
  app.page = 'browse';
  app.browsePage = 'current-exams';
  const fill = async () => {
    await app.handleCurrentExam('n');
    const frame = app.currentExamFrames.at(-1);
    const edit = async (fieldIndex, value) => {
      frame.index = fieldIndex;
      await app.handleCurrentExam('e');
      for (const char of value) await app.handleCurrentExam(char);
      await app.handleCurrentExam('', { name: 'enter' });
    };
    await edit(0, '春季测验');
    frame.values.typeIndex = 1;
    frame.values.gradeIndex = 0;
    await edit(3, '2026-12-10');
    await edit(4, '2026-12-11');
    assert.deepEqual(frame.values.startDate, '2026-12-10');
    assert.deepEqual(frame.values.endDate, '2026-12-11');
    frame.index = 5;
    await app.handleCurrentExam(' ');
    assert.deepEqual([...frame.values.subjectIds], [2]);
    return frame;
  };
  let frame = await fill();
  assert.equal(frame.kind, 'exam-create-input');
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) assert.ok(app.render(width, height));
  await app.handleCurrentExam('s');
  frame = app.currentExamFrames.at(-1);
  assert.equal(frame.kind, 'exam-create-confirm');
  assert.match(app.render(64, 20), /春季测验/);
  await app.handleCurrentExam('n');
  assert.equal(calls.some(call => call.url.pathname === '/exam/exam_paper/save/'), false);

  frame = await fill();
  await app.handleCurrentExam('s');
  assert.equal(app.currentExamFrames.at(-1).kind, 'exam-create-confirm', app.message);
  await app.handleCurrentExam('y');
  assert.match(app.message, /考试已创建|日期|科目|年级/);
  assert.deepEqual(state.examCreateBody, { id: 0, name: '春季测验', exam_type: 'monthly', grade_id: 7, subject_ids: [2], start_date: '2026-12-10', end_date: '2026-12-11' });
  assert.match(app.message, /考试已创建/);
});

test('published result score edit validates, confirms exact resubmit and locks unknown outcome', async () => {
  const { app, calls, state } = fixture();
  let frame = await openPublishedStudentResult(app, state);
  assert.match(app.render(80, 24), /第 2 小问：3 \/ 5/);
  await app.handle('e');
  for (const char of '6,2') await app.handle(char);
  await app.handle('', { name: 'enter' });
  assert.match(app.message, /第 1 小问得分须在 0 至 5 之间/);
  assert.equal(calls.some(call => call.url.pathname.endsWith('/re_submit/')), false);
  await app.handle('n');
  await app.handle('e');
  for (const char of '1,2') await app.handle(char);
  await app.handle('', { name: 'enter' });
  assert.deepEqual(frame.rescoreScores, [1, 2]);
  await app.handle('s');
  assert.equal(frame.rescoreConfirm, true, app.message);
  assert.match(app.render(80, 24), /确认改分/);
  await app.handle('n');
  assert.equal(calls.some(call => call.url.pathname.endsWith('/re_submit/')), false);
  await app.handle('s');
  await app.handle('y');
  assert.deepEqual(state.rescoreBody, { paper_id: 75, q_id: 901, response_id: 71, stu_score: [1, 2] });
  assert.match(app.message, /已修改/);
  assert.deepEqual(frame.student.result.scores, [1, 2]);
  assert.equal(calls.filter(call => call.url.pathname.endsWith('/re_submit/')).length, 1);

  const unknown = fixture();
  frame = await openPublishedStudentResult(unknown.app, unknown.state);
  unknown.state.markingResultDisconnect = true;
  await unknown.app.handle('e');
  for (const char of '2,3') await unknown.app.handle(char);
  await unknown.app.handle('', { name: 'return' });
  await unknown.app.handle('s');
  await unknown.app.handle('y');
  assert.match(unknown.app.message, /改分结果未知/);
  assert.equal(unknown.app.features.currentExamRescoreState(frame.student.result), 'locked');
  assert.equal(unknown.calls.filter(call => call.url.pathname.endsWith('/re_submit/')).length, 1);
});

test('intake confirms each action and updates students and room counts', async () => {
  const { app, calls } = fixture();
  const frame = await openIntakeRoster(app);
  await app.handle('a');
  for (const [width, height] of [[64, 22], [100, 30]]) {
    const output = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(output, /甲同学/);
    assert.match(output, /已有答卷将作废/);
    assert.match(output, /相关批改记录将清除/);
  }
  await app.handle('n');
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 0);
  await app.handle('a');
  await app.handle('y');
  assert.match(app.message, /标记缺考成功/);
  assert.equal(frame.rows[0].status, '缺考');
  assert.equal(app.currentExamFrames.at(-2).rows[1].absent, 1);
  await app.handle('d');
  assert.equal(frame.intakeConfirm, undefined);
  await app.handle('a');
  assert.match(app.render(80, 24), /确认取消缺考/);
  await app.handle('y');
  assert.equal(frame.rows[0].status, '未录入');
  await app.handle('d');
  assert.equal(frame.intakeConfirm, undefined);
  assert.deepEqual(calls.filter(call => call.options.method === 'POST').map(call => [call.url.pathname, JSON.parse(call.options.body)]), [
    ['/exam/exam_paper/sheet/stu/set_absent/', { exam_subject_id: 96, stu_id: 80, exam_no: '002' }],
    ['/exam/exam_paper/sheet/stu/delete/', { exam_subject_id: 96, stu_id: 80 }],
  ]);
});

test('intake can delete a recorded card, while a successful write with failed refresh remains a success', async () => {
  const { app, calls, state } = fixture();
  const frame = await openIntakeRoster(app);
  state.failAfterIntakeWrite = true;
  await app.handle('d');
  assert.match(app.render(80, 24), /确认删除答题卡/);
  await app.handle('y');
  assert.match(app.message, /删除答题卡成功.*刷新失败/);
  assert.deepEqual(frame.rows, []);
  assert.deepEqual(JSON.parse(calls.find(call => call.options.method === 'POST').options.body), { exam_subject_id: 96, stu_id: 80 });
});

test('intake refuses foreign and stale rows, changed exam numbers and newly published subjects', async () => {
  const { app, calls, state } = fixture();
  const frame = await openIntakeRoster(app);
  const student = frame.rows[0];
  const scope = [frame.exam, frame.subject, frame.room];
  await assert.rejects(app.features.mutateCurrentExamIntakeStudent(...scope, { ...student }, 'absent', () => true), /不可操作/);
  await app.handle('r');
  await assert.rejects(app.features.mutateCurrentExamIntakeStudent(...scope, student, 'absent', () => true), /不可操作/);
  await app.handle('a');
  state.intakeExamNo = '004';
  await app.handle('y');
  assert.match(app.message, /学生状态已变化/);
  await app.handle('r');
  await app.handle('a');
  state.intakeRoomRemoved = true;
  await app.handle('y');
  assert.match(app.message, /考场已变化/);
  state.intakeRoomRemoved = false;
  await app.handle('r');
  await app.handle('a');
  state.intakePublished = true;
  await app.handle('y');
  assert.match(app.message, /科目已锁定/);
  assert.equal(calls.some(call => call.options.method === 'POST'), false);
});

test('intake network loss blocks a second write after leaving and reopening the roster', async () => {
  const { app, calls, state } = fixture();
  await openIntakeRoster(app);
  state.intakeExamNo = '';
  await app.handle('r');
  state.intakeDisconnect = true;
  await app.handle('a');
  await app.handle('y');
  assert.match(app.message, /结果未知.*已锁定/);
  await app.handle('b');
  await app.handle('r');
  await app.handle('', { name: 'enter' });
  await app.handle('a');
  assert.match(app.message, /尚待核对/);
  assert.deepEqual(calls.filter(call => call.options.method === 'POST').map(call => JSON.parse(call.options.body)), [{ exam_subject_id: 96, stu_id: 80 }]);
});

test('venue plans show seats and export selected classes or rooms as private literal-text workbooks', async context => {
  const { app, calls } = fixture();
  const dir = await mkdtemp(join(tmpdir(), 'venue-xlsx-'));
  context.after(() => rm(dir, { recursive: true, force: true }));
  await app.handle('J');
  await app.handle('v');
  assert.match(app.render(64, 20), /考场方案/);
  await app.handle('', { name: 'enter' });
  await app.handle('', { name: 'enter' });
  assert.match(app.render(80, 24), /考号 0002.*座位 007/);
  await app.handle('b');
  await app.handle('X');
  await app.handle('t');
  assert.match(app.render(100, 30), /按班级/);
  await app.handle('A');
  await app.handle('', { name: 'enter' });
  assert.match(app.message, /至少选择/);
  await app.handle(' ');
  const file = join(dir, 'quU X班.xlsx');
  const callCount = calls.length;
  await app.handle('', { name: 'enter' });
  await app.handle(file);
  await app.handle('', { name: 'escape' });
  assert.equal(calls.length, callCount);
  await assert.rejects(stat(file), { code: 'ENOENT' });
  async function save(path) {
    await app.handle('', { name: 'enter' });
    await app.handle(path);
    await app.handle('', { name: 'enter' });
  }
  await save(join(dir, 'not-xlsx.txt'));
  assert.equal(calls.length, callCount);
  await save(file);
  assert.match(app.message, /已保存/);
  const original = await readFile(file);
  const classes = new Workbook();
  await classes.xlsx.readFile(file);
  const sheet = classes.worksheets[0];
  assert.equal(classes.worksheets.length, 1);
  assert.deepEqual(sheet.getRow(1).values.slice(1), ['序号', '学生姓名', '行政班', '教学班', '考号', '考场号', '座位号']);
  assert.deepEqual(sheet.getRow(2).values.slice(1), ['001', '=1+1', '一班', '', '0002', '01', '007']);
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  await save(file);
  assert.match(app.message, /未覆盖/);
  assert.deepEqual(await readFile(file), original);
  await app.handle('t');
  const roomFile = join(dir, '考场.xlsx');
  await save(roomFile);
  const rooms = new Workbook();
  await rooms.xlsx.readFile(roomFile);
  assert.deepEqual(rooms.worksheets.map(sheet => sheet.name), ['分组_01', '分组_01 (2)']);
  const venueRequests = calls.filter(({ url }) => url.pathname.startsWith('/exam/venue_plan/'));
  assert.ok(venueRequests.every(({ url, options }) => url.origin === 'https://teaapi.5gzhike.com' && options.method === 'GET' && options.body === undefined));
  assert.equal(venueRequests[0].url.searchParams.get('stage_id'), '2');
  assert.equal(venueRequests[0].url.searchParams.get('page'), '1');
  assert.deepEqual(venueRequests.slice(1).map(({ url }) => [url.pathname.split('/').at(-2), url.searchParams.get('plan_id'), url.searchParams.get('type') || url.searchParams.get('class_ids') || url.searchParams.get('rooms')]), [
    ['detail', '71', null], ['brief_info', '71', '2'], ['brief_info', '71', '1'], ['detail', '71', '31'], ['detail', '71', '31'], ['brief_info', '71', '2'], ['detail', '71', 'R1|R2'],
  ]);
});

test('my marking tasks only read matching pending questions, deduplicate batches and explicitly open trusted images', async () => {
  const { app, calls, state } = fixture();
  const opened = [];
  app.openExternal = url => { opened.push(url); return true; };
  await app.handle('J');
  await app.handle('m');
  assert.match(app.render(80, 24), /本人阅卷任务/);
  await app.handle('j');
  await app.handle('', { name: 'enter' });
  const questionFrame = app.currentExamFrames.at(-1);
  await app.handle('', { name: 'enter' });
  assert.match(app.message, /已完成/);
  assert.equal(calls.filter(({ url }) => url.pathname.endsWith('/my_task/detail/')).length, 0);
  await assert.rejects(app.features.loadCurrentExamMarkingResponses(questionFrame.task, questionFrame.rows, { ...questionFrame.rows[1] }), /当前任务/);
  await app.handle('j');
  await app.handle('', { name: 'enter' });
  const responseFrame = app.currentExamFrames.at(-1);
  assert.equal(responseFrame.rows.length, 1);
  assert.equal(opened.length, 0);
  for (const width of [64, 80, 100, 120]) assert.match(app.render(width, 30), /得分 0\/5.*计算&说明/s);
  assert.match(app.render(80, 30), /参考答案：4、四/);
  await app.handle('o');
  assert.deepEqual(opened, ['https://file.5gzhike.com/marks/example%20one.png']);
  await app.handle('n');
  assert.equal(responseFrame.rows.length, 2);
  assert.equal(responseFrame.index, 1);
  await app.handle('o');
  assert.match(app.message, /没有受信任的图片/);
  assert.equal(opened.length, 1);
  state.mismatchedResponses = true;
  await app.handle('n');
  assert.match(app.message, /不属于当前试卷题目/);
  assert.equal(responseFrame.rows.length, 2);
  await app.handle('b');
  assert.equal(app.currentExamFrames.at(-1), questionFrame);
  const taskCalls = calls.filter(({ url }) => url.pathname.startsWith('/exam/my_task/'));
  assert.deepEqual(taskCalls.map(({ url }) => url.pathname), ['/exam/my_task/list/', '/exam/my_task/q_list/', ...Array(3).fill('/exam/my_task/detail/')]);
  assert.equal(taskCalls[0].url.searchParams.get('stage_id'), '2');
  assert.equal(taskCalls[1].url.searchParams.get('model'), 'ai');
  assert.ok(taskCalls.slice(1).every(({ url }) => url.searchParams.get('paper_id') === '52'));
  assert.ok(taskCalls.slice(2).every(({ url }) => url.searchParams.get('q_id') === '7'));
  assert.ok(taskCalls.every(({ url, options }) => url.origin === 'https://teaapi.5gzhike.com' && options.method === 'GET'));
});

async function openMarkingResponses(app) {
  await app.handle('J');
  await app.handle('m');
  await app.handle('j');
  await app.handle('', { name: 'enter' });
  await app.handle('j');
  await app.handle('', { name: 'enter' });
  return app.currentExamFrames.at(-1);
}

test('batch marking validates scores, confirms explicitly and does not replay successful rows after partial success', async () => {
  const { app, calls, state } = fixture();
  const frame = await openMarkingResponses(app);
  await app.handle('n');
  await app.handle('[');
  const submits = () => calls.filter(({ url }) => url.pathname.endsWith('/submit_batch/'));
  await app.handle('s');
  await app.handle('5.01');
  await app.handle('', { name: 'enter' });
  assert.match(app.message, /最多一位小数/);
  await app.handle('', { name: 'escape' });
  async function stage(value) {
    await app.handle('s');
    await app.handle(value);
    await app.handle('', { name: 'enter' });
  }
  await stage('2.5');
  await app.handle(']');
  await stage('0');
  await app.handle('S');
  assert.match(app.render(80, 24), /第 1 份：2\.5/);
  await app.handle('n');
  assert.equal(submits().length, 0);
  await app.handle('S');
  await app.handle('y');
  assert.match(app.message, /保存 1 份，失败 1 份/);
  assert.match(app.render(80, 24), /提交失败：待复核/);
  assert.deepEqual([...frame.drafts.keys()], [92]);
  assert.equal(frame.rows[0].score, 2.5);
  const [call] = submits();
  assert.equal(call.url.origin, 'https://teaapi.5gzhike.com');
  assert.equal(call.options.method, 'POST');
  assert.deepEqual(JSON.parse(call.options.body), { paper_id: 52, q_id: 7, items: [{ response_id: 91, stu_score: [2.5] }, { response_id: 92, stu_score: [0] }] });
  await app.handle('[');
  await app.handle('s');
  assert.match(app.message, /已提交/);
  state.markingSubmit = 'success';
  await app.handle('S');
  await app.handle('y');
  assert.deepEqual(JSON.parse(submits()[1].options.body).items, [{ response_id: 92, stu_score: [0] }]);
  assert.equal(frame.drafts.size, 0);
  assert.equal(frame.question.done, frame.question.total);
});

test('unknown marking result prevents resend even when reopening the same question', async () => {
  const { app, calls, state } = fixture();
  await openMarkingResponses(app);
  await app.handle('s');
  await app.handle('1');
  await app.handle('', { name: 'enter' });
  await app.handle('S');
  state.markingSubmit = 'disconnect';
  await app.handle('y');
  assert.match(app.message, /结果未知.*锁定/);
  await app.handle('S');
  assert.match(app.message, /锁定/);
  await app.handle('b');
  await app.handle('', { name: 'enter' });
  await app.handle('s');
  assert.match(app.message, /锁定/);
  assert.equal(calls.filter(({ url }) => url.pathname.endsWith('/submit_batch/')).length, 1);
});

test('my papers opens only saved assigned papers and renders paged text and answer areas without writes', async () => {
  const { app, calls, state } = fixture();
  await app.handle('J');
  await app.handle('p');
  assert.match(app.render(80, 24), /本人组卷任务/);
  await app.handle('a');
  await app.handle('', { name: 'enter' });
  assert.match(app.message, /尚无已保存/);
  await app.handle(']');
  assert.match(app.render(80, 24), /阶段组卷.*组卷中/);
  const paper = app.currentExamFrames.at(-1).rows[0];
  await assert.rejects(app.features.loadCurrentExamPaperView({ ...paper }, 'paper-preview'), /本人组卷任务/);
  await app.handle('', { name: 'enter' });
  const preview = app.currentExamFrames.at(-1);
  assert.match(app.render(64, 20), /期末试卷/);
  for (let step = 0; step < 12; step += 1) await app.handle('j');
  assert.match(app.render(64, 20), /解析：理由/);
  assert.ok(preview.rows.some(line => /题干结尾/.test(line)));
  state.wrongPaper = true;
  await app.handle('r');
  assert.match(app.message, /不属于当前试卷/);
  assert.deepEqual(preview.rows, []);
  await app.handle('b');
  await app.handle('v');
  assert.match(app.render(80, 24), /数学答题卡/);
  assert.match(app.render(80, 24), /题号 1.*选择题.*选项：A/);
  const reads = calls.filter(({ url }) => url.pathname.startsWith('/exam/my_paper/'));
  assert.deepEqual(reads.map(({ url }) => [url.pathname, url.searchParams.get('page') || url.searchParams.get('paper_id')]), [
    ['/exam/my_paper/list/', '1'], ['/exam/my_paper/list/', '2'], ['/exam/my_paper/preview/', '81'], ['/exam/my_paper/preview/', '81'], ['/exam/my_paper/answersheet/', '81'],
  ]);
  assert.ok(reads.every(({ url, options }) => options.method === 'GET' && url.origin === 'https://teaapi.5gzhike.com'));
});

test('answer sheet editor loads an existing layout and saves the exact web payload after readback', async () => {
  const { app, calls, state } = fixture();
  state.answerSheetSaved = undefined;
  await app.handle('J'); await app.handle('p'); await app.handle(']');
  await app.handle('a');
  const frame = app.currentExamFrames.at(-1);
  assert.equal(frame.kind, 'paper-sheet-editor');
  assert.ok(frame.draft, app.message);
  assert.equal(frame.draft.layoutSettings.paper, 'A4');
  assert.equal(frame.draft.layoutSettings.title, '数学答题卡');
  assert.match(app.render(80, 24), /设计并保存答题卡/);
  await app.handle('s');
  assert.equal(frame.answerSheetConfirm, true);
  await app.handle('n');
  assert.equal(calls.filter(call => call.url.pathname === '/exam/my_paper/submit_sheet/').length, 0);
  await app.handle('s'); await app.handle('y');
  assert.deepEqual(state.answerSheetBody, frame.draft.payload);
  assert.deepEqual(Object.keys(state.answerSheetBody), ['paper_id', 'base_config', 'point', 'html_config']);
  assert.equal(state.answerSheetBody.paper_id, 81);
  assert.equal(state.answerSheetBody.base_config.paper, 'A4');
  assert.equal(state.answerSheetBody.html_config.signature, frame.draft.answerAreaSettings.signature);
  assert.ok(state.answerSheetBody.point.length >= 1);
  assert.equal(calls.filter(call => call.url.pathname === '/exam/my_paper/submit_sheet/').length, 1);
  const writesAfterRead = calls.slice(calls.findLastIndex(call => call.url.pathname === '/exam/my_paper/submit_sheet/'));
  assert.deepEqual(writesAfterRead.map(call => [call.url.pathname, call.options.method]), [
    ['/exam/my_paper/submit_sheet/', 'POST'], ['/exam/my_paper/answersheet/', 'GET'],
  ]);
  assert.match(app.message, /已保存并回读/);
});

test('answer sheet editor refuses changed paper and stale layouts without writing', async () => {
  const { app, calls, state } = fixture();
  await app.handle('J'); await app.handle('p'); await app.handle(']');
  await app.handle('a');
  const frame = app.currentExamFrames.at(-1);
  state.answerSheetPreviewChanged = true;
  await assert.rejects(app.features.saveCurrentExamAnswerSheet(frame.paper, frame.draft, frame.expected), /读取失败/);
  assert.equal(calls.filter(call => call.url.pathname === '/exam/my_paper/submit_sheet/').length, 0);
  const stale = JSON.parse(JSON.stringify(frame.draft));
  stale.layoutSettings.title = '被篡改';
  await assert.rejects(app.features.saveCurrentExamAnswerSheet(frame.paper, stale, frame.expected), /草稿已变化/);
  assert.equal(calls.filter(call => call.url.pathname === '/exam/my_paper/submit_sheet/').length, 0);
});

test('answer sheet unknown write locks reopen and a successful write with failed readback stays successful', async () => {
  const first = fixture();
  await first.app.handle('J'); await first.app.handle('p'); await first.app.handle(']');
  await first.app.handle('a');
  let frame = first.app.currentExamFrames.at(-1);
  first.state.answerSheetDisconnect = true;
  await assert.rejects(first.app.features.saveCurrentExamAnswerSheet(frame.paper, frame.draft, frame.expected), /结果未知/);
  await assert.rejects(first.app.features.loadCurrentExamAnswerSheetDraft(frame.paper), /结果未知/);
  assert.equal(first.calls.filter(call => call.url.pathname === '/exam/my_paper/submit_sheet/').length, 1);

  const second = fixture();
  await second.app.handle('J'); await second.app.handle('p'); await second.app.handle(']');
  await second.app.handle('a');
  frame = second.app.currentExamFrames.at(-1);
  second.state.answerSheetReadbackDisconnect = true;
  await assert.rejects(second.app.features.saveCurrentExamAnswerSheet(frame.paper, frame.draft, frame.expected), /已保存，但回读失败/);
  assert.equal(second.calls.filter(call => call.url.pathname === '/exam/my_paper/submit_sheet/').length, 1);
});

test('answer sheet geometry contains valid choice, fill and orientation regions across A4 and A3', () => {
  const preview = { paper_id: 81, name: '坐标测试', questions: [{ group_no: 1, group_name: '全部题型', q_list: [
    { q_id: 901, ask_list: [
      { ask_id: 911, display: 1, score: 3, options: [{ option: 'A' }, { option: 'B' }], answer: 'A' },
      { ask_id: 912, display: 5, score: 5, fill_score: [2, 3], content: '__ __', answer: ['甲', '乙'] },
      { ask_id: 913, display: 6, score: 8, answer: '过程', lines: 8 },
    ] },
  ] }] };
  for (const options of [{ paper: 'A4', digits: 9 }, { paper: 'A3', columns: 3, digits: 14, identity: '条码+填涂' }, { paper: 'A3', columns: 2, digits: 5, choiceAutoLayout: true }]) {
    const draft = buildAnswerSheetDraft(preview, options);
    const pages = draft.coordinates;
    assert.ok(pages.length >= 1 && pages.length <= 2);
    for (const page of pages) {
      assert.deepEqual(Object.keys(page.marks).sort(), ['bl', 'br', 'tl', 'tr']);
      assert.deepEqual(page.marks.tl.rect.slice(0, 2), [0, 0]);
      assert.equal(page.candidate_number.length, options.digits);
      assert.ok(page.candidate_number.every(column => Object.keys(column).length === 10));
      assert.ok(page.elements.every(element => element.corners.length === 4 && element.corners.flat().every(Number.isFinite)));
    }
    const elements = pages.flatMap(page => page.elements);
    const choices = elements.filter(element => element.type === 'choice_option');
    assert.deepEqual(choices.map(element => element.option_label), ['A', 'B']);
    assert.ok(choices.every(element => elements.some(parent => parent.id === element.parent_id && parent.type === 'choice_question')));
    const blanks = elements.filter(element => element.type === 'fill_blank');
    assert.equal(blanks.length, 2);
    assert.ok(blanks.every(element => elements.some(parent => parent.id === element.parent_id && parent.type === 'fill_row')));
    assert.ok(elements.some(element => element.type === 'writing_row'));
  }
});

test('my paper completion selects matching textbook leaves, confirms exact payload and refreshes task', async () => {
  const { app, calls, state } = fixture();
  await app.handle('J'); await app.handle('p'); await app.handle(']');
  const parent = app.currentExamFrames.at(-1);
  await app.handle('f');
  assert.match(app.render(80, 24), /paper-finish-books|教材/);
  await app.handle('', { name: 'enter' });
  assert.equal(app.currentExamFrames.at(-1).kind, 'paper-finish-chapters');
  await app.handle(' '); await app.handle('j'); await app.handle(' '); await app.handle('s');
  assert.equal(app.currentExamFrames.at(-1).kind, 'paper-finish-confirm');
  assert.match(app.render(64, 20), /第一章/);
  assert.match(app.render(64, 20), /第二章/);
  await app.handle('n');
  assert.equal(calls.filter(call => call.url.pathname.endsWith('/finished/')).length, 0);
  await app.handle('s');
  await app.handle(' '); await app.handle('s'); await app.handle('y');
  assert.deepEqual(state.paperFinishBody, { paper_id: 81, c_ids: [501, 502] });
  const finishReads = calls.filter(call => call.url.pathname === '/exam/my_paper/list/');
  assert.deepEqual(finishReads.slice(-2).map(call => [call.url.searchParams.get('page'), call.url.searchParams.get('per_page')]), [['1', '10'], ['2', '10']]);
  assert.equal(app.currentExamFrames.at(-1).kind, 'my-papers');
  assert.equal(app.currentExamFrames.at(-1).rows[0].status, 'done');
});

test('my paper completion rejects changed task and locks uncertain finish result', async () => {
  const first = fixture();
  await first.app.handle('J'); await first.app.handle('p'); await first.app.handle(']');
  const parent = first.app.currentExamFrames.at(-1), paper = parent.rows[0];
  const options = await first.app.features.loadCurrentExamPaperFinishOptions(paper);
  const chapters = await first.app.features.loadCurrentExamPaperFinishChapters(paper, options[0]);
  first.state.myPaperStatus = 'done';
  await assert.rejects(first.app.features.finishCurrentExamPaper(paper, options[0], [chapters[0]]), /状态已变化/);
  assert.equal(first.calls.filter(call => call.url.pathname.endsWith('/finished/')).length, 0);

  const second = fixture();
  await second.app.handle('J'); await second.app.handle('p'); await second.app.handle(']');
  const task = second.app.currentExamFrames.at(-1).rows[0];
  const books = await second.app.features.loadCurrentExamPaperFinishOptions(task);
  const leaves = await second.app.features.loadCurrentExamPaperFinishChapters(task, books[0]);
  second.state.paperFinishDisconnect = true;
  await assert.rejects(second.app.features.finishCurrentExamPaper(task, books[0], [leaves[0]]), /结果未知/);
  await assert.rejects(second.app.features.finishCurrentExamPaper(task, books[0], [leaves[0]]), /待核对/);
  assert.equal(second.calls.filter(call => call.url.pathname.endsWith('/finished/')).length, 1);
});

test('AI paper generation validates catalog selections, sends exact web payload, and loads the matching preview', async () => {
  const { app, calls, state } = fixture();
  await app.handle('J'); await app.handle('p'); await app.handle(']');
  const paper = app.currentExamFrames.at(-1).rows[0];
  const options = await app.features.loadCurrentExamPaperGenerationOptions(paper);
  assert.deepEqual(options.types, [{ id: 11, name: '选择题' }, { id: 12, name: '填空题' }]);
  const book = options.books[0];
  const chapters = await app.features.loadCurrentExamPaperGenerationScope(paper, book, 'chapters');
  const knowledge = await app.features.loadCurrentExamPaperGenerationScope(paper, book, 'knowledge');
  assert.deepEqual(knowledge, [{ id: 602, name: '代数 / 函数' }]);
  const result = await app.features.generateCurrentExamPaper(paper, book, {
    entries: [{ ...chapters[0], kind: 'chapter' }, { ...knowledge[0], kind: 'knowledge' }],
    ratios: [10, 25, 40, 20, 5], quantities: [{ typeId: 11, count: 2 }, { typeId: 12, count: 0 }],
    sources: ['本校资源', '我的资源'],
  });
  assert.equal(result.paperId, 83);
  assert.ok(result.preview.some(line => /生成题干/.test(line)));
  assert.deepEqual(state.aiPaperBody, { exam_subject_id: 71, c_ids: [501], k_ids: [602],
    difficulty: { degree_1: 0.1, degree_2: 0.25, degree_3: 0.4, degree_4: 0.2, degree_5: 0.05 },
    display_q_num: [{ q_type_id: 11, num: 2 }], q_range: [1, 0, 1] });
  const post = calls.find(call => call.url.pathname === '/exam/my_paper/make_ai/');
  assert.equal(post.options.method, 'POST');
  assert.equal(post.url.origin, 'https://teaapi.5gzhike.com');
  await assert.rejects(app.features.generateCurrentExamPaper(paper, book, { entries: [], ratios: [20, 20, 20, 20, 20], quantities: [{ typeId: 11, count: 1 }], sources: ['本校资源'] }), /尚未生成/);
  await assert.rejects(app.features.generateCurrentExamPaper(paper, book, { entries: [{ id: 501, name: '第一章', kind: 'chapter' }], ratios: [20, 20, 20, 20, 20], quantities: [{ typeId: 11, count: 1 }], sources: ['本校资源'] }), /尚未生成/);
});

test('AI paper generation refuses invalid scope/config and locks uncertain generation against replay', async () => {
  const first = fixture();
  await first.app.handle('J'); await first.app.handle('p'); await first.app.handle(']');
  const paper = first.app.currentExamFrames.at(-1).rows[0], options = await first.app.features.loadCurrentExamPaperGenerationOptions(paper), book = options.books[0];
  const chapters = await first.app.features.loadCurrentExamPaperGenerationScope(paper, book, 'chapters');
  const valid = { entries: [{ ...chapters[0], kind: 'chapter' }], ratios: [20, 20, 20, 20, 20], quantities: [{ typeId: 11, count: 1 }], sources: ['本校资源'] };
  await assert.rejects(first.app.features.generateCurrentExamPaper(paper, book, { ...valid, ratios: [10, 10, 10, 10, 10] }), /合计必须为 100/);
  await assert.rejects(first.app.features.generateCurrentExamPaper(paper, book, { ...valid, entries: [{ id: 9999, name: '猜测', kind: 'chapter' }] }), /已变化/);
  first.state.aiPaperDisconnect = true;
  await assert.rejects(first.app.features.generateCurrentExamPaper(paper, book, valid), /结果未知/);
  await assert.rejects(first.app.features.generateCurrentExamPaper(paper, book, valid), /尚未生成/);
  assert.equal(first.calls.filter(call => call.url.pathname === '/exam/my_paper/make_ai/').length, 1);
});

test('AI preview rejects a malformed editor model while preserving read-only recovery', async () => {
  const { app, calls, state } = fixture();
  await app.handle('J'); await app.handle('p'); await app.handle(']');
  const paper = app.currentExamFrames.at(-1).rows[0];
  const options = await app.features.loadCurrentExamPaperGenerationOptions(paper);
  const config = { entries: [{ id: 501, name: '第一章', kind: 'chapter' }], ratios: [20, 20, 20, 20, 20], quantities: [{ typeId: 11, count: 1 }], sources: ['本校资源'] };
  state.badAiPreview = true;
  await assert.rejects(app.features.generateCurrentExamPaper(paper, options.books[0], config), /模板分组排序配置无效/);
  assert.equal(calls.filter(call => call.url.pathname === '/exam/my_paper/make_ai/').length, 1);
  await assert.rejects(app.features.generateCurrentExamPaper(paper, options.books[0], config), /尚未生成/);
  state.badAiPreview = false;
  assert.ok((await app.features.loadCurrentExamGeneratedPaperPreview(paper)).some(line => /生成题干/.test(line)));
});

test('AI paper generation can recover a failed preview with GET only and never repeats generation', async () => {
  const { app, calls, state } = fixture();
  await app.handle('J'); await app.handle('p'); await app.handle(']');
  const list = app.currentExamFrames.at(-1), paper = list.rows[0];
  state.aiPreviewDisconnect = true;
  await assert.rejects(app.features.generateCurrentExamPaper(paper,
    (await app.features.loadCurrentExamPaperGenerationOptions(paper)).books[0], {
      entries: [{ id: 501, name: '第一章', kind: 'chapter' }], ratios: [20, 20, 20, 20, 20],
      quantities: [{ typeId: 11, count: 1 }], sources: ['本校资源'],
    }), /预览读取失败/);
  assert.equal(paper.pendingGeneratedPaperId, 83);
  const before = calls.filter(call => call.url.pathname === '/exam/my_paper/make_ai/').length;
  const rows = await app.features.loadCurrentExamGeneratedPaperPreview(paper);
  assert.ok(rows.some(line => /生成题干/.test(line)));
  const refreshed = (await app.features.loadCurrentExamMyPapers(2)).rows.find(row => row.id === paper.id);
  assert.equal(refreshed.pendingGeneratedPaperId, 83);
  assert.ok((await app.features.loadCurrentExamGeneratedPaperPreview(refreshed)).some(line => /生成题干/.test(line)));
  const reloadedFeatures = new FeatureStore(app.features.client);
  const reloaded = (await reloadedFeatures.loadCurrentExamMyPapers(2)).rows.find(row => row.id === paper.id);
  assert.equal(reloaded.pendingGeneratedPaperId, 83);
  const options = await reloadedFeatures.loadCurrentExamPaperGenerationOptions(reloaded);
  await assert.rejects(reloadedFeatures.generateCurrentExamPaper(reloaded, options.books[0], {
    entries: [{ id: 501, name: '第一章', kind: 'chapter' }], ratios: [20, 20, 20, 20, 20],
    quantities: [{ typeId: 11, count: 1 }], sources: ['本校资源'],
  }), /尚未生成/);
  assert.equal(calls.filter(call => call.url.pathname === '/exam/my_paper/make_ai/').length, before);
  assert.equal(calls.filter(call => call.url.pathname === '/exam/my_paper/preview/' && call.url.searchParams.get('paper_id') === '83').length, 3);
});

test('AI paper TUI flow selects a verified scope, configures generation and confirms before writing', async () => {
  const { app, calls, state } = fixture();
  await app.handle('J'); await app.handle('p'); await app.handle(']');
  await app.handle('g');
  assert.equal(app.currentExamFrames.at(-1).kind, 'paper-ai-books');
  await app.handle('', { name: 'enter' });
  assert.equal(app.currentExamFrames.at(-1).kind, 'paper-ai-scope');
  await app.handle(' '); await app.handle('s');
  assert.equal(app.currentExamFrames.at(-1).kind, 'paper-ai-config');
  await app.handle('', { name: 'right' });
  for (let index = 0; index < 5; index += 1) await app.handle('', { name: 'down' });
  await app.handle('', { name: 'right' });
  assert.equal(app.currentExamFrames.at(-1).ratios.reduce((sum, value) => sum + value, 0), 100);
  assert.ok(app.currentExamFrames.at(-1).quantities.some(row => row.count > 0));
  await app.handle('s');
  assert.equal(app.currentExamFrames.at(-1).kind, 'paper-ai-confirm');
  assert.match(app.render(64, 20), /确认/);
  await app.handle('n');
  assert.equal(calls.filter(call => call.url.pathname === '/exam/my_paper/make_ai/').length, 0);
  await app.handle('s');
  await app.handle('y');
  assert.equal(calls.filter(call => call.url.pathname === '/exam/my_paper/make_ai/').length, 1);
  assert.equal(app.currentExamFrames.at(-1).kind, 'paper-preview');
  assert.match(app.render(64, 20), /AI 试卷生成成功/);
  await app.handle('r');
  assert.equal(calls.filter(call => call.url.pathname === '/exam/my_paper/make_ai/').length, 1);
  assert.equal(calls.filter(call => call.url.pathname === '/exam/my_paper/preview/' && call.url.searchParams.get('paper_id') === '83').length, 2);
  for (const [width, height] of [[64, 20], [80, 24], [100, 30], [120, 36]]) {
    const lines = app.render(width, height).replace(/\x1b\[[0-9;]*m/g, '').split('\r\n');
    assert.equal(lines.length, height - 1);
    assert.ok(lines.every(line => line.length <= width - 1));
  }
  assert.equal(state.aiPaperBody.exam_subject_id, 71);
});
