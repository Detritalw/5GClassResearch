import { useEffect, useRef, useState } from 'react';
import type { Lesson, Row, Student, Tool } from './client';
import { list, field, str } from './client';
import { Icon } from './icons';
import { analysisSummary, annotationColors, annotationWidths, bubbleTitles, photoSummary, quickSummary, rankEntries, rosterSummary, toolLabels } from './toolbar-model';
import type { AnalysisItem, RankEntry, ToolKey } from './toolbar-model';

export type ToolStartKind = 'roll' | 'race' | 'quick' | 'photo';
export type BubbleDetail = { kind: 'rank' | 'roster' | 'tools' | 'analysis' | 'correction'; value: unknown } | null;
export type InkControls = {
  active: boolean; color: string; width: number; erasing: boolean; page: number;
  autoSave?: boolean;
  syncStatus?: import('./ink-sync-controller').InkSyncStatus;
  hasDraft?: boolean;
  pageSource?: 'unknown' | 'auto' | 'manual';
  setActive: (value: boolean) => void;
  setColor: (value: string) => void;
  setWidth: (value: number) => void;
  setErasing: (value: boolean) => void;
  setPage?: (value: number) => void;
  undo: () => void;
  clear: () => void;
};
export type BubbleHandlers = {
  close: () => void;
  back: () => void;
  switchPanel?: (panel: ToolKey) => void;
  start: (kind: ToolStartKind, file?: File | null) => void;
  restart?: (kind: ToolStartKind, file?: File | null) => void;
  choosePhoto?: () => Promise<File | null>;
  capturePhoto?: () => Promise<File | null>;
  end: () => void;
  score: (students: number[], score: number, objectId?: number) => Promise<unknown>;
  correction: (active: boolean, type: number) => void;
  correctionStatus: () => void;
  rank: () => void;
  roster: () => void;
  tools: () => void;
  assistant: () => void;
  analysis: () => void;
  endLesson: () => void;
  exitShow?: () => void;
  endLessonAndExit?: () => void;
};

const shortLabels: Record<ToolKey, string> = {
  mouse: '鼠标',
  ink: '批注',
  eraser: '橡皮',
  roll: '点名',
  race: '抢答',
  quick: '快答',
  photo: '拍照',
  score: '加分',
  more: '更多',
  end: '结束',
};

const permission = (lesson: Lesson | null, id: number) => Boolean(lesson?.permissions.some((item: Row) => Number(item.id) === id && Number(item.status) === 1));

function Head({ panel, lesson, onClose }: { panel: ToolKey; lesson: Lesson | null; onClose: () => void }) {
  const subtitle = lesson?.info?.name || '当前课堂';
  const icon = panel === 'score' ? 'score' : panel === 'end' ? 'power' : panel;
  return <header className="bubble-head">
    <span className="bubble-icon"><Icon name={icon} /></span>
    <div><strong>{bubbleTitles[panel]}</strong><small>{subtitle}</small></div>
    <button className="bubble-close" onClick={onClose} aria-label="收起"><Icon name="close" size={16} /></button>
  </header>;
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="bubble-empty">{children}</p>;
}

function Waiting({ children }: { children: React.ReactNode }) {
  return <p className="bubble-waiting"><span className="pulse" />{children}</p>;
}

function ConflictPanel({ active, busy, handlers }: { active: Tool; busy: boolean; handlers: BubbleHandlers }) {
  return <div className="bubble-body">
    <div className="bubble-conflict">
      <p>当前正在进行「<strong>{toolLabels[active.kind]}</strong>」，同一时间只能进行一项课堂互动。</p>
      <div className="bubble-row">
        {handlers.switchPanel && <button className="bubble-action" disabled={busy} onClick={() => handlers.switchPanel?.(active.kind)}>查看当前互动</button>}
        <button className="bubble-quiet" disabled={busy} onClick={handlers.end}>{busy ? '正在结束…' : '结束当前互动'}</button>
      </div>
    </div>
  </div>;
}

function RollPanel({ active, busy, handlers }: { active: Tool | null; busy: boolean; handlers: BubbleHandlers }) {
  if (active && active.kind !== 'roll') return <ConflictPanel active={active} busy={busy} handlers={handlers} />;
  if (!active) return <div className="bubble-body">
    <Empty>点击开始随机点名</Empty>
    <button className="bubble-primary" disabled={busy} onClick={() => handlers.start('roll')}><Icon name="roll" />{busy ? '正在发起…' : '开始点名'}</button>
  </div>;
  return <div className="bubble-body">
    <div className="bubble-hero"><span className="bubble-hero-mark"><Icon name="roll" size={24} /></span><strong>{active.studentName || '未选到学生'}</strong><small>请判定是否到场</small></div>
    <div className="bubble-row">
      {[1, 2].map(points => <button key={points} className="bubble-action" disabled={busy || !active.studentId} onClick={() => active.studentId && handlers.score([active.studentId], points, active.objectId)}><Icon name="score" />加 {points} 分</button>)}
      {handlers.restart && <button className="bubble-action" disabled={busy} onClick={() => handlers.restart?.('roll')}><Icon name="sync" />换一位</button>}
    </div>
    <button className="bubble-quiet" disabled={busy} onClick={handlers.end}>结束本轮点名</button>
  </div>;
}

function RacePanel({ active, busy, handlers }: { active: Tool | null; busy: boolean; handlers: BubbleHandlers }) {
  if (active && active.kind !== 'race') return <ConflictPanel active={active} busy={busy} handlers={handlers} />;
  if (!active) return <div className="bubble-body">
    <Empty>点击发起学生抢答</Empty>
    <button className="bubble-primary" disabled={busy} onClick={() => handlers.start('race')}><Icon name="race" />{busy ? '正在发起…' : '发起抢答'}</button>
  </div>;
  const winner = active.studentName;
  return <div className="bubble-body">
    {winner ? <div className="bubble-hero"><span className="bubble-hero-mark hot"><Icon name="race" size={24} /></span><strong>{winner}</strong><small>抢答成功</small></div> : <Waiting>{active.timedOut ? '已达到时限，请结束或重新发起' : active.stopped ? '本轮抢答已结束' : '等待学生抢答…'}</Waiting>}
    {winner && active.studentId && <div className="bubble-row">{[1, 2].map(points => <button key={points} className="bubble-action" disabled={busy} onClick={() => handlers.score([active.studentId!], points, active.objectId)}><Icon name="score" />加 {points} 分</button>)}</div>}
    <div className="bubble-row">
      {(active.stopped || active.timedOut) && handlers.restart && <button className="bubble-action" disabled={busy} onClick={() => handlers.restart?.('race')}><Icon name="sync" />重新发起</button>}
      <button className="bubble-quiet" disabled={busy} onClick={handlers.end}>结束抢答</button>
    </div>
  </div>;
}

function QuickPanel({ active, busy, handlers }: { active: Tool | null; busy: boolean; handlers: BubbleHandlers }) {
  if (active && active.kind !== 'quick') return <ConflictPanel active={active} busy={busy} handlers={handlers} />;
  if (!active) return <div className="bubble-body">
    <Empty>点击发起选项作答</Empty>
    <button className="bubble-primary" disabled={busy} onClick={() => handlers.start('quick')}><Icon name="quick" />{busy ? '正在发起…' : '发起快速作答'}</button>
  </div>;
  const summary = quickSummary(active.results);
  const max = Math.max(1, ...summary.options.map(option => option.count));
  return <div className="bubble-body">
    <div className="bubble-stats">
      <div><strong>{summary.submitted}</strong><span>已作答</span></div>
      <div><strong>{active.timedOut ? '已超时' : summary.ended ? '已结束' : '进行中'}</strong><span>状态</span></div>
    </div>
    {summary.options.length ? <div className="quick-options">{summary.options.map(option => <div className="quick-option" key={option.key}>
      <span className="quick-key">{option.key}</span>
      <div className="quick-bar"><i style={{ width: Math.max(4, option.count / max * 100) + '%' }} /></div>
      <strong>{option.count}</strong>
    </div>)}</div> : <Waiting>{active.timedOut ? '已达到时限，请结束或重新发起' : summary.ended ? '本轮已结束' : '等待学生作答…'}</Waiting>}
    {summary.students.length > 0 && <div className="quick-students">{summary.students.slice(0, 12).map((student, index) => <div className="quick-student" key={student.id || 'student-' + index}>
      <span>{student.name}</span>
      {student.id > 0 && <><button className="quick-score" disabled={busy} onClick={() => handlers.score([student.id], 1, active.objectId)}>+1</button><button className="quick-score" disabled={busy} onClick={() => handlers.score([student.id], 2, active.objectId)}>+2</button></>}
    </div>)}{summary.students.length > 12 && <p className="bubble-muted">等 {summary.students.length} 人</p>}</div>}
    <div className="bubble-row">
      {(summary.ended || active.timedOut) && handlers.restart && <button className="bubble-action" disabled={busy} onClick={() => handlers.restart?.('quick')}><Icon name="sync" />重新发起</button>}
      <button className="bubble-quiet" disabled={busy} onClick={handlers.end}>结束快速作答</button>
    </div>
  </div>;
}

function CorrectionStats({ value }: { value: unknown }) {
  const row = value as Row || {};
  return <div className="bubble-stats">
    <div><strong>{str(row.complete) || '0'}</strong><span>已批改</span></div>
    <div><strong>{str(row.incomplete) || '0'}</strong><span>未完成</span></div>
    <div><strong>{str(row.notSubmitted) || '0'}</strong><span>未提交</span></div>
  </div>;
}

const ipcMessage = (error: unknown) => error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    : '无法读取图片';

function PhotoPanel({ active, busy, detail, handlers }: { active: Tool | null; busy: boolean; detail: BubbleDetail; handlers: BubbleHandlers }) {
  const [file, setFile] = useState<File | null>(null);
  const [pickErr, setPickErr] = useState('');
  const [capturing, setCapturing] = useState(false);
  const [mode, setMode] = useState(1);
  const [preview, setPreview] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (active?.kind === 'photo') { setFile(null); setPickErr(''); }
  }, [active?.kind, active?.objectId]);
  useEffect(() => {
    if (!file || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') { setPreview(''); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const choose = async () => {
    setPickErr('');
    if (handlers.choosePhoto) {
      try {
        const picked = await handlers.choosePhoto();
        if (picked) setFile(picked);
      } catch (error) {
        setPickErr(ipcMessage(error));
      }
      return;
    }
    input.current?.click();
  };
  const capture = async () => {
    if (!handlers.capturePhoto) return;
    setPickErr('');
    setCapturing(true);
    try {
      const shot = await handlers.capturePhoto();
      if (shot) setFile(shot);
    } catch (error) {
      setPickErr(ipcMessage(error));
    } finally {
      setCapturing(false);
    }
  };
  if (active && active.kind !== 'photo') return <ConflictPanel active={active} busy={busy} handlers={handlers} />;
  if (!active) return <div className="bubble-body">
    <div className="bubble-row">
      {handlers.capturePhoto && <button className="bubble-action" type="button" disabled={busy || capturing} onClick={() => void capture()}><Icon name="camera" />{capturing ? '正在截屏…' : '截取当前幻灯片'}</button>}
      <button className="bubble-file" type="button" onClick={() => void choose()}><Icon name="camera" /><span>{file ? file.name : '选择图片（PNG）'}</span></button>
    </div>
    <input ref={input} hidden type="file" accept="image/png,.png" onChange={event => setFile(event.target.files?.[0] || null)} />
    {preview && <div className="bubble-preview"><img src={preview} alt="题目截图预览" /><button className="bubble-quiet" type="button" onClick={() => setFile(null)}>清除</button></div>}
    {pickErr && <p className="bubble-error" role="alert">{pickErr}</p>}
    <button className="bubble-primary" disabled={busy || capturing || !file} onClick={() => handlers.start('photo', file)}><Icon name="camera" />{busy ? '正在发起…' : '发起拍照作答'}</button>
  </div>;
  const summary = photoSummary(active.results);
  return <div className="bubble-body">
    <div className="bubble-stats">
      <div><strong>{summary.submitted}<small> / {summary.total || '—'}</small></strong><span>已提交</span></div>
      <div><strong>{summary.percent}%</strong><span>提交率</span></div>
      <div><strong>{summary.corrected}</strong><span>已批改</span></div>
    </div>
    <div className="bubble-progress"><i style={{ width: summary.percent + '%' }} /></div>
    {detail?.kind === 'correction' && <CorrectionStats value={detail.value} />}
    {active.timedOut ? <Waiting>已达到时限，请结束拍照作答</Waiting> : !summary.ended && <Waiting>等待学生拍照提交…</Waiting>}
    <div className="bubble-row">
      <div className="bubble-choice" role="group" aria-label="批改方式"><button className={'bubble-action' + (mode === 1 ? ' on' : '')} disabled={busy} onClick={() => setMode(1)}>方式 1</button><button className={'bubble-action' + (mode === 2 ? ' on' : '')} disabled={busy} onClick={() => setMode(2)}>方式 2</button></div>
      <button className="bubble-action" disabled={busy} onClick={() => handlers.correction(!active.correcting, mode)}>{active.correcting ? '结束批改' : '开始批改'}</button>
      <button className="bubble-quiet" disabled={busy} onClick={handlers.correctionStatus}>批改进度</button>
    </div>
    <button className="bubble-quiet" disabled={busy} onClick={handlers.end}>结束拍照作答</button>
  </div>;
}

function ScorePanel({ lesson, busy, handlers }: { lesson: Lesson | null; busy: boolean; handlers: BubbleHandlers }) {
  const [checked, setChecked] = useState<number[]>([]);
  const [points, setPoints] = useState(1);
  const students = [...(lesson?.students || [])].sort((a, b) => Number(b.online) - Number(a.online));
  const toggle = (id: number) => setChecked(previous => previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id]);
  return <div className="bubble-body">
    <div className="bubble-scoreline">
      <button className="bubble-round" disabled={busy || points <= -999} onClick={() => setPoints(value => value - 1)} aria-label="减少分值"><Icon name="subtract" /></button>
      <div className="bubble-score-value"><strong>{points > 0 ? '+' + points : points}</strong><span>分</span></div>
      <button className="bubble-round" disabled={busy || points >= 999} onClick={() => setPoints(value => value + 1)} aria-label="增加分值"><Icon name="add" /></button>
      <button className={'bubble-action' + (points === -1 ? ' on' : '')} disabled={busy} onClick={() => setPoints(-1)}>-1 分</button>
      <button className={'bubble-action' + (points === 1 ? ' on' : '')} disabled={busy} onClick={() => setPoints(1)}>+1 分</button>
      <button className={'bubble-action' + (points === 2 ? ' on' : '')} disabled={busy} onClick={() => setPoints(2)}>+2 分</button>
      <button className="bubble-primary" disabled={busy || !checked.length || points === 0} onClick={async () => { if (await handlers.score(checked, points) !== undefined) setChecked([]); }}>提交</button>
    </div>
    <div className="bubble-row">
      <button className="bubble-quiet" disabled={!students.some(student => student.online)} onClick={() => setChecked(students.filter(student => student.online).map(student => student.id))}>仅选在线</button>
      <button className="bubble-quiet" disabled={!students.length} onClick={() => setChecked(students.map(student => student.id))}>全选</button>
      <button className="bubble-quiet" disabled={!checked.length} onClick={() => setChecked([])}>清空</button>
      <span className="bubble-muted">已选 {checked.length} 人</span>
    </div>
    <div className="bubble-students">{students.map(student => <button key={student.id} className={'student-chip' + (checked.includes(student.id) ? ' on' : '')} onClick={() => toggle(student.id)}><span className={'dot' + (student.online ? ' online' : '')} />{student.name || '学生 ' + student.id}</button>)}{!students.length && <Empty>当前名册没有学生。</Empty>}</div>
  </div>;
}

function RankPanel({ entries }: { entries: RankEntry[] }) {
  if (!entries.length) return <Empty>本轮课堂还没有排名数据。</Empty>;
  return <>
    <ol className="rank-list">{entries.slice(0, 12).map((entry, index) => <li key={entry.id} className={index < 3 ? 'top' : ''}><span className="rank-no">{index + 1}</span><span className="rank-name">{entry.name}</span><strong>{entry.score}</strong></li>)}</ol>
    {entries.length > 12 && <p className="bubble-muted">仅显示前 12 名，共 {entries.length} 人</p>}
  </>;
}

function RosterPanel({ students }: { students: Student[] }) {
  const roster = rosterSummary(students);
  return <div className="roster-panel">
    <div className="roster-group"><strong>在线 {roster.online.length}</strong><div className="bubble-names">{roster.online.map((name, index) => <span key={name + index} className="online">{name}</span>)}{!roster.online.length && <span>暂无</span>}</div></div>
    <div className="roster-group"><strong>离线 {roster.offline.length}</strong><div className="bubble-names">{roster.offline.map((name, index) => <span key={name + index}>{name}</span>)}{!roster.offline.length && <span>暂无</span>}</div></div>
  </div>;
}

function ToolsPanel({ tools }: { tools: Row[] }) {
  if (!tools.length) return <Empty>当前课堂没有可用的教学工具。</Empty>;
  return <div className="tool-list">{tools.map((tool, index) => <a key={index} href={str(tool.url)} target="_blank" rel="noopener noreferrer"><Icon name="grid" /><span>{field(tool, 'name') || '教学工具'}</span></a>)}</div>;
}

function AnalysisPanel({ items }: { items: AnalysisItem[] }) {
  return <div className="analysis-panel">
    <p className="bubble-ok"><Icon name="check" />课堂分析已生成</p>
    {items.length > 0 && <div className="bubble-stats">{items.map(item => <div key={item.label}><strong>{item.value}</strong><span>{item.label}</span></div>)}</div>}
  </div>;
}

function MorePanel({ lesson, busy, detail, handlers }: { lesson: Lesson | null; busy: boolean; detail: BubbleDetail; handlers: BubbleHandlers }) {
  if (detail) {
    const back = <button className="bubble-back" onClick={handlers.back}><Icon name="left" size={16} />返回</button>;
    const title = { rank: '课堂排名', roster: '在线名册', tools: '教学工具', analysis: '课堂分析', correction: '批改进度' }[detail.kind];
    let content: React.ReactNode;
    if (detail.kind === 'rank') content = <RankPanel entries={rankEntries(detail.value)} />;
    else if (detail.kind === 'roster') content = <RosterPanel students={lesson?.students || []} />;
    else if (detail.kind === 'tools') content = <ToolsPanel tools={list(detail.value)} />;
    else if (detail.kind === 'analysis') content = <AnalysisPanel items={analysisSummary(detail.value)} />;
    else content = <CorrectionStats value={detail.value} />;
    return <div key={detail.kind} className="bubble-body bubble-subview"><div className="bubble-subhead">{back}<strong>{title}</strong></div>{content}</div>;
  }
  const actions: { key: string; label: string; icon: Parameters<typeof Icon>[0]['name']; run: () => void; hidden?: boolean }[] = [
    { key: 'roster', label: '在线名册', icon: 'users', run: handlers.roster },
    { key: 'rank', label: '课堂排名', icon: 'trophy', run: handlers.rank },
    { key: 'tools', label: '教学工具', icon: 'grid', run: handlers.tools, hidden: !permission(lesson, 10) },
    { key: 'assistant', label: lesson?.assistant ? '关闭吉仔' : '吉仔助手', icon: 'spark', run: handlers.assistant, hidden: !permission(lesson, 11) },
    { key: 'analysis', label: '课堂分析', icon: 'chart', run: handlers.analysis },
  ];
  return <div className="bubble-body">
    <div className="more-grid">{actions.filter(action => !action.hidden).map(action => <button key={action.key} className="more-action" disabled={busy} onClick={action.run}><Icon name={action.icon} size={24} /><span>{action.label}</span></button>)}</div>
  </div>;
}

function InkPanel({ ink }: { ink: InkControls }) {
  const [confirmClear, setConfirmClear] = useState(false);
  useEffect(() => {
    if (!confirmClear) return;
    const timer = setTimeout(() => setConfirmClear(false), 3000);
    return () => clearTimeout(timer);
  }, [confirmClear]);
  return <div className="bubble-body">
    <div className="ink-modes">
      <button className={'ink-mode' + (ink.active && !ink.erasing ? ' on' : '')} onClick={() => { if (ink.active && !ink.erasing) { ink.setActive(false); return; } ink.setErasing(false); ink.setActive(true); }}><Icon name="ink" filled={ink.active && !ink.erasing} /><span>画笔</span></button>
      <button className={'ink-mode' + (ink.erasing ? ' on' : '')} onClick={() => { if (ink.erasing) { ink.setActive(false); return; } ink.setErasing(true); ink.setActive(true); }}><Icon name="eraser" filled={ink.erasing} /><span>橡皮</span></button>
      <button className="ink-mode" onClick={ink.undo}><Icon name="undo" /><span>撤销</span></button>
      <button className={'ink-mode' + (confirmClear ? ' warn' : '')} onClick={() => { if (!confirmClear) { setConfirmClear(true); return; } setConfirmClear(false); ink.clear(); }}><Icon name="clear" /><span>{confirmClear ? '确认清页' : '清页'}</span></button>
    </div>
    <div className="ink-colors" aria-label="画笔颜色">{annotationColors.map(color => <button key={color} className={'ink-color' + (ink.color === color ? ' on' : '')} style={{ background: color }} aria-label={'颜色 ' + color} onClick={() => { ink.setColor(color); ink.setErasing(false); ink.setActive(true); }} />)}</div>
    <div className="ink-widths" aria-label="画笔粗细">{annotationWidths.map(width => <button key={width} className={'ink-width' + (ink.width === width ? ' on' : '')} onClick={() => { ink.setWidth(width); if (!ink.active) ink.setActive(true); }}><i style={{ width: width * 2, height: width }} /></button>)}</div>
    {ink.setPage && <div className="ink-page"><button className="ink-page-btn" onClick={() => ink.setPage?.(Math.max(1, ink.page - 1))} aria-label="上一页批注"><Icon name="left" size={16} /></button><span>第 {ink.page || 1} 页</span><button className="ink-page-btn" onClick={() => ink.setPage?.((ink.page || 1) + 1)} aria-label="下一页批注"><Icon name="right" size={16} /></button></div>}
    {ink.hasDraft && ink.syncStatus === 'error' && <p className="bubble-muted" role="status">本机保留了未同步草稿</p>}
    {ink.setPage && ink.pageSource !== 'auto' && <p className="bubble-muted" role="status">{ink.pageSource === 'manual' ? '手动批注页码，请与放映页保持一致' : '无法读取放映页码，请手动选择批注页'}</p>}
    <p className="bubble-muted" role="status">{ink.setPage ? '' : '第 ' + (ink.page || 1) + ' 页 · '}{({ loading: '正在读取批注', pending: '批注待保存', synced: ink.autoSave ? '批注已同步' : '批注已读取 · 仅本机草稿', error: '批注读取或保存失败，已暂停同步，请重新打开课件', uncertain: '保存结果未知，自动同步已暂停，本机保留草稿', draft: '批注已保留为本机草稿', off: '板书只保存在本机当前会话' } as const)[ink.syncStatus || 'off']}</p>
  </div>;
}

function EndPanel({ lesson, busy, handlers }: { lesson: Lesson | null; busy: boolean; handlers: BubbleHandlers }) {
  const canEndLesson = Boolean(lesson && !lesson.closed);
  const canExitShow = Boolean(handlers.exitShow);
  return <div className="bubble-body">
    <Empty>请选择要执行的操作：</Empty>
    <div className="end-choices">
      <button className="bubble-action" disabled={busy || !canEndLesson} onClick={handlers.endLesson}><Icon name="power" />仅下课</button>
      <button className="bubble-action" disabled={busy || !canExitShow} onClick={handlers.exitShow}><Icon name="signout" />仅退出放映</button>
      <button className="bubble-end on" disabled={busy || (!canEndLesson && !canExitShow)} onClick={handlers.endLessonAndExit || handlers.endLesson}><Icon name="power" />{busy ? '正在处理…' : '下课并退出放映'}</button>
    </div>
  </div>;
}

export function ToolBubble({ panel, lesson, detail, busy, error, notice, ink, handlers }: {
  panel: ToolKey;
  lesson: Lesson | null;
  detail: BubbleDetail;
  busy: boolean;
  error: string;
  notice?: string;
  ink: InkControls;
  handlers: BubbleHandlers;
}) {
  const active = lesson?.active || null;
  let content: React.ReactNode;
  if (panel === 'roll') content = <RollPanel active={active} busy={busy} handlers={handlers} />;
  else if (panel === 'race') content = <RacePanel active={active} busy={busy} handlers={handlers} />;
  else if (panel === 'quick') content = <QuickPanel active={active} busy={busy} handlers={handlers} />;
  else if (panel === 'photo') content = <PhotoPanel active={active} busy={busy} detail={detail} handlers={handlers} />;
  else if (panel === 'score') content = <ScorePanel lesson={lesson} busy={busy} handlers={handlers} />;
  else if (panel === 'ink' || panel === 'eraser') content = <InkPanel ink={ink} />;
  else if (panel === 'end') content = <EndPanel lesson={lesson} busy={busy} handlers={handlers} />;
  else content = <MorePanel lesson={lesson} busy={busy} detail={detail} handlers={handlers} />;
  const allowWithoutOpenLesson = ['ink', 'eraser', 'mouse', 'end'].includes(panel);
  return <section className="toolbar-bubble" role="dialog" aria-label={bubbleTitles[panel]}>
    <Head panel={panel} lesson={lesson} onClose={handlers.close} />
    {error && <p className="bubble-error" role="alert">{error}</p>}
    {notice && <p className="bubble-notice" role="status">{notice}</p>}
    {!lesson && panel !== 'end' ? <Empty>课堂未开始。</Empty> : lesson?.closed && !allowWithoutOpenLesson ? <Empty>课堂已结束。</Empty> : content}
  </section>;
}

export function ToolIconButton({ panel, selected, live, onClick }: { panel: ToolKey; selected: boolean; live?: boolean; onClick: () => void }) {
  const icon = panel === 'score' ? 'score' : panel === 'end' ? 'power' : panel;
  return <button className={'toolbar-icon' + (panel === 'end' ? ' end-btn' : '') + (selected ? ' selected' : '')} aria-label={toolLabels[panel]} title={toolLabels[panel]} onClick={onClick}>
    <Icon name={icon} filled={selected || Boolean(live)} />
    <span className="toolbar-label">{shortLabels[panel]}</span>
    {live && <span className="live-dot" />}
  </button>;
}