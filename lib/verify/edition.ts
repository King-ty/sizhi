import { parseArticleNumber, type CorpusLawEntry } from './citation.ts';
import type { CorpusFileEntry } from './types.ts';

/** Dates are aliases only within an identified article and its locked source. */
export function sourceEdition(law: CorpusLawEntry, file: CorpusFileEntry, article?: string) {
  const canonical = law.edition || law.effective;
  const dates = new Set<string>();
  if (canonical) dates.add(canonical);
  if (law.effective && article && file.file && /^[a-f0-9]{64}$/i.test(file.sha256)) dates.add(law.effective);
  return { canonical, dates: [...dates], article, lawKey: law.key, path: file.file, sha256: file.sha256 };
}

export type SourceEdition = ReturnType<typeof sourceEdition>;

export function sameSourceEdition(a: SourceEdition, b: SourceEdition): boolean {
  return !!a.article && !!a.sha256 && !!a.path && a.lawKey === b.lawKey && a.article === b.article
    && a.path === b.path && a.sha256 === b.sha256 && !!a.canonical && a.canonical === b.canonical;
}

export interface EditionLink {
  canonical: string;
  dates: string[];
  /** Optional explicit, dated status evidence. Publication/effective dates alone never imply currency. */
  current?: { asOf: string; source: string };
}

export function validEditionLink(value: unknown): value is EditionLink {
  const link = value as EditionLink;
  const date = (d: string) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
  return !!link && date(link.canonical) && Array.isArray(link.dates) && link.dates.includes(link.canonical)
    && link.dates.every(date) && (!link.current || (date(link.current.asOf)
      && typeof link.current.source === 'string' && /^https:\/\/[^/\s]+\/\S+$/.test(link.current.source)));
}

type ModelEdition = {
  lawId: string; article: string; edition: string; sourceStatus?: string; quoteFileSha256?: string; quoteSourceFile?: string;
  quoteLocation?: { lawKey: string; article?: string; edition?: string }; editionLink?: EditionLink;
};
type LockedSource = { law: CorpusLawEntry; file: CorpusFileEntry };

/** Only collapse aliases proven against one locked article. An ambiguous group gets no link. */
export function linkModelEditions(models: ModelEdition[], sources: ReadonlyMap<string, LockedSource>) {
  const groups = new Map<string, { evidence: SourceEdition; members: ModelEdition[]; ambiguous: boolean; law: CorpusLawEntry }>();
  for (const m of models) {
    delete m.editionLink;
    const source = sources.get(m.quoteSourceFile ?? '');
    const location = m.quoteLocation;
    if (m.sourceStatus !== 'verified' || !location?.article || location.article !== parseArticleNumber(m.article)
        || !source || source.law.key !== location.lawKey || !/^[a-f0-9]{64}$/.test(source.file.sha256)
        || source.file.sha256 !== m.quoteFileSha256 || source.file.file !== m.quoteSourceFile) continue;
    const evidence = sourceEdition(source.law, source.file, location.article);
    if (!evidence.canonical || evidence.canonical !== location.edition || !evidence.dates.includes(m.edition)) continue;
    const key = JSON.stringify([evidence.lawKey, evidence.article, evidence.canonical]);
    const group = groups.get(key) ?? { evidence, members: [] as ModelEdition[], ambiguous: false, law: source.law };
    if (!sameSourceEdition(evidence, group.evidence)) group.ambiguous = true;
    group.members.push(m);
    groups.set(key, group);
  }
  for (const { evidence, members, ambiguous, law } of groups.values()) {
    if (ambiguous || !evidence.canonical) continue;
    const link: EditionLink = { canonical: evidence.canonical, dates: evidence.dates };
    const current = law.currentEdition;
    if (current?.edition === evidence.canonical && current.asOf >= (law.effective || evidence.canonical)) {
      link.current = { asOf: current.asOf, source: current.source };
    }
    if (validEditionLink(link)) for (const m of members) m.editionLink = link;
  }
}

export function editionLabel(model: { edition?: string; canonicalEdition?: string; editionLink?: EditionLink }) {
  const canonical = model.editionLink?.canonical ?? model.canonicalEdition;
  return canonical && canonical !== model.edition ? `${canonical}（模型日期 ${model.edition}）` : model.edition || '未登记';
}
