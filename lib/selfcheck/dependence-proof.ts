import { canonicalJson, sha256Hex } from './sha256.ts';
import {
  firstBatch, newBatch, newTask,
  type ProofMode, type ProgressListener, type ProofTask, type Receipt, type ReceiptStore,
} from './proof-progress.ts';
import type { JsonValue, ModelSpec, ParamFieldSpec } from '../bridge/types.ts';
import { bridgeGoal, proofSlot, referenceTerm, ProofBudget, requireShape, Unsupported } from './bridge-proof.ts';
import { interruptible, type ProofHost, type Strategy } from '../proof/client.ts';
import { acquireKernel } from '../proof/session.ts';
import { proofDirectory, proofIndexPath, type ProofIndex } from '../proof/resources.ts';
import { group, literal, modes, nat, type Goal, type Term } from '../proof/terms.ts';
import { pendingDownload } from '../resources/network.ts';
import { isObj, parseTriValue } from './claim-value.ts';
import type { DependenceReport, SelfCheckRequest } from './types.ts';
import type { TriResult } from './verification-runs.ts';

export type ProofControl = {
  host: () => Promise<ProofHost>;
  access?: <T>(run: () => Promise<T>) => Promise<T>;
  signal?: AbortSignal;
  mode?: ProofMode;
  progress?: ProgressListener;
  resume?: string;
  receipts?: ReceiptStore;
};
export type Independence = {
  goal: Goal; strategy: Strategy | null; kernel: string; upstreamCommit: string;
  indexSha256: string; environmentSha256: string; models: { id: string; slot: number; signature: string }[];
};
export type Varying = DependenceReport['groups'];
export type Context = {
  req: SelfCheckRequest; computedConclusion: TriResult; specs: ReadonlyMap<string, ModelSpec>;
  actualResults: Record<string, JsonValue>; upstreamCommit: string;
};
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
  requireShape(variables.length);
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
      const ratio = claim!.scales?.[i];
      const knownNat = !!ratio && p.kind === 'option-int' && p.typeLabel === 'Option Nat' && !p.allowedNumbers?.length;
      const type = knownNat ? 'nat' : domain(p);
      requireShape(!domains[variable] || domains[variable] === type);
      const term = referenceTerm(variable, type, variables[variable].current, value, ratio, index);
      domains[variable] = type;
      visited.add(key);
      return knownNat ? ['known', term] : term;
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
  // A multiplier selected by a different argument is fixed only while
  // that selector is fixed. A varying selector needs a new piecewise goal.
  const selectors = new Set<string>();
  for (const claim of ctx.req.claims) for (const i of Object.keys(claim.scales ?? {})) {
    const from = ctx.specs.get(claim.modelId)?.params[Number(i)]?.unitSource?.selection?.from;
    if (typeof from === 'number') selectors.add(JSON.stringify([claim.id, from]));
  }
  for (const row of variables) for (const ref of row.refs) {
    requireShape(!selectors.has(JSON.stringify([ref.claimId, ref.argIndex])));
  }
  try { return directGoal(ctx, variables, index); }
  catch (error) {
    if (!(error instanceof Unsupported)) throw error;
    return bridgeGoal(ctx, variables, index);
  }
}

function receiptContext(ctx: Context, pending: Varying) {
  return sha256Hex(canonicalJson({
    input: ctx.req, outputs: ctx.actualResults, conclusion: ctx.computedConclusion, upstream: ctx.upstreamCommit,
    signatures: [...ctx.specs.values()], groups: pending.map(v => [v.id, v.refs]),
  }));
}

export function makeProver(ctx: Context, control: ProofControl, pending: Varying = []) {
  const signal = control.signal ?? new AbortController().signal;
  const batch = newBatch(control.mode ?? 'batch');
  const store = control.receipts;
  const context = receiptContext(ctx, pending);
  const receipt: Receipt = { version: 1, context, results: [] };
  const saved = new Map<string, Receipt['results'][number]>();
  function invalid() {
    batch.status = 'invalid-resume';
    batch.issue = '续跑凭据无效，或材料、模型、证明资源和命题已变化。请重新核验。';
  }
  if (control.resume !== undefined) {
    let prior;
    try { prior = store?.read(control.resume); } catch { /* A missing local key invalidates the receipt. */ }
    if (!prior || prior.version !== 1 || prior.context !== context) invalid();
    else {
      receipt.index = prior.index;
      for (const r of prior.results) saved.set(r.group, r);
    }
  }

  const modelIds = (groups: Varying) => {
    const claims = new Set(groups.flatMap(v => v.refs.map(r => r.claimId)));
    return new Set(ctx.req.claims.filter(c => claims.has(c.id)).map(c => c.modelId));
  };
  // Keep environment selection deterministic, even when earlier results are reused.
  const shared = modelIds(pending.slice(0, firstBatch));
  let standalone = false;
  let directory: {
    source: ProofHost['source']; pin: string; select: Awaited<ReturnType<typeof proofDirectory>>;
  } | undefined;

  async function prove(variables: Varying) {
    const task = newTask(variables);
    const group = task.varying.join(',');
    const prior = saved.get(group);
    const skipped = new AbortController();
    const stop = AbortSignal.any([signal, skipped.signal]);
    const notify = (phase: 'preparing' | 'checking' | 'finished') => {
      const completed = batch.items.length;
      control.progress?.({ phase, task: structuredClone(task), completed, attempted: batch.attempted,
        scheduled: Math.max(pending.length, completed + Number(phase !== 'finished')) }, () => skipped.abort());
    };
    function end(status: ProofTask['status'], reason: string, proof?: Independence) {
      task.status = status;
      task.reason = reason;
      batch.items.push(task);
      batch.counts[status]++;
      notify('finished');
      return proof ? { status, proof } : { status };
    }
    if (batch.status === 'invalid-resume') return end('pending', batch.issue!);
    if (signal.aborted) return end('pending', '已停止，尚未开始。');
    if (!prior && batch.limit !== null && batch.attempted >= batch.limit) {
      return end('pending', '首批已达到 32 个命题，可继续尝试全部剩余项。');
    }
    let preparation = '无法打开本机证明资源。';
    notify('preparing');
    const analyze = async () => {
      const host = await control.host();
      stop.throwIfAborted();
      const ids = [...modelIds(variables)];
      preparation = '证明索引加载或校验失败，请检查资源版本与完整性。';
      const pin = host.pins[proofIndexPath];
      if (!pin) throw new Error('缺少证明目录摘要。');
      if (receipt.index && receipt.index !== pin) { invalid(); return; }
      if (!directory || directory.source !== host.source || directory.pin !== pin) {
        const select = await proofDirectory(host.source, host.pins, ctx.upstreamCommit);
        stop.throwIfAborted();
        directory = { source: host.source, pin, select };
      }
      receipt.index = pin;
      preparation = '无法绑定模型与待证命题，请检查模型签名。';
      let own: ProofIndex;
      try { own = directory.select(ids); }
      catch { throw new Unsupported(); }
      const built = independenceGoal(ctx, variables, own);
      let useShared = prior?.shared ?? (!standalone && shared.size > ids.length && ids.every(id => shared.has(id)));
      let index = own;
      if (useShared) {
        try { index = directory.select([...shared]); }
        catch {
          // A missing model elsewhere must not block a supported single.
          if (prior) { invalid(); return; }
          standalone = true;
          useShared = false;
        }
      }
      const digest = () => sha256Hex(canonicalJson({ ...built, kernel: index.kernel, environment: index.environmentSha256 }));
      const proof = (strategy: Strategy | null): Independence => ({
        ...built, strategy, kernel: index.kernel, upstreamCommit: ctx.upstreamCommit,
        indexSha256: pin, environmentSha256: index.environmentSha256,
      });
      if (prior) {
        if (digest() !== prior.digest) { invalid(); return; }
        task.reused = true;
        batch.reused++;
        receipt.results.push(prior);
        return proof(prior.strategy);
      }
      preparation = '证明资源读取或分包加载失败，请核对网络授权及本机资源。';
      let worker;
      try { worker = await acquireKernel(host, index, stop); }
      catch (error) {
        if (!useShared || pendingDownload(error) || stop.aborted) throw error;
        // Damage in an unrelated pack must not invalidate this query.
        standalone = true;
        useShared = false;
        index = own;
        worker = await acquireKernel(host, index, stop);
      }
      try {
        const strategy = await worker.check(built.goal, stop, () => {
          task.attempted = true;
          batch.attempted++;
          notify('checking');
        });
        stop.throwIfAborted();
        receipt.results.push({ group, digest: digest(), strategy, shared: useShared });
        return proof(strategy);
      } finally { if (stop.aborted) worker.close(); else worker.release(); }
    };
    try {
      const result = await interruptible(stop, () => control.access ? control.access(analyze) : analyze());
      if (!result) return end('pending', batch.issue!);
      const note = task.reused ? '已核对此前结果。' : '';
      return result.strategy ? end('proved', note + '内核证明通过。', result)
        : end('unproved', note + '当前策略未证出，须保留。', result);
    } catch (error) {
      if (signal.aborted) return end('stopped', '用户已停止本项，未取得证明。');
      if (skipped.signal.aborted) return end('skipped', '用户跳过本项，可稍后重试。');
      if (pendingDownload(error)) throw error;
      if (error instanceof Unsupported) return end('unsupported', '当前模型、类型或表达式不支持此命题。');
      if (error instanceof ProofBudget) return end('limit', '命题超过结构或参数数量上限。');
      if (task.attempted) return end('fault', '证明线程执行失败，未取得结果。');
      // Do not include private paths, resource addresses or worker messages.
      const message = error instanceof Error ? error.message : '';
      if (/摘要|重组失败|decompress|gzip/i.test(message)) preparation = '证明资源完整性校验失败。';
      else if (/线程|内核|公理|worker/i.test(message)) preparation = '证明线程或 Lean 内核初始化失败。';
      return end('fault', '准备失败。' + preparation);
    }
  }

  function finish() {
    if (batch.status === 'invalid-resume') return batch;
    if (signal.aborted) batch.status = 'stopped';
    else if (batch.items.some(t => t.status !== 'proved' && t.status !== 'unproved')) batch.status = 'partial';
    if (store && batch.items.some(t => ['fault', 'skipped', 'pending', 'stopped'].includes(t.status))) {
      try { batch.continuation = store.issue(receipt); }
      catch { batch.issue = '无法生成本机续跑凭据。已保留本次结果，请检查本机配置目录后重新核验。'; }
    }
    return batch;
  }
  return { prove, finish };
}
