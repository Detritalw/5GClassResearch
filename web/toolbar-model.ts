export type ToolKey = 'mouse' | 'ink' | 'eraser' | 'roll' | 'race' | 'quick' | 'photo' | 'score' | 'more' | 'end';
export type Row = Record<string, unknown>;

export type ActiveRef = { kind?: string; objectId?: unknown } | null | undefined;
const dismissiblePanels = new Set<ToolKey>(['roll', 'race', 'quick', 'photo']);

// The floating bubble belongs to a live interaction. Once that interaction is
// ended or replaced, the bubble should fold itself away.
export function shouldDismissToolPanel(panel: ToolKey | null, before: ActiveRef, after: ActiveRef): boolean {
  if (!panel || !dismissiblePanels.has(panel) || !before || before.kind !== panel) return false;
  if (!after || after.kind !== before.kind) return true;
  return after.objectId !== before.objectId;
}

export const toolLabels: Record<ToolKey, string> = {
  mouse: '鼠标',
  ink: '批注',
  eraser: '橡皮擦',
  roll: '点名',
  race: '抢答',
  quick: '快速作答',
  photo: '拍照作答',
  score: '加减分',
  more: '更多',
  end: '结束',
};

export const bubbleTitles: Record<ToolKey, string> = {
  mouse: '鼠标模式',
  ink: '幻灯片批注',
  eraser: '橡皮擦',
  roll: '随机点名',
  race: '抢答',
  quick: '快速作答',
  photo: '拍照作答',
  score: '课堂加减分',
  more: '课堂工具',
  end: '结束课堂或放映',
};

export const annotationColors = ['#e23b3b', '#2f6fd0', '#1d2733', '#2f8a64'] as const;
export const annotationWidths = [3, 5, 8] as const;

export const asRecord = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
export const asRows = (value: unknown): Row[] => Array.isArray(value) ? value.filter((item): item is Row => Boolean(item && typeof item === 'object' && !Array.isArray(item))) : [];
export const textOf = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
export const numberOf = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

export type QuickOption = { key: string; label: string; count: number; rate: number };
export type QuickStudent = { id: number; name: string };
export type QuickSummary = {
  options: QuickOption[];
  submitted: number;
  names: string[];
  students: QuickStudent[];
  ended: boolean;
};
export function quickSummary(value: unknown): QuickSummary {
  const row = asRecord(value);
  const resultList = asRows(row.result_list);
  const students = asRows(row.stu_list);
  const names = students.map(item => textOf(item.stu_name ?? item.name)).filter(Boolean);
  const people = students.map((item, index) => ({
    id: numberOf(item.stu_id ?? item.id),
    name: textOf(item.stu_name ?? item.name) || '学生 ' + (index + 1),
  }));
  const options = resultList.map((item, index) => {
    const answer = item.answer;
    const answerRow = asRecord(answer);
    const key = textOf(answerRow.option ?? item.option ?? item.answer_key ?? (typeof answer === 'string' ? answer : '')).trim();
    const nested = asRows(item.stu_list);
    const count = numberOf(item.stu_num) || nested.length;
    const rateRaw = numberOf(item.rate);
    const rate = rateRaw > 1 ? rateRaw / 100 : rateRaw;
    return { key: key || String.fromCharCode(65 + index), label: key || '选项 ' + String.fromCharCode(65 + index), count, rate };
  });
  const submitted = options.reduce((sum, item) => sum + item.count, 0) || names.length;
  return { options, submitted, names, students: people, ended: numberOf(row.status) === 1 };
}

export type PhotoSummary = {
  total: number;
  submitted: number;
  corrected: number;
  correcting: number;
  percent: number;
  ended: boolean;
};
export function photoSummary(value: unknown): PhotoSummary {
  const row = asRecord(value);
  const counts = asRecord(row.counts);
  const total = numberOf(counts.total);
  const submitted = numberOf(counts.submitted);
  return {
    total,
    submitted,
    corrected: numberOf(counts.corrected),
    correcting: numberOf(counts.correcting),
    percent: total > 0 ? Math.round(submitted * 100 / total) : 0,
    ended: numberOf(row.status) === 1,
  };
}

export type RankEntry = { id: number; name: string; score: number };
export function rankEntries(value: unknown): RankEntry[] {
  return asRows(value).map((row, index) => ({
    id: numberOf(row.id ?? row.stu_id) || index + 1,
    name: textOf(row.name ?? row.stu_name) || '学生 ' + (index + 1),
    score: numberOf(row.score),
  })).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'zh-CN'));
}

export type RosterSummary = { online: string[]; offline: string[] };
export function rosterSummary(students: { id: number; name: string; online: boolean }[]): RosterSummary {
  return {
    online: students.filter(student => student.online).map(student => student.name || '学生 ' + student.id),
    offline: students.filter(student => !student.online).map(student => student.name || '学生 ' + student.id),
  };
}

export type AnalysisItem = { label: string; value: string };
const analysisLabels: Record<string, string> = {
  all_times: '工具使用',
  use_times: '工具使用',
  total: '总计',
  num: '次数',
  student_num: '学生人数',
  stu_num: '学生人数',
  score: '得分',
  avg_score: '平均分',
  average: '平均分',
  rate: '参与率',
  join_rate: '参与率',
  answer_rate: '作答率',
  correct_rate: '正确率',
  lesson_time: '课堂时长',
};
export function analysisSummary(value: unknown): AnalysisItem[] {
  const row = asRecord(value);
  return Object.entries(analysisLabels).flatMap(([key, label]) => {
    const raw = row[key];
    if (typeof raw === 'number' || (typeof raw === 'string' && raw.trim())) {
      return [{ label, value: typeof raw === 'number' && key.includes('rate') ? Math.round(raw) + '%' : String(raw) }];
    }
    return [];
  }).slice(0, 6);
}