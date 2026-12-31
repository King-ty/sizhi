import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';

const deps = await getNodeRuntimeDeps();
const modelId = 'CnLaw.Semantics.Counterterrorism.PlacementEducation.decisionSupervisionDuty';
const a = { op: 'var', id: 'A' }, b = { op: 'var', id: 'B' }, c = { op: 'var', id: 'C' };
const or = (...args) => ({ op: 'or', args });
const and = (...args) => ({ op: 'and', args });
const request = (logic, ids = ['A', 'B']) => {
  const claims = ids.map(id => ({
    id, modelId, args: ['established'], expectedConclusion: 'established',
    evidence: [{ argIndex: 0, materialId: 'record', excerpt: `记录${id}中的主体经核对为人民检察院` }],
  }));
  return { claims, logic, conclusion: 'established',
    caseMaterials: [{ id: 'record', text: claims.map(x => x.evidence[0].excerpt).join('。') }] };
};
const run = async (req, runtime = deps) => {
  const result = await runSelfCheck(req, runtime);
  assert.equal(result.overall, 'pass', result.textDiagnostic.slice(0, 1200));
  return result;
};

test('同一个材料中的独立 A OR B 至少选一项。把相同事实重复写成两条时必须一起置未知', async () => {
  const req = request(or(a, b));
  const r = await run(req);
  const { irrelevant, critical, joint } = r.keyFacts;
  assert.equal(irrelevant.length, 2);
  assert.equal(critical.length, 0);
  assert.deepEqual(joint.attempts.map(t => t.unchanged), [true, true, false]);
  assert.deepEqual(joint.requireOneOf, [['f1', 'f2']]);
  assert.deepEqual(joint.alternatives.map(set => set.retain[0]).sort(), ['f1', 'f2']);
  assert.equal(joint.untestedSets, 0);
  assert.match(r.textDiagnostic, /至少核实一项/);
  assert.match(r.textDiagnostic, /其余输入不变时，单独缺少这一项不影响结论/);
  req.claims[1].evidence = structuredClone(req.claims[0].evidence);
  const duplicate = await run(req);
  assert.equal(duplicate.keyFacts.joint.groups.length, 1);
  assert.equal(duplicate.keyFacts.joint.groups[0].refs.length, 2);
  assert.equal(duplicate.keyFacts.critical.length, 2);
  assert.equal(duplicate.keyFacts.irrelevant.length, 0);
  assert.equal(duplicate.keyFacts.joint.attempts[0].conclusion, 'undetermined');
});

test('(A AND B) OR C 仅建议实际重算过的 C 或 A+B，逐一独立调用 Lean 复核', async () => {
  const req = request(or(and(a, b), c), ['A', 'B', 'C']);
  const r = await run(req);
  const { attempts, alternatives } = r.keyFacts.joint;
  assert.equal(attempts.length, 7);
  assert.deepEqual(alternatives.map(s => s.retain), [['f3'], ['f1', 'f2']]);
  for (const row of attempts) {
    const outputs = {};
    for (const [i, claim] of req.claims.entries()) {
      const args = row.unknown.includes(`f${i + 1}`) ? ['undetermined'] : claim.args;
      outputs[claim.id] = (await deps.bridge.run(modelId, args)).result;
    }
    assert.equal(await deps.logicEval(req.logic, outputs), row.conclusion);
  }
});

test('单模型内部的替代事实也被检出。同一原话、相同值但参数语义不同须分开', async () => {
  const req = request(a, ['A']);
  req.claims[0].modelId = 'CnLaw.Semantics.EarthquakeMitigation.majorBinding';
  req.claims[0].args = ['established', 'established'];
  const excerpt = '材料记载对社会的价值与影响均重大';
  req.caseMaterials[0].text = excerpt;
  req.claims[0].evidence = [0, 1].map(argIndex => ({ argIndex, materialId: 'record', excerpt }));
  const r = await run(req);
  assert.equal(r.keyFacts.joint.groups.length, 2);
  assert.deepEqual(r.keyFacts.joint.requireOneOf, [['f1', 'f2']]);
  assert.equal(r.keyFacts.joint.attempts.at(-1).conclusion, 'undetermined');
});

test('已未知参数不虚构核实结论，不可置未知类型另列，证据和未定结论关口仍保留', async () => {
  const req = request(or(a, b));
  for (const claim of req.claims) Object.assign(claim, { args: ['undetermined'], expectedConclusion: 'undetermined', evidence: [] });
  const rejected = await runSelfCheck(req, deps);
  assert.equal(rejected.overall, 'rejected');
  assert.equal(rejected.keyFacts.joint, undefined);
  req.claims.push(request(c, ['C']).claims[0]);
  req.logic = or(a, b, c);
  req.caseMaterials[0].text += '。' + req.claims[2].evidence[0].excerpt;
  const result = await run(req);
  assert.deepEqual(result.keyFacts.joint.excluded.map(p => p.reason), ['already-unknown', 'already-unknown']);
  const enums = JSON.parse(fs.readFileSync('qa-data/catalog.json', 'utf8')).models;
  const nonTri = enums.find(m => m.sourceStatus === 'verified' && m.result.kind === 'tri'
    && m.params.length === 1 && m.params[0].kind === 'enum' && m.params[0].values?.length);
  assert.ok(nonTri);
  const item = request(a, ['A']);
  const value = nonTri.params[0].values[0];
  const expected = (await deps.bridge.run(nonTri.id, [value])).result;
  assert.notEqual(expected, 'undetermined');
  Object.assign(item.claims[0], { modelId: nonTri.id, args: [value], expectedConclusion: expected });
  item.conclusion = expected;
  const noTest = (await run(item)).keyFacts.joint;
  assert.equal(noTest.stop, 'no-eligible');
  assert.equal(noTest.excluded[0].reason, 'unsupported');
});

test('主动限制与真实故障分开，预算不足不把未测项作为共同省略方案', async () => {
  const req = request(or(a, b, c), ['A', 'B', 'C']);
  const report = await run(req, { ...deps, jointBudget: 1 });
  const joint = report.keyFacts.joint;
  assert.equal(joint.stop, 'budget');
  assert.equal(joint.untestedSets, 3);
  assert.equal(joint.attempts.length, 4);
  assert.match(report.textDiagnostic, /未测组合/);
  for (const option of joint.alternatives) assert.ok(joint.attempts.some(t =>
    t.unchanged && JSON.stringify(t.unknown) === JSON.stringify(option.omit)));
  const original = JSON.parse(fs.readFileSync('skills/legal-verifier/examples/selfcheck.elimination.example.json'));
  const bridge = { getModelSpec: id => deps.bridge.getModelSpec(id), run(id, args) {
    if (args.filter(x => x === 'undetermined').length >= 2) throw new Error('联合重算中断');
    return deps.bridge.run(id, args);
  } };
  await assert.rejects(runSelfCheck(original, { ...deps, bridge }), e =>
    e.stage === 'elimination' && !('overall' in e.toJSON()));
});
