import { hasBranches } from '../ir/eval.ts';
import type { CompareOp, DraftRule, Expr, Tri } from '../ir/types.ts';

// Tri values encoded as SMT integers: 0 = negated, 1 = undetermined, 2 = established.
export type SmtTerm =
  | { k: 'int'; v: number }
  | { k: 'numVar'; name: string }
  | { k: 'not'; a: SmtTerm }
  | { k: 'and'; as: SmtTerm[] }
  | { k: 'or'; as: SmtTerm[] }
  | { k: 'cmp'; op: CompareOp; a: SmtTerm; b: SmtTerm }
  | { k: 'if'; c: SmtTerm; t: SmtTerm; f: SmtTerm };

export interface Z3VarDecl {
  name: string;
  sort: 'tri' | 'int';
  lo?: number;
  hi?: number;
}

export interface Z3SolveRequest {
  vars: Z3VarDecl[];
  assertions: SmtTerm[];
}

export type Z3SolveResult =
  | { status: 'sat'; values: Record<string, number> }
  | { status: 'unsat' }
  | { status: 'unknown'; reason?: string };

function intT(v: number): SmtTerm {
  return { k: 'int', v };
}

function numVarT(name: string): SmtTerm {
  return { k: 'numVar', name };
}

function cmpT(op: CompareOp, a: SmtTerm, b: SmtTerm): SmtTerm {
  return { k: 'cmp', op, a, b };
}

function ifT(c: SmtTerm, t: SmtTerm, f: SmtTerm): SmtTerm {
  return { k: 'if', c, t, f };
}

function andBoolT(as: SmtTerm[]): SmtTerm {
  return { k: 'and', as };
}

function orBoolT(as: SmtTerm[]): SmtTerm {
  return { k: 'or', as };
}

export function triToSmtInt(t: Tri): number {
  if (t === 'negated') return 0;
  if (t === 'undetermined') return 1;
  return 2;
}

export function smtIntToTri(n: number): Tri {
  if (n === 0) return 'negated';
  if (n === 1) return 'undetermined';
  if (n === 2) return 'established';
  throw new Error(`非法三值编码整数：${n}`);
}

export function smtNotTri(a: SmtTerm): SmtTerm {
  return ifT(cmpT('==', a, intT(0)), intT(2), ifT(cmpT('==', a, intT(2)), intT(0), intT(1)));
}

export function smtAndTri(ts: readonly SmtTerm[]): SmtTerm {
  if (ts.length === 0) return intT(2);
  const anyZero = orBoolT(ts.map((t) => cmpT('==', t, intT(0))));
  const allTwo = andBoolT(ts.map((t) => cmpT('==', t, intT(2))));
  return ifT(anyZero, intT(0), ifT(allTwo, intT(2), intT(1)));
}

export function smtOrTri(ts: readonly SmtTerm[]): SmtTerm {
  if (ts.length === 0) return intT(0);
  const anyTwo = orBoolT(ts.map((t) => cmpT('==', t, intT(2))));
  const allZero = andBoolT(ts.map((t) => cmpT('==', t, intT(0))));
  return ifT(anyTwo, intT(2), ifT(allZero, intT(0), intT(1)));
}

export function encodeExpr(expr: Expr, rule: DraftRule): SmtTerm {
  switch (expr.kind) {
    case 'const':
      return intT(triToSmtInt(expr.value));
    case 'int':
      return intT(expr.value);
    case 'var': {
      const v = rule.vars.find((x) => x.id === expr.name);
      if (!v) throw new Error(`IR 引用了未声明变量：${expr.name}`);
      return numVarT(expr.name);
    }
    case 'not':
      return smtNotTri(encodeExpr(expr.arg, rule));
    case 'and':
      return smtAndTri(expr.args.map((e) => encodeExpr(e, rule)));
    case 'or':
      return smtOrTri(expr.args.map((e) => encodeExpr(e, rule)));
    case 'implies':
      return smtOrTri([smtNotTri(encodeExpr(expr.left, rule)), encodeExpr(expr.right, rule)]);
    case 'cmp':
      return ifT(cmpT(expr.op, encodeExpr(expr.left, rule), encodeExpr(expr.right, rule)), intT(2), intT(0));
  }
}

function chooseTri(condition: SmtTerm, yes: SmtTerm, no: SmtTerm): SmtTerm {
  return ifT(cmpT('==', condition, intT(2)), yes,
    ifT(cmpT('==', condition, intT(0)), no, ifT(cmpT('==', yes, no), yes, intT(1))));
}

export function draftConclusionTerm(rule: DraftRule): SmtTerm {
  const whenOk = smtAndTri(rule.when.map((e) => encodeExpr(e, rule)));
  const unlessOk = rule.unless.length === 0 ? intT(0) : smtOrTri(rule.unless.map((e) => encodeExpr(e, rule)));
  if (hasBranches(rule)) {
    const ordinary = chooseTri(whenOk, intT(triToSmtInt(rule.then)), intT(triToSmtInt(rule.else)));
    return chooseTri(unlessOk, intT(triToSmtInt(rule.exception)), ordinary);
  }
  const clearFire = andBoolT([
    cmpT('==', whenOk, intT(2)),
    cmpT('==', unlessOk, intT(0)),
  ]);
  return ifT(
    cmpT('==', whenOk, intT(0)),
    intT(0),
    ifT(
      cmpT('==', unlessOk, intT(2)),
      intT(0),
      ifT(clearFire, intT(triToSmtInt(rule.then)), intT(1)),
    ),
  );
}

export function domainAssertions(vars: readonly Z3VarDecl[]): SmtTerm[] {
  const out: SmtTerm[] = [];
  for (const v of vars) {
    out.push(cmpT('>=', numVarT(v.name), intT(v.lo ?? 0)));
    out.push(cmpT('<=', numVarT(v.name), intT(v.hi ?? 2)));
  }
  return out;
}

export const z3Targets = {
  'draft-any': '不限草案结论',
  'draft-yes': '草案结论成立',
  'draft-no': '草案结论不成立',
  'draft-unknown': '草案结论未确定',
} as const;
export type Z3Target = keyof typeof z3Targets;

export function buildZ3SolveRequest(
  rule: DraftRule, extraAssertions: readonly SmtTerm[], target: Z3Target,
  bounds?: Record<string, { lo: number; hi: number }>,
): Z3SolveRequest {
  const vars: Z3VarDecl[] = rule.vars.map((v) =>
    v.type === 'tri'
      ? { name: v.id, sort: 'tri', lo: 0, hi: 2 }
      : { name: v.id, sort: 'int', lo: bounds?.[v.id]?.lo ?? 0, hi: bounds?.[v.id]?.hi ?? 1000 },
  );
  for (const v of vars) {
    if (!Number.isSafeInteger(v.lo) || !Number.isSafeInteger(v.hi) || v.lo! > v.hi!) throw new Error('数值上下限需要按大小填写安全整数。');
  }
  const goal = target === 'draft-any' ? [] : [cmpT('==', draftConclusionTerm(rule),
    intT(target === 'draft-yes' ? 2 : target === 'draft-unknown' ? 1 : 0))];
  return { vars, assertions: [...domainAssertions(vars), ...goal, ...extraAssertions] };
}

export function blockingClause(names: readonly string[], values: Record<string, number>): SmtTerm {
  const eqs: SmtTerm[] = names.map((n) => cmpT('==', numVarT(n), intT(values[n])));
  return { k: 'not', a: andBoolT(eqs) };
}

function smtIntLit(v: number): string {
  if (!Number.isInteger(v)) throw new Error(`SMT 整数常量必须是整数：${v}`);
  return v < 0 ? `(- ${-v})` : String(v);
}

export function smtTermToSmtLib(t: SmtTerm, rename: (name: string) => string = (n) => n): string {
  // Three-valued encodings test the same subterm for both 0 and 2.
  // Give each repeated expression one local binding instead of doubling at every level.
  const seen = new Set<SmtTerm>();
  const shared = new Set<SmtTerm>();
  const symbols = new Map<string, string>();
  function scan(term: SmtTerm) {
    if (term.k === 'int') return;
    if (term.k === 'numVar') { symbols.set(term.name, rename(term.name)); return; }
    if (seen.has(term)) { shared.add(term); return; }
    seen.add(term);
    switch (term.k) {
      case 'and': case 'or': term.as.forEach(scan); break;
      case 'cmp': scan(term.a); scan(term.b); break;
      case 'if': scan(term.c); scan(term.t); scan(term.f); break;
      case 'not': scan(term.a); break;
    }
  }
  scan(t);
  const taken = new Set(symbols.values());
  const locals = new Map<SmtTerm, string>();
  const bindings: string[] = [];
  let serial = 0;
  function emit(term: SmtTerm): string {
    const prior = locals.get(term);
    if (prior) return prior;
    const text = render(term);
    if (!shared.has(term)) return text;
    let name: string;
    do { name = `local${++serial}`; } while (taken.has(name));
    bindings.push(`(let ((${name} ${text})) `);
    locals.set(term, name);
    return name;
  }
  function render(t: SmtTerm): string {
    switch (t.k) {
      case 'int':
        return smtIntLit(t.v);
      case 'numVar':
        return symbols.get(t.name)!;
      case 'not':
        return `(not ${emit(t.a)})`;
      case 'and':
        if (t.as.length === 0) return 'true';
        if (t.as.length === 1) return emit(t.as[0]);
        return `(and ${t.as.map((x) => emit(x)).join(' ')})`;
      case 'or':
        if (t.as.length === 0) return 'false';
        if (t.as.length === 1) return emit(t.as[0]);
        return `(or ${t.as.map((x) => emit(x)).join(' ')})`;
      case 'cmp': {
        const opMap: Record<CompareOp, string> = { '==': '=', '<': '<', '<=': '<=', '>': '>', '>=': '>=' };
        return `(${opMap[t.op]} ${emit(t.a)} ${emit(t.b)})`;
      }
      case 'if':
        return `(ite ${emit(t.c)} ${emit(t.t)} ${emit(t.f)})`;
    }
  }
  const result = emit(t);
  return bindings.join('') + result + ')'.repeat(bindings.length);
}

export function buildZ3SmtLibScript(req: Z3SolveRequest): { script: string; smtNames: string[] } {
  const indexByName = new Map<string, number>();
  req.vars.forEach((v, i) => {
    if (indexByName.has(v.name)) throw new Error(`Z3 变量重名：${v.name}`);
    indexByName.set(v.name, i);
  });
  const smtNames = req.vars.map((_, i) => `x${i}`);
  const rename = (name: string): string => {
    const idx = indexByName.get(name);
    if (idx === undefined) throw new Error(`SMT 项引用了未声明变量：${name}`);
    return smtNames[idx];
  };
  const lines: string[] = [];
  req.vars.forEach((v, i) => {
    lines.push(`(declare-const ${smtNames[i]} Int)`);
    const lo = v.lo ?? (v.sort === 'tri' ? 0 : 0);
    const hi = v.hi ?? (v.sort === 'tri' ? 2 : 1000);
    lines.push(`(assert (and (>= ${smtNames[i]} ${smtIntLit(lo)}) (<= ${smtNames[i]} ${smtIntLit(hi)})))`);
  });
  for (const a of req.assertions) {
    lines.push(`(assert ${smtTermToSmtLib(a, rename)})`);
  }
  return { script: lines.join('\n'), smtNames };
}

export function remapSmtValues(
  rawValues: Record<string, number>,
  smtNames: readonly string[],
  vars: readonly Z3VarDecl[],
): Record<string, number> {
  const out: Record<string, number> = {};
  for (let i = 0; i < vars.length; i += 1) {
    const raw = rawValues[smtNames[i]];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new Error(`Z3 返回缺少变量 ${vars[i].name} 的取值`);
    }
    out[vars[i].name] = raw;
  }
  return out;
}
