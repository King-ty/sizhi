import type { CompareOp, DraftRule, Expr, Tri } from '../ir/types.ts';

// Tri values encoded as integers: 0 = negated, 1 = undetermined, 2 = established.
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
  return { k: 'if', c: { k: 'cmp', op: '==', a, b: { k: 'int', v: 0 } }, t: { k: 'int', v: 2 }, f: { k: 'if', c: { k: 'cmp', op: '==', a, b: { k: 'int', v: 2 } }, t: { k: 'int', v: 0 }, f: { k: 'int', v: 1 } } };
}

export function smtAndTri(ts: readonly SmtTerm[]): SmtTerm {
  if (ts.length === 0) return { k: 'int', v: 2 };
  const anyZero: SmtTerm = { k: 'or', as: ts.map((t) => ({ k: 'cmp', op: '==', a: t, b: { k: 'int', v: 0 } })) };
  const allTwo: SmtTerm = { k: 'and', as: ts.map((t) => ({ k: 'cmp', op: '==', a: t, b: { k: 'int', v: 2 } })) };
  return { k: 'if', c: anyZero, t: { k: 'int', v: 0 }, f: { k: 'if', c: allTwo, t: { k: 'int', v: 2 }, f: { k: 'int', v: 1 } } };
}

export function smtOrTri(ts: readonly SmtTerm[]): SmtTerm {
  if (ts.length === 0) return { k: 'int', v: 0 };
  const anyTwo: SmtTerm = { k: 'or', as: ts.map((t) => ({ k: 'cmp', op: '==', a: t, b: { k: 'int', v: 2 } })) };
  const allZero: SmtTerm = { k: 'and', as: ts.map((t) => ({ k: 'cmp', op: '==', a: t, b: { k: 'int', v: 0 } })) };
  return { k: 'if', c: anyTwo, t: { k: 'int', v: 2 }, f: { k: 'if', c: allZero, t: { k: 'int', v: 0 }, f: { k: 'int', v: 1 } } };
}

export function isTriExpr(expr: Expr, ruleVars: DraftRule['vars']): boolean {
  switch (expr.kind) {
    case 'const':
    case 'not':
    case 'and':
    case 'or':
    case 'implies':
    case 'cmp':
      return true;
    case 'var':
      return ruleVars.find((v) => v.id === expr.name)?.type === 'tri';
    case 'int':
      return false;
  }
}

export function encodeExpr(expr: Expr, rule: DraftRule): SmtTerm {
  switch (expr.kind) {
    case 'const':
      return { k: 'int', v: triToSmtInt(expr.value) };
    case 'int':
      return { k: 'int', v: expr.value };
    case 'var': {
      const v = rule.vars.find((x) => x.id === expr.name);
      if (!v) throw new Error(`IR 引用了未声明变量：${expr.name}`);
      return { k: 'numVar', name: expr.name };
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
      return { k: 'if', c: { k: 'cmp', op: expr.op, a: encodeExpr(expr.left, rule), b: encodeExpr(expr.right, rule) }, t: { k: 'int', v: 2 }, f: { k: 'int', v: 0 } };
  }
}

export function draftConclusionTerm(rule: DraftRule): SmtTerm {
  const whenOk = smtAndTri(rule.when.map((e) => encodeExpr(e, rule)));
  const unlessOk = rule.unless.length === 0 ? { k: 'int', v: 0 } : smtOrTri(rule.unless.map((e) => encodeExpr(e, rule)));
  const thenVal = triToSmtInt(rule.then);
  const clearFire = { k: 'and', as: [{ k: 'cmp', op: '==', a: whenOk, b: { k: 'int', v: 2 } }, { k: 'cmp', op: '==', a: unlessOk, b: { k: 'int', v: 0 } }] };
  return {
    k: 'if',
    c: { k: 'cmp', op: '==', a: whenOk, b: { k: 'int', v: 0 } },
    t: { k: 'int', v: 0 },
    f: {
      k: 'if',
      c: { k: 'cmp', op: '==', a: unlessOk, b: { k: 'int', v: 2 } },
      t: { k: 'int', v: 0 },
      f: {
        k: 'if',
        c: clearFire,
        t: { k: 'int', v: thenVal },
        f: { k: 'int', v: 1 },
      },
    },
  };
}

export function domainAssertions(vars: readonly Z3VarDecl[]): SmtTerm[] {
  const out: SmtTerm[] = [];
  for (const v of vars) {
    const a: SmtTerm = { k: 'cmp', op: '>=', a: { k: 'numVar', name: v.name }, b: { k: 'int', v: v.lo ?? 0 } };
    const b: SmtTerm = { k: 'cmp', op: '<=', a: { k: 'numVar', name: v.name }, b: { k: 'int', v: v.hi ?? 2 } };
    out.push(a, b);
  }
  return out;
}

export function buildZ3SolveRequest(rule: DraftRule, extraAssertions: readonly SmtTerm[], target: 'draft-yes' | 'draft-no'): Z3SolveRequest {
  const vars: Z3VarDecl[] = rule.vars.map((v) =>
    v.type === 'tri'
      ? { name: v.id, sort: 'tri', lo: 0, hi: 2 }
      : { name: v.id, sort: 'int', lo: 0, hi: 1000 },
  );
  const targetTerm = draftConclusionTerm(rule);
  const goal: SmtTerm = { k: 'cmp', op: '==', a: targetTerm, b: { k: 'int', v: target === 'draft-yes' ? 2 : 0 } };
  return { vars, assertions: [...domainAssertions(vars), goal, ...extraAssertions] };
}

export function blockingClause(names: readonly string[], values: Record<string, number>): SmtTerm {
  const eqs: SmtTerm[] = names.map((n) => ({ k: 'cmp', op: '==', a: { k: 'numVar', name: n }, b: { k: 'int', v: values[n] } }));
  return { k: 'not', a: { k: 'and', as: eqs } };
}
