export type SearchEngineKind = 'scan' | 'sqlite-fts5';
export type SearchScope = 'all' | 'models' | 'articles';

export interface SearchRequest {
  query: string;
  scope?: SearchScope;
  lawTitle?: string;
  limit?: number;
  offset?: number;
}

export interface ArticleHit {
  ref: string;
  lawTitle: string;
  article: string;
  edition?: string;
  snippet: string;
  score: number;
  matchReason: string;
}

export interface ModelHit {
  modelId: string;
  lawTitle: string;
  article: string;
  snippet: string;
  score: number;
  matchReason: string;
}

export interface SearchResponse {
  engine: SearchEngineKind;
  query: string;
  scope: SearchScope;
  articleHits: ArticleHit[];
  modelHits: ModelHit[];
  stats: { scannedRecords: number; matchedRecords: number };
}

export interface SearchEngine {
  readonly kind: SearchEngineKind;
  search(req: SearchRequest): Promise<SearchResponse>;
}

export interface ArticleTextRecord {
  ref: string;
  lawTitle: string;
  article: string;
  edition: string;
  text: string;
}

export interface ModelTextRecord {
  modelId: string;
  lawTitle: string;
  article: string;
  text: string;
}

export interface ScanTextPack {
  format: 'sizhi-search-text-pack';
  version: 1;
  upstreamCommit: string;
  kind: 'articles' | 'models';
  count: number;
  records: unknown[];
}

export const SEARCH_INDEX_SQL_VERSION = 1;
export const SEARCH_TEXT_PACK_VERSION = 1;
