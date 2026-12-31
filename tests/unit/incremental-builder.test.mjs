import test from 'node:test';
import assert from 'node:assert/strict';
import { getNodeWasmBridge } from '../../cli/node-runtime.mjs';
import { LOGIC_PRESETS } from '../../lib/logic-builder/presets.ts';
import { graphToLogicAst } from '../../lib/logic-builder/graph.ts';
import { evaluateBuilder } from '../../lib/logic-builder/incremental.ts';

const wasm = await getNodeWasmBridge(process.cwd());
const evaluate = wasm.logicEval();
const preset = i => structuredClone(LOGIC_PRESETS[i].graph);
const signal = () => new AbortController().signal;

function metered() {
  const calls = { models: 0, formulas: 0 };
  const runtime = {
    bridge: { run: async (...args) => { calls.models++; return wasm.run(...args); } },
    logicEval: async (...args) => { calls.formulas++; return evaluate(...args); },
    version: 'v1',
  };
  let cache;
  return async (graph, models, formulas, version = 'v1') => {
    calls.models = calls.formulas = 0;
    const output = await evaluateBuilder(graph, { ...runtime, version }, signal(), cache);
    assert.deepEqual(calls, { models, formulas });
    assert.equal(output.stats.models, models);
    assert.equal(output.stats.formulas, formulas);
    assert.equal(output.rootError, '');
    cache = output.cache;
    // Separately expand the full formula for every node, including the root, using fresh model calls.
    const results = {};
    for (const n of graph.nodes) if (n.kind === 'model') {
      const run = await wasm.run(n.modelId, n.args);
      assert.equal(run.status, 'ok');
      results[n.id] = run.result;
    }
    for (const node of graph.nodes) {
      const expr = graphToLogicAst(graph, node.id);
      assert.ok(expr.ok);
      const fresh = await evaluate(expr.ast, results);
      assert.equal(output.leanValueByNodeId[node.id], fresh);
      if (node.id === graph.rootNodeId) assert.equal(output.rootConclusion, fresh);
    }
    return output;
  };
}

test('真实 WASM 计数，角标复用根值，刷新、重选、改常量、修改单模型、切换版本', async () => {
  const run = metered();
  const one = preset(0);
  await run(one, 1, 3);
  await run(structuredClone(one), 0, 0);
  await run({ ...one, rootNodeId: 'm-pub' }, 0, 0);
  one.nodes[1].value = 'negated';
  assert.equal((await run(one, 0, 2)).rootConclusion, 'negated');
  const two = preset(1);
  const check = metered();
  await check(two, 2, 3);
  await check({ ...two, nodes: two.nodes.toReversed() }, 0, 0);
  two.nodes[1].args = ['established'];
  assert.equal((await check(two, 1, 2)).rootConclusion, 'negated');
  await check(two, 2, 3, 'v2');
});

test('共享分支按反向依赖只计算一次，去边后与全量 Lean 求值一致', async () => {
  const graph = preset(2);
  const run = metered();
  await run(graph, 0, 8);
  graph.nodes[1].value = 'negated';
  await run(graph, 0, 5);
  graph.edges = graph.edges.filter(e => e.id !== 'fast');
  await run(graph, 0, 2);
  graph.nodes[1].value = 'established';
  await run(graph, 0, 4);
});

test('同版本同参数共用原始实算，键顺序不影响命中，更换提取字段只重算三值', async () => {
  const g = preset(0);
  const m = g.nodes[0];
  m.args = [{ a: 1, b: [2] }];
  m.extract = { field: 'first' };
  g.nodes[1] = { ...m, id: g.nodes[1].id };
  let count = 0;
  const runtime = {
    bridge: { run: async () => { count++; return { status: 'ok', result: { first: 'established', last: 'negated' } }; } },
    logicEval: evaluate, version: 'v1',
  };
  const first = await evaluateBuilder(g, runtime, signal());
  assert.equal(first.rootConclusion, 'established');
  assert.equal(count, 1);
  m.args = [{ b: [2], a: 1 }];
  const second = await evaluateBuilder(g, runtime, signal(), first.cache);
  assert.deepEqual(second.stats, { models: 0, formulas: 0, reused: 3 });
  m.extract = { field: 'last' };
  const last = await evaluateBuilder(g, runtime, signal(), second.cache);
  assert.equal(last.rootConclusion, 'negated');
  assert.equal(last.stats.formulas, 2);
  assert.equal(count, 1);
  m.args[0].b.push(3);
  await evaluateBuilder(g, runtime, signal(), last.cache);
  assert.equal(count, 2);
});

test('错误不按未确定处理，不缓存失败结果，重试仅补缺失的分支', async () => {
  const graph = preset(1);
  let fail = true;
  const runtime = {
    version: 'v1', logicEval: evaluate,
    bridge: { run: async (id, args) => {
      if (fail && id === graph.nodes[0].modelId) throw new Error('未能载入');
      return wasm.run(id, args);
    } },
  };
  const first = await evaluateBuilder(graph, runtime, signal());
  assert.match(first.rootError, /未得出/);
  assert.equal(first.rootConclusion, null);
  assert.equal(first.nodeErrById['m-sign'], '未能载入');
  fail = false;
  const next = await evaluateBuilder(graph, runtime, signal(), first.cache);
  assert.deepEqual(next.stats, { models: 1, formulas: 2, reused: 1 });
  assert.equal(next.rootConclusion, 'established');
});

test('模型或公式等待时取消，不再调度旧任务或污染上一份有效缓存', async () => {
  const g = preset(1);
  for (const phase of ['model', 'logic']) {
    const abort = new AbortController();
    const called = [];
    const gate = Promise.withResolvers();
    const runtime = {
      version: 'v1',
      bridge: { run: async () => {
        called.push('model');
        if (phase === 'model') await gate.promise;
        return { status: 'ok', result: 'established' };
      } },
      logicEval: async () => { called.push('logic'); await gate.promise; return 'established'; },
    };
    const old = await evaluateBuilder(preset(2), { ...runtime, logicEval: evaluate }, signal());
    const result = evaluateBuilder(g, runtime, abort.signal, old.cache);
    await new Promise(resolve => setTimeout(resolve, 0));
    abort.abort();
    gate.resolve();
    await assert.rejects(result, e => e.name === 'AbortError');
    assert.deepEqual(called, phase === 'model' ? ['model'] : ['model', 'logic']);
    assert.equal(old.cache.entries.size, 8);
    assert.equal(old.cache.raw.size, 0);
  }
});
