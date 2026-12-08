'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const toolbar = fs.readFileSync(path.join(__dirname, '../web/presentation-toolbar.tsx'), 'utf8');

test('the floating toolbar folds an ended interaction bubble away after a short delay', () => {
  assert.match(toolbar, /import \{[^}]*shouldDismissToolPanel[^}]*\} from '\.\/toolbar-model'/);
  assert.match(toolbar, /const before = current\.current\?\.active;/);
  assert.match(toolbar, /shouldDismissToolPanel\(openPanel, before, value\?\.active\)/);
  assert.match(toolbar, /dismissTimer\.current = setTimeout\(\(\) => \{/);
  assert.match(toolbar, /\}, 800\);/);
  assert.match(toolbar, /if \(restarting\.current \|\| panelRef\.current !== openPanel\) return;/);
  assert.match(toolbar, /if \(current\.current\?\.active\?\.kind === openPanel\) return;/);
  assert.match(toolbar, /setPanel\(null\);\s*setDetail\(null\);\s*if \(separate\) quiet\(bridge\(\)\?\.openToolbarDetails\(false\)\);/);
});

test('restarting a tool keeps its bubble open and unmount clears the timer', () => {
  assert.match(toolbar, /const restarting = useRef\(false\);/);
  assert.match(toolbar, /restarting\.current = true;/);
  assert.match(toolbar, /restarting\.current = false;/);
  assert.match(toolbar, /useEffect\(\(\) => \(\) => \{ if \(dismissTimer\.current\) clearTimeout\(dismissTimer\.current\); \}, \[\]\);/);
});
