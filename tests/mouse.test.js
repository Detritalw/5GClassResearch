'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { mouseInput } = require('../mouse');
const { App } = require('../tui');
const { DemoStore } = require('./demo-store');

function click(app, action, data, width = 120, height = 32) {
  app.render(width, height);
  const target = app.hits.find(h => h.action === action && (data === undefined || h.data === data));
  assert.ok(target, `missing hit ${action} ${data}`);
  return app.mouse({ x: target.x, y: target.y, action: 'click' });
}

test('mouse parser handles split reports, release, wheel and keyboard isolation', async () => {
  const source = new PassThrough(), events = [];
  const input = mouseInput(source, event => events.push(event));
  let keyboard = '';
  input.keyboard.on('data', data => { keyboard += data; });
  source.write('\x1b[<0;');
  source.write('10;12M\x1b[<32;11;13M\x1b[<0;12;14m\x1b[<64;8;9M');
  source.write('\x1b[<65;8;9M\x1b[<32;8;9M\x1b[<2;8;9M');
  source.write('s12\r\x1b[A');
  assert.deepEqual(events, [
    { x: 9, y: 11, action: 'click' },
    { x: 10, y: 12, action: 'move', button: 0 },
    { x: 11, y: 13, action: 'up' },
    { x: 7, y: 8, action: 'up' },
    { x: 7, y: 8, action: 'down' },
  ]);
  assert.equal(keyboard, 's12\r\x1b[A');
  source.write('\x1b');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.ok(keyboard.endsWith('\x1b'));
  input.close();
  assert.equal(source.listenerCount('data'), 0);
});

test('checkbox, student focus, score confirmation and modal click isolation', () => {
  const app = new App(new DemoStore());
  click(app, 'check', 1);
  assert.equal(app.cursor, 1);
  assert.deepEqual([...app.selected], [1002]);
  click(app, 'student', 2);
  assert.equal(app.cursor, 2);
  assert.deepEqual([...app.selected], [1002]);
  click(app, 'key', '+');
  assert.ok(app.pending);
  app.mouse({ x: 3, y: 8, action: 'click' });
  assert.equal(app.classIndex, 0);
  assert.equal(app.store.records.length, 0);
  click(app, 'cancel');
  assert.equal(app.pending, null);
  click(app, 'key', '3');
  click(app, 'confirm');
  assert.equal(app.students[1].scores.语文, 3);
  assert.equal(app.store.records.length, 1);
});

test('sidebar, narrow toolbar, custom modal and busy clicks', () => {
  const app = new App(new DemoStore());
  click(app, 'class', 1);
  assert.equal(app.classIndex, 1);
  click(app, 'subject', 2);
  assert.equal(app.subjectIndex, 2);
  click(app, 'key', 'c', 80, 24);
  assert.equal(app.classIndex, 0);
  click(app, 'key', 'tab', 80, 24);
  assert.equal(app.subjectIndex, 0);
  click(app, 'key', 's', 80, 24);
  app.handle('2');
  click(app, 'continue', undefined, 80, 24);
  assert.equal(app.pending.delta, 2);
  click(app, 'cancel', undefined, 80, 24);
  app.busy = true;
  click(app, 'key', '+', 80, 24);
  assert.equal(app.pending, null);
});

test('wheel scrolls students and history, modal blocks wheel, resize clears hits', () => {
  const app = new App(new DemoStore());
  app.render(80, 24);
  app.mouse({ x: 10, y: 10, action: 'down' });
  assert.equal(app.cursor, 3);
  app.handle('+');
  app.render(80, 24);
  app.mouse({ x: 10, y: 10, action: 'down' });
  assert.equal(app.cursor, 3);
  app.handle('n');
  for (let i = 0; i < 20; i++) app.store.apply(app.className, app.subject, new Set([1001]), 1);
  app.handle('h');
  app.render(80, 24);
  app.mouse({ x: 10, y: 10, action: 'down' });
  assert.equal(app.historyOffset, 3);
  app.render(50, 15);
  assert.equal(app.hits.length, 0);
  app.mouse({ x: 10, y: 10, action: 'click' });
  assert.equal(app.pending, null);
});

test('bracketed paste handles fragmented delimiters and isolates mouse-like content', () => {
  const source = new PassThrough(), events = [], pastes = [];
  const input = mouseInput(source, e => events.push(e), text => pastes.push(text));
  let keys = '';
  input.keyboard.on('data', data => { keys += data; });
  source.write('\x1b[2'); source.write('00~https://tea.5gzhike.com/?uid=7&sessionid=test');
  source.write('\ny\x1b[<0;1;1M\x1b[20'); source.write('1~');
  assert.deepEqual(pastes, ['https://tea.5gzhike.com/?uid=7&sessionid=test\ny\x1b[<0;1;1M']);
  assert.equal(keys, '');
  assert.equal(events.length, 0);
  source.write('j'); assert.equal(keys, 'j');
  input.close();
});
