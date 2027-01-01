import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';

const deps = await getNodeRuntimeDeps('wasm');
const prefix = 'CnLaw.Semantics.RoadTraffic.VehicleMeasures.';
const guard = 'CnLaw.Semantics.Counterterrorism.PlacementEducation.decisionSupervisionDuty';
const covered = (await deps.bridge.getModelSpec(prefix + 'spotAmount')).intervalProofs?.[0]?.cells;
const pair = (fixed = false) => {
  const text = fixed ? '虚构记录中的拟定金额为200元。' : '虚构记录中的拟定金额为180元到220元。';
  return {
    conclusion: 'established', caseMaterials: [{ id: 'm', text }],
    variables: [{ id: 'fee', unit: 'fen', ...(fixed ? { value: 20000 } : { interval: { gte: 18000, lte: 22000 } }),
      evidence: [{ materialId: 'm', excerpt: text }] }],
    claims: ['spotAmount', 'equipmentFine'].map((model, i) => ({
      id: i === 0 ? 'A' : 'B', modelId: prefix + model, args: [{ ref: 'fee' }],
      ...(fixed ? { expectedConclusion: 'established' } : { expectedResult: { possible: ['established', 'negated'] } }),
    })),
    logic: { op: 'or', args: ['A', 'B'].map(id => ({ op: 'var', id })) },
  };
};
const verify = req => runSelfCheck(req, deps);
const pass = async req => {
  const result = await verify(req);
  assert.equal(result.overall, 'pass', result.textDiagnostic.slice(0, 1000));
  return result;
};

test('a repeated amount covers A or B even though neither claim has a fixed output', async () => {
  const req = pair();
  const original = structuredClone(req);
  const r = await verify(req);
  assert.deepEqual(req, original);
  if (!covered) {
    assert.equal(r.overall, 'rejected');
    return;
  }
  assert.equal(r.overall, 'pass', r.textDiagnostic.slice(0, 1000));
  assert.equal(r.computedConclusion, 'established');
  const { intervalLogic, modelOutputs, intervals } = r.reproducibility;
  assert.equal(intervalLogic.status, 'uniform');
  assert.equal(intervalLogic.groups.length, 1);
  assert.deepEqual(intervalLogic.groups[0].claims, ['A', 'B']);
  assert.equal(intervalLogic.assignments.length, 3);
  for (const id of ['A', 'B']) {
    assert.equal(intervals[id].status, 'mixed');
    assert.deepEqual(modelOutputs[id].possible.slice().sort(), ['established', 'negated']);
  }
  assert.equal((await verify(req)).reportHash, r.reportHash);
  req.logic.op = 'and';
  const and = await verify(req);
  assert.equal(and.overall, 'rejected');
  assert.equal(and.computedConclusion, null);
  assert.ok(and.reproducibility.intervalLogic.assignments.some(row => row.inputs['ref:fee'] === 20000));
});

test('equal ranges with separate identifiers or direct ranges do not force the same choice', async () => {
  if (!covered) return;
  const req = pair();
  req.variables.push({ ...structuredClone(req.variables[0]), id: 'other' });
  req.claims[1].args[0].ref = 'other';
  for (const direct of [false, true]) {
    if (direct) {
      const v = req.variables[0];
      for (const claim of req.claims) {
        claim.args[0] = { interval: { ...v.interval, unit: v.unit } };
        claim.evidence = [{ ...v.evidence[0], argIndex: 0 }];
      }
      delete req.variables;
    }
    const r = await verify(req);
    assert.equal(r.overall, 'rejected');
    assert.equal(r.reproducibility.intervalLogic.groups.length, 2);
    assert.equal(r.reproducibility.intervalLogic.status, 'mixed');
    const negative = r.reproducibility.intervalLogic.assignments.find(row => row.conclusion === 'negated');
    const [a, b] = Object.values(negative.inputs);
    assert.ok(a > 20000 && b < 20000);
  }
});

test('a request cannot pass with an incomplete output set or a false single claim', async () => {
  for (const possible of [['negated'], ['negated', 'negated'], ['negated', 'established', 'undetermined']]) {
    const req = pair();
    req.claims[0].expectedResult = { possible };
    assert.equal((await verify(req)).overall, 'rejected');
  }
  const req = pair();
  req.claims[0].expectedConclusion = 'established';
  assert.equal((await verify(req)).overall, 'rejected');
});

test('a definite amount is bound once and stays together for optional and mandatory inputs', async () => {
  const req = pair(true);
  const r = await pass(req);
  assert.equal(r.reproducibility.variables[0].value, 20000);
  assert.deepEqual(r.reproducibility.sharedBindings.map(b => [b.variable, b.claimId, b.argument]),
    [['fee', 'A', 20000], ['fee', 'B', 20000]]);
  assert.equal(r.keyFacts.joint.groups.length, 0);
  assert.equal(r.keyFacts.dependence.groups[0].refs.length, 2);
  req.variables[0].evidence[0].excerpt = '虚构记录中的拟定金额为201元。';
  assert.equal((await verify(req)).overall, 'rejected');
  req.variables[0].evidence = [];
  assert.equal((await verify(req)).overall, 'rejected');
});

test('a declared fact is omitted at all references at once and identifiers are scoped to the request', async () => {
  const req = pair(true);
  const text = '虚构记录中的主体经核对为人民检察院。';
  req.caseMaterials[0].text = text;
  req.variables = [{ id: 'one', value: 'established', evidence: [{ materialId: 'm', excerpt: text }] }];
  for (const c of req.claims) {
    c.args[0].ref = 'one';
    c.modelId = guard;
  }
  const r = await pass(req);
  assert.equal(r.keyFacts.joint.groups.length, 1);
  assert.equal(r.keyFacts.critical.length, 2);
  assert.equal(r.keyFacts.joint.attempts[0].conclusion, 'undetermined');
  req.variables.push({ ...req.variables[0], id: 'two' });
  req.claims[1].args[0].ref = 'two';
  const independent = await pass(req);
  assert.equal(independent.keyFacts.joint.groups.length, 2);
  assert.notEqual(independent.reportHash, r.reportHash);
  delete req.variables;
  await assert.rejects(verify(req), /没有对应/);
});

test('unknown, duplicated, unused, mistyped, ambiguous and forged bindings fail at the input boundary', async () => {
  for (const change of [
    q => q.variables.push(q.variables[0]),
    q => q.variables.push({ ...q.variables[0], id: 'unused' }),
    q => { q.variables[0].id = 'other'; },
    q => { q.variables[0].value = '20000'; },
    q => { q.variables[0].interval = { gt: 1 }; },
    q => { q.variables[0].unit = 'day'; },
    q => { delete q.variables[0].unit; },
    q => { q.claims[0].modelId = guard; },
    q => { q.claims[0].args[0].value = 1; },
    q => { q.claims[0].evidence = [{ argIndex: 0, excerpt: '200元' }]; },
    q => { q.claims[0].shared = { 0: 'other' }; },
  ]) {
    const req = pair(true);
    change(req);
    await assert.rejects(verify(req), e => e.stage === 'input');
  }
});
