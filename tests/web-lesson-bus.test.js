'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { transformSync } = require('esbuild');

function loadTs(file) {
  const code = transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs', target: 'es2022' }).code;
  const module = { exports: {} };
  new Function('module', 'exports', 'require', code)(module, module.exports, require);
  return module.exports;
}

const bus = loadTs(path.join(__dirname, '../web/lesson-bus.ts'));

test('changesLesson identifies write operations that alter classroom state', () => {
  assert.equal(bus.changesLesson('classroom/end'), true);
  assert.equal(bus.changesLesson('classroom/start'), true);
  assert.equal(bus.changesLesson('classroom/tool-start'), true);
  assert.equal(bus.changesLesson('classroom/tool-end'), true);
  assert.equal(bus.changesLesson('classroom/send'), true);
  assert.equal(bus.changesLesson('auth/select'), true);
  assert.equal(bus.changesLesson('auth/leave'), true);

  // Read-only or non-lesson endpoints should not trigger a full lesson refresh
  assert.equal(bus.changesLesson('classroom/tool-poll'), false);
  assert.equal(bus.changesLesson('classroom/students'), false);
  assert.equal(bus.changesLesson('classroom/draw-save'), false);
  assert.equal(bus.changesLesson('auth/scan-poll'), false);
  assert.equal(bus.changesLesson('workbench/handouts'), false);
});
