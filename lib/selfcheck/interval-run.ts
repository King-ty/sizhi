import { conversionText, convertInteger, sourceCut, type UnitRatio } from '../ir/unit-scale.ts';
import { checkFields } from '../bridge/field-names.ts';
import { ModelInputError } from '../bridge/schema-validate.ts';
import { resolvedUnit } from '../bridge/quantity.ts';
import type { IntervalProof, JsonValue, ModelSpec } from '../bridge/types.ts';
import { hasInterval, integerBounds, operators, type Bounds } from '../verify/interval.ts';
import { isObj, parseTriValue } from './claim-value.ts';
import { checkedIntervalProof, intervalDomain } from './interval-proof.ts';
import type { VerificationRuns } from './verification-runs.ts';

export class IntervalInputError extends ModelInputError {}

export type IntervalSlot = {
  argIndex: number; bounds: Bounds; lo?: number; hi?: number;
  receipt?: IntervalProof; ratio?: UnitRatio;
};

export function intervalSlot(spec: ModelSpec, args: JsonValue[], upstream: string, path: string, scales?: Record<number, UnitRatio>) {
  let slot: IntervalSlot | undefined;
  for (const [argIndex, value] of args.entries()) {
    const param = spec.params[argIndex];
    if (!['int', 'option-int'].includes(param.kind) || !hasInterval(value)) continue;
    const label = path + '[' + argIndex + ']';
    checkFields(value, ['interval'], label);
    const bounds = value.interval;
    if (!isObj(bounds)) throw new Error(label + '.interval 须为整数区间');
    checkFields(bounds, ['unit', ...operators], label + '.interval');
    if (slot) throw new IntervalInputError('每次模型调用只支持一个变化的整数参数');
    const domain = intervalDomain(spec, argIndex);
    if (!domain) throw new IntervalInputError('此签名或参数约束暂不支持整数区间');
    const unit = resolvedUnit(param, args);
    const ratio = scales?.[argIndex];
    if (!unit || (ratio ? ratio.to !== unit || ratio.from !== bounds.unit : bounds.unit !== unit)
      || ['calendarOrWorkday', 'calendarOrWorkdayIndex'].includes(unit)) {
      throw new IntervalInputError('请核对区间单位和计量口径，须与模型参数一致');
    }
    const normalized = integerBounds(bounds, domain);
    if (!normalized) throw new IntervalInputError('区间为空、边界矛盾或越界，请按模型的最小单位核对比较符和整数取值');
    if (ratio) {
      const { lo, hi } = normalized;
      // A reduced denominator d > 1 cannot divide consecutive integers.
      // Testing the endpoints alone would drop all the intermediate residues.
      if (ratio.denominator !== 1 && (lo === undefined || lo !== hi)) {
        throw new IntervalInputError(label + ' ' + conversionText(ratio) + '，区间内有取值无法精确表示，不能只换算两端');
      }
      for (const edge of [lo, hi]) {
        if (edge === undefined) continue;
        const result = convertInteger(edge, ratio);
        if (typeof result !== 'number') throw new IntervalInputError(label + ' ' + result);
      }
    }
    slot = { argIndex, bounds, ...normalized, ...(ratio ? { ratio } : {}), receipt: checkedIntervalProof(spec, argIndex, upstream) };
  }
  return slot;
}

type Sample = { value: number; argument?: number; result: JsonValue };
export function intervalArgument(value: number, ratio?: UnitRatio) {
  const result = ratio ? convertInteger(value, ratio) : value;
  if (typeof result !== 'number') throw new IntervalInputError(result);
  return result;
}
export type IntervalAssessment = {
  argIndex: number; bounds: Bounds; samples: Sample[];
  status: 'uniform' | 'mixed' | 'inconclusive';
  method: 'singleton' | 'endpoints' | 'cells' | 'witnesses' | 'unverified';
  signature?: string; theorem?: string; cuts?: number[];
  ratio?: UnitRatio; sourceCuts?: number[];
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
  const { bounds, argIndex, lo, hi, receipt, ratio } = slot;
  const samples: Sample[] = [];
  const sample = async (value: number) => {
    const input = args.slice();
    const argument = intervalArgument(value, ratio);
    input[argIndex] = argument;
    const result = await runs.model(modelId, input, 'interval[' + argIndex + ']', stage);
    if (!parseTriValue(result)) throw new IntervalInputError('该模型没有直接的三值输出');
    samples.push({ value, ...(ratio ? { argument } : {}), result });
    return result;
  };
  const base = { argIndex, bounds, samples, ...(ratio ? { ratio } : {}) };
  const unresolved = { ...base, method: 'unverified' as const, status: 'inconclusive' as const };
  // For Int without a lower bound, one value left of the first certified
  // cut represents the entire left tail. No finite upper cap is introduced.
  const sourceCuts = [...new Set((receipt?.cells?.cuts ?? []).map(c => ratio ? sourceCut(c, ratio) : c))];
  const firstCut = sourceCuts[0];
  const start = lo ?? Math.min(hi!, firstCut === undefined ? hi! : firstCut - 1);
  if (!Number.isSafeInteger(start)) return unresolved;
  const first = await sample(start);
  const status = parseTriValue(first) === 'undetermined' ? 'inconclusive' : 'uniform';
  let mixed = false;
  if (lo !== undefined && hi !== undefined) {
    if (lo === hi) return { ...base, method: 'singleton', status };
    const last = await sample(hi);
    mixed = first !== last;
    if (mixed && !receipt?.cells) return { ...base, method: 'witnesses', status: 'mixed' };
    if (!mixed && receipt?.endpoints) {
      return { ...base, method: 'endpoints', theorem: receipt.endpoints, signature: receipt.signature, status };
    }
  }
  if (receipt?.cells) {
    const { cuts, theorem } = receipt.cells;
    const proof = { ...base, theorem, cuts, signature: receipt.signature, ...(ratio ? { sourceCuts } : {}) };
    for (const x of sourceCuts) {
      if (x > start && (hi === undefined || x <= hi) && !samples.some(s => s.value === x) && await sample(x) !== first) mixed = true;
    }
    return { ...proof, method: 'cells', status: mixed ? 'mixed' : status };
  }
  return unresolved;
}
