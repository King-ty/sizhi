import { evalRule, isTri } from '../ir/eval.ts';
import type { Binding, DraftRule, Tri, VarDecl } from '../ir/types.ts';
import { generateCandidateBindings, uniqueCandidates, type CandidatePlan } from './candidates.ts';
import type { JsonValue, ModelBridge, ModelSpec } from '../bridge/types.ts';
import { buildModelArgs, extractModelConclusion, mappingIssue, type ModelInputMapping } from './mapping.ts';

export type ConflictMode = 'both-opposite' | 'draft-yes-model-no' | 'draft-no-model-yes';

export interface CollisionCase {
  input: Binding;
  modelArgs: JsonValue[];
  draftConclusion: Tri;
  modelConclusion: Tri;
  simplified?: Omit<CollisionCase, "simplified">;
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
  plannedCount: number;
  startedCount: number;
  completedCount: number;
  notRunCount: number;
  cancelled: boolean;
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

type Failure = Omit<CollisionSummary['failures'][number], 'index'>;

export async function evaluateComparison(
  rule: DraftRule, mapping: ModelInputMapping, bridge: ModelBridge, spec: ModelSpec, input: Binding,
): Promise<CollisionCase | Failure> {
  try {
    const draftConclusion = evalRule(rule, input).conclusion;
    const modelArgs = buildModelArgs(mapping, input);
    const res = await bridge.run(mapping.modelId, modelArgs);
    if (res.status === 'not-in-precompute') return { kind: 'uncovered', reason: '当前预计算资源不覆盖该输入' };
    if (res.status !== 'ok' || res.result === undefined) return { kind: 'execution', reason: '模型调用失败或没有返回值' };
    const modelConclusion = extractModelConclusion(res.result, mapping.resultExtract, input, spec.result);
    if (modelConclusion === null) return { kind: 'extraction', reason: '返回值不含指定字段或下标，或实际类型与声明不符' };
    return { input, modelArgs, draftConclusion, modelConclusion };
  } catch {
    return { kind: 'execution', reason: '模型参数映射或执行中断，请单独复查该输入' };
  }
}

export interface RunControl {
  shouldCancel?: () => boolean;
  yieldControl?: () => Promise<void>;
}

export function cancelSummary(s: CollisionSummary): CollisionSummary {
  if (s.cancelled) return s;
  return { ...s, exhaustive: false, cancelled: true,
    evidenceLevel: s.conflictCount ? 'counterexample-confirmed' : 'incomplete',
    notes: ['已取消，分析未完成。仅保留已执行的结果。', ...s.notes] };
}

export async function runCollisionBatch(
  rule: DraftRule,
  mapping: ModelInputMapping,
  bridge: ModelBridge,
  candidates: readonly Binding[] | CandidatePlan,
  mode: ConflictMode,
  opts: RunControl & { maxCases?: number; isExhaustive?: boolean; onProgress?: (done: number, total: number) => void } = {},
): Promise<CollisionSummary> {
  const spec = await bridge.getModelSpec(mapping.modelId);
  const issue = mappingIssue(rule, mapping, spec);
  if (issue) throw new Error(issue);
  const inputs = 'plannedCount' in candidates ? candidates : uniqueCandidates(candidates);
  const plannedCount = 'plannedCount' in inputs ? inputs.plannedCount : inputs.length;
  const maxCases = opts.maxCases ?? 200;
  const failures: CollisionSummary['failures'] = [];
  let validCount = 0, unknownCount = 0, extractionFailureCount = 0, executionFailureCount = 0;
  let startedCount = 0, completedCount = 0, conflictCount = 0, uncoveredCount = 0;
  const cases: CollisionCase[] = [];
  // A caller's request to exhaust a domain is not evidence that the domain was exhausted.
  let fullDomain = !!opts.isExhaustive && rule.vars.every(v => v.type === 'tri') && 3 ** rule.vars.length === plannedCount;
  const iterator = inputs[Symbol.iterator]();
  while (startedCount < plannedCount && !opts.shouldCancel?.()) {
    if (opts.yieldControl && startedCount % 64 === 0) await opts.yieldControl();
    if (opts.shouldCancel?.()) break;
    const next = iterator.next();
    if (next.done) break;
    const index = startedCount++;
    const input = next.value;
    if (fullDomain && (Object.keys(input).length !== rule.vars.length || !rule.vars.every(v => isTri(input[v.id])))) fullDomain = false;
    const c = await evaluateComparison(rule, mapping, bridge, spec, input);
    if ('kind' in c) {
      if (c.kind === 'extraction') extractionFailureCount++;
      else if (c.kind === 'execution') executionFailureCount++;
      else uncoveredCount++;
      if (failures.length < 20) failures.push({ index, ...c });
    } else {
      validCount++;
      if (c.modelConclusion === 'undetermined' || c.draftConclusion === 'undetermined') unknownCount++;
      if (isConflict(c.draftConclusion, c.modelConclusion, mode)) {
        conflictCount++;
        if (cases.length < maxCases) cases.push(c);
      }
    }
    completedCount++;
    opts.onProgress?.(completedCount, plannedCount);
  }
  const complete = validCount > 0 && validCount === plannedCount;
  const exhaustive = fullDomain && complete;
  const evidenceLevel = conflictCount > 0 ? 'counterexample-confirmed'
    : !validCount ? 'no-valid-comparison' : !complete ? 'incomplete' : exhaustive ? 'exhaustive' : 'no-conflict-found';
  const notes: string[] = [];
  if (!complete) notes.push('存在未完成的比较，不能给出全域无冲突结论。');
  if (failures.length) notes.push('错误示例最多列出 20 项，编号按独立输入顺序从零开始。');
  if (conflictCount > cases.length) notes.push(`已确认 ${conflictCount} 组冲突，仅列出前 ${cases.length} 组。`);
  const summary: CollisionSummary = { evidenceLevel, exhaustive, testedCount: completedCount, validCount, unknownCount,
    plannedCount, startedCount, completedCount, notRunCount: plannedCount - startedCount, executionFailureCount,
    extractionFailureCount, failures, conflictCount, uncoveredCount, cases, notes, cancelled: false };
  return opts.shouldCancel?.() ? cancelSummary(summary) : summary;
}

export function generateTriCartesian(vars: readonly VarDecl[], maxCombos = 20_000) {
  return generateCandidateBindings(vars, maxCombos, []);
}
