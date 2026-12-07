import { confirmDialog } from './dialog';
import { useCallback, useEffect, useState } from 'react';
import { asRow, Client, ClientError, describe, list, str } from './client';
import type { Row } from './client';

type Knowledge = { id: number; name: string; level: number; type: number; scoreList: { classId: number; score: number | string }[]; gradeScore: number | string };
type PushClass = { id: number; name: string; gradeName: string; type: number; selected: boolean };
type PushRow = { id: number; name: string; pushType: number; typeLabel: string; pushTime: string; done: number; total: number; canRemind: boolean; correctable: boolean; students: string[] };
type Student = { id: number; name: string; score: number | null; answered: number; wrong: number | null; half: number | null };
type Tab = 'create' | 'records';

const FAMILIES: [string, string][] = [['all', '全部来源'], ['101', '作业'], ['201', '考试'], ['301', '智能'], ['701', '讲义']];
const VERDICT: [number, string][] = [[1, '答对'], [2, '答错'], [3, '半对']];
const RESULT_LABEL: Record<number, string> = { 1: '答对', 2: '答错', 3: '半对' };
const GRADE_STATUS_LABEL: Record<number, string> = { 0: '未批改', 1: '已批改' };
const dateString = (days: number) => { const date = new Date(Date.now() - days * 86400000); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; };
const show = (value: unknown) => value === null || value === undefined || value === '' ? '--' : str(value);
const hasScore = (value: unknown) => value !== '' && value !== null && value !== undefined;
const familyOf = (pushType: number) => [101, 201, 301, 701].find(start => pushType >= start && pushType < start + 100) || 0;

// 网页 handleKnow：勾选级联到全部后代；父节点仅在后代全选时置为已选。
function parents(rows: Knowledge[], index: number) {
  const out: number[] = [];
  let level = rows[index].level - 1;
  for (let i = index - 1; i >= 0; i -= 1) {
    if (rows[i].level !== level) continue;
    out.push(i); level -= 1;
    if (level === 1) break;
  }
  return out;
}
function children(rows: Knowledge[], index: number) {
  const out: number[] = [];
  for (let i = index + 1; i < rows.length && rows[index].level < rows[i].level; i += 1) out.push(i);
  return out;
}
function Meter({ value, max, label }: { value: number; max: number; label: string }) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return <span className="meter" role="img" aria-label={`${label} ${value}`} title={`${label}：${value}`}><span className="meter-fill" style={{ width: (ratio * 100).toFixed(1) + '%' }} /></span>;
}

export function PushPanel({ client, initialTab, onExpired }: { client: Client; initialTab?: string; onExpired: () => void }) {
  const [tab, setTab] = useState<Tab>(initialTab === 'push-create' ? 'create' : 'records');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const request = useCallback(async <T,>(endpoint: string, input: Row = {}, write = ''): Promise<T | undefined> => {
    if (write && !await confirmDialog(write)) return;
    setBusy(true); setError(''); setNotice('');
    try { const result = await client.request<T>('workbench/' + endpoint, input, { confirmed: Boolean(write) }); if (write) setNotice('操作已提交。'); return result; }
    catch (requestError) { setError(describe(requestError)); if (requestError instanceof ClientError && requestError.status === 401) onExpired(); }
    finally { setBusy(false); }
  }, [client, onExpired]);

  // ---- 创建 ----
  const [options, setOptions] = useState<{ books: { id: number; name: string }[]; grades: { id: number; name: string }[]; stageId: number; currentBookId: number } | null>(null);
  const [bookId, setBookId] = useState(0), [gradeId, setGradeId] = useState(0);
  const [knowledge, setKnowledge] = useState<Knowledge[]>([]), [classes, setClasses] = useState<PushClass[]>([]), [checked, setChecked] = useState<Set<number>>(new Set()), [picked, setPicked] = useState<Set<number>>(new Set());
  const loadMatrix = useCallback(async (nextBook: number, nextGrade: number) => {
    if (!nextBook) return;
    const value = await request<{ knowledge: Knowledge[]; classes: PushClass[] }>('push-knowledge', { bookId: nextBook, gradeId: nextGrade });
    if (!value) return;
    const rows = list(value.knowledge) as Knowledge[], classRows = list(value.classes) as PushClass[];
    setKnowledge(rows); setClasses(classRows); setChecked(new Set()); setPicked(new Set(classRows.filter(cls => cls.selected).map(cls => cls.id)));
  }, [request]);
  useEffect(() => {
    if (tab !== 'create' || options) return;
    void (async () => {
      const value = await request<{ books: { id: number; name: string }[]; grades: { id: number; name: string }[]; stageId: number; currentBookId: number }>('push-options');
      if (!value) return;
      setOptions(value);
      const nextBook = value.currentBookId || value.books[0]?.id || 0, nextGrade = value.grades[0]?.id || 0;
      setBookId(nextBook); setGradeId(nextGrade);
      await loadMatrix(nextBook, nextGrade);
    })();
  }, [tab, options, request, loadMatrix]);
  const toggle = (index: number) => {
    const next = new Set(checked), on = !next.has(knowledge[index].id);
    const apply = (i: number, value: boolean) => { if (value) next.add(knowledge[i].id); else next.delete(knowledge[i].id); children(knowledge, i).forEach(child => apply(child, value)); };
    apply(index, on);
    for (const parent of parents(knowledge, index)) {
      if (on && children(knowledge, parent).every(child => next.has(knowledge[child].id))) next.add(knowledge[parent].id);
      if (!on) next.delete(knowledge[parent].id);
    }
    setChecked(next);
  };
  const pickedClasses = classes.filter(cls => picked.has(cls.id));
  const leaves = knowledge.filter(item => item.type === 1 && checked.has(item.id));
  const scored = leaves.some(item => item.scoreList.some(cell => pickedClasses.some(cls => cls.id === cell.classId) && hasScore(cell.score)));
  const reason = !pickedClasses.length ? '请至少选择一个推送班级' : !leaves.length ? '请至少勾选一个叶子知识点' : !scored ? '所选班级在这些知识点上暂无得分率，网页同样置灰' : '';
  const submit = async () => {
    const bookName = options?.books.find(book => book.id === bookId)?.name || bookId;
    const result = await request<{ submitted: boolean; readback: boolean; message: string }>('push-create', { bookId, gradeId, knowledgeIds: leaves.map(item => item.id), classIds: pickedClasses.map(cls => cls.id) }, `确认立即推送《${bookName}》${leaves.length} 个知识点给 ${pickedClasses.map(cls => cls.name).join('、')}？`);
    if (!result) return;
    setNotice(result.message || '推送已发送。');
    setTab('records');
    await loadHistory(1);
  };

  // ---- 记录 ----
  const [startDate, setStart] = useState(dateString(90)), [endDate, setEnd] = useState(dateString(0)), [pageNo, setPageNo] = useState(1);
  const [rows, setRows] = useState<PushRow[]>([]), [meta, setMeta] = useState<Row>({}), [family, setFamily] = useState('all'), [loaded, setLoaded] = useState(false);
  const scope = { startDate, endDate };
  const loadHistory = useCallback(async (nextPage: number) => {
    const value = await request<{ rows: PushRow[]; meta: Row }>('push-history', { ...scope, page: nextPage });
    if (!value) return;
    setRows(list(value.rows) as PushRow[]); setMeta(asRow(value.meta)); setPageNo(nextPage); setLoaded(true); setRow(null); setClassesOf([]); setStudents([]); setStudent(null); setQuestions([]); setGrade(null);
  }, [request, startDate, endDate]);
  useEffect(() => { if (tab === 'records') void loadHistory(1); }, [tab]);
  const [row, setRow] = useState<PushRow | null>(null), [mode, setMode] = useState<'result' | 'correction'>('result');
  const [classesOf, setClassesOf] = useState<{ id: number; name: string }[]>([]), [classId, setClassId] = useState(0);
  const [students, setStudents] = useState<Student[]>([]), [summary, setSummary] = useState<Row | null>(null), [student, setStudent] = useState<{ name: string; questions: Row[] } | null>(null);
  const [questions, setQuestions] = useState<Row[]>([]), [grade, setGrade] = useState<Row | null>(null), [current, setCurrent] = useState<Row | null>(null), [half, setHalf] = useState<{ id: number; score: string } | null>(null);
  const loadStudents = async (target: PushRow, nextClass: number) => {
    const value = await request<{ students: Student[]; summary: Row }>('push-result-students', { ...scope, id: target.id, classId: nextClass });
    if (!value) return;
    setStudents(list(value.students) as Student[]); setSummary(asRow(value.summary)); setStudent(null);
  };
  const openResults = async (target: PushRow) => {
    setRow(target); setMode('result'); setGrade(null); setQuestions([]); setStudent(null); setStudents([]);
    const value = await request<{ classes: { id: number; name: string }[] }>('push-result-classes', { ...scope, id: target.id });
    if (!value) return;
    const classRows = list(value.classes) as { id: number; name: string }[];
    setClassesOf(classRows);
    if (!classRows.length) { setError('该推送没有可查看的班级'); return; }
    setClassId(classRows[0].id);
    await loadStudents(target, classRows[0].id);
  };
  const openStudent = async (target: Student) => {
    if (!row) return;
    const value = await request<{ name: string; questions: Row[] }>('push-student', { ...scope, id: row.id, classId, studentId: target.id });
    if (value) setStudent({ name: value.name, questions: list(value.questions) });
  };
  const openCorrection = async (target: PushRow) => {
    setRow(target); setMode('correction'); setGrade(null); setCurrent(null); setStudent(null); setStudents([]);
    const value = await request<{ questions: Row[] }>('push-correction', { ...scope, id: target.id });
    if (value) setQuestions(list(value.questions));
  };
  const openQuestion = async (question: Row) => {
    if (!row) return;
    const ask = list(question.asks)[0];
    if (!ask) { setError('这道题没有可批改的小问'); return; }
    const value = await request<Row>('push-correction-question', { ...scope, id: row.id, qId: question.qId, askId: ask.askId, type: 0 });
    if (value) { setGrade(value); setCurrent(question); setHalf(null); }
  };
  const submitGrade = async (target: Row, verdict: number, score: number) => {
    if (!grade) return;
    const label = verdict === 3 ? `半对 ${score}${Number(grade.askScore) ? ' 分' : '%'}` : VERDICT.find(([value]) => value === verdict)?.[1];
    const result = await request<{ saved: boolean; readback: boolean; message: string }>('push-grade', { questionToken: grade.questionToken, studentId: target.id, result: verdict, score }, `确认把「${target.name}」第 ${show(grade.no)} 题判为${label}？`);
    if (!result) return;
    setNotice(result.message || '批改已保存。');
    if (current) await openQuestion(current);
  };
  const act = async (endpoint: 'push-remind' | 'push-delete', target: PushRow) => {
    const result = await request<Row>(endpoint, { ...scope, id: target.id }, endpoint === 'push-remind' ? `确认向「${target.name}」未交学生发送催交提醒？` : `确认删除推送「${target.name}」？删除后学生将无法查看本次推送。`);
    if (!result) return;
    setNotice(str(result.message) || (endpoint === 'push-remind' ? '催交提醒已发送。' : '推送已删除。'));
    await loadHistory(pageNo);
  };
  const visible = family === 'all' ? rows : rows.filter(item => familyOf(item.pushType) === Number(family));
  const maxScore = Math.max(0, ...students.map(item => Number(item.score) || 0));

  return <div className="stack">
    <section className="panel"><div className="between"><h2>智能推送</h2><nav className="tabs" aria-label="智能推送">{[['create', '创建推送'], ['records', '推送记录']].map(([key, label]) => <button key={key} className={tab === key ? 'selected' : ''} onClick={() => { setTab(key as Tab); setError(''); setNotice(''); }}>{label}</button>)}</nav></div>
      {error && <p role="alert" className="message error">{error}</p>}{notice && <p role="status" className="message">{notice}</p>}
      {tab === 'create' && <>
        <div className="form-row"><label>教材<select value={bookId} disabled={busy || !options} onChange={event => { const next = Number(event.target.value); setBookId(next); void loadMatrix(next, gradeId); }}>{options?.books.map(book => <option key={book.id} value={book.id}>{book.name}</option>)}</select></label>
          {options?.stageId === 3 && <label>年级<select value={gradeId} disabled={busy} onChange={event => { const next = Number(event.target.value); setGradeId(next); void loadMatrix(bookId, next); }}>{options.grades.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
          <button disabled={busy || !bookId} onClick={() => void loadMatrix(bookId, gradeId)}>刷新得分率</button></div>
        <div className="actions"><span>推送班级</span>{classes.map(cls => <label className="check" key={cls.id}><input type="checkbox" checked={picked.has(cls.id)} onChange={event => { const next = new Set(picked); if (event.target.checked) next.add(cls.id); else next.delete(cls.id); setPicked(next); }} />{cls.name}</label>)}</div>
        {knowledge.length ? <div className="scroll-table"><table><thead><tr><th scope="col">知识点</th>{classes.map(cls => <th scope="col" key={cls.id}>{cls.name}</th>)}<th scope="col">年级</th></tr></thead><tbody>{knowledge.map((item, index) => <tr key={item.id}>
          <th scope="row"><label className="check" style={{ paddingLeft: (item.level - 1) + 'rem' }}><input type="checkbox" checked={checked.has(item.id)} onChange={() => toggle(index)} />{item.name}</label></th>
          {classes.map(cls => { const cell = item.scoreList.find(entry => entry.classId === cls.id); return <td key={cls.id}>{hasScore(cell?.score) ? <><Meter value={Number(cell?.score) || 0} max={100} label={`${item.name} ${cls.name}`} />{str(cell?.score)}</> : '--'}</td>; })}
          <td>{show(item.gradeScore)}</td></tr>)}</tbody></table></div> : !busy && <p className="empty">该教材暂无知识点得分率。</p>}
        <div className="save-bar"><span>{reason || `将推送 ${leaves.length} 个叶子知识点给 ${pickedClasses.length} 个班级`}</span><button className="primary" disabled={busy || Boolean(reason)} onClick={() => void submit()}>立即推送</button></div>
      </>}
      {tab === 'records' && <>
        <div className="form-row"><label>开始日期<input type="date" value={startDate} onChange={event => setStart(event.target.value)} /></label><label>结束日期<input type="date" value={endDate} onChange={event => setEnd(event.target.value)} /></label>
          <label>来源（当前页）<select value={family} onChange={event => setFamily(event.target.value)}>{FAMILIES.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          <button className="primary" disabled={busy} onClick={() => void loadHistory(1)}>{busy ? '读取中…' : '查询'}</button></div>
        {loaded && (visible.length ? <div className="scroll-table"><table><thead><tr><th scope="col">推送时间</th><th scope="col">名称</th><th scope="col">类型</th><th scope="col">完成</th><th scope="col">接收班级</th><th scope="col">操作</th></tr></thead><tbody>{visible.map(item => <tr key={item.id}>
          <td>{item.pushTime || '--'}</td><th scope="row">{item.name}</th><td>{item.typeLabel}</td>
          <td>{item.done} / {item.total}</td><td>{item.students.join('、') || '--'}</td>
          <td><div className="actions"><button disabled={busy} onClick={() => void openResults(item)}>完成情况</button>{item.correctable && <button disabled={busy} onClick={() => void openCorrection(item)}>批改</button>}{item.canRemind && <button disabled={busy} onClick={() => void act('push-remind', item)}>催交</button>}<button className="danger" disabled={busy} onClick={() => void act('push-delete', item)}>删除</button></div></td></tr>)}</tbody></table></div> : <p className="empty">该时间范围内暂无推送记录。</p>)}
        {loaded && <div className="actions"><button disabled={busy || pageNo <= 1} onClick={() => void loadHistory(pageNo - 1)}>上一页</button><span>第 {pageNo} / {Math.max(1, Number(meta.numPages) || 1)} 页 · 共 {Number(meta.count) || 0} 条</span><button disabled={busy || pageNo >= (Number(meta.numPages) || 1)} onClick={() => void loadHistory(pageNo + 1)}>下一页</button></div>}
      </>}
    </section>
    {row && mode === 'result' && <section className="panel"><div className="between"><h2>完成情况 · {row.name}</h2><button onClick={() => setRow(null)}>关闭</button></div>
      <div className="form-row"><label>班级<select value={classId} disabled={busy || classesOf.length < 2} onChange={event => { const next = Number(event.target.value); setClassId(next); void loadStudents(row, next); }}>{classesOf.map(cls => <option key={cls.id} value={cls.id}>{cls.name}</option>)}</select></label>
        <span className="muted">学生 {show(summary?.total)} 人 · 已作答 {show(summary?.done)} 人</span><button disabled={busy || !classId} onClick={() => void loadStudents(row, classId)}>刷新</button></div>
      {students.length ? <div className="scroll-table"><table><thead><tr><th scope="col">姓名</th><th scope="col">分数</th><th scope="col">答题数</th><th scope="col">错题</th><th scope="col">半对</th><th scope="col">作答</th></tr></thead><tbody>{students.map(item => <tr key={item.id}>
        <th scope="row">{item.name}</th><td>{item.score === null ? '--' : <><Meter value={Number(item.score) || 0} max={maxScore} label={item.name + ' 分数'} />{str(item.score)}</>}</td><td>{item.answered}</td><td>{show(item.wrong)}</td><td>{show(item.half)}</td>
        <td><button disabled={busy || !item.id} onClick={() => void openStudent(item)}>查看作答</button></td></tr>)}</tbody></table></div> : !busy && <p className="empty">该班级暂无作答记录。</p>}
      {student && <div className="subpanel"><h3>{student.name} · 作答明细</h3>{student.questions.length ? student.questions.map((question, index) => <article className="subpanel" key={index}>
        <h3>第 {show(question.no)} 题 · {str(question.type)}</h3><p>{str(question.stem) || '（无题干文本）'}</p>
        {list(question.options).length > 0 && <ul className="tile-list">{list(question.options).map((option, optionIndex) => <li className="item" key={optionIndex}><span>{str(option.label)}. {str(option.content)}</span>{option.right === true && <span className="pill">正确答案</span>}</li>)}</ul>}
        {list(question.asks).map((ask, askIndex) => <div key={askIndex}><p>小问 {show(ask.no)}：{str(ask.content) || '--'}</p><p>作答：{str(ask.answer) || '--'}{Number(ask.images) > 0 ? `（图片作答 ${str(ask.images)} 张）` : ''}</p><p>参考答案：{str(ask.rightAnswer) || '--'}</p><p className="muted">判分：{RESULT_LABEL[Number(ask.result)] || '未判分'} · {GRADE_STATUS_LABEL[Number(ask.status)] || (Number(ask.status) > 0 ? '已批改' : '未批改')} · 得分率 {show(ask.rate)}</p>{str(ask.parse) && <p className="muted">解析：{str(ask.parse)}</p>}</div>)}
      </article>) : <p className="empty">没有作答明细。</p>}</div>}
    </section>}
    {row && mode === 'correction' && <section className="panel"><div className="between"><h2>批改 · {row.name}</h2><button onClick={() => setRow(null)}>关闭</button></div>
      {questions.length ? <ul className="tile-list">{questions.map((question, index) => <li className="item" key={index}><span>第 {show(question.no)} 题 · {str(question.type)}</span><div className="actions"><span className="muted">{list(question.asks).length} 个小问</span><button disabled={busy} onClick={() => void openQuestion(question)}>进入批改</button></div></li>)}</ul> : !busy && <p className="empty">没有可批改的题目。</p>}
      {grade && <div className="subpanel"><div className="between"><h3>第 {show(grade.no)} 题 · {str(grade.type)}</h3><button disabled={busy || !current} onClick={() => current && void openQuestion(current)}>刷新题目</button></div>
        <p>{str(grade.stem) || '（无题干文本）'}</p><p className="muted">参考答案：{str(grade.rightAnswer) || '--'} · 满分 {show(grade.askScore)}</p>
        {list(grade.students).length ? list(grade.students).map((target, index) => <article className="subpanel" key={index}><div className="between"><strong>{str(target.name)}</strong><span>{target.aiReview === true && <span className="pill">AI 待审</span>}{target.graded === true && <span className="pill live">已处理</span>}</span></div>
          <p>作答：{str(target.answer) || '--'}{Number(target.images) > 0 ? `（图片作答 ${str(target.images)} 张，未预览）` : ''}</p>
          {target.graded === true ? <p className="muted">已批改或已退回，不能重复批改。</p> : <div className="actions">{VERDICT.map(([value, label]) => <button key={value} disabled={busy} className={value === 1 ? 'primary' : ''} onClick={() => { if (value === 3) setHalf({ id: Number(target.id), score: '' }); else void submitGrade(target, value, 0); }}>{label}</button>)}</div>}
          {half && half.id === Number(target.id) && <div className="form-row"><label>{Number(grade.askScore) ? `半对分数（1～${Number(grade.askScore) - 1}）` : '半对正确率（1～99）'}<input type="number" min="1" max={Number(grade.askScore) ? Number(grade.askScore) - 1 : 99} value={half.score} onChange={event => setHalf({ ...half, score: event.target.value })} /></label><button className="primary" disabled={busy || !half.score} onClick={() => void submitGrade(target, 3, Number(half.score))}>确认半对</button><button onClick={() => setHalf(null)}>取消</button></div>}
        </article>) : <p className="empty">这道题没有学生作答。</p>}
      </div>}
    </section>}
  </div>;
}
