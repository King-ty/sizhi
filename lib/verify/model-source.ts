import type { ModelSource, ModelSpec } from '../bridge/types.ts';
import {
  articleSections, locateQuote, normalizeLawName, parseArticleNumber,
  type ArticleSection, type CorpusLawEntry, type CorpusPackResolver,
} from './citation.ts';
import { sourceEdition } from './edition.ts';
import { findNormalizedSpan, normWs } from './text.ts';
import { primarySource, type PrimaryKind, type PrimarySource } from './primary-source.ts';
import type { CorpusFileEntry } from './types.ts';

type Declaration = Pick<ModelSpec, 'lawId' | 'lawTitle' | 'edition' | 'article'>
  & Partial<Pick<ModelSpec, 'paragraph' | 'quote' | 'quoteSourceFile' | 'quoteFileSha256'>>;
type LockedFile = { law: CorpusLawEntry; file: CorpusFileEntry };
export type LockedArticle = LockedFile & { section: ArticleSection; kind?: PrimaryKind };

function matchesLaw(model: Declaration, law: CorpusLawEntry): boolean {
  const idMatches = !!model.lawId && (law.lawIds.includes(model.lawId) || law.key === model.lawId);
  const title = normalizeLawName(model.lawTitle ?? '');
  if (!title) return false;
  if (!idMatches) return !law.lawIds.length && normalizeLawName(law.canonicalTitle) === title;
  return [law.canonicalTitle, ...law.titles].some(name => normalizeLawName(name) === title);
}

function matchesDeclaration(model: Declaration, { law, file, section }: LockedArticle) {
  return !!section.article && section.article === parseArticleNumber(model.article) && matchesLaw(model, law)
    && !!model.edition && sourceEdition(law, file, section.article).dates.includes(model.edition);
}

/** Build-time annotation of the original verbatim hit. Never promote a whole-file match to an article. */
export function locateModelSource(model: ModelSpec, source?: LockedFile): ModelSource {
  const unknown = { sourceStatus: 'unverified' } as const;
  if (!source || !model.quoteVerbatim || !normWs(model.quote)) return unknown;
  const { law, file } = source;
  if (model.quoteSourceFile !== file.file || !file.sha256 || file.sha256 !== model.quoteFileSha256) return unknown;
  const needle = normWs(model.quote);
  const hits = articleSections(file.text, file).filter(s => s.article && locateQuote(file.text, s, needle));
  const exact = hits.filter(section => matchesDeclaration(model, { law, file, section }));
  const unique = exact.length ? exact : hits;
  if (unique.length !== 1) return unknown;
  const { article } = unique[0];
  const edition = sourceEdition(law, file, article).canonical;
  return {
    sourceStatus: exact.length ? 'verified' : edition && parseArticleNumber(model.article) && model.edition
      ? 'different-source' : 'unverified',
    quoteLocation: { lawKey: law.key, lawTitle: law.canonicalTitle, edition, article },
  };
}

export function sourceDescription(model: ModelSource): string {
  if (model.sourceStatus === 'verified') return '引文出处与声明的法律、版次和条号一致';
  if (model.primarySource?.kind === 'attachment') return '逐字命中决议附文，条号属于附文';
  if (model.primarySource?.kind === 'unnumbered') return '逐字命中同版无条号文件中的唯一位置';
  const location = model.quoteLocation;
  const hint = location ? `。相同文字见《${location.lawTitle}》${location.edition ?? '版次未登记'} 第 ${location.article} 条，仅供查阅，不能据此推定法律效果相同` : '';
  return `该版该条原文尚未核实${hint}`;
}

export type PrimaryLookup = { info: PrimarySource; hit?: LockedArticle };

function missing(kind: PrimaryKind): PrimaryLookup { return { info: primarySource(kind) }; }

// When there is no article number, require the model's own words in exactly
// one place. A document heading or any other article is not a substitute.
function unnumbered(model: Declaration, file: CorpusFileEntry, sections: ArticleSection[], needle: string) {
  const span = findNormalizedSpan(file.text, needle);
  if (!span) return;
  const prefix = file.text.slice(0, sections[0].start);
  const intro = [...prefix.matchAll(/^\s*序[\s　]*言[ \t　]*$/gm)].at(-1);
  if (intro && span.end <= sections[0].start) {
    const from = intro.index + intro[0].length;
    const paragraphs = [...prefix.slice(from).matchAll(/[^\r\n]+/g)].filter(m => m[0].trim());
    const paragraph = paragraphs[Number(model.paragraph) - 1];
    if (!paragraph || normWs(paragraph[0]) !== needle || span.start < from + paragraph.index) return;
    return { kind: 'preamble' as const, section: { ...span, bodyStart: span.start } };
  }
  if (model.quoteSourceFile && model.quoteSourceFile !== file.file) return;
  if (model.quoteFileSha256 && model.quoteFileSha256 !== file.sha256) return;
  if (sections.length === 1 && !sections[0].article) {
    if (/^(?:#|<!--)/.test(file.text.slice(file.text.lastIndexOf('\n', span.start - 1) + 1, span.start + 1).trim())) return;
    return { kind: 'unnumbered' as const, section: { ...span, bodyStart: span.start } };
  }
  // An attached regulation is only eligible when the approving instrument
  // explicitly names it and the same file contains its separate heading.
  const title = /关于批准《([^《》]+)》的决议$/.exec(model.lawTitle ?? '')?.[1];
  if (!title || !prefix.split(/\r?\n/).some(line => line.trim() === title)) return;
  const section = sections.find(s => s.article && s.bodyStart <= span.start && span.end <= s.end);
  return section && { kind: 'attachment' as const, section };
}

/** Shared by build, interactive preview and self-check. Catalog hints never
 * authorize a report. A missing or corrupt resource must still throw. */
export async function resolvePrimary(model: Declaration, resolver: CorpusPackResolver): Promise<PrimaryLookup> {
  if (!model.edition) return missing('unknown-edition');
  const laws = resolver.registry.laws;
  const direct = laws.filter(law => law.lawIds.includes(model.lawId) || law.key === model.lawId);
  const candidates = (direct.length ? direct : laws).filter(law => matchesLaw(model, law));
  if (!candidates.length) return missing('missing-law');
  const versions = candidates.filter(law => [law.edition, law.effective].includes(model.edition));
  if (!versions.length) return missing('missing-edition');
  const article = parseArticleNumber(model.article);
  if (!article && model.article && model.article !== '0') return missing('missing-article');
  const needle = normWs(model.quote || '');
  let hits = 0;
  let found: LockedArticle | undefined;
  for (const law of versions) {
    for (const file of await resolver.loadPackFiles(law.pack)) {
      if (!file.file || !/^[a-f0-9]{64}$/i.test(file.sha256)) continue;
      const sections = articleSections(file.text, file);
      if (!article) {
        if (needle.length < 6 || !sourceEdition(law, file).dates.includes(model.edition)) continue;
        const text = normWs(file.text);
        const start = text.indexOf(needle);
        if (start < 0) continue;
        if (++hits > 1 || text.indexOf(needle, start + 1) >= 0) return missing('ambiguous');
        const match = unnumbered(model, file, sections, needle);
        if (match) found = { law, file, ...match };
        continue;
      }
      for (const section of sections) {
        if (section.article !== article || !matchesDeclaration(model, { law, file, section })) continue;
        if (++hits > 1) return missing('ambiguous');
        if ((file.reconstruction || file.amendment) && (!needle || !locateQuote(file.text, section, needle))) continue;
        const kind = file.reconstruction ? 'reconstructed' : file.amendment ? 'amendment' : 'article';
        found = { law, file, section, kind };
      }
    }
  }
  if (!found) return missing(!article && hits === 0 ? 'needs-quote' : 'missing-article');
  if (!found.file.text.slice(found.section.bodyStart, found.section.end).trim()) return missing('empty-body');
  return { info: primarySource(found.kind ?? 'article'), hit: found };
}

export async function declaredArticle(model: Declaration, resolver: CorpusPackResolver): Promise<LockedArticle | undefined> {
  return (await resolvePrimary(model, resolver)).hit;
}
