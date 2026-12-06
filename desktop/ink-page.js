'use strict';
function createInkPageTracker() {
  let page = 1, source = 'unknown', observed = 0;
  const valid = value => Number.isSafeInteger(value) && value > 0;
  return {
    observe(value) {
      const next = Number(value);
      if (valid(next) && (source !== 'manual' || next !== observed)) { page = next; source = 'auto'; }
      if (valid(next)) observed = next;
      return this.state();
    },
    manual(value) { const next = Number(value); if (!valid(next)) throw new Error('批注页码无效'); page = next; source = 'manual'; return this.state(); },
    reset() { page = 1; source = 'unknown'; observed = 0; },
    state() { return { page, pageSource: source }; },
  };
}
module.exports = { createInkPageTracker };
