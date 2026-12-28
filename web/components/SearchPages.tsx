import type { SearchPage, SearchRequest, SearchResponse } from '../../lib/search/types.ts';

function count(label: string, part: SearchPage | undefined) {
  if (!part) return null;
  const amount = part.total === undefined ? `至少 ${part.lowerBound}` : `共 ${part.total}`;
  return <span>{label}{amount} 条{part.hasMore ? '，还有更多' : ''}</span>;
}

export function SearchPages({ result, request, busy, search }: {
  result: SearchResponse;
  request: SearchRequest;
  busy: boolean;
  search: (query: SearchRequest) => void;
}) {
  const { offset, limit, articles, models } = result.page;
  const more = articles?.hasMore || models?.hasMore;
  return <div className="toolbar small" style={{ flexWrap: 'wrap', gap: 10 }} data-testid="search-pages">
    {count('法条', articles)}
    {count('模型', models)}
    {!!(more || offset) && <>
      <span>第 {Math.floor(offset / limit) + 1} 页</span>
      <button type="button" className="btn-small" disabled={busy || !offset}
        onClick={() => search({ ...request, offset: Math.max(0, offset - limit) })}>上一页</button>
      <button type="button" className="btn-small" disabled={busy || !more}
        onClick={() => search({ ...request, offset: offset + limit })}>下一页</button>
    </>}
    {!result.stats.exact && <button type="button" className="btn-small" disabled={busy}
      onClick={() => search({ ...request, exactTotal: true })}>统计完整匹配数</button>}
  </div>;
}
