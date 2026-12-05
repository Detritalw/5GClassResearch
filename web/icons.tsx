import type { ComponentType } from 'react';
import { Warning16Regular } from '@fluentui/react-icons/svg/warning';
import { ChevronUp16Regular, ChevronUp24Regular, ChevronUp32Regular } from '@fluentui/react-icons/svg/chevron-up';
import { ChevronDown16Regular, ChevronDown24Regular, ChevronDown32Regular } from '@fluentui/react-icons/svg/chevron-down';
import { ChevronLeft16Regular, ChevronLeft20Regular } from '@fluentui/react-icons/svg/chevron-left';
import { ChevronRight16Regular, ChevronRight20Regular } from '@fluentui/react-icons/svg/chevron-right';
import { Dismiss16Regular, Dismiss20Regular } from '@fluentui/react-icons/svg/dismiss';
import { HandRight20Regular, HandRight20Filled, HandRight24Regular } from '@fluentui/react-icons/svg/hand-right';
import { Star20Regular, Star20Filled } from '@fluentui/react-icons/svg/star';
import { Flash20Regular, Flash20Filled, Flash24Regular } from '@fluentui/react-icons/svg/flash';
import { ClipboardTask20Regular, ClipboardTask20Filled } from '@fluentui/react-icons/svg/clipboard-task';
import { Camera20Regular, Camera20Filled } from '@fluentui/react-icons/svg/camera';
import { Grid20Regular, Grid24Regular } from '@fluentui/react-icons/svg/grid';
import { Checkmark20Regular } from '@fluentui/react-icons/svg/checkmark';
import { People24Regular } from '@fluentui/react-icons/svg/people';
import { Trophy24Regular } from '@fluentui/react-icons/svg/trophy';
import { Sparkle24Regular } from '@fluentui/react-icons/svg/sparkle';
import { DataBarVertical24Regular } from '@fluentui/react-icons/svg/data-bar-vertical';
import { Power20Regular } from '@fluentui/react-icons/svg/power';
import { Pen20Regular, Pen20Filled } from '@fluentui/react-icons/svg/pen';
import { Eraser20Regular, Eraser20Filled } from '@fluentui/react-icons/svg/eraser';
import { ArrowUndo20Regular } from '@fluentui/react-icons/svg/arrow-undo';
import { Delete20Regular } from '@fluentui/react-icons/svg/delete';
import { MoreHorizontal20Regular, MoreHorizontal20Filled } from '@fluentui/react-icons/svg/more-horizontal';
import { FullScreenMaximize20Regular } from '@fluentui/react-icons/svg/full-screen-maximize';
import { Add20Regular } from '@fluentui/react-icons/svg/add';
import { Subtract20Regular } from '@fluentui/react-icons/svg/subtract';

export type IconName =
  | 'roll' | 'race' | 'quick' | 'photo' | 'score' | 'more' | 'ink'
  | 'eraser' | 'undo' | 'clear' | 'close' | 'up' | 'down' | 'left' | 'right'
  | 'users' | 'chart' | 'trophy' | 'grid' | 'spark' | 'power' | 'alert' | 'check'
  | 'camera' | 'fullscreen' | 'add' | 'subtract';

export type IconSize = 16 | 20 | 24 | 32;

type FluentIconComponent = ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
type IconVariants = { regular: FluentIconComponent; filled?: FluentIconComponent };
type IconSet = Record<IconName, Partial<Record<IconSize, IconVariants>>>;

const icons: IconSet = {
  roll: { 20: { regular: HandRight20Regular, filled: HandRight20Filled }, 24: { regular: HandRight24Regular } },
  race: { 20: { regular: Flash20Regular, filled: Flash20Filled }, 24: { regular: Flash24Regular } },
  quick: { 20: { regular: ClipboardTask20Regular, filled: ClipboardTask20Filled } },
  photo: { 20: { regular: Camera20Regular, filled: Camera20Filled } },
  score: { 20: { regular: Star20Regular, filled: Star20Filled } },
  more: { 20: { regular: MoreHorizontal20Regular, filled: MoreHorizontal20Filled } },
  ink: { 20: { regular: Pen20Regular, filled: Pen20Filled } },
  eraser: { 20: { regular: Eraser20Regular, filled: Eraser20Filled } },
  undo: { 20: { regular: ArrowUndo20Regular } },
  clear: { 20: { regular: Delete20Regular } },
  close: { 16: { regular: Dismiss16Regular }, 20: { regular: Dismiss20Regular } },
  up: { 16: { regular: ChevronUp16Regular }, 24: { regular: ChevronUp24Regular }, 32: { regular: ChevronUp32Regular } },
  down: { 16: { regular: ChevronDown16Regular }, 24: { regular: ChevronDown24Regular }, 32: { regular: ChevronDown32Regular } },
  left: { 16: { regular: ChevronLeft16Regular }, 20: { regular: ChevronLeft20Regular } },
  right: { 16: { regular: ChevronRight16Regular }, 20: { regular: ChevronRight20Regular } },
  users: { 24: { regular: People24Regular } },
  chart: { 24: { regular: DataBarVertical24Regular } },
  trophy: { 24: { regular: Trophy24Regular } },
  grid: { 20: { regular: Grid20Regular }, 24: { regular: Grid24Regular } },
  spark: { 24: { regular: Sparkle24Regular } },
  power: { 20: { regular: Power20Regular } },
  alert: { 16: { regular: Warning16Regular } },
  check: { 20: { regular: Checkmark20Regular } },
  camera: { 20: { regular: Camera20Regular, filled: Camera20Filled } },
  fullscreen: { 20: { regular: FullScreenMaximize20Regular } },
  add: { 20: { regular: Add20Regular } },
  subtract: { 20: { regular: Subtract20Regular } },
};

export function Icon({ name, size = 20, filled = false, className = 'ic' }: { name: IconName; size?: IconSize; filled?: boolean; className?: string }) {
  const variants = icons[name][size] ?? icons[name][20];
  const Component = (filled ? variants?.filled : undefined) ?? variants?.regular;
  if (!Component) return null;
  return <Component className={className} aria-hidden="true" />;
}