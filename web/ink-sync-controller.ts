import type { InkPages } from './ink-model';
import { deserializeDraw, drawSignature, serializePages } from './draw-model';
import { mergeDrawData } from './draw-merge';

export type InkSyncStatus = 'off' | 'loading' | 'synced' | 'pending' | 'error' | 'uncertain' | 'draft';
type Draw = Record<string, unknown>;
type Draft = { base: Draw | null; data: Draw; uncertain: boolean; owner?: string };
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Request = (path: string, body: Record<string, unknown>, options?: { confirmed?: boolean }) => Promise<{ draw_data?: unknown }>;
const validData = (data: unknown): Draw => data && typeof data === 'object' && !Array.isArray(data) ? data as Draw : {};
export const validMaterialKey = (key: unknown): key is number => typeof key === 'number' && Number.isSafeInteger(key) && key >= 0;
export const inkDraftKey = (scope: string, key: number) => 'fiveg-ink-v1:' + encodeURIComponent(scope) + ':' + key;

export class InkSyncController {
  private base: Draw | null = null;
  private pages: InkPages = {};
  private dirty = false;
  private editingAvailable = false;
  private blocked = false;
  private saving = false;
  private loaded = false;
  private starting = false;
  private baselineFailed = false;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private revision = 0;
  private requestFailed = false;
  private draftExists = false;
  private status: InkSyncStatus = 'off';
  private owner = globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random();
  constructor(private options: { key: number; scope: string; objectId: number; materialId: number; lessonId: number; request: Request | null; writable: boolean; storage: Store | null; onPages: (pages: InkPages) => void; onStatus: (status: InkSyncStatus) => void }) {}

  private setStatus(status: InkSyncStatus) { this.status = status; if (!this.closed) this.options.onStatus(status); }
  private clearUncertain() {
    try { if (this.ownsDraft()) this.options.storage?.removeItem(inkDraftKey(this.options.scope, this.options.key) + ':uncertain'); } catch { this.setStatus('error'); }
  }
  private setPages(pages: InkPages) { this.pages = pages; if (!this.closed) this.options.onPages(pages); }
  private persist(uncertain = this.blocked || this.saving): boolean {
    if (this.closed && !this.ownsDraft()) return false;
    if (!this.options.scope || !this.options.storage) { this.editingAvailable = false; this.setStatus('error'); return false; }
    try {
      if (uncertain) this.options.storage.setItem(inkDraftKey(this.options.scope, this.options.key) + ':uncertain', '1');
      const draft: Draft = { base: this.base, data: serializePages(this.pages), uncertain, owner: this.owner };
      this.options.storage.setItem(inkDraftKey(this.options.scope, this.options.key), JSON.stringify(draft));
      this.draftExists = true;
      return true;
    } catch { this.editingAvailable = false; this.setStatus('error'); return false; }
  }
  private ownsDraft() {
    try { const raw = this.options.storage?.getItem(inkDraftKey(this.options.scope, this.options.key)); return !raw || JSON.parse(raw).owner === this.owner; } catch { return false; }
  }
  private clearDraft() {
    try {
      const key = inkDraftKey(this.options.scope, this.options.key);
      const raw = this.options.storage?.getItem(key);
      if (raw && JSON.parse(raw).owner === this.owner) {
        this.options.storage?.removeItem(key);
        this.options.storage?.removeItem(key + ':uncertain');
        this.draftExists = false;
      }
    } catch { this.setStatus('error'); return false; }
    return true;
  }
  private schedule() {
    if (!this.options.writable || !this.options.request || !this.loaded || this.blocked || this.requestFailed || this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.save(); }, 5000);
  }
  async start() {
    if (this.starting || this.closed) return;
    this.starting = true;
    try { await this.load(); } finally { this.starting = false; }
  }
  private async load() {
    if (!validMaterialKey(this.options.key) || !this.options.scope) { this.setStatus('off'); return; }
    let draft: Draft | null = null;
    let uncertainMarker = false;
    try {
      const raw = this.options.storage?.getItem(inkDraftKey(this.options.scope, this.options.key));
      uncertainMarker = this.options.storage?.getItem(inkDraftKey(this.options.scope, this.options.key) + ':uncertain') === '1';
      if (raw) {
        const parsed = JSON.parse(raw) as Draft;
        if (parsed && parsed.data && typeof parsed.data === 'object') draft = parsed;
      }
    } catch { this.setStatus('error'); return; }
    if (draft) {
      this.draftExists = true;
      this.base = draft.base ? validData(draft.base) : null;
      this.dirty = true;
      this.blocked = draft.uncertain === true || uncertainMarker;
      this.setPages(deserializeDraw(draft.data));
    } else { this.blocked = uncertainMarker; this.setPages({}); }
    if (!this.options.request) { this.editingAvailable = true; this.setStatus(this.dirty ? 'draft' : this.blocked ? 'uncertain' : 'off'); return; }
    this.editingAvailable = false;
    this.setStatus('loading');
    try {
      const response = await this.options.request('classroom/draw-state', { key: this.options.key, objectId: this.options.objectId, materialId: this.options.materialId, lessonId: this.options.lessonId });
      if (this.closed && !this.ownsDraft()) return;
      const remote = validData(response.draw_data);
      const local = serializePages(this.pages);
      if (this.dirty) {
        const merged = mergeDrawData(this.base || {}, local, remote);
        this.setPages(deserializeDraw(merged));
      } else this.setPages(deserializeDraw(remote));
      this.base = remote;
      this.loaded = true;
      this.baselineFailed = false;
      this.editingAvailable = true;
      if (this.dirty) {
        if (!this.persist()) return;
        this.setStatus(this.blocked ? 'uncertain' : this.requestFailed ? (this.loaded ? 'error' : 'draft') : this.options.writable ? 'pending' : 'draft');
        if (this.closed) return;
        this.schedule();
      } else this.setStatus(this.blocked ? 'uncertain' : 'synced');
    } catch {
      // The baseline is unavailable, but the teacher can still write locally.
      // loaded stays false so no save can run without a real base snapshot.
      if (this.closed && !this.ownsDraft()) return;
      this.baselineFailed = true;
      this.editingAvailable = true;
      this.setStatus('error');
    }
  }
  update(pages: InkPages) {
    this.pages = pages;
    this.revision++;
    this.dirty = true;
    if (!this.persist()) return;
    this.setStatus(this.blocked ? 'uncertain' : this.baselineFailed ? 'error' : this.requestFailed ? (this.loaded ? 'error' : 'draft') : this.options.writable ? 'pending' : 'draft');
    this.schedule();
  }
  async save(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    if (!this.dirty || this.saving || this.blocked || this.requestFailed || !this.loaded || !this.base || !this.options.request || !this.options.writable) return;
    this.saving = true;
    const base = this.base, snapshot = serializePages(this.pages), revision = this.revision;
    // A process crash during the request has an unknown result.
    if (!this.persist(true)) { this.saving = false; return; }
    this.setStatus('pending');
    try {
      const result = await this.options.request('classroom/draw-save', { key: this.options.key, objectId: this.options.objectId, materialId: this.options.materialId, lessonId: this.options.lessonId, base, draw_data: snapshot }, { confirmed: true });
      const merged = result.draw_data ? validData(result.draw_data) : snapshot;
      if (this.closed && !this.ownsDraft()) return;
      const current = serializePages(this.pages);
      this.base = merged;
      if (revision !== this.revision) {
        const replayed = mergeDrawData(snapshot, current, merged);
        this.setPages(deserializeDraw(replayed));
        this.dirty = drawSignature(replayed) !== drawSignature(merged);
      } else {
        this.setPages(deserializeDraw(merged));
        this.dirty = false;
      }
      if (this.dirty) {
        this.clearUncertain();
        if (this.persist(false)) { this.setStatus('pending'); this.schedule(); }
      } else if (this.clearDraft()) this.setStatus('synced');
    } catch (error) {
      const e = error as { uncertain?: boolean; status?: number };
      this.requestFailed = true;
      this.blocked = e?.uncertain === true || e?.status === 409 || !e?.status;
      if (!this.blocked) this.clearUncertain();
      if (this.persist(this.blocked)) this.setStatus(this.blocked ? 'uncertain' : 'error');
    } finally {
      this.saving = false;
    }
  }
  flushDraft() { return !this.dirty || this.persist(this.blocked || this.saving); }
  close() {
    if (this.timer) clearTimeout(this.timer);
    if (this.dirty) this.persist(this.blocked || this.saving);
    this.closed = true;
  }
  hasDraft() { return this.draftExists; }
  canEdit() { return this.editingAvailable; }
  readFailed() { return this.baselineFailed; }
  getStatus() { return this.status; }
}
