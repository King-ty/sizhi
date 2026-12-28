import { projectConditions } from './condition-graph.ts';
import { isTri } from './eval.ts';
import type { DraftRule, Expr, UnitTag } from './types.ts';

// Compare against the already bounded IR. Never serialize a repeatedly referenced opaque payload.
function sameTree(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k)
    && sameTree((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

export const unitChoices: UnitTag[] = ['none', 'year', 'month', 'day', 'workday', 'hour', 'yuan', 'fen'];

/** Preserve an imported draft for editing, but don't silently coerce unknown references or incompatible units. */
export function draftIssue(rule: DraftRule): string | null {
  if (!rule || !Array.isArray(rule.vars) || !Array.isArray(rule.when) || !Array.isArray(rule.unless)
    || !isTri(rule.then)) return '草案需要变量、适用条件、例外条件与三值结论。';
  if ((rule.else !== undefined || rule.exception !== undefined) && (!isTri(rule.else) || !isTri(rule.exception))) {
    return '三分支草案需要同时指定合法的 else 与 exception 结果。';
  }
  const vars = new Map<string, 'tri' | UnitTag>();
  for (const v of rule.vars) {
    if (!v || typeof v.id !== 'string' || !v.id.trim() || vars.has(v.id)
      || ['__proto__', 'constructor', 'prototype'].includes(v.id)) return '草案变量名无效或重复。';
    if ((v.type !== 'tri' && v.type !== 'int') || !unitChoices.includes(v.unit ?? 'none')
      || (v.type === 'tri' && v.unit && v.unit !== 'none')) return `变量 ${v.id} 的类型或单位不支持。`;
    vars.set(v.id, v.type === 'tri' ? 'tri' : v.unit ?? 'none');
  }
  let size = 0;
  function valid(e: Expr, depth: number): boolean {
    if (!e || depth > 64 || ++size > 4096) return false;
    const child = (c: Expr) => valid(c, depth + 1);
    switch (e.kind) {
      case 'const': return isTri(e.value);
      case 'var': return vars.get(e.name) === 'tri';
      case 'not': return child(e.arg);
      case 'and': case 'or': return Array.isArray(e.args) && e.args.length > 0 && e.args.every(child);
      case 'implies': return child(e.left) && child(e.right);
      case 'cmp': {
        const type = (x: Expr) => x?.kind === 'int' && Number.isSafeInteger(x.value)
          ? 'literal' : x?.kind === 'var' ? vars.get(x.name) : undefined;
        const a = type(e.left), b = type(e.right);
        return !!a && !!b && a !== 'tri' && b !== 'tri' && (a === 'literal' || b === 'literal' || a === b)
          && ['<=', '<', '==', '>=', '>'].includes(e.op);
      }
      default: return false;
    }
  }
  for (const side of ['when', 'unless'] as const) {
    const n = rule[side].findIndex(e => !valid(e, 1));
    if (n >= 0) return `${side}[${n}] 条件无效，请检查运算、变量类型、计量单位与整数范围。`;
  }
  if (rule.conditionGraph !== undefined) {
    try {
      const tree = projectConditions(rule.conditionGraph);
      if (!sameTree({ when: rule.when, unless: rule.unless }, tree)) return '条件图与适用、例外表达式不一致，请核对原始备份。';
    } catch (error) { return `条件图无效。${String(error)}`; }
  }
  return null;
}
