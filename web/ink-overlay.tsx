import { useEffect, useRef, useState } from 'react';
import { InkCanvas } from './annotation';
import { clearPage, undoLast, pageStrokes, setPageStrokes } from './ink-model';
import type { InkPages } from './ink-model';

type InkState = { page?: number; active?: boolean; color?: string; width?: number; erasing?: boolean };
type InkCommand = { type: 'clear' | 'undo'; page?: number };

export function InkOverlay() {
  const [state, setState] = useState<InkState>({ page: 1, active: false, color: '#e23b3b', width: 5, erasing: false });
  const [pages, setPages] = useState<InkPages>({});
  const current = useRef(state);
  current.current = state;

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
    setPages(previous => command.type === 'clear'
      ? clearPage(previous, page)
      : setPageStrokes(previous, page, undoLast(pageStrokes(previous, page))));
  }), []);

  const page = Number(state.page) > 0 ? Number(state.page) : 1;
  return <div className="ink-stage">
    <InkCanvas
      page={page}
      pages={pages}
      setPages={setPages}
      active={Boolean(state.active)}
      color={state.color || '#e23b3b'}
      width={Number(state.width) || 5}
      erasing={Boolean(state.erasing)}
      onStrokeStart={() => { const bridge = window.fivegDesktop; if (bridge) void bridge.raiseToolbar().catch(() => undefined); }}
    />
  </div>;
}