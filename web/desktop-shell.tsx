/* Windows 大屏客户端外壳：按验收台概念稿，以课堂为中心。
 * 顶栏 = 标识 + 页面标题/副标题 + 「上课 / 教学管理」 + 网络状态 + 大屏设置 + 账号；
 * 不再常驻网页版那条十几个后台模块的侧栏——后台模块收进「教学管理」启动台，按需进入。
 * SPDX-License-Identifier: GPL-3.0-or-later */
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { Session } from './client';
import { confirmDialog } from './dialog';
import { Icon } from './icons';
import type { IconName } from './icons';
import { AppearanceControls } from './appearance';

type Section = { key: string; name: string; icon: IconName; desc: string };
export const desktopSections: Section[] = [
  { key: 'score', name: '学生与小组评分', icon: 'star', desc: '查询评分记录，为学生和小组加减分' },
  { key: 'roster', name: '班级与学生', icon: 'users', desc: '班级名单、学生账号与分组' },
  { key: 'evaluation', name: '综合评价与德育', icon: 'ribbon', desc: '综合评价、德育考评、表扬与警示' },
  { key: 'resources', name: '教学资源', icon: 'book', desc: '讲义、资源广场与素材上传' },
  { key: 'exams', name: '作业与考务', icon: 'task', desc: '作业、考试、阅卷与成绩' },
  { key: 'analysis', name: '学情与课堂分析', icon: 'chart', desc: '错题、学情与课堂报告' },
  { key: 'push', name: '智能推送', icon: 'send', desc: '个性化练习推送与完成情况' },
  { key: 'ai', name: 'AI 助手', icon: 'spark', desc: '智能备课方案与学情报告' },
  { key: 'notices', name: '站内通知', icon: 'mail', desc: '问题反馈、答疑与批改消息' },
  { key: 'recorded', name: '课堂录播', icon: 'video', desc: '公开课堂与我的录播' },
  { key: 'settings', name: '个人与大屏设置', icon: 'settings', desc: '默认班级学科、放映方式、账号资料' },
];

const today = () => new Date().toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', weekday: 'short' });
const initials = (name: string) => (name || '师').replace(/\s+/g, '').slice(-2);

function useOnline() {
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  useEffect(() => {
    const up = () => setOnline(true), down = () => setOnline(false);
    addEventListener('online', up); addEventListener('offline', down);
    return () => { removeEventListener('online', up); removeEventListener('offline', down); };
  }, []);
  return online;
}

export function DesktopShell({ session, page, onPage, onAdd, onAuth, children }: {
  session: Session;
  page: string;
  onPage: (page: string) => void;
  onAdd: () => void;
  onAuth: (action: string, data: Record<string, unknown>, confirmed?: boolean) => Promise<void>;
  children: ReactNode;
}) {
  const online = useOnline();
  const [menu, setMenu] = useState(false);
  const account = session.account!;
  const lesson = session.lesson;
  const live = Boolean(lesson && !lesson.closed);
  const section = desktopSections.find(s => s.key === page);
  const managing = page === 'manage' || Boolean(section);
  const title = page === 'classroom' ? (live ? '上课工作台' : '开课区') : page === 'manage' ? '教学管理' : section?.name || '教学管理';
  const subtitle = page === 'classroom' && live && lesson
    ? [lesson.info.name || '当前课堂', lesson.students.filter(s => s.online).length + ' 人在线'].join(' · ')
    : [account.name + ' 老师', today()].join(' · ');
  useEffect(() => {
    if (!menu) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu(false); };
    addEventListener('keydown', close);
    return () => removeEventListener('keydown', close);
  }, [menu]);
  return <div className="bs">
    <header className="bs-top">
      <span className="logo">5G</span>
      <div className="bs-title"><h1>{title}</h1><p>{subtitle}</p></div>
      <nav className="bs-nav" aria-label="大屏导航">
        <button className={page === 'classroom' ? 'on' : ''} onClick={() => onPage('classroom')}><Icon name="presenter" />{live ? '上课' : '开课'}{live && <span className="bs-live-dot" aria-label="课堂进行中" />}</button>
        <button className={managing && page !== 'settings' ? 'on' : ''} onClick={() => onPage('manage')}><Icon name="apps" filled={managing && page !== 'settings'} />教学管理</button>
      </nav>
      <span className="bs-spacer" />
      <span className={'chip ' + (online ? 'ok' : 'bad')} title={online ? '网络已连接' : '网络已断开，只能放映已下载的课件'}><Icon name={online ? 'online' : 'offline'} />{online ? '在线' : '断网'}</span>
      <button className={'bs-tool' + (page === 'settings' ? ' on' : '')} onClick={() => onPage('settings')}><Icon name="settings" />大屏设置</button>
      <button className="bs-tool" onClick={() => void window.fivegDesktop?.toggleFullscreen()} aria-label="切换全屏" title="切换全屏"><Icon name="fullscreen" /></button>
      <div className="bs-account">
        <button className={'bs-me' + (menu ? ' on' : '')} aria-expanded={menu} onClick={() => setMenu(v => !v)}><span className="avatar">{initials(account.name)}</span><span>{account.name}</span><Icon name={menu ? 'up' : 'down'} size={16} /></button>
        {menu && <>
          <div className="bs-scrim" onClick={() => setMenu(false)} />
          <div className="bs-menu" role="menu">
            <div className="bs-menu-head"><span className="avatar big">{initials(account.name)}</span><div><strong>{account.name}</strong><small>当前登录</small></div></div>
            {session.accounts.filter(a => a.id !== account.id).length > 0 && <div className="bs-menu-group">
              <small>切换到</small>
              {session.accounts.filter(a => a.id !== account.id).map(a => <div className="bs-menu-row" key={a.id}>
                <button disabled={a.expired} onClick={() => { setMenu(false); void onAuth('select', { id: a.id }); }}><span className="avatar">{initials(a.name)}</span>{a.name}{a.expired && <em>已失效</em>}</button>
                <button className="icon-only" aria-label={'移除 ' + a.name} title={'移除 ' + a.name} onClick={() => { void confirmDialog('从这台电脑移除 ' + a.name + '？').then(ok => { if (ok) void onAuth('remove', { id: a.id }, true); }); }}><Icon name="close" size={16} /></button>
              </div>)}
            </div>}
            <button className="bs-menu-item" onClick={() => { setMenu(false); onAdd(); }}><Icon name="personAdd" />添加账号</button>
            <div className="bs-menu-group"><small>外观</small><AppearanceControls /></div>
            <button className="bs-menu-item" onClick={() => { setMenu(false); void onAuth('leave', {}); }}><Icon name="signout" />退出登录</button>
            <button className="bs-menu-item danger" onClick={() => { void confirmDialog('注销后其他设备（含教师 APP）需要重新登录，继续？').then(ok => { if (ok) { setMenu(false); void onAuth('leave', { remote: true }, true); } }); }}><Icon name="power" />退出所有设备</button>
          </div>
        </>}
      </div>
    </header>
    {section && <div className="bs-crumb"><button className="quiet" onClick={() => onPage('manage')}><Icon name="back" />返回教学管理</button></div>}
    <main className="bs-body">{children}</main>
  </div>;
}

const sectionGroups = [
  { title: '课堂与学生', keys: ['score', 'roster', 'evaluation', 'recorded'] },
  { title: '备课与作业', keys: ['resources', 'exams', 'push', 'ai'] },
  { title: '分析与设置', keys: ['analysis', 'notices', 'settings'] },
];

export function ManageLauncher({ onOpen }: { onOpen: (key: string) => void }) {
  return <section className="bs-launch-groups" aria-label="教学管理">
    {sectionGroups.map(group => <div key={group.title} className="bs-launch-group">
      <h2 className="bs-launch-group-title">{group.title}</h2>
      <div className="bs-launcher">
        {group.keys.map(key => desktopSections.find(s => s.key === key)).filter((s): s is Section => Boolean(s)).map(s => <button key={s.key} className="bs-launch" onClick={() => onOpen(s.key)}>
          <span className="bs-launch-icon"><Icon name={s.icon} size={24} /></span>
          <strong>{s.name}</strong>
        </button>)}
      </div>
    </div>)}
  </section>;
}
