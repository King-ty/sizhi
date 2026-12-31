import type { SearchPage, SearchRequest } from './types.ts';

export function pageWindow(req: SearchRequest) {
  return { offset: Math.max(0, Math.floor(req.offset ?? 0)), limit: Math.min(200, Math.max(1, Math.floor(req.limit ?? 20))) };
}

export function acceptsSearchEdition(req: SearchRequest, row: { edition?: string; canonicalEdition?: string }) {
  return !req.edition || req.edition === 'all' || row.edition === req.edition || row.canonicalEdition === req.edition;
}

export type SearchCount = { scanned: number; matched: number; exhausted: boolean };

export function searchStats(req: SearchRequest, articles: SearchCount, models: SearchCount) {
  const { offset, limit } = pageWindow(req);
  const pageFor = (count: SearchCount): SearchPage => {
    const hasMore = count.matched > offset + limit;
    return { hasMore, nextOffset: hasMore ? offset + limit : null,
      ...(count.exhausted ? { total: count.matched } : { lowerBound: count.matched }) };
  };
  return {
    stats: { scannedRecords: articles.scanned + models.scanned,
      matchedRecords: articles.matched + models.matched, exact: articles.exhausted && models.exhausted },
    page: { offset, limit, ...(req.scope !== 'models' ? { articles: pageFor(articles) } : {}),
      ...(req.scope !== 'articles' ? { models: pageFor(models) } : {}) },
  };
}

export function fullStats(req: SearchRequest, scanned: number, articleCount: number, modelCount: number) {
  return searchStats(req, { scanned, matched: articleCount, exhausted: true },
    { scanned: 0, matched: modelCount, exhausted: true });
}
