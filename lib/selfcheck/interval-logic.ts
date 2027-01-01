import type { JsonValue } from '../bridge/types.ts';
import { canonicalKey } from '../bridge/json-key.ts';
import { isObj } from './claim-value.ts';
import { intervalArgument, type IntervalAssessment } from './interval-run.ts';
import type { SelfCheckClaimInput, SelfCheckRequest } from './types.ts';
import type { TriResult, VerificationRuns } from './verification-runs.ts';

export function completeMixed(row: IntervalAssessment) {
  return row.status === 'mixed' && row.cuts !== undefined && !!row.theorem;
}

export function possibleResults(row: IntervalAssessment) {
  return [...new Set(row.samples.map(p => p.result))];
}

export function matchesPossibilities(claim: SelfCheckClaimInput, row: IntervalAssessment) {
  const expected = claim.expectedResult;
  if (claim.expectedConclusion !== undefined || !isObj(expected) || Object.keys(expected).length !== 1
    || !Array.isArray(expected.possible)) return false;
  if (claim.extract !== undefined) return false;
  const actual = possibleResults(row);
  return actual.length === expected.possible.length && actual.every(v =>
    Array.isArray(expected.possible) && expected.possible.includes(v));
}

type Output = Record<string, JsonValue>;
type Choice = { value: number; outputs: Output };
type Assignment = { inputs: Record<string, number>; conclusion: TriResult };
export type FormulaCoverage = {
  status: 'uniform' | 'mixed' | 'inconclusive';
  assignments: Assignment[];
  groups: { key: string; claims: string[]; representatives: number[] }[];
};

// The union of representatives includes the first feasible integer in every
// cell of the common refinement. Keep correlated outputs together and remove
// duplicate vectors before combining independent variables. Only Lean evaluates
// the formula. Stopping a search may refute uniformity but can never certify it.
export async function intervalLogic(req: SelfCheckRequest, ranges: ReadonlyMap<string, IntervalAssessment>,
  results: Output, runs: VerificationRuns, stage: 'logic' | 'elimination', changes?: Map<string, JsonValue[]>) {
  const groups = new Map<string, { claim: SelfCheckClaimInput; range: IntervalAssessment }[]>();
  for (const claim of req.claims) {
    const range = ranges.get(claim.id);
    if (!range || range.status !== 'mixed') continue;
    if (!completeMixed(range)) return;
    const shared = claim.shared?.[range.argIndex];
    const key = shared ? 'ref:' + shared : 'claim:' + claim.id;
    const list = groups.get(key) ?? [];
    list.push({ claim, range });
    groups.set(key, list);
  }
  if (!groups.size) return;
  const coverage: FormulaCoverage = { status: 'inconclusive', assignments: [], groups: [] };
  const columns: Choice[][] = [];
  let combinations = 1;
  for (const [key, group] of groups) {
    const representatives = [...new Set(group.flatMap(({ range }) => range.samples.map(s => s.value)))].sort((a, b) => a - b);
    coverage.groups.push({ key, claims: group.map(r => r.claim.id), representatives });
    const choices = new Map<string, Choice>();
    for (const value of representatives) {
      const outputs: Output = Object.create(null);
      for (const { claim, range } of group) {
        const args = (changes?.get(claim.id) ?? claim.args).slice();
        args[range.argIndex] = intervalArgument(value, range.ratio);
        outputs[claim.id] = await runs.model(claim.modelId, args, key, stage === 'logic' ? 'model' : stage);
      }
      const fingerprint = canonicalKey(outputs);
      if (!choices.has(fingerprint)) choices.set(fingerprint, { value, outputs });
    }
    columns.push([...choices.values()]);
    combinations *= choices.size;
  }
  // Bound the product of independent output vectors, not the size of any
  // numeric interval. Report an incomplete computation if this is reached.
  const limit = 4096;
  for (let i = 0; i < Math.min(combinations, limit); i++) {
    let rank = i;
    const inputs: Record<string, number> = Object.create(null);
    const row: Output = Object.assign(Object.create(null), results);
    for (const [j, options] of columns.entries()) {
      const picked = options[rank % options.length];
      rank = Math.floor(rank / options.length);
      inputs[coverage.groups[j].key] = picked.value;
      Object.assign(row, picked.outputs);
    }
    const conclusion = await runs.logic(req.logic, row, stage);
    coverage.assignments.push({ inputs, conclusion });
    if (conclusion !== coverage.assignments[0].conclusion) {
      coverage.status = 'mixed';
      return coverage;
    }
  }
  if (coverage.assignments.length === combinations) coverage.status = 'uniform';
  return coverage;
}
