export type InkPoint = { x: number; y: number };
export type InkStroke = { id: number; color: string; width: number; points: InkPoint[]; raw?: unknown };
export type InkPages = Record<number, InkStroke[]>;
export type LocalInkState = {
  page: number;
  active: boolean;
  color: string;
  width: number;
  erasing: boolean;
  autoSave?: boolean;
  syncStatus?: import('./ink-sync-controller').InkSyncStatus;
  hasDraft?: boolean;
  pages: InkPages;
  setActive: (value: boolean) => void;
  setColor: (value: string) => void;
  setWidth: (value: number) => void;
  setErasing: (value: boolean) => void;
  setPages: (next: InkPages) => void;
};

export function isEditingTarget(target: EventTarget | null, composing: boolean) {
  return composing || Boolean((target as Element | null)?.closest?.('input,select,textarea,button,[contenteditable]:not([contenteditable="false"])'));
}

export const normalizePoint = (clientX: number, clientY: number, rect: { left: number; top: number; width: number; height: number }): InkPoint => ({
  x: rect.width > 0 ? Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) : 0,
  y: rect.height > 0 ? Math.min(1, Math.max(0, (clientY - rect.top) / rect.height)) : 0,
});

export const pointDistance = (a: InkPoint, b: InkPoint) => Math.hypot(a.x - b.x, a.y - b.y);

export const shouldAppend = (stroke: InkStroke, point: InkPoint, minDistance = 0.0015) =>
  !stroke.points.length || pointDistance(stroke.points[stroke.points.length - 1], point) >= minDistance;

export function appendPoint(strokes: InkStroke[], id: number, point: InkPoint): InkStroke[] {
  return strokes.map(stroke => {
    if (stroke.id !== id) return stroke;
    if (!shouldAppend(stroke, point)) return stroke;
    return { ...stroke, points: [...stroke.points, point] };
  });
}

export function hitStroke(stroke: InkStroke, point: InkPoint, radius: number, size = { width: 1, height: 1 }) {
  const scale = (p: InkPoint) => ({ x: p.x * size.width, y: p.y * size.height });
  const p = scale(point);
  const points = stroke.points.map(scale);
  return points.some((a, index) => {
    const b = points[Math.min(index + 1, points.length - 1)];
    const dx = b.x - a.x, dy = b.y - a.y;
    const length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) <= radius;
  });
}

export function eraseStrokes(strokes: InkStroke[], point: InkPoint, radius = 0.022, size = { width: 1, height: 1 }): InkStroke[] {
  return strokes.filter(stroke => !hitStroke(stroke, point, radius, size));
}

export function undoLast(strokes: InkStroke[]): InkStroke[] {
  return strokes.slice(0, -1);
}

export function clearPage(pages: InkPages, page: number): InkPages {
  return { ...pages, [page]: [] };
}

export function pageStrokes(pages: InkPages, page: number): InkStroke[] {
  return pages[page] || [];
}

export function setPageStrokes(pages: InkPages, page: number, strokes: InkStroke[]): InkPages {
  return { ...pages, [page]: strokes };
}

export function strokeCount(pages: InkPages) {
  return Object.values(pages).reduce((sum, strokes) => sum + strokes.length, 0);
}