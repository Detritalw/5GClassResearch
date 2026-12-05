import type { InkPages, InkPoint, InkStroke } from './ink-model';

export const DRAW_WIDTH = 2195;
export const DRAW_HEIGHT = 1235;
export const DEFAULT_INK_COLOR = '#ff0000';
export const DEFAULT_INK_WIDTH = 5;

export type RawPoint = {
  c: string; h: number; s: number; w: number; x: number; y: number;
  t_1: number; t_2: number; t_3: number; t_4: number;
};
export type RawStroke = RawPoint[];
export type RawDraw = Record<string, RawStroke[]>;

const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const rows = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const pageKey = (page: number) => 'page_' + page;

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map(key => [key, normalize(record[key])]));
  }
  return value;
}
export const drawSignature = (value: unknown) => JSON.stringify(normalize(value));

export function deserializeDraw(value: unknown): InkPages {
  const draw = object(value);
  const pages: InkPages = {};
  let serial = 0;
  for (const [key, strokes] of Object.entries(draw)) {
    const match = /^page_([0-9]+)$/.exec(key);
    if (!match) continue;
    const page = Number(match[1]);
    if (!Number.isSafeInteger(page) || page < 1) continue;
    const result: InkStroke[] = [];
    for (const rawStroke of rows(strokes)) {
      if (!Array.isArray(rawStroke) || !rawStroke.length) continue;
      const points: InkPoint[] = [];
      for (const point of rawStroke) {
        const row = object(point);
        const x = Number(row.x), y = Number(row.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        points.push({ x: Math.min(1, Math.max(0, x / DRAW_WIDTH)), y: Math.min(1, Math.max(0, y / DRAW_HEIGHT)) });
      }
      if (!points.length) continue;
      const first = object(rawStroke[0]);
      const color = typeof first.c === 'string' && /^#[0-9a-f]{6}$/i.test(first.c) ? first.c : DEFAULT_INK_COLOR;
      result.push({ id: --serial, color, width: DEFAULT_INK_WIDTH, points, raw: rawStroke });
    }
    if (result.length) pages[page] = result;
  }
  return pages;
}

function encode(stroke: InkStroke): RawStroke {
  const points = stroke.points.filter(point => Number.isFinite(point.x) && Number.isFinite(point.y));
  if (!points.length) return [];
  let minX = 0, minY = 0, maxX = 0, maxY = 0;
  points.forEach((point, index) => {
    if (point.x < points[minX].x) minX = index;
    if (point.y < points[minY].y) minY = index;
    if (point.x > points[maxX].x) maxX = index;
    if (point.y > points[maxY].y) maxY = index;
  });
  return points.map((point, index) => ({
    c: index === 0 ? stroke.color : '',
    h: DRAW_HEIGHT,
    s: index === 0 ? 5 : 0,
    w: DRAW_WIDTH,
    x: Number((point.x * DRAW_WIDTH).toFixed(2)),
    y: Number((point.y * DRAW_HEIGHT).toFixed(2)),
    t_1: index === minX ? 1 : 0,
    t_2: index === minY ? 1 : 0,
    t_3: index === maxX ? 1 : 0,
    t_4: index === maxY ? 1 : 0,
  }));
}

export function serializePages(pages: InkPages): RawDraw {
  const out: RawDraw = {};
  const entries = Object.entries(pages)
    .map(([page, strokes]) => [Number(page), strokes] as const)
    .filter(([page]) => Number.isSafeInteger(page) && page > 0)
    .sort(([left], [right]) => left - right);
  for (const [page, strokes] of entries) {
    const raw: RawStroke[] = [];
    for (const stroke of strokes) {
      if (Array.isArray(stroke.raw) && stroke.raw.length) raw.push(stroke.raw as RawStroke);
      else {
        const encoded = encode(stroke);
        if (encoded.length) raw.push(encoded);
      }
    }
    out[pageKey(page)] = raw;
  }
  return out;
}