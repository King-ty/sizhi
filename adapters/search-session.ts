import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import type { SearchEngineKind, SearchRequest, SearchResponse } from '../lib/search/types.ts';
import { sharedLoad } from '../lib/bridge/shared-load.ts';
import { pendingDownload } from '../lib/resources/network.ts';
import { ScanSearchEngine } from '../lib/search/scan-engine.ts';
import { createScanLoaders } from './search-text-packs.ts';
import { createSqliteFts5Runtime, type SqliteFts5RuntimeHandle } from './sqlite-fts5-runtime.ts';
import { idleResource, searchIdleMs, type Schedule } from './search-lifetime.ts';

interface SearchSessionOptions {
  resources: ResourceSource;
  sqliteSource?: () => ResourceSource;
  expectedUpstreamCommit?: string | (() => Promise<string>);
  idleMs?: number;
  schedule?: Schedule;
}

/** HTTP and MCP can share one host. There is no process-global cache by path:
 * access policy, release and resource sources stay bound to the host. */
export function createSearchSession(opts: SearchSessionOptions) {
  let idleMs = searchIdleMs(opts.idleMs);
  const version = sharedLoad(async () => typeof opts.expectedUpstreamCommit === 'function'
    ? await opts.expectedUpstreamCommit() : opts.expectedUpstreamCommit);
  let current: string | undefined;
  const scan = idleResource(() => new ScanSearchEngine(createScanLoaders({
    resources: opts.resources, expectedUpstreamCommit: current,
  })), () => {}, idleMs, opts.schedule);
  let sqlite: { name: string; slot: ReturnType<typeof idleResource<SqliteFts5RuntimeHandle>> } | undefined;
  const sqliteSlot = () => {
    const resources = opts.sqliteSource?.() ?? opts.resources;
    if (sqlite?.name !== resources.name) {
      void sqlite?.slot.release();
      const slot = idleResource(() => createSqliteFts5Runtime({
        resources, expectedUpstreamCommit: current,
      }), handle => handle.close(), idleMs, opts.schedule);
      sqlite = { name: resources.name, slot };
    }
    return sqlite.slot;
  };
  const search = async (request: SearchRequest, engine: SearchEngineKind = 'scan') => {
    current = await version();
    return engine === 'scan' ? scan.use(s => s.search(request)) : sqliteSlot().use(s => s.engine.search(request));
  };
  return {
    search,
    async searchPreferred(request: SearchRequest, once: SearchEngineKind | undefined, preference: SearchEngineKind = 'scan'): Promise<SearchResponse> {
      try { return await search(request, once ?? preference); }
      catch (error) {
        if (once || preference !== 'sqlite-fts5' || pendingDownload(error)) throw error;
        const reason = error instanceof Error ? error.message : 'SQLite FTS5 未就绪';
        return { ...await search(request, 'scan'), engineFallback: { preferred: preference, reason } };
      }
    },
    async verifySqlite() {
      current = await version();
      await sqliteSlot().use(async handle => { await handle.warmup(); });
    },
    setIdleMs(value: number) {
      idleMs = searchIdleMs(value);
      scan.setIdleMs(idleMs);
      sqlite?.slot.setIdleMs(idleMs);
    },
    loaded() { return { scan: scan.isLoaded(), sqlite: sqlite?.slot.isLoaded() ?? false }; },
    async release() { await Promise.all([scan.release(), sqlite?.slot.release()]); },
  };
}
