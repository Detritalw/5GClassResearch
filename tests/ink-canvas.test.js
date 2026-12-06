'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildSync } = require('esbuild');

function loadCanvas() {
  const refs = [], effects = [];
  const react = { useRef: value => { const ref = { current: value }; refs.push(ref); return ref; }, useEffect: fn => { effects.push(fn); } };
  const result = buildSync({ entryPoints: [path.join(__dirname, '../web/annotation.tsx')], bundle: true, platform: 'node', format: 'cjs', external: ['react', 'react/jsx-runtime'], write: false });
  const module = { exports: {} };
  const load = name => name === 'react' ? react : name === 'react/jsx-runtime' ? { jsx: (type, props) => ({ type, props }) } : require(name);
  new Function('module', 'exports', 'require', result.outputFiles[0].text)(module, module.exports, load);
  return { InkCanvas: module.exports.InkCanvas, refs, effects };
}
test('explicit transition flush commits an in-progress stroke', () => {
  const { InkCanvas, refs, effects } = loadCanvas(); let pages = {};
  const component = InkCanvas({ page: 1, pages, setPages: next => { pages = next; }, active: true, color: '#ff0000', width: 5, erasing: false });
  const context = { setTransform() {}, clearRect() {}, beginPath() {}, arc() {}, fill() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, stroke() {} };
  const canvas = { width: 100, height: 100, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }), getContext: () => context, setPointerCapture(id) { this.captured = id; }, hasPointerCapture(id) { return this.captured === id; }, releasePointerCapture() { this.captured = null; } };
  const listeners = new Map(); global.window = { devicePixelRatio: 1, addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name) };
  refs[0].current = canvas; effects[0](); effects[2](); effects[3]();
  const event = (x, y) => ({ pointerId: 4, pointerType: 'mouse', button: 0, clientX: x, clientY: y, currentTarget: canvas, preventDefault() {} });
  component.props.onPointerDown(event(10, 10)); component.props.onPointerMove(event(60, 60));
  listeners.get('fiveg:flush-ink')();
  assert.equal(canvas.captured, null); assert.equal(pages[1].length, 1); assert.deepEqual(pages[1][0].points, [{ x: .1, y: .1 }, { x: .6, y: .6 }]);
  delete global.window;
});

test('shipped canvas captures and commits a cancelled pointer on its original page', () => {
  const { InkCanvas, refs, effects } = loadCanvas(); let pages = { 2: [] };
  const component = InkCanvas({ page: 1, pages, setPages: next => { pages = next; }, active: true, color: '#ff0000', width: 5, erasing: false });
  const context = { setTransform() {}, clearRect() {}, beginPath() {}, arc() {}, fill() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, stroke() {} };
  const canvas = { width: 100, height: 100, getBoundingClientRect: () => ({ left: 20, top: 30, width: 100, height: 100 }), getContext: () => context, setPointerCapture(id) { this.captured = id; }, hasPointerCapture(id) { return this.captured === id; }, releasePointerCapture() { this.captured = null; } };
  global.window = { devicePixelRatio: 1 }; refs[0].current = canvas; effects[0](); effects[2]();
  const event = (x, y) => ({ pointerId: 4, pointerType: 'mouse', button: 0, clientX: x, clientY: y, currentTarget: canvas, preventDefault() {} });
  component.props.onPointerDown(event(30, 40)); component.props.onPointerMove(event(70, 80)); component.props.onPointerCancel(event(70, 80));
  assert.equal(canvas.captured, null); assert.equal(pages[1].length, 1); assert.deepEqual(pages[1][0].points, [{ x: .1, y: .1 }, { x: .5, y: .5 }]); assert.deepEqual(pages[2], []);
  delete global.window;
});
