import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchNumber, indexNumbers, numberIndex } from '../../lib/verify/numbers.ts';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';

test('neither endpoint can be recovered by shortening a span or indexing nested fields', () => {
  for (const raw of ['180至220元', '180元至220元', '180元到220元', '180到220元', '180 元 到\n220 元',
    '一百八十元到二百二十元', '１８０元～２２０元', '180元—220元', '180元-220元', '180元 - 220元',
    '180元5角到220元5角', '180.5到220.5元']) {
    const text = '虚构金额为' + raw + '，按此核对。';
    const source = numberIndex(text);
    const fields = indexNumbers(source, 0, text.length, new Set(['fen', 'yuan', 'none']));
    assert.ok([...fields.values()].every(m => m.size === 0), raw);
    for (const n of [18000, 22000, 18050, 22050]) assert.equal(matchNumber(source, n, 'fen').ok, false, raw);
    const at = text.indexOf('220');
    if (at > 0) {
      assert.equal(matchNumber(source, 18000, 'fen', 0, at - 1).ok, false);
      assert.equal(matchNumber(source, 22000, 'fen', at).ok, false);
    }
  }
  assert.equal(matchNumber('拟罚款180元到220元，最后确认金额为180元。', 18000, 'fen').match.start, '拟罚款180元到220元，最后确认金额为'.length);
  assert.equal(matchNumber('已收180元，另付220元。', 18000, 'fen').ok, true);
});

test('WASM receives the same scalar, but the excerpt must actually prove that amount', async () => {
  const modelId = 'CnLaw.Semantics.RoadTraffic.VehicleMeasures.spotAmount';
  const deps = await getNodeRuntimeDeps('wasm');
  for (const raw of ['180至220元', '180到220元', '180元至220元', '180元到220元']) {
    const text = '拟罚款金额为' + raw + '，待进一步核对。';
    for (const n of [18000, 22000]) {
      const conclusion = n === 18000 ? 'established' : 'negated';
      for (const excerpt of [text, n === 18000 ? text.slice(0, text.search(/到|至/)) : '220元，待进一步核对。']) {
        const result = await runSelfCheck({ conclusion, logic: { op: 'var', id: 'A' }, caseMaterials: [{ id: 'm', text }],
          claims: [{ id: 'A', modelId, args: [n], expectedConclusion: conclusion, evidence: [{ argIndex: 0, excerpt }] }] }, deps);
        assert.equal(result.computedConclusion, conclusion);
        assert.equal(result.overall, 'rejected');
        assert.deepEqual(result.checks.filter(c => !c.ok).map(c => c.code), ['evidence-anchor']);
      }
    }
  }
});
