import { confirmDialog, promptDialog } from './dialog';
import { useEffect, useRef, useState } from 'react';
import { asRow, Client, ClientError, describe, field, list, str } from './client';
import type { Row } from './client';
import { sendFile } from './upload-view';
import { Icon, FileTypeIcon } from './icons';

type Attachment = { uploadId: string; name: string; fileType: string; state: string; progress: number; error: string; parsed: boolean };

export function AssistantView({ client, assistant, seed, onExpired }: { client: Client; assistant: Row; seed?: string; onExpired: () => void }) {
  const [history, setHistory] = useState<Row[]>([]), [more, setMore] = useState(false), [chat, setChat] = useState(0);
  const [messages, setMessages] = useState<Row[]>([]), [input, setInput] = useState(''), [answer, setAnswer] = useState(''), [reasoning, setReasoning] = useState('');
  const [draft, setDraft] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [running, setRunning] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]), [transfer, setTransfer] = useState<Record<string, number>>({});
  const [books, setBooks] = useState<{ id: number; name: string }[]>([]), [bookId, setBookId] = useState(0);
  const [chapters, setChapters] = useState<{ id: number; label: string }[]>([]), [chapterId, setChapterId] = useState(0);
  const [context, setContext] = useState<Row | null>(null), [picking, setPicking] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const assistantId = Number(assistant.id);
  const error = (e: unknown) => { setErr(describe(e)); if (e instanceof ClientError && e.status === 401) onExpired(); };
  useEffect(() => { if (seed) setInput(seed); }, [seed]);
  const getHistory = async (cursor = 0) => {
    setBusy(true); setErr('');
    try { const v = await client.request<{ rows: Row[]; more: boolean }>('workbench/assistant-history', { id: assistantId, cursor }); setHistory(v.rows); setMore(v.more); } catch (e) { error(e); } finally { setBusy(false); }
  };
  const getMessages = async (id: number) => {
    setChat(id); setDraft(''); setAnswer(''); setReasoning(''); setMessages([]); setErr('');
    if (!id) return;
    setBusy(true);
    try { setMessages(list(await client.request('workbench/assistant-messages', { id }))); } catch (e) { error(e); } finally { setBusy(false); }
  };
  const status = async () => {
    try {
      const v = await client.request<{ attachments: Attachment[] }>('workbench/assistant-attachment-status', {});
      setAttachments(list(v.attachments) as Attachment[]);
    } catch (e) { error(e); }
  };
  useEffect(() => {
    if (!attachments.some(item => ['waiting', 'receiving', 'uploading'].includes(item.state))) return;
    const timer = setInterval(() => { void status(); }, 1000);
    return () => clearInterval(timer);
  }, [attachments]);
  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true); setErr('');
    try {
      for (const file of Array.from(files)) {
        const prepared = await client.request<Row>('workbench/assistant-attachment-prepare', { fileName: file.name, size: file.size }, { confirmed: true });
        const uploadId = str(prepared.uploadId);
        await sendFile(client, offset => 'upload/assistant/' + uploadId + '/' + offset, file, percent => setTransfer(current => ({ ...current, [uploadId]: percent })));
      }
      await status();
    } catch (e) { error(e); } finally { setBusy(false); setTransfer({}); }
  };
  const parse = async (item: Attachment) => {
    if (!await confirmDialog(`确认解析附件「${item.name}」？`)) return;
    setBusy(true); setErr('');
    try { await client.request('workbench/assistant-attachment-parse', { uploadId: item.uploadId, assistantId }, { confirmed: true }); await status(); }
    catch (e) { error(e); } finally { setBusy(false); }
  };
  const removeAttachment = async (item: Attachment) => {
    if (!await confirmDialog(`确认移除附件「${item.name}」？`)) return;
    setBusy(true); setErr('');
    try { await client.request('workbench/assistant-attachment-remove', { uploadId: item.uploadId }, { confirmed: true }); await status(); }
    catch (e) { error(e); } finally { setBusy(false); }
  };
  const startContext = async () => {
    setPicking(true); setErr('');
    try {
      const value = await client.request<{ books: { id: number; name: string }[] }>('workbench/assistant-books', {});
      const rows = list(value.books) as { id: number; name: string }[];
      setBooks(rows);
      if (!rows.length) { setErr('当前账号没有可选教材'); return; }
      setBookId(rows[0].id);
      await loadChapters(rows[0].id);
    } catch (e) { error(e); }
  };
  const loadChapters = async (nextBook: number) => {
    const value = await client.request<{ chapters: { id: number; label: string }[] }>('workbench/assistant-chapters', { bookId: nextBook });
    const rows = list(value.chapters) as { id: number; label: string }[];
    setChapters(rows);
    setChapterId(rows[0]?.id || 0);
    setContext(null);
  };
  const applyContext = async () => {
    if (!bookId || !chapterId) { setErr('请选择教材和章节'); return; }
    const value = await client.request<Row>('workbench/assistant-context', { assistantId, bookId, catalogId: chapterId });
    setContext(value); setPicking(false);
  };
  const run = async () => {
    if (!input.trim()) return;
    if (assistant.bookContext === true && chat === 0 && !context) { setErr('此教辅助手需要先选择教材章节'); return; }
    const controller = new AbortController(); abort.current = controller;
    const resourceIds = attachments.filter(item => item.state === 'uploaded').map(item => item.uploadId);
    setRunning(true); setDraft(''); setAnswer(''); setReasoning(''); setErr('');
    try {
      const r = await fetch('/api/workbench/assistant-stream', { method: 'POST', credentials: 'same-origin', signal: controller.signal, headers: { 'Content-Type': 'application/json', 'X-Classroom-Confirm': 'yes', 'X-Classroom-Account': client.account }, body: JSON.stringify({ assistantId, chatId: chat, content: input, resourceIds, contextToken: context ? str(context.token) : '' }) });
      if (!r.ok || !r.body) { const v = asRow(await r.json().catch(() => ({}))); throw new ClientError(str(v.error) || '请求失败', r.status); }
      const reader = r.body.getReader(), decoder = new TextDecoder();
      let buffer = '', completed = false;
      try {
        while (true) {
          const v = await reader.read();
          buffer += decoder.decode(v.value || new Uint8Array(), { stream: !v.done });
          const frames = buffer.split('\n\n'); buffer = frames.pop() || '';
          for (const frame of frames) {
            if (!frame.startsWith('data: ')) continue;
            const data = asRow(JSON.parse(frame.slice(6)));
            if (data.error) throw new Error(str(data.error));
            const c = str(data.content), re = str(data.reasoning);
            if (c) setAnswer(s => s + c);
            if (re) setReasoning(s => s + re);
            if (data.draft) { setDraft(str(data.draft)); setChat(Number(data.chatId)); setInput(''); setAttachments([]); completed = true; }
          }
          if (v.done) break;
        }
      } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
      if (!completed) throw new Error('生成连接已中断，回复未保存');
    } catch (e) { if (controller.signal.aborted) setErr('生成已停止，回复未保存'); else error(e); }
    finally { if (abort.current === controller) abort.current = null; setRunning(false); }
  };
  const write = async (action: string, b: Row, confirmation = '') => {
    if (confirmation && !await confirmDialog(confirmation)) return;
    setBusy(true); setErr('');
    try { await client.request('workbench/assistant-' + action, b, { confirmed: true }); if (action === 'save') await getMessages(chat); else if (action === 'delete') await getMessages(0); await getHistory(); }
    catch (e) { error(e); } finally { setBusy(false); }
  };
  useEffect(() => { void getHistory(); return () => abort.current?.abort(); }, []);
  return <div className="subpanel"><h3>{str(assistant.name)} · 对话</h3>{isExternal(str(assistant.link)) && <a href={str(assistant.link)} target="_blank" rel="noopener noreferrer">打开助手网页</a>}{err && <p role="alert" className="message error">{err}</p>}<div className="actions"><button disabled={busy || running} onClick={() => { setContext(null); setPicking(false); void getMessages(0); }}><Icon name="add" size={16} />新对话</button><label>历史会话<select disabled={busy || running} value={chat} onChange={e => void getMessages(Number(e.target.value))}><option value={0}>请选择会话</option>{chat > 0 && !history.some(h => Number(h.chat_id) === chat) && <option value={chat}>当前对话</option>}{history.map(h => <option key={str(h.chat_id)} value={str(h.chat_id)}>{field(h,'title','chat_id')}</option>)}</select></label>{more && <button disabled={busy || running} onClick={() => void getHistory(Number(history.at(-1)?.chat_id))}>更多历史</button>}{chat > 0 && history.some(h => Number(h.chat_id) === chat) && <><button disabled={busy || running} onClick={() => { void promptDialog({ title: '重命名对话', message: '输入新标题', placeholder: '新标题' }).then(title => { if (title?.trim()) void write('rename', { chatId: chat, title }); }); }}><Icon name="edit" size={16} />重命名</button><button className="danger" disabled={busy || running} onClick={() => void write('delete',{id:chat},'确认删除当前对话？')}><Icon name="clear" size={16} />删除对话</button></>}</div>
  {assistant.bookContext === true && chat === 0 && <div className="form-row"><span>当前教材章节：{context ? `${str(context.bookName)} · ${str(context.chapterName)}` : '未选择'}</span><button disabled={busy || running} onClick={() => void startContext()}>选择教材章节</button>{picking && <><label>教材<select value={bookId} onChange={e => { const next = Number(e.target.value); setBookId(next); void loadChapters(next); }}>{books.map(book => <option key={book.id} value={book.id}>{book.name}</option>)}</select></label><label>章节<select value={chapterId} onChange={e => setChapterId(Number(e.target.value))}>{chapters.map(chapter => <option key={chapter.id} value={chapter.id}>{chapter.label}</option>)}</select></label><button disabled={busy || !chapterId} onClick={() => void applyContext()}>使用该章节</button></>}</div>}
  {messages.map((m,i) => <article className="item" key={i}><p className="stream-text">{field(m,'content','text')}</p></article>)}
  <div className="actions"><label className="button"><Icon name="attach" size={16} />添加附件<input type="file" multiple style={{ display: 'none' }} disabled={busy || running} onChange={e => { void addFiles(e.target.files); e.currentTarget.value = ''; }} /></label><span className="muted small">支持图片、文档、PPT、PDF（小于 100MB）</span></div>
  {attachments.length > 0 && <ul className="tile-list">{attachments.map(item => <li className="item" key={item.uploadId}><span className="file-cell"><FileTypeIcon compact name={item.name} ext={item.fileType} /><span>{item.name} · {item.fileType || '待识别'} · {item.state === 'uploaded' ? (item.parsed ? '已解析' : '已上传，未解析') : item.state === 'failed' ? '上传失败：' + item.error : item.state === 'uncertain' ? '上传结果未知，请稍后刷新核对' : transfer[item.uploadId] ? `上传中 ${transfer[item.uploadId]}%` : item.state === 'receiving' ? `已接收 ${item.progress}%` : item.state === 'waiting' ? '等待中' : item.state === 'uploading' ? '上传中' : item.state}</span></span><div className="actions">{item.state === 'uploaded' && !item.parsed && item.fileType !== 'ppt' && <button disabled={busy || running} onClick={() => void parse(item)}>解析</button>}<button className="danger" disabled={busy || running} onClick={() => void removeAttachment(item)}><Icon name="clear" size={16} />移除</button></div></li>)}</ul>}
  <form className="stack" onSubmit={e => { e.preventDefault(); void run(); }}><label>输入消息<textarea value={input} maxLength={12000} onChange={e => setInput(e.target.value)} rows={4} required /></label><div className="actions"><button className="primary" disabled={busy || running || !input.trim() || assistantId === 55}><Icon name="send" size={16} />发送</button>{running && <button type="button" onClick={() => abort.current?.abort()}><Icon name="stop" size={16} />停止生成</button>}</div></form>
  {reasoning && <details><summary>推理内容</summary><p className="stream-text">{reasoning}</p></details>}{answer && <p className="stream-text" aria-live="polite">{answer}</p>}{draft && <button disabled={busy || running} onClick={() => void write('save',{draft})}><Icon name="save" size={16} />保存回复</button>}</div>;
}
function isExternal(value: string) { try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; } }