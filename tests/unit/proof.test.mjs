import test from 'node:test';
import assert from 'node:assert/strict';
import { proofFixture } from '../proof-fixture.mjs';
import { getNodeWasmBridge, resolveNodeResourceSource } from '../../cli/node-runtime.mjs';
import { nodeProofHost } from '../../adapters/node-proof.ts';
import { checkRequest, compileGoals } from '../../lib/proof/compile.ts';
import { parseLeanDraft } from '../../lib/proof/template.ts';
import { draftTerm, leanTemplate, proposition } from '../../lib/proof/terms.ts';
import { proofVariables } from '../../lib/proof/names.ts';
import { scopeLines } from '../../lib/proof/report.ts';
import { runProof, replayProof, recomputeProof, taskDigest } from '../../lib/proof/run.ts';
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
    'def draft (a b : FactStatus) : FactStatus := combine a b',
  ].join('\n'));
  assert.deepEqual(draftTerm(fromHelper), draftTerm(rule));
  const days = (await request('days')).rule;
  const numeric = parseLeanDraft(days, 'def draft (days : Nat) : FactStatus := FactStatus.ofBool (decide (20 < days))');
  for (const n of [0, 20, 21, 22, 600000]) assert.deepEqual(evalRule(numeric, { days: n }), evalRule(days, { days: n }));
});

test('拒绝入口调换、自选命题、附加假设、递归、依赖和公理，失败时不退回表单证明', async () => {
  const q = await request();
  const fn = 'def draft (a b : FactStatus) : FactStatus := ';
  for (const lean of [
    fn + 'by sorry', fn + 'admit', fn + 'draft b a', fn + 'IO.println a', fn + 'a\ntheorem ok : True := by trivial',
    'axiom ok : False\n' + fn + 'a', 'import Lean\n' + fn + 'a', fn.replace('draft', 'other') + 'a',
    fn.replace('a b', 'b a') + 'a', fn.replace('a b', 'a') + 'a', fn + 'SizhiModel.m0',
    fn + 'SizhiProof.above a 10', fn + 'SizhiProof.both a b extra',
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
  assert.match(proposition(obligation.goal, proofVariables(q.rule)), /^∀ \(days : Nat\), SizhiProof.Agrees 3 /);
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

test('模板、参数与命题沿用草案 ID。先保留合法名称，再为受限名称分配唯一别名', async () => {
  const { rule } = await request();
  const ids = ['x1', '条件二', 'def', 'sizhiVar3', 'sizhiVar3_', '3%费率', 'draft', 'Nat', "amount'"];
  rule.vars = ids.map(id => ({ id, label: id, type: 'tri' }));
  rule.when = [...ids, ids[0]].map(name => ({ kind: 'var', name }));
  const names = proofVariables(rule);
  assert.deepEqual(names.map(v => v.id), ids);
  assert.deepEqual(names.map(v => v.name), ['x1', 'sizhiVar2', 'sizhiVar3__', 'sizhiVar3', 'sizhiVar3_',
    'sizhiVar6', 'sizhiVar7', 'sizhiVar8', "amount'"]);
  assert.deepEqual(proofVariables(structuredClone(rule)), names);
  const text = leanTemplate(rule);
  assert.deepEqual(draftTerm(parseLeanDraft(rule, text)), draftTerm(rule));
  assert.throws(() => parseLeanDraft(rule, text.replace('(x1 : FactStatus)', '(x1 : Nat)')), /模板|类型/);
  assert.throws(() => parseLeanDraft(rule, text.replace('(x1 : FactStatus) (sizhiVar2 : FactStatus)',
    '(sizhiVar2 : FactStatus) (x1 : FactStatus)')), /入口/);
});

test('杂糅常量、重复引用和不同参数次序都只按位置绑定，保留原始 ID', async () => {
  const q = await request();
  const item = q.targets.models[0];
  const bindings = item.mapping.bindings;
  q.rule.vars[0].id = 'match';
  q.rule.when[0].name = 'match';
  bindings[0].varId = 'b';
  bindings[1].varId = 'match';
  const names = proofVariables(q.rule);
  const [obligation] = await compileGoals(q, bridge, table(q));
  assert.deepEqual(obligation.goal.target, ['model', 0, ['x', 1], ['x', 0]]);
  assert.match(proposition(obligation.goal, names), /\(SizhiModel.m0 b sizhiVar1\)$/);
  const line = scopeLines({ request: q, effectiveRule: q.rule, variables: names, version: 2 }).join('\n');
  assert.match(line, /sizhiVar1.*原 ID match/);
  assert.match(line, /参数 #2.*取变量 sizhiVar1/);
  bindings[0].varId = 'match';
  assert.deepEqual((await compileGoals(q, bridge, table(q)))[0].goal.target, ['model', 0, ['x', 0], ['x', 0]]);
  const goal = { ...obligation.goal, target: ['model', 2, ['x', 1], ['yes'], ['x', 0], ['x', 1]] };
  assert.match(proposition(goal, names), /m2 b SizhiProof.yes sizhiVar1 b\)$/);
});

test('v1 仅显式重算。跳过旧报告里保存的结论，按入口位置重新解析函数', async () => {
  const q = await request();
  q.lean = 'def draft (x0 x1 : FactStatus) : FactStatus := FactStatus.and x0 x1';
  const v1 = { format: 'sizhi-proof-report', version: 1, request: q, taskSha256: taskDigest(q),
    kernel: { status: 'proved', obligations: [{ proposition: 'False' }] }, effectiveRule: {} };
  const original = structuredClone(v1);
  const noComponent = options();
  noComponent.host.pins = {};
  await assert.rejects(replayProof({ format: v1.format, version: 1 }, {}), /当前.*v2.*v1/);
  await assert.rejects(replayProof({ ...v1, version: 3 }, {}), /当前.*v2.*v3/);
  await assert.rejects(replayProof({ format: 'sizhi-snapshot', version: 1 }, {}), /证明报告/);
  await assert.rejects(recomputeProof({ ...v1, taskSha256: 'changed' }, {}), /任务输入/);
  const fresh = await recomputeProof(v1, noComponent);
  assert.equal(fresh.version, 2);
  assert.equal(fresh.recomputedFrom.taskSha256, v1.taskSha256);
  assert.equal(fresh.kernel.status, 'unproved');
  assert.deepEqual(fresh.kernel.obligations, []);
  assert.match(fresh.request.lean, /draft \(a : FactStatus\) \(b : FactStatus\)/);
  assert.deepEqual(draftTerm(fresh.effectiveRule), draftTerm(parseLeanDraft(q.rule, fresh.request.lean)));
  assert.deepEqual(v1, original);
  const changed = { ...q, lean: q.lean.replace('x0 x1 :', 'x1 x0 :') };
  await assert.rejects(recomputeProof({ ...v1, request: changed, taskSha256: taskDigest(changed) }, {}), /入口/);
  await assert.rejects(recomputeProof(fresh, {}), /只接受 v1/);
});
