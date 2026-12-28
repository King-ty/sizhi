import { STORAGE_KEY, parseBackupJson, validateSnapshot, type WorkspaceSnapshot } from './state.ts';

export type DraftOrigin = 'example' | 'new' | 'copy' | 'legacy' | 'import' | 'migration';

export interface DraftRecord {
  id: string;
  revision: number;
  origin: DraftOrigin;
  snapshot: WorkspaceSnapshot;
}

export class DraftConflict extends Error {
  readonly removed: boolean;
  constructor(removed: boolean) {
    super(removed ? '另一标签页已删除这份草案。' : '另一标签页已保存新版本。');
    this.removed = removed;
  }
}

export function newDraft(snapshot: WorkspaceSnapshot, origin: DraftOrigin): DraftRecord {
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
  return { id, revision: 0, origin, snapshot };
}

export function checkRevision(current: DraftRecord | undefined, expected: number) {
  if (current ? current.revision !== expected : expected !== 0) throw new DraftConflict(!current);
}

function validated(record: DraftRecord): DraftRecord {
  if (!record.id || !Number.isSafeInteger(record.revision) || record.revision <= 0) throw new Error('保存的草案版本无效。');
  return { ...record, snapshot: validateSnapshot(record.snapshot) };
}

export function openDraftDB(): Promise<DraftDB> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('sizhi-workspace', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('drafts', { keyPath: 'id' });
      db.createObjectStore('meta');
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('数据库升级被其他页面阻塞。'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(new DraftDB(db));
    };
  });
}

/** All reads that decide whether to write and the write itself share one IDB transaction. */
export class DraftDB {
  private db: IDBDatabase;
  constructor(db: IDBDatabase) { this.db = db; }
  close() { this.db.close(); }

  private transaction<T>(mode: IDBTransactionMode, body: (
    drafts: IDBObjectStore, meta: IDBObjectStore, done: (result: T) => void, fail: (error: unknown) => void,
  ) => void): Promise<T> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(['drafts', 'meta'], mode);
      let result: T;
      let failure: unknown;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure ?? tx.error ?? new Error('存储失败。'));
      const abort = (error: unknown) => { failure = error; tx.abort(); };
      try {
        body(tx.objectStore('drafts'), tx.objectStore('meta'), value => { result = value; }, abort);
      } catch (error) { abort(error); }
    });
  }

  async readAll() {
    let legacy: WorkspaceSnapshot | undefined;
    let warning = '';
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw !== null) legacy = parseBackupJson(raw);
    } catch {
      warning = '旧工作区无法读取，原数据未改动。可检查备份后单独导入。';
    }
    const initial = await this.transaction<{ records: DraftRecord[]; activeId: string }>('readwrite', (drafts, meta, done, fail) => {
      const all = drafts.getAll();
      const active = meta.get('active');
      const migrated = meta.get('migrated');
      migrated.onsuccess = () => {
        try {
          const records = all.result as DraftRecord[];
          if (!migrated.result && legacy) {
            const first = { ...newDraft(legacy, 'legacy'), revision: 1 };
            drafts.add(first);
            records.unshift(first);
            meta.put(true, 'migrated');
          }
          done({ records, activeId: active.result });
        } catch (error) { fail(error); }
      };
    });
    const entries: DraftRecord[] = [];
    for (const item of initial.records) {
      try { entries.push(validated(item)); }
      catch { warning = '有草案格式损坏，已跳过并保留原数据。'; }
    }
    return { entries, activeId: initial.activeId, warning };
  }

  async get(id: string) {
    const record = await this.transaction<DraftRecord | undefined>('readonly', (store, _meta, done) => {
      const read = store.get(id);
      read.onsuccess = () => done(read.result);
    });
    return record && validated(record);
  }

  select(id: string) {
    return this.transaction<void>('readwrite', (_drafts, meta, done) => { meta.put(id, 'active'); done(); });
  }

  write(record: DraftRecord, remove = false) {
    return this.transaction<number>('readwrite', (drafts, _meta, done, fail) => {
      const read = drafts.get(record.id);
      read.onsuccess = () => {
        try {
          checkRevision(read.result, record.revision);
          const revision = record.revision + 1;
          if (remove) drafts.delete(record.id);
          else drafts.put({ id: record.id, origin: record.origin, revision, snapshot: record.snapshot });
          done(revision);
        } catch (error) { fail(error); }
      };
    });
  }
}
