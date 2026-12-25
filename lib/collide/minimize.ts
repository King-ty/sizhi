import type { Binding, DraftRule, VarDecl } from '../ir/types.ts';

export type IsCollisionFn = (input: Binding) => boolean;

function baselineCandidatesForVar(v: VarDecl, current: Binding[string], domainHint?: readonly number[]): (Binding[string])[] {
  if (v.type === 'tri') {
    const order: Binding[string][] = ['negated', 'established', 'undetermined'];
    return order.filter((x) => x !== current);
  }
  const out: number[] = [];
  for (const n of [0, 1, 2, 5, 10, -1, -5]) out.push(n);
  if (domainHint && domainHint.length > 0) {
    out.push(Math.min(...domainHint));
  }
  return Array.from(new Set(out)).filter((x) => x !== current);
}

export function minimizeBinding(
  rule: DraftRule,
  input: Binding,
  isCollision: IsCollisionFn,
  domainHints?: Record<string, readonly number[]>,
): Binding {
  if (!isCollision(input)) return input;
  let current: Binding = { ...input };
  let changed = true;
  let guard = 0;
  while (changed && guard < 20) {
    changed = false;
    guard += 1;
    for (const v of rule.vars) {
      const curVal = current[v.id];
      const candidates = baselineCandidatesForVar(v, curVal, domainHints?.[v.id]);
      for (const c of candidates) {
        const next = { ...current, [v.id]: c };
        if (isCollision(next)) {
          current = next;
          changed = true;
          break;
        }
      }
    }
  }
  return current;
}

export async function minimizeBindingAsync(
  rule: DraftRule,
  input: Binding,
  isCollision: (input: Binding) => Promise<boolean>,
  domainHints?: Record<string, readonly number[]>,
): Promise<Binding> {
  if (!(await isCollision(input))) return input;
  let current: Binding = { ...input };
  let changed = true;
  let guard = 0;
  while (changed && guard < 12) {
    changed = false;
    guard += 1;
    for (const v of rule.vars) {
      const candidates = baselineCandidatesForVar(v, current[v.id], domainHints?.[v.id]);
      for (const c of candidates) {
        const next = { ...current, [v.id]: c };
        if (await isCollision(next)) {
          current = next;
          changed = true;
          break;
        }
      }
    }
  }
  return current;
}
