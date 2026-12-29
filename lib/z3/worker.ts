import {
  buildZ3SmtLibScript,
  remapSmtValues,
  type Z3SolveRequest,
  type Z3SolveResult,
} from './smt-term.ts';

interface Z3BridgeModule {
  ccall: (
    fn: string,
    returnType: string | null,
    argTypes: string[],
    args: (string | number)[],
  ) => number | string | null;
  UTF8ToString: (ptr: number) => string;
  _zs_free: (ptr: number) => void;
}

let modulePromise: Promise<Z3BridgeModule> | null = null;

function getModule() {
  if (!modulePromise) throw new Error('尚未初始化 Z3 WASM');
  return modulePromise;
}

async function initialize(glue: Uint8Array, wasm: Uint8Array): Promise<Z3BridgeModule> {
  const url = URL.createObjectURL(new Blob([new Uint8Array(glue)], { type: 'text/javascript' }));
  try {
    const { default: create } = await import(/* @vite-ignore */ url);
    return await create({ wasmBinary: wasm, locateFile: (file: string) => file });
  } finally { URL.revokeObjectURL(url); }
}

function solveOnce(mod: Z3BridgeModule, req: Z3SolveRequest): Z3SolveResult {
  const { script, smtNames } = buildZ3SmtLibScript(req);
  const ptr = Number(mod.ccall('zs_solve', 'number', ['string', 'string', 'number'], [script, smtNames.join(','), 15_000]));
  if (!ptr) return { status: 'unknown', reason: 'Z3 WASM 返回空指针' };
  try {
    const text = mod.UTF8ToString(ptr);
    const parsed = JSON.parse(text) as {
      status?: 'sat' | 'unsat' | 'unknown';
      values?: Record<string, number>;
      reason?: string;
    };
    if (parsed.status === 'unsat') return { status: 'unsat' };
    if (parsed.status === 'sat' && parsed.values) {
      return { status: 'sat', values: remapSmtValues(parsed.values, smtNames, req.vars) };
    }
    return { status: 'unknown', reason: parsed.reason || 'Z3 返回 unknown' };
  } finally {
    mod._zs_free(ptr);
  }
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data as { id: string; glue?: Uint8Array; wasm?: Uint8Array; request?: Z3SolveRequest };
  try {
    if (msg.glue && msg.wasm) {
      modulePromise = initialize(msg.glue, msg.wasm);
      await getModule();
      self.postMessage({ id: msg.id, initOk: true });
      return;
    }
    if (msg.request) {
      const mod = await getModule();
      const result = solveOnce(mod, msg.request);
      self.postMessage({ id: msg.id, result });
      return;
    }
    self.postMessage({ id: msg.id, error: '空请求' });
  } catch (err) {
    self.postMessage({ id: msg.id, error: String(err instanceof Error ? err.message : err) });
  }
};
