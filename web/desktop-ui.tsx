import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Client, describe } from './client';
import type { ClassroomOption, DesktopPrefs, Session } from './client';
export type LocalDeck = { name: string; bytes: number[] | Uint8Array<ArrayBuffer> };
export type Download = { stage: string; name?: string; message?: string; received?: number; total?: number };
export type DesktopBridge = { saveCourseware: (data: { handout: number; key: number }) => Promise<Partial<LocalDeck>>; cancelCourseware: () => Promise<void>; openInternal: () => Promise<LocalDeck>; onProgress: (cb: (state: Download) => void) => () => void; onExperience: (cb: (state: { internal?: boolean; file?: string }) => void) => () => void; toggleFullscreen: () => Promise<void>; minimizeToolbar: () => Promise<void> };
declare global { interface Window { fivegDesktop?: DesktopBridge } }
export function DesktopSettings({ client, initial, onSave }: { client: Client; initial: DesktopPrefs; onSave: (s: Session) => void }) {
  const [prefs, set] = useState(initial), [options, setOptions] = useState<ClassroomOption[]>([]), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => { void client.request<ClassroomOption[]>('desktop/classroom-options').then(setOptions).catch(e => setErr(describe(e))); }, [client]);
  const save = async (e: FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { onSave(await client.request<Session>('auth/preferences', prefs)); } catch (e) { setErr(describe(e)); } finally { setBusy(false); }
  };
  return <section className="panel"><h2>大屏与开课设置</h2><form className="stack" onSubmit={save}><label className="check"><input type="checkbox" checked={prefs.autoStart} onChange={e => set(p => ({...p,autoStart:e.target.checked}))}/>登录后自动开课，有进行中的课时恢复</label><label>默认班级与学科<select value={prefs.classId + ':' + prefs.subjectId} onChange={e => { const [classId,subjectId] = e.target.value.split(':').map(Number); set(p => ({...p,classId,subjectId})); }}><option value="0:0">请选择开课班级与学科</option>{options.map(o => <option key={o.classId + ':' + o.subjectId} value={o.classId + ':' + o.subjectId}>{o.className} · {o.subjectName}</option>)}</select></label><label>默认放映方式<select value={prefs.office} onChange={e => set(p => ({...p,office:e.target.value as DesktopPrefs['office']}))}><option value="system">跟随 Windows 系统默认</option><option value="powerpoint">Microsoft PowerPoint</option><option value="wps">WPS 演示</option><option value="internal">应用内放映</option></select></label><button className="primary" disabled={busy || (prefs.autoStart && (!prefs.classId || !prefs.subjectId))}>保存开课设置</button></form>{err && <p role="alert" className="message error">{err}</p>}</section>;
}

export function useDesktopCourseware() {
  const [progress, setProgress] = useState<Download | null>(null), [deck, setDeck] = useState<LocalDeck | null>(null);
  const bridge = window.fivegDesktop;
  useEffect(() => bridge?.onProgress(setProgress), [bridge]);
  useEffect(() => bridge?.onExperience(state => {
    if (!state.internal) return;
    setProgress({ stage:'converting', name:state.file, message:'正在准备应用内放映…' });
    void bridge.openInternal()
      .then(result => setDeck({ ...result, bytes:Array.from(result.bytes) }))
      .catch(e => setProgress({ stage:'ready', name:state.file, message:describe(e) }));
  }), [bridge]);
  const open = async (handout: number, key: number) => {
    if (!bridge) return;
    try { const r = await bridge.saveCourseware({ handout, key }); if (r.bytes && r.name) setDeck({bytes:r.bytes instanceof Uint8Array ? r.bytes : r.bytes as number[],name:r.name}); }
    catch (e) { setProgress({ stage:'error',message:describe(e) }); }
  };
  const internal = async () => {
    if (!bridge) return;
    setProgress({stage:'converting',message:'正在准备应用内放映…'});
    try { const result = await bridge.openInternal(); setDeck({ ...result, bytes:Array.from(result.bytes) }); } catch (e) { setProgress({stage:'ready',message:describe(e)}); }
  };
  return { bridge, progress, deck, close:() => setDeck(null), open, internal };
}
export function DownloadProgress({ progress, onCancel, onInternal }: { progress: Download; onCancel: () => void; onInternal: () => void }) {
  const { stage, received = 0, total = 0 } = progress;
  return <div className="message" role="status"><strong>{progress.name || '课件'}</strong>{stage === 'downloading' ? <div className="actions">{total ? <progress max={total} value={received} /> : <progress />}<span>{total ? Math.round(received * 100 / total) + '% · ' : ''}{(received/1048576).toFixed(1)} MB</span><button onClick={onCancel}>取消下载</button></div> : <p>{progress.message || (stage === 'downloaded' ? '下载完成，正在打开…' : '')}</p>}{['office','ready'].includes(stage) && <button onClick={onInternal}>改用应用内放映</button>}</div>;
}

export function LocalSlides({ deck, close, toolbar }: { deck: LocalDeck; close: () => void; toolbar: React.ReactNode }) {
  const [page, setPage] = useState(1), [total, setTotal] = useState(0), [err, setErr] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null), frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({w:1,h:1});
  const [doc, setDoc] = useState<import('pdfjs-dist').PDFDocumentProxy | null>(null);
  useEffect(() => {
    let ended = false;
    const task = import('pdfjs-dist/legacy/build/pdf.mjs').then(pdf => {
      if (ended) return;
      pdf.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
      return pdf.getDocument({ data: Uint8Array.from(deck.bytes), isEvalSupported: false, useSystemFonts:true, disableFontFace:true });
    });
    void task.then(async v => { if (!v) return; const loaded = await v.promise; if (!ended) { setDoc(loaded); setTotal(loaded.numPages); } }).catch(e => { if (!ended) setErr(describe(e)); });
    return () => { ended = true; void task.then(t => t?.destroy()).catch(() => {}); };
  }, [deck]);
  useEffect(() => {
    if (!frame.current) return;
    const resize = new ResizeObserver(([e]) => setSize({w:e.contentRect.width,h:e.contentRect.height}));
    resize.observe(frame.current); return () => resize.disconnect();
  }, []);
  useEffect(() => {
    if (!doc) return;
    let stopped = false, render: { cancel: () => void } | undefined;
    const show = async () => {
      const slide = await doc.getPage(page), el = canvas.current;
      if (stopped || !el) return;
      const base = slide.getViewport({scale:1}), viewport = slide.getViewport({scale:Math.min(size.w/base.width,size.h/base.height) * Math.min(devicePixelRatio,2)});
      const ctx = el.getContext('2d'); if (!ctx) return;
      el.width = Math.ceil(viewport.width); el.height = Math.ceil(viewport.height);
      const op = slide.render({canvasContext:ctx,viewport}); render = op; await op.promise;
    };
    void show().catch(e => { if (!stopped) setErr(describe(e)); });
    return () => { stopped = true; render?.cancel(); };
  }, [doc, page, size]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      if ((e.target as HTMLElement)?.closest('input,select,textarea,button')) return;
      if (['ArrowRight','PageDown',' '].includes(e.key)) { e.preventDefault(); setPage(p => Math.min(total || 1,p+1)); }
      if (['ArrowLeft','PageUp'].includes(e.key)) { e.preventDefault(); setPage(p => Math.max(1,p-1)); }
    };
    window.addEventListener('keydown',key); return () => window.removeEventListener('keydown',key);
  }, [total,close]);
  return <section className="local-stage" aria-label="应用内放映"><div className="local-head"><strong>{deck.name}</strong><div className="actions"><button disabled={page<=1} onClick={() => setPage(p=>p-1)}>上一页</button><span>{page} / {total || '…'}</span><button disabled={page>=total} onClick={() => setPage(p=>p+1)}>下一页</button><button onClick={() => void window.fivegDesktop?.toggleFullscreen()}>切换全屏</button><button onClick={close}>退出放映</button></div></div><div ref={frame} className="slide-canvas">{err ? <p role="alert">{err}</p> : <canvas ref={canvas} aria-label={'第 '+page+' 页'} />}</div>{toolbar}</section>;
}
