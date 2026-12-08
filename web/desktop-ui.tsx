import { confirmDialog } from './dialog';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Client, describe } from './client';
import type { ClassroomOption, DesktopPrefs, Session } from './client';
import { InkCanvas } from './annotation';
import type { InkPages, LocalInkState } from './ink-model';
import { isEditingTarget, pageStrokes, setPageStrokes, undoLast } from './ink-model';
import { annotationColors, annotationWidths } from './toolbar-model';
import { useInkSync } from './use-ink-sync';
import { Icon, FileTypeIcon } from './icons';
export type LocalDeck = { name: string; bytes: number[] | Uint8Array | ArrayBuffer; key?: number; handout?: number; materialId?: number; lessonId?: number };
export type Download = { stage: string; name?: string; message?: string; received?: number; total?: number; open?: boolean };
export type TrustInfo = { status: string; signed?: boolean; trusted?: boolean; subject?: string; thumbprint?: string; notAfter?: string; message?: string; installed?: boolean; removed?: boolean };
export type InkStateMessage = { page?: number; pageSource?: 'unknown' | 'auto' | 'manual'; active?: boolean; color?: string; width?: number; erasing?: boolean; key?: number | null; handout?: number | null; materialId?: number | null; lessonId?: number | null; inkLayer?: 'electron' | 'native' | 'office' | 'none'; inkLayerLabel?: string; inkLayerReason?: string; inkLayerMessage?: string; inkLayerNotice?: string; inkManualLayer?: string; inkLayerAvailable?: { electron?: boolean; native?: boolean; office?: boolean } };
export type InkCommandMessage = { type: 'clear' | 'undo'; page?: number };
export type InkLayer = 'auto' | 'electron' | 'native' | 'office';
export type NativeStrokeMessage = { page?: number; id?: number; color?: string; width?: number; points?: { x: number; y: number }[] };
export type NativeEraseMessage = { page?: number; ids?: number[] };
export type DesktopBridge = {
  saveCourseware: (data: { handout: number; key: number }) => Promise<Partial<LocalDeck>>;
  cancelCourseware: () => Promise<void>;
  openInternal: () => Promise<LocalDeck>;
  onProgress: (cb: (state: Download) => void) => () => void;
  toggleFullscreen: () => Promise<void>;
  minimizeToolbar: () => Promise<void>;
  openToolbarDetails: (open: boolean) => Promise<void>;
  resetClassroom: () => Promise<void>;
  certificateTrustStatus: () => Promise<TrustInfo>;
  trustCertificate: () => Promise<TrustInfo>;
  untrustCertificate: () => Promise<TrustInfo>;
  onInkPrepare?: (callback: (id: string) => void) => () => void;
  inkPrepared?: (id: string, ok: boolean) => void;
  getInkDraft?: (key: string) => string | null;
  setInkDraft?: (key: string, value: string) => void;
  removeInkDraft?: (key: string) => void;
  setInkMode: (active: boolean) => Promise<void>;
  setInkLayer?: (layer: InkLayer) => Promise<void>;
  setInkConfig: (config: { color?: string; width?: number; erasing?: boolean }) => Promise<void>;
  setInkPage: (page: number) => Promise<void>;
  requestInkState: () => Promise<InkStateMessage>;
  renderInk?: (page: number, strokes: InkPages[number]) => Promise<void>;
  raiseToolbar: () => Promise<void>;
  choosePhoto: () => Promise<{ name: string; bytes: Uint8Array } | null>;
  capturePhoto: () => Promise<{ name: string; bytes: Uint8Array } | null>;
  slideNav: (direction: 'prev' | 'next') => Promise<void>;
  exitSlideshow?: () => Promise<void>;
  inkCommand: (command: InkCommandMessage) => Promise<void>;
  lessonChanged?: (reason: string) => Promise<void>;
  onLessonChanged?: (cb: (reason: string) => void) => () => void;
  onInkState: (cb: (state: InkStateMessage) => void) => () => void;
  onInkCommand: (cb: (command: InkCommandMessage) => void) => () => void;
  onInkNativeStroke?: (cb: (stroke: NativeStrokeMessage) => void) => () => void;
  onInkNativeErase?: (cb: (erase: NativeEraseMessage) => void) => () => void;
  onInkNativeReady?: (cb: () => void) => () => void;
  onInkStrokeStart?: (cb: () => void) => () => void;
  onToolbarCollapsed?: (cb: (collapsed: boolean) => void) => () => void;
};
declare global { interface Window { fivegDesktop?: DesktopBridge } }
const emptyPrefs: DesktopPrefs = { autoStart:false, classId:0, subjectId:0, office:'system' };
export function CertificateTrust() {
  const bridge = window.fivegDesktop;
  const [info, setInfo] = useState<TrustInfo | null>(null), [busy, setBusy] = useState(false), [err, setErr] = useState(''), [note, setNote] = useState('');
  const refresh = async () => {
    if (!bridge?.certificateTrustStatus) return;
    setBusy(true); setErr('');
    try { setInfo(await bridge.certificateTrustStatus()); } catch (e) { setErr(describe(e)); } finally { setBusy(false); }
  };
  useEffect(() => { void refresh(); }, []);
  if (!bridge?.trustCertificate) return null;
  const install = async () => {
    if (!info?.signed) return;
    if (!await confirmDialog(`将把本机应用的签名证书安装到 Windows 的“受信任的发布者”和“受信任的根证书颁发机构”，需要管理员权限（会弹出 UAC）。\n\n证书：${info.subject}\n指纹：${info.thumbprint}\n到期：${info.notAfter}\n\n只信任当前应用 exe 的签名证书。继续？`)) return;
    setBusy(true); setErr(''); setNote('');
    try {
      const result = await bridge.trustCertificate();
      if (result.status === 'cancelled') setNote('已取消管理员授权，未修改本机信任。');
      else if (result.status === 'error') setErr(result.message || '证书信任失败');
      else setNote(result.trusted ? '已安装并确认本机信任。' : '已导入证书，但尚未确认本机信任。');
      setInfo(result.status === 'error' || result.status === 'cancelled' ? info : result);
    } catch (e) { setErr(describe(e)); } finally { setBusy(false); }
  };
  const uninstall = async () => {
    if (!info?.trusted) return;
    if (!await confirmDialog('从本机移除对该签名证书的信任？已安装的应用不会被卸载，但再次运行安装器会恢复“未知发布者”提示。')) return;
    setBusy(true); setErr(''); setNote('');
    try {
      const result = await bridge.untrustCertificate();
      if (result.status === 'cancelled') setNote('已取消管理员授权，未修改本机信任。');
      else if (result.status === 'error') setErr(result.message || '移除信任失败');
      else { setNote(result.trusted ? '证书仍在受信任存储中，请刷新核对。' : '已移除本机信任。'); setInfo({ ...info, ...result }); }
    } catch (e) { setErr(describe(e)); } finally { setBusy(false); }
  };
  if (!info || info.signed === false) return info ? <p className="muted small">当前应用未签名，仅使用签名安装包时可配置本机信任证书。</p> : null;
  return <div className="subpanel"><h3>本机信任证书</h3>
    <details className="hint"><summary>说明</summary><p>把内部代码签名证书加入本机受信任存储后，UAC 和安装器会显示发布者名称。</p></details>
    {err && <p role="alert" className="message error">{err}</p>}{note && <p role="status" className="message">{note}</p>}
    <p>证书：{info.subject || '--'}</p>
    <p className="muted">指纹 {info.thumbprint || '--'} · 到期 {info.notAfter || '--'}</p>
    <p>本机状态：<strong>{info.trusted ? '已信任' : '未信任'}</strong></p>
    <div className="actions"><button disabled={busy || info.trusted} onClick={() => void refresh()}>刷新状态</button><button className="primary" disabled={busy || info.trusted} onClick={() => void install()}>一键信任此证书（管理员）</button><button className="danger" disabled={busy || !info.trusted} onClick={() => void uninstall()}>移除信任</button></div>
  </div>;
}

export function DesktopSettings({ client, initial, device, onSave }: { client: Client; initial: DesktopPrefs | null; device?: { classId: number } | null; onSave: (s: Session) => void }) {
  const firstSetup = !initial || (!initial.classId && !initial.subjectId);
  const [prefs, set] = useState<DesktopPrefs>(initial || { ...emptyPrefs, autoStart: true });
  const [deviceClassId, setDeviceClassId] = useState(device?.classId || initial?.classId || 0);
  const [options, setOptions] = useState<ClassroomOption[]>([]), [err, setErr] = useState(''), [note, setNote] = useState(''), [busy, setBusy] = useState(false);
  const pickedFor = useRef<number | null>(null);
  useEffect(() => { void client.request<ClassroomOption[]>('desktop/classroom-options').then(setOptions).catch(e => setErr(describe(e))); }, [client]);
  const classes = [...new Map(options.map(o => [o.classId, o.className])).entries()].map(([id, name]) => ({ id, name }));
  const subjects = [...new Map(options.filter(o => !deviceClassId || o.classId === deviceClassId).map(o => [o.subjectId, o.subjectName])).entries()].map(([id, name]) => ({ id, name }));
  // 教师只有一个学科时自动选中；每个本机班级只自动填一次，避免覆盖用户选择。
  useEffect(() => {
    if (!options.length || pickedFor.current === deviceClassId) return;
    pickedFor.current = deviceClassId;
    if (subjects.length === 1 && !prefs.subjectId) set(p => ({ ...p, subjectId: subjects[0].id, autoStart: firstSetup ? true : p.autoStart }));
  }, [options, deviceClassId]);
  const save = async (e: FormEvent) => {
    e.preventDefault(); setErr(''); setNote(''); setBusy(true);
    const classId = deviceClassId || prefs.classId;
    if (prefs.autoStart && (!classId || !prefs.subjectId)) { setErr('开启自动开课前请选择班级和学科'); setBusy(false); return; }
    try {
      if (deviceClassId !== (device?.classId || 0)) await client.request<Session>('auth/device-preferences', { classId: deviceClassId }, { confirmed: true });
      onSave(await client.request<Session>('auth/preferences', { ...prefs, classId }));
      setNote(prefs.autoStart ? '已保存设置：下次登录会自动开课。' : '已保存设置。');
    } catch (e) { setErr(describe(e)); } finally { setBusy(false); }
  };
  return <section className="panel settings-panel"><h2><Icon name="settings" />大屏与开课设置</h2>
    <form className="settings-grid" onSubmit={save}>
      <div className="subpanel stack"><h3>教室默认班级</h3>
        <p className="muted small">固定这台教室电脑的默认班级，所有在本机登录的老师默认使用该班级。</p>
        <label>本机班级<select value={deviceClassId} onChange={e => { const next = Number(e.target.value); setDeviceClassId(next); if (!next) return; set(p => ({ ...p, classId: next, subjectId: options.some(o => o.classId === next && o.subjectId === p.subjectId) ? p.subjectId : 0 })); }}><option value={0}>未设置（按账号选择）</option>{classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      </div>
      <div className="subpanel stack"><h3>本账号开课设置</h3>
        {deviceClassId === 0 && <label>默认班级<select value={prefs.classId} onChange={e => { const classId = Number(e.target.value); set(p => ({ ...p, classId, subjectId: options.some(o => o.classId === classId && o.subjectId === p.subjectId) ? p.subjectId : 0 })); }}><option value={0}>请选择班级</option>{classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
        <label>默认学科<select value={prefs.subjectId} onChange={e => set(p => ({ ...p, subjectId: Number(e.target.value) }))}><option value={0}>请选择学科</option>{subjects.map(subject => <option key={subject.id} value={subject.id}>{subject.name}</option>)}</select></label>
        <label className="check"><input type="checkbox" checked={prefs.autoStart} onChange={e => set(p => ({ ...p, autoStart: e.target.checked }))} />登录后自动开课</label>
        <label>默认放映方式<select value={prefs.office} onChange={e => set(p => ({ ...p, office: e.target.value as DesktopPrefs['office'] }))}><option value="system">跟随 Windows 系统默认</option><option value="powerpoint">Microsoft PowerPoint</option><option value="wps">WPS 演示</option><option value="internal">应用内放映</option></select></label>
        <div className="actions"><button className="primary" type="submit" disabled={busy}><Icon name="save" size={16} />保存设置</button></div>
      </div>
    </form>
    {err && <p role="alert" className="message error">{err}</p>}{note && <p role="status" className="message">{note}</p>}<CertificateTrust /></section>;
}

export function useDesktopCourseware() {
  const [progress, setProgress] = useState<Download | null>(null), [deck, setDeck] = useState<LocalDeck | null>(null);
  const lastTarget = useRef<{ handout: number; key: number } | null>(null);
  const bridge = window.fivegDesktop;
  useEffect(() => bridge?.onProgress(setProgress), [bridge]);
  const open = async (handout: number, key: number) => {
    if (!bridge) return;
    lastTarget.current = { handout, key };
    try { const r = await bridge.saveCourseware({ handout, key }); if (r.bytes && r.name) setDeck({bytes:r.bytes,name:r.name,key:r.key,handout:r.handout,materialId:r.materialId,lessonId:r.lessonId}); }
    catch (e) { setProgress({ stage:'error',message:describe(e) }); }
  };
  const retry = () => {
    if (lastTarget.current) void open(lastTarget.current.handout, lastTarget.current.key);
  };
  const internal = async () => {
    if (!bridge) return;
    setProgress({stage:'converting',message:'正在准备应用内放映…'});
    try { const result = await bridge.openInternal(); setDeck(result); } catch (e) { setProgress({stage:'ready',message:describe(e)}); }
  };
  return { bridge, progress, deck, close:() => setDeck(null), dismiss: () => setProgress(null), open, retry, internal };
}
export function DownloadProgress({ progress, onCancel, onInternal, onDismiss, onRetry }: { progress: Download; onCancel: () => void; onInternal: () => void; onDismiss?: () => void; onRetry?: () => void }) {
  const { stage, received = 0, total = 0 } = progress;
  return <div className="message" role="status"><strong>{progress.name || '课件'}</strong>{stage === 'downloading' ? <div className="actions">{total ? <progress max={total} value={received} /> : <progress />}<span>{total ? Math.round(received * 100 / total) + '% · ' : ''}{(received/1048576).toFixed(1)} MB</span><button onClick={onCancel}>取消下载</button></div> : <p>{progress.message || (stage === 'downloaded' ? '下载完成，正在打开…' : '')}</p>}<div className="actions">{stage === 'error' && onRetry && <button className="primary" onClick={onRetry}><Icon name="sync" size={16} />重试</button>}{['office','ready'].includes(stage) && <button onClick={onInternal}>改用应用内放映</button>}{onDismiss && ['error', 'ready'].includes(stage) && <button className="quiet" onClick={onDismiss}>关闭</button>}</div></div>;
}

export function LocalSlides({ deck, close, client, materialKey, writable = false, renderToolbar }: { deck: LocalDeck; close: () => void; client?: Client; materialKey?: number; writable?: boolean; renderToolbar: (ink: LocalInkState, captureSlide: () => Promise<File | null>) => React.ReactNode }) {
  const [page, setPage] = useState(1), [total, setTotal] = useState(0), [err, setErr] = useState('');
  const [inkActive, setInkActive] = useState(false);
  const [inkColor, setInkColor] = useState<string>(annotationColors[0]);
  const [inkWidth, setInkWidth] = useState<number>(annotationWidths[1]);
  const [inkErasing, setInkErasing] = useState(false);
  const [inkPages, setInkPages] = useState<InkPages>({});
  const canvas = useRef<HTMLCanvasElement>(null), frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({w:1,h:1});
  const [slideRect, setSlideRect] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const [doc, setDoc] = useState<import('pdfjs-dist').PDFDocumentProxy | null>(null);
  const key = deck.key ?? materialKey;
  const scope = client?.account && deck.lessonId && deck.handout && deck.materialId ? [client.account, deck.lessonId, deck.handout, deck.materialId].join('/') : '';
  const sync = useInkSync({ client: client || null, materialKey: key, scope, objectId: deck.handout || 0, materialId: deck.materialId || 0, lessonId: deck.lessonId || 0, page, pages: inkPages, setPages: setInkPages, writable });
  const inkAction = (next: InkPages) => { if (sync.canEdit) sync.update(next); };
  const localInk: LocalInkState = {
    page, active: inkActive, color: inkColor, width: inkWidth, erasing: inkErasing, autoSave: Boolean(client && key != null && writable && scope), syncStatus: sync.status, hasDraft: sync.hasDraft, pages: inkPages,
    setActive: setInkActive, setColor: setInkColor, setWidth: setInkWidth, setErasing: setInkErasing, setPages: inkAction,
  };
  useEffect(() => {
    setPage(1); setErr(''); setInkActive(false); setInkErasing(false); setInkPages({});
  }, [deck]);
  useEffect(() => {
    let ended = false;
    const task = import('pdfjs-dist/legacy/build/pdf.mjs').then(pdf => {
      if (ended) return;
      pdf.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
      const bytes = deck.bytes instanceof Uint8Array ? deck.bytes : deck.bytes instanceof ArrayBuffer ? deck.bytes : Uint8Array.from(deck.bytes);
      return pdf.getDocument({ data: bytes, isEvalSupported: false, useSystemFonts:true, disableFontFace:true });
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
    const el = canvas.current, container = frame.current;
    if (!el || !container) return;
    const measure = () => {
      const outer = container.getBoundingClientRect(), inner = el.getBoundingClientRect();
      setSlideRect({ left: inner.left - outer.left, top: inner.top - outer.top, width: inner.width, height: inner.height });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el); observer.observe(container); measure();
    return () => observer.disconnect();
  }, [doc, page, size, err]);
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
      if (e.key === 'Escape') {
        if (document.querySelector('.dialog-layer')) return;
        if (inkActive) { setInkActive(false); return; }
        close();
      }
      if (isEditingTarget(e.target, e.isComposing)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && inkActive) {
        e.preventDefault();
        inkAction(setPageStrokes(inkPages, page, undoLast(pageStrokes(inkPages, page))));
        return;
      }
      if ((e.target as HTMLElement)?.closest('input,select,textarea,button')) return;
      if (e.key.toLowerCase() === 'b' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); setInkErasing(false); setInkActive(true); return; }
      if (e.key.toLowerCase() === 'e' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); setInkErasing(true); setInkActive(true); return; }
      if (['ArrowRight','PageDown',' '].includes(e.key)) { e.preventDefault(); setPage(p => Math.min(total || 1,p+1)); }
      if (['ArrowLeft','PageUp'].includes(e.key)) { e.preventDefault(); setPage(p => Math.max(1,p-1)); }
    };
    window.addEventListener('keydown',key); return () => window.removeEventListener('keydown',key);
  }, [total, close, inkActive, inkPages, page, sync.canEdit]);
  const captureSlide = () => new Promise<File | null>((resolve, reject) => {
    const el = canvas.current;
    if (!el || el.width <= 0 || el.height <= 0) { resolve(null); return; }
    el.toBlob(blob => {
      if (!blob) { reject(new Error('无法截取当前幻灯片')); return; }
      resolve(new File([blob], `幻灯片第${page}页.png`, { type: 'image/png' }));
    }, 'image/png');
  });
  return <section className="local-stage" aria-label="应用内放映">
    <div className="local-head">
      <strong className="file-cell" title={deck.name}><FileTypeIcon inline name={deck.name} /><span>{deck.name}</span></strong>
      <div className="local-controls">
        <button className="local-btn" disabled={page<=1} onClick={() => setPage(p=>p-1)} aria-label="上一页" title="上一页 (←)"><Icon name="left" size={20} /></button>
        <span className="local-page">{page} / {total || '…'}</span>
        <button className="local-btn" disabled={page>=total} onClick={() => setPage(p=>p+1)} aria-label="下一页" title="下一页 (→)"><Icon name="right" size={20} /></button>
        <button className="local-btn" onClick={() => void window.fivegDesktop?.toggleFullscreen()} aria-label="切换全屏" title="切换全屏"><Icon name="fullscreen" size={20} /></button>
        <button className="local-btn" onClick={close} aria-label="退出放映" title="退出放映 (Esc)"><Icon name="close" size={20} /></button>
      </div>
    </div>
    <div ref={frame} className="slide-canvas">{err ? <p role="alert">{err}</p> : <>
      <canvas ref={canvas} aria-label={'第 '+page+' 页'} />
      <InkCanvas page={page} pages={inkPages} setPages={sync.update} active={inkActive && sync.canEdit} color={inkColor} width={inkWidth} erasing={inkErasing} style={{ left: slideRect.left, top: slideRect.top, width: slideRect.width, height: slideRect.height }} />
    </>}</div>
    <div className="local-edge-group left">
      <button className="local-edge" disabled={page <= 1} onClick={() => setPage(p => Math.max(1, p - 1))} aria-label="上一页" title="上一页"><Icon name="up" size={24} /></button>
      <button className="local-edge" disabled={page >= total} onClick={() => setPage(p => Math.min(total || 1, p + 1))} aria-label="下一页" title="下一页"><Icon name="down" size={24} /></button>
    </div>
    <div className="local-edge-group right">
      <button className="local-edge" disabled={page <= 1} onClick={() => setPage(p => Math.max(1, p - 1))} aria-label="上一页" title="上一页"><Icon name="up" size={24} /></button>
      <button className="local-edge" disabled={page >= total} onClick={() => setPage(p => Math.min(total || 1, p + 1))} aria-label="下一页" title="下一页"><Icon name="down" size={24} /></button>
    </div>
    {renderToolbar(localInk, captureSlide)}
  </section>;
}
