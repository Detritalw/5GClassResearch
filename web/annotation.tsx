import { useEffect, useRef } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import { eraseStrokes, normalizePoint, pageStrokes, setPageStrokes, shouldAppend } from './ink-model';
import type { InkPoint, InkPages, InkStroke } from './ink-model';

export type InkCanvasProps = {
  page: number;
  pages: InkPages;
  setPages: (next: InkPages) => void;
  active: boolean;
  color: string;
  width: number;
  erasing: boolean;
  className?: string;
  style?: CSSProperties;
  onStrokeStart?: () => void;
};

export function InkCanvas({ page, pages, setPages, active, color, width, erasing, className = '', style, onStrokeStart }: InkCanvasProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef<number | null>(null);
  const pointer = useRef<number | null>(null);
  const drawingPage = useRef<number | null>(null);
  const latest = useRef({ pages, page, color, width, erasing });
  latest.current = { pages, page, color, width, erasing };
  const working = useRef<InkPages | null>(null);
  const lastPoint = useRef<InkPoint | null>(null);
  const lastMid = useRef<InkPoint | null>(null);
  const surface = useRef<{ ctx: CanvasRenderingContext2D; rect: DOMRect } | null>(null);

  const redraw = () => {
    const element = canvas.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const pixelWidth = Math.max(1, Math.round(rect.width * ratio));
    const pixelHeight = Math.max(1, Math.round(rect.height * ratio));
    if (element.width !== pixelWidth || element.height !== pixelHeight) {
      element.width = pixelWidth;
      element.height = pixelHeight;
    }
    const context = element.getContext('2d');
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, rect.width, rect.height);
    for (const stroke of pageStrokes(latest.current.pages, latest.current.page)) {
      if (!stroke.points.length) continue;
      const [first, ...rest] = stroke.points;
      if (!rest.length) {
        context.beginPath();
        context.fillStyle = stroke.color;
        context.arc(first.x * rect.width, first.y * rect.height, Math.max(1, stroke.width / 2), 0, Math.PI * 2);
        context.fill();
        continue;
      }
      context.beginPath();
      context.lineCap = 'round';
      context.lineJoin = 'round';
      context.strokeStyle = stroke.color;
      context.lineWidth = stroke.width;
      context.moveTo(first.x * rect.width, first.y * rect.height);
      if (rest.length === 1) {
        context.lineTo(rest[0].x * rect.width, rest[0].y * rect.height);
      } else {
        for (let i = 0; i < rest.length - 1; i++) {
          const curr = rest[i], next = rest[i + 1];
          const midX = ((curr.x + next.x) * 0.5) * rect.width;
          const midY = ((curr.y + next.y) * 0.5) * rect.height;
          context.quadraticCurveTo(curr.x * rect.width, curr.y * rect.height, midX, midY);
        }
        const tail = rest[rest.length - 1];
        context.lineTo(tail.x * rect.width, tail.y * rect.height);
      }
      context.stroke();
    }
  };
  const redrawRef = useRef(redraw);
  redrawRef.current = redraw;

  useEffect(() => { redraw(); }, [pages, page]);
  useEffect(() => {
    const element = canvas.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => redrawRef.current());
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const pointFrom = (event: ReactPointerEvent<HTMLCanvasElement>): InkPoint => {
    const rect = event.currentTarget.getBoundingClientRect();
    return normalizePoint(event.clientX, event.clientY, rect);
  };

  const beginSurface = () => {
    const element = canvas.current;
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const pixelWidth = Math.max(1, Math.round(rect.width * ratio));
    const pixelHeight = Math.max(1, Math.round(rect.height * ratio));
    if (element.width !== pixelWidth || element.height !== pixelHeight) {
      element.width = pixelWidth;
      element.height = pixelHeight;
      redraw();
    }
    const context = element.getContext('2d');
    if (!context) return null;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    return { ctx: context, rect };
  };

  const curve = (fromMid: InkPoint, control: InkPoint, toMid: InkPoint, stroke: InkStroke) => {
    const state = surface.current;
    if (!state) return;
    state.ctx.beginPath();
    state.ctx.lineCap = 'round';
    state.ctx.lineJoin = 'round';
    state.ctx.strokeStyle = stroke.color;
    state.ctx.lineWidth = stroke.width;
    state.ctx.moveTo(fromMid.x * state.rect.width, fromMid.y * state.rect.height);
    state.ctx.quadraticCurveTo(control.x * state.rect.width, control.y * state.rect.height, toMid.x * state.rect.width, toMid.y * state.rect.height);
    state.ctx.stroke();
  };

  const dot = (point: InkPoint, stroke: InkStroke) => {
    const state = surface.current;
    if (!state) return;
    state.ctx.beginPath();
    state.ctx.fillStyle = stroke.color;
    state.ctx.arc(point.x * state.rect.width, point.y * state.rect.height, Math.max(1, stroke.width / 2), 0, Math.PI * 2);
    state.ctx.fill();
  };

  const erase = (point: InkPoint) => {
    const state = latest.current;
    const rect = canvas.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return;
    const pages = working.current || state.pages;
    const strokes = pageStrokes(pages, state.page);
    const next = eraseStrokes(strokes, point, Math.max(12, state.width * 2), { width: rect.width, height: rect.height });
    if (next.length !== strokes.length) {
      working.current = setPageStrokes(pages, state.page, next);
      setPages(working.current);
    }
  };

  const finish = () => {
    const previousPage = drawingPage.current;
    const state = latest.current;
    const stroke = working.current && previousPage != null ? pageStrokes(working.current, previousPage).find(item => item.id === drawing.current) : undefined;
    const current = previousPage == null ? [] : pageStrokes(state.pages, previousPage);
    const next = stroke && previousPage != null ? setPageStrokes(state.pages, previousPage, [...current.filter(item => item.id !== stroke.id), stroke]) : null;
    const captured = pointer.current;
    pointer.current = null;
    if (captured != null && canvas.current?.hasPointerCapture(captured)) {
      try { canvas.current.releasePointerCapture(captured); } catch {}
    }
    drawing.current = null;
    drawingPage.current = null;
    pointer.current = null;
    lastPoint.current = null;
    lastMid.current = null;
    surface.current = null;
    working.current = null;
    if (next) setPages(next);
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => { finishRef.current(); }, [page, active, erasing]);
  useEffect(() => {
    const flush = () => finishRef.current();
    window.addEventListener('fiveg:flush-ink', flush);
    return () => window.removeEventListener('fiveg:flush-ink', flush);
  }, []);
  useEffect(() => () => { finishRef.current(); }, []);

  const down = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!active || pointer.current != null || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    onStrokeStart?.();
    pointer.current = event.pointerId;
    drawingPage.current = page;
    event.currentTarget.setPointerCapture(event.pointerId);
    surface.current = beginSurface();
    const point = pointFrom(event);
    const state = latest.current;
    if (state.erasing) { erase(point); return; }
    const stroke: InkStroke = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      color: state.color,
      width: state.width,
      points: [point],
    };
    drawing.current = stroke.id;
    lastPoint.current = point;
    lastMid.current = point;
    working.current = setPageStrokes(state.pages, state.page, [...pageStrokes(state.pages, state.page), stroke]);
    dot(point, stroke);
  };

  const move = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!active || pointer.current !== event.pointerId || drawingPage.current !== page) return;
    const point = pointFrom(event);
    const state = latest.current;
    if (state.erasing) { erase(point); return; }
    if (drawing.current == null || !working.current) return;
    const strokes = pageStrokes(working.current, state.page);
    const stroke = strokes.find(item => item.id === drawing.current);
    if (!stroke || !shouldAppend(stroke, point)) return;
    event.preventDefault();
    const previous = lastPoint.current || stroke.points[stroke.points.length - 1];
    const prevMid = lastMid.current || previous;
    const nextMid = { x: (previous.x + point.x) * 0.5, y: (previous.y + point.y) * 0.5 };
    stroke.points.push(point);
    lastPoint.current = point;
    lastMid.current = nextMid;
    curve(prevMid, previous, nextMid, stroke);
  };

  const up = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (pointer.current !== event.pointerId) return;
    finish();
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch {}
  };

  return <canvas
    ref={canvas}
    style={style}
    className={'ink-canvas' + (active ? ' drawing' : '') + (active && erasing ? ' erasing' : '') + (className ? ' ' + className : '')}
    aria-label="幻灯片批注画布"
    onPointerDown={down}
    onPointerMove={move}
    onPointerUp={up}
    onPointerCancel={up}
    onLostPointerCapture={up}
  />;
}