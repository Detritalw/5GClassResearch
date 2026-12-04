// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

const findDisplay = (slide, screen) => {
  const point = { x: slide.x + slide.width / 2, y: slide.y + slide.height / 2 };
  const dip = typeof screen.screenToDipPoint === 'function' ? screen.screenToDipPoint(point) : point;
  return screen.getDisplayNearestPoint(dip);
};

function toolbarBounds(slide, screen, { collapsed = false, detailsOpen = false } = {}) {
  if (!slide?.active) return null;
  const display = findDisplay(slide, screen);
  const area = display.bounds;
  const horizontalInset = 12;
  const bottomInset = 8;
  const width = Math.max(Math.min(320, area.width), Math.min(area.width - horizontalInset * 2, 1450));
  const maxHeight = Math.max(Math.min(58, area.height), Math.round(area.height / 3));
  const desiredHeight = collapsed ? 58 : detailsOpen ? 340 : 112;
  const height = Math.min(maxHeight, desiredHeight);
  return {
    x: area.x + Math.floor((area.width - width) / 2),
    y: area.y + area.height - height - bottomInset,
    width,
    height,
  };
}

module.exports = { toolbarBounds };
