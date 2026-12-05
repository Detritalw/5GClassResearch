import { useEffect, useRef, useState } from 'react';
import { Client, describe } from './client';
import type { Lesson, Row, Session } from './client';
import { Icon } from './icons';
import { annotationColors, annotationWidths } from './toolbar-model';
import type { ToolKey } from './toolbar-model';
import { clearPage, pageStrokes, setPageStrokes, undoLast } from './ink-model';
import type { LocalInkState } from './ink-model';
import { ToolBubble, ToolIconButton } from './tool-bubble';
import type { BubbleDetail, BubbleHandlers, InkControls, ToolStartKind } from './tool-bubble';
import { onLessonChange } from './lesson-bus';

const buttons: ToolKey[] = ['roll', 'race', 'quick', 'photo', 'score', 'ink', 'more'];
const writes = new Set(['tool-start', 'tool-end', 'score', 'correction', 'assistant', 'analysis', 'end']);
const bridge = () => window.fivegDesktop;
const quiet = (promise: Promise<unknown> | undefined) => { void promise?.catch(() => undefined); };
const hasPhotoBridge = () => typeof window !== 'undefined' && Boolean(window.fivegDesktop?.choosePhoto);
const hasCaptureBridge = () => typeof window !== 'undefined' && Boolean(window.fivegDesktop?.capturePhoto);

export function PresentationToolbar({ client, separate = false, localInk }: { client: Client; separate?: boolean; localInk?: LocalInkState }) {
  const [panel, setPanel] = useState<ToolKey | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [lesson, setLesson] = useState<Lesson | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [detail, setDetail] = useState<BubbleDetail>(null);
  const [inkOn, setInkOn] = useState(false);
  const [inkColor, setInkColor] = useState<string>(annotationColors[0]);
  const [inkWidth, setInkWidth] = useState<number>(annotationWidths[1]);
  const [inkErasing, setInkErasing] = useState(false);
  const [inkPage, setInkPage] = useState(1);
  const [inkKey, setInkKey] = useState(0);
  const current = useRef<Lesson | null>(null);
  const set = (value: Lesson | null) => { current.current = value; setLesson(value); };

  const refresh = async () => {
    const session = client.accept(await client.request<Session>('session'));
    set(session.lesson);
    return session.lesson;
  };

  useEffect(() => {
    let running = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (!running) return;
      try {
        const now = current.current;
        if (!busy && now?.writable && now.active && !now.active.stopped) set(await client.request<Lesson>('classroom/tool-poll', {}));
        else if (!busy) await refresh();
      } catch (error) { if (running) setErr(describe(error)); }
      if (running) timer = setTimeout(poll, current.current?.active ? 1000 : 6000);
    };
    void poll();
    const off = onLessonChange(() => { void refresh().then(() => setErr('')).catch(() => undefined); });
    return () => { running = false; clearTimeout(timer); off(); };
  }, [busy, client]);

  useEffect(() => {
    if (!separate) return;
    const apply = (state: { page?: number; active?: boolean; color?: string; width?: number; erasing?: boolean; key?: number }) => {
      if (state.page && state.page > 0) setInkPage(state.page);
      if (state.key && state.key > 0) setInkKey(state.key);
      if (typeof state.active === 'boolean') setInkOn(state.active);
      if (state.color) setInkColor(state.color);
      if (state.width) setInkWidth(state.width);
      if (typeof state.erasing === 'boolean') setInkErasing(state.erasing);
    };
    const off = bridge()?.onInkState(apply);
    void bridge()?.requestInkState().then(apply).catch(() => undefined);
    return off;
  }, [separate]);

  const run = async <T,>(action: string, body: Row | Blob = {}) => {
    if (busy) return undefined;
    setBusy(true);
    setErr('');
    try {
      return await client.request<T>('classroom/' + action, body, { confirmed: writes.has(action) });
    } catch (error) {
      setErr(describe(error));
      await refresh().catch(() => undefined);
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  const state = async (action: string, body: Row | Blob = {}) => {
    const next = await run<Lesson>(action, body);
    if (next) set(next);
    return next;
  };

  const choose = (next: ToolKey) => {
    const opening = panel !== next;
    if (panel === 'ink' && next !== 'ink') {
      setInkOn(false);
      if (separate) quiet(bridge()?.setInkMode(false));
      else localInk?.setActive(false);
    } else if (opening && next === 'ink') {
      setInkOn(true);
      if (separate) quiet(bridge()?.setInkMode(true));
      else localInk?.setActive(true);
    }
    setDetail(null);
    setErr('');
    setPanel(opening ? next : null);
    if (separate) quiet(bridge()?.openToolbarDetails(opening));
    if (next === 'score' || next === 'more') void run<Lesson>('students', {}).then(value => { if (value) set(value); });
  };

  const collapse = () => {
    const next = !collapsed;
    setCollapsed(next);
    if (next) {
      setPanel(null);
      setDetail(null);
      if (separate) quiet(bridge()?.setInkMode(false));
      else localInk?.setActive(false);
    }
    if (separate) {
      quiet(bridge()?.minimizeToolbar());
      if (next) quiet(bridge()?.openToolbarDetails(false));
    }
  };

  const ink: InkControls = localInk ? {
    page: localInk.page,
    active: localInk.active,
    color: localInk.color,
    width: localInk.width,
    erasing: localInk.erasing,
    autoSave: Boolean(localInk.autoSave),
    setActive: localInk.setActive,
    setColor: localInk.setColor,
    setWidth: localInk.setWidth,
    setErasing: localInk.setErasing,
    undo: () => localInk.setPages(setPageStrokes(localInk.pages, localInk.page, undoLast(pageStrokes(localInk.pages, localInk.page)))),
    clear: () => localInk.setPages(clearPage(localInk.pages, localInk.page)),
  } : {
    page: inkPage,
    active: inkOn,
    color: inkColor,
    width: inkWidth,
    erasing: inkErasing,
    autoSave: inkKey > 0 && Boolean(lesson?.writable),
    setActive: value => { setInkOn(value); quiet(bridge()?.setInkMode(value)); },
    setColor: value => {
      setInkColor(value);
      setInkErasing(false);
      quiet(bridge()?.setInkConfig({ color: value, width: inkWidth, erasing: false }));
    },
    setWidth: value => {
      setInkWidth(value);
      quiet(bridge()?.setInkConfig({ color: inkColor, width: value, erasing: inkErasing }));
    },
    setErasing: value => {
      setInkErasing(value);
      if (value) setInkOn(true);
      if (value) quiet(bridge()?.setInkMode(true));
      quiet(bridge()?.setInkConfig({ color: inkColor, width: inkWidth, erasing: value }));
    },
    setPage: value => { setInkPage(value); quiet(bridge()?.setInkPage(value)); },
    undo: () => quiet(bridge()?.inkCommand({ type: 'undo', page: inkPage })),
    clear: () => quiet(bridge()?.inkCommand({ type: 'clear', page: inkPage })),
  };

  const handlers: BubbleHandlers = {
    close: () => {
      if (panel === 'ink') {
        if (separate) quiet(bridge()?.setInkMode(false));
        else localInk?.setActive(false);
      }
      setPanel(null);
      setDetail(null);
      if (separate) quiet(bridge()?.openToolbarDetails(false));
    },
    back: () => setDetail(null),
    start: (kind: ToolStartKind, file?: File | null) => {
      setDetail(null);
      if (kind === 'photo') {
        if (!file) { setErr('请先选择 PNG 截图'); return; }
        void state('tool-start', new Blob([file], { type: 'image/png' }));
        return;
      }
      void state('tool-start', { kind });
    },
    choosePhoto: separate && hasPhotoBridge() ? async () => {
      const picked = await bridge()?.choosePhoto?.();
      if (!picked) return null;
      const bytes = new Uint8Array(picked.bytes.byteLength);
      bytes.set(picked.bytes);
      return new File([bytes], picked.name, { type: 'image/png' });
    } : undefined,
    capturePhoto: separate && hasCaptureBridge() ? async () => {
      const shot = await bridge()?.capturePhoto?.();
      if (!shot) return null;
      const bytes = new Uint8Array(shot.bytes.byteLength);
      bytes.set(shot.bytes);
      return new File([bytes], shot.name, { type: 'image/png' });
    } : undefined,
    end: () => { if (lesson?.active) void state('tool-end', { objectId: lesson.active.objectId }); },
    score: (students, points, objectId) => {
      const body: Row = { students, score: points };
      if (objectId) body.objectId = objectId;
      return run('score', body);
    },
    correction: (active, type) => { if (lesson?.active) void state('correction', { active, objectId: lesson.active.objectId, correctType: type }); },
    correctionStatus: () => {
      if (!lesson?.active) return;
      void run<Row>('correction-status', { objectId: lesson.active.objectId }).then(value => { if (value) setDetail({ kind: 'correction', value }); });
    },
    rank: () => void run<Row[]>('rank', {}).then(value => { if (value) setDetail({ kind: 'rank', value }); }),
    roster: () => setDetail({ kind: 'roster', value: lesson?.students || [] }),
    tools: () => void run<Row[]>('tools', {}).then(value => { if (value) setDetail({ kind: 'tools', value }); }),
    assistant: () => void state('assistant', { active: !lesson?.assistant }),
    analysis: () => void run<{ lesson: Lesson; analysis: unknown }>('analysis', {}).then(value => {
      if (!value) return;
      set(value.lesson);
      setDetail({ kind: 'analysis', value: value.analysis });
    }),
    endLesson: () => {
      setDetail(null);
      setBusy(true);
      setErr('');
      return client.request<Lesson>('classroom/end', { force: true }, { confirmed: true, signal: AbortSignal.timeout(15000) })
        .then(next => {
          if (next) set(next);
          setPanel(null);
          if (separate) quiet(bridge()?.openToolbarDetails(false));
        })
        .catch(async error => {
          setErr(describe(error));
          await refresh().catch(() => undefined);
        })
        .finally(() => setBusy(false));
    },
  };

  return <div className={'presentation-tools' + (separate ? ' external-tools' : '') + (collapsed ? ' collapsed' : '')}>
    {!collapsed && panel && <div className="toolbar-bubble-slot">
      <ToolBubble panel={panel} lesson={lesson} detail={detail} busy={busy} error={err} ink={ink} handlers={handlers} />
    </div>}
    <div className="toolbar-dock">
      <div className="toolbar-actions" aria-label="放映课堂工具">
        {!collapsed && buttons.map(key => <ToolIconButton key={key} panel={key} selected={panel === key} live={lesson?.active?.kind === key} onClick={() => choose(key)} />)}
        <button className="toolbar-collapse" onClick={collapse} aria-label={collapsed ? '展开课堂工具' : '收起课堂工具'} title={collapsed ? '展开课堂工具' : '收起课堂工具'}>
          <Icon name={collapsed ? 'up' : 'down'} size={16} />
        </button>
      </div>
    </div>
  </div>;
}