import type { JsonValue, ModelSpec, ParamFieldSpec } from '../bridge/types.ts';
import { bridgeGoal, proofSlot, ProofBudget, requireShape, Unsupported } from './bridge-proof.ts';
import { budget, type ProofHost, type Strategy } from '../proof/client.ts';
import { acquireKernel } from '../proof/session.ts';
import { proofDirectory, proofIndexPath, type ProofIndex } from '../proof/resources.ts';
import { group, literal, modes, nat, type Goal, type Term } from '../proof/terms.ts';
import { pendingDownload } from '../resources/network.ts';
import { isObj, parseTriValue } from './claim-value.ts';
import type { DependenceReport, SelfCheckRequest } from './types.ts';
import type { TriResult } from './verification-runs.ts';

export type ProofControl = { host: () => Promise<ProofHost>; access?: <T>(run: () => Promise<T>) => Promise<T>; signal?: AbortSignal; timeoutMs?: number };
export type Independence = {
  goal: Goal; strategy: Strategy | null; kernel: string; upstreamCommit: string;
  indexSha256: string; environmentSha256: string; models: { id: string; slot: number; signature: string }[];
};
export type Varying = DependenceReport['groups'];
export type Context = {
  req: SelfCheckRequest; computedConclusion: TriResult; specs: ReadonlyMap<string, ModelSpec>;
  actualResults: Record<string, JsonValue>; upstreamCommit: string;
};
type Result = { status: 'proved' | 'unproved' | 'unsupported' | 'fault' | 'budget'; proof?: Independence };
function tri(value: JsonValue) {
  const parsed = parseTriValue(value);
  requireShape(parsed === 'established' || parsed === 'negated' || parsed === 'undetermined');
  return literal(parsed);
}
function constant(p: ParamFieldSpec, value: JsonValue): Term {
  if (p.typeLabel === 'FactStatus') return tri(value);
  if (p.typeLabel === 'Bool' && typeof value === 'boolean') return [value ? 'boolYes' : 'boolNo'];
  if (p.typeLabel === 'Option Nat') return value === null ? ['missing'] : ['known', nat(value)];
  if (p.typeLabel === 'Nat') return nat(value);
  if (p.typeLabel === 'Int' && typeof value === 'number') return [value < 0 ? 'negative' : 'signed', nat(Math.abs(value))];
  throw new Unsupported();
}

function domain(p: ParamFieldSpec): Goal['domains'][number] {
  requireShape(!p.allowedNumbers?.length && !p.size);
  if (p.kind === 'int' && p.typeLabel === 'Nat') return 'nat';
  if (p.kind === 'int' && p.typeLabel === 'Int') return 'int';
  if (p.kind === 'bool' && p.typeLabel === 'Bool') return 'bool';
  throw new Unsupported();
}

/** Fixed leaves come from actual runs. Every varying occurrence must be
 * represented in the quantified expression. Never erase unsupported branches. */
function directGoal(ctx: Context, variables: Varying, index: ProofIndex) {
  const domains: Goal['domains'] = [];
  const used = new Map<string, Independence['models'][number]>();
  const visited = new Set<string>();
  const claims = new Map(ctx.req.claims.map(c => [c.id, c]));
  const location = (claim: string, i: number, path: (number|string)[]) => JSON.stringify([claim, i, path]);
  const changes = new Map<string, number>();
  const active = new Set<string>();
  requireShape(variables.length && variables.length <= 64);
  for (const [v, item] of variables.entries()) for (const ref of item.refs) {
    const key = location(ref.claimId, ref.argIndex, ref.path ?? []);
    requireShape(!changes.has(key));
    changes.set(key, v);
    active.add(ref.claimId);
  }
  function call(id: string): Term {
    const claim = claims.get(id);
    requireShape(claim);
    if (!active.has(id)) return tri(ctx.actualResults[id]);
    const model = ctx.specs.get(claim.modelId);
    requireShape(model && !claim.extract && model.params.length === claim.args.length);
    const bound = used.get(model.id) ?? proofSlot(model, ctx.upstreamCommit, index);
    const { slot } = bound;
    used.set(model.id, bound);
    // Only scalar declarations have a direct representation here. Composite
    // arguments must use the generated runner, including hidden proof fields.
    function argument(p: ParamFieldSpec, value: JsonValue, i: number): Term {
      if (!['tri', 'int', 'option-int', 'bool'].includes(p.kind)) throw new Unsupported();
      const key = location(id, i, []);
      const variable = changes.get(key);
      if (variable === undefined) return constant(p, value);
      const type = domain(p);
      requireShape(!domains[variable] || domains[variable] === type);
      requireShape(value === variables[variable].current);
      domains[variable] = type;
      visited.add(key);
      return ['x', variable];
    }
    const term: Term = ['model', slot, ...model.params.map((p,i) => argument(p, claim.args[i], i))];
    if (model.result.typeLabel === 'Bool' && model.result.kind === 'bool') return ['boolean', term];
    requireShape(model.result.typeLabel === 'FactStatus' && model.result.kind === 'tri');
    return term;
  }
  let left = 4096;
  function formula(raw: unknown, depth = 0): Term {
    requireShape(--left >= 0 && depth <= 64 && isObj(raw));
    const next = (child: unknown) => formula(child, depth + 1);
    if (raw.op === 'var' || raw.op === 'claim') {
      const id = raw.id ?? raw.claim;
      requireShape(typeof id === 'string' && raw.extract === undefined);
      return call(id);
    }
    if (raw.op === 'lit') return tri(raw.value as JsonValue);
    if (raw.op === 'not') return ['invert', next(raw.arg)];
    if (raw.op === 'implies') return ['implies', next(raw.a ?? raw.left), next(raw.b ?? raw.right)];
    if ((raw.op === 'or' || raw.op === 'and') && Array.isArray(raw.args)) return group(raw.op, raw.args.map(next));
    throw new Unsupported();
  }
  const target = formula(ctx.req.logic);
  requireShape(visited.size === changes.size && domains.length === variables.length && variables.every((_,i) => domains[i]));
  const goal: Goal = { kind: 'all', domains, mode: modes['strict-equivalence'], draft: literal(ctx.computedConclusion), target };
  return { goal, models: [...used.values()] };
}

export function independenceGoal(ctx: Context, variables: Varying, index: ProofIndex) {
  try { return directGoal(ctx, variables, index); }
  catch (error) {
    if (!(error instanceof Unsupported)) throw error;
    return bridgeGoal(ctx, variables, index);
  }
}

export function makeProver(ctx: Context, control: ProofControl, pending: Varying = []) {
  const signal = control.signal ?? new AbortController().signal;
  const started = performance.now();
  let allowance = 32;
  const modelIds = (groups: Varying) => {
    const claims = new Set(groups.flatMap(v => v.refs.map(r => r.claimId)));
    return new Set(ctx.req.claims.filter(c => claims.has(c.id)).map(c => c.modelId));
  };
  // A single analysis can alternate between claims in different packs.
  // Share a checked environment for the pending single-variable queries.
  // Already exhausted or disproved fields do not trigger a download.
  const shared = modelIds(pending.slice(0, allowance));
  let directory: {
    source: ProofHost['source']; pin: string; select: Awaited<ReturnType<typeof proofDirectory>>;
  } | undefined;
  return async (variables: Varying): Promise<Result> => {
    const remaining = Math.floor(Math.min(180000, control.timeoutMs ?? 45000) - (performance.now() - started));
    if (--allowance < 0 || remaining <= 0) return {status:'budget'};
    try {
      const analyze = () => budget(remaining, signal, async stop => {
        const host = await control.host();
        stop.throwIfAborted();
        const ids = [...modelIds(variables)];
        const pin = host.pins[proofIndexPath];
        if (!pin) throw new Error('缺少证明目录摘要。');
        if (!directory || directory.source !== host.source || directory.pin !== pin) {
          const select = await proofDirectory(host.source, host.pins, ctx.upstreamCommit);
          directory = { source: host.source, pin, select };
        }
        stop.throwIfAborted();
        const own = directory.select(ids);
        const built = independenceGoal(ctx, variables, own);
        let index = own;
        let worker;
        if (shared.size > ids.length && ids.every(id => shared.has(id))) {
          try {
            index = directory.select([...shared]);
            worker = await acquireKernel(host, index, stop);
          } catch (error) {
            if (pendingDownload(error) || stop.aborted) throw error;
            // Damage in an unrelated pack must not invalidate this query.
            shared.clear();
            index = own;
          }
        }
        worker ??= await acquireKernel(host, index, stop);
        try {
          const strategy = await worker.check(built.goal, stop);
          const proof = { ...built, strategy, kernel: index.kernel, upstreamCommit: ctx.upstreamCommit,
            indexSha256: pin, environmentSha256: index.environmentSha256 };
          return { status: strategy ? 'proved' : 'unproved', proof } as Result;
        } finally { if (stop.aborted) worker.close(); else worker.release(); }
      });
      return await (control.access ? control.access(analyze) : analyze());
    } catch (error) {
      if (pendingDownload(error) || signal.aborted) throw error;
      return { status: error instanceof Unsupported ? 'unsupported' : error instanceof ProofBudget ? 'budget' : 'fault' };
    }
  };
}
