'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { toolbarBounds, inkBounds } = require('../desktop/toolbar-layout');

function screenAt(width, height, scale = 1) {
  return {
    screenToDipPoint: point => ({ x: point.x / scale, y: point.y / scale }),
    getDisplayNearestPoint: () => ({ bounds:{ x:0, y:0, width, height }, scaleFactor:scale }),
  };
}

test('toolbar stays inside 1080p, 4K and scaled displays without covering the slide center', () => {
  for (const [width, height, scale] of [[1920,1080,1],[1920,1080,1.5],[3840,2160,1],[3840,2160,1.5]]) {
    const slide = { active:true, x:0, y:0, width, height };
    const compact = toolbarBounds(slide, screenAt(width / scale, height / scale, scale));
    assert.ok(compact.width <= width / scale - 24);
    assert.ok(compact.y + compact.height <= height / scale);
    assert.ok(compact.height <= 112);
    assert.equal(compact.height, 74, 'compact toolbar only covers the icon dock');
    assert.ok(compact.y >= height / scale / 2, 'compact toolbar starts below the slide midpoint');
    const details = toolbarBounds(slide, screenAt(width / scale, height / scale, scale), { detailsOpen:true });
    assert.ok(details.height <= 340);
    assert.ok(details.width <= width / scale - 24);
    assert.equal(details.width, 780, 'expanded toolbar only needs the bubble width');
    assert.ok(details.y + details.height <= height / scale);
    assert.ok(details.height >= compact.height);
    assert.ok(details.y >= height / scale / 2, 'details start below the slide midpoint');
    const collapsed = toolbarBounds(slide, screenAt(width / scale, height / scale, scale), { collapsed:true });
    assert.equal(collapsed.width, 96, 'collapsed toolbar only covers the expand button');
    assert.equal(collapsed.height, 74);
  }
});

test('toolbar follows the presentation monitor in a mixed-DPI dual-screen setup', () => {
  const screen = {
    screenToDipPoint: point => ({ x: 1280 + point.x / 1.5, y: point.y / 1.5 }),
    getDisplayNearestPoint: dip => dip.x > 1280
      ? { bounds:{ x:1280, y:0, width:2560, height:1440 }, scaleFactor:1.5 }
      : { bounds:{ x:0, y:0, width:1920, height:1080 }, scaleFactor:1 },
  };
  const bounds = toolbarBounds({ active:true, x:1920, y:0, width:3840, height:2160 }, screen, { detailsOpen:true });
  assert.ok(bounds.x >= 1280);
  assert.ok(bounds.y >= 500);
  assert.ok(bounds.x + bounds.width <= 3840);
  assert.ok(bounds.y + bounds.height <= 1440);
});

test('toolbar returns no bounds after the slideshow ends', () => {
  assert.equal(toolbarBounds({ active:false }, screenAt(1920,1080)), null);
  assert.equal(inkBounds({ active:false }, screenAt(1920,1080)), null);
});

test('annotation overlay covers the slide rectangle in DIP coordinates', () => {
  const scaled = inkBounds({ active:true, x:1920, y:0, width:3840, height:2160 }, screenAt(5760,2160,1.5));
  assert.deepEqual(scaled, { x:1280, y:0, width:2560, height:1440 });
  const native = inkBounds({ active:true, x:0, y:0, width:1920, height:1080 }, screenAt(1920,1080));
  assert.deepEqual(native, { x:0, y:0, width:1920, height:1080 });
});

test('PPT slideshow watcher passes app name to Get-SlidePage and main.js syncs ink:state to overlay', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const watcher = fs.readFileSync(path.join(__dirname, '../desktop/watch-slideshow.ps1'), 'utf8');
  assert.match(watcher, /Get-SlidePage\s+\$best\.app/);
  const main = fs.readFileSync(path.join(__dirname, '../desktop/main.js'), 'utf8');
  assert.match(main, /overlay\.webContents\.send\('ink:state'/);
  const liquid = fs.readFileSync(path.join(__dirname, '../web/liquid.ts'), 'utf8');
  assert.match(liquid, /\.toolbar-actions/);
});
