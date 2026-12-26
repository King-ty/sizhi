import type { CorpusBundle, CorpusFileEntry } from '../lib/verify/types.ts';
import type { CorpusPackResolver, CorpusRegistry } from '../lib/verify/citation.ts';

let bundlePromise: Promise<CorpusBundle> | null = null;

export function loadWebCorpusBundle(): Promise<CorpusBundle> {
  if (!bundlePromise) {
    bundlePromise = (async () => {
      const base = `${import.meta.env.BASE_URL || './'}model-data/`.replace(/([^:]\/)\/+/g, '$1');
      const url = new URL(`${base}corpus-bundle.json`, document.baseURI).href;
      const r = await fetch(url);
      if (!r.ok) throw new Error(`锁定语料基础包加载失败（HTTP ${r.status}）`);
      const j = (await r.json()) as CorpusBundle;
      if (j.format !== 'rule-sandbox-corpus-bundle' || !Array.isArray(j.files)) throw new Error('corpus-bundle.json 格式不正确');
      return j;
    })();
  }
  return bundlePromise;
}

interface ResolverCache {
  promise: Promise<CorpusPackResolver>;
}

const cacheByBase = new Map<string, ResolverCache>();

function resolveDataUrl(rel: string): string {
  const base = `${import.meta.env.BASE_URL || './'}model-data/`.replace(/([^:]\/)\/+/g, '$1');
  return new URL(`${base}${rel}`, document.baseURI).href;
}

export function getWebCorpusResolver(): Promise<CorpusPackResolver> {
  const key = resolveDataUrl('');
  let entry = cacheByBase.get(key);
  if (!entry) {
    const promise = (async () => {
      const res = await fetch(resolveDataUrl('corpus-registry.json'));
      if (!res.ok) throw new Error(`全语料注册表加载失败（HTTP ${res.status}）`);
      const registry = (await res.json()) as CorpusRegistry;
      if (registry.format !== 'sizhi-corpus-registry' || !Array.isArray(registry.laws)) {
        throw new Error('全语料注册表格式不正确，请先更新模型数据或重新运行 npm run fetch:artifacts');
      }

      const packCache = new Map<string, Promise<CorpusFileEntry[]>>();
      const loadPackFiles = (packPath: string): Promise<CorpusFileEntry[]> => {
        let p = packCache.get(packPath);
        if (!p) {
          p = fetch(resolveDataUrl(packPath)).then(async (r) => {
            if (!r.ok) throw new Error(`语料分包加载失败 ${packPath}（HTTP ${r.status}）`);
            const j = await r.json();
            if (!j || j.format !== 'sizhi-corpus-pack' || !Array.isArray(j.files)) {
              throw new Error(`语料分包格式不正确：${packPath}`);
            }
            return j.files as CorpusFileEntry[];
          });
          packCache.set(packPath, p);
        }
        return p;
      };

      return { registry, loadPackFiles };
    })();
    entry = { promise };
    cacheByBase.set(key, entry);
  }
  return entry.promise;
}
