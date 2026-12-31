import { sharedLoad } from '../lib/bridge/shared-load.ts';
import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import { joinRelPath } from '../lib/bridge/resource-source.ts';
import { sha256Hex } from '../lib/selfcheck/sha256.ts';
import { gunzipBytes, type GunzipFn } from '../lib/search/gzip.ts';
import { SEARCH_TEXT_PACK_VERSION } from '../lib/search/types.ts';
import type { ArticleTextRecord, ModelTextRecord, ScanTextPack } from '../lib/search/types.ts';

export class SearchPackUnavailableError extends Error {
  readonly code: string = 'SEARCH_PACK_UNAVAILABLE';
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SearchPackUnavailableError';
  }
}

export interface SearchTextPacksData {
  articles: ArticleTextRecord[];
  models: ModelTextRecord[];
  upstreamCommit: string;
}

export interface LoadSearchTextPacksOptions {
  resources: ResourceSource;
  dataBase?: string;
  gunzip?: GunzipFn;
  sha256HexFn?: (bytes: Uint8Array) => string;
  expectedUpstreamCommit?: string;
}

async function readHashes(resources: ResourceSource, dataBase: string): Promise<Record<string, string>> {
  try {
    const raw = await resources.readJson(joinRelPath(dataBase, 'resource-hashes.json')) as { hashes?: Record<string, string> };
    return raw && raw.hashes && typeof raw.hashes === 'object' ? raw.hashes : {};
  } catch {
    return {};
  }
}

async function loadOnePack(
  resources: ResourceSource,
  relPath: string,
  expectedKind: 'articles' | 'models',
  hashes: Record<string, string>,
  gunzip: GunzipFn,
  shaFn: (b: Uint8Array) => string,
): Promise<ScanTextPack & { records: unknown[] }> {
  let gzBytes: Uint8Array;
  try {
    gzBytes = await resources.readBytes(relPath);
  } catch (e) {
    throw new SearchPackUnavailableError(`原文检索包尚未就绪或当前资源源未发布：${relPath}（可继续使用基础模型检索）`, { cause: e });
  }
  const expectedSha = hashes[relPath];
  if (expectedSha) {
    const actual = shaFn(gzBytes);
    if (actual !== expectedSha) {
      throw new Error(`原文检索包 SHA-256 校验失败（fail-closed）：${relPath}，期望 ${expectedSha.slice(0, 12)}…，实得 ${actual.slice(0, 12)}…`);
    }
  }
  const rawBytes = await gunzip(gzBytes);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8').decode(rawBytes));
  } catch (e) {
    throw new Error(`原文检索包 JSON 解析失败：${relPath}`, { cause: e });
  }
  if (!parsed || typeof parsed !== 'object') throw new Error(`原文检索包格式非法：${relPath}`);
  const pack = parsed as ScanTextPack;
  if (pack.format !== 'sizhi-search-text-pack' || pack.version !== SEARCH_TEXT_PACK_VERSION || pack.kind !== expectedKind || !Array.isArray(pack.records)) {
    throw new Error(`原文检索包元信息不匹配（期望 kind=${expectedKind} version=${SEARCH_TEXT_PACK_VERSION}）：${relPath}`);
  }
  return pack;
}

export function createScanLoaders(opts: LoadSearchTextPacksOptions) {
  const dataBase = opts.dataBase ?? 'model-data';
  const hashes = sharedLoad(() => readHashes(opts.resources, dataBase));
  let commit = opts.expectedUpstreamCommit;
  async function load<T>(kind: 'articles' | 'models') {
    const file = joinRelPath(dataBase, `search-packs/${kind}-text.json.gz`);
    const pack = await loadOnePack(opts.resources, file, kind, await hashes(),
      opts.gunzip ?? gunzipBytes, opts.sha256HexFn ?? sha256Hex);
    if (!pack.upstreamCommit || (commit && commit !== pack.upstreamCommit) || pack.count !== pack.records.length) {
      throw new Error('检索包上游版本不一致或条目缺失（fail-closed），请重新运行构建或安装命令');
    }
    commit = pack.upstreamCommit;
    return pack.records as T[];
  }
  return {
    articles: () => load<ArticleTextRecord>('articles'),
    models: () => load<ModelTextRecord>('models'),
    commit: () => commit,
  };
}

/** Full inspection is for package verification and developer tooling only.
 * Long-lived hosts own a scoped engine and do not retain a second raw cache. */
export async function loadSearchTextPacks(opts: LoadSearchTextPacksOptions): Promise<SearchTextPacksData> {
  const scope = createScanLoaders(opts);
  const [articles, models] = await Promise.all([scope.articles(), scope.models()]);
  return { articles, models, upstreamCommit: scope.commit()! };
}
