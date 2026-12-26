import { isTri } from '../ir/eval.ts';
import type { Binding, Tri } from '../ir/types.ts';
import type { JsonValue, ModelSpec } from '../bridge/types.ts';

export interface MappingBinding {
  argIndex: number;
  fieldPath?: string[];
  source: 'var' | 'const';
  varId?: string;
  constValue?: JsonValue;
  factor?: number;
}

export type ResultExtract = { kind: 'direct' } | { kind: 'index'; index: number } | { kind: 'field'; field: string };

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

export function extractModelConclusion(result: JsonValue, extract: ResultExtract): Tri | null {
  let target: JsonValue = result;
  if (extract.kind === 'index') {
    if (!Array.isArray(result)) return null;
    target = result[extract.index] ?? null;
  } else if (extract.kind === 'field') {
    if (!isRecord(result)) return null;
    target = result[extract.field] ?? null;
  }
  if (isTri(target)) return target;
  if (typeof target === 'boolean') return target ? 'established' : 'negated';
  return null;
}

export function defaultExtractForSpec(spec: ModelSpec): ResultExtract {
  if (spec.result.kind === 'tri' || spec.result.kind === 'bool') return { kind: 'direct' };
  if (spec.result.triField) return { kind: 'field', field: spec.result.triField };
  if (spec.result.kind === 'tuple-tri' || spec.result.kind === 'tuple') return { kind: 'index', index: 0 };
  if (spec.result.fields && spec.result.fields.length > 0) return { kind: 'field', field: spec.result.fields[0] };
  return { kind: 'direct' };
}
