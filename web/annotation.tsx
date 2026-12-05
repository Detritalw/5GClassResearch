import { useEffect, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { appendPoint, eraseStrokes, normalizePoint, pageStrokes, setPageStrokes } from './ink-model';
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
  onStrokeStart?: () => void;
};

export function InkCanvas({ page, pages, setPages, active, color, width, erasing, className = '', onStrokeStart }: InkCanvasProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef<number | null>(null);
  const latest = useRef({ pages, page, color, width, erasing });
  latest.current = { pages, page, color, width, erasing };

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
      context.beginPath();
      context.lineCap = 'round';
      context.lineJoin = 'round';
      context.strokeStyle = stroke.color;
      context.lineWidth = stroke.width;
      const [first, ...rest] = stroke.points;
      context.moveTo(first.x * rect.width, first.y * rect.height);
      for (const point of rest) context.lineTo(point.x * rect.width, point.y * rect.height);
      if (!rest.length) context.lineTo(first.x * rect.width + 0.1, first.y * rect.height + 0.1);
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

  const erase = (point: InkPoint) => {
    const state = latest.current;
    const strokes = pageStrokes(state.pages, state.page);
    const next = eraseStrokes(strokes, point);
    if (next.length !== strokes.length) setPages(setPageStrokes(state.pages, state.page, next));
  };

  const down = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!active) return;
    event.preventDefault();
    onStrokeStart?.();
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = pointFrom(event);
    if (latest.current.erasing) { erase(point); return; }
    const stroke: InkStroke = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      color: latest.current.color,
      width: latest.current.width,
      points: [point],
    };
    drawing.current = stroke.id;
    setPages(setPageStrokes(latest.current.pages, latest.current.page, [...pageStrokes(latest.current.pages, latest.current.page), stroke]));
  };

  const move = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!active) return;
    const point = pointFrom(event);
    if (latest.current.erasing) { if (event.buttons) erase(point); return; }
    if (drawing.current == null) return;
    event.preventDefault();
    setPages(setPageStrokes(latest.current.pages, latest.current.page, appendPoint(pageStrokes(latest.current.pages, latest.current.page), drawing.current, point)));
  };

  const up = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (drawing.current == null) return;
    drawing.current = null;
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch {}
  };

  return <canvas
    ref={canvas}
    className={'ink-canvas' + (active ? ' drawing' : '') + (className ? ' ' + className : '')}
    aria-label="幻灯片批注画布"
    onPointerDown={down}
    onPointerMove={move}
    onPointerUp={up}
    onPointerCancel={up}
  />;
}

export function resetInkPages(): InkPages {
  return {};
}