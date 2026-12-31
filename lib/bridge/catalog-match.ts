import { acceptsEdition } from './catalog-editions.ts';
import { normalizeSearchText } from '../search/normalize.ts';
import { lawNameAliases, normalizeLawName, parseArticleNumber, parseParagraph } from '../verify/citation.ts';
import type { ModelSummary } from './types.ts';

export interface CatalogFilters {
  query?: string;
  lawId?: string;
  lawTitle?: string;
  edition?: string;
  article?: string | number;
  paragraph?: string | number;
  modelId?: string;
  includeUnsupported?: boolean;
}

export type Locator = { lawTitle?: string; article: string; paragraph?: string };

const label = '[0-9零〇一二三四五六七八九十百千万两]+';
const reference = new RegExp(`^(.*?)(第?${label}条(?:之${label})?)(第?${label}款)?$`);
const separated = /^(.+?)\s+(\d+(?:之\d+)?)$/;

export function queryLocator(query: string): Locator | undefined {
  if (query.length > 512) return;
  const clean = query.normalize('NFKC');
  const match = reference.exec(normalizeLawName(clean)) ?? separated.exec(clean.trim());
  if (!match) return;
  const article = parseArticleNumber(match[2]);
  const paragraph = parseParagraph(match[3]);
  if (!article || (match[3] && !paragraph)) return;
  return { lawTitle: normalizeLawName(match[1]) || undefined, article, paragraph };
}

export function byTitle(model: ModelSummary, title?: string) {
  if (!title) return true;
  const aliases = lawNameAliases(model.lawTitle ?? '');
  return lawNameAliases(title).some(alias => aliases.includes(alias));
}

export function byFields(m: ModelSummary, q: CatalogFilters) {
  return (q.includeUnsupported || m.supported)
    && (!q.lawId || q.lawId === m.lawId) && (!q.modelId || q.modelId === m.id)
    && byTitle(m, q.lawTitle)
    && acceptsEdition(m, q.edition)
    && (q.article === undefined || !!parseArticleNumber(q.article) && parseArticleNumber(q.article) === parseArticleNumber(m.article))
    && (q.paragraph === undefined || !!parseParagraph(q.paragraph) && parseParagraph(q.paragraph) === parseParagraph(m.paragraph));
}

export const normalizeQuery = (text: string) => normalizeSearchText(text.normalize('NFKC'));

const fields = ['id', 'lawId', 'lawTitle', 'article', 'paragraph'] as const;
const searchValues = new WeakMap<ModelSummary, string[]>();

export function directFields(m: ModelSummary, needle: string, locator?: Locator): string[] {
  if (locator) {
    if (!byFields(m, { ...locator, includeUnsupported: true })) return [];
    return [...(locator.lawTitle ? ['lawTitle'] : []), 'article', ...(locator.paragraph ? ['paragraph'] : [])];
  }
  let values = searchValues.get(m);
  if (!values) {
    values = fields.map(key => normalizeQuery(m[key] ?? ''));
    searchValues.set(m, values);
  }
  return fields.filter((_, index) => values[index].includes(needle));
}

/** Never use a short or empty page as evidence that the direct query missed. */
export function findModels<T extends { model: ModelSummary }>(rows: readonly T[], filters: CatalogFilters) {
  const scoped = rows.filter(({ model }) => byFields(model, filters));
  const text = filters.query ?? '';
  const needle = normalizeQuery(normalizeLawName(text));
  const locator = queryLocator(text);
  const direct = !needle ? scoped : scoped.filter(row => directFields(row.model, needle, locator).length);
  if (direct.length || !needle) {
    return { results: direct, matchMode: 'direct' as const, fallbackReason: undefined,
      hit: (m: ModelSummary): ModelSummary => needle ? { ...m, matchedFields: directFields(m, needle, locator) } : m };
  }
  const results = scoped.filter(({ model }) => normalizeQuery(model.conclusion ?? '').includes(needle));
  return { results, matchMode: 'conclusion' as const, fallbackReason: '当前筛选范围内目录字段没有直接命中，已补查上游结论。',
    hit: (m: ModelSummary): ModelSummary => ({ ...m, matchedFields: ['conclusion'] }) };
}
