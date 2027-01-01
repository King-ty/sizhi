import { bindingRatio, MappingInputError, type InputConversion } from './input-conversion.ts';
import { conversionText, convertInteger } from '../ir/unit-scale.ts';
import { validateValueAgainstParam } from '../bridge/schema-validate.ts';
import { resultChoices, validateConversion, type ResultExtract } from './result-conversion.ts';
import { isTri } from '../ir/eval.ts';
import { draftIssue } from '../ir/validate.ts';
import type { Binding, DraftRule, VarDecl } from '../ir/types.ts';
import type { JsonValue, ModelSpec, ParamFieldSpec } from '../bridge/types.ts';

export interface MappingBinding {
  argIndex: number;
  fieldPath?: string[];
  source: 'var' | 'const';
  varId?: string;
  constValue?: JsonValue;
  /** Legacy read-only consistency check. Never multiply by this field. */
  factor?: number;
}

export { extractModelConclusion, type ResultExtract } from './result-conversion.ts';

export interface ModelInputMapping {
  modelId: string;
  bindings: MappingBinding[];
  resultExtract: ResultExtract;
}

function isRecord(v: unknown): v is { [key: string]: JsonValue } {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function assignPath(target: JsonValue, path: readonly string[], value: JsonValue): JsonValue {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  const base = isRecord(target) ? { ...target } : {};
  if (['__proto__', 'constructor', 'prototype'].includes(head)) throw new Error('结构字段路径无效');
  base[head] = assignPath(base[head] ?? {}, rest, value);
  return base;
}

function constantIssue(item: MappingBinding) {
  return item.factor === undefined || item.factor === 1 ? null : '固定值按模型单位输入，旧换算系数不符，请重新指定映射。';
}

function resolveBindingValue(item: MappingBinding, draft: Binding, vars: readonly VarDecl[], param: ParamFieldSpec,
  bindings: readonly MappingBinding[], conversions?: InputConversion[]): JsonValue {
  const location = '参数 #' + (item.argIndex + 1) + (item.fieldPath?.length ? '.' + item.fieldPath.join('.') : '') + ' ';
  if (item.source === 'const') {
    const issue = constantIssue(item);
    if (issue) throw new MappingInputError(location + issue);
    return item.constValue ?? null;
  }
  if (item.source !== 'var' || !item.varId || !Object.hasOwn(draft, item.varId)) {
    throw new MappingInputError(location + '缺少草案变量或输入值');
  }
  const v = draft[item.varId];
  const variable = vars.find(x => x.id === item.varId);
  if (typeof v === 'number') {
    const ratio = bindingRatio(param, variable, item.factor, bindings);
    if (typeof ratio === 'string') throw new MappingInputError(location + ratio);
    const argument = convertInteger(v, ratio);
    if (typeof argument === 'string') throw new MappingInputError(location + v + ' · ' + conversionText(ratio) + '，' + argument);
    conversions?.push({ argIndex: item.argIndex, ...(item.fieldPath ? { fieldPath: item.fieldPath } : {}),
      varId: item.varId, raw: v, ratio, argument });
    return argument;
  }
  if (isTri(v) && variable?.type === 'tri' && param.kind === 'tri' && (item.factor === undefined || item.factor === 1)) return v;
  throw new MappingInputError(location + '变量类型或旧换算系数不匹配');
}

export function buildModelArgs(mapping: ModelInputMapping, draft: Binding, vars: readonly VarDecl[],
  spec: Pick<ModelSpec, 'id' | 'params'>, conversions?: InputConversion[]): JsonValue[] {
  if (spec?.id !== mapping.modelId || !vars) throw new MappingInputError('须先核对当前目标和变量单位');
  const slots: (JsonValue | undefined)[] = Array.from({ length: spec.params.length }, () => undefined);
  const paths = new Map<number, JsonValue>();
  for (const item of mapping.bindings) {
    let field: ParamFieldSpec | undefined = spec.params[item.argIndex];
    for (const key of item.fieldPath ?? []) field = field?.fields?.find(f => f.name === key);
    if (!Number.isSafeInteger(item.argIndex) || !field) throw new MappingInputError('参数位置或字段路径无效');
    const val = resolveBindingValue(item, draft, vars, field, mapping.bindings, conversions);
    if (item.fieldPath && item.fieldPath.length > 0) {
      paths.set(item.argIndex, assignPath(paths.get(item.argIndex) ?? {}, item.fieldPath, val));
    } else {
      slots[item.argIndex] = val;
    }
  }
  for (const [idx, obj] of paths) {
    if (slots[idx] !== undefined) {
      slots[idx] = assignPath(slots[idx] ?? {}, [], obj);
    } else {
      slots[idx] = obj;
    }
  }
  return slots.map((s, i) => {
    if (s === undefined) throw new Error(`模型第 ${i + 1} 个参数尚未设置映射或固定值`);
    return s;
  });
}

export function defaultExtractForSpec(spec: ModelSpec): ResultExtract {
  if (spec.result.kind === 'tri' || spec.result.kind === 'bool') return { kind: 'direct' };
  if (spec.result.triField) return { kind: 'field', field: spec.result.triField };
  const choices = resultChoices(spec.result);
  if (choices.length === 1 && !choices[0].numeric && !choices[0].listPositions.length) {
    return { kind: 'path', path: choices[0].path };
  }
  return { kind: 'unset' };
}

function validateInput(p: ParamFieldSpec, b: MappingBinding, rule: DraftRule, all: MappingBinding[]): string | null {
  if (b.source === 'const') return constantIssue(b) ?? validateValueAgainstParam(p, b.constValue, '固定值');
  if (b.source !== 'var') return '必须选择变量或固定值';
  const v = rule.vars.find(x => x.id === b.varId);
  if (!v) return '请绑定已有的草案变量';
  if (p.kind === 'tri') return v.type === 'tri' && (b.factor === undefined || b.factor === 1) ? null : '三值参数只能映射三值变量';
  const ratio = bindingRatio(p, v, b.factor, all);
  return typeof ratio === 'string' ? ratio : null;
}

function checkBindings(p: ParamFieldSpec, items: MappingBinding[], rule: DraftRule, all: MappingBinding[], depth = 0): string | null {
  if (!items.length) return '未配置参数映射';
  const whole = items.filter(b => !b.fieldPath?.length);
  if (whole.length) return items.length === 1 ? validateInput(p, whole[0], rule, all) : '同一路径不能重复绑定';
  if (p.kind !== 'struct' || !p.fields?.length || depth > 24) return '该参数不支持此字段路径';
  if (items.some(b => !p.fields?.some(f => f.name === b.fieldPath?.[0]))) return '结构字段不存在';
  for (const field of p.fields) {
    const children = items.filter(b => b.fieldPath?.[0] === field.name).map(b => ({ ...b, fieldPath: b.fieldPath!.slice(1) }));
    const issue = checkBindings(field, children, rule, all, depth + 1);
    if (issue) return `${field.name} ${issue}`;
  }
  return null;
}

export function mappingIssue(rule: DraftRule, mapping: ModelInputMapping, spec: ModelSpec): string | null {
  if (!mapping || mapping.modelId !== spec.id) return '当前模型与参数映射不一致。';
  if (!Array.isArray(mapping.bindings) || mapping.bindings.some(b => !b || !Number.isSafeInteger(b.argIndex)
    || b.argIndex < 0 || b.argIndex >= spec.params.length
    || (b.fieldPath !== undefined && (!Array.isArray(b.fieldPath) || b.fieldPath.some(k => typeof k !== 'string'))))) {
    return '参数位置或字段路径无效。';
  }
  const invalidRule = draftIssue(rule);
  if (invalidRule) return invalidRule;
  for (const [i, p] of spec.params.entries()) {
    const issue = checkBindings(p, mapping.bindings.filter(b => b.argIndex === i), rule, mapping.bindings);
    if (issue) return `参数 #${i + 1} ${issue}`;
  }
  return validateConversion(spec.result, mapping.resultExtract, rule.vars);
}
