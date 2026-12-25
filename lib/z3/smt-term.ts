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

export function draftConclusionTerm(rule: DraftRule): SmtTerm {
  const whenOk = smtAndTri(rule.when.map((e) => encodeExpr(e, rule)));
  const unlessOk = rule.unless.length === 0 ? intT(0) : smtOrTri(rule.unless.map((e) => encodeExpr(e, rule)));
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

export function buildZ3SolveRequest(rule: DraftRule, extraAssertions: readonly SmtTerm[], target: 'draft-yes' | 'draft-no'): Z3SolveRequest {
  const vars: Z3VarDecl[] = rule.vars.map((v) =>
    v.type === 'tri'
      ? { name: v.id, sort: 'tri', lo: 0, hi: 2 }
      : { name: v.id, sort: 'int', lo: 0, hi: 1000 },
  );
  const goal = cmpT('==', draftConclusionTerm(rule), intT(target === 'draft-yes' ? 2 : 0));
  return { vars, assertions: [...domainAssertions(vars), goal, ...extraAssertions] };
}

export function blockingClause(names: readonly string[], values: Record<string, number>): SmtTerm {
  const eqs: SmtTerm[] = names.map((n) => cmpT('==', numVarT(n), intT(values[n])));
  return { k: 'not', a: andBoolT(eqs) };
}
