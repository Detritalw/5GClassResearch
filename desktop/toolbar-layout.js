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
  const available = Math.max(1, area.width - horizontalInset * 2);
  const width = Math.min(available, collapsed ? 96 : detailsOpen ? 780 : 690);
  const perRow = Math.max(1, Math.floor((width - 28 + 6) / 58));
  const rows = collapsed ? 1 : Math.max(1, Math.ceil(11 / perRow));
  const dockHeight = rows * 50 + (rows - 1) * 6 + 24;
  const maxHeight = !collapsed && detailsOpen
    ? Math.max(1, area.height - bottomInset * 2)
    : Math.max(Math.min(58, area.height), Math.round(area.height / 3));
  const desiredHeight = !collapsed && detailsOpen ? Math.max(dockHeight, 340) : dockHeight;
  const height = Math.min(maxHeight, desiredHeight);
  return {
    x: area.x + Math.floor((area.width - width) / 2),
    y: area.y + area.height - height - bottomInset,
    width,
    height,
  };
}

function inkBounds(slide, screen) {
  if (!slide?.active) return null;
  const convert = typeof screen.screenToDipPoint === 'function';
  const topLeft = convert ? screen.screenToDipPoint({ x: slide.x, y: slide.y }) : { x: slide.x, y: slide.y };
  const bottomRight = convert ? screen.screenToDipPoint({ x: slide.x + slide.width, y: slide.y + slide.height }) : { x: slide.x + slide.width, y: slide.y + slide.height };
  return {
    x: Math.round(topLeft.x),
    y: Math.round(topLeft.y),
    width: Math.max(1, Math.round(bottomRight.x - topLeft.x)),
    height: Math.max(1, Math.round(bottomRight.y - topLeft.y)),
  };
}

module.exports = { toolbarBounds, inkBounds };
