import { primarySource } from '../verify/primary-source.ts';
import { sharedLoad } from '../bridge/shared-load.ts';
import { acceptsSearchEdition, fullStats, pageWindow } from './page.ts';
import { inMemoryLocator, locateArticle, type LocatorSource } from './locator.ts';
import { CrossArticleCollector } from './cross-article.ts';
import type {
  ArticleHit,
  ArticleTextRecord,
  ModelHit,
  ModelTextRecord,
  SearchEngine,
  SearchRequest,
  SearchResponse,
  SearchScope,
} from './types.ts';
import { findBestRawSnippet, normalizeSearchText, splitQueryTerms } from './normalize.ts';

interface PreparedItem<T> {
  raw: T;
  ref: string;
  lawTitle: string;
  article: string;
  edition?: string;
  ntext: string;
  ntitle: string;
}

export function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let cnt = 0;
  let pos = haystack.indexOf(needle);
  while (pos !== -1) {
    cnt += 1;
    if (cnt >= 50) break;
    pos = haystack.indexOf(needle, pos + needle.length);
  }
  return cnt;
}

export function transparentScore(ntext: string, ntitle: string, terms: string[], fullNormQuery: string): { score: number; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];
  let titleHits = 0;
  let totalCnt = 0;
  for (const t of terms) {
    if (ntitle.includes(t)) titleHits += 1;
    const c = countOccurrences(ntext, t);
    totalCnt += c;
    const first = ntext.indexOf(t);
    score += c * 4 + (c > 0 ? 8 * (1 - Math.min(first / 4000, 1)) : 0);
  }
  if (titleHits > 0) {
    score += titleHits * 40;
    reasons.push(titleHits === terms.length ? '法律名称命中关键词' : '法律名称部分命中关键词');
  }
  if (fullNormQuery && terms.length > 0 && ntext.includes(fullNormQuery)) {
    score += 60;
    reasons.push('原文完整连续命中查询短语');
  } else {
    reasons.push(`原文共命中关键词 ${totalCnt} 处`);
  }
  return { score: Math.round(score * 100) / 100, reasons };
}

export function extractSnippetFromRaw(rawText: string, ntext: string, terms: string[], fullNormQuery: string): string {
  void ntext;
  return findBestRawSnippet(rawText, terms, fullNormQuery);
}

function toScope(s?: SearchScope): SearchScope {
  return s === 'models' || s === 'articles' ? s : 'all';
}

export class ScanSearchEngine implements SearchEngine {
  readonly kind = 'scan' as const;
  private articleIndex?: LocatorSource<ArticleTextRecord>;
  private modelIndex?: LocatorSource<ModelTextRecord>;
  private readonly loadArticles: () => Promise<PreparedItem<ArticleTextRecord>[]>;
  private readonly loadModels: () => Promise<PreparedItem<ModelTextRecord>[]>;

  constructor(data: { articles: ArticleTextRecord[] | (() => Promise<ArticleTextRecord[]>);
    models: ModelTextRecord[] | (() => Promise<ModelTextRecord[]>) }) {
    this.loadArticles = sharedLoad(async () => {
      const rows = typeof data.articles === 'function' ? await data.articles() : data.articles;
      return rows.map(a => ({ raw: a, ref: a.ref, lawTitle: a.lawTitle, article: a.article, edition: a.edition,
        ntext: normalizeSearchText(a.text), ntitle: normalizeSearchText(a.lawTitle) }));
    });
    this.loadModels = sharedLoad(async () => {
      const rows = typeof data.models === 'function' ? await data.models() : data.models;
      return rows.map(m => ({ raw: m, ref: m.modelId, lawTitle: m.lawTitle, article: m.article, edition: m.edition,
        ntext: normalizeSearchText(m.text), ntitle: normalizeSearchText(m.lawTitle) }));
    });
  }

  async search(req: SearchRequest): Promise<SearchResponse> {
    const terms = splitQueryTerms(req.query);
    const scope = toScope(req.scope);
    const [articles, models] = await Promise.all([
      scope === 'models' ? [] : this.loadArticles(), scope === 'articles' ? [] : this.loadModels(),
    ]);
    const direct = await locateArticle(req, scope, this.kind, {
      articles: () => this.articleIndex ??= inMemoryLocator(articles.map(a => a.raw)),
      models: () => this.modelIndex ??= inMemoryLocator(models.map(m => m.raw)),
    });
    if (direct) return direct;
    const { limit, offset } = pageWindow(req);
    const fullNormQuery = normalizeSearchText(terms.join(''));
    const lawFilter = req.lawTitle ? normalizeSearchText(req.lawTitle) : '';
    if (req.exactLawTitle && !lawFilter) throw new Error('exactLawTitle=true 时必须同时提供非空 lawTitle');
    const lawMatches = (ntitle: string): boolean => {
      if (!lawFilter) return true;
      return req.exactLawTitle ? ntitle === lawFilter : ntitle.includes(lawFilter);
    };

    const articleHits: ArticleHit[] = [];
    const modelHits: ModelHit[] = [];
    let scannedRecords = 0;

    if (scope !== 'models') {
      for (const item of articles) {
        scannedRecords += 1;
        if (!lawMatches(item.ntitle) || !acceptsSearchEdition(req, item.raw)) continue;
        if (!terms.every((t) => item.ntext.includes(t) || item.ntitle.includes(t))) continue;
        const { score, reasons } = transparentScore(item.ntext, item.ntitle, terms, fullNormQuery);
        articleHits.push({
          ref: item.ref, source: item.raw.source,
          lawTitle: item.lawTitle,
          article: item.article,
          edition: item.edition,
          snippet: extractSnippetFromRaw(item.raw.text, item.ntext, terms, fullNormQuery),
          score,
          matchReason: reasons.join('；'),
        });
      }
    }

    const cross = new CrossArticleCollector(terms);
    if (scope !== 'models' && terms.length > 1 && !articleHits.some(h => h.article)) {
      for (const item of articles) {
        if (lawMatches(item.ntitle) && acceptsSearchEdition(req, item.raw)) cross.add(item.raw, item.ntext, item.ntitle);
      }
    }
    const hints = cross.finish();
    if (scope !== 'articles') {
      for (const item of models) {
        scannedRecords += 1;
        if (!lawMatches(item.ntitle) || !acceptsSearchEdition(req, item.raw)) continue;
        if (!terms.every((t) => item.ntext.includes(t) || item.ntitle.includes(t))) continue;
        const { score, reasons } = transparentScore(item.ntext, item.ntitle, terms, fullNormQuery);
        modelHits.push({
          primarySource: item.raw.primaryKind ? primarySource(item.raw.primaryKind) : undefined, quoteVerbatim: item.raw.quoteVerbatim,
          modelId: item.ref, paragraph: item.raw.paragraph, supported: item.raw.supported,
          edition: item.raw.edition, canonicalEdition: item.raw.canonicalEdition,
          lawTitle: item.lawTitle,
          article: item.article,
          snippet: extractSnippetFromRaw(item.raw.text, item.ntext, terms, fullNormQuery),
          score,
          matchReason: reasons.join('；'),
        });
      }
    }

    const sortFn = <T extends { score: number }>(a: T, b: T, ka: string, kb: string) => (b.score - a.score) || ka.localeCompare(kb, 'en');
    articleHits.sort((a, b) => sortFn(a, b, `${a.lawTitle}#${a.ref}#${a.source?.start}`, `${b.lawTitle}#${b.ref}#${b.source?.start}`));
    modelHits.sort((a, b) => sortFn(a, b, a.modelId, b.modelId));

    return {
      engine: 'scan',
      ...(hints.length ? { crossArticleHints: hints } : {}),
      query: req.query,
      scope,
      articleHits: articleHits.slice(offset, offset + limit),
      modelHits: modelHits.slice(offset, offset + limit),
      ...fullStats(req, scannedRecords, articleHits.length, modelHits.length),
    };
  }
}
