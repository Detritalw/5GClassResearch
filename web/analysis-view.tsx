import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { asRow, Client, ClientError, describe, field, list, rowId, str } from './client';
import type { Choice, Row } from './client';
import { ClassSubject, Data } from './classroom-view';

const tabs = [
  ['base', '基础数据'],
  ['participation', '参与度'],
  ['scores', '课堂得分'],
  ['questions', '试题正确率'],
] as const;
type Tab = typeof tabs[number][0];
type ScoreType = 1 | 2;

const title = (row: Row) => [field(row, 'grade_name'), field(row, 'class_name', 'cls_name'), field(row, 'subject_name'), field(row, 'tea_name')].filter(Boolean).join(' · ');
const rate = (value: unknown) => value === null || value === undefined || value === '' || Number.isNaN(Number(value)) ? '--' : String(value) + '%';
const lessonTime = (row: Row) => [field(row, 'lesson_start_time', 'lesson_date'), field(row, 'lesson_end_time')].filter(Boolean).join(' ~ ');
const rankId = (row: Row) => Number(row.id ?? row.stu_id ?? row.group_id ?? row.obj_id);

function Section({ heading, children }: { heading: string; children: ReactNode }) {
  return <section className="subpanel"><h3>{heading}</h3>{children}</section>;
}

function RankList({ rows, type, selected, onOpen }: { rows: Row[]; type: ScoreType; selected: number; onOpen: (row: Row) => void }) {
  if (!rows.length) return <p className="empty">{type === 1 ? '暂无学生评分。' : '暂无小组评分。'}</p>;
  return <ul className="tile-list">{rows.map((row, index) => <li className="item" key={rankId(row) || index}>
    <span>{index + 1}. {field(row, 'name', 'stu_name', 'group_name') || '对象 ' + rankId(row)}</span>
    <div className="actions"><strong>{str(row.score) || '0'} 分</strong><button disabled={!rankId(row)} onClick={() => onOpen(row)}>得分明细</button></div>
  </li>)}</ul>;
}

export function LessonAnalysis({ client, classes, onExpired }: { client: Client; classes: Choice[]; onExpired: () => void }) {
  const [classId, setClassId] = useState(0), [subjectId, setSubjectId] = useState(0);
  const [startDate, setStart] = useState(''), [endDate, setEnd] = useState('');
  const [pageNo, setPage] = useState(1), [result, setResult] = useState<{ rows: Row[]; meta: Row } | null>(null);
  const [selected, setSelected] = useState<Row | null>(null), [detail, setDetail] = useState<Row | null>(null);
  const [tab, setTab] = useState<Tab>('base'), [scoreType, setScoreType] = useState<ScoreType>(1);
  const [ranks, setRanks] = useState<Row[] | null>(null), [timeline, setTimeline] = useState<Row[] | null>(null);
  const [timelineTitle, setTimelineTitle] = useState('');
  const [tools, setTools] = useState<Row | null>(null), [raw, setRaw] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const request = async <T,>(endpoint: string, input: Row = {}): Promise<T | undefined> => {
    setBusy(true); setError('');
    try { return await client.request<T>('workbench/' + endpoint, input); }
    catch (syncError) { setError(describe(syncError)); if (syncError instanceof ClientError && syncError.status === 401) onExpired(); }
    finally { setBusy(false); }
  };
  const query = async (nextPage = 1) => {
    const value = await request<{ rows: Row[]; meta: Row }>('lessons', { classId, subjectId, startDate, endDate, page: nextPage });
    if (!value) return;
    setResult(value); setPage(nextPage); setSelected(null); setDetail(null); setRanks(null); setTimeline(null); setTools(null); setRaw(false);
  };
  const open = async (row: Row) => {
    const id = rowId(row);
    if (!id) { setError('课堂分析记录缺少有效 ID'); return; }
    const value = await request<Row>('lesson-detail', { id });
    if (!value) return;
    setSelected(row); setDetail(value); setTab('base'); setRanks(null); setTimeline(null); setTools(null); setRaw(false);
  };
  useEffect(() => { setRanks(null); setTimeline(null); }, [scoreType, selected && rowId(selected)]);
  const base = asRow(detail?.base);
  const ids = {
    classId: Number(base.class_id ?? selected?.class_id),
    subjectId: Number(base.subject_id ?? selected?.subject_id),
    lessonId: Number(base.lesson_id ?? selected?.lesson_id),
  };
  const loadRanks = async () => {
    if (!ids.classId || !ids.lessonId) { setError('课堂详情缺少班级或课堂 ID'); return; }
    const value = await request<Row[]>('lesson-ranks', { ...ids, type: scoreType });
    if (value !== undefined) setRanks(list(value));
  };
  const openTimeline = async (row: Row) => {
    const objectId = rankId(row);
    if (!objectId) { setError('评分对象缺少有效 ID'); return; }
    const value = await request<Row[]>('lesson-score-detail', { lessonId: ids.lessonId, objectId, type: scoreType });
    if (value !== undefined) { setTimeline(list(value)); setTimelineTitle(field(row, 'name', 'stu_name', 'group_name')); }
  };
  const loadTools = async () => {
    const value = await request<Row>('lesson-tool-use', { id: rowId(selected || {}) });
    if (value !== undefined) setTools(value);
  };
  const meta = asRow(result?.meta), pages = Math.max(1, Number(meta.numPages) || 1);
  return <div className="stack">
    <section className="panel"><div className="between"><h2>课堂分析</h2><button className="primary" disabled={busy} onClick={() => void query(1)}>{busy ? '读取中…' : '查询'}</button></div>
      <ClassSubject client={client} classes={classes} classId={classId} subjectId={subjectId} onClass={value => { setClassId(value); setSubjectId(0); setResult(null); setSelected(null); }} onSubject={setSubjectId} />
      <div className="form-row"><label>开始日期<input type="date" value={startDate} onChange={event => setStart(event.target.value)} /></label><label>结束日期<input type="date" value={endDate} onChange={event => setEnd(event.target.value)} /></label></div>
      {error && <p role="alert" className="message error">{error}</p>}
      {result && <><ul className="tile-list">{result.rows.map((row, index) => <li key={rowId(row) || index}><button className="tile" disabled={busy || !rowId(row)} onClick={() => void open(row)}><strong>{title(row) || '课堂 ' + rowId(row)}</strong><small>{field(row, 'lesson_type_name') || '课堂类型未知'} · {lessonTime(row) || '授课时间未知'} · 在线 {str(row.online_stu_num) || '-'} / {str(row.stu_num) || '-'}</small><small>参与 {rate(row.participation_score)} · 正确 {rate(row.question_rate)} · 掌握 {rate(row.knowledge_rate)}</small></button></li>)}</ul>{!result.rows.length && <p className="empty">暂无符合条件的课堂分析。</p>}<div className="actions"><button disabled={busy || pageNo <= 1} onClick={() => void query(pageNo - 1)}>上一页</button><span>第 {pageNo} / {pages} 页</span><button disabled={busy || pageNo >= pages} onClick={() => void query(pageNo + 1)}>下一页</button></div></>}
    </section>
    {selected && detail && <section className="panel"><div className="between"><h2>{title(selected) || '课堂分析报告'}</h2><button onClick={() => { setSelected(null); setDetail(null); }}>关闭报告</button></div>
      <nav className="tabs" aria-label="课堂分析内容">{tabs.map(([key, label]) => <button className={tab === key ? 'selected' : ''} key={key} onClick={() => setTab(key)}>{label}</button>)}<button onClick={() => setRaw(value => !value)}>{raw ? '查看摘要' : '原始字段'}</button></nav>
      {raw ? <Data data={detail.raw} /> : tab === 'base' ? <Section heading="课堂概览">
        <p>教师 {field(base, 'tea_name') || '-'} · {field(base, 'lesson_type_name') || '课堂类型未知'}</p>
        <p>{lessonTime(base) || '授课时间未知'} · 在线 {str(base.online_stu_num) || '-'} / {str(base.stu_num) || '-'}</p>
        <p>课堂参与度 <strong>{rate(base.participation_score)}</strong> · 试题正确率 <strong>{rate(base.question_rate)}</strong> · 知识点掌握率 <strong>{rate(base.knowledge_rate)}</strong></p>
        <p>关联讲义 {list(base.handout_info).length} 份</p>
      </Section> : <Section heading={tabs.find(([key]) => key === tab)?.[1] || ''}>
        {tab === 'participation' && <Data data={detail.participation || []} />}
        {tab === 'scores' && <><div className="actions"><button className={scoreType === 1 ? 'selected' : ''} disabled={busy} onClick={() => { setScoreType(1); setRanks(null); setTimeline(null); }}>学生</button><button className={scoreType === 2 ? 'selected' : ''} disabled={busy} onClick={() => { setScoreType(2); setRanks(null); setTimeline(null); }}>小组</button><button disabled={busy} onClick={() => void loadRanks()}>读取评分排行</button></div>{ranks && <RankList rows={ranks} type={scoreType} selected={0} onOpen={row => void openTimeline(row)} />}{timeline && <Section heading={timelineTitle + ' · 得分明细'}><ul className="tile-list">{timeline.map((row, index) => <li className="item" key={index}><span>{field(row, 'time')} · {field(row, 'name')}</span><strong>{Number(row.value) >= 0 ? '+' : ''}{str(row.value)}</strong></li>)}</ul>{!timeline.length && <p className="empty">暂无得分明细。</p>}</Section>}</>}
        {tab === 'questions' && <Data data={detail.questions || []} />}
      </Section>}
      <div className="actions"><button disabled={busy} onClick={() => void loadTools()}>工具使用统计</button></div>
      {tools && <Section heading="课堂工具使用"><p>共使用 {str(tools.allTimes) || '0'} 次。</p><ul className="tile-list">{list(tools.tools).map((tool, index) => <li className="item" key={index}><span>{field(tool, 'name') || '课堂工具'}</span><strong>{str(tool.num) || '0'} 次</strong></li>)}</ul>{!list(tools.tools).length && <p className="empty">暂无工具使用记录。</p>}</Section>}
    </section>}
  </div>;
}
