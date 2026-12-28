import { evalRule } from '../ir/eval.ts';
import type { Binding, DraftRule, Tri, VarDecl } from '../ir/types.ts';
import type { JsonValue, ModelBridge } from '../bridge/types.ts';
import { buildModelArgs, extractModelConclusion, mappingIssue, type ModelInputMapping } from './mapping.ts';

export type ConflictMode = 'both-opposite' | 'draft-yes-model-no' | 'draft-no-model-yes';

export interface CollisionCase {
  input: Binding;
  modelArgs: JsonValue[];
  draftConclusion: Tri;
  modelConclusion: Tri;
}

export interface CollisionSummary {
  evidenceLevel: 'exhaustive' | 'counterexample-confirmed' | 'no-conflict-found' | 'incomplete' | 'no-valid-comparison';
  validCount: number;
  unknownCount: number;
  executionFailureCount: number;
  extractionFailureCount: number;
  failures: { index: number; kind: 'execution' | 'extraction' | 'uncovered'; reason: string }[];
  exhaustive: boolean;
  testedCount: number;
  conflictCount: number;
  uncoveredCount: number;
  cases: CollisionCase[];
  notes: string[];
  cancelled?: boolean;
}

export function isConflict(draft: Tri, model: Tri, mode: ConflictMode): boolean {
  if (draft === 'undetermined' || model === 'undetermined') return false;
  switch (mode) {
    case 'both-opposite':
      return draft !== model;
    case 'draft-yes-model-no':
      return draft === 'established' && model === 'negated';
    case 'draft-no-model-yes':
      return draft === 'negated' && model === 'established';
  }
}

export async function runCollisionBatch(
  rule: DraftRule,
  mapping: ModelInputMapping,
  bridge: ModelBridge,
  candidates: readonly Binding[],
  mode: ConflictMode,
  opts?: { maxCases?: number; isExhaustive?: boolean; onProgress?: (done: number, total: number) => void; shouldCancel?: () => boolean },
): Promise<CollisionSummary> {
  const spec = await bridge.getModelSpec(mapping.modelId);
  const issue = mappingIssue(rule, mapping, spec);
  if (issue) throw new Error(issue);
  const maxCases = opts?.maxCases ?? 200;
  const failures: CollisionSummary['failures'] = [];
  let validCount = 0, unknownCount = 0, extractionFailureCount = 0, executionFailureCount = 0, testedCount = 0;
  const failure = (index: number, kind: 'execution' | 'extraction' | 'uncovered', reason: string) => {
    if (kind === 'extraction') extractionFailureCount++;
    else if (kind === 'execution') executionFailureCount++;
    else uncoveredCount++;
    if (failures.length < 20) failures.push({ index, kind, reason });
  };
  let conflictCount = 0;
  let uncoveredCount = 0;
  let cancelled = false;
  const cases: CollisionCase[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    if (opts?.shouldCancel?.()) {
      cancelled = true;
      break;
    }
    const input = candidates[i];
    const draftConclusion = evalRule(rule, input).conclusion;
    try {
      const args = buildModelArgs(mapping, input);
      const res = await bridge.run(mapping.modelId, args);
      if (res.status === 'not-in-precompute') {
        failure(i, 'uncovered', '当前预计算资源不覆盖该输入');
      } else if (res.status !== 'ok' || res.result === undefined) {
        failure(i, 'execution', '模型调用失败或没有返回值');
      } else {
        const modelConclusion = extractModelConclusion(res.result, mapping.resultExtract, input, spec.result);
        if (modelConclusion === null) {
          failure(i, 'extraction', '返回值不含指定字段或下标，或实际类型与声明不符');
        } else {
          validCount++;
          if (modelConclusion === 'undetermined' || draftConclusion === 'undetermined') unknownCount++;
          if (isConflict(draftConclusion, modelConclusion, mode)) {
            conflictCount += 1;
            if (cases.length < maxCases) cases.push({ input, modelArgs: args, draftConclusion, modelConclusion });
          }
        }
      }
    } catch {
      failure(i, 'execution', '模型参数映射或执行中断，请单独复查该输入');
    }
    testedCount++;
    if (opts?.onProgress && (i % 50 === 0 || i === candidates.length - 1)) {
      opts.onProgress(i + 1, candidates.length);
    }
  }
  const complete = validCount > 0 && validCount === candidates.length && !cancelled;
  const exhaustive = Boolean(opts?.isExhaustive) && complete;
  const evidenceLevel = conflictCount > 0 ? 'counterexample-confirmed'
    : !validCount ? 'no-valid-comparison' : !complete ? 'incomplete' : exhaustive ? 'exhaustive' : 'no-conflict-found';
  const notes = cancelled ? ['用户取消了本次对撞，结果仅覆盖已运行部分'] : [];
  if (!complete) notes.push('存在未完成的比较，不能给出全域无冲突结论。');
  if (failures.length) notes.push('错误示例最多列出 20 项，编号按原始输入顺序从零开始。');
  return { evidenceLevel, exhaustive, testedCount, validCount, unknownCount, executionFailureCount, extractionFailureCount,
    failures, conflictCount, uncoveredCount, cases, notes, cancelled };
}

export function generateTriCartesian(vars: readonly VarDecl[], maxCombos = 20_000): { bindings: Binding[]; exhaustive: boolean; total: number } {
  const domains: Tri[][] = vars.map((v) => (v.type === 'tri' ? ['negated', 'undetermined', 'established'] : []));
  if (domains.some((d) => d.length === 0)) return { bindings: [], exhaustive: false, total: 0 };
  let total = 1;
  for (const d of domains) total *= d.length;
  const bindings: Binding[] = [];
  const exhaustive = total <= maxCombos;
  const limit = exhaustive ? total : maxCombos;
  for (let i = 0; i < limit; i += 1) {
    let n = i;
    const b: Binding = {};
    for (let j = vars.length - 1; j >= 0; j -= 1) {
      const d = domains[j];
      b[vars[j].id] = d[n % d.length];
      n = Math.floor(n / d.length);
    }
    bindings.push(b);
  }
  return { bindings, exhaustive, total };
}
