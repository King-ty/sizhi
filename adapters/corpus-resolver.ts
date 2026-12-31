import { sha256Hex } from '../lib/selfcheck/sha256.ts';
import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import { joinRelPath } from '../lib/bridge/resource-source.ts';
import type { CorpusBundle, CorpusFileEntry } from '../lib/verify/types.ts';
import type { CorpusPackResolver, CorpusRegistry } from '../lib/verify/citation.ts';

export async function loadCorpusBundleFromSource(resources: ResourceSource, dataBase = 'model-data'): Promise<CorpusBundle> {
  const raw = (await resources.readJson(joinRelPath(dataBase, 'corpus-bundle.json'))) as CorpusBundle;
  if (!raw || raw.format !== 'rule-sandbox-corpus-bundle' || !Array.isArray(raw.files)) {
    throw new Error('corpus-bundle.json 格式不正确');
  }
  return raw;
}

export function buildCorpusResolverFromRegistry(
  registry: CorpusRegistry,
  readPackJson: (relPath: string) => Promise<unknown>,
  dataBase = 'model-data',
): CorpusPackResolver {
  if (!registry || registry.format !== 'sizhi-corpus-registry' || !Array.isArray(registry.laws)) {
    throw new Error('corpus-registry.json 格式不正确');
  }
  const packCache = new Map<string, Promise<CorpusFileEntry[]>>();

  const loadPackFiles = (packPath: string): Promise<CorpusFileEntry[]> => {
    let p = packCache.get(packPath);
    if (!p) {
      const rel = packPath.startsWith(`${dataBase}/`) ? packPath : joinRelPath(dataBase, packPath);
      p = readPackJson(rel).then((j) => {
        const pack = j as { format?: string; files?: CorpusFileEntry[] };
        if (!pack || pack.format !== 'sizhi-corpus-pack' || !Array.isArray(pack.files)) {
          throw new Error(`语料分包格式错误：${packPath}`);
        }
        for (const file of pack.files) {
          if (typeof file?.text !== 'string' || sha256Hex(file.text) !== file.sha256) {
            throw new Error(`锁定语料内容摘要不符：${packPath}`);
          }
        }
        return pack.files;
      });
      packCache.set(packPath, p);
      p.catch(() => {
        if (packCache.get(packPath) === p) packCache.delete(packPath);
      });
    }
    return p;
  };

  let allFilesPromise: Promise<CorpusFileEntry[]> | null = null;
  const searchAllPacks = (): Promise<CorpusFileEntry[]> => {
    if (allFilesPromise) return allFilesPromise;
    allFilesPromise = (async () => {
      const seen = new Set<string>();
      const out: CorpusFileEntry[] = [];
      for (const law of registry.laws) {
        const files = await loadPackFiles(law.pack);
        for (const f of files) {
          if (seen.has(f.file)) continue;
          seen.add(f.file);
          out.push(f);
        }
      }
      return out;
    })();
    allFilesPromise.catch(() => { allFilesPromise = null; });
    return allFilesPromise;
  };

  return { registry, loadPackFiles, searchAllPacks };
}

export async function createCorpusResolverFromSource(resources: ResourceSource, dataBase = 'model-data'): Promise<CorpusPackResolver> {
  const raw = (await resources.readJson(joinRelPath(dataBase, 'corpus-registry.json'))) as CorpusRegistry;
  return buildCorpusResolverFromRegistry(raw, (relPath) => resources.readJson(relPath), dataBase);
}
