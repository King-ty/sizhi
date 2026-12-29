import type { JsonValue, ModelSpec } from '../lib/bridge/types.ts';
import type { Release } from '../cli/contracts.ts';

export interface Toolchain extends NodeJS.ProcessEnv {
  EMCC: string;
  EMXX: string;
  EMAR: string;
}

export interface KernelBuild {
  dir: string;
  out: string;
  kernel: string;
  prefix: string;
  env: Toolchain;
}

export interface Catalog {
  upstreamCommit: string;
  models: ModelSpec[];
}

export interface QaManifest extends Catalog {
  format: 'rule-sandbox-manifest';
  supportedCount: number;
  lawFiles: Array<{ file: string }>;
}

export interface TestVector {
  modelId: string;
  args: JsonValue[];
  result: JsonValue;
  sampleIndex: number;
}
export interface ModelJob {
  key: string;
  modelId: string;
  args: JsonValue[];
}
export interface StageOptions extends Pick<Release, 'upstreamCommit'> {
  stageDir: string;
  destDir: string;
  qaDir?: string;
  includeQa?: boolean;
  applicationVersion?: string;
  profile?: string;
  trustedLegacy?: boolean;
  identity?: string;
}

export interface DispatchEntry {
  id: string;
  batchTag: string;
  localRunIdx: number;
  wrapperModule?: string;
  wrapperNamespace?: string;
  runFnName?: string;
}
export type CompiledModel = ModelSpec & DispatchEntry;
export interface FunctionIndex {
  functions: Map<string, {name:string; header:string; full:string}>;
  datas: Map<string, string>;
  fnPrototypes: Map<string, string>;
  dataPrototypes: Map<string, string>;
}

export interface BridgeConfig {
  submodulePath: string;
  commit: string;
  lawTitles?: Record<string, string>;
  maxExhaustiveCombos?: number;
  sourceAnchors?: Array<{ file: string; sha256: string }>;
}

export interface CorpusIndex {
  titleMap: Map<string, string>;
  filesByLaw: Map<string, Array<import('../lib/verify/types.ts').CorpusFileEntry & { ntext: string }>>;
}
export type QuoteMatch = Pick<ModelSpec, 'quoteSourceFile' | 'quoteFileSha256'> & { quoteVerbatim: boolean };

export interface SourceFields {
  lawRegKind: string;
  lawOfficialTitle: string;
  supporting?: import('./law-types.ts').SupportingSource[];
}

type Declaration = Pick<ModelSpec, 'id' | 'module' | 'name' | 'lawId' | 'article'> & SourceFields;
type Parameters = Pick<ModelSpec, 'edition' | 'paragraph' | 'quote' | 'conclusion' | 'scopeNote' |
  'externalFacts' | 'externalFactsArr' | 'assumptions' | 'params' | 'result'>;

// BridgeMeta emits dispatch indices only when it generated a callable Lean wrapper.
export type Callable = Declaration & Parameters & DispatchEntry & { typeSupported: true; skipReason?: string };
export type Extraction = Callable | (Declaration & Partial<Parameters> & { typeSupported: false; skipReason: string });
export type Isolated = Callable | { id: string; typeSupported: false; skipReason: string };
export type ReadyModel = CompiledModel & SourceFields & {
  typeSupported: true;
  exhaustive: boolean;
  hasNumeric: boolean;
  supported: true;
  precomputeMode: 'exhaustive' | 'sample';
};
export type CompileResult = { ok: true } | { ok: false; error: string };
