import { webResources } from './versioned-resources.ts';
import { useEffect, useState } from 'react';
import { sharedLoad } from '../lib/bridge/shared-load.ts';
import type { CorpusBundle } from '../lib/verify/types.ts';
import type { CorpusPackResolver } from '../lib/verify/citation.ts';
import { createCorpusResolverFromSource, loadCorpusBundleFromSource } from '../adapters/corpus-resolver.ts';

export const loadWebCorpusBundle = sharedLoad(() => loadCorpusBundleFromSource(webResources()));
export const getWebCorpusResolver = sharedLoad(() => createCorpusResolverFromSource(webResources()));

export function useWebCorpus(enabled = true) {
  const [corpus, setCorpus] = useState<CorpusBundle | null>(null);
  const [resolver, setResolver] = useState<CorpusPackResolver | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setError(false);
    Promise.all([loadWebCorpusBundle(), getWebCorpusResolver()])
      .then(([b, r]) => { if (active) { setCorpus(b); setResolver(r); } })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [attempt, enabled]);
  return { corpus, resolver, corpusError: error, retryCorpus: () => setAttempt(n => n + 1) };
}
