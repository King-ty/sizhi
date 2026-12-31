import { proofVariables, templateIdentifier } from './names.ts';
import { draftIssue } from '../ir/validate.ts';
import type { CompareOp, DraftRule, Expr, Tri } from '../ir/types.ts';
import { comparisons, statuses, type Term } from './terms.ts';

type Type = 'FactStatus' | 'Nat';
type Value = { type: Type; term: Term };
type FunctionDef = { params: Map<string, Value>; value: Value };
const tri = 'FactStatus', nat = 'Nat';
const ops = new Map<string, { name: string; params: Type[] }>();
for (const name of ['both', 'either', 'implies', 'invert', 'legacy', 'branches', ...Object.values(comparisons)]) {
  const n = name === 'branches' ? 5 : name === 'legacy' ? 3 : name === 'invert' ? 1 : 2;
  ops.set('SizhiProof.' + name, { name, params: Array(n).fill(Object.values(comparisons).some(c => c === name) ? nat : tri) });
}
for (const [name, tag] of [['and', 'both'], ['or', 'either'], ['not', 'invert']]) {
  ops.set('FactStatus.' + name, ops.get('SizhiProof.' + tag)!);
}
const constants = new Map<string, string>();
for (const [key, val] of Object.entries(statuses)) {
  for (const symbol of [`.${key}`, `FactStatus.${key}`, `SizhiProof.${val}`]) constants.set(symbol, val);
}

function tokenize(text: string) {
  if (!text.trim() || text.length > 65536) throw new Error('请提供非空且不超过 64 KiB 的 Lean 模板。');
  const re = /--[^\r\n]*|\s+|:=|<=|>=|[():<>≤≥=]|\.?[A-Za-z_][a-zA-Z0-9_']*(?:\.[A-Za-z_][a-zA-Z0-9_']*)*|[0-9]+/y;
  const tokens: string[] = [];
  while (re.lastIndex < text.length) {
    const m = re.exec(text);
    if (!m || tokens.length > 8192) throw new Error('只能填写模板中的纯函数定义。未开启通用 Lean 代码执行。');
    if (!m[0].startsWith('--') && m[0].trim()) tokens.push(m[0]);
  }
  return tokens;
}

/** Parse a pure, terminating subset. No import, tactics, recursion, effects, attributes or custom propositions. */
export function parseLeanDraft(base: DraftRule, text: string): DraftRule {
  return parseTemplate(base, text, proofVariables(base).map(v => v.name));
}

/** Only for explicit re-evaluation. V1 draft functions bound x0, x1, ... in order.
 * Parse them as data, without trusting the old result or renaming text in place. */
export function importV1Template(base: DraftRule, text: string): DraftRule {
  return parseTemplate(base, text, base.vars.map((_, i) => 'x' + i));
}

function parseTemplate(base: DraftRule, text: string, entryNames: string[]): DraftRule {
  const tokens = tokenize(text);
  let pos = 0, remaining = 16384;
  const functions = new Map<string, FunctionDef>();
  const error = (reason: string): never => { throw new Error(`Lean 模板的第 ${pos + 1} 个符号附近，${reason}`); };
  function take(expected?: string): string {
    if (!tokens[pos] || (expected && tokens[pos] !== expected)) error(`需要 ${expected ?? '完整表达式'}。`);
    return tokens[pos++];
  }
  function identifier() {
    const name = take();
    if (!templateIdentifier(name) || functions.has(name)) {
      error('标识符无效、重复或受限。');
    }
    return name;
  }
  function type(): Type {
    const t = take();
    return t === tri || t === nat ? t : error('仅支持 FactStatus 或 Nat。');
  }
  function expand([op, ...args]: Term, subst: Term[], depth: number): Term {
    if (--remaining < 0 || depth > 64) error('辅助函数展开过大。');
    if (op === 'x') return subst[args[0] as number];
    return [op, ...args.map(x => Array.isArray(x) ? expand(x, subst, depth + 1) : x)];
  }
  let locals = new Map<string, Value>();
  function expression(expected: Type, depth: number, atom = false): Term {
    if (depth > 64 || --remaining < 0) error('表达式过深或过大。');
    const token = take();
    const arg = (t: Type) => expression(t, depth + 1, true);
    if (token === '(') {
      const result = expression(expected, depth + 1);
      take(')');
      return result;
    }
    const variable = locals.get(token);
    if (variable) return variable.type === expected ? variable.term : error('参数类型不同。');
    if (expected === tri && constants.has(token)) return [constants.get(token)!];
    if (expected === nat && /^(0|[1-9]\d*)$/.test(token) && Number.isSafeInteger(Number(token))) return ['nat', Number(token)];
    const helper = functions.get(token);
    if (helper && helper.value.type === expected && (!atom || !helper.params.size)) {
      const args = [...helper.params.values()].map(p => arg(p.type));
      return expand(helper.value.term, args, depth);
    }
    const op = ops.get(token);
    if (op && expected === tri && !atom) return [op.name, ...op.params.map(arg)];
    if (token === 'FactStatus.ofBool' && expected === tri && !atom) {
      take('('); take('decide'); take('(');
      const a = arg(nat), cmp = take(), b = arg(nat);
      take(')'); take(')');
      const name = new Map([['<', 'below'], ['>', 'above'], ['<=', 'atMost'], ['>=', 'atLeast'],
        ['≤', 'atMost'], ['≥', 'atLeast'], ['=', 'equal']]).get(cmp);
      return name ? [name, a, b] : error('请使用自然数比较。');
    }
    return error('不支持此表达式或类型。函数作为参数时需要括号。');
  }
  while (pos < tokens.length) {
    take('def');
    const name = identifier();
    locals = new Map();
    while (tokens[pos] === '(') {
      take('(');
      const paramNames = [identifier()];
      while (tokens[pos] !== ':') paramNames.push(identifier());
      take(':');
      const t = type();
      take(')');
      for (const param of paramNames) {
        if (locals.has(param) || param === name) error('变量重复。');
        locals.set(param, { type: t, term: ['x', locals.size] });
      }
    }
    take(':');
    const t = type();
    take(':=');
    functions.set(name, { params: locals, value: { type: t, term: expression(t, 1) } });
    if (name === 'draft' && pos !== tokens.length) error('draft 必须是最后一个定义。');
  }
  const entry = functions.get('draft');
  if (!entry || entry.value.type !== tri || entry.params.size !== base.vars.length
    || [...entry.params].some(([key, v], i) => key !== entryNames[i] || v.type !== (base.vars[i].type === 'tri' ? tri : nat))) {
    return error('必须保留 draft 入口、原参数顺序、数量和类型。');
  }
  function result(t: Term | number | string): Tri {
    const pair = Object.entries(statuses).find(([, value]) => Array.isArray(t) && t[0] === value);
    return pair ? pair[0] as Tri : error('分支结果须为三值常量。');
  }
  function toExpr(t: Term | number | string, depth = 0): Expr {
    if (!Array.isArray(t) || --remaining < 0 || depth > 64) return error('辅助函数展开超出限制。');
    const [op, a, b] = t;
    const recurse = (arg: Term | number | string) => toExpr(arg, depth + 1);
    switch (op) {
      case 'yes': case 'no': case 'unknown': return { kind: 'const', value: result(t) };
      case 'x': return { kind: 'var', name: base.vars[a as number].id };
      case 'nat': return { kind: 'int', value: a as number };
      case 'invert': return { kind: 'not', arg: recurse(a) };
      case 'both': case 'either': return { kind: op === 'both' ? 'and' : 'or', args: [recurse(a), recurse(b)] };
      case 'implies': return { kind: 'implies', left: recurse(a), right: recurse(b) };
      default: {
        const cmp = Object.entries(comparisons).find(([, name]) => name === op);
        if (!cmp) return error('仅允许在入口的最外层使用分支。');
        return { kind: 'cmp', op: cmp[0] as CompareOp, left: recurse(a), right: recurse(b) };
      }
    }
  }
  const t = entry.value.term;
  const rule: DraftRule = { ...base, when: [], unless: [], then: 'established' };
  delete rule.conditionGraph;
  if (t[0] === 'legacy' || t[0] === 'branches') {
    rule.when = [toExpr(t[1])];
    rule.unless = [toExpr(t[2])];
    rule.then = result(t[3]);
    if (t[0] === 'branches') {
      rule.else = result(t[4]);
      rule.exception = result(t[5]);
    } else {
      delete rule.else;
      delete rule.exception;
    }
  } else {
    // For all three statuses, choose x yes no = x.
    rule.when = [toExpr(t)];
    rule.else = 'negated';
    rule.exception = 'negated';
  }
  const issue = draftIssue(rule);
  if (issue) throw new Error(issue);
  return rule;
}
