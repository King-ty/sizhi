import test from 'node:test';
import assert from 'node:assert/strict';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { eliminateFacts } from '../../lib/selfcheck/elimination.ts';

const modelId = 'CnLaw.Semantics.AdministrativePenalty.DecisionRules.mitigationRequired';
const first = 'voluntarilyRemovedOrReduced';
const second = 'coercedOrTricked';
const unknown = 'undetermined', yes = 'established';
const make = (a = yes, b = unknown) => {
  const excerpt = '虚构记录中当事人主动消除了危害后果，其他事实按测试设定。';
  const facts = { [first]: a, [second]: b, volunteeredUnknownViolation: unknown,
    cooperatedWithMerit: unknown, prescribedElsewhere: unknown };
  return { claims: [{ id: 'A', modelId, args: [facts], expectedConclusion: yes,
    evidence: [{ excerpt, materialId: 'm', argIndex: 0 }] }],
  logic: { op: 'var', id: 'A' }, conclusion: yes, caseMaterials: [{ id: 'm', text: excerpt }] };
};

test('real five-field model identifies the critical field and recomputes the entire conclusion', async () => {
  const deps = await getNodeRuntimeDeps();
  const request = make();
  const before = structuredClone(request);
  const result = await runSelfCheck(request, deps);
  assert.equal(result.overall, 'pass');
  assert.deepEqual(request, before);
  assert.deepEqual(result.keyFacts.critical.map(f => [f.path, f.value, f.variantConclusion]), [[[first], yes, unknown]]);
  assert.equal(result.keyFacts.joint.excluded.length, 4);
  assert.ok(result.textDiagnostic.includes(first));
  const direct = await deps.bridge.run(modelId, make(unknown).claims[0].args);
  assert.equal(direct.result, unknown);
  const duplicate = make();
  duplicate.claims.push({ ...duplicate.claims[0], id: 'B' });
  duplicate.logic = { op: 'or', args: [duplicate.logic, { op: 'var', id: 'B' }] };
  const linked = await runSelfCheck(duplicate, deps);
  assert.equal(linked.keyFacts.joint.groups.length, 1);
  assert.deepEqual(linked.keyFacts.joint.groups[0].refs.map(r => r.path), [[first], [first]]);
  assert.equal(linked.keyFacts.joint.attempts[0].conclusion, unknown);
});

test('two alternatives in the same struct require one retained fact and respect the joint budget', async () => {
  const deps = await getNodeRuntimeDeps();
  const request = make(yes, yes);
  const result = await runSelfCheck(request, deps);
  assert.equal(result.overall, 'pass');
  const { joint, critical, irrelevant } = result.keyFacts;
  assert.equal(critical.length, 0);
  assert.deepEqual(irrelevant.map(f => f.path), [[first], [second]]);
  assert.deepEqual(joint.requireOneOf, [['f1', 'f2']]);
  assert.deepEqual(joint.attempts.map(x => x.conclusion), [yes, yes, unknown]);
  const limited = (await runSelfCheck(request, { ...deps, jointBudget: 0 })).keyFacts.joint;
  assert.equal(limited.stop, 'budget');
  assert.equal(limited.untestedSets, 1);
  assert.deepEqual(limited.requireOneOf, []);
  assert.ok(limited.alternatives.every(x => x.omit.length === 1));
});

test('list and tuple positions are kept distinct, even if all their leaves have the same value', async () => {
  const tri = { kind: 'tri' };
  const param = { name: 'p0', kind: 'list', element: { kind: 'tuple', items: [tri, { kind: 'option-int' }] } };
  const req = make();
  const original = [[yes, 0], [yes, null]];
  req.claims[0].args = [original];
  const observed = [];
  const result = await eliminateFacts({
    req, specs: new Map([[modelId, { params: [param] }]]),
    verified: new Map([['A', [[]]]]), actualResults: { A: yes }, computedConclusion: yes, orGroups: [],
    runs: { model: async (_, args) => { observed.push(args[0]); return yes; }, logic: async () => yes },
  });
  assert.deepEqual(observed[0], [[unknown, 0], [yes, null]]);
  assert.deepEqual(observed[1], [[yes, null], [yes, null]]);
  assert.deepEqual(observed[2], [[yes, 0], [unknown, null]]);
  assert.deepEqual(result.joint.excluded[0].path, [1, 1]);
  assert.deepEqual(original, [[yes, 0], [yes, null]]);
  assert.equal(result.joint.untestedSets, 0);
});

test('the same nested fact in two claims varies together through the real OR formula', async () => {
  const deps = await getNodeRuntimeDeps();
  const request = make();
  request.claims.push({ ...structuredClone(request.claims[0]), id: 'B' });
  request.logic = { op: 'or', args: [{ op: 'var', id: 'A' }, { op: 'var', id: 'B' }] };
  const before = structuredClone(request);
  const result = await runSelfCheck(request, deps);
  assert.equal(result.overall, 'pass');
  assert.equal(result.keyFacts.joint.groups.length, 1);
  assert.deepEqual(result.keyFacts.joint.groups[0].refs.map(r => [r.claimId, r.argIndex, r.path]),
    [['A', 0, [first]], ['B', 0, [first]]]);
  assert.deepEqual(result.keyFacts.joint.attempts.map(row => row.conclusion), [unknown]);
  assert.equal(result.keyFacts.critical.length, 2);
  assert.deepEqual(request, before);
});

test('omitting an optional record dominates its child, with no spurious null in the original', async () => {
  const param = { name: 'p0', kind: 'option', item: { kind: 'struct', fields: [{ name: 'status', kind: 'tri' }] } };
  const req = make();
  req.claims[0].args = [{ status: yes }];
  const observed = [];
  const result = await eliminateFacts({
    req, specs: new Map([[modelId, { params: [param] }]]),
    verified: new Map([['A', [[]]]]), actualResults: { A: yes }, computedConclusion: yes, orGroups: [],
    runs: { model: async (_, args) => { observed.push(args[0]); return yes; }, logic: async () => yes },
  });
  assert.deepEqual(observed, [null, { status: unknown }, null]);
  assert.equal(result.joint.untestedSets, 0);
  assert.deepEqual(req.claims[0].args, [{ status: yes }]);
});

test('a large list discloses the individual positions skipped by the cap', async () => {
  const param = { name: 'p0', kind: 'list', element: { kind: 'tri' } };
  const req = make();
  req.claims[0].args = [Array(258).fill(yes)];
  const result = await eliminateFacts({
    req, specs: new Map([[modelId, { params: [param] }]]),
    verified: new Map([['A', [[]]]]), actualResults: { A: yes }, computedConclusion: yes, orGroups: [], jointBudget: 1,
    runs: { model: async (_, args) => {
      assert.deepEqual(args[0].slice(-2), [yes, yes]);
      return yes;
    }, logic: async () => yes },
  });
  assert.equal(result.joint.stop, 'budget');
  assert.deepEqual(result.joint.excluded.map(x => [x.reason, x.path]), [['budget', [256]], ['budget', [257]]]);
  assert.equal(result.joint.attempts.length, 257);
});
