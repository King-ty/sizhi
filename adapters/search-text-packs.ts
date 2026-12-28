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
  bypassCache?: boolean;
}

const packCache = new Map<string, Promise<SearchTextPacksData>>();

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

export function loadSearchTextPacks(opts: LoadSearchTextPacksOptions): Promise<SearchTextPacksData> {
  const dataBase = opts.dataBase ?? 'model-data';
  const cacheKey = `${opts.resources.name}::${dataBase}::${opts.expectedUpstreamCommit || ''}`;
  if (!opts.bypassCache && packCache.has(cacheKey)) return packCache.get(cacheKey)!;
  const gunzip = opts.gunzip || gunzipBytes;
  const shaFn = opts.sha256HexFn || sha256Hex;
  const promise = (async () => {
    const hashes = await readHashes(opts.resources, dataBase);
    const [artPack, modPack] = await Promise.all([
      loadOnePack(opts.resources, joinRelPath(dataBase, 'search-packs/articles-text.json.gz'), 'articles', hashes, gunzip, shaFn),
      loadOnePack(opts.resources, joinRelPath(dataBase, 'search-packs/models-text.json.gz'), 'models', hashes, gunzip, shaFn),
    ]);
    const upstreamCommit = String(artPack.upstreamCommit || '');
    if (!upstreamCommit || String(modPack.upstreamCommit || '') !== upstreamCommit) {
      throw new Error('法条原文包与模型说明包的上游版本不一致（fail-closed），请重新运行构建或安装命令');
    }
    if (opts.expectedUpstreamCommit && upstreamCommit !== opts.expectedUpstreamCommit) {
      throw new Error(`原文检索包上游版本 ${upstreamCommit} 与当前运行语料版本 ${opts.expectedUpstreamCommit} 不一致（fail-closed）`);
    }
    return {
      articles: artPack.records as ArticleTextRecord[],
      models: modPack.records as ModelTextRecord[],
      upstreamCommit,
    };
  })();
  if (!opts.bypassCache) {
    packCache.set(cacheKey, promise);
    promise.catch(() => { if (packCache.get(cacheKey) === promise) packCache.delete(cacheKey); });
  }
  return promise;
}

export function clearSearchTextPacksCache(): void {
  packCache.clear();
}
