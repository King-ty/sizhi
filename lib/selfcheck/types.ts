import type { TextSpan } from '../verify/text.ts';
import type { ClockConversion } from '../bridge/filing-clock.ts';
import type { CheckResult, Unavailable } from './finite-domains.ts';
import type { ArgumentPath } from '../bridge/argument-tree.ts';
import type { IntervalMatch, NumberMatch } from '../verify/numbers.ts';
import type { JsonValue, ModelBridge, ModelSource } from '../bridge/types.ts';
import type { LogicEvalFn } from '../bridge/logic-eval.ts';
import type { CorpusBundle, QuoteInput } from '../verify/types.ts';
import type { CorpusPackResolver } from '../verify/citation.ts';

export type SelfCheckOverall = 'pass' | 'rejected';

export type SelfCheckCheckCode =
  | 'model-truth'
  | 'logic-validity'
  | 'logic-entailment'
  | 'quote-verbatim'
  | 'evidence-anchor';

export interface SelfCheckItem {
  code: SelfCheckCheckCode;
  evidenceFor?: { claimId: string; modelId: string };
  origin?: 'automatic' | 'submitted' | 'required';
  modelIds?: string[];
  quoteIndex?: number;
  modelSource?: ModelSource & { lawTitle?: string; article: string; edition: string; quoteVerbatim?: boolean;
    quoteSourceFile?: string; quoteFileSha256?: string };
  title: string;
  target: string;
  actual: JsonValue;
  expected: JsonValue;
  ok: boolean;
  reason: string;
  help: string;
}

export type VerifiedEvidence = {
  evidenceIndex: number;
  argIndex: number;
  materialId: string;
  /** UTF-16 half-open range in the named original material. */
  start: number;
  end: number;
  excerpt: string;
  numeric?: NumberMatch;
  interval?: IntervalMatch;
  period?: { periodId?: string; unit: PeriodInput['unit']; basis: { materialId: string; excerpt: string; start: number; end: number } };
};

export interface KeyFactItem {
  claimId: string;
  modelId: string;
  lawTitle?: string;
  article?: string;
  argIndex: number;
  paramName: string;
  path?: ArgumentPath;
  originalName?: string;
  originalType?: string;
  value: JsonValue;
  unknownValue: JsonValue;
  variantConclusion?: string | null;
  label: '单独缺失不影响结论' | '关键前提' | '无需核对';
  factId?: string;
  evidence: VerifiedEvidence[];
  reason: string;
  excerpt: string;
  materialId?: string;
}

export interface FactPosition { claimId: string; argIndex: number; path?: ArgumentPath }
export interface JointElimination {
  groups: { id: string; refs: FactPosition[] }[];
  excluded: (FactPosition & { reason: 'already-unknown' | 'unsupported' | 'budget' })[];
  attempts: { unknown: string[]; conclusion: string; unchanged: boolean }[];
  unavailable?: (Unavailable & { unknown: string[] })[];
  alternatives: { retain: string[]; omit: string[] }[];
  requireOneOf: string[][];
  jointBudget: number;
  totalSets: number | null;
  untestedSets: number | null;
  stop: 'complete' | 'budget' | 'no-eligible' | 'incomplete';
}

export interface DependenceReport {
  proofBatch?: import('./proof-progress.ts').ProofBatch;
  beyondLimit?: { id: string; refs: FactPosition[] }[];
  budget: number;
  groups: { id: string; refs: FactPosition[]; current: JsonValue }[];
  checks: (CheckResult & { varying: string[] })[];
  truncated: boolean;
}

export interface SelfCheckKeyFacts {
  dependence?: DependenceReport;
  joint?: JointElimination;
  irrelevant: KeyFactItem[];
  critical: KeyFactItem[];
}

export type PeriodInput = {
  periodId?: string;
  unit: 'day' | 'workday';
  basis?: { materialId: string; excerpt: string; span?: TextSpan };
};

export interface ClaimEvidenceInput {
  span?: TextSpan;
  period?: PeriodInput;
  argIndex: number;
  excerpt: string;
  materialId?: string;
}

export type SharedInput = { id: string; value: JsonValue; unit?: import('../ir/units.ts').UnitTag;
  evidence: Omit<ClaimEvidenceInput, 'argIndex'>[] };

export interface SelfCheckClaimInput {
  /** Set by the resolver only. The wire format uses {ref} in args. */
  shared?: Record<number, string>;
  scales?: Record<number, import('../ir/unit-scale.ts').UnitRatio>;
  id: string;
  modelId: string;
  args: JsonValue[];
  expectedResult?: JsonValue;
  expectedConclusion?: string;
  extract?: { field?: string; index?: number };
  evidence?: ClaimEvidenceInput[];
}

export interface SelfCheckRequest {
  variables?: SharedInput[];
  format?: string;
  conclusion: string;
  claims: SelfCheckClaimInput[];
  logic: JsonValue;
  quotes: QuoteInput[];
  caseMaterials: { id: string; title?: string; text: string }[];
}

export interface SelfCheckReproducibility {
  variables?: SharedInput[];
  sharedBindings?: { variable: string; claimId: string; modelId: string; argIndex: number;
    argument: JsonValue; ratio?: import('../ir/unit-scale.ts').UnitRatio }[];
  intervalLogic?: import('./interval-logic.ts').FormulaCoverage;
  intervals?: Record<string, import('./interval-run.ts').IntervalAssessment>;
  clockConversions?: (ClockConversion & { claimId: string; modelId: string })[];
  upstreamCommit: string;
  corpusContentHash: string;
  modelOutputs: Record<string, JsonValue>;
}

export interface SelfCheckReport {
  format: 'sizhi-selfcheck';
  version: 1;
  overall: SelfCheckOverall;
  conclusion: string;
  computedConclusion: string | null;
  upstreamCommit: string;
  reproducibility: SelfCheckReproducibility;
  reportHash: string;
  checks: SelfCheckItem[];
  keyFacts: SelfCheckKeyFacts;
  textDiagnostic: string;
  stats: {
    passed: number;
    failed: number;
    modelRuns: number;
    logicEvals: number;
  };
  boundaryNotes: string[];
}

export interface SelfCheckDeps {
  bridge: ModelBridge;
  logicEval: LogicEvalFn;
  /** Additional joint probes after all eligible single facts. */
  jointBudget?: number;
  dependenceBudget?: number;
  /** Supplied only by an explicitly enabled, trusted host. */
  dependenceProof?: import('./dependence-proof.ts').ProofControl;
  corpus: CorpusBundle;
  corpusResolver?: CorpusPackResolver;
  upstreamCommit?: string;
}

export type { LogicEvalFn };
