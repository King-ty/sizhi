import { resolvedUnit } from '../bridge/quantity.ts';
import { convertInteger } from '../ir/unit-scale.ts';
import { completeMixed, intervalLogic } from './interval-logic.ts';
import { hasInterval } from '../verify/interval.ts';
import { assessInterval, intervalSlot, type IntervalAssessment } from './interval-run.ts';
import { shareProofTerms } from './report-codec.ts';
import { checkProduct, finiteDomain, type Domain, type VariantResult } from './finite-domains.ts';
import { FormulaInputError, ModelInputError } from '../bridge/schema-validate.ts';
import { SelfCheckFailure } from './failure.ts';
import { prepareLogic } from './logic-validity.ts';
import type { DependenceReport } from './types.ts';
import { argumentFields, pathSuffix, type ArgumentPath } from '../bridge/argument-tree.ts';
import { canonicalKey } from '../bridge/json-key.ts';
import type { JsonValue, ModelSpec } from '../bridge/types.ts';
import { parseTriValue } from './claim-value.ts';
import type { FactPosition, JointElimination, KeyFactItem, SelfCheckKeyFacts, SelfCheckRequest, VerifiedEvidence } from './types.ts';
import type { TriResult, VerificationRuns } from './verification-runs.ts';

const DEFAULT_JOINT_BUDGET = 128;
// A single list can add thousands of independently editable elements.
const MAX_FACT_GROUPS = 256;
type Input = {
  req: SelfCheckRequest;
  intervals?: Map<string, IntervalAssessment>;
  specs: ReadonlyMap<string, ModelSpec>;
  verified: ReadonlyMap<string, VerifiedEvidence[][]>;
  actualResults: Record<string, JsonValue>;
  computedConclusion: TriResult;
  runs: VerificationRuns;
  orGroups: string[][];
  jointBudget?: number;
  dependenceBudget?: number;
  dependenceProof?: import('./dependence-proof.ts').ProofControl;
  upstreamCommit?: string;
};
type Position = FactPosition & { value: JsonValue; unknownValue: JsonValue; evidence: VerifiedEvidence[] };
type Variable = { id: string; current: JsonValue; refs: FactPosition[]; domain?: Domain };
type Group = { id: string; positions: Position[] };

function branchTags(value: JsonValue, path: ArgumentPath): (string | null)[] {
  const tags: (string | null)[] = [];
  for (const step of path) {
    if (Array.isArray(value) && typeof step === 'number') value = value[step];
    else if (value && typeof value === 'object' && !Array.isArray(value)) {
      tags.push(typeof value.tag === 'string' ? value.tag : null);
      value = value[step];
    }
  }
  return tags;
}

function withReplacement(value: JsonValue, path: ArgumentPath, unknownValue: JsonValue, depth = 0): JsonValue {
  if (depth === path.length) return unknownValue;
  if (value === null) return null; // A containing option was already omitted.
  const key = path[depth];
  if (Array.isArray(value) && typeof key === 'number') {
    const copy = value.slice();
    copy[key] = withReplacement(value[key], path, unknownValue, depth + 1);
    return copy;
  }
  if (typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, key)) {
    return { ...value, [key]: withReplacement(value[key], path, unknownValue, depth + 1) };
  }
  throw new Error('消元路径不属于该参数 ' + pathSuffix(path));
}

function identifyFacts({ req, specs, verified, dependenceProof }: Input) {
  const byIdentity = new Map<string, Group>();
  const variables = new Map<string, Variable>();

  const excluded: JointElimination['excluded'] = [];
  // An explicit fact cannot be omitted at just those references that happen
  // to allow null. Retain the entire group when any reference is mandatory.
  const originals = new Map(req.variables?.map(v => [v.id, v.value]));
  const mandatory = new Set<string>();
  for (const c of req.claims) for (const [i, id] of Object.entries(c.shared ?? {})) {
    if (!['tri', 'option-int', 'option'].includes(specs.get(c.modelId)!.params[Number(i)].kind)) mandatory.add(id);
  }
  for (const claim of req.claims) {
    const spec = specs.get(claim.modelId)!;
    for (const [argIndex, value] of claim.args.entries()) {
      const p = spec.params[argIndex];
      const evidence = verified.get(claim.id)![argIndex];
      const shared = claim.shared?.[argIndex];
      const identity = shared ? JSON.stringify(['ref', shared]) : hasInterval(value) ? JSON.stringify(['range', claim.id, argIndex]) : undefined;
      const anchors = [...new Set(evidence.map(e => JSON.stringify([e.materialId, e.start, e.end])))].sort();
      const semantic = p.originalName && p.originalType && spec.externalFacts
        ? [spec.lawId, spec.edition, spec.article, spec.paragraph, spec.externalFacts, p.originalName, p.originalType, p.kind, p.unit]
        : [claim.modelId, argIndex];
      for (const field of argumentFields(p, value)) {
        // An optional scalar has one JSON position. The parent option already
        // represents the only operation of omitting that position.
        if (field.optionalPayload) continue;
        const { path, spec: leaf, value: current } = field;
        const tri = leaf.kind === 'tri';
        const ref = { claimId: claim.id, argIndex, ...(path.length ? { path } : {}) };
        if (current === null || ((tri || leaf.item?.kind === 'tri') && current === 'undetermined')) {
          excluded.push({ ...ref, reason: 'already-unknown' });
          continue;
        }
        if ((shared && mandatory.has(shared)) || (!tri && leaf.kind !== 'option-int' && leaf.kind !== 'option')) {
          const ratio = claim.scales?.[argIndex];
          // Only enumerate finite choices expressed in the source coordinate.
          const domain = ratio && ratio.from !== ratio.to ? undefined : finiteDomain(leaf, DEFAULT_JOINT_BUDGET);
          const key = identity ?? JSON.stringify([anchors.length ? anchors : [ref], semantic, path, branchTags(value, path),
            leaf.kind, leaf.leanDeclaration, leaf.typeLabel, leaf.unit, domain, canonicalKey(current)]);
          const variable = variables.get(key);
          if (variable) variable.refs.push(ref);
          else {
            variables.set(key, { id: 'v' + (variables.size + 1),
              current: shared ? originals.get(shared)! : current, domain, refs: [ref] });
          }
          excluded.push({ ...ref, reason: 'unsupported' });
          continue;
        }
        // Do not coalesce different fields (or different active constructors)
        // merely because their truth values and quoted spans coincide.
        const key = identity ?? JSON.stringify([anchors.length ? anchors : [ref], semantic, path, branchTags(value, path),
          leaf.kind, leaf.unit, canonicalKey(tri ? parseTriValue(current) : current)]);
        const group = byIdentity.get(key) ?? { id: `f${byIdentity.size + 1}`, positions: [] };
        group.positions.push({ ...ref, evidence, value: current, unknownValue: tri ? 'undetermined' : null });
        byIdentity.set(key, group);
      }
    }
  }
  const all = [...byIdentity.values()];
  for (const group of all.slice(MAX_FACT_GROUPS)) {
    for (const { claimId, argIndex, path } of group.positions) {
      excluded.push({ claimId, argIndex, ...(path ? { path } : {}), reason: 'budget' });
    }
  }
  const nonNullable = [...variables.values()];
  // Optional proof batches must see the same complete candidate list on resume.
  // Unknown substitution and the ordinary check retain their independent limits.
  const count = dependenceProof ? nonNullable.length : MAX_FACT_GROUPS;
  return { groups: all.slice(0, MAX_FACT_GROUPS), excluded, variables: nonNullable.slice(0, count),
    beyondLimit: nonNullable.slice(count).map(({ id, refs }) => ({ id, refs })), truncated: all.length > MAX_FACT_GROUPS };
}

// Enumerate without materializing the powerset. Even a large request generates only budgeted rows.
function* subsets(list: number[], size: number): Generator<number[]> {
  if (list.length < size) return;
  const indices = Array.from({ length: size }, (_, i) => i);
  for (;;) {
    yield indices.map(i => list[i]);
    let k = size - 1;
    while (k >= 0 && indices[k] === list.length - size + k) k--;
    if (k < 0) return;
    indices[k]++;
    for (let i = k + 1; i < size; i++) indices[i] = indices[i - 1] + 1;
  }
}

function* candidates(groups: Group[], orGroups: string[][], singles: number[]) {
  const all = groups.map((_, i) => i);
  if (singles.length > 1) yield singles;
  const byClaim = new Map<string, number[]>();
  for (const i of all) {
    for (const id of new Set(groups[i].positions.map(p => p.claimId))) {
      const list = byClaim.get(id) ?? [];
      list.push(i);
      byClaim.set(id, list);
    }
  }
  const branches = orGroups.map(ids => [...new Set(ids.flatMap(id => byClaim.get(id) ?? []))]);
  const inside = [...byClaim.values()].filter(g => g.length > 1);
  function* prioritized(lists: number[][]) {
    for (const group of lists) if (group.length > 1) yield group;
    for (const group of lists) yield* subsets(group, 2);
  }
  // Interleave OR branches, substitutions within a model and cumulative omissions.
  const iterators = [prioritized(branches), prioritized(inside), (function*() {
    for (let length = 2; length < singles.length; length++) yield singles.slice(0, length);
  })()];
  for (let round = 0; round < DEFAULT_JOINT_BUDGET; round++) {
    let produced = false;
    for (const it of iterators) {
      const next = it.next();
      if (!next.done) { yield next.value; produced = true; }
    }
    if (!produced) break;
  }
  for (let size = 2; size <= all.length; size++) yield* subsets(all, size);
}

function recommendations(ids: string[], attempts: JointElimination['attempts'], singles: Set<string>) {
  const alternatives: JointElimination['alternatives'] = [];
  const requireOneOf: string[][] = [];
  const safeSets = new Set(attempts.filter(t => t.unchanged).map(t => t.unknown.join(',')));
  // Present only tested, maximal omissions. Never suggest combining independent successful rows.
  const successful = attempts.filter(t => t.unchanged && t.unknown.every(id => singles.has(id)))
    .sort((a, b) => b.unknown.length - a.unknown.length);
  for (const { unknown: omit } of successful) {
    if (alternatives.some(o => omit.every(id => o.omit.includes(id)))) continue;
    const removed = new Set(omit);
    alternatives.push({ retain: ids.filter(id => !removed.has(id)), omit });
    if (alternatives.length >= 16) break;
  }
  for (const { unknown, unchanged } of attempts) {
    if (unchanged || unknown.length < 2 || !unknown.every(id => singles.has(id))) continue;
    // Only call a set a substitution when every one-fact restoration has been tested successfully.
    if (unknown.every(id => safeSets.has(unknown.filter(k => id !== k).join(',')))) requireOneOf.push(unknown);
  }
  return { alternatives, requireOneOf };
}

export async function eliminateFacts(input: Input): Promise<SelfCheckKeyFacts> {
  const { req, specs, runs, actualResults, computedConclusion, orGroups } = input;
  const { groups, excluded, variables, beyondLimit, truncated } = identifyFacts(input);
  const jointBudget = Number.isSafeInteger(input.jointBudget)
    ? Math.max(0, Math.min(DEFAULT_JOINT_BUDGET, input.jointBudget!)) : DEFAULT_JOINT_BUDGET;
  const attempts: JointElimination['attempts'] = [];
  const unavailable: NonNullable<JointElimination['unavailable']> = [];
  const claims = new Map(req.claims.map(c => [c.id, c]));
  const recompute = async (changes: Map<string, JsonValue[]>): Promise<VariantResult> => {
    const next = { ...actualResults };
    const active = new Map(input.intervals);
    for (const [id, args] of changes) {
      try {
        const { modelId, scales } = claims.get(id)!;
        const spec = specs.get(modelId)!;
        for (const [i, ratio] of Object.entries(scales ?? {})) {
          if (resolvedUnit(spec.params[Number(i)], args) !== ratio.to) return { reason: 'constraint' };
        }
        const slot = input.intervals?.has(id) && intervalSlot(spec, args, input.upstreamCommit ?? '', id, scales);
        if (slot) {
          const range = await assessInterval(slot, modelId, args, runs, 'elimination');
          if (range.method === 'unverified') return { reason: 'constraint' };
          if (range.status === 'mixed' && !completeMixed(range)) return { reason: 'no-tri' };
          active.set(id, range);
          next[id] = range.samples[0].result;
        } else {
          active.delete(id);
          next[id] = await runs.model(modelId, args, 'model', 'elimination');
        }
      } catch (error) {
        if (error instanceof ModelInputError) return { reason: 'constraint' };
        if (error instanceof SelfCheckFailure
          && (error.cause instanceof ModelInputError || error.cause instanceof FormulaInputError)) {
          return { reason: 'constraint' };
        }
        throw error;
      }
    }
    // The original request and selectors were checked already. A changed
    // constructor or an empty option can remove the selected result.
    if (!prepareLogic(req.logic, next).ok) return { reason: 'no-tri' };
    if (active.size) {
      const coverage = await intervalLogic(req, active, next, runs, 'elimination', changes);
      if (coverage) return coverage.status === 'uniform' ? coverage.assignments[0].conclusion : { reason: 'no-tri' };
    }
    return runs.logic(req.logic, next, 'elimination');
  };
  const run = async (indices: number[]) => {
    const changes = new Map<string, JsonValue[]>();
    for (const i of indices) for (const p of groups[i].positions) {
      const args = changes.get(p.claimId) ?? [...claims.get(p.claimId)!.args];
      args[p.argIndex] = withReplacement(args[p.argIndex], p.path ?? [], p.unknownValue);
      changes.set(p.claimId, args);
    }
    const unknown = indices.map(i => groups[i].id);
    const conclusion = await recompute(changes);
    if (typeof conclusion === 'object') {
      unavailable.push({ unknown, reason: conclusion.reason });
      return;
    }
    const attempt = { unknown, conclusion, unchanged: conclusion === computedConclusion };
    attempts.push(attempt);
    return attempt;
  };
  const irrelevant: KeyFactItem[] = [], critical: KeyFactItem[] = [];
  const singles: number[] = [];
  for (const [i, group] of groups.entries()) {
    const row = await run([i]);
    if (!row) continue;
    if (row.unchanged) singles.push(i);
    for (const { claimId, argIndex, path, value, evidence, unknownValue } of group.positions) {
      const claim = claims.get(claimId)!;
      const spec = specs.get(claim.modelId)!;
      const p = spec.params[argIndex], ev = evidence[0];
      (row.unchanged ? irrelevant : critical).push({
        factId: group.id, claimId, argIndex, modelId: claim.modelId, lawTitle: spec.lawTitle, article: spec.article,
        paramName: p.name + pathSuffix(path), originalName: p.originalName, originalType: p.originalType,
        ...(path ? { path } : {}),
        value, unknownValue, evidence, excerpt: ev?.excerpt ?? '', materialId: ev?.materialId,
        variantConclusion: row.conclusion, label: row.unchanged ? '单独缺失不影响结论' : '关键前提',
        reason: (group.positions.length > 1 ? '已同时替换同一事实的各处引用。' : '') + (row.unchanged
          ? '其余输入不变时，单独缺少这一项不影响结论。'
          : `该事实改为未知后，结论由 ${computedConclusion} 变为 ${row.conclusion}，须核对原话。`),
      });
    }
  }
  const seen = new Set<string>();
  const totalSets = !truncated && groups.length <= 53 ? 2 ** groups.length - 1 : null;
  for (const combination of candidates(groups, orGroups, singles)) {
    if (seen.size >= jointBudget || attempts.length + unavailable.length === totalSets) break;
    const indices = [...combination].sort((a, b) => a - b);
    const key = indices.join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    await run(indices);
  }
  const untestedSets = totalSets === null ? null : totalSets - attempts.length - unavailable.length;
  const joint: JointElimination = {
    groups: groups.map(({ id, positions }) => ({ id, refs: positions.map(({ claimId, argIndex, path }) => ({ claimId, argIndex, ...(path ? { path } : {}) })) })),
    excluded, attempts, jointBudget, totalSets, untestedSets,
    ...(unavailable.length ? { unavailable } : {}),
    stop: !groups.length ? 'no-eligible' : untestedSets !== 0 ? 'budget' : unavailable.length ? 'incomplete' : 'complete',
    ...recommendations(groups.map(g => g.id), attempts, new Set(singles.map(i => groups[i].id))),
  };
  if (!variables.length && !input.dependenceProof) return { critical, irrelevant, joint };
  const budget = Number.isSafeInteger(input.dependenceBudget)
    ? Math.max(0, Math.min(DEFAULT_JOINT_BUDGET, input.dependenceBudget!)) : DEFAULT_JOINT_BUDGET;
  const dependence: DependenceReport = {
    groups: variables.map(({ id, refs, current }) => ({ id, refs, current })),
    budget, checks: [], truncated: beyondLimit.length > 0, ...(beyondLimit.length ? { beyondLimit } : {}),
  };
  let remaining = budget;
  const test = async (varying: Variable[]) => {
    const row = await checkProduct(varying.map(v => v.domain), computedConclusion, remaining, async values => {
      const changes = new Map<string, JsonValue[]>();
      for (const [i, variable] of varying.entries()) for (const ref of variable.refs) {
        const claim = claims.get(ref.claimId)!;
        const args = changes.get(ref.claimId) ?? [...claim.args];
        const ratio = claim.scales?.[ref.argIndex];
        const source = values[i];
        const value = ratio && typeof source === 'number' ? convertInteger(source, ratio) : source;
        if (ratio && typeof value !== 'number') return { reason: 'constraint' };
        args[ref.argIndex] = withReplacement(args[ref.argIndex], ref.path ?? [], value);
        changes.set(ref.claimId, args);
      }
      return recompute(changes);
    });
    remaining -= row.evaluated + Number(row.status === 'fault');
    const check = { ...row, varying: varying.map(v => v.id) };
    dependence.checks.push(check);
    return check;
  };
  // Finish the cheap finite work first. This also identifies the exact set
  // of outstanding models before selecting any optional declaration packs.
  const singlesToCheck = [];
  const needsProof = (row: DependenceReport['checks'][number]) =>
    !row.unavailable?.length && (row.status === 'unsupported' || row.status === 'budget');
  for (const variable of variables) {
    const check = await test([variable]);
    if (needsProof(check)) singlesToCheck.push({ variable, check });
  }
  const prover = input.dependenceProof && input.upstreamCommit
    ? (await import('./dependence-proof.ts')).makeProver(
      { req, specs, computedConclusion, actualResults, upstreamCommit: input.upstreamCommit },
      input.dependenceProof, singlesToCheck.map(item => item.variable))
    : undefined;
  const share = prover ? shareProofTerms() : undefined;
  const tryProof = async (check: DependenceReport['checks'][number], varying: Variable[]) => {
    if (!prover || !share || !needsProof(check)) return;
    const result = await prover.prove(varying);
    check.status = result.status;
    if ('proof' in result && result.proof) check.proof = share(result.proof);
  };
  for (const { check, variable } of singlesToCheck) await tryProof(check, [variable]);
  const unchanged = variables.filter((_, i) => ['exhausted', 'proved'].includes(dependence.checks[i].status));
  // Only a separate, successful product check licenses a joint omission.
  if (unchanged.length > 1) await tryProof(await test(unchanged), unchanged);
  if (prover) dependence.proofBatch = prover.finish();
  if (dependence.checks.some(row => row.status === 'budget') ||
      (dependence.proofBatch && dependence.proofBatch.status !== 'complete')) dependence.truncated = true;
  return { critical, irrelevant, joint, dependence };
}
