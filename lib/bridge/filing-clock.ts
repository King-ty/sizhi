import { pathSuffix, type ArgumentPath } from './argument-tree.ts';
import { isFilingClock } from './quantity.ts';
import { ModelInputError } from './schema-validate.ts';
import type { JsonValue, ParamFieldSpec } from './types.ts';

export const CLOCK_FORMAT = 'sizhi-clock-v1';
export type ClockConversion = {
  format: typeof CLOCK_FORMAT; argIndex: number; path: ArgumentPath;
  input: Record<string, JsonValue>; minutes: [number, number]; calculation: string;
};

export function clockMinutes(text: unknown): number | undefined {
  if (typeof text !== 'string' || !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$/.test(text)) return undefined;
  return Number(text.slice(0, 2)) * 60 + Number(text.slice(-2));
}

export function displayClock(n: number): string | undefined {
  if (!Number.isInteger(n) || n < 0 || n > 1440) return undefined;
  return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
}

export function clockCalculation(time: string, minutes: number): string {
  return time + ' = ' + Math.floor(minutes / 60) + ' × 60 + ' + minutes % 60 + ' = ' + minutes + ' 分钟';
}

function namedClock(input: Record<string, JsonValue>, argIndex: number, path: ArgumentPath): ClockConversion {
  const target = 'args[' + argIndex + ']' + pathSuffix(path);
  if (Object.keys(input).some(k => !['format', 'submittedAt', 'deadlineAt'].includes(k))) {
    throw new ModelInputError(target + ' 仅接受 submittedAt、deadlineAt 和 format，不能混用分钟数组或额外字段。');
  }
  if (Object.hasOwn(input, 'format') && input.format !== CLOCK_FORMAT) {
    throw new ModelInputError(target + ' 不支持此钟点格式，请使用 ' + CLOCK_FORMAT + '。');
  }
  const read = (name: string, label: string) => {
    const text = Object.hasOwn(input, name) ? input[name] : undefined;
    const minutes = clockMinutes(text);
    if (typeof text !== 'string' || minutes === undefined) {
      throw new ModelInputError(target + '.' + name + ' 请填写' + label + '时刻 HH:MM（00:00 至 24:00）。');
    }
    return { minutes, calculation: label + ' ' + clockCalculation(text, minutes) };
  };
  const a = read('submittedAt', '提交'), b = read('deadlineAt', '截止');
  return { format: CLOCK_FORMAT, argIndex, path, input, minutes: [a.minutes, b.minutes],
    calculation: target + ' ' + a.calculation + '，' + b.calculation };
}

// Translate the reviewed input extension before schema validation. Existing
// arrays, including out-of-range minutes, keep their original Lean semantics.
// Copy only changed ancestors so the caller can save and replay the original.
export function filingClockValue(
  spec: ParamFieldSpec, value: JsonValue, argIndex: number, conversions: ClockConversion[], path: ArgumentPath = [],
): JsonValue {
  if (value === null || typeof value !== 'object') return value;
  if (spec.kind === 'option' && spec.item) return filingClockValue(spec.item, value, argIndex, conversions, path);
  if (isFilingClock(spec) && !Array.isArray(value)) {
    const trace = namedClock(value, argIndex, path);
    conversions.push(trace);
    return trace.minutes;
  }
  if (spec.kind === 'struct' && !Array.isArray(value)) {
    let out = value;
    for (const f of spec.fields ?? []) {
      if (!Object.hasOwn(value, f.name)) continue;
      const next = filingClockValue(f, value[f.name], argIndex, conversions, [...path, f.name]);
      if (next !== value[f.name]) out = { ...out, [f.name]: next };
    }
    return out;
  }
  if (Array.isArray(value) && (spec.kind === 'list' || spec.kind === 'tuple')) {
    let out = value;
    for (const [i, v] of value.entries()) {
      const inner = spec.kind === 'list' ? spec.element : spec.items?.[i];
      if (!inner) continue;
      const next = filingClockValue(inner, v, argIndex, conversions, [...path, i]);
      if (next !== v) {
        if (out === value) out = value.slice();
        out[i] = next;
      }
    }
    return out;
  }
  return value;
}

export function resolveFilingClocks(params: ParamFieldSpec[], input: JsonValue[]) {
  const conversions: ClockConversion[] = [];
  const args = params.map((p, i) => filingClockValue(p, input[i], i, conversions));
  return { args, conversions };
}
