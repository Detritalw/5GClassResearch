// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { PassThrough } = require('node:stream');
const { StringDecoder } = require('node:string_decoder');

const ENABLE_MOUSE = '\x1b[?1000h\x1b[?1006h';
const ENABLE_PASTE = '\x1b[?2004h';
const DISABLE_PASTE = '\x1b[?2004l';
const DISABLE_MOUSE = '\x1b[?1000l\x1b[?1006l';

// Remove mouse reports before readline sees their printable digits and letters.
function mouseInput(input, onMouse, onPaste) {
  const keyboard = new PassThrough();
  const decoder = new StringDecoder('utf8');
  let buffer = '', timer, pasting = false, pasted = '', pressedButton = null;
  const flush = () => {
    if (buffer) keyboard.write(buffer);
    buffer = '';
  };
  const onData = chunk => {
    clearTimeout(timer);
    buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    while (buffer) {
      if (pasting) {
        const end = buffer.indexOf('\x1b[201~');
        if (end < 0) {
          // Keep a possible split end delimiter for the next input chunk.
          const take = Math.max(0, buffer.length - 5);
          pasted = (pasted + buffer.slice(0, take)).slice(0, 8192);
          buffer = buffer.slice(take);
          break;
        }
        pasted = (pasted + buffer.slice(0, end)).slice(0, 8192);
        buffer = buffer.slice(end + 6);
        pasting = false;
        if (onPaste) onPaste(pasted);
        pasted = '';
        continue;
      }
      if (buffer.startsWith('\x1b[200~')) {
        buffer = buffer.slice(6);
        pasting = true;
        continue;
      }
      if ('\x1b[200~'.startsWith(buffer) && buffer.length > 2) {
        timer = setTimeout(flush, 250);
        break;
      }
      const start = buffer.indexOf('\x1b');
      if (start < 0) { flush(); break; }
      if (start > 0) { keyboard.write(buffer.slice(0, start)); buffer = buffer.slice(start); }
      const match = /^\x1b\[<(\d{1,4});(\d{1,5});(\d{1,5})([Mm])/.exec(buffer);
      if (match) {
        buffer = buffer.slice(match[0].length);
        const code = Number(match[1]);
        const x = Number(match[2]) - 1, y = Number(match[3]) - 1;
        if (match[4] === 'M' && code & 32) {
          if (pressedButton !== null) onMouse({ x, y, action: 'move', button: pressedButton });
        } else if (match[4] === 'M') {
          if (code === 0) { pressedButton = 0; onMouse({ x, y, action: 'click' }); }
          else if (code === 64 || code === 65) onMouse({ x, y, action: code === 64 ? 'up' : 'down' });
        } else if (pressedButton !== null && (code & 3) === pressedButton) {
          pressedButton = null;
          onMouse({ x, y, action: 'up' });
        }
        continue;
      }
      if (/^\x1b(?:\[(?:<(?:\d{0,4}(?:;\d{0,5}){0,2})?)?)?$/.test(buffer)) {
        timer = setTimeout(() => {
          if (buffer.startsWith('\x1b[<')) buffer = '';
          else flush();
        }, 250);
        break;
      }
      keyboard.write(buffer[0]);
      buffer = buffer.slice(1);
    }
  };
  input.on('data', onData);
  return {
    keyboard,
    close() {
      clearTimeout(timer);
      input.removeListener('data', onData);
      keyboard.end();
      buffer = '';
    },
  };
}

module.exports = { mouseInput, ENABLE_MOUSE, DISABLE_MOUSE, ENABLE_PASTE, DISABLE_PASTE };
