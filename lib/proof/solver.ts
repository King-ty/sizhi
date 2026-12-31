import { exchange, type ProofHost } from './client.ts';
import { pinned, z3Script, z3Wasm } from './resources.ts';
import { generateZ3Bindings, type SolveFn } from '../z3/generate.ts';
import { buildZ3SmtLibScript, remapSmtValues } from '../z3/smt-term.ts';
import type { DraftRule, Binding } from '../ir/types.ts';

// Only compiled-in code is appended to the pinned module. SMT strings travel via structured clone.
const driver = `
const port = globalThis;
let engine;
async function receive({ wasm, script, names }) {
  try {
    if (wasm) {
      engine = await createZ3Module({ wasmBinary: wasm, locateFile: f => f, printErr: () => {} });
      port.postMessage('ready');
      return;
    }
    const ptr = engine.ccall('zs_solve', 'number', ['string','string','number'], [script, names, 3000]);
    if (!ptr) throw new Error();
    try { port.postMessage(JSON.parse(engine.UTF8ToString(ptr))); }
    finally { engine._zs_free(ptr); }
  } catch { port.postMessage('failed'); }
}
port.onmessage = e => receive(e.data);
`;

export interface SolverSample {
  target: 'draft-yes' | 'draft-no' | 'draft-unknown';
  status: 'unsat' | 'unknown' | 'sampled';
  count: number;
}

/** Z3 sees the draft only. SAT supplies inputs. UNSAT never discharges a model obligation. */
export async function solverSamples(rule: DraftRule, host: ProofHost, signal: AbortSignal, max: number) {
  const script = await pinned(host.source, z3Script, host.pins[z3Script]);
  signal.throwIfAborted();
  const wasm = await pinned(host.source, z3Wasm, host.pins[z3Wasm]);
  signal.throwIfAborted();
  const port = host.create(new TextEncoder().encode(new TextDecoder().decode(script) + '\n' + driver));
  try {
    if (await exchange(port, { wasm }, signal) !== 'ready') throw new Error('求解器未能初始化。');
    const inputs: Binding[] = [], samples: SolverSample[] = [];
    let unknown = false;
    const solve: SolveFn = async req => {
      const { script, smtNames } = buildZ3SmtLibScript(req);
      const result = await exchange(port, { script, names: smtNames.join(',') }, signal) as
        { status: string; values: Record<string, number> };
      if (result.status === 'unsat') return { status: 'unsat' };
      if (result.status === 'sat') return { status: 'sat', values: remapSmtValues(result.values, smtNames, req.vars) };
      unknown = true;
      return { status: 'unknown', reason: 'Z3 未能完成求解。' };
    };
    for (const target of ['draft-yes', 'draft-no', 'draft-unknown'] as const) {
      if (inputs.length >= max) break;
      unknown = false;
      const { bindings, exhausted } = await generateZ3Bindings(rule, solve, {
        target, count: Math.min(3, max - inputs.length), shouldCancel: () => signal.aborted,
      });
      inputs.push(...bindings);
      samples.push({ target, count: bindings.length, status: exhausted ? 'unsat' : unknown ? 'unknown' : 'sampled' });
    }
    return { inputs, samples };
  } finally { port.close(); }
}
