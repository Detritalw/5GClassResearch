/* P1 功能对照表 + P0 构建与发布工作台
   SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
window.LAB = (function () {
  const { el, icon, esc, audio, toast, modal, log, emit, store, download, copy } = FG;
  const S = ENGINE.S;
  const ST = { pass: '已通过', partial: '部分可用', todo: '待实现', noapi: '缺接口依据' };
  const P = { filter: 'all', q: '', sort: 'group', dir: 1, drawer: null };
  const B = { running: false, lines: [], stepState: {} };

  const statusOf = r => S.parityOverride[r.cap] || r.status;
  const rows = () => DATA.parity.map(r => Object.assign({}, r, { status: statusOf(r) }));

  /* ===================== 对照表 ===================== */
  function parityView() {
    const root = el('div', { class: 'lab' });
    const all = rows();
    const counts = { pass: 0, partial: 0, todo: 0, noapi: 0 };
    all.forEach(r => counts[r.status]++);
    const pct = Math.round(counts.pass / all.length * 100);

    const head = el('div', { class: 'lab-head' }, [
      el('div', null, [
        el('h2', { html: 'TUI ↔ 网页版 <em>功能对照表</em>' }),
        el('p', { text: '逐项对照 TUI 页面、README、现有测试与接口目录。查询入口与原始 JSON 详情不算完整业务流程；只有逐项通过才发布完整网页版。状态可在此就地修订并导出。' }),
      ]),
      el('div', { class: 'spacer' }),
      el('div', { class: 'rings' }, [
        ring(pct, 'var(--success)', '已通过 ' + counts.pass),
        ring(Math.round((counts.pass + counts.partial) / all.length * 100), 'var(--warning)', '含部分可用'),
      ]),
    ]);
    root.appendChild(head);

    const filters = el('div', { class: 'filters' });
    const search = el('div', { class: 'searchbox' }, [icon('search'), el('input', {
      placeholder: '搜索能力、接口或证据…', value: P.q,
      oninput: e => { P.q = e.target.value; renderTable(); },
    })]);
    filters.appendChild(search);
    [['all', '全部', all.length], ['pass', ST.pass, counts.pass], ['partial', ST.partial, counts.partial], ['todo', ST.todo, counts.todo], ['noapi', ST.noapi, counts.noapi]]
      .forEach(([k, label, n]) => filters.appendChild(el('button', {
        class: 'fchip' + (P.filter === k ? ' on' : ''), 'data-s': k,
        onclick: () => { P.filter = k; audio.play('tap'); FG.$('#view-parity').innerHTML = ''; FG.$('#view-parity').appendChild(parityView()); },
      }, [label, el('span', { class: 'n', text: String(n) })])));
    filters.appendChild(el('div', { style: { flex: '1' } }));
    filters.appendChild(el('button', { class: 'btn mini', onclick: exportParity }, [icon('export'), '导出 Markdown']));
    filters.appendChild(el('button', { class: 'btn mini', onclick: () => download('parity.json', JSON.stringify(all, null, 2), 'application/json') }, [icon('doc'), '导出 JSON']));
    filters.appendChild(el('button', {
      class: 'btn mini ghost', onclick: async () => {
        const ok = await modal({ title: '重置对照表状态', body: '清除本地修订，恢复仓库初始判定？', actions: [{ label: '取消', value: false }, { label: '重置', value: true, kind: 'danger' }] });
        if (ok) { S.parityOverride = {}; store.set('parityOverride', {}); FG.$('#view-parity').innerHTML = ''; FG.$('#view-parity').appendChild(parityView()); toast('已恢复初始判定', 'ok'); }
      },
    }, [icon('refresh'), '重置修订']));
    root.appendChild(filters);

    const scroll = el('div', { class: 'lab-scroll' }, el('table', { class: 'ptable' }, [
      el('thead', null, el('tr', null, [
        th('能力', 'cap'), th('状态', 'status'), th('TUI', 'tui'), th('接口依据', 'api'), th('证据 / 备注', 'evidence'),
      ])),
      el('tbody', { id: 'ptbody' }),
    ]));
    root.appendChild(scroll);
    setTimeout(renderTable, 0);
    return root;

    function th(label, key) {
      return el('th', {
        class: P.sort === key ? 'sorted' : '',
        onclick: () => { if (P.sort === key) P.dir *= -1; else { P.sort = key; P.dir = 1; } FG.$('#view-parity').innerHTML = ''; FG.$('#view-parity').appendChild(parityView()); },
      }, [label, ' ', el('span', { class: 'ar', text: P.sort === key ? (P.dir > 0 ? '▲' : '▼') : '↕' })]);
    }
  }

  function renderTable() {
    const tb = FG.$('#ptbody'); if (!tb) return;
    tb.innerHTML = '';
    let list = rows();
    if (P.filter !== 'all') list = list.filter(r => r.status === P.filter);
    if (P.q.trim()) {
      const q = P.q.trim().toLowerCase();
      list = list.filter(r => (r.cap + r.api + r.evidence + r.note + r.g).toLowerCase().includes(q));
    }
    const order = { pass: 0, partial: 1, todo: 2, noapi: 3 };
    list.sort((a, b) => {
      let v = 0;
      if (P.sort === 'status') v = order[a.status] - order[b.status];
      else if (P.sort === 'cap') v = a.cap.localeCompare(b.cap, 'zh-CN');
      else if (P.sort === 'tui') v = a.tui.localeCompare(b.tui, 'zh-CN');
      else if (P.sort === 'api') v = a.api.localeCompare(b.api);
      else v = a.g.localeCompare(b.g, 'zh-CN') || order[a.status] - order[b.status];
      return v * P.dir;
    });
    if (!list.length) { tb.appendChild(el('tr', null, el('td', { colspan: 5 }, el('p', { class: 'empty', text: '没有符合条件的条目。' })))); return; }
    let lastG = '';
    list.forEach(r => {
      if (P.sort === 'group' && r.g !== lastG) {
        lastG = r.g;
        const n = list.filter(x => x.g === r.g).length;
        tb.appendChild(el('tr', { class: 'grp' }, el('td', { colspan: 5, text: r.g + '　（' + n + ' 项）' })));
      }
      tb.appendChild(el('tr', { onclick: () => openDrawer(r) }, [
        el('td', null, [el('div', { class: 'cap', text: r.cap }), P.sort !== 'group' ? el('div', { class: 'sub', text: r.g }) : null]),
        el('td', null, el('span', { class: 'st ' + r.status, text: ST[r.status] })),
        el('td', { class: 'sub', text: r.tui }),
        el('td', null, el('div', { class: 'api', text: r.api })),
        el('td', null, [el('div', { class: 'sub', text: r.evidence }), el('div', { style: { fontSize: '11.5px', marginTop: '2px' }, text: r.note })]),
      ]));
    });
  }

  function ring(pct, color, cap) {
    const R = 32, C = 2 * Math.PI * R;
    const box = el('div', { class: 'ring' });
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', '76'); svg.setAttribute('height', '76'); svg.setAttribute('viewBox', '0 0 76 76');
    const mk = (attrs) => { const n = document.createElementNS(NS, 'circle'); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; };
    svg.appendChild(mk({ cx: 38, cy: 38, r: R, fill: 'none', stroke: 'var(--line-strong)', 'stroke-width': 7 }));
    svg.appendChild(mk({ cx: 38, cy: 38, r: R, fill: 'none', stroke: color, 'stroke-width': 7, 'stroke-linecap': 'round', 'stroke-dasharray': C, 'stroke-dashoffset': C * (1 - pct / 100) }));
    box.appendChild(svg);
    box.appendChild(el('div', { class: 'val', style: { color }, text: pct + '%' }));
    box.appendChild(el('div', { class: 'cap', text: cap }));
    return box;
  }

  function openDrawer(r) {
    closeDrawer();
    audio.play('tap');
    const scrim = el('div', { class: 'scrim', onclick: closeDrawer });
    const d = el('div', { class: 'drawer', role: 'dialog', 'aria-label': r.cap });
    d.appendChild(el('header', null, [
      el('div', null, [el('div', { class: 'muted', text: r.g }), el('h3', { text: r.cap })]),
      el('button', { class: 'x', onclick: closeDrawer, 'aria-label': '关闭' }, icon('close')),
    ]));
    const body = el('div', { class: 'dbody' }, [
      el('div', null, [el('h4', { text: '当前判定' }), el('span', { class: 'st ' + r.status, text: ST[r.status] }), el('span', { class: 'muted', style: { marginLeft: '8px' }, text: 'TUI：' + r.tui })]),
      el('div', null, [el('h4', { text: '接口依据' }), el('div', { class: 'urlbox', text: r.api })]),
      el('div', null, [el('h4', { text: '证据' }), el('p', { text: r.evidence })]),
      el('div', null, [el('h4', { text: '差距说明' }), el('p', { text: r.note })]),
      el('div', null, [el('h4', { text: '验收步骤' }), el('ol', null, (r.steps.length ? r.steps : ['补充可执行的验收步骤']).map(s => el('li', { text: s })))]),
      el('div', null, [el('h4', { text: '就地修订状态' }),
      el('div', { class: 'row' }, Object.keys(ST).map(k => el('button', {
        class: 'btn mini' + (r.status === k ? ' primary' : ''),
        onclick: () => {
          S.parityOverride[r.cap] = k; store.set('parityOverride', S.parityOverride);
          log('info', '对照表修订 · ' + r.cap, ST[r.status] + ' → ' + ST[k]);
          toast('已标记为「' + ST[k] + '」', 'ok');
          closeDrawer(); FG.$('#view-parity').innerHTML = ''; FG.$('#view-parity').appendChild(parityView());
        },
      }, ST[k])))]),
    ]);
    d.appendChild(body);
    d.appendChild(el('footer', null, [
      el('button', { class: 'btn mini', onclick: () => copy(r.cap + '\t' + ST[r.status] + '\t' + r.api + '\t' + r.note) }, [icon('copy'), '复制条目']),
      el('button', { class: 'btn mini ghost', onclick: closeDrawer }, '关闭'),
    ]));
    document.body.append(scrim, d);
    P.drawer = { scrim, d };
  }
  function closeDrawer() { if (P.drawer) { P.drawer.scrim.remove(); P.drawer.d.remove(); P.drawer = null; } }

  function exportParity() {
    const all = rows();
    const groups = [...new Set(all.map(r => r.g))];
    let md = '# TUI ↔ 网页版功能对照表\n\n';
    md += '导出时间：' + new Date().toLocaleString('zh-CN') + '\n\n';
    md += '状态口径：已通过 / 部分可用 / 待实现 / 缺接口依据。查询入口与原始 JSON 详情不计为完整业务流程。\n\n';
    const c = { pass: 0, partial: 0, todo: 0, noapi: 0 }; all.forEach(r => c[r.status]++);
    md += `合计 ${all.length} 项：已通过 ${c.pass}、部分可用 ${c.partial}、待实现 ${c.todo}、缺接口依据 ${c.noapi}。\n\n`;
    groups.forEach(g => {
      md += '## ' + g + '\n\n| 能力 | 状态 | TUI | 接口依据 | 证据 | 差距 |\n|---|---|---|---|---|---|\n';
      all.filter(r => r.g === g).forEach(r => {
        md += `| ${r.cap} | ${ST[r.status]} | ${r.tui} | \`${r.api}\` | ${r.evidence} | ${r.note} |\n`;
      });
      md += '\n';
    });
    download('功能对照表.md', md, 'text/markdown;charset=utf-8');
    toast('对照表已导出为 Markdown', 'ok');
  }

  /* ===================== 构建与发布 ===================== */
  function buildView() {
    const root = el('div', { class: 'lab' });
    root.appendChild(el('div', { class: 'lab-head' }, [
      el('div', null, [
        el('h2', { html: 'Windows 大屏首版 <em>构建与发布</em>' }),
        el('p', { text: '区分「代码实现」「模拟验收」「真实硬件验收」。下方命令与仓库脚本一致；模拟运行只在本页推演产物检查，不代表已在 Windows 上打包成功。' }),
      ]),
      el('div', { class: 'spacer' }),
      el('button', { class: 'btn primary', disabled: B.running, onclick: runBuild }, [icon('play'), B.running ? '模拟构建中…' : '运行模拟构建']),
      el('button', { class: 'btn', onclick: exportBuildDoc }, [icon('export'), '导出构建说明']),
    ]));
    const grid = el('div', { class: 'build-grid' });
    const left = el('div', { class: 'col' });
    left.appendChild(el('div', { class: 'panel' }, [
      el('h2', null, [icon('settings-20'), '可复现步骤']),
      el('div', { class: 'steps', id: 'buildSteps' }, DATA.buildSteps.map((s, i) => stepNode(s, i))),
    ]));
    left.appendChild(el('div', { class: 'panel' }, [
      el('h2', null, [icon('alert-20'), '当前阻塞']),
      el('div', { class: 'blockers' }, DATA.blockers.map(b => el('div', { class: 'blocker' }, [
        el('b', null, [icon('alert'), b.title]), el('div', { html: b.body }),
      ]))),
      el('div', { class: 'note info', style: { marginTop: '10px' } }, [icon('shield'), el('span', { text: '离线建议：先在有网机器执行 npm --prefix desktop install 生成锁文件，再配置 ELECTRON_MIRROR 与 electron_config_cache 离线安装。' })]),
    ]));
    const right = el('div', { class: 'col' });
    right.appendChild(el('div', { class: 'panel' }, [
      el('h2', null, [icon('doc-20'), '构建输出（模拟）']),
      el('div', { class: 'console', id: 'buildConsole' }, B.lines.length ? B.lines.map(l => el('div', { class: 'l-' + l.k, text: l.t })) : [el('div', { class: 'l-dim', text: '尚未运行。点击「运行模拟构建」查看逐步产物检查。' })]),
    ]));
    const done = DATA.releaseChecks.filter(c => S.releaseDone[c.id]).length;
    right.appendChild(el('div', { class: 'panel' }, [
      el('h2', null, [icon('check-20'), '发布检查清单 ', el('span', { class: 'muted', style: { marginLeft: 'auto', fontSize: '11px' }, text: done + '/' + DATA.releaseChecks.length })]),
      el('div', { class: 'checklist' }, DATA.releaseChecks.map(c => el('div', {
        class: 'ck' + (S.releaseDone[c.id] ? ' done' : ''),
        onclick: () => { S.releaseDone[c.id] = !S.releaseDone[c.id]; store.set('releaseDone', S.releaseDone); audio.play('tap'); refreshBuild(); },
      }, [el('span', { class: 'box' }), el('span', { text: c.text }), el('span', { class: 'tagx ' + (c.kind === 'hw' ? 'kind hw' : 'kind sim'), text: c.kind === 'hw' ? '真实硬件' : '可模拟' })]))),
      el('p', { class: 'muted', style: { marginTop: '9px' }, text: '标记为「真实硬件」的项目必须在 Windows + Office + 双屏 + 扫描仪环境完成，不能用本页模拟结果替代。' }),
    ]));
    grid.append(left, right);
    root.appendChild(grid);
    return root;
  }

  function stepNode(s, i) {
    const st = B.stepState[s.id] || '';
    return el('div', { class: 'step ' + st }, [
      el('span', { class: 'n', text: st === 'ok' ? '✓' : st === 'fail' ? '!' : String(i + 1) }),
      el('div', null, [
        el('b', { text: s.name }),
        el('div', { class: 'cmd' }, [el('span', { text: s.cmd }), el('button', { class: 'cp', title: '复制命令', onclick: () => copy(s.cmd) }, icon('copy'))]),
        el('small', { text: s.note }),
      ]),
      el('span', { class: 'tagx ' + (s.kind === 'hw' ? 'kind hw' : 'kind sim'), text: s.kind === 'hw' ? '真实 Windows' : '可模拟' }),
    ]);
  }
  function refreshBuild() { const v = FG.$('#view-build'); if (v && !v.hidden) { v.innerHTML = ''; v.appendChild(buildView()); } }

  const SCRIPT = [
    ['dim', '$ npm ci'],
    ['ok', 'added 262 packages · 根目录锁文件命中，可复现'],
    ['dim', '$ npm --prefix desktop install --package-lock-only'],
    ['warn', 'electron@40 二进制下载受网络限制：建议配置 ELECTRON_MIRROR 后重试'],
    ['ok', 'desktop/package-lock.json 已生成（需提交）'],
    ['dim', '$ npm run web:build'],
    ['cy', 'tsc -p web/tsconfig.json → 0 errors'],
    ['cy', 'esbuild web/app.tsx → web/dist/app.js'],
    ['ok', 'pdf.worker.mjs 已复制到 web/dist/pdf.worker.mjs'],
    ['dim', '$ npm --prefix desktop run pack:win'],
    ['cy', '@electron/packager → dist/fiveg-classroom-win32-x64'],
    ['ok', 'resources/app.asar.unpacked/watch-slideshow.ps1 存在'],
    ['ok', 'office.js 中 replace("app.asar","app.asar.unpacked") 路径命中'],
    ['ok', 'node_modules 依赖齐全：ali-oss / exceljs / jszip / ws / pdfjs-dist'],
    ['ok', 'pdf.worker.mjs 随包发布，LocalSlides 可加载 /pdf.worker.mjs'],
    ['warn', '真实 Windows 启动、DPAPI、Office 双屏与扫描仪仍未验收'],
    ['mg', '模拟构建结束：代码与产物检查通过，真实硬件验收待执行'],
  ];
  async function runBuild() {
    if (B.running) return;
    B.running = true; B.lines = []; B.stepState = {};
    refreshBuild();
    const con = () => FG.$('#buildConsole');
    const push = (k, t) => {
      B.lines.push({ k, t });
      const c = con(); if (c) { c.appendChild(el('div', { class: 'l-' + k, text: t })); c.scrollTop = c.scrollHeight; }
    };
    const mark = (id, st) => { B.stepState[id] = st; const host = FG.$('#buildSteps'); if (host) { host.innerHTML = ''; DATA.buildSteps.forEach((s, i) => host.appendChild(stepNode(s, i))); } };
    const seq = [
      [0, 'root', 2], [3, 'desktop', 3], [6, 'web', 3], [9, 'pack', 6],
    ];
    let idx = 0;
    mark('root', 'run');
    for (const [start, id, n] of seq) {
      mark(id, 'run');
      for (let i = 0; i < n && idx < SCRIPT.length; i++, idx++) {
        push(SCRIPT[idx][0], SCRIPT[idx][1]);
        audio.play('tick');
        await FG.sleep(230);
      }
      mark(id, 'ok');
    }
    while (idx < SCRIPT.length) { push(SCRIPT[idx][0], SCRIPT[idx][1]); idx++; await FG.sleep(200); }
    mark('start', ''); mark('smoke', '');
    B.running = false;
    log('read', '模拟构建完成', '代码与产物检查通过；真实 Windows 启动与硬件验收仍待执行');
    toast('模拟构建完成：真实硬件验收仍待执行', 'ok', 3600);
    refreshBuild();
  }

  function exportBuildDoc() {
    let md = '# Windows 大屏客户端 · 可复现构建与发布说明\n\n';
    md += '生成时间：' + new Date().toLocaleString('zh-CN') + '\n\n';
    md += '> 本说明区分代码实现、模拟验收与真实硬件验收。模拟结果不能替代 Windows 实机验收。\n\n';
    md += '## 1. 构建步骤\n\n';
    DATA.buildSteps.forEach((s, i) => {
      md += `${i + 1}. **${s.name}**（${s.kind === 'hw' ? '真实 Windows' : '可模拟'}）\n\n   \`\`\`bash\n   ${s.cmd}\n   \`\`\`\n\n   ${s.note}\n\n`;
    });
    md += '## 2. 当前阻塞\n\n';
    DATA.blockers.forEach(b => { md += '- **' + b.title + '**：' + b.body.replace(/<[^>]+>/g, '') + '\n'; });
    md += '\n## 3. 发布检查清单\n\n';
    DATA.releaseChecks.forEach(c => { md += `- [${S.releaseDone[c.id] ? 'x' : ' '}] ${c.text}（${c.kind === 'hw' ? '真实硬件' : '可模拟'}）\n`; });
    md += '\n## 4. 打包后必须核对的路径\n\n';
    md += '- `resources/app.asar.unpacked/watch-slideshow.ps1`：`desktop/office.js` 通过 `replace(\'app.asar\',\'app.asar.unpacked\')` 定位，缺失会导致放映监测失败。\n';
    md += '- `web/dist/pdf.worker.mjs`：`LocalSlides` 以 `/pdf.worker.mjs` 加载，必须随包发布。\n';
    md += '- `node_modules`：ali-oss / exceljs / jszip / ws / pdfjs-dist 等运行时依赖需完整。\n';
    md += '- 启动路径：含空格与非 ASCII 路径各验证一次。\n';
    download('BUILD-WINDOWS.md', md, 'text/markdown;charset=utf-8');
    toast('构建说明已导出', 'ok');
  }

  /* ===================== 验收报告 ===================== */
  function exportAcceptance() {
    const done = DATA.acceptance.filter(a => S.accDone[a.id]).length;
    let md = '# Windows 大屏客户端 · 验收报告\n\n';
    md += '生成时间：' + new Date().toLocaleString('zh-CN') + '\n\n';
    md += '## 环境\n\n';
    md += `- 分辨率 ${ENGINE.resOf().join('×')}，系统缩放 ${S.env.dpi}%，逻辑分辨率 ${ENGINE.logical().join('×')} DIP\n`;
    md += `- 双屏：${S.env.dual ? '开启（放映在' + (S.env.slideDisplay === 'a' ? '主' : '副') + '显示器）' : '关闭'}\n`;
    md += `- 默认放映方式：${S.env.office}；PowerPoint ${S.env.hasPpt ? '已装' : '未装'}；WPS ${S.env.hasWps ? '已装' : '未装'}；LibreOffice ${S.env.lo ? '已装' : '未装'}\n`;
    md += `- 网络：${S.env.net ? '在线' : '断网'}；写入门禁：${S.env.gate === 'strict' ? '严格' : '宽松'}\n`;
    md += `- 账号：${S.account ? S.account.name + (S.account.authorized ? '（授权测试）' : '') : '未登录'}；课堂：${S.lesson ? S.lesson.id : '无'}\n\n`;
    md += `## 清单（${done}/${DATA.acceptance.length}）\n\n`;
    DATA.acceptance.forEach(a => { md += `- [${S.accDone[a.id] ? 'x' : ' '}] ${a.text}（${a.kind === 'hw' ? '真实硬件验收' : '模拟验收'}）\n`; });
    md += '\n## 写入 · 确认 · 回读日志\n\n| 时间 | 类型 | 事件 | 详情 |\n|---|---|---|---|\n';
    FG.logs.slice(0, 80).reverse().forEach(l => { md += `| ${FG.hhmmss(l.at)} | ${l.kind} | ${l.title} | ${String(l.detail).replace(/\|/g, '/')} |\n`; });
    md += '\n> 本报告由本地模拟验收台生成，未连接学校真实服务；真实课堂验收需授权测试账号与测试班。\n';
    download('大屏客户端验收报告.md', md, 'text/markdown;charset=utf-8');
    toast('验收报告已导出', 'ok');
  }

  return { parityView, buildView, exportAcceptance, closeDrawer, refreshBuild };
})();