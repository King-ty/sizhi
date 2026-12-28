import type { ModelSource, ModelSpec } from '../bridge/types.ts';
import {
  articleSections, locateQuote, normalizeLawName, parseArticleNumber,
  type ArticleSection, type CorpusLawEntry, type CorpusPackResolver,
} from './citation.ts';
import { sourceEdition } from './edition.ts';
import { normWs } from './text.ts';
import type { CorpusFileEntry } from './types.ts';

type Declaration = Pick<ModelSpec, 'lawId' | 'lawTitle' | 'edition' | 'article'>;
type LockedFile = { law: CorpusLawEntry; file: CorpusFileEntry };
export type LockedArticle = LockedFile & { section: ArticleSection };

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
  const location = model.quoteLocation;
  const hint = location ? `。相同文字见《${location.lawTitle}》${location.edition ?? '版次未登记'} 第 ${location.article} 条，仅供查阅，不能据此推定法律效果相同` : '';
  return `该版该条原文尚未核实${hint}`;
}

/** Resolve one exact declaration independently of whether a model uses a literal or a summary. */
export async function declaredArticle(model: Declaration, resolver: CorpusPackResolver): Promise<LockedArticle | undefined> {
  const article = parseArticleNumber(model.article);
  if (!article || !model.edition) return;
  const direct = resolver.registry.laws.filter(law => law.lawIds.includes(model.lawId) || law.key === model.lawId);
  const candidates = (direct.length ? direct : resolver.registry.laws).filter(law => matchesLaw(model, law));
  let found: LockedArticle | undefined;
  for (const law of candidates) {
    if (![law.edition, law.effective].includes(model.edition)) continue;
    for (const file of await resolver.loadPackFiles(law.pack)) {
      if (!file.file || !/^[a-f0-9]{64}$/i.test(file.sha256)) continue;
      for (const section of articleSections(file.text, file)) {
        if (section.article !== article || !matchesDeclaration(model, { law, file, section })) continue;
        if (found) return;
        found = { law, file, section };
      }
    }
  }
  return found;
}
