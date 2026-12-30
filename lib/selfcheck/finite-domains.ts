import { inputTreatment } from '../proof/parameters.ts';
import { pendingDownload } from '../resources/network.ts';
import type { JsonValue, ParamFieldSpec } from '../bridge/types.ts';
import type { TriResult } from './verification-runs.ts';

export type Domain = { size: number; values?: JsonValue[] };
export type Unavailable = { reason: 'constraint' | 'no-tri' };
export type VariantResult = TriResult | Unavailable;
export type CheckResult = {
  proof?: import('./dependence-proof.ts').Independence;
  status: 'proved' | 'unproved' | 'exhausted' | 'counterexample' | 'budget' | 'unsupported' | 'fault';
  cardinality: number | null;
  evaluated: number;
  unavailable?: (Unavailable & { values: JsonValue[] })[];
  counterexample?: { values: JsonValue[]; conclusion: TriResult };
};

/** Only a signature declaring an entire domain can license enumeration.
 * Sample vectors and examples are deliberately ignored. */
export function finiteDomain(field: ParamFieldSpec, limit: number): Domain | undefined {
  let values: JsonValue[] | undefined;
  const treatment = inputTreatment(field);
  if (treatment === 'bool') values = [false, true];
  if (treatment === 'enum') values = [...new Set(field.values!)];
  if (treatment === 'choices') values = [...new Set(field.allowedNumbers!)];
  if (treatment === 'fin') {
    if (field.size! > limit) return { size: field.size! };
    values = Array.from({ length: field.size! }, (_, i) => i);
  }
  if (!values?.length) return;
  return values.length <= limit ? { size: values.length, values } : { size: values.length };
}

/** Reserve the whole product before the first evaluation. An actual, fully
 * evaluated counterexample can disprove independence early. A prefix can never
 * establish it, even on timeout or after a model rejects a dependent value. */
export async function checkProduct(
  domains: (Domain | undefined)[], baseline: TriResult, budget: number,
  evaluate: (values: JsonValue[]) => Promise<VariantResult>,
): Promise<CheckResult> {
  if (!domains.length || domains.some(d => !d || !Number.isSafeInteger(d.size) || d.size <= 0)) {
    return { status: 'unsupported', cardinality: null, evaluated: 0 };
  }
  const all = domains as Domain[];
  let cardinality = 1;
  for (const d of all) {
    if (d.size > Math.floor(Number.MAX_SAFE_INTEGER / cardinality)) {
      return { status: 'budget', cardinality: null, evaluated: 0 };
    }
    cardinality *= d.size;
  }
  if (!Number.isSafeInteger(budget) || cardinality > budget || all.some(d => d.values?.length !== d.size)) {
    return { status: 'budget', cardinality, evaluated: 0 };
  }
  const unavailable: NonNullable<CheckResult['unavailable']> = [];
  for (let n = 0; n < cardinality; n++) {
    let rest = n;
    const values = all.map(d => {
      const value = d.values![rest % d.size];
      rest = Math.floor(rest / d.size);
      return value;
    });
    let conclusion: VariantResult;
    try {
      conclusion = await evaluate(values);
      // A missing projection cannot prove independence. Other assignments
      // in this reserved product can still give a genuine counterexample.
      if (typeof conclusion === 'object') {
        if (conclusion.reason !== 'constraint' && conclusion.reason !== 'no-tri') throw new Error('无效的未覆盖原因');
        unavailable.push({ values, reason: conclusion.reason });
        continue;
      }
      if (!['negated', 'established', 'undetermined'].includes(conclusion)) throw new Error('无效的三值结论');
    } catch (error) {
      if (pendingDownload(error) || (error instanceof Error && error.name === 'AbortError')) throw error;
      return { status: 'fault', cardinality, evaluated: n, ...(unavailable.length ? { unavailable } : {}) };
    }
    if (conclusion !== baseline) {
      return { status: 'counterexample', cardinality, evaluated: n + 1, counterexample: { values, conclusion },
        ...(unavailable.length ? { unavailable } : {}) };
    }
  }
  return unavailable.length ? { status: 'unsupported', cardinality, evaluated: cardinality, unavailable }
    : { status: 'exhausted', cardinality, evaluated: cardinality };
}
