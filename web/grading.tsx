import { confirmDialog } from './dialog';
import { useState } from 'react';
import { asRow, Client, describe, field, list, str } from './client';
import type { Row } from './client';
import { ReadableDetail } from './readable';

type Kind = 'task' | 'exam';
type Request = (endpoint: string, input?: Row, confirmation?: string) => Promise<unknown | undefined>;
type SelectedQuestion = { question: Row; ask: Row };

const idOf = (row: Row) => Number(row.object_id ?? row.tea_task_id ?? row.tea_exam_id ?? row.task_id ?? row.exam_id ?? row.id);
const classIdOf = (row: Row) => Number(row.class_id ?? row.cls_id ?? row.id);
const classNameOf = (row: Row) => field(row, 'class_name', 'cls_name', 'name', 'grade_name') || ('班级 ' + classIdOf(row));
const studentIdOf = (row: Row) => Number(row.stu_id ?? row.user_id ?? row.id);
const answerText = (student: Row) => list(student.answer_new).map(item => field(item, 'content', 'text', 'file_url')).filter(Boolean).join(' · ');
const resultName = (value: unknown) => ({ 1: '正确', 2: '错误', 3: '半对' } as Record<string,string>)[String(Number(value))] || '待批';

export function GradingPanel({ client, kind, row, onExpired }: { client: Client; kind: Kind; row: Row; onExpired: () => void }) {
  const [classes, setClasses] = useState<Row[]>([]);
  const [classId, setClassId] = useState(0);
  const [loadingClasses, setLoadingClasses] = useState(false);
  const [result, setResult] = useState<Row | null>(null);
  const [correction, setCorrection] = useState<Row | null>(null);
  const [question, setQuestion] = useState<SelectedQuestion | null>(null);
  const [answers, setAnswers] = useState<Row | null>(null);
  const [answerType, setAnswerType] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const objectId = idOf(row);
  const objectType = kind === 'task' ? 1 : 2;

  const run = async <T,>(work: () => Promise<T>): Promise<T | undefined> => {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try { return await work(); }
    catch (reason) {
      setError(describe(reason));
      if ((reason as { status?: number })?.status === 401) onExpired();
    } finally { setBusy(false); }
  };

  const resetAnswers = () => { setQuestion(null); setAnswers(null); setAnswerType(0); };
  const resetClass = () => { setResult(null); setCorrection(null); resetAnswers(); };

  const loadClasses = async () => {
    await run(async () => {
      setLoadingClasses(true);
      try {
        const value = await client.request<Row[]>(`workbench/${kind === 'task' ? 'object-result-classes' : 'exam-correction-classes'}`, { id: objectId, objectType });
        setClasses(list(value));
        setClassId(0); resetClass();
      } finally { setLoadingClasses(false); }
    });
  };

  const chooseClass = async (next: number) => {
    setClassId(next); resetClass();
    if (!next) return;
    await run(async () => {
      const value = await client.request<Row>('workbench/object-results', { id: objectId, objectType, classId: next });
      setResult(value);
      const grading = await client.request<Row>(`workbench/${kind === 'task' ? 'task-correction' : 'exam-correction'}`, { id: objectId, classId: next, receiveType: 1 });
      setCorrection(grading);
    });
  };

  const openQuestion = async (questionRow: Row, ask: Row) => {
    const questionId = Number(questionRow.q_id ?? questionRow.id), askId = Number(ask.ask_id ?? ask.id);
    if (!questionId || !askId || !classId) { setError('请选择班级、题目和小问后再读取作答'); return; }
    await run(async () => {
      const value = await client.request<Row>('workbench/correction-question', {
        kind, id: objectId, classId, question: { ...questionRow, q_id: questionId }, ask: { ...ask, ask_id: askId }, answerType,
      });
      setQuestion({ question: { ...questionRow, q_id: questionId }, ask: { ...ask, ask_id: askId } });
      setAnswers(value);
    });
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>, student: Row, ask: Row) => {
    event.preventDefault();
    if (!question || !classId) return;
    const target: Row = { ...student, stu_id: studentIdOf(student) };
    const detailId = Number(target.task_detail_id);
    if (!detailId) { setError('该学生作答缺少批改记录 ID，请重新读取'); return; }
    const form = new FormData(event.currentTarget);
    const verdict = Number(form.get('verdict')), score = Number(form.get('score')), remark = str(form.get('remark')).trim();
    if (!await confirmDialog(`确认将${field(target, 'stu_name', 'name') || '该学生'}第 ${field(question.question, 'q_no') || ''} 题评为${resultName(verdict)}？\n得分 ${score}，评语：${remark || '无'}`)) return;
    await run(async () => {
      await client.request<unknown>('workbench/correction-submit', {
        kind, id: objectId, classId, question: question.question, ask, student: target, result: verdict, score, remark,
      }, { confirmed: true });
      const refreshed = await client.request<Row>('workbench/correction-question', {
        kind, id: objectId, classId, question: question.question, ask: { ...ask, ask_id: Number(ask.ask_id ?? ask.id) }, answerType,
      });
      setAnswers(refreshed);
      setNotice('批改已提交，并已重新读取学生作答。');
    });
  };

  const sourceQuestions = list(asRow(result?.questions).q_list).length ? list(asRow(result?.questions).q_list) : list(correction?.q_list);
  return <div className="grading-panel">
    <div className="actions"><button disabled={busy || loadingClasses} onClick={() => void loadClasses()}>{loadingClasses ? '读取班级…' : '读取结果班级'}</button>
      {classes.length > 0 && <label>结果班级<select value={classId} onChange={event => void chooseClass(Number(event.target.value))}><option value="0">请选择班级</option>{classes.map(cls => <option key={classIdOf(cls)} value={classIdOf(cls)}>{classNameOf(cls)}</option>)}</select></label>}
    </div>
    {error && <p role="alert" className="message error">{error}</p>}{notice && <p role="status" className="message">{notice}</p>}
    {result && <><h3>学生结果</h3><ul className="tile-list">{list(result.stu_list).map((student, index) => <li className="item" key={studentIdOf(student) || index}><strong>{field(student, 'stu_name', 'name') || studentIdOf(student)}</strong><span>得分 {field(student, 'score') || '-'} · {field(student, 'submit_time') || '未提交'} · {field(student, 'status')}</span></li>)}</ul>
      <h3>题目批改</h3><div className="actions">{[0,1,2,3].map(value => <button key={value} className={answerType === value ? 'selected' : ''} disabled={busy} onClick={() => { setAnswerType(value); resetAnswers(); }}>{({0:'全部作答',1:'未批',2:'待审',3:'已批'} as Record<number,string>)[value]}</button>)}</div>
      <ul className="tile-list">{sourceQuestions.map((questionRow, index) => <li className="item" key={Number(questionRow.q_id ?? questionRow.id) || index}><strong>第 {field(questionRow, 'q_no') || index + 1} 题 · {field(questionRow, 'q_type_name', 'type_name') || '题目'}</strong><div className="actions">{list(questionRow.ask_list).map((ask, askIndex) => <button key={Number(ask.ask_id ?? ask.id) || askIndex} disabled={busy} onClick={() => void openQuestion(questionRow, ask)}>{field(ask, 'display_name', 'ask_no') || '小问 ' + (askIndex + 1)}</button>)}</div></li>)}</ul></>}
    {answers && question && <section className="subpanel"><h3>学生作答 · 第 {field(question.question, 'q_no')} 题</h3>{list(answers.ask_list).flatMap((group, groupIndex) => list(group.stu_list).map((student, index) => {
      const ask = { ...group, ask_id: Number(group.ask_id), ask_score: Number(group.ask_score) || 0 };
      const answered = answerText(student);
      return <form className="stack" key={studentIdOf(student) + ':' + (groupIndex + ':' + index)} onSubmit={event => void submit(event, student, ask)}><div className="between"><strong>{field(student, 'stu_name', 'name') || studentIdOf(student)}</strong><span>{resultName(student.result)} · {field(student, 'score') || 0}/{ask.ask_score || field(ask, 'score') || '-'}</span></div><p>{answered || '无文字作答'}</p>{list(student.answer_new).filter(item => Number(item.r_type) === 2 && /^https:\/\//.test(str(item.file_url))).map((item, imageIndex) => <a key={imageIndex} className="button" href={str(item.file_url)} target="_blank" rel="noopener noreferrer">查看图片作答</a>)}<div className="actions"><label>结论<select name="verdict" defaultValue={String(Number(student.result) || 1)}><option value="1">正确</option><option value="2">错误</option><option value="3">半对</option></select></label><label>得分<input name="score" type="number" min="0" max={ask.ask_score || 99} defaultValue={Number(student.score) || 0} required /></label><label>评语<input name="remark" maxLength={500} defaultValue={field(student, 'remake', 'remark')} /></label><button className="primary" disabled={busy}>提交并回读</button></div></form>;
    }))}{!list(answers.ask_list).length && <p className="empty">当前筛选没有学生作答。</p>}</section>}
    {!result && !busy && <p className="empty">读取班级后选择结果班级，查看学生与题目结果并批改。</p>}
    {result && !sourceQuestions.length && <ReadableDetail value={result} />}
  </div>;
}
