import type { ResourceSource } from '../bridge/resource-source.ts';
import type { Goal } from './terms.ts';
import { proofBytes, type Pins, type ProofIndex } from './resources.ts';

export interface WorkerPort {
  post(input: unknown): void;
  listen(resolve: (result: unknown) => void, fail: () => void): () => void;
  close(): void;
  idle?(value: boolean): void;
}
export interface ProofHost {
  source: ResourceSource;
  pins: Pins;
  create(script: Uint8Array): WorkerPort;
}

export async function budget<T>(ms: number, parent: AbortSignal, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  parent.throwIfAborted();
  if (!Number.isSafeInteger(ms) || ms < 1 || ms > 180000) throw new Error('组件时限须在 1 至 180000 毫秒之间。');
  const controller = new AbortController();
  const signal = AbortSignal.any([parent, controller.signal]);
  const timer = setTimeout(() => controller.abort(new Error('组件超时，未完成检查。')), ms);
  try { return await interruptible(signal, run); }
  finally { clearTimeout(timer); }
}

/** Cancellation without a deadline for optional self-check proofs. */
export async function interruptible<T>(signal: AbortSignal, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let abort: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([stopped, run(signal)]); }
  finally {
    signal.removeEventListener('abort', abort!);
  }
}

/** Serial RPC. Interrupt a running kernel or solver by discarding the entire worker. */
export async function exchange(port: WorkerPort, input: unknown, signal: AbortSignal, sent?: () => void) {
  signal.throwIfAborted();
  let remove: (() => void) | undefined;
  const interrupt = () => port.close();
  signal.addEventListener('abort', interrupt, { once: true });
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const stop = () => reject(signal.reason);
      const done = port.listen(resolve, () => reject(new Error('检查线程异常退出。')));
      remove = () => { done(); signal.removeEventListener('abort', stop); };
      signal.addEventListener('abort', stop, { once: true });
      port.post(input);
      sent?.();
    });
  } finally {
    remove?.();
    signal.removeEventListener('abort', interrupt);
  }
}

export type Strategy = 'bundle' | 'ltZero' | 'self' | 'positive' | 'original' | 'successor' | 'split' | 'hit';

export async function openKernel(host: ProofHost, index: ProofIndex, signal: AbortSignal) {
  const { script, data, wasm, getPack, count } = await proofBytes(host.source, index, signal);
  signal.throwIfAborted();
  const port = host.create(script);
  const slots = index.packs?.slots;
  try {
    const ready = await exchange(port, { data, wasm, slots: slots?.[0] }, signal) as { result: string; heap: number };
    signal.throwIfAborted();
    if (ready.result === 'failed') throw new Error('证明线程在加载声明时执行失败。');
    if (ready.result !== 'ready') throw new Error('Lean 内核拒绝依赖、声明或公理。');
    for (let i = 1; getPack && i < count; i++) {
      const part = await getPack(i);
      const reply = await exchange(port, { data: part, slots: slots?.[i] }, signal) as { result: string; heap: number };
      if (reply.result === 'failed') throw new Error('证明线程在加载分包时执行失败。');
      if (reply.result !== 'ready') throw new Error('Lean 内核拒绝分包或同名声明。');
      ready.heap = Math.max(ready.heap, reply.heap);
    }
    return {
      heap: ready.heap,
      close: () => port.close(),
      suspend(invalidate: () => void) {
        const remove = port.listen(invalidate, invalidate);
        port.idle?.(true);
        return () => { remove(); port.idle?.(false); };
      },
      async check(goal: Goal, stop: AbortSignal, sent?: () => void): Promise<Strategy | null> {
        const reply = await exchange(port, { query: JSON.stringify(goal) }, stop, sent) as { result: string; heap: number };
        stop.throwIfAborted();
        this.heap = Math.max(this.heap, reply.heap);
        if (reply.result === 'failed') throw new Error('证明线程执行失败，未完成内核检查。');
        if (reply.result === 'unsolved') return null;
        const allowed = goal.kind === 'example' ? ['hit'] : goal.target[0] === 'bundle'
          ? ['bundle'] : ['ltZero', 'self', 'positive', 'original', 'successor', 'split'];
        if (!allowed.includes(reply.result)) throw new Error('内核未接受这份待证命题。');
        return reply.result as Strategy;
      },
    };
  } catch (e) { port.close(); throw e; }
}
export type KernelClient = Awaited<ReturnType<typeof openKernel>>;
