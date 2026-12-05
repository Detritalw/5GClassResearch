import { Icon } from './icons';

export function SlideNav({ side }: { side: 'left' | 'right' }) {
  const direction = side === 'left' ? 'prev' : 'next';
  const label = direction === 'prev' ? '上一页' : '下一页';
  return <div className="slide-nav-stage">
    <button className="slide-nav-btn" type="button" aria-label={label} title={label} onClick={() => { const bridge = window.fivegDesktop; if (bridge) void bridge.slideNav?.(direction)?.catch(() => undefined); }}>
      <Icon name={direction === 'prev' ? 'up' : 'down'} size={32} />
    </button>
  </div>;
}