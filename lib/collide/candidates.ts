import { canonicalKey } from '../bridge/json-key.ts';
import type { Binding, DraftRule, Expr, Tri, VarDecl } from '../ir/types.ts';

export const DEFAULT_INT_LADDER = [0, 1, 5, 10, 12, 15, 20, 24, 30, 45, 60, 100, 200, 1000];
const TRI: Tri[] = ['negated', 'undetermined', 'established'];

export interface CandidatePlan extends Iterable<Binding> {
  total: number;
  plannedCount: number;
  exhaustive: boolean;
}

function cartesian(vars: readonly VarDecl[], maxCombos: number, ladder: (id: string) => readonly number[]): CandidatePlan {
  if (!Number.isSafeInteger(maxCombos) || maxCombos < 0) throw new Error('输入数量上限须为非负整数。');
  if (new Set(vars.map(v => v.id)).size !== vars.length) throw new Error('变量名不能重复。');
  const domains = vars.map(v => v.type === 'tri' ? TRI : [...new Set(ladder(v.id).filter(Number.isSafeInteger))]);
  const total = domains.reduce((n, values) => n * values.length, 1);
  const plannedCount = Math.min(maxCombos, total);
  return {
    total, plannedCount, exhaustive: vars.every(v => v.type === 'tri') && total === plannedCount,
    *[Symbol.iterator]() {
      for (let i = 0; i < plannedCount; i++) {
        const input: Binding = {};
        let n = i;
        for (let j = vars.length - 1; j >= 0; j--) {
          const d = domains[j];
          input[vars[j].id] = d[n % d.length];
          n = Math.floor(n / d.length);
        }
        yield input;
      }
    },
  };
}

export function generateCandidateBindings(vars: readonly VarDecl[], maxCombos = 20_000, intLadder: readonly number[] = DEFAULT_INT_LADDER) {
  const plan = cartesian(vars, maxCombos, () => intLadder);
  return { bindings: Array.from(plan), exhaustive: plan.exhaustive, total: plan.total };
}

/** Put a variable's own thresholds first so a bounded run can exercise the transition. */
export function planRuleBindings(rule: DraftRule, limit = 20_000): CandidatePlan {
  const thresholds = new Map<string, Set<number>>();
  function visit(e: Expr) {
    switch (e.kind) {
      case 'cmp':
        for (const [a, b] of [[e.left, e.right], [e.right, e.left]]) {
          if (a.kind !== 'var' || b.kind !== 'int') continue;
          const values = thresholds.get(a.name) ?? new Set<number>();
          for (const n of [b.value, b.value - 1, b.value + 1]) if (Number.isSafeInteger(n) && n >= 0) values.add(n);
          thresholds.set(a.name, values);
        }
        break;
      case 'and': case 'or': e.args.forEach(visit); break;
      case 'not': visit(e.arg); break;
      case 'implies': visit(e.left); visit(e.right); break;
    }
  }
  rule.when.forEach(visit);
  rule.unless.forEach(visit);
  return cartesian(rule.vars, limit, id => [...thresholds.get(id) ?? [], ...DEFAULT_INT_LADDER]);
}

/** For externally generated samples e.g. solver answers. Cartesian plans are unique by construction. */
export function uniqueCandidates(inputs: readonly Binding[]): Binding[] {
  const seen = new Set<string>();
  return inputs.filter(input => {
    const key = canonicalKey(input);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
