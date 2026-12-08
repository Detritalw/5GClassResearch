'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');

const root = path.join(__dirname, '..');
const outfile = path.join(__dirname, `.render-smoke-${process.pid}.cjs`);

function renderEntry() {
  buildSync({
    stdin: {
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { ToolBubble } from './web/tool-bubble';
        import { PresentationToolbar } from './web/presentation-toolbar';
        import { InkOverlay } from './web/ink-overlay';
        import { SlideNav } from './web/slide-nav';
        import { Client } from './web/client';
        const noop = () => undefined;
        const handlers = {
          close: noop, back: noop, switchPanel: noop, start: noop, restart: noop, end: noop, score: noop, correction: noop, correctionStatus: noop,
          rank: noop, roster: noop, tools: noop, assistant: noop, analysis: noop, endLesson: noop, exitShow: noop, endLessonAndExit: noop,
        };
        const ink = {
          active: false, color: '#e23b3b', width: 5, erasing: false, page: 3,
          setActive: noop, setColor: noop, setWidth: noop, setErasing: noop, undo: noop, clear: noop,
        };
        const students = [
          { id: 1, name: '林小雨', online: true }, { id: 2, name: '周子航', online: true },
          { id: 3, name: '陈安然', online: false },
        ];
        const base = {
          info: { id: 1, name: '初二物理 · 光的折射', date: '2026-12-05', today: '2026-12-05' },
          closed: false, writable: true, students, handouts: [], tasks: [], exams: [],
          permissions: [{ id: 10, status: 1 }, { id: 11, status: 1 }], handout: null, sentHandout: null,
          active: null, assistant: false, analysis: null,
        };
        const lesson = (active) => ({ ...base, active });
        const bubble = (panel, active, detail) => renderToStaticMarkup(
          React.createElement(ToolBubble, { panel, lesson: lesson(active), detail: detail || null, busy: false, error: '', ink, handlers })
        );
        const layered = (over) => renderToStaticMarkup(
          React.createElement(ToolBubble, { panel: 'ink', lesson: lesson(null), detail: null, busy: false, error: '', ink: { ...ink, setLayer: noop, ...over }, handlers })
        );
        module.exports = {
          toolbar: renderToStaticMarkup(React.createElement(PresentationToolbar, { client: new Client(), separate: true })),
          roll: bubble('roll', { kind: 'roll', objectId: 7, studentId: 1, studentName: '林小雨', stopped: true, results: null }),
          race: bubble('race', { kind: 'race', objectId: 8, studentId: 2, studentName: '周子航', stopped: true, results: null }),
          quick: bubble('quick', { kind: 'quick', objectId: 9, studentId: null, studentName: '', stopped: false, results: {
            status: 0, result_list: [
              { answer: 'A', rate: 0.42, stu_num: 13 }, { answer: 'B', rate: 0.29, stu_num: 9 },
              { answer: 'C', rate: 0.19, stu_num: 6 }, { answer: 'D', rate: 0.10, stu_num: 3 },
            ], stu_list: [{ stu_id: 1, stu_name: '林小雨' }, { stu_id: 2, stu_name: '周子航' }],
          } }),
          photo: bubble('photo', { kind: 'photo', objectId: 10, studentId: null, studentName: '', stopped: false, correcting: false, results: { status: 0, counts: { total: 40, submitted: 12, corrected: 5, correcting: 2 } } }),
          score: bubble('score', null),
          conflict: bubble('roll', { kind: 'quick', objectId: 9, studentId: null, studentName: '', stopped: false, results: null }),
          more: bubble('more', null),
          ink: bubble('ink', null),
          nativeLayer: layered({ layer: 'native', layerLabel: 'Windows 原生层', layerReason: 'load-timeout', layerMessage: '透明批注层加载超时', layerAvailable: { electron: true, native: true, office: true } }),
          officeLayer: layered({ layer: 'office', layerLabel: 'Office 自带画笔', layerReason: 'native-exit', layerMessage: '原生批注层已退出', layerNotice: 'Office 自带画笔的笔迹由 PowerPoint/WPS 管理，不会写入课堂批注数据。', layerAvailable: { electron: true, native: true, office: true } }),
          end: bubble('end', null),
          analysis: bubble('more', null, { kind: 'analysis', value: { all_times: 14, correct_rate: 82 } }),
          inkOverlay: renderToStaticMarkup(React.createElement(InkOverlay)),
          navPrev: renderToStaticMarkup(React.createElement(SlideNav, { side: 'left' })),
          navNext: renderToStaticMarkup(React.createElement(SlideNav, { side: 'right' })),
        };
      `,
      resolveDir: root,
      loader: 'tsx',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    outfile,
  });
  return require(outfile);
}

test('toolbar and teacher bubbles render without raw JSON', () => {
  let markup;
  try {
    markup = renderEntry();
    assert.match(markup.toolbar, /aria-label="鼠标"/);
    assert.match(markup.toolbar, />鼠标</);
    assert.match(markup.toolbar, />批注</);
    assert.match(markup.toolbar, />橡皮</);
    assert.match(markup.toolbar, /aria-label="批注"/);
    assert.match(markup.toolbar, /aria-label="橡皮擦"/);
    assert.match(markup.toolbar, /aria-label="点名"/);
    assert.match(markup.toolbar, /aria-label="更多"/);
    assert.match(markup.toolbar, /aria-label="结束"/);
    assert.doesNotMatch(markup.toolbar, /<pre>/);

    assert.match(markup.roll, /林小雨/);
    assert.match(markup.roll, /换一位/);
    assert.match(markup.roll, /完成/);
    assert.match(markup.roll, /roll-reveal/);
    assert.match(markup.conflict, /发起后将自动切换/);
    assert.match(markup.conflict, /查看当前/);
    assert.match(markup.conflict, /开始点名/);
    assert.match(markup.race, /周子航/);
    assert.match(markup.race, /winner-pop/);
    assert.match(markup.quick, /已作答/);
    assert.match(markup.quick, />13</);
    assert.match(markup.quick, /quick-student/);
    assert.match(markup.quick, />\+1</);
    assert.doesNotMatch(markup.quick, /result_list|stu_list|answer/);
    assert.match(markup.photo, />12</);
    assert.match(markup.photo, />30%</);
    assert.match(markup.photo, /老师批改/);
    assert.match(markup.photo, /组长批改/);
    assert.match(markup.score, /林小雨/);
    assert.match(markup.score, /仅选在线/);
    assert.match(markup.score, /-1 分/);
    assert.match(markup.more, /在线名册/);
    assert.match(markup.more, /课堂排名/);
    assert.doesNotMatch(markup.more, /下课/);
    assert.match(markup.ink, /画笔/);
    assert.match(markup.ink, /橡皮/);
    assert.match(markup.ink, /第 3 页 · 本机草稿/);
    assert.match(markup.nativeLayer, /data-layer="native"/);
    assert.match(markup.nativeLayer, /data-reason="load-timeout"/);
    assert.match(markup.nativeLayer, /Windows 原生层/);
    assert.match(markup.nativeLayer, /透明批注层加载超时/);
    assert.match(markup.officeLayer, /data-layer="office"/);
    assert.match(markup.officeLayer, /data-reason="native-exit"/);
    assert.match(markup.officeLayer, /Office 自带画笔/);
    assert.match(markup.officeLayer, /ink-layer-notice/);
    assert.match(markup.officeLayer, /不会写入课堂批注数据/);
    assert.match(markup.end, /仅下课/);
    assert.match(markup.end, /仅退出放映/);
    assert.match(markup.end, /下课并退出放映/);
    assert.match(markup.analysis, /课堂分析已生成/);
    assert.match(markup.analysis, /82%/);
    assert.match(markup.inkOverlay, /ink-stage/);
    assert.match(markup.inkOverlay, /ink-canvas/);
    assert.match(markup.navPrev, /上一页/);
    assert.match(markup.navPrev, /下一页/);
    assert.match(markup.navNext, /上一页/);
    assert.match(markup.navNext, /下一页/);
    for (const value of Object.values(markup)) assert.doesNotMatch(value, /<pre>/);
  } finally {
    try { fs.unlinkSync(outfile); } catch {}
  }
});