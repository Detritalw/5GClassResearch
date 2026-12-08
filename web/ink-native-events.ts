import { pageStrokes, setPageStrokes } from './ink-model';
import type { InkPages } from './ink-model';

export type NativeStrokeEvent = { page?: number; id?: number; color?: string; width?: number; points?: { x: number; y: number }[] };
export type NativeEraseEvent = { page?: number; ids?: number[] };

const pageOf = (event: { page?: number }, fallback: number) => Number(event?.page) > 0 ? Number(event.page) : fallback;

// Native helper strokes cross the process boundary normalized to 0..1 and keep
// the same shape as canvas strokes, so drafts, merge and save stay unchanged.
export function mergeNativeStroke(pages: InkPages, event: NativeStrokeEvent, fallbackPage = 1): InkPages | null {
  const page = pageOf(event, fallbackPage);
  const id = Number(event?.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const points = (Array.isArray(event?.points) ? event.points : [])
    .map(point => ({ x: Math.min(1, Math.max(0, Number(point?.x))), y: Math.min(1, Math.max(0, Number(point?.y))) }))
    .filter(point => Number.isFinite(point.x) && Number.isFinite(point.y));
  if (!points.length) return null;
  const strokes = pageStrokes(pages, page);
  if (strokes.some(stroke => stroke.id === id)) return pages;
  const width = Number(event?.width);
  return setPageStrokes(pages, page, [...strokes, {
    id,
    color: typeof event.color === 'string' ? event.color : '#e23b3b',
    width: Number.isFinite(width) ? Math.min(20, Math.max(1, width)) : 5,
    points,
  }]);
}

export function eraseNativeStrokes(pages: InkPages, event: NativeEraseEvent, fallbackPage = 1): InkPages | null {
  const page = pageOf(event, fallbackPage);
  const ids = new Set((Array.isArray(event?.ids) ? event.ids : []).map(Number).filter(id => Number.isSafeInteger(id) && id !== 0));
  if (!ids.size) return null;
  const strokes = pageStrokes(pages, page);
  // The helper echoes the ids from the last render. Negative ids are page
  // positions assigned by renderCommand; positive ids belong to strokes the
  // helper created before the next render and still match the page model.
  const positions = new Set<number>();
  const modelIds = new Set<number>();
  for (const id of ids) {
    if (id < 0) positions.add(-id - 1);
    else modelIds.add(id);
  }
  const next = strokes.filter((stroke, index) => !positions.has(index) && !modelIds.has(stroke.id));
  return next.length === strokes.length ? pages : setPageStrokes(pages, page, next);
}
