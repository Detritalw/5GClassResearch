// 把服务端返回的对象转换为教师可读的展示模型：字段名翻译为中文、隐藏内部 ID 与凭证、
// 格式化时间与枚举值。这里只放纯函数，不依赖 React，便于单元测试。

export type Row = Record<string, unknown>;
export type Fact =
  | { kind: 'text'; key: string; label: string; text: string; long?: boolean }
  | { kind: 'link'; key: string; label: string; href: string; text: string }
  | { kind: 'chips'; key: string; label: string; chips: Chip[] }
  | { kind: 'table'; key: string; label: string; table: TableModel }
  | { kind: 'group'; key: string; label: string; facts: Fact[] };
export type Chip = { text: string; href?: string; file?: string };
export type TableColumn = { key: string; label: string };
export type TableCell = { text: string; href?: string };
export type TableModel = { columns: TableColumn[]; rows: TableCell[][] };

const asRow = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const rowsOf = (value: unknown): Row[] => Array.isArray(value) ? value.filter(item => item && typeof item === 'object' && !Array.isArray(item)) as Row[] : [];

// 驼峰转下划线，统一查表：sumScore → sum_score。
export function normalizeKey(key: string) {
  return key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[-\s]+/g, '_').toLowerCase();
}

// 明确的字段名 → 中文标签。
const LABELS: Record<string, string> = {
  name: '名称', title: '标题', subject: '主题', content: '内容', desc: '说明', description: '说明', remark: '备注', remake: '评语', demand: '作业要求', other_require: '其他要求', brief_info: '简介', summary: '概要', message: '消息', reason: '原因', treatment: '处置说明', action: '处理方式', status_label: '状态', blocking_reason: '受阻原因', needed_evidence: '所需证据', methods: '请求方法', url: '接口地址', executable: '可执行查询',
  start_time: '开始时间', end_time: '结束时间', begin_time: '开始时间', create_time: '创建时间', created_at: '创建时间', update_time: '更新时间', updated_at: '更新时间', add_time: '添加时间', submit_time: '提交时间', send_time: '发送时间', push_time: '推送时间', publish_time: '发布时间', exam_date: '考试日期', exam_time: '考试时间', date: '日期', time: '时间', date_time: '时间', lesson_start_time: '上课时间', lesson_end_time: '下课时间', lesson_date: '上课日期', answer_open_time: '答案公布时间', duration: '时长', use_time: '用时', average_time: '平均用时',
  subject_name: '学科', grade_name: '年级', class_name: '班级', cls_name: '班级', book_name: '教材', press_name: '出版社', volume_name: '册别', catalog_name: '章节', tea_name: '教师', teacher_name: '教师', stu_name: '学生', student_name: '学生', user_name: '用户', group_name: '小组', e_name: '考评名称', tmp_name: '模板', target_name: '指标', obj_name: '对象', object_name: '对象', exam_name: '考试', paper_name: '试卷', file_name: '文件名', video_name: '视频', course_name: '课程', course_type_name: '课堂类型', lesson_type_name: '课堂类型', q_type_name: '题型', type_name: '类型', assistant_name: '助手', module_name: '模块', school_name: '学校', venue_name: '考场', room_name: '教室', display_name: '名称', handout_name: '讲义', sponsor_user: '发起人', create_user: '创建人', teaching_tag: '教学标签', group: '分组', book_info: '教材',
  class_list: '适用班级', cls_list: '班级', class_dict: '班级', receive_class: '接收班级', grade_cls_list: '班级', stu_list: '学生', student_list: '学生', group_list: '小组', tea_list: '教师', teacher_list: '教师', resource_list: '内容', res_list: '资源', material_list: '素材', q_list: '题目', ques_list: '题目', question_list: '题目', ask_list: '小问', k_list: '知识点', knowledge_list: '知识点', target_list: '评分指标', select_catalog_list: '章节', catalog_list: '章节', handout_info: '关联讲义', detail_list: '明细', score_list: '得分记录', rank_list: '排行', tool_list: '课堂工具', participation_list: '参与度', kt_score_list: '课堂得分', question_rate_list: '试题正确率', review_list: '评课记录', label_list: '标签', option_list: '选项', res_from: '资源来源', info_list: '信息', children: '下级', modules: '模块', rows: '记录', classes: '班级', targets: '评分指标', students: '学生', questions: '题目', participation: '参与度', scores: '课堂得分', tools: '课堂工具', base: '基础信息', base_data: '基础信息', complete_info: '完成情况', paper_info: '试卷信息', correct_info: '批改信息', extra_info: '补充信息',
  score: '分数', sum_score: '总分', total_score: '总分', full_score: '满分', avg_score: '平均分', average_score: '平均分', average: '平均分', user_score: '得分', stu_score: '学生得分', target_score: '指标分值', ask_score: '小问分值', ques_score: '题目分值', origin_score: '原始分', delta: '分值变化', value: '数值', rank: '名次', rating: '评分',
  score_rate: '得分率', right_percent: '正确率', correct_percent: '批改率', question_rate: '试题正确率', knowledge_rate: '知识点掌握率', participation_score: '课堂参与度', finish_work_percent: '完成率', teacher_correct_percent: '教师批改率',
  stu_num: '学生数', total_num: '总人数', all_num: '总数', complete_num: '完成数', online_stu_num: '在线人数', online_num: '在线人数', wrong_num: '错误数', half_num: '半对数', right_num: '正确数', need_num: '应完成数', finished_num: '已完成数', count: '数量', num: '次数', total: '总数', all_times: '总次数', view_count: '观看次数', collect_num: '收藏数', pw_num: '表扬/警示数', q_num: '题目数', q_all_num: '题目总数', absent_num: '缺考人数', success_num: '成功数', unread: '未读', done: '已完成',
  share_type: '共享方式', send_status: '发送状态', push_status: '推送状态', publish_status: '发布状态', transcode_status: '转码状态', correct_status: '批改状态', correction_status: '批改状态', online_status: '在线状态', upload_status: '上传状态', task_type: '作业形式', receive_type: '接收对象', correct_type: '批改方式', answer_open_type: '答案公布', score_show_type: '成绩展示', resource_type: '资源类型', material_type: '素材类别', lesson_type: '课堂类型', err_type: '报错类型', pw_type: '类型', msg_type: '消息类型', result: '批改结论', type: '类型', status: '状态', kind: '类别',
  is_collection: '已收藏', is_read: '已读', is_public: '公开', is_open: '已开通', is_reviewed: '已评课', is_select: '已选择', can_delete: '可删除', online: '在线', answered: '已作答次数',
  q_no: '题号', ask_no: '小问', group_no: '组号', seat_no: '座位号', exam_no: '考号', no: '序号', level: '层级', school_year: '学年',
  video_url: '视频', file_url: '文件', origin_file_url: '原文件', preview: '预览', preview_url: '预览', pdf_url: 'PDF', download_url: '下载', link: '链接', image_url: '图片', img_url: '图片', head_url: '头像', weboffice_url: '在线预览',
};

// 词根，用于推断 xxx_name / xxx_num / xxx_list 等组合字段。
const NOUNS: Record<string, string> = {
  subject: '学科', grade: '年级', class: '班级', cls: '班级', book: '教材', press: '出版社', volume: '册别', catalog: '章节', tea: '教师', teacher: '教师', stu: '学生', student: '学生', group: '小组', exam: '考试', task: '作业', paper: '试卷', handout: '讲义', handouts: '讲义', resource: '资源', res: '资源', file: '文件', video: '视频', lesson: '课堂', school: '学校', course: '课程', target: '指标', tmp: '模板', q: '题目', ques: '题目', question: '题目', ask: '小问', knowledge: '知识点', k: '知识点', assistant: '助手', material: '素材', venue: '考场', room: '教室', user: '用户', chapter: '章节', label: '标签', tool: '工具', module: '模块', plan: '方案', record: '记录', image: '图片', img: '图片', right: '正确', wrong: '错误', error: '错误', online: '在线', submit: '提交', complete: '完成', correct: '批改', answer: '答案', work: '作业', stage: '学段', option: '选项', review: '评课', msg: '消息', chat: '会话', history: '历史', venue_plan: '考场方案', ability: '能力', type: '类型', standard: '达标', mark: '阅卷',
};
const SUFFIX: [RegExp, (noun: string) => string][] = [
  [/_name$/, n => n],
  [/_list$/, n => n],
  [/_(num|count|total)$/, n => n + '数'],
  [/_(score)$/, n => n + '得分'],
  [/_(rate|percent)$/, n => n + '率'],
  [/_(time|date)$/, n => n + '时间'],
  [/_(desc|info)$/, n => n + '说明'],
];

// 技术字段：ID、排序、内部前缀、凭证、存储路径等，一律不展示。
const HIDDEN = /^(id|ids|uid|eid|pk|key|prefix|sort|sort_by|order|order_by|order_by_time|md5|hash|sign|signature|token|access_token|refresh_token|sessionid|session_id|password|psw|secret|cookie|authorization|policy|accessid|accesskeyid|accesskeysecret|securitytoken|bucket|endpoint|dir|host|oss_cdn|object_key|original_key|file_path|image_path|path|raw|meta|cur_page|per_page|page|num_pages|total_page|page_size|page_info|stage_id|context|context_token|draft|html_config|base_config|marking_config|draw_data|ip_ads|tea_client_id|is_node|node_type|parent_arr|level_path|perm|raw_object_types|user_type|login_client|book_tree|tree_list)$/;
const SECRETISH = /(token|secret|password|signature|credential|cookie|session|authorization|accesskey|security)/i;
export function isHiddenKey(rawKey: string) {
  const key = normalizeKey(rawKey);
  if (HIDDEN.test(key) || SECRETISH.test(key)) return true;
  if (/(^|_)ids?$/.test(key) || /_id_list$/.test(key)) return true;
  if (/^target_prop\d+$/.test(key)) return true;
  if (/^is_/.test(key) && !(key in LABELS)) return true;
  return false;
}

export function labelFor(rawKey: string): string {
  const key = normalizeKey(rawKey);
  if (isHiddenKey(key)) return '';
  if (LABELS[key]) return LABELS[key];
  for (const [pattern, make] of SUFFIX) {
    if (!pattern.test(key)) continue;
    const noun = NOUNS[key.replace(pattern, '')];
    if (noun) return make(noun);
  }
  return '';
}

// 枚举映射：只翻译已核实含义的取值，未知取值不显示原始数字。
const ENUMS: Record<string, Record<string, string>> = {
  share_type: { 0: '不共享', 1: '仅自己可见', 2: '本校共享' },
  send_status: { 0: '未发送', 1: '已发送' },
  push_status: { 1: '未推送', 2: '已推送' },
  publish_status: { '-1': '未开始', 0: '未发布', 1: '进行中', 2: '已截止', 3: '全部' },
  transcode_status: { 1: '等待转码', 2: '转码中', 3: '可播放', 4: '转码失败' },
  task_type: { 1: '线上作业', 2: '纸质作业' },
  receive_type: { 1: '按班级', 2: '按小组', 3: '按学生' },
  correct_type: { 1: '老师批改', 2: '组长批改', 3: '学生互批' },
  correction_type: { 1: '老师批改', 2: '组长批改', 3: '学生互批' },
  resource_type: { 0: '分组', 1: '习题', 2: '素材' },
  material_type: { 1: '视频', 2: '音频', 3: 'PPT', 4: '文档', 5: '图片', 6: '网页' },
  result: { 1: '正确', 2: '错误', 3: '半对' },
  msg_type: { 1: '问题反馈', 2: '答疑与批改' },
  pw_type: { 1: '表扬', 2: '警示' },
  online_status: { 0: '离线', 1: '在线' },
};
export function enumText(rawKey: string, value: unknown): string | undefined {
  const map = ENUMS[normalizeKey(rawKey)];
  if (!map || value === null || value === undefined || value === '') return undefined;
  return map[String(value)] ?? '';
}

const pad = (n: number) => String(n).padStart(2, '0');
function fromDate(date: Date) {
  if (Number.isNaN(date.getTime())) return '';
  // 统一按北京时间显示，避免客户端时区差异。
  const shifted = new Date(date.getTime() + 8 * 3600000);
  const text = `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
  const clock = `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
  return clock === '00:00' ? text : `${text} ${clock}`;
}
const DATE_KEY = /(^|_)(time|date|at|day)$/;
export function isDateKey(rawKey: string) { const key = normalizeKey(rawKey); return DATE_KEY.test(key) && !/^(use_time|average_time|all_times|exam_time_len)$/.test(key); }
// 秒/毫秒时间戳、ISO 串、"YYYY-MM-DD HH:mm:ss" 统一为 "YYYY-MM-DD HH:mm"。
export function formatDate(value: unknown): string {
  if (value === null || value === undefined || value === '' || value === 0 || value === '0') return '';
  if (typeof value === 'number' || (typeof value === 'string' && /^\d{9,13}$/.test(value))) {
    const n = Number(value);
    return fromDate(new Date(n < 1e11 ? n * 1000 : n));
  }
  if (typeof value !== 'string') return '';
  const text = value.trim();
  const plain = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?)?$/.exec(text);
  if (plain) return plain[2] && plain[2] !== '00:00' ? `${plain[1]} ${plain[2]}` : plain[1];
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) return fromDate(new Date(text)) || text;
  return text;
}

export function stripHtml(value: string) {
  return value.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

// 只允许不含账号信息的 http(s) 链接，并去掉查询串里的签名参数。
export function safeHref(value: unknown): string {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) return '';
  try {
    const url = new URL(value.trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
    for (const key of [...url.searchParams.keys()]) if (SECRETISH.test(key) || /^(expires|ossaccesskeyid|x-oss-|x-amz-)/i.test(key)) url.searchParams.delete(key);
    url.hash = '';
    return url.href;
  } catch { return ''; }
}
const looksLikeUrl = (value: string) => /^https?:\/\//i.test(value.trim());

const PERCENT_KEY = /(_rate|_percent|^participation_score)$/;
// 状态/类型等代码字段：没有已知映射的数字取值不展示。
const CODE_KEY = /(^|_)(status|type|kind|mode|state|flag)$/;
// 把单个标量格式化为展示文本；返回空串表示不应展示。
export function formatScalar(rawKey: string, value: unknown): string {
  const key = normalizeKey(rawKey);
  if (value === null || value === undefined) return '';
  const mapped = enumText(key, value);
  if (mapped !== undefined) return mapped;
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (CODE_KEY.test(key) && (typeof value === 'number' || /^-?\d+$/.test(String(value)))) return '';
  if (/^is_|^can_/.test(key) && (value === 0 || value === 1 || value === '0' || value === '1')) return Number(value) ? '是' : '否';
  if (isDateKey(key)) return formatDate(value);
  if (key === 'duration' && (typeof value === 'number' || /^\d+$/.test(String(value)))) return Number(value) ? `${value} 分钟` : '';
  if (PERCENT_KEY.test(key) && value !== '' && Number.isFinite(Number(value))) return `${value}%`;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return '';
    if (/^[{[]/.test(text) && /[}\]]$/.test(text)) return ''; // 内嵌 JSON 串不直接展示
    return /<[a-z][^>]*>/i.test(text) ? stripHtml(text) : text;
  }
  return '';
}

// 对象的显示名称：用于列表行、标签与芯片。
const NAME_KEYS = ['name', 'title', 'e_name', 'video_name', 'handout_name', 'paper_name', 'exam_name', 'file_name', 'target_name', 'tmp_name', 'stu_name', 'student_name', 'tea_name', 'teacher_name', 'group_name', 'class_name', 'cls_name', 'module_name', 'assistant_name', 'obj_name', 'subject_name', 'display_name', 'catalog_name', 'book_name', 'label', 'subject', 'content'];
export function itemName(value: unknown): string {
  const row = asRow(value);
  for (const key of NAME_KEYS) {
    const text = formatScalar(key, row[key]);
    if (text) return text.length > 60 ? text.slice(0, 60) + '…' : text;
  }
  return '';
}

// 班级等列表若带 is_select，只保留勾选项。
function selectedOnly(rows: Row[]) {
  return rows.some(row => 'is_select' in row) ? rows.filter(row => Boolean(Number(row.is_select)) || row.is_select === true) : rows;
}

// 一个对象里可展示的标量字段：[标签, 文本]。
export function scalarEntries(value: unknown): [string, string, string][] {
  return Object.entries(asRow(value)).flatMap(([key, item]) => {
    if (item !== null && typeof item === 'object') return [];
    const label = labelFor(key);
    if (!label) return [];
    const text = formatScalar(key, item);
    return text ? [[key, label, text] as [string, string, string]] : [];
  });
}

function cellOf(key: string, value: unknown): TableCell {
  if (Array.isArray(value)) {
    const names = selectedOnly(rowsOf(value)).map(itemName).filter(Boolean);
    const scalars = value.filter(item => item !== null && typeof item !== 'object').map(String);
    const text = names.length ? names.join('、') : scalars.length ? scalars.join('、') : value.length ? `${value.length} 项` : '';
    return { text };
  }
  if (value && typeof value === 'object') return { text: itemName(value) };
  if (typeof value === 'string' && looksLikeUrl(value)) { const href = safeHref(value); return href ? { text: '打开', href } : { text: '' }; }
  return { text: formatScalar(key, value) };
}

// 对象数组 → 表格；只保留有中文标签且至少一行有值的列。
export function tableModel(value: unknown, maxColumns = 8): TableModel {
  const rows = rowsOf(value);
  const keys: string[] = [];
  for (const row of rows) for (const key of Object.keys(row)) if (!keys.includes(key) && labelFor(key)) keys.push(key);
  const seen = new Set<string>();
  const columns = keys.filter(key => rows.some(row => cellOf(key, row[key]).text))
    .map(key => ({ key, label: labelFor(key) }))
    .filter(column => { if (seen.has(column.label)) return false; seen.add(column.label); return true; })
    .slice(0, maxColumns);
  return { columns, rows: columns.length ? rows.map(row => columns.map(column => cellOf(column.key, row[column.key]))) : [] };
}

// 对象数组是否适合以“名称芯片”呈现：每项都有名称，且除名称外没有其它可读字段。
function chipCandidate(rows: Row[]) {
  return rows.length > 0 && rows.every(row => itemName(row)) && rows.every(row => scalarEntries(row).filter(([key]) => !NAME_KEYS.includes(key) && key !== 'is_select').length === 0);
}

function resourceChips(rows: Row[]): Chip[] {
  return rows.map(row => {
    const type = enumText('resource_type', row.resource_type) || enumText('material_type', row.material_type) || '';
    const name = itemName(row) || '未命名内容';
    const href = safeHref(row.file_url) || safeHref(row.origin_file_url) || safeHref(row.preview_url) || safeHref(row.preview);
    const isFile = Number(row.resource_type) === 2 || row.material_type !== undefined || Boolean(row.file_name || row.file_url);
    return { text: type ? `${type} · ${name}` : name, href: href || undefined, file: isFile ? name : undefined };
  });
}

// 递归生成展示模型。depth 控制嵌套层级，超过后只给出摘要。
export function describe(value: unknown, depth = 0): Fact[] {
  const row = asRow(value);
  const facts: Fact[] = [];
  const usedLabels = new Set<string>();
  for (const [key, item] of Object.entries(row)) {
    const label = labelFor(key);
    if (!label) continue;
    const fact = factFor(key, label, item, depth);
    if (!fact) continue;
    // 同义字段（class_name 与 cls_name）只显示一次。
    const signature = fact.label + (fact.kind === 'text' ? ':' + fact.text : '');
    if (fact.kind === 'text' && usedLabels.has(signature)) continue;
    usedLabels.add(signature);
    facts.push(fact);
  }
  return facts;
}

function factFor(key: string, label: string, item: unknown, depth: number): Fact | null {
  if (item === null || item === undefined || item === '') return null;
  if (typeof item === 'string' && looksLikeUrl(item)) {
    const href = safeHref(item);
    return href ? { kind: 'link', key, label, href, text: '打开' } : null;
  }
  if (Array.isArray(item)) {
    if (!item.length) return null;
    const objects = rowsOf(item);
    if (!objects.length) {
      const chips = item.filter(x => x !== null && typeof x !== 'object').map(x => formatScalar(key, x) || String(x)).filter(Boolean);
      return chips.length ? { kind: 'chips', key, label, chips: chips.map(text => ({ text })) } : null;
    }
    const rows = selectedOnly(objects);
    if (!rows.length) return null;
    if (rows.some(row => 'resource_type' in row || 'material_type' in row)) return { kind: 'chips', key, label, chips: resourceChips(rows) };
    if (chipCandidate(rows) || depth >= 2) {
      const chips = rows.map(itemName).filter(Boolean).map(text => ({ text }));
      return chips.length ? { kind: 'chips', key, label, chips } : { kind: 'text', key, label, text: `${rows.length} 项` };
    }
    const table = tableModel(rows);
    if (table.columns.length) return { kind: 'table', key, label, table };
    return { kind: 'text', key, label, text: `${rows.length} 项` };
  }
  if (typeof item === 'object') {
    if (depth >= 2) { const name = itemName(item); return name ? { kind: 'text', key, label, text: name } : null; }
    const facts = describe(item, depth + 1);
    return facts.length ? { kind: 'group', key, label, facts } : null;
  }
  const text = formatScalar(key, item);
  if (!text) return null;
  return { kind: 'text', key, label, text, long: text.length > 40 };
}

// 列表行的次要信息：[标签, 文本]，最多 limit 项。
const SUMMARY_KEYS = ['status_label', 'send_status', 'publish_status', 'push_status', 'transcode_status', 'share_type', 'task_type', 'score', 'sum_score', 'grade_name', 'class_name', 'cls_name', 'cls_list', 'subject_name', 'tea_name', 'teacher_name', 'sponsor_user', 'start_time', 'exam_date', 'date', 'time', 'update_time', 'create_time', 'view_count', 'group', 'methods'];
export function rowSummary(value: unknown, limit = 5): { label: string; text: string }[] {
  const row: Row = {};
  for (const [key, item] of Object.entries(asRow(value))) row[normalizeKey(key)] = item;
  const title = itemName(row);
  const out: { label: string; text: string }[] = [];
  const labels = new Set<string>();
  for (const key of SUMMARY_KEYS) {
    if (!(key in row) || out.length >= limit) continue;
    const label = labelFor(key);
    const item = row[key];
    const text = Array.isArray(item) ? selectedOnly(rowsOf(item)).map(itemName).filter(Boolean).join('、') || item.filter(x => typeof x !== 'object').join('、') : formatScalar(key, item);
    if (!text || text === title || labels.has(label)) continue;
    labels.add(label);
    out.push({ label, text });
  }
  return out;
}
