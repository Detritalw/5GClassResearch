import { confirmDialog } from './dialog';
import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { asRow, Client, ClientError, describe, field, list, rowId, str } from './client';
import type { Choice, Row } from './client';
import { ClassSubject, Data } from './classroom-view';
import { AssistantView } from './assistant-view';
import { LessonAnalysis } from './analysis-view';
import { GradingPanel } from './grading';
import { RosterPanel } from './roster';
import { MoralEvaluateDetail, MoralEvaluatePanel, MoralPraisePanel, MoralSettingsPanel, MoralTemplatePanel } from './moral';
import { TaskEditor } from './task-editor';
import { CurrentExamPanel } from './current-exam-view';
import { HandoutResults } from './handout-results-view';
import { PushPanel } from './push-view';
import { AiPlansPanel, AiReportsPanel } from './ai-view';
import { MaterialUploadPanel, RecordedUploadPanel } from './upload-view';
import { detailMatches, pageHash, selectedTab, tabFromHash, tabsForPage } from './navigation';

export const sections = [['score','学生与小组评分'],['roster','班级与学生'],['evaluation','综合评价与德育'],['resources','教学资源'],['exams','作业与考务'],['analysis','学情与课堂分析'],['push','智能推送'],['ai','AI 助手'],['notices','站内通知'],['recorded','课堂录播'],['settings','个人设置'],['catalog','接口工作台']];
const withClass = new Set(['roster','evaluation','study-wrong','lessons','moral-praise']);
const name = (r: Row) => field(r,'name','title','video_name','tea_name','stu_name','student_name','class_name','cls_name','e_name','subject_name','file_name','id');
const childLists = ['rows','student_list','group_list','object_list','video_list','list','items','data','teacher_list','class_list','info_list','task_list','exam_list','record_list','lesson_list','assistant_list','chat_list','wrong_list','ques_list','paper_list','plan_list','modules'];
const dateString = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0,10);
function unpack(value: unknown, type?: string) {
  if (Array.isArray(value)) return list(value);
  const obj = asRow(value);
  if (type && Array.isArray(obj[type])) return list(obj[type]);
  const key = childLists.find(k => Array.isArray(obj[k]));
  if (key) return list(obj[key]);
  return [];
}
const isLink = (x: string) => { try { const u = new URL(x); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password; } catch { return false; } };
const scalar = (r: Row, key: string) => typeof r[key] === 'boolean' ? r[key] ? '是' : '否' : field(r, key);
const objectId = (r: Row) => Number(r.object_id ?? r.tea_task_id ?? r.tea_exam_id ?? r.task_id ?? r.exam_id ?? r.id);
const classIdOf = (r: Row) => Number(r.class_id ?? r.cls_id ?? list(r.cls_list)[0]?.id ?? list(r.classList)[0]?.id) || 0;
const objectNumber = (value: unknown, key: string) => Number(asRow(value)[key]) || 0;
type TeacherOption = { id: number; name: string };
type ChapterOption = { id: number; name: string; children?: ChapterOption[] };
function teacherChoices(value: unknown): TeacherOption[] {
  return list(value).flatMap(grade => list(grade.teachers).map(teacher => ({ id: Number(teacher.id), name: str(teacher.name) }))).filter(teacher => teacher.id > 0);
}
function chapterChoices(value: unknown, depth = 0): (ChapterOption & { label: string })[] {
  return list(value).flatMap(row => {
    const chapter = { id: Number(row.id), name: str(row.name), children: list(row.children) as ChapterOption[] };
    const current = chapter.id > 0 ? [{ ...chapter, label: '—'.repeat(depth) + ' ' + chapter.name }] : [];
    return [...current, ...chapterChoices(chapter.children, depth + 1)];
  });
}
const SECRET_KEY = /^(sessionid|session_id|token|access_token|refresh_token|password|psw|secret|signature|sign|authorization|cookie)$/i;
const urlLike = (value: string) => { try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol); } catch { return false; } };
const safeLink = (value: string) => { try { const url = new URL(value); if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return ''; url.search = ''; url.hash = ''; return url.href; } catch { return ''; } };
// 原始响应只作核对用途：隐藏凭证字段，并从链接中去掉查询串与片段。
function sanitize(value: unknown, key = ''): unknown {
  if (SECRET_KEY.test(key)) return value == null ? value : '***';
  if (Array.isArray(value)) return value.map(item => sanitize(item));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, sanitize(item, field)]));
  if (typeof value === 'string' && urlLike(value)) return safeLink(value) || '（链接已隐藏）';
  return value;
}
function FieldValue({ value }: { value: unknown }) {
  if (value == null || value === '') return <span className="muted">--</span>;
  if (typeof value === 'string') return urlLike(value) ? (safeLink(value) ? <a href={safeLink(value)} target="_blank" rel="noopener noreferrer">{safeLink(value)}</a> : <span className="muted">（链接已隐藏）</span>) : <span className="stream-text">{value}</span>;
  if (typeof value === 'number' || typeof value === 'boolean') return <span>{String(value)}</span>;
  if (Array.isArray(value)) {
    if (!value.length) return <span className="muted">（空）</span>;
    if (value.every(item => item == null || typeof item !== 'object')) return <span>{value.map(item => String(item ?? '')).join('、') || '--'}</span>;
    return <details><summary>{value.length} 项</summary>{value.map((item, index) => <div className="subpanel" key={index}><FieldView value={item} /></div>)}</details>;
  }
  return <details><summary>展开</summary><FieldView value={value} /></details>;
}
function FieldView({ value }: { value: unknown }) {
  const row = asRow(value);
  const entries = Object.entries(row);
  if (!entries.length) return <p className="empty">暂无字段。</p>;
  return <dl className="field-list">{entries.map(([key, item]) => <div key={key}><dt>{key}</dt><dd><FieldValue value={item} /></dd></div>)}</dl>;
}
function DetailData({ value }: { value: unknown }) {
  return <div className="stack"><FieldView value={value} /><details><summary>原始响应（凭证与链接参数已隐藏）</summary><pre tabIndex={0}>{JSON.stringify(sanitize(value), null, 2)}</pre></details></div>;
}
function Hint({ children }: { children: ReactNode }) {
  return <details className="hint"><summary aria-label="说明">?</summary><p>{children}</p></details>;
}
function Sheet({ rows, render, select }: { rows: Row[]; render?: (r: Row) => ReactNode; select?: (r: Row) => ReactNode }) {
  if (!rows.length) return <p className="empty">暂无符合条件的记录。</p>;
  return <ul className="tile-list">{rows.map((r,i) => <li className="item" key={i}><div>{select?.(r)}{!select && <strong>{name(r) || '记录 ' + (i + 1)}</strong>}<div className="muted">{['status','score','update_time','date','class_name','tea_name','subject_name'].filter(k => scalar(r,k) && scalar(r,k) !== name(r)).map(k => scalar(r,k)).join(' · ')}</div></div><div className="actions">{render?.(r)}</div></li>)}</ul>;
}

export function Workbench({ page, initialTab, client, classes, onExpired, onRefresh }: { page: string; initialTab?: string; client: Client; classes: Choice[]; onExpired: () => void; onRefresh: () => void }) {
  const [tab, setTab] = useState(selectedTab(page, tabsForPage(page), initialTab || tabFromHash(location.hash)));
  const [classId, setClassId] = useState(0), [subjectId, setSubjectId] = useState(0);
  const [startDate, setStart] = useState(page === 'push' ? dateString(90) : ''), [endDate, setEnd] = useState(page === 'push' ? dateString(0) : '');
  const [keyword, setKeyword] = useState(''), [type, setType] = useState('student'), [scope, setScope] = useState('public'), [kind, setKind] = useState(1), [moralType, setMoralType] = useState(0);
  const [pageNo, setPageNo] = useState(1), [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false), [err, setErr] = useState(''), [notice, setNotice] = useState('');
  const [data, setData] = useState<unknown>(null), [detail, setDetail] = useState<unknown>(null), [detailRow, setDetailRow] = useState<Row | null>(null);
  const [selected, setSelected] = useState<number[]>([]), [delta, setDelta] = useState(1);
  const [edit, setEdit] = useState<'handout'|'share'|'send'|'move'|'publish'|'print'|'task'|'exam'|null>(null);
  const [resultsFor, setResultsFor] = useState<Row | null>(null);
  const [aiSeed, setAiSeed] = useState<{ prompt: string; assistant: Row } | null>(null);
  const [form, setForm] = useState<Row>({});
  const [teachers, setTeachers] = useState<TeacherOption[]>([]), [chapters, setChapters] = useState<(ChapterOption & { label: string })[]>([]);
  const [sendTargets, setSendTargets] = useState<Row[]>([]), [targetClass, setTargetClass] = useState(''), [targetType, setTargetType] = useState(1);
  const [paperTask, setPaperTask] = useState(0), [paperStatus, setPaperStatus] = useState<Row | null>(null);
  const params: Row = {
    classId, subjectId, startDate, endDate,
    keyword: tab === 'catalog' ? '' : keyword,
    type: page === 'score' || tab === 'evaluation' ? type : tab === 'notices' ? kind : tab === 'resource-plaza' ? (kind === 1 ? 2 : 1) : undefined,
    moralType: tab === 'moral' || tab === 'moral-praise' ? moralType : undefined,
    scope,
    page: pageNo,
  };
  const request = async <T,>(endpoint: string, input: Row | Blob = {}, write = ''): Promise<T | undefined> => {
    if (write && !await confirmDialog(write)) return;
    setBusy(true); setErr(''); setNotice('');
    try { const result = await client.request<T>('workbench/' + endpoint, input, { confirmed: Boolean(write) }); if (write) setNotice('操作已提交。'); return result; }
    catch (e) { setErr(describe(e)); if (e instanceof ClientError && e.status === 401) onExpired(); }
    finally { setBusy(false); }
  };
  const clear = () => { setDetail(null); setDetailRow(null); setSelected([]); setEdit(null); };
  const readRows = async (n = 1, endpoint = tab, keepEditor = false) => {
    const result = await request(endpoint, { ...params, page: n });
    if (result === undefined) return false;
    setData(result); setLoaded(true); setPageNo(n);
    if (keepEditor) { setDetail(null); setDetailRow(null); setSelected([]); }
    else clear();
    return unpack(result, tab === 'evaluation' ? type + '_list' : undefined);
  };
  const load = async (n = 1, endpoint = tab) => Boolean(await readRows(n, endpoint));
  useEffect(() => { if (['current-exams','handouts','push-history','assistants','notices','recordings','permissions','catalog'].includes(tab)) void load(); }, []);
  const change = (key: string) => {
    setTab(key); setData(null); setLoaded(false); setPageNo(1); setKind(1); setMoralType(0); setErr(''); clear(); setResultsFor(null);
    const hash = pageHash(page, key);
    if (location.hash !== hash) history.replaceState(null, '', hash);
  };
  useEffect(() => {
    const onHash = () => {
      const next = selectedTab(page, tabsForPage(page), tabFromHash(location.hash));
      if (next !== tab) change(next);
    };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, [page]);
  const rows = unpack(data, tab === 'evaluation' ? type + '_list' : undefined);
  const visible = ['catalog','score-list'].includes(tab) && keyword ? rows.filter(r => (name(r) + ' ' + field(r, 'url')).toLowerCase().includes(keyword.toLowerCase())) : rows;
  const meta = asRow(asRow(data).meta);
  const limit = Number(meta.numPages ?? asRow(data).totalPage ?? meta.num_pages ?? 0);
  const showDetail = async (r: Row) => {
    const endpoint = ({ 'score-list':'score-history', evaluation:'evaluation-detail', moral:'moral-detail', handouts:'handout-detail', 'resource-plaza':'resource-detail', tasks:'task-detail', exams:'exam-detail', 'current-exams':'current-exam-subjects', lessons:'lesson-detail', 'push-history':'push-result' } as Record<string,string>)[tab];
    setEdit(null); setDetailRow(r); setDetail(null);
    const selectedId = tab === 'handouts' ? Number(r.tea_handouts_id ?? r.id) : ['tasks','exams'].includes(tab) ? objectId(r) : tab === 'resource-plaza' ? Number(r.resource_id) : rowId(r);
    if (!endpoint || !selectedId) { setDetail(r); return; }
    const value = await request(endpoint, { ...params, id: selectedId, type: tab === 'resource-plaza' ? (kind === 1 ? 2 : 1) : params.type, classId: ['tasks','exams'].includes(tab) ? classIdOf(r) : classId });
    if (value !== undefined) setDetail(value);
  };
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget));
    const result = await request('handout-save', { ...f, id: form.id, catalogId: form.catalog_id, classIds: new FormData(e.currentTarget).getAll('classIds').map(Number), keepResources: Boolean(form.id), resources: [] }, '确认保存讲义？');
    if (result !== undefined) await load(pageNo);
  };
  const openTeachers = async (row: Row, next: 'share' | 'move' | 'publish') => {
    setForm(row); setEdit(next); setErr('');
    if (next !== 'share') return;
    if (!teachers.length) {
      const value = await request('share-teachers', {});
      if (value !== undefined) setTeachers(teacherChoices(value));
    }
  };
  const openSend = async (row: Row) => {
    setForm(row); setEdit('send'); setTargetClass(''); setTargetType(1); setErr('');
    const value = await request<Row[]>('handout-send-targets', {});
    if (value !== undefined) setSendTargets(list(value));
  };
  const openMove = async (row: Row) => {
    setForm(row); setEdit('move'); setErr(''); setChapters([]);
    const books = await request<Row[]>('catalog-books', {});
    const first = list(books)[0];
    if (!first) return;
    const catalog = await request('catalog-chapters', { bookId: Number(first.id ?? first.book_id) });
    if (catalog !== undefined) setChapters(chapterChoices(catalog));
  };
  const moveHandout = async (e: FormEvent<HTMLFormElement>, mode: number) => {
    e.preventDefault();
    const catalogId = Number(new FormData(e.currentTarget).get('catalogId'));
    const result = await request('handout-copy', { id: Number(form.tea_handouts_id ?? form.id), copyMode: mode, catalogId }, mode === 2 ? '确认复制该讲义？' : '确认移动该讲义？');
    if (result !== undefined) { setEdit(null); setNotice(mode === 2 ? '讲义已复制。' : '讲义已移动。'); await load(pageNo); }
  };
  const downloadPdf = async (taskId: number, filename = 'paper.pdf') => {
    setBusy(true); setErr('');
    try {
      const blob = await client.request<Blob>('workbench/paper-pdf-download', { taskId }, { binary: true });
      const url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) { setErr(describe(e)); } finally { setBusy(false); }
  };
  const runObject = async (row: Row, endpoint: string, input: Row, message: string, done: string) => {
    const value = await request(endpoint, input, message);
    if (value !== undefined) { setNotice(done); await load(pageNo); }
  };
  const submitScore = async () => {
    const names = rows.filter(r => selected.includes(rowId(r))).map(name);
    const result = await request('score-add', { ...params, selected, delta }, '确认给 ' + names.join('、') + ' 记 ' + delta + ' 分？');
    if (result !== undefined) { await load(); setNotice('评分已提交。'); }
  };
  const exportEvaluation = async (mode: string) => {
    setBusy(true); setErr('');
    try {
      const blob = await client.request<Blob>('workbench/evaluation-export', { ...params, mode, id: detailRow && rowId(detailRow) }, { binary: true });
      const url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = 'evaluation.xlsx'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) { setErr(describe(e)); } finally { setBusy(false); }
  };
  const rowActions = (r: Row) => <><button disabled={busy} onClick={() => void showDetail(r)}>{tab === 'score-list' ? '明细' : '查看'}</button>
    {tab === 'handouts' && Number(r.paper_id) > 0 && <button disabled={busy} onClick={() => { setForm({ ...r, paperId: r.paper_id }); setEdit('print'); }}>打印</button>}
    {tab === 'resource-plaza' && <><button disabled={busy} title={str(r.preview)} onClick={() => void runObject(r, 'resource-collect', { id: r.resource_id, type: kind === 1 ? 2 : 1 }, Number(r.is_collection) === 1 ? '确认取消收藏该资源？' : '确认收藏该资源？', '收藏状态已更新。')}>{Number(r.is_collection) === 1 ? '取消收藏' : '收藏'}</button><button disabled={busy} onClick={() => void openTeachers(r, 'share')}>分享</button>{r.opt_type && <button className="danger" disabled={busy} onClick={() => void request('resource-remove', { id: r.resource_id, type: kind === 1 ? 2 : 1 }, '确认移除该资源？此操作会改变所有引用处。').then(v => {if(v!==undefined){setNotice('资源已移除。');void load(pageNo);}})}>移除</button>}</>}
    {['tasks','exams'].includes(tab) && <><button disabled={busy} onClick={() => { setForm(r); setEdit(tab === 'tasks' ? 'task' : 'exam'); setDetail(null); setDetailRow(null); }}>编辑</button><button disabled={busy} onClick={() => void openTeachers(r, 'publish')}>发布</button><button disabled={busy} onClick={() => void openMove(r)}>移动</button><button disabled={busy} onClick={() => void openTeachers(r, 'share')}>分享</button><button className="danger" disabled={busy} onClick={() => void request('object-delete', { id: objectId(r), objectType: tab === 'tasks' ? 1 : 2, classId: classIdOf(r), clsIds: list(r.cls_list).map(x => Number(x.id)) }, '确认删除该' + (tab === 'tasks' ? '作业' : '考试') + '？').then(v => {if(v!==undefined){setNotice('已删除。');void load(pageNo);}})}>删除</button></>}
    {tab === 'tasks' && Number(r.send_status) === 1 && (objectNumber(r.complete_info, 'complete_num') || Number(r.stu_num) || 0) < (objectNumber(r.complete_info, 'all_num') || Number(r.total_num) || 0) && <button disabled={busy} onClick={() => void runObject(r, 'task-urge', { id: objectId(r), classId: classIdOf(r), name: name(r), taskType: Number(r.task_type) || 1 }, '确认提醒未交学生？', '已发送催交提醒。')}>催交</button>}
    {tab === 'notices' && rowId(r) > 0 && <button disabled={busy} onClick={() => void request('notice-read', { id: rowId(r), type: kind }, '标为已读？').then(v => { if (v !== undefined) void load(pageNo); })}>标为已读</button>}
    {tab === 'catalog' && r.executable === true && <button disabled={busy} onClick={() => { setDetailRow(r); void request('catalog-read', { id: r.id }).then(setDetail); }}>执行已核验查询</button>}
    {tab === 'recordings' && isLink(str(r.video_url)) && <a className="button" href={str(r.video_url)} target="_blank" rel="noopener noreferrer" onClick={() => void request('recording-view', { ...params, id: rowId(r) })}>播放</a>}
    {tab === 'recordings' && scope === 'mine' && r.canDelete === true && <button className="danger" disabled={busy} onClick={() => void request('recording-delete', { ...params, id: rowId(r) }, '确认永久删除该录播？').then(v => { if (v !== undefined) void load(pageNo); })}>删除</button>}
  </>;
  const bare = ['permissions','catalog','assistants','plans','study-classes','study-options','current-exam-marking','current-exams'].includes(tab);
  const showFilters = !bare || tab === 'catalog';
  const title = sections.find(s => s[0] === page)?.[1] || '教师工作台';
  return <><div className="page-heading"><div><div className="eyebrow">TEACHER WORKSPACE</div><h1>{title}</h1></div></div>{err && <p role="alert" className="message error">{err}</p>}{notice && <p role="status" className="message">{notice}</p>}
    {(tabsForPage(page)?.length ?? 0) > 1 && <nav className="tabs" aria-label={title}>{tabsForPage(page).map(([key,label]) => <button className={tab === key ? 'selected' : ''} key={key} onClick={() => change(key)}>{label}</button>)}</nav>}
    {page === 'settings' && <section className="panel"><h2>账号资料</h2><form className="form-row" onSubmit={e => { e.preventDefault(); const name = new FormData(e.currentTarget).get('name'); void request('profile-name',{name},'确认修改姓名？').then(v => { if (v) onRefresh(); }); }}><label>姓名<input name="name" maxLength={5} required /></label><button disabled={busy}>保存姓名</button></form><form className="form-row" onSubmit={e => { e.preventDefault(); const target = e.currentTarget; const password = new FormData(target).get('password'); target.reset(); void request('profile-password',{password},'确认修改密码？'); }}><label>新密码<input name="password" type="password" autoComplete="new-password" minLength={6} maxLength={16} required /></label><button disabled={busy}>修改密码</button></form><form className="form-row" onSubmit={e => { e.preventDefault(); const file = new FormData(e.currentTarget).get('avatar'); if (file instanceof File && file.size) void request('profile-avatar', new Blob([file]), '确认上传并设置头像？'); }}><label>头像（PNG/JPEG，不超过 1 MB）<input name="avatar" type="file" accept="image/png,image/jpeg" required /></label><button disabled={busy}>更新头像</button></form><form className="form-row" onSubmit={e => { e.preventDefault(); const phrase = new FormData(e.currentTarget).get('phrase'); if (phrase === '注销账号') void request('profile-cancel',{phrase},'账号注销不可恢复，确认提交？').then(v => {if(v) onExpired();}); }}><label>输入“注销账号”<input name="phrase" required /></label><button className="danger" disabled={busy}>注销账号</button></form></section>}
    {page === 'ai' && tab === 'ai-plans' ? <AiPlansPanel client={client} onExpired={onExpired} /> : page === 'ai' && tab === 'ai-reports' ? <AiReportsPanel client={client} onExpired={onExpired} onGenerate={(prompt, assistant) => { setAiSeed({ prompt, assistant }); setDetailRow(assistant); change('assistants'); }} /> : page === 'push' ? <PushPanel key={tab} initialTab={tab} client={client} onExpired={onExpired} /> : tab === 'current-exams' ? <CurrentExamPanel client={client} classes={classes} onExpired={onExpired} /> : <><section className="panel"><div className="between"><h2>{tabsForPage(page)?.find(s => s[0] === tab)?.[1] || '评分列表'}</h2><button disabled={busy || (['score-list','roster','evaluation','study-wrong'].includes(tab) && !classId) || (['score-list','study-wrong'].includes(tab) && !subjectId)} onClick={() => void load()}>{busy ? '加载中…' : '查询'}</button></div>
    {showFilters && <>{(withClass.has(tab) || tab === 'score-list') && <ClassSubject client={client} classes={classes} classId={classId} subjectId={subjectId} onClass={v => { setClassId(v); setLoaded(false); clear(); }} onSubject={v => { setSubjectId(v); setLoaded(false); clear(); }} />}
    <div className="form-row filter">{['score-list','evaluation','study-wrong','lessons','push-history','moral','paper-tasks'].includes(tab) && <><label>开始日期<input type="date" value={startDate} onChange={e => { setStart(e.target.value); clear(); setLoaded(false); }} /></label><label>结束日期<input type="date" value={endDate} onChange={e => { setEnd(e.target.value); clear(); setLoaded(false); }} /></label></>}
    {['score-list','evaluation'].includes(tab) && <label>对象<select value={type} onChange={e => { setType(e.target.value); clear(); setLoaded(false); }}><option value="student">学生</option><option value="group">小组</option></select></label>}
    {(tab === 'moral' || tab === 'moral-praise') && <label>德育类型<select value={moralType} onChange={event => { setMoralType(Number(event.target.value)); setLoaded(false); }}><option value="0">全部</option><option value="1">日考评</option><option value="2">周汇总</option><option value="3">月汇总</option></select></label>}
    {tab === 'recordings' && <label>录播范围<select value={scope} onChange={e => { setScope(e.target.value); setLoaded(false); }}><option value="public">公开课堂</option><option value="mine">我的录播</option></select></label>}
    {(tab === 'notices' || tab === 'resource-plaza') && <label>{tab === 'notices' ? '消息类型' : '资源类型'}<select value={kind} onChange={e => { setKind(Number(e.target.value)); setLoaded(false); }}><option value={1}>{tab === 'notices' ? '问题反馈' : '素材'}</option><option value={2}>{tab === 'notices' ? '答疑与批改' : '习题'}</option></select></label>}
    {['score-list','evaluation','catalog','recordings','paper-tasks','resource-plaza','resource-external','moral-templates','exams'].includes(tab) && <label>关键词<input type="search" value={keyword} onChange={e => { setKeyword(e.target.value); if (!['catalog','score-list'].includes(tab)) setLoaded(false); }} /></label>}</div></>}
    {tab === 'score-list' && loaded && <div className="actions"><label>分值<input type="number" min="-999" max="999" value={delta} onChange={e => setDelta(Number(e.target.value))} /></label><button className="primary" disabled={busy || !selected.length || !delta} onClick={() => void submitScore()}>提交评分（{selected.length}）</button></div>}
    {tab === 'handouts' && <button disabled={busy} onClick={() => { setEdit('handout'); setForm({}); }}>新建讲义</button>}
    {tab === 'tasks' && <button disabled={busy} onClick={() => { setEdit('task'); setForm({ _new:true }); }}>新建作业</button>}
    {tab === 'exams' && <button disabled={busy} onClick={() => { setEdit('exam'); setForm({ _new:true }); }}>新建考试</button>}
    {tab === 'notices' && loaded && <div className="actions"><span>未读 {str(asRow(data).unread)}</span><button disabled={busy} onClick={() => void request('notice-read', { all:true, type:kind }, '将本组消息全部标为已读？').then(v => { if (v !== undefined) void load(pageNo); })}>全部已读</button></div>}
    {tab === 'evaluation' && loaded && <div className="actions"><button disabled={busy} onClick={() => void exportEvaluation('summary')}>导出汇总</button><button disabled={busy} onClick={() => void exportEvaluation('current')}>导出当前列表</button></div>}
    {loaded && (rows.length || Array.isArray(data) || childLists.some(k => k in asRow(data)) ? <Sheet rows={visible} render={rowActions} select={tab === 'score-list' ? r => <label className="check"><input type={type === 'group' ? 'radio' : 'checkbox'} name={type === 'group' ? 'score-group' : undefined} checked={selected.includes(rowId(r))} onChange={e => setSelected(type === 'group' ? [rowId(r)] : e.target.checked ? [...selected, rowId(r)] : selected.filter(x => x !== rowId(r)))} />{name(r)}</label> : undefined} /> : <Data data={data} />)}
    {loaded && !bare && tab !== 'score-list' && <div className="actions"><button disabled={busy || pageNo <= 1} onClick={() => void load(pageNo-1)}>上一页</button><span>第 {pageNo} 页{limit > 0 ? ' / ' + limit : ''}</span><button disabled={busy || !rows.length || (limit > 0 && pageNo >= limit)} onClick={() => void load(pageNo+1)}>下一页</button></div>}
    {!loaded && !busy && <p className="empty">选择条件后查询。</p>}</section>
    {tab === 'handouts' && resultsFor && <HandoutResults client={client} handout={resultsFor} onClose={() => setResultsFor(null)} onExpired={onExpired} />}
    {tab === 'recordings' && <RecordedUploadPanel client={client} onExpired={onExpired} onDone={() => void load(pageNo)} />}
    {tab === 'resource-plaza' && <MaterialUploadPanel client={client} onExpired={onExpired} onDone={() => void load(pageNo)} />}
    {tab === 'roster' && classId > 0 && <section className="panel"><div className="between"><h2>{classes.find(row => row.id === classId)?.name || '班级名单'}管理</h2><Hint>所有写入会先显示目标，再提交并重新读取名单。</Hint></div><RosterPanel key={classId} client={client} classId={classId} rows={rows} onReload={() => load(pageNo)} onExpired={onExpired} /></section>}
    {edit === 'handout' && <section className="panel"><div className="between"><h2>{form.id ? '编辑讲义' : '新建讲义'}</h2><button onClick={() => setEdit(null)}>关闭表单</button></div><form className="stack" onSubmit={save}><label>名称<input name="name" defaultValue={str(form.name)} required /></label><label>上课时间<input type="date" name="startTime" defaultValue={str(form.start_time).slice(0,10)} required /></label><label>共享范围<select name="shareType" defaultValue={str(form.share_type) || '0'}><option value="0">不共享</option><option value="1">共享</option></select></label><div>适用班级{classes.map(c => <label className="check" key={c.id}><input type="checkbox" name="classIds" value={c.id} defaultChecked={list(form.class_list).some(r => Number(r.id) === c.id && Boolean(r.is_select))} />{c.name}</label>)}</div><button className="primary" disabled={busy}>保存</button></form></section>}
    {tab === 'moral' && <section className="panel"><div className="between"><h2>德育考评录入</h2><Hint>网格只提交已有或修改过的单元格。</Hint></div><MoralEvaluatePanel client={client} rows={rows} onReload={() => load(pageNo)} onExpired={onExpired} /></section>}
    {tab === 'moral-praise' && <section className="panel"><div className="between"><h2>表扬与警示</h2><Hint>学生可不填，指标仅来自当前德育指标树。</Hint></div><MoralPraisePanel client={client} rows={rows} onReload={() => load(pageNo)} onExpired={onExpired} /></section>}
    {tab === 'moral-templates' && <section className="panel"><div className="between"><h2>考评模板</h2><Hint>删除和启用模板会影响后续考评录入。</Hint></div><MoralTemplatePanel client={client} rows={rows} onReload={() => load(pageNo)} onExpired={onExpired} /></section>}
    {tab === 'moral-settings' && <section className="panel"><div className="between"><h2>全校德育设置</h2><Hint>教师授权和全校命名变更需二次确认。</Hint></div><MoralSettingsPanel client={client} onExpired={onExpired} /></section>}
    {tab === 'lessons' && <LessonAnalysis client={client} classes={classes} onExpired={onExpired} />}
    {(edit === 'task' || edit === 'exam') && <TaskEditor client={client} kind={edit} row={form._new ? null : form} onClose={() => setEdit(null)} onSaved={async (expected, returnedId) => {
      const fresh = await readRows(pageNo, edit, true);
      if (!fresh) throw new Error('列表回读失败');
      const row = fresh.find(value => (returnedId && objectId(value) === returnedId)
        || (expected.objectId && objectId(value) === expected.objectId)
        || (!expected.objectId && name(value) === expected.name && list(expected.classIds).map(Number).includes(classIdOf(value))));
      if (!row) throw new Error('列表中未找到刚保存的对象，可能当前页或筛选条件不包含它');
      const rowIdValue = row ? objectId(row) : 0;
      const savedId = returnedId || rowIdValue;
      if (savedId) {
        const result = await request(edit === 'task' ? 'task-detail' : 'exam-detail', { id: savedId, classId: expected.classId || 0 });
        const aliases = returnedId && rowIdValue && returnedId !== rowIdValue ? [rowIdValue] : [];
        if (!result || !detailMatches(edit, expected, savedId, asRow(result), aliases)) throw new Error('详情回读内容与保存项不一致');
      } else {
        setNotice('已保存并回读列表。列表未提供稳定对象 ID，详情尚未自动核验，请从列表打开确认。');
        return;
      }
      setNotice('已保存，并完成列表和详情回读核验。');
    }} onExpired={onExpired} />}
    {edit && ['share','move','publish','send','print'].includes(edit) && <section className="panel"><div className="between"><h2>{name(form) || '资源操作'}</h2><button onClick={() => setEdit(null)}>关闭</button></div>
      {edit === 'print' && <div className="stack"><p>PDF 由学校原系统生成。生成请求发出后，请在当前面板手动查询状态，再下载文件。</p><div className="actions"><label>包含答案<select id="paper-answer"><option value="0">否</option><option value="1">是</option></select></label><button className="primary" disabled={busy} onClick={async () => {
        const answer = Number((document.getElementById('paper-answer') as HTMLSelectElement | null)?.value);
        const preview = await request<Row>('paper-preview', { paperId: form.paperId });
        if (!preview) return;
        const result = await request<{ taskId: number }>('paper-pdf-create', { paperId: form.paperId, paperName: field(preview,'name') || name(form), answer }, '确认生成打印 PDF？');
        if (result) setPaperTask(Number(result.taskId));
      }}>生成 PDF</button><button disabled={busy || !paperTask} onClick={async () => { const result = await request<Row>('paper-pdf-status', { taskId: paperTask }); if (result) setPaperStatus(result); }}>查询生成状态</button><button disabled={busy || !paperTask || Number(paperStatus?.status) !== 1} onClick={() => void downloadPdf(paperTask, 'handout-print.pdf')}>下载 PDF</button></div>{paperTask > 0 && <p>生成任务 {paperTask} · {field(paperStatus || {}, 'status') === '0' ? '生成中' : field(paperStatus || {}, 'status') === '1' ? '可下载' : field(paperStatus || {}, 'status') === '2' ? '生成失败' : '待查询'}</p>}</div>}
      {edit === 'share' && <form className="stack" onSubmit={e => { e.preventDefault(); const teacherIds = new FormData(e.currentTarget).getAll('teacherIds').map(Number); const isResource = tab === 'resource-plaza'; void request(isResource ? 'resource-share' : tab === 'handouts' ? 'handout-share' : 'object-share', { id: isResource ? form.resource_id : Number(form.tea_handouts_id ?? objectId(form)), type: isResource ? kind === 1 ? 2 : 1 : undefined, objectType: tab === 'tasks' ? 4 : tab === 'exams' ? 5 : undefined, teacherIds }, '确认分享给选中的老师？').then(v => {if(v!==undefined){setEdit(null);setNotice('分享已提交。');void load(pageNo);}}); }}><p>选择分享对象</p>{!teachers.length && <p className="empty">暂无可用教师。</p>}{teachers.map(t => <label className="check" key={t.id}><input type="checkbox" name="teacherIds" value={t.id}/>{t.name}</label>)}<button className="primary" disabled={busy || !teachers.length}>确认分享</button></form>}
      {edit === 'publish' && <form className="stack" onSubmit={e => { e.preventDefault(); const sendType = Number(new FormData(e.currentTarget).get('sendType')); void request('object-publish', { id: objectId(form), objectType: tab === 'tasks' ? 1 : 2, sendType }, sendType === 2 ? '确认立即发布？' : '确认发布？').then(v => {if(v!==undefined){setEdit(null);setNotice('发布请求已提交。');void load(pageNo);}}); }}><label>发布方式<select name="sendType"><option value="2">立即发布</option><option value="1">按已设置时间发布</option></select></label><button className="primary" disabled={busy}>发布</button></form>}
      {edit === 'move' && <form className="stack" onSubmit={e => tab === 'handouts' ? void moveHandout(e, Number(new FormData(e.currentTarget).get('copyMode'))) : (e.preventDefault(), void request('object-move', { id: objectId(form), objectType: tab === 'tasks' ? 2 : 3, catalogIds: [Number(new FormData(e.currentTarget).get('catalogId'))] }, '确认移动所选' + (tab === 'tasks' ? '作业' : '考试') + '？').then(v => {if(v!==undefined){setEdit(null);setNotice('移动请求已提交。');void load(pageNo);}}))}><label>目标章节<select name="catalogId" required defaultValue=""><option value="">请选择章节</option>{chapters.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>{tab === 'handouts' && <label>操作<select name="copyMode" defaultValue="1"><option value="1">移动到这里</option><option value="2">复制到这里</option></select></label>}<button className="primary" disabled={busy || !chapters.length}>{tab === 'handouts' ? '执行' : '移动到章节'}</button></form>}
      {edit === 'send' && <form className="stack" onSubmit={e => { e.preventDefault(); const values = new FormData(e.currentTarget); const target = sendTargets.find(c => str(c.id) === targetClass); if (!target) return; const ids = values.getAll('targetIds').map(Number); const groupList = targetType === 2 ? list(target.groups).filter(v => ids.includes(Number(v.id))) : []; const stuList = targetType === 3 ? list(target.students).filter(v => ids.includes(Number(v.id))) : []; if (targetType !== 1 && !ids.length) { setErr('请选择至少一个发送对象'); return; } const classList = [{ ...target, group_list: groupList, stu_list: stuList }]; void request('handout-send', { id: Number(form.tea_handouts_id ?? form.id), sendType: targetType, classList }, '确认向目标学生下发该讲义？').then(v => {if(v!==undefined){setEdit(null);setNotice('讲义已下发。');void load(pageNo);}}); }}><label>发送范围<select value={targetType} onChange={e => {setTargetType(Number(e.target.value));setTargetClass('');}}><option value="1">整个班级</option><option value="2">指定小组</option><option value="3">指定学生</option></select></label><label>接收班级<select value={targetClass} onChange={e => setTargetClass(e.target.value)} required><option value="">请选择班级</option>{sendTargets.map(c => <option key={str(c.id)} value={str(c.id)}>{field(c,'name')}</option>)}</select></label>{targetType !== 1 && list(sendTargets.find(c => str(c.id) === targetClass)?.[targetType === 2 ? 'groups' : 'students']).map((v,i) => <label className="check" key={i}><input type="checkbox" name="targetIds" value={str(v.id)} defaultChecked/>{field(v,'name')}</label>)}<button className="primary" disabled={busy || !targetClass}>确认下发</button></form>}
    </section>}
    {detailRow && <section className="panel"><div className="between"><h2>{name(detailRow) || '记录详情'}</h2><button onClick={() => { setDetailRow(null); setDetail(null); }}>关闭详情</button></div>{tab === 'handouts' && detail != null && <div className="actions"><button onClick={() => { setForm({ ...asRow(detail), id: detailRow.tea_handouts_id ?? detailRow.id }); setEdit('handout'); }}>编辑</button><button onClick={() => setResultsFor(detailRow)}>查看结果</button><button disabled={busy} onClick={() => void openSend(detailRow)}>下发</button><button disabled={busy} onClick={() => void openMove(detailRow)}>复制/移动</button><button disabled={busy} onClick={() => void openTeachers(detailRow,'share')}>分享</button>{[['handout-recall','撤回讲义'],['handout-delete','删除讲义']].map(([endpoint,label]) => <button key={endpoint} className="danger" disabled={busy} onClick={() => void request(endpoint, {id: detailRow.tea_handouts_id ?? detailRow.id}, '确认' + label + '？').then(v => {if(v!==undefined)void load(pageNo);})}>{label}</button>)}</div>}
    {tab === 'resource-plaza' && detail != null && isLink(str(asRow(asRow(detail).row).preview)) && <div className="actions"><a className="button" href={str(asRow(asRow(detail).row).preview)} target="_blank" rel="noopener noreferrer">打开原文件</a></div>}
    {tab === 'evaluation' && <button disabled={busy || !detail} onClick={() => void exportEvaluation('detail')}>导出明细</button>}
    {detail != null && (tab === 'tasks' || tab === 'exams') && <GradingPanel key={tab + ':' + objectId(detailRow)} client={client} kind={tab === 'tasks' ? 'task' : 'exam'} row={detailRow} onExpired={onExpired} />}
    {detail != null && tab === 'moral' && <MoralEvaluateDetail client={client} detail={asRow(detail)} onExpired={onExpired} />}
    {tab === 'assistants' ? <AssistantView key={str(detailRow.id)} client={client} assistant={detailRow} seed={aiSeed && aiSeed.assistant.id === detailRow.id ? aiSeed.prompt : undefined} onExpired={onExpired} /> : detail != null && <DetailData value={detail} />}</section>}</>}
  </>;
}
