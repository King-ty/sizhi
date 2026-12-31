import test from 'node:test';
import assert from 'node:assert/strict';
import { proofFixture } from '../proof-fixture.mjs';
import { getNodeWasmBridge, resolveNodeResourceSource } from '../../cli/node-runtime.mjs';
import { nodeProofHost } from '../../adapters/node-proof.ts';
import { checkRequest, compileGoals } from '../../lib/proof/compile.ts';
import { parseLeanDraft } from '../../lib/proof/template.ts';
import { draftTerm, leanTemplate, proposition } from '../../lib/proof/terms.ts';
import { runProof, replayProof } from '../../lib/proof/run.ts';
import { parseProofIndex, pinned } from '../../lib/proof/resources.ts';
import { budget, exchange } from '../../lib/proof/client.ts';
import { canonicalJson, sha256Hex } from '../../lib/selfcheck/sha256.ts';
import { evalRule } from '../../lib/ir/eval.ts';
import { generateCandidateBindings } from '../../lib/collide/candidates.ts';

const bridge = await getNodeWasmBridge();
const commit = await bridge.getUpstreamCommit();
const options = () => ({ bridge, logicEval: bridge.logicEval(), signal: new AbortController().signal,
  host: nodeProofHost(resolveNodeResourceSource(undefined, { offline: true })) });
async function request(kind = 'restored', threshold) {
  const { rule, targets, knownNat, mode } = await proofFixture(bridge, kind, threshold);
  return { rule, targets, knownNat, mode };
}
function table(q) {
  return { upstreamCommit: commit, models: q.targets.models.map(({ target }) =>
    [target.modelId, sha256Hex(canonicalJson(target))]) };
}

test('工作台生成的 Lean 模板和纯函数展开保持未知、适用、例外和自然数比较', async () => {
  for (const kind of ['missing', 'restored', 'days']) {
    const { rule } = await request(kind);
    if (kind !== 'days') rule.unless = [{ kind: 'not', arg: rule.when[0] }];
    const got = parseLeanDraft(rule, leanTemplate(rule));
    assert.deepEqual(draftTerm(got), draftTerm(rule));
    for (const input of generateCandidateBindings(rule.vars).bindings) {
      assert.deepEqual(evalRule(got, input), evalRule(rule, input));
    }
  }
  const { rule } = await request();
  const fromHelper = parseLeanDraft(rule, [
    'def combine (a b : FactStatus) : FactStatus := FactStatus.and a b',
    'def draft (x0 x1 : FactStatus) : FactStatus := combine x0 x1',
  ].join('\n'));
  assert.deepEqual(draftTerm(fromHelper), draftTerm(rule));
  const days = (await request('days')).rule;
  const numeric = parseLeanDraft(days, 'def draft (x0 : Nat) : FactStatus := FactStatus.ofBool (decide (20 < x0))');
  for (const n of [0, 20, 21, 22, 600000]) assert.deepEqual(evalRule(numeric, { days: n }), evalRule(days, { days: n }));
});

test('拒绝入口调换、自选命题、附加假设、递归、依赖和公理，失败时不退回表单证明', async () => {
  const q = await request();
  const fn = 'def draft (x0 x1 : FactStatus) : FactStatus := ';
  for (const lean of [
    fn + 'by sorry', fn + 'admit', fn + 'draft x1 x0', fn + 'IO.println x0', fn + 'x0\ntheorem ok : True := by trivial',
    'axiom ok : False\n' + fn + 'x0', 'import Lean\n' + fn + 'x0', fn.replace('draft', 'other') + 'x0',
    fn.replace('x0 x1', 'x1 x0') + 'x0', fn.replace('x0 x1', 'x0') + 'x0', fn + 'SizhiModel.m0',
    fn + 'SizhiProof.above x0 10', fn + 'SizhiProof.both x0 x1 extra',
  ]) await assert.rejects(runProof({ ...q, lean }, options()), /模板|入口/);
  for (const key of ['assumptions', 'goal', 'domains', 'quantifier', 'axioms', 'entry']) {
    assert.throws(() => checkRequest({ ...q, [key]: [] }), /命题/);
  }
});

test('宿主绑定单位、可选参数、延期分支、模型身份与量词，错误不能缩小证明范围', async () => {
  const q = await request('days');
  const index = table(q);
  const [obligation] = await compileGoals(q, bridge, index);
  assert.deepEqual(obligation.goal.target, ['model', 0, ['known', ['x', 0]], ['no']]);
  assert.match(proposition(obligation.goal), /^∀ \(x0 : Nat\), SizhiProof.Agrees 3 /);
  await assert.rejects(compileGoals({ ...q, knownNat: false }, bridge, index), /非负/);
  for (const change of [
    r => { r.rule.vars[0].unit = 'day'; },
    r => { r.targets.models[0].target.params[0].unit = 'day'; },
    r => { r.targets.models[0].target.assumptions = ['changed']; },
    r => { r.targets.models[0].mapping.bindings[0].factor = 2; },
    r => { r.targets.models[0].target.upstreamCommit = 'old'; },
  ]) {
    const bad = structuredClone(q);
    change(bad);
    await assert.rejects(compileGoals(bad, bridge, index), /单位|换算|目标/);
  }
  const omitted = structuredClone(q);
  omitted.targets.models[0].mapping.bindings[0] = { source: 'const', argIndex: 0, constValue: null };
  assert.deepEqual((await compileGoals(omitted, bridge, index))[0].goal.target[2], ['missing']);
  await assert.rejects(compileGoals(q, bridge, { ...index, upstreamCommit: 'other' }), /上游/);
  await assert.rejects(compileGoals(q, bridge, { ...index, models: [] }), /收录/);
});

test('重复模型分别保留映射，逐项和组合使用不同目标', async () => {
  const q = await request('combined');
  const index = table(q);
  const [combined] = await compileGoals(q, bridge, index);
  assert.equal(combined.goal.target[0], 'either');
  const separate = await request('separate');
  const [a, b] = await compileGoals(separate, bridge, index);
  assert.deepEqual(combined.goal.target.slice(1), [a.goal.target, b.goal.target]);
  assert.notDeepEqual(a.goal.target, b.goal.target);
  separate.targets.models[1].mapping.resultExtract = { kind: 'not', arg: { kind: 'direct' } };
  const next = await compileGoals(separate, bridge, index);
  assert.deepEqual(next[1].goal.target, ['invert', b.goal.target]);
});

test('组件缺失、摘要不符、超时、取消和穷举完成均不能伪造内核证明', async () => {
  const absent = options();
  absent.host.pins = {};
  const q = await request();
  const safe = await runProof(q, { ...absent, z3: true });
  assert.equal(safe.kernel.status, 'unproved');
  assert.equal(safe.search.evidenceLevel, 'exhaustive');
  assert.equal(safe.solver.status, 'unavailable');
  const example = await runProof(await request('days', 22), absent);
  assert.deepEqual(example.search.nodes[0].summary.cases.map(c => c.input.days).sort(), [21, 22]);
  assert.throws(() => parseProofIndex({ version: 2 }, commit), /不兼容/);
  await assert.rejects(pinned({ readBytes: async () => new Uint8Array([1]) }, 'proof/index.json', '0'.repeat(64)), /摘要/);
  const tampered = structuredClone(safe);
  tampered.request.mode = 'both-opposite';
  await assert.rejects(replayProof(tampered, absent), /变化/);
  let closed = 0;
  const port = { post: () => {}, listen: () => () => {}, close: () => { closed++; } };
  await assert.rejects(budget(5, absent.signal, s => exchange(port, {}, s)), /超时/);
  assert.equal(closed, 1);
  const stop = new AbortController();
  stop.abort();
  const cancelled = await runProof(q, { ...absent, signal: stop.signal });
  assert.equal(cancelled.kernel.status, 'cancelled');
  assert.equal(cancelled.search, undefined);
});
