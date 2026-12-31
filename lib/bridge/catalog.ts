import { parseArticleNumber, parseParagraph } from '../verify/citation.ts';
import { sharedLoad } from './shared-load.ts';
import type { ModelBridge, ModelSummary } from './types.ts';

export interface CatalogQuery {
  query?: string;
  lawId?: string;
  includeUnsupported?: boolean;
  limit?: number;
  offset?: number;
  all?: boolean;
}

function order(a: string, b: string) {
  return a === b ? 0 : a < b ? -1 : 1;
}

function natural(value: string | undefined, fallback: string) {
  return value ? value.split(/[之.]/).map(part => part.padStart(16, '0')).join('.') : '~' + fallback;
}

function position(model: ModelSummary) {
  const { id, lawId, lawTitle = '', edition, article, paragraph } = model;
  const number = parseArticleNumber(article);
  const articleKey = natural(number, article);
  const paragraphKey = natural(parseParagraph(paragraph), paragraph);
  const group = JSON.stringify([lawTitle, lawId, edition, number ?? id]);
  const text = [id, lawId, lawTitle, article, paragraph].join(' ').toLowerCase();
  return { model, group, articleKey, paragraphKey, text };
}
type Position = ReturnType<typeof position>;

function compare(a: Position, b: Position) {
  return order(a.model.lawTitle ?? '', b.model.lawTitle ?? '') || order(a.model.lawId, b.model.lawId)
    || order(a.model.edition, b.model.edition) || order(a.articleKey, b.articleKey)
    || order(a.paragraphKey, b.paragraphKey) || order(a.model.id, b.model.id);
}

/** Stop before the next group if it does not fit. A group larger than a page must make progress. */
export function pageByArticle<T extends { group: string }>(rows: readonly T[], offset: number, limit: number) {
  const total = rows.length;
  let end = offset;
  let splitGroup = offset > 0 && offset < total && rows[offset - 1].group === rows[offset].group;
  let remainingInGroup = 0;
  while (end < total && end - offset < limit) {
    let next = end + 1;
    while (next < total && rows[end].group === rows[next].group) next++;
    if (next - offset > limit) {
      if (end === offset) {
        end = offset + limit;
        remainingInGroup = next - end;
        splitGroup = true;
      }
      break;
    }
    end = next;
  }
  const items = rows.slice(offset, end);
  return { items, total, returned: items.length, offset, hasMore: end < total,
    nextOffset: end < total ? end : null, splitGroup, remainingInGroup };
}

/** A pinned bridge owns one ranked index. Paging never re-reads or serializes the whole directory. */
export class ModelCatalog {
  private readonly ranked: Position[];

  constructor(models: readonly ModelSummary[]) {
    this.ranked = models.map(position).sort(compare);
  }

  page(query: CatalogQuery) {
    const q = query.query?.trim().toLowerCase() ?? '';
    const selected = this.ranked.filter(({ model, text }) =>
      (query.includeUnsupported || model.supported) && (!query.lawId || model.lawId === query.lawId)
      && (!q || text.includes(q)));
    const { items, ...page } = pageByArticle(selected, query.all ? 0 : query.offset ?? 0,
      query.all ? selected.length : query.limit ?? 50);
    return { ...page, models: items.map(item => item.model) };
  }
}

const catalogs = new WeakMap<ModelBridge, () => Promise<ModelCatalog>>();

export function catalogFor(bridge: ModelBridge): Promise<ModelCatalog> {
  let load = catalogs.get(bridge);
  if (!load) {
    load = sharedLoad(async () => new ModelCatalog(await bridge.listModels({ includeUnsupported: true })));
    catalogs.set(bridge, load);
  }
  return load();
}
