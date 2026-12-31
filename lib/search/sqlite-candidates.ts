import { necessaryPairs } from './bigram.ts';
import { normalizeSearchText } from './normalize.ts';
import { acceptsSearchEdition, pageWindow } from './page.ts';
import type { FtsQueryExecutor, FtsRow } from './sqlite-fts5-engine.ts';
import type { SearchRequest } from './types.ts';

type Candidate = { row: FtsRow; title: string; content: string; rank: number };

function lawPredicate(req: SearchRequest, params: (string | number)[]) {
  const filter = normalizeSearchText(req.lawTitle);
  if (!filter) return '';
  if (req.exactLawTitle) {
    params.push(filter);
    return ' AND m.ntitle = ?';
  }
  params.push(`%${filter.replace(/[\\%_]/g, m => `\\${m}`)}%`);
  return " AND m.ntitle LIKE ? ESCAPE '\\'";
}

export function emptyCandidates() {
  return { items: [] as Candidate[], scanned: 0, matched: 0, exhausted: true, hasNumbered: false };
}

/** SQLite's callback stops the statement at the first confirmed result beyond
 * the page. Array executors (test and embedding adapters) use the same visitor. */
export async function readCandidates(executor: FtsQueryExecutor, req: SearchRequest, terms: string[]) {
  const { offset, limit } = pageWindow(req);
  const filter = normalizeSearchText(req.lawTitle);
  if (req.exactLawTitle && !filter) throw new Error('exactLawTitle=true 时必须同时提供非空 lawTitle');
  const expression = necessaryPairs(terms);
  const params: (string | number)[] = expression ? [expression] : [];
  const from = expression ? 'fts JOIN meta m ON m.rowid = fts.rowid WHERE fts MATCH ?' : 'meta m WHERE 1';
  const rank = expression ? 'bm25(fts, 4.0, 1.0)' : '0';
  const order = expression ? 'rank, m.rowid' : 'm.rowid';
  const sql = `SELECT m.*, ${rank} AS rank FROM ${from}${lawPredicate(req, params)} ORDER BY ${order}`;
  const result = emptyCandidates();
  const visit = (row: FtsRow) => {
    result.scanned++;
    const title = String(row.lawTitle ?? '');
    const ntitle = normalizeSearchText(title);
    if (filter && (req.exactLawTitle ? ntitle !== filter : !ntitle.includes(filter))) return true;
    if (!acceptsSearchEdition(req, { edition: String(row.edition ?? ''), canonicalEdition: String(row.canonicalEdition ?? '') })) return true;
    const content = String(row.content ?? '');
    const text = normalizeSearchText(content);
    if (!terms.every(term => ntitle.includes(term) || text.includes(term))) return true;
    if (row.article) result.hasNumbered = true;
    result.matched++;
    if (result.matched > offset + limit) {
      if (!req.exactTotal) result.exhausted = false;
      return result.exhausted;
    }
    if (result.matched > offset) result.items.push({ row, title, content, rank: Number(row.rank ?? 0) });
    return true;
  };
  const rows = await executor(sql, params, visit);
  for (const row of rows) if (!visit(row)) break;
  return result;
}
