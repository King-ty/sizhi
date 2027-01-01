import { locationHelp, parseSpan } from './span.ts';
import { checkFields } from '../bridge/field-names.ts';
import type { UnitTag } from '../ir/types.ts';
import { excerptSpans, normWs, type TextSpan } from '../verify/text.ts';
import { isObj } from './claim-value.ts';
import type { PeriodInput, VerifiedEvidence } from './types.ts';

export function parsePeriod(raw: unknown, path: string): PeriodInput {
  if (!isObj(raw)) throw new Error(path + ' 须为计期口径和依据对象');
  checkFields(raw, ['unit', 'basis'], path);
  if (raw.unit !== 'day' && raw.unit !== 'workday') throw new Error(path + '.unit 须为 day（自然日）或 workday（工作日）');
  const { basis } = raw;
  if (basis === undefined) return { unit: raw.unit };
  if (!isObj(basis) || typeof basis.materialId !== 'string' || typeof basis.excerpt !== 'string') {
    throw new Error(path + '.basis 须含 materialId 和 excerpt');
  }
  checkFields(basis, ['materialId', 'excerpt', 'span'], path + '.basis');
  const span = basis.span === undefined ? undefined : parseSpan(basis.span, basis.materialId, path + '.basis.span');
  return { unit: raw.unit, basis: { materialId: basis.materialId, excerpt: basis.excerpt, ...(span ? { span } : {}) } };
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
export function checkPeriodBasis(period: PeriodInput, text?: string): BasisCheck {
  const { basis, unit } = period;
  if (!basis || !text) return { ok: false, reason: '缺少可唯一定位的计期依据' };
  const needle = normWs(basis.excerpt);
  let verified: BasisCheck | undefined;
  let reason = basis.span ? '计期依据与指定原文位置不符。' + locationHelp : '计期依据须在指定材料中逐字命中至少六个字';
  if (Array.from(needle).length >= 6) for (const span of excerptSpans(text, needle, basis.span)) {
    const result = checkClause(text, needle, basis, unit, span);
    if (!result.ok) { reason = result.reason; continue; }
    if (verified) return { ok: false, reason: '计期依据有多处有效匹配。' + locationHelp };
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

// One calendar for a model's ordinals and allowance. Across claims, compare
// citations of the same fact, not every independent period in the case.
export function periodConflicts() {
  const seen = new Map<string, PeriodInput['unit']>();
  const ranges = new Map<string, { start: number; end: number; unit: PeriodInput['unit'] }[]>();
  return (claimId: string, unit: PeriodInput['unit'], hit?: VerifiedEvidence) => {
    const axis = seen.get(claimId);
    let shared = false;
    if (hit) {
      const { materialId, start, end } = hit;
      const spans = ranges.get(materialId) ?? [];
      shared = spans.some(other => other.unit !== unit && start < other.end && other.start < end);
      spans.push({ start, end, unit });
      ranges.set(materialId, spans);
    }
    if (!axis) seen.set(claimId, unit);
    return shared || (!!axis && axis !== unit);
  };
}
