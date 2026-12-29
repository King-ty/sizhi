import type { HostOptions, HostResources } from './contracts.ts';
import type { Schedule } from '../adapters/search-lifetime.ts';
import type { SearchRequest, SearchEngineKind } from '../lib/search/types.ts';
import type { CheckGapsRequest } from '../lib/graph/types.ts';
import { sharedLoad } from '../lib/bridge/shared-load.ts';
import { modelIdIndex } from '../lib/bridge/model-id-index.ts';
// Shared Node runtime assembly for search (scan / sqlite-fts5) and law graph gap checking.
// Used by CLI (search/gaps), MCP tools (legal_search / legal_check_gaps) and serve HTTP API.

import { readPreferences } from '../adapters/node-network.ts';
import { installationSource } from '../adapters/node-components.ts';
import { loadSearchTextPacks } from '../adapters/search-text-packs.ts';
import { loadLawBasisPack } from '../adapters/law-basis-pack.ts';
import { createSearchSession } from '../adapters/search-session.ts';
import { searchIdleMs } from '../adapters/search-lifetime.ts';
import { applySearchGuidance } from '../lib/search/guidance.ts';
import { createShardedLawGraphEngine } from '../lib/graph/law-graph.ts';
import { checkGraphGaps } from '../lib/graph/gaps.ts';
import { sha256Hex } from '../lib/selfcheck/sha256.ts';
import { joinRelPath } from '../lib/bridge/resource-source.ts';
import { getNodeIndexBridge, resolveNodeResourceSource, REPO_ROOT } from './node-runtime.ts';
import { getInstalledSqliteInfo, resolveTargetInstallDir } from './search-engine-install.ts';

export const SQLITE_NOT_INSTALLED_HELP = '请运行 sizhi search-engine install sqlite 一键安装 SQLite 检索引擎，或改用 --engine scan（默认原文扫描无需安装）';

export interface SearchGraphOptions extends HostOptions {
  resources?: HostResources;
  schedule?: Schedule;
  expectedUpstreamCommit?: string;
}

export function createSearchGraphRuntime(opts: SearchGraphOptions = {}) {
  const root = opts.root || REPO_ROOT;
  const bridgeOpts = opts.bridgeOpts || {};
  const resources = opts.resources || resolveNodeResourceSource(root, bridgeOpts);
  const indexBridge = getNodeIndexBridge(root, resources);
  const runtimeCacheKey = `${resources.name}::${opts.installDir || ''}`;
  const getLawBasis = sharedLoad(() => loadLawBasisPack({ resources }));
  const getLawBasisIndexSafe = () => getLawBasis().catch(() => null);
  const getGraphEngine = sharedLoad(() => createShardedLawGraphEngine({ resources, sha256HexFn: sha256Hex }));

  const installedSource = (info: { installDir: string }) => installationSource(info.installDir, 'sqlite');
  const resolveSqliteResourceSource = () => {
    const explicitDir = opts.installDir || process.env.SIZHI_SEARCH_SQLITE_DIR || '';
    if (explicitDir) {
      const info = getInstalledSqliteInfo(explicitDir);
      if (info.broken) return installedSource(info);
      if (!info.installed) {
        // The same diagnostic can travel to a browser, an MCP client or a saved report.
        throw new Error('指定目录尚未安装完整的 SQLite FTS5 检索引擎。请在组件管理中安装，或使用 sizhi search-engine install sqlite 并指定相同的 --install-dir 参数，也可以改用 --engine scan。');
      }
      return installedSource(info);
    }
    const target = resolveTargetInstallDir({ bridgeOpts });
    const defaultInfo = getInstalledSqliteInfo(target.installDir);
    if (defaultInfo.installed || defaultInfo.broken) {
      return installedSource(defaultInfo);
    }
    return resources;
  };

  const currentVersion = sharedLoad(async () => {
    const commit = typeof resources.upstreamCommit === 'function' ? await resources.upstreamCommit()
      : resources.inventory ? (await resources.inventory()).upstreamCommit : await indexBridge.getUpstreamCommit();
    if (!commit || commit === 'unknown' || (opts.expectedUpstreamCommit && commit !== opts.expectedUpstreamCommit)) {
      throw new Error('无法核对当前语料版本。');
    }
    return commit;
  });
  const session = createSearchSession({
    resources, sqliteSource: resolveSqliteResourceSource, expectedUpstreamCommit: currentVersion,
    idleMs: searchIdleMs(opts.searchIdleMs ?? process.env.SIZHI_SEARCH_IDLE_MS), schedule: opts.schedule,
  });
  const runSearch = async (req: SearchRequest, engineKind?: SearchEngineKind) => {
    if (req.exactLawTitle && !String(req.lawTitle || '').trim()) throw new Error('exactLawTitle=true 时必须同时提供非空 lawTitle');
    // A missing explicit installation can be diagnosed without asking for an unrelated base download.
    if (engineKind === 'sqlite-fts5' && (opts.installDir || process.env.SIZHI_SEARCH_SQLITE_DIR)) resolveSqliteResourceSource();
    const searchReq = { ...req };
    const packPromise = searchReq.includeGuidance === false ? Promise.resolve(null) : getLawBasisIndexSafe();
    if (engineKind === 'sqlite-fts5') {
      try {
        const rawRes = await session.search(searchReq, engineKind);
        const pack = await packPromise;
        return applySearchGuidance(searchReq, rawRes, pack);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes('search-engine install sqlite')) throw e;
        throw new Error(`SQLite FTS5 检索引擎尚未就绪：${msg}。${SQLITE_NOT_INSTALLED_HELP}`, { cause: e });
      }
    }
    const rawRes = await session.searchPreferred(searchReq, engineKind, readPreferences().searchEngine);
    const pack = await packPromise;
    return applySearchGuidance(searchReq, rawRes, pack);
  };

  const describeModel = async (modelId: string) => {
    try {
      const spec = await indexBridge.getModelSpec(modelId);
      return {
        lawTitle: spec.lawTitle || '',
        article: spec.article !== undefined ? String(spec.article) : '',
        summary: String(spec.conclusion || '').slice(0, 90),
      };
    } catch {
      return {};
    }
  };

  const runCheckGaps = async (req: CheckGapsRequest) => {
    const engine = await getGraphEngine();
    return checkGraphGaps(req, { engine, describeModel, knownModelIds: await modelIdIndex(indexBridge) });
  };

  const getScanAvailability = async () => {
    try {
      const packs = await loadSearchTextPacks({ resources, expectedUpstreamCommit: await currentVersion() });
      return { available: true, articleCount: packs.articles.length, modelCount: packs.models.length, upstreamCommit: packs.upstreamCommit };
    } catch (e) {
      return { available: false, error: e instanceof Error ? e.message : String(e) };
    }
  };

  const listModelsFallback = async (text: string, limit = 20) => {
    const list = await indexBridge.listModels({ text });
    return list.slice(0, limit);
  };

  return {
    root,
    resources,
    bridgeOpts,
    runtimeCacheKey,
    releaseSearch: session.release,
    loadedSearch: session.loaded,
    setSearchIdleMs: session.setIdleMs,
    getGraphEngine,
    runSearch,
    runCheckGaps,
    getScanAvailability,
    listModelsFallback,
    describeModel,
    readDataJson: (rel: string) => resources.readJson(joinRelPath('model-data', rel)),
  };
}
