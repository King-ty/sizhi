import { hasInterval } from '../verify/interval.ts';
import { locationHelp } from './span.ts';
import { checkPeriodBasis, isPeriod, periodConflicts, periodLabel, periodUnit } from './period.ts';
import { resolvedUnit } from '../bridge/quantity.ts';
import type { JsonValue, ModelSpec, ParamSpec } from '../bridge/types.ts';
import { argumentFields, pathSuffix } from '../bridge/argument-tree.ts';
import type { UnitTag } from '../ir/types.ts';
import { indexNumbers, matchInterval, matchNumber, numberIndex } from '../verify/numbers.ts';
import { indexText, normWs, type TextIndex } from '../verify/text.ts';
import type { ClaimEvidenceInput, SelfCheckItem, SelfCheckRequest, VerifiedEvidence } from './types.ts';

const NOTE = '卷宗原话核对仅确认文字在卷宗出现，不等于事实已在法律上被证明为真。';
const MIN_LENGTH = 6;
type Material = TextIndex & { id: string; values: ReturnType<typeof numberIndex> };
type Verification = { ok: true; hit: VerifiedEvidence } | { ok: false; reason: string; help: string };

function verifyExcerpt(
  ev: ClaimEvidenceInput, evidenceIndex: number, value: JsonValue, param: ParamSpec, candidates: Material[], args: JsonValue[],
): Verification {
  const needle = normWs(ev.excerpt);
  if (Array.from(needle).length < MIN_LENGTH) return {
    ok: false, reason: `摘录去空白后不足 ${MIN_LENGTH} 字`,
    help: '请提交卷宗中连续至少 6 字的原话。',
  };
  let mismatch: string | undefined;
  let hit: VerifiedEvidence | undefined;
  for (const material of candidates) {
    for (const range of material.spans(needle, ev.span)) {
      const result = typeof value === 'number'
        ? matchNumber(material.values, value, ev.period ? periodUnit(resolvedUnit(param, args), ev.period) : resolvedUnit(param, args),
          range.start, range.end, !!ev.period)
        : hasInterval(value) && ['int', 'option-int'].includes(param.kind)
          ? matchInterval(material.values, value.interval, range.start, range.end) : undefined;
      if (result && !result.ok) {
        mismatch ??= result.reason;
        continue;
      }
      if (hit) return { ok: false, reason: '摘录在卷宗中有多处有效匹配，无法唯一定位', help: locationHelp };
      hit = {
        evidenceIndex, argIndex: ev.argIndex, materialId: material.id, ...range,
        excerpt: material.text.slice(range.start, range.end),
        ...(result ? 'bounds' in result.match ? { interval: result.match } : { numeric: result.match } : {}),
      };
    }
  }
  if (hit) return { ok: true, hit };
  if (ev.span && !mismatch) return { ok: false, reason: '摘录与指定材料的原文位置不符', help: locationHelp };
  return mismatch
    ? { ok: false, reason: mismatch, help: '请核对原文中的完整数值、单位与精度。数值不明确时请将参数标为未知。' }
    : { ok: false, reason: ev.materialId !== undefined
      ? `摘录未在指定材料 ${ev.materialId} 中逐字找到` : '摘录未在卷宗原文中逐字找到',
    help: '请检查 materialId 并提交该材料中连续的原话，无法核实时请将参数标为未知。' };
}

function explicitlyUnknown(value: JsonValue, param: ParamSpec): boolean {
  return (param.kind === 'tri' && value === 'undetermined')
    || (value === null && (param.kind === 'option-int' || param.kind === 'option'));
}

/** Emit a result for each submitted item. Only verified material spans may feed the review. */
export function checkEvidence(req: SelfCheckRequest, specs: Map<string, ModelSpec>, checks: SelfCheckItem[]) {
  const byId = new Map<string, Material>();
  const duplicateIds = new Set<string>();
  const verified = new Map<string, VerifiedEvidence[][]>();
  const add = (target: string, actual: JsonValue, ok: boolean, reason: string, help: string,
    evidenceFor?: SelfCheckItem['evidenceFor']) => {
    checks.push({
      code: 'evidence-anchor', ...(evidenceFor ? { evidenceFor } : {}), title: '卷宗证据锚点核对', target, actual,
      expected: '每条摘录都指向有效参数和唯一的材料 ID，原话逐字命中且适用的数值匹配',
      ok, reason, help: `${help} ${NOTE}`,
    });
  };

  req.caseMaterials.forEach((m, i) => {
    if (!m.id.trim() || byId.has(m.id)) {
      if (byId.has(m.id)) duplicateIds.add(m.id);
      add(`caseMaterials[${i}].id`, { materialId: m.id }, false,
        m.id.trim() ? `重复的材料 ID ${m.id}` : '材料 ID 不能为空', '请给每份材料分配唯一 ID，并更新相应摘录的 materialId。');
    } else byId.set(m.id, { id: m.id, ...indexText(m.text), values: numberIndex(m.text) });
  });
  const unique = [...byId.values()].filter(m => !duplicateIds.has(m.id));

  const conflicts = periodConflicts(req.claims);
  for (const claim of req.claims) {
    const evidenceFor = { claimId: claim.id, modelId: claim.modelId };
    const record = (target: string, actual: JsonValue, ok: boolean, reason: string, help: string) =>
      add(target, actual, ok, reason, help, evidenceFor);
    const { params } = specs.get(claim.modelId)!;
    const anchors = claim.args.map((): VerifiedEvidence[] => []);
    verified.set(claim.id, anchors);
    const submitted = new Set<number>();
    const label = (i: number) => `论据 ${claim.id} 参数#${i + 1}（${params[i]?.name ?? '越界'}）`;
    for (const [i, ev] of (claim.evidence ?? []).entries()) {
      const { argIndex, materialId } = ev;
      const target = `${label(argIndex)} evidence[${i}]`;
      const context = { argIndex, evidenceIndex: i, materialId: materialId ?? null };
      if (argIndex < 0 || argIndex >= claim.args.length) {
        record(target, context, false, `argIndex=${argIndex} 超出参数范围`, '请按原模型从 0 开始的参数位置更正 argIndex。');
        continue;
      }
      submitted.add(argIndex);
      if (materialId !== undefined && (!byId.has(materialId) || duplicateIds.has(materialId))) {
        const reason = duplicateIds.has(materialId) ? '材料 ID 重复，无法定位' : '不存在指定材料';
        record(target, context, false, `${reason} materialId=${materialId}`, '请核对 caseMaterials 中的 ID，指定唯一且真实存在的来源。');
        continue;
      }
      const candidates = materialId === undefined ? unique : [byId.get(materialId)!];
      if (!candidates.length) {
        record(target, context, false, '未提供可定位的卷宗材料 caseMaterials', '请附带具有唯一 ID 的材料原文。');
        continue;
      }
      const value = claim.args[argIndex];
      const selectable = isPeriod(resolvedUnit(params[argIndex], claim.args)) && typeof value === 'number';
      const period = ev.period;
      if (selectable && !period) {
        record(target, { ...context, value }, false, '计期口径待核，天数或日序须注明自然日或工作日。',
          '请在该条 evidence 的 period 中填写 unit 和 basis 原文。不能根据起止日期自行换算。');
        continue;
      }
      if (!selectable && period) {
        record(target, context, false, '此位置没有可选择计期口径的已知数值。', '请移除该条 evidence 的 period，按原模型单位核对。');
        continue;
      }
      const result = verifyExcerpt(ev, i, value, params[argIndex], candidates, claim.args);
      if (period) {
        const id = period.basis?.materialId;
        const basis = checkPeriodBasis(period, id && !duplicateIds.has(id) ? byId.get(id) : undefined);
        const conflict = conflicts(claim.id, period);
        const ok = basis.ok && !conflict;
        const reason = conflict ?? (!basis.ok ? basis.reason : '已定位计期依据，适用性仍须由提交人核实');
        record(target + ' 计期依据', { ...context, ...(basis.ok ? basis.hit : period) }, ok,
          periodLabel(period.unit) + (ok ? '，' : '待核，') + reason,
          conflict ? '同一期限请使用相同的 period.periodId 和口径，不同期限请用不同标识。'
            : ok ? '仅确认所引规则明确该口径。' : '请在 period.basis 引用明确的适用规则，核对同一事实与同组日序的口径。');
        if (ok && basis.ok && result.ok) result.hit.period = basis.hit;
      }
      if (!result.ok) {
        record(target, { ...context, value }, false, period ? periodLabel(period.unit) + '数值待核，' + result.reason : result.reason,
          period ? '请提供该口径的实际天数或日序原文。' + result.help : result.help);
        continue;
      }
      const { hit } = result;
      if (!period || hit.period) anchors[argIndex].push(hit);
      record(target, { ...hit, value }, true,
        `摘录在材料 ${hit.materialId} 位置 [${hit.start}, ${hit.end}) 逐字命中`
        + (hit.interval ? '，' + hit.interval.conversion : '')
        + (hit.numeric ? `，${hit.numeric.conversion}（位置 [${hit.numeric.start}, ${hit.numeric.end})）` : ''),
        '该条摘录已核对。');
    }
    claim.args.forEach((value, i) => {
      if (submitted.has(i)) {
        // Keep argIndex as the wire contract. Different verified excerpts can
        // support different fields, even when the caller sends them in reverse.
        if (typeof value !== 'object' || value === null || !anchors[i].length) return;
        const fields = [...argumentFields(params[i], value)].filter(f => typeof f.value === 'number'
          && ['int', 'fin', 'option-int'].includes(f.spec.kind));
        if (!fields.length) return;
        const requested = new Set<UnitTag>();
        for (const { spec, path } of fields) {
          const unit = resolvedUnit(spec, claim.args, value, path);
          if (unit) requested.add(unit);
        }
        const sources = anchors[i].map(hit => ({ hit,
          numbers: indexNumbers(byId.get(hit.materialId)!.values, hit.start, hit.end, requested),
        }));
        for (const field of fields) {
          const unit = resolvedUnit(field.spec, claim.args, value, field.path);
          const path = pathSuffix(field.path);
          const expected = field.value as number;
          const target = label(i) + path;
          const context = { argIndex: i, path: field.path, value: expected, unit: unit ?? null };
          const source = unit && sources.find(s => s.numbers.get(unit)?.has(expected));
          if (!unit || !source) {
            record(target, context, false, unit
              ? `数值 ${expected} 未在该参数的已核实摘录中匹配，请核对数字边界、单位与换算。`
              : '数值的计量单位尚未确认，不能核实。',
            '核对对应字段，仍使用原顶层 argIndex 提交原话。');
            continue;
          }
          const numeric = source.numbers.get(unit)!.get(expected)!;
          const { materialId, evidenceIndex } = source.hit;
          record(target, { ...context, evidenceIndex, materialId, numeric }, true,
            `材料 ${materialId} 数值 ${numeric.conversion}（位置 [${numeric.start}, ${numeric.end})）`,
            '仅核对数值及单位。请另行核对该数值对应的事实。');
        }
        return;
      }
      const exempt = explicitlyUnknown(value, params[i]);
      if (!exempt && isPeriod(resolvedUnit(params[i], claim.args))) {
        record(label(i), { value }, false, '计期口径和数值待核，缺少证据。',
          '请附该口径的实际天数或日序原文及 period 计期依据。');
        return;
      }
      record(label(i), { value, evidenceCount: 0 }, exempt,
        exempt ? '显式未知参数未提交摘录，可免原话要求' : '非未知参数未附任何 evidence 证据摘录',
        exempt ? '答复时请说明尚待核实的事实。' : '请添加含 argIndex、materialId 和 excerpt 的摘录，无法核实时请把参数标为未知。');
    });
  }
  return verified;
}
