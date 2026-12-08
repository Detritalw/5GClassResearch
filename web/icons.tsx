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
import { Cursor20Regular, Cursor20Filled } from '@fluentui/react-icons/svg/cursor';
import { Eraser20Regular, Eraser20Filled } from '@fluentui/react-icons/svg/eraser';
import { ArrowUndo20Regular } from '@fluentui/react-icons/svg/arrow-undo';
import { Delete20Regular } from '@fluentui/react-icons/svg/delete';
import { MoreHorizontal20Regular, MoreHorizontal20Filled } from '@fluentui/react-icons/svg/more-horizontal';
import { FullScreenMaximize20Regular } from '@fluentui/react-icons/svg/full-screen-maximize';
import { Add20Regular } from '@fluentui/react-icons/svg/add';
import { Subtract20Regular } from '@fluentui/react-icons/svg/subtract';
import { BookOpen20Regular, BookOpen24Regular } from '@fluentui/react-icons/svg/book-open';
import { People20Regular } from '@fluentui/react-icons/svg/people';
import { Settings20Regular } from '@fluentui/react-icons/svg/settings';
import { Person20Regular } from '@fluentui/react-icons/svg/person';
import { Play20Filled } from '@fluentui/react-icons/svg/play';
import { ArrowDownload20Regular } from '@fluentui/react-icons/svg/arrow-download';
import { Document20Regular, Document24Regular } from '@fluentui/react-icons/svg/document';
import { Clock20Regular } from '@fluentui/react-icons/svg/clock';
import { SignOut20Regular } from '@fluentui/react-icons/svg/sign-out';
import { Home20Regular, Home20Filled } from '@fluentui/react-icons/svg/home';
import { Apps20Regular, Apps20Filled } from '@fluentui/react-icons/svg/apps';
import { ArrowLeft20Regular } from '@fluentui/react-icons/svg/arrow-left';
import { ShieldCheckmark20Regular } from '@fluentui/react-icons/svg/shield-checkmark';
import { Open20Regular } from '@fluentui/react-icons/svg/open';
import { ArrowSync20Regular } from '@fluentui/react-icons/svg/arrow-sync';
import { Send20Regular, Send24Regular } from '@fluentui/react-icons/svg/send';
import { Stop20Regular } from '@fluentui/react-icons/svg/stop';
import { Presenter20Regular } from '@fluentui/react-icons/svg/presenter';
import { DataBarVertical20Regular } from '@fluentui/react-icons/svg/data-bar-vertical';
import { PersonAdd20Regular } from '@fluentui/react-icons/svg/person-add';
import { Mail24Regular } from '@fluentui/react-icons/svg/mail';
import { Video24Regular } from '@fluentui/react-icons/svg/video';
import { Ribbon24Regular } from '@fluentui/react-icons/svg/ribbon';
import { Star24Regular } from '@fluentui/react-icons/svg/star';
import { ClipboardTask24Regular } from '@fluentui/react-icons/svg/clipboard-task';
import { Settings24Regular } from '@fluentui/react-icons/svg/settings';
import { People24Filled } from '@fluentui/react-icons/svg/people';
import { WifiOff20Regular } from '@fluentui/react-icons/svg/wifi-off';
import { Globe20Regular } from '@fluentui/react-icons/svg/globe';
import { CalendarLtr20Regular } from '@fluentui/react-icons/svg/calendar-ltr';
import { QrCode20Regular, QrCode24Regular } from '@fluentui/react-icons/svg/qr-code';
import { Key20Regular, Key24Regular } from '@fluentui/react-icons/svg/key';
import { Search20Regular } from '@fluentui/react-icons/svg/search';
import { Edit20Regular } from '@fluentui/react-icons/svg/edit';
import { Share20Regular } from '@fluentui/react-icons/svg/share';
import { Print20Regular } from '@fluentui/react-icons/svg/print';
import { ZoomIn20Regular } from '@fluentui/react-icons/svg/zoom-in';
import { Attach20Regular } from '@fluentui/react-icons/svg/attach';
import { Folder20Regular, Folder24Regular } from '@fluentui/react-icons/svg/folder';
import { Save20Regular } from '@fluentui/react-icons/svg/save';
import { Eye20Regular } from '@fluentui/react-icons/svg/eye';
import { ArrowExport20Regular } from '@fluentui/react-icons/svg/arrow-export';
import { SlideText20Regular, SlideText24Regular } from '@fluentui/react-icons/svg/slide-text';
import { DocumentPdf20Regular, DocumentPdf24Regular } from '@fluentui/react-icons/svg/document-pdf';
import { DocumentText20Regular, DocumentText24Regular } from '@fluentui/react-icons/svg/document-text';
import { DocumentTable20Regular, DocumentTable24Regular } from '@fluentui/react-icons/svg/document-table';
import { Image20Regular, Image24Regular } from '@fluentui/react-icons/svg/image';
import { Video20Regular } from '@fluentui/react-icons/svg/video';

export type IconName =
  | 'mouse' | 'roll' | 'race' | 'quick' | 'photo' | 'score' | 'more' | 'ink'
  | 'eraser' | 'undo' | 'clear' | 'close' | 'up' | 'down' | 'left' | 'right'
  | 'users' | 'chart' | 'trophy' | 'grid' | 'spark' | 'power' | 'alert' | 'check'
  | 'camera' | 'fullscreen' | 'add' | 'subtract'
  | 'book' | 'settings' | 'person' | 'play' | 'download' | 'doc' | 'clock' | 'signout' | 'home' | 'apps' | 'back'
  | 'shield' | 'open' | 'sync' | 'send' | 'stop' | 'presenter' | 'personAdd' | 'mail' | 'video' | 'ribbon' | 'star'
  | 'task' | 'offline' | 'online' | 'calendar'
  | 'qr' | 'key' | 'search' | 'edit' | 'share' | 'print' | 'zoomIn' | 'attach' | 'folder' | 'save' | 'eye' | 'export' | 'slide' | 'image';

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
  mouse: { 20: { regular: Cursor20Regular, filled: Cursor20Filled } },
  ink: { 20: { regular: Pen20Regular, filled: Pen20Filled } },
  eraser: { 20: { regular: Eraser20Regular, filled: Eraser20Filled } },
  undo: { 20: { regular: ArrowUndo20Regular } },
  clear: { 20: { regular: Delete20Regular } },
  close: { 16: { regular: Dismiss16Regular }, 20: { regular: Dismiss20Regular } },
  up: { 16: { regular: ChevronUp16Regular }, 24: { regular: ChevronUp24Regular }, 32: { regular: ChevronUp32Regular } },
  down: { 16: { regular: ChevronDown16Regular }, 24: { regular: ChevronDown24Regular }, 32: { regular: ChevronDown32Regular } },
  left: { 16: { regular: ChevronLeft16Regular }, 20: { regular: ChevronLeft20Regular } },
  right: { 16: { regular: ChevronRight16Regular }, 20: { regular: ChevronRight20Regular } },
  users: { 20: { regular: People20Regular }, 24: { regular: People24Regular, filled: People24Filled } },
  chart: { 20: { regular: DataBarVertical20Regular }, 24: { regular: DataBarVertical24Regular } },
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
  book: { 20: { regular: BookOpen20Regular }, 24: { regular: BookOpen24Regular } },
  settings: { 20: { regular: Settings20Regular }, 24: { regular: Settings24Regular } },
  person: { 20: { regular: Person20Regular } },
  play: { 20: { regular: Play20Filled } },
  download: { 20: { regular: ArrowDownload20Regular } },
  doc: { 20: { regular: Document20Regular }, 24: { regular: Document24Regular } },
  clock: { 20: { regular: Clock20Regular } },
  signout: { 20: { regular: SignOut20Regular } },
  home: { 20: { regular: Home20Regular, filled: Home20Filled } },
  apps: { 20: { regular: Apps20Regular, filled: Apps20Filled } },
  back: { 20: { regular: ArrowLeft20Regular } },
  shield: { 20: { regular: ShieldCheckmark20Regular } },
  open: { 20: { regular: Open20Regular } },
  sync: { 20: { regular: ArrowSync20Regular } },
  send: { 20: { regular: Send20Regular }, 24: { regular: Send24Regular } },
  stop: { 20: { regular: Stop20Regular } },
  presenter: { 20: { regular: Presenter20Regular } },
  personAdd: { 20: { regular: PersonAdd20Regular } },
  mail: { 24: { regular: Mail24Regular } },
  video: { 24: { regular: Video24Regular } },
  ribbon: { 24: { regular: Ribbon24Regular } },
  star: { 24: { regular: Star24Regular } },
  task: { 24: { regular: ClipboardTask24Regular } },
  offline: { 20: { regular: WifiOff20Regular } },
  online: { 20: { regular: Globe20Regular } },
  calendar: { 20: { regular: CalendarLtr20Regular } },
  qr: { 20: { regular: QrCode20Regular }, 24: { regular: QrCode24Regular } },
  key: { 20: { regular: Key20Regular }, 24: { regular: Key24Regular } },
  search: { 20: { regular: Search20Regular } },
  edit: { 20: { regular: Edit20Regular } },
  share: { 20: { regular: Share20Regular } },
  print: { 20: { regular: Print20Regular } },
  zoomIn: { 20: { regular: ZoomIn20Regular } },
  attach: { 20: { regular: Attach20Regular } },
  folder: { 20: { regular: Folder20Regular }, 24: { regular: Folder24Regular } },
  save: { 20: { regular: Save20Regular } },
  eye: { 20: { regular: Eye20Regular } },
  export: { 20: { regular: ArrowExport20Regular } },
  slide: { 20: { regular: SlideText20Regular }, 24: { regular: SlideText24Regular } },
  image: { 20: { regular: Image20Regular }, 24: { regular: Image24Regular } },
};

export function Icon({ name, size = 20, filled = false, className = 'ic' }: { name: IconName; size?: IconSize; filled?: boolean; className?: string }) {
  const set = icons[name];
  const variants = set[size] ?? set[20] ?? set[24] ?? set[16] ?? set[32];
  const Component = (filled ? variants?.filled : undefined) ?? variants?.regular;
  if (!Component) return null;
  return <Component className={className} aria-hidden="true" />;
}

const fileExtOf = (nameOrExt?: string) => {
  const raw = (nameOrExt || '').trim().toLowerCase();
  if (!raw) return '';
  const clean = raw.split('?')[0].split('#')[0];
  const idx = clean.lastIndexOf('.');
  return idx >= 0 ? clean.slice(idx + 1) : clean;
};

export function FileTypeIcon({ name, ext, size = 24, compact = false, inline = false }: { name?: string; ext?: string; size?: 20 | 24; compact?: boolean; inline?: boolean }) {
  const e = fileExtOf(ext || name);
  let kind: 'ppt' | 'pdf' | 'word' | 'excel' | 'image' | 'video' | 'other' = 'other';
  let Component: FluentIconComponent = size === 24 ? Document24Regular : Document20Regular;
  if (['ppt', 'pptx', 'pps', 'ppsx'].includes(e)) {
    kind = 'ppt';
    Component = size === 24 ? SlideText24Regular : SlideText20Regular;
  } else if (e === 'pdf') {
    kind = 'pdf';
    Component = size === 24 ? DocumentPdf24Regular : DocumentPdf20Regular;
  } else if (['doc', 'docx', 'rtf'].includes(e)) {
    kind = 'word';
    Component = size === 24 ? DocumentText24Regular : DocumentText20Regular;
  } else if (['xls', 'xlsx', 'csv'].includes(e)) {
    kind = 'excel';
    Component = size === 24 ? DocumentTable24Regular : DocumentTable20Regular;
  } else if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'].includes(e)) {
    kind = 'image';
    Component = size === 24 ? Image24Regular : Image20Regular;
  } else if (['mp4', 'mov', 'avi', 'mkv', 'webm', 'flv', 'wmv'].includes(e)) {
    kind = 'video';
    Component = size === 24 ? Video24Regular : Video20Regular;
  }
  return <span className={'file-type-icon ' + kind + (compact ? ' compact' : '') + (inline ? ' inline' : '')} aria-hidden="true"><Component className="ic" /></span>;
}