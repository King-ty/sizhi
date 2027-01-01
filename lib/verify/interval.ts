import type { JsonValue } from '../bridge/types.ts';
import type { UnitTag } from '../ir/units.ts';

/** Explicit integer constraints, always in the stated minimum unit. */
export type Bounds = { unit: UnitTag; gte: number; lte: number };
export type IntervalValue = { interval: Bounds };
export function hasInterval(value: JsonValue): value is IntervalValue {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, 'interval');
}
