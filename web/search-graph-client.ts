import { sqliteResourceFetch, resourceFetch } from './resource-access.ts';
import { modelIdIndex } from '../lib/bridge/model-id-index.ts';
import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import type { ModelBridge } from '../lib/bridge/types.ts';
import { FetchResourceSource } from '../adapters/resource-sources.ts';
import { loadSearchTextPacks, SearchPackUnavailableError } from '../adapters/search-text-packs.ts';
import { loadLawBasisPack } from '../adapters/law-basis-pack.ts';
import { getSharedSqliteFts5Runtime, type SqliteFts5RuntimeHandle } from '../adapters/sqlite-fts5-runtime.ts';
import { ScanSearchEngine } from '../lib/search/scan-engine.ts';
import { applySearchGuidance } from '../lib/search/guidance.ts';
import type { LawBasisIndex } from '../lib/search/guidance.ts';
import type { SearchRequest, SearchResponse } from '../lib/search/types.ts';
import { createShardedLawGraphEngine, type ShardedLawGraphEngine } from '../lib/graph/law-graph.ts';
import { checkGraphGaps, type CheckGapsDeps } from '../lib/graph/gaps.ts';
import type { CheckGapsRequest, CheckGapsResponse } from '../lib/graph/types.ts';
import { sha256Hex } from '../lib/selfcheck/sha256.ts';

export { SearchPackUnavailableError };

const SQLITE_CACHE_NAME = 'sizhi-web-sqlite-engine-v1';
export const WEB_SQLITE_READY_STORAGE_KEY = 'sizhi.webSqliteEngineReady';

function webRootBaseUrl(): string {
  const raw = `${import.meta.env.BASE_URL || './'}`;
  return new URL(raw.endsWith('/') ? raw : `${raw}/`, document.baseURI).href;
}

class BrowserSqliteCacheSource implements ResourceSource {
  readonly name = 'web-sqlite-cache-source';
  private readonly inner: FetchResourceSource;
  private readonly mem = new Map<string, Promise<Uint8Array>>();

  constructor(baseUrl: string) {
    this.inner = new FetchResourceSource({ fetchFn: sqliteResourceFetch, baseUrl, name: 'web-fetch-sqlite-inner' });
  }

  async readBytes(relPath: string): Promise<Uint8Array> {
    if (!relPath.startsWith('model-data/search-sqlite/')) return this.inner.readBytes(relPath);
    const hit = this.mem.get(relPath);
    if (hit) return hit;
    const p = (async () => {
      const url = this.inner.urlFor(relPath);
      if (typeof caches !== 'undefined') {
        try {
          const cache = await caches.open(SQLITE_CACHE_NAME);
          const cached = await cache.match(url);
          if (cached && cached.ok) {
            return new Uint8Array(await cached.arrayBuffer());
          }
        } catch { /* Cache API unavailable -> network fetch */ }
      }
      const bytes = await this.inner.readBytes(relPath);
      if (typeof caches !== 'undefined') {
        try {
          const cache = await caches.open(SQLITE_CACHE_NAME);
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          await cache.put(url, new Response(copy.buffer, { headers: { 'Content-Type': 'application/octet-stream' } }));
        } catch { /* Cache API write failure does not block in-memory use */ }
      }
      return bytes;
    })();
    this.mem.set(relPath, p);
    p.catch(() => { if (this.mem.get(relPath) === p) this.mem.delete(relPath); });
    return p;
  }

  async readJson(relPath: string): Promise<unknown> {
    const bytes = await this.readBytes(relPath);
    return JSON.parse(new TextDecoder('utf-8').decode(bytes));
  }
}

let sharedBaseResources: FetchResourceSource | null = null;
let scanEnginePromise: Promise<ScanSearchEngine> | null = null;
let graphEnginePromise: Promise<ShardedLawGraphEngine> | null = null;
let sqliteSourceSingleton: BrowserSqliteCacheSource | null = null;
let sqliteHandlePromise: Promise<SqliteFts5RuntimeHandle> | null = null;
let lawBasisIndexPromise: Promise<LawBasisIndex | null> | null = null;

function getWebLawBasisIndex(): Promise<LawBasisIndex | null> {
  if (!lawBasisIndexPromise) {
    lawBasisIndexPromise = loadLawBasisPack({ resources: getBaseResources() }).catch(() => null);
  }
  return lawBasisIndexPromise;
}

function getBaseResources(): FetchResourceSource {
  if (!sharedBaseResources) {
    sharedBaseResources = new FetchResourceSource({ fetchFn: resourceFetch, baseUrl: webRootBaseUrl(), name: 'web-fetch-search-graph' });
  }
  return sharedBaseResources;
}

export function getWebScanEngine(): Promise<ScanSearchEngine> {
  if (!scanEnginePromise) {
    scanEnginePromise = (async () => {
      const packs = await loadSearchTextPacks({ resources: getBaseResources() });
      return new ScanSearchEngine(packs);
    })();
    scanEnginePromise.catch(() => { scanEnginePromise = null; });
  }
  return scanEnginePromise;
}

export function getWebLawGraph(): Promise<ShardedLawGraphEngine> {
  if (!graphEnginePromise) {
    graphEnginePromise = createShardedLawGraphEngine({ resources: getBaseResources(), sha256HexFn: sha256Hex });
    graphEnginePromise.catch(() => { graphEnginePromise = null; });
  }
  return graphEnginePromise;
}

function getWebSqliteRuntime(): Promise<SqliteFts5RuntimeHandle> {
  if (!sqliteHandlePromise) {
    if (!sqliteSourceSingleton) sqliteSourceSingleton = new BrowserSqliteCacheSource(webRootBaseUrl());
    sqliteHandlePromise = getSharedSqliteFts5Runtime({ resources: sqliteSourceSingleton });
  }
  return sqliteHandlePromise;
}

export function getWebSqliteReadyFlag(): boolean {
  try { return localStorage.getItem(WEB_SQLITE_READY_STORAGE_KEY) === '1'; } catch { return false; }
}

export function setWebSqliteReadyFlag(): void {
  try { localStorage.setItem(WEB_SQLITE_READY_STORAGE_KEY, '1'); } catch { /* ignore storage blocked */ }
}

export async function installOrGetWebSqliteEngine(onProgress?: (stage: string) => void) {
  onProgress?.('正在下载并校验 SQLite WASM 与 FTS5 索引分包（首次约 22.8MB，已缓存则秒级完成）…');
  const handle = await getWebSqliteRuntime();
  onProgress?.('正在浏览器本地完成只读反序列化与索引初始化…');
  const engine = await handle.warmup();
  setWebSqliteReadyFlag();
  onProgress?.('SQLite FTS5 引擎已就绪');
  return engine;
}

export async function searchWithWebEngine(
  req: SearchRequest,
  engineKind: 'scan' | 'sqlite-fts5',
  bridge: ModelBridge,
): Promise<{ response: SearchResponse | null; fallbackUsed: boolean; fallbackModels: Array<{ modelId: string; lawTitle: string; article: string }> }> {
  const packPromise = req.includeGuidance === false ? Promise.resolve(null) : getWebLawBasisIndex();
  if (engineKind === 'sqlite-fts5') {
    const handle = await getWebSqliteRuntime();
    const engine = await handle.warmup();
    const rawRes = await engine.search(req);
    return { response: applySearchGuidance(req, rawRes, await packPromise), fallbackUsed: false, fallbackModels: [] };
  }
  try {
    const engine = await getWebScanEngine();
    const rawRes = await engine.search(req);
    return { response: applySearchGuidance(req, rawRes, await packPromise), fallbackUsed: false, fallbackModels: [] };
  } catch (e) {
    if (e instanceof SearchPackUnavailableError || (e && typeof e === 'object' && (e as { code?: string }).code === 'SEARCH_PACK_UNAVAILABLE')) {
      const models = await bridge.listModels({ text: req.query, includeUnsupported: true });
      const limit = req.limit ?? 20;
      const offset = req.offset ?? 0;
      const page = models.slice(offset, offset + limit);
      return {
        response: null,
        fallbackUsed: true,
        fallbackModels: page.map((m) => ({ modelId: m.id, lawTitle: m.lawTitle || m.lawId, article: m.article })),
      };
    }
    throw e;
  }
}

export async function runWebCheckGaps(
  req: CheckGapsRequest,
  bridge: ModelBridge,
): Promise<CheckGapsResponse> {
  const engine = await getWebLawGraph();
  const describeModel: CheckGapsDeps['describeModel'] = async (modelId) => {
    const spec = await bridge.getModelSpec(modelId);
    return {
      lawTitle: spec.lawTitle || '',
      article: spec.article !== undefined ? String(spec.article) : '',
      summary: String(spec.conclusion || '').slice(0, 90),
    };
  };
  return checkGraphGaps(req, { engine, describeModel, knownModelIds: await modelIdIndex(bridge) });
}
