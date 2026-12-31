import { locateArticle, type LocatorSource } from './locator.ts';
import type { ArticleTextRecord, ModelTextRecord } from './types.ts';
import { CrossArticleCollector } from './cross-article.ts';
import type { ArticleHit, ModelHit, SearchEngine, SearchRequest, SearchResponse } from './types.ts';
import { findBestRawSnippet, normalizeSearchText, splitQueryTerms } from './normalize.ts';
import { bigramTokens, ftsMatchExpressionFromQuery } from './bigram.ts';
import { SEARCH_INDEX_SQL_VERSION } from './types.ts';

export type FtsRow = Record<string, unknown>;
export type FtsQueryExecutor = (sql: string, params: (string | number)[]) => Promise<FtsRow[]> | FtsRow[];

export interface SqliteFtsEngineOptions {
  modelsExecutor: FtsQueryExecutor;
  articlesExecutor: FtsQueryExecutor;
  expectedUpstreamCommit?: string;
}

export { bigramTokens, ftsMatchExpressionFromQuery };

export const FTS5_DDL_SQL = `
CREATE TABLE IF NOT EXISTS pack_info (k TEXT PRIMARY KEY, v TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(lawTitle, body, content='', tokenize='unicode61');
CREATE TABLE IF NOT EXISTS meta (rowid INTEGER PRIMARY KEY, ref TEXT, lawTitle TEXT, article TEXT, edition TEXT, canonicalEdition TEXT, content TEXT, source TEXT, paragraph TEXT, supported INTEGER);
CREATE TABLE IF NOT EXISTS article_keys (number TEXT, title TEXT, doc INTEGER, PRIMARY KEY(number,title,doc)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_meta_law_title ON meta(lawTitle);
`;

export const FTS5_DDL_VERSION = SEARCH_INDEX_SQL_VERSION;

function escapeLikeLiteral(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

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
        modelId: String(r.ref), lawTitle: String(r.lawTitle), article: String(r.article), edition: String(r.edition ?? ''),
        text: String(r.content), canonicalEdition: String(r.canonicalEdition ?? ''), paragraph: String(r.paragraph ?? ''), supported: !!r.supported,
      })),
    });
    if (direct) return direct;
    const limit = Math.min(Math.max(1, Math.floor(req.limit ?? 20)), 200);
    const offset = Math.max(0, Math.floor(req.offset ?? 0));
    const rawParts = (String(req.query ?? '').split(/\s+/)).map((s) => s.trim()).filter(Boolean);
    const rawTerms = splitQueryTerms(req.query);
    if (rawTerms.length === 0) throw new Error('搜索关键词不能为空');
    const matchExpr = ftsMatchExpressionFromQuery(req.query);

    const lawFilter = req.lawTitle ? `%${escapeLikeLiteral(normalizeSearchText(req.lawTitle))}%` : null;
    const exactLawFilter = req.exactLawTitle ? normalizeSearchText(req.lawTitle || '') : '';
    if (req.exactLawTitle && !exactLawFilter) throw new Error('exactLawTitle=true 时必须同时提供非空 lawTitle');
    const overfetch = (offset + limit) * 3 + 30;

    const fetchGroup = async (
      executor: FtsQueryExecutor,
    ): Promise<{ items: Array<{ row: FtsRow; rank: number; content: string; title: string }>; fetched: number }> => {
      await this.ensureVerified(executor);
      const params: (string | number)[] = [];
      let fromWhere = '';
      if (matchExpr) {
        params.push(matchExpr);
        fromWhere = 'fts JOIN meta m ON m.rowid = fts.rowid WHERE fts MATCH ?';
      } else {
        const likePat = `%${escapeLikeLiteral(rawParts[0])}%`;
        params.push(likePat, likePat);
        fromWhere = "meta m WHERE (m.content LIKE ? ESCAPE '\\' OR m.lawTitle LIKE ? ESCAPE '\\')";
      }
      if (lawFilter) {
        fromWhere += " AND m.lawTitle LIKE ? ESCAPE '\\'";
        params.push(lawFilter);
      }
      params.push(overfetch);
      const sql = `SELECT m.ref, m.lawTitle, m.article, m.edition, m.canonicalEdition, m.content, m.source, m.paragraph, m.supported, ${matchExpr ? 'bm25(fts, 4.0, 1.0)' : '0'} AS rank FROM ${fromWhere} ORDER BY rank LIMIT ?`;
      const rows = await executor(sql, params);
      const filtered = rows.filter((r) => {
        const text = normalizeSearchText(r.content);
        const title = normalizeSearchText(r.lawTitle);
        if (exactLawFilter && title !== exactLawFilter) return false;
        return rawTerms.every((t) => text.includes(t) || title.includes(t));
      });
      return {
        items: filtered.map((r) => ({ row: r, rank: Number(r.rank ?? 0), content: String(r.content ?? ''), title: String(r.lawTitle ?? '') })),
        fetched: rows.length,
      };
    };

    const articleGroup = scope !== 'models' ? await fetchGroup(this.articlesExec) : { items: [], fetched: 0 };
    const modelGroup = scope !== 'articles' ? await fetchGroup(this.modelsExec) : { items: [], fetched: 0 };

    const articleHits: ArticleHit[] = articleGroup.items.slice(offset, offset + limit).map((it) => ({
      ref: String(it.row.ref ?? ''),
      ...(it.row.source ? { source: JSON.parse(String(it.row.source)) } : {}),
      lawTitle: it.title,
      article: String(it.row.article ?? ''),
      ...(it.row.edition !== undefined && it.row.edition !== '' ? { edition: String(it.row.edition) } : {}),
      snippet: findBestRawSnippet(it.content, rawTerms, normalizeSearchText(req.query)),
      score: Math.round(-it.rank * 1000000) / 1000000,
      matchReason: 'FTS5 bm25 索引排名命中（已复核原文精确包含关键词）',
    }));

    const modelHits: ModelHit[] = modelGroup.items.slice(offset, offset + limit).map((it) => ({
      modelId: String(it.row.ref ?? ''), paragraph: String(it.row.paragraph ?? ''), supported: !!it.row.supported,
      edition: String(it.row.edition ?? ''), canonicalEdition: String(it.row.canonicalEdition ?? ''),
      lawTitle: it.title,
      article: String(it.row.article ?? ''),
      snippet: findBestRawSnippet(it.content, rawTerms, normalizeSearchText(req.query)),
      score: Math.round(-it.rank * 1000000) / 1000000,
      matchReason: 'FTS5 bm25 模型说明排名命中（已复核精确包含关键词）',
    }));

    const hints = scope !== 'models' && rawTerms.length > 1 && !articleGroup.items.some(it => it.row.article)
      ? await this.crossArticleHints(req, rawTerms) : [];
    return {
      engine: 'sqlite-fts5',
      ...(hints.length ? { crossArticleHints: hints } : {}),
      query: req.query,
      scope,
      articleHits,
      modelHits,
      stats: {
        scannedRecords: articleGroup.fetched + modelGroup.fetched,
        matchedRecords: articleGroup.items.length + modelGroup.items.length,
      },
    };
  }
}
