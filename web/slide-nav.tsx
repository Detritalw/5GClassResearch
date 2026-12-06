import { Icon } from './icons';

let inFlight = false;
function nav(direction: 'prev' | 'next') {
  const bridge = window.fivegDesktop;
  if (!bridge?.slideNav || inFlight) return;
  inFlight = true;
  void bridge.slideNav(direction).catch(() => undefined).finally(() => { inFlight = false; });
}

export function SlideNav({ side: _side }: { side: 'left' | 'right' }) {
  return <div className="slide-nav-stage">
    <button className="slide-nav-btn" type="button" aria-label="上一页" title="上一页" onClick={() => nav('prev')}>
      <Icon name="up" size={32} />
    </button>
    <button className="slide-nav-btn" type="button" aria-label="下一页" title="下一页" onClick={() => nav('next')}>
      <Icon name="down" size={32} />
    </button>
  </div>;
}