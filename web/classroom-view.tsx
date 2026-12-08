import { confirmDialog } from './dialog';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { asRow, Client, ClientError, describe, field, list, str } from './client';
import type { Choice, DesktopPrefs, HandoutDetail, Lesson, Material, Row, Session } from './client';

import { DownloadProgress, LocalSlides, useDesktopCourseware } from './desktop-ui';
import { PresentationToolbar } from './presentation-toolbar';
import { Icon, FileTypeIcon } from './icons';
import type { IconName } from './icons';
import { analysisSummary, photoSummary, quickSummary } from './toolbar-model';

const toolNames = { roll: '点名', race: '抢答', quick: '快速作答', photo: '拍照作答' };
const toolInfo: Record<keyof typeof toolNames, { icon: IconName; desc: string }> = {
  roll: { icon: 'roll', desc: '从在线学生中随机抽一位' },
  race: { icon: 'race', desc: '学生抢答，显示第一名' },
  quick: { icon: 'quick', desc: '学生端出现选项，实时统计' },
  photo: { icon: 'photo', desc: '下发题目截图，学生拍照提交' },
};
const tabs: [string, string, IconName][] = [['handouts', '讲义', 'book'], ['students', '在线名册', 'users'], ['live', '课中互动', 'race'], ['tasks', '作业与考试', 'task'], ['analysis', '课堂分析', 'chart'], ['permissions', '权限', 'shield']];
const permissionNames: Record<number, string> = { 10: '教学工具（教具）', 11: '吉仔助手与学生对话', 12: 'AI 助学' };
/** 兼容旧调用：只显示文本，不再把接口对象原样转成 JSON 摆给老师看。 */
export const Data = ({ data }: { data: unknown }) => data == null || data === '' ? <p className="empty">暂无数据</p> : <p className="muted">{typeof data === 'string' ? data : '已读取，暂无可显示的内容。'}</p>;
function update(value: unknown) {
  if (typeof value === 'number' || (typeof value === 'string' && /^[0-9]+$/.test(value))) { const n = Number(value); return n > 0 ? n < 1e11 ? n * 1000 : n : 0; }
  return typeof value === 'string' ? Date.parse(value.includes('T') ? value : value.replace(' ', 'T') + (value.length > 10 ? '+08:00' : '')) || 0 : 0;
}
function updatedLabel(value: unknown) {
  const stamp = update(value);
  return stamp ? new Date(stamp).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '更新时间未知';
}
const cleanQuestionText = (raw: string) => raw
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<\/(p|div|li|tr)>/gi, '\n')
  .replace(/<[^>]*>/g, '')
  .replace(/&nbsp;/gi, ' ')
  .replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>')
  .replace(/&amp;/gi, '&')
  .replace(/&quot;/gi, '"')
  .replace(/&#39;/gi, "'")
  .replace(/\n{3,}/g, '\n\n')
  .trim();
const avatarHue = (name: string) => [...(name || '?')].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 360;
const initials = (name: string) => (name || '?').replace(/\s+/g, '').slice(-2);
const statusText = (value: unknown) => { const text = str(value); return text && !/^-?[0-9]+$/.test(text) ? text : ''; };

export function ClassSubject({ client, classes, classId, subjectId, onClass, onSubject, autoSelect = false, children }: { client: Client; classes: Choice[]; classId: number; subjectId: number; onClass: (id: number) => void; onSubject: (id: number) => void; autoSelect?: boolean; children?: ReactNode }) {
  const [subjects, setSubjects] = useState<Choice[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    setSubjects([]); setError('');
    if (!classId) return;
    const abort = new AbortController();
    void client.request<Choice[]>('classroom/subjects', { classId }, { signal: abort.signal }).then(s => {
      if (abort.signal.aborted) return;
      setSubjects(s);
      if (autoSelect && s.length && !s.some(item => item.id === subjectId)) onSubject(s[0].id);
    }).catch(e => { if (!abort.signal.aborted) setError(describe(e)); });
    return () => abort.abort();
  }, [client, classId, autoSelect]);
  if (autoSelect && classes.length === 1 && subjects.length === 1 && !error) {
    return <div className="single-class-card"><span className="hero-mark"><Icon name="users" size={24} /></span><div><strong>{classes[0].name}</strong><small>{subjects[0].name}</small></div>{children}</div>;
  }
  return <><div className="form-row"><label>班级<select value={classId} onChange={e => { onSubject(0); onClass(Number(e.target.value)); }}><option value="0">请选择班级</option>{classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label>学科<select value={subjectId} onChange={e => onSubject(Number(e.target.value))} disabled={!subjects.length}><option value="0">{classId ? subjects.length ? '请选择学科' : '正在读取…' : '先选择班级'}</option>{subjects.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>{children}</div>{error && <p role="alert" className="error">{error}</p>}</>;
}

export function ClassroomView({ client, initial, defaults, classes, onRefresh, onExpired, onSettings, onSavePrefs }: { client: Client; initial: Lesson | null; defaults?: DesktopPrefs | null; classes: Choice[]; onRefresh: () => Promise<Lesson | null>; onExpired: () => void; onSettings?: () => void; onSavePrefs?: (session: Session) => void }) {
  const [lesson, setLesson] = useState(initial);
  const [classId, setClassId] = useState(defaults?.classId || classes[0]?.id || 0), [subjectId, setSubjectId] = useState(defaults?.subjectId || 0);
  useEffect(() => { if (!classId && classes.length) setClassId(classes[0].id); }, [classId, classes]);
  const desktop = useDesktopCourseware();
  const bigScreen = Boolean(desktop.bridge);
  const [tab, setTab] = useState('handouts');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [ending, setEnding] = useState(false);
  const [stopPoll, setStopPoll] = useState(false);
  const [selected, setSelected] = useState<number[]>([]), [points, setPoints] = useState(1);
  const [handout, setHandout] = useState<HandoutDetail | null>(initial?.handout || null);
  const [handoutTab, setHandoutTab] = useState<'materials' | 'questions'>('materials');
  const [focusQuestion, setFocusQuestion] = useState<{ index: number; text: string } | null>(null);
  useEffect(() => {
    setLesson(initial);
    const nextHandout = initial?.handout || null;
    setHandout(nextHandout);
    if (nextHandout) setHandoutTab(!nextHandout.materials.length && nextHandout.questions.length > 0 ? 'questions' : 'materials');
    if (initial && !initial.closed) setStopPoll(false);
  }, [initial]);
  const [rank, setRank] = useState<Row[] | null>(null), [ascending, setAscending] = useState(false);
  const [tools, setTools] = useState<{ name: string; url: string }[] | null>(null);
  const [messages, setMessages] = useState<unknown>(null), [draw, setDraw] = useState<unknown>(null);
  const [status, setStatus] = useState<unknown>(null), [correctType, setCorrectType] = useState(1);
  const [file, setFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState('');
  useEffect(() => {
    if (!file || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') { setPhotoPreview(''); return; }
    const url = URL.createObjectURL(file);
    setPhotoPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 3500);
    return () => clearTimeout(timer);
  }, [notice]);
  const active = lesson?.active;
  const lessonId = lesson?.info.id;
  const writable = lesson?.writable;
  const call = async <T,>(action: string, b: Row | Blob = {}, label = '', done = '', confirmed = false): Promise<T | undefined> => {
    if (busy || (label && !await confirmDialog(label))) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await client.request<T>('classroom/' + action, b, { confirmed: confirmed || Boolean(label) });
      if (done) setNotice(done);
      return result;
    } catch (e) {
      setError(describe(e));
      if (e instanceof ClientError && e.status === 401) onExpired();
      else if (e instanceof ClientError && (e.uncertain || e.code === 50 || (e.status >= 400 && e.status < 500))) setLesson(await onRefresh().catch(() => lesson));
    } finally { setBusy(false); }
  };
  const state = async (action: string, b: Row | Blob = {}, label = '', done = '', confirmed = false) => {
    const next = await call<Lesson>(action, b, label, done, confirmed);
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
          // 课堂在其他窗口（放映浮条）被结束或回看：回读会话，而不是一直报错。
          else if (error instanceof ClientError && (error.code === 50 || (error.status >= 400 && error.status < 500))) { finished = true; setLesson(await onRefresh().catch(() => null)); return; }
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
  const captureAndStartPhoto = async () => {
    if (!desktop.bridge?.capturePhoto || busy || !writable) return;
    setError('');
    try {
      const shot = await desktop.bridge.capturePhoto();
      if (!shot) return;
      const bytes = new Uint8Array(shot.bytes.byteLength);
      bytes.set(shot.bytes);
      const captured = new File([bytes], shot.name, { type: 'image/png' });
      if (lesson?.active) {
        const ended = await call<Lesson>('tool-end', { objectId: lesson.active.objectId }, '', '', true);
        if (!ended) return;
        setLesson(ended);
      }
      await state('tool-start', new Blob([captured], { type: 'image/png' }), '', '', true).then(next => {
        if (next) { setTab('live'); setStatus(null); setFile(null); }
      });
    } catch (error) {
      setError(describe(error));
    }
  };
  const toolStart = (kind: keyof typeof toolNames) => {
    if (lesson?.active) { void toolRestart(kind); return; }
    void state('tool-start', kind === 'photo' && file ? new Blob([file], { type: 'image/png' }) : { kind }, '', '', true).then(next => { if (next) { setTab('live'); setStatus(null); setFile(null); } });
  };
  const toolRestart = async (kind: keyof typeof toolNames) => {
    if (busy || !lesson?.active) return;
    const ended = await call<Lesson>('tool-end', { objectId: lesson.active.objectId }, '', '', true);
    if (!ended) return;
    setLesson(ended);
    await state('tool-start', kind === 'photo' && file ? new Blob([file], { type: 'image/png' }) : { kind }, '', '', true).then(next => { if (next) { setTab('live'); setStatus(null); setFile(null); } });
  };
  const courseDraw = async (m: Material) => { if (handout) { const result = await call('draw', { objectId: handout.id, key: m.key }); if (result !== undefined) setDraw(result); } };
  const score = async (students: number[], score: number, objectId?: number) => {
    const prompt = (students.length === 1 && objectId) || Math.abs(score) <= 5 ? '' : '确认给选中的 ' + students.length + ' 名学生记 ' + score + ' 分？';
    const result = await call('score', { students, score, objectId }, prompt, '评分已提交。', true);
    if (result !== undefined) {
      setSelected([]);
      if (objectId && lesson?.active?.objectId === objectId && ['roll', 'race'].includes(lesson.active.kind)) {
        void state('tool-end', { objectId }, '', '评分已提交，本轮互动已完成。', true);
      }
    }
  };
  const endLesson = async () => {
    if (!lesson || lesson.closed || ending) return;
    if (!(await confirmDialog('确认下课？进行中的互动会一并结束。'))) return;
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
  const startLesson = async () => {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const next = await client.request<Lesson>('classroom/start', { classId, subjectId }, { confirmed: true });
      setLesson(next); setHandout(next.handout);
      setTab('handouts'); setStopPoll(false); setRank(null); setStatus(null); setDraw(null); setTools(null); setMessages(null); setSelected([]);
    } catch (e) {
      setError(describe(e));
      if (e instanceof ClientError && e.status === 401) onExpired();
      else if (e instanceof ClientError && (e.uncertain || e.code === 50 || (e.status >= 400 && e.status < 500))) setLesson(await onRefresh().catch(() => lesson));
    } finally { setBusy(false); }
  };
  const saveAuto = async (autoStart: boolean) => {
    if (!onSavePrefs) return;
    if (autoStart && (!classId || !subjectId)) { setError('请先选择班级和学科，再开启自动开课。'); return; }
    setError('');
    try { onSavePrefs(await client.request<Session>('auth/preferences', { ...(defaults || { office: 'system' }), classId, subjectId, autoStart })); setNotice(autoStart ? '已开启自动开课：下次登录会自动进入课堂。' : '已关闭自动开课。'); }
    catch (e) { setError(describe(e)); }
  };
  const open = Boolean(lesson && !lesson.closed);
  const onlineCount = lesson?.students.filter(s => s.online).length || 0;
  const sentName = lesson?.handouts.find(h => h.id === lesson.sentHandout)?.name;
  const messagesBar = <>{error && <p className="message error" role="alert">{error} <button className="quiet" onClick={() => void onRefresh().then(setLesson).catch(e => setError(describe(e)))}>重新读取</button></p>}{notice && <p role="status" className="message">{notice}</p>}</>;
  return <div className={'classroom' + (bigScreen ? ' big' : '')}>
    {!bigScreen && <div className="page-heading"><div><h1>上课工作台</h1><p>查看课堂内容、发起互动，结束后生成课堂分析。</p></div>{lesson && <span className={'pill ' + (lesson.closed ? '' : 'live')}>{lesson.closed ? '已下课' : '课堂进行中'}</span>}</div>}
    {messagesBar}
    {!open && <div className={'start-wrap' + (bigScreen && (!lesson || lesson.closed) ? ' single' : '')}>
      <section className="panel hero">
        <h2><span className="hero-mark"><Icon name="presenter" size={24} /></span>开始一堂课</h2>
        {!bigScreen && <p className="muted">选择班级与学科后开课。只列出与你有课务关系的班级；已有进行中的课堂会优先恢复，不会重复创建。</p>}
        <ClassSubject client={client} classes={classes} classId={classId} subjectId={subjectId} onClass={setClassId} onSubject={setSubjectId} autoSelect />
        {onSavePrefs && <label className="toggle-line"><input type="checkbox" role="switch" checked={Boolean(defaults?.autoStart)} onChange={e => void saveAuto(e.target.checked)} /><span>登录后自动开课</span></label>}
        <div className="hero-actions">
          <button className="primary big" disabled={busy || !subjectId} onClick={() => void startLesson()}><Icon name="play" />{busy ? '正在开课…' : '开始上课'}</button>
          {!bigScreen && onSettings && <button className="big" onClick={onSettings}><Icon name="settings" />默认班级与学科</button>}
        </div>
      </section>
      {((lesson && !lesson.closed) || !bigScreen) && <div className="start-side">
        <section className="panel">
          <h2><Icon name="clock" />{lesson && !lesson.closed ? '继续当前课堂' : '最近课堂'}</h2>
          {lesson ? <div className="lesson-card">
            <span className={'chip' + (lesson.closed ? '' : ' ok')}>{lesson.closed ? '已结束' : '进行中'}</span>
            <div><b>{lesson.info.name || '课堂'}</b><small>{lesson.info.date || ''}</small></div>
          </div> : <p className="empty">暂无课堂记录</p>}
        </section>
        {!bigScreen && <section className="panel">
          <h2><Icon name="shield" />开课前提示</h2>
          <ul className="tips">
            <li>开课后可在「讲义」里下载课件并直接放映，放映时屏幕底部会出现课堂工具条。</li>
            <li>工具条与本窗口实时同步：在任意一处下课、发起互动，另一处都会立即更新。</li>
          </ul>
        </section>}
      </div>}
    </div>}
    {lesson && open && <>
      <div className="lesson-strip">
        <span className="live-tag"><span className="pulse" />课堂进行中</span>
        <span className="chip ok"><Icon name="users" size={16} />在线 {onlineCount} / {lesson.students.length}</span>
        {sentName && <span className="chip accent"><Icon name="send" size={16} />正在下发：{sentName}</span>}
        {active && <span className="chip warn"><Icon name={toolInfo[active.kind].icon} size={16} />{toolNames[active.kind]}进行中</span>}
        <span className="bs-spacer" />
        <details className="more-actions"><summary><Icon name="more" size={16} />更多</summary><div className="actions"><label>课件日期<input aria-label="课件日期" type="date" value={lesson.info.date} disabled={busy || Boolean(active)} onChange={e => e.target.value && void state('date', { date: e.target.value })} /></label><button onClick={() => setStopPoll(v => !v)} disabled={!writable}>{stopPoll ? '恢复自动刷新' : '暂停自动刷新'}</button></div></details>
        <button className="danger" disabled={lesson.closed || ending} onClick={() => void endLesson()}><Icon name="power" />{ending ? '正在下课…' : '下课'}</button>
      </div>
      <nav className="cl-tabs" aria-label="课堂内容">{tabs.filter(([key]) => !bigScreen || key !== 'permissions').map(([key, label, icon]) => <button className={tab === key ? 'on' : ''} key={key} onClick={() => setTab(key)}><Icon name={icon} />{label}{key === 'live' && active && <span className="badge">进行中</span>}{key === 'students' && <span className="count">{onlineCount}</span>}</button>)}</nav>
      {tab === 'handouts' && <div className="handout-grid">
        <section className="panel">
          <h2><Icon name="book" />全部讲义</h2>
          <div className="hlist">{[...lesson.handouts].sort((a,b) => update(b.updated) - update(a.updated)).map(h => <button key={h.id} aria-current={handout?.id === h.id ? 'true' : undefined} className={'hitem' + (handout?.id === h.id ? ' on' : '')} disabled={busy || !h.id} onClick={() => void call<HandoutDetail>('handout', { objectId: h.id }).then(r => { if (r) { setHandout(r); setDraw(null); setHandoutTab(!r.materials.length && r.questions.length > 0 ? 'questions' : 'materials'); } })}>
            <b>{h.name || '未命名讲义'}</b>
            <small>{h.book ? h.book + ' · ' : ''}{updatedLabel(h.updated)}{lesson.sentHandout === h.id && <span className="chip accent">下发中</span>}</small>
          </button>)}</div>
          {!lesson.handouts.length && <p className="empty">当前课堂没有讲义。</p>}
        </section>
        <section className="panel detail">
          {!handout ? <div className="placeholder"><Icon name="doc" size={24} /><p>选择左侧讲义</p></div> : <>
            <div className="between">
              <h2><Icon name="doc" />{handout.name}</h2>
              <div className="actions">
                {handout.id === lesson.sentHandout
                  ? <button disabled={busy || !writable} onClick={() => void state('send-end', { objectId: handout.id }, '', '已结束下发讲义。', true)}><Icon name="stop" />结束下发</button>
                  : <button className="primary" disabled={busy || !writable} onClick={() => void state('send', { objectId: handout.id }, '', '已下发讲义到学生端。', true)}><Icon name="send" />下发给学生</button>}
              </div>
            </div>
            {handout.materials.length > 0 && handout.questions.length > 0 && <div className="handout-subtabs" role="tablist" aria-label="讲义内容分类">
              <button role="tab" aria-selected={handoutTab === 'materials'} className={handoutTab === 'materials' ? 'on' : ''} onClick={() => setHandoutTab('materials')}><Icon name="slide" size={16} />课件 {handout.materials.length}</button>
              <button role="tab" aria-selected={handoutTab === 'questions'} className={handoutTab === 'questions' ? 'on' : ''} onClick={() => setHandoutTab('questions')}><Icon name="task" size={16} />题目 {handout.questions.length}</button>
            </div>}
            {desktop.progress && <DownloadProgress progress={desktop.progress} onCancel={() => void desktop.bridge?.cancelCourseware()} onInternal={() => void desktop.internal()} onDismiss={desktop.dismiss} onRetry={desktop.retry} />}
            {(handoutTab === 'materials' || !handout.questions.length) && handout.materials.length > 0 && <>
              {handout.materials.map(m => <div className="mat" key={m.key}>
                <FileTypeIcon name={m.name} size={24} />
                <div className="mi"><b>{m.name}</b></div>
                <div className="row">
                  {m.downloadable && (desktop.bridge ? <button className="primary" disabled={desktop.progress?.stage === 'downloading' || desktop.progress?.stage === 'converting'} onClick={() => void desktop.open(handout.id, m.key)}><Icon name="play" />全屏放映</button> : <a className="button primary" href={'/api/courseware/' + handout.id + '/' + m.key}><Icon name="download" size={16} />下载原文件</a>)}
                  {m.preview && <a className="button quiet" href={m.preview} target="_blank" rel="noopener noreferrer"><Icon name="open" size={16} />在线预览</a>}
                  <button className="quiet" disabled={busy || !m.id} onClick={() => void courseDraw(m)}><Icon name="ink" size={16} />查看批注</button>
                </div>
              </div>)}
              {draw != null && <Draw value={draw} />}
            </>}
            {!handout.materials.length && !handout.questions.length && <p className="empty">这份讲义暂无课件或题目。</p>}
            {(handoutTab === 'questions' || !handout.materials.length) && handout.questions.length > 0 && <div className="question-list">
              {handout.questions.map((q, i) => {
                const text = cleanQuestionText(q.text) || '题目 ' + (i + 1);
                return <article className="question-card" key={i}>
                  <div className="question-card-head">
                    <span className="question-card-num">第 {i + 1} 题</span>
                    <div className="question-card-actions">
                      <button className="quiet" onClick={() => setFocusQuestion({ index: i + 1, text })}><Icon name="zoomIn" size={16} />大屏放大</button>
                      <button disabled={busy || !writable} onClick={() => toolStart('quick')}><Icon name="quick" size={16} />发起快答</button>
                      <button disabled={busy || !writable} onClick={() => toolStart('race')}><Icon name="race" size={16} />抢答</button>
                      <button disabled={busy || !writable} onClick={() => toolStart('roll')}><Icon name="roll" size={16} />点名</button>
                    </div>
                  </div>
                  <div className="question-card-body">{text}</div>
                </article>;
              })}
            </div>}
          </>}
        </section>
      </div>}
      {focusQuestion && <div className="question-focus" role="dialog" aria-modal="true" aria-label={'第 ' + focusQuestion.index + ' 题'} onClick={() => setFocusQuestion(null)}>
        <div className="question-focus-card" onClick={e => e.stopPropagation()}>
          <div className="between">
            <h2>第 {focusQuestion.index} 题</h2>
            <div className="actions">
              <button disabled={busy || !writable} onClick={() => { setFocusQuestion(null); toolStart('quick'); }}><Icon name="quick" size={16} />发起快答</button>
              <button disabled={busy || !writable} onClick={() => { setFocusQuestion(null); toolStart('race'); }}><Icon name="race" size={16} />抢答</button>
              <button className="quiet" onClick={() => setFocusQuestion(null)}><Icon name="close" size={16} />关闭</button>
            </div>
          </div>
          <div className="question-focus-body">{focusQuestion.text}</div>
        </div>
      </div>}
      {tab === 'students' && <section className="panel">
        <div className="between"><h2><Icon name="users" />在线名册</h2><div className="row"><span className="chip ok">在线 {onlineCount}</span><span className="chip">离线 {lesson.students.length - onlineCount}</span><button disabled={busy || !writable} onClick={() => void state('students')}><Icon name="sync" size={16} />刷新</button></div></div>
        <div className="score-bar">
          {!bigScreen && <span className="muted">点选学生后加减分</span>}
          <div className="stepper"><button aria-label="减少分值" onClick={() => setPoints(v => Math.max(-999, v - 1))}><Icon name="subtract" /></button><strong>{points > 0 ? '+' + points : points}</strong><button aria-label="增加分值" onClick={() => setPoints(v => Math.min(999, v + 1))}><Icon name="add" /></button></div>
          <div className="seg" role="group" aria-label="快捷分值">{[-1, 1, 2].map(v => <button key={v} className={points === v ? 'on' : ''} onClick={() => setPoints(v)}>{v > 0 ? '+' + v : v} 分</button>)}</div>
          <button className="quiet" disabled={!lesson.students.some(s => s.online)} onClick={() => setSelected(lesson.students.filter(s => s.online).map(s => s.id))}><Icon name="users" size={16} />仅选在线</button>
          <button className="quiet" disabled={!lesson.students.length} onClick={() => setSelected(lesson.students.map(s => s.id))}><Icon name="check" size={16} />全选</button>
          <button className="quiet" disabled={!selected.length} onClick={() => setSelected([])}><Icon name="close" size={16} />清空</button>
          {lesson.assistant && permission(11) && selected.length === 1 && <button disabled={busy} onClick={() => void call('messages', { studentId: selected[0] }).then(setMessages)}><Icon name="spark" size={16} />吉仔对话</button>}
          <button className="primary" disabled={busy || !writable || !selected.length || !points} onClick={() => void score(selected, points)}><Icon name="star" size={16} />确认评分（{selected.length} 人）</button>
        </div>
        <div className="roster">{[...lesson.students].sort((a, b) => Number(b.online) - Number(a.online)).map(s => <button key={s.id} className={'stu' + (s.online ? '' : ' off') + (selected.includes(s.id) ? ' on' : '')} aria-pressed={selected.includes(s.id)} onClick={() => setSelected(v => v.includes(s.id) ? v.filter(x => x !== s.id) : [...v, s.id])}>
          <span className="av" style={{ background: 'oklch(.62 .09 ' + avatarHue(s.name) + ')' }}>{initials(s.name)}</span>
          <span className="nm">{s.name || '学生 ' + s.id}</span>
          <span className="on-dot" title={s.online ? '在线' : '离线'} />
        </button>)}</div>
        {!lesson.students.length && <p className="empty">当前没有学生。</p>}
        {messages != null && <StudentMessages value={messages} />}
      </section>}
      {tab === 'live' && <div className="live-grid">
        <section className="panel">
          <h2><Icon name="race" />课堂互动</h2>
          <div className="tool-tiles">{(['roll','race','quick'] as const).map(kind => <button key={kind} className="tool-tile" disabled={busy || !writable} onClick={() => toolStart(kind)}><span className="tool-tile-icon"><Icon name={toolInfo[kind].icon} size={24} /></span><strong>{toolNames[kind]}</strong></button>)}</div>
          <div className="photo-row">
            <span className="tool-tile-icon"><Icon name="photo" size={24} /></span>
            <div><strong>拍照作答</strong>{file && <small className="file-cell"><FileTypeIcon inline name={file.name} /><span>已选择：{file.name}</span></small>}</div>
            {photoPreview && <img className="photo-preview" src={photoPreview} alt="题目截图预览" />}
            {file && <button className="quiet" disabled={busy} onClick={() => setFile(null)}>清除</button>}
            {desktop.bridge?.capturePhoto && !desktop.deck && <button className="primary" disabled={busy || !writable} onClick={() => void captureAndStartPhoto()}><Icon name="camera" size={16} />一键截屏并发起</button>}
            <label className="button quiet"><Icon name="image" size={16} />选择图片<input hidden type="file" accept="image/png,.png" onChange={e => setFile(e.target.files?.[0] || null)} /></label>
            {desktop.bridge?.capturePhoto && !desktop.deck && <button className="quiet" disabled={busy || !writable} onClick={() => void capturePhoto()}><Icon name="camera" size={16} />先截屏预览</button>}
            {file && <button className="primary" disabled={busy || !writable} onClick={() => toolStart('photo')}><Icon name="send" size={16} />发起</button>}
          </div>
          {active && <div className="subpanel active-tool"><div className="between"><h3><Icon name={toolInfo[active.kind].icon} />{toolNames[active.kind]}</h3><div className="actions">{(active.kind === 'roll' || ((active.stopped || active.timedOut) && ['race', 'quick'].includes(active.kind))) && <button disabled={busy || !writable} onClick={() => void toolRestart(active.kind)}><Icon name="sync" size={16} />{active.kind === 'roll' ? '换一位' : '重新发起'}</button>}<button disabled={busy || !writable} onClick={() => void state('tool-end', { objectId: active.objectId }, '', '', true)}>结束互动</button></div></div>{active.timedOut ? <p>已达到时限，请结束或重新发起互动。</p> : !active.stopped && <p className="waiting"><span className="pulse" />正在等待学生参与…</p>}{active.studentId && <div className="winner"><strong>{active.studentName}</strong>{[1,2].map(n => <button key={n} disabled={busy || !writable} onClick={() => void score([active.studentId!], n, active.objectId)}>+{n} 分</button>)}</div>}
            {active.kind === 'quick' && list(active.results?.stu_list ?? active.results?.answer_stu_list ?? active.results?.student_list).map((s,i) => <div className="item" key={field(s, 'stu_id', 'id') || i}>{field(s, 'stu_name', 'name')}<div className="actions">{[1,2].map(n => <button key={n} disabled={busy || !writable} onClick={() => void score([Number(s.stu_id ?? s.id)], n, active.objectId)}>+{n} 分</button>)}</div></div>)}{active.results && (active.kind === 'quick' ? <QuickCounts value={active.results} /> : active.kind === 'photo' ? <PhotoCounts value={active.results} /> : null)}{active.kind === 'photo' && <><div className="actions"><div className="seg" role="group" aria-label="批改方式">{[1, 2].map(n => <button key={n} className={correctType === n ? 'on' : ''} onClick={() => setCorrectType(n)}>{n === 1 ? '老师批改' : '组长批改'}</button>)}</div><button disabled={busy || !writable} onClick={() => void state('correction', { active: !active.correcting, objectId: active.objectId, correctType }, '', '', true)}>{active.correcting ? '结束批改' : '开始批改'}</button><button disabled={busy || !writable} onClick={() => void call('correction-status', { objectId: active.objectId }).then(setStatus)}>批改进度</button></div>{status != null && <CorrectionCounts value={status} />}</>}</div>}
          {!active && !bigScreen && <p className="muted small">同一时刻只能进行一个互动；放映时也可以在屏幕底部工具条里发起。</p>}
        </section>
        <section className="panel">
          <h2><Icon name="trophy" />课堂辅助</h2>
          <div className="actions"><button disabled={busy || lesson.closed} onClick={() => void call<Row[]>('rank').then(r => { if (r) setRank(r); })}><Icon name="trophy" size={16} />课堂排名</button>{permission(10) && <button disabled={busy} onClick={() => void call<{ name: string; url: string }[]>('tools').then(r => { if (r) setTools(r); })}><Icon name="grid" size={16} />教学工具</button>}{permission(11) && <button disabled={busy || !writable} onClick={() => void state('assistant', { active: !lesson.assistant }, '', '', true)}><Icon name="spark" size={16} />{lesson.assistant ? '关闭吉仔助手' : '开启吉仔助手'}</button>}</div>
          {rank && <><div className="between"><h3>排名</h3><button className="quiet" onClick={() => setAscending(v => !v)}>{ascending ? '分数升序' : '分数降序'}</button></div><ol className="rank-list">{[...rank].sort((a,b) => (Number(b.score) - Number(a.score)) * (ascending ? -1 : 1) || field(a,'name','stu_name').localeCompare(field(b,'name','stu_name'), 'zh-CN')).map((r,i) => <li key={i} className={i < 3 && !ascending ? 'top' : ''}><span className="rank-no">{i + 1}</span><span className="rank-name">{field(r,'name','stu_name')}</span><strong>{str(r.score) || '0'} 分</strong></li>)}</ol>{!rank.length && <p className="empty">暂无排名</p>}</>}
          {tools && <div className="tool-list">{tools.map((t, i) => <a key={i} href={t.url} target="_blank" rel="noopener noreferrer"><Icon name="grid" /><span>{t.name || '打开工具'}</span></a>)}{!tools.length && <p className="empty">没有可用的教学工具。</p>}</div>}
        </section>
      </div>}
      {tab === 'tasks' && <div className="handout-grid even">{(['tasks', 'exams'] as const).map(key => <section className="panel" key={key}><h2><Icon name={key === 'tasks' ? 'task' : 'doc'} />{key === 'tasks' ? '本课作业' : '本课考试'}</h2><ul className="tile-list">{lesson[key].map((r,i) => <li className="item" key={i}><span>{field(r,'name','title') || (key === 'tasks' ? '作业' : '考试')}</span>{statusText(r.status) && <span className="chip">{statusText(r.status)}</span>}</li>)}</ul>{!lesson[key].length && <p className="empty">暂无{key === 'tasks' ? '作业' : '考试'}</p>}</section>)}</div>}
      {tab === 'permissions' && <section className="panel"><h2><Icon name="shield" />课堂权限</h2><div className="perm-list">{lesson.permissions.map((r,i) => { const on = Number(r.status) === 1; return <div className="lesson-card" key={i}><b>{field(r,'name','title') || permissionNames[Number(r.id)] || '课堂权限'}</b><span className={'chip ' + (on ? 'ok' : 'bad')}>{on ? '已授权' : '未授权'}</span></div>; })}</div>{!lesson.permissions.length && <p className="empty">暂无权限信息</p>}</section>}
      {tab === 'analysis' && <section className="panel"><div className="between"><h2><Icon name="chart" />课堂分析</h2><button className="primary" disabled={busy || !writable} onClick={() => void call<{ lesson: Lesson; analysis: unknown }>('analysis', {}, '', '课堂分析已生成。', true).then(r => { if (r) setLesson(r.lesson); })}>生成分析</button></div>{lesson.analysis ? <AnalysisMini value={lesson.analysis} /> : <p className="empty">暂无课堂分析</p>}</section>}
    </>}
    {desktop.deck && <LocalSlides deck={desktop.deck} close={desktop.close} client={client} materialKey={desktop.deck.key} writable={Boolean(writable)} renderToolbar={(ink, captureSlide) => <PresentationToolbar client={client} localInk={ink} onExitShow={desktop.close} onCaptureSlide={captureSlide}/>}/>}
  </div>;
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
  if (!items.length) return <p className="bubble-ok"><span className="check-mark"><Icon name="check" size={16} /></span>分析已生成，可在「教学管理 → 学情与课堂分析」查看完整报告。</p>;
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
  if (!names.length) return <p className="empty">这份课件还没有教师批注。</p>;
  const strokes = Array.isArray(pages[page || names[0]]) ? pages[page || names[0]] as unknown[] : [];
  const width = Number(obj.w || pages.w) || 2195, height = Number(obj.h || pages.h) || 1235;
  return <div className="subpanel"><label>批注页<select value={page || names[0]} onChange={e => setPage(e.target.value)}>{names.map(k => <option value={k} key={k}>第 {k.slice(5)} 页</option>)}</select></label><svg className="drawing" role="img" aria-label="讲义教师批注" viewBox={'0 0 ' + width + ' ' + height}>{strokes.map((stroke,i) => { const coords = list(stroke).filter(p => Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))).map(p => Number(p.x) + ',' + Number(p.y)).join(' '); return <polyline key={i} points={coords} fill="none" stroke="currentColor" strokeWidth="6" />; })}</svg></div>;
}
