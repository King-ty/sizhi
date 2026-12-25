import type { CorpusFileEntry } from './types.ts';
import { chineseToInt } from './numbers.ts';
import { normWs } from './text.ts';

export interface CorpusLawEntry {
  key: string;
  lawIds: string[];
  titles: string[];
  canonicalTitle: string;
  edition?: string;
  effective?: string;
  pack: string;
  fileCount: number;
}

export interface CorpusRegistry {
  format: 'sizhi-corpus-registry';
  version: 1;
  upstreamCommit: string;
  laws: CorpusLawEntry[];
}

export interface CorpusPack {
  format: 'sizhi-corpus-pack';
  key: string;
  files: CorpusFileEntry[];
}

export interface CorpusPackResolver {
  registry: CorpusRegistry;
  loadPackFiles: (packPath: string) => Promise<CorpusFileEntry[]>;
  searchAllPacks?: () => Promise<CorpusFileEntry[]>;
}

export function normalizeLawName(raw: string): string {
  return raw
    .replace(/[《》<>「」\s\u3000]/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .trim();
}

export function lawNameAliases(title: string): string[] {
  const base = normalizeLawName(title);
  const out = new Set<string>();
  if (!base) return [];
  out.add(base);
  if (base.startsWith('中华人民共和国') && base.length > 7) {
    out.add(base.slice(7));
  }
  return [...out];
}

export function parseArticleNumber(raw: string | number | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const s = String(raw).trim();
  if (!s) return undefined;
  const m = /^第?\s*([0-9零〇一二三四五六七八九十百千万两]+)\s*条?(?:\s*之\s*([0-9零〇一二三四五六七八九十百千万两]+))?/.exec(s);
  if (!m) return s;
  const baseInt = chineseToInt(m[1]);
  if (baseInt === null) return s;
  const base = String(baseInt);
  if (m[2]) {
    const sufInt = chineseToInt(m[2]);
    return `${base}之${sufInt !== null ? sufInt : m[2]}`;
  }
  return base;
}

export function parseCitationText(citation: string): { lawTitle?: string; article?: string } {
  const book = /《([^》]+)》/.exec(citation);
  const art = /第\s*([0-9零〇一二三四五六七八九十百千万两]+)\s*条(?:\s*之\s*([一二三四五六七八九十\d]+))?/.exec(citation);
  const lawTitle = book ? book[1].trim() : undefined;
  let article: string | undefined;
  if (art) {
    const num = parseArticleNumber(art[1]);
    article = art[2] ? `${num}之${art[2]}` : num;
  }
  return { lawTitle, article };
}

export type ResolveLawResult =
  | { status: 'matched'; laws: CorpusLawEntry[] }
  | { status: 'not-found' }
  | { status: 'ambiguous'; candidates: CorpusLawEntry[] };

export function resolveLawInRegistry(
  registry: CorpusRegistry,
  input: { lawId?: string; lawTitle?: string; citation?: string },
): ResolveLawResult {
  if (input.lawId) {
    const hit = registry.laws.filter((l) => l.lawIds.includes(input.lawId!) || l.key === input.lawId);
    if (hit.length > 0) return { status: 'matched', laws: hit };
    return { status: 'not-found' };
  }

  let rawName = input.lawTitle;
  if (!rawName && input.citation) {
    rawName = parseCitationText(input.citation).lawTitle;
  }
  if (!rawName || !rawName.trim()) {
    return { status: 'not-found' };
  }

  const targetAliases = lawNameAliases(rawName);
  const normalizedTargets = new Set(targetAliases.map(normalizeLawName));

  // Exact title match first, then alias (short-name) match.
  const exactHits = registry.laws.filter((l) =>
    l.titles.some((t) => normalizedTargets.has(normalizeLawName(t))),
  );
  if (exactHits.length === 0) return { status: 'not-found' };

  const canonicalSet = new Set(exactHits.map((l) => normalizeLawName(l.canonicalTitle)));
  if (canonicalSet.size > 1) {
    return { status: 'ambiguous', candidates: exactHits };
  }
  return { status: 'matched', laws: exactHits };
}

function articleHeadersInText(lawText: string): { pos: number; article: string; lineStart: number }[] {
  const out: { pos: number; article: string; lineStart: number }[] = [];
  const re = /^[ \t#]{0,6}第([0-9零〇一二三四五六七八九十百千万两]+)条(?=[ \t\u3000]|$)/gm;
  for (const m of lawText.matchAll(re)) {
    const art = parseArticleNumber(m[1]);
    if (art !== undefined) {
      const lineStart = (m.index ?? 0) + m[0].indexOf('第');
      out.push({ pos: lineStart, article: art, lineStart });
    }
  }
  return out.sort((a, b) => a.pos - b.pos);
}

export function findQuotedArticleInText(lawText: string, quoteText: string): string | undefined {
  const nq = normWs(quoteText);
  if (!nq) return undefined;
  const normChars: string[] = [];
  const rawIdx: number[] = [];
  for (let i = 0; i < lawText.length; i += 1) {
    if (!/[\s\u3000\u00a0\u200b]/.test(lawText[i])) {
      normChars.push(lawText[i]);
      rawIdx.push(i);
    }
  }
  const nIdx = normChars.join('').indexOf(nq);
  if (nIdx < 0) return undefined;
  const rawStart = rawIdx[nIdx];
  const headers = articleHeadersInText(lawText);
  let cur: string | undefined;
  for (const h of headers) {
    if (h.pos <= rawStart) cur = h.article;
    else break;
  }
  return cur;
}

export function extractArticleTextByLabel(lawText: string, articleRaw: string | undefined): string | undefined {
  if (articleRaw === undefined) return undefined;
  const art = parseArticleNumber(articleRaw);
  const headers = articleHeadersInText(lawText);
  for (let i = 0; i < headers.length; i += 1) {
    if (headers[i].article === art) {
      const start = headers[i].lineStart;
      const end = i + 1 < headers.length ? headers[i + 1].lineStart : lawText.length;
      return lawText.slice(start, end).trim().slice(0, 1500);
    }
  }
  return undefined;
}

export function articleMatchesFile(a: string | undefined, file: CorpusFileEntry): boolean {
  if (a === undefined) return true;
  const baseOf = (s: string) => s.split(/[之_]/)[0];
  if (file.article !== undefined) {
    return parseArticleNumber(baseOf(file.article)) === parseArticleNumber(baseOf(a));
  }
  const m = /第0*(\d+)条/.exec(file.file);
  return m ? parseArticleNumber(m[1]) === parseArticleNumber(baseOf(a)) : true;
}
