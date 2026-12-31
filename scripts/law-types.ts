import type { ModelSpec } from '../lib/bridge/types.ts';
import type { CorpusLawEntry } from '../lib/verify/citation.ts';
import type { CorpusFileEntry } from '../lib/verify/types.ts';

// Only fields read from the pinned upstream catalogs. The loaders also check
// identity, completeness and conflicts at runtime before publishing a pack.
export type CorpusEntity = Omit<CorpusLawEntry, 'fileCount'> & { files: CorpusFileEntry[] };

export interface CorpusSource {
  id: string;
  title_zh?: string;
  local_file: string;
  china_law_path?: string;
  expected_start_article?: number;
  effective_date?: string;
  amended_date?: string;
  norm_level?: string;
  sha256?: string;
}

export interface Statute {
  law_id: string;
  title_zh: string;
  mirror_path?: string;
  effective_date?: string;
}

export interface Instrument {
  path: string;
  title?: string;
  short_title?: string;
  official_match?: { law_id?: string; title?: string; short_title?: string };
  statutory_basis?: Array<{ title?: string; clause?: string }>;
}

export interface RegistryInput {
  nationalTitleMap?: Map<string, string> | Record<string, string>;
  nationalDirSet?: Set<string> | string[];
  identityLinks?: Array<{ corpus_id: string; national_law_id: string }>;
  skeletonStatutes?: Statute[];
  citationCorpora?: Record<string, { title_zh?: string; law_id?: string }>;
  adminRegLock?: unknown;
}

export type ModelIdentity = Partial<Pick<ModelSpec, 'id' | 'article' | 'quote'>> & {
  lawId: string;
  lawOfficialTitle?: string;
  lawRegKind?: string;
  typeSupported?: boolean;
};

export interface ResolvedTitle {
  lawTitle: string;
  lawTitleSource: string;
  lawRegKind: 'pending' | 'registered';
}
export interface TitleFailure {
  lawId: string;
  lawRegKind: ResolvedTitle['lawRegKind'];
  count: number;
  sampleModelId: string;
  sampleArticle: string;
  sampleQuote: string;
  reason: string;
}

export interface SupportingSource extends ModelIdentity {
  role: import('../lib/graph/types.ts').SupportRoleName;
  scopeNote?: string;
  edition?: string;
}

export interface GraphInput {
  publicDir: string;
  subRoot: string;
  upstreamCommit: string;
  models: Array<ModelSpec & { supporting?: SupportingSource[] }>;
  corpusRegistry: import('../lib/verify/citation.ts').CorpusRegistry;
  registries: ReturnType<typeof import('./law-source-titles.mjs').buildLawTitleRegistries>;
  sources: ReadonlyMap<string, Awaited<ReturnType<typeof import('./build-law-graph.mjs').resolveGraphSources>>>;
}

export interface GraphNode {
  file: string;
  packKey: string;
  lawTitle: string;
  titles: string[];
  lawIds: string[];
  heading: string;
  artNum: string;
  numsSet: Set<string>;
  articlePositions: Array<{ art: string; index: number }>;
  rawText: string;
  mainModelIds: Set<string>;
  citesOutInternal: Map<string, Required<import('../lib/graph/types.ts').CiteRef>>;
  citedByInternal: Map<string, Required<import('../lib/graph/types.ts').CiteRef>>;
}

export interface CitationIndex {
  corpora: Record<string, { title_zh?: string; law_id?: string }>;
  incoming: Record<string, Record<string, Array<{ status?: string; source?: { file?: string; article?: string }}>>>;
}
