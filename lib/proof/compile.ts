import { unitRatio } from '../ir/unit-scale.ts';
import { scaledTerm } from './scale.ts';
import type { JsonValue, ModelBridge, ModelSpec, ParamSpec } from '../bridge/types.ts';
import { type CollisionNode, type TargetSet, formulaFor, parseTargetSet } from '../collide/target-set.ts';
import { modelTarget, targetIssue } from '../collide/model-target.ts';
import { mappingIssue, type MappingBinding, type ResultExtract } from '../collide/mapping.ts';
import type { ConflictMode } from '../collide/engine.ts';
import type { DraftRule, Tri } from '../ir/types.ts';
import { canonicalJson, sha256Hex } from '../selfcheck/sha256.ts';
import { draftTerm, group, literal, modes, nat, variable, type Goal, type Term } from './terms.ts';
import type { ProofIndex } from './resources.ts';

export interface ProofRequest {
  rule: DraftRule;
  targets: TargetSet;
  mode: ConflictMode;
  knownNat?: boolean;
  lean?: string;
}
export interface Obligation {
  id: string;
  goal: Goal;
}

function argument(rule: DraftRule, item: MappingBinding, param: ParamSpec, index: ProofIndex): Term {
  if (item.fieldPath?.length) throw new Error('当前证明不支持字段投影。');
  const value = item.constValue;
  const from = item.source === 'var';
  const field = rule.vars.find(v => v.id === item.varId);
  if (from && param.allowedNumbers?.length) throw new Error('有限数值域暂时只能实算。');
  if (from && !field) throw new Error('缺少变量。');
  if (param.typeLabel === 'FactStatus') return from ? variable(rule, item.varId) : literal(value as Tri);
  if (param.typeLabel === 'Bool' && !from && typeof value === 'boolean') return [value ? 'boolYes' : 'boolNo'];
  if (param.typeLabel === 'Option Nat' && !from && value === null) return ['missing'];
  if (param.typeLabel === 'Int' && !from && typeof value === 'number' && value < 0) return ['negative', nat(-value)];
  let number = from ? variable(rule, item.varId) : nat(value);
  if (from) {
    const ratio = unitRatio(field?.unit ?? 'none', param.unit ?? 'none');
    if (!ratio || (item.factor !== undefined && item.factor !== ratio.numerator / ratio.denominator)) {
      throw new Error('换算系数与模型单位不一致。');
    }
    if (ratio.denominator !== 1) throw new Error('此换算不能精确覆盖全部非负整数，无法进行全域证明。');
    const term = scaledTerm(number, 'nat', ratio, index);
    if (!term) throw new Error('证明组件尚不支持单位换算，请更新资源。');
    number = term;
  }
  if (param.typeLabel === 'Option Nat') return ['known', number];
  if (param.typeLabel === 'Nat') return number;
  if (param.typeLabel === 'Int') return ['signed', number];
  throw new Error('模型参数类型不在当前证明范围。');
}

function convert(term: Term, conversion: ResultExtract): Term {
  if (conversion.kind === 'direct' || (conversion.kind === 'path' && !conversion.path.length)) return term;
  if (conversion.kind === 'not') return ['invert', convert(term, conversion.arg)];
  if (conversion.kind === 'and' || conversion.kind === 'or') {
    return group(conversion.kind, conversion.args.map(c => convert(term, c)));
  }
  throw new Error('该结果转换暂时只能实算。');
}

function targetTerm(rule: DraftRule, node: CollisionNode, spec: ModelSpec, index: ProofIndex): Term {
  const current = modelTarget(spec, index.upstreamCommit);
  const issue = targetIssue(node.target, current, node.mapping) || mappingIssue(rule, node.mapping, spec);
  if (issue) throw new Error(issue);
  const id = index.models.findIndex(([name]) => name === spec.id);
  if (id === -1) throw new Error('证明组件暂未收录此模型的返回类型或参数签名。');
  if (index.models[id][1] !== sha256Hex(canonicalJson(current))) throw new Error('模型签名、前提或说明已变化。');
  const args = spec.params.map((p, i) => argument(rule, node.mapping.bindings.find(b => b.argIndex === i)!, p, index));
  const call: Term = ['model', id, ...args];
  return convert(spec.result.kind === 'bool' ? ['boolean', call] : call, node.mapping.resultExtract);
}

function combine(ast: JsonValue, terms: Map<string, Term>): Term {
  let remaining = 8192;
  function visit(t: JsonValue, depth: number): Term {
    if (depth > 64 || --remaining < 0 || !t || typeof t !== 'object' || Array.isArray(t)) {
      throw new Error('组合关系过深或格式无效。');
    }
    const next = (x: JsonValue) => visit(x, depth + 1);
    switch (t.op) {
      case 'lit': return literal(t.value as Tri);
      case 'var': {
        const term = terms.get(String(t.id));
        if (!term) throw new Error('未映射的组合节点。');
        return term;
      }
      case 'not': return ['invert', next(t.arg)];
      case 'and': case 'or': return group(t.op, (t.args as JsonValue[]).map(next));
      case 'implies': return ['implies', next(t.a), next(t.b)];
      default: throw new Error('证明组件不支持此组合关系。');
    }
  }
  return visit(ast, 0);
}

export function checkRequest(request: ProofRequest) {
  const allowed = ['mode', 'rule', 'targets', 'knownNat', 'lean'];
  if (Object.keys(request).some(k => !allowed.includes(k))
    || (request.knownNat !== undefined && typeof request.knownNat !== 'boolean')
    || (request.lean !== undefined && typeof request.lean !== 'string')) {
    throw new Error('只能提交草案、目标、数值域确认和比较口径，不能指定命题、量词或附加假设。');
  }
  if (typeof request.mode !== 'string' || !Object.hasOwn(modes, request.mode)) throw new Error('缺少有效的比较口径。');
  const set = parseTargetSet(request.targets);
  if (set.mode === 'single' && (set.models.length !== 1 || set.formula)) throw new Error('单模型只能有一个目标。');
  if (set.mode === 'combined') formulaFor(set);
  if (request.rule.vars.some(v => v.type === 'int') && request.knownNat !== true) {
    throw new Error('数值证明须明确确认变量为已知的非负整数，保留原单位。');
  }
}

/** Only the host selects the relation, quantifiers, arguments and target. The draft supplies one operand. */
export async function compileGoals(request: ProofRequest, bridge: Pick<ModelBridge, 'getModelSpec' | 'getUpstreamCommit'>, index: ProofIndex, signal?: AbortSignal) {
  checkRequest(request);
  const { rule, targets, mode } = request;
  if (rule.vars.length > 64) throw new Error('当前证明最多支持 64 个变量。');
  if (await bridge.getUpstreamCommit?.() !== index.upstreamCommit) throw new Error('当前模型和证明组件上游不同。');
  const draft = draftTerm(rule);
  const terms = new Map<string, Term>();
  for (const node of targets.models) {
    signal?.throwIfAborted();
    const spec = await bridge.getModelSpec(node.target.modelId);
    terms.set(node.id, targetTerm(rule, node, spec, index));
  }
  const domains = rule.vars.map(v => v.type === 'tri' ? 'tri' as const : 'nat' as const);
  function make(id: string, target: Term): Obligation {
    const goal: Goal = { kind: 'all', domains, mode: modes[mode], draft, target };
    if (JSON.stringify(goal).length > 262144) throw new Error('待证命题过大。');
    return { id, goal };
  }
  return targets.mode === 'combined'
    ? [make(targets.formula!.rootNodeId, combine(formulaFor(targets), terms))]
    : Array.from(terms, ([id, target]) => make(id, target));
}
