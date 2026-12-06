'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createInkPageTracker } = require('../desktop/ink-page');
test('unknown and manual page fallback resists stale observations and returns to auto on change', () => {
  const pages = createInkPageTracker();
  assert.deepEqual(pages.state(), { page: 1, pageSource: 'unknown' });
  assert.deepEqual(pages.observe(4), { page: 4, pageSource: 'auto' });
  assert.deepEqual(pages.manual(6), { page: 6, pageSource: 'manual' });
  assert.deepEqual(pages.observe(4), { page: 6, pageSource: 'manual' });
  assert.deepEqual(pages.observe(0), { page: 6, pageSource: 'manual' });
  assert.deepEqual(pages.observe(5), { page: 5, pageSource: 'auto' });
  assert.throws(() => pages.manual(0)); pages.reset(); assert.equal(pages.state().pageSource, 'unknown');
});
