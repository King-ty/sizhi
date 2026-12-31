import { resourceFetch } from './resource-access.ts';
import { useEffect, useState } from 'react';
import { sharedLoad } from '../lib/bridge/shared-load.ts';
import type { CorpusBundle } from '../lib/verify/types.ts';
import type { CorpusPackResolver } from '../lib/verify/citation.ts';
import { FetchResourceSource } from '../adapters/resource-sources.ts';
import { createCorpusResolverFromSource, loadCorpusBundleFromSource } from '../adapters/corpus-resolver.ts';

function webResources(): FetchResourceSource {
  const baseUrl = new URL(`${import.meta.env.BASE_URL || './'}`, document.baseURI).href;
  return new FetchResourceSource({ fetchFn: resourceFetch, baseUrl, name: 'web-corpus-fetch' });
}

export const loadWebCorpusBundle = sharedLoad(() => loadCorpusBundleFromSource(webResources()));
export const getWebCorpusResolver = sharedLoad(() => createCorpusResolverFromSource(webResources()));

export function useWebCorpus() {
  const [corpus, setCorpus] = useState<CorpusBundle | null>(null);
  const [resolver, setResolver] = useState<CorpusPackResolver | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError(false);
    Promise.all([loadWebCorpusBundle(), getWebCorpusResolver()])
      .then(([b, r]) => { if (active) { setCorpus(b); setResolver(r); } })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [attempt]);
  return { corpus, resolver, corpusError: error, retryCorpus: () => setAttempt(n => n + 1) };
}
