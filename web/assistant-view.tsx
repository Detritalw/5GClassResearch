import { useEffect, useRef, useState } from 'react';
import { asRow, Client, ClientError, describe, field, list, str } from './client';
import type { Row } from './client';

export function AssistantView({ client, assistant, onExpired }: { client: Client; assistant: Row; onExpired: () => void }) {
  const [history, setHistory] = useState<Row[]>([]), [more, setMore] = useState(false), [chat, setChat] = useState(0);
  const [messages, setMessages] = useState<Row[]>([]), [input, setInput] = useState(''), [answer, setAnswer] = useState(''), [reasoning, setReasoning] = useState('');
  const [draft, setDraft] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [running, setRunning] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const assistantId = Number(assistant.id);
  const error = (e: unknown) => { setErr(describe(e)); if (e instanceof ClientError && e.status === 401) onExpired(); };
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
  const run = async () => {
    if (!input.trim() || !confirm('确认发送内容并开始生成？')) return;
    const controller = new AbortController(); abort.current = controller;
    setRunning(true); setDraft(''); setAnswer(''); setReasoning(''); setErr('');
    try {
      const r = await fetch('/api/workbench/assistant-stream', { method: 'POST', credentials: 'same-origin', signal: controller.signal, headers: { 'Content-Type': 'application/json', 'X-Classroom-Confirm': 'yes', 'X-Classroom-Account': client.account }, body: JSON.stringify({ assistantId, chatId: chat, content: input }) });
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
            if (data.draft) { setDraft(str(data.draft)); setChat(Number(data.chatId)); setInput(''); completed = true; }
          }
          if (v.done) break;
        }
      } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
      if (!completed) throw new Error('生成连接已中断，回复未保存');
    } catch (e) { if (controller.signal.aborted) setErr('生成已停止，回复未保存'); else error(e); }
    finally { if (abort.current === controller) abort.current = null; setRunning(false); }
  };
  const write = async (action: string, b: Row, confirmation: string) => {
    if (!confirm(confirmation)) return;
    setBusy(true); setErr('');
    try { await client.request('workbench/assistant-' + action, b, { confirmed: true }); if (action === 'save') await getMessages(chat); else if (action === 'delete') await getMessages(0); await getHistory(); }
    catch (e) { error(e); } finally { setBusy(false); }
  };
  useEffect(() => { void getHistory(); return () => abort.current?.abort(); }, []);
  return <div className="subpanel"><h3>{str(assistant.name)} · 对话</h3>{isExternal(str(assistant.link)) && <a href={str(assistant.link)} target="_blank" rel="noopener noreferrer">打开助手网页</a>}{err && <p role="alert" className="message error">{err}</p>}<div className="actions"><button disabled={busy || running} onClick={() => void getMessages(0)}>新对话</button><label>历史会话<select disabled={busy || running} value={chat} onChange={e => void getMessages(Number(e.target.value))}><option value={0}>请选择会话</option>{chat > 0 && !history.some(h => Number(h.chat_id) === chat) && <option value={chat}>当前对话</option>}{history.map(h => <option key={str(h.chat_id)} value={str(h.chat_id)}>{field(h,'title','chat_id')}</option>)}</select></label>{more && <button disabled={busy || running} onClick={() => void getHistory(Number(history.at(-1)?.chat_id))}>更多历史</button>}{chat > 0 && history.some(h => Number(h.chat_id) === chat) && <><button disabled={busy || running} onClick={() => { const title = prompt('输入新标题'); if (title?.trim()) void write('rename',{chatId:chat,title},'确认重命名？'); }}>重命名</button><button className="danger" disabled={busy || running} onClick={() => void write('delete',{id:chat},'确认删除当前对话？')}>删除对话</button></>}</div>
  {messages.map((m,i) => <article className="item" key={i}><p className="stream-text">{field(m,'content','text')}</p></article>)}
  <form className="stack" onSubmit={e => { e.preventDefault(); void run(); }}><label>输入消息<textarea value={input} maxLength={12000} onChange={e => setInput(e.target.value)} rows={4} required /></label><div className="actions"><button className="primary" disabled={busy || running || !input.trim() || assistantId === 55}>发送</button>{running && <button type="button" onClick={() => abort.current?.abort()}>停止生成</button>}</div></form>
  {reasoning && <details><summary>推理内容</summary><p className="stream-text">{reasoning}</p></details>}{answer && <p className="stream-text" aria-live="polite">{answer}</p>}{draft && <button disabled={busy || running} onClick={() => void write('save',{draft},'确认保存此回复？')}>保存回复</button>}</div>;
}
function isExternal(value: string) { try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; } }
