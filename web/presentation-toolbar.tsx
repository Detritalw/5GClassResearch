import { useEffect, useRef, useState } from 'react';
import { Client, describe, field, list } from './client';
import type { Lesson, Row, Session } from './client';
import { Data } from './classroom-view';

const labels = { roll:'点名', race:'抢答', quick:'快速作答', photo:'拍照作答', score:'加减分', more:'更多' };
type Panel = keyof typeof labels;
export function PresentationToolbar({ client, separate = false }: { client: Client; separate?: boolean }) {
  const [panel, setPanel] = useState<Panel | null>(null), [collapsed, setCollapsed] = useState(false);
  const [lesson, setLesson] = useState<Lesson | null>(null), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const [checked, setChecked] = useState<number[]>([]), [points, setPoints] = useState(1), [file, setFile] = useState<File | null>(null), [details, setDetails] = useState<unknown>();
  const current = useRef<Lesson | null>(null);
  const set = (l: Lesson | null) => { current.current = l; setLesson(l); };
  const refresh = async () => {
    const s = client.accept(await client.request<Session>('session')); set(s.lesson); return s.lesson;
  };
  useEffect(() => {
    let running = true; let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (!running) return;
      try {
        const cur = current.current;
        if (!busy && cur?.writable && cur.active && !cur.active.stopped) set(await client.request<Lesson>('classroom/tool-poll',{}));
        else if (!busy) await refresh();
      } catch (e) { if (running) setErr(describe(e)); }
      if (running) timer = setTimeout(poll, current.current?.active ? 1000 : 6000);
    };
    void poll(); return () => {running=false;clearTimeout(timer);};
  }, [busy,client]);
  const run = async <T,>(action: string,b: Row | Blob, confirmText = '') => {
    if (busy || confirmText && !confirm(confirmText)) return;
    setBusy(true); setErr('');
    try { return await client.request<T>('classroom/' + action,b,{confirmed:Boolean(confirmText)}); }
    catch (e) { setErr(describe(e)); await refresh().catch(() => undefined); }
    finally { setBusy(false); }
  };
  const state = async (action: string,b: Row | Blob, text: string) => { const changed = await run<Lesson>(action,b,text); if (changed) set(changed); };
  const choose = (next: Panel) => {
    const opening = panel !== next || !panel;
    setDetails(undefined); setChecked([]); setErr(''); setPanel(opening ? next : null);
    if (separate) void window.fivegDesktop?.openToolbarDetails(opening);
    if (next === 'score' || next === 'more') void run<Lesson>('students',{}).then(value => { if(value) set(value); });
  };
  const collapse = () => { const next = !collapsed; setCollapsed(next); if (separate) { void window.fivegDesktop?.minimizeToolbar(); if (next) void window.fivegDesktop?.openToolbarDetails(false); } };
  const active = lesson?.active;
  const mayWrite = Boolean(lesson?.writable);
  const permission = (id: number) => lesson?.permissions.some(p => Number(p.id) === id && Number(p.status) === 1);
  return <div className={'presentation-tools' + (separate ? ' external-tools' : '') + (collapsed ? ' collapsed' : '')}><div className="toolbar-actions" aria-label="放映课堂工具">{!collapsed && (Object.entries(labels) as [Panel,string][]).map(([key,text]) => <button key={key} className={panel === key ? 'selected' : ''} onClick={() => choose(key)}>{text}{active?.kind === key ? ' ●' : ''}</button>)}<button onClick={collapse}>{collapsed ? '展开课堂工具' : '收起'}</button></div>
  {!collapsed && <div className="toolbar-panel">{err && <p role="alert" className="message error">{err}</p>}{!lesson && <p>当前没有可恢复的课堂。</p>}{lesson?.closed && <p>课堂已结束。</p>}{lesson && panel && <>
  {['roll','race','quick','photo'].includes(panel) && <><div className="actions">{panel === 'photo' && <label>拍照作答图片<input type="file" accept="image/png,.png" onChange={e => setFile(e.target.files?.[0] || null)} /></label>}<button className="primary" disabled={busy || !mayWrite || Boolean(active) || panel === 'photo' && !file} onClick={() => void state('tool-start',panel === 'photo' && file ? new Blob([file],{type:'image/png'}) : { kind:panel },'确认发起' + labels[panel] + '？')}>发起{labels[panel]}</button>{active && <button disabled={busy || !mayWrite} onClick={() => void state('tool-end',{objectId:active.objectId},'确认结束当前互动？')}>结束{labels[active.kind]}</button>}</div>{active?.studentName && <div className="actions"><strong>{active.studentName}</strong>{[1,2].map(n => <button disabled={busy || !mayWrite} key={n} onClick={() => void run('score',{students:[active.studentId],score:n,objectId:active.objectId},'确认为 ' + active.studentName + ' 加 ' + n + ' 分？')}>+{n} 分</button>)}</div>}{active?.timedOut && <p>等待已到时限，请结束互动。</p>}{active && !active.stopped && <p>等待学生参与…</p>}{active?.results && <Data data={active.results} />}</>}
  {panel === 'score' && <><div className="actions"><label>分值<input type="number" min="-999" max="999" value={points} onChange={e => setPoints(Number(e.target.value))} /></label><button className="primary" disabled={busy || !mayWrite || !checked.length} onClick={() => void run('score',{students:checked,score:points},'确认给 ' + checked.length + ' 名学生记 ' + points + ' 分？').then(r => {if(r!==undefined)setChecked([]);})}>提交评分</button></div><div className="toolbar-students">{lesson.students.map(s => <label className="check" key={s.id}><input type="checkbox" checked={checked.includes(s.id)} onChange={e => setChecked(e.target.checked ? [...checked,s.id] : checked.filter(k => k!==s.id))} />{s.name}</label>)}</div></>}
  {panel === 'more' && <div className="actions"><button disabled={busy} onClick={() => setDetails(lesson.students.filter(s => s.online).map(s => s.name))}>在线名册</button><button disabled={busy || !mayWrite} onClick={() => void run('rank',{}).then(setDetails)}>排名</button>{permission(10) && <button disabled={busy} onClick={() => void run('tools',{}).then(r => setDetails({tools:r}))}>教学工具</button>}{permission(11) && <button disabled={busy || !mayWrite} onClick={() => void state('assistant',{active:!lesson.assistant},'切换吉仔助手状态？')}>{lesson.assistant?'关闭吉仔助手':'开启吉仔助手'}</button>}<button disabled={busy || !mayWrite} onClick={() => void run<{lesson:Lesson;analysis:unknown}>('analysis',{},'确认生成分析？').then(r=>{if(r){set(r.lesson);setDetails(r.analysis);}})}>生成课堂分析</button><button className="danger" disabled={busy || !mayWrite || Boolean(active)} onClick={() => void state('end',{},'确认下课？')}>下课</button></div>}
  {details !== undefined && (typeof details === 'object' && details && 'tools' in details ? <ul>{list(details.tools).map((t,i) => <li key={i}><a href={field(t,'url')} target="_blank" rel="noopener noreferrer">{field(t,'name')}</a></li>)}</ul> : <Data data={details} />)}
  </>}</div>}
  </div>;
}
