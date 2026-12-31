import type { PrimaryKind, PrimarySource } from '../verify/primary-source.ts';
export type SearchEngineKind = 'scan' | 'sqlite-fts5';
export type SearchScope = 'all' | 'models' | 'articles';

export interface SearchRequest {
  query: string;
  scope?: SearchScope;
  lawTitle?: string;
  exactLawTitle?: boolean;
  edition?: string;
  exactTotal?: boolean;
  includeGuidance?: boolean;
  limit?: number;
  offset?: number;
}

export type SearchGuidanceKind = 'statutory-basis' | 'scenario' | 'non-law-level';

export interface SearchSuggestedCall {
  query: string;
  lawTitle: string;
  exactLawTitle: true;
  scope: 'all';
}

export interface SearchGuidanceItem {
  kind: SearchGuidanceKind;
  targetLawTitle: string;
  reason: string;
  note: string;
  sourceLawTitle?: string;
  clause?: string;
  suggestedCall?: SearchSuggestedCall;
}

export interface LawBasisBasisItem {
  targetTitle: string;
  clause: string;
  suggestedCall?: SearchSuggestedCall;
}

export interface LawBasisLawEntry {
  lawTitle: string;
  normLevel: string;
  normLevelSource: string;
  statutoryBasis: LawBasisBasisItem[];
}

export interface LawBasisPackStats {
  totalInstrumentsInLock: number;
  instrumentsWithStatutoryBasis: number;
  matchedLawTitles: number;
  conflictSkippedLawTitles: number;
  lawTitlesWithStatutoryBasis: number;
  modelsCoveredByStatutoryBasis: number;
  statutoryBasisLinks: number;
  followupResolvedLinks: number;
  nonNationalLawNormLevelLawTitles: number;
}

export interface LawBasisPack {
  format: 'sizhi-law-basis-pack';
  version: number;
  upstreamCommit: string;
  laws: LawBasisLawEntry[];
  stats: LawBasisPackStats;
}

export interface SearchOrigin {
  reconstruction?: import('../verify/types.ts').Reconstruction;
  lawKey: string;
  lawId?: string;
  level: 'article' | 'document';
  sha256: string;
  /** Zero-based UTF-16 offsets, end excluded. */
  start: number;
  end: number;
}

export interface CrossArticleHint {
  lawKeys: string[];
  lawTitle: string;
  edition: string;
  terms: { term: string; articles: string[]; total: number }[];
}

export interface ArticleHit {
  paragraph?: string;
  source?: SearchOrigin;
  ref: string;
  lawTitle: string;
  article: string;
  edition?: string;
  snippet: string;
  score: number;
  matchReason: string;
}

export interface ModelHit {
  primarySource?: PrimarySource;
  quoteVerbatim?: boolean;
  paragraph?: string;
  supported?: boolean;
  edition?: string;
  canonicalEdition?: string;
  modelId: string;
  lawTitle: string;
  article: string;
  snippet: string;
  score: number;
  matchReason: string;
}

export interface SearchPage {
  hasMore: boolean;
  nextOffset: number | null;
  total?: number;
  lowerBound?: number;
}

export interface SearchResponse {
  engine: SearchEngineKind;
  engineFallback?: { preferred: 'sqlite-fts5'; reason: string };
  query: string;
  scope: SearchScope;
  articleHits: ArticleHit[];
  modelHits: ModelHit[];
  stats: { scannedRecords: number; matchedRecords: number; exact: boolean };
  page: { offset: number; limit: number; articles?: SearchPage; models?: SearchPage };
  guidance?: SearchGuidanceItem[];
  crossArticleHints?: CrossArticleHint[];
  location?: {
    lawTitle?: string;
    article: string;
    paragraph?: string;
    status: 'matched' | 'not-found' | 'choose-law';
    candidates?: string[];
    candidateCount?: number;
    articles?: number;
    models?: number;
    runnable?: number;
  };
  related?: { articleHits: ArticleHit[]; modelHits: ModelHit[]; articleCount: number; modelCount: number };
}

export interface SearchEngine {
  readonly kind: SearchEngineKind;
  search(req: SearchRequest): Promise<SearchResponse>;
}

export interface ArticleTextRecord {
  source?: SearchOrigin;
  ref: string;
  lawTitle: string;
  article: string;
  edition: string;
  text: string;
}

export interface ModelTextRecord {
  primaryKind?: PrimaryKind;
  quoteVerbatim?: boolean;
  paragraph?: string;
  supported?: boolean;
  edition?: string;
  canonicalEdition?: string;
  modelId: string;
  lawTitle: string;
  article: string;
  text: string;
}

export interface ScanTextPack {
  format: 'sizhi-search-text-pack';
  version: typeof SEARCH_TEXT_PACK_VERSION;
  upstreamCommit: string;
  kind: 'articles' | 'models';
  count: number;
  records: unknown[];
}

export const SEARCH_INDEX_SQL_VERSION = 5;
export const SEARCH_TEXT_PACK_VERSION = 3;
export const LAW_BASIS_PACK_FORMAT = 'sizhi-law-basis-pack' as const;
export const LAW_BASIS_PACK_VERSION = 1;
