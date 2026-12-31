import { sharedLoad } from '../lib/bridge/shared-load.ts';
import { modelIdIndex } from '../lib/bridge/model-id-index.ts';
// Shared Node runtime assembly for search (scan / sqlite-fts5) and law graph gap checking.
// Used by CLI (search/gaps), MCP tools (legal_search / legal_check_gaps) and serve HTTP API.

import { LocalFsSource } from '../adapters/node-resource-sources.ts';
import { loadSearchTextPacks } from '../adapters/search-text-packs.ts';
import { loadLawBasisPack } from '../adapters/law-basis-pack.ts';
import { createSearchSession } from '../adapters/search-session.ts';
import { searchIdleMs } from '../adapters/search-lifetime.ts';
import { applySearchGuidance } from '../lib/search/guidance.ts';
import { createShardedLawGraphEngine } from '../lib/graph/law-graph.ts';
import { checkGraphGaps } from '../lib/graph/gaps.ts';
import { sha256Hex } from '../lib/selfcheck/sha256.ts';
import { joinRelPath } from '../lib/bridge/resource-source.ts';
import { getNodeIndexBridge, resolveNodeResourceSource, REPO_ROOT } from './node-runtime.mjs';
import { getInstalledSqliteInfo, resolveTargetInstallDir } from './search-engine-install.mjs';

export const SQLITE_NOT_INSTALLED_HELP = '请运行 sizhi search-engine install sqlite 一键安装 SQLite 检索引擎，或改用 --engine scan（默认原文扫描无需安装）';

export function createSearchGraphRuntime(opts = {}) {
  const root = opts.root || REPO_ROOT;
  const bridgeOpts = opts.bridgeOpts || {};
  const resources = opts.resources || resolveNodeResourceSource(root, bridgeOpts);
  const indexBridge = getNodeIndexBridge(root, resources);
  const runtimeCacheKey = `${resources.name}::${opts.installDir || ''}`;
  const getLawBasis = sharedLoad(() => loadLawBasisPack({ resources }));
  const getLawBasisIndexSafe = () => getLawBasis().catch(() => null);
  const getGraphEngine = sharedLoad(() => createShardedLawGraphEngine({ resources, sha256HexFn: sha256Hex }));

  const installedSource = info => new LocalFsSource({
    rootDir: info.installDir, name: `installed:${info.installDir}:${info.upstreamCommit}:${info.installedAt}`,
  });
  const resolveSqliteResourceSource = () => {
    const explicitDir = opts.installDir || process.env.SIZHI_SEARCH_SQLITE_DIR || '';
    if (explicitDir) {
      const info = getInstalledSqliteInfo(explicitDir);
      if (!info.installed) {
        const cmd = `sizhi search-engine install sqlite --install-dir "${info.installDir}"`;
        throw new Error(`指定目录尚未安装完整的 SQLite FTS5 检索引擎（${info.installDir}）。请先一键安装：${cmd}（非交互环境加 --yes），或改用 --engine scan`);
      }
      return installedSource(info);
    }
    const target = resolveTargetInstallDir({ bridgeOpts });
    const defaultInfo = getInstalledSqliteInfo(target.installDir);
    if (defaultInfo.installed) {
      return installedSource(defaultInfo);
    }
    return resources;
  };

  const session = createSearchSession({
    resources, sqliteSource: resolveSqliteResourceSource, expectedUpstreamCommit: opts.expectedUpstreamCommit,
    idleMs: searchIdleMs(opts.searchIdleMs ?? process.env.SIZHI_SEARCH_IDLE_MS), schedule: opts.schedule,
  });
  const runSearch = async (req, engineKind = 'scan') => {
    if (req.exactLawTitle && !String(req.lawTitle || '').trim()) throw new Error('exactLawTitle=true 时必须同时提供非空 lawTitle');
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
        throw new Error(`SQLite FTS5 检索引擎尚未就绪：${msg}。${SQLITE_NOT_INSTALLED_HELP}`);
      }
    }
    const rawRes = await session.search(searchReq);
    const pack = await packPromise;
    return applySearchGuidance(searchReq, rawRes, pack);
  };

  const describeModel = async (modelId) => {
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

  const runCheckGaps = async (req) => {
    const engine = await getGraphEngine();
    return checkGraphGaps(req, { engine, describeModel, knownModelIds: await modelIdIndex(indexBridge) });
  };

  const getScanAvailability = async () => {
    try {
      const packs = await loadSearchTextPacks({ resources });
      return { available: true, articleCount: packs.articles.length, modelCount: packs.models.length, upstreamCommit: packs.upstreamCommit };
    } catch (e) {
      return { available: false, error: e instanceof Error ? e.message : String(e) };
    }
  };

  const listModelsFallback = async (text, limit = 20) => {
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
    readDataJson: (rel) => resources.readJson(joinRelPath('model-data', rel)),
  };
}
