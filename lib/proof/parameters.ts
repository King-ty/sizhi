import type { ParamFieldSpec } from '../bridge/types.ts';

type InputTreatment = 'omit' | 'nat' | 'int' | 'string' | 'bool' | 'fin' | 'enum' | 'choices' | 'children' | 'unsupported';

/** The signature controls the quantified domain. Sample values never do.
 * A container is traversed with its current length and constructor fixed. */
export function inputTreatment(field: ParamFieldSpec): InputTreatment {
  switch (field.kind) {
    case 'tri': case 'option': case 'option-int': return 'omit';
    case 'int':
      if (field.allowedNumbers?.length) return field.allowedNumbers.every(Number.isSafeInteger) ? 'choices' : 'unsupported';
      if (field.leanType === 'Int' || field.typeLabel === 'Int') return 'int';
      if (field.leanType === 'Nat' || field.typeLabel === 'Nat') return 'nat';
      return 'unsupported';
    case 'bool': return 'bool';
    case 'string': return 'string';
    case 'fin': return Number.isSafeInteger(field.size) && field.size! > 0 ? 'fin' : 'unsupported';
    case 'enum': return field.values?.length ? 'enum' : 'unsupported';
    case 'struct': case 'tuple': case 'list': case 'adt': case 'sum':
    case 'fn-expr': case 'fun-table': return 'children';
    default: return 'unsupported';
  }
}
