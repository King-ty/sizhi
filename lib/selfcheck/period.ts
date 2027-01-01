import { locationHelp, parseSpan } from './span.ts';
import { checkFields } from '../bridge/field-names.ts';
import type { UnitTag } from '../ir/types.ts';
import { excerptSpans, normWs, type TextIndex, type TextSpan } from '../verify/text.ts';
import { isObj } from './claim-value.ts';
import type { PeriodInput, SelfCheckRequest, VerifiedEvidence } from './types.ts';

export function parsePeriod(raw: unknown, path: string): PeriodInput {
  if (!isObj(raw)) throw new Error(path + ' 须为计期口径和依据对象');
  checkFields(raw, ['unit', 'basis', 'periodId'], path);
  if (raw.unit !== 'day' && raw.unit !== 'workday') throw new Error(path + '.unit 须为 day（自然日）或 workday（工作日）');
  const { basis, periodId } = raw;
  if (periodId !== undefined && (typeof periodId !== 'string' || !periodId.trim() || periodId !== periodId.trim())) {
    throw new Error(path + '.periodId 须为无首尾空白的非空字符串');
  }
  const period: PeriodInput = { unit: raw.unit, ...(periodId ? { periodId } : {}) };
  if (basis === undefined) return period;
  if (!isObj(basis) || typeof basis.materialId !== 'string' || typeof basis.excerpt !== 'string') {
    throw new Error(path + '.basis 须含 materialId 和 excerpt');
  }
  checkFields(basis, ['materialId', 'excerpt', 'span'], path + '.basis');
  const span = basis.span === undefined ? undefined : parseSpan(basis.span, basis.materialId, path + '.basis.span');
  return { ...period, basis: { materialId: basis.materialId, excerpt: basis.excerpt, ...(span ? { span } : {}) } };
}

export const isPeriod = (unit?: UnitTag) => unit === 'calendarOrWorkday' || unit === 'calendarOrWorkdayIndex';
export const periodLabel = (unit: PeriodInput['unit']) => unit === 'day' ? '自然日' : '工作日';

export function periodUnit(unit: UnitTag | undefined, period: PeriodInput): UnitTag {
  if (unit === 'calendarOrWorkdayIndex') return period.unit === 'day' ? 'dayIndex' : 'workdayIndex';
  return period.unit;
}

type BasisCheck = { ok: true; hit: NonNullable<VerifiedEvidence['period']> } | { ok: false; reason: string };

/** Check an explicitly supplied rule, never infer a calendar from dates or a
 * count. The caller remains responsible for applicability to the case. */
export function checkPeriodBasis(period: PeriodInput, source?: string | TextIndex): BasisCheck {
  const { basis, unit } = period;
  const text = typeof source === 'string' ? source : source?.text;
  if (!basis || !text || !source) return { ok: false, reason: '缺少可唯一定位的计期依据' };
  const needle = normWs(basis.excerpt);
  let verified: BasisCheck | undefined;
  let reason = basis.span ? '计期依据与指定原文位置不符。' + locationHelp : '计期依据须在指定材料中逐字命中至少六个字';
  if (Array.from(needle).length >= 6) for (const span of excerptSpans(source, needle, basis.span)) {
    const result = checkClause(text, needle, basis, unit, span);
    if (!result.ok) { reason = result.reason; continue; }
    if (verified) return { ok: false, reason: '计期依据有多处有效匹配。' + locationHelp };
    if (period.periodId) result.hit.periodId = period.periodId;
    verified = result;
  }
  return verified ?? { ok: false, reason };
}

function checkClause(text: string, needle: string, basis: NonNullable<PeriodInput['basis']>,
  unit: PeriodInput['unit'], span: TextSpan): BasisCheck {
  const label = periodLabel(unit);
  const other = unit === 'day' ? '工作日' : '自然日';
  // Include the surrounding sentence so trimming 不得 or 或工作日 cannot
  // turn a negation or an alternative into a positive assertion.
  let from = span.start, to = span.end;
  const stop = /[。！？；]/;
  while (from > 0 && !stop.test(text[from - 1])) from--;
  while (to < text.length && !stop.test(text[to - 1])) to++;
  const clause = normWs(text.slice(from, to));
  if (!needle.includes(label) || clause.includes(other)) return { ok: false, reason: '计期依据与所选' + label + '冲突或未明确口径' };
  if (/(?:不(?:得|应|按|适用|用|采用|以|是)|未(?:按|采用|确定|明确|核实)|并非|非(?:自然日|工作日)|取消|废止|作废|待定|待核|尚未|疑问|是否|或可|假设|举例|[？?])/.test(clause)) {
    return { ok: false, reason: '计期依据存在否定或不确定表述' };
  }
  const rule = /(?:按(?:照)?|采用|适用|以|口径(?:为|是|：|:)|计为)(?:[0-9一二三四五六七八九十百]+个?)?(?:自然日|工作日)/;
  const limit = /[0-9一二三四五六七八九十百]个?(?:自然日|工作日)(?:以?内|为限)/;
  if (!rule.test(needle) && !limit.test(needle)) return { ok: false, reason: '计期依据未明示适用规则，不能用实际天数代替' };
  return { ok: true, hit: { unit, basis: { ...span, materialId: basis.materialId, excerpt: text.slice(span.start, span.end) } } };
}

// Compare explicitly identified periods, never infer identity from excerpt overlap.
// A single model still needs one common timeline for all ordinals and its allowance.
export function periodConflicts(claims: SelfCheckRequest['claims']) {
  const all = new Set<PeriodInput['unit']>();
  const axes = new Map<string, { units: Set<PeriodInput['unit']>; ids: Set<string> }>();
  const periods = new Map<string, Set<PeriodInput['unit']>>();
  for (const claim of claims) {
    const axis = { units: new Set<PeriodInput['unit']>(), ids: new Set<string>() };
    axes.set(claim.id, axis);
    for (const { period } of claim.evidence ?? []) {
      if (!period) continue;
      const { unit, periodId } = period;
      all.add(unit);
      axis.units.add(unit);
      if (!periodId) continue;
      axis.ids.add(periodId);
      const units = periods.get(periodId) ?? new Set();
      units.add(unit);
      periods.set(periodId, units);
    }
  }
  return (claimId: string, period: PeriodInput) => {
    const axis = axes.get(claimId)!;
    if (axis.units.size > 1) return '同组日序与许可天数的计期口径冲突';
    if (axis.ids.size > 1) return '同组日序与许可天数的 periodId 冲突';
    if (!period.periodId && all.size > 1) return '多项计期混用自然日和工作日，每条 period 都须填写 periodId';
    if (period.periodId && periods.get(period.periodId)!.size > 1) return '同一 periodId 的计期口径冲突';
    return undefined;
  };
}
