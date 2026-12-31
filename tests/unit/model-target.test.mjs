import assert from 'node:assert/strict';
import test from 'node:test';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { modelTarget, proposeMapping, targetCandidates, targetDifferences, targetIssue, validTarget } from '../../lib/collide/model-target.ts';
import { buildStarterForModel } from '../../web/starter.ts';
import { makeBackup, parseBackupJson } from '../../web/state.ts';

const { bridge, upstreamCommit } = await getNodeRuntimeDeps();
const id = 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit';
const spec = await bridge.getModelSpec(id);
const target = modelTarget(spec, upstreamCommit);
const { rule, mapping } = buildStarterForModel(spec);
const snapshot = makeBackup({ selectedModelId: id, target, rule, mapping, engine: 'wasm' });

test('备份保留声明、说明、完整签名和映射，旧格式不补造元数据', () => {
  const restored = parseBackupJson(JSON.stringify(snapshot));
  assert.ok(validTarget(restored.target));
  assert.equal(restored.target.conclusion, spec.conclusion);
  assert.deepEqual(restored.target.params, JSON.parse(JSON.stringify(spec.params)));
  assert.deepEqual(restored.target.result, JSON.parse(JSON.stringify(spec.result)));
  assert.deepEqual(restored.mapping, mapping);
  assert.equal(targetIssue(restored.target, target, mapping), null);
  for (const old of [undefined, { modelId: id }, { ...target, params: [null] }]) {
    const legacy = parseBackupJson(JSON.stringify({ ...snapshot, target: old }));
    assert.equal(legacy.target, undefined);
    assert.match(targetIssue(legacy.target, target, mapping), /无法比较/);
    assert.deepEqual(proposeMapping(legacy.target, target, mapping).bindings, []);
  }
});

test('同 ID 修改语义、上游提交、字段顺序、单位、版次或结构都要确认。名称相似不能推断为同一项', () => {
  const params = target.params;
  const changed = [
    { scopeNote: '虚构修改' }, { quote: '虚构修改' }, { conclusion: '另一口径' }, { upstreamCommit: 'other' },
    { edition: '2022-01-01' }, { article: '111' }, { paragraph: '999' }, { result: { kind: 'bool' } },
    { params: [{ ...params[0], unit: 'month' }, params[1]] },
    { params: [{ ...params[0], originalName: params[0].originalName + '2' }, params[1]] },
    { params: [{ ...params[0], originalType: 'Nat' }, params[1]] },
  ];
  for (const patch of changed) {
    const next = { ...target, ...patch };
    assert.match(targetIssue(target, next, mapping), /已变化/);
    assert.equal(targetDifferences(target, next)[0].key, Object.keys(patch)[0]);
    const proposed = proposeMapping(target, next, mapping);
    if (patch.params) assert.deepEqual(proposed.bindings.map(b => b.argIndex), [1]);
    if (patch.result) assert.deepEqual(proposed.resultExtract, { kind: 'unset' });
    if (patch.edition || patch.article || patch.paragraph) assert.deepEqual(proposed.bindings, []);
  }
  const swapped = { ...target, params: params.toReversed().map((p, index) => ({ ...p, index, name: 'p' + index })) };
  assert.match(targetIssue(target, swapped, mapping), /签名/);
  const proposal = proposeMapping(target, swapped, mapping);
  assert.equal(proposal.bindings[0].varId, mapping.bindings[1].varId);
  assert.equal(proposal.bindings[1].varId, mapping.bindings[0].varId);
  const ambiguous = { ...target, params: params.map(p => ({ ...p, originalName: 'value' })) };
  assert.deepEqual(proposeMapping(target, ambiguous, mapping).bindings, []);
  const struct = { ...params[0], fields: [{ name: 'a' }, { name: 'b' }] };
  const old = { ...target, params: [struct, params[1]] };
  const next = { ...target, params: [{ ...struct, fields: struct.fields.toReversed() }, params[1]] };
  assert.deepEqual(proposeMapping(old, next, mapping).bindings.map(b => b.argIndex), [1]);
});

test('多个同条模型都是候选，原 ID 下架时不擅自选中其中一个', async () => {
  const retired = { ...target, modelId: 'Example.removed' };
  const candidates = targetCandidates(retired, retired.modelId, await bridge.listModels(), '');
  assert.equal(candidates[0].article, '42');
  assert.equal(candidates[1].article, '42');
  assert.equal(retired.modelId, 'Example.removed');
  assert.ok(candidates.some(c => c.id === id));
  assert.ok(candidates.every(c => c.lawId === target.lawId));
  assert.deepEqual(targetCandidates(undefined, 'Example.removed', candidates, ''), []);
  assert.equal(targetCandidates(undefined, 'Example.removed', candidates, 'art42JointTimeLimit').length, 1);
});
