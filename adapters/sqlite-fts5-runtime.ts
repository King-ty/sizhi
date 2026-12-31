import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import { joinRelPath } from '../lib/bridge/resource-source.ts';
import { sha256Hex } from '../lib/selfcheck/sha256.ts';
import { gunzipBytes, type GunzipFn } from '../lib/search/gzip.ts';
import { FTS5_DDL_VERSION, SqliteFts5Engine, type FtsQueryExecutor, type FtsRow } from '../lib/search/sqlite-fts5-engine.ts';

interface SqliteDbHandle {
  pointer: number;
  exec(opts: { sql: string; bind?: (string | number)[]; resultRows?: FtsRow[]; rowMode?: string; callback?: (row: FtsRow) => boolean }): unknown;
  close(): void;
}

interface SqliteRuntimeModule {
  oo1: { DB: new (filename: string, flags: string) => SqliteDbHandle };
  capi: {
    sqlite3_malloc(size: number): number;
    sqlite3_deserialize(dbPtr: number, schema: string, dataPtr: number, dataLen: number, bufSize: number, flags: number): number;
  };
  wasm: { heap8u(): Uint8Array };
}

export const SqliteFts5EngineRef = SqliteFts5Engine;

export interface SqlitePackFileEntry {
  file: string;
  bytes?: number;
  rawBytes?: number;
  gzipBytes?: number;
  sha256: string;
  count?: number;
}

export interface SqlitePackIndex {
  format: string;
  version: number;
  schemaVersion: number;
  upstreamCommit: string;
  sqliteWasm: { file: string; bytes: number; sha256: string };
  articles: SqlitePackFileEntry;
  models: SqlitePackFileEntry;
}

export interface SqliteFts5RuntimeOptions {
  resources: ResourceSource;
  dataBase?: string;
  gunzip?: GunzipFn;
  sha256HexFn?: (bytes: Uint8Array) => string;
  expectedUpstreamCommit?: string;
  sqlite3Loader?: (wasmBytes: Uint8Array) => Promise<SqliteRuntimeModule>;
}

export interface SqliteFts5RuntimeHandle {
  engine: SqliteFts5Engine;
  warmup(): Promise<SqliteFts5Engine>;
  close(): Promise<void>;
  readonly resources: ResourceSource;
}

const runtimeCache = new Map<string, Promise<SqliteFts5RuntimeHandle>>();

export function parseSqlitePackIndex(raw: unknown): SqlitePackIndex {
  if (!raw || typeof raw !== 'object') throw new Error('SQLite 检索索引清单 pack-index.json 格式非法');
  const idx = raw as Partial<SqlitePackIndex>;
  if (idx.format !== 'sizhi-sqlite-search-index' || idx.version !== 1 || !idx.sqliteWasm || !idx.articles || !idx.models) {
    throw new Error('SQLite 检索索引清单字段缺失或版本不受支持');
  }
  return idx as SqlitePackIndex;
}

export function createSqliteFts5Runtime(opts: SqliteFts5RuntimeOptions): SqliteFts5RuntimeHandle {
  const dataBase = opts.dataBase ?? 'model-data';
  const gunzip = opts.gunzip || gunzipBytes;
  const shaFn = opts.sha256HexFn || sha256Hex;
  const resources = opts.resources;

  let indexPromise: Promise<SqlitePackIndex> | null = null;
  let modulePromise: Promise<SqliteRuntimeModule> | null = null;
  const dbPromises = new Map<'articles' | 'models', Promise<SqliteDbHandle>>();
  const openDbs: SqliteDbHandle[] = [];
  let closed = false;

  const loadIndex = (): Promise<SqlitePackIndex> => {
    if (!indexPromise) {
      indexPromise = (async () => {
        let raw: unknown;
        try {
          raw = await resources.readJson(joinRelPath(dataBase, 'search-sqlite/pack-index.json'));
        } catch (e) {
          throw new Error(`尚未安装或无法读取 SQLite FTS5 检索资源（pack-index.json 拉取失败）：${e instanceof Error ? e.message : String(e)}。请先运行 sizhi search-engine install sqlite 一键安装 SQLite 检索引擎`, { cause: e });
        }
        const idx = parseSqlitePackIndex(raw);
        if (idx.schemaVersion !== FTS5_DDL_VERSION) {
          throw new Error(`SQLite FTS5 索引包 schema 版本 ${idx.schemaVersion} 与当前代码期望 ${FTS5_DDL_VERSION} 不一致，请重新安装`);
        }
        if (opts.expectedUpstreamCommit && idx.upstreamCommit !== opts.expectedUpstreamCommit) {
          throw new Error(`SQLite FTS5 索引包上游版本 ${idx.upstreamCommit} 与当前语料版本 ${opts.expectedUpstreamCommit} 不一致，请重新运行 sizhi search-engine install sqlite 更新索引`);
        }
        return idx;
      })();
      indexPromise.catch(() => { indexPromise = null; });
    }
    return indexPromise;
  };

  const loadModule = (wasmRel: string, expectedSha?: string): Promise<SqliteRuntimeModule> => {
    if (!modulePromise) {
      modulePromise = (async () => {
        let wasmBytes: Uint8Array;
        try {
          wasmBytes = await resources.readBytes(joinRelPath(dataBase, wasmRel));
        } catch (e) {
          throw new Error(`读取 SQLite WASM 引擎文件失败：${wasmRel}。请先运行 sizhi search-engine install sqlite 一键安装（或用网页一键安装按钮）`, { cause: e });
        }
        if (expectedSha && shaFn(wasmBytes) !== expectedSha) {
          throw new Error('SQLite WASM 引擎文件 SHA-256 校验失败（fail-closed），拒绝加载');
        }
        const wasmCopy = new Uint8Array(wasmBytes.byteLength);
        wasmCopy.set(wasmBytes);
        if (opts.sqlite3Loader) return opts.sqlite3Loader(wasmCopy);
        const instantiateWasm = (imports: WebAssembly.Imports, successCallback: (instance: WebAssembly.Instance) => void) => {
          const mod = new WebAssembly.Module(wasmCopy);
          const instance = new WebAssembly.Instance(mod, imports);
          successCallback(instance);
          return instance.exports;
        };
        const { default: sqlite3Init } = await import('@sqlite.org/sqlite-wasm');
        const initFn = sqlite3Init as unknown as (m: Record<string, unknown>) => Promise<SqliteRuntimeModule>;
        return initFn({ wasmBinary: wasmCopy, instantiateWasm, locateFile: () => 'sqlite3.wasm' });
      })();
      modulePromise.catch(() => { modulePromise = null; });
    }
    return modulePromise;
  };

  const getDb = (kind: 'articles' | 'models'): Promise<SqliteDbHandle> => {
    const hit = dbPromises.get(kind);
    if (hit) return hit;
    const p = (async () => {
      if (closed) throw new Error('SQLite 检索运行时已被关闭，请重新创建');
      const idx = await loadIndex();
      const entry = kind === 'articles' ? idx.articles : idx.models;
      const sqlite3 = await loadModule(idx.sqliteWasm.file, idx.sqliteWasm.sha256);
      let gzBytes: Uint8Array;
      try {
        gzBytes = await resources.readBytes(joinRelPath(dataBase, entry.file));
      } catch (e) {
        throw new Error(`读取 SQLite FTS5 索引库失败：${entry.file}。请先运行 sizhi search-engine install sqlite 一键安装 SQLite 检索引擎，或改用 --engine scan`, { cause: e });
      }
      if (entry.sha256 && shaFn(gzBytes) !== entry.sha256) {
        throw new Error(`SQLite FTS5 索引包 SHA-256 校验失败（fail-closed）：${entry.file}`);
      }
      const dbBytes = await gunzip(gzBytes);
      const db = new sqlite3.oo1.DB(':memory:', 'c');
      const ptr = sqlite3.capi.sqlite3_malloc(dbBytes.byteLength);
      if (!ptr) {
        db.close();
        throw new Error('SQLite WASM 内存分配失败');
      }
      sqlite3.wasm.heap8u().set(dbBytes, ptr);
      const rc = sqlite3.capi.sqlite3_deserialize(db.pointer, 'main', ptr, dbBytes.byteLength, dbBytes.byteLength, 1 | 4);
      if (rc !== 0) {
        db.close();
        throw new Error(`SQLite 索引库反序列化失败（sqlite3_deserialize rc=${rc}）`);
      }
      const checkRows: FtsRow[] = [];
      db.exec({ sql: 'SELECT v FROM pack_info WHERE k = ?', bind: ['upstreamCommit'], resultRows: checkRows, rowMode: 'object' });
      if (checkRows.length === 0 || String(checkRows[0].v ?? '') !== idx.upstreamCommit) {
        db.close();
        throw new Error('SQLite 索引库内部 upstreamCommit 与 pack-index.json 不一致（fail-closed），拒绝使用');
      }
      openDbs.push(db);
      return db;
    })();
    dbPromises.set(kind, p);
    p.catch(() => { if (dbPromises.get(kind) === p) dbPromises.delete(kind); });
    return p;
  };

  const makeExecutor = (kind: 'articles' | 'models'): FtsQueryExecutor => async (sql, params, visit) => {
    const db = await getDb(kind);
    if (visit) {
      db.exec({ sql, bind: params, rowMode: 'object', callback: visit });
      return [];
    }
    const resultRows: FtsRow[] = [];
    db.exec({ sql, bind: params, resultRows, rowMode: 'object' });
    return resultRows;
  };

  const modelsExecutor = makeExecutor('models');
  const articlesExecutor = makeExecutor('articles');
  const engine = new SqliteFts5Engine({
    modelsExecutor,
    articlesExecutor,
    expectedUpstreamCommit: opts.expectedUpstreamCommit,
  });

  const handle: SqliteFts5RuntimeHandle = {
    engine,
    resources,
    async warmup() {
      await loadModule((await loadIndex()).sqliteWasm.file);
      await Promise.all([getDb('articles'), getDb('models')]);
      await engine.search({ query: 'law', scope: 'all', limit: 1 });
      return engine;
    },
    async close() {
      closed = true;
      for (const db of openDbs.splice(0)) {
        try { db.close(); } catch { /* ignore close error */ }
      }
      dbPromises.clear();
      modulePromise = null;
      indexPromise = null;
    },
  };
  return handle;
}

export function getSharedSqliteFts5Runtime(opts: SqliteFts5RuntimeOptions): Promise<SqliteFts5RuntimeHandle> {
  const key = opts.dataBase ?? 'model-data';
  const cacheKey = `${opts.resources.name}::${key}::${opts.expectedUpstreamCommit || ''}`;
  const hit = runtimeCache.get(cacheKey);
  if (hit) return hit;
  const handle = createSqliteFts5Runtime(opts);
  runtimeCache.set(cacheKey, Promise.resolve(handle));
  return Promise.resolve(handle);
}
