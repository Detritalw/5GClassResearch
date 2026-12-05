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
  pages: InkPages;
  setActive: (value: boolean) => void;
  setColor: (value: string) => void;
  setWidth: (value: number) => void;
  setErasing: (value: boolean) => void;
  setPages: (next: InkPages) => void;
};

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

export function hitStroke(stroke: InkStroke, point: InkPoint, radius: number) {
  return stroke.points.some(item => pointDistance(item, point) <= radius);
}

export function eraseStrokes(strokes: InkStroke[], point: InkPoint, radius = 0.022): InkStroke[] {
  return strokes.filter(stroke => !hitStroke(stroke, point, radius));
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