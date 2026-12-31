import test from 'node:test';
import assert from 'node:assert/strict';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { runCollisionBatch } from '../../lib/collide/engine.ts';
import { defaultExtractForSpec, mappingIssue } from '../../lib/collide/mapping.ts';
import { extractModelConclusion, validateConversion, resultChoices } from '../../lib/collide/result-conversion.ts';

const vars = [{ id: 'age', label: '实际年龄', type: 'int', unit: 'year' }];
const rule = { vars, when: [], unless: [], then: 'established' };
const model = { id: 'demo', params: [], result: { kind: 'tri' } };
const mapping = { modelId: model.id, bindings: [], resultExtract: { kind: 'direct' } };
const resultExtract = { kind: 'compare', varId: 'age', path: [1, 1], op: '<=', unit: 'year' };

test('标量取下标和错误路径、变量、单位、比较方向在首轮执行前被阻止', async () => {
  let calls = 0;
  const bridge = { getModelSpec: async () => model, run: async () => { calls++; } };
  await assert.rejects(runCollisionBatch(rule, { ...mapping, resultExtract: { kind: 'index', index: 0 } },
    bridge, [{ age: 59 }], 'both-opposite'), /路径/);
  assert.equal(calls, 0);
  assert.match(mappingIssue({ ...rule, when: [{ kind: 'var', name: 'missing' }] }, mapping, model), /条件无效/);
  const tuple = { kind: 'tuple', items: [{ kind: 'nat' }, { kind: 'bool' }] };
  assert.ok(validateConversion(tuple, { kind: 'index', index: 2 }, vars));
  assert.ok(validateConversion(tuple, { kind: 'index', index: 0 }, vars));
  assert.ok(validateConversion(tuple, { kind: 'field', field: 'x' }, vars));
  for (const patch of [{ varId: 'bad' }, { op: '?' }, { unit: 'day' }, { path: [-1] }]) {
    assert.ok(validateConversion(tuple, { ...resultExtract, path: [0], ...patch }, vars));
  }
  const numeric = { ...model, params: [{ kind: 'int', unit: 'day', name: 'p0' }] };
  const bound = { ...mapping, bindings: [{ argIndex: 0, source: 'var', varId: 'age' }] };
  assert.match(mappingIssue(rule, bound, numeric), /单位/);
  assert.match(mappingIssue(rule, mapping, numeric), /未配置/);
  assert.match(mappingIssue(rule, { ...bound, bindings: [...bound.bindings, ...bound.bindings] }, numeric), /重复/);
});

test('direct3 真实列表嵌套元组，年龄和指定岗位最高值比较，临界值、缺值和空列表分类', async () => {
  const { bridge } = await getNodeRuntimeDeps();
  const id = 'CnLaw.Semantics.Administrative.ActiveOfficers.Service.direct3';
  const spec = await bridge.getModelSpec(id);
  const output = (await bridge.run(id, [])).result;
  assert.deepEqual(output[1], ['corps', 60]);
  assert.equal(defaultExtractForSpec(spec).kind, 'unset');
  assert.equal(validateConversion(spec.result, resultExtract, vars), null);
  assert.ok(validateConversion(spec.result, { ...resultExtract, path: [0, 0] }, vars));
  assert.deepEqual(resultChoices(spec.result)[0].listPositions, [0]);
  const convert = (age, rows = output) => extractModelConclusion(rows, resultExtract, { age }, spec.result);
  assert.equal(convert(59), 'established');
  assert.equal(convert(60), 'established');
  assert.equal(convert(61), 'negated');
  assert.equal(convert('undetermined'), 'undetermined');
  assert.equal(convert(undefined), 'undetermined');
  assert.equal(convert(60, []), null);
  assert.equal(convert(60, [output[0]]), null);
  assert.equal(convert(60, [[], ['corps', null]]), null);
  const batch = await runCollisionBatch(rule, { modelId: id, bindings: [], resultExtract }, bridge,
    [59, 60, 61, 'undetermined'].map(age => ({ age })), 'both-opposite');
  assert.equal(batch.validCount, 4);
  assert.equal(batch.unknownCount, 1);
  assert.equal(batch.conflictCount, 1);
});

test('结构体、布尔反转与组合条件复用三值语义，缺字段不当成未定', () => {
  const spec = { kind: 'struct', members: { yes: { kind: 'bool' }, status: { kind: 'option', item: { kind: 'tri' } } } };
  const yes = { kind: 'not', arg: { kind: 'field', field: 'yes' } };
  const combined = { kind: 'and', args: [yes, { kind: 'field', field: 'status' }] };
  assert.equal(validateConversion(spec, combined, []), null);
  const check = r => extractModelConclusion(r, combined, {}, spec);
  assert.equal(check({ yes: false, status: 'established' }), 'established');
  assert.equal(check({ yes: true, status: 'undetermined' }), 'negated');
  assert.equal(check({ yes: false, status: null }), 'undetermined');
  assert.equal(check({ yes: true }), null);
  assert.equal(check({ yes: 'established', status: 'negated' }), null);
});

test('执行、提取、未覆盖、合法未定各自计数，个别失败保留反例。零有效不能宣称穷举', async () => {
  const bridge = { getModelSpec: async () => model, run: async () => {
    const v = values.shift();
    if (v === 'throw') throw new Error('execution failed');
    if (v === 'uncovered') return { status: 'not-in-precompute' };
    return { status: 'ok', result: v };
  } };
  const values = ['throw', 10, 'undetermined', 'uncovered', 'negated', 'established'];
  const run = () => runCollisionBatch(rule, mapping, bridge, values.map((_, age) => ({ age })), 'both-opposite', { isExhaustive: true });
  const r = await run();
  assert.deepEqual([r.validCount, r.executionFailureCount, r.extractionFailureCount, r.uncoveredCount, r.unknownCount], [3, 1, 1, 1, 1]);
  assert.equal(r.evidenceLevel, 'counterexample-confirmed');
  assert.equal(r.exhaustive, false);
  assert.equal(r.cases.length, 1);
  values.push('throw', 1);
  assert.equal((await run()).evidenceLevel, 'no-valid-comparison');
  values.push('established', 1);
  assert.equal((await run()).evidenceLevel, 'incomplete');
});
