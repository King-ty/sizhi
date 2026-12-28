import { DraftConflict, newDraft, openDraftDB, type DraftDB, type DraftOrigin, type DraftRecord } from './draft-db.ts';
import { makeBackup, parseBackupJson, STORAGE_KEY, type WorkspaceSnapshot } from './state.ts';

type SaveState = 'saving' | 'saved' | 'failed' | 'changed' | 'removed' | 'deleting';
export type DraftEntry = DraftRecord & { state: SaveState };
interface View {
  entries: DraftEntry[];
  activeId: string;
  ready: boolean;
  warning: string;
}

const selectionKey = 'sizhi.activeDraft';
function selection() {
  try { return sessionStorage.getItem(selectionKey); } catch { return null; }
}

export class DraftWorkspace {
  private view: View = { entries: [], activeId: '', ready: false, warning: '' };
  private listeners = new Set<() => void>();
  private writing = new Set<string>();
  private db?: DraftDB;
  private channel?: BroadcastChannel;
  private starting?: Promise<void>;
  private stopped = false;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  snapshot = () => this.view;
  private publish(patch: Partial<View>) {
    this.view = { ...this.view, ...patch };
    this.listeners.forEach(fn => fn());
  }
  private get(id: string) { return this.view.entries.find(item => item.id === id); }
  private patch(id: string, patch: Partial<DraftEntry>) {
    this.publish({ entries: this.view.entries.map(item => item.id === id ? { ...item, ...patch } : item) });
  }
  get current() { return this.get(this.view.activeId); }

  start() {
    this.stopped = false;
    return this.starting ??= this.open();
  }
  close() {
    this.stopped = true;
    this.channel?.close();
    this.db?.close();
  }
  private async open() {
    let entries: DraftEntry[] = [];
    let activeId = '';
    let warning = '';
    try {
      const db = this.db = await openDraftDB();
      const initial = await db.readAll();
      entries = initial.entries.map(item => ({ ...item, state: 'saved' }));
      activeId = initial.activeId;
      warning = initial.warning;
    } catch {
      this.db?.close();
      this.db = undefined;
      warning = '浏览器存储不可用。草案未保存，请在离开前导出 JSON。';
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) entries.push({ ...newDraft(parseBackupJson(raw), 'legacy'), state: 'failed' });
      } catch { /* Existing backups are never overwritten. */ }
    }
    if (this.stopped) return this.close();
    try {
      this.channel = new BroadcastChannel('sizhi.draft-revisions');
      this.channel.onmessage = event => {
        const id = event.data;
        if (typeof id === 'string') void this.checkRemote(id);
      };
    } catch { /* Revision checks in IDB are sufficient without BroadcastChannel. */ }
    const tab = selection();
    const active = entries.find(x => x.id === tab) ?? entries.find(x => x.id === activeId) ?? entries[0];
    this.publish({ ready: true, entries, activeId: active?.id ?? '', warning });
  }

  private announce(id: string) {
    try { this.channel?.postMessage(id); } catch { /* Page is closing. */ }
  }
  async checkRemote(id = this.view.activeId) {
    if (!this.db || !id) return;
    try {
      const remote = await this.db.get(id);
      const item = this.get(id);
      if (!item && remote) {
        this.publish({ entries: [...this.view.entries, { ...remote, state: 'saved' }] });
      } else if (item?.state === 'saved' && (!remote || item.revision < remote.revision)) {
        this.patch(id, { state: remote ? 'changed' : 'removed' });
      }
    } catch { /* A failed read is not evidence that a draft was deleted. */ }
  }

  private remember(id: string) {
    try { sessionStorage.setItem(selectionKey, id); } catch { /* Optional per-tab preference. */ }
    void this.db?.select(id).catch(() => this.publish({ warning: '浏览器无法记住当前选择。' }));
  }
  select(id: string) {
    if (!this.get(id)) return;
    this.publish({ activeId: id });
    this.remember(id);
    void this.checkRemote(id);
  }
  create(snapshot: WorkspaceSnapshot, origin: DraftOrigin) {
    const next: DraftEntry = { ...newDraft(snapshot, origin), state: 'saving' };
    this.publish({ entries: [...this.view.entries, next], activeId: next.id });
    void this.flush(next.id);
    this.remember(next.id);
    return next.id;
  }
  copy() {
    const item = this.current;
    if (!item) return;
    const { rule, ...rest } = item.snapshot;
    return this.create(makeBackup({ ...rest, rule: { ...rule, title: `${rule.title} · 副本` } }), 'copy');
  }
  change(id: string, patch: Partial<Pick<WorkspaceSnapshot, 'rule' | 'mapping' | 'targets'>>) {
    const item = this.get(id);
    if (!item || item.state === 'deleting' || id !== this.view.activeId) return;
    const snapshot = makeBackup({ ...item.snapshot, ...patch });
    const state = item.state === 'changed' || item.state === 'removed' ? item.state : 'saving';
    this.patch(id, { snapshot, state });
    if (state === 'saving') void this.flush(id);
  }
  private failed(id: string, error: unknown) {
    this.patch(id, {
      state: error instanceof DraftConflict ? (error.removed ? 'removed' : 'changed') : 'failed',
    });
  }

  /** Coalesce edits while one write is in flight. Only a successful commit advances our base revision. */
  private async flush(id: string) {
    if (this.writing.has(id)) return;
    this.writing.add(id);
    try {
      while (true) {
        const pending = this.get(id);
        if (pending?.state !== 'saving') return;
        if (!this.db) return this.patch(id, { state: 'failed' });
        const revision = await this.db.write(pending);
        const current = this.get(id);
        if (current?.state !== 'saving') return;
        this.patch(id, { revision, state: current.snapshot === pending.snapshot ? 'saved' : 'saving' });
        this.announce(id);
      }
    } catch (error) { this.failed(id, error); }
    finally { this.writing.delete(id); }
  }
  private forget(id: string) {
    const entries = this.view.entries.filter(entry => entry.id !== id);
    const activeId = id === this.view.activeId ? entries[0]?.id ?? '' : this.view.activeId;
    this.publish({ entries, activeId });
    if (activeId) this.remember(activeId);
  }
  async remove(id: string) {
    const item = this.get(id);
    if (!item || id !== this.view.activeId || !['saved', 'failed'].includes(item.state)) return;
    if (item.revision === 0) return this.forget(id);
    if (!this.db) return;
    this.patch(id, { state: 'deleting' });
    try {
      await this.db.write(item, true);
      this.forget(id);
      this.announce(id);
    } catch (error) { this.failed(id, error); }
  }
  async reload(id: string) {
    const before = this.get(id);
    if (!this.db || !before || !['changed', 'removed'].includes(before.state)) return;
    try {
      const remote = await this.db.get(id);
      if (before !== this.get(id) || this.view.activeId !== id) return;
      if (remote) this.patch(id, { ...remote, state: 'saved' });
      else this.forget(id);
    } catch { this.publish({ warning: '新版本读取失败，已保留当前草案。' }); }
  }
}
