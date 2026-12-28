import { modelIdIndex } from '../lib/bridge/model-id-index.ts';
// Shared Node runtime assembly for search (scan / sqlite-fts5) and law graph gap checking.
// Used by CLI (search/gaps), MCP tools (legal_search / legal_check_gaps) and serve HTTP API.

import { LocalFsSource } from '../adapters/node-resource-sources.ts';
import { loadSearchTextPacks } from '../adapters/search-text-packs.ts';
import { loadLawBasisPack } from '../adapters/law-basis-pack.ts';
import { getSharedSqliteFts5Runtime } from '../adapters/sqlite-fts5-runtime.ts';
import { ScanSearchEngine } from '../lib/search/scan-engine.ts';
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
  let scanEnginePromise = null;
  let graphEnginePromise = null;
  let lawBasisIndexPromise = null;
  const runtimeCacheKey = `${resources.name}::${opts.installDir || ''}`;

  const getLawBasisIndexSafe = () => {
    if (!lawBasisIndexPromise) {
      lawBasisIndexPromise = loadLawBasisPack({ resources }).catch(() => null);
    }
    return lawBasisIndexPromise;
  };

  const getScanEngine = () => {
    if (!scanEnginePromise) {
      scanEnginePromise = (async () => {
        const packs = await loadSearchTextPacks({ resources });
        return new ScanSearchEngine(packs);
      })();
      scanEnginePromise.catch(() => { scanEnginePromise = null; });
    }
    return scanEnginePromise;
  };

  const getGraphEngine = () => {
    if (!graphEnginePromise) {
      graphEnginePromise = createShardedLawGraphEngine({ resources, sha256HexFn: sha256Hex });
      graphEnginePromise.catch(() => { graphEnginePromise = null; });
    }
    return graphEnginePromise;
  };

  const resolveSqliteResourceSource = () => {
    const explicitDir = opts.installDir || process.env.SIZHI_SEARCH_SQLITE_DIR || '';
    if (explicitDir) {
      const info = getInstalledSqliteInfo(explicitDir);
      if (!info.installed) {
        const cmd = `sizhi search-engine install sqlite --install-dir "${info.installDir}"`;
        throw new Error(`指定目录尚未安装完整的 SQLite FTS5 检索引擎（${info.installDir}）。请先一键安装：${cmd}（非交互环境加 --yes），或改用 --engine scan`);
      }
      return new LocalFsSource(info.installDir);
    }
    const target = resolveTargetInstallDir({ bridgeOpts });
    const defaultInfo = getInstalledSqliteInfo(target.installDir);
    if (defaultInfo.installed) {
      return new LocalFsSource(defaultInfo.installDir);
    }
    return resources;
  };

  const runSearch = async (req, engineKind = 'scan') => {
    if (req.exactLawTitle && !String(req.lawTitle || '').trim()) throw new Error('exactLawTitle=true 时必须同时提供非空 lawTitle');
    const searchReq = { ...req };
    const packPromise = searchReq.includeGuidance === false ? Promise.resolve(null) : getLawBasisIndexSafe();
    if (engineKind === 'sqlite-fts5') {
      const sqliteResources = resolveSqliteResourceSource();
      const handle = await getSharedSqliteFts5Runtime({ resources: sqliteResources });
      try {
        const rawRes = await handle.engine.search(searchReq);
        const pack = await packPromise;
        return applySearchGuidance(searchReq, rawRes, pack);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes('search-engine install sqlite')) throw e;
        throw new Error(`SQLite FTS5 检索引擎尚未就绪：${msg}。${SQLITE_NOT_INSTALLED_HELP}`);
      }
    }
    const engine = await getScanEngine();
    const rawRes = await engine.search(searchReq);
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
    getScanEngine,
    getGraphEngine,
    runSearch,
    runCheckGaps,
    getScanAvailability,
    listModelsFallback,
    describeModel,
    readDataJson: (rel) => resources.readJson(joinRelPath('model-data', rel)),
  };
}
