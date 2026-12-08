// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

// JSON-lines protocol shared by the Electron parent and the Windows native
// helper. All stroke points crossing this boundary are normalized to 0..1.
const MAX_POINTS = 20000;
const DEFAULT_COLOR = '#e23b3b';
const DEFAULT_WIDTH = 5;
const clamp = value => Math.min(1, Math.max(0, value));

function normalizePoint(value, size) {
  if (!value || typeof value !== 'object') return null;
  let x = Number(value.x), y = Number(value.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const width = Number(size?.width), height = Number(size?.height);
  if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
    x /= width;
    y /= height;
  }
  return { x: clamp(x), y: clamp(y) };
}

function normalizeStroke(message) {
  if (!message || typeof message !== 'object') return null;
  const page = Number(message.page);
  if (!Number.isSafeInteger(page) || page < 1) return null;
  const points = Array.isArray(message.points)
    ? message.points.slice(0, MAX_POINTS).map(point => normalizePoint(point, message.size)).filter(Boolean)
    : [];
  if (!points.length) return null;
  const id = Number(message.id);
  const width = Number(message.width);
  const color = typeof message.color === 'string' && /^#[0-9a-f]{6}$/i.test(message.color) ? message.color : DEFAULT_COLOR;
  return {
    page,
    id: Number.isSafeInteger(id) && id > 0 ? id : null,
    color,
    width: Number.isFinite(width) ? Math.min(20, Math.max(1, width)) : DEFAULT_WIDTH,
    points,
  };
}

function normalizeErase(message) {
  if (!message || typeof message !== 'object') return null;
  const page = Number(message.page);
  if (!Number.isSafeInteger(page) || page < 1) return null;
  const ids = Array.isArray(message.ids)
    ? [...new Set(message.ids.map(Number).filter(id => Number.isSafeInteger(id) && id !== 0))]
    : [];
  return ids.length ? { page, ids } : null;
}

const command = (type, payload = {}) => JSON.stringify({ type, ...payload }) + '\n';

const activeCommand = active => command('active', { active: active === true });
const pageCommand = page => {
  const value = Number(page);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('批注页码无效');
  return command('page', { page: value });
};
const configCommand = ({ color, width, erasing } = {}) => command('config', {
  ...(typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? { color } : {}),
  ...(Number.isFinite(Number(width)) ? { width: Math.min(20, Math.max(1, Number(width))) } : {}),
  ...(typeof erasing === 'boolean' ? { erasing } : {}),
});
const renderCommand = (page, strokes) => {
  const target = Number(page);
  if (!Number.isSafeInteger(target) || target < 1) throw new Error('批注页码无效');
  const list = Array.isArray(strokes) ? strokes.map((stroke, index) => {
    const points = Array.isArray(stroke?.points) ? stroke.points.map(point => normalizePoint(point)).filter(Boolean) : [];
    if (!points.length) return null;
    return {
      // Render ids are page-local positions, not model ids. Model ids are
      // reassigned whenever a save round-trip deserializes the page, while the
      // helper keeps its last render ids until the next render.
      id: -(index + 1),
      color: typeof stroke.color === 'string' && /^#[0-9a-f]{6}$/i.test(stroke.color) ? stroke.color : DEFAULT_COLOR,
      width: Number.isFinite(Number(stroke.width)) ? Math.min(20, Math.max(1, Number(stroke.width))) : DEFAULT_WIDTH,
      points,
    };
  }).filter(Boolean) : [];
  return command('render', { page: target, strokes: list });
};
const undoCommand = () => command('undo');
const clearCommand = page => {
  const value = Number(page);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('批注页码无效');
  return command('clear', { page: value });
};
const quitCommand = () => command('quit');

function parseMessage(line) {
  if (typeof line !== 'string' || !line.trim()) return null;
  let message;
  try { message = JSON.parse(line); } catch { return null; }
  if (!message || typeof message !== 'object' || typeof message.type !== 'string') return null;
  if (message.type === 'stroke') {
    const stroke = normalizeStroke(message);
    return stroke ? { type: 'stroke', ...stroke } : null;
  }
  if (message.type === 'erase') {
    const erase = normalizeErase(message);
    return erase ? { type: 'erase', ...erase } : null;
  }
  if (!['ready', 'heartbeat', 'error', 'closed'].includes(message.type)) return null;
  return message;
}

function createLineDecoder(onMessage, onError) {
  let buffer = '';
  return {
    push(chunk) {
      buffer += String(chunk);
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        const message = parseMessage(line);
        if (message) onMessage(message);
        else if (onError) onError(new Error('无法解析原生批注消息'));
      }
      if (buffer.length > 1024 * 1024) { buffer = ''; if (onError) onError(new Error('原生批注消息过长')); }
    },
    flush() {
      if (!buffer.trim()) return;
      const line = buffer; buffer = '';
      const message = parseMessage(line);
      if (message) onMessage(message);
      else if (onError) onError(new Error('无法解析原生批注消息'));
    },
  };
}

module.exports = {
  MAX_POINTS, DEFAULT_COLOR, DEFAULT_WIDTH,
  normalizePoint, normalizeStroke, normalizeErase, parseMessage, createLineDecoder,
  activeCommand, pageCommand, configCommand, renderCommand, undoCommand, clearCommand, quitCommand,
};
