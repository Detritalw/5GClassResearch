import { confirmDialog } from './dialog';
import { useEffect, useState } from 'react';
import { asRow, Client, ClientError, describe, field, list, str } from './client';
import type { Row } from './client';

type Template = { temp_id: number; temp_info: Row };
const blank = { bookName: '', catalogName: '', target: '', courseName: '', courseStep: '', otherRequire: '' };
const dateString = (days: number) => { const date = new Date(Date.now() - days * 86400000); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; };

function useRequest(client: Client, onExpired: () => void) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const request = async <T,>(endpoint: string, input: Row = {}, confirmText = ''): Promise<T | undefined> => {
    if (confirmText && !await confirmDialog(confirmText)) return;
    setBusy(true); setError(''); setNotice('');
    try { return await client.request<T>('workbench/' + endpoint, input, { confirmed: Boolean(confirmText) }); }
    catch (requestError) { setError(describe(requestError)); if (requestError instanceof ClientError && requestError.status === 401) onExpired(); }
    finally { setBusy(false); }
  };
  return { busy, error, setError, notice, setNotice, request };
}

export function AiPlansPanel({ client, onExpired }: { client: Client; onExpired: () => void }) {
  const { busy, error, notice, setNotice, request } = useRequest(client, onExpired);
  const [templates, setTemplates] = useState<Template[]>([]), [courses, setCourses] = useState<{ id: number; name: string }[]>([]);
  const [id, setId] = useState(0), [form, setForm] = useState<Record<string, string>>(blank);
  const load = async () => {
    const value = await request<{ templates: Template[]; courses: { id: number; name: string }[] }>('plan-options');
    if (!value) return;
    setTemplates(list(value.templates) as Template[]); setCourses(list(value.courses) as { id: number; name: string }[]);
  };
  useEffect(() => { void load(); }, []);
  const pick = (template: Template | null) => {
    if (!template) { setId(0); setForm(blank); return; }
    const info = asRow(template.temp_info);
    setId(Number(template.temp_id) || 0);
    setForm({
      bookName: field(info, 'book_name'), catalogName: field(info, 'catalog_name'), target: field(info, 'target'),
      courseName: field(info, 'course_name'), courseStep: field(info, 'course_step'), otherRequire: field(info, 'other_require'),
    });
  };
  const save = async () => {
    const result = await request<Row>('plan-save', { id, ...form }, `确认保存教案模板「${form.catalogName || '新模板'}」？`);
    if (!result) return;
    setNotice(str(result.message) || '模板已保存并回读。');
    await load();
  };
  const remove = async (template: Template) => {
    const result = await request<Row>('plan-delete', { id: Number(template.temp_id) }, `确认删除教案模板「${field(asRow(template.temp_info), 'catalog_name') || template.temp_id}」？`);
    if (!result) return;
    setNotice(str(result.message) || '模板已删除并回读。');
    if (id === Number(template.temp_id)) pick(null);
    await load();
  };
  const fieldInput = (key: keyof typeof blank, label: string, multiline = false) => <label>{label}{multiline
    ? <textarea value={form[key]} maxLength={2000} rows={3} onChange={event => setForm({ ...form, [key]: event.target.value })} />
    : <input value={form[key]} maxLength={200} onChange={event => setForm({ ...form, [key]: event.target.value })} />}</label>;
  return <section className="panel"><div className="between"><h2>教案模板</h2><div className="actions"><button disabled={busy} onClick={() => pick(null)}>新建模板</button><button disabled={busy} onClick={() => void load()}>刷新</button></div></div>
    {error && <p role="alert" className="message error">{error}</p>}{notice && <p role="status" className="message">{notice}</p>}
    <div className="columns"><div>{templates.length ? <ul className="tile-list">{templates.map(template => <li className="item" key={str(template.temp_id)}><button className="tile" onClick={() => pick(template)}><strong>{field(asRow(template.temp_info), 'catalog_name') || '模板 ' + str(template.temp_id)}</strong><small>{field(asRow(template.temp_info), 'book_name')}</small></button><button className="danger" disabled={busy} onClick={() => void remove(template)}>删除</button></li>)}</ul> : <p className="empty">暂无教案模板。</p>}{courses.length > 0 && <details className="subpanel"><summary>当前学科推荐课程</summary><ul className="tile-list">{courses.map(course => <li className="item" key={str(course.id) || course.name}><span>{course.name}</span></li>)}</ul></details>}</div>
      <div className="stack"><h3>{id ? '编辑模板 ' + id : '新建模板'}</h3>
        {fieldInput('bookName', '教材名称（必填）')}{fieldInput('catalogName', '课文/章节（必填）')}{fieldInput('target', '教学目标（必填）', true)}
        {fieldInput('courseName', '课程名称')}{fieldInput('courseStep', '课程环节', true)}{fieldInput('otherRequire', '其它要求', true)}
        <div className="save-bar"><span>保存会保留模板原有资源列表；新建模板资源列表为空。</span><button className="primary" disabled={busy || !form.bookName || !form.catalogName || !form.target} onClick={() => void save()}>确认保存</button></div></div></div>
  </section>;
}

const reportTypes: [number, string][] = [[1, '学生单科'], [2, '学生综合'], [3, '班级单科'], [4, '班级综合'], [5, '年级单科'], [6, '年级综合']];
const REPORT_MODULES = ['讲义', '作业', '考试'];

export function AiReportsPanel({ client, onGenerate, onExpired }: { client: Client; onGenerate: (prompt: string, assistant: Row) => void; onExpired: () => void }) {
  const { busy, error, setError, notice, setNotice, request } = useRequest(client, onExpired);
  const [options, setOptions] = useState<Row | null>(null), [type, setType] = useState(1);
  const [grades, setGrades] = useState<string[]>([]), [classes, setClasses] = useState<{ id: number; name: string; gradeName: string }[]>([]), [subjects, setSubjects] = useState<string[]>([]);
  const [grade, setGrade] = useState(''), [classId, setClassId] = useState(0), [student, setStudent] = useState(''), [subject, setSubject] = useState('');
  const [students, setStudents] = useState<string[]>([]);
  const [startDate, setStart] = useState(dateString(90)), [endDate, setEnd] = useState(dateString(0));
  const [modules, setModules] = useState<string[]>(REPORT_MODULES), [rankCount, setRankCount] = useState(5), [classCount, setClassCount] = useState(5), [requirement, setRequirement] = useState('');
  const [prompt, setPrompt] = useState(''), [assistantId, setAssistantId] = useState(0), [assistants, setAssistants] = useState<Row[]>([]);
  useEffect(() => {
    void (async () => {
      const groups = await request<Row[]>('assistants');
      if (groups) setAssistants(list(groups).filter(row => Number(row.id) !== 55));
      const value = await request<Row>('report-options');
      if (!value) return;
      setOptions(value);
      const gradeRows = list(value.grades).map(str), classRows = list(value.classes), subjectRows = list(value.subjects).map(str);
      setGrades(gradeRows); setClasses(classRows as { id: number; name: string; gradeName: string }[]); setSubjects(subjectRows);
      setGrade(gradeRows[0] || ''); setSubject(subjectRows[0] || '');
      if (classRows[0]) setClassId(Number(classRows[0].id));
    })();
  }, []);
  useEffect(() => {
    if (!classId) return;
    void (async () => {
      const value = await request<string[]>('report-students', { classId });
      if (value) { const rows = list(value).map(str); setStudents(rows); setStudent(rows[0] || ''); }
    })();
  }, [classId]);
  const className = classes.find(row => row.id === classId)?.name || '';
  const build = () => {
    const range = `${startDate}~${endDate}`;
    const moduleText = modules.join('、');
    const extra = requirement.trim() ? '\n补充要求：' + requirement.trim() : '';
    if (type === 1 && (!className || !student || !subject)) { setError('学生单科学情报告需要班级、学生和学科'); return ''; }
    if (type === 2 && (!className || !student)) { setError('学生综合学情报告需要班级和学生'); return ''; }
    if ([3, 4].includes(type) && !className) { setError('班级学情报告需要班级'); return ''; }
    if (type === 3 && !subject) { setError('班级单科学情报告需要学科'); return ''; }
    if ([5, 6].includes(type) && !grade) { setError('年级学情报告需要年级'); return ''; }
    if (type === 5 && !subject) { setError('年级单科学情报告需要学科'); return ''; }
    if (!modules.length) { setError('请至少选择一个数据模块'); return ''; }
    if ([3, 4].includes(type) && (!Number.isInteger(rankCount) || rankCount < 1 || rankCount > 100)) { setError('前后学生人数需为 1~100 的整数'); return ''; }
    if ([5, 6].includes(type) && (!Number.isInteger(classCount) || classCount < 1 || classCount > 100)) { setError('前后班级人数需为 1~100 的整数'); return ''; }
    return {
      1: `帮我生成${className}【${student}】关于【${range}】期间【${subject}】【${moduleText}】模块的学生单科学情分析报告，提供成绩名次和薄弱知识点，给予个性化学习提升建议。${extra}`,
      2: `帮我生成${className}【${student}】关于【${range}】期间【${moduleText}】模块的学生综合学情分析报告，提供学科成绩名次和班级排名，给予学科均衡性分析和个性化学习提升建议。${extra}`,
      3: `帮我生成${className}关于【${range}】期间【${subject}】【${moduleText}】模块的班级单科学情分析报告，并提供前后【${rankCount}】名学生成绩排名以及薄弱知识点，给予班级学科整体优劣势和班级教学改进建议。${extra}`,
      4: `帮我生成${className}关于【${range}】期间【${moduleText}】模块的班级综合学情分析报告，并提供前后【${rankCount}】名学生成绩排名，给予班级学科均衡性分析和班级综合教学改进建议。${extra}`,
      5: `帮我生成【${grade}】关于【${range}】期间【${subject}】【${moduleText}】模块的年级单科学情分析报告，并提供前后【${classCount}】名学生成绩排名，给予年级学科整体优劣势和年级教学改进建议。${extra}`,
      6: `帮我生成${grade}关于【${range}】期间【${moduleText}】模块的年级综合学情分析报告，并提供前后【${classCount}】名学生成绩排名，给予年级学科均衡性分析和年级综合教学改进建议。${extra}`,
    }[type] || '';
  };
  const generate = () => {
    const text = build();
    if (!text) return;
    setPrompt(text); setNotice('提示词已生成；选择助手后会填入对话输入框，需要手动发送。');
  };
  return <section className="panel"><div className="between"><h2>学情报告</h2><span className="muted">报告由普通 AI 对话生成，网页不调用独立报告接口。</span></div>
    {error && <p role="alert" className="message error">{error}</p>}{notice && <p role="status" className="message">{notice}</p>}
    <div className="form-row"><label>报告类型<select value={type} onChange={event => { setType(Number(event.target.value)); setPrompt(''); }}>{reportTypes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      {(type === 5 || type === 6) ? <label>年级<select value={grade} onChange={event => setGrade(event.target.value)}>{grades.map(row => <option key={row} value={row}>{row}</option>)}</select></label>
        : <label>班级<select value={classId} onChange={event => setClassId(Number(event.target.value))}>{classes.map(row => <option key={row.id} value={row.id}>{row.gradeName}{row.name}</option>)}</select></label>}
      {(type === 1 || type === 2) && <label>学生<select value={student} onChange={event => setStudent(event.target.value)}>{students.map(row => <option key={row} value={row}>{row}</option>)}</select></label>}
      {(type === 1 || type === 3 || type === 5) && <label>学科<select value={subject} onChange={event => setSubject(event.target.value)}>{subjects.map(row => <option key={row} value={row}>{row}</option>)}</select></label>}</div>
    <div className="form-row"><label>开始日期<input type="date" value={startDate} onChange={event => setStart(event.target.value)} /></label><label>结束日期<input type="date" value={endDate} onChange={event => setEnd(event.target.value)} /></label>
      {(type === 3 || type === 4) && <label>前后学生数<input type="number" min="1" max="100" value={rankCount} onChange={event => setRankCount(Number(event.target.value))} /></label>}
      {(type === 5 || type === 6) && <label>前后班级人数<input type="number" min="1" max="100" value={classCount} onChange={event => setClassCount(Number(event.target.value))} /></label>}</div>
    <div className="actions"><span>数据模块</span>{REPORT_MODULES.map(name => <label className="check" key={name}><input type="checkbox" checked={modules.includes(name)} onChange={event => setModules(event.target.checked ? [...modules, name] : modules.filter(item => item !== name))} />{name}</label>)}</div>
    <label>补充要求（选填）<textarea value={requirement} maxLength={500} rows={2} onChange={event => setRequirement(event.target.value)} /></label>
    <div className="actions"><button className="primary" disabled={busy} onClick={generate}>生成提示词</button></div>
    {prompt && <div className="stack"><label>提示词预览<textarea value={prompt} rows={6} onChange={event => setPrompt(event.target.value)} /></label>
      <div className="form-row"><label>选择助手<select value={assistantId} onChange={event => setAssistantId(Number(event.target.value))}><option value={0}>请选择</option>{assistants.map(row => <option key={str(row.id)} value={Number(row.id)}>{str(row.name)}</option>)}</select></label>
        <button disabled={!assistantId || !prompt.trim()} onClick={() => { const target = assistants.find(row => Number(row.id) === assistantId); if (target) onGenerate(prompt, target); }}>带入助手对话</button></div></div>}
  </section>;
}