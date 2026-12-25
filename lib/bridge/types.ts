import type { Tri, UnitTag } from '../ir/types.ts';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface ParamSpec {
  index: number;
  name: string;
  typeLabel: string;
  kind: 'tri' | 'int' | 'bool' | 'option-int' | 'struct' | 'other';
  unit?: UnitTag;
  fields?: ParamFieldSpec[];
  optionInner?: 'int' | 'tri';
}

export interface ParamFieldSpec {
  name: string;
  typeLabel: string;
  kind: 'tri' | 'int' | 'bool' | 'option-int' | 'struct' | 'other';
  unit?: UnitTag;
  fields?: ParamFieldSpec[];
  optionInner?: 'int' | 'tri';
}

export interface ResultSpec {
  typeLabel: string;
  kind: 'tri' | 'tuple-tri' | 'struct' | 'other';
  fields?: string[];
}

export interface ModelSummary {
  id: string;
  module: string;
  name: string;
  lawId: string;
  lawTitle?: string;
  edition: string;
  article: string;
  paragraph: string;
  quote: string;
  conclusion: string;
  scopeNote?: string;
  externalFacts?: string;
  precomputeMode: 'exhaustive' | 'sample' | 'unsupported';
  paramCount: number;
}

export interface ModelSpec extends ModelSummary {
  params: ParamSpec[];
  result: ResultSpec;
  dataFile?: string;
  quoteVerified: boolean;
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
  engine: 'precompute' | 'wasm';
  exhaustive: boolean;
}

export interface ModelBridge {
  listModels(filter?: { lawId?: string; text?: string }): Promise<ModelSummary[]>;
  getModelSpec(modelId: string): Promise<ModelSpec>;
  run(modelId: string, args: JsonValue[]): Promise<RunResult>;
}

export type { Tri };
