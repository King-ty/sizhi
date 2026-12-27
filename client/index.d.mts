import type { ModelSpec, ModelSummary, RunResult, JsonValue } from '../lib/bridge/types.ts';
import type { SelfCheckReport } from '../lib/selfcheck/types.ts';

export const DEFAULT_BASE_URL: string;

export interface RemoteClientInstance {
  upstreamCommit: string;
  listModels(query?: { text?: string; lawId?: string; includeUnsupported?: boolean; limit?: number }): Promise<ModelSummary[]>;
  getModelSpec(modelId: string): Promise<ModelSpec>;
  run(modelId: string, args: JsonValue[]): Promise<RunResult>;
  selfCheck(request: unknown): Promise<SelfCheckReport>;
  verifyQuote(quotes: unknown[]): Promise<unknown>;
}

export function createSizhiRemoteClient(opts?: {
  baseUrl?: string;
  cacheDir?: string;
  useMemoryCache?: boolean;
  offline?: boolean;
}): Promise<RemoteClientInstance>;

export function runRemoteCli(argv?: string[], opts?: Record<string, unknown>): Promise<number>;
