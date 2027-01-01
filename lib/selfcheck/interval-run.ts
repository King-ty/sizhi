import { checkFields } from '../bridge/field-names.ts';
import { ModelInputError } from '../bridge/schema-validate.ts';
import { resolvedUnit } from '../bridge/quantity.ts';
import type { IntervalProof, JsonValue, ModelSpec } from '../bridge/types.ts';
import { hasInterval, type Bounds } from '../verify/interval.ts';
import { isObj, parseTriValue } from './claim-value.ts';
import { checkedIntervalProof, intervalDomain } from './interval-proof.ts';
import type { VerificationRuns } from './verification-runs.ts';

export class IntervalInputError extends ModelInputError {}

export type IntervalSlot = {
  argIndex: number; bounds: Bounds; lo: number; hi: number;
  receipt?: IntervalProof;
};

export function intervalSlot(spec: ModelSpec, args: JsonValue[], upstream: string, path: string) {
  let slot: IntervalSlot | undefined;
  for (const [argIndex, value] of args.entries()) {
    const param = spec.params[argIndex];
    if (!['int', 'option-int'].includes(param.kind) || !hasInterval(value)) continue;
    const label = path + '[' + argIndex + ']';
    checkFields(value, ['interval'], label);
    const bounds = value.interval;
    if (!isObj(bounds)) throw new Error(label + '.interval 须为整数区间');
    checkFields(bounds, ['unit', 'gte', 'lte'], label + '.interval');
    if (slot) throw new IntervalInputError('每次模型调用只支持一个变化的整数参数');
    const domain = intervalDomain(spec, argIndex);
    if (!domain) throw new IntervalInputError('此签名或参数约束暂不支持整数区间');
    const unit = resolvedUnit(param, args);
    if (!unit || bounds.unit !== unit || ['calendarOrWorkday', 'calendarOrWorkdayIndex'].includes(unit)) {
      throw new IntervalInputError('请核对区间单位和计量口径，须与模型参数一致');
    }
    const { gte: lo, lte: hi } = bounds;
    if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || (domain === 'Nat' && lo < 0) || lo > hi) {
      throw new IntervalInputError('请提供非空、在模型整数域内的安全整数区间');
    }
    slot = { argIndex, bounds, lo, hi, receipt: checkedIntervalProof(spec, argIndex, upstream) };
  }
  return slot;
}

type Sample = { value: number; result: JsonValue };
export type IntervalAssessment = {
  argIndex: number; bounds: Bounds; samples: Sample[];
  status: 'uniform' | 'mixed' | 'inconclusive';
  method: 'singleton' | 'endpoints' | 'cells' | 'witnesses' | 'unverified';
  signature?: string; theorem?: string; cuts?: number[];
};

export function intervalReason(row: IntervalAssessment) {
  if (row.status === 'mixed') return '已实算出不同结果，区间不能确定唯一结论';
  if (row.status === 'inconclusive') return row.method === 'unverified'
    ? '没有适用于该参数及版本的证明，无法确认全区间结果' : '区间内的模型判断未定，不能据此给出确定结论';
  return row.method === 'singleton' ? '区间只含一个合法整数，已实算'
    : row.method === 'endpoints' ? '两端结果一致，已用 Lean 端点定理验证全区间'
      : '已按 Lean 证明的分段核对整个区间，结果一致';
}

// Each model call uses the unmodified bridge. A verified cell theorem says
// that two inputs on the same side of every cut give the same output for
// every fixed choice of the other arguments. No result is inferred from a
// sample alone and there is no loop over the integers in the interval.
export async function assessInterval(slot: IntervalSlot, modelId: string, args: JsonValue[],
  runs: VerificationRuns, stage: 'model' | 'elimination'): Promise<IntervalAssessment> {
  const { bounds, argIndex, lo, hi, receipt } = slot;
  const samples: Sample[] = [];
  const sample = async (value: number) => {
    const input = args.slice();
    input[argIndex] = value;
    const result = await runs.model(modelId, input, 'interval[' + argIndex + ']', stage);
    if (!parseTriValue(result)) throw new IntervalInputError('该模型没有直接的三值输出');
    samples.push({ value, result });
    return result;
  };
  const first = await sample(lo);
  const status = parseTriValue(first) === 'undetermined' ? 'inconclusive' : 'uniform';
  const base = { argIndex, bounds, samples };
  if (lo === hi) return { ...base, method: 'singleton', status };
  const last = await sample(hi);
  if (first !== last) return { ...base, method: 'witnesses', status: 'mixed' };
  if (receipt?.endpoints) {
    return { ...base, method: 'endpoints', theorem: receipt.endpoints, signature: receipt.signature, status };
  }
  if (receipt?.cells) {
    const { cuts, theorem } = receipt.cells;
    const proof = { ...base, theorem, cuts, signature: receipt.signature };
    for (const x of cuts) {
      if (x > lo && x < hi && await sample(x) !== first) return { ...proof, method: 'cells', status: 'mixed' };
    }
    return { ...proof, method: 'cells', status };
  }
  return { ...base, method: 'unverified', status: 'inconclusive' };
}
