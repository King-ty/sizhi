import assert from 'node:assert/strict';
import type { ModelBridge } from '../../lib/bridge/types.ts';
import type { LogicBuilderGraph } from '../../lib/logic-builder/graph.ts';
import type { BuilderCache } from '../../lib/logic-builder/incremental.ts';
import { elapsed, load, peak, reading } from './target.ts';

export async function graph() {
  const { getNodeWasmBridge } = await load('cli/node-runtime.mjs');
  const { evaluateBuilder } = await load('lib/logic-builder/incremental.ts');
  const { LOGIC_PRESETS } = await load('lib/logic-builder/presets.ts');
  const wasm = await getNodeWasmBridge();
  const logic = wasm.logicEval();
  const { metrics, facts } = reading();
  let calls = 0, formulas = 0;
  const bridge: ModelBridge = {
    listModels: filter => wasm.listModels(filter),
    getModelSpec: id => wasm.getModelSpec(id),
    run: (id, args) => { calls++; return wasm.run(id, args); },
  };
  const runtime = {
    version: await wasm.getUpstreamCommit(), bridge,
    logicEval: (...args: Parameters<typeof logic>) => { formulas++; return logic(...args); },
  };
  let cache: BuilderCache | undefined;
  async function run(key: string, input: LogicBuilderGraph) {
    calls = formulas = 0;
    const start = performance.now();
    const value = await evaluateBuilder(input, runtime, new AbortController().signal, cache);
    metrics[key + '.ms'] = elapsed(start);
    assert.equal(value.rootError, '');
    assert.ok(typeof value.rootConclusion === 'string');
    assert.equal(value.stats.models, calls);
    assert.equal(value.stats.formulas, formulas);
    cache = value.cache;
    metrics[key + '.models'] = calls;
    metrics[key + '.formulas'] = formulas;
    facts[key] = value.rootConclusion;
  }
  const shared = structuredClone(LOGIC_PRESETS[2].graph);
  await run('shared', shared);
  const constant = shared.nodes[1];
  assert.equal(constant.kind, 'const');
  constant.value = 'negated';
  await run('constant', shared);
  cache = undefined;
  const pair = structuredClone(LOGIC_PRESETS[1].graph);
  await run('pair', pair);
  const model = pair.nodes[1];
  assert.equal(model.kind, 'model');
  model.args = ['established'];
  await run('parameter', pair);
  // A layout refresh changes ordering and object identity but no model input.
  await run('layout', structuredClone({ ...pair, nodes: [...pair.nodes].reverse() }));
  assert.deepEqual(facts, {
    shared: 'established', constant: 'negated', pair: 'established', parameter: 'negated', layout: 'negated',
  });
  metrics.peakBytes = peak();
  return { metrics, facts };
}
