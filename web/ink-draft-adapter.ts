import type { DesktopBridge } from './desktop-ui';
export function inkDraftAdapter(bridge: DesktopBridge | undefined): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  if (bridge) {
    if (!bridge.getInkDraft || !bridge.setInkDraft || !bridge.removeInkDraft) return null;
    return { getItem: key => bridge.getInkDraft!(key), setItem: (key, value) => bridge.setInkDraft!(key, value), removeItem: key => bridge.removeInkDraft!(key) };
  }
  try { return window.localStorage; } catch { return null; }
}
