// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Three-way merge for the school draw_data snapshot. The server replaces a page
// with the client snapshot, so a save must preserve strokes added by other
// clients while applying this client's additions and deletions.
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const PAGE = /^page_[0-9]+$/;
const rows = value => Array.isArray(value) ? value : [];

function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, normalize(value[key])]));
  return value;
}
const signature = value => JSON.stringify(normalize(value));
const equal = (left, right) => signature(left) === signature(right);

function mergeDrawData(base, next, current) {
  const b = isObject(base) ? base : {};
  const n = isObject(next) ? next : {};
  const c = isObject(current) ? current : {};
  const pages = [...new Set([...Object.keys(b), ...Object.keys(n), ...Object.keys(c)].filter(key => PAGE.test(key)))]
    .sort((left, right) => Number(left.slice(5)) - Number(right.slice(5)));
  const merged = {};
  for (const page of pages) {
    const basePage = rows(b[page]);
    const nextPage = rows(n[page]);
    const currentPage = rows(c[page]);
    const removed = basePage.filter(stroke => !nextPage.some(item => equal(item, stroke)));
    const added = nextPage.filter(stroke => !basePage.some(item => equal(item, stroke)));
    const result = currentPage.filter(stroke => !removed.some(item => equal(item, stroke)));
    for (const stroke of added) if (!result.some(item => equal(item, stroke))) result.push(stroke);
    if (result.length || page in n || page in b) merged[page] = result;
  }
  return merged;
}

module.exports = { mergeDrawData, equal, signature };