import { MappingInputError, type InputConversion } from './input-conversion.ts';
import { evalRule, isTri } from '../ir/eval.ts';
import type { Binding, DraftRule, Tri, VarDecl } from '../ir/types.ts';
import { generateCandidateBindings, uniqueCandidates, type CandidatePlan } from './candidates.ts';
import type { JsonValue, ModelBridge, ModelSpec } from '../bridge/types.ts';
import { buildModelArgs, extractModelConclusion, mappingIssue, type ModelInputMapping } from './mapping.ts';

export const conflictLabels = {
  'both-opposite': '双向相反即冲突',
  'draft-yes-model-no': '草案成立而模型否定',
  'draft-no-model-yes': '草案否定而模型成立',
  'strict-equivalence': '严格等价检查（三值不同即冲突）',
} as const;
export type ConflictMode = keyof typeof conflictLabels;

export const relationLabels = {
  'same': '结论相同',
  'draft-yes-model-no': '相反 · 草案成立，模型不成立',
  'draft-no-model-yes': '相反 · 草案不成立，模型成立',
  'more-certain': '草案更确定',
  'less-certain': '草案更不确定',
} as const;
export type Relation = keyof typeof relationLabels;

export function comparison(draft: Tri, model: Tri): Relation {
  if (draft === model) return 'same';
  if (draft === 'undetermined') return 'less-certain';
  if (model === 'undetermined') return 'more-certain';
  return draft === 'established' ? 'draft-yes-model-no' : 'draft-no-model-yes';
}

export function countsAsConflict(relation: Relation, mode: ConflictMode): boolean {
  if (mode === 'strict-equivalence') return relation !== 'same';
  if (mode === 'both-opposite') return relation === 'draft-yes-model-no' || relation === 'draft-no-model-yes';
  return mode === relation;
}

export interface CollisionCase {
  input: Binding;
  modelArgs: JsonValue[];
  conversions?: InputConversion[];
  draftConclusion: Tri;
  modelConclusion: Tri;
  relation: Relation;
  simplified?: Omit<CollisionCase, 'simplified'>;
}

export interface CollisionSummary {
  firstConversion?: { index: number; values: InputConversion[] };
  evidenceLevel: 'exhaustive' | 'counterexample-confirmed' | 'no-conflict-found' | 'incomplete' | 'no-valid-comparison';
  validCount: number;
  unknownCount: number;
  executionFailureCount: number;
  extractionFailureCount: number;
  failures: { index: number; kind: 'execution' | 'extraction' | 'uncovered'; reason: string }[];
  exhaustive: boolean;
  testedCount: number;
  conflictCount: number;
  conflictMode: ConflictMode;
  relationCounts: Record<Relation, number>;
  oppositeCount: number;
  differenceCount: number;
  otherDifferences: CollisionCase[];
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
  return countsAsConflict(comparison(draft, model), mode);
}

export type Failure = Omit<CollisionSummary['failures'][number], 'index'>;

export async function evaluateComparison(
  rule: DraftRule, mapping: ModelInputMapping, bridge: ModelBridge, spec: ModelSpec, input: Binding,
  draftConclusion = evalRule(rule, input).conclusion,
): Promise<CollisionCase | Failure> {
  try {
    const conversions: InputConversion[] = [];
    const modelArgs = buildModelArgs(mapping, input, rule.vars, spec, conversions);
    const res = await bridge.run(mapping.modelId, modelArgs);
    if (res.status === 'not-in-precompute') return { kind: 'uncovered', reason: '当前预计算资源不覆盖该输入' };
    if (res.status !== 'ok' || res.result === undefined) return { kind: 'execution', reason: '模型调用失败或没有返回值' };
    const modelConclusion = extractModelConclusion(res.result, mapping.resultExtract, input, spec.result);
    if (modelConclusion === null) return { kind: 'extraction', reason: '返回值不含指定字段或下标，或实际类型与声明不符' };
    return { input, modelArgs, ...(conversions.length ? { conversions } : {}), draftConclusion, modelConclusion, relation: comparison(draftConclusion, modelConclusion) };
  } catch (error) {
    if (error instanceof MappingInputError) return { kind: 'execution', reason: error.message };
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

export interface BatchOptions extends RunControl {
  maxCases?: number;
  isExhaustive?: boolean;
  onProgress?: (done: number, total: number) => void;
}

/** Check the input domain once across all targets, including distinctness of the supplied tuples. */
export function trackDomain(rule: DraftRule, plannedCount: number, requested?: boolean) {
  let full = !!requested && rule.vars.every(v => v.type === 'tri') && 3 ** rule.vars.length === plannedCount;
  const tuples = new Set<number>();
  let last = -1;
  function record(index: number, input: Binding) {
    if (!full || index === last) return;
    last = index;
    if (Object.keys(input).length !== rule.vars.length) { full = false; return; }
    let tuple = 0;
    for (const v of rule.vars) {
      const value = input[v.id];
      if (!isTri(value)) { full = false; return; }
      tuple = tuple * 3 + (value === 'negated' ? 0 : value === 'undetermined' ? 1 : 2);
    }
    if (tuples.has(tuple)) full = false;
    else tuples.add(tuple);
  }
  return { record, exhaustive: () => full && tuples.size === plannedCount };
}

/** One rollup per comparison. Multi-target execution can stop partway through a scene. */
export function comparisonLog(rule: DraftRule, mode: ConflictMode, plannedCount: number, opts: BatchOptions,
  domain = trackDomain(rule, plannedCount, opts.isExhaustive)) {
  if (!Object.hasOwn(conflictLabels, mode)) throw new Error('请选择有效的比较口径。');
  const maxCases = opts.maxCases ?? 200;
  let firstConversion: CollisionSummary['firstConversion'];
  const failures: CollisionSummary['failures'] = [];
  let validCount = 0, unknownCount = 0, extractionFailureCount = 0, executionFailureCount = 0;
  let completedCount = 0, conflictCount = 0, uncoveredCount = 0;
  const cases: CollisionCase[] = [];
  const otherDifferences: CollisionCase[] = [];
  const relationCounts: Record<Relation, number> = {
    'same': 0, 'draft-yes-model-no': 0, 'draft-no-model-yes': 0, 'more-certain': 0, 'less-certain': 0,
  };
  function add(index: number, input: Binding, c: CollisionCase | Failure) {
    domain.record(index, input);
    if ('kind' in c) {
      if (c.kind === 'extraction') extractionFailureCount++;
      else if (c.kind === 'execution') executionFailureCount++;
      else uncoveredCount++;
      if (failures.length < 20) failures.push({ index, ...c });
    } else {
      if (!firstConversion && c.conversions?.length) firstConversion = { index, values: c.conversions };
      validCount++;
      if (c.modelConclusion === 'undetermined' || c.draftConclusion === 'undetermined') unknownCount++;
      relationCounts[c.relation]++;
      if (countsAsConflict(c.relation, mode)) {
        conflictCount++;
        if (cases.length < maxCases) cases.push(c);
      } else if (c.relation !== 'same' && relationCounts[c.relation] <= maxCases) {
        otherDifferences.push(c);
      }
    }
    completedCount++;
  }
  function summaryFor(cancelled: boolean): CollisionSummary {
    const startedCount = completedCount;
    const complete = validCount > 0 && validCount === plannedCount;
    const exhaustive = domain.exhaustive() && complete;
    const evidenceLevel = conflictCount > 0 ? 'counterexample-confirmed'
      : !validCount ? 'no-valid-comparison' : !complete ? 'incomplete' : exhaustive ? 'exhaustive' : 'no-conflict-found';
    const notes: string[] = [];
    if (!complete) notes.push('存在未完成的比较，不能给出全域无冲突结论。');
    if (failures.length) notes.push('错误示例最多列出 20 项，编号按独立输入顺序从零开始。');
    if (conflictCount > cases.length) notes.push(`已确认 ${conflictCount} 组冲突，仅列出前 ${cases.length} 组。`);
    const oppositeCount = relationCounts['draft-yes-model-no'] + relationCounts['draft-no-model-yes'];
    const differenceCount = validCount - relationCounts.same;
    if (differenceCount > conflictCount + otherDifferences.length) {
      notes.push(`其他差异按类别最多各列 ${maxCases} 组，统计包含所有有效比较。`);
    }
    if (!exhaustive && mode === 'strict-equivalence') notes.push('未穷举有效全域，不能由本轮结果推出三值等价。');
    const summary: CollisionSummary = { ...(firstConversion ? { firstConversion } : {}), conflictMode: mode, relationCounts, oppositeCount, differenceCount, otherDifferences,
      evidenceLevel, exhaustive, testedCount: completedCount, validCount, unknownCount,
      plannedCount, startedCount, completedCount, notRunCount: plannedCount - startedCount, executionFailureCount,
      extractionFailureCount, failures, conflictCount, uncoveredCount, cases, notes, cancelled: false };
    return cancelled ? cancelSummary(summary) : summary;
  }
  return { add, summaryFor };
}

export async function runCollisionBatch(
  rule: DraftRule,
  mapping: ModelInputMapping,
  bridge: ModelBridge,
  candidates: readonly Binding[] | CandidatePlan,
  mode: ConflictMode,
  opts: BatchOptions = {},
): Promise<CollisionSummary> {
  if (!Object.hasOwn(conflictLabels, mode)) throw new Error('请选择有效的比较口径。');
  const spec = await bridge.getModelSpec(mapping.modelId);
  const issue = mappingIssue(rule, mapping, spec);
  if (issue) throw new Error(issue);
  const inputs = 'plannedCount' in candidates ? candidates : uniqueCandidates(candidates);
  const plannedCount = 'plannedCount' in inputs ? inputs.plannedCount : inputs.length;
  const log = comparisonLog(rule, mode, plannedCount, opts);
  let startedCount = 0;
  const iterator = inputs[Symbol.iterator]();
  while (startedCount < plannedCount && !opts.shouldCancel?.()) {
    if (opts.yieldControl && startedCount % 64 === 0) await opts.yieldControl();
    if (opts.shouldCancel?.()) break;
    const next = iterator.next();
    if (next.done) break;
    const input = next.value;
    const c = await evaluateComparison(rule, mapping, bridge, spec, input);
    log.add(startedCount++, input, c);
    opts.onProgress?.(startedCount, plannedCount);
  }
  return log.summaryFor(!!opts.shouldCancel?.());
}

export function generateTriCartesian(vars: readonly VarDecl[], maxCombos = 20_000) {
  return generateCandidateBindings(vars, maxCombos, []);
}
