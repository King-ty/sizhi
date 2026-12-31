import { resolvedUnit } from '../bridge/quantity.ts';
import type { JsonValue, ModelSpec, ParamSpec } from '../bridge/types.ts';
import { matchNumber } from '../verify/numbers.ts';
import { findNormalizedSpan, normWs } from '../verify/text.ts';
import type { ClaimEvidenceInput, SelfCheckItem, SelfCheckRequest, VerifiedEvidence } from './types.ts';

const NOTE = '卷宗原话核对仅确认文字在卷宗出现，不等于事实已在法律上被证明为真。';
const MIN_LENGTH = 6;
type Material = SelfCheckRequest['caseMaterials'][number];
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
  for (const material of candidates) {
    const range = findNormalizedSpan(material.text, needle);
    if (!range) continue;
    const result = typeof value === 'number'
      ? matchNumber(material.text, value, resolvedUnit(param, args), range.start, range.end)
      : undefined;
    if (result && !result.ok) {
      mismatch ??= result.reason;
      continue;
    }
    return { ok: true, hit: {
      evidenceIndex, argIndex: ev.argIndex, materialId: material.id, ...range,
      excerpt: material.text.slice(range.start, range.end),
      ...(result ? { numeric: result.match } : {}),
    } };
  }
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
  const record = (target: string, actual: JsonValue, ok: boolean, reason: string, help: string) => {
    checks.push({
      code: 'evidence-anchor', title: '卷宗证据锚点核对', target, actual,
      expected: '每条摘录都指向有效参数和唯一的材料 ID，原话逐字命中且适用的数值匹配',
      ok, reason, help: `${help} ${NOTE}`,
    });
  };

  req.caseMaterials.forEach((m, i) => {
    if (!m.id.trim() || byId.has(m.id)) {
      if (byId.has(m.id)) duplicateIds.add(m.id);
      record(`caseMaterials[${i}].id`, { materialId: m.id }, false,
        m.id.trim() ? `重复的材料 ID ${m.id}` : '材料 ID 不能为空', '请给每份材料分配唯一 ID，并更新相应摘录的 materialId。');
    } else byId.set(m.id, m);
  });
  const unique = [...byId.values()].filter(m => !duplicateIds.has(m.id));

  for (const claim of req.claims) {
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
      const result = verifyExcerpt(ev, i, value, params[argIndex], candidates, claim.args);
      if (!result.ok) {
        record(target, { ...context, value }, false, result.reason, result.help);
        continue;
      }
      const { hit } = result;
      anchors[argIndex].push(hit);
      record(target, { ...hit, value }, true,
        `摘录在材料 ${hit.materialId} 位置 [${hit.start}, ${hit.end}) 逐字命中`
        + (hit.numeric ? `，${hit.numeric.conversion}（位置 [${hit.numeric.start}, ${hit.numeric.end})）` : ''),
        '该条摘录已核对。');
    }
    claim.args.forEach((value, i) => {
      if (submitted.has(i)) return;
      const exempt = explicitlyUnknown(value, params[i]);
      record(label(i), { value, evidenceCount: 0 }, exempt,
        exempt ? '显式未知参数未提交摘录，可免原话要求' : '非未知参数未附任何 evidence 证据摘录',
        exempt ? '答复时请说明尚待核实的事实。' : '请添加含 argIndex、materialId 和 excerpt 的摘录，无法核实时请把参数标为未知。');
    });
  }
  return verified;
}
