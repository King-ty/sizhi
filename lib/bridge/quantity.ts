import type { JsonValue, ParamFieldSpec } from './types.ts';
import type { UnitTag } from '../ir/units.ts';

/** Numeric units may depend on one explicitly reviewed enum or Bool. A numeric
 * selector addresses a top-level argument. A string addresses a sibling field
 * in the same instance, including the current list element or ADT payload. */
export interface UnitSelection {
  from: number | string;
  units: Record<string, UnitTag>;
}

export function resolvedUnit(
  spec: ParamFieldSpec, args: JsonValue[], root?: JsonValue, path: (string | number)[] = [],
): UnitTag | undefined {
  if (spec.unitStatus) return undefined;
  if (spec.kind === 'option' && spec.item) return resolvedUnit(spec.item, args, root, path);
  const selection = spec.unitSource?.selection;
  if (!selection) return spec.unit;

  let selector: JsonValue | undefined;
  if (typeof selection.from === 'number') {
    selector = args[selection.from];
  } else {
    let parent = root;
    for (const key of path.slice(0, -1)) {
      if (parent === null || typeof parent !== 'object' || !Object.hasOwn(parent, key)) return undefined;
      parent = Array.isArray(parent) ? parent[Number(key)] : parent[key];
    }
    if (parent && typeof parent === 'object' && !Array.isArray(parent) && Object.hasOwn(parent, selection.from)) {
      selector = parent[selection.from];
    }
  }
  if (typeof selector !== 'string' && typeof selector !== 'boolean') return undefined;
  const key = String(selector);
  return Object.hasOwn(selection.units, key) ? selection.units[key] : undefined;
}

/** Stronger than the unit. Only assigned to individually reviewed positions. */
export type InputRule = 'validYmd' | 'validYmd8' | 'filingClock';

export function inputRuleMatches(rule: string, unit?: string): rule is InputRule {
  return rule === 'filingClock' ? unit === 'minuteOfDay'
    : (rule === 'validYmd' || rule === 'validYmd8') && unit === 'ymdKey';
}

export function isFilingClock(spec: ParamFieldSpec): boolean {
  return spec.kind === 'tuple' && spec.items?.length === 2 &&
    spec.items.every(f => f.kind === 'int' && !f.unitStatus && f.unit === 'minuteOfDay' && f.unitSource?.inputRule === 'filingClock');
}
