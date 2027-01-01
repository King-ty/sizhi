import { test } from 'node:test';
import { existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { getNodeRuntimeDeps, resolveNodeResourceSource } from '../../cli/node-runtime.mjs';
import { nodeProofHost } from '../../adapters/node-proof.ts';
import { convertInteger, unitRatio, sourceCut } from '../../lib/ir/unit-scale.ts';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { intervalSlot, assessInterval } from '../../lib/selfcheck/interval-run.ts';
import { verificationRuns } from '../../lib/selfcheck/verification-runs.ts';
import { compileGoals } from '../../lib/proof/compile.ts';
import { scaledTerm } from '../../lib/proof/scale.ts';
import { loadIndex } from '../../lib/proof/resources.ts';
import { modelTarget } from '../../lib/collide/model-target.ts';

const deps = await getNodeRuntimeDeps('wasm');
const bridge = deps.bridge;
const commit = await bridge.getUpstreamCommit();
const withProof = { skip: !existsSync('public/proof/index.json') && 'Run build:proof for kernel cases' };
const host = nodeProofHost(resolveNodeResourceSource(undefined, { offline: true }));
const prefix = 'CnLaw.Semantics.RoadTraffic.VehicleMeasures.';
const spot = await bridge.getModelSpec(prefix + 'spotAmount');
const currency = 'CnLaw.Semantics.Economic.CentralBankAndBankingSupervision.PBOCCurrencyAndPolicy.rmbUnitsToFen';
const pass = async (req, runtime = deps) => {
  const r = await runSelfCheck(req, runtime);
  assert.equal(r.overall, 'pass', r.textDiagnostic.slice(0, 1000));
  return r;
};

test('known ratios are exact, symmetric and cannot reinterpret calendar or unknown quantities', () => {
  for (const [a, b, factor] of [['yuan', 'fen', 100], ['yuan', 'jiao', 10], ['fen', 'centiFen', 100],
    ['tonne', 'gram', 1000000], ['metre', 'centimetre', 100], ['hour', 'second', 3600],
    ['celsius', 'deciCelsius', 10], ['squareMetre', 'centiSquareMetre', 100]]) {
    assert.equal(convertInteger(200, unitRatio(a, b)), 200 * factor);
    assert.equal(convertInteger(200 * factor, unitRatio(b, a)), 200);
    assert.equal(convertInteger(-3, unitRatio(a, b)), -3 * factor);
    assert.match(convertInteger(2 * factor + 1, unitRatio(b, a)), /精确/);
  }
  assert.match(convertInteger(Number.MAX_SAFE_INTEGER, unitRatio('yuan', 'fen')), /超出/);
  assert.equal(convertInteger(9007199254740900, unitRatio('fen', 'yuan')), 90071992547409);
  assert.match(convertInteger(18050, unitRatio('fen', 'yuan')), /精确/);
  for (const [a, b] of [['day', 'workday'], ['hour', 'day'], ['month', 'day'], ['year', 'month'], ['yuan', 'person'],
    ['unknown', 'unknown'], [undefined, undefined], ['none', 'yuan'], ['gram', 'millimetre'], ['minute', 'minuteOfDay']]) {
    assert.equal(unitRatio(a, b), undefined);
  }
});

test('cut translation uses a ceiling on either side of zero and preserves the original lattice', () => {
  const scale = unitRatio('yuan', 'fen');
  for (const n of [-20001, -20000, -19999, -1, 0, 1, 19999, 20000, 20001, Number.MAX_SAFE_INTEGER]) {
    const x = sourceCut(n, scale);
    assert.ok(BigInt(x) * 100n >= BigInt(n) && BigInt(x - 1) * 100n < BigInt(n));
  }
  assert.equal(sourceCut(20001, scale), 201);
});

function money() {
  const text = '虚构记录中的金额总计200元。另记角位数字0角。另记分位数字0分钱。';
  return {
    variables: [{ id: 'money', unit: 'yuan', value: 200, evidence: [{ excerpt: '虚构记录中的金额总计200元。', materialId: 'm' }] }],
    caseMaterials: [{ id: 'm', text }], conclusion: 'established', logic: { op: 'var', id: 'B' },
    claims: [
      { id: 'A', modelId: currency, args: [{ ref: 'money' }, 0, 0], expectedResult: 20000,
        evidence: [{ argIndex: 1, materialId: 'm', excerpt: '另记角位数字0角。' }, { argIndex: 2, materialId: 'm', excerpt: '另记分位数字0分钱。' }] },
      { id: 'B', modelId: spot.id, args: [{ ref: 'money' }], expectedConclusion: 'established' },
    ],
  };
}

test('two unmodified models consume 200 yuan and 20000 fen, including exact reverse conversion', async () => {
  const req = money();
  const r = await pass(req);
  assert.deepEqual(r.reproducibility.sharedBindings.map(b => [b.argument, b.ratio.to]), [[200, 'yuan'], [20000, 'fen']]);
  assert.deepEqual(r.reproducibility.modelOutputs, { A: 20000, B: 'established' });
  assert.match(r.textDiagnostic, /元 × 100 → 分 · 200 → 20000/);
  assert.equal(r.keyFacts.dependence.groups[0].current, 200);
  Object.assign(req.variables[0], { unit: 'fen', value: 20000 });
  const reverse = await pass(req);
  assert.equal(reverse.keyFacts.dependence.groups[0].current, 20000);
  assert.notEqual(reverse.reportHash, r.reportHash);
  assert.deepEqual(reverse.reproducibility.sharedBindings.map(b => b.argument), [200, 20000]);
  req.variables[0].value = 18050;
  await assert.rejects(runSelfCheck(req, deps), /claims\[0\]\.args\[0\].*money.*精确/);
  Object.assign(req.variables[0], { unit: 'yuan', value: Number.MAX_SAFE_INTEGER });
  await assert.rejects(runSelfCheck(req, deps), /claims\[1\]\.args\[0\].*超出/);
});

test('an entire non-singleton range cannot be rounded even when both endpoints divide evenly', async () => {
  const ratio = unitRatio('centiFen', 'fen');
  const prepare = bounds => intervalSlot(spot, [{ interval: { ...bounds, unit: 'centiFen' } }], commit, 'A', { 0: ratio });
  for (const b of [{ gte: 2000000, lte: 2010000 }, { gte: 2000000 }, { lt: 2000001 }]) {
    assert.throws(() => prepare(b), /区间内有取值/);
  }
  const slot = prepare({ gt: 1999999, lt: 2000001 });
  const r = await assessInterval(slot, spot.id, [null], verificationRuns(deps, []), 'model');
  assert.deepEqual(r.samples, [{ value: 2000000, argument: 20000, result: 'established' }]);
  assert.throws(() => prepare({ gte: 2000001, lte: 2000001 }), /精确/);
  assert.throws(() => intervalSlot(spot, [{ interval: { unit: 'yuan', gte: 200 } }], commit, 'A'), /单位/);
});

test('a shared interval keeps integral yuan steps in the per-model and complete logic runs', async () => {
  const text = '虚构记录中的拟定金额为180元到220元。';
  const req = {
    conclusion: 'established', caseMaterials: [{ id: 'm', text }],
    variables: [{ id: 'fee', unit: 'yuan', interval: { gte: 180, lte: 220 }, evidence: [{ materialId: 'm', excerpt: text }] }],
    claims: ['spotAmount', 'equipmentFine'].map((m, i) => ({ id: i ? 'B' : 'A', modelId: prefix + m,
      args: [{ ref: 'fee' }], expectedResult: { possible: ['established', 'negated'] } })),
    logic: { op: 'or', args: ['A', 'B'].map(id => ({ op: 'var', id })) },
  };
  if (!spot.intervalProofs) {
    assert.equal((await runSelfCheck(req, deps)).overall, 'rejected');
    return;
  }
  const r = await pass(req);
  assert.equal(r.reproducibility.intervalLogic.assignments.length, 3);
  assert.ok(r.reproducibility.intervals.A.sourceCuts.includes(201));
  for (const row of Object.values(r.reproducibility.intervals)) {
    for (const s of row.samples) assert.equal(s.argument, s.value * 100);
  }
  Object.assign(req.variables[0], { unit: 'centiFen', interval: { gte: 1800000, lte: 2200000 } });
  const invalid = await runSelfCheck(req, deps);
  assert.equal(invalid.overall, 'rejected');
  assert.ok(invalid.checks.some(c => c.reason.includes('不能只换算两端')));
});

test('a shared hour and second input keeps one proof variable with separate scales in the Lean kernel', withProof, async () => {
  const text = '虚构记录中的事项持续1小时。登记的其他条件已经成立。';
  const evidence = argIndex => [{ argIndex, materialId: 'm', excerpt: '登记的其他条件已经成立。' }];
  // Z is an independent sufficient condition. The goal tests independence,
  // not the applicability of these unrelated provisions in one proceeding.
  const req = {
    conclusion: 'established', caseMaterials: [{ id: 'm', text }],
    variables: [{ id: 'time', unit: 'hour', value: 1, evidence: [{ materialId: 'm', excerpt: '虚构记录中的事项持续1小时。' }] }],
    claims: [
      { id: 'Z', modelId: 'CnLaw.Semantics.Counterterrorism.PlacementEducation.decisionSupervisionDuty',
        args: ['established'], evidence: evidence(0), expectedConclusion: 'established' },
      { id: 'A', modelId: 'CnLaw.Semantics.WorkplaceSafety.HazardResponse.advance',
        args: ['established', { ref: 'time' }], evidence: evidence(0), expectedConclusion: 'established' },
      { id: 'B', modelId: 'CnLaw.Semantics.Customs.Clearance.duration',
        args: [{ ref: 'time' }, 'established'], evidence: evidence(1), expectedConclusion: 'established' },
    ],
    logic: { op: 'or', args: ['Z', 'A', 'B'].map(id => ({ op: 'var', id })) },
  };
  const index = await loadIndex(host.source, host.pins, commit, req.claims.slice(1).map(c => c.modelId));
  const r = await pass(req, { ...deps, dependenceProof: { host: async () => host } });
  assert.deepEqual(r.reproducibility.sharedBindings.map(b => b.argument), [1, 3600]);
  const row = r.keyFacts.dependence.checks[0];
  if (!index.unitScaling) { assert.notEqual(row.status, 'proved'); return; }
  assert.equal(row.status, 'proved');
  assert.deepEqual(row.proof.goal.domains, ['nat']);
  assert.match(JSON.stringify(row.proof.goal.target), /\["scaleNat",\["x",0\],\["nat",3600\]\]/);
});

test('the collision goal quantifies the raw unit and rejects fractional or unavailable universal transforms', withProof, async () => {
  const index = await loadIndex(host.source, host.pins, commit, [spot.id]);
  const q = {
    knownNat: true, mode: 'strict-equivalence',
    rule: { format: 'rule-sandbox-rule', id: 'test', title: '虚构金额', effectKind: 'penalty',
      vars: [{ id: 'amount', label: '整元金额', type: 'int', unit: 'yuan' }],
      when: [{ kind: 'cmp', op: '<=', left: { kind: 'var', name: 'amount' }, right: { kind: 'int', value: 200 } }],
      unless: [], then: 'established' },
    targets: { version: 1, mode: 'single', models: [{ id: 'm', target: modelTarget(spot, commit),
      mapping: { modelId: spot.id, resultExtract: { kind: 'direct' },
        bindings: [{ argIndex: 0, source: 'var', varId: 'amount', factor: 100 }] } }] },
  };
  await assert.rejects(compileGoals(q, bridge, { ...index, unitScaling: false }), /证明组件/);
  if (index.unitScaling) {
    const [entry] = await compileGoals(q, bridge, index);
    assert.deepEqual(entry.goal.target[2], ['known', ['scaleNat', ['x', 0], ['nat', 100]]]);
  }
  assert.equal(scaledTerm(['x', 0], 'nat', unitRatio('fen', 'yuan'), index), undefined);
  assert.equal(scaledTerm(['x', 0], 'nat', { ...unitRatio('yuan', 'fen'), numerator: 10000 }, index), undefined);
});
