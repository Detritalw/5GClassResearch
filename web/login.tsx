import { confirmDialog } from './dialog';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Client, ClientError, asRow, describe, list, str } from './client';
import type { DesktopData, Row, Session } from './client';
import { AppearanceControls } from './appearance';
import { Icon } from './icons';

const initials = (name: string) => (name || '师').replace(/\s+/g, '').slice(-2);

const modes = [['password', '密码'], ['scan', 'APP 扫码'], ['link', '入口链接'], ['session', '业务会话'], ['recovery', '找回密码'], ['register', '注册']] as const;
const primaryModes = [['scan', 'APP 扫码', 'qr'], ['password', '密码', 'key']] as const;
const secondaryModes = [['recovery', '找回密码'], ['register', '注册'], ['link', '入口链接'], ['session', '业务会话']] as const;
export function Login({ client, onSession, onBack, desktop }: { client: Client; onSession: (s: Session) => void; onBack?: () => void; desktop?: DesktopData | null }) {
  const desktopClient = Boolean(desktop) || (typeof window !== 'undefined' && Boolean(window.fivegDesktop));
  const [mode, setMode] = useState(desktopClient ? 'scan' : 'password');
  const [moreOpen, setMoreOpen] = useState(false);
  const [modeTouched, setModeTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [codeUntil, setCodeUntil] = useState(0);
  const [clock, setClock] = useState(Date.now);
  const [scan, setScan] = useState<{ image: string; expires: number; generation: string } | null>(null);
  const [registration, setRegistration] = useState<Row[]>([]);
  const [saved, setSaved] = useState(desktop?.saved || []);
  const [scanGeneration, setScanGeneration] = useState(0);
  useEffect(() => { if (desktop) setSaved(desktop.saved || []); }, [desktop]);
  useEffect(() => { if (desktopClient && !modeTouched) setMode('scan'); }, [desktopClient, modeTouched]);
  useEffect(() => {
    if (!desktopClient || mode !== 'scan' || scan) return;
    let live = true;
    void client.request<{ image: string; expires: number; generation: string }>('auth/scan', {}, { confirmed: true }).then(s => { if (live) setScan(s); }).catch(e => { if (live) setMessage(describe(e)); });
    return () => { live = false; };
  }, [client, desktopClient, mode, scan, scanGeneration]);
  useEffect(() => {
    if (mode === 'register') void client.request('auth/registration-options', {}).then(r => setRegistration(list(r))).catch(e => setMessage(describe(e)));
  }, [mode, client]);
  useEffect(() => {
    if (!scan && codeUntil <= Date.now()) return;
    const interval = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [scan, codeUntil]);
  useEffect(() => {
    if (!scan || mode !== 'scan') return;
    let current = true; let timer: ReturnType<typeof setTimeout>;
    const abort = new AbortController();
    const poll = async () => {
      if (!current || Date.now() >= scan.expires) return;
      try {
        const result = await client.request<Session | { pending: true }>('auth/scan-poll', { generation: scan.generation }, { signal: abort.signal });
        if (current && 'accounts' in result) { await window.fivegDesktop?.resetClassroom(); onSession(result); return; }
        if (current) timer = setTimeout(poll, 2000);
      } catch (error) {
        if (!current || abort.signal.aborted) return;
        setMessage(describe(error));
        if (!(error instanceof ClientError && error.status >= 400 && error.status < 500)) timer = setTimeout(poll, 3000);
      }
    };
    timer = setTimeout(poll, 2000);
    return () => { current = false; abort.abort(); clearTimeout(timer); };
  }, [scan, mode, client, onSession]);
  const choose = async (next: string) => {
    if (busy || next === mode) return;
    setModeTouched(true);
    if (scan) { setScan(null); await client.request<Row>('auth/scan-cancel', {}, { confirmed:true }).catch(() => {}); }
    setMessage(''); setMode(next);
  };
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
    const input: Row = Object.fromEntries(data);
    if (mode === 'scan') {
      setScan(null);
      setScanGeneration(value => value + 1);
      return;
    }
    if (['recovery', 'register'].includes(mode) && !await confirmDialog(input.action === 'code' ? '确认发送短信验证码？' : mode === 'register' ? '确认注册教师账号？' : '确认重置账号密码？')) return;
    setBusy(true); setMessage('');
    try {
      if (mode === 'recovery' || mode === 'register') {
        if (input.option) { const [subjectId, gradeId] = str(input.option).split(':'); Object.assign(input, { subjectId, gradeId }); }
        const result = asRow(await client.request('auth/' + mode, input, { confirmed: true }));
        if (result.cooldown) { setCodeUntil(Date.now() + Number(result.cooldown) * 1000); setClock(Date.now()); setMessage('验证码已发送。'); }
        else { setMode('password'); setMessage(mode === 'register' ? '注册成功，请登录。' : '密码已重置，请登录。'); }
        return;
      }
      const next = await client.request<Session>('auth/login', { ...input, mode }, { confirmed: true });
      await window.fivegDesktop?.resetClassroom();
      onSession(next);
    } catch (error) { setMessage(describe(error)); }
    finally { setBusy(false); }
  };
  const remaining = Math.max(0, Math.ceil((codeUntil - clock) / 1000));
  const savedAction = async (id: string, forget = false) => {
    if (busy || forget && !await confirmDialog('从这台电脑移除账号？')) return;
    setBusy(true); setMessage('');
    try {
      const result = await client.request<Session>(forget ? 'auth/forget-saved' : 'auth/saved', { id }, { confirmed: forget });
      if (forget) setSaved(result.desktop?.saved || []); else { await window.fivegDesktop?.resetClassroom(); onSession(result); }
    } catch (e) { setMessage(forget ? describe(e) : '无法使用保存的会话。请重新扫码或登录。' ); }
    finally { setBusy(false); }
  };
  const tabs = desktopClient ? primaryModes : modes;
  const isSecondary = secondaryModes.some(([k]) => k === mode);
  return <main className={'login-screen' + (desktopClient ? ' desktop-login' : '')}>
    <div className="login-brand">
      <div className="login-head"><div className="logo">5G</div><div>{!desktopClient && <p className="eyebrow">教师工作台</p>}<h1>{desktopClient ? '高效课堂 · 大屏' : '高效课堂'}</h1></div></div>
      {desktopClient ? <section className="saved-accounts" aria-label="历史登录">
        <div className="between"><h2>本机已保存账号</h2></div>
        {!saved.length && <p className="empty">扫码或登录后自动记住账号</p>}
        <ul className="saved-list">{saved.map(a => <li key={a.id} className="saved-card">
          <button className="saved-enter" disabled={busy} title={'使用 ' + a.name + ' 登录'} onClick={() => void savedAction(a.id)}>
            <span className="avatar">{initials(a.name)}</span>
            <span className="saved-name"><b>{a.name}</b></span>
            <span className="saved-go">进入</span>
          </button>
          <button className="quiet saved-remove" disabled={busy} aria-label={'移除 ' + a.name} onClick={() => void savedAction(a.id, true)}>移除</button>
        </li>)}</ul>
      </section> : <><p className="muted">从备课、课中互动，到课后分析。</p><AppearanceControls compact /></>}
    </div>
    <section className="panel login-panel"><h2>{onBack ? '添加账号' : '登录教师账号'}</h2>
      <div className="tabs" aria-label="登录方式">{tabs.map(([key, label, icon]) => <button type="button" key={key} disabled={busy} className={key === mode ? 'selected' : ''} onClick={() => void choose(key)}>{icon ? <Icon name={icon} size={16} /> : key === 'scan' ? <Icon name="qr" size={16} /> : key === 'password' ? <Icon name="key" size={16} /> : null}{label}</button>)}</div>
      <form key={mode} onSubmit={submit} className="stack">
        {mode === 'password' && <><label>手机号<input name="username" type="tel" autoComplete="username" required /></label><label>密码<input name="password" type="password" autoComplete="current-password" required /></label></>}
        {mode === 'link' && <label>教师端入口链接<input name="link" type="password" autoComplete="off" required /></label>}
        {mode === 'session' && <><label>教师 UID<input name="uid" required /></label><label>登录凭证<input name="sessionid" type="password" autoComplete="off" required /></label></>}
        {mode === 'scan' && <div className="scan">{scan && scan.expires > clock ? <><img alt="教师 APP 授权二维码" src={scan.image} width="240" height="240" onError={() => setMessage('二维码显示失败，请点击刷新。')} /><div className="scan-info"><strong className="scan-timer">{Math.max(0, Math.ceil((scan.expires - clock) / 1000))} 秒</strong><p>教师 APP 扫一扫登录</p></div></> : <div className="scan-expired"><p className="empty">{scan ? '二维码已过期，请刷新。' : '教师 APP 扫一扫登录'}</p>{scan && <button type="button" onClick={() => { setScan(null); setScanGeneration(value => value + 1); }}><Icon name="sync" size={16} />立即刷新二维码</button>}</div>}</div>}
        {(mode === 'recovery' || mode === 'register') && <>
          {mode === 'register' && <><label>姓名<input name="name" maxLength={5} required /></label><label>学科与年级<select name="option" required><option value="">选择学科与年级</option>{registration.map(r => <option key={str(r.subjectId) + ':' + str(r.gradeId)} value={str(r.subjectId) + ':' + str(r.gradeId)}>{str(r.subjectName)} · {str(r.gradeName)}</option>)}</select></label></>}
          <label>手机号<input name="phone" type="tel" required /></label>
          <button type="submit" name="action" value="code" formNoValidate disabled={busy || remaining > 0}>{remaining ? '等待 ' + remaining + ' 秒' : '发送验证码'}</button>
          <label>短信验证码<input name="code" inputMode="numeric" required /></label><label>新密码<input name="password" type="password" autoComplete="new-password" minLength={6} maxLength={16} required /></label>
        </>}
        <button className="primary" type="submit" name="action" value="submit" disabled={busy}><Icon name={mode === 'scan' ? 'sync' : 'play'} size={16} />{busy ? '正在处理…' : mode === 'scan' ? scan ? '刷新二维码' : '生成二维码' : mode === 'recovery' ? '重置密码' : mode === 'register' ? '注册账号' : '登录'}</button>
      </form>
      {desktopClient && <div className="login-more">
        <button type="button" className="quiet" onClick={() => setMoreOpen(v => !v)}><Icon name={moreOpen || isSecondary ? 'up' : 'down'} size={16} />更多方式</button>
        {(moreOpen || isSecondary) && <div className="login-more-tabs">
          {secondaryModes.map(([key, label]) => <button type="button" key={key} disabled={busy} className={key === mode ? 'primary' : ''} onClick={() => void choose(key)}>{label}</button>)}
        </div>}
      </div>}
      {message && <p role="status" className="message">{message}</p>}{onBack && <button onClick={onBack} className="quiet"><Icon name="back" size={16} />返回工作台</button>}
    </section>
  </main>;
}
