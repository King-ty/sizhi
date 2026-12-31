import assert from 'node:assert/strict';
import test from 'node:test';
import { finiteDomain, checkProduct } from '../../lib/selfcheck/finite-domains.ts';

const domain = f => finiteDomain(f, 128);
const bool = domain({ kind: 'bool' });

test('only complete declared sets establish a finite domain', () => {
  assert.equal(domain({ kind: 'int', sampleDomain: [0, 1] }), undefined);
  assert.equal(domain({ kind: 'int', allowedNumbers: [] }), undefined);
  assert.equal(domain({ kind: 'fin' }), undefined);
  assert.equal(domain({ kind: 'int', allowedNumbers: [1, 3, Infinity] }), undefined);
  assert.deepEqual(domain({ kind: 'int', allowedNumbers: [1, 3, 3] }).values, [1, 3]);
  assert.deepEqual(domain({ kind: 'fin', size: 3 }).values, [0, 1, 2]);
  assert.deepEqual(domain({ kind: 'enum', values: ['a', 'b', 'c'] }).values, ['a', 'b', 'c']);
});

test('two true inputs may each be dispensable while their joint omission is unsafe', async () => {
  const check = async ([a = true, b = true]) => a || b ? 'established' : 'negated';
  const one = await checkProduct([bool], 'established', 2, check);
  assert.deepEqual(one, { status: 'exhausted', cardinality: 2, evaluated: 2 });
  const joint = await checkProduct([bool, bool], 'established', 4, check);
  assert.equal(joint.status, 'counterexample');
  assert.deepEqual(joint.counterexample, { values: [false, false], conclusion: 'negated' });
  const seen = new Set();
  const all = await checkProduct([bool, bool], 'established', 4, async values => {
    seen.add(JSON.stringify(values));
    return 'established';
  });
  assert.equal(all.status, 'exhausted');
  assert.equal(all.evaluated, 4);
  assert.equal(seen.size, 4);
});

test('oversized products, unsupported variables and runtime faults cannot justify omission', async () => {
  let calls = 0;
  const evaluate = async () => { calls++; return 'established'; };
  for (const ds of [[bool, bool], [domain({kind: 'fin', size: 2 ** 32})], Array(128).fill(bool)]) {
    assert.equal((await checkProduct(ds, 'established', 3, evaluate)).status, 'budget');
  }
  assert.equal((await checkProduct([bool, undefined], 'established', 8, evaluate)).status, 'unsupported');
  assert.equal(calls, 0);
  const fault = await checkProduct([bool, bool], 'established', 4, async () => {
    if (++calls === 4) throw new Error('runtime unavailable');
    return 'established';
  });
  assert.deepEqual(fault, { status: 'fault', cardinality: 4, evaluated: 3 });
  const tri = await checkProduct([bool], 'negated', 2, async () => 'undetermined');
  assert.equal(tri.status, 'counterexample');
  assert.equal(tri.counterexample.conclusion, 'undetermined');
});

import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';

const modelId = 'CnLaw.Semantics.PriceConduct.interventionTrigger';
function priceCheck(value = true) {
  const excerpt = '合成价格记录显示价格已显著上涨，且仍有可能显著上涨。';
  return {
    claims: [{ id: 'A', modelId, args: [true, value], expectedConclusion: 'established',
      evidence: [0, 1].map(argIndex => ({ argIndex, materialId: 'm', excerpt })) }],
    logic: { op: 'var', id: 'A' }, caseMaterials: [{ id: 'm', text: excerpt }], conclusion: 'established',
  };
}

test('actual price model and Lean formula verify singles and reject an unsafe pair', async () => {
  const deps = await getNodeRuntimeDeps();
  const req = priceCheck(), snapshot = structuredClone(req);
  const r = await runSelfCheck(req, deps);
  assert.equal(r.overall, 'pass');
  assert.deepEqual(req, snapshot);
  const d = r.keyFacts.dependence;
  assert.deepEqual(d.checks.map(row => row.status), ['exhausted', 'exhausted', 'counterexample']);
  assert.deepEqual(d.checks[2].counterexample, { values: [false, false], conclusion: 'negated' });
  assert.equal(d.checks[2].cardinality, 4);
  assert.match(r.textDiagnostic, /必填参数和证据仍须提交/);
  assert.match(r.textDiagnostic, /不可跨行合并/);
  const limited = await runSelfCheck(req, { ...deps, dependenceBudget: 7 });
  assert.equal(limited.keyFacts.dependence.checks[2].status, 'budget');
  assert.equal(limited.keyFacts.dependence.checks[2].evaluated, 0);
  assert.equal(limited.keyFacts.dependence.truncated, true);
});

test('same evidence and semantic field use one variable across claims', async () => {
  const deps = await getNodeRuntimeDeps();
  const req = priceCheck(false);
  req.claims.push({ ...req.claims[0], id: 'B' });
  req.logic = { op: 'or', args: [req.logic, { op: 'var', id: 'B' }] };
  const r = await runSelfCheck(req, deps);
  assert.equal(r.overall, 'pass');
  const d = r.keyFacts.dependence;
  assert.equal(d.groups.length, 2);
  assert.equal(d.groups[0].refs.length, 2);
  assert.equal(d.checks[0].counterexample.conclusion, 'negated');
  assert.equal(d.checks[1].status, 'exhausted');
});

function singleClaim(modelId, args, conclusion, excerpt, extract) {
  const selector = extract ? { extract } : {};
  return {
    conclusion, caseMaterials: [{ id: 's', text: excerpt }],
    claims: [{ id: 'A', modelId, args, ...selector, expectedConclusion: conclusion,
      evidence: args.map((_, argIndex) => ({ argIndex, materialId: 's', excerpt })) }],
    logic: { op: 'var', id: 'A', ...selector },
  };
}

test('原模型变更返回分支时继续检查后续取值，只有真实三值才可作为反例', async () => {
  const deps = await getNodeRuntimeDeps();
  const request = singleClaim('CnLaw.Semantics.NpcscRules.SessionProcedure.followUp',
    ['specialOral', 'negated', 'established', 'undetermined', 'established', 'negated'], 'established',
    '虚构会议记录为专门委员会口头答复，未向常委会报告，已向委员长会议报告。签署情况不明，成员在场，其他委员会未到场。');
  const report = await runSelfCheck(request, deps);
  assert.equal(report.overall, 'pass');
  const [row] = report.keyFacts.dependence.checks;
  assert.equal(row.status, 'counterexample');
  assert.deepEqual(row.unavailable, [{ reason: 'no-tri', values: ['standingOral'] }]);
  assert.equal(row.evaluated, 3);
  assert.deepEqual(row.counterexample, { values: ['written'], conclusion: 'negated' });
  assert.match(report.textDiagnostic, /原提取方式无法得到唯一三值/);
});

test('枚举中缺失输出时保留事实，不加载证明组件，不虚报运行故障', async () => {
  const req = singleClaim('RuleGauge.Sources.Deepen.ContestLaw.ruleGPL068',
    ['oversightDept'], 'established', '虚构采购材料中所指的单位是监督管理部门。');
  let loads = 0;
  const report = await runSelfCheck(req, { ...await getNodeRuntimeDeps(),
    dependenceProof: { host: async () => { ++loads; throw new Error('unexpected download'); } } });
  assert.equal(report.overall, 'pass');
  const [row] = report.keyFacts.dependence.checks;
  assert.equal(row.status, 'unsupported');
  assert.equal(row.evaluated, row.cardinality);
  assert.equal(row.unavailable[0].reason, 'no-tri');
  assert.equal(loads, 0);
});

test('空名单有可核对的结果，删掉名单后模型返回空值，不能宣称结论变化或不变', async () => {
  const req = singleClaim('CnLaw.Semantics.Bills.GuaranteeLiability.joint',
    [[]], 'negated', '合成票据的保证人名单经核对为空。');
  const report = await runSelfCheck(req, await getNodeRuntimeDeps());
  assert.equal(report.overall, 'pass');
  const { joint, critical, irrelevant } = report.keyFacts;
  assert.deepEqual(joint.unavailable, [{ unknown: ['f1'], reason: 'no-tri' }]);
  assert.equal(joint.stop, 'incomplete');
  assert.equal(joint.untestedSets, 0);
  for (const rows of [joint.alternatives, joint.requireOneOf, joint.attempts, critical, irrelevant]) assert.deepEqual(rows, []);
  assert.match(report.textDiagnostic, /无法得到唯一三值，须保留/);
});

test('初始参数违反结构约束时打回。只有消元违反约束时保留该项，继续实算其他位置', async () => {
  const req = singleClaim('CnLaw.Semantics.Social.WorkInjury.BenefitStages.initial',
    ['negated', 'negated', 'negated', { lossConfirmed: 'established', refused: 'negated' }], 'negated',
    '虚构材料显示未发生工伤事故，未患职业病，未予认定工伤，劳动能力丧失已确认，没有拒绝鉴定。',
    { field: 'workInjuryBenefits' });
  const deps = await getNodeRuntimeDeps();
  const report = await runSelfCheck(req, deps);
  assert.equal(report.overall, 'pass');
  const { joint } = report.keyFacts;
  const id = joint.groups.find(g => g.refs[0].path?.[0] === 'refused').id;
  assert.ok(joint.unavailable.some(row => row.unknown.length === 1 && row.unknown[0] === id && row.reason === 'constraint'));
  assert.ok(joint.attempts.length > 0);
  assert.equal(joint.totalSets, joint.attempts.length + joint.unavailable.length);
  assert.ok(joint.alternatives.every(option => option.retain.includes(id)));
  assert.match(report.textDiagnostic, /refused.*不满足模型的输入约束/);
  req.claims[0].args[3].refused = 'undetermined';
  const invalid = await runSelfCheck(req, deps);
  assert.equal(invalid.overall, 'rejected');
  assert.ok(invalid.checks.some(check => !check.ok && check.code === 'model-truth' && /约束/.test(check.reason)));
  assert.equal(invalid.keyFacts.joint, undefined);
});
