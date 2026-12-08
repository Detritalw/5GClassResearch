import { useEffect, useRef, useState } from 'react';
import { InkCanvas } from './annotation';
import { Client } from './client';
import type { Session } from './client';
import { clearPage, undoLast, pageStrokes, setPageStrokes } from './ink-model';
import type { InkPages } from './ink-model';
import { useInkSync } from './use-ink-sync';
import { onLessonChange } from './lesson-bus';

type InkState = { page?: number; active?: boolean; color?: string; width?: number; erasing?: boolean; key?: number | null; handout?: number | null; materialId?: number | null; lessonId?: number | null };
type InkCommand = { type: 'clear' | 'undo'; page?: number };

export function InkOverlay() {
  const [state, setState] = useState<InkState>({ page: 1, active: false, color: '#e23b3b', width: 5, erasing: false });
  const [pages, setPages] = useState<InkPages>({});
  const [client, setClient] = useState<Client | null>(null);
  const [writable, setWritable] = useState(false);
  const [sessionReady, setSessionReady] = useState(false);
  const current = useRef(state);
  current.current = state;
  const pagesRef = useRef(pages);
  pagesRef.current = pages;

  useEffect(() => {
    const sessionClient = new Client();
    let live = true;
    void sessionClient.request<Session>('session').then(session => {
      if (!live) return;
      sessionClient.accept(session);
      if (session.account) { setClient(sessionClient); setWritable(Boolean(session.lesson?.writable)); }
      setSessionReady(true);
    }).catch(() => { if (live) setSessionReady(true); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!client) return;
    const refresh = async () => { try { const session = await client.request<Session>('session'); const account = client.account; setWritable(Boolean(session.lesson?.writable && session.account?.id === account)); } catch { setWritable(false); } };
    const off = onLessonChange(() => { void refresh(); });
    const timer = setInterval(() => { void refresh(); }, 6000);
    return () => { off(); clearInterval(timer); };
  }, [client]);
  const page = Number(state.page) > 0 ? Number(state.page) : 1;
  const previousContext = useRef('');
  const context = [state.lessonId, state.handout, state.materialId, state.key].join('/');
  const scope = client?.account && state.lessonId && state.handout && state.materialId ? [client.account, state.lessonId, state.handout, state.materialId].join('/') : '';
  useEffect(() => {
    if (previousContext.current && previousContext.current !== context) setPages({});
    previousContext.current = context;
  }, [context]);
  const sync = useInkSync({ client, materialKey: state.key, scope, objectId: state.handout || 0, materialId: state.materialId || 0, lessonId: state.lessonId || 0, page, pages, setPages, writable });
  const flushRef = useRef(sync.flush); flushRef.current = sync.flush;
  useEffect(() => window.fivegDesktop?.onInkPrepare?.(id => {
    window.dispatchEvent(new Event('fiveg:flush-ink'));
    window.fivegDesktop?.inkPrepared?.(id, flushRef.current());
  }), []);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel('fiveg-ink-status');
    channel.postMessage({ scope, status: sync.status, hasDraft: sync.hasDraft });
    channel.onmessage = event => { if (event.data?.request === true) channel.postMessage({ scope, status: sync.status, hasDraft: sync.hasDraft }); };
    return () => channel.close();
  }, [scope, sync.status, sync.hasDraft]);
  const updateRef = useRef(sync.update);
  updateRef.current = sync.update;
  const saveRef = useRef(sync.save);
  saveRef.current = sync.save;
  const retryRef = useRef(sync.retry);
  retryRef.current = sync.retry;
  const readFailedRef = useRef(sync.readFailed);
  readFailedRef.current = sync.readFailed;
  // A failed baseline read must not leave the pen permanently inert; reopening
  // or page changes retry the read while local strokes stay in a draft.
  useEffect(() => {
    if (state.active && sessionReady && readFailedRef.current) retryRef.current();
  }, [state.active, sessionReady, page]);
  const wasActive = useRef(false);
  useEffect(() => {
    if (wasActive.current && !state.active) void saveRef.current();
    wasActive.current = Boolean(state.active);
  }, [state.active]);

  useEffect(() => window.fivegDesktop?.onInkState(next => setState(previous => ({ ...previous, ...next }))), []);
  useEffect(() => {
    let live = true;
    void window.fivegDesktop?.requestInkState().then(next => {
      if (live && next) setState(previous => ({ ...previous, ...next }));
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  useEffect(() => window.fivegDesktop?.onInkCommand(command => {
    if (!sync.canEdit || !sessionReady || (scope && sync.status === 'off')) return;
    const page = Number(command.page) || current.current.page || 1;
    const previous = pagesRef.current;
    updateRef.current(command.type === 'clear'
      ? clearPage(previous, page)
      : setPageStrokes(previous, page, undoLast(pageStrokes(previous, page))));
  }), [sync.canEdit, sync.status, scope, sessionReady]);

  return <div className="ink-stage">
    <InkCanvas
      page={page}
      pages={pages}
      setPages={sync.update}
      active={Boolean(state.active) && sync.canEdit && sessionReady && (!scope || sync.status !== 'off')}
      color={state.color || '#e23b3b'}
      width={Number(state.width) || 5}
      erasing={Boolean(state.erasing)}
      onStrokeStart={() => { const bridge = window.fivegDesktop; if (bridge) void bridge.raiseToolbar().catch(() => undefined); }}
    />
  </div>;
}