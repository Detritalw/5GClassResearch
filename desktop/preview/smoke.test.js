/* 大屏客户端验收台 · 无头冒烟回归（jsdom）
 *
 * 运行方式（jsdom 为可选开发工具，不进入仓库依赖）：
 *   npm install --no-save jsdom        # 或在独立目录安装后用 NODE_PATH 指向它
 *   node --test desktop/preview/smoke.test.js
 * 未安装 jsdom 时本文件整体 skip，不影响 `npm test`（后者只跑 tests/*.test.js）。
 *
 * 全部业务写入均为本地模拟；本测试只验证验收台自身的交互与防重/隔离逻辑。
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

let JSDOM = null;
try { ({ JSDOM } = require('jsdom')); } catch { /* 可选依赖缺失时跳过 */ }

const DIR = __dirname;
const SCRIPTS = ['core.js', 'data.js', 'engine.js', 'slides.js', 'tools.js', 'client.js', 'lab.js', 'main.js'];
const sleep = ms => new Promise(r => setTimeout(r, ms));

function makeCtx() {
  const store = {};
  return new Proxy(store, {
    get(t, p) {
      if (p === 'measureText') return s => ({ width: String(s == null ? '' : s).length * 12 });
      if (p === 'createLinearGradient' || p === 'createRadialGradient') return () => ({ addColorStop() {} });
      if (p in t) return t[p];
      return () => {};
    },
    set(t, p, v) { t[p] = v; return true; },
  });
}

function boot() {
  const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8').replace(/<script src=[^>]*><\/script>/g, '');
  const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'http://localhost/' });
  const { window } = dom;
  const errors = [];
  window.addEventListener('error', e => errors.push(String(e.error || e.message)));
  window.HTMLCanvasElement.prototype.getContext = () => makeCtx();
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  window.devicePixelRatio = 1;
  window.Element.prototype.getBoundingClientRect = () => ({ width: 1200, height: 700, top: 0, left: 0, right: 1200, bottom: 700, x: 0, y: 0 });
  window.URL.createObjectURL = () => 'blob:mock';
  window.URL.revokeObjectURL = () => {};
  for (const f of SCRIPTS) window.eval(fs.readFileSync(path.join(DIR, 'js', f), 'utf8'));
  return { dom, window, errors };
}

const btn = (window, root, text) => Array.from((root || window.document).querySelectorAll('button'))
  .find(b => (b.textContent || '').includes(text));
const clickConfirm = (window, label) => {
  const b = btn(window, window.document.querySelector('#modalRoot'), label || '确认提交');
  assert.ok(b, '确认按钮存在：' + (label || '确认提交'));
  b.click();
};

test('大屏客户端验收台冒烟回归', { skip: !JSDOM && '未安装 jsdom（可选开发依赖），见 desktop/preview/README.md' }, async t => {
  const { dom, window, errors } = boot();
  const { FG, ENGINE, CLIENT, TOOLS, LAB, DATA } = window;
  const S = ENGINE.S;
  const doc = window.document;
  const stage = () => doc.querySelector('#stageA');

  try {
    await t.test('启动：模块就绪、进入登录页、无脚本错误', async () => {
      await sleep(60);
      for (const m of [FG, ENGINE, CLIENT, TOOLS, LAB, DATA]) assert.ok(m, '模块已加载');
      assert.equal(S.view, 'login');
      assert.ok(stage().querySelector('.login'), '登录页已渲染');
      assert.deepEqual(errors, [], '无未捕获脚本错误');
    });

    await t.test('保存大屏设置：await 之后仍能读取弹窗控件（模态清空回归）', async () => {
      ENGINE.login('a-wangmin', '测试');
      await sleep(40); CLIENT.build();
      btn(window, stage(), '大屏设置').click();
      await sleep(60);
      const cls = doc.querySelector('#pCls'); assert.ok(cls, '设置弹窗已打开');
      cls.value = '90211'; cls.dispatchEvent(new window.Event('change', { bubbles: true }));
      await sleep(20);
      doc.querySelector('#pSub').value = '3';
      doc.querySelector('#pAuto').checked = true;
      btn(window, doc.querySelector('#modalRoot'), '保存设置').click();
      await sleep(40);
      const p = ENGINE.prefsFor('a-wangmin');
      assert.equal(p.classId, 90211);
      assert.equal(p.subjectId, 3);
      assert.equal(p.autoStart, true);
      // 后续用例手动控制开课，关闭自动开课，避免遗留的 autoStart 定时器跨用例干扰。
      ENGINE.setPrefs('a-wangmin', { autoStart: false });
      assert.deepEqual(errors, []);
    });

    await t.test('切换账号：await 之后读取 #accSel 不崩溃（模态清空回归）', async () => {
      CLIENT.build();
      btn(window, stage(), '王敏').click();
      await sleep(40);
      const sel = doc.querySelector('#accSel'); assert.ok(sel, '账号弹窗已打开');
      sel.value = 'a-chenyu';
      btn(window, doc.querySelector('#modalRoot'), '切换账号').click();
      await sleep(60);
      assert.equal(S.account.key, 'a-chenyu');
      assert.deepEqual(errors, []);
    });

    await t.test('GET 写入超时注入：取消勾选则不注入，勾选则进入未知锁并可核对解锁', async () => {
      ENGINE.setEnv({ fault: true });
      const spec = () => ({
        action: 'injtest', label: '注入测试GET', endpoint: '/mock/get/', method: 'GET',
        domain: 'classroom', lesson: false, real: false, confirmText: '测试', payload: {},
        apply: () => 1, readback: () => 'ok',
      });
      // 取消勾选 → 不应注入超时
      let p = ENGINE.write(spec());
      await sleep(30);
      const inj = doc.querySelector('#injTo'); assert.ok(inj, 'GET 写入弹窗含注入开关');
      assert.equal(inj.checked, true, '故障注入开启时默认勾选');
      inj.checked = false;
      clickConfirm(window);
      let r = await p;
      assert.equal(r.ok, true, '取消勾选后正常写入');
      assert.ok(!S.uncertain.some(u => u.label === '注入测试GET'), '未产生未知锁');

      // 保持勾选 → 进入未知锁并锁定该域
      p = ENGINE.write(spec());
      await sleep(30);
      clickConfirm(window);
      r = await p;
      assert.equal(r.unknown, true, '勾选后结果未知');
      const u = S.uncertain.find(x => x.label === '注入测试GET');
      assert.ok(u, '未知锁已登记');
      assert.ok(ENGINE.gateReason({ domain: 'classroom', lesson: false, real: false }).includes('结果未知'), '该域写入被锁定');
      await ENGINE.resolveUncertain(u.id, 'done');
      assert.equal(ENGINE.gateReason({ domain: 'classroom', lesson: false, real: false }), '', '核对后解锁');
      ENGINE.setEnv({ fault: false });
      assert.deepEqual(errors, []);
    });

    await t.test('结果未知锁按账号隔离：切换账号不串锁、不清空', async () => {
      ENGINE.login('a-wangmin', '测试');
      ENGINE.setEnv({ fault: true });
      const p = ENGINE.write({
        action: 'iso', label: '隔离测试GET', endpoint: '/mock/iso/', method: 'GET',
        domain: 'classroom', lesson: false, real: false, confirmText: '测试', payload: {},
        apply: () => 1, readback: () => 'ok',
      });
      await sleep(30); clickConfirm(window);
      const r = await p;
      assert.equal(r.unknown, true);
      const u = S.uncertain.find(x => x.label === '隔离测试GET');
      assert.ok(u && u.account === 'a-wangmin', '锁归属当前账号');
      assert.ok(ENGINE.gateReason({ domain: 'classroom', lesson: false, real: false }).includes('结果未知'));

      ENGINE.switchAccount('a-chenyu');
      await sleep(40);
      assert.equal(ENGINE.gateReason({ domain: 'classroom', lesson: false, real: false }), '', '其他账号不受该锁影响');
      assert.ok(S.uncertain.some(x => x.id === u.id), '切换账号不清空未核对的锁');

      ENGINE.switchAccount('a-wangmin');
      await sleep(40);
      assert.ok(ENGINE.gateReason({ domain: 'classroom', lesson: false, real: false }).includes('结果未知'), '切回原账号仍锁定');
      await ENGINE.resolveUncertain(u.id, 'fail');
      ENGINE.setEnv({ fault: false });
      assert.deepEqual(errors, []);
    });

    await t.test('结束互动后可立即发起新互动（结束清空回归）', async () => {
      ENGINE.setPrefs('a-wangmin', { autoStart: false });
      ENGINE.login('a-wangmin', '测试');
      TOOLS.reset();
      S.serverLessons = {}; S.lesson = null;
      await ENGINE.startLesson(90211, 3, true);
      await sleep(40);
      const q = TOOLS.start('quick');
      await sleep(30); clickConfirm(window); await q;
      await sleep(300);
      assert.ok(TOOLS.T.active && TOOLS.T.active.kind === 'quick', '快速作答进行中');
      const ep = TOOLS.end();
      await sleep(30); clickConfirm(window); await ep;
      await sleep(40);
      assert.equal(TOOLS.T.active, null, '结束后进行中互动已清空（不再残留 stopped 占位）');
      const p = TOOLS.start('photo');
      await sleep(30);
      assert.equal(FG.modalOpen(), true, '结束后无需切账号即可发起拍照作答');
      clickConfirm(window); await p;
      await sleep(40);
      assert.ok(TOOLS.T.active && TOOLS.T.active.kind === 'photo', '新互动已发起');
      const ep2 = TOOLS.end(); await sleep(30); clickConfirm(window); await ep2;
      assert.deepEqual(errors, []);
    });

    await t.test('拍照批改：写入前必须二次确认（确认回归）', async () => {
      ENGINE.setPrefs('a-wangmin', { autoStart: false });
      ENGINE.login('a-wangmin', '测试');
      TOOLS.reset();
      S.serverLessons = {}; S.lesson = null;
      await ENGINE.startLesson(90211, 3, true);
      await sleep(40);
      assert.ok(S.lesson && !S.lesson.closed, '课堂已开');
      const sp = TOOLS.start('photo');
      await sleep(30); clickConfirm(window);
      await sp;
      await sleep(2600);
      assert.ok(TOOLS.T.photo.subs.length >= 1, '已收到拍照提交');
      const sub = TOOLS.T.photo.subs[0];
      const panel = TOOLS.render('photo');
      const okBtn = panel.querySelector('.g-ok'); assert.ok(okBtn, '批改按钮存在');
      okBtn.click();
      await sleep(30);
      assert.equal(FG.modalOpen(), true, '批改写入弹出确认框');
      assert.equal(TOOLS.T.photo.grades[sub.id], undefined, '确认前不写入');
      clickConfirm(window);
      await sleep(900);
      assert.equal(TOOLS.T.photo.grades[sub.id], 'ok', '确认后写入批改结果');
      assert.deepEqual(errors, []);
    });

    await t.test('开课幂等：已下课不被自动开课复活；进行中课堂恢复同一 lesson_id', async () => {
      ENGINE.setPrefs('a-wangmin', { autoStart: false });
      ENGINE.login('a-wangmin', '测试');
      TOOLS.reset();
      ENGINE.setPrefs('a-wangmin', { autoStart: true, classId: 90211, subjectId: 3 });
      S.serverLessons = {}; window.FG.store.set('serverLessons', {}); S.lesson = null;
      await ENGINE.startLesson(90211, 3, true);
      await sleep(40);
      const firstId = S.lesson.id;
      assert.equal(ENGINE.ongoingOf('a-wangmin').id, firstId, '服务端登记进行中');

      const ep = ENGINE.endLesson();
      await sleep(30); clickConfirm(window);
      await ep; await sleep(40);
      assert.equal(S.serverLessons['a-wangmin'].closed, true, '下课后登记为已结束');

      ENGINE.logout(false);
      ENGINE.login('a-wangmin', '测试');   // autoStart 触发（420ms 后发起，写入约 0.5–0.9s）
      await sleep(1700);
      assert.ok(S.lesson, '自动开课已执行');
      assert.equal(S.lesson.id, firstId + 1, '已结束课堂不被复活，而是新建');

      const seqBefore = S.lessonSeq;
      ENGINE.logout(false);
      ENGINE.login('a-wangmin', '测试');
      await sleep(1700);
      assert.equal(S.lesson.id, firstId + 1, '进行中课堂恢复同一 lesson_id');
      assert.equal(S.lessonSeq, seqBefore, '恢复不递增序号（未重复创建）');
      assert.deepEqual(errors, []);
    });

    await t.test('账号切换清除旧互动状态（隔离回归）', async () => {
      assert.ok(TOOLS.T.active || S.lesson, '当前有课堂/互动状态');
      ENGINE.switchAccount('a-chenyu');
      await sleep(40);
      assert.equal(TOOLS.T.active, null, '旧账号进行中互动已清除');
      assert.equal(S.toolPanel, null);
      assert.deepEqual(errors, []);
    });

    await t.test('P1 对照表与 P0 构建视图可渲染', async () => {
      const pv = LAB.parityView(); assert.ok(pv.querySelector('.ptable'), '对照表渲染');
      const bv = LAB.buildView(); assert.ok(bv.querySelector('.steps'), '构建视图渲染');
      assert.deepEqual(errors, []);
    });
  } finally {
    dom.window.close();
  }
});
