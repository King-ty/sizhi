import { parseArticleNumber, parseParagraph } from '../verify/citation.ts';
import { findModels, type CatalogFilters } from './catalog-match.ts';
import { sha256Hex } from '../selfcheck/sha256.ts';
import { canonicalEdition, editionAuthorities, lawIdentity, selectEditions } from './catalog-editions.ts';
import { sharedLoad } from './shared-load.ts';
import type { ModelBridge, ModelSummary } from './types.ts';

export interface CatalogQuery extends CatalogFilters {
  limit?: number;
  offset?: number;
  all?: boolean;
  relatedLimit?: number;
  relatedOffset?: number;
  catalogVersion?: string;
}

function order(a: string, b: string) {
  return a === b ? 0 : a < b ? -1 : 1;
}

function natural(value: string | undefined, fallback: string) {
  return value ? value.split(/[之.]/).map(part => part.padStart(16, '0')).join('.') : '~' + fallback;
}

function position(model: ModelSummary) {
  const { id, article, paragraph } = model;
  const law = lawIdentity(model);
  const edition = canonicalEdition(model);
  const number = parseArticleNumber(article);
  const articleKey = natural(number, article);
  const paragraphKey = natural(parseParagraph(paragraph), paragraph);
  const group = JSON.stringify([law, edition, number && edition && model.lawId ? number : id]);
  return { model, group, articleKey, paragraphKey, edition, law };
}
type Position = ReturnType<typeof position>;

function compare(a: Position, b: Position) {
  return order(a.model.lawTitle ?? '', b.model.lawTitle ?? '') || order(a.model.lawId, b.model.lawId)
    || order(a.edition, b.edition) || order(a.articleKey, b.articleKey)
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

export class CatalogChanged extends Error {
  constructor() { super('目录或版次依据已更新，请清除翻页位置并重新查询。'); }
}

function relatedPage(ranked: Position[], direct: Position[], items: Position[], query: CatalogQuery) {
  const offset = query.relatedOffset ?? 0;
  const limit = query.relatedLimit ?? 20;
  const ids = new Set(direct.map(v => v.model.id));
  const groups = new Map<string, Set<string>>();
  for (const row of items) {
    const paragraphs = groups.get(row.group) ?? new Set<string>();
    if (row.model.paragraph) paragraphs.add(row.paragraphKey);
    groups.set(row.group, paragraphs);
  }
  const totals = new Map<string, number>();
  const same: Position[] = [], rest: Position[] = [];
  for (const row of ranked) {
    const paragraphs = groups.get(row.group);
    if (!paragraphs || (!query.includeUnsupported && !row.model.supported)) continue;
    totals.set(row.group, (totals.get(row.group) ?? 0) + 1);
    if (ids.has(row.model.id)) continue;
    (paragraphs.has(row.paragraphKey) ? same : rest).push(row);
  }
  const related = [...same, ...rest];
  const relatedModels = related.slice(offset, offset + limit).map(({ model, group, paragraphKey }) => ({
    id: model.id, lawId: model.lawId, lawTitle: model.lawTitle, edition: model.edition, canonicalEdition: canonicalEdition(model),
    article: model.article, paragraph: model.paragraph, supported: model.supported,
    sameParagraph: groups.get(group)?.has(paragraphKey), sameArticleTotal: totals.get(group),
    conclusion: model.conclusion, sourceStatus: model.sourceStatus, quoteVerbatim: model.quoteVerbatim, primarySource: model.primarySource,
  }));
  const remaining = Math.max(0, related.length - offset - relatedModels.length);
  return { relatedModels, relatedTotal: related.length, relatedReturned: relatedModels.length,
    relatedOffset: offset, relatedRemaining: remaining, relatedHasMore: remaining > 0,
    relatedNextOffset: remaining ? offset + relatedModels.length : null };
}

/** A pinned bridge owns one ranked index. Paging never re-reads or serializes the whole directory. */
export class ModelCatalog {
  private readonly ranked: Position[];
  private readonly version: string;
  private readonly authorities: ReturnType<typeof editionAuthorities>;

  constructor(models: readonly ModelSummary[], versionId?: string) {
    this.ranked = models.map(position).sort(compare);
    this.version = versionId ?? sha256Hex(JSON.stringify(models));
    this.authorities = editionAuthorities(models);
  }

  page(query: CatalogQuery, asOf?: string) {
    const catalogVersion = sha256Hex(['article-order-v1', this.version, this.authorities.size ? asOf : ''].join('/'));
    if (query.catalogVersion && query.catalogVersion !== catalogVersion) throw new CatalogChanged();
    const { results, hit, matchMode, fallbackReason } = findModels(this.ranked, query);
    const { selected, editionPolicy } = selectEditions(results, this.authorities, query.edition, asOf);
    const { items, ...page } = pageByArticle(selected, query.all ? 0 : query.offset ?? 0,
      query.all ? selected.length : query.limit ?? 50);
    const related = relatedPage(this.ranked, selected, items, query);
    return { ...page, ...related, catalogVersion, editionPolicy, matchMode, fallbackReason,
      models: items.map(item => hit(item.model)) };
  }
}

const catalogs = new WeakMap<ModelBridge, () => Promise<ModelCatalog>>();

export function catalogFor(bridge: ModelBridge): Promise<ModelCatalog> {
  let load = catalogs.get(bridge);
  if (!load) {
    load = sharedLoad(async () => new ModelCatalog(await bridge.listModels({ includeUnsupported: true }), await bridge.getCatalogVersion?.()));
    catalogs.set(bridge, load);
  }
  return load();
}
