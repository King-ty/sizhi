import assert from 'node:assert/strict';
import test from 'node:test';
import { runModelUseCase } from '../../lib/app/usecases.ts';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { indexNumbers, matchNumber } from '../../lib/verify/numbers.ts';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { parseExactJson } from '../../lib/bridge/model-arguments.ts';
import { trialErrors } from '../../web/trial-draft.ts';

const modelId = 'CnLaw.Semantics.CivilCommercial.TrademarkLaw.ExaminationAndOpposition.art33OppositionStandingAndWindow';
const named = (submittedAt, deadlineAt) => ({ format: 'sizhi-clock-v1', submittedAt, deadlineAt });
const args = filingClock => [{ op: 'lit', value: 'workday' }, {
  publicationDate: { year: 2025, month: 1, day: 1 }, filingDate: { year: 2025, month: 4, day: 1 }, filingClock,
  isPriorRightHolderOrInterested: 'negated', assertsRelativeGround: 'negated', assertsAbsoluteGround: 'established',
}];

test('named and integer clocks reach Lean as the same minute pair, with an auditable input', async () => {
  const deps = await getNodeRuntimeDeps('wasm');
  const spec = await deps.bridge.getModelSpec(modelId);
  for (const [a, b, pair, result] of [
    ['11:00', '24:00', [660, 1440], 'established'], ['11:00', '10:00', [660, 600], 'negated'],
    ['00:11', '00:00', [11, 0], 'negated'], ['24:00', '00:00', [1440, 0], 'negated'],
    ['00:00', '00:00', [0, 0], 'established'],
  ]) {
    const input = args(named(a, b));
    assert.deepEqual(trialErrors(spec.params, input), [null, null]);
    const actual = await runModelUseCase(deps, modelId, input);
    const old = await runModelUseCase(deps, modelId, args(pair));
    assert.equal(old.result, result);
    assert.equal(old.clockConversions, undefined);
    assert.equal(actual.result, old.result);
    assert.deepEqual(input, args(named(a, b)));
    const [line] = actual.clockConversions;
    assert.deepEqual(line.path, ['filingClock']);
    assert.equal(line.argIndex, 1);
    assert.deepEqual(line.input, named(a, b));
    assert.deepEqual(line.minutes, pair);
    assert.ok(line.calculation.includes(a) && line.calculation.includes(b));
  }
  for (const raw of [null, [1441, 1440]]) assert.equal((await runModelUseCase(deps, modelId, args(raw))).result, 'undetermined');
  for (const raw of [named('24:01', '00:00'), named('11:60', '00:00'), named('9:05', '10:00'), named('11:00', ''),
    { submittedAt: '09:00' }, { ...named('10:00', '10:01'), 1: 600 }, { ...named('10:00', '10:01'), format: 'future' }]) {
    await assert.rejects(runModelUseCase(deps, modelId, args(raw)), /filingClock/);
    assert.match(trialErrors(spec.params, args(raw))[1], /filingClock/);
  }
  assert.throws(() => parseExactJson('{"deadlineAt":"12:00","deadlineAt":"24:00"}'), /重复/);
});

test('clock evidence and replay keep the exact original, including 24:00', async () => {
  const deps = await getNodeRuntimeDeps('wasm');
  const text = '合成日历全部为工作日。公告于2025年1月1日，2025年4月1日11:00提交，24:00截止。';
  const request = { claims: [{ id: 'A', modelId, args: args(named('11:00', '24:00')), expectedConclusion: 'established',
    evidence: [0, 1].map(argIndex => ({ argIndex, materialId: 'm', excerpt: text })) }],
    caseMaterials: [{ id: 'm', text }], logic: { op: 'var', id: 'A' }, conclusion: 'established' };
  const one = await runSelfCheck(request, deps);
  assert.equal(one.overall, 'pass');
  assert.equal(one.reportHash, (await runSelfCheck(JSON.parse(JSON.stringify(request)), deps)).reportHash);
  assert.match(one.textDiagnostic, /11:00.*660.*24:00.*1440/);
  assert.deepEqual(one.reproducibility.clockConversions[0].minutes, [660, 1440]);
  request.claims[0].args = args([660, 1440]);
  const raw = await runSelfCheck(request, deps);
  assert.equal(raw.overall, 'pass');
  assert.notEqual(raw.reportHash, one.reportHash);
  assert.equal(raw.reproducibility.clockConversions, undefined);
  request.caseMaterials[0].text = text.replace('24:00', '00:00');
  for (const e of request.claims[0].evidence) e.excerpt = request.caseMaterials[0].text;
  assert.equal((await runSelfCheck(request, deps)).overall, 'rejected');
});

test('clock evidence does not turn into a duration or a partial time', () => {
  const text = '📝记录11:00，24：00。';
  const numbers = indexNumbers(text, 0, text.length, new Set(['minuteOfDay', 'minute']));
  assert.deepEqual([...numbers.get('minuteOfDay').keys()], [660, 1440]);
  assert.equal(numbers.get('minute').size, 0);
  for (const raw of ['11:00', '提交时间：11:00', '2025-04-01 11:00', '距零点660分钟', '零点后660分钟']) assert.ok(matchNumber(raw, 660, 'minuteOfDay').ok, raw);
  for (const raw of ['111:00', '11:00:22', '约11:00', '11:00左右', '11:00.5', '11:00至12:00', '11:00:00']) {
    assert.equal(matchNumber(raw, 660, 'minuteOfDay').ok, false, raw);
  }
  assert.equal(matchNumber(text, 660, 'minuteOfDay', 5).ok, false);
});

test('only reviewed positions accept pairs on a timeline carrying multiple roles', async () => {
  const { resolveFilingClocks } = await import('../../lib/bridge/filing-clock.ts');
  const { sampleArgsForParams } = await import('../../lib/bridge/param-defaults.ts');
  const deps = await getNodeRuntimeDeps('wasm');
  const timeline = modelId.slice(0, modelId.lastIndexOf('.') + 1) + 'art34RefusalReviewTimeline';
  const { params } = await deps.bridge.getModelSpec(timeline);
  const input = sampleArgsForParams(params);
  input[7] = named('09:00', '13:00');
  input[8] = named('10:00', '18:00');
  input[9] = named('12:00', '24:00');
  const { args, conversions } = resolveFilingClocks(params, input);
  assert.deepEqual(conversions.map(c => c.argIndex), [7, 9]);
  assert.deepEqual(args.slice(7), [[540, 780], input[8], [720, 1440]]);
  await assert.rejects(runModelUseCase(deps, timeline, input), /二元|数组|元组/);
  const scalar = { kind: 'int', unit: 'minuteOfDay' };
  const unmarked = { kind: 'tuple', items: [scalar, scalar] };
  assert.deepEqual(resolveFilingClocks([scalar, unmarked], [input[7], input[7]]).conversions, []);
  const old = args.slice();
  old[8] = null;
  assert.equal((await runModelUseCase(deps, timeline, old)).status, 'ok');
});
