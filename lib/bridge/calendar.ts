import { argumentFields, pathSuffix, type ArgumentPath } from './argument-tree.ts';
import type { JsonValue, ParamSpec } from './types.ts';

export type CalendarWarning = {
  modelId: string; argIndex: number; path: ArgumentPath; value: number; reason: string;
};

// Match upstream Ymd.ofDay? exactly. Date.UTC would silently roll February
// 30 into March and treat some years as offsets from 1900.
function validDate(value: number, eightDigits: boolean): boolean {
  if (!Number.isSafeInteger(value) || value < 10101 || (eightDigits && (value < 10000000 || value > 99999999))) return false;
  const year = Math.floor(value / 10000);
  const month = Math.floor(value / 100) % 100;
  const day = value % 100;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month];
}

export function calendarWarnings(
  modelId: string, params: ParamSpec[], args: JsonValue[], prefix = 'args',
): CalendarWarning[] {
  const warnings: CalendarWarning[] = [];
  for (const [argIndex, param] of params.entries()) {
    for (const { spec, value, path } of argumentFields(param, args[argIndex])) {
      const rule = spec.unitSource?.inputRule;
      if (spec.unitStatus || spec.unit !== 'ymdKey' || typeof value !== 'number' ||
          (rule !== 'validYmd' && rule !== 'validYmd8') || validDate(value, rule === 'validYmd8')) continue;
      const key = param.originalName || param.name;
      const field = prefix + '[' + argIndex + ']' + pathSuffix(path);
      const format = rule === 'validYmd8' ? '八位 YYYYMMDD' : 'YYYYMMDD';
      const reason = field + '（' + key + pathSuffix(path) + '）的 ' + value + ' 不是有效公历日期，请核对' + format + '。';
      warnings.push({ modelId, argIndex, path, value, reason });
    }
  }
  return warnings;
}
