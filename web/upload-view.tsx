import { confirmDialog } from './dialog';
import { useCallback, useEffect, useRef, useState } from 'react';
import { asRow, Client, ClientError, describe, list, str } from './client';
import type { Row } from './client';
import { FileTypeIcon } from './icons';

const CHUNK = 8 * 1024 * 1024;
const MATERIAL_TYPES: [number, string][] = [[1, '微课'], [2, '影音'], [3, '课件'], [4, '教案'], [5, '其它'], [6, '工具']];
const megabytes = (bytes: number) => (bytes / 1024 / 1024).toFixed(1) + ' MB';

// Sends the file in slices; only a transport interruption is retried, and only for the slice that failed.
export async function sendFile(client: Client, path: (offset: number) => string, file: File, onProgress: (percent: number) => void) {
  for (let offset = 0; offset < file.size; offset += CHUNK) {
    const length = Math.min(CHUNK, file.size - offset);
    for (let attempt = 0; ; attempt += 1) {
      try { await client.upload(path(offset), file, offset, length); break; }
      catch (error) { if (attempt >= 2 || !(error instanceof ClientError) || error.status !== 0) throw error; }
    }
    onProgress(Math.round(((offset + length) / file.size) * 100));
  }
}

function useRequest(client: Client, onExpired: () => void) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const request = useCallback(async <T,>(endpoint: string, input: Row = {}, confirmText = ''): Promise<T | undefined> => {
    if (confirmText && !await confirmDialog(confirmText)) return;
    setBusy(true); setError(''); setNotice('');
    try { return await client.request<T>('workbench/' + endpoint, input, { confirmed: Boolean(confirmText) }); }
    catch (requestError) { setError(describe(requestError)); if (requestError instanceof ClientError && requestError.status === 401) onExpired(); }
    finally { setBusy(false); }
  }, [client, onExpired]);
  return { busy, setBusy, error, setError, notice, setNotice, request };
}

export function RecordedUploadPanel({ client, onExpired, onDone }: { client: Client; onExpired: () => void; onDone: () => void }) {
  const { busy, setBusy, error, setError, notice, setNotice, request } = useRequest(client, onExpired);
  const [options, setOptions] = useState<Row | null>(null), [task, setTask] = useState<Row | null>(null), [startError, setStartError] = useState('');
  const [file, setFile] = useState<File | null>(null), [title, setTitle] = useState(''), [gradeId, setGradeId] = useState(0), [subjectId, setSubjectId] = useState(0), [courseType, setCourseType] = useState(1), [concept, setConcept] = useState('');
  const [transfer, setTransfer] = useState(0);
  const wasActive = useRef(false);
  const status = useCallback(async () => {
    const value = await request<Row>('recorded-upload-status');
    if (!value) return;
    const next = value.task ? asRow(value.task) : null;
    setTask(next); setStartError(str(value.startError));
    if (wasActive.current && !next) { setNotice('上传完成，等待转码。'); onDone(); }
    wasActive.current = Boolean(next?.active);
  }, [request, onDone]);
  useEffect(() => {
    void (async () => {
      const value = await request<Row>('recorded-upload-options');
      if (value) { setOptions(value); setGradeId(Number(list(value.grades)[0]?.id) || 0); setSubjectId(Number(list(value.subjects)[0]?.id) || 0); }
      await status();
    })();
  }, []);
  useEffect(() => {
    if (!task?.active) return;
    const timer = setInterval(() => { void status(); }, 1000);
    return () => clearInterval(timer);
  }, [task?.active, task?.phase, status]);
  const transferFile = async (uploadId: string, source: File) => {
    setBusy(true); setTransfer(0);
    try { await sendFile(client, offset => 'upload/recorded/' + uploadId + '/' + offset, source, setTransfer); }
    catch (transferError) { setError(describe(transferError) + '；可刷新状态后继续上传'); }
    finally { setBusy(false); setTransfer(0); await status(); }
  };
  const submit = async () => {
    if (!file) { setError('请选择视频文件'); return; }
    const prepared = await request<Row>('recorded-upload-prepare', { fileName: file.name, fileSize: file.size, fileLastModified: file.lastModified, title, gradeId, subjectId, courseType, teachingConcept: concept }, `确认上传录播「${title}」（${file.name}，${megabytes(file.size)}）？`);
    if (!prepared) return;
    await transferFile(str(prepared.uploadId), file);
  };
  const resume = async () => {
    if (task?.needsFile && !file) { setError('请重新选择原视频文件后继续'); return; }
    const value = await request<Row>('recorded-upload-resume', {}, `确认从断点继续上传「${str(task?.title)}」？`);
    if (!value) return;
    if (str(value.uploadId) && file) await transferFile(str(value.uploadId), file);
    else await status();
  };
  const control = async (endpoint: 'recorded-upload-pause' | 'recorded-upload-cancel', confirmText: string) => {
    const value = await request<Row>(endpoint, {}, confirmText);
    if (value) { setNotice(endpoint === 'recorded-upload-cancel' ? '上传已取消，文件已清理。' : '上传已暂停。'); await status(); }
  };
  const grades = list(options?.grades), subjects = list(options?.subjects), types = list(options?.courseTypes);
  return <section className="panel"><h2>上传录播</h2>
    {error && <p role="alert" className="message error">{error}</p>}{notice && <p role="status" className="message">{notice}</p>}{startError && <p role="alert" className="message error">{startError}</p>}
    {task ? <div className="stack"><p className="file-line"><FileTypeIcon compact name={str(task.fileName)} /><span><strong>{str(task.title)}</strong> · {str(task.fileName)} · {megabytes(Number(task.fileSize) || 0)}</span></p>
      <p>{str(task.phaseLabel)} · {str(task.progress)}%</p><span className="meter" role="img" aria-label={`上传进度 ${str(task.progress)}%`}><span className="meter-fill" style={{ width: Math.max(0, Math.min(100, Number(task.progress) || 0)) + '%' }} /></span>
      {transfer > 0 && <p className="muted">正在上传：{transfer}%</p>}{str(task.error) && <p className="message error">{str(task.error)}</p>}
      <div className="actions"><button disabled={busy || !task.canPause} onClick={() => void control('recorded-upload-pause', '确认暂停上传？')}>暂停</button><button disabled={busy || !task.canResume} onClick={() => void resume()}>继续</button><button className="danger" disabled={busy || !task.canCancel} onClick={() => void control('recorded-upload-cancel', '确认取消上传并删除已上传的录播文件？')}>取消上传</button><button disabled={busy} onClick={() => void status()}>刷新状态</button></div>
      {task.needsFile === true && <label>重新选择原视频文件<input type="file" accept=".mp4,.mov,.avi,.mkv,.ts,.wmv" onChange={event => setFile(event.target.files?.[0] || null)} /></label>}
    </div> : <div className="stack">
      <label>视频文件（MP4、MOV、AVI、MKV、TS、WMV，不超过 20GB）<input type="file" accept=".mp4,.mov,.avi,.mkv,.ts,.wmv" onChange={event => { const next = event.target.files?.[0] || null; setFile(next); if (next && !title) setTitle(next.name.replace(/\.[^.]+$/, '').slice(0, 100)); }} /></label>
      <div className="form-row"><label>课堂名称<input value={title} maxLength={100} onChange={event => setTitle(event.target.value)} /></label>
        <label>年级<select value={gradeId} onChange={event => setGradeId(Number(event.target.value))}>{grades.map(row => <option key={str(row.id)} value={Number(row.id)}>{str(row.name)}</option>)}</select></label>
        <label>学科<select value={subjectId} onChange={event => setSubjectId(Number(event.target.value))}>{subjects.map(row => <option key={str(row.id)} value={Number(row.id)}>{str(row.name)}</option>)}</select></label>
        <label>课堂类型<select value={courseType} onChange={event => setCourseType(Number(event.target.value))}>{types.map(row => <option key={str(row.id)} value={Number(row.id)}>{str(row.name)}</option>)}</select></label></div>
      <label>教学思路（选填）<input value={concept} maxLength={200} onChange={event => setConcept(event.target.value)} /></label>
      <div className="save-bar"><span>支持断点续传，刷新页面后可继续上传。</span><button className="primary" disabled={busy || !file || !title || !gradeId || !subjectId} onClick={() => void submit()}>确认上传</button></div>
    </div>}
  </section>;
}

export function MaterialUploadPanel({ client, onExpired, onDone }: { client: Client; onExpired: () => void; onDone: () => void }) {
  const { busy, setBusy, error, setError, notice, setNotice, request } = useRequest(client, onExpired);
  const [options, setOptions] = useState<Row | null>(null), [catalogId, setCatalogId] = useState(0), [files, setFiles] = useState<File[]>([]);
  const [session, setSession] = useState<Row | null>(null), [transfer, setTransfer] = useState<Record<number, number>>({}), [edits, setEdits] = useState<Record<number, Row>>({});
  const status = useCallback(async () => {
    const value = await request<Row>('material-upload-status');
    if (value) setSession(str(value.uploadId) ? value : null);
  }, [request]);
  useEffect(() => {
    void (async () => {
      const value = await request<Row>('material-upload-options');
      if (value) { setOptions(value); setCatalogId(Number(list(value.chapters)[0]?.id) || 0); }
      await status();
    })();
  }, []);
  const uploading = list(session?.files).some(row => row.state === 'uploading');
  useEffect(() => {
    if (!uploading) return;
    const timer = setInterval(() => { void status(); }, 1000);
    return () => clearInterval(timer);
  }, [uploading, status]);
  const submit = async () => {
    if (!files.length) { setError('请选择素材文件'); return; }
    const chapter = list(options?.chapters).find(row => Number(row.id) === catalogId);
    const prepared = await request<Row>('material-upload-prepare', { files: files.map(item => ({ name: item.name, size: item.size })), catalogId, gradeId: Number(options?.gradeId) }, `确认把 ${files.length} 个文件上传并准备登记到「${str(chapter?.name)}」？`);
    if (!prepared) return;
    const uploadId = str(prepared.uploadId);
    setBusy(true);
    try {
      for (const item of files) {
        const index = files.indexOf(item);
        setTransfer(current => ({ ...current, [index]: 0 }));
        await sendFile(client, offset => 'upload/material/' + uploadId + '/' + index + '/' + offset, item, percent => setTransfer(current => ({ ...current, [index]: percent })));
      }
    } catch (transferError) { setError(describe(transferError) + '；可刷新状态后重新选择文件'); }
    finally { setBusy(false); setTransfer({}); await status(); }
  };
  const register = async () => {
    const rows = list(session?.files);
    const chapter = list(options?.chapters).find(row => Number(row.id) === Number(session?.catalogId));
    const result = await request<Row>('material-upload-register', { uploadId: str(session?.uploadId), items: rows.map(row => ({ index: Number(row.index), ...asRow(edits[Number(row.index)]) })) }, `确认把 ${rows.length} 个素材登记到「${str(chapter?.name)}」？`);
    if (!result) return;
    setNotice(str(result.message) || '素材已登记。');
    setFiles([]); setEdits({});
    await status();
    onDone();
  };
  const rows = list(session?.files);
  return <section className="panel"><h2>上传素材</h2>
    {error && <p role="alert" className="message error">{error}</p>}{notice && <p role="status" className="message">{notice}</p>}
    {rows.length ? <div className="stack"><div className="scroll-table"><table><thead><tr><th scope="col">文件</th><th scope="col">名称</th><th scope="col">分类</th><th scope="col">共享</th><th scope="col">状态</th></tr></thead><tbody>{rows.map(row => { const index = Number(row.index), edit = edits[index] || {}; return <tr key={index}>
      <th scope="row"><span className="file-cell"><FileTypeIcon compact name={str(row.name)} /><span>{str(row.name)} · {megabytes(Number(row.bytes) || 0)}</span></span></th>
      <td><input value={str(edit.name ?? row.name)} maxLength={20} onChange={event => setEdits({ ...edits, [index]: { ...edit, name: event.target.value } })} /></td>
      <td><select value={Number(edit.materialType ?? row.materialType)} onChange={event => setEdits({ ...edits, [index]: { ...edit, materialType: Number(event.target.value) } })}>{MATERIAL_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></td>
      <td><select value={Number(edit.share ?? 2)} onChange={event => setEdits({ ...edits, [index]: { ...edit, share: Number(event.target.value) } })}><option value={1}>共享</option><option value={2}>不共享</option></select></td>
      <td>{str(row.state) === 'uploaded' ? '已上传' : str(row.state) === 'uploading' ? `上传中 ${str(row.progress)}%` : str(row.state) === 'uncertain' ? '结果未知，请到网页核对' : str(row.state) === 'failed' ? '失败：' + str(row.error) : transfer[index] ? `发送中 ${transfer[index]}%` : '等待上传'}</td></tr>; })}</tbody></table></div>
      <div className="save-bar"><span>上传结果未知的文件不会自动重试；全部上传完成后才能登记。</span><button disabled={busy} onClick={() => void status()}>刷新状态</button><button className="primary" disabled={busy || !rows.length || rows.some(row => row.state !== 'uploaded')} onClick={() => void register()}>确认登记</button></div></div>
    : <div className="stack"><div className="form-row"><label>目标章节<select value={catalogId} onChange={event => setCatalogId(Number(event.target.value))}>{list(options?.chapters).map(row => <option key={str(row.id)} value={Number(row.id)}>{'—'.repeat(Number(row.depth) || 0)} {str(row.name)}</option>)}</select></label>
      <label>素材文件（单个小于 400MB，最多 20 个）<input type="file" multiple onChange={event => setFiles(Array.from(event.target.files || []))} /></label></div>
      {files.length > 0 && <p className="muted file-picks">已选择 {files.length} 个文件：{files.map(item => <span className="file-cell" key={item.name + ':' + item.lastModified}><FileTypeIcon compact name={item.name} /><span>{item.name}</span></span>)}</p>}
      <div className="save-bar"><span>上传后可修改名称、分类和共享设置，再统一登记。</span><button className="primary" disabled={busy || !files.length || !catalogId} onClick={() => void submit()}>上传文件</button></div></div>}
  </section>;
}
