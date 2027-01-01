import type { JsonValue } from '../bridge/types.ts';
import type { UnitTag } from '../ir/units.ts';

/** Explicit integer constraints, always in the stated minimum unit. */
export const operators = ['gt', 'gte', 'lt', 'lte'] as const;
export type Operator = typeof operators[number];
export type Bounds = { unit: UnitTag } & Partial<Record<Operator, number>>;
export type IntervalValue = { interval: Bounds };
export function hasInterval(value: JsonValue): value is IntervalValue {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, 'interval');
}

export function integerBounds(bounds: Bounds, domain: 'Nat' | 'Int') {
  const { gte, gt, lte, lt } = bounds;
  if (!operators.some(k => bounds[k] !== undefined)
    || (gte !== undefined && gt !== undefined) || (lte !== undefined && lt !== undefined)) return;
  for (const k of operators) {
    const n = bounds[k];
    if (n !== undefined && (!Number.isSafeInteger(n) || (domain === 'Nat' && n < 0))) return;
  }
  // Undefined denotes an actual open end of the model domain, never a sentinel.
  const lo = gt !== undefined ? gt + 1 : gte ?? (domain === 'Nat' ? 0 : undefined);
  const hi = lt !== undefined ? lt - 1 : lte;
  if ((lo !== undefined && !Number.isSafeInteger(lo)) || (hi !== undefined && !Number.isSafeInteger(hi))
    || (lo !== undefined && hi !== undefined && lo > hi)) return;
  return { lo, hi };
}

export function displayBounds(b: Bounds) {
  const left = b.gt !== undefined ? '(' + b.gt : b.gte !== undefined ? '[' + b.gte : '(−∞';
  const right = b.lt !== undefined ? b.lt + ')' : b.lte !== undefined ? b.lte + ']' : '+∞)';
  return left + ', ' + right;
}

export type Comparison = { op: Operator; start: number; end: number; linkedLeft?: boolean; linkedRight?: boolean; invalid?: boolean };
const terms: Record<Operator, [RegExp, RegExp]> = {
  gte: [/(?:大于或等于|大于等于|不低于|不少于|不小于|至少|>=|≥)\s*$/, /^\s*(?:及以上|以上)/],
  lte: [/(?:小于或等于|小于等于|不高于|不得超过|不超过|不多于|不大于|至多|最多|<=|≤)\s*$/, /^\s*(?:及以下|以下|以内)/],
  gt: [/(?:超过|大于|多于|高于|>)\s*$/, /^\s*(?:以上[（(]不含[）)])/],
  lt: [/(?:小于|少于|低于|不满|不足|<)\s*$/, /^\s*(?:以下[（(]不含[）)])/],
};

// Match only explicit comparator forms. Never accept a shortened excerpt that
// has discarded the comparator or changed its direction.
export function comparison(text: string, start: number, end: number): Comparison | undefined {
  const before = text.slice(Math.max(0, start - 48), start);
  const after = text.slice(end, end + 48);
  let best: Comparison | undefined;
  for (const op of operators) {
    const left = before.match(terms[op][0]);
    const right = after.match(terms[op][1]);
    if (left && (!best || start - left[0].length < best.start)) best = { op, start: start - left[0].length, end };
    if (right && (!best || end + right[0].length > best.end)) {
      if (best && best.start < start) return { ...best, invalid: true };
      best = { op, start, end: end + right[0].length };
    }
  }
  if (best && (/(?:非|不|并非|不是|不得|未|没有|约|大约|或)\s*$/.test(text.slice(Math.max(0, best.start - 10), best.start))
    || /^\s*(?:[（(]不含|左右|上下|余)/.test(text.slice(best.end, best.end + 14)))) best.invalid = true;
  return best;
}

export function linked(text: string, a: Comparison, b: Comparison) {
  const middle = text.slice(a.end, b.start);
  return a.end <= b.start && /^(?:\s*[,，]?\s*(?:且|并且|同时|并)\s*|\s*)$/.test(middle);
}
