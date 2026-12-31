import { checkFields } from '../bridge/field-names.ts';
import type { JsonValue } from '../bridge/types.ts';
import { extractClaimTriValue, isObj, parseExtract, parseTriValue } from './claim-value.ts';
import type { SelfCheckItem } from './types.ts';
import type { TriResult, VerificationRuns } from './verification-runs.ts';

type Leaf = { id: string; slot: string; paths: string[] };
type LogicPlan = {
  ok: true;
  projected: JsonValue;
  leaves: Leaf[];
  claimIds: string[];
  literalPaths: string[];
  alternativeGroups: string[][];
  hasComparison: boolean;
  size: number;
};
type Invalid = { ok: false; path: string; reason: string; help: string };
const states = ['undetermined', 'established', 'negated'] as const;
const comparators = ['==', '!=', '<', '<=', '>', '>='];

// Keep the implicit projection aligned with Lean resolveClaimTri. A direct and an explicit reference
// to the same field must always be varied together.
function projectionKey(v: JsonValue, extract?: { field?: string; index?: number }) {
  const path: (string | number)[] = [];
  let value = v;
  const field = extract?.field;
  if (field !== undefined && isObj(value)) { path.push(field); value = value[field] as JsonValue; }
  if (extract?.index !== undefined && Array.isArray(value)) { path.push(extract.index); value = value[extract.index]; }
  if (isObj(value)) {
    const terms = Object.keys(value).filter(k => parseTriValue((value as Record<string, JsonValue>)[k]) !== null);
    const key = ['violated', 'conclusion'].find(k => terms.includes(k)) ?? terms[0];
    if (key !== undefined) path.push(key);
  }
  return path;
}

/** Validate shape and bind typed leaves. No connective is evaluated here. */
export function prepareLogic(ast: JsonValue, results: Record<string, JsonValue>, blocked?: ReadonlySet<string>): LogicPlan | Invalid {
  const leaves = new Map<string, Leaf>();
  const literalPaths: string[] = [];
  const alternativeGroups: string[][] = [];
  let size = 0, hasComparison = false, current = 'logic';
  const stack: Set<string>[] = [];

  function visit(input: unknown, path: string, depth: number): JsonValue {
    current = path;
    if (depth > 128 || ++size > 4096) throw new Error('公式超出 128 层或 4096 节点，请拆分论据包');
    if (!isObj(input) || typeof input.op !== 'string') throw new Error('每个逻辑节点都需要 op');
    const op = input.op;
    const fields = (...names: string[]) => checkFields(input, ['op', ...names], path);
    const child = (name: string) => visit(input[name], `${path}.${name}`, depth + 1);
    const alias = (name: string, other: string) => {
      if (Object.hasOwn(input, name) && Object.hasOwn(input, other)) throw new Error(`${name} 与 ${other} 只能提供一个`);
      return Object.hasOwn(input, other) ? other : name;
    };
    if (op === 'var' || op === 'claim') {
      fields('id', 'claim', 'extract');
      const id = input[alias('id', 'claim')];
      if (typeof id === 'string' && blocked?.has(id)) throw new Error(`论据 ${id} 的函数公式无效，缺少模型输出。请先修正该参数。`);
      if (typeof id !== 'string' || !Object.hasOwn(results, id)) throw new Error(`未找到引用的论据 ${String(id)}`);
      const extract = parseExtract(input.extract, path);
      const result = results[id];
      if (extractClaimTriValue(result, extract) === null) {
        throw new Error(`${id} 的提取路径无效或未得到唯一三值。cmp 只比较三值序，不能将数值直接当三值`);
      }
      const key = JSON.stringify([id, ...projectionKey(result, extract)]);
      const leaf = leaves.get(key) ?? { id, slot: `v${leaves.size}`, paths: [] };
      leaf.paths.push(path);
      leaves.set(key, leaf);
      for (const group of stack) group.add(id);
      return { op: 'var', id: leaf.slot };
    }
    if (op === 'lit') {
      fields('value');
      if (!parseTriValue(input.value as JsonValue)) throw new Error('lit.value 只接受三值字符串或布尔值');
      literalPaths.push(path);
      return { op, value: input.value as JsonValue };
    }
    if (op === 'not') {
      fields('arg');
      return { op, arg: child('arg') };
    }
    if (op === 'and' || op === 'or') {
      fields('args');
      if (!Array.isArray(input.args) || !input.args.length) throw new Error(`${op}.args 至少需要一个操作数`);
      if (op === 'or') stack.push(new Set());
      const args = input.args.map((v, i) => visit(v, `${path}.args[${i}]`, depth + 1));
      if (op === 'or') alternativeGroups.push([...stack.pop()!]);
      return { op, args };
    }
    if (op === 'implies') {
      fields('a', 'b', 'left', 'right');
      const a = alias('a', 'left'), b = alias('b', 'right');
      return { op, a: child(a), b: child(b) };
    }
    if (op === 'cmp') {
      fields('a', 'b', 'cmpOp', 'compareOp');
      const key = alias('cmpOp', 'compareOp');
      const cmpOp = Object.hasOwn(input, key) ? input[key] : '==';
      if (typeof cmpOp !== 'string' || !comparators.includes(cmpOp)) throw new Error('不支持的三值比较符');
      hasComparison = true;
      return { op, cmpOp, a: child('a'), b: child('b') };
    }
    throw new Error(`未知运算符 ${op}`);
  }

  try {
    const projected = visit(ast, 'logic', 1);
    return { ok: true, projected, leaves: [...leaves.values()], claimIds: Object.keys(results),
      literalPaths, alternativeGroups, hasComparison, size };
  } catch (e) {
    return { ok: false, path: current, reason: `${current} 处的逻辑公式无效。${e instanceof Error ? e.message : '格式错误'}`,
      help: '请检查该节点的运算符、操作数、论据 ID 和 extract 字段或数组下标，再提交完整论据。' };
  }
}

/** All truth values (including the counterfactuals) come from Lean. A comparison of unknowns
 * may itself be determinate, so it needs a witness of variation or a complete table. */
export async function analyzeLogic(plan: LogicPlan, runs: VerificationRuns, actual: TriResult): Promise<SelfCheckItem> {
  const { projected, leaves, literalPaths, hasComparison, claimIds } = plan;
  const referenced = new Set(leaves.map(leaf => leaf.id));
  const count = leaves.length;
  const budget = Math.min(243, Math.max(3, Math.floor(64000 / plan.size)));
  const domain = 3 ** count;
  const rows: TriResult[] = [];
  const probe = async (digits: number[]) => {
    const values = Object.fromEntries(leaves.map((leaf, i) => [leaf.slot, states[digits[i]]]));
    return runs.logic(projected, values, 'logic');
  };
  const masked = await probe(Array(count).fill(0));
  rows.push(masked);
  const exhaustive = domain <= budget && (hasComparison || count > 1 || !count);
  const redundant = new Set(claimIds.filter(id => !referenced.has(id)));
  let independent = !count || (!hasComparison && masked !== 'undetermined');
  let witnessed = masked !== actual;
  if (exhaustive) {
    const active = new Set<string>();
    for (let row = 1; row < domain; row++) {
      const digits = leaves.map((_, i) => Math.floor(row / (3 ** i)) % 3);
      const value = await probe(digits);
      rows.push(value);
      leaves.forEach(({ id }, i) => {
        if (digits[i] && rows[row - 3 ** i] !== value) active.add(id);
      });
    }
    for (const id of referenced) if (!active.has(id)) redundant.add(id);
    independent = !active.size;
    witnessed = !!active.size;
  } else if (hasComparison && !witnessed) {
    // Large formulas: a different result is a witness. A failed search is never a proof of redundancy.
    for (let i = 1; i < budget && !witnessed; i++) {
      const value = await probe(leaves.map((_, k) => i <= 2 ? i : Math.floor((i - 3) / 2) === k ? (i % 2) + 1 : 0));
      rows.push(value);
      witnessed = value !== masked;
      if (i >= count * 2 + 2) break;
    }
  }
  if (independent) for (const id of referenced) redundant.add(id);
  const uncertain = hasComparison && !independent && !witnessed;
  const ok = !independent && !uncertain;
  const paths = literalPaths.length ? `，常量位于 ${literalPaths.slice(0, 8).join('、')}` : '';
  const reason = independent ? `结论不依赖模型，模型输出全部置为未知时仍得到 ${masked}${paths}。`
    : uncertain ? '本次有限比较未能验证结论对模型的依赖，不能据此认定公式恒定。'
      : `已通过 Lean 核验模型依赖。${exhaustive ? '已检查全部三值组合。' : '已检查模型输出全部为未知的情形。'}`;
  return {
    code: 'logic-validity', title: '逻辑有效性检查', target: 'logic',
    actual: { allUnknownResult: masked, referencedClaims: [...referenced], redundantClaims: [...redundant],
      exhaustive, probes: rows.length, literalPaths, hasComparison },
    expected: '结论依赖至少一个有效模型输出', ok,
    reason: reason + (redundant.size ? ` 冗余论据 ${[...redundant].join('、')}。` : ''),
    help: independent ? '移除让公式脱离论据仍能确定的分支，使用实际模型输出支持结论。'
      : uncertain ? '请拆分比较表达式，缩小需要共同分析的三值变量集合。'
        : redundant.size ? '冗余论据不影响公式结果，仍须通过模型、法条及证据核验。' : '逻辑依赖已核验。',
  };
}
