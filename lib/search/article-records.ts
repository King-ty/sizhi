import type { CorpusFileEntry } from '../verify/types.ts';
import { articleFromPath, articleSections, parseArticleNumber } from '../verify/citation.ts';
import type { ArticleTextRecord } from './types.ts';

const boundary = /^[ \t　]*(?:#{1,6}[ \t]*)?(第[0-9零〇一二三四五六七八九十百千万两]+[编章节]|附[件录表][0-9一二三四五六七八九十]*)(?=[\s：:]|$)/gm;

function follows(previous: string, next: string) {
  const [a, b = 0] = previous.split('之').map(Number);
  const [c, d = 0] = next.split('之').map(Number);
  return a < c || (a === c && b < d);
}

/** All positions address the unmodified string of a digest-verified corpus file. */
export function articleRecords(file: CorpusFileEntry, law: { key: string; lawIds?: string[]; canonicalTitle: string; edition?: string }): ArticleTextRecord[] {
  const { text } = file;
  const row = (start: number, end: number, article = ''): ArticleTextRecord => ({
    ref: file.file, lawTitle: law.canonicalTitle, edition: law.edition || '',
    article: article.replace('之', '_'), text: text.slice(start, end),
    source: { lawKey: law.key, lawId: law.lawIds?.[0], level: article ? 'article' : 'document', sha256: file.sha256, start, end,
      ...(file.reconstruction ? { reconstruction: file.reconstruction } : {}) },
  });
  const document = () => [row(0, text.length)];
  const dedicated = articleFromPath(file.file);
  const declared = parseArticleNumber(file.article);
  // Some upstream metadata stores only the base number for inserted articles.
  if (dedicated && declared && dedicated !== declared && !dedicated.startsWith(`${declared}之`)) return document();
  const sections = articleSections(text, file);
  if (dedicated) return sections[0].article === dedicated ? [row(0, text.length, dedicated)] : document();
  if (!sections[0].article) return document();

  // A numbered contents list may precede a second, complete sequence. Ambiguous
  // repeats, reversals and headings with no body do not justify a numbered hit.
  const contents = /^[ \t　#]*目[ \t　]*录[ \t　]*\r?$/m.exec(text);
  if (contents && contents.index < sections[0].start) {
    const restart = sections.findIndex((s, i) => i > 0 && s.article === sections[0].article);
    if (restart > 0) sections.splice(0, restart);
    else if (!/^[ \t　#]*(正文|第[一二三四五六七八九十百]+[编章节])/m.test(text.slice(contents.index, sections[0].start))) return document();
  }
  const markers = [...text.matchAll(boundary)];
  const rows: ArticleTextRecord[] = [];
  const first = sections[0].start;
  // Retain substantive unnumbered decisions preceding a separate numbered text.
  if (/^[ \t　]*(?:一、|序言\s*$)/m.test(text.slice(0, first))) rows.push(row(0, first));
  for (const [i, part] of sections.entries()) {
    if (!part.article || (i && !follows(sections[i - 1].article!, part.article))) return document();
    const stop = markers.find(m => m.index >= part.bodyStart && m.index < part.end);
    const rawEnd = stop?.index ?? part.end;
    const body = text.slice(part.bodyStart, rawEnd).replace(/[\s#]+$/, '');
    if (!body.trim() || /^[.．…·　 \t]+\d+$/.test(body)) return document();
    rows.push(row(part.start, part.bodyStart + body.length, part.article));
    if (stop?.[1].startsWith('附')) {
      rows.push(row(stop.index, text.length));
      break;
    }
  }
  return rows;
}
