import type { ModelBridge, ModelSpec } from '../bridge/types.ts';
import type { LogicEvalFn } from '../bridge/logic-eval.ts';
import type { Binding, DraftRule, Tri } from '../ir/types.ts';
import { evalRule, isTri } from '../ir/eval.ts';
import { draftIssue } from '../ir/validate.ts';
import { cancelSummary, comparison, comparisonLog, conflictLabels, evaluateComparison, trackDomain,
  type BatchOptions, type CollisionCase, type CollisionSummary, type ConflictMode, type Failure } from './engine.ts';
import { uniqueCandidates, type CandidatePlan } from './candidates.ts';
import { simplifyConfirmed } from './minimize.ts';
import { mappingIssue } from './mapping.ts';
import { modelTarget, targetIssue } from './model-target.ts';
import { formulaFor, parseTargetSet, type CollisionNode, type TargetSet } from './target-set.ts';
import { reportSources, type LockedReportArticle, type ReportSources } from './report-sources.ts';

export type Outcome = Tri | Failure['kind'] | 'not-run';
export interface Scene {
  input: Binding;
  draft: Tri;
  /** Positions correspond to targets.models, including duplicate model IDs with distinct mappings. */
  values: Outcome[];
  root?: Outcome;
}

export interface MultiResult {
  upstreamCommit: string;
  mode: TargetSet['mode'];
  conflictMode: ConflictMode;
  targets: TargetSet;
  rule: DraftRule;
  nodes: { id: string; summary: CollisionSummary; problem?: string; sources?: ReportSources }[];
  root?: CollisionSummary;
  scenes: Scene[];
  plannedCount: number;
  completedCount: number;
  cancelled: boolean;
  conflictCount: number;
  evidenceLevel: CollisionSummary['evidenceLevel'];
}

interface Ready {
  spec?: ModelSpec;
  problem?: string;
  sources?: Promise<ReportSources>;
}

export type ArticleLookup = (spec: ModelSpec, commit: string) => Promise<LockedReportArticle>;
export type MultiOptions = BatchOptions & { article?: ArticleLookup; simplify?: boolean };

async function checkNodes(rule: DraftRule, set: TargetSet, bridge: ModelBridge, commit: string, opts: MultiOptions) {
  const ready = new Map<string, Ready>();
  const specs = new Map<string, ModelSpec>();
  const sources = new Map<string, Promise<ReportSources>>();
  for (const n of set.models) {
    if (opts.shouldCancel?.()) break;
    const modelId = n.target.modelId;
    try {
      const spec = specs.get(modelId) ?? await bridge.getModelSpec(modelId);
      specs.set(modelId, spec);
      const issue = targetIssue(n.target, modelTarget(spec, commit), n.mapping);
      if (issue) { ready.set(n.id, { problem: issue }); continue; }
      if (!sources.has(modelId) && !opts.shouldCancel?.()) {
        const load = async (): Promise<ReportSources> => {
          const unavailable = { status: 'unavailable' as const, reason: '未能读取锁定原文。' };
          try { return reportSources(spec, await opts.article?.(spec, commit) ?? unavailable); }
          catch { return reportSources(spec, unavailable); }
        };
        sources.set(modelId, load());
      }
      ready.set(n.id, { spec, problem: mappingIssue(rule, n.mapping, spec) ?? undefined, sources: sources.get(modelId) });
    } catch { ready.set(n.id, { problem: '未能加载并核对原模型的完整信息。' }); }
  }
  return ready;
}

async function evaluateNode(rule: DraftRule, node: CollisionNode, bridge: ModelBridge, info: Ready | undefined,
  input: Binding, draft: Tri): Promise<CollisionCase | Failure> {
  if (!info?.spec || info.problem) return { kind: 'execution', reason: info?.problem ?? '未取得模型信息。' };
  return evaluateComparison(rule, node.mapping, bridge, info.spec, input, draft);
}

async function evaluateRoot(ast: Parameters<LogicEvalFn>[0], evaluate: LogicEvalFn, models: CollisionNode[],
  scene: Scene): Promise<CollisionCase | Failure> {
  const values: Record<string, Tri> = {};
  for (const [i, n] of models.entries()) {
    const value = scene.values[i];
    if (!isTri(value)) {
      return { kind: value === 'not-run' ? 'execution' : value, reason: `必要节点 ${n.id} 没有有效结果，组合未计算。` };
    }
    values[n.id] = value;
  }
  try {
    const modelConclusion = await evaluate(ast, values);
    if (isTri(modelConclusion)) return {
      input: scene.input, modelArgs: scene.values, draftConclusion: scene.draft,
      modelConclusion, relation: comparison(scene.draft, modelConclusion),
    };
  } catch { /* Never turn a failed call into a normal third value. */ }
  return { kind: 'execution', reason: 'Lean 组合公式未返回合法三值。' };
}

export async function runTargetSet(rule: DraftRule, raw: TargetSet, bridge: ModelBridge, logicEval: LogicEvalFn,
  candidates: readonly Binding[] | CandidatePlan, mode: ConflictMode, opts: MultiOptions = {}): Promise<MultiResult> {
  const issue = draftIssue(rule);
  if (issue) throw new Error(issue);
  const set = structuredClone(parseTargetSet(raw));
  rule = structuredClone(rule);
  if (set.mode === 'single' && (set.models.length !== 1 || set.formula)) throw new Error('单模型模式只允许一个模型，不接受组合关系。');
  if (!Object.hasOwn(conflictLabels, mode)) throw new Error('请选择有效的比较口径。');
  const ast = set.mode === 'combined' ? formulaFor(set) : undefined;
  const inputs = 'plannedCount' in candidates ? candidates : uniqueCandidates(candidates);
  const plannedCount = 'plannedCount' in inputs ? inputs.plannedCount : inputs.length;
  const domain = trackDomain(rule, plannedCount, opts.isExhaustive);
  const logs = set.models.map(() => comparisonLog(rule, mode, plannedCount, opts, domain));
  const rootLog = ast === undefined ? undefined : comparisonLog(rule, mode, plannedCount, opts, domain);
  const upstreamCommit = await bridge.getUpstreamCommit?.().catch(() => 'unknown') ?? 'unknown';
  const ready = await checkNodes(rule, set, bridge, upstreamCommit, opts);
  const scenes: Scene[] = [];
  const iterator = inputs[Symbol.iterator]();
  let completedCount = 0, work = 0;
  while (scenes.length < plannedCount && !opts.shouldCancel?.()) {
    if (opts.yieldControl && work % 64 === 0) await opts.yieldControl();
    if (opts.shouldCancel?.()) break;
    const next = iterator.next();
    if (next.done) break;
    const input = next.value;
    const index = scenes.length;
    const draft = evalRule(rule, input).conclusion;
    const scene: Scene = { input, draft, values: set.models.map(() => 'not-run') };
    if (rootLog) scene.root = 'not-run';
    scenes.push(scene);
    for (const [i, n] of set.models.entries()) {
      if (i > 0 && opts.yieldControl && work % 64 === 0) await opts.yieldControl();
      if (opts.shouldCancel?.()) break;
      const c = await evaluateNode(rule, n, bridge, ready.get(n.id), input, draft);
      logs[i].add(index, input, c);
      scene.values[i] = 'kind' in c ? c.kind : c.modelConclusion;
      work++;
    }
    if (scene.values.includes('not-run')) break;
    if (rootLog && ast !== undefined) {
      if (opts.shouldCancel?.()) break;
      const c = await evaluateRoot(ast, logicEval, set.models, scene);
      rootLog.add(index, input, c);
      scene.root = 'kind' in c ? c.kind : c.modelConclusion;
    }
    completedCount++;
    opts.onProgress?.(completedCount, plannedCount);
  }
  const origins = await Promise.all(set.models.map(n => ready.get(n.id)?.sources));
  let cancelled = !!opts.shouldCancel?.();
  const nodes = set.models.map((n, i) => ({
    id: n.id, summary: logs[i].summaryFor(cancelled), problem: ready.get(n.id)?.problem, sources: origins[i],
  }));
  let root = rootLog?.summaryFor(cancelled);
  if (opts.simplify && !cancelled) {
    const replay = (n: CollisionNode, input: Binding, draft = evalRule(rule, input).conclusion) =>
      evaluateNode(rule, n, bridge, ready.get(n.id), input, draft);
    if (root && ast !== undefined) {
      root = await simplifyConfirmed(rule, root, async input => {
        const scene: Scene = { input, draft: evalRule(rule, input).conclusion, values: [] };
        for (const n of set.models) {
          if (opts.shouldCancel?.()) return { kind: 'execution', reason: '复核已停止。' };
          const c = await replay(n, input, scene.draft);
          if ('kind' in c) return c;
          scene.values.push(c.modelConclusion);
        }
        if (opts.shouldCancel?.()) return { kind: 'execution', reason: '复核已停止。' };
        return evaluateRoot(ast, logicEval, set.models, scene);
      }, opts);
    } else {
      for (const [i, n] of set.models.entries()) {
        if (opts.shouldCancel?.()) break;
        nodes[i].summary = await simplifyConfirmed(rule, nodes[i].summary, input => replay(n, input), opts);
      }
    }
    if (opts.shouldCancel?.()) {
      cancelled = true;
      for (const node of nodes) node.summary = cancelSummary(node.summary);
      if (root) root = cancelSummary(root);
    }
  }
  // Per-node differences are context only when the user explicitly compares the root.
  const official = root ? [root] : nodes.map(n => n.summary);
  const conflictCount = official.reduce((total, s) => total + s.conflictCount, 0);
  const evidenceLevel = conflictCount ? 'counterexample-confirmed'
    : cancelled ? 'incomplete'
      : official.every(s => !s.validCount) ? 'no-valid-comparison'
        : official.some(s => s.validCount !== plannedCount) ? 'incomplete'
          : official.every(s => s.exhaustive) ? 'exhaustive' : 'no-conflict-found';
  return { upstreamCommit, mode: set.mode, conflictMode: mode, targets: set, rule, nodes, root, scenes, plannedCount,
    completedCount, cancelled, conflictCount, evidenceLevel };
}
