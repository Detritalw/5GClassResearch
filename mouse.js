// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { PassThrough } = require('node:stream');
const { StringDecoder } = require('node:string_decoder');

const ENABLE_MOUSE = '\x1b[?1000h\x1b[?1006h';
const DISABLE_MOUSE = '\x1b[?1000l\x1b[?1006l';

// Remove mouse reports before readline sees their printable digits and letters.
function mouseInput(input, onMouse) {
  const keyboard = new PassThrough();
  const decoder = new StringDecoder('utf8');
  let buffer = '', timer;
  const flush = () => {
    if (buffer) keyboard.write(buffer);
    buffer = '';
  };
  const onData = chunk => {
    clearTimeout(timer);
    buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    while (buffer) {
      const start = buffer.indexOf('\x1b');
      if (start < 0) { flush(); break; }
      if (start > 0) { keyboard.write(buffer.slice(0, start)); buffer = buffer.slice(start); }
      const match = /^\x1b\[<(\d{1,4});(\d{1,5});(\d{1,5})([Mm])/.exec(buffer);
      if (match) {
        buffer = buffer.slice(match[0].length);
        const code = Number(match[1]);
        if (match[4] === 'M' && !(code & 32)) {
          if (code === 0 || code === 64 || code === 65) onMouse({ x: Number(match[2]) - 1, y: Number(match[3]) - 1, action: code === 0 ? 'click' : code === 64 ? 'up' : 'down' });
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

module.exports = { mouseInput, ENABLE_MOUSE, DISABLE_MOUSE };
