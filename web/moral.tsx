import { confirmDialog } from './dialog';
import { useState } from 'react';
import { asRow, Client, ClientError, describe, field, list, str } from './client';
import type { Row } from './client';
import { Data } from './classroom-view';

type Reload = () => Promise<boolean>;
type RunCheck = <T>(work: () => Promise<T>, done?: string) => Promise<T | undefined>;
type Leaf = { id: number; name: string; depth: number; node: Row };
type ClassRow = { id: number; name: string; grade: string; raw: Row };
type Cell = { score: string; desc: string; dirty: boolean };
type AddedTarget = { parentId: number; parentName: string; kind: 'leaf' | 'group' } | null;

const numeric = (value: unknown) => Number(value) || 0;
const idOf = (row: Row) => numeric(row.id ?? row.eid ?? row.pw_id ?? row.tmp_id ?? row.target_id ?? row.class_id ?? row.cls_id ?? row.stu_id ?? row.tea_id);
const targetId = (row: Row) => numeric(row.target_id ?? row.id);
const nameOf = (row: Row) => field(row, 'target_name', 'name', 'e_name', 'tmp_name', 'cls_name', 'class_name', 'stu_name', 'tea_name') || ('记录 ' + idOf(row));
const classOf = (row: Row): ClassRow => ({ id: numeric(row.cls_id ?? row.class_id ?? row.id), name: field(row, 'cls_name', 'class_name', 'name') || ('班级 ' + numeric(row.cls_id ?? row.class_id ?? row.id)), grade: field(row, 'grade_name'), raw: row });
const isLeaf = (row: Row) => numeric(row.is_node) === 1 || !list(row.children).length;

function leaves(value: unknown, depth = 0, result: Leaf[] = []): Leaf[] {
  list(value).forEach(node => {
    if (isLeaf(node) && targetId(node)) result.push({ id: targetId(node), name: nameOf(node), depth, node });
    leaves(node.children, depth + 1, result);
  });
  return result;
}

function classes(value: unknown): ClassRow[] {
  const result: ClassRow[] = [];
  const walk = (nodes: unknown, grade = '') => list(nodes).forEach(node => {
    const currentGrade = field(node, 'grade_name') || grade;
    const current = numeric(node.cls_id ?? node.class_id);
    if (current) result.push(classOf({ ...node, grade_name: currentGrade }));
    walk(node.children, currentGrade);
  });
  walk(value);
  return result;
}

function treeRows(value: unknown, depth = 0): { node: Row; depth: number }[] {
  return list(value).flatMap(node => [{ node, depth }, ...treeRows(node.children, depth + 1)]);
}

function FormMessage({ error, notice }: { error: string; notice: string }) {
  return <>{error && <p className="message error" role="alert">{error}</p>}{notice && <p className="message" role="status">{notice}</p>}</>;
}

function useMoralRequest(client: Client, onExpired: () => void) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const run: RunCheck = async (work, done) => {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const value = await work();
      if (done) setNotice(done);
      return value;
    } catch (reason) {
      setError(describe(reason));
      if (reason instanceof ClientError && reason.status === 401) onExpired();
    } finally { setBusy(false); }
  };
  return { busy, error, notice, setError, setNotice, run };
}

export function MoralEvaluatePanel({ client, rows, onReload, onExpired }: { client: Client; rows: Row[]; onReload: Reload; onExpired: () => void }) {
  const { busy, error, notice, setError, setNotice, run } = useMoralRequest(client, onExpired);
  const [editing, setEditing] = useState<Row | null>(null);
  const [cells, setCells] = useState<Cell[][]>([]);
  const [targets, setTargets] = useState<Leaf[]>([]);
  const [targetClasses, setTargetClasses] = useState<ClassRow[]>([]);

  const open = async (row?: Row) => {
    await run(async () => {
      const info = asRow(await client.request<Row>('workbench/moral-evaluate-edit', { id: numeric(row?.eid), date: field(row || {}, 'date') }));
      if (!row && numeric(info.tmpStatus) !== 1) throw new Error('请先在考评模板中启用模板，再录入德育考评');
      const leafRows = leaves(info.targets), classRows = classes(info.classes);
      if (!leafRows.length) throw new Error('当前模板没有可用评分指标');
      if (!classRows.length) throw new Error('当前没有可录入考评的班级');
      const existing = list(info.details);
      setTargets(leafRows); setTargetClasses(classRows);
      setCells(classRows.map(cls => leafRows.map(target => {
        const hit = existing.find(item => numeric(item.cls_id) === cls.id && numeric(item.target_id) === target.id);
        return { score: hit ? (hit.score === null || hit.score === undefined ? '' : String(hit.score)) : '', desc: hit ? str(hit.desc) : '', dirty: false };
      })));
      setEditing({ ...info, name: str(info.name) || field(info, 'tmpName') || '德育考评', date: field(info, 'date') || new Date().toISOString().slice(0, 10) });
    });
  };

  const change = (classIndex: number, targetIndex: number, key: 'score' | 'desc', value: string) => {
    setCells(current => current.map((row, rowIndex) => rowIndex !== classIndex ? row : row.map((cell, cellIndex) => cellIndex === targetIndex ? { ...cell, [key]: value, dirty: true } : cell)));
  };

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editing) return;
    const name = str(new FormData(event.currentTarget).get('name')).trim();
    if (!name) { setError('考评名称不能为空'); return; }
    const details: Row[] = [];
    cells.forEach((row, classIndex) => row.forEach((cell, targetIndex) => {
      if (!cell.dirty && cell.score === '' && !cell.desc) return;
      details.push({ cls_id: targetClasses[classIndex].id, target_id: targets[targetIndex].id, score: Number(cell.score) || 0, desc: cell.desc });
    }));
    if (!details.length) { setError('请填写至少一个班级的指标分数'); return; }
    if (!await confirmDialog(`确认保存考评“${name}”？将提交 ${details.length} 个已填写或已修改单元格。`)) return;
    await run(async () => {
      await client.request('workbench/moral-evaluate-save', { id: numeric(editing.eid), name, details }, { confirmed: true });
      setEditing(null); setCells([]);
      const reloaded = await onReload();
      setNotice(reloaded ? '考评已保存，并已重新查询列表。' : '考评已保存，但列表刷新失败，请手动核对。');
    });
  };

  return <div className="moral-panel">
    <FormMessage error={error} notice={notice} />
    <div className="actions"><button className="primary" disabled={busy} onClick={() => void open()}>新建考评</button></div>
    <ul className="tile-list">{rows.map((row, index) => <li className="item" key={idOf(row) || index}><div><strong>{nameOf(row)}</strong><div className="muted">{field(row, 'date') || '日期未知'} · {field(row, 'tmp_name') || '模板未知'} · {field(row, 'type_name') || ({1:'日考评',2:'周汇总',3:'月汇总'} as Record<number,string>)[numeric(row.type)] || '考评'}</div></div><button disabled={busy || !idOf(row)} onClick={() => void open(row)}>编辑考评</button></li>)}</ul>
    {!rows.length && <p className="empty">暂无德育考评记录。</p>}
    {editing && <section className="subpanel"><div className="between"><h3>{numeric(editing.eid) ? '编辑德育考评' : '新建德育考评'}</h3><button onClick={() => { setEditing(null); setCells([]); }}>关闭</button></div>
      <form className="stack" onSubmit={event => void save(event)}><div className="form-row"><label>考评名称<input name="name" defaultValue={str(editing.name)} maxLength={30} required /></label><span className="pill">{field(editing, 'tmpName') || '已启用模板'}</span><span className="pill">{targetClasses.length} 班 · {targets.length} 个评分项</span></div>
        <p className="muted">已有分值会保留。只提交已有内容或本次修改的单元格，清空已有值会保存为 0。</p><div className="scroll-table"><table><caption>{field(editing, 'date') || '考评日期'}</caption><thead><tr><th>班级</th>{targets.map(target => <th key={target.id}>{target.name}<small>分值/评语</small></th>)}</tr></thead><tbody>{targetClasses.map((cls, classIndex) => <tr key={cls.id}><th>{cls.name}{cls.grade && <small>{cls.grade}</small>}</th>{targets.map((target, targetIndex) => <td key={target.id}><input aria-label={`${cls.name} ${target.name} 分值`} type="number" step="0.1" value={cells[classIndex]?.[targetIndex]?.score || ''} onChange={event => change(classIndex, targetIndex, 'score', event.target.value)} /><input aria-label={`${cls.name} ${target.name} 评语`} maxLength={20} placeholder="评语" value={cells[classIndex]?.[targetIndex]?.desc || ''} onChange={event => change(classIndex, targetIndex, 'desc', event.target.value)} /></td>)}</tr>)}</tbody></table></div><button className="primary" disabled={busy}>确认并保存考评</button></form>
    </section>}
  </div>;
}

export function MoralEvaluateDetail({ client, detail, onExpired }: { client: Client; detail: Row; onExpired: () => void }) {
  const { busy, error, notice, run } = useMoralRequest(client, onExpired);
  const [classDetail, setClassDetail] = useState<Row | null>(null), [exported, setExported] = useState<Row | null>(null);
  const eid = numeric(detail.eid), targetRows = list(detail.targets), classRows = list(detail.classes);
  return <div className="stack"><FormMessage error={error} notice={notice} /><div className="actions"><button disabled={busy} onClick={() => void run(async () => setExported(asRow(await client.request<Row>('workbench/moral-evaluate-export', { id: eid }))))}>预览导出表格</button></div>
    <div className="scroll-table"><table><thead><tr><th>班级</th>{targetRows.map(target => <th key={targetId(target)}>{nameOf(target)}</th>)}<th>合计</th><th>操作</th></tr></thead><tbody>{classRows.map((cls, index) => <tr key={numeric(cls.cls_id ?? cls.id) || index}><th>{nameOf(cls)}</th>{targetRows.map(target => { const hit = list(cls.target_list).find(item => numeric(item.target_id) === targetId(target)); return <td key={targetId(target)}>{str(hit?.score) || '0'}</td>; })}<td>{str(cls.sum_score) || '-'}</td><td><button disabled={busy} onClick={() => void run(async () => setClassDetail(asRow(await client.request<Row>('workbench/moral-evaluate-class-detail', { id: eid, classId: numeric(cls.cls_id ?? cls.id) }))))}>班级细项</button></td></tr>)}</tbody></table></div>
    {classDetail && <section className="subpanel"><div className="between"><h3>班级细项</h3><button onClick={() => setClassDetail(null)}>关闭</button></div><Data data={classDetail} /></section>}
    {exported && <section className="subpanel"><h3>导出表格预览</h3><p className="muted">这是服务端表格 JSON 预览，不是 XLSX 文件。</p><Data data={exported} /></section>}
  </div>;
}

export function MoralPraisePanel({ client, rows, onReload, onExpired }: { client: Client; rows: Row[]; onReload: Reload; onExpired: () => void }) {
  const { busy, error, notice, setError, setNotice, run } = useMoralRequest(client, onExpired);
  const [editing, setEditing] = useState<Row | null>(null), [classes, setClasses] = useState<ClassRow[]>([]), [students, setStudents] = useState<Row[]>([]), [targets, setTargets] = useState<Leaf[]>([]);
  const [classId, setClassId] = useState(0), [studentId, setStudentId] = useState(0), [targetValue, setTargetValue] = useState(0);
  const open = async (row?: Row) => {
    await run(async () => {
      const info = asRow(await client.request<Row>('workbench/moral-praise-edit', { id: numeric(row?.pw_id), date: field(row || {}, 'date') }));
      const classRows = list(info.classes).map(classOf);
      const availableClasses = classRows.length ? classRows : (await client.request<Row[]>('workbench/moral-praise-classes', {})).map(classOf);
      const currentClass = numeric(info.classId) || availableClasses[0]?.id || 0;
      const [pupils, leafRows] = await Promise.all([
        currentClass ? client.request<Row[]>('workbench/moral-praise-students', { classId: currentClass }) : Promise.resolve([]),
        Promise.resolve(leaves(info.targets)),
      ]);
      if (!leafRows.length) throw new Error('当前没有可用德育指标，请先在考评模板中配置');
      setClasses(availableClasses); setStudents(list(pupils)); setTargets(leafRows);
      setClassId(currentClass); setStudentId(numeric(info.studentId)); setTargetValue(numeric(info.targetId) || leafRows[0]?.id || 0);
      setEditing({ ...info, pwId: numeric(info.pwId) || numeric(row?.pw_id), pwType: numeric(info.pwType) === 2 ? 2 : 1, date: field(info, 'date') || new Date().toISOString().slice(0, 10), desc: field(info, 'desc') });
    });
  };
  const changeClass = async (classId: number) => {
    setClassId(classId); setStudentId(0); setStudents([]);
    await run(async () => setStudents(list(await client.request<Row[]>('workbench/moral-praise-students', { classId }))));
  };
  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (!editing) return;
    const form = new FormData(event.currentTarget), entry = {
      id: numeric(editing.pwId), pwType: Number(form.get('pwType')), classId, studentId,
      targetId: targetValue, date: str(form.get('date')), desc: str(form.get('desc')).trim(),
    };
    if (!entry.classId || !entry.targetId || !entry.date || !entry.desc) { setError('请选择班级、指标、日期并填写描述'); return; }
    const target = targets.find(row => row.id === entry.targetId), cls = classes.find(row => row.id === entry.classId);
    if (!await confirmDialog(`确认保存${entry.pwType === 1 ? '表扬' : '警示'}？\n${cls?.name || entry.classId} · ${target?.name || entry.targetId} · ${entry.date}\n${entry.desc}`)) return;
    await run(async () => {
      await client.request('workbench/moral-praise-save', entry, { confirmed: true });
      setEditing(null);
      const reloaded = await onReload();
      setNotice(reloaded ? '表扬或警示已保存，并已重新查询列表。' : '写入已成功，但列表刷新失败，请手动核对。');
    });
  };
  const remove = async (row: Row) => {
    if (!await confirmDialog(`确认删除“${field(row, 'desc') || nameOf(row)}”这条${numeric(row.pw_type) === 2 ? '警示' : '表扬'}记录？`)) return;
    await run(async () => {
      await client.request('workbench/moral-praise-delete', { id: numeric(row.pw_id ?? row.id) }, { confirmed: true });
      const reloaded = await onReload();
      setNotice(reloaded ? '记录已删除并重新查询。' : '删除已成功，但列表刷新失败，请手动核对。');
    });
  };
  return <div className="moral-panel"><FormMessage error={error} notice={notice} /><div className="actions"><button className="primary" disabled={busy} onClick={() => void open()}>新建表扬或警示</button></div>
    <ul className="tile-list">{rows.map((row, index) => <li className="item" key={idOf(row) || index}><div><strong>{numeric(row.pw_type) === 2 ? '警示' : '表扬'} · {field(row, 'desc') || nameOf(row)}</strong><div className="muted">{field(row, 'cls_name', 'class_name') || '班级未知'} · {field(row, 'relate_target', 'target_name') || '指标未知'} · {field(row, 'date')}</div></div><div className="actions"><button disabled={busy} onClick={() => void open(row)}>编辑</button><button className="danger" disabled={busy || !idOf(row)} onClick={() => void remove(row)}>删除</button></div></li>)}</ul>{!rows.length && <p className="empty">暂无表扬或警示记录。</p>}
    {editing && <section className="subpanel"><div className="between"><h3>{numeric(editing.pwId) ? '编辑表扬或警示' : '新建表扬或警示'}</h3><button onClick={() => setEditing(null)}>关闭</button></div><form className="stack" onSubmit={event => void save(event)}><div className="form-row"><label>类型<select name="pwType" defaultValue={String(numeric(editing.pwType) || 1)}><option value="1">表扬</option><option value="2">警示</option></select></label><label>班级<select value={classId} onChange={event => void changeClass(Number(event.target.value))}>{classes.map(cls => <option key={cls.id} value={cls.id}>{cls.name}</option>)}</select></label><label>学生<select value={studentId} onChange={event => setStudentId(Number(event.target.value))}><option value="0">不指定学生</option>{students.map((student, index) => <option key={numeric(student.stu_id ?? student.id) || index} value={numeric(student.stu_id ?? student.id)}>{nameOf(student)}</option>)}</select></label><label>指标<select value={targetValue} onChange={event => setTargetValue(Number(event.target.value))}>{targets.map(target => <option key={target.id} value={target.id}>{'—'.repeat(target.depth)} {target.name}</option>)}</select></label><label>日期<input name="date" type="date" defaultValue={str(editing.date)} required /></label><label>描述<input name="desc" maxLength={20} defaultValue={str(editing.desc)} required /></label></div><button className="primary" disabled={busy || !classes.length || !targets.length}>确认并保存</button></form></section>}
  </div>;
}

export function MoralTemplatePanel({ client, rows, onReload, onExpired }: { client: Client; rows: Row[]; onReload: Reload; onExpired: () => void }) {
  const { busy, error, notice, setError, setNotice, run } = useMoralRequest(client, onExpired);
  const [detail, setDetail] = useState<Row | null>(null), [tree, setTree] = useState<Row[]>([]), [removed, setRemoved] = useState<number[]>([]), [adding, setAdding] = useState<AddedTarget>(null);
  const [selected, setSelected] = useState<Row | null>(null);
  const open = async (row?: Row) => {
    await run(async () => {
      const info = asRow(await client.request<Row>('workbench/moral-template-detail', { id: numeric(row?.tmp_id) }));
      setDetail(info); setTree(list(info.targets)); setRemoved([]); setSelected(null); setAdding(null);
    });
  };
  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (!detail) return;
    const form = new FormData(event.currentTarget), name = str(form.get('name')).trim();
    if (!name) { setError('模板名称不能为空'); return; }
    const enabled = form.get('status') === 'on';
    if (!await confirmDialog(`确认保存模板“${name}”${enabled ? '并设为启用模板' : ''}？`)) return;
    await run(async () => {
      await client.request('workbench/moral-template-save', { id: numeric(detail.tmpId), currentId: numeric(detail.curTmpId), name, desc: str(form.get('desc')).trim(), status: enabled, statusSwitch: enabled !== (numeric(detail.status) === 1), isChange: removed.length ? 1 : 0, targets: tree, delTargets: removed }, { confirmed: true });
      setDetail(null);
      const reloaded = await onReload();
      setNotice(reloaded ? '德育模板已保存并重新查询。' : '模板已保存，但列表刷新失败，请手动核对。');
    });
  };
  const removeTarget = async (row: Row) => {
    if (!await confirmDialog(`确认标记删除指标“${nameOf(row)}”及其全部子指标？保存模板后生效。`)) return;
    const ids: number[] = []; const collect = (node: Row) => { const id = targetId(node); if (id) ids.push(id); list(node.children).forEach(collect); }; collect(row);
    const prune = (nodes: Row[]): Row[] => nodes.filter(node => targetId(node) !== targetId(row)).map(node => ({ ...node, children: prune(list(node.children)) }));
    setTree(prune(tree)); setRemoved(current => [...new Set([...current, ...ids])]); setSelected(null); setNotice('指标已标记删除，保存模板后生效。');
  };
  const addTarget = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (!detail || !adding) return;
    const form = new FormData(event.currentTarget), name = str(form.get('name')).trim(), score = Number(form.get('score')) || 0;
    if (!name) { setError('指标名称不能为空'); return; }
    if (!await confirmDialog(`确认在“${adding.parentName}”下新增${adding.kind === 'group' ? '指标组' : '评分项'}“${name}”？`)) return;
    await run(async () => {
      await client.request('workbench/moral-target-add', { id: numeric(detail.tmpId), name, desc: str(form.get('desc')).trim(), parentId: adding.parentId, score, kind: adding.kind }, { confirmed: true });
      const fresh = asRow(await client.request<Row>('workbench/moral-template-detail', { id: numeric(detail.tmpId) }));
      setDetail(fresh); setTree(list(fresh.targets)); setRemoved([]); setAdding(null);
      setNotice('指标已新增，并通过模板详情回读。');
    });
  };
  const removeTemplate = async (row: Row) => {
    if (!await confirmDialog(`确认删除模板“${nameOf(row)}”？正在使用的模板不应删除。`)) return;
    await run(async () => {
      await client.request('workbench/moral-template-delete', { id: numeric(row.tmp_id) }, { confirmed: true });
      const reloaded = await onReload(); setNotice(reloaded ? '模板已删除并重新查询。' : '删除已成功，但列表刷新失败，请手动核对。');
    });
  };
  const rowsTree = treeRows(tree);
  return <div className="moral-panel"><FormMessage error={error} notice={notice} /><div className="actions"><button className="primary" disabled={busy} onClick={() => void open()}>新建考评模板</button></div>
    <ul className="tile-list">{rows.map((row, index) => <li className="item" key={numeric(row.tmp_id) || index}><div><strong>{nameOf(row)}</strong><div className="muted">{numeric(row.status) === 1 ? '已启用' : numeric(row.is_use) === 1 ? '使用中' : '未启用'} · 模板 ID {numeric(row.tmp_id)}</div></div><div className="actions"><button disabled={busy} onClick={() => void open(row)}>编辑指标</button><button className="danger" disabled={busy || !numeric(row.tmp_id)} onClick={() => void removeTemplate(row)}>删除模板</button></div></li>)}</ul>{!rows.length && <p className="empty">暂无考评模板。</p>}
    {detail && <section className="subpanel"><div className="between"><h3>{numeric(detail.tmpId) ? '编辑德育模板' : '新建德育模板'}</h3><button onClick={() => setDetail(null)}>关闭</button></div><form className="stack" onSubmit={event => void save(event)}><div className="form-row"><label>模板名称<input name="name" defaultValue={str(detail.name)} maxLength={20} required /></label><label>说明<input name="desc" defaultValue={str(detail.desc)} maxLength={60} /></label><label className="check"><input name="status" type="checkbox" defaultChecked={numeric(detail.status) === 1} />启用模板</label></div>
      <div className="scroll-table"><table><thead><tr><th>层级指标</th><th>类型</th><th>分值</th><th>操作</th></tr></thead><tbody>{rowsTree.map(({ node, depth }, index) => <tr key={targetId(node) || index}><td style={{ paddingLeft: (depth * 1.2 + .5) + 'rem' }}>{targetId(node) ? <button className={selected && targetId(selected) === targetId(node) ? 'selected' : ''} onClick={() => setSelected(node)}>{nameOf(node)}</button> : nameOf(node)}</td><td>{isLeaf(node) ? '评分项' : '指标组'}</td><td>{field(node, 'target_score') || '-'}</td><td><button className="danger" disabled={busy || !targetId(node)} onClick={() => void removeTarget(node)}>标记删除</button></td></tr>)}</tbody></table></div>
      {numeric(detail.tmpId) > 0 && <div className="actions"><button type="button" disabled={busy || !selected || !targetId(selected)} onClick={() => setAdding({ parentId: targetId(selected || {}), parentName: nameOf(selected || {}), kind: 'leaf' })}>新增评分项</button><button type="button" disabled={busy || !selected || !targetId(selected)} onClick={() => setAdding({ parentId: targetId(selected || {}), parentName: nameOf(selected || {}), kind: 'group' })}>新增指标组</button></div>}
      {removed.length > 0 && <p className="message">已标记删除 {removed.length} 个指标，保存模板后生效。</p>}<button className="primary" disabled={busy}>确认并保存模板</button></form>
      {adding && <form className="form-row" onSubmit={event => void addTarget(event)}><span className="pill">在 {adding.parentName} 下新增</span><label>指标名称<input name="name" maxLength={40} required /></label><label>说明<input name="desc" maxLength={100} /></label>{adding.kind === 'leaf' && <label>分值<input name="score" type="number" defaultValue="0" /></label>}<button className="primary" disabled={busy}>确认新增</button><button type="button" onClick={() => setAdding(null)}>取消</button></form>}
    </section>}
  </div>;
}

export function MoralSettingsPanel({ client, onExpired }: { client: Client; onExpired: () => void }) {
  const { busy, error, notice, setError, setNotice, run } = useMoralRequest(client, onExpired);
  const [info, setInfo] = useState<Row | null>(null), [teachers, setTeachers] = useState<Row[]>([]), [selected, setSelected] = useState<number[]>([]);
  const load = async () => {
    await run(async () => {
      const [settings, available] = await Promise.all([
        client.request<Row>('workbench/moral-settings', {}),
        client.request<Row[]>('workbench/moral-teachers', {}),
      ]);
      const value = asRow(settings);
      setInfo(value); setTeachers(list(available));
      setSelected(list(value.tea_list).map(row => numeric(row.tea_id ?? row.id)).filter(Boolean));
    });
  };
  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (!await confirmDialog(`确认保存全校德育设置？将授权 ${selected.length} 名教师，可能改变其他人的设置权限。`)) return;
    await run(async () => {
      await client.request('workbench/moral-settings-save', { daySet: str(form.get('daySet')), weekSet: str(form.get('weekSet')), moonSet: str(form.get('moonSet')), teaIds: selected }, { confirmed: true });
      const fresh = asRow(await client.request<Row>('workbench/moral-settings', {}));
      setInfo(fresh); setSelected(list(fresh.tea_list).map(row => numeric(row.tea_id ?? row.id)).filter(Boolean));
      setNotice('德育设置已保存，并已重新读取核对。');
    });
  };
  const settings = asRow(info?.set_info);
  return <div className="moral-panel"><FormMessage error={error} notice={notice} /><div className="actions"><button disabled={busy} onClick={() => void load()}>{info ? '刷新设置' : '读取德育设置'}</button></div>
    {info && <form className="stack" onSubmit={event => void save(event)}><div className="form-row"><label>日命名<input name="daySet" defaultValue={str(settings.day_set)} required /></label><label>周命名<input name="weekSet" defaultValue={str(settings.week_set)} required /></label><label>月命名<input name="moonSet" defaultValue={str(settings.moon_set)} required /></label></div>
      <fieldset><legend>可管理德育设置的教师（{selected.length}）</legend><div className="actions">{teachers.map((teacher, index) => { const id = numeric(teacher.tea_id ?? teacher.id); return <label className="check" key={id || index}><input type="checkbox" checked={selected.includes(id)} onChange={event => setSelected(current => event.target.checked ? [...current, id] : current.filter(value => value !== id))} />{nameOf(teacher)}</label>; })}</div></fieldset><button className="primary" disabled={busy}>确认并保存全校设置</button></form>}
    {!info && !busy && <p className="empty">读取后编辑全校命名和教师授权。</p>}
  </div>;
}
