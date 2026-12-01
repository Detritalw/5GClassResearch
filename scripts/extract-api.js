// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('acorn');
const riskOverrides = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'api-risk-overrides.json'), 'utf8'));
const coverageOverrides = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'api-coverage-overrides.json'), 'utf8'));
const root = process.argv[2];
if (!root) throw new Error('Usage: node scripts/extract-api.js <downloaded-public-js-directory>');
function walk(node, fn) {
  if (!node || typeof node !== 'object') return;
  fn(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'start' || key === 'end') continue;
    if (Array.isArray(value)) value.forEach(item => walk(item, fn));
    else if (value && typeof value === 'object') walk(value, fn);
  }
}
const name = n => n?.name || n?.value;
function symbolic(n) {
  if (!n) return '';
  if (n.type === 'Literal') return String(n.value);
  if (n.type === 'Identifier') return `{${n.name}}`;
  if (n.type === 'BinaryExpression' && n.operator === '+') return symbolic(n.left) + symbolic(n.right);
  if (n.type === 'TemplateLiteral') return n.quasis.map((q, i) => q.value.cooked + (n.expressions[i] ? symbolic(n.expressions[i]) : '')).join('');
  return '{query}';
}
function group(url) {
  if (/account|mySetting|user_privacy|user_base|permisions/.test(url)) return '账户与设置';
  if (/communicate|message|news|info\/list|info\/detail/.test(url)) return '消息与资讯';
  if (/moral|comprehensive|evaluation|label/.test(url)) return '德育与综合评价';
  if (/common\/(class|stu|group|tea|school|get_class|rank|grade)|center/.test(url)) return '班级与学生';
  if (/lesson|analysis|recorded|live|mobile\/index/.test(url)) return '课堂与分析';
  if (/exam|correct|mark|scan/.test(url)) return '考试与阅卷';
  if (/task|homework|smart_push/.test(url)) return '作业与任务';
  if (/handout|teaching\/object|teaching\/book/.test(url)) return '备课与讲义';
  if (/ai\/|aic\/|completion|assistant|chat/.test(url)) return 'AI 与辅助工具';
  if (/question|material|resource|book|catalog|knowledge/.test(url)) return '资源与题库';
  return '公共服务与文件';
}
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const ast = acorn.parse(app, { ecmaVersion: 'latest' });
const origins = { d: 'public', u: 'teacher', h: 'public', p: 'ai', _: 'school', m: 'paper' };
const entries = [];
walk(ast, n => {
  if (n.type !== 'VariableDeclarator' || n.init?.type !== 'ObjectExpression' || n.start < 187000 || n.start > 209000 || !origins[n.id.name]) return;
  for (const prop of n.init.properties) {
    const value = prop.value;
    let ret = value;
    if (value.type === 'FunctionExpression') ret = value.body.body.find(s => s.type === 'ReturnStatement')?.argument;
    const template = symbolic(ret);
    if (!template.startsWith('/')) continue;
    const raw = app.slice(prop.start, prop.end);
    const params = [];
    for (const match of template.matchAll(/[?&]([\w]+)=([^&]*)/g)) params.push({ key: match[1], expression: match[2] });
    entries.push({ id: name(prop.key), origin: origins[n.id.name], module: group(template), template, params, definition: raw, source: 'app.js', calls: [] });
  }
});
const byName = new Map();
for (const entry of entries) { if (!byName.has(entry.id)) byName.set(entry.id, []); byName.get(entry.id).push(entry); }
for (const file of fs.readdirSync(root).filter(f => f.endsWith('.js'))) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  let tree;
  try { tree = acorn.parse(source, { ecmaVersion: 'latest' }); } catch { continue; }
  walk(tree, n => {
    if (n.type !== 'CallExpression' || n.callee.type !== 'MemberExpression') return;
    const method = name(n.callee.property);
    if (!['get', 'post', 'getFile'].includes(method)) return;
    const first = n.arguments[0];
    const referencedEntries = new Set();
    walk(first, node => {
      if (node.type !== 'MemberExpression') return;
      for (const entry of byName.get(name(node.property)) || []) referencedEntries.add(entry);
    });
    for (const entry of referencedEntries) {
      const snippet = source.slice(n.start, Math.min(n.end, n.start + 1200));
      if (!entry.calls.some(c => c.method === method && c.snippet === snippet)) entry.calls.push({ method, file, snippet, context: source.slice(Math.max(0, n.start - 450), Math.min(source.length, n.end + 200)) });
    }
  });
}
for (const e of entries) {
  e.methods = [...new Set(e.calls.map(c => c.method === 'post' ? 'POST' : 'GET'))];
  e.risk = e.methods.includes('POST') || /auth|logout|sms|check_code|send|delete|remove|create|submit|reset|change|cancel|add|update|save|publish|bind|copy|move|clear|start|stop|finish|generate|refresh|register|transcode/i.test(e.id + e.template) ? 'write' : 'read';
  if (riskOverrides[e.id]) e.risk = riskOverrides[e.id].risk;
  e.calls = e.calls.slice(0, 12);
}
const entryIds = new Set(entries.map(entry => entry.id));
const missingCoverage = [];
for (const e of entries) {
  const configured = coverageOverrides[e.id];
  const coverage = configured && !Array.isArray(configured)
    ? configured
    : configured?.find(item => item.template === e.template);
  if (!coverage || !['implemented', 'covered', 'blocked', 'out_of_scope'].includes(coverage.status) || !String(coverage.reason || '').trim()) missingCoverage.push(`${e.id}\t${e.template}`);
}
if (missingCoverage.length) throw new Error(`Missing or invalid API coverage overrides:\n${missingCoverage.join('\n')}`);
for (const e of entries) {
  const configured = coverageOverrides[e.id];
  e.coverage = Array.isArray(configured) ? configured.find(item => item.template === e.template) : configured;
}
for (const [id, override] of Object.entries(riskOverrides)) {
  if (!entryIds.has(id) || !['read', 'write'].includes(override.risk) || !String(override.reason || '').trim()) {
    throw new Error(`Invalid API risk override: ${id}`);
  }
}
fs.writeFileSync('api-catalog.json', JSON.stringify({ generated: '2026-11-27', source: 'https://tea.5gzhike.com/js/app.6af97ecf.js', entries }, null, 2) + '\n');
const groups = [...new Set(entries.map(e => e.module))];
let doc = '# 教师端全量接口目录\n\n研究日期：2026-11-27。依据公开主脚本与 63 个异步脚本的 AST 静态分析。未执行线上登录、发布、修改、删除或消息发送。\n\n';
doc += `共提取 ${entries.length} 个接口定义。此目录覆盖当前主包常量集合，动态拼接、第三方 SDK、WebSocket、上传和其他客户端接口仍需进一步核对。\n\n`;
doc += '## 阅读与调用边界\n\n- 完整定义、调用上下文见根目录 `api-catalog.json`，可由 `node scripts/extract-api.js <脚本目录>` 重建。\n- 花括号是前端变量占位符；`{query}` 表示对象转查询串，字段必须从调用上下文核对。\n- 方法取自 `.get/.post/.getFile` 调用；无调用证据时标为未知。方法及接口归属可能受重名常量或请求类型参数影响。\n- 默认将 POST 与具动作语义的 GET 标记为写入风险；`api-risk-overrides.json` 记录复核例外和理由，重建时自动应用。静态分类不能保证线上绝无副作用。\n- TUI 工作台提供接口浏览、参数编辑、预览和 JSON 请求；未知方法、上传/下载/流式响应及特殊域名被禁用。它不能替代富文本、音视频和实时课堂的完整网页交互。\n- 正常请求需 sessionid、u、device=66666、login_client=6、school_id、from_xf=0、uuid。特殊请求类型和签名仍以调用代码为准。\n\n';
for (const g of groups) {
 doc += `## ${g}\n\n| 标识 | 域名类别 | 方法证据 | 传输 | URL 模板 | 风险 |\n|---|---|---|---|---|---|\n`;
 for (const e of entries.filter(e => e.module === g)) doc += `| \`${e.id}\` | ${e.origin} | ${e.methods.join('/') || '专用/未知'} | ${e.transport || 'JSON/默认'} | \`${e.template.replaceAll('|','\\|')}\` | ${e.risk === 'write' ? '需确认/可能写入' : '候选读取'} |\n`;
 doc += '\n';
}
doc += '## 域名类别\n\n- teacher：`https://teaapi.5gzhike.com`。\n- public：`https://publicapi.5gzhike.com`。\n- ai：默认 AI 常量；调用可通过请求类型切换 `AI_API`，并存在流式自定义请求，工作台只浏览。\n- school：学校/批改配置，实际调用类型须复核，工作台只浏览。\n- paper：`PAPER_CUT` 文档解析，专用会话头及返回结构，工作台只浏览。\n- 资源接口还可能通过 type=2 指向 `ZY_API`，这些需另外实现上下文与鉴权。\n';
doc += '\n## 功能覆盖\n\n- 每条静态 API 定义在 `api-catalog.json` 含 `coverage.status` 与理由；`implemented` 表示有对应功能，`covered` 表示由等价新路由/客户端流程覆盖，`blocked` 表示有功能缺口但证据不足或风险不允许接入，`out_of_scope` 表示静态常量不属于当前教师端业务范围。\n- 覆盖状态由 `api-coverage-overrides.json` 维护；抽取脚本会拒绝缺项、无效状态或目录外 ID，避免目录变化时静默遗漏。该状态不代表线上验收。\n';
fs.writeFileSync('docs/全量接口目录.md', doc);
console.log(`${entries.length} definitions, ${entries.filter(e=>e.methods.length).length} with method evidence`);
