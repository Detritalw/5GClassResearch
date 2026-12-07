'use strict';
const { prepareInkWindow } = require('./ink-transition');

function usable(win) {
  return Boolean(win) && !win.isDestroyed() && !win.webContents.isLoading();
}

// Exit and classroom reset may destroy the annotation window. Prepare it first so the renderer
// can commit the stroke that is currently down; a failed flush cancels the destruction.
function createInkLifecycle({ ipcMain, getInk, isActive, onFailure, timeout = 3000 }) {
  const prepared = new WeakSet();
  let pending = null;
  let allowed = false;

  function flushInk() {
    const win = getInk();
    if (!usable(win) || prepared.has(win)) return Promise.resolve();
    if (!pending) {
      pending = prepareInkWindow(win, ipcMain, isActive(), timeout)
        .then(() => { prepared.add(win); })
        .finally(() => { pending = null; });
    }
    return pending;
  }

  function ready() {
    const win = getInk();
    return allowed || !usable(win) || prepared.has(win);
  }

  function guard(event, resume) {
    if (ready()) { allowed = true; return true; }
    event.preventDefault();
    const task = pending || flushInk();
    task.then(() => { allowed = true; resume(); }).catch(error => onFailure?.(error));
    return false;
  }

  return { flushInk, guard, ready, get allowed() { return allowed; } };
}

async function resetClassroomWithFlush({ abort, flushInk, clearMonitor, resetInk, resetNav, resetState, clearCache }) {
  abort?.();
  await flushInk();
  clearMonitor();
  resetInk();
  resetNav();
  resetState();
  await clearCache?.();
}

module.exports = { createInkLifecycle, resetClassroomWithFlush, usable };