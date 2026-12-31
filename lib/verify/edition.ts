import type { CorpusLawEntry } from './citation.ts';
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
