// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { ApiError } = require('../api');
const { uploadPhotoPng } = require('../oss-upload');
const { parseSafeExternalUrl } = require('../safe-url');
const { mergeDrawData } = require('./draw-merge');

const day = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const id = value => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new ApiError('请选择有效的学校业务对象');
  return n;
};
const items = value => Array.isArray(value) ? value : [];
const safeLink = value => parseSafeExternalUrl(value)?.toString() || '';

function drawContext(a, key, objectId, materialId, lessonId) {
  const material = a.materials?.find(item => Number(item.key) === Number(key));
  if (!material?.id) throw new ApiError('课件缺少批注标识');
  if (!a.handoutPublic?.id) throw new ApiError('请先打开课堂讲义');
  if (objectId != null && (Number(objectId) !== a.handoutPublic.id || Number(materialId) !== material.id || Number(lessonId) !== Number(a.features.classroomInfo?.lesson_id))) throw new ApiError('课件或课堂已改变，批注保存在本机');
  const classId = Number(a.features.classroomContext?.classId);
  if (!Number.isSafeInteger(classId) || classId <= 0) throw new ApiError('课堂班级信息不可用');
  return { classId, objectId: a.handoutPublic.id, materialId: material.id, key: material.key };
}

function courseware(value) {
  const preview = safeLink(value);
  if (!preview) return { preview: '', original: null };
  const url = new URL(preview);
  let original = url;
  if (url.hostname === 'ow365.cn' || url.hostname.endsWith('.ow365.cn')) {
    const raw = url.searchParams.get('furl');
    try { original = new URL(raw); } catch { original = null; }
  }
  if (original?.origin !== 'https://file.5gzhike.com' || original.username || original.password) original = null;
  return { preview, original };
}

function lessonState(account) {
  const f = account.features;
  const info = f.classroomInfo;
  if (!f.classroomWorkspace || !info?.lesson_id) return null;
  return {
    info: { id: Number(info.lesson_id), name: info.class_name, date: f.classroomDate, today: info.date },
    closed: f.classroomClosed,
    writable: !f.classroomClosed,
    students: f.onlineStudents.map(s => ({ id: Number(s.stu_id ?? s.id), name: s.stu_name ?? s.name, online: Number(s.online_status) === 1 })),
    handouts: f.classroomHandouts.map(h => ({ id: Number(h.object_id), name: h.name, book: h.book_name, updated: h.update_time ?? null })),
    tasks: f.classroomTasks.map(h => ({ id: h.object_id, name: h.name, status: h.status })),
    exams: f.classroomExams.map(h => ({ id: h.object_id, name: h.name, status: h.status })),
    permissions: f.classroomPermissions,
    active: f.classroomLive.active,
    assistant: f.classroomLive.aiActive,
    analysis: f.classroomLive.analysis,
    handout: account.handoutPublic || null,
    sentHandout: account.sentHandout || null,
  };
}

function live(account, write = false) {
  const state = lessonState(account);
  if (!state) throw new ApiError('请先打开课堂');
  if (write && !state.writable) throw new ApiError('当前课堂已结束');
  return state.info.id;
}

function handoutRow(f, objectId) {
  const row = f.classroomHandouts.find(h => Number(h.object_id) === id(objectId));
  if (!row) throw new ApiError('讲义不属于当前课堂，请刷新');
  return row;
}

async function readHandout(a, objectId) {
  const f = a.features, row = handoutRow(f, objectId);
  const detail = await f.getClassroomHandoutInfo(Number(row.object_id), live(a));
  const materials = items(detail.q_list).filter(m => Number(m.resource_type) === 2 && m.file_url).map((m, index) => {
    const links = courseware(m.file_url);
    let filename;
    try { filename = decodeURIComponent(links.original?.pathname.split('/').at(-1) || ''); } catch {}
    return { key: index, id: Number(m.material_id ?? m.q_id ?? m.resource_id ?? m.id) || null, name: String(m.file_name || m.name || filename || '课件 ' + (index + 1)), ...links };
  });
  return { detail, materials, row };
}

function storeHandout(a, result) {
  const { row, materials, detail } = result;
  a.materials = materials;
  a.handoutPublic = { id: Number(row.object_id), name: row.name, materials: materials.map(m => ({ key: m.key, id: m.id, name: m.name, preview: m.preview, downloadable: Boolean(m.original) })), questions: items(detail.q_list).filter(m => Number(m.resource_type) !== 2).map(m => ({ text: m.title || m.question || m.content || m.name || '' })) };
  return a.handoutPublic;
}

const CLASSROOM_LOCKS = ['classroom', 'classroom-start', 'tool', 'handout-send', 'assistant', 'analysis', 'score', 'draw'];
function clearClassroomLocks(account) {
  for (const key of CLASSROOM_LOCKS) account?.uncertain?.delete(key);
}

const classroom = {
  subjects: { async run(a, b) {
    const name = [...a.store.metadata].find(([, cls]) => Number(cls.id) === id(b.classId))?.[0];
    if (!name) throw new ApiError('请选择当前账号的班级');
    await a.store.loadSubjects(name);
    return a.store.metadata.get(name).subjects;
  } },
  start: { write: true, lock: 'classroom-start', async run(a, b) {
    const classId = id(b.classId), subjectId = id(b.subjectId);
    if (!((await classroom.subjects.run(a, { classId })).some(s => Number(s.id) === subjectId))) throw new ApiError('请选择该班级的学科');
    const f = a.features;
    const prior = lessonState(a);
    if (prior && !prior.closed) throw new ApiError('请先结束或返回当前课堂');
    const upstream = await f.loadClassroomInfo(classId, subjectId);
    await f.loadClassroomWorkspace({ classId, subjectId, lessonId: Number(upstream.lesson_id) || 0, date: upstream.date || day(), studyType: upstream.study_type, objectId: upstream.object_id, ipAds: upstream.ip_ads, teaClientId: upstream.tea_client_id });
    if (!Number(f.classroomInfo?.lesson_id)) throw new ApiError('课堂初始化缺少真实课堂 ID，结果未知', undefined, true);
    f.classroomLive.active = null; f.classroomLive.called = new Set(); f.classroomLive.analysis = null;
    a.materials = []; a.handoutPublic = null; a.sentHandout = null; a.finishedHandouts.clear();
    clearClassroomLocks(a);
    return lessonState(a);
  } },
  date: { async run(a, b) {
    live(a);
    if (typeof b.date !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(b.date) || new Date(b.date).toJSON()?.slice(0, 10) !== b.date) throw new ApiError('请输入有效日期');
    if (a.features.classroomLive.active) throw new ApiError('请先结束当前互动再切换日期');
    const closed = a.features.classroomClosed;
    await a.features.loadClassroomDate(b.date);
    if (closed) a.features.classroomClosed = true;
    a.handoutPublic = null; a.materials = [];
    return lessonState(a);
  } },
  students: { async run(a) { await a.features.loadOnlineStudents(live(a, true)); return lessonState(a); } },
  handout: { async run(a, b) { return storeHandout(a, await readHandout(a, b.objectId)); } },
  draw: { async run(a, b) {
    live(a);
    const m = a.materials?.find(item => item.key === b.key);
    if (!m?.id || Number(b.objectId) !== a.handoutPublic?.id) throw new ApiError('课件缺少批注标识');
    return a.features.loadClassroomDraw({ classId: a.features.classroomContext?.classId, objectId: a.handoutPublic.id, materialId: m.id });
  } },
  'draw-state': { async run(a, b) {
    live(a);
    const context = drawContext(a, b.key, b.objectId, b.materialId, b.lessonId);
    const draw = await a.features.readClassroomDraw(context);
    return { key: context.key, draw_data: draw?.draw_data && typeof draw.draw_data === 'object' ? draw.draw_data : {} };
  } },
  'draw-save': { write: true, lock: 'draw', allowStaleRevision: true, async run(a, b) {
    live(a, true);
    const context = drawContext(a, b.key, b.objectId, b.materialId, b.lessonId);
    if (!b.base || typeof b.base !== 'object' || Array.isArray(b.base) || !b.draw_data || typeof b.draw_data !== 'object' || Array.isArray(b.draw_data)) throw new ApiError('批注保存数据不完整');
    const current = await a.features.readClassroomDraw(context);
    const currentData = current?.draw_data && typeof current.draw_data === 'object' ? current.draw_data : {};
    const merged = mergeDrawData(b.base, b.draw_data, currentData);
    await a.features.saveClassroomDraw({ ...context, drawData: merged });
    a.features.classroomLive.draw = { ...(current && typeof current === 'object' ? current : {}), draw_data: merged };
    return { draw_data: merged };
  } },
  send: { write: true, lock: 'handout-send', async run(a, b) {
    const lessonId = live(a, true), next = id(b.objectId);
    if (a.sentHandout === next) return lessonState(a);
    if (a.finishedHandouts.has(next)) throw new ApiError('该讲义已结束下发，请先核对课堂状态');
    const result = await readHandout(a, next);
    let changed = false;
    try {
      if (a.sentHandout) {
        const old = a.sentHandout;
        await a.features.finishClassroomMaterial({ lessonId, objectId: old });
        changed = true; a.finishedHandouts.add(old); a.sentHandout = null;
      }
      const materialId = result.materials.find(m => m.id)?.id;
      if (materialId) await a.features.loadClassroomDraw({ classId: a.features.classroomContext?.classId, objectId: next, materialId });
      await a.features.finishClassroomMaterial({ lessonId, objectId: next });
      a.sentHandout = next;
    } catch (error) { if (changed) throw new ApiError('旧讲义已结束下发，新讲义状态需在上游核对', undefined, true); throw error; }
    storeHandout(a, result);
    return lessonState(a);
  } },
  'send-end': { write: true, lock: 'handout-send', async run(a, b) {
    const lessonId = live(a, true), objectId = Number(handoutRow(a.features, b.objectId).object_id);
    if (a.finishedHandouts.has(objectId)) throw new ApiError('该讲义已结束下发');
    await a.features.finishClassroomMaterial({ lessonId, objectId });
    a.finishedHandouts.add(objectId);
    if (a.sentHandout === objectId) a.sentHandout = null;
    return lessonState(a);
  } },
  rank: { async run(a) { return a.features.loadClassroomRank(live(a)); } },
  tools: { async run(a) {
    const s = lessonState(a);
    if (!s?.permissions.some(p => Number(p.id) === 10 && Number(p.status) === 1)) throw new ApiError('当前课堂未授权教学工具');
    return (await a.features.loadClassroomTools()).map(t => ({ name: t.name || t.subject_name, url: safeLink(t.file_url) })).filter(t => t.url);
  } },
  assistant: { write: true, lock: 'assistant', async run(a, b) {
    const lessonId = live(a, true);
    if (!lessonState(a).permissions.some(p => Number(p.id) === 11 && Number(p.status) === 1)) throw new ApiError('当前课堂未授权吉仔助手');
    if (a.features.classroomLive.aiActive !== Boolean(b.active)) await a.features.setClassroomAssistant(lessonId, Boolean(b.active));
    return lessonState(a);
  } },
  messages: { async run(a, b) { live(a); return a.features.loadClassroomStudentMessages(id(b.studentId)); } },
  analysis: { write: true, lock: 'analysis', async run(a) { const result = await a.features.makeClassroomAnalysis(live(a, true)); return { lesson: lessonState(a), analysis: result }; } },
  end: { write: true, allowStale: true, lock: 'classroom-end', async run(a, b) {
    const f = a.features;
    if (!f.classroomWorkspace || !f.classroomInfo?.lesson_id) throw new ApiError('请先打开课堂');
    if (f.classroomClosed) return lessonState(a);
    const lessonId = Number(f.classroomInfo.lesson_id);
    const active = f.classroomLive.active;
    if (active) {
      try {
        if (active.kind === 'photo' && active.correcting) await f.setClassroomCorrection({ active: false, objectType: 3, objectId: active.objectId, correctType: 2 });
      } catch {}
      try { await f.endClassroomTool(active.objectId, active.endType); } catch {}
      f.classroomLive.active = null;
    }
    await f.endClassroom(lessonId, 0, { force: b?.force === true });
    f.classroomClosed = true;
    f.classroomLive.active = null;
    f.classroomLive.aiActive = false;
    clearClassroomLocks(a);
    return lessonState(a);
  } },
  'tool-start': { write: true, lock: 'tool', async run(a, b) {
    const f = a.features, lessonId = live(a, true);
    if (f.classroomLive.active) throw new ApiError('请先结束当前互动');
    let created, student, endType;
    if (b.kind === 'roll') {
      const online = (await f.loadOnlineStudents(lessonId)).filter(s => Number(s.online_status) === 1 && Number(s.stu_id) > 0);
      const remaining = online.filter(s => !f.classroomLive.called?.has(Number(s.stu_id)));
      const candidates = remaining.length ? remaining : online;
      student = candidates[Math.floor(Math.random() * candidates.length)];
      if (!student) throw new ApiError('当前没有在线学生');
      created = await f.createRollCall(lessonId, student.stu_id); endType = 8;
    } else if (b.kind === 'race') { created = await f.createRace(lessonId); endType = 7; }
    else if (b.kind === 'quick') { created = await f.createQuickResponse(lessonId, 1); endType = 6; }
    else if (b.kind === 'photo') {
      const image = b.image;
      if (!Buffer.isBuffer(image) || image.length < 8 || !image.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw new ApiError('请选择有效 PNG 图片');
      const credentials = await f.getOssToken();
      let url;
      try { url = await uploadPhotoPng(credentials, image, a.client.fetch); }
      catch { throw new ApiError('图片上传失败，请重试'); }
      created = await f.createPhotoAnswer(lessonId, url, 6); endType = 5;
    } else throw new ApiError('未知课堂互动');
    if (!Number(created?.object_id)) throw new ApiError('互动已提交但缺少任务 ID，请先核对课堂', undefined, true);
    if (student) (f.classroomLive.called ||= new Set()).add(Number(student.stu_id));
    f.classroomLive.active = { kind: b.kind, objectId: id(created.object_id), endType, startedAt: Date.now(), studentId: Number(student?.stu_id) || null, studentName: student?.stu_name || '', results: null, stopped: b.kind === 'roll' };
    return lessonState(a);
  } },
  'tool-poll': { async run(a) {
    const f = a.features, lessonId = live(a, true), tool = f.classroomLive.active;
    if (!tool || tool.stopped) return lessonState(a);
    const interval = { race: 1000, quick: 2000, photo: 3000 }[tool.kind];
    const now = Date.now();
    if (now - tool.startedAt >= 120000) { tool.stopped = true; tool.timedOut = true; return lessonState(a); }
    if (tool.polledAt && now - tool.polledAt < interval - 50) return lessonState(a);
    tool.polledAt = now;
    if (tool.kind === 'race') {
      const r = await f.pollRace(tool.objectId);
      if (Number(r?.stu_id) > 0) { tool.studentId = Number(r.stu_id); tool.studentName = r.stu_name; tool.stopped = true; }
    } else {
      tool.results = tool.kind === 'quick' ? await f.pollQuickResponse(lessonId, tool.objectId) : await f.pollPhotoAnswer(lessonId, tool.objectId);
      if (Number(tool.results?.status) === 1) tool.stopped = true;
    }
    return lessonState(a);
  } },
  'tool-end': { write: true, lock: 'tool', async run(a, b) {
    live(a, true);
    const tool = a.features.classroomLive.active;
    if (!tool || tool.objectId !== id(b.objectId)) throw new ApiError('互动已变化，请刷新');
    await a.features.endClassroomTool(tool.objectId, tool.endType);
    a.features.classroomLive.active = null;
    return lessonState(a);
  } },
  correction: { write: true, lock: 'tool', async run(a, b) {
    live(a, true);
    await a.features.setClassroomCorrection({ active: Boolean(b.active), objectType: 3, objectId: id(b.objectId), correctType: Number(b.correctType) });
    return lessonState(a);
  } },
  'correction-status': { async run(a, b) { live(a, true); return a.features.loadClassroomCorrectionStatus(3, id(b.objectId)); } },
  score: { write: true, lock: 'score', async run(a, b) {
    const lessonId = live(a, true), f = a.features;
    const score = Number(b.score), studentIds = [...new Set(items(b.students).map(id))];
    if (!Number.isInteger(score) || !score || Math.abs(score) > 999) throw new ApiError('请输入 -999 至 999 的非零整数');
    if (!studentIds.length || studentIds.some(n => !lessonState(a).students.some(s => s.id === n))) throw new ApiError('请选择当前课堂名册中的学生');
    const tool = f.classroomLive.active;
    if (b.objectId && (!tool || tool.objectId !== id(b.objectId) || !['roll', 'race', 'quick'].includes(tool.kind) || (tool.kind !== 'quick' && (studentIds.length !== 1 || studentIds[0] !== tool.studentId)))) throw new ApiError('互动评分目标已变化');
    return f.submitClassroomScore({ lessonId, studentIds, score, objectId: b.objectId ? tool.objectId : 0, objectType: b.objectId ? (tool.kind === 'race' ? 5 : 6) : 8 });
  } },
};

module.exports = { classroom, lessonState, courseware, id, items };
