import { conversionText, convertInteger, unitRatio, type UnitRatio } from '../ir/unit-scale.ts';
import { checkFields } from '../bridge/field-names.ts';
import { resolvedUnit } from '../bridge/quantity.ts';
import type { JsonValue, ModelSpec } from '../bridge/types.ts';
import { unitLabels, type UnitTag } from '../ir/units.ts';
import { hasInterval } from '../verify/interval.ts';
import { isObj, isTriStr } from './claim-value.ts';
import { parsePeriod } from './period.ts';
import { parseSpan } from './span.ts';
import type { ClaimEvidenceInput, SelfCheckClaimInput, SharedInput } from './types.ts';

export function parseEvidence(e: unknown, path: string, shared = false): ClaimEvidenceInput {
  if (!isObj(e) || (!shared && !Number.isInteger(e.argIndex)) || typeof e.excerpt !== 'string') {
    throw new Error(path + (shared ? ' 须含字符串 excerpt' : ' 须含整数 argIndex 与字符串 excerpt'));
  }
  checkFields(e, ['materialId', 'excerpt', 'period', 'span', ...(shared ? [] : ['argIndex'])], path);
  const item: ClaimEvidenceInput = { argIndex: shared ? 0 : e.argIndex as number, excerpt: e.excerpt };
  if (e.span !== undefined) item.span = parseSpan(e.span, e.materialId, path + '.span');
  if (e.period !== undefined) item.period = parsePeriod(e.period, path + '.period');
  if (e.materialId !== undefined) {
    if (typeof e.materialId !== 'string') throw new Error(path + '.materialId 须为字符串');
    item.materialId = e.materialId;
  }
  return item;
}

export function parseVariables(raw: unknown): SharedInput[] {
  if (!Array.isArray(raw)) throw new Error('variables 须为数组');
  const seen = new Set<string>();
  return raw.map((v, i) => {
    const path = 'variables[' + i + ']';
    if (!isObj(v) || typeof v.id !== 'string' || !v.id || v.id !== v.id.trim() || seen.has(v.id)) {
      throw new Error(path + ' 须有唯一的非空 id，不能含首尾空白');
    }
    seen.add(v.id);
    checkFields(v, ['id', 'unit', 'value', 'interval', 'evidence'], path);
    if ((v.value === undefined) === (v.interval === undefined)) throw new Error(path + ' 须在 value 和 interval 中选择一个');
    if (!Array.isArray(v.evidence)) throw new Error(path + ' 须提供 evidence 数组');
    const evidence = v.evidence.map((e, j) => {
      const { argIndex: _, ...source } = parseEvidence(e, path + '.evidence[' + j + ']', true);
      return source;
    });
    if (v.interval !== undefined || typeof v.value === 'number') {
      if (typeof v.unit !== 'string' || !Object.hasOwn(unitLabels, v.unit)) throw new Error(path + '.unit 须明确原始整数单位');
      const unit = v.unit as UnitTag;
      if (v.interval !== undefined) {
        if (!isObj(v.interval)) throw new Error(path + '.interval 须为区间');
        checkFields(v.interval, ['gt', 'gte', 'lt', 'lte'], path + '.interval');
        return { id: v.id, unit, value: { interval: { ...v.interval, unit } } as JsonValue, evidence };
      }
      if (typeof v.value !== 'number' || !Number.isSafeInteger(v.value)) throw new Error(path + '.value 须为安全整数');
      return { id: v.id, unit, value: v.value, evidence };
    }
    if (v.unit !== undefined || (typeof v.value !== 'boolean' && typeof v.value !== 'string')) {
      throw new Error(path + ' 需要确定的标量或整数区间');
    }
    return { id: v.id, value: v.value, evidence };
  });
}

type Active = SharedInput & { uses: number; type?: string };
export function bindShared(claim: SelfCheckClaimInput, spec: ModelSpec, variables: Map<string, Active>, index: number) {
  const bindings = new Map<number, Active>();
  const args = claim.args;
  const path = 'claims[' + index + '].args';
  for (const [i, arg] of args.entries()) {
    const kind = spec.params[i].kind;
    if (!isObj(arg) || !Object.hasOwn(arg, 'ref') || ['struct', 'adt', 'fun-table', 'fn-expr'].includes(kind)) continue;
    checkFields(arg, ['ref'], path + '[' + i + ']');
    const entry = typeof arg.ref === 'string' ? variables.get(arg.ref) : undefined;
    if (!entry) throw new Error(path + '[' + i + '].ref 没有对应的共享变量');
    if (claim.evidence?.some(e => e.argIndex === i)) throw new Error(path + '[' + i + '] 的证据应只在变量中提交一次');
    bindings.set(i, entry);
    args[i] = entry.value;
  }
  if (!bindings.size) return claim;
  const shared: Record<number, string> = {};
  const scales: Record<number, UnitRatio> = {};
  const evidence = [...claim.evidence ?? []];
  for (const [i, entry] of bindings) {
    const param = spec.params[i];
    const label = path + '[' + i + '] 引用 ' + entry.id;
    let type = param.kind + '/' + (param.leanDeclaration ?? param.originalType ?? param.typeLabel);
    const v = entry.value;
    if (hasInterval(v) || typeof v === 'number') {
      if (!['int', 'option-int'].includes(param.kind)) throw new Error(label + ' 需要整数参数');
      const unit = resolvedUnit(param, args);
      const ratio = unitRatio(entry.unit, unit);
      if (!ratio) throw new Error(label + ' 的原单位与模型单位不明或没有固定换算关系');
      scales[i] = ratio;
      if (typeof v === 'number') {
        const result = convertInteger(v, ratio);
        if (typeof result !== 'number') throw new Error(label + ' ' + conversionText(ratio) + '，' + result);
        args[i] = result;
      }
      type = param.typeLabel === 'Int' ? 'Int' : 'Nat';
    } else if (!((param.kind === 'tri' && isTriStr(v) && v !== 'undetermined')
      || (param.kind === 'bool' && typeof v === 'boolean') || (param.kind === 'string' && typeof v === 'string')
      || (param.kind === 'enum' && typeof v === 'string' && param.values?.includes(v)))) {
      throw new Error(label + ' 的确定值与参数类型不一致');
    }
    if (entry.type && entry.type !== type) throw new Error(label + ' 的参数类型与其他引用不一致');
    entry.type = type;
    entry.uses++;
    shared[i] = entry.id;
    for (const source of entry.evidence) evidence.push({ ...source, argIndex: i });
  }
  return { ...claim, args, shared, scales, evidence };
}
