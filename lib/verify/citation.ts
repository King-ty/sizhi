import type { CorpusFileEntry } from './types.ts';
import { chineseToInt } from './numbers.ts';
import { findNormalizedSpan, normWs } from './text.ts';

export interface CorpusLawEntry {
  key: string;
  lawIds: string[];
  titles: string[];
  canonicalTitle: string;
  edition?: string;
  effective?: string;
  currentEdition?: { asOf: string; edition: string; source: string };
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

const numerals = '[0-9零〇一二三四五六七八九十百千万两]+';
const label = new RegExp(`^第?(${numerals})条?(?:[之_](${numerals}))?$`);
const mention = new RegExp(`第${numerals}条(?:之${numerals})?`, 'g');

export function parseArticleNumber(raw: string | number | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const m = label.exec(normWs(String(raw)));
  if (!m) return undefined;
  const base = chineseToInt(m[1]);
  if (!base) return undefined;
  if (!m[2]) return String(base);
  const suffix = chineseToInt(m[2]);
  return suffix ? `${base}之${suffix}` : undefined;
}

export function parseParagraph(raw?: string | number): string | undefined {
  if (raw === undefined) return undefined;
  const value = normWs(String(raw)).replace(/^第/, '').replace(/款$/, '');
  const parts = value.split('.').map(chineseToInt);
  return parts.length <= 2 && parts.every(n => n && n > 0) ? parts.join('.') : undefined;
}

export type ParsedCitation = {
  lawTitle?: string; article?: string; paragraph?: string; edition?: string; ambiguous?: boolean;
};

export function parseCitationText(citation: string): ParsedCitation {
  const text = normWs(citation);
  const book = /^《(.+)》/.exec(text);
  const rest = book ? text.slice(book[0].length) : text;
  const articles = rest.match(mention) ?? [];
  const paragraphs = rest.match(new RegExp(`第${numerals}款`, 'g')) ?? [];
  const item = new RegExp(`第[（(]?(${numerals})[）)]?项`).exec(rest);
  const dates = [...rest.matchAll(/(\d{4})[-年](\d{1,2})[-月](\d{1,2})日?/g)];
  const date = dates[0];
  const prefix = !book && articles[0] ? rest.slice(0, rest.indexOf(articles[0])) : undefined;
  const para = parseParagraph(paragraphs[0]);
  const paragraph = item && para ? `${para}.${chineseToInt(item[1])}` : para;
  return {
    lawTitle: book?.[1] || prefix || undefined,
    article: parseArticleNumber(articles[0]), paragraph,
    edition: date && `${date[1]}-${date[2].padStart(2, '0')}-${date[3].padStart(2, '0')}`,
    ambiguous: articles.length > 1 || paragraphs.length > 1 || dates.length > 1
      || !!(articles.length && !parseArticleNumber(articles[0])) || !!(paragraphs.length && !para)
      || !!(item && !para) || !!book?.[1].includes('》《')
      || (!book && !articles.length && !!text) || (!!rest && !articles.length && !date),
  };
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

export type ArticleSection = { article?: string; start: number; bodyStart: number; end: number };

export function articleFromPath(file: string): string | undefined {
  const part = file.split('/').pop()?.replace(/\.(?:md|txt)$/, '');
  return part?.startsWith('第') ? parseArticleNumber(part) : undefined;
}

/** A heading or the dedicated filename identifies a section. An inline reference never does. */
export function articleSections(text: string, file?: Pick<CorpusFileEntry, 'article' | 'file'>): ArticleSection[] {
  const pathLabel = file && articleFromPath(file.file);
  const sections: ArticleSection[] = [];
  const heading = /^[ \t\u3000]*(?:#{1,6}[ \t]*)?(第[0-9零〇一二三四五六七八九十百千万两]+条(?:之[0-9零〇一二三四五六七八九十百千万两]+)?)(?=\s|$)/gm;
  for (const m of text.matchAll(heading)) {
    const article = parseArticleNumber(m[1]);
    if (!article) continue;
    if (pathLabel && sections.length) break;
    const start = m.index + m[0].indexOf('第');
    if (sections.length) sections[sections.length - 1].end = start;
    sections.push({ article, start, bodyStart: m.index + m[0].length, end: text.length });
  }
  if (!sections.length) sections.push({ article: pathLabel ?? parseArticleNumber(file?.article), start: 0, bodyStart: 0, end: text.length });
  return sections;
}

export function paragraphRanges(text: string, section: ArticleSection) {
  const body = text.slice(section.bodyStart, section.end);
  const ranges: { paragraph: string; start: number; end: number; item?: string }[] = [];
  let paragraph = 0;
  for (const m of body.matchAll(/[^\r\n]+/g)) {
    const line = m[0].trim();
    if (!line || /^(?:#|<!--|第[零〇一二三四五六七八九十百千万\d]+[章节编])/.test(line)) continue;
    const item = /^[（(]([零〇一二三四五六七八九十百千万\d]+)[)）]/.exec(line);
    if (!item || !paragraph) paragraph++;
    const start = section.bodyStart + m.index + m[0].indexOf(line);
    ranges.push({ paragraph: String(paragraph), start, end: start + line.length,
      ...(item ? { item: String(chineseToInt(item[1])) } : {}) });
  }
  return ranges;
}

export function locateQuote(text: string, section: ArticleSection, normalized: string, paragraph?: string) {
  let start = section.start, end = section.end;
  const ranges = paragraphRanges(text, section);
  if (paragraph) {
    const [para, item] = paragraph.split('.');
    const selected = ranges.filter(r => r.paragraph === para && (!item || r.item === item));
    if (!selected.length) return undefined;
    start = selected[0].start;
    end = selected[selected.length - 1].end;
  }
  const span = findNormalizedSpan(text.slice(start, end), normalized);
  if (!span) return undefined;
  const range = ranges.find(r => r.start <= span.start + start && r.end >= span.start + start);
  return { start: start + span.start, end: start + span.end, paragraph: paragraph ?? range?.paragraph };
}

export function findQuotedArticleInText(lawText: string, quoteText: string): string | undefined {
  const needle = normWs(quoteText);
  return articleSections(lawText).find(s => locateQuote(lawText, s, needle))?.article;
}

export function extractArticleTextByLabel(lawText: string, raw: string | undefined): string | undefined {
  const article = parseArticleNumber(raw);
  if (!article) return undefined;
  const section = articleSections(lawText).find(s => s.article === article);
  return section && lawText.slice(section.start, section.end).trim();
}

export function articleMatchesFile(a: string | undefined, file: CorpusFileEntry): boolean {
  if (a === undefined) return true;
  const article = parseArticleNumber(a);
  return !!article && articleSections(file.text, file).some(section => section.article === article);
}
