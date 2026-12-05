import { useEffect, useRef, useState } from 'react';
import type { Client } from './client';
import { ClientError } from './client';
import type { InkPages } from './ink-model';
import { deserializeDraw, drawSignature, serializePages } from './draw-model';

export type InkSyncStatus = 'off' | 'loading' | 'synced' | 'pending' | 'error';

export function useInkSync({ client, materialKey, page, pages, setPages, enabled = true }: {
  client: Client | null;
  materialKey: number | null | undefined;
  page: number;
  pages: InkPages;
  setPages: (next: InkPages) => void;
  enabled?: boolean;
}) {
  const [status, setStatus] = useState<InkSyncStatus>('off');
  const base = useRef<unknown>(null);
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const clientRef = useRef(client); clientRef.current = client;
  const keyRef = useRef(materialKey); keyRef.current = materialKey;
  const setPagesRef = useRef(setPages); setPagesRef.current = setPages;
  const enabledRef = useRef(enabled); enabledRef.current = enabled;
  const dirty = useRef(false), saving = useRef(false), blocked = useRef(false), mounted = useRef(true);
  const revision = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const clear = () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = undefined; }
  };

  const save = async () => {
    if (!enabledRef.current || blocked.current || saving.current || !dirty.current) return;
    if (!base.current || !clientRef.current || !keyRef.current) return;
    clear();
    saving.current = true;
    if (mounted.current) setStatus('pending');
    const snapshotPages = pagesRef.current;
    const snapshotRevision = revision.current;
    const next = serializePages(snapshotPages);
    try {
      const result = await clientRef.current.request<{ draw_data: unknown }>('classroom/draw-save', { key: keyRef.current, base: base.current, draw_data: next }, { confirmed: true });
      const merged = result?.draw_data && typeof result.draw_data === 'object' ? result.draw_data : next;
      base.current = merged;
      const mergedPages = deserializeDraw(merged);
      if (!mounted.current) { dirty.current = false; return; }
      if (revision.current !== snapshotRevision) {
        for (const [page, strokes] of Object.entries(pagesRef.current)) {
          const number = Number(page);
          if (!Number.isSafeInteger(number)) continue;
          const before = new Set((snapshotPages[number] || []).map(stroke => stroke.id));
          mergedPages[number] = [...(mergedPages[number] || []), ...strokes.filter(stroke => !before.has(stroke.id))];
        }
        setPagesRef.current(mergedPages);
        setStatus('pending');
        schedule();
      } else {
        if (drawSignature(serializePages(mergedPages)) !== drawSignature(next)) setPagesRef.current(mergedPages);
        dirty.current = false;
        setStatus('synced');
      }
    } catch (error) {
      if (mounted.current) setStatus('error');
      if (error instanceof ClientError && (error.uncertain || error.status === 409)) blocked.current = true;
    } finally {
      saving.current = false;
    }
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  const schedule = (delay = 5000) => {
    if (!enabledRef.current || blocked.current || !clientRef.current || !keyRef.current) return;
    clear();
    timer.current = setTimeout(() => { void saveRef.current(); }, delay);
  };

  const update = (next: InkPages) => {
    revision.current += 1;
    dirty.current = true;
    setPagesRef.current(next);
    schedule();
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clear();
      if (dirty.current) void saveRef.current();
    };
  }, []);

  useEffect(() => {
    if (!enabled || !client || !materialKey) {
      setStatus('off');
      base.current = null;
      dirty.current = false;
      return;
    }
    let live = true;
    clear();
    dirty.current = false;
    blocked.current = false;
    base.current = null;
    setStatus('loading');
    void client.request<{ draw_data: unknown }>('classroom/draw-state', { key: materialKey }).then(result => {
      if (!live) return;
      const data = result?.draw_data && typeof result.draw_data === 'object' ? result.draw_data : {};
      base.current = data;
      const loaded = deserializeDraw(data);
      if (dirty.current) {
        const mergedPages: InkPages = { ...loaded };
        for (const [page, strokes] of Object.entries(pagesRef.current)) {
          const number = Number(page);
          if (Number.isSafeInteger(number) && strokes.length) mergedPages[number] = [...(mergedPages[number] || []), ...strokes];
        }
        setPagesRef.current(mergedPages);
        schedule();
      } else {
        setPagesRef.current(loaded);
        dirty.current = false;
      }
      setStatus('synced');
    }).catch(() => { if (live) setStatus('error'); });
    return () => { live = false; clear(); };
  }, [client, materialKey, enabled]);

  useEffect(() => {
    if (dirty.current && !blocked.current) void saveRef.current();
  }, [page]);

  return { status, update, save };
}