import test from 'node:test';
import assert from 'node:assert/strict';
import { checkEvidence } from '../../lib/selfcheck/evidence.ts';
import { runSelfCheck, validateSelfCheckRequest } from '../../lib/selfcheck/engine.ts';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';

const id = 'CnLaw.Semantics.OccupationalDisease.preEvaluationReviewDeadline';
const raw = '合成记录载明本次审核用时共42个自然日，其中30个工作日。';
const basis = '本次审核期限按自然日计算。';
const packet = (unit = 'day', n = 42, text = raw, rule = unit === 'day' ? basis : '本次审核期限按工作日计算。') => {
  const expectedConclusion = n <= 30 ? 'established' : 'negated';
  return {
    claims: [{ id: 'A', modelId: id, args: [n], expectedConclusion, evidence: [
      { argIndex: 0, materialId: 'data', excerpt: text, period: { unit, basis: { materialId: 'rule', excerpt: rule } } },
    ] }],
    caseMaterials: [{ id: 'data', text }, { id: 'rule', text: rule }],
    logic: { op: 'var', id: 'A' }, conclusion: expectedConclusion,
  };
};
const first = r => r.claims[0].evidence[0];

test('explicit period facts and basis are independent of the 30-day model decision', async () => {
  const deps = await getNodeRuntimeDeps('wasm');
  for (const [unit, n, verdict] of [['day', 42, 'negated'], ['workday', 30, 'established']]) {
    const r = await runSelfCheck(packet(unit, n), deps);
    assert.equal(r.overall, 'pass');
    assert.equal(r.computedConclusion, verdict);
    assert.equal(r.reproducibility.modelOutputs.A, verdict);
    const hit = r.checks.find(c => c.actual?.numeric).actual;
    assert.equal(hit.numeric.modelUnit, unit);
    assert.equal(hit.numeric.value, n);
    assert.equal(hit.period.unit, unit);
    assert.equal(hit.period.basis.materialId, 'rule');
    assert.equal(hit.period.basis.start, 0);
  }
  const missing = packet();
  delete first(missing).period.basis;
  const r = await runSelfCheck(missing, deps);
  assert.equal(r.overall, 'rejected');
  assert.ok(r.checks.some(c => c.ok && c.actual?.numeric?.value === 42));
  assert.ok(r.checks.some(c => !c.ok && /计期依据/.test(c.reason)));
  assert.deepEqual(r.keyFacts.irrelevant, []);
});

test('no ungrounded selection, implicit days, wrong units, dates-only or contradictory review', async () => {
  const deps = await getNodeRuntimeDeps('wasm');
  const legacy = packet();
  delete first(legacy).period;
  const dangling = packet();
  first(dangling).period.basis.materialId = 'unknown';
  const truncated = packet();
  truncated.caseMaterials[1].text = '不得采用以下规定：' + basis;
  const duplicate = packet();
  duplicate.claims.push({ ...packet('workday', 30).claims[0], id: 'B' });
  duplicate.caseMaterials.push({ id: 'rule2', text: '本次审核期限按工作日计算。' });
  duplicate.claims[1].evidence[0].period.basis.materialId = 'rule2';
  duplicate.logic = { op: 'and', args: [duplicate.logic, { op: 'var', id: 'B' }] };
  for (const input of [
    packet('workday', 42), packet('day', 30), legacy, dangling, truncated, duplicate,
    packet('day', 42, '记录审核用时42天。'), packet('day', 42, '记录编号42自然日序号。'), packet('day', 42, '同一材料从2024年1月1日至2024年2月12日。'),
    packet('day', 42, raw, '本次审核期限按工作日计算。'), packet('day', 42, raw, raw),
    packet('day', 42, raw, '本次审核不得按自然日计算。'), packet('day', 42, raw, '本次审核记录共42个自然日。'),
  ]) {
    const r = await runSelfCheck(input, deps);
    assert.equal(r.overall, 'rejected');
    assert.ok(r.checks.some(c => !c.ok && c.code === 'evidence-anchor' && c.reason.includes('待核')));
    assert.deepEqual(r.keyFacts.irrelevant, []);
  }
  for (const extra of [{ unit: 'year' }, { guessed: true }, { unit: 'day', basis: { wrong: 1 } }]) {
    const r = packet();
    first(r).period = extra;
    assert.throws(() => validateSelfCheckRequest(r), /period/);
  }
});

test('the reviewed procurement model uses two ordinals and an allowance on one common axis', async () => {
  const deps = await getNodeRuntimeDeps('wasm');
  const modelId = 'RuleGauge.Sources.Fulfil.Procedure.ruleGPR029';
  const spec = await deps.bridge.getModelSpec(modelId);
  assert.deepEqual(spec.params.slice(0, 3).map(p => p.unit),
    ['calendarOrWorkdayIndex', 'calendarOrWorkdayIndex', 'calendarOrWorkday']);
  for (const unit of ['day', 'workday']) {
    const label = unit === 'day' ? '自然日' : '工作日';
    const note = '本次事项按' + label + '计算。';
    const excerpts = ['起始' + label + '序号为10', '完成' + label + '序号为40', '许可用时为30个' + label];
    const evidence = excerpts.map((excerpt, argIndex) => ({ excerpt, argIndex, materialId: 'm',
      period: { unit, basis: { materialId: 'r', excerpt: note } } }));
    const check = () => {
      const checks = [];
      checkEvidence({ claims: [{ modelId, id: 'C', args: [10, 40, 30], evidence }],
        caseMaterials: [{ id: 'm', text: excerpts.join('。') }, { id: 'r', text: note }] }, new Map([[modelId, spec]]), checks);
      return checks;
    };
    assert.deepEqual(check().filter(c => !c.ok), []);
    evidence[2].period.unit = unit === 'day' ? 'workday' : 'day';
    assert.ok(check().some(c => !c.ok && c.reason.includes('冲突')));
    evidence[2].period.unit = unit;
    evidence[1].excerpt = excerpts[1] = '完成用时为40个' + label;
    assert.ok(check().some(c => !c.ok));
  }
});

test('periodId disambiguates independent timelines, regardless of excerpt overlap or claim order', async () => {
  const deps = await getNodeRuntimeDeps('wasm');
  for (const overlap of [false, true]) for (const reverse of [false, true]) {
    const a = '甲项审核用时42个自然日', b = '乙项审核用时30个工作日', record = a + '，' + b + '。';
    const input = packet('day', 42, record);
    const other = packet('workday', 30, record);
    other.claims[0].id = 'B';
    first(other).period.basis.materialId = other.caseMaterials[1].id = 'other';
    if (!overlap) { first(input).excerpt = a; first(other).excerpt = b; }
    const pa = first(input).period, pb = first(other).period;
    input.caseMaterials.push(other.caseMaterials[1]);
    input.claims.push(other.claims[0]);
    input.logic = { op: 'and', args: [input.logic, { op: 'var', id: 'B' }] };
    if (reverse) input.claims.reverse();
    const run = () => runSelfCheck(input, deps);
    assert.equal((await run()).overall, 'rejected');
    pa.periodId = '甲';
    assert.equal((await run()).overall, 'rejected');
    pb.periodId = '甲';
    const same = await run();
    assert.equal(same.overall, 'rejected');
    assert.ok(same.checks.some(c => !c.ok && /同一 periodId/.test(c.reason)));
    pb.periodId = '乙';
    const result = await run();
    assert.equal(result.overall, 'pass');
    assert.deepEqual(result.checks.filter(c => c.actual?.numeric).map(c => c.actual.period.periodId).sort(), ['乙', '甲']);
  }
  for (const periodId of [null, 4, '', ' ', ' 甲']) {
    const input = packet();
    first(input).period.periodId = periodId;
    assert.throws(() => validateSelfCheckRequest(input), /periodId/);
  }
});
