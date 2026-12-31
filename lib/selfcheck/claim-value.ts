import { checkFields } from '../bridge/field-names.ts';
import type { JsonValue } from '../bridge/types.ts';

const TRI_VALUES = new Set(['established', 'negated', 'undetermined']);

export function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isTriStr(v: unknown): v is string {
  return typeof v === 'string' && TRI_VALUES.has(v);
}

export function parseTriValue(v: JsonValue | undefined): string | null {
  if (typeof v === 'string' && TRI_VALUES.has(v)) return v;
  if (typeof v === 'boolean') return v ? 'established' : 'negated';
  return null;
}

export function extractClaimTriValue(
  result: JsonValue,
  extract?: { field?: string; index?: number },
): string | null {
  let v: JsonValue | undefined = result;
  if (extract) {
    if (typeof extract.field === 'string') {
      v = isObj(v) ? (v[extract.field] as JsonValue | undefined) : undefined;
    } else if (typeof extract.index === 'number') {
      v = Array.isArray(v) ? v[extract.index] : undefined;
    }
  }
  if (v === undefined) return null;
  const direct = parseTriValue(v);
  if (direct) return direct;
  if (isObj(v)) {
    const rec = v as Record<string, JsonValue>;
    const fieldTri = (k: string) => parseTriValue(rec[k]);
    const vTri = fieldTri('violated');
    if (vTri) return vTri;
    const cTri = fieldTri('conclusion');
    if (cTri) return cTri;
    const triFields = Object.keys(rec).filter((k) => parseTriValue(rec[k]) !== null);
    if (triFields.length === 1) return parseTriValue(rec[triFields[0]]);
  }
  return null;
}

export function parseExtract(v: unknown, claimLabel: string): { field?: string; index?: number } | undefined {
  if (v === undefined) return undefined;
  if (!isObj(v)) throw new Error(`${claimLabel} 的 extract 必须是对象 { field } 或 { index }`);
  checkFields(v, ['field', 'index'], `${claimLabel}.extract`);
  if ('field' in v && 'index' in v) throw new Error(`${claimLabel}.extract 只能指定 field 或 index 之一`);
  if (typeof v.field === 'string' && v.field.trim().length > 0) return { field: v.field };
  if (Number.isSafeInteger(v.index) && (v.index as number) >= 0) return { index: v.index as number };
  throw new Error(`${claimLabel} 的 extract 须含非空 field 字符串或非负整数 index`);
}
