import { extraField } from './field-names.ts';
import type { ParamFieldSpec } from './types.ts';

const DSL_OPS = new Set(['lit', 'arg', 'var', 'let', 'field', 'not', 'and', 'or', 'implies', 'cmp', 'if', 'add', 'sub', 'mul', 'div', 'toBool', 'toTri']);

function err(path: string, msg: string): string {
  return `${path}: ${msg}`;
}

export function validateDslFormulaJson(v: unknown, numArgs: number, bound: string[] = [], path = '公式', depth = 0, budget = { left: 4096 }): string | null {
  if (depth >= 96 || --budget.left < 0) return err(path, '公式超出 96 层或 4096 个节点的预算');
  if (!v || typeof v !== 'object' || Array.isArray(v)) return err(path, '公式节点须为含 op 字符串的 JSON 对象');
  const node = v as Record<string, unknown>;
  if (typeof node.op !== 'string') return err(path, '公式节点缺少字符串 op');
  if (!DSL_OPS.has(node.op)) return err(path, `未知公式算子: ${node.op}`);
  const needExpr = (key: string) => validateDslFormulaJson(node[key], numArgs, bound, `${path}.${key}`, depth + 1, budget);
  switch (node.op) {
    case 'lit':
      return 'value' in node ? null : err(path, 'lit 缺少 value');
    case 'arg':
      return (typeof node.index === 'number' && Number.isInteger(node.index) && node.index >= 0 && node.index < numArgs)
        ? null : err(path, `arg index 须为 0..${numArgs - 1}`);
    case 'var':
      return (typeof node.name === 'string' && bound.includes(node.name)) ? null : err(path, `未绑定变量: ${String(node.name)}`);
    case 'let': {
      if (typeof node.name !== 'string' || !node.name) return err(path, 'let 缺少 name');
      return validateDslFormulaJson(node.value, numArgs, bound, `${path}.value`, depth + 1, budget)
        || validateDslFormulaJson(node.body, numArgs, [node.name, ...bound], `${path}.body`, depth + 1, budget);
    }
    case 'field':
      return typeof node.field !== 'string' ? err(path, 'field 缺少字段名字符串') : needExpr('arg');
    case 'toBool': {
      const issue = needExpr('arg');
      if (issue) return issue;
      const arg = node.arg as Record<string, unknown>;
      return arg.op === 'lit' && arg.value === 'undetermined'
        ? err(path + '.arg', 'toBool 需要确定的真假，输入为未确定。请保留三值、补充事实，或明确判断是否已核实为成立。') : null;
    }
    case 'not':
    case 'toTri':
      return needExpr('arg');
    case 'and':
    case 'or':
    case 'add':
    case 'sub':
    case 'mul':
    case 'div': {
      if (!Array.isArray(node.args)) return err(path + '.args', `${node.op} 需要 args 数组`);
      if (node.op === 'sub' || node.op === 'div') {
        if (node.args.length !== 2) return err(path + '.args', `${node.op} 需要恰好两个操作数，实际收到 ${node.args.length} 个`);
        const divisor = node.args[1] as Record<string, unknown> | null;
        if (node.op === 'div' && divisor?.op === 'lit' && divisor.value === 0) return err(path + '.args[1]', '除数为零，请提供非零除数');
      } else if (node.op === 'mul' || node.op === 'add') {
        if (node.args.length < 2) return err(path + '.args', `${node.op} 需要至少两个操作数，实际收到 ${node.args.length} 个`);
      } else if (node.args.length === 0) return err(path, `${node.op} 需要非空 args 数组`);
      for (let i = 0; i < node.args.length; i += 1) {
        const e = validateDslFormulaJson(node.args[i], numArgs, bound, `${path}.args[${i}]`, depth + 1, budget);
        if (e) return e;
      }
      return null;
    }
    case 'implies':
      return needExpr('a') || needExpr('b');
    case 'cmp': {
      if (!['==', '!=', '<', '<=', '>', '>='].includes(String(node.cmpOp))) return err(path, 'cmpOp 非法');
      if (!Array.isArray(node.args) || node.args.length !== 2) return err(path, 'cmp 需要 2 个 args');
      return validateDslFormulaJson(node.args[0], numArgs, bound, `${path}.args[0]`, depth + 1, budget)
        || validateDslFormulaJson(node.args[1], numArgs, bound, `${path}.args[1]`, depth + 1, budget);
    }
    case 'if':
      return needExpr('cond') || needExpr('then') || needExpr('else');
    default:
      return null;
  }
}

export class FormulaInputError extends Error {}

/** Early, signature-based diagnostics only. Query and self-check still run the Lean compiler. */
function checkReturnTypes(node: unknown, spec: ParamFieldSpec, path: string): string | null {
  const env = new Map<string, ParamFieldSpec | undefined>();
  const fail = (at: string, why: string): never => { throw new FormulaInputError(err(at, why)); };
  function visit(value: unknown, at: string, expected?: ParamFieldSpec): ParamFieldSpec | undefined {
    const expr = value as Record<string, unknown>; // grammar checked before this pass
    const child = (key: string, wanted?: ParamFieldSpec) => visit(expr[key], at + '.' + key, wanted);
    switch (expr.op) {
      case 'arg': return spec.args?.[Number(expr.index)];
      case 'var': return env.get(String(expr.name));
      case 'let': {
        const name = String(expr.name);
        const old = env.get(name);
        env.set(name, child('value'));
        const result = child('body', expected);
        env.set(name, old);
        return result;
      }
      case 'lit': {
        if (!expected) return;
        const literal = expr.value;
        if (expected.kind === 'tri' && typeof literal === 'boolean') return expected;
        if (expected.typeLabel === 'Prop' && (literal === 'established' || literal === 'negated')) return expected;
        const issue = validateValueAgainstParam(expected, literal, at + '.value');
        if (issue) fail(at + '.value', `期望 ${expected.typeLabel}，实际为 ${JSON.stringify(literal)?.slice(0, 120)}。${issue}`);
        return expected;
      }
      case 'field': {
        const parent = child('arg');
        if (parent?.kind !== 'struct') return;
        const field = parent.fields?.find(f => f.name === expr.field);
        if (!field) fail(at + '.field', `不存在字段 ${String(expr.field)}，可用字段 ${parent.fields?.map(f => f.name).join('、')}`);
        return field;
      }
      case 'if':
        child('cond');
        child('then', expected);
        child('else', expected);
        return;
      case 'implies':
        child('a');
        child('b');
        return;
      case 'not': case 'toBool': case 'toTri':
        child('arg');
        return;
      default:
        if (Array.isArray(expr.args)) expr.args.forEach((arg, i) => visit(arg, at + '.args[' + i + ']'));
    }
  }
  try { visit(node, path, spec.ret); return null; }
  catch (e) { if (e instanceof FormulaInputError) return e.message; throw e; }
}

export function validateValueAgainstParam(p: ParamFieldSpec, v: unknown, path = p.name || '参数'): string | null {
  const issue = inspectArgument(p, v, path);
  return issue instanceof FormulaInputError ? issue.message : issue;
}

export function inspectArgument(p: ParamFieldSpec, v: unknown, path: string): string | FormulaInputError | null {
  switch (p.kind) {
    case 'tri':
      return (v === 'established' || v === 'negated' || v === 'undetermined') ? null : err(path, '应为三值之一：成立（established）/ 不成立（negated）/ 未知（undetermined）');
    case 'bool':
      return typeof v === 'boolean' ? null : err(path, '应为布尔值（是 true / 否 false）');
    case 'int': {
      if (typeof v !== 'number' || !Number.isSafeInteger(v)) return err(path, '应为安全精度范围内的整数');
      if (p.leanType !== 'Int' && v < 0) return err(path, '非负整数（Nat）不能为负');
      if (Array.isArray(p.allowedNumbers) && p.allowedNumbers.length > 0 && !p.allowedNumbers.includes(v)) {
        return err(path, `取值须属于允许范围 [${p.allowedNumbers.slice(0, 12).join(', ')}${p.allowedNumbers.length > 12 ? '…' : ''}]`);
      }
      return null;
    }
    case 'option-int':
      if (v === null) return null;
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) return err(path, '可选非负整数应为「空值（null）」或非负整数');
      if (Array.isArray(p.allowedNumbers) && p.allowedNumbers.length > 0 && !p.allowedNumbers.includes(v)) {
        return err(path, `取值须属于允许范围 [${p.allowedNumbers.join(', ')}]`);
      }
      return null;
    case 'string':
      return typeof v === 'string' ? null : err(path, '应为字符串');
    case 'option':
      if (v === null) return null;
      return inspectArgument(p.item || { name: 'item', kind: 'tri', typeLabel: 'FactStatus' }, v, `${path}.item`);
    case 'list': {
      if (!Array.isArray(v)) return err(path, '应为数组列表');
      for (let i = 0; i < v.length; i += 1) {
        const e = inspectArgument(p.element || { name: 'item', kind: 'tri', typeLabel: 'FactStatus' }, v[i], `${path}[${i}]`);
        if (e) return e;
      }
      return null;
    }
    case 'tuple': {
      const items = p.items || [];
      if (!Array.isArray(v) || v.length !== items.length) return err(path, `元组长度应为 ${items.length}`);
      for (let i = 0; i < items.length; i += 1) {
        const e = inspectArgument(items[i], v[i], `${path}[${i}]`);
        if (e) return e;
      }
      return null;
    }
    case 'struct': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return err(path, '应为结构体对象');
      const obj = v as Record<string, unknown>;
      const unknown = extraField(obj, (p.fields || []).map(f => f.name));
      if (unknown) return err(path, unknown);
      for (const f of p.fields || []) {
        if (!Object.hasOwn(obj, f.name)) return err(path, `缺少字段 ${f.name}`);
        const e = inspectArgument(f, obj[f.name], `${path}.${f.name}`);
        if (e) return e;
      }
      return null;
    }
    case 'enum':
      return (typeof v === 'string' && (p.values || []).includes(v)) ? null : err(path, `应为可选枚举值之一（${(p.values || []).slice(0, 8).join(' / ')}）`);
    case 'fin': {
      const n = Number.isInteger(p.size) ? Number(p.size) : 1;
      return (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < n) ? null : err(path, `应为 0 到 ${n - 1} 之间的整数`);
    }
    case 'adt': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return err(path, '应为 { tag, fields } 分支对象');
      const o = v as { tag?: unknown; fields?: unknown };
      const unknown = extraField(o, ['tag', 'fields']);
      if (unknown) return err(path, unknown);
      if (typeof o.tag !== 'string') return err(path, '缺少字符串分支 tag');
      const cs = (p.cases || []).find((c) => c.tag === o.tag);
      if (!cs) return err(path, `未知分支 tag: ${o.tag}`);
      if (!o.fields || typeof o.fields !== 'object' || Array.isArray(o.fields)) return err(path, '分支 fields 应为对象');
      const fv = o.fields as Record<string, unknown>;
      const unknownKey = extraField(fv, (cs.fields || []).map(f => f.name));
      if (unknownKey) return err(path, unknownKey);
      for (const f of cs.fields || []) {
        if (!Object.hasOwn(fv, f.name)) return err(path, `分支 ${cs.tag} 缺少字段 ${f.name}`);
        const e = inspectArgument(f, fv[f.name], `${path}.${f.name}`);
        if (e) return e;
      }
      return null;
    }
    case 'sum': {
      if (!v || typeof v !== 'object' || Array.isArray(v) || !('value' in v)) return err(path, '应为 { tag: inl/inr, value } 对象');
      const o = v as { tag?: unknown; value?: unknown };
      const unknown = extraField(o, ['tag', 'value']);
      if (unknown) return err(path, unknown);
      if (o.tag === 'inl') return inspectArgument(p.left || { name: 'value', kind: 'tri', typeLabel: 'FactStatus' }, o.value, `${path}.value`);
      if (o.tag === 'inr') return inspectArgument(p.right || { name: 'value', kind: 'tri', typeLabel: 'FactStatus' }, o.value, `${path}.value`);
      return err(path, 'sum tag 应为 inl 或 inr');
    }
    case 'fun-table': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return err(path, '真值表参数应为键到返回值的对象');
      const o = v as Record<string, unknown>;
      const unknown = extraField(o, p.domainKeys || []);
      if (unknown) return err(path, unknown);
      for (const k of p.domainKeys || []) {
        if (!Object.hasOwn(o, k)) return err(path, `真值表缺少定义域键 ${k}`);
        const e = inspectArgument(p.ret || { name: 'item', kind: 'tri', typeLabel: 'FactStatus' }, o[k], `${path}[${k}]`);
        if (e) return e;
      }
      return null;
    }
    case 'fn-expr': {
      const issue = validateDslFormulaJson(v, (p.args || []).length, [], path) || checkReturnTypes(v, p, path);
      return issue ? new FormulaInputError(issue) : null;
    }
    case 'other':
      return null;
    default:
      return null;
  }
}

export function validateParamValues(params: ParamFieldSpec[], args: unknown[]): (string | null)[] {
  return params.map((p, i) => validateValueAgainstParam(p, args[i], `参数 ${i + 1}（${p.name}）`));
}

export class ModelInputError extends Error {}

export function checkModelArgs(params: ParamFieldSpec[], args: unknown[]): void {
  if (!Array.isArray(args) || args.length !== params.length) throw new ModelInputError(`args 应含 ${params.length} 个参数`);
  const error = validateParamValues(params, args).find(Boolean);
  if (error) throw new ModelInputError(error);
}
