import type { DraftRule, VarValue } from '../ir/types.ts';
import { blockingClause, buildZ3SolveRequest, smtIntToTri, type SmtTerm, type Z3SolveRequest, type Z3SolveResult } from './smt-term.ts';
import type { Binding } from '../ir/types.ts';

export type SolveFn = (req: Z3SolveRequest) => Promise<Z3SolveResult>;

export interface GenerateOptions {
  target: 'draft-yes' | 'draft-no';
  count: number;
  shouldCancel?: () => boolean;
  extraConstraints?: SmtTerm[];
  numericBounds?: Record<string, { lo: number; hi: number }>;
}

export async function generateZ3Bindings(rule: DraftRule, solve: SolveFn, opts: GenerateOptions): Promise<{ bindings: Binding[]; exhausted: boolean }> {
  const extra: SmtTerm[] = [...(opts.extraConstraints || [])];
  const out: Binding[] = [];
  let exhausted = false;
  for (let i = 0; i < opts.count; i += 1) {
    if (opts.shouldCancel?.()) break;
    const req = buildZ3SolveRequest(rule, extra, opts.target);
    if (opts.numericBounds) {
      req.vars = req.vars.map((v) => {
        if (v.sort !== 'int' || !opts.numericBounds?.[v.name]) return v;
        const b = opts.numericBounds[v.name];
        return { ...v, lo: b.lo, hi: b.hi };
      });
    }
    let res: Z3SolveResult;
    try { res = await solve(req); }
    catch (error) {
      if (opts.shouldCancel?.()) break;
      throw error;
    }
    if (opts.shouldCancel?.()) break;
    if (res.status === 'unsat') {
      exhausted = true;
      break;
    }
    if (res.status === 'unknown') break;
    const b: Binding = {};
    for (const v of rule.vars) {
      const raw = res.values[v.id];
      if (raw === undefined) throw new Error(`Z3 返回缺少变量 ${v.id}`);
      const val: VarValue = v.type === 'tri' ? smtIntToTri(raw) : Math.round(raw);
      b[v.id] = val;
    }
    out.push(b);
    extra.push(blockingClause(rule.vars.map((v) => v.id), Object.fromEntries(rule.vars.map((v) => [v.id, v.type === 'tri' ? (b[v.id] === 'negated' ? 0 : b[v.id] === 'undetermined' ? 1 : 2) : (b[v.id] as number)]))));
  }
  return { bindings: out, exhausted };
}
