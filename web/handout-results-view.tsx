import { useCallback, useEffect, useState } from 'react';
import { asRow, Client, ClientError, describe, field, list, str } from './client';
import type { Row } from './client';
import { toCsv } from './csv';
import { FileTypeIcon } from './icons';

type Table = { columns: string[]; rows: { label: string; cells: string[]; nested: Table | null }[] };
type Student = { id: number; name: string; score: number | null; answered: number; wrong: number | null };
type Attachment = { path: string; kind: string; preview: string };
type Ask = { no: unknown; content: string; answer: string; score: unknown; full: unknown; attachments: Attachment[]; fields: [string, string][] };
type Question = { no: unknown; stem: string; score: unknown; asks: Ask[]; attachments: Attachment[]; fields: [string, string][] };
type View = 'students' | 'detail' | 'questions' | 'knowledge' | 'rates';

const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
const tabs: [Exclude<View, 'detail'>, string][] = [['students', '学生'], ['questions', '逐题统计'], ['knowledge', '知识点统计'], ['rates', '得分率分布']];
const show = (value: unknown) => value === null || value === undefined || value === '' ? '--' : str(value);
const numeric = (value: string) => value !== '' && Number.isFinite(Number(value));

// One hue, one baseline: the bar carries magnitude, the printed figure carries the value.
function Meter({ value, max, label }: { value: number; max: number; label: string }) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return <span className="meter" role="img" aria-label={`${label} ${value}，上限 ${max}`} title={`${label}：${value}`}><span className="meter-fill" style={{ width: (ratio * 100).toFixed(1) + '%' }} /></span>;
}

function DataTable({ table }: { table: Table }) {
  const maxima = table.columns.map((_, index) => Math.max(0, ...table.rows.map(row => numeric(row.cells[index]) ? Number(row.cells[index]) : 0)));
  return <div className="scroll-table"><table><thead><tr><th scope="col">项目</th>{table.columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
    <tbody>{table.rows.map((row, index) => <tr key={index}>
      <th scope="row">{row.label || `第 ${index + 1} 项`}{row.nested && <details><summary>包含 {row.nested.rows.length} 道题</summary><DataTable table={row.nested} /></details>}</th>
      {row.cells.map((cell, column) => <td key={column}>{numeric(cell) ? <><Meter value={Number(cell)} max={maxima[column]} label={table.columns[column]} />{cell}</> : cell || '--'}</td>)}
    </tr>)}</tbody></table></div>;
}

function AttachmentList({ items, title }: { items: Attachment[]; title: string }) {
  if (!items.length) return null;
  return <div className="attachments">{items.map(item => IMAGE.has(item.kind)
    ? <figure key={item.path}><img src={item.preview} alt={`${title} ${item.path}`} loading="lazy" /><figcaption>{item.path} · <a href={item.preview} target="_blank" rel="noopener noreferrer">原图</a></figcaption></figure>
    : <p key={item.path} className="file-line"><FileTypeIcon compact name={item.path} ext={item.kind} /><a href={item.preview} target="_blank" rel="noopener noreferrer">打开附件 {item.path}{item.kind ? '（' + item.kind + '）' : ''}</a></p>)}</div>;
}

function FieldList({ fields }: { fields: [string, string][] }) {
  if (!fields.length) return null;
  return <details className="no-print"><summary>其它字段</summary><dl className="field-list">{fields.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value || '--'}</dd></div>)}</dl></details>;
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function HandoutResults({ client, handout, onClose, onExpired }: { client: Client; handout: Row; onClose: () => void; onExpired: () => void }) {
  const handoutId = Number(handout.tea_handouts_id ?? handout.id);
  const [classes, setClasses] = useState<{ id: number; name: string }[]>([]), [classId, setClassId] = useState(0);
  const [lessons, setLessons] = useState<Row[]>([]), [lessonId, setLessonId] = useState(0);
  const [students, setStudents] = useState<Student[]>([]), [summary, setSummary] = useState<Row | null>(null);
  const [view, setView] = useState<View>('students'), [table, setTable] = useState<Table | null>(null);
  const [detail, setDetail] = useState<{ student: Student; questions: Question[] } | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const request = useCallback(async <T,>(endpoint: string, input: Row = {}): Promise<T | undefined> => {
    setBusy(true); setError('');
    try { return await client.request<T>('workbench/' + endpoint, input); }
    catch (requestError) { setError(describe(requestError)); if (requestError instanceof ClientError && requestError.status === 401) onExpired(); }
    finally { setBusy(false); }
  }, [client, onExpired]);
  const loadStudents = useCallback(async (nextClass: number, nextLesson: number) => {
    const value = await request<{ students: Student[]; summary: Row }>('handout-result-students', { id: handoutId, classId: nextClass, lessonId: nextLesson });
    if (!value) return;
    setStudents(value.students); setSummary(asRow(value.summary)); setView('students'); setTable(null); setDetail(null);
  }, [request, handoutId]);
  const loadLessons = useCallback(async (nextClass: number) => {
    const value = await request<Row[]>('handout-result-lessons', { id: handoutId, classId: nextClass });
    if (!value) return;
    const rows = list(value);
    setLessons(rows);
    const first = Number(rows[0]?.lesson_id) || 0;
    setLessonId(first);
    await loadStudents(nextClass, first);
  }, [request, handoutId, loadStudents]);
  useEffect(() => {
    void (async () => {
      const value = await request<{ id: number; name: string }[]>('handout-result-classes', { id: handoutId });
      if (!value) return;
      const rows = list(value).map(row => ({ id: Number(row.id), name: str(row.name) }));
      setClasses(rows);
      if (!rows.length) { setError('该讲义还未发送到班级'); return; }
      setClassId(rows[0].id);
      await loadLessons(rows[0].id);
    })();
  }, [request, handoutId, loadLessons]);
  const openView = async (next: Exclude<View, 'detail'>) => {
    setView(next); setDetail(null);
    if (next === 'students') { setTable(null); return; }
    const value = await request<Table>('handout-result-' + next, { id: handoutId, classId, lessonId });
    if (value) setTable({ columns: list(value.columns).map(str), rows: list(value.rows).map(row => ({ label: str(row.label), cells: list(row.cells).map(str), nested: row.nested ? { columns: list(asRow(row.nested).columns).map(str), rows: list(asRow(row.nested).rows).map(nested => ({ label: str(nested.label), cells: list(nested.cells).map(str), nested: null })) } : null })) });
  };
  const openStudent = async (student: Student) => {
    const value = await request<{ questions: Question[] }>('handout-result-student', { id: handoutId, studentId: student.id, lessonId });
    if (value) { setDetail({ student, questions: list(value.questions) as Question[] }); setView('detail'); }
  };
  const className = classes.find(row => row.id === classId)?.name || '';
  const lessonName = str(lessons.find(row => Number(row.lesson_id) === lessonId)?.title) || '全部课次';
  const maxScore = Math.max(0, ...students.map(student => Number(student.score) || 0));
  const exportCsv = () => {
    const base = `讲义结果-${field(handout, 'name') || handoutId}-${className}-${lessonName}`;
    if (view === 'students') download(base + '-学生.csv', toCsv(['姓名', '分数', '答题数', '错题'], students.map(student => [student.name, student.score, student.answered, student.wrong])));
    else if (view === 'detail' && detail) download(base + '-' + detail.student.name + '-答题明细.csv', toCsv(['题号', '题干', '小问', '内容', '作答', '得分', '满分'], detail.questions.flatMap(question => question.asks.length ? question.asks.map(ask => [question.no, question.stem, ask.no, ask.content, ask.answer, ask.score, ask.full]) : [[question.no, question.stem, '', '', '', question.score, '']])));
    else if (table) download(base + '-' + (tabs.find(([key]) => key === view)?.[1] || '统计') + '.csv', toCsv(['项目', ...table.columns], table.rows.map(row => [row.label, ...row.cells])));
  };
  return <section className="panel handout-results">
    <div className="between"><div><h2>讲义结果 · {field(handout, 'name') || handoutId}</h2><p className="muted">按班级、课次、学生、题目、知识点和得分率逐层查看</p></div><button className="no-print" onClick={onClose}>关闭结果</button></div>
    <div className="form-row no-print"><label>班级<select value={classId} disabled={busy || !classes.length} onChange={event => { const next = Number(event.target.value); setClassId(next); void loadLessons(next); }}>{classes.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
      <label>课次<select value={lessonId} disabled={busy || lessons.length < 2} onChange={event => { const next = Number(event.target.value); setLessonId(next); void loadStudents(classId, next); }}>{lessons.map(row => <option key={str(row.lesson_id)} value={Number(row.lesson_id)}>{str(row.title) || '课次 ' + str(row.lesson_id)}</option>)}</select></label>
      <button disabled={busy || !classId} onClick={() => void loadStudents(classId, lessonId)}>刷新</button>
      <button disabled={busy || (view === 'students' ? !students.length : view === 'detail' ? !detail : !table)} onClick={exportCsv}>导出 CSV</button>
      <button disabled={busy || !classId} onClick={() => window.print()}>打印</button></div>
    <nav className="tabs no-print" aria-label="讲义结果视图">{tabs.map(([key, label]) => <button className={view === key || (view === 'detail' && key === 'students') ? 'selected' : ''} key={key} disabled={busy || !classId} onClick={() => void openView(key)}>{label}</button>)}</nav>
    {error && <p role="alert" className="message error">{error}</p>}
    {busy && <p role="status" className="muted">读取中…</p>}
    {view === 'students' && <>
      <div className="kpi-row"><div className="stat"><span>学生</span><strong>{str(summary?.total) || '0'}</strong></div><div className="stat"><span>已作答</span><strong>{str(summary?.done) || '0'}</strong></div><div className="stat"><span>平均分</span><strong>{show(summary?.average)}</strong></div></div>
      {students.length ? <div className="scroll-table"><table><thead><tr><th scope="col">姓名</th><th scope="col">分数</th><th scope="col">答题数</th><th scope="col">错题</th><th scope="col" className="no-print">明细</th></tr></thead><tbody>{students.map(student => <tr key={student.id}>
        <th scope="row">{student.name}</th>
        <td>{student.score === null ? '--' : <><Meter value={Number(student.score) || 0} max={maxScore} label={student.name + ' 分数'} />{str(student.score)}</>}</td>
        <td>{student.answered}</td><td>{show(student.wrong)}</td>
        <td className="no-print"><button disabled={busy || !student.id} onClick={() => void openStudent(student)}>查看答题</button></td></tr>)}</tbody></table></div> : !busy && <p className="empty">该班级暂无作答记录。</p>}
    </>}
    {view === 'detail' && detail && <>
      <div className="between"><h3>{detail.student.name} · 答题明细（{lessonName}）</h3><button className="no-print" disabled={busy} onClick={() => void openStudent(detail.student)}>刷新明细</button></div>
      {detail.questions.length ? detail.questions.map((question, index) => <article className="subpanel" key={index}>
        <h3>第 {show(question.no)} 题 · {question.stem || '（无题干文本）'}</h3>
        <p className="muted">得分 {show(question.score)}</p>
        {question.asks.length ? <div className="scroll-table"><table><thead><tr><th scope="col">小问</th><th scope="col">内容</th><th scope="col">作答</th><th scope="col">得分 / 满分</th></tr></thead><tbody>{question.asks.map((ask, askIndex) => <tr key={askIndex}><th scope="row">{show(ask.no)}</th><td>{ask.content || '--'}</td><td>{ask.answer || '--'}</td><td>{show(ask.score)} / {show(ask.full)}</td></tr>)}</tbody></table></div> : <p className="muted">未返回小问内容。</p>}
        <AttachmentList items={[...question.attachments, ...question.asks.flatMap(ask => ask.attachments)]} title={`第 ${show(question.no)} 题`} />
        <FieldList fields={[...question.fields, ...question.asks.flatMap((ask, askIndex) => ask.fields.map(([key, value]) => [`小问${askIndex + 1}.${key}`, value] as [string, string]))]} />
      </article>) : <p className="empty">没有题目明细。</p>}
    </>}
    {(view === 'questions' || view === 'knowledge' || view === 'rates') && (table ? (table.rows.length ? <DataTable table={table} /> : <p className="empty">暂无统计数据。</p>) : !busy && !error && <p className="empty">正在读取…</p>)}
  </section>;
}
