import { cancelSummary, countsAsConflict, type CollisionCase, type CollisionSummary, type RunControl } from './engine.ts';
import type { Binding, DraftRule, VarDecl } from '../ir/types.ts';

export type IsCollisionFn = (input: Binding) => boolean;

function baselineCandidatesForVar(v: VarDecl, current: Binding[string], domainHint?: readonly number[]): (Binding[string])[] {
  if (v.type === 'tri') {
    const order: Binding[string][] = ['negated', 'established', 'undetermined'];
    return order.slice(0, Math.max(0, order.indexOf(current)));
  }
  if (typeof current !== 'number') return [];
  const out = [0, 1, 2, 5, 10, ...(domainHint ?? [])];
  return [...new Set(out)].filter(n => Number.isSafeInteger(n) && n >= 0 && n < Math.abs(current)).sort((a, b) => a - b);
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
  control: RunControl = {},
): Promise<Binding> {
  if (control.shouldCancel?.() || !(await isCollision(input))) return input;
  let current: Binding = { ...input };
  let changed = true;
  let guard = 0;
  while (changed && guard < 12) {
    changed = false;
    guard += 1;
    await control.yieldControl?.();
    for (const v of rule.vars) {
      if (control.shouldCancel?.()) return input;
      const candidates = baselineCandidatesForVar(v, current[v.id], domainHints?.[v.id]);
      for (const c of candidates) {
        const next = { ...current, [v.id]: c };
        if (control.shouldCancel?.()) return input;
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

/** Never overwrite a confirmed observation or count a search probe as a new sample. */
export async function simplifyConfirmed(
  rule: DraftRule,
  summary: CollisionSummary,
  evaluate: (input: Binding) => Promise<CollisionCase | { kind: string }>,
  control: RunControl = {},
): Promise<CollisionSummary> {
  if (summary.cancelled) return summary;
  const cases = [...summary.cases];
  const notes = [...summary.notes];
  let failures = 0;
  const stop = () => cancelSummary({ ...summary, cases, notes });
  for (const [i, original] of cases.slice(0, 5).entries()) {
    if (control.shouldCancel?.()) return stop();
    const check = async (input: Binding) => {
      const actual = await evaluate(input);
      if ('kind' in actual) throw new Error('无法复核简化输入');
      return countsAsConflict(actual.relation, summary.conflictMode) && actual.draftConclusion === original.draftConclusion && actual.modelConclusion === original.modelConclusion
        ? actual : null;
    };
    try {
      const min = await minimizeBindingAsync(rule, original.input, async b => !!(await check(b)), undefined, control);
      if (control.shouldCancel?.()) return stop();
      if (rule.vars.every(v => min[v.id] === original.input[v.id])) continue;
      const simplified = await check(min);
      if (control.shouldCancel?.()) return stop();
      if (simplified) cases[i] = { ...original, simplified };
      else failures++;
    } catch {
      failures++;
    }
  }
  if (failures) notes.push(`${failures} 组反例简化未通过复核，已保留原始输入。`);
  if (cases.some(c => c.simplified)) notes.push('简化输入已重新实算，两侧结论与原反例相同。复核不计入样本数。');
  return control.shouldCancel?.() ? stop() : { ...summary, cases, notes };
}
