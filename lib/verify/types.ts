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

export interface QuoteReportItem {
  text: string;
  status: 'pass' | 'fail';
  reason?: 'not-found-in-locked-corpus' | 'law-mismatch' | 'article-mismatch' | 'edition-mismatch';
  matchedFile?: string;
  matchedLawId?: string;
  matchedArticle?: string;
  expectedTextForTarget?: string;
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

export interface EvidenceReportItem {
  modelId: string;
  argIndex: number;
  status: 'pass' | 'fail' | 'skipped';
  excerpt: string;
  materialId?: string;
  matchedMaterialId?: string;
  message: string;
}

export interface RobustnessReportItem {
  modelId: string;
  status: 'pass-exhaustive' | 'fail' | 'partial' | 'skipped';
  testedCount: number;
  totalCount: number;
  exhaustive: boolean;
  counterexample?: { args: JsonValue[]; actualResult: JsonValue };
  message: string;
}

export interface TemporalWarning {
  caseDate: string;
  modelId: string;
  edition?: string;
  message: string;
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
  feedbackForAgent: string[];
  boundaryNotes: string[];
}
