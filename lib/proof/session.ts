import { openKernel, type KernelClient, type ProofHost } from './client.ts';
import { proofIndexPath, type ProofIndex } from './resources.ts';
import type { Goal } from './terms.ts';

type Idle = { key: string; kernel: KernelClient; resume: () => void; timer: ReturnType<typeof setTimeout> };
type Pool = { generation: string; idle?: Idle };
export type KernelLease = KernelClient & { release(): void };

// One idle environment per resource source, no queue and no concurrent access
// to a worker. An active lease always owns its port, including cancellation.
const pools = new WeakMap<ProofHost['source'], Pool>();
const idleMs = 15_000;

function take(pool: Pool) {
  const idle = pool.idle;
  if (!idle) return;
  delete pool.idle;
  clearTimeout(idle.timer);
  idle.resume();
  return idle;
}

export function disposeProofKernel(host: Pick<ProofHost, 'source'>) {
  const pool = pools.get(host.source);
  if (pool) take(pool)?.kernel.close();
  pools.delete(host.source);
}

/** Cache keys bind the approved index, upstream, kernel and exact declaration
 * set. Queries themselves, witnesses and reports are never cached. */
export async function acquireKernel(host: ProofHost, index: ProofIndex, signal: AbortSignal): Promise<KernelLease> {
  signal.throwIfAborted();
  const pin = host.pins[proofIndexPath];
  if (!pin) throw new Error('缺少证明索引摘要。');
  const generation = [pin, index.kernel, index.upstreamCommit].join('/');
  const key = generation + '/' + index.environmentSha256;
  const previous = pools.get(host.source);
  if (previous && previous.generation !== generation) disposeProofKernel(host);
  const pool: Pool = pools.get(host.source) ?? { generation };
  pools.set(host.source, pool);
  const idle = take(pool);
  if (idle && idle.key !== key) idle.kernel.close();
  const kernel = idle?.key === key ? idle.kernel : await openKernel(host, index, signal);
  if (signal.aborted) { kernel.close(); signal.throwIfAborted(); }
  let active = true, running = false;
  function close() {
    if (active) kernel.close();
    active = false;
  }
  function release() {
    if (!active) return;
    if (running || signal.aborted || pools.get(host.source) !== pool || host.pins[proofIndexPath] !== pin || pool.idle) {
      close();
      return;
    }
    active = false;
    const invalidate = () => { if (pool.idle?.kernel === kernel) take(pool)?.kernel.close(); };
    const resume = kernel.suspend(invalidate);
    const timer = setTimeout(invalidate, idleMs);
    if (typeof timer === 'object' && 'unref' in timer) timer.unref();
    pool.idle = { key, kernel, resume, timer };
  }
  return {
    get heap() { return kernel.heap; },
    close, release,
    suspend: kernel.suspend,
    async check(goal: Goal, stop: AbortSignal, sent?: () => void) {
      if (!active || running) throw new Error('证明线程已释放或正在处理其他请求。');
      running = true;
      try { return await kernel.check(goal, stop, sent); }
      catch (err) { close(); throw err; }
      finally { running = false; }
    },
  };
}
