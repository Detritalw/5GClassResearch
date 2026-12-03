import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { asRow, Client, ClientError, describe, field, list, rowId, str } from './client';
import type { Choice, Row } from './client';
import { ClassSubject, Data } from './classroom-view';
import { AssistantView } from './assistant-view';

const configs: Record<string, [string, string, string?][]> = {
  roster: [['roster','我的班级'], ['school-roster','学校班级']],
  evaluation: [['evaluation','综合评价'],['moral','德育考评'],['moral-templates','考评模板'],['moral-praise','表扬与预警']],
  resources: [['handouts','讲义'],['resource-plaza','资源广场'],['resource-external','外部资源'],['paper-tasks','试卷解析']],
  exams: [['tasks','作业'],['exams','考试'],['current-exams','新版考务'],['current-exam-papers','组卷任务'],['current-exam-marking','阅卷任务'],['current-exam-venues','考场方案']],
  analysis: [['lessons','课堂分析'],['study-wrong','错题管理'],['study-options','历年学情选项'],['study-classes','学情班级']],
  push: [['push-history','推送记录']], ai: [['assistants','助手目录'],['plans','教案模板']], notices: [['notices','站内通知']], recorded: [['recordings','课堂录播']], settings: [['permissions','学校权限']], catalog: [['catalog','接口处置目录']],
};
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
function Sheet({ rows, render, select }: { rows: Row[]; render?: (r: Row) => ReactNode; select?: (r: Row) => ReactNode }) {
  if (!rows.length) return <p className="empty">暂无符合条件的记录。</p>;
  return <ul className="tile-list">{rows.map((r,i) => <li className="item" key={i}><div>{select?.(r)}{!select && <strong>{name(r) || '记录 ' + (i + 1)}</strong>}<div className="muted">{['status','score','update_time','date','class_name','tea_name','subject_name'].filter(k => scalar(r,k) && scalar(r,k) !== name(r)).map(k => scalar(r,k)).join(' · ')}</div></div><div className="actions">{render?.(r)}</div></li>)}</ul>;
}

export function Workbench({ page, client, classes, onExpired, onRefresh }: { page: string; client: Client; classes: Choice[]; onExpired: () => void; onRefresh: () => void }) {
  const [tab, setTab] = useState(configs[page]?.[0][0] || 'score-list');
  const [classId, setClassId] = useState(0), [subjectId, setSubjectId] = useState(0);
  const [startDate, setStart] = useState(page === 'push' ? dateString(90) : ''), [endDate, setEnd] = useState(page === 'push' ? dateString(0) : '');
  const [keyword, setKeyword] = useState(''), [type, setType] = useState('student'), [scope, setScope] = useState('public'), [kind, setKind] = useState(1);
  const [pageNo, setPageNo] = useState(1), [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false), [err, setErr] = useState(''), [notice, setNotice] = useState('');
  const [data, setData] = useState<unknown>(null), [detail, setDetail] = useState<unknown>(null), [detailRow, setDetailRow] = useState<Row | null>(null);
  const [selected, setSelected] = useState<number[]>([]), [delta, setDelta] = useState(1);
  const [edit, setEdit] = useState<'student'|'handout'|null>(null);
  const [form, setForm] = useState<Row>({});
  const params: Row = { classId, subjectId, startDate, endDate, keyword: tab === 'catalog' ? '' : keyword, type: page === 'score' || tab === 'evaluation' ? type : tab === 'notices' ? kind : tab === 'resource-plaza' ? (kind === 1 ? 2 : 1) : undefined, scope, page: pageNo };
  const request = async <T,>(endpoint: string, input: Row | Blob = {}, write = ''): Promise<T | undefined> => {
    if (write && !confirm(write)) return;
    setBusy(true); setErr(''); setNotice('');
    try { const result = await client.request<T>('workbench/' + endpoint, input, { confirmed: Boolean(write) }); if (write) setNotice('操作已提交。'); return result; }
    catch (e) { setErr(describe(e)); if (e instanceof ClientError && e.status === 401) onExpired(); }
    finally { setBusy(false); }
  };
  const clear = () => { setDetail(null); setDetailRow(null); setSelected([]); setEdit(null); };
  const load = async (n = 1, endpoint = tab) => {
    const result = await request(endpoint, { ...params, page: n });
    if (result !== undefined) { setData(result); setLoaded(true); setPageNo(n); clear(); }
  };
  useEffect(() => { if (['current-exams','handouts','push-history','assistants','notices','recordings','permissions','catalog'].includes(tab)) void load(); }, []);
  const change = (key: string) => { setTab(key); setData(null); setLoaded(false); setPageNo(1); setKind(1); setErr(''); clear(); };
  const rows = unpack(data, tab === 'evaluation' ? type + '_list' : undefined);
  const visible = ['catalog','score-list'].includes(tab) && keyword ? rows.filter(r => (name(r) + ' ' + field(r, 'url')).toLowerCase().includes(keyword.toLowerCase())) : rows;
  const meta = asRow(asRow(data).meta);
  const limit = Number(meta.numPages ?? asRow(data).totalPage ?? meta.num_pages ?? 0);
  const showDetail = async (r: Row) => {
    const endpoint = ({ 'score-list':'score-history', evaluation:'evaluation-detail', moral:'moral-detail', handouts:'handout-detail', 'current-exams':'current-exam-subjects', lessons:'lesson-detail', 'push-history':'push-result' } as Record<string,string>)[tab];
    setEdit(null); setDetailRow(r); setDetail(null);
    const selectedId = tab === 'handouts' ? Number(r.tea_handouts_id ?? r.id) : rowId(r);
    if (!endpoint || !selectedId) { setDetail(r); return; }
    const value = await request(endpoint, { ...params, id: selectedId });
    if (value !== undefined) setDetail(value);
  };
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget));
    const result = edit === 'student' ? await request('roster-add', { ...f, classId }, '确认添加该学生？') : await request('handout-save', { ...f, id: form.id, catalogId: form.catalog_id, classIds: new FormData(e.currentTarget).getAll('classIds').map(Number), keepResources: Boolean(form.id), resources: [] }, '确认保存讲义？');
    if (result !== undefined) await load(pageNo);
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
    {tab === 'notices' && rowId(r) > 0 && <button disabled={busy} onClick={() => void request('notice-read', { id: rowId(r), type: kind }, '标为已读？').then(v => { if (v !== undefined) void load(pageNo); })}>标为已读</button>}
    {tab === 'catalog' && r.executable === true && <button disabled={busy} onClick={() => { setDetailRow(r); void request('catalog-read', { id: r.id }).then(setDetail); }}>执行已核验查询</button>}
    {tab === 'recordings' && isLink(str(r.video_url)) && <a className="button" href={str(r.video_url)} target="_blank" rel="noopener noreferrer" onClick={() => void request('recording-view', { ...params, id: rowId(r) })}>播放</a>}
    {tab === 'recordings' && scope === 'mine' && r.canDelete === true && <button className="danger" disabled={busy} onClick={() => void request('recording-delete', { ...params, id: rowId(r) }, '确认永久删除该录播？').then(v => { if (v !== undefined) void load(pageNo); })}>删除</button>}
  </>;
  const bare = ['permissions','catalog','assistants','plans','study-classes','study-options','current-exam-marking'].includes(tab);
  const showFilters = !bare || tab === 'catalog';
  const title = sections.find(s => s[0] === page)?.[1] || '教师工作台';
  return <><div className="page-heading"><div><div className="eyebrow">TEACHER WORKSPACE</div><h1>{title}</h1></div></div>{err && <p role="alert" className="message error">{err}</p>}{notice && <p role="status" className="message">{notice}</p>}
    {(configs[page]?.length ?? 0) > 1 && <nav className="tabs" aria-label={title}>{configs[page].map(([key,label]) => <button className={tab === key ? 'selected' : ''} key={key} onClick={() => change(key)}>{label}</button>)}</nav>}
    {page === 'settings' && <section className="panel"><h2>账号资料</h2><form className="form-row" onSubmit={e => { e.preventDefault(); const name = new FormData(e.currentTarget).get('name'); void request('profile-name',{name},'确认修改姓名？').then(v => { if (v) onRefresh(); }); }}><label>姓名<input name="name" maxLength={5} required /></label><button disabled={busy}>保存姓名</button></form><form className="form-row" onSubmit={e => { e.preventDefault(); const target = e.currentTarget; const password = new FormData(target).get('password'); target.reset(); void request('profile-password',{password},'确认修改密码？'); }}><label>新密码<input name="password" type="password" autoComplete="new-password" minLength={6} maxLength={16} required /></label><button disabled={busy}>修改密码</button></form><form className="form-row" onSubmit={e => { e.preventDefault(); const file = new FormData(e.currentTarget).get('avatar'); if (file instanceof File && file.size) void request('profile-avatar', new Blob([file]), '确认上传并设置头像？'); }}><label>头像（PNG/JPEG，不超过 1 MB）<input name="avatar" type="file" accept="image/png,image/jpeg" required /></label><button disabled={busy}>更新头像</button></form><form className="form-row" onSubmit={e => { e.preventDefault(); const phrase = new FormData(e.currentTarget).get('phrase'); if (phrase === '注销账号') void request('profile-cancel',{phrase},'账号注销不可恢复，确认提交？').then(v => {if(v) onExpired();}); }}><label>输入“注销账号”<input name="phrase" required /></label><button className="danger" disabled={busy}>注销账号</button></form></section>}
    <section className="panel"><div className="between"><h2>{configs[page]?.find(s => s[0] === tab)?.[1] || '评分列表'}</h2><button disabled={busy || (['score-list','roster','evaluation','study-wrong'].includes(tab) && !classId) || (['score-list','study-wrong'].includes(tab) && !subjectId)} onClick={() => void load()}>{busy ? '加载中…' : '查询'}</button></div>
    {showFilters && <>{(withClass.has(tab) || tab === 'score-list') && <ClassSubject client={client} classes={classes} classId={classId} subjectId={subjectId} onClass={v => { setClassId(v); setLoaded(false); clear(); }} onSubject={v => { setSubjectId(v); setLoaded(false); clear(); }} />}
    <div className="form-row filter">{['score-list','evaluation','study-wrong','lessons','push-history','moral','paper-tasks'].includes(tab) && <><label>开始日期<input type="date" value={startDate} onChange={e => { setStart(e.target.value); clear(); setLoaded(false); }} /></label><label>结束日期<input type="date" value={endDate} onChange={e => { setEnd(e.target.value); clear(); setLoaded(false); }} /></label></>}
    {['score-list','evaluation'].includes(tab) && <label>对象<select value={type} onChange={e => { setType(e.target.value); clear(); setLoaded(false); }}><option value="student">学生</option><option value="group">小组</option></select></label>}
    {tab === 'recordings' && <label>录播范围<select value={scope} onChange={e => { setScope(e.target.value); setLoaded(false); }}><option value="public">公开课堂</option><option value="mine">我的录播</option></select></label>}
    {(tab === 'notices' || tab === 'resource-plaza') && <label>{tab === 'notices' ? '消息类型' : '资源类型'}<select value={kind} onChange={e => { setKind(Number(e.target.value)); setLoaded(false); }}><option value={1}>{tab === 'notices' ? '问题反馈' : '素材'}</option><option value={2}>{tab === 'notices' ? '答疑与批改' : '习题'}</option></select></label>}
    {['score-list','evaluation','catalog','recordings','paper-tasks','resource-plaza','resource-external','moral-templates','exams'].includes(tab) && <label>关键词<input type="search" value={keyword} onChange={e => { setKeyword(e.target.value); if (!['catalog','score-list'].includes(tab)) setLoaded(false); }} /></label>}</div></>}
    {tab === 'score-list' && loaded && <div className="actions"><label>分值<input type="number" min="-999" max="999" value={delta} onChange={e => setDelta(Number(e.target.value))} /></label><button className="primary" disabled={busy || !selected.length || !delta} onClick={() => void submitScore()}>提交评分（{selected.length}）</button></div>}
    {tab === 'roster' && classId > 0 && <button disabled={busy} onClick={() => { setEdit('student'); setForm({}); }}>添加学生</button>}
    {tab === 'handouts' && <button disabled={busy} onClick={() => { setEdit('handout'); setForm({}); }}>新建讲义</button>}
    {tab === 'notices' && loaded && <div className="actions"><span>未读 {str(asRow(data).unread)}</span><button disabled={busy} onClick={() => void request('notice-read', { all:true, type:kind }, '将本组消息全部标为已读？').then(v => { if (v !== undefined) void load(pageNo); })}>全部已读</button></div>}
    {tab === 'evaluation' && loaded && <div className="actions"><button disabled={busy} onClick={() => void exportEvaluation('summary')}>导出汇总</button><button disabled={busy} onClick={() => void exportEvaluation('current')}>导出当前列表</button></div>}
    {loaded && (rows.length || Array.isArray(data) || childLists.some(k => k in asRow(data)) ? <Sheet rows={visible} render={rowActions} select={tab === 'score-list' ? r => <label className="check"><input type={type === 'group' ? 'radio' : 'checkbox'} name={type === 'group' ? 'score-group' : undefined} checked={selected.includes(rowId(r))} onChange={e => setSelected(type === 'group' ? [rowId(r)] : e.target.checked ? [...selected, rowId(r)] : selected.filter(x => x !== rowId(r)))} />{name(r)}</label> : undefined} /> : <Data data={data} />)}
    {loaded && !bare && tab !== 'score-list' && <div className="actions"><button disabled={busy || pageNo <= 1} onClick={() => void load(pageNo-1)}>上一页</button><span>第 {pageNo} 页{limit > 0 ? ' / ' + limit : ''}</span><button disabled={busy || !rows.length || (limit > 0 && pageNo >= limit)} onClick={() => void load(pageNo+1)}>下一页</button></div>}
    {!loaded && !busy && <p className="empty">选择条件后查询。</p>}</section>
    {edit && <section className="panel"><div className="between"><h2>{edit === 'student' ? '添加学生' : form.id ? '编辑讲义' : '新建讲义'}</h2><button onClick={() => setEdit(null)}>关闭表单</button></div><form className="stack" onSubmit={save}><label>名称<input name="name" defaultValue={str(form.name)} required /></label>{edit === 'student' ? <label>学生账号<input name="username" required /></label> : <><label>上课时间<input type="date" name="startTime" defaultValue={str(form.start_time).slice(0,10)} required /></label><label>共享范围<select name="shareType" defaultValue={str(form.share_type) || '0'}><option value="0">不共享</option><option value="1">共享</option></select></label><div>适用班级{classes.map(c => <label className="check" key={c.id}><input type="checkbox" name="classIds" value={c.id} defaultChecked={list(form.class_list).some(r => Number(r.id) === c.id && Boolean(r.is_select))} />{c.name}</label>)}</div></>}<button className="primary" disabled={busy}>保存</button></form></section>}
    {detailRow && <section className="panel"><div className="between"><h2>{name(detailRow) || '记录详情'}</h2><button onClick={() => { setDetailRow(null); setDetail(null); }}>关闭详情</button></div>{tab === 'handouts' && detail != null && <div className="actions"><button onClick={() => { setForm({ ...asRow(detail), id: detailRow.tea_handouts_id ?? detailRow.id }); setEdit('handout'); }}>编辑</button><button disabled={busy} onClick={() => void request('handout-results',{id: detailRow.tea_handouts_id ?? detailRow.id}).then(setDetail)}>查看结果班级</button>{[['handout-recall','撤回讲义'],['handout-delete','删除讲义']].map(([endpoint,label]) => <button key={endpoint} className="danger" disabled={busy} onClick={() => void request(endpoint, {id: detailRow.tea_handouts_id ?? detailRow.id}, '确认' + label + '？').then(v => {if(v!==undefined)void load(pageNo);})}>{label}</button>)}</div>}
    {tab === 'evaluation' && <button disabled={busy || !detail} onClick={() => void exportEvaluation('detail')}>导出明细</button>}
    {tab === 'assistants' ? <AssistantView key={str(detailRow.id)} client={client} assistant={detailRow} onExpired={onExpired} /> : <Data data={detail} />}</section>}
  </>;
}
