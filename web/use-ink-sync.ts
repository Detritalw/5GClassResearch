import { useEffect, useRef, useState } from 'react';
import type { Client } from './client';
import type { InkPages } from './ink-model';
import { InkSyncController, validMaterialKey } from './ink-sync-controller';
import type { InkSyncStatus } from './ink-sync-controller';

export type { InkSyncStatus } from './ink-sync-controller';
export function useInkSync({ client, materialKey, scope, objectId, materialId, lessonId, page, pages, setPages, writable = false }: {
  client: Client | null; materialKey: number | null | undefined; scope: string; objectId: number; materialId: number; lessonId: number; page: number;
  pages: InkPages; setPages: (next: InkPages) => void; writable?: boolean;
}) {
  const [status, setStatus] = useState<InkSyncStatus>('off');
  const [canEdit, setCanEdit] = useState(false);
  const [hasDraft, setHasDraft] = useState(false);
  const controller = useRef<InkSyncController | null>(null);
  const setPagesRef = useRef(setPages); setPagesRef.current = setPages;
  const pagesRef = useRef(pages); pagesRef.current = pages;
  useEffect(() => {
    if (!validMaterialKey(materialKey) || !scope) { setStatus('off'); setCanEdit(true); setHasDraft(false); return; }
    setCanEdit(false);
    let storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null = null;
    const bridge = window.fivegDesktop;
    if (bridge) {
      if (bridge.getInkDraft && bridge.setInkDraft && bridge.removeInkDraft) storage = {
        getItem: key => bridge.getInkDraft!(key),
        setItem: (key, value) => bridge.setInkDraft!(key, value),
        removeItem: key => bridge.removeInkDraft!(key),
      };
    } else {
      try { storage = window.localStorage; } catch { /* storage can be disabled */ }
    }
    const instance = new InkSyncController({
      key: materialKey, scope, objectId, materialId, lessonId, writable, storage,
      request: client ? (path, input, options) => client.request(path, input, options) : null,
      onPages: next => { pagesRef.current = next; setPagesRef.current(next); }, onStatus: next => { setStatus(next); setCanEdit(instance.canEdit()); setHasDraft(instance.hasDraft()); },
    });
    controller.current = instance;
    void instance.start();
    return () => { if (controller.current === instance) controller.current = null; void instance.save(); instance.close(); };
  }, [client, materialKey, scope, objectId, materialId, lessonId, writable]);
  useEffect(() => {
    const flush = () => { void controller.current?.save(); };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, []);
  useEffect(() => { void controller.current?.save(); }, [page]);
  const update = (next: InkPages) => {
    pagesRef.current = next;
    setPagesRef.current(next);
    controller.current?.update(next);
  };
  return { status, canEdit, hasDraft, update, save: () => controller.current?.save() };
}
