import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { getNodeRuntimeDeps, resolveNodeResourceSource } from '../../cli/node-runtime.mjs';
import { buildModelArgs, mappingIssue } from '../../lib/collide/mapping.ts';
import { bindingRatio } from '../../lib/collide/input-conversion.ts';
import { evaluateComparison, runCollisionBatch } from '../../lib/collide/engine.ts';
import { runTargetSet } from '../../lib/collide/multi.ts';
import { multiReport, renderMultiReport } from '../../lib/collide/multi-report.ts';
import { modelTarget } from '../../lib/collide/model-target.ts';
import { parseBackupJson, makeBackup } from '../../lib/collide/workspace.ts';
import { nodeProofHost } from '../../adapters/node-proof.ts';
import { loadIndex } from '../../lib/proof/resources.ts';
import { runProof } from '../../lib/proof/run.ts';

const { bridge, logicEval } = await getNodeRuntimeDeps('wasm');
const commit = await bridge.getUpstreamCommit();
const modelId = 'CnLaw.Semantics.RoadTraffic.VehicleMeasures.spotAmount';
const spec = await bridge.getModelSpec(modelId);
const target = modelTarget(spec, commit);
const rule = {
  format: 'rule-sandbox-rule', id: 'check', title: '虚构金额对照', effectKind: 'penalty',
  vars: [{ id: 'yuan', type: 'int', unit: 'yuan', label: '元金额' }, { id: 'fen', type: 'int', unit: 'fen', label: '分金额' }],
  when: [{ kind: 'cmp', op: '<=', left: { kind: 'var', name: 'yuan' }, right: { kind: 'int', value: 180 } }],
  unless: [], then: 'established',
};
const mapping = (varId, extra = {}) => ({
  modelId, bindings: [{ argIndex: 0, source: 'var', varId, ...extra }], resultExtract: { kind: 'direct' },
});
const input = { yuan: 180, fen: 18000 };
const node = (id, m) => ({ id, target, mapping: m });

test('automatic amounts reach the same WASM argument, including equivalent older files', async () => {
  for (const m of [mapping('yuan'), mapping('yuan', { factor: 100 }), mapping('fen'), mapping('fen', { factor: 1 })]) {
    assert.equal(mappingIssue(rule, m, spec), null);
    const sample = await evaluateComparison(rule, m, bridge, spec, input);
    assert.deepEqual(sample.modelArgs, [18000]);
    assert.equal(sample.relation, 'same');
    assert.equal(sample.conversions[0].argument, 18000);
    const summary = await runCollisionBatch(rule, m, bridge, [input], 'both-opposite');
    assert.equal(summary.validCount, 1);
    assert.equal(summary.conflictCount, 0);
    assert.equal(summary.firstConversion.values[0].argument, 18000);
  }
});

test('stale coefficients are diagnosed without overwriting the imported mapping or producing conflicts', async () => {
  for (const factor of [100, 1.00001, '1', null, 0, -1]) {
    const m = mapping('fen', { factor });
    const saved = JSON.stringify(makeBackup({ rule, mapping: m, target, selectedModelId: modelId, engine: 'wasm' }));
    const backup = parseBackupJson(saved);
    assert.match(mappingIssue(rule, backup.mapping, spec), /参数 #1.*旧换算系数/);
    await assert.rejects(runCollisionBatch(rule, backup.mapping, bridge, [input], 'both-opposite'), /旧换算系数/);
    assert.deepEqual(backup.mapping, m);
    const result = await evaluateComparison(rule, m, bridge, spec, input);
    assert.equal(result.kind, 'execution');
    assert.match(result.reason, /旧换算系数/);
    assert.equal(result.modelConclusion, undefined);
  }
  const before = mapping('yuan', { factor: 100 });
  const changed = structuredClone(rule);
  changed.vars[0].unit = 'fen';
  assert.match(mappingIssue(changed, before, spec), /旧换算系数/);
  assert.equal(mappingIssue(changed, mapping('yuan'), spec), null);
  const constant = mapping('yuan');
  constant.bindings[0] = { argIndex: 0, source: 'const', constValue: 18000, factor: 100 };
  assert.match(mappingIssue(rule, constant, spec), /固定值/);
});

test('a target requiring whole yuan rejects 18050 fen before execution and accepts 18000', async () => {
  const money = await bridge.getModelSpec('CnLaw.Semantics.Economic.CentralBankAndBankingSupervision.PBOCCurrencyAndPolicy.rmbUnitsToFen');
  const m = mapping('fen');
  m.modelId = money.id;
  m.bindings.push({ argIndex: 1, source: 'const', constValue: 0 }, { argIndex: 2, source: 'const', constValue: 0 });
  assert.deepEqual(buildModelArgs(m, input, rule.vars, money), [180, 0, 0]);
  m.bindings[0].factor = 0.01;
  assert.deepEqual(buildModelArgs(m, input, rule.vars, money), [180, 0, 0]);
  const bad = { ...input, fen: 18050 };
  assert.throws(() => buildModelArgs(m, bad, rule.vars, money), /参数 #1.*18050.*精确/);
  const fail = await evaluateComparison(rule, m, bridge, money, bad);
  assert.equal(fail.kind, 'execution');
  assert.match(fail.reason, /18050.*精确/);
  assert.throws(() => buildModelArgs(mapping('yuan'), { yuan: Number.MAX_SAFE_INTEGER }, rule.vars, spec), /超出/);
  assert.throws(() => buildModelArgs(mapping('yuan'), input), /目标和变量/);
});

test('ratios are checked at each reference, including field projections and conditional units', () => {
  const p = spec.params[0], v = rule.vars[0];
  assert.match(bindingRatio({ ...p, unitStatus: 'stale' }, v), /尚未核定/);
  assert.match(bindingRatio(p, { ...v, unit: undefined }), /指定单位/);
  assert.match(bindingRatio(p, { ...v, unit: 'day' }, 1), /单位不兼容/);
  const conditional = { ...p, unitSource: { selection: { from: 1, units: { true: 'fen', false: 'day' } } } };
  const selector = { argIndex: 1, source: 'const', constValue: true };
  assert.match(bindingRatio(conditional, v), /依赖其他输入/);
  assert.equal(bindingRatio(conditional, v, undefined, [selector]).numerator, 100);
  assert.match(bindingRatio(conditional, v, undefined, [{ ...selector, constValue: false }]), /单位不兼容/);
  const struct = { ...spec, params: [{ kind: 'struct', fields: [{ ...p, name: 'amount' }] }] };
  const m = mapping('yuan', { fieldPath: ['amount'] });
  assert.equal(mappingIssue(rule, m, struct), null);
  assert.deepEqual(buildModelArgs(m, input, rule.vars, struct), [{ amount: 18000 }]);
  m.bindings[0].factor = 1;
  assert.match(mappingIssue(rule, m, struct), /amount.*旧换算系数/);
});

test('multi-model comparisons expose the actual unit conversion and keep invalid rows incomplete', async () => {
  const targets = { version: 1, mode: 'separate', models: [node('one', mapping('yuan')), node('two', mapping('fen', { factor: 100 }))] };
  const result = await runTargetSet(rule, targets, bridge, logicEval, [input], 'both-opposite');
  assert.equal(result.nodes[0].summary.firstConversion.values[0].argument, 18000);
  assert.equal(result.nodes[1].summary.validCount, 0);
  assert.match(result.nodes[1].problem, /旧换算系数/);
  assert.equal(result.conflictCount, 0);
  const markdown = renderMultiReport(multiReport(result, '实际输入', false));
  assert.match(markdown, /180 元 × 100 → 18000 分/);
  assert.match(markdown, /旧换算系数/);
});

test('a concrete counterexample is checked again by Lean with the computed scale', {
  skip: !existsSync('public/proof/index.json') && 'requires optional kernel',
}, async () => {
  const host = nodeProofHost(resolveNodeResourceSource(undefined, { offline: true }));
  const index = await loadIndex(host.source, host.pins, commit, [modelId]);
  const draft = structuredClone(rule);
  draft.vars.pop();
  draft.when[0].op = '>';
  const targets = { version: 1, mode: 'single', models: [node('one', mapping('yuan'))] };
  const report = await runProof({ rule: draft, targets, mode: 'strict-equivalence', knownNat: true },
    { bridge, logicEval, host, signal: new AbortController().signal, limit: 1, timeoutMs: 120000 });
  assert.equal(report.search.nodes[0].summary.cases[0].modelArgs[0], 18000);
  if (index.unitScaling) {
    const evidence = report.kernel.obligations[0].witness;
    assert.equal(evidence.strategy, 'hit');
    assert.deepEqual(evidence.input, { yuan: 180 });
    assert.deepEqual(evidence.goal.target[2], ['known', ['scaleNat', ['nat', 180], ['nat', 100]]]);
  } else assert.equal(report.kernel.obligations.length, 0);
});
