import { confirmDialog } from './dialog';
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
  const [groups, setGroups] = useState<Row[]>([]);
  const [group, setGroup] = useState<Row | null>(null);
  const [groupName, setGroupName] = useState(''), [groupMembers, setGroupMembers] = useState<Row[]>([]);
  const [labels, setLabels] = useState<Row[]>([]), [subjects, setSubjects] = useState<Row[]>([]);
  const [labelSubjectId, setLabelSubjectId] = useState(0), [label, setLabel] = useState<Row | null>(null);
  const [labelName, setLabelName] = useState(''), [labelStudents, setLabelStudents] = useState<number[]>([]);
  const [studentLabel, setStudentLabel] = useState<Row | null>(null), [personalLabels, setPersonalLabels] = useState<Row[]>([]);
  const [personalIds, setPersonalIds] = useState<number[]>([]), [originalPersonalIds, setOriginalPersonalIds] = useState<number[]>([]);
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

  const readGroups = async () => {
    const value = list(await client.request<Row[]>('workbench/roster-groups', { classId }));
    setGroups(value);
    return value;
  };

  const readLabels = async (subjectId: number) => {
    const value = list(await client.request<Row[]>('workbench/roster-labels', { classId, subjectId }));
    setLabelSubjectId(subjectId);
    setLabels(value);
    return value;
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
        if (!await confirmDialog(`该学生已在${target}。确认强制转入当前班级？`)) return;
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
    if (!await confirmDialog(`确认将以下学生加入当前班级？\n${names}`)) return;
    await run(async () => {
      await client.request('workbench/roster-import', { classId, studentIds: importIds }, { confirmed: true });
      await refresh('所选学生已加入当前班级。');
    });
  };

  const removeSelected = async () => {
    if (!classId || !selected.length) return;
    const names = rows.filter(row => selected.includes(studentId(row))).map(studentName).join('、');
    if (!await confirmDialog(`确认从当前班级移出以下学生？\n${names}`)) return;
    await run(async () => {
      await client.request('workbench/roster-remove', { classId, studentIds: selected }, { confirmed: true });
      await refresh('所选学生已从班级移出。');
    });
  };

  const resetPassword = async (row: Row) => {
    const username = studentUsername(row);
    if (!username) { setError('该学生缺少登录账号，不能重置密码'); return; }
    if (!await confirmDialog(`确认将 ${studentName(row)} 的密码重置为初始密码？`)) return;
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
    if (!await confirmDialog(`确认创建虚拟班级“${name}”，所属${grade ? gradeNameOf(grade) : '所选年级'}？`)) return;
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
      if (!await confirmDialog(`确认删除虚拟班级“${classNameOf(current)}”？已有学生和教学数据不会被静默迁移。`)) return;
      await client.request('workbench/virtual-class-delete', { classId, classType: 2 }, { confirmed: true });
      setNotice('虚拟班级已删除，请刷新账号班级列表。');
    });
  };

  const loadGroups = async () => {
    await run(async () => {
      await readGroups();
      setGroup(null);
    });
  };

  const editGroup = (row?: Row) => {
    const members = list(row?.stu_list).flatMap(member => {
      const memberId = Number(member.id ?? member.stu_id);
      const listed = rows.find(student => studentId(student) === memberId);
      return memberId > 0 ? [{ ...(listed || {}), id: memberId, role: Number(member.role) || 1 }] : [];
    });
    setGroup(row || {}); setGroupName(str(row?.name));
    setGroupMembers(members.length ? members : rows.map(student => ({ ...student, role: 1 })));
  };

  const saveGroup = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const students = groupMembers.filter(member => studentId(member) > 0).map(member => ({ id: studentId(member), role: Number(member.role) }));
    if (!groupName.trim() || !students.some(member => member.role === 2) || !students.some(member => member.role === 1)) {
      setError('小组需要名称、组长和至少一名组员'); return;
    }
    const leader = rows.find(student => studentId(student) === students.find(member => member.role === 2)?.id);
    if (!await confirmDialog('确认保存小组“' + groupName.trim() + '”？成员 ' + students.length + ' 人，组长 ' + (leader ? studentName(leader) : '已选学生'))) return;
    await run(async () => {
      await client.request('workbench/roster-group-save', { classId, groupId: Number(group?.id) || 0, name: groupName.trim(), students }, { confirmed: true });
      let saved: Row[];
      try { saved = await readGroups(); }
      catch (reason) {
        if (reason instanceof ClientError && reason.status === 401) onExpired();
        setNotice('小组写入已成功，但列表回读失败。请刷新后手动核对，不要重复保存。' + describe(reason));
        return;
      }
      const groupId = Number(group?.id);
      const found = saved.find(row => groupId
        ? Number(row.id) === groupId
        : str(row.name).trim() === groupName.trim());
      setNotice(found ? '小组已保存并通过列表回读。' : '小组写入已成功，但列表回读未找到该小组，请手动核对。');
      setGroup(null);
    });
  };

  const deleteGroup = async () => {
    const groupId = Number(group?.id);
    if (!groupId) return;
    if (!await confirmDialog('确认删除小组“' + str(group?.name) + '”？')) return;
    await run(async () => {
      await client.request('workbench/roster-group-delete', { groupId }, { confirmed: true });
      let saved: Row[];
      try { saved = await readGroups(); }
      catch (reason) {
        if (reason instanceof ClientError && reason.status === 401) onExpired();
        setNotice('小组删除已提交，但列表回读失败。请刷新后手动核对，不要重复删除。' + describe(reason));
        return;
      }
      setNotice(saved.some(row => Number(row.id) === groupId)
        ? '小组删除已提交，但列表回读仍找到该小组，请手动核对。'
        : '小组已删除并通过列表回读。');
      setGroup(null);
    });
  };

  const loadLabels = async (subjectId = labelSubjectId) => {
    if (!subjectId) return;
    await run(async () => {
      await readLabels(subjectId);
      setLabel(null);
    });
  };

  const openLabels = async () => {
    await run(async () => {
      const value = list(await client.request<Row[]>('classroom/subjects', { classId }));
      const nextSubjects = value.length ? value : list(await client.request<Row[]>('workbench/school-subjects', {}));
      setSubjects(nextSubjects);
      const first = subjectIdOf(nextSubjects[0] || {}) || 0;
      if (first) await readLabels(first);
      else { setLabelSubjectId(0); setLabels([]); }
    });
  };

  const editLabel = (row?: Row) => {
    setLabel(row || {}); setLabelName(str(row?.name));
    setLabelStudents(list(row?.stu_list).map(student => Number(student.stu_id ?? student.id)).filter(Boolean));
  };

  const saveLabel = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!labelName.trim() || !labelSubjectId) { setError('请填写标签名称并选择学科'); return; }
    if (!await confirmDialog('确认保存标签“' + labelName.trim() + '”，关联 ' + labelStudents.length + ' 名学生？')) return;
    await run(async () => {
      await client.request('workbench/roster-label-save', { labelId: Number(label?.id) || 0, name: labelName.trim(), classId, subjectId: labelSubjectId, studentIds: labelStudents }, { confirmed: true });
      let saved: Row[];
      try { saved = await readLabels(labelSubjectId); }
      catch (reason) {
        if (reason instanceof ClientError && reason.status === 401) onExpired();
        setNotice('班级标签写入已成功，但列表回读失败。请刷新后手动核对，不要重复保存。' + describe(reason));
        return;
      }
      const labelId = Number(label?.id);
      const found = saved.find(row => labelId
        ? Number(row.id) === labelId
        : str(row.name).trim() === labelName.trim());
      setNotice(found ? '班级标签已保存并通过列表回读。' : '班级标签写入已成功，但列表回读未找到该标签，请手动核对。');
      setLabel(null);
    });
  };

  const deleteLabel = async () => {
    const labelId = Number(label?.id);
    if (!labelId) return;
    if (!await confirmDialog('确认删除标签“' + str(label?.name) + '”？')) return;
    await run(async () => {
      await client.request('workbench/roster-label-delete', { labelId, classId, subjectId: labelSubjectId }, { confirmed: true });
      let saved: Row[];
      try { saved = await readLabels(labelSubjectId); }
      catch (reason) {
        if (reason instanceof ClientError && reason.status === 401) onExpired();
        setNotice('班级标签删除已提交，但列表回读失败。请刷新后手动核对，不要重复删除。' + describe(reason));
        return;
      }
      setNotice(saved.some(row => Number(row.id) === labelId)
        ? '班级标签删除已提交，但列表回读仍找到该标签，请手动核对。'
        : '班级标签已删除并通过列表回读。');
      setLabel(null);
    });
  };

  const chosenPersonalIds = (value: Row[]) => value.flatMap(subject => list(subject.label_list)
    .filter(label => Number(label.status) === 1)
    .map(label => Number(label.id ?? label.label_id)))
    .filter(Boolean);
  const openPersonalLabels = async (row: Row) => {
    await run(async () => {
      const value = list(await client.request<Row[]>('workbench/roster-student-labels', { classId, studentId: studentId(row) }));
      const chosen = chosenPersonalIds(value);
      setStudentLabel(row); setPersonalLabels(value); setPersonalIds(chosen); setOriginalPersonalIds(chosen);
    });
  };

  const savePersonalLabels = async () => {
    if (!studentLabel) return;
    const added = personalIds.filter(labelId => !originalPersonalIds.includes(labelId)).length;
    const removed = originalPersonalIds.filter(labelId => !personalIds.includes(labelId)).length;
    if (!await confirmDialog('确认更新 ' + studentName(studentLabel) + ' 的个人标签？新增 ' + added + '、移除 ' + removed + '。')) return;
    await run(async () => {
      const submitted = [...personalIds];
      await client.request('workbench/roster-student-label-save', { classId, studentId: studentId(studentLabel), labelIds: submitted }, { confirmed: true });
      let value: Row[];
      try {
        value = list(await client.request<Row[]>('workbench/roster-student-labels', { classId, studentId: studentId(studentLabel) }));
      } catch (reason) {
        if (reason instanceof ClientError && reason.status === 401) onExpired();
        setNotice('写入已成功，但标签回读失败。请刷新后手动核对，不要重复保存。' + describe(reason));
        return;
      }
      const saved = chosenPersonalIds(value);
      setPersonalLabels(value); setPersonalIds(saved); setOriginalPersonalIds(saved);
      const same = saved.length === submitted.length && saved.every(labelId => submitted.includes(labelId));
      setNotice(same ? '个人标签已保存并通过回读。' : '写入已成功，但标签回读与提交不一致，请手动核对。');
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
      <ul className="tile-list">{rows.map((row, index) => <li className="item" key={studentId(row) || index}><label className="check"><input type="checkbox" checked={selected.includes(studentId(row))} onChange={event => setSelected(value => event.target.checked ? [...value, studentId(row)] : value.filter(id => id !== studentId(row)))} />{studentName(row)} <small>{studentUsername(row)}</small></label><div className="actions"><button disabled={busy} onClick={() => void openPersonalLabels(row)}>个人标签</button><button disabled={busy || !studentUsername(row)} onClick={() => void resetPassword(row)}>重置密码</button></div></li>)}</ul>
    </section>
    <section className="subpanel"><div className="between"><h3>小组</h3><div className="actions"><button disabled={busy} onClick={() => void loadGroups()}>读取小组</button><button disabled={busy || !rows.length} onClick={() => editGroup()}>新建小组</button></div></div>
      {group && <form className="stack" onSubmit={event => void saveGroup(event)}><label>小组名称<input value={groupName} maxLength={10} onChange={event => setGroupName(event.target.value)} required /></label><div className="tile-list">{rows.map(row => { const member = groupMembers.find(item => studentId(item) === studentId(row)); return <label className="check" key={studentId(row)}><input type="checkbox" checked={Boolean(member)} onChange={event => setGroupMembers(value => event.target.checked ? [...value, { ...row, role: 1 }] : value.filter(item => studentId(item) !== studentId(row)))} />{studentName(row)} <select disabled={!member} value={member ? Number(member.role) : 1} onChange={event => setGroupMembers(value => value.map(item => studentId(item) === studentId(row) ? { ...item, role: Number(event.target.value) } : item))}><option value="1">组员</option><option value="2">组长</option></select></label>; })}</div><div className="actions"><button className="primary" disabled={busy}>保存小组</button>{Number(group.id) > 0 && <button type="button" className="danger" disabled={busy} onClick={() => void deleteGroup()}>删除小组</button>}<button type="button" onClick={() => setGroup(null)}>关闭</button></div></form>}
      {groups.length > 0 && <ul className="tile-list">{groups.map((row, index) => <li className="item" key={Number(row.id) || index}><span>{str(row.name)} · {list(row.stu_list).length} 人</span><button disabled={busy} onClick={() => editGroup(row)}>编辑</button></li>)}</ul>}
    </section>
    <section className="subpanel"><div className="between"><h3>班级标签</h3><div className="actions"><button disabled={busy} onClick={() => void openLabels()}>读取标签</button>{subjects.length > 0 && <select value={labelSubjectId} onChange={event => void loadLabels(Number(event.target.value))}>{subjects.map((row, index) => <option key={subjectIdOf(row) || index} value={subjectIdOf(row)}>{subjectNameOf(row)}</option>)}</select>}{labelSubjectId > 0 && <button disabled={busy} onClick={() => editLabel()}>新建标签</button>}</div></div>
      {label && <form className="stack" onSubmit={event => void saveLabel(event)}><label>标签名称<input value={labelName} maxLength={10} onChange={event => setLabelName(event.target.value)} required /></label><div className="actions">{rows.map(row => <label className="check" key={studentId(row)}><input type="checkbox" checked={labelStudents.includes(studentId(row))} onChange={event => setLabelStudents(value => event.target.checked ? [...value, studentId(row)] : value.filter(id => id !== studentId(row)))} />{studentName(row)}</label>)}</div><div className="actions"><button className="primary" disabled={busy}>保存标签</button>{Number(label.id) > 0 && <button type="button" className="danger" disabled={busy} onClick={() => void deleteLabel()}>删除标签</button>}<button type="button" onClick={() => setLabel(null)}>关闭</button></div></form>}
      {labels.length > 0 && <ul className="tile-list">{labels.map((row, index) => <li className="item" key={Number(row.id) || index}><span>{str(row.name)} · {list(row.stu_list).length} 人</span><button disabled={busy} onClick={() => editLabel(row)}>编辑</button></li>)}</ul>}
    </section>
    {studentLabel && <section className="subpanel"><div className="between"><h3>{studentName(studentLabel)}的个人标签</h3><button onClick={() => setStudentLabel(null)}>关闭</button></div><div className="tile-list">{personalLabels.flatMap(subject => list(subject.label_list).map(row => <label className="check" key={field(subject,'subject_name') + ':' + Number(row.id)}><input type="checkbox" checked={personalIds.includes(Number(row.id))} onChange={event => setPersonalIds(value => event.target.checked ? [...value, Number(row.id)] : value.filter(id => id !== Number(row.id)))} />{field(subject,'subject_name')} · {str(row.name)}</label>))}</div><button className="primary" disabled={busy} onClick={() => void savePersonalLabels()}>保存完整个人标签</button></section>}
    <section className="subpanel"><div className="between"><h3>虚拟班级</h3><div className="actions"><button disabled={busy} onClick={() => void openVirtualClass()}>新建虚拟班</button>{classId > 0 && <button className="danger" disabled={busy} onClick={() => void deleteVirtualClass()}>删除当前虚拟班</button>}</div></div>
      {virtualSubjects.length > 0 && grades.length > 0 && <form className="stack" onSubmit={event => void createVirtualClass(event)}><label>班级名称<input name="name" maxLength={10} required /></label><label>所属年级<select name="gradeId" required defaultValue=""><option value="">请选择</option>{grades.map((row, index) => <option key={gradeIdOf(row) || index} value={gradeIdOf(row)}>{gradeNameOf(row)}</option>)}</select></label><fieldset><legend>学科</legend><div className="actions">{virtualSubjects.map((row, index) => <label className="check" key={subjectIdOf(row) || index}><input type="checkbox" checked={virtualSubjectIds.includes(subjectIdOf(row))} onChange={event => setVirtualSubjectIds(value => event.target.checked ? [...value, subjectIdOf(row)] : value.filter(id => id !== subjectIdOf(row)))} />{subjectNameOf(row)}</label>)}</div></fieldset><button className="primary" disabled={busy}>创建虚拟班级</button></form>}
    </section>
  </div>;
}
