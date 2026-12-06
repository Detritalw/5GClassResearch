import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Client, describe } from './client';
import type { Session } from './client';
import { Login } from './login';
import { ClassroomView } from './classroom-view';
import { Workbench, sections } from './workbench';
import { DesktopSettings } from './desktop-ui';
import { PresentationToolbar } from './presentation-toolbar';
import { InkOverlay } from './ink-overlay';
import { SlideNav } from './slide-nav';
import { ErrorBoundary } from './error-boundary';
import { DialogHost, confirmDialog } from './dialog';
import { Icon } from './icons';
import { pageHash, parsePageHash, tabsForPage } from './navigation';
import { initLiquid } from './liquid';
import { AppearanceControls } from './appearance';
import { DesktopShell, ManageLauncher } from './desktop-shell';
import { onLessonChange } from './lesson-bus';

initLiquid();

const client = new Client();
const params = new URLSearchParams(location.search);
const desktopMode = params.get('desktop');
const navSide = params.get('side');
const toolbarWindow = desktopMode === 'toolbar' && Boolean(window.fivegDesktop);
const inkWindow = desktopMode === 'ink' && Boolean(window.fivegDesktop);
const navWindow = desktopMode === 'nav' && (navSide === 'left' || navSide === 'right') && Boolean(window.fivegDesktop);
document.body.classList.toggle('toolbar-window', toolbarWindow);
document.body.classList.toggle('ink-window', inkWindow);
document.body.classList.toggle('nav-window', navWindow);
function App() {
  const [session, setSession] = useState<Session | null>(null);
  const knownPages = ['classroom', 'manage', ...sections.map(section => section[0])];
  const initial = parsePageHash(location.hash, knownPages, tabsForPage);
  const [adding, setAdding] = useState(false), [page, setPageState] = useState(initial.page), [tab, setTab] = useState(initial.tab), [err, setErr] = useState('');
  const setPage = useCallback((nextPage: string, nextTab = '') => {
    setPageState(nextPage); setTab(nextPage === 'classroom' ? '' : nextTab);
    const hash = pageHash(nextPage, nextTab);
    if (location.hash !== hash) history.replaceState(null, '', hash);
  }, []);
  const selectPage = useCallback((nextPage: string) => {
    const next = parsePageHash(location.hash, knownPages, tabsForPage);
    setPage(nextPage, next.page === nextPage ? next.tab : '');
  }, [setPage]);
  const accept = useCallback((s: Session, fromLogin = false) => {
    setSession(client.accept(s)); setAdding(false); setErr('');
    if (!fromLogin || !s.desktop || !s.account) return;
    setPage('classroom');
    const autoStart = s.desktop.prefs?.autoStart === true;
    if (autoStart) {
      void client.request<Session>('auth/start-default', {}, {confirmed:true}).then(result => {
        if (client.account === s.account?.id) setSession(client.accept(result));
      }).catch(e=>setErr('自动开课未完成：' + describe(e)));
    }
  }, [setPage]);
  const acceptLogin = useCallback((s: Session) => accept(s,true), [accept]);
  const refresh = useCallback(async () => {
    const s = client.accept(await client.request<Session>('session'));
    setSession(s); return s.lesson;
  }, []);
  const onExpired = useCallback(() => { void refresh().catch(e => setErr(describe(e))); }, [refresh]);
  useEffect(() => { void refresh().catch(e => setErr(describe(e))); }, [refresh]);
  // 放映浮条或其他窗口改变了课堂（下课、开课、互动、切换账号）：立即回读，保持两边一致。
  useEffect(() => onLessonChange(() => { void refresh().catch(() => undefined); }), [refresh]);
  useEffect(() => {
    const onHash = () => {
      const next = parsePageHash(location.hash, knownPages, tabsForPage);
      setPageState(next.page); setTab(next.tab);
    };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);
  if (!session) return <main className="loading"><p role={err ? 'alert' : 'status'}>{err || '正在加载教师工作台…'}</p>{err && <button onClick={onExpired}>重试</button>}</main>;
  if (!session.account || adding) return <Login client={client} onSession={acceptLogin} desktop={session.desktop} onBack={adding && session.account ? () => setAdding(false) : undefined} />;
  const account = session.account;
  const doAuth = async (action: string, data: Record<string, unknown>, confirmed = false) => {
    try {
      const next = await client.request<Session>('auth/' + action, data, { confirmed });
      if (action === 'select' || action === 'leave') await window.fivegDesktop?.resetClassroom();
      accept(next);
    } catch (e) { setErr(describe(e)); }
  };
  const notices = <>{err && <p role="alert" className="message error">{err}<button className="quiet" onClick={() => setErr('')}>知道了</button></p>}{session.uncertain.length > 0 && (session.desktop ? <details className="uncertain"><summary><Icon name="alert" size={16} /> {session.uncertain.length} 项写入待核对</summary><p>请到学校原系统核对实际状态；相关写入已暂停。</p></details> : <p className="message error" role="status">有操作的提交结果未知。请到学校原系统核对实际状态；本工作台已暂停相关写入。</p>)}{session.desktop?.storageError && <p role="status" className="message">{session.desktop.storageError}</p>}</>;
  const classroom = <ClassroomView key={account.id} client={client} initial={session.lesson} defaults={session.desktop?.prefs} classes={session.classes} onRefresh={refresh} onExpired={onExpired} onSettings={session.desktop ? () => setPage('settings') : undefined} onSavePrefs={session.desktop ? accept : undefined} />;
  if (session.desktop) {
    const body = page === 'classroom' ? classroom
      : page === 'manage' || page === 'catalog' ? <ManageLauncher onOpen={key => selectPage(key)} />
      : <>{page === 'settings' && <DesktopSettings client={client} initial={session.desktop.prefs} device={session.desktop.device} onSave={accept} />}<Workbench key={account.id + '/' + page} initialTab={tab} page={page} client={client} classes={session.classes} onExpired={onExpired} onRefresh={onExpired} /></>;
    return <DesktopShell session={session} page={page} onPage={selectPage} onAdd={() => setAdding(true)} onAuth={doAuth}><div className={'bs-content' + (page === 'classroom' ? ' classroom' : '')}>{notices}{body}</div></DesktopShell>;
  }
  return <div className="layout"><aside className="sidebar"><a className="brand" href="/" aria-label="高效课堂首页"><span className="logo">5G</span><span><strong>高效课堂</strong><small>教师工作台</small></span></a><nav aria-label="工作台"><button className={page === 'classroom' ? 'current' : ''} onClick={() => selectPage('classroom')}>上课工作台</button>{sections.map(([key, name]) => <button key={key} className={page === key ? 'current' : ''} onClick={() => selectPage(key)}>{name}</button>)}</nav></aside><main className="main"><header className="topbar"><span>教师空间</span><details className="account"><summary>{account.name}</summary><div className="account-pop panel"><label>切换账号<select value={account.id} onChange={e => void doAuth('select', { id: e.target.value })}>{session.accounts.map(a => <option key={a.id} value={a.id} disabled={a.expired}>{a.name}{a.expired ? '（已失效）' : ''}</option>)}</select></label><AppearanceControls /><button onClick={() => setAdding(true)}>添加账号</button>{session.accounts.filter(a => a.id !== account.id).map(a => <button key={a.id} onClick={() => { void confirmDialog('从浏览器移除 ' + a.name + '？').then(ok => { if (ok) void doAuth('remove', { id: a.id }, true); }); }}>移除 {a.name}</button>)}<button onClick={() => void doAuth('leave', {})}>退出本工作台</button><button className="danger" onClick={() => { void confirmDialog('服务端注销可能影响同账号其他设备，继续？').then(ok => { if (ok) void doAuth('leave', { remote: true }, true); }); }}>注销服务端会话</button></div></details></header><div className="content">{notices}{page === 'classroom' ? classroom : <Workbench key={account.id + '/' + page} initialTab={tab} page={page} client={client} classes={session.classes} onExpired={onExpired} onRefresh={onExpired} />}</div></main></div>;
}
const root = document.getElementById('app');
if (root) {
  const view = navWindow ? <SlideNav side={navSide as 'left' | 'right'} /> : inkWindow ? <InkOverlay /> : toolbarWindow ? <PresentationToolbar client={client} separate /> : <App />;
  createRoot(root).render(<ErrorBoundary><DialogHost variant={toolbarWindow || inkWindow || navWindow ? 'bubble' : 'modal'} />{view}</ErrorBoundary>);
}
