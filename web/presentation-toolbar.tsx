import { Fragment, useEffect, useRef, useState } from 'react';
import { Client, describe } from './client';
import type { Lesson, Row, Session } from './client';
import { Icon } from './icons';
import { annotationColors, annotationWidths, photoSummary, quickSummary, shouldDismissToolPanel } from './toolbar-model';
import type { ToolKey } from './toolbar-model';
import { clearPage, pageStrokes, setPageStrokes, undoLast } from './ink-model';
import type { LocalInkState } from './ink-model';
import { ToolBubble, ToolIconButton } from './tool-bubble';
import type { BubbleDetail, BubbleHandlers, InkControls, ToolStartKind } from './tool-bubble';
import { onLessonChange } from './lesson-bus';

const buttons: ToolKey[] = ['mouse', 'ink', 'eraser', 'roll', 'race', 'quick', 'photo', 'score', 'more', 'end'];
const writes = new Set(['tool-start', 'tool-end', 'score', 'correction', 'assistant', 'analysis', 'end']);
const bridge = () => window.fivegDesktop;
const quiet = (promise: Promise<unknown> | undefined) => { void promise?.catch(() => undefined); };
const hasPhotoBridge = () => typeof window !== 'undefined' && Boolean(window.fivegDesktop?.choosePhoto);
const hasCaptureBridge = () => typeof window !== 'undefined' && Boolean(window.fivegDesktop?.capturePhoto);
const isToolFinished = (active: Lesson['active'] | undefined) => {
  if (!active) return false;
  if (active.kind === 'roll' || active.kind === 'race') return Boolean(active.studentName || active.stopped || active.timedOut);
  if (active.kind === 'quick') return Boolean(active.stopped || active.timedOut || quickSummary(active.results).ended);
  if (active.kind === 'photo') return Boolean(active.stopped || active.timedOut || photoSummary(active.results).ended);
  return Boolean(active.stopped || active.timedOut);
};

export function PresentationToolbar({ client, separate = false, localInk, onExitShow, onCaptureSlide }: { client: Client; separate?: boolean; localInk?: LocalInkState; onExitShow?: () => void; onCaptureSlide?: () => Promise<File | null> }) {
  const [panel, setPanel] = useState<ToolKey | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [lesson, setLesson] = useState<Lesson | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [notice, setNotice] = useState('');
  const [detail, setDetail] = useState<BubbleDetail>(null);
  const [inkOn, setInkOn] = useState(false);
  const [inkColor, setInkColor] = useState<string>(annotationColors[0]);
  const [inkWidth, setInkWidth] = useState<number>(annotationWidths[1]);
  const [inkErasing, setInkErasing] = useState(false);
  const [inkPage, setInkPage] = useState(1);
  const [inkPageSource, setInkPageSource] = useState<'unknown' | 'auto' | 'manual'>('unknown');
  const [inkKey, setInkKey] = useState<number | null>(null);
  const [inkScope, setInkScope] = useState('');
  const [inkStatus, setInkStatus] = useState<import('./ink-sync-controller').InkSyncStatus>('off');
  const [inkHasDraft, setInkHasDraft] = useState(false);
  const [inkLayer, setInkLayer] = useState<'electron' | 'native' | 'office' | 'none'>('electron');
  const [inkLayerLabel, setInkLayerLabel] = useState('Electron 覆盖层');
  const [inkLayerReason, setInkLayerReason] = useState('');
  const [inkLayerMessage, setInkLayerMessage] = useState('');
  const [inkLayerNotice, setInkLayerNotice] = useState('');
  const [inkManualLayer, setInkManualLayer] = useState('auto');
  const [inkLayerAvailable, setInkLayerAvailable] = useState<{ electron?: boolean; native?: boolean; office?: boolean }>({ electron: true, native: false, office: false });
  const current = useRef<Lesson | null>(null);
  const busyRef = useRef(false);
  busyRef.current = busy;
  const panelRef = useRef<ToolKey | null>(null);
  panelRef.current = panel;
  const dismissTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restarting = useRef(false);
  const clearDismissTimer = () => {
    if (dismissTimer.current) { clearTimeout(dismissTimer.current); dismissTimer.current = null; }
  };
  const set = (value: Lesson | null) => {
    const before = current.current?.active;
    current.current = value;
    setLesson(value);
    const openPanel = panelRef.current;
    if (!shouldDismissToolPanel(openPanel, before, value?.active)) return;
    clearDismissTimer();
    dismissTimer.current = setTimeout(() => {
      dismissTimer.current = null;
      if (restarting.current || panelRef.current !== openPanel) return;
      if (current.current?.active?.kind === openPanel) return;
      setPanel(null);
      setDetail(null);
      if (separate) quiet(bridge()?.openToolbarDetails(false));
    }, 800);
  };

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
        if (!busyRef.current && now?.writable && now.active && !now.active.stopped) set(await client.request<Lesson>('classroom/tool-poll', {}));
        else if (!busyRef.current) await refresh();
        if (running) setErr('');
      } catch (error) { if (running) setErr(describe(error)); }
      if (running) timer = setTimeout(poll, current.current?.active ? 1000 : 6000);
    };
    void poll();
    const off = onLessonChange(() => { void refresh().then(() => setErr('')).catch(() => undefined); });
    return () => { running = false; clearTimeout(timer); off(); };
  }, [client]);

  useEffect(() => {
    if (!separate) return;
    const apply = (state: import('./desktop-ui').InkStateMessage) => {
      if (state.page && state.page > 0) setInkPage(state.page);
      if (state.pageSource) setInkPageSource(state.pageSource);
      setInkKey(state.key ?? null);
      setInkScope(client.account && state.lessonId && state.handout && state.materialId ? [client.account, state.lessonId, state.handout, state.materialId].join('/') : '');
      if (typeof state.active === 'boolean') setInkOn(state.active);
      if (state.color) setInkColor(state.color);
      if (state.width) setInkWidth(state.width);
      if (typeof state.erasing === 'boolean') setInkErasing(state.erasing);
      if (state.inkLayer) setInkLayer(state.inkLayer);
      if (state.inkLayerLabel) setInkLayerLabel(state.inkLayerLabel);
      if (typeof state.inkLayerReason === 'string') setInkLayerReason(state.inkLayerReason);
      if (typeof state.inkLayerMessage === 'string') setInkLayerMessage(state.inkLayerMessage);
      if (typeof state.inkLayerNotice === 'string') setInkLayerNotice(state.inkLayerNotice);
      if (typeof state.inkManualLayer === 'string') setInkManualLayer(state.inkManualLayer);
      if (state.inkLayerAvailable) setInkLayerAvailable(state.inkLayerAvailable);
    };
    const off = bridge()?.onInkState(apply);
    void bridge()?.requestInkState().then(apply).catch(() => undefined);
    return off;
  }, [separate, client.account]);

  useEffect(() => {
    if (!separate || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel('fiveg-ink-status');
    channel.onmessage = event => { if (event.data?.scope === inkScope) { setInkStatus(event.data.status); setInkHasDraft(Boolean(event.data.hasDraft)); } };
    channel.postMessage({ request: true });
    return () => channel.close();
  }, [separate, inkScope]);

  useEffect(() => {
    if (!separate) return;
    return bridge()?.onToolbarCollapsed?.(value => {
      setCollapsed(value);
      if (value) { setPanel(null); setDetail(null); setInkOn(false); setInkErasing(false); }
    });
  }, [separate]);

  useEffect(() => {
    if (!separate) return;
    return bridge()?.onInkStrokeStart?.(() => {
      setPanel(prev => {
        if (prev === 'ink' || prev === 'eraser') {
          quiet(bridge()?.openToolbarDetails(false));
          return null;
        }
        return prev;
      });
    });
  }, [separate]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 2500);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => () => { if (dismissTimer.current) clearTimeout(dismissTimer.current); }, []);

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

  const setPointerMode = (active: boolean, erasing = false) => {
    setInkOn(active);
    setInkErasing(erasing);
    if (separate) {
      quiet(bridge()?.setInkConfig({ color: inkColor, width: inkWidth, erasing }));
      quiet(bridge()?.setInkMode(active));
    } else if (localInk) {
      localInk.setErasing(erasing);
      localInk.setActive(active);
    }
  };

  const endFinishedTool = () => {
    const active = current.current?.active;
    if (busyRef.current || !isToolFinished(active) || !active) return;
    quiet(client.request<Lesson>('classroom/tool-end', { objectId: active.objectId }, { confirmed: true }).then(next => { if (next) set(next); }));
  };

  const choose = (next: ToolKey) => {
    setDetail(null);
    setErr('');
    if (next === 'mouse') {
      endFinishedTool();
      setPointerMode(false, false);
      if (panel) {
        setPanel(null);
        if (separate) quiet(bridge()?.openToolbarDetails(false));
      }
      return;
    }
    if (next === 'ink') {
      endFinishedTool();
      const alreadyPen = (separate ? inkOn : Boolean(localInk?.active)) && !(separate ? inkErasing : Boolean(localInk?.erasing));
      setPointerMode(true, false);
      const opening = !alreadyPen || panel !== 'ink';
      setPanel(opening ? 'ink' : null);
      if (separate) quiet(bridge()?.openToolbarDetails(opening));
      return;
    }
    if (next === 'eraser') {
      endFinishedTool();
      const alreadyEraser = (separate ? inkOn : Boolean(localInk?.active)) && (separate ? inkErasing : Boolean(localInk?.erasing));
      setPointerMode(true, true);
      const opening = !alreadyEraser || panel !== 'eraser';
      setPanel(opening ? 'eraser' : null);
      if (separate) quiet(bridge()?.openToolbarDetails(opening));
      return;
    }
    const opening = panel !== next;
    if (!opening) endFinishedTool();
    setPointerMode(false, false);
    setPanel(opening ? next : null);
    if (separate) quiet(bridge()?.openToolbarDetails(opening));
    if (opening && (next === 'roll' || next === 'race' || next === 'quick') && !lesson?.active && lesson && !lesson.closed && lesson.writable) {
      startOrSwitch(next);
    }
    if (next === 'score' || next === 'more') void run<Lesson>('students', {}).then(value => { if (value) set(value); });
  };

  const collapse = () => {
    const next = !collapsed;
    setCollapsed(next);
    if (next) {
      endFinishedTool();
      setPanel(null);
      setDetail(null);
      if (separate) quiet(bridge()?.setInkMode(false));
      else localInk?.setActive(false);
    }
    if (separate) quiet(bridge()?.minimizeToolbar());
  };

  const ink: InkControls = localInk ? {
    page: localInk.page,
    active: localInk.active,
    color: localInk.color,
    width: localInk.width,
    erasing: localInk.erasing,
    autoSave: Boolean(localInk.autoSave),
    syncStatus: localInk.syncStatus,
    hasDraft: localInk.hasDraft,
    layer: 'electron',
    layerLabel: 'Electron 覆盖层',
    layerMessage: '',
    layerNotice: '',
    manualLayer: 'auto',
    layerAvailable: { electron: true, native: false, office: false },
    setActive: localInk.setActive,
    setColor: localInk.setColor,
    setWidth: localInk.setWidth,
    setErasing: localInk.setErasing,
    undo: () => localInk.setPages(setPageStrokes(localInk.pages, localInk.page, undoLast(pageStrokes(localInk.pages, localInk.page)))),
    clear: () => localInk.setPages(clearPage(localInk.pages, localInk.page)),
  } : {
    page: inkPage,
    pageSource: inkPageSource,
    active: inkOn,
    color: inkColor,
    width: inkWidth,
    erasing: inkErasing,
    autoSave: inkKey != null && Boolean(lesson?.writable),
    syncStatus: inkStatus,
    hasDraft: inkHasDraft,
    layer: inkLayer,
    layerLabel: inkLayerLabel,
    layerReason: inkLayerReason,
    layerMessage: inkLayerMessage,
    layerNotice: inkLayerNotice,
    manualLayer: inkManualLayer,
    layerAvailable: inkLayerAvailable,
    setLayer: value => { setInkManualLayer(value); quiet(bridge()?.setInkLayer?.(value)); },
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

  const startOrSwitch = (kind: ToolStartKind, file?: File | null) => {
    if (busy) return;
    setDetail(null);
    const currentTool = lesson?.active;
    if (!currentTool) {
      if (kind === 'photo') {
        if (!file) { setErr('请先选择 PNG 截图'); return; }
        void state('tool-start', new Blob([file], { type: 'image/png' }));
        return;
      }
      void state('tool-start', { kind });
      return;
    }
    const runRestart = async () => {
      restarting.current = true;
      setBusy(true);
      setErr('');
      try {
        const ended = await client.request<Lesson>('classroom/tool-end', { objectId: currentTool.objectId }, { confirmed: true });
        if (ended) set(ended);
        const payload = kind === 'photo' ? (file ? new Blob([file], { type: 'image/png' }) : null) : { kind };
        if (!payload) { setErr('请先选择 PNG 截图'); return; }
        const next = await client.request<Lesson>('classroom/tool-start', payload, { confirmed: true });
        if (next) set(next);
      } catch (error) {
        setErr(describe(error));
        await refresh().catch(() => undefined);
      } finally {
        restarting.current = false;
        setBusy(false);
      }
    };
    void runRestart();
  };

  const handlers: BubbleHandlers = {
    close: () => {
      if (panel === 'ink' || panel === 'eraser') setPointerMode(false, false);
      else endFinishedTool();
      setPanel(null);
      setDetail(null);
      if (separate) quiet(bridge()?.openToolbarDetails(false));
    },
    back: () => setDetail(null),
    switchPanel: (next: ToolKey) => {
      setDetail(null);
      setErr('');
      setPointerMode(false, false);
      setPanel(next);
      if (separate) quiet(bridge()?.openToolbarDetails(true));
    },
    start: startOrSwitch,
    restart: startOrSwitch,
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
    } : onCaptureSlide,
    end: () => {
      if (!lesson?.active) return;
      const finished = isToolFinished(lesson.active);
      setDetail(null);
      void state('tool-end', { objectId: lesson.active.objectId }).then(next => {
        if (next && finished) {
          setPanel(null);
          if (separate) quiet(bridge()?.openToolbarDetails(false));
        }
      });
    },
    score: async (students, points, objectId) => {
      const body: Row = { students, score: points };
      if (objectId) body.objectId = objectId;
      const result = await run('score', body);
      if (result !== undefined) {
        setNotice(`已给 ${students.length} 人${points > 0 ? '加 ' + points : '减 ' + Math.abs(points)} 分`);
        const active = current.current?.active;
        if (objectId && active && active.objectId === objectId && (active.kind === 'roll' || active.kind === 'race')) {
          const kind = active.kind;
          quiet(client.request<Lesson>('classroom/tool-end', { objectId }, { confirmed: true }).then(ended => {
            if (ended) set(ended);
            setTimeout(() => {
              setPanel(prev => {
                if (prev === kind) {
                  if (separate) quiet(bridge()?.openToolbarDetails(false));
                  return null;
                }
                return prev;
              });
            }, 800);
          }));
        }
      }
      return result;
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
    exitShow: () => {
      setDetail(null);
      setPanel(null);
      setPointerMode(false, false);
      if (separate) {
        void bridge()?.exitSlideshow?.().catch(error => setErr(describe(error)));
      } else {
        onExitShow?.();
      }
    },
    endLessonAndExit: () => {
      setDetail(null);
      setBusy(true);
      setErr('');
      return client.request<Lesson>('classroom/end', { force: true }, { confirmed: true, signal: AbortSignal.timeout(15000) })
        .then(async next => {
          if (next) set(next);
          setPanel(null);
          setPointerMode(false, false);
          if (separate) await bridge()?.exitSlideshow?.();
          else onExitShow?.();
        })
        .catch(async error => {
          setErr(describe(error));
          await refresh().catch(() => undefined);
        })
        .finally(() => setBusy(false));
    },
  };

  const activeInk = separate ? inkOn : Boolean(localInk?.active);
  const activeErasing = separate ? inkErasing : Boolean(localInk?.erasing);
  const isSelected = (key: ToolKey) => {
    if (key === 'mouse') return !activeInk && (!panel || panel === 'mouse');
    if (key === 'ink') return activeInk && !activeErasing;
    if (key === 'eraser') return activeInk && activeErasing;
    return panel === key;
  };

  const activeColor = separate ? inkColor : (localInk?.color || inkColor);
  return <div className={'presentation-tools' + (separate ? ' external-tools' : '') + (collapsed ? ' collapsed' : '')}>
    {!collapsed && panel && <div className="toolbar-bubble-slot">
      <ToolBubble key={panel} panel={panel} lesson={lesson} detail={detail} busy={busy} error={err} notice={notice} ink={ink} handlers={handlers} />
    </div>}
    <div className="toolbar-dock">
      <div className="toolbar-actions" aria-label="放映课堂工具">
        {!collapsed && buttons.map((key, index) => <Fragment key={key}>
          {(index === 3 || index === 9) && <span className="toolbar-sep" aria-hidden="true" />}
          <ToolIconButton panel={key} selected={isSelected(key)} live={lesson?.active?.kind === key} accentColor={key === 'ink' ? activeColor : undefined} onClick={() => choose(key)} />
        </Fragment>)}
        <button className="toolbar-collapse" onClick={collapse} aria-label={collapsed ? '展开课堂工具' : '收起课堂工具'} title={collapsed ? '展开课堂工具' : '收起课堂工具'}>
          <Icon name={collapsed ? 'up' : 'down'} size={16} />
          {collapsed && <span className="toolbar-label">展开</span>}
        </button>
      </div>
    </div>
  </div>;
}