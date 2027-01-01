import { unitRatio, type UnitRatio } from '../ir/unit-scale.ts';
import { nat, type Goal, type Term } from './terms.ts';
import type { ProofIndex } from './resources.ts';

/** Quantification is over the original unit. A fractional multiplier cannot
 * be applied to every integer in a universal goal. Never use floor division
 * and never add a divisibility hypothesis that the caller did not specify. */
export function scaledTerm(term: Term, type: Goal['domains'][number], ratio: UnitRatio, index: ProofIndex): Term | undefined {
  const known = unitRatio(ratio.from, ratio.to);
  if (!known || known.denominator !== 1 || ratio.denominator !== 1 || ratio.numerator !== known.numerator) return;
  if (ratio.numerator === 1) return term;
  if (!index.unitScaling || (type !== 'int' && type !== 'nat')) return;
  return [type === 'int' ? 'scaleInt' : 'scaleNat', term, nat(ratio.numerator)];
}
