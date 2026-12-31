import type { ResourceSource } from '../bridge/resource-source.ts';
import type { Goal } from './terms.ts';
import { proofBytes, type Pins, type ProofIndex } from './resources.ts';

export interface WorkerPort {
  post(input: unknown): void;
  listen(resolve: (result: unknown) => void, fail: () => void): () => void;
  close(): void;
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
  let abort: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([stopped, run(signal)]); }
  finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort!);
  }
}

/** Serial RPC. Interrupt a running kernel or solver by discarding the entire worker. */
export async function exchange(port: WorkerPort, input: unknown, signal: AbortSignal) {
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
    });
  } finally {
    remove?.();
    signal.removeEventListener('abort', interrupt);
  }
}

export type Strategy = 'self' | 'positive' | 'original' | 'successor' | 'split' | 'hit';

export async function openKernel(host: ProofHost, index: ProofIndex, signal: AbortSignal) {
  const { script, data, wasm } = await proofBytes(host.source, index, signal);
  signal.throwIfAborted();
  const port = host.create(script);
  try {
    const ready = await exchange(port, { data, wasm }, signal) as { result: string; heap: number };
    signal.throwIfAborted();
    if (ready.result !== 'ready') throw new Error('Lean 内核拒绝依赖、声明或公理。');
    return {
      heap: ready.heap,
      close: () => port.close(),
      async check(goal: Goal, stop: AbortSignal): Promise<Strategy | null> {
        const reply = await exchange(port, { query: JSON.stringify(goal) }, stop) as { result: string; heap: number };
        stop.throwIfAborted();
        this.heap = Math.max(this.heap, reply.heap);
        if (reply.result === 'unsolved') return null;
        const allowed = goal.kind === 'example' ? ['hit'] : ['self', 'positive', 'original', 'successor', 'split'];
        if (!allowed.includes(reply.result)) throw new Error('内核未接受这份待证命题。');
        return reply.result as Strategy;
      },
    };
  } catch (e) { port.close(); throw e; }
}
export type KernelClient = Awaited<ReturnType<typeof openKernel>>;
