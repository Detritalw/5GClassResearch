import { confirmDialog } from './dialog';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { asRow, ClientError, describe, list, str } from './client';
import type { Client, Choice, Row } from './client';

type DateRow = Row & { selected?: boolean; date?: string; start?: string; end?: string };

function day(value?: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value! : '';
}

function time(value?: string) {
  return /^\d{2}:\d{2}$/.test(value || '') ? value! : '';
}

export function CurrentExamPanel({ client, classes, onExpired }: { client: Client; classes: Choice[]; onExpired: () => void }) {
  const [view, setView] = useState<'exams' | 'papers' | 'marking'>('exams');
  return <div className="stack current-exam-panel">
    <nav className="exam-main-tabs tabs" aria-label="考务功能">
      <button className={view === 'exams' ? 'selected' : ''} onClick={() => setView('exams')}>考试与排期</button>
      <button className={view === 'papers' ? 'selected' : ''} onClick={() => setView('papers')}>本人组卷</button>
      <button className={view === 'marking' ? 'selected' : ''} onClick={() => setView('marking')}>本人阅卷</button>
    </nav>
    {view === 'exams' ? <ExamOverview client={client} classes={classes} onExpired={onExpired} /> : view === 'papers' ? <PaperTasks client={client} onExpired={onExpired} /> : <MarkingTasks client={client} onExpired={onExpired} />}
  </div>;
}

function ExamOverview({ client, classes, onExpired }: { client: Client; classes: Choice[]; onExpired: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [options, setOptions] = useState<Row | null>(null), [exams, setExams] = useState<Row[]>([]), [selected, setSelected] = useState<Row | null>(null);
  const [subjects, setSubjects] = useState<Row[]>([]), [schedule, setSchedule] = useState<Record<string, DateRow>>({});
  const [page, setPage] = useState(1), [total, setTotal] = useState(1);
  const run = async <T,>(work: () => Promise<T>) => {
    setBusy(true); setError(''); setNotice('');
    try { return await work(); }
    catch (reason) {
      if (reason instanceof ClientError && reason.status === 401) onExpired();
      setError(describe(reason));
      return undefined;
    } finally { setBusy(false); }
  };
  const loadList = async (nextPage = page) => run(async () => {
    const result = await client.request<Row>('exam/current-exam-list', { page: nextPage }, { confirmed: false });
    setExams(list(result.rows)); setPage(Number(result.page) || nextPage); setTotal(Number(result.totalPage) || 1);
    setSelected(null); setSubjects([]); setSchedule({});
  });
  const loadOptions = async () => run(async () => setOptions(asRow(await client.request('exam/current-exam-options'))));
  const openExam = async (exam: Row) => run(async () => {
    const value = await client.request<Row[]>('exam/current-exam-subjects', { id: Number(exam.id) });
    const rows = list(value);
    setSelected(exam); setSubjects(rows);
    setSchedule(Object.fromEntries(rows.map(row => [String(row.id), {
      subjectId: Number(row.id), examId: Number(exam.id),
      date: day(str(row.startTime)).slice(0, 10), start: time(str(row.startTime).slice(11, 16)), end: time(str(row.endTime).slice(11, 16)),
    }])));
  });
  useEffect(() => { void loadList(1); void loadOptions(); }, []);

  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!options) { setError('考试创建选项尚未加载'); return; }
    const form = new FormData(event.currentTarget);
    const body = {
      source: str(options.source), name: str(form.get('name')), gradeId: Number(form.get('gradeId')),
      type: str(form.get('type')), subjectIds: form.getAll('subjectIds').map(Number),
      startDate: str(form.get('startDate')), endDate: str(form.get('endDate')),
    };
    const grade = list(options.grades).find(row => Number(row.id) === body.gradeId);
    const type = list(options.types).find(row => row.id === body.type);
    const subjects = list(options.subjects).filter(row => body.subjectIds.includes(Number(row.id)));
    if (!await confirmDialog(`创建考试“${body.name}”？\n年级：${str(grade?.name)}\n类型：${str(type?.name)}\n科目：${subjects.map(row => str(row.name)).join('、')}\n日期：${body.startDate} 至 ${body.endDate}`)) return;
    const result = await run(() => client.request('exam/current-exam-create', body, { confirmed: true }));
    if (result !== undefined) { setNotice('考试已创建，正在刷新列表。'); await loadList(1); }
  };

  const saveSchedule = async () => {
    if (!selected) return;
    const rows = subjects.flatMap(subject => {
      const value = schedule[String(subject.id)] || {};
      return value.date || value.start || value.end ? [{ subjectId: Number(subject.id), date: value.date || '', start: value.start || '', end: value.end || '' }] : [];
    });
    if (!rows.length) { setError('请至少完整填写一个科目的考试日期和起止时间'); return; }
    if (rows.some(row => !day(row.date) || !time(row.start) || !time(row.end))) { setError('已填写的科目必须同时包含日期、开始时间和结束时间'); return; }
    if (!await confirmDialog(`保存“${str(selected.name)}”的考试排期？\n` + rows.map(row => `${str(subjects.find(subject => Number(subject.id) === row.subjectId)?.name)}：${row.date} ${row.start}-${row.end}`).join('\n'))) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await client.request('exam/current-exam-schedule', { id: Number(selected.id), rows }, { confirmed: true });
      try {
        const value = await client.request<Row[]>('exam/current-exam-subjects', { id: Number(selected.id) });
        setSubjects(list(value));
        setNotice('考试排期已保存，并完成科目回读。');
      } catch (reason) {
        setNotice('排期写入已成功，但科目回读失败。请刷新后手动核对，不要重复保存。' + describe(reason));
      }
    } catch (reason) {
      if (reason instanceof ClientError && reason.status === 401) onExpired();
      setError(describe(reason));
    } finally { setBusy(false); }
  };

  return <div className="stack">
    {(error || notice) && <p className={'message ' + (error ? 'error' : '')} role={error ? 'alert' : 'status'}>{error || notice}</p>}
    <section className="panel"><div className="between"><h2>新版考务</h2><button disabled={busy} onClick={() => void loadList(1)}>刷新考试</button></div>
      <p className="muted">选择考试后查看科目并设置逐科排期。创建和排期都会先展示范围，再提交并回读。</p>
      {exams.map(exam => <article className={'exam-card' + (Number(selected?.id) === Number(exam.id) ? ' selected' : '')} key={str(exam.id)}>
        <div><strong>{str(exam.name)}</strong><p>{str(exam.grade)} · {str(exam.type)} · {str(exam.start)} 至 {str(exam.end)}</p><p>{list(exam.subjects).map(str).join('、') || '暂无科目'}</p></div>
        <button disabled={busy} onClick={() => void openExam(exam)}>查看科目与排期</button>
      </article>)}
      {!exams.length && <p className="empty">当前学段暂无考试。</p>}
      <div className="actions"><button disabled={busy || page <= 1} onClick={() => void loadList(page - 1)}>上一页</button><span>第 {page} / {total} 页</span><button disabled={busy || page >= total} onClick={() => void loadList(page + 1)}>下一页</button></div>
    </section>
    {selected && <section className="panel"><div className="between"><h2>{str(selected.name)} · 科目排期</h2><span>{subjects.length} 个科目</span></div>
      <div className="exam-schedule-grid">{subjects.map(subject => { const value = schedule[String(subject.id)] || {}; return <div className="subpanel" key={str(subject.id)}><strong>{str(subject.name)}</strong><small>{str(subject.paperStatus)} · {str(subject.venue) || '未关联考场'}</small><div className="form-row">
        <label>日期<input type="date" value={value.date || ''} min={str(selected.start)} max={str(selected.end)} onChange={event => setSchedule({ ...schedule, [String(subject.id)]: { ...value, date: event.target.value } })} /></label>
        <label>开始<input type="time" value={value.start || ''} onChange={event => setSchedule({ ...schedule, [String(subject.id)]: { ...value, start: event.target.value } })} /></label>
        <label>结束<input type="time" value={value.end || ''} onChange={event => setSchedule({ ...schedule, [String(subject.id)]: { ...value, end: event.target.value } })} /></label>
      </div></div>; })}</div>
      <button className="primary" disabled={busy || !subjects.length} onClick={() => void saveSchedule()}>确认并保存排期</button>
    </section>}
    <section className="panel"><div className="between"><h2>创建考试</h2><button disabled={busy} onClick={() => void loadOptions()}>刷新选项</button></div>
      {options && <form className="exam-create-form" onSubmit={event => void create(event)}>
        <label>考试名称<input name="name" maxLength={100} required /></label>
        <label>年级<select name="gradeId" required defaultValue=""><option value="">请选择</option>{list(options.grades).map(row => <option key={str(row.id)} value={Number(row.id)}>{str(row.name)}</option>)}</select></label>
        <label>考试类型<select name="type" required defaultValue="">{list(options.types).map(row => <option key={str(row.id)} value={str(row.id)}>{str(row.name)}</option>)}</select></label>
        <label>开始日期<input name="startDate" type="date" required /></label><label>结束日期<input name="endDate" type="date" required /></label>
        <fieldset><legend>考试科目</legend>{list(options.subjects).map(row => <label className="check" key={str(row.id)}><input name="subjectIds" type="checkbox" value={Number(row.id)} />{str(row.name)}</label>)}</fieldset>
        <button className="primary" disabled={busy || !classes.length}>创建并回读考试</button>
      </form>}
    </section>
  </div>;
}

type ExamRun = <T>(work: () => Promise<T>) => Promise<T | undefined>;
function useExamRun(client: Client, onExpired: () => void) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const run: ExamRun = async work => {
    setBusy(true); setError(''); setNotice('');
    try { return await work(); }
    catch (reason) {
      if (reason instanceof ClientError && reason.status === 401) onExpired();
      setError(describe(reason));
      return undefined;
    } finally { setBusy(false); }
  };
  return { busy, error, notice, setError, setNotice, setBusy, run };
}

function PaperTasks({ client, onExpired }: { client: Client; onExpired: () => void }) {
  const state = useExamRun(client, onExpired);
  const [rows, setRows] = useState<Row[]>([]), [page, setPage] = useState(1), [total, setTotal] = useState(1);
  const [selected, setSelected] = useState<Row | null>(null), [mode, setMode] = useState<'preview' | 'edit' | 'sheet' | 'finish' | null>(null);
  const [lines, setLines] = useState<string[]>([]), [editor, setEditor] = useState<Row | null>(null), [draft, setDraft] = useState<Row | null>(null);
  const [settings, setSettings] = useState<Row>({}), [areas, setAreas] = useState<Row[]>([]), [pages, setPages] = useState(0);
  const [books, setBooks] = useState<Row[]>([]), [bookId, setBookId] = useState(0), [chapters, setChapters] = useState<Row[]>([]), [chapterIds, setChapterIds] = useState<number[]>([]);
  const load = async (nextPage = page) => state.run(async () => {
    const result = await client.request<Row>('exam/current-exam-paper-list', { page: nextPage }, { confirmed: false });
    setRows(list(result.rows)); setPage(Number(result.page) || nextPage); setTotal(Number(result.totalPage) || 1);
    setSelected(null); setMode(null); setLines([]); setEditor(null); setDraft(null);
  });
  useEffect(() => { void load(1); }, []);
  const select = (paper: Row) => { setSelected(paper); setMode(null); setLines([]); setEditor(null); setDraft(null); };
  const openPreview = async (kind: 'paper-preview' | 'paper-sheet') => {
    if (!selected) return;
    await state.run(async () => {
      const result = await client.request<Row>('exam/current-exam-paper-view', { token: str(selected.token), kind }, { confirmed: false });
      setLines(list(result.rows).map(str)); setMode(kind === 'paper-preview' ? 'preview' : null);
      if (kind === 'paper-sheet') setLines(list(result.rows).map(str));
    });
  };
  const openEditor = async () => {
    if (!selected) return;
    await state.run(async () => {
      const result = await client.request<Row>('exam/current-exam-paper-editor-load', { token: str(selected.token) }, { confirmed: false });
      const loaded = asRow(asRow(result.editor).draft);
      setEditor(asRow(result.editor)); setDraft(loaded); setMode('edit');
    });
  };
  const openSheet = async () => {
    if (!selected) return;
    await state.run(async () => {
      const result = await client.request<Row>('exam/current-exam-paper-sheet-load', { token: str(selected.token) }, { confirmed: false });
      setSettings(asRow(result.settings)); setAreas(list(result.areas)); setPages(Number(result.pages) || 0); setMode('sheet');
    });
  };
  const openFinish = async () => {
    if (!selected) return;
    await state.run(async () => {
      const result = await client.request<Row>('exam/current-exam-paper-finish-options', { token: str(selected.token) }, { confirmed: false });
      setBooks(list(result.books)); setBookId(0); setChapters([]); setChapterIds([]); setMode('finish');
    });
  };
  const loadChapters = async (id: number) => {
    setBookId(id); setChapters([]); setChapterIds([]);
    if (!selected || !id) return;
    await state.run(async () => {
      const result = await client.request<Row>('exam/current-exam-paper-finish-chapters', { token: str(selected.token), bookId: id }, { confirmed: false });
      setChapters(list(result.chapters));
    });
  };
  const saveEditor = async () => {
    if (!selected || !draft) return;
    const text = asRow(draft.text), groupRows = list(draft.groups);
    if (!str(text.title).trim()) { state.setError('请填写试卷标题'); return; }
    if (!await confirmDialog(`保存试卷“${str(text.title)}”？\n将重读试卷版本，变化时不会写入。`)) return;
    const result = await state.run(() => client.request<Row>('exam/current-exam-paper-editor-save', {
      token: str(selected.token), text,
      template: Array.isArray(draft.template) ? draft.template : [], sort: str(draft.sort),
      groups: groupRows.map((group, index) => ({ index, title: str(group.title), order: list(group.items).map((_, order) => order) })),
    }, { confirmed: true }));
    if (!result) return;
    const fresh = asRow(asRow(result.editor).draft);
    if (Object.keys(fresh).length) setDraft(fresh);
    state.setNotice(str(result.message) || '试卷已保存并回读。');
  };
  const saveSheet = async () => {
    if (!selected) return;
    if (!await confirmDialog(`保存答题卡“${str(settings.title)}”？\n纸张：${str(settings.paper)} · ${str(settings.paper) === 'A3' ? str(settings.columns) + ' 栏' : '1 栏'}\n考号：${str(settings.identity)} · ${str(settings.digits)} 位\n系统将重新生成完整坐标并回读。`)) return;
    const result = await state.run(() => client.request<Row>('exam/current-exam-paper-sheet-save', { token: str(selected.token), settings }, { confirmed: true }));
    if (result) { setSettings(asRow(result.settings)); setAreas(list(result.areas)); setPages(Number(result.pages) || 0); state.setNotice('答题卡已保存并回读。'); }
  };
  const finish = async () => {
    if (!selected || !bookId || !chapterIds.length) { state.setError('请选择教材和至少一个章节'); return; }
    const names = chapters.filter(row => chapterIds.includes(Number(row.id))).map(row => str(row.name)).join('、');
    if (!await confirmDialog(`完成组卷“${str(selected.name)}”？\n教材：${str(books.find(book => Number(book.id) === bookId)?.name)}\n章节：${names}\n完成后将继续回读任务状态。`)) return;
    const result = await state.run(() => client.request<Row>('exam/current-exam-paper-finish', { token: str(selected.token), bookId, chapterIds }, { confirmed: true }));
    if (result) { state.setNotice(str(result.message) || '已完成组卷并回读任务状态。'); await load(1); }
  };
  const text = asRow(draft?.text), template = Array.isArray(draft?.template) ? draft.template.map(str) : [];
  const templateLabels = ['主标题', '副标题', '装订线', '保密标记', '试卷信息栏', '考生输入栏', '誊分栏', '注意事项', '大题及注释', '大题评分区'];
  return <div className="paper-task-panel">
    {(state.error || state.notice) && <p className={'message ' + (state.error ? 'error' : '')} role={state.error ? 'alert' : 'status'}>{state.error || state.notice}</p>}
    <section className="panel"><div className="between"><div><h2>本人组卷任务</h2><p className="muted">查看试卷、编辑版式和题组、生成答题卡或完成组卷。</p></div><button disabled={state.busy} onClick={() => void load(page)}>刷新任务</button></div>
      <div className="paper-task-grid">{rows.map(row => <article className={'exam-card' + (selected?.token === row.token ? ' selected' : '')} key={str(row.token)} onClick={() => select(row)}>
        <div><strong>{str(row.name)}</strong><p>{str(row.grade)} · {str(row.subject)}</p><p><span className="pill">{str(row.status) || '未保存'}</span>{row.paperId ? ' 试卷 ' + str(row.paperId) : ' 尚无试卷'}</p><small>{str(row.assignedBy)} · {str(row.savedAt) || str(row.assignedAt)}</small></div>
        <div className="actions"><button disabled={!row.paperId || state.busy} onClick={event => { event.stopPropagation(); select(row); setTimeout(() => void openPreview('paper-preview'), 0); }}>预览</button><button disabled={!row.paperId || state.busy} onClick={event => { event.stopPropagation(); select(row); setTimeout(() => void openEditor(), 0); }}>编辑试卷</button><button disabled={!row.paperId || state.busy} onClick={event => { event.stopPropagation(); select(row); setTimeout(() => void openSheet(), 0); }}>答题卡</button><button disabled={!row.paperId || row.status !== 'papering' || state.busy} onClick={event => { event.stopPropagation(); select(row); setTimeout(() => void openFinish(), 0); }}>完成组卷</button></div>
      </article>)}</div>{!rows.length && <p className="empty">暂无本人组卷任务。</p>}
      <div className="actions"><button disabled={state.busy || page <= 1} onClick={() => void load(page - 1)}>上一页</button><span>第 {page} / {total} 页</span><button disabled={state.busy || page >= total} onClick={() => void load(page + 1)}>下一页</button></div>
    </section>
    {mode === 'preview' && <section className="panel"><div className="between"><h2>{str(selected?.name)} · 试卷预览</h2><button onClick={() => setMode(null)}>关闭预览</button></div><div className="paper-preview-lines">{lines.map((line, index) => <p key={index}>{line}</p>)}</div></section>}
    {mode === 'edit' && draft && <section className="panel paper-editor"><div className="between"><div><h2>{str(text.title) || '编辑试卷'}</h2><p className="muted">由服务端版本重新读取，写入后回读。</p></div><button onClick={() => setMode(null)}>关闭编辑器</button></div>
      <div className="editor-grid"><label>试卷标题<input value={str(text.title)} onChange={event => setDraft({ ...draft, text: { ...text, title: event.target.value } })} /></label><label>副标题<input value={str(text.subtitle)} onChange={event => setDraft({ ...draft, text: { ...text, subtitle: event.target.value } })} /></label><label>考生输入栏<input value={str(text.studentInfo)} onChange={event => setDraft({ ...draft, text: { ...text, studentInfo: event.target.value } })} /></label><label>题组排序<select value={str(draft.sort)} onChange={event => setDraft({ ...draft, sort: event.target.value })}><option>由易到难</option><option>由难到易</option><option>自定义</option></select></label></div>
      <label>注意事项<textarea value={str(text.notice)} onChange={event => setDraft({ ...draft, text: { ...text, notice: event.target.value } })} /></label>
      <fieldset><legend>试卷模板</legend><div className="target-grid">{templateLabels.map(label => <label className="check" key={label}><input type="checkbox" checked={template.includes(label)} onChange={event => setDraft({ ...draft, template: event.target.checked ? [...template, label] : template.filter(value => value !== label) })} />{label}</label>)}</div></fieldset>
      <div className="paper-group-grid">{list(draft.groups).map((group, groupIndex) => <div className="subpanel" key={groupIndex}><label>题组 {groupIndex + 1}<input value={str(group.title)} onChange={event => setDraft({ ...draft, groups: list(draft.groups).map((row, index) => index === groupIndex ? { ...row, title: event.target.value } : row) })} /></label><div className="editor-list">{list(group.items).map((item, itemIndex) => <div className="editor-item" key={itemIndex}><strong>第 {itemIndex + 1} 题 · {str(asRow(item.paperSource).q_id) || str(item.q_id)}</strong><p className="muted">{list(item.ask_list).map((ask, index) => `小问 ${index + 1} · ${Array.isArray(ask.fill_score) ? (ask.fill_score as unknown[]).reduce<number>((sum, value) => sum + Number(value || 0), 0) : str(ask.score)} 分`).join(' · ')}</p></div>)}</div></div>)}</div>
      <div className="save-bar"><span>保存会重读任务与试卷版本，未知结果不会重试。</span><button className="primary" disabled={state.busy} onClick={() => void saveEditor()}>确认保存试卷</button></div>
    </section>}
    {mode === 'sheet' && <section className="panel paper-sheet-editor"><div className="between"><div><h2>答题卡版面</h2><p className="muted">{areas.length} 个作答区域 · 预计 {pages} 页</p></div><button onClick={() => setMode(null)}>关闭答题卡</button></div><div className="editor-grid"><label>标题<input value={str(settings.title)} onChange={event => setSettings({ ...settings, title: event.target.value })} /></label><label>纸张<select value={str(settings.paper)} onChange={event => setSettings({ ...settings, paper: event.target.value })}><option>A4</option><option>A3</option></select></label><label>分栏<select value={str(settings.columns)} onChange={event => setSettings({ ...settings, columns: Number(event.target.value) })}><option value="2">2 栏</option><option value="3">3 栏</option></select></label><label>考号方式<select value={str(settings.identity)} onChange={event => setSettings({ ...settings, identity: event.target.value })}><option>填涂</option><option>条码+填涂</option></select></label><label>考号位数<input type="number" min="5" max="14" value={str(settings.digits)} onChange={event => setSettings({ ...settings, digits: Number(event.target.value) })} /></label><label>选择题栏数<input type="number" min="1" max="4" value={str(settings.choiceColumns)} onChange={event => setSettings({ ...settings, choiceColumns: Number(event.target.value) })} /></label><label>每组题数<input type="number" min="1" max="5" value={str(settings.choiceGroupSize)} onChange={event => setSettings({ ...settings, choiceGroupSize: Number(event.target.value) })} /></label><label className="check"><input type="checkbox" checked={settings.choiceAutoLayout === true} onChange={event => setSettings({ ...settings, choiceAutoLayout: event.target.checked })} />自动铺满</label></div><label>注意事项<textarea value={str(settings.notice)} onChange={event => setSettings({ ...settings, notice: event.target.value })} /></label><div className="save-bar"><span>保存时服务端重新生成坐标，并核对题目签名。</span><button className="primary" disabled={state.busy} onClick={() => void saveSheet()}>确认保存答题卡</button></div></section>}
    {mode === 'finish' && <section className="panel"><div className="between"><h2>完成组卷</h2><button onClick={() => setMode(null)}>关闭</button></div><div className="editor-grid"><label>关联教材<select value={bookId} onChange={event => void loadChapters(Number(event.target.value))}><option value="0">请选择</option>{books.map(book => <option value={Number(book.id)} key={str(book.id)}>{str(book.name)}</option>)}</select></label></div><fieldset><legend>关联章节</legend><div className="target-grid">{chapters.map(chapter => <label className="check" key={str(chapter.id)}><input type="checkbox" checked={chapterIds.includes(Number(chapter.id))} onChange={event => setChapterIds(event.target.checked ? [...chapterIds, Number(chapter.id)] : chapterIds.filter(id => id !== Number(chapter.id)))} />{str(chapter.name)}</label>)}</div></fieldset><div className="save-bar"><span>完成前会重读教材、章节和任务状态。</span><button className="primary" disabled={state.busy || !bookId || !chapterIds.length} onClick={() => void finish()}>确认完成组卷</button></div></section>}
  </div>;
}

function MarkingTasks({ client, onExpired }: { client: Client; onExpired: () => void }) {
  const state = useExamRun(client, onExpired);
  const [tasks, setTasks] = useState<Row[]>([]), [task, setTask] = useState<Row | null>(null);
  const [questions, setQuestions] = useState<Row[]>([]), [question, setQuestion] = useState<Row | null>(null), [responses, setResponses] = useState<Row[]>([]);
  const [scores, setScores] = useState<Record<string, string[]>>({});
  const load = async () => state.run(async () => {
    const result = await client.request<Row>('exam/current-exam-marking-list', undefined, { confirmed: false });
    setTasks(list(result.rows)); setTask(null); setQuestions([]); setQuestion(null); setResponses([]);
  });
  useEffect(() => { void load(); }, []);
  const openTask = async (row: Row) => state.run(async () => {
    const result = await client.request<Row>('exam/current-exam-marking-questions', { taskToken: str(row.token) }, { confirmed: false });
    setTask(row); setQuestions(list(result.rows)); setQuestion(null); setResponses([]);
  });
  const openQuestion = async (row: Row) => {
    if (!task) return;
    await state.run(async () => {
      const result = await client.request<Row>('exam/current-exam-marking-responses', { taskToken: str(task.token), questionToken: str(row.token) }, { confirmed: false });
      setQuestion(row); setResponses(list(result.rows)); setScores({});
    });
  };
  const submit = async () => {
    if (!question) return;
    const parts = list(question.parts).length;
    const values = responses.flatMap(row => scores[str(row.token)] ? [{ responseToken: str(row.token), values: scores[str(row.token)] }] : []);
    if (!values.length) { state.setError('请至少填写一份评分'); return; }
    if (values.some(item => item.values.length !== Math.max(1, parts) || item.values.some(value => value === ''))) { state.setError(`每份须填写 ${Math.max(1, parts)} 个得分`); return; }
    if (!await confirmDialog(`提交 ${values.length} 份人工评分？\n题目：第 ${str(question.no)} 题 ${str(question.type)}\n提交后不会自动重放未知结果。`)) return;
    const result = await state.run(() => client.request<Row>('exam/current-exam-marking-submit', { taskToken: str(task?.token), questionToken: str(question.token), scores: values }, { confirmed: true }));
    if (result) {
      const failures = list(result.failures);
      state.setNotice(`已保存 ${Number(result.success)} 份${failures.length ? `，失败 ${failures.length} 份：${failures.map(row => str(row.reason)).join('；')}` : '，服务端结果校验通过'}。`);
      setScores({}); await openQuestion(question);
    }
  };
  return <div className="marking-panel">
    {(state.error || state.notice) && <p className={'message ' + (state.error ? 'error' : '')} role={state.error ? 'alert' : 'status'}>{state.error || state.notice}</p>}
    <section className="panel"><div className="between"><div><h2>本人阅卷任务</h2><p className="muted">选择任务和题目后，按小问填写分数并批量提交。</p></div><button disabled={state.busy} onClick={() => void load()}>刷新任务</button></div><div className="marking-columns"><div>{tasks.map(row => <button className={'exam-card ' + (task?.token === row.token ? 'selected' : '')} key={str(row.token)} onClick={() => void openTask(row)}><strong>{str(row.name)}</strong><small>{str(row.subject)} · {str(row.status)} · {str(row.model)}</small></button>)}{!tasks.length && <p className="empty">暂无阅卷任务。</p>}</div><div>{questions.map(row => <button className={'exam-card ' + (question?.token === row.token ? 'selected' : '')} key={str(row.token)} disabled={Number(row.done) >= Number(row.total)} onClick={() => void openQuestion(row)}><strong>第 {str(row.no)} 题 · {str(row.type)}</strong><small>已批 {str(row.done)} / {str(row.total)} · 满分 {str(row.full)}</small><p>{str(row.content)}</p></button>)}{task && !questions.length && <p className="empty">当前任务没有待批题目。</p>}</div></div></section>
    {question && <section className="panel"><div className="between"><div><h2>第 {str(question.no)} 题 · 批阅</h2><p className="muted">{str(question.content)}</p></div><span>{responses.length} 份待批</span></div><div className="marking-student-grid">{responses.map(row => { const values = scores[str(row.token)] || Array.from({ length: Math.max(1, list(question.parts).length) }, () => ''); return <article className="subpanel" key={str(row.token)}><div className="between"><strong>学生 {str(row.studentId)}</strong>{row.image ? <a href={str(row.image)} target="_blank" rel="noopener noreferrer">打开作答图</a> : <span className="muted">无作答图</span>}</div>{str(row.aiReason) && <p className="muted">AI：{str(row.aiReason)}</p>}<div className="score-row">{values.map((value, index) => <label key={index}>小问 {index + 1} 得分<input type="number" min="0" max={str(list(question.parts)[index]?.full) || str(question.full)} step="0.1" value={value} onChange={event => setScores({ ...scores, [str(row.token)]: values.map((item, i) => i === index ? event.target.value : item) })} /></label>)}</div></article>; })}</div>{!responses.length ? <p className="empty">没有可读取的待批作答。</p> : <div className="save-bar"><span>分数最多一位小数，合计不能超过题目满分。</span><button className="primary" disabled={state.busy} onClick={() => void submit()}>确认提交本批评分</button></div>}</section>}
  </div>;
}
