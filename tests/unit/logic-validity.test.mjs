import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { analyzeLogic, prepareLogic } from '../../lib/selfcheck/logic-validity.ts';
import { verificationRuns } from '../../lib/selfcheck/verification-runs.ts';

const d = await getNodeRuntimeDeps();
const req = JSON.parse(fs.readFileSync('skills/legal-verifier/examples/selfcheck.example.json', 'utf8'));
const variable = id => ({ op: 'var', id });
const lit = value => ({ op: 'lit', value });
const and = (...args) => ({ op: 'and', args });
const or = (...args) => ({ op: 'or', args });
const cmp = (a, b) => ({ op: 'cmp', a, b, cmpOp: '==' });
const a = variable('c1'), b = variable('c2'), c = variable('c3');
const validity = report => report.checks.find(item => item.code === 'logic-validity');
const check = (logic, conclusion = 'established', count = 1) => runSelfCheck({
  ...req, logic, conclusion,
  claims: Array.from({ length: count }, (_, i) => ({ ...req.claims[0], id: `c${i + 1}` })),
}, d);

test('与模型无关的结论打回，合法的常量和否定仍通过。自由求值不受正式提交规则限制', async () => {
  for (const [logic, value] of [[lit(true), 'established'], [or(a, lit(true)), 'established'], [and(a, lit(false)), 'negated']]) {
    const report = await check(logic, value);
    assert.equal(report.overall, 'rejected');
    assert.equal(validity(report).ok, false);
    assert.match(validity(report).reason, /不依赖模型/);
    assert.ok(report.checks.find(k => k.code === 'logic-entailment').ok);
    assert.ok(report.checks.some(k => k.origin === 'automatic' && k.ok));
    assert.equal(await d.logicEval(logic, { c1: 'established' }), value);
  }
  assert.equal((await check(and(a, lit(true)))).overall, 'pass');
  assert.equal((await check({ op: 'not', arg: a }, 'negated')).overall, 'pass');
});

test('余项当前被遮蔽不能当成永久冗余。恒定子树只标记其独有论据', async () => {
  const active = await check(or(and(a, b), c), 'established', 3);
  assert.equal(active.overall, 'pass');
  assert.deepEqual(validity(active).actual.redundantClaims, []);
  assert.equal(validity(active).actual.probes, 27);
  assert.ok(active.stats.modelRuns < 3 * 3);
  const redundant = await check(or(a, and(b, lit(false))), 'established', 3);
  assert.equal(redundant.overall, 'pass');
  assert.deepEqual(new Set(validity(redundant).actual.redundantClaims), new Set(['c2', 'c3']));
  assert.equal(redundant.checks.filter(k => k.code === 'model-truth').length, 3);
  const shared = await check(or(and(b, lit(false)), b, a), 'established', 2);
  assert.deepEqual(validity(shared).actual.redundantClaims, []);
});

test('三值比较不能只看全部未知。重复引用按同一取值变化，含隐式或显式的同一字段', async () => {
  const independent = await check(cmp(a, a));
  assert.equal(independent.overall, 'rejected');
  const variableCompare = await check(cmp(a, b), 'established', 2);
  assert.equal(variableCompare.overall, 'pass');
  assert.equal(validity(variableCompare).actual.allUnknownResult, 'established');
  const results = { c1: { violated: 'established', amount: 35 } };
  const logic = cmp(a, { ...a, extract: { field: 'violated' } });
  const plan = prepareLogic(logic, results);
  assert.equal(plan.leaves.length, 1);
  const runs = verificationRuns(d, []);
  const result = await analyzeLogic(plan, runs, await runs.logic(logic, results, 'logic'));
  assert.equal(result.ok, false);
  assert.equal(prepareLogic({ ...a, extract: { field: 'amount' } }, results).ok, false);
  assert.equal(prepareLogic({ ...a, extract: { index: 0 } }, { c1: ['negated'] }).ok, true);
  assert.equal(prepareLogic(a, { c1: { one: true, two: true } }).ok, false);
});

test('节点个数、字段名、操作数、引用与提取路径失败时拒绝该公式，继续核验其他证据', async () => {
  for (const logic of [and(), or(), b, { op: 'not', args: [a] }, { op: 'implies', a }, { op: 'and', args: [a, {}] },
    { op: 'bad' }, { ...a, claim: 'c2' }, { ...a, exract: {} }, { ...a, extract: { index: 0 } },
    { ...a, extract: { field: 'unknown' } }, { ...a, extract: { field: 'x', index: 0 } },
    { ...cmp(a, a), cmpOp: '===' }, lit(3), { ...cmp(a, a), compareOp: '!=' }]) {
    const report = await check(logic);
    assert.equal(report.overall, 'rejected');
    assert.equal(validity(report).ok, false);
    assert.equal(report.stats.logicEvals, 0);
    assert.ok(report.checks.some(k => k.code === 'evidence-anchor' && k.ok));
  }
  assert.equal(prepareLogic(or(...Array(4096).fill(a)), { c1: true }).ok, false);
});

test('大公式未穷举时只列出已确证冗余，额外求值失败时没有正式结论', async () => {
  const vars = Array.from({ length: 7 }, (_, i) => variable(`c${i + 1}`));
  const large = await check(or(...vars), 'established', 7);
  assert.equal(validity(large).actual.exhaustive, false);
  assert.deepEqual(validity(large).actual.redundantClaims, []);
  let calls = 0;
  await assert.rejects(runSelfCheck(req, { ...d, logicEval: (...args) => {
    if (++calls === 2) throw new Error('中断探测');
    return d.logicEval(...args);
  } }), e => e.stage === 'logic' && !('overall' in e.toJSON()));
});
