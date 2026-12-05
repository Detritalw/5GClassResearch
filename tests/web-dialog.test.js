'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('web UI uses the in-app dialog helper instead of native confirm/prompt/alert', () => {
  const files = fs.readdirSync(path.join(__dirname, '../web')).filter(name => name.endsWith('.tsx'));
  for (const name of files) {
    const source = fs.readFileSync(path.join(__dirname, '../web', name), 'utf8');
    assert.doesNotMatch(source, /\bwindow\.(confirm|prompt|alert)\s*\(/, name);
    assert.doesNotMatch(source, /(?<![A-Za-z])confirm\s*\(/, name);
    assert.doesNotMatch(source, /(?<![A-Za-z])prompt\s*\(/, name);
    assert.doesNotMatch(source, /(?<![A-Za-z])alert\s*\(/, name);
  }
});