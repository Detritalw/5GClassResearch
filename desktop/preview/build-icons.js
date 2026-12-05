'use strict';
/* 从 @fluentui/svg-icons 生成验收台的内联 sprite。
 * 只复制需要的定尺寸 SVG，路径保持 fill 继承，颜色由 .ic 的 currentColor 控制。
 * SPDX-License-Identifier: GPL-3.0-or-later */

const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const ICONS = [
  // 16px：标题栏、状态栏、按钮、紧凑列表
  ['sound', 'speaker_2', 16],
  ['mute', 'speaker_mute', 16],
  ['min', 'subtract', 16],
  ['max', 'square', 16],
  ['close', 'dismiss', 16],
  ['qr', 'qr_code', 20],
  ['refresh', 'arrow_clockwise', 16],
  ['download', 'arrow_download', 16],
  ['play', 'play', 16],
  ['stop', 'stop', 16],
  ['left', 'chevron_left', 16],
  ['right', 'chevron_right', 16],
  ['up', 'chevron_up', 16],
  ['down', 'chevron_down', 16],
  ['check', 'checkmark', 16],
  ['alert', 'warning', 16],
  ['lock', 'lock_closed', 16],
  ['user', 'person', 16],
  ['users', 'people', 16],
  ['star', 'star', 16],
  ['camera', 'camera', 16],
  ['bolt', 'flash', 16],
  ['hand', 'hand_right', 16],
  ['clock', 'clock', 16],
  ['chart', 'data_bar_vertical', 16],
  ['grid', 'grid', 16],
  ['book', 'book', 16],
  ['film', 'filmstrip', 16],
  ['wifi', 'wifi_3', 20],
  ['wifioff', 'wifi_off', 20],
  ['monitor', 'desktop', 16],
  ['monitors', 'dual_screen', 20],
  ['settings', 'settings', 16],
  ['search', 'search', 16],
  ['export', 'arrow_export_up', 16],
  ['copy', 'copy', 16],
  ['trash', 'delete', 16],
  ['power', 'power', 20],
  ['more', 'more_horizontal', 16],
  ['spark', 'sparkle', 16],
  ['clipboard-task', 'clipboard_task', 16],
  ['pen', 'pen', 16],
  ['shield', 'shield_checkmark', 16],
  ['doc', 'document', 16],
  ['ext', 'open', 16],
  ['send', 'send', 16],
  ['layers', 'layer_diagonal', 16],
  ['trophy', 'trophy', 16],
  ['board-games', 'board_games', 20],
  ['shuffle', 'arrow_shuffle', 16],
  // 20px：面板/模态标题、大屏浮动条、全屏
  ['max-20', 'full_screen_maximize', 20],
  ['check-20', 'checkmark', 20],
  ['alert-20', 'warning', 20],
  ['user-20', 'person', 20],
  ['monitor-20', 'desktop', 20],
  ['settings-20', 'settings', 20],
  ['shield-20', 'shield_checkmark', 20],
  ['doc-20', 'document', 20],
  ['book-20', 'book', 20],
  ['chart-20', 'data_bar_vertical', 20],
  ['hand-20', 'hand_right', 20],
  ['bolt-20', 'flash', 20],
  ['clipboard-task-20', 'clipboard_task', 20],
  ['camera-20', 'camera', 20],
  ['star-20', 'star', 20],
  ['more-20', 'more_horizontal', 20],
  ['grid-20', 'grid', 20],
  // 32px：大侧翻页
  ['left-32', 'chevron_left', 32],
  ['right-32', 'chevron_right', 32],
];

const root = join(__dirname, '..', '..');
const iconDir = join(root, 'node_modules', '@fluentui', 'svg-icons', 'icons');
const htmlPath = join(__dirname, 'index.html');
const start = '<!-- fluent-icons:start -->';
const end = '<!-- fluent-icons:end -->';

const symbols = ICONS.map(([id, name, size]) => {
  const file = join(iconDir, `${name}_${size}_regular.svg`);
  const source = readFileSync(file, 'utf8');
  const viewBox = /viewBox="([^"]+)"/.exec(source)?.[1];
  if (!viewBox) throw new Error(`Missing viewBox: ${file}`);
  const inner = source.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').trim();
  return `<symbol id="i-${id}" viewBox="${viewBox}">${inner}</symbol>`;
}).join('\n');

const sprite = `${start}\n<svg class="sprite" aria-hidden="true" focusable="false"><defs>\n${symbols}\n</defs></svg>\n${end}`;
const html = readFileSync(htmlPath, 'utf8');
const pattern = new RegExp(`${start}[\\s\\S]*?${end}`);
if (!pattern.test(html)) throw new Error('index.html is missing fluent-icons markers');
writeFileSync(htmlPath, html.replace(pattern, sprite));
process.stdout.write(`Generated ${ICONS.length} Fluent symbols in desktop/preview/index.html\n`);