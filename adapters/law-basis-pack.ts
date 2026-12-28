import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import { joinRelPath } from '../lib/bridge/resource-source.ts';
import { sha256Hex } from '../lib/selfcheck/sha256.ts';
import { parseLawBasisPack, type LawBasisIndex } from '../lib/search/guidance.ts';

export class LawBasisPackUnavailableError extends Error {
  readonly code: string = 'LAW_BASIS_PACK_UNAVAILABLE';
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'LawBasisPackUnavailableError';
  }
}

export interface LoadLawBasisPackOptions {
  resources: ResourceSource;
  dataBase?: string;
  sha256HexFn?: (bytes: Uint8Array) => string;
  bypassCache?: boolean;
}

const packCache = new Map<string, Promise<LawBasisIndex>>();

async function readHashes(resources: ResourceSource, dataBase: string): Promise<Record<string, string>> {
  try {
    const raw = await resources.readJson(joinRelPath(dataBase, 'resource-hashes.json')) as { hashes?: Record<string, string> };
    return raw && raw.hashes && typeof raw.hashes === 'object' ? raw.hashes : {};
  } catch {
    return {};
  }
}

export function loadLawBasisPack(opts: LoadLawBasisPackOptions): Promise<LawBasisIndex> {
  const dataBase = opts.dataBase ?? 'model-data';
  const cacheKey = `${opts.resources.name}::${dataBase}`;
  if (!opts.bypassCache && packCache.has(cacheKey)) return packCache.get(cacheKey)!;
  const shaFn = opts.sha256HexFn || sha256Hex;
  const promise = (async () => {
    const hashes = await readHashes(opts.resources, dataBase);
    const relPath = joinRelPath(dataBase, 'law-basis.json');
    let bytes: Uint8Array;
    try {
      bytes = await opts.resources.readBytes(relPath);
    } catch (e) {
      throw new LawBasisPackUnavailableError(`上位法制定依据映射包尚未就绪或当前资源源未发布：${relPath}（不影响基础检索）`, { cause: e });
    }
    const expectedSha = hashes[relPath];
    if (expectedSha) {
      const actual = shaFn(bytes);
      if (actual !== expectedSha) {
        throw new Error(`law-basis 包 SHA-256 校验失败（fail-closed）：${relPath}，期望 ${expectedSha.slice(0, 12)}…，实得 ${actual.slice(0, 12)}…`);
      }
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes));
    } catch (e) {
      throw new Error(`law-basis 包 JSON 解析失败：${relPath}`, { cause: e });
    }
    return parseLawBasisPack(parsed);
  })();
  if (!opts.bypassCache) {
    packCache.set(cacheKey, promise);
    promise.catch(() => { if (packCache.get(cacheKey) === promise) packCache.delete(cacheKey); });
  }
  return promise;
}

export function clearLawBasisPackCache(): void {
  packCache.clear();
}
