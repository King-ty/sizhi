import { primarySource } from '../verify/primary-source.ts';
import { emptyCandidates, readCandidates } from './sqlite-candidates.ts';
import { acceptsSearchEdition, searchStats } from './page.ts';
import { locateArticle, type LocatorSource } from './locator.ts';
import type { ArticleTextRecord, ModelTextRecord } from './types.ts';
import { CrossArticleCollector } from './cross-article.ts';
import type { ArticleHit, ModelHit, SearchEngine, SearchRequest, SearchResponse } from './types.ts';
import { findBestRawSnippet, normalizeSearchText, splitQueryTerms } from './normalize.ts';
import { bigramTokens, ftsMatchExpressionFromQuery } from './bigram.ts';
import { SEARCH_INDEX_SQL_VERSION } from './types.ts';

export type FtsRow = Record<string, unknown>;
export type FtsQueryExecutor = (sql: string, params: (string | number)[], visit?: (row: FtsRow) => boolean) => Promise<FtsRow[]> | FtsRow[];

export interface SqliteFtsEngineOptions {
  modelsExecutor: FtsQueryExecutor;
  articlesExecutor: FtsQueryExecutor;
  expectedUpstreamCommit?: string;
}

export { bigramTokens, ftsMatchExpressionFromQuery };

export const FTS5_DDL_SQL = `
CREATE TABLE IF NOT EXISTS pack_info (k TEXT PRIMARY KEY, v TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(lawTitle, body, content='', tokenize='unicode61');
CREATE TABLE IF NOT EXISTS meta (rowid INTEGER PRIMARY KEY, ref TEXT, lawTitle TEXT, article TEXT, edition TEXT, canonicalEdition TEXT, content TEXT, source TEXT, paragraph TEXT, supported INTEGER, ntitle TEXT);
CREATE TABLE IF NOT EXISTS article_keys (number TEXT, title TEXT, doc INTEGER, PRIMARY KEY(number,title,doc)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_meta_law_title ON meta(lawTitle);
`;

// Article records keep the range in source. Model rows in the separate
// model database use that column for compact source diagnostics.
function modelSource(value: unknown, raw = false) {
  if (!value) return {};
  const data = JSON.parse(String(value));
  return { ...(data.primaryKind ? (raw ? { primaryKind: data.primaryKind } : { primarySource: primarySource(data.primaryKind) }) : {}),
    ...(typeof data.quoteVerbatim === 'boolean' ? { quoteVerbatim: data.quoteVerbatim } : {}) };
}

export const FTS5_DDL_VERSION = SEARCH_INDEX_SQL_VERSION;

export class SqliteFts5Engine implements SearchEngine {
  readonly kind = 'sqlite-fts5' as const;
  private readonly modelsExec: FtsQueryExecutor;
  private readonly articlesExec: FtsQueryExecutor;
  private readonly expectedUpstreamCommit?: string;
  private readonly knownTitles = new WeakMap<FtsQueryExecutor, string[]>();
  private readonly verifiedExecs = new WeakSet<object>();

  constructor(opts: SqliteFtsEngineOptions) {
    this.modelsExec = opts.modelsExecutor;
    this.articlesExec = opts.articlesExecutor;
    this.expectedUpstreamCommit = opts.expectedUpstreamCommit;
  }

  private async ensureVerified(executor: FtsQueryExecutor): Promise<void> {
    const key = executor as unknown as object;
    if (this.verifiedExecs.has(key)) return;
    const vRows = await executor('SELECT v FROM pack_info WHERE k = ?', ['schemaVersion']);
    const schemaVersion = vRows.length > 0 ? Number(vRows[0].v) : NaN;
    if (schemaVersion !== FTS5_DDL_VERSION) {
      throw new Error(`FTS5 索引 schema 版本不匹配（期望 ${FTS5_DDL_VERSION}，实际 ${String(vRows[0]?.v ?? '<缺失>')}），拒绝读取`);
    }
    if (this.expectedUpstreamCommit) {
      const rows = await executor('SELECT v FROM pack_info WHERE k = ?', ['upstreamCommit']);
      const actual = rows.length > 0 ? String(rows[0].v ?? '') : '';
      if (actual !== this.expectedUpstreamCommit) {
        throw new Error(`FTS5 索引包上游版本 ${actual || '<缺失>'} 与当前运行语料版本 ${this.expectedUpstreamCommit} 不一致，拒绝混用（fail-closed），请重新运行一键安装更新索引`);
      }
    }
    this.verifiedExecs.add(key);
  }

  private async locator<T>(exec: FtsQueryExecutor, convert: (r: FtsRow) => T): Promise<LocatorSource<T>> {
    await this.ensureVerified(exec);
    let titles = this.knownTitles.get(exec);
    if (!titles) {
      titles = (await exec('SELECT DISTINCT lawTitle FROM meta ORDER BY lawTitle', [])).map(r => String(r.lawTitle));
      this.knownTitles.set(exec, titles);
    }
    return { titles, load: async (number, names) => {
      const filter = names ? ` AND k.title IN (${names.map(() => '?').join(',')})` : '';
      const rows = await exec(`SELECT m.* FROM article_keys k JOIN meta m ON m.rowid=k.doc WHERE k.number=?${filter} ORDER BY k.doc`,
        [number, ...(names ?? [])]);
      return rows.map(convert);
    } };
  }

  private async crossArticleHints(req: SearchRequest, terms: string[]) {
    const law = normalizeSearchText(req.lawTitle);
    const cross = new CrossArticleCollector(terms);
    let last = 0;
    for (;;) {
      const rows = await this.articlesExec(
        "SELECT rowid, ref, lawTitle, edition, article, source, content FROM meta WHERE rowid > ? AND article <> '' ORDER BY rowid LIMIT ?",
        [last, 1024]);
      for (const r of rows) {
        const title = normalizeSearchText(r.lawTitle);
        if (law && (req.exactLawTitle ? law !== title : !title.includes(law))) continue;
        if (!acceptsSearchEdition(req, { edition: String(r.edition ?? '') })) continue;
        cross.add({ ref: String(r.ref), lawTitle: String(r.lawTitle), edition: String(r.edition ?? ''),
          article: String(r.article), source: r.source ? JSON.parse(String(r.source)) : undefined, text: String(r.content) });
      }
      if (rows.length < 1024) break;
      const next = Number(rows.at(-1)?.rowid);
      if (!(next > last)) throw new Error('跨条检索游标未前进。');
      last = next;
    }
    return cross.finish();
  }

  async search(req: SearchRequest): Promise<SearchResponse> {
    const scope = req.scope === 'models' || req.scope === 'articles' ? req.scope : 'all';
    const direct = await locateArticle(req, scope, this.kind, {
      articles: () => this.locator<ArticleTextRecord>(this.articlesExec, r => ({
        ref: String(r.ref), lawTitle: String(r.lawTitle), article: String(r.article), edition: String(r.edition ?? ''),
        text: String(r.content), source: r.source ? JSON.parse(String(r.source)) : undefined,
      })),
      models: () => this.locator<ModelTextRecord>(this.modelsExec, r => ({
        ...modelSource(r.source, true), modelId: String(r.ref), lawTitle: String(r.lawTitle), article: String(r.article), edition: String(r.edition ?? ''),
        text: String(r.content), canonicalEdition: String(r.canonicalEdition ?? ''), paragraph: String(r.paragraph ?? ''), supported: !!r.supported,
      })),
    });
    if (direct) return direct;
    const rawTerms = splitQueryTerms(req.query);
    const fetchGroup = async (executor: FtsQueryExecutor) => {
      await this.ensureVerified(executor);
      return readCandidates(executor, req, rawTerms);
    };
    const articleGroup = scope !== 'models' ? await fetchGroup(this.articlesExec) : emptyCandidates();
    const modelGroup = scope !== 'articles' ? await fetchGroup(this.modelsExec) : emptyCandidates();

    const articleHits: ArticleHit[] = articleGroup.items.map((it) => ({
      ref: String(it.row.ref ?? ''),
      ...(it.row.source ? { source: JSON.parse(String(it.row.source)) } : {}),
      lawTitle: it.title,
      article: String(it.row.article ?? ''),
      ...(it.row.edition !== undefined && it.row.edition !== '' ? { edition: String(it.row.edition) } : {}),
      snippet: findBestRawSnippet(it.content, rawTerms, normalizeSearchText(req.query)),
      score: Math.round(-it.rank * 1000000) / 1000000,
      matchReason: 'SQLite 已逐条复核正文或法名完整匹配',
    }));

    const modelHits: ModelHit[] = modelGroup.items.map((it) => ({
      ...modelSource(it.row.source), modelId: String(it.row.ref ?? ''), paragraph: String(it.row.paragraph ?? ''), supported: !!it.row.supported,
      edition: String(it.row.edition ?? ''), canonicalEdition: String(it.row.canonicalEdition ?? ''),
      lawTitle: it.title,
      article: String(it.row.article ?? ''),
      snippet: findBestRawSnippet(it.content, rawTerms, normalizeSearchText(req.query)),
      score: Math.round(-it.rank * 1000000) / 1000000,
      matchReason: 'SQLite 已逐条复核模型说明或法名完整匹配',
    }));

    const hints = scope !== 'models' && rawTerms.length > 1 && !articleGroup.hasNumbered
      ? await this.crossArticleHints(req, rawTerms) : [];
    return {
      engine: 'sqlite-fts5',
      ...(hints.length ? { crossArticleHints: hints } : {}),
      query: req.query,
      scope,
      articleHits,
      modelHits,
      ...searchStats(req, articleGroup, modelGroup),
    };
  }
}
