import { init } from 'z3-solver';
import type { Z3SolveRequest, Z3SolveResult, SmtTerm } from './smt-term.ts';

interface BoolLike {
  eq(other: unknown): BoolLike;
}

interface ArithLike {
  eq(other: unknown): BoolLike;
  lt(other: unknown): BoolLike;
  le(other: unknown): BoolLike;
  gt(other: unknown): BoolLike;
  ge(other: unknown): BoolLike;
}

interface IntFactoryLike {
  val(value: number | string): ArithLike;
  const(name: string): ArithLike;
}

interface Z3ContextLike {
  readonly Int: IntFactoryLike;
  And(...args: BoolLike[]): BoolLike;
  Or(...args: BoolLike[]): BoolLike;
  Not(a: BoolLike): BoolLike;
  If(c: BoolLike, t: ArithLike, f: ArithLike): ArithLike;
  Solver(): {
    add(...args: BoolLike[]): void;
    check(): Promise<string>;
    model(): { eval(a: ArithLike, completion?: boolean): { toString(): string } };
  };
}

let wasmBase = '';
let ctxPromise: Promise<Z3ContextLike> | null = null;

function getCtx(): Promise<Z3ContextLike> {
  if (!ctxPromise) {
    ctxPromise = (async () => {
      const initFn = init as unknown as (opts?: { locateFile?: (file: string) => string }) => Promise<{ Context: new (name: string) => Z3ContextLike }>;
      const base = wasmBase;
      const mod = await initFn({
        locateFile: (file: string) => (base ? `${base}${file}` : file),
      });
      return new mod.Context('z3worker');
    })();
  }
  return ctxPromise;
}

function buildBool(ctx: Z3ContextLike, t: SmtTerm): BoolLike {
  switch (t.k) {
    case 'not':
      return ctx.Not(buildBool(ctx, t.a));
    case 'and':
      return ctx.And(...t.as.map((x) => buildBool(ctx, x)));
    case 'or':
      return ctx.Or(...t.as.map((x) => buildBool(ctx, x)));
    case 'cmp': {
      const a = buildArith(ctx, t.a);
      const b = buildArith(ctx, t.b);
      switch (t.op) {
        case '==': return a.eq(b);
        case '<': return a.lt(b);
        case '<=': return a.le(b);
        case '>': return a.gt(b);
        case '>=': return a.ge(b);
      }
    }
    default:
      throw new Error(`非法布尔子项: ${t.k}`);
  }
}

function buildArith(ctx: Z3ContextLike, t: SmtTerm): ArithLike {
  switch (t.k) {
    case 'int':
      return ctx.Int.val(t.v);
    case 'numVar':
      return ctx.Int.const(t.name);
    case 'if':
      return ctx.If(buildBool(ctx, t.c), buildArith(ctx, t.t), buildArith(ctx, t.f));
    default:
      throw new Error(`非法算术子项: ${t.k}`);
  }
}

async function solveOnce(ctx: Z3ContextLike, req: Z3SolveRequest): Promise<Z3SolveResult> {
  const solver = ctx.Solver();
  for (const a of req.assertions) solver.add(buildBool(ctx, a));
  const r = await solver.check();
  if (r === 'unsat') return { status: 'unsat' };
  if (r !== 'sat') return { status: 'unknown', reason: r };
  const m = solver.model();
  const values: Record<string, number> = {};
  for (const v of req.vars) {
    values[v.name] = Number.parseInt(m.eval(ctx.Int.const(v.name), true).toString(), 10);
  }
  return { status: 'sat', values };
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data as { id: string; initBase?: string; request?: Z3SolveRequest };
  try {
    if (msg.initBase !== undefined) {
      wasmBase = msg.initBase;
      await getCtx();
      self.postMessage({ id: msg.id, initOk: true });
      return;
    }
    if (msg.request) {
      const ctx = await getCtx();
      const result = await solveOnce(ctx, msg.request);
      self.postMessage({ id: msg.id, result });
      return;
    }
    self.postMessage({ id: msg.id, error: '空请求' });
  } catch (err) {
    self.postMessage({ id: msg.id, error: String(err instanceof Error ? err.message : err) });
  }
};
