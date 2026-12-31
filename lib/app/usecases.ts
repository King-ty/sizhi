import { resolveFilingClocks, type ClockConversion } from '../bridge/filing-clock.ts';
import { calendarWarnings, type CalendarWarning } from '../bridge/calendar.ts';
// L3 use-case orchestration layer (pure TypeScript: depends only on L2 ports and pure functions).
// No node:*, no fetch, no DOM, no web/ imports.

import type { ModelBridge, ModelSpec, ModelSummary, RunResult } from '../bridge/types.ts';
import type { LogicEvalFn } from '../bridge/logic-eval.ts';
import type { CorpusBundle, QuoteInput } from '../verify/types.ts';
import type { CorpusPackResolver } from '../verify/citation.ts';
import { positionalArgs } from '../bridge/model-arguments.ts';
import { checkModelArgs } from '../bridge/schema-validate.ts';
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

export async function runModelUseCase(
  deps: Pick<RuntimeDeps, 'bridge'>, modelId: string, input: unknown,
): Promise<RunResult & { sourceVerification: 'not-checked'; sourceNote: string; inputWarnings?: CalendarWarning[]; clockConversions?: ClockConversion[] }> {
  if (!modelId || typeof modelId !== 'string') throw new Error('modelId 必须为非空字符串');
  const { params } = await deps.bridge.getModelSpec(modelId);
  const { args, conversions } = resolveFilingClocks(params, positionalArgs(params, input));
  checkModelArgs(params, args);
  const inputWarnings = calendarWarnings(modelId, params, args);
  return {
    ...await deps.bridge.run(modelId, args),
    ...(conversions.length ? { clockConversions: conversions } : {}),
    ...(inputWarnings.length ? { inputWarnings } : {}),
    sourceVerification: 'not-checked',
    sourceNote: '仅执行模型，尚未核验锁定法源。需核验时请提交自证请求。',
  };
}

export function selfCheckUseCase(deps: RuntimeDeps | (() => Promise<RuntimeDeps>), request: unknown): Promise<SelfCheckReport> {
  return runSelfCheck(request, deps);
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
