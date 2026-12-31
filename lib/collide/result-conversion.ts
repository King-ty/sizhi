import type { JsonValue, ResultSpec } from '../bridge/types.ts';
import { andTri, evalExpr, isTri, notTri, orTri } from '../ir/eval.ts';
import { unitToZh } from '../ir/print.ts';
import type { Binding, CompareOp, Tri, UnitTag, VarDecl } from '../ir/types.ts';

export type ResultPath = (string | number)[];
export type ResultExtract =
  | { kind: 'unset' }
  | { kind: 'direct' }
  | { kind: 'index'; index: number }
  | { kind: 'field'; field: string }
  | { kind: 'path'; path: ResultPath }
  | { kind: 'compare'; path: ResultPath; varId: string; op: CompareOp; unit: UnitTag }
  | { kind: 'not'; arg: ResultExtract }
  | { kind: 'and' | 'or'; args: ResultExtract[] };

import { unitChoices } from '../ir/validate.ts';
export { unitChoices };
export const operators: CompareOp[] = ['<=', '<', '==', '>=', '>'];
type Choice = { path: ResultPath; listPositions: number[]; spec: ResultSpec; numeric: boolean };
const numeric = (s: ResultSpec) => ['nat', 'int', 'option-int'].includes(s.kind);
const logic = (s: ResultSpec) => ['tri', 'bool'].includes(s.kind);
const tri: ResultSpec = { kind: 'tri', typeLabel: 'FactStatus' };
const maxDepth = 24;

export function resultPath(extract: ResultExtract): ResultPath {
  if (extract.kind === 'index') return [extract.index];
  if (extract.kind === 'field') return [extract.field];
  if (extract.kind === 'path' || extract.kind === 'compare') return extract.path;
  return [];
}

export function displayPath(path: ResultPath) {
  return '返回值' + path.map(p => typeof p === 'number' ? `[${p}]` : `.${p}`).join('');
}

function member(s: ResultSpec, name: string): ResultSpec | undefined {
  if (s.members && Object.hasOwn(s.members, name)) return s.members[name];
  if (s.triFields?.includes(name) || s.triField === name) return tri;
  return undefined;
}

export function resultChoices(spec: ResultSpec): Choice[] {
  const choices: Choice[] = [];
  function visit(s: ResultSpec | undefined, path: ResultPath, positions: number[], depth: number) {
    if (!s || depth > maxDepth) return;
    if (logic(s) || numeric(s)) choices.push({ path, listPositions: positions, spec: s, numeric: numeric(s) });
    if (s.kind === 'option') visit(s.item, path, positions, depth + 1);
    if (s.kind === 'list') visit(s.element, [...path, 0], [...positions, path.length], depth + 1);
    if (s.kind === 'tuple' || s.kind === 'tuple-tri') {
      const items = s.items ?? (s.kind === 'tuple-tri' ? [tri, tri] : []);
      items.forEach((item, i) => visit(item, [...path, i], positions, depth + 1));
    }
    if (s.kind === 'struct') {
      const names = new Set([...(s.fields ?? []), ...Object.keys(s.members ?? {}), ...(s.triFields ?? [])]);
      if (s.triField) names.add(s.triField);
      for (const name of names) visit(member(s, name), [...path, name], positions, depth + 1);
    }
  }
  visit(spec, [], [], 0);
  return choices;
}

function descend(s: ResultSpec, key: string | number): ResultSpec | undefined {
  if (typeof key === 'string') return s.kind === 'struct' ? member(s, key) : undefined;
  if (!Number.isSafeInteger(key) || key < 0) return;
  if (s.kind === 'list') return s.element;
  if (s.kind === 'tuple-tri' && !s.items && key < 2) return tri;
  if (s.kind === 'tuple' || s.kind === 'tuple-tri') return s.items?.[key];
  return undefined;
}

function resolveType(root: ResultSpec, path: ResultPath): ResultSpec | undefined {
  let current: ResultSpec | undefined = root;
  for (const key of path) {
    while (current?.kind === 'option') current = current.item;
    if (!current) return;
    current = descend(current, key);
  }
  while (current?.kind === 'option') current = current.item;
  return current;
}

export function validateConversion(root: ResultSpec, extract: ResultExtract, vars: readonly VarDecl[]): string | null {
  let size = 0;
  function check(e: ResultExtract, depth: number): string | null {
    if (!e || typeof e !== 'object' || e.kind === 'unset') return '请先选择返回值中的判断对象和取值方式。';
    if (depth > maxDepth || ++size > 256) return '转换表达式过大，请简化条件。';
    if (e.kind === 'not') return check(e.arg, depth + 1);
    if (e.kind === 'and' || e.kind === 'or') {
      if (!Array.isArray(e.args) || e.args.length < 2) return '组合判断至少需要两个条件。';
      for (const arg of e.args) {
        const error = check(arg, depth + 1);
        if (error) return error;
      }
      return null;
    }
    if (!['direct', 'field', 'index', 'path', 'compare'].includes(e.kind)) return '未知的返回值转换方式。';
    if (e.kind === 'index' && !Number.isSafeInteger(e.index)) return '数组下标必须为非负整数。';
    if (e.kind === 'field' && typeof e.field !== 'string') return '结构体字段名必须为字符串。';
    const path = resultPath(e);
    if (!Array.isArray(path) || path.length > maxDepth
      || path.some(k => typeof k !== 'string' && !Number.isSafeInteger(k))) return '请提供有效的字段名或非负整数下标。';
    const s = resolveType(root, path);
    if (!s) return `${displayPath(path)} 路径与返回类型不符，请检查字段或下标。`;
    if (e.kind !== 'compare') return logic(s) ? null : '需选取三值、布尔字段，或为数值设置比较条件。';
    if (!numeric(s)) return '数值比较需要整数类型的返回项。';
    if (!operators.includes(e.op)) return '请指定有效比较方向。';
    const variable = vars.find(v => v.id === e.varId && v.type === 'int');
    if (!variable) return '请在草案中添加数值变量，再选择要比较的变量。';
    if (!unitChoices.includes(e.unit) || (variable.unit ?? 'none') !== e.unit
      || (s.unit && s.unit !== 'none' && s.unit !== e.unit)) return '比较变量与返回项单位不同，请统一单位后重试。';
    return null;
  }
  return check(extract, 0);
}

/** null means extraction failed. Only explicit option absence / unknown input produces a real unknown. */
export function extractModelConclusion(
  result: JsonValue, extract: ResultExtract, input: Binding = {}, root?: ResultSpec,
): Tri | null {
  if (extract.kind === 'unset') return null;
  if (extract.kind === 'not') {
    const inner = extractModelConclusion(result, extract.arg, input, root);
    return inner === null ? null : notTri(inner);
  }
  if (extract.kind === 'and' || extract.kind === 'or') {
    if (extract.args.length < 2) return null;
    const values: Tri[] = [];
    for (const arg of extract.args) {
      const value = extractModelConclusion(result, arg, input, root);
      if (value === null) return null;
      values.push(value);
    }
    return extract.kind === 'and' ? andTri(values) : orTri(values);
  }
  let target = result, type = root;
  for (const key of resultPath(extract)) {
    if (type?.kind === 'option' && target === null) return 'undetermined';
    while (type?.kind === 'option') type = type.item;
    if (typeof key === 'number') {
      if (!Array.isArray(target) || !Number.isSafeInteger(key) || key < 0 || key >= target.length) return null;
      target = target[key];
    } else {
      if (!target || typeof target !== 'object' || Array.isArray(target) || !Object.hasOwn(target, key)) return null;
      target = target[key];
    }
    if (type) type = descend(type, key);
  }
  if (target === null && (type?.kind === 'option' || type?.kind === 'option-int')) return 'undetermined';
  while (type?.kind === 'option') type = type.item;
  if (extract.kind === 'compare') {
    if (typeof target !== 'number' || !Number.isSafeInteger(target)
      || ((type?.kind === 'nat' || type?.kind === 'option-int') && target < 0)) return null;
    const v = input[extract.varId];
    if (v === 'undetermined' || v === undefined) return 'undetermined';
    if (!Number.isSafeInteger(v)) return null;
    return evalExpr({ kind: 'cmp', op: extract.op, left: { kind: 'var', name: extract.varId },
      right: { kind: 'int', value: target } }, input);
  }
  if (isTri(target) && (!type || type.kind === 'tri')) return target;
  if (typeof target === 'boolean' && (!type || type.kind === 'bool')) return target ? 'established' : 'negated';
  return null;
}

export function describeConversion(e: ResultExtract, vars: readonly VarDecl[]): string {
  if (e.kind === 'not') return `非（${describeConversion(e.arg, vars)}）`;
  if (e.kind === 'and' || e.kind === 'or') return `（${e.args.map(a => describeConversion(a, vars)).join(e.kind === 'and' ? ' 且 ' : ' 或 ')}）`;
  const name = displayPath(resultPath(e));
  return e.kind === 'compare'
    ? `${vars.find(v => v.id === e.varId)?.label || e.varId} ${e.op} ${name}（${unitToZh(e.unit) || '无量纲'}）` : name;
}
