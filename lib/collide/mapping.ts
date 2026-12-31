import { validateValueAgainstParam } from '../bridge/schema-validate.ts';
import { resultChoices, validateConversion, type ResultExtract } from './result-conversion.ts';
import { isTri } from '../ir/eval.ts';
import { draftIssue } from '../ir/validate.ts';
import type { Binding, DraftRule } from '../ir/types.ts';
import type { JsonValue, ModelSpec, ParamFieldSpec } from '../bridge/types.ts';

export interface MappingBinding {
  argIndex: number;
  fieldPath?: string[];
  source: 'var' | 'const';
  varId?: string;
  constValue?: JsonValue;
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

export function resolveBindingValue(item: MappingBinding, draft: Binding): JsonValue {
  if (item.source === 'const') {
    return item.constValue ?? null;
  }
  if (!item.varId) throw new Error(`绑定缺少变量名（参数 ${item.argIndex}）`);
  const v = draft[item.varId];
  if (v === undefined) throw new Error(`草案变量 ${item.varId} 缺少取值`);
  if (typeof v === 'number') {
    const f = item.factor ?? 1;
    const scaled = v * f;
    if (!Number.isFinite(scaled)) throw new Error(`变量 ${item.varId} 换算后非有限数`);
    return scaled;
  }
  if (isTri(v)) return v;
  throw new Error(`变量 ${item.varId} 的取值类型不支持`);
}

export function buildModelArgs(mapping: ModelInputMapping, draft: Binding): JsonValue[] {
  let maxIdx = -1;
  for (const b of mapping.bindings) {
    if (!Number.isInteger(b.argIndex) || b.argIndex < 0) throw new Error('参数下标必须为非负整数');
    if (b.argIndex > maxIdx) maxIdx = b.argIndex;
  }
  const slots: (JsonValue | undefined)[] = Array.from({ length: maxIdx + 1 }, () => undefined);
  const paths = new Map<number, JsonValue>();
  for (const item of mapping.bindings) {
    const val = resolveBindingValue(item, draft);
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

function validateInput(p: ParamFieldSpec, b: MappingBinding, rule: DraftRule): string | null {
  if (b.source === 'const') return validateValueAgainstParam(p, b.constValue, '固定值');
  if (b.source !== 'var') return '必须选择变量或固定值';
  const v = rule.vars.find(x => x.id === b.varId);
  if (!v) return '请绑定已有的草案变量';
  if (p.kind === 'tri') return v.type === 'tri' && (b.factor ?? 1) === 1 ? null : '三值参数只能映射三值变量';
  if (v.type !== 'int' || !['int', 'option-int'].includes(p.kind)) return '变量与参数类型不匹配';
  if (p.unitSource?.selection) return '该参数的单位依赖其他输入，请按所选分支填写固定值。';
  if (p.unitStatus) return '该模型参数的计量单位尚未核定，不能自动映射变量。';
  const from = v.unit ?? 'none', to = p.unit ?? 'none';
  const factor = b.factor ?? 1;
  if (!Number.isFinite(factor) || factor <= 0) return '换算系数必须为正数';
  if (from !== to && !(from === 'yuan' && to === 'fen' && factor === 100)
    && !(from === 'fen' && to === 'yuan' && factor === 0.01)) return '单位不兼容，请核对变量、参数及换算系数';
  return null;
}

function checkBindings(p: ParamFieldSpec, items: MappingBinding[], rule: DraftRule, depth = 0): string | null {
  if (!items.length) return '未配置参数映射';
  const whole = items.filter(b => !b.fieldPath?.length);
  if (whole.length) return items.length === 1 ? validateInput(p, whole[0], rule) : '同一路径不能重复绑定';
  if (p.kind !== 'struct' || !p.fields?.length || depth > 24) return '该参数不支持此字段路径';
  if (items.some(b => !p.fields?.some(f => f.name === b.fieldPath?.[0]))) return '结构字段不存在';
  for (const field of p.fields) {
    const children = items.filter(b => b.fieldPath?.[0] === field.name).map(b => ({ ...b, fieldPath: b.fieldPath!.slice(1) }));
    const issue = checkBindings(field, children, rule, depth + 1);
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
    const issue = checkBindings(p, mapping.bindings.filter(b => b.argIndex === i), rule);
    if (issue) return `参数 #${i + 1} ${issue}`;
  }
  return validateConversion(spec.result, mapping.resultExtract, rule.vars);
}
