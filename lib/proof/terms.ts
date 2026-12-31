import { proofVariables, type ProofVariable } from './names.ts';
import { evalRule, hasBranches, isTri } from '../ir/eval.ts';
import { draftIssue } from '../ir/validate.ts';
import type { Binding, DraftRule, Expr, Tri } from '../ir/types.ts';
import type { ConflictMode } from '../collide/engine.ts';

export type Term = [string, ...(Term | number | string)[]];
export interface Goal {
  kind: 'all' | 'example';
  domains: ('tri' | 'nat' | 'int' | 'bool' | 'string')[];
  mode: number;
  draft: Term;
  target: Term;
}

export const modes: Record<ConflictMode, number> = {
  'both-opposite': 0, 'draft-yes-model-no': 1, 'draft-no-model-yes': 2, 'strict-equivalence': 3,
};
export const statuses = { established: 'yes', negated: 'no', undetermined: 'unknown' } as const;
export const comparisons = { '<': 'below', '<=': 'atMost', '>': 'above', '>=': 'atLeast', '==': 'equal' } as const;

export function literal(v: Tri): Term {
  if (!isTri(v)) throw new Error('需要明确的三值状态。');
  return [statuses[v]];
}

export function nat(v: unknown): Term {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new Error('当前证明模板要求非负安全整数。');
  return ['nat', v];
}

export function variable(rule: DraftRule, name?: string): Term {
  const i = rule.vars.findIndex(v => v.id === name);
  if (i < 0) throw new Error('模板变量与草案不一致。');
  return ['x', i];
}

/** Keep source order. A balanced expression avoids a deep application chain in the kernel. */
export function group(op: 'and' | 'or', xs: Term[]): Term {
  if (!xs.length) return [op === 'and' ? 'yes' : 'no'];
  if (xs.length === 1) return xs[0];
  const half = Math.floor(xs.length / 2);
  return [op === 'and' ? 'both' : 'either', group(op, xs.slice(0, half)), group(op, xs.slice(half))];
}

export function draftTerm(rule: DraftRule): Term {
  const issue = draftIssue(rule);
  if (issue) throw new Error(issue);
  function expr(e: Expr): Term {
    switch (e.kind) {
      case 'const': return literal(e.value);
      case 'var': return variable(rule, e.name);
      case 'int': return nat(e.value);
      case 'and': case 'or': return group(e.kind, e.args.map(expr));
      case 'not': return ['invert', expr(e.arg)];
      case 'implies': return ['implies', expr(e.left), expr(e.right)];
      case 'cmp': return [comparisons[e.op], expr(e.left), expr(e.right)];
    }
  }
  const when = group('and', rule.when.map(expr)), unless = group('or', rule.unless.map(expr));
  return hasBranches(rule)
    ? ['branches', when, unless, literal(rule.then), literal(rule.else), literal(rule.exception)]
    : ['legacy', when, unless, literal(rule.then)];
}

export function instantiate(goal: Goal, rule: DraftRule, input: Binding): Goal {
  const values = rule.vars.map(v => v.type === 'tri' ? literal(input[v.id] as Tri) : nat(input[v.id]));
  function replace([op, ...args]: Term): Term {
    if (op === 'x') return values[args[0] as number];
    return [op, ...args.map(x => Array.isArray(x) ? replace(x) : x)];
  }
  return { ...goal, kind: 'example', domains: [], draft: replace(goal.draft), target: replace(goal.target) };
}

/** A parity check is a separate goal about the draft alone. */
export function draftSample(rule: DraftRule, input: Binding): Goal {
  const sample = instantiate({ kind: 'all', domains: [], mode: 3, draft: draftTerm(rule),
    target: literal(evalRule(rule, input).conclusion) }, rule, input);
  return { ...sample, kind: 'all' };
}

function renderTerm([op, ...args]: Term, names: ProofVariable[]): string {
  if (op === 'x') return names[args[0] as number].name;
  if (op === 'nat') return String(args[0]);
  if (op === 'bundle' || op === 'text') throw new Error('桥接检查只使用封闭的内核数据格式。');
  const fn = op === 'model' ? `SizhiModel.m${args.shift()}` : `SizhiProof.${op}`;
  return args.length ? `(${fn} ${args.map(t => renderTerm(t as Term, names)).join(' ')})` : fn;
}

function leanBinders(rule: DraftRule, names: ProofVariable[]) {
  return rule.vars.map((v, i) => `(${names[i].name} : ${v.type === 'tri' ? 'FactStatus' : 'Nat'})`).join(' ');
}

export function leanTemplate(rule: DraftRule): string {
  const names = proofVariables(rule);
  return `def draft ${leanBinders(rule, names)} : FactStatus :=\n  ${renderTerm(draftTerm(rule), names)}`;
}

export function proposition(goal: Goal, names: ProofVariable[]): string {
  if (goal.domains.length !== names.length) throw new Error('证明变量与量词数量不同。');
  const body = `SizhiProof.${goal.kind === 'all' ? 'Agrees' : 'Differs'} ${goal.mode} ${renderTerm(goal.draft, names)} ${renderTerm(goal.target, names)}`;
  const binders = goal.domains.map((d, i) => `(${names[i].name} : ${d === 'tri' ? 'FactStatus' : d === 'int' ? 'Int' : d === 'bool' ? 'Bool' : d === 'string' ? 'String' : 'Nat'})`);
  return binders.length ? `∀ ${binders.join(' ')}, ${body}` : body;
}
