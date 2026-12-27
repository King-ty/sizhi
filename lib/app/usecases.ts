// L3 use-case orchestration layer (pure TypeScript: depends only on L2 ports and pure functions).
// No node:*, no fetch, no DOM, no web/ imports.

import type { JsonValue, ModelBridge, ModelSpec, ModelSummary, RunResult } from '../bridge/types.ts';
import type { LogicEvalFn } from '../bridge/logic-eval.ts';
import type { CorpusBundle, QuoteInput } from '../verify/types.ts';
import type { CorpusPackResolver } from '../verify/citation.ts';
import { runQuoteChecks } from '../verify/quote-check.ts';
import { runSelfCheck } from '../selfcheck/engine.ts';
import type { SelfCheckReport } from '../selfcheck/types.ts';

export interface RuntimeDeps {
  bridge: ModelBridge;
  logicEval: LogicEvalFn;
  corpus: CorpusBundle;
  corpusResolver?: CorpusPackResolver;
  upstreamCommit?: string;
}

export interface ModelListQuery {
  text?: string;
  lawId?: string;
  includeUnsupported?: boolean;
  limit?: number;
}

export function listModelsUseCase(deps: Pick<RuntimeDeps, 'bridge'>, query: ModelListQuery = {}): Promise<ModelSummary[]> {
  return deps.bridge.listModels({
    text: query.text,
    lawId: query.lawId,
    includeUnsupported: query.includeUnsupported,
  });
}

export function getModelSpecUseCase(deps: Pick<RuntimeDeps, 'bridge'>, modelId: string): Promise<ModelSpec> {
  if (!modelId || typeof modelId !== 'string') throw new Error('modelId 必须为非空字符串');
  return deps.bridge.getModelSpec(modelId);
}

export function runModelUseCase(deps: Pick<RuntimeDeps, 'bridge'>, modelId: string, args: JsonValue[]): Promise<RunResult> {
  if (!modelId || typeof modelId !== 'string') throw new Error('modelId 必须为非空字符串');
  if (!Array.isArray(args)) throw new Error('args 必须为 JSON 数组');
  return deps.bridge.run(modelId, args);
}

export function selfCheckUseCase(deps: RuntimeDeps, request: unknown): Promise<SelfCheckReport> {
  return runSelfCheck(request, {
    bridge: deps.bridge,
    logicEval: deps.logicEval,
    corpus: deps.corpus,
    corpusResolver: deps.corpusResolver,
    upstreamCommit: deps.upstreamCommit || deps.corpus.upstreamCommit,
  });
}

export type VerifyQuoteDeps = Parameters<typeof runQuoteChecks>[1];

export function verifyQuoteUseCase(
  deps: { bridge: ModelBridge; corpus: CorpusBundle; corpusResolver?: CorpusPackResolver },
  quotes: QuoteInput[],
) {
  return runQuoteChecks(quotes, {
    bridge: deps.bridge,
    corpus: deps.corpus,
    corpusResolver: deps.corpusResolver,
  } as VerifyQuoteDeps);
}
