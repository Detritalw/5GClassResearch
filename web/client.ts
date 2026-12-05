import { announceLessonChange, changesLesson } from './lesson-bus';

export type Row = Record<string, unknown>;
export type Choice = { id: number; name: string };
export type Account = { id: string; name: string; expired: boolean };
export type Student = Choice & { online: boolean };
export type Handout = Choice & { book: string; updated: string | number | null };
export type Material = { key: number; id: number | null; name: string; preview: string; downloadable: boolean };
export type HandoutDetail = Choice & { materials: Material[]; questions: { text: string }[] };
export type Tool = { kind: 'race' | 'roll' | 'quick' | 'photo'; objectId: number; studentId: number | null; studentName: string; stopped: boolean; timedOut?: boolean; correcting?: boolean; results: Row | null };
export type Lesson = {
  info: { id: number; name: string; date: string; today: string }; closed: boolean; writable: boolean;
  students: Student[]; handouts: Handout[]; tasks: Row[]; exams: Row[]; permissions: Row[];
  handout: HandoutDetail | null; sentHandout: number | null; active: Tool | null; assistant: boolean; analysis: unknown;
};
export type DesktopPrefs = { autoStart: boolean; classId: number; subjectId: number; office: 'system' | 'powerpoint' | 'wps' | 'internal' };
export type ClassroomOption = { classId: number; className: string; subjectId: number; subjectName: string; lessonId: number; date: string; studyType: number; objectId: number; ipAds: string; teaClientId: string };
export type DesktopData = { saved: { id: string; name: string }[]; prefs: DesktopPrefs | null; device?: { classId: number } | null; storageError?: string };
export type Session = { account: Account | null; accounts: Account[]; classes: Choice[]; lesson: Lesson | null; revision: number; uncertain: string[]; desktop?: DesktopData | null };
export class ClientError extends Error {
  constructor(message: string, public status: number, public code?: number, public uncertain?: boolean) { super(message); }
}
export class Client {
  revision = 0;
  account = '';
  accept(session: Session) { this.account = session.account?.id || ''; this.revision = session.revision; return session; }
  // Sends one slice of a local file at a declared offset; the server appends it and checks the offset.
  upload(path: string, file: Blob, offset: number, length: number): Promise<Row> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', '/api/' + path);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-Classroom-Account', this.account);
      xhr.setRequestHeader('X-Classroom-Confirm', 'yes');
      xhr.onload = () => {
        let data: Row = {};
        try { data = JSON.parse(xhr.responseText) as Row; } catch { /* 非 JSON 响应按状态码处理 */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new ClientError(str(data.error) || '上传失败', xhr.status, Number(data.code), data.uncertain === true));
      };
      xhr.onerror = () => reject(new ClientError('分片传输中断', 0));
      xhr.send(file.slice(offset, offset + length));
    });
  }
  async request<T>(path: string, input?: Row | Blob, options: { confirmed?: boolean; signal?: AbortSignal; binary?: boolean } = {}): Promise<T> {
    const headers = new Headers();
    if (input) {
      headers.set('Content-Type', input instanceof Blob ? input.type || 'application/octet-stream' : 'application/json');
      headers.set('X-Classroom-Account', this.account);
      headers.set('X-Classroom-Revision', String(this.revision));
      if (options.confirmed) headers.set('X-Classroom-Confirm', 'yes');
    }
    const response = await fetch('/api/' + path, { credentials: 'same-origin', method: input ? 'POST' : 'GET', body: input instanceof Blob ? input : input ? JSON.stringify(input) : undefined, headers, signal: options.signal });
    const rev = response.headers.get('X-Classroom-Revision');
    if (rev !== null) this.revision = Math.max(this.revision, Number(rev));
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new ClientError(error.error || '服务器请求失败', response.status, Number(error.code), error.uncertain);
    }
    const result = (options.binary ? await response.blob() : await response.json()) as T;
    if (input && options.confirmed && changesLesson(path)) announceLessonChange(path);
    return result;
  }
}
export const asRow = (data: unknown): Row => data && typeof data === 'object' && !Array.isArray(data) ? data as Row : {};
export const list = (data: unknown): Row[] => Array.isArray(data) ? data.filter((r): r is Row => Boolean(r && typeof r === 'object' && !Array.isArray(r))) : [];
export const str = (data: unknown) => typeof data === 'string' || typeof data === 'number' ? String(data) : '';
export const describe = (e: unknown) => e instanceof Error ? e.message : '操作未完成';
export const field = (row: Row, ...keys: string[]) => keys.map(k => str(row[k])).find(Boolean) || '';
export const rowId = (row: Row) => Number(row.id ?? row.object_id ?? row.video_id ?? row.msg_id ?? row.tea_handouts_id ?? row.lesson_analysis_id ?? row.eid);
