import type { MappingBinding } from './mapping.ts';
import { resolvedUnit } from '../bridge/quantity.ts';
import type { JsonValue, ParamFieldSpec } from '../bridge/types.ts';
import type { VarDecl } from '../ir/types.ts';
import { conversionText, convertInteger, unitRatio, type UnitRatio } from '../ir/unit-scale.ts';
import { unitLabels } from '../ir/units.ts';

export type InputConversion = {
  argIndex: number; fieldPath?: string[]; varId: string; raw: number; ratio: UnitRatio; argument: number;
};

export class MappingInputError extends Error {}

// Unit selectors can only use a single explicit constant in this
// mapping. A changing selector or ambiguous field context is not fixed.
export function fixedUnit(param: ParamFieldSpec, bindings?: readonly MappingBinding[]) {
  const selector = param.unitSource?.selection;
  const args: JsonValue[] = [];
  if (selector) {
    if (typeof selector.from !== 'number') return;
    const items = bindings?.filter(b => b.argIndex === selector.from);
    if (!items || items.length !== 1 || items[0].source !== 'const' || items[0].fieldPath?.length) return;
    args[selector.from] = items[0].constValue ?? null;
  }
  return resolvedUnit(param, args);
}

/** Imported factors are assertions about the units, never arithmetic inputs. */
export function bindingRatio(param: ParamFieldSpec, variable: VarDecl | undefined, legacy?: number,
  bindings?: readonly MappingBinding[]): UnitRatio | string {
  if (variable?.type !== 'int' || !['int', 'option-int'].includes(param.kind)) return '变量与参数类型不匹配';
  const to = fixedUnit(param, bindings);
  if (!to && param.unitSource?.selection) return '该参数的单位依赖其他输入，请先明确所选分支的固定值。';
  if (!to) return '该模型参数的计量单位尚未核定，不能自动映射变量。';
  const from = variable.unit ?? 'none';
  if (from === 'none' && to !== 'none') return '请先为数值变量指定单位。';
  const ratio = unitRatio(from, to);
  if (!ratio) return '单位不兼容或没有固定换算关系，请核对变量与模型的计量口径。';
  if (legacy !== undefined && legacy !== ratio.numerator / ratio.denominator) {
    return '旧换算系数与当前单位不一致，核定关系为 ' + conversionText(ratio) + '。请核对原文件并重新绑定该参数。';
  }
  return ratio;
}

export function describeAmount(raw: number, ratio: UnitRatio, argument: number): string {
  const unit = (u: keyof typeof unitLabels) => unitLabels[u] || '（无量纲）';
  const scale = (ratio.numerator === 1 ? '' : ' × ' + ratio.numerator)
    + (ratio.denominator === 1 ? '' : ' ÷ ' + ratio.denominator);
  return raw + ' ' + unit(ratio.from) + (scale || '（原值）') + ' → ' + argument + ' ' + unit(ratio.to);
}

export function previewAmount(raw: number, ratio: UnitRatio) {
  const result = convertInteger(raw, ratio);
  return typeof result === 'string' ? raw + ' · ' + conversionText(ratio) + '，' + result : describeAmount(raw, ratio, result);
}

export function conversionLine(c: InputConversion) {
  return '参数 #' + (c.argIndex + 1) + (c.fieldPath?.length ? '.' + c.fieldPath.join('.') : '')
    + ' · ' + c.varId + ' · ' + describeAmount(c.raw, c.ratio, c.argument);
}
