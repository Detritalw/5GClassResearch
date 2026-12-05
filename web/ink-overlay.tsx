import { useEffect, useRef, useState } from 'react';
import { InkCanvas } from './annotation';
import { Client } from './client';
import type { Session } from './client';
import { clearPage, undoLast, pageStrokes, setPageStrokes } from './ink-model';
import type { InkPages } from './ink-model';
import { useInkSync } from './use-ink-sync';

type InkState = { page?: number; active?: boolean; color?: string; width?: number; erasing?: boolean; key?: number };
type InkCommand = { type: 'clear' | 'undo'; page?: number };

export function InkOverlay() {
  const [state, setState] = useState<InkState>({ page: 1, active: false, color: '#e23b3b', width: 5, erasing: false });
  const [pages, setPages] = useState<InkPages>({});
  const [client, setClient] = useState<Client | null>(null);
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
      if (session.account) setClient(sessionClient);
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);

  const page = Number(state.page) > 0 ? Number(state.page) : 1;
  const sync = useInkSync({ client, materialKey: state.key, page, pages, setPages });
  const updateRef = useRef(sync.update);
  updateRef.current = sync.update;
  const saveRef = useRef(sync.save);
  saveRef.current = sync.save;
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
    const page = Number(command.page) || current.current.page || 1;
    const previous = pagesRef.current;
    updateRef.current(command.type === 'clear'
      ? clearPage(previous, page)
      : setPageStrokes(previous, page, undoLast(pageStrokes(previous, page))));
  }), []);

  return <div className="ink-stage">
    <InkCanvas
      page={page}
      pages={pages}
      setPages={sync.update}
      active={Boolean(state.active)}
      color={state.color || '#e23b3b'}
      width={Number(state.width) || 5}
      erasing={Boolean(state.erasing)}
      onStrokeStart={() => { const bridge = window.fivegDesktop; if (bridge) void bridge.raiseToolbar().catch(() => undefined); }}
    />
  </div>;
}