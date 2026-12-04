import { useState } from 'react';
import { asRow, Client, ClientError, describe, field, list, str } from './client';
import type { Row } from './client';

const studentId = (row: Row) => Number(row.stu_id ?? row.id ?? row.student_id);
const studentName = (row: Row) => field(row, 'stu_name', 'name', 'student_name') || ('学生 ' + studentId(row));
const studentUsername = (row: Row) => field(row, 'username', 'account', 'phone');
const classIdOf = (row: Row) => Number(row.class_id ?? row.cls_id ?? row.id);
const classNameOf = (row: Row) => field(row, 'class_name', 'cls_name', 'name') || ('班级 ' + classIdOf(row));
const gradeIdOf = (row: Row) => Number(row.grade_id ?? row.id);
const gradeNameOf = (row: Row) => field(row, 'grade_name', 'name') || ('年级 ' + gradeIdOf(row));
const subjectIdOf = (row: Row) => Number(row.subject_id ?? row.id);
const subjectNameOf = (row: Row) => field(row, 'subject_name', 'name') || ('学科 ' + subjectIdOf(row));

type Run = <T>(work: () => Promise<T>, ok?: string) => Promise<T | undefined>;

function Message({ error, notice }: { error: string; notice: string }) {
  return <>{error && <p role="alert" className="message error">{error}</p>}{notice && <p role="status" className="message">{notice}</p>}</>;
}

export function RosterPanel({ client, classId, rows, onReload, onExpired }: {
  client: Client;
  classId: number;
  rows: Row[];
  onReload: () => Promise<boolean>;
  onExpired: () => void;
}) {
  const [selected, setSelected] = useState<number[]>([]);
  const [sourceGradeId, setSourceGradeId] = useState(0);
  const [sourceClassId, setSourceClassId] = useState(0);
  const [grades, setGrades] = useState<Row[]>([]);
  const [sourceClasses, setSourceClasses] = useState<Row[]>([]);
  const [sourceStudents, setSourceStudents] = useState<Row[]>([]);
  const [importIds, setImportIds] = useState<number[]>([]);
  const [virtualSubjects, setVirtualSubjects] = useState<Row[]>([]);
  const [virtualSubjectIds, setVirtualSubjectIds] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const run: Run = async (work, ok) => {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const value = await work();
      if (ok) setNotice(ok);
      return value;
    } catch (reason) {
      setError(describe(reason));
      if (reason instanceof ClientError && reason.status === 401) onExpired();
    } finally { setBusy(false); }
  };

  const refresh = async (ok: string) => {
    const reloaded = await onReload();
    setSelected([]);
    setNotice(reloaded ? ok : '写入已成功，但名单刷新失败，请手动查询核对。');
    return reloaded;
  };

  const addStudent = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!classId) { setError('请先选择班级'); return; }
    const form = new FormData(event.currentTarget);
    await run(async () => {
      const result = asRow(await client.request<Row>('workbench/roster-add', {
        classId, name: str(form.get('name')).trim(), username: str(form.get('username')).trim(), force: false,
      }, { confirmed: true }));
      if (Number(result.status) === 2) {
        const target = field(result, 'cls_name', 'class_name') || '其他班级';
        if (!confirm(`该学生已在${target}。确认强制转入当前班级？`)) return;
        await client.request('workbench/roster-add', {
          classId, name: str(form.get('name')).trim(), username: str(form.get('username')).trim(), force: true,
        }, { confirmed: true });
      }
      const username = str(form.get('username')).trim();
      const reloaded = await refresh('学生已加入当前班级。');
      if (reloaded) {
        const current = await client.request<Row[]>('workbench/roster', { classId });
        if (!list(current).some(row => studentUsername(row) === username)) {
          setError('写入已成功，但回读名单中未找到该账号，请手动核对');
        }
      }
    });
  };

  const openImport = async () => {
    setSourceGradeId(0); setSourceClassId(0); setSourceStudents([]); setImportIds([]);
    await run(async () => {
      const value = await client.request<Row[]>('workbench/school-grades', {});
      setGrades(list(value));
    });
  };

  const loadSourceClasses = async (gradeId: number) => {
    setSourceGradeId(gradeId); setSourceClassId(0); setSourceClasses([]); setSourceStudents([]); setImportIds([]);
    if (!gradeId) return;
    await run(async () => {
      const value = await client.request<Row[]>('workbench/school-roster', { gradeId, classType: 1 });
      setSourceClasses(list(value).filter(row => classIdOf(row) > 0 && classIdOf(row) !== classId));
    });
  };

  const loadSourceStudents = async (nextClassId: number) => {
    setSourceClassId(nextClassId); setSourceStudents([]); setImportIds([]);
    if (!nextClassId) return;
    await run(async () => {
      const value = await client.request<Row[]>('workbench/roster', { classId: nextClassId });
      setSourceStudents(list(value).filter(row => studentId(row) > 0));
    });
  };

  const importStudents = async () => {
    if (!importIds.length) { setError('请选择要加入的学生'); return; }
    const names = sourceStudents.filter(row => importIds.includes(studentId(row))).map(studentName).join('、');
    if (!confirm(`确认将以下学生加入当前班级？\n${names}`)) return;
    await run(async () => {
      await client.request('workbench/roster-import', { classId, studentIds: importIds }, { confirmed: true });
      await refresh('所选学生已加入当前班级。');
    });
  };

  const removeSelected = async () => {
    if (!classId || !selected.length) return;
    const names = rows.filter(row => selected.includes(studentId(row))).map(studentName).join('、');
    if (!confirm(`确认从当前班级移出以下学生？\n${names}`)) return;
    await run(async () => {
      await client.request('workbench/roster-remove', { classId, studentIds: selected }, { confirmed: true });
      await refresh('所选学生已从班级移出。');
    });
  };

  const resetPassword = async (row: Row) => {
    const username = studentUsername(row);
    if (!username) { setError('该学生缺少登录账号，不能重置密码'); return; }
    if (!confirm(`确认将 ${studentName(row)} 的密码重置为初始密码？`)) return;
    await run(async () => {
      await client.request('workbench/roster-reset-password', { username }, { confirmed: true });
      setNotice(`${studentName(row)} 的初始密码已重置。`);
    });
  };

  const openVirtualClass = async () => {
    setVirtualSubjectIds([]);
    await run(async () => {
      const [gradeValue, subjectValue] = await Promise.all([
        client.request<Row[]>('workbench/school-grades', {}),
        client.request<Row[]>('workbench/school-subjects', {}),
      ]);
      setGrades(list(gradeValue)); setVirtualSubjects(list(subjectValue));
    });
  };

  const createVirtualClass = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const gradeId = Number(form.get('gradeId')), name = str(form.get('name')).trim();
    if (!gradeId || !name || !virtualSubjectIds.length) { setError('请填写班级名称并选择年级和至少一个学科'); return; }
    const grade = grades.find(row => gradeIdOf(row) === gradeId);
    if (!confirm(`确认创建虚拟班级“${name}”，所属${grade ? gradeNameOf(grade) : '所选年级'}？`)) return;
    await run(async () => {
      const created = asRow(await client.request<Row>('workbench/virtual-class-create', { gradeId, name, subjectIds: virtualSubjectIds }, { confirmed: true }));
      const createdId = classIdOf(created);
      if (!createdId) {
        setNotice('写入已成功，但服务端未返回班级 ID，请刷新页面核对。');
        return;
      }
      const value = await client.request<Row[]>('workbench/school-roster', { gradeId, classType: 2 });
      const saved = list(value).find(row => classIdOf(row) === createdId && Number(row.class_type) === 2);
      setNotice(saved ? `虚拟班级“${name}”已创建并通过列表回读。` : '写入已成功，但回读未找到该虚拟班级，请手动核对。');
    });
  };

  const deleteVirtualClass = async () => {
    if (!classId) return;
    await run(async () => {
      const virtualClasses = list(await client.request<Row[]>('workbench/school-roster', { gradeId: 0, classType: 2 }));
      const current = virtualClasses.find(row => classIdOf(row) === classId);
      if (!current || Number(current.class_type) !== 2) throw new Error('当前班级不是服务器确认的虚拟班级，不能删除');
      if (!confirm(`确认删除虚拟班级“${classNameOf(current)}”？已有学生和教学数据不会被静默迁移。`)) return;
      await client.request('workbench/virtual-class-delete', { classId, classType: 2 }, { confirmed: true });
      setNotice('虚拟班级已删除，请刷新账号班级列表。');
    });
  };

  return <div className="stack roster-panel">
    <Message error={error} notice={notice} />
    <section className="subpanel"><div className="between"><h3>添加学生</h3><span className="muted">姓名 2～5 个字符，账号 11 个字符</span></div>
      <form className="form-row" onSubmit={event => void addStudent(event)}><label>学生姓名<input name="name" minLength={2} maxLength={5} required /></label><label>登录账号<input name="username" minLength={11} maxLength={11} required /></label><button className="primary" disabled={busy || !classId}>添加并确认</button></form>
    </section>
    <section className="subpanel"><div className="between"><h3>从其他班加入</h3><button disabled={busy} onClick={() => void openImport()}>{grades.length ? '刷新年级' : '读取年级'}</button></div>
      {grades.length > 0 && <div className="form-row"><label>来源年级<select value={sourceGradeId} onChange={event => void loadSourceClasses(Number(event.target.value))}><option value="0">请选择年级</option>{grades.map((row, index) => <option key={gradeIdOf(row) || index} value={gradeIdOf(row)}>{gradeNameOf(row)}</option>)}</select></label><label>来源班级<select value={sourceClassId} disabled={!sourceGradeId} onChange={event => void loadSourceStudents(Number(event.target.value))}><option value="0">请选择班级</option>{sourceClasses.map((row, index) => <option key={classIdOf(row) || index} value={classIdOf(row)}>{classNameOf(row)}</option>)}</select></label></div>}
      {sourceClassId > 0 && <><ul className="tile-list">{sourceStudents.map((row, index) => <li className="item" key={studentId(row) || index}><label className="check"><input type="checkbox" checked={importIds.includes(studentId(row))} onChange={event => setImportIds(value => event.target.checked ? [...value, studentId(row)] : value.filter(id => id !== studentId(row)))} />{studentName(row)} <small>{studentUsername(row)}</small></label></li>)}</ul>{!sourceStudents.length && <p className="empty">该班级暂无学生。</p>}<button className="primary" disabled={busy || !importIds.length} onClick={() => void importStudents()}>加入当前班级（{importIds.length}）</button></>}
    </section>
    <section className="subpanel"><div className="between"><h3>当前名单</h3><div className="actions"><button disabled={busy || !rows.length} onClick={() => setSelected(rows.map(studentId).filter(Boolean))}>全选</button><button className="danger" disabled={busy || !selected.length} onClick={() => void removeSelected()}>移出（{selected.length}）</button></div></div>
      <ul className="tile-list">{rows.map((row, index) => <li className="item" key={studentId(row) || index}><label className="check"><input type="checkbox" checked={selected.includes(studentId(row))} onChange={event => setSelected(value => event.target.checked ? [...value, studentId(row)] : value.filter(id => id !== studentId(row)))} />{studentName(row)} <small>{studentUsername(row)}</small></label><button disabled={busy || !studentUsername(row)} onClick={() => void resetPassword(row)}>重置密码</button></li>)}</ul>
    </section>
    <section className="subpanel"><div className="between"><h3>虚拟班级</h3><div className="actions"><button disabled={busy} onClick={() => void openVirtualClass()}>新建虚拟班</button>{classId > 0 && <button className="danger" disabled={busy} onClick={() => void deleteVirtualClass()}>删除当前虚拟班</button>}</div></div>
      {virtualSubjects.length > 0 && grades.length > 0 && <form className="stack" onSubmit={event => void createVirtualClass(event)}><label>班级名称<input name="name" maxLength={10} required /></label><label>所属年级<select name="gradeId" required defaultValue=""><option value="">请选择</option>{grades.map((row, index) => <option key={gradeIdOf(row) || index} value={gradeIdOf(row)}>{gradeNameOf(row)}</option>)}</select></label><fieldset><legend>学科</legend><div className="actions">{virtualSubjects.map((row, index) => <label className="check" key={subjectIdOf(row) || index}><input type="checkbox" checked={virtualSubjectIds.includes(subjectIdOf(row))} onChange={event => setVirtualSubjectIds(value => event.target.checked ? [...value, subjectIdOf(row)] : value.filter(id => id !== subjectIdOf(row)))} />{subjectNameOf(row)}</label>)}</div></fieldset><button className="primary" disabled={busy}>创建虚拟班级</button></form>}
    </section>
  </div>;
}
