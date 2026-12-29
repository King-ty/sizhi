import { defaultEngine, sqliteReadyKey } from './web-components.ts';
import { localHost, localRequest, localSearch } from './local-host.ts';
import { webResources } from './versioned-resources.ts';
import { modelIdIndex } from '../lib/bridge/model-id-index.ts';
import type { ModelBridge } from '../lib/bridge/types.ts';
import { SearchPackUnavailableError } from '../adapters/search-text-packs.ts';
import { loadLawBasisPack } from '../adapters/law-basis-pack.ts';
import { createSearchSession } from '../adapters/search-session.ts';
import { searchIdleMs } from '../adapters/search-lifetime.ts';
import { applySearchGuidance } from '../lib/search/guidance.ts';
import type { LawBasisIndex } from '../lib/search/guidance.ts';
import type { SearchRequest, SearchResponse } from '../lib/search/types.ts';
import { createShardedLawGraphEngine, type ShardedLawGraphEngine } from '../lib/graph/law-graph.ts';
import { checkGraphGaps, type CheckGapsDeps } from '../lib/graph/gaps.ts';
import type { CheckGapsRequest, CheckGapsResponse } from '../lib/graph/types.ts';
import { sha256Hex } from '../lib/selfcheck/sha256.ts';

export { SearchPackUnavailableError };

export const WEB_SQLITE_READY_STORAGE_KEY = sqliteReadyKey;
window.addEventListener('sizhi-component', event => {
  if ((event as CustomEvent).detail.id === 'sqlite') void session?.release();
});

let session: ReturnType<typeof createSearchSession> | undefined;
const idleSetting = 'sizhi.searchIdleMs';
export function getWebSearchIdleMs() {
  try { return searchIdleMs(localStorage.getItem(idleSetting)); } catch { return searchIdleMs(); }
}

function webSearch() {
  if (localHost) throw new Error('本机检索由 sizhi serve 管理。');
  if (session) return session;
  const resources = webResources();
  session = createSearchSession({ resources, expectedUpstreamCommit: async () => (await resources.inventory()).upstreamCommit,
    idleMs: getWebSearchIdleMs() });
  return session;
}

export function setWebSearchIdleMs(ms: number) {
  webSearch().setIdleMs(ms);
  try { localStorage.setItem(idleSetting, String(ms)); } catch { /* this tab only */ }
}
let graphEnginePromise: Promise<ShardedLawGraphEngine> | null = null;
let lawBasisIndexPromise: Promise<LawBasisIndex | null> | null = null;

function getWebLawBasisIndex(): Promise<LawBasisIndex | null> {
  if (!lawBasisIndexPromise) {
    lawBasisIndexPromise = loadLawBasisPack({ resources: webResources() }).catch(() => null);
  }
  return lawBasisIndexPromise;
}

export function getWebLawGraph(): Promise<ShardedLawGraphEngine> {
  if (!graphEnginePromise) {
    graphEnginePromise = createShardedLawGraphEngine({ resources: webResources(), sha256HexFn: sha256Hex });
    graphEnginePromise.catch(() => { graphEnginePromise = null; });
  }
  return graphEnginePromise;
}

export function getWebSqliteReadyFlag(): boolean {
  try { return localStorage.getItem(WEB_SQLITE_READY_STORAGE_KEY) === '1'; } catch { return false; }
}

export function setWebSqliteReadyFlag(): void {
  try { localStorage.setItem(WEB_SQLITE_READY_STORAGE_KEY, '1'); } catch { /* ignore storage blocked */ }
}

export async function installOrGetWebSqliteEngine(onProgress?: (stage: string) => void) {
  onProgress?.('正在校验 SQLite WASM 与法条、模型索引分包…');
  await webSearch().verifySqlite();
  const saved = await webResources().hasComponent('sqlite');
  if (saved) setWebSqliteReadyFlag();
  onProgress?.(saved ? 'SQLite FTS5 引擎已就绪（已缓存）' : '仅本次可用，浏览器未持久缓存。');
  return saved;
}

export async function searchWithWebEngine(
  req: SearchRequest,
  engineKind: 'scan' | 'sqlite-fts5' | undefined,
  bridge: ModelBridge,
): Promise<{ response: SearchResponse | null; fallbackUsed: boolean; fallbackModels: Array<{ modelId: string; lawTitle: string; article: string }> }> {
  if (localHost) {
    if (!localSearch) throw new Error('此版本本机服务未声明检索能力，请更新并重启 sizhi serve。');
    // The host owns the resources and the preference. Start neither a browser
    // index nor a guidance download, including when authentication fails.
    const result = await localRequest<SearchResponse & { ok: boolean }>(
      '/api/search', JSON.stringify(engineKind ? { ...req, engine: engineKind } : req));
    if (!result.ok || (result.engine !== 'scan' && result.engine !== 'sqlite-fts5')
      || !Array.isArray(result.articleHits) || !Array.isArray(result.modelHits)) {
      throw new Error('本机服务未返回完整的检索结果，请检查运行版本。');
    }
    return { response: result, fallbackUsed: false, fallbackModels: [] };
  }
  const packPromise = req.includeGuidance === false ? Promise.resolve(null) : getWebLawBasisIndex();
  try {
    const preferred = engineKind ?? await defaultEngine();
    const unavailable = !engineKind && preferred === 'sqlite-fts5' && !getWebSqliteReadyFlag();
    const rawRes = await webSearch().searchPreferred(req, unavailable ? 'scan' : engineKind, preferred);
    if (unavailable) rawRes.engineFallback = { preferred: 'sqlite-fts5', reason: '浏览器尚未安装 SQLite 组件，请在组件管理中安装。' };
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
