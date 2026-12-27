import type { CorpusBundle } from '../lib/verify/types.ts';
import type { CorpusPackResolver } from '../lib/verify/citation.ts';
import { FetchResourceSource } from '../adapters/resource-sources.ts';
import { createCorpusResolverFromSource, loadCorpusBundleFromSource } from '../adapters/corpus-resolver.ts';

let bundlePromise: Promise<CorpusBundle> | null = null;
let resolverPromise: Promise<CorpusPackResolver> | null = null;

function webResources(): FetchResourceSource {
  const baseUrl = new URL(`${import.meta.env.BASE_URL || './'}`, document.baseURI).href;
  return new FetchResourceSource({ baseUrl, name: 'web-corpus-fetch' });
}

export function loadWebCorpusBundle(): Promise<CorpusBundle> {
  if (!bundlePromise) bundlePromise = loadCorpusBundleFromSource(webResources(), 'model-data');
  return bundlePromise;
}

export function getWebCorpusResolver(): Promise<CorpusPackResolver> {
  if (!resolverPromise) resolverPromise = createCorpusResolverFromSource(webResources(), 'model-data');
  return resolverPromise;
}
