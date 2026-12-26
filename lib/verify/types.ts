export interface CaseMaterial {
  id: string;
  title?: string;
  text: string;
}

export interface QuoteInput {
  text: string;
  lawId?: string;
  lawTitle?: string;
  citation?: string;
  article?: string;
  edition?: string;
}

export interface CorpusFileEntry {
  file: string;
  sha256: string;
  lawId?: string;
  article?: string;
  text: string;
}

export interface CorpusBundle {
  format: 'rule-sandbox-corpus-bundle';
  upstreamCommit: string;
  files: CorpusFileEntry[];
}

export type QuoteFailReason =
  | 'not-found-in-locked-corpus'
  | 'not-found-in-law'
  | 'law-not-in-corpus'
  | 'ambiguous-law-name'
  | 'law-mismatch'
  | 'article-mismatch'
  | 'edition-mismatch';

export interface QuoteReportItem {
  text: string;
  status: 'pass' | 'fail';
  reason?: QuoteFailReason;
  matchedFile?: string;
  matchedLawId?: string;
  matchedLawTitle?: string;
  matchedArticle?: string;
  matchedEdition?: string;
  expectedTextForTarget?: string;
  candidates?: string[];
  message: string;
}
