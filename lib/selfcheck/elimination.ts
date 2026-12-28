import { canonicalKey } from '../bridge/json-key.ts';
import type { JsonValue, ModelSpec } from '../bridge/types.ts';
import { parseTriValue } from './claim-value.ts';
import type { FactPosition, JointElimination, KeyFactItem, SelfCheckKeyFacts, SelfCheckRequest, VerifiedEvidence } from './types.ts';
import type { TriResult, VerificationRuns } from './verification-runs.ts';

const DEFAULT_JOINT_BUDGET = 128;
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
type Position = FactPosition & { unknownValue: JsonValue; evidence: VerifiedEvidence[] };
type Group = { id: string; positions: Position[] };

function identifyFacts({ req, specs, verified }: Input) {
  const byIdentity = new Map<string, Group>();
  const excluded: JointElimination['excluded'] = [];
  for (const claim of req.claims) {
    const spec = specs.get(claim.modelId)!;
    for (const [argIndex, value] of claim.args.entries()) {
      const p = spec.params[argIndex];
      const tri = p.kind === 'tri';
      const ref = { claimId: claim.id, argIndex };
      if (value === null || (tri && value === 'undetermined')) {
        excluded.push({ ...ref, reason: 'already-unknown' });
        continue;
      }
      if (!tri && p.kind !== 'option-int' && p.kind !== 'option') {
        excluded.push({ ...ref, reason: 'unsupported' });
        continue;
      }
      const evidence = verified.get(claim.id)![argIndex];
      // Require identical verified positions, value and parameter semantics. A shared material,
      // number, or similarly spelled name alone is never sufficient.
      const anchors = [...new Set(evidence.map(e => JSON.stringify([e.materialId, e.start, e.end])))].sort();
      const semantic = p.originalName && p.originalType && spec.externalFacts
        ? [spec.lawId, spec.edition, spec.article, spec.paragraph, spec.externalFacts, p.originalName, p.originalType, p.kind, p.unit]
        : [claim.modelId, argIndex];
      const key = JSON.stringify([anchors.length ? anchors : [ref], semantic, canonicalKey(tri ? parseTriValue(value) : value)]);
      const group = byIdentity.get(key) ?? { id: `f${byIdentity.size + 1}`, positions: [] };
      group.positions.push({ ...ref, evidence, unknownValue: tri ? 'undetermined' : null });
      byIdentity.set(key, group);
    }
  }
  return { groups: [...byIdentity.values()], excluded };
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
  const { groups, excluded } = identifyFacts(input);
  const jointBudget = Number.isSafeInteger(input.jointBudget)
    ? Math.max(0, Math.min(DEFAULT_JOINT_BUDGET, input.jointBudget!)) : DEFAULT_JOINT_BUDGET;
  const attempts: JointElimination['attempts'] = [];
  const claims = new Map(req.claims.map(c => [c.id, c]));
  const run = async (indices: number[]) => {
    const changes = new Map<string, JsonValue[]>();
    for (const i of indices) for (const p of groups[i].positions) {
      const args = changes.get(p.claimId) ?? [...claims.get(p.claimId)!.args];
      args[p.argIndex] = p.unknownValue;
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
    for (const { claimId, argIndex, evidence, unknownValue } of group.positions) {
      const claim = claims.get(claimId)!;
      const spec = specs.get(claim.modelId)!;
      const p = spec.params[argIndex], ev = evidence[0];
      (row.unchanged ? irrelevant : critical).push({
        factId: group.id, claimId, argIndex, modelId: claim.modelId, lawTitle: spec.lawTitle, article: spec.article,
        paramName: p.name, originalName: p.originalName, originalType: p.originalType,
        value: claim.args[argIndex], unknownValue, evidence, excerpt: ev?.excerpt ?? '', materialId: ev?.materialId,
        variantConclusion: row.conclusion, label: row.unchanged ? '单独缺失不影响结论' : '关键前提',
        reason: (group.positions.length > 1 ? '已同时替换同一事实的各处引用。' : '') + (row.unchanged
          ? '其余输入不变时，单独缺少这一项不影响结论。'
          : `该事实改为未知后，结论由 ${computedConclusion} 变为 ${row.conclusion}，须核对原话。`),
      });
    }
  }
  const seen = new Set<string>();
  const totalSets = groups.length <= 53 ? 2 ** groups.length - 1 : null;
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
    groups: groups.map(({ id, positions }) => ({ id, refs: positions.map(({ claimId, argIndex }) => ({ claimId, argIndex })) })),
    excluded, attempts, jointBudget, totalSets, untestedSets,
    stop: !groups.length ? 'no-eligible' : untestedSets === 0 ? 'complete' : 'budget',
    ...recommendations(groups.map(g => g.id), attempts, new Set(singles.map(i => groups[i].id))),
  };
  return { critical, irrelevant, joint };
}
