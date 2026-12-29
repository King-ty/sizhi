import test from 'node:test';
import assert from 'node:assert/strict';
import { getNodeRuntimeDeps, getNodeLogicEval } from '../../cli/node-runtime.mjs';
import { LOGIC_PRESETS } from '../../lib/logic-builder/presets.ts';
import { targetsFromGraph, joinTargets, parseTargetSet } from '../../lib/collide/target-set.ts';
import { runTargetSet } from '../../lib/collide/multi.ts';
import { multiReport, renderMultiReport } from '../../lib/collide/multi-report.ts';
import { resolveReportArticle } from '../../lib/collide/report-sources.ts';
import { planRuleBindings } from '../../lib/collide/candidates.ts';
import { makeBackup, parseBackupJson } from '../../web/state.ts';

const { bridge, corpusResolver, upstreamCommit } = await getNodeRuntimeDeps();
const lean = getNodeLogicEval('wasm');
const article = (spec, commit) => resolveReportArticle(spec, corpusResolver, commit);
const base = await targetsFromGraph(LOGIC_PRESETS[1].graph, id => bridge.getModelSpec(id), upstreamCommit);
const [a, b] = base.models;
b.mapping.bindings[0].constValue = 'established';
const rule = { format: 'rule-sandbox-rule', id: 'test', title: '虚构许可对照', vars: [], when: [], unless: [],
  effectKind: 'permission', then: 'established', else: 'negated', exception: 'undetermined' };
const set = op => op === 'separate' ? { ...base, mode: 'separate' } : { ...base, formula: joinTargets(base.models, op) };
const run = (targets, changes = {}) => runTargetSet(rule, targets, bridge, lean, [{}], 'both-opposite', { isExhaustive: true, article, ...changes });
const proxy = fn => ({ run: fn, getUpstreamCommit: async () => upstreamCommit, getModelSpec: id => bridge.getModelSpec(id) });
const persisted = targets => makeBackup({ rule, targets, engine: 'wasm', selectedModelId: a.target.modelId, target: a.target, mapping: a.mapping });

test('实际模型共用输入，逐模型只 B 冲突，AND 与 OR 取不同组合结论', async () => {
  for (const [op, expected, conflicts] of [['separate', undefined, 1], ['and', 'negated', 1], ['or', 'established', 0]]) {
    const targets = set(op);
    const original = JSON.stringify(targets);
    const r = await run(targets, { simplify: true });
    assert.equal(r.scenes.length, 1);
    assert.equal(r.completedCount, 1);
    const events = [];
    const withLog = await run(targets, { onProgress: (n, total) => events.push([n, total]) });
    assert.equal(withLog.completedCount, r.completedCount);
    assert.deepEqual(events, [[1, 1]]);
    assert.deepEqual(r.scenes[0].values, ['established', 'negated']);
    assert.equal(r.scenes[0].root, expected);
    assert.deepEqual(r.nodes.map(n => n.summary.conflictCount), [0, 1]);
    assert.equal(r.conflictCount, conflicts);
    assert.ok(r.nodes.every(n => n.sources.lockedArticle.status === 'verified'));
    assert.equal(JSON.stringify(targets), original);
    const report = multiReport(r, '三值全域', false);
    const md = renderMultiReport(report);
    assert.ok(md.includes(a.target.modelId) && md.includes(b.target.modelId));
    assert.ok(md.includes(r.nodes[1].sources.lockedArticle.textSha256));
    assert.deepEqual(parseBackupJson(JSON.stringify(persisted(targets))).targets, JSON.parse(original));
    assert.deepEqual(parseBackupJson(JSON.stringify(report)).targets, JSON.parse(original));
  }
});

test('同一模型两个独立映射，图中共享输入只算一次，严格等价包含确定性差异', async () => {
  const target = { ...b, id: 'reused', mapping: { ...b.mapping, bindings: [{ source: 'var', argIndex: 0, varId: 'x' }] } };
  const models = [target, b];
  const formula = { rootNodeId: 'r', nodes: [{ id: 'yes', kind: 'logic', op: 'or' }, { id: 'r', kind: 'logic', op: 'and' }],
    edges: [['reused', 'r'], ['reused', 'yes'], [b.id, 'yes'], ['yes', 'r']].map(([fromNodeId, toNodeId], i) =>
      ({ id: 'e' + i, fromNodeId, toNodeId, toSlot: 'args' })) };
  const targets = { version: 1, mode: 'combined', models, formula };
  const draft = { ...rule, vars: [{ id: 'x', type: 'tri', label: '场景' }] };
  for (const mode of ['both-opposite', 'strict-equivalence']) {
    let calls = 0, formulas = 0;
    const real = proxy((id, args) => { calls++; return bridge.run(id, args); });
    const evalFn = (ast, results) => { formulas++; return lean(ast, results); };
    const r = await runTargetSet(draft, targets, real, evalFn, planRuleBindings(draft), mode, { isExhaustive: true });
    assert.equal(calls, 6);
    assert.equal(formulas, 3);
    assert.deepEqual(r.scenes.map(s => s.root), ['established', 'undetermined', 'negated']);
    assert.equal(r.conflictCount, mode === 'strict-equivalence' ? 2 : 1);
    assert.equal(r.root.relationCounts['more-certain'], 1);
    assert.ok(r.root.exhaustive);
    assert.equal(r.nodes[1].summary.conflictCount, 3);
  }
});

test('一项版本变化、实算失败或提取失败不会让另一项丢失，也不能把根判成未知', async () => {
  for (const error of ['version', 'run', 'extract']) {
    const targets = structuredClone(set('or'));
    if (error === 'version') targets.models[0].target.upstreamCommit = 'old';
    let calls = 0, formulas = 0;
    const real = proxy(async (id, args) => {
      calls++;
      if (id === b.target.modelId) return bridge.run(id, args);
      if (error === 'run') throw new Error('模拟中断');
      return { status: 'ok', result: [] };
    });
    const r = await runTargetSet(rule, targets, real, async () => { formulas++; return 'undetermined'; },
      [{}], 'strict-equivalence', { isExhaustive: true });
    assert.equal(calls, error === 'version' ? 1 : 2);
    assert.equal(formulas, 0);
    assert.equal(r.nodes[1].summary.conflictCount, 1);
    assert.equal(r.scenes[0].root, error === 'extract' ? 'extraction' : 'execution');
    assert.equal(r.root.validCount, 0);
    assert.equal(r.root.unknownCount, 0);
    assert.equal(r.evidenceLevel, 'no-valid-comparison');
    assert.equal(r.root.exhaustive, false);
  }
});

test('取消保留已完成的子结果，禁止继续调度及错误宣称穷举', async () => {
  let cancelled = false, calls = 0;
  const real = proxy(async (id, args) => { calls++; cancelled = true; return bridge.run(id, args); });
  const r = await runTargetSet(rule, set('and'), real, lean, [{}], 'both-opposite',
    { shouldCancel: () => cancelled, isExhaustive: true });
  assert.equal(calls, 1);
  assert.equal(r.scenes.length, 1);
  assert.deepEqual(r.scenes[0].values, ['established', 'not-run']);
  assert.equal(r.scenes[0].root, 'not-run');
  assert.equal(r.nodes[0].summary.validCount, 1);
  assert.equal(r.nodes[1].summary.notRunCount, 1);
  assert.equal(r.completedCount, 0);
  assert.equal(r.cancelled, true);
  assert.equal(r.root.exhaustive, false);
  assert.match(renderMultiReport(multiReport(r, '虚构', false)), /已取消/);
});

test('拒绝缺失公式、游离模型、重名、重复场景以及回路造成的伪穷举', async () => {
  await assert.rejects(run({ ...base, formula: undefined }), /明确选择/);
  assert.throws(() => parseTargetSet({ ...base, models: [a, a] }), /重复/);
  assert.throws(() => parseTargetSet({ ...base, models: [...base.models, { ...b, id: 'detached' }] }), /未连接/);
  const loop = structuredClone(base);
  loop.formula.edges[0].fromNodeId = loop.formula.rootNodeId;
  assert.throws(() => parseTargetSet(loop), /自身/);
  const d = { ...rule, vars: [{ id: 'x', type: 'tri', label: '条件' }] };
  const fake = { plannedCount: 3, *[Symbol.iterator]() { for (let i = 0; i < 3; i++) yield { x: 'negated' }; } };
  const r = await runTargetSet(d, set('or'), bridge, lean, fake, 'both-opposite', { isExhaustive: true });
  assert.equal(r.evidenceLevel, 'no-conflict-found');
  assert.equal(r.root.exhaustive, false);
});

test('CLI 从标准输入恢复单模型或多模型备份与报告，区分冲突、未完成和样本内无冲突', async () => {
  const { spawnSync } = await import('node:child_process');
  const invoke = (value, ...args) => spawnSync(process.execPath, ['cli/sizhi.mjs', 'collide', '--stdin', '--offline', ...args], {
    input: JSON.stringify(value), encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
  });
  const single = invoke(persisted(undefined));
  assert.equal(single.status, 0, single.stderr);
  assert.equal(JSON.parse(single.stdout).mode, 'single');
  assert.equal(JSON.parse(single.stdout).completedCount, 1);
  const each = invoke(persisted(set('separate')), '--strict-equivalence');
  assert.equal(each.status, 1, each.stderr);
  const report = JSON.parse(each.stdout);
  assert.equal(report.completedCount, 1);
  assert.equal(report.conflictMode, 'strict-equivalence');
  assert.equal(report.nodes[1].sources.lockedArticle.status, 'verified');
  const or = invoke(persisted(set('or')));
  assert.equal(or.status, 0, or.stderr);
  const replay = invoke(JSON.parse(or.stdout), '--markdown');
  assert.equal(replay.status, 0);
  assert.match(replay.stdout, /组合根结论/);
  const broken = persisted(structuredClone(set('or')));
  broken.targets.models[0].target.upstreamCommit = 'old';
  const failure = invoke(broken);
  assert.equal(failure.status, 2);
  assert.equal(JSON.parse(failure.stdout).nodes[1].summary.validCount, 1);
  assert.equal(invoke(broken, '--limit', '30000').status, 2);
});
