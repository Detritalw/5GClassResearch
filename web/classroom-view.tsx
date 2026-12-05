import { confirmDialog } from './dialog';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { asRow, Client, ClientError, describe, field, list, str } from './client';
import type { Choice, DesktopPrefs, HandoutDetail, Lesson, Material, Row } from './client';

import { DownloadProgress, LocalSlides, useDesktopCourseware } from './desktop-ui';
import { PresentationToolbar } from './presentation-toolbar';
import { Icon } from './icons';
import { analysisSummary, photoSummary, quickSummary } from './toolbar-model';

const toolNames = { roll: '点名', race: '抢答', quick: '快速作答', photo: '拍照作答' };
const tabs = [['handouts','讲义'], ['students','在线名册'], ['live','课中互动'], ['tasks','作业'], ['exams','考试'], ['permissions','权限'], ['analysis','课堂分析']];
export const Data = ({ data }: { data: unknown }) => data == null || data === '' ? <p className="empty">暂无数据</p> : <pre tabIndex={0}>{typeof data === 'string' ? data : JSON.stringify(data, null, 2)}</pre>;
function update(value: unknown) {
  if (typeof value === 'number' || (typeof value === 'string' && /^[0-9]+$/.test(value))) { const n = Number(value); return n > 0 ? n < 1e11 ? n * 1000 : n : 0; }
  return typeof value === 'string' ? Date.parse(value.includes('T') ? value : value.replace(' ', 'T') + (value.length > 10 ? '+08:00' : '')) || 0 : 0;
}
function updatedLabel(value: unknown) {
  const stamp = update(value);
  return stamp ? new Date(stamp).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '更新时间未知';
}

export function ClassSubject({ client, classes, classId, subjectId, onClass, onSubject, children }: { client: Client; classes: Choice[]; classId: number; subjectId: number; onClass: (id: number) => void; onSubject: (id: number) => void; children?: ReactNode }) {
  const [subjects, setSubjects] = useState<Choice[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    setSubjects([]); setError('');
    if (!classId) return;
    const abort = new AbortController();
    void client.request<Choice[]>('classroom/subjects', { classId }, { signal: abort.signal }).then(s => { if (!abort.signal.aborted) setSubjects(s); }).catch(e => { if (!abort.signal.aborted) setError(describe(e)); });
    return () => abort.abort();
  }, [client, classId]);
  return <><div className="form-row"><label>班级<select value={classId} onChange={e => { onSubject(0); onClass(Number(e.target.value)); }}><option value="0">请选择班级</option>{classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label>学科<select value={subjectId} onChange={e => onSubject(Number(e.target.value))} disabled={!subjects.length}><option value="0">请选择学科</option>{subjects.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>{children}</div>{error && <p role="alert" className="error">{error}</p>}</>;
}

export function ClassroomView({ client, initial, defaults, classes, onRefresh, onExpired }: { client: Client; initial: Lesson | null; defaults?: DesktopPrefs | null; classes: Choice[]; onRefresh: () => Promise<Lesson | null>; onExpired: () => void }) {
  const [lesson, setLesson] = useState(initial);
  const [classId, setClassId] = useState(defaults?.classId || 0), [subjectId, setSubjectId] = useState(defaults?.subjectId || 0);
  const desktop = useDesktopCourseware();
  const bigScreen = Boolean(desktop.bridge);
  const [tab, setTab] = useState('handouts');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [ending, setEnding] = useState(false);
  const [stopPoll, setStopPoll] = useState(false);
  const [selected, setSelected] = useState<number[]>([]), [points, setPoints] = useState(1);
  const [handout, setHandout] = useState<HandoutDetail | null>(initial?.handout || null);
  useEffect(() => { setLesson(initial); setHandout(initial?.handout || null); }, [initial]);
  const [rank, setRank] = useState<Row[] | null>(null), [ascending, setAscending] = useState(false);
  const [tools, setTools] = useState<{ name: string; url: string }[] | null>(null);
  const [messages, setMessages] = useState<unknown>(null), [draw, setDraw] = useState<unknown>(null);
  const [status, setStatus] = useState<unknown>(null), [correctType, setCorrectType] = useState(1);
  const [file, setFile] = useState<File | null>(null);
  const active = lesson?.active;
  const lessonId = lesson?.info.id;
  const writable = lesson?.writable;
  const call = async <T,>(action: string, b: Row | Blob = {}, label = '', done = ''): Promise<T | undefined> => {
    if (busy || (label && !await confirmDialog(label))) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await client.request<T>('classroom/' + action, b, { confirmed: Boolean(label) });
      if (done) setNotice(done);
      return result;
    } catch (e) {
      setError(describe(e));
      if (e instanceof ClientError && e.status === 401) onExpired();
      if (e instanceof ClientError && (e.uncertain || e.code === 50 || e.status === 409)) setLesson(await onRefresh().catch(() => lesson));
    } finally { setBusy(false); }
  };
  const state = async (action: string, b: Row | Blob = {}, label = '', done = '') => {
    const next = await call<Lesson>(action, b, label, done);
    if (next) { setLesson(next); if (['start','date','send','send-end'].includes(action)) setHandout(next.handout); }
    return next;
  };
  useEffect(() => {
    if (!lessonId || !writable || stopPoll || busy) return;
    const controllers = new Set<AbortController>();
    let finished = false;
    function repeat(action: string, period: number) {
      const ctrl = new AbortController(); controllers.add(ctrl);
      const run = async () => {
        try {
          const next = await client.request<Lesson>('classroom/' + action, {}, { signal: ctrl.signal });
          if (!finished && next.info.id === lessonId) setLesson(next);
        } catch (error) {
          if (finished) return;
          if (error instanceof ClientError && error.status === 401) onExpired();
          else if (error instanceof ClientError && error.code === 50) setLesson(await onRefresh().catch(() => null));
          else setError(describe(error));
        }
        if (!finished) timer = setTimeout(run, period);
      };
      let timer = setTimeout(run, action === 'tool-poll' ? 50 : period);
      return () => clearTimeout(timer);
    }
    const stops = [repeat('students', 10000)];
    if (active && !active.stopped) stops.push(repeat('tool-poll', active.kind === 'race' ? 1000 : active.kind === 'quick' ? 2000 : 3000));
    return () => { finished = true; controllers.forEach(c => c.abort()); stops.forEach(stop => stop()); };
  }, [lessonId, writable, active?.objectId, active?.stopped, active?.kind, stopPoll, busy, client, onRefresh, onExpired]);
  const permission = (key: number) => lesson?.permissions.some(p => Number(p.id) === key && Number(p.status) === 1);
  const capturePhoto = async () => {
    if (!desktop.bridge?.capturePhoto) return;
    setError(''); setNotice('');
    try {
      const shot = await desktop.bridge.capturePhoto();
      if (!shot) return;
      const bytes = new Uint8Array(shot.bytes.byteLength);
      bytes.set(shot.bytes);
      setFile(new File([bytes], shot.name, { type: 'image/png' }));
      setNotice('已截取当前幻灯片。');
    } catch (error) {
      setError(describe(error));
    }
  };
  const toolStart = (kind: keyof typeof toolNames) => void state('tool-start', kind === 'photo' && file ? new Blob([file], { type: 'image/png' }) : { kind }, '确认发起' + toolNames[kind] + '？').then(next => { if (next) { setTab('live'); setStatus(null); setFile(null); } });
  const courseDraw = async (m: Material) => { if (handout) { const result = await call('draw', { objectId: handout.id, key: m.key }); if (result !== undefined) setDraw(result); } };
  const score = async (students: number[], score: number, objectId?: number) => {
    const result = await call('score', { students, score, objectId }, '确认给选中的 ' + students.length + ' 名学生记 ' + score + ' 分？', '评分已提交。');
    if (result !== undefined) setSelected([]);
  };
  const endLesson = async () => {
    if (!lesson || lesson.closed || ending) return;
    if (!(await confirmDialog('确认结束当前课堂？进行中的互动会一并结束。'))) return;
    setEnding(true); setError(''); setNotice('');
    try {
      const next = await client.request<Lesson>('classroom/end', { force: true }, { confirmed: true, signal: AbortSignal.timeout(15000) });
      setLesson(next); setStopPoll(true); setNotice('已下课。');
    } catch (e) {
      setError(describe(e));
      if (e instanceof ClientError && e.status === 401) onExpired();
      else setLesson(await onRefresh().catch(() => lesson));
    } finally { setEnding(false); }
  };
  return <>
    {!bigScreen && <div className="page-heading"><div><h1>上课工作台</h1><p>查看课堂内容、发起互动，结束后生成课堂分析。</p></div>{lesson && <span className={'pill ' + (lesson.closed ? '' : 'live')}>{lesson.closed ? '已下课' : lesson.writable ? '课堂进行中' : '回看模式'}</span>}</div>}
    {error && <p className="message error" role="alert">{error} <button onClick={() => void onRefresh().then(setLesson).catch(e => setError(describe(e)))}>重新读取</button></p>}{notice && <p role="status" className="message">{notice}</p>}
    {(!lesson || lesson.closed) && <section className="panel"><h2>开始一堂课</h2><ClassSubject client={client} classes={classes} classId={classId} subjectId={subjectId} onClass={setClassId} onSubject={setSubjectId}><button className="primary" disabled={busy || !subjectId} onClick={() => void state('start', { classId, subjectId }, '确认开课？').then(next => { if (next) { setTab('handouts'); setStopPoll(false); setRank(null); setStatus(null); setDraw(null); setTools(null); setMessages(null); setSelected([]); } })}>开始上课</button></ClassSubject></section>}
    {lesson && <>
      <section className="panel"><div className="between"><div><h2>{lesson.info.name || '当前课堂'} <span className={'pill ' + (lesson.closed ? '' : 'live')}>{lesson.closed ? '已下课' : lesson.writable ? '课堂进行中' : '回看模式'}</span></h2><p className="muted">{lesson.students.filter(s => s.online).length} 人在线 · 共 {lesson.students.length} 人{bigScreen ? '' : ' · 课堂 ' + lesson.info.id}</p></div><div className="actions">{bigScreen ? <details className="more-actions"><summary>回看与刷新</summary><div className="actions"><label>回看日期<input aria-label="回看日期" type="date" value={lesson.info.date} disabled={busy || Boolean(active)} onChange={e => e.target.value && void state('date', { date: e.target.value })} /></label><button onClick={() => setStopPoll(v => !v)} disabled={!writable}>{stopPoll ? '恢复自动刷新' : '暂停自动刷新'}</button></div></details> : <><label>回看日期<input aria-label="回看日期" type="date" value={lesson.info.date} disabled={busy || Boolean(active)} onChange={e => e.target.value && void state('date', { date: e.target.value })} /></label><button onClick={() => setStopPoll(v => !v)} disabled={!writable}>{stopPoll ? '恢复自动刷新' : '暂停自动刷新'}</button></>}<button className="danger" disabled={!lesson || lesson.closed || ending} onClick={() => void endLesson()}>{ending ? '正在下课…' : '下课'}</button></div></div></section>
      <nav className="tabs" aria-label="课堂内容">{tabs.map(([key, label]) => <button className={tab === key ? 'selected' : ''} key={key} onClick={() => setTab(key)}>{label}</button>)}</nav>
      {tab === 'handouts' && <div className="columns"><section className="panel"><h2>全部讲义</h2>{!bigScreen && <p className="muted">按最近更新时间排列，点击讲义读取课件和题目。</p>}<ul className="tile-list">{[...lesson.handouts].sort((a,b) => update(b.updated) - update(a.updated)).map(h => <li key={h.id}><button aria-current={handout?.id === h.id ? 'true' : undefined} className={'tile ' + (handout?.id === h.id ? 'chosen' : '')} disabled={busy || !h.id} onClick={() => void call<HandoutDetail>('handout', { objectId: h.id }).then(r => { if (r) { setHandout(r); setDraw(null); if (desktop.bridge) { const first=r.materials.find(m => m.downloadable); if (first) void desktop.open(r.id,first.key); } } })}><strong>{h.name || '未命名讲义'}</strong><small>{h.book ? h.book + ' · ' : ''}{updatedLabel(h.updated)}{lesson.sentHandout === h.id ? ' · 正在下发' : ''}</small></button></li>)}</ul>{!lesson.handouts.length && <p className="empty">{bigScreen ? '没有讲义' : '当前课堂没有讲义。'}</p>}</section><section className="panel"><h2>{handout?.name || '讲义详情'}</h2>{!handout ? <p className="empty">{bigScreen ? '选择讲义' : '从列表选择一份讲义，查看课件与题目。'}</p> : <><div className="actions"><button className="primary" disabled={busy || !writable || handout.id === lesson.sentHandout} onClick={() => void state('send', { objectId: handout.id }, '确认切换学生端下发讲义？')}>下发讲义</button><button disabled={busy || !writable} onClick={() => void state('send-end', { objectId: handout.id }, '确认结束这份讲义的下发？')}>结束下发</button></div><h3>课件</h3>{desktop.progress && <DownloadProgress progress={desktop.progress} onCancel={() => void desktop.bridge?.cancelCourseware()} onInternal={() => void desktop.internal()} />}{!handout.materials.length && <p className="empty">{bigScreen ? '没有课件' : '这份讲义没有课件。'}</p>}{handout.materials.map(m => <div className="item" key={m.key}><strong>{m.name}</strong><div className="actions">{m.preview && <a className="button" href={m.preview} target="_blank" rel="noopener noreferrer">打开预览</a>}{m.downloadable && (desktop.bridge ? <button className="primary" disabled={desktop.progress?.stage === 'downloading' || desktop.progress?.stage === 'converting'} onClick={() => void desktop.open(handout.id,m.key)}>下载并打开</button> : <a className="button" href={'/api/courseware/' + handout.id + '/' + m.key}>下载原文件</a>)}<button disabled={busy || !m.id} onClick={() => void courseDraw(m)}>查看批注</button></div></div>)}{draw != null && <Draw value={draw} />}<h3>题目</h3>{handout.questions.map((q, i) => <p key={i}>{i + 1}. {q.text.replace(/<[^>]*>/g, '') || '题目'}</p>)}</>}</section></div>}
      {tab === 'students' && <section className="panel"><div className="between"><h2>在线名册</h2><button disabled={busy || !writable} onClick={() => void state('students')}>刷新名册</button></div><div className="actions"><label>分值<input type="number" min="-999" max="999" value={points} onChange={e => setPoints(Number(e.target.value))} /></label><button disabled={busy || !writable || !selected.length} onClick={() => void score(selected, points)}>确认评分（{selected.length} 人）</button></div><ul className="tile-list">{lesson.students.map(s => <li key={s.id} className="item"><label className="check"><input type="checkbox" checked={selected.includes(s.id)} onChange={e => setSelected(e.target.checked ? [...selected, s.id] : selected.filter(x => x !== s.id))} />{s.name || s.id}</label><div className="actions"><span className={'pill ' + (s.online ? 'live' : '')}>{s.online ? '在线' : '离线'}</span>{lesson.assistant && permission(11) && <button disabled={busy} onClick={() => void call('messages', { studentId: s.id }).then(setMessages)}>吉仔对话</button>}</div></li>)}</ul>{!lesson.students.length && <p className="empty">{bigScreen ? '没有学生' : '当前没有学生。'}</p>}{messages != null && <StudentMessages value={messages} />}</section>}
      {tab === 'live' && <div className="columns"><section className="panel"><h2>互动工具</h2><div className="actions">{(['roll','race','quick'] as const).map(kind => <button key={kind} disabled={busy || !writable || Boolean(active)} onClick={() => toolStart(kind)}>{toolNames[kind]}</button>)}</div><div className="actions"><label>拍照作答图片<input type="file" accept="image/png,.png" onChange={e => setFile(e.target.files?.[0] || null)} /></label>{desktop.bridge?.capturePhoto && !desktop.deck && <button disabled={busy || !writable || Boolean(active)} onClick={() => void capturePhoto()}>截取当前幻灯片</button>}<button disabled={busy || !writable || !file || Boolean(active)} onClick={() => toolStart('photo')}>发起拍照作答</button></div>
      {active && <div className="subpanel"><div className="between"><h3>{toolNames[active.kind]}</h3><button disabled={busy || !writable} onClick={() => void state('tool-end', { objectId: active.objectId }, '结束当前互动？')}>结束互动</button></div>{active.timedOut ? <p>等待达到时限，请结束互动。</p> : !active.stopped && <p>正在等待学生参与…</p>}{active.studentId && <div className="actions"><strong>{active.studentName}</strong>{[1,2].map(n => <button key={n} disabled={busy || !writable} onClick={() => void score([active.studentId!], n, active.objectId)}>+{n} 分</button>)}</div>}
      {active.kind === 'quick' && list(active.results?.stu_list ?? active.results?.answer_stu_list ?? active.results?.student_list).map((s,i) => <div className="item" key={field(s, 'stu_id', 'id') || i}>{field(s, 'stu_name', 'name')}<div className="actions">{[1,2].map(n => <button key={n} disabled={busy || !writable} onClick={() => void score([Number(s.stu_id ?? s.id)], n, active.objectId)}>+{n} 分</button>)}</div></div>)}{active.results && (active.kind === 'quick' ? <QuickCounts value={active.results} /> : active.kind === 'photo' ? <PhotoCounts value={active.results} /> : null)}{active.kind === 'photo' && <><div className="actions"><label>批改类型<select value={correctType} onChange={e => setCorrectType(Number(e.target.value))}><option value={1}>类型 1</option><option value={2}>类型 2</option></select></label><button disabled={busy || !writable} onClick={() => void state('correction', { active: !active.correcting, objectId: active.objectId, correctType }, '确认切换拍照批改状态？')}>{active.correcting ? '结束批改' : '开始批改'}</button><button disabled={busy || !writable} onClick={() => void call('correction-status', { objectId: active.objectId }).then(setStatus)}>批改状态</button></div>{status != null && <CorrectionCounts value={status} />}</>}</div>}</section><section className="panel"><h2>课堂辅助</h2><div className="actions"><button disabled={busy || lesson.closed} onClick={() => void call<Row[]>('rank').then(r => { if (r) setRank(r); })}>查看排名</button>{permission(10) && <button disabled={busy} onClick={() => void call<{ name: string; url: string }[]>('tools').then(r => { if (r) setTools(r); })}>教学工具</button>}{permission(11) && <button disabled={busy || !writable} onClick={() => void state('assistant', { active: !lesson.assistant }, '确认切换吉仔助手状态？')}>{lesson.assistant ? '关闭吉仔助手' : '开启吉仔助手'}</button>}</div>{rank && <><button className="quiet" onClick={() => setAscending(v => !v)}>{ascending ? '分数升序' : '分数降序'}</button><ul className="tile-list">{[...rank].sort((a,b) => (Number(b.score) - Number(a.score)) * (ascending ? -1 : 1) || field(a,'name','stu_name').localeCompare(field(b,'name','stu_name'), 'zh-CN')).map((r,i) => <li className="item" key={i}>{field(r,'name','stu_name')} <strong>{str(r.score)} 分</strong></li>)}</ul>{!rank.length && <p>暂无排名</p>}</>}{tools && <ul className="tile-list">{tools.map((t, i) => <li key={i}><a href={t.url} target="_blank" rel="noopener noreferrer">{t.name || '打开工具'}</a></li>)}</ul>}</section></div>}
      {(tab === 'tasks' || tab === 'exams' || tab === 'permissions') && <section className="panel"><h2>{tabs.find(t => t[0] === tab)?.[1]}</h2><ul className="tile-list">{lesson[tab].map((r,i) => <li className="item" key={i}>{field(r,'name','title')}<span>{tab === 'permissions' ? Number(r.status) === 1 ? '已授权' : '未授权' : str(r.status)}</span></li>)}</ul>{!lesson[tab].length && <p className="empty">暂无内容</p>}</section>}
      {tab === 'analysis' && <section className="panel"><div className="between"><h2>课堂分析</h2><button className="primary" disabled={busy || !writable} onClick={() => void call<{ lesson: Lesson; analysis: unknown }>('analysis', {}, '确认生成课堂分析？', '分析请求已处理。').then(r => { if (r) setLesson(r.lesson); })}>生成分析</button></div>{lesson.analysis ? <><AnalysisMini value={lesson.analysis} /><details className="hint"><summary>原始数据</summary><Data data={lesson.analysis} /></details></> : <p className="empty">还没有课堂分析。</p>}</section>}
    </>}
    {desktop.deck && <LocalSlides deck={desktop.deck} close={desktop.close} client={client} materialKey={desktop.deck.key} writable={Boolean(writable)} renderToolbar={ink => <PresentationToolbar client={client} localInk={ink}/>}/>}
  </>;
}

function QuickCounts({ value }: { value: unknown }) {
  const summary = quickSummary(value);
  if (!summary.options.length) return <p className="empty">等待学生作答。</p>;
  const max = Math.max(1, ...summary.options.map(option => option.count));
  return <div className="quick-options">{summary.options.map(option => <div className="quick-option" key={option.key}>
    <span className="quick-key">{option.key}</span>
    <div className="quick-bar"><i style={{ width: Math.max(4, option.count / max * 100) + '%' }} /></div>
    <strong>{option.count}</strong>
  </div>)}</div>;
}
function PhotoCounts({ value }: { value: unknown }) {
  const summary = photoSummary(value);
  return <>
    <div className="bubble-stats">
      <div><strong>{summary.submitted}<small> / {summary.total || '—'}</small></strong><span>已提交</span></div>
      <div><strong>{summary.percent}%</strong><span>提交率</span></div>
      <div><strong>{summary.corrected}</strong><span>已批改</span></div>
    </div>
    <div className="bubble-progress"><i style={{ width: summary.percent + '%' }} /></div>
  </>;
}

function AnalysisMini({ value }: { value: unknown }) {
  const items = analysisSummary(value);
  if (!items.length) return <p className="bubble-ok"><span className="check-mark"><Icon name="check" size={16} /></span>分析已生成</p>;
  return <div className="bubble-stats">{items.map(item => <div key={item.label}><strong>{item.value}</strong><span>{item.label}</span></div>)}</div>;
}
function CorrectionCounts({ value }: { value: unknown }) {
  const row = asRow(value);
  return <div className="bubble-stats">
    <div><strong>{str(row.complete) || '0'}</strong><span>已批改</span></div>
    <div><strong>{str(row.incomplete) || '0'}</strong><span>未完成</span></div>
    <div><strong>{str(row.notSubmitted) || '0'}</strong><span>未提交</span></div>
  </div>;
}
function StudentMessages({ value }: { value: unknown }) {
  const rows = list(value);
  if (!rows.length) return <p className="empty">暂无对话。</p>;
  return <div className="conversation">{rows.map((row, index) => <div className="message-row" key={index}>
    <span>{field(row, 'time')}</span>
    <p>{field(row, 'content') || (Number(row.imageCount) > 0 ? '图片消息' : '（空消息）')}</p>
    {Number(row.imageCount) > 0 && <small>{Number(row.imageCount)} 张图片</small>}
  </div>)}</div>;
}

function Draw({ value }: { value: unknown }) {
  const obj = asRow(value), pages = asRow(obj.draw_data ?? obj);
  const names = Object.keys(pages).filter(k => /^page_[0-9]+$/.test(k)).sort((a,b) => Number(a.slice(5)) - Number(b.slice(5)));
  const [page, setPage] = useState('');
  if (!names.length) return <p className="empty">无可显示的教师批注。</p>;
  const strokes = Array.isArray(pages[page || names[0]]) ? pages[page || names[0]] as unknown[] : [];
  const width = Number(obj.w || pages.w) || 2195, height = Number(obj.h || pages.h) || 1235;
  return <div className="subpanel"><label>批注页<select value={page || names[0]} onChange={e => setPage(e.target.value)}>{names.map(k => <option value={k} key={k}>第 {k.slice(5)} 页</option>)}</select></label><svg className="drawing" role="img" aria-label="讲义教师批注" viewBox={'0 0 ' + width + ' ' + height}>{strokes.map((stroke,i) => { const coords = list(stroke).filter(p => Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))).map(p => Number(p.x) + ',' + Number(p.y)).join(' '); return <polyline key={i} points={coords} fill="none" stroke="currentColor" strokeWidth="6" />; })}</svg></div>;
}
