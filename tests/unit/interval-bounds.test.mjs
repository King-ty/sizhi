import { test } from 'node:test';
import assert from 'node:assert/strict';
import { integerBounds } from '../../lib/verify/interval.ts';
import { matchInterval, matchNumber, numberIndex } from '../../lib/verify/numbers.ts';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';

const modelId = 'CnLaw.Semantics.RoadTraffic.VehicleMeasures.spotAmount';
const deps = await getNodeRuntimeDeps('wasm');
const spec = await deps.bridge.getModelSpec(modelId);
const run = (raw, bounds, conclusion = 'negated', excerpt, unit = 'fen') => {
  const text = '虚构记录载明拟罚款金额' + raw + '。';
  return runSelfCheck({ conclusion, logic: { op: 'var', id: 'A' }, caseMaterials: [{ id: 'm', text }],
    claims: [{ id: 'A', modelId, args: [typeof bounds === 'number' ? bounds : { interval: { unit, ...bounds } }],
      expectedConclusion: conclusion, evidence: [{ argIndex: 0, materialId: 'm', excerpt: excerpt ?? text }] }] }, deps);
};

test('original operator and all constraints must remain visible in the same citation', () => {
  for (const [text, bounds] of [['超过200元', { gt: 20000 }], ['不超过200元', { lte: 20000 }],
    ['≥200元', { gte: 20000 }], ['小于200元', { lt: 20000 }], ['200元以上', { gte: 20000 }],
    ['200元以下', { lte: 20000 }], ['200元以上（不含）', { gt: 20000 }],
    ['不少于200元且小于220元', { gte: 20000, lt: 22000 }], ['超过200元并且不超过220元', { gt: 20000, lte: 22000 }]]) {
    const src = numberIndex(text);
    assert.ok(matchInterval(src, { ...bounds, unit: 'fen' }, 0, text.length).ok, text);
    assert.equal(matchNumber(src, 20000, 'fen').ok, false, text);
    assert.equal(matchNumber(src, 20000, 'fen', text.indexOf('200'), text.indexOf('200') + 4).ok, false, text);
  }
  for (const [text, bounds] of [['超过200元', { gte: 20000 }], ['不超过200元', { gt: 20000 }],
    ['未超过200元', { gt: 20000 }], ['超过200元且低于220元', { gt: 20000 }],
    ['超过200元，另案小于220元', { gt: 20000, lt: 22000 }], ['超过200元且低于220元且小于210元', { gt: 20000, lt: 22000 }]]) {
    assert.equal(matchInterval(numberIndex(text), { ...bounds, unit: 'fen' }, 0, text.length).ok, false, text);
  }
});

test('integer bounds respect real Nat and Int domains, safety and emptiness', async () => {
  assert.deepEqual(integerBounds({ gt: -4, lt: 2 }, 'Int'), { lo: -3, hi: 1 });
  assert.deepEqual(integerBounds({ lte: -4 }, 'Int'), { lo: undefined, hi: -4 });
  assert.deepEqual(integerBounds({ lte: 20000 }, 'Nat'), { lo: 0, hi: 20000 });
  assert.deepEqual(integerBounds({ gt: 20000 }, 'Nat'), { lo: 20001, hi: undefined });
  for (const bounds of [{}, { gt: 20000, lt: 20001 }, { gt: 2, lte: 2 }, { lt: 0 }, { gt: -1 },
    { gte: 3, gt: 2 }, { lte: 1, lt: 2 }, { gt: Number.MAX_SAFE_INTEGER }, { lt: 2.5 }]) {
    assert.equal(integerBounds(bounds, 'Nat'), undefined);
    const result = await run('大于200元且小于200.01元', bounds);
    assert.equal(result.overall, 'rejected');
    assert.equal(result.stats.modelRuns, 0);
    assert.ok(result.checks.some(c => !c.ok && c.reason.includes('区间为空')));
  }
});

test('real no-cap proofs preserve the zero case and expose boundary witnesses', async () => {
  assert.equal((await run('超过200元', 20000, 'established')).overall, 'rejected');
  assert.equal((await run('超过200元', { gt: 200 }, 'negated', undefined, 'yuan')).overall, 'rejected');
  const above = await run('超过200元', { gt: 20000 });
  if (!spec.intervalProofs) {
    assert.equal(above.overall, 'rejected');
    return;
  }
  assert.equal(above.overall, 'pass');
  assert.equal(above.reproducibility.intervals.A.method, 'cells');
  assert.deepEqual(above.reproducibility.intervals.A.samples, [{ value: 20001, result: 'negated' }]);
  const inclusive = await run('不少于200元', { gte: 20000 });
  assert.equal(inclusive.overall, 'rejected');
  assert.deepEqual(inclusive.reproducibility.intervals.A.samples.map(s => s.value), [20000, 20001]);
  const below = await run('不超过200元', { lte: 20000 }, 'established');
  assert.equal(below.overall, 'rejected');
  assert.equal(below.reproducibility.intervals.A.samples[0].result, 'undetermined');
  assert.equal((await run('大于0元且不超过200元', { gt: 0, lte: 20000 }, 'established')).overall, 'pass');
  assert.equal((await run('超过200元且小于200.02元', { gt: 20000, lt: 20002 })).overall, 'pass');
  assert.equal((await run('超过200元且小于200.02元', { gt: 20000, lt: 20001 })).overall, 'rejected');
});
