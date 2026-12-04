/* 外观控件：明暗（跟随系统/浅/深）× 六配色 × 减少动效，持久化到本机。
 * SPDX-License-Identifier: GPL-3.0-or-later */
import { useEffect, useState } from 'react';
import { getAppearance, onAppearance, setAppearance, PALETTES } from './liquid';
import type { Appearance } from './liquid';

export function AppearanceControls({ compact = false }: { compact?: boolean }) {
  const [a, setA] = useState<Appearance>(getAppearance);
  useEffect(() => onAppearance(setA), []);
  return <div className={'appearance' + (compact ? ' compact' : '')} aria-label="外观设置">
    <label>明暗<select value={a.theme} onChange={e => setAppearance({ theme: e.target.value as Appearance['theme'] })}>
      <option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option>
    </select></label>
    <label>配色<select value={a.palette} onChange={e => setAppearance({ palette: e.target.value as Appearance['palette'] })}>
      {PALETTES.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
    </select></label>
    <label className="check"><input type="checkbox" checked={a.reduceMotion} onChange={e => setAppearance({ reduceMotion: e.target.checked })} />减少动效</label>
  </div>;
}