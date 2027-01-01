import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchNumber, numberIndex, indexNumbers } from '../../lib/verify/numbers.ts';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';

test('compound money retains exact original offsets across spaces or a single line break', () => {
  for (const [raw, n] of [['200元5角', 20050], ['200元 5角', 20050], ['200元\n5角', 20050],
    ['200 元 \r\n 5 角 3 分', 20053], ['负贰佰圆　伍角 叁分', -20053], ['一元 零五分', 105], ['3角 2分', 32]]) {
    const text = '原文记载' + raw + '。';
    const hit = matchNumber(text, n, 'fen');
    assert.ok(hit.ok, raw);
    assert.equal(hit.match.raw, raw);
    assert.equal(text.slice(hit.match.start, hit.match.end), raw);
    assert.deepEqual([...indexNumbers(numberIndex(text), 0, text.length, new Set(['fen'])).get('fen').keys()], [n]);
    for (const partial of [20000, 50, 30, 5, 3, 2]) assert.equal(matchNumber(text, partial, 'fen').ok, false);
  }
  assert.ok(matchNumber('收到200元，另收5角', 20000, 'fen').ok);
  assert.ok(matchNumber('收到200元，另收5角', 50, 'fen').ok);
  assert.equal(matchNumber('收到200元，另收5角', 20050, 'fen').ok, false);
  assert.ok(matchNumber('200元 5分钟', 5, 'minute').ok);
  assert.ok(matchNumber('200元 5分钟', 20000, 'fen').ok);
});

test('ambiguous or malformed currency never yields a fragment', () => {
  for (const text of ['200元\t5角', '200元\n\n5角', '200元\n5角\n3分', '200元 5角 3角', '200元5分 3角',
    '200元 15角', '200元 5角 3分 3分', '200.5元 5角', '200元 5.5角', '200元 5\t角']) {
    for (const n of [20000, 20050, 20053, 20055, 50, 30, 3, 5]) assert.equal(matchNumber(text, n, 'fen').ok, false, text);
  }
  assert.match(matchNumber('200元\t5角', 20000, 'fen').reason, /跨栏/);
  assert.equal(matchNumber('200元 5角', 20000, 'fen', 0, 4).ok, false);
  assert.equal(matchNumber('200元 5角', 50, 'fen', 5).ok, false);
});

test('the WASM amount model checks only the complete value even for a shortened excerpt', async () => {
  const deps = await getNodeRuntimeDeps('wasm');
  const modelId = 'CnLaw.Semantics.RoadTraffic.VehicleMeasures.spotAmount';
  for (const sep of ['', ' ', '\n', '\t', '\n\n']) {
    const text = '虚构金额为200元' + sep + '5角。';
    for (const n of [20050, 20000]) {
      const conclusion = n === 20050 ? 'negated' : 'established';
      const excerpt = n === 20000 ? '虚构金额为200元' : text;
      const report = await runSelfCheck({ conclusion, logic: { op: 'var', id: 'A' }, caseMaterials: [{ id: 'm', text }],
        claims: [{ id: 'A', modelId, args: [n], expectedConclusion: conclusion, evidence: [{ argIndex: 0, excerpt }] }] }, deps);
      assert.equal(report.computedConclusion, conclusion);
      assert.equal(report.overall, n === 20050 && ['', ' ', '\n'].includes(sep) ? 'pass' : 'rejected');
    }
  }
});
