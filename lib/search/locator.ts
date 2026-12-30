import { primarySource } from '../verify/primary-source.ts';
import { acceptsSearchEdition, fullStats, pageWindow } from './page.ts';
import { formatArticleDisplay } from '../graph/types.ts';
import { queryLocator } from '../bridge/catalog-match.ts';
import { articleSections, lawNameAliases, normalizeLawName, paragraphRanges, parseArticleNumber, parseParagraph } from '../verify/citation.ts';
import { normalizeSearchText, findBestRawSnippet } from './normalize.ts';
import type {
  ArticleHit, ArticleTextRecord, ModelHit, ModelTextRecord,
  SearchEngineKind, SearchRequest, SearchResponse, SearchScope,
} from './types.ts';

type Row = ArticleTextRecord | ModelTextRecord;
export type LocatorSource<T> = {
  titles: readonly string[];
  load: (article: string, titles?: readonly string[]) => Promise<T[]> | T[];
};

const references = /(?:《([^》\n]{1,160})》[ \t　]*)?(第[零〇一二三四五六七八九十百千万两0-9]+条(?:之[零〇一二三四五六七八九十百千万两0-9]+)?)/g;

/** The owning article always comes from the structured field. Text can only add references. */
export function articleKeys(row: Row) {
  const result = new Set<string>();
  const direct = parseArticleNumber(row.article);
  if (direct && ('modelId' in row || row.source?.level !== 'document')) result.add(direct);
  for (const m of row.text.matchAll(references)) {
    if (m[1] && !sharesAlias(row.lawTitle, m[1])) continue;
    const number = parseArticleNumber(m[2]);
    if (number) result.add(number);
  }
  return result;
}

export function inMemoryLocator<T extends Row>(records: readonly T[]): LocatorSource<T> {
  const byArticle = new Map<string, Map<string, T[]>>();
  const titles = new Set<string>();
  for (const record of records) {
    titles.add(record.lawTitle);
    for (const article of articleKeys(record)) {
      let byTitle = byArticle.get(article);
      if (!byTitle) { byTitle = new Map(); byArticle.set(article, byTitle); }
      const rows = byTitle.get(record.lawTitle);
      if (rows) rows.push(record);
      else byTitle.set(record.lawTitle, [record]);
    }
  }
  return { titles: [...titles], load(article, names) {
    const index = byArticle.get(article);
    if (!index) return [];
    return names ? names.flatMap(n => index.get(n) ?? []) : [...index.values()].flat();
  } };
}

function sharesAlias(a: string, b: string) {
  const names = lawNameAliases(a);
  return lawNameAliases(b).some(n => names.includes(n));
}

function paragraphText(row: ArticleTextRecord, paragraph?: string) {
  if (!paragraph) return { text: row.text, source: row.source };
  const section = articleSections(row.text, { file: row.ref, article: row.article })
    .find(s => s.article === parseArticleNumber(row.article));
  if (!section) return;
  const parts = paragraphRanges(row.text, section).filter(x => x.paragraph === paragraph);
  if (!parts.length) return;
  const { start } = parts[0];
  const { end } = parts[parts.length - 1];
  return { text: row.text.slice(start, end), source: row.source
    && { ...row.source, start: row.source.start + start, end: row.source.start + end } };
}

function resolveTitles(req: SearchRequest, all: string[], title?: string) {
  const filter = normalizeSearchText(req.lawTitle);
  const filtered = !filter ? all : all.filter(t => req.exactLawTitle
    ? normalizeSearchText(t) === filter : normalizeSearchText(t).includes(filter));
  if (!title) return { titles: filter ? filtered : undefined };
  const canonical = normalizeLawName(title);
  const exact = filtered.filter(t => normalizeLawName(t) === canonical);
  const titles = exact.length ? exact : filtered.filter(t => sharesAlias(t, title));
  if (titles.length === 1) return { titles };
  const candidates = titles.length ? titles : filtered.filter(t => normalizeLawName(t).includes(canonical));
  return { titles: [], candidates };
}

interface Sources {
  articles?: () => LocatorSource<ArticleTextRecord> | Promise<LocatorSource<ArticleTextRecord>>;
  models?: () => LocatorSource<ModelTextRecord> | Promise<LocatorSource<ModelTextRecord>>;
}

export async function locateArticle(req: SearchRequest, scope: SearchScope, engine: SearchEngineKind,
  sources: Sources): Promise<SearchResponse | undefined> {
  const q = queryLocator(req.query);
  if (!q) return;
  if (req.exactLawTitle && !normalizeSearchText(req.lawTitle)) throw new Error('exactLawTitle=true 时必须同时提供非空 lawTitle');
  const [articles, models] = await Promise.all([
    scope === 'models' ? undefined : sources.articles?.(),
    scope === 'articles' ? undefined : sources.models?.(),
  ]);
  const all = [...new Set([...(articles?.titles ?? []), ...(models?.titles ?? [])])];
  const { titles, candidates } = resolveTitles(req, all, q.lawTitle);
  const [ar, mr] = titles?.length === 0 ? [[], []] : await Promise.all([
    articles?.load(q.article, titles) ?? [],
    models?.load(q.article, titles) ?? [],
  ]);

  const articleHits: ArticleHit[] = [];
  const modelHits: ModelHit[] = [];
  const relatedArticles: ArticleHit[] = [];
  const relatedModels: ModelHit[] = [];
  const label = formatArticleDisplay(q.article.replace('之', '_'));
  for (const row of ar) {
    if (!acceptsSearchEdition(req, row)) continue;
    const direct = row.source?.level !== 'document' && parseArticleNumber(row.article) === q.article;
    const part = paragraphText(row, direct ? q.paragraph : undefined);
    if (!part) continue;
    (direct ? articleHits : relatedArticles).push({
      ref: row.ref, lawTitle: row.lawTitle, article: row.article, edition: row.edition,
      source: part.source, ...(direct && q.paragraph ? { paragraph: q.paragraph } : {}),
      snippet: findBestRawSnippet(part.text, direct ? [] : [label]), score: direct ? 1 : 0,
      matchReason: direct ? (q.paragraph ? '法名、条号与款号定位' : '条号定位') : '其他正文提及该条号，仅作线索',
    });
  }

  for (const row of mr) {
    if (!acceptsSearchEdition(req, row)) continue;
    const owns = parseArticleNumber(row.article) === q.article;
    const direct = owns && (!q.paragraph || parseParagraph(row.paragraph)?.split('.')[0] === q.paragraph);
    (direct ? modelHits : relatedModels).push({
      modelId: row.modelId, lawTitle: row.lawTitle, article: row.article, paragraph: row.paragraph,
      primarySource: row.primaryKind ? primarySource(row.primaryKind) : undefined, quoteVerbatim: row.quoteVerbatim,
      supported: row.supported, edition: row.edition, canonicalEdition: row.canonicalEdition,
      snippet: findBestRawSnippet(row.text, direct ? [] : [label]), score: direct ? 1 : 0,
      matchReason: direct ? '模型归属字段直接匹配' : owns ? '同条其他款或未标明款号' : '模型说明提及该条号，仅作线索',
    });
  }
  const byModel = (a: ModelHit, b: ModelHit) => a.modelId.localeCompare(b.modelId, 'en');
  const byFile = (a: ArticleHit, b: ArticleHit) => a.ref.localeCompare(b.ref, 'en') || (a.source?.start ?? 0) - (b.source?.start ?? 0);
  const { limit, offset: start } = pageWindow(req);
  const total = articleHits.length + modelHits.length;
  const related = relatedArticles.length + relatedModels.length;
  return {
    engine, query: req.query, scope, ...fullStats(req, ar.length + mr.length, articleHits.length, modelHits.length),
    articleHits: articleHits.sort(byFile).slice(start, start + limit),
    modelHits: modelHits.sort(byModel).slice(start, start + limit),
    location: {
      ...q, status: total ? 'matched' : candidates?.length ? 'choose-law' : 'not-found',
      ...(candidates?.length ? { candidates: candidates.sort().slice(0, 20), candidateCount: candidates.length } : {}),
      ...(articles ? { articles: articleHits.length } : {}),
      ...(models ? { models: modelHits.length, runnable: modelHits.filter(hit => hit.supported).length } : {}),
    },
    ...(related ? { related: {
      articleHits: relatedArticles.sort(byFile).slice(0, limit),
      modelHits: relatedModels.sort(byModel).slice(0, limit),
      articleCount: relatedArticles.length, modelCount: relatedModels.length,
    } } : {}),
  };
}

export function locationSummary(location: NonNullable<SearchResponse['location']>) {
  const { articles, models, runnable, status, candidateCount } = location;
  if (status === 'choose-law') return `法名未能唯一定位，请核对 ${candidateCount} 个可能的全称。`;
  if (status === 'not-found') return '指定范围未找到条款归属完全匹配的记录。';
  if (models === undefined) return '已定位本条原文，当前仅查法条。';
  const state = models && !runnable ? ' · 暂不可算' : '';
  if (articles === undefined) return `已定位候选模型，当前仅查模型${state}`;
  if (!models) return '仅有原文，未找到归属本条款的模型。';
  if (!articles) return `仅有候选模型，未定位到该条款原文${state}`;
  return `已定位原文 ${articles} 条 · 候选模型 ${models} 个 · 可算 ${runnable} 个`;
}
