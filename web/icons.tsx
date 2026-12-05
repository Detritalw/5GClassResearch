import type { ReactNode } from 'react';

export type IconName =
  | 'roll' | 'race' | 'quick' | 'photo' | 'score' | 'more' | 'ink'
  | 'eraser' | 'undo' | 'clear' | 'close' | 'up' | 'down' | 'left' | 'right'
  | 'users' | 'chart' | 'grid' | 'spark' | 'power' | 'alert' | 'check' | 'play'
  | 'stop' | 'refresh' | 'camera' | 'palette' | 'fullscreen' | 'settings';

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

const paths: Record<IconName, ReactNode> = {
  roll: <><path d="M8 12V5.6a1.6 1.6 0 0 1 3.2 0V11"/><path d="M11.2 10.6V4.8a1.6 1.6 0 0 1 3.2 0v5.8"/><path d="M14.4 10.8V6.6a1.6 1.6 0 0 1 3.2 0V15a6 6 0 0 1-6 6h-1a5 5 0 0 1-4.3-2.5L4 14.4a1.7 1.7 0 0 1 2.8-1.9L8 14"/></>,
  race: <path d="M13.5 3L5 13.5h5.5L9.5 21 19 10.5h-5.5z"/>,
  quick: <><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9h8M8 13h5"/><path d="M14.5 16.5l1.6 1.6 2.9-3.2"/></>,
  photo: <><path d="M3.5 8.5h4l1.5-2.5h6l1.5 2.5h4v11h-17z"/><circle cx="12" cy="13.6" r="3.4"/></>,
  score: <path d="M12 3.6l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.8l5.9-.8z"/>,
  more: <><circle cx="5.5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18.5" cy="12" r="1.6"/></>,
  ink: <><path d="M4 20l1-4.2L16.2 4.6a2 2 0 0 1 2.8 0l.4.4a2 2 0 0 1 0 2.8L8.2 19z"/><path d="M14.5 6.5l3 3"/></>,
  eraser: <><path d="M7 20h13"/><path d="M5.5 15.5l7-7a2.2 2.2 0 0 1 3.1 0l2.9 2.9a2.2 2.2 0 0 1 0 3.1L14 19H9.5z"/><path d="M9 12l5 5"/></>,
  undo: <><path d="M9 7L4 12l5 5"/><path d="M4 12h9a6 6 0 0 1 6 6v1"/></>,
  clear: <><path d="M4 6.5h16M9.5 6.5V4h5v2.5"/><path d="M6.5 6.5L7.5 21h9l1-14.5"/><path d="M10.5 10v7M13.5 10v7"/></>,
  close: <path d="M6 6l12 12M18 6L6 18"/>,
  up: <path d="M5 14.5L12 8l7 6.5"/>,
  down: <path d="M5 9.5L12 16l7-6.5"/>,
  left: <path d="M14.5 5L8 12l6.5 7"/>,
  right: <path d="M9.5 5L16 12l-6.5 7"/>,
  users: <><circle cx="9" cy="8" r="3.2"/><path d="M2.8 19.5a6.2 6.2 0 0 1 12.4 0"/><path d="M16 5.4a3.2 3.2 0 0 1 0 6.2M17.5 14.4a6.2 6.2 0 0 1 3.7 5.1"/></>,
  chart: <><path d="M4 20V4"/><path d="M4 20h16"/><path d="M8 17v-5M12.5 17V7.5M17 17v-8"/></>,
  grid: <><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></>,
  spark: <><path d="M12 3l1.9 5.4L19.5 10l-5.6 1.6L12 17l-1.9-5.4L4.5 10l5.6-1.6z"/><path d="M18.5 16.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/></>,
  power: <><path d="M12 3.5v8"/><path d="M7.2 6.6a8 8 0 1 0 9.6 0"/></>,
  alert: <><path d="M12 4l9 16H3z"/><path d="M12 10v4.5M12 17.2v.6"/></>,
  check: <path d="M4.5 12.5l5 5 10-11"/>,
  play: <path d="M7 4.5l12 7.5-12 7.5z"/>,
  stop: <rect x="6" y="6" width="12" height="12" rx="1.5"/>,
  refresh: <><path d="M20 11a8 8 0 1 0-1.6 5.6"/><path d="M20 5v6h-6"/></>,
  camera: <><path d="M3.5 8.5h4l1.5-2.5h6l1.5 2.5h4v11h-17z"/><circle cx="12" cy="13.6" r="3.4"/></>,
  palette: <><path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.4 0 2.2-.9 2.2-2 0-1.4-1.2-1.8-1.2-3 0-1 .8-1.8 1.8-1.8h1.7a4 4 0 0 0 4-4c0-3.6-3.8-6.2-8.5-6.2z"/><circle cx="7.5" cy="10" r="1"/><circle cx="10" cy="6.8" r="1"/><circle cx="14.5" cy="6.8" r="1"/></>,
  fullscreen: <><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></>,
  settings: <><circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.6M12 18.6v2.6M21.2 12h-2.6M5.4 12H2.8M18.5 5.5l-1.9 1.9M7.4 16.6l-1.9 1.9M18.5 18.5l-1.9-1.9M7.4 7.4L5.5 5.5"/></>,
};

export function Icon({ name, className = 'ic' }: { name: IconName; className?: string }) {
  const filled = name === 'race' || name === 'score' || name === 'play' || name === 'more';
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false" {...(filled ? { fill: 'currentColor', stroke: 'none' } : stroke)}>{paths[name]}</svg>;
}