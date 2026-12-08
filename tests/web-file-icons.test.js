'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');

const root = path.join(__dirname, '..');
const outfile = path.join(__dirname, `.file-icons-${process.pid}.cjs`);
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

function renderIcons() {
  buildSync({
    stdin: {
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { FileTypeIcon } from './web/icons';
        const icon = (name, props = {}) => renderToStaticMarkup(React.createElement(FileTypeIcon, { name, compact: true, ...props }));
        module.exports = {
          pdf: icon('讲义.pdf'),
          ppt: icon('课件.pptx'),
          word: icon('教案.docx'),
          excel: icon('成绩.xlsx'),
          image: icon('截图.png'),
          video: icon('课堂.mp4'),
          unknown: icon('附件.bin'),
          byExt: icon(undefined, { ext: 'pdf' }),
          normal: renderToStaticMarkup(React.createElement(FileTypeIcon, { name: '讲义.pdf' })),
          inline: icon('截图.png', { compact: false, inline: true }),
        };
      `,
      resolveDir: root,
      loader: 'tsx',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    outfile,
  });
  return require(outfile);
}

test('file type icons carry the matching colour class and a compact layout', () => {
  let markup;
  try {
    markup = renderIcons();
    assert.match(markup.pdf, /class="file-type-icon pdf compact"/);
    assert.match(markup.ppt, /class="file-type-icon ppt compact"/);
    assert.match(markup.word, /class="file-type-icon word compact"/);
    assert.match(markup.excel, /class="file-type-icon excel compact"/);
    assert.match(markup.image, /class="file-type-icon image compact"/);
    assert.match(markup.video, /class="file-type-icon video compact"/);
    assert.match(markup.unknown, /class="file-type-icon other compact"/);
    assert.match(markup.byExt, /class="file-type-icon pdf compact"/);
    assert.doesNotMatch(markup.normal, /compact/);
    assert.match(markup.inline, /class="file-type-icon image inline"/);
    for (const value of Object.values(markup)) assert.match(value, /<svg/);
  } finally {
    try { fs.unlinkSync(outfile); } catch {}
  }
});

test('file lists render the coloured icon next to the file name', () => {
  assert.match(read('web/upload-view.tsx'), /<FileTypeIcon compact name=\{str\(row\.name\)\}/);
  assert.match(read('web/upload-view.tsx'), /<FileTypeIcon compact name=\{str\(task\.fileName\)\}/);
  assert.match(read('web/assistant-view.tsx'), /<FileTypeIcon compact name=\{item\.name\} ext=\{item\.fileType\}/);
  assert.match(read('web/workbench.tsx'), /<FileTypeIcon compact name=\{file\(r\)\}/);
  assert.match(read('web/task-editor.tsx'), /<FileTypeIcon compact name=\{resource\.name\}/);
  assert.match(read('web/task-editor.tsx'), /<FileTypeIcon compact name=\{text\(item\.name \|\| item\.content \|\| item\.display_name\)\}/);
  assert.match(read('web/classroom-view.tsx'), /<FileTypeIcon inline name=\{file\.name\}/);
  assert.match(read('web/desktop-ui.tsx'), /<FileTypeIcon inline name=\{deck\.name\}/);
  assert.match(read('web/tool-bubble.tsx'), /<FileTypeIcon inline name=\{file\.name\}/);
  assert.match(read('web/readable.tsx'), /<FileTypeIcon inline name=\{chip\.file\}/);
  assert.match(read('web/handout-results-view.tsx'), /<FileTypeIcon compact name=\{item\.path\} ext=\{item\.kind\}/);
});

test('file type colours are defined for light and dark themes', () => {
  const css = read('web/app.css');
  assert.match(css, /\.file-type-icon\.compact \{/);
  assert.match(css, /\.file-type-icon\.inline \{/);
  for (const kind of ['ppt', 'pdf', 'word', 'excel', 'image', 'video']) {
    assert.match(css, new RegExp('\\.file-type-icon\\.' + kind + ' \\{ background:'));
  }
  assert.match(css, /:root\[data-theme="dark"\] \.file-type-icon\.pdf \{ color: #ff6b6e; \}/);
});
