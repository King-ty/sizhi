import type { Z3SolveRequest, Z3SolveResult } from './smt-term.ts';

interface PendingEntry {
  resolve: (value: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class Z3WorkerClient {
  private worker: Worker;
  private pending = new Map<string, PendingEntry>();
  private seq = 0;

  constructor() {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent) => {
      const data = ev.data as { id?: string; result?: Z3SolveResult; initOk?: boolean; error?: string };
      if (!data || !data.id) return;
      const p = this.pending.get(data.id);
      if (!p) return;
      this.pending.delete(data.id);
      clearTimeout(p.timer);
      if (data.error) p.reject(new Error(data.error));
      else p.resolve(data.result ?? { initOk: data.initOk });
    };
    this.worker.onerror = (ev: ErrorEvent) => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(`Z3 Worker 异常: ${ev.message}`));
      }
      this.pending.clear();
    };
  }

  async init(glue: Uint8Array, wasm: Uint8Array, timeoutMs = 60_000): Promise<void> {
    await this.sendRaw({ glue, wasm }, timeoutMs);
  }

  private sendRaw(payload: { glue?: Uint8Array; wasm?: Uint8Array; request?: Z3SolveRequest }, timeoutMs: number): Promise<unknown> {
    const id = `z3-${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Z3 请求超时'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.worker.postMessage({ id, ...payload });
    });
  }

  async solve(request: Z3SolveRequest, timeoutMs = 20_000): Promise<Z3SolveResult> {
    const raw = (await this.sendRaw({ request }, timeoutMs)) as Z3SolveResult;
    return raw;
  }

  dispose(): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('Z3 Worker 已关闭'));
    }
    this.pending.clear();
    this.worker.terminate();
  }
}
