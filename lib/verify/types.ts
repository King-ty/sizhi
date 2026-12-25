import type { JsonValue } from '../bridge/types.ts';
import type { Tri } from '../ir/types.ts';
import type { ResultExtract } from '../collide/mapping.ts';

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

export interface FactEvidenceInput {
  argIndex: number;
  excerpt: string;
  materialId?: string;
}

export interface RobustnessVary {
  argIndex: number;
  candidates: JsonValue[];
}

export interface RobustnessInput {
  expectedResult: JsonValue;
  vary: RobustnessVary[];
  maxCombos?: number;
}

export interface ModelClaimInput {
  modelId: string;
  args: JsonValue[];
  expectedResult?: JsonValue;
  expectedConclusion?: Tri;
  resultExtract?: ResultExtract;
  evidence?: FactEvidenceInput[];
  robustness?: RobustnessInput;
}

export interface VerifyClaimRequest {
  format: 'rule-sandbox-verify';
  version?: 1;
  caseDate?: string;
  caseMaterials?: CaseMaterial[];
  quotes?: QuoteInput[];
  claims?: ModelClaimInput[];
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

export interface ModelReportItem {
  modelId: string;
  args: JsonValue[];
  status: 'pass' | 'fail' | 'partial' | 'skipped';
  modelStatus: 'ok' | 'not-in-precompute' | 'error';
  actualResult?: JsonValue;
  expectedResult?: JsonValue;
  actualConclusion?: Tri | null;
  expectedConclusion?: Tri;
  message: string;
}

export type AnchorStrength =
  | 'value-matched'
  | 'text-present-only'
  | 'no-number-in-excerpt'
  | 'number-mismatch';

export interface EvidenceReportItem {
  modelId: string;
  argIndex: number;
  status: 'pass' | 'fail' | 'skipped' | 'partial';
  excerpt: string;
  materialId?: string;
  matchedMaterialId?: string;
  foundInMaterial?: boolean;
  anchorStrength?: AnchorStrength;
  numbersFound?: number[];
  message: string;
}

export interface RobustnessReportItem {
  modelId: string;
  status: 'pass-exhaustive' | 'fail' | 'partial' | 'skipped';
  testedCount: number;
  totalCount: number;
  exhaustive: boolean;
  effectiveCandidates?: Record<string, JsonValue[]>;
  verifierExpanded?: boolean;
  counterexample?: { args: JsonValue[]; actualResult: JsonValue };
  message: string;
}

export interface TemporalWarning {
  caseDate: string;
  modelId: string;
  edition?: string;
  message: string;
}

export interface AnswerSummary {
  sourceKind: 'answer-text';
  detectedQuoteCount: number;
  verifiedQuoteCount: number;
  failedQuoteCount: number;
  estimatedUnverifiedClaimSentences: number;
  unverifiedClaimSentencesPreview: string[];
}

export interface VerifyReport {
  format: 'rule-sandbox-verification';
  version: 1;
  upstreamCommit: string;
  overall: 'verified' | 'partial' | 'rejected';
  counts: { pass: number; fail: number; skipped: number; partial: number };
  corpusScope: { lockedFileCount: number; upstreamCommit: string };
  temporalWarnings: TemporalWarning[];
  quoteChecks: QuoteReportItem[];
  modelChecks: ModelReportItem[];
  evidenceChecks: EvidenceReportItem[];
  robustnessChecks: RobustnessReportItem[];
  answerSummary?: AnswerSummary;
  feedbackForAgent: string[];
  boundaryNotes: string[];
}
