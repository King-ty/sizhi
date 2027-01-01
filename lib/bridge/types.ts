import type { InputRule, UnitSelection } from './quantity.ts';
import type { PrimarySource } from '../verify/primary-source.ts';
import type { EditionLink } from '../verify/edition.ts';
import type { Tri, UnitTag } from '../ir/types.ts';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export type ParamKind =
  | 'tri'
  | 'int'
  | 'bool'
  | 'option-int'
  | 'option'
  | 'list'
  | 'tuple'
  | 'string'
  | 'struct'
  | 'enum'
  | 'adt'
  | 'fin'
  | 'sum'
  | 'fun-table'
  | 'fn-expr'
  | 'other';

export interface AdtCaseSpec {
  tag: string;
  fields: ParamFieldSpec[];
  sampleFields?: JsonValue[];
}

export interface ParamFieldSpec {
  name: string;
  typeLabel: string;
  kind: ParamKind;
  unit?: UnitTag;
  /** Full identity from Lean. A short type label is insufficient for a shared field. */
  leanDeclaration?: string;
  unitSource?: { source: 'upstream' | 'sizhi'; basis: string; condition?: string; selection?: UnitSelection; inputRule?: InputRule };
  unitStatus?: 'missing' | 'conflict' | 'stale';
  /** A finite function may return a different quantity for each domain key. */
  returnsByKey?: Record<string, ParamFieldSpec>;
  fields?: ParamFieldSpec[];
  optionInner?: string;
  leanType?: string;
  item?: ParamFieldSpec;
  element?: ParamFieldSpec;
  items?: ParamFieldSpec[];
  values?: string[];
  cases?: AdtCaseSpec[];
  size?: number;
  left?: ParamFieldSpec;
  right?: ParamFieldSpec;
  domainKeys?: string[];
  ret?: ParamFieldSpec;
  args?: ParamFieldSpec[];
  allowedNumbers?: number[];
  sampleDomain?: JsonValue[];
}

export interface ParamSpec extends ParamFieldSpec {
  index: number;
  /** Verbatim Lean binder metadata when the source signature maps one-to-one. */
  originalName?: string;
  originalType?: string;
  nameStatus?: 'original' | 'duplicate' | 'unavailable' | 'anonymous';
}

export type ResultKind =
  | 'tri'
  | 'bool'
  | 'nat'
  | 'int'
  | 'string'
  | 'option-int'
  | 'option'
  | 'list'
  | 'tuple'
  | 'tuple-tri'
  | 'struct'
  | 'enum'
  | 'adt'
  | 'sum'
  | 'fun-table'
  | 'other';

export interface ResultSpec {
  typeLabel: string;
  kind: ResultKind;
  fields?: string[];
  members?: Record<string, ResultSpec>;
  unit?: UnitTag;
  triField?: string | null;
  triFields?: string[];
  item?: ResultSpec;
  element?: ResultSpec;
  items?: ResultSpec[];
  values?: string[];
  ret?: ResultSpec;
  fromProp?: boolean;
}

export interface QuoteLocation {
  lawKey: string;
  lawTitle: string;
  edition?: string;
  article?: string;
}

export interface ModelSource {
  primarySource?: PrimarySource;
  editionLink?: EditionLink;
  /** Text equality is independent of the source claimed by the model. */
  sourceStatus?: 'verified' | 'different-source' | 'unverified';
  quoteLocation?: QuoteLocation;
}

export interface ModelSummary extends ModelSource {
  /** Present only on a query result, never on the canonical model definition. */
  matchedFields?: string[];
  id: string;
  module?: string;
  name: string;
  lawId: string;
  lawTitle?: string;
  edition: string;
  article: string;
  paragraph: string;
  quote?: string;
  quoteVerbatim?: boolean;
  conclusion?: string;
  scopeNote?: string;
  externalFacts?: string;
  supported: boolean;
  skipReason?: string;
  precomputeMode?: 'exhaustive' | 'sample' | 'unsupported';
  paramCount: number;
}

/** Checked against the pinned upstream at build time. Carries no model outputs. */
export interface IntervalProof {
  argIndex: number;
  signature: string;
  endpoints?: string;
  cells?: { theorem: string; cuts: number[] };
}

export interface ModelSpec extends ModelSummary {
  intervalProofs?: IntervalProof[];
  module: string;
  quote: string;
  conclusion: string;
  precomputeMode: 'exhaustive' | 'sample' | 'unsupported';
  params: ParamSpec[];
  result: ResultSpec;
  externalFactsArr?: string[];
  assumptions?: string[];
  dataFile?: string;
  quoteVerified?: boolean;
  quoteSourceFile?: string;
  quoteFileSha256?: string;
}

export interface PrecomputeEntry {
  args: JsonValue[];
  result: JsonValue;
}

export interface PrecomputeFile {
  format: 'rule-sandbox-precompute';
  models: Record<string, {
    mode: 'exhaustive' | 'sample';
    exhaustive: boolean;
    entries: PrecomputeEntry[];
  }>;
}

export interface RunResult {
  status: 'ok' | 'not-in-precompute' | 'error';
  result?: JsonValue;
  message?: string;
  inputError?: 'formula' | 'constraint';
  engine: 'precompute' | 'wasm' | 'native';
  exhaustive: boolean;
}

export interface ModelBridge {
  getUpstreamCommit?(): Promise<string>;
  getCatalogVersion?(): Promise<string | undefined>;
  listModels(filter?: { lawId?: string; text?: string; includeUnsupported?: boolean }): Promise<ModelSummary[]>;
  getModelSpec(modelId: string): Promise<ModelSpec>;
  run(modelId: string, args: JsonValue[]): Promise<RunResult>;
}

export type { Tri };
