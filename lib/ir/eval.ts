import type { Binding, DraftRule, Expr, RuleOutcome, Tri, VarValue } from './types.ts';

export const TRI_ORDER: readonly Tri[] = ['established', 'undetermined', 'negated'];

export function isTri(v: unknown): v is Tri {
  return v === 'established' || v === 'negated' || v === 'undetermined';
}

export function notTri(a: Tri): Tri {
  if (a === 'established') return 'negated';
  if (a === 'negated') return 'established';
  return 'undetermined';
}

export function andTri(args: readonly Tri[]): Tri {
  if (args.some((t) => t === 'negated')) return 'negated';
  if (args.every((t) => t === 'established')) return 'established';
  return 'undetermined';
}

export function orTri(args: readonly Tri[]): Tri {
  if (args.some((t) => t === 'established')) return 'established';
  if (args.every((t) => t === 'negated')) return 'negated';
  return 'undetermined';
}

export function impliesTri(a: Tri, b: Tri): Tri {
  return orTri([notTri(a), b]);
}

function toTri(val: VarValue | undefined): Tri {
  if (val === undefined) return 'undetermined';
  if (isTri(val)) return val;
  if (val === 1) return 'established';
  if (val === 0) return 'negated';
  return 'undetermined';
}

function toNumber(val: VarValue | undefined): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return null;
}

export function evalExpr(expr: Expr, binding: Binding): Tri {
  switch (expr.kind) {
    case 'const':
      return expr.value;
    case 'int':
      return expr.value === 0 ? 'negated' : 'established';
    case 'var':
      return toTri(binding[expr.name]);
    case 'not':
      return notTri(evalExpr(expr.arg, binding));
    case 'and':
      return andTri(expr.args.map((e) => evalExpr(e, binding)));
    case 'or':
      return orTri(expr.args.map((e) => evalExpr(e, binding)));
    case 'implies':
      return impliesTri(evalExpr(expr.left, binding), evalExpr(expr.right, binding));
    case 'cmp': {
      const left = toNumber(evalNumberish(expr.left, binding));
      const right = toNumber(evalNumberish(expr.right, binding));
      if (left === null || right === null) return 'undetermined';
      switch (expr.op) {
        case '<=':
          return left <= right ? 'established' : 'negated';
        case '<':
          return left < right ? 'established' : 'negated';
        case '>=':
          return left >= right ? 'established' : 'negated';
        case '>':
          return left > right ? 'established' : 'negated';
        case '==':
          return left === right ? 'established' : 'negated';
      }
    }
  }
}

function evalNumberish(expr: Expr, binding: Binding): VarValue | undefined {
  if (expr.kind === 'int') return expr.value;
  if (expr.kind === 'var') return binding[expr.name];
  if (expr.kind === 'const') return expr.value;
  return undefined;
}

export function hasBranches(rule: DraftRule): rule is DraftRule & { else: Tri; exception: Tri } {
  if (rule.else === undefined && rule.exception === undefined) return false;
  if (!isTri(rule.else) || !isTri(rule.exception)) throw new Error('三分支草案需要同时指定合法的 else 与 exception 结果。');
  return true;
}

/** Unknown selects neither branch. Only a common answer survives both possibilities. */
function choose(condition: Tri, yes: Tri, no: Tri): Tri {
  if (condition === 'established') return yes;
  if (condition === 'negated') return no;
  return yes === no ? yes : 'undetermined';
}

export function evalRule(rule: DraftRule, binding: Binding): RuleOutcome {
  const whenOk = andTri(rule.when.map((e) => evalExpr(e, binding)));
  const unlessOk = rule.unless.length === 0 ? 'negated' : orTri(rule.unless.map((e) => evalExpr(e, binding)));
  if (hasBranches(rule)) {
    const ordinary = choose(whenOk, rule.then, rule.else);
    return {
      applies: andTri([whenOk, notTri(unlessOk)]),
      conclusion: choose(unlessOk, rule.exception, ordinary),
    };
  }
  // Version 1 preserved unknowns even when changing the condition could not change the output.
  if (whenOk === 'negated') {
    return { applies: 'negated', conclusion: 'negated' };
  }
  if (unlessOk === 'established') {
    return { applies: 'negated', conclusion: 'negated' };
  }
  if (whenOk === 'established' && unlessOk === 'negated') {
    return { applies: 'established', conclusion: rule.then };
  }
  return { applies: 'undetermined', conclusion: 'undetermined' };
}

export function evaluateDraftConclusion(rule: DraftRule, binding: Binding): Tri {
  return evalRule(rule, binding).conclusion;
}
