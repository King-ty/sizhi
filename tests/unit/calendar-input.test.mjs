import test from 'node:test';
import assert from 'node:assert/strict';
import { runModelUseCase } from '../../lib/app/usecases.ts';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';

const id = 'RuleGauge.Sources.Deepen.Inspection.ruleCK2016';
const date = { kind: 'int', unit: 'ymdKey', unitSource: { source: 'sizhi', inputRule: 'validYmd' } };

test('invalid calendar keys warn on either raw result and block only the affected claim', async () => {
  const deps = await getNodeRuntimeDeps('wasm');
  for (const [args, truth, index] of [[[20240230, 20390301], true, 0], [[20240229, 0], false, 1]]) {
    const run = await runModelUseCase(deps, id, args);
    assert.equal(run.result, truth);
    assert.equal(run.inputWarnings?.length, 1);
    const [warning] = run.inputWarnings;
    assert.equal(warning.modelId, id);
    assert.equal(warning.argIndex, index);
    assert.deepEqual(warning.path, []);
    assert.equal(warning.value, args[index]);
    assert.match(warning.reason, /公历/);
  }
  const good = await runModelUseCase(deps, id, [20240229, 20390301]);
  assert.equal(good.result, true);
  assert.equal(good.inputWarnings, undefined);
  const report = await runSelfCheck({
    claims: [
      { id: 'bad', modelId: id, args: [20240230, 20390301], expectedResult: true },
      { id: 'good', modelId: id, args: [20240229, 20390301], expectedResult: true },
    ],
    logic: { op: 'var', id: 'bad' }, conclusion: 'established',
  }, deps);
  assert.equal(report.overall, 'rejected');
  assert.deepEqual(report.reproducibility.modelOutputs, { good: true });
  assert.equal(report.computedConclusion, null);
  assert.deepEqual(report.keyFacts.irrelevant, []);
  assert.match(report.checks.find(c => c.code === 'model-truth' && !c.ok).reason, /claims\[0\]\.args\[0\].*20240230/);
  assert.ok(report.checks.some(c => c.ok && c.code === 'model-truth' && c.target.includes('good')));
});

test('walk reviewed date positions only, including option/list/struct and century boundaries', async () => {
  const { calendarWarnings } = await import('../../lib/bridge/calendar.ts');
  const params = [{ name: 'p', originalName: 'entries', kind: 'list', element: { kind: 'struct', fields: [
    { name: 'start', kind: 'option', item: date }, { name: 'sequence', kind: 'int', unit: 'day' },
    { name: 'special', kind: 'int', unit: 'ymdKey' }, { name: 'conflict', ...date, unitStatus: 'conflict' },
  ] } }];
  const check = (...values) => calendarWarnings(id, params, [values.map(start => ({ start, sequence: 0, special: 0, conflict: 0 }))]);
  assert.deepEqual(check(null, 10101, 20000229, 20240229, 20390301, 20240430, 20241231), []);
  const cases = [0, 19000229, 20230229, 20240230, 20241301, 20240012, 20240300, 20240431];
  const errors = check(...cases);
  assert.deepEqual(errors.map(w => w.value), cases);
  assert.deepEqual(errors[3].path, [3, 'start']);
  assert.match(errors[3].reason, /entries.*\[3\]\.start.*20240230/);
  const fixed = { ...date, name: 'd', unitSource: { ...date.unitSource, inputRule: 'validYmd8' } };
  assert.equal(calendarWarnings(id, [fixed], [10101]).length, 1);
  assert.equal(calendarWarnings(id, [fixed], [100000101]).length, 1);
});
