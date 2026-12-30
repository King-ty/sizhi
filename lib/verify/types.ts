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
  paragraph?: string;
  edition?: string;
}

type ReconstructionSource = { file: string; edition: string; sha256: string };
export type Reconstruction = {
  base: ReconstructionSource;
  amendments: ReconstructionSource[];
  scriptSha256: string;
  independentEdition: 'not-checked';
};

export interface CorpusFileEntry {
  reconstruction?: Reconstruction;
  amendment?: boolean;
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
  | 'paragraph-mismatch'
  | 'invalid-citation'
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
  suppliedEdition?: string;
  citationEdition?: string;
  matchedParagraph?: string;
  matchedSha256?: string;
  matchedRange?: { start: number; end: number };
  editionDates?: string[];
  conflicts?: { field: string; supplied: string; located: string }[];
  expectedTextForTarget?: string;
  candidates?: string[];
  message: string;
}
