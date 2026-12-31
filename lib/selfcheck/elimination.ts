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
  specs: ReadonlyMap<string, ModelSpec>;
  verified: ReadonlyMap<string, VerifiedEvidence[][]>;
  actualResults: Record<string, JsonValue>;
  computedConclusion: TriResult;
  runs: VerificationRuns;
  orGroups: string[][];
  jointBudget?: number;
};
type Position = FactPosition & { value: JsonValue; unknownValue: JsonValue; evidence: VerifiedEvidence[] };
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

function withUnknown(value: JsonValue, path: ArgumentPath, unknownValue: JsonValue, depth = 0): JsonValue {
  if (depth === path.length) return unknownValue;
  if (value === null) return null; // A containing option was already omitted.
  const key = path[depth];
  if (Array.isArray(value) && typeof key === 'number') {
    const copy = value.slice();
    copy[key] = withUnknown(value[key], path, unknownValue, depth + 1);
    return copy;
  }
  if (typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, key)) {
    return { ...value, [key]: withUnknown(value[key], path, unknownValue, depth + 1) };
  }
  throw new Error('消元路径不属于该参数 ' + pathSuffix(path));
}

function identifyFacts({ req, specs, verified }: Input) {
  const byIdentity = new Map<string, Group>();
  const excluded: JointElimination['excluded'] = [];
  for (const claim of req.claims) {
    const spec = specs.get(claim.modelId)!;
    for (const [argIndex, value] of claim.args.entries()) {
      const p = spec.params[argIndex];
      const evidence = verified.get(claim.id)![argIndex];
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
        if (!tri && leaf.kind !== 'option-int' && leaf.kind !== 'option') {
          excluded.push({ ...ref, reason: 'unsupported' });
          continue;
        }
        // Do not coalesce different fields (or different active constructors)
        // merely because their truth values and quoted spans coincide.
        const key = JSON.stringify([anchors.length ? anchors : [ref], semantic, path, branchTags(value, path),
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
  return { groups: all.slice(0, MAX_FACT_GROUPS), excluded, truncated: all.length > MAX_FACT_GROUPS };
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
  const { groups, excluded, truncated } = identifyFacts(input);
  const jointBudget = Number.isSafeInteger(input.jointBudget)
    ? Math.max(0, Math.min(DEFAULT_JOINT_BUDGET, input.jointBudget!)) : DEFAULT_JOINT_BUDGET;
  const attempts: JointElimination['attempts'] = [];
  const claims = new Map(req.claims.map(c => [c.id, c]));
  const run = async (indices: number[]) => {
    const changes = new Map<string, JsonValue[]>();
    for (const i of indices) for (const p of groups[i].positions) {
      const args = changes.get(p.claimId) ?? [...claims.get(p.claimId)!.args];
      args[p.argIndex] = withUnknown(args[p.argIndex], p.path ?? [], p.unknownValue);
      changes.set(p.claimId, args);
    }
    const next = { ...actualResults };
    for (const [id, args] of changes) {
      next[id] = await runs.model(claims.get(id)!.modelId, args, 'model', 'elimination');
    }
    const conclusion = await runs.logic(req.logic, next, 'elimination');
    const attempt = { unknown: indices.map(i => groups[i].id), conclusion, unchanged: conclusion === computedConclusion };
    attempts.push(attempt);
    return attempt;
  };
  const irrelevant: KeyFactItem[] = [], critical: KeyFactItem[] = [];
  const singles: number[] = [];
  for (const [i, group] of groups.entries()) {
    const row = await run([i]);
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
    if (seen.size >= jointBudget || attempts.length === totalSets) break;
    const indices = [...combination].sort((a, b) => a - b);
    const key = indices.join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    await run(indices);
  }
  const untestedSets = totalSets === null ? null : totalSets - attempts.length;
  const joint: JointElimination = {
    groups: groups.map(({ id, positions }) => ({ id, refs: positions.map(({ claimId, argIndex, path }) => ({ claimId, argIndex, ...(path ? { path } : {}) })) })),
    excluded, attempts, jointBudget, totalSets, untestedSets,
    stop: !groups.length ? 'no-eligible' : untestedSets === 0 ? 'complete' : 'budget',
    ...recommendations(groups.map(g => g.id), attempts, new Set(singles.map(i => groups[i].id))),
  };
  return { critical, irrelevant, joint };
}
