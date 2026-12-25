import type { Binding, Tri, VarDecl } from '../ir/types.ts';

export const DEFAULT_INT_LADDER = [0, 1, 5, 10, 12, 15, 20, 24, 30, 45, 60, 100, 200, 1000];

export function generateCandidateBindings(vars: readonly VarDecl[], maxCombos = 20_000, intLadder: readonly number[] = DEFAULT_INT_LADDER): { bindings: Binding[]; exhaustive: boolean; total: number } {
  const domains: (Tri | number)[][] = vars.map((v) => (v.type === 'tri' ? ['negated', 'undetermined', 'established'] : [...intLadder]));
  let total = 1;
  for (const d of domains) total *= Math.max(1, d.length);
  const allTri = vars.every((v) => v.type === 'tri');
  const exhaustive = allTri && total <= maxCombos;
  const limit = exhaustive ? total : maxCombos;
  const bindings: Binding[] = [];
  if (vars.length === 0) return { bindings: [{}], exhaustive: true, total: 1 };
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
