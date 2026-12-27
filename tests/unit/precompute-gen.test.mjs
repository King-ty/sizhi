import test from 'node:test';
import assert from 'node:assert/strict';
import { cartesian, generateInputCombinations } from '../../scripts/build-model-data.mjs';
import { generateSchemaSamples, validateArgsAgainstSchema, domainForParam } from '../../scripts/schema-samples.mjs';
import { defaultArgForParam, parseRawParamInput } from '../../lib/bridge/param-defaults.ts';
import { generateRootWrapperSource } from '../../scripts/build-model-data.mjs';

test('cartesian respects limit without truncating tuple/field arity', () => {
  const combos = cartesian([[1, 2, 3], ['a', 'b'], [true, false], [10]], 10);
  assert.ok(combos.length === 10);
  for (const row of combos) assert.equal(row.length, 4);
});

test('struct param generator produces complete JSON objects with field names and passes schema validation', () => {
  const params = [{
    index: 0, kind: 'struct',
    fields: [
      { name: 'a', kind: 'tri' }, { name: 'b', kind: 'tri' },
      { name: 'c', kind: 'tri' }, { name: 'd', kind: 'tri' }, { name: 'e', kind: 'tri' },
    ],
  }];
  const spec = { id: 'm_struct', params };
  const g = generateInputCombinations(spec, 20000, 2000);
  assert.ok(g.combos.length > 0);
  for (const row of g.combos) {
    assert.equal(row.length, 1);
    assert.equal(Array.isArray(row[0]), false, 'struct 样本必须是 JSON 对象而非数组');
    assert.deepEqual(Object.keys(row[0]), ['a', 'b', 'c', 'd', 'e']);
    assert.equal(validateArgsAgainstSchema(params, row), null);
  }
  for (const sv of generateSchemaSamples(spec, 8)) {
    assert.equal(validateArgsAgainstSchema(params, sv.args), null);
  }
});

test('new param kinds (enum/adt/fin/sum/fun-table) samples pass validation and invalid values are rejected', () => {
  const params = [
    { index: 0, name: 'e', kind: 'enum', values: ['alpha', 'beta', 'gamma'], typeLabel: 'E' },
    { index: 1, name: 'f', kind: 'fin', size: 3, typeLabel: 'Fin 3' },
    { index: 2, name: 'u', kind: 'adt', typeLabel: 'U', cases: [
      { tag: 'noneBranch', fields: [] },
      { tag: 'someBranch', fields: [{ name: 'code', kind: 'enum', values: ['x', 'y'], typeLabel: 'C' }] },
    ] },
    { index: 3, name: 's', kind: 'sum', typeLabel: 'Sum', left: { kind: 'tri' }, right: { kind: 'enum', values: ['r1', 'r2'] } },
    { index: 4, name: 't', kind: 'fun-table', typeLabel: 'E->FactStatus', domainKeys: ['alpha', 'beta'], ret: { name: 'item', kind: 'tri', typeLabel: 'FactStatus' } },
  ];
  const spec = { id: 'm_new_kinds', params };
  const samples = generateSchemaSamples(spec, 8);
  assert.ok(samples.length >= 5);
  for (const sv of samples) {
    assert.equal(validateArgsAgainstSchema(params, sv.args), null, `样本应通过 schema 校验: ${JSON.stringify(sv.args)}`);
    for (const v of sv.args) assert.ok(v !== undefined && v !== null || v === null);
  }
  assert.ok(!Array.isArray(samples[0].args[2]));
  assert.equal(typeof samples[0].args[2], 'object');

  assert.match(validateArgsAgainstSchema(params, ['bad_enum', 0, { tag: 'noneBranch', fields: {} }, { tag: 'inl', value: 'established' }, { alpha: 'established', beta: 'negated' }]), /枚举值/);
  assert.match(validateArgsAgainstSchema(params, ['alpha', 3, { tag: 'noneBranch', fields: {} }, { tag: 'inl', value: 'established' }, { alpha: 'established', beta: 'negated' }]), /0 到 2/);
  assert.match(validateArgsAgainstSchema(params, ['alpha', 0, { tag: 'unknown', fields: {} }, { tag: 'inl', value: 'established' }, { alpha: 'established', beta: 'negated' }]), /未知分支/);
  assert.match(validateArgsAgainstSchema(params, ['alpha', 0, { tag: 'noneBranch', fields: {} }, { tag: 'inl', value: 'established' }, { alpha: 'established' }]), /缺少定义域键/);
});

test('defaultArgForParam and parseRawParamInput support new kinds', () => {
  assert.equal(defaultArgForParam({ kind: 'enum', values: ['a', 'b'], typeLabel: 'E' }), 'a');
  assert.equal(defaultArgForParam({ kind: 'fin', size: 2, typeLabel: 'Fin 2' }), 0);
  assert.deepEqual(defaultArgForParam({ kind: 'sum', typeLabel: 'S', left: { kind: 'tri' }, right: { kind: 'bool' } }), { tag: 'inl', value: 'established' });
  assert.equal(parseRawParamInput('beta', { kind: 'enum', index: 0, values: ['alpha', 'beta'], typeLabel: 'E' }), 'beta');
  assert.equal(parseRawParamInput('"beta"', { kind: 'enum', index: 0, values: ['alpha', 'beta'], typeLabel: 'E' }), 'beta');
  assert.equal(parseRawParamInput('2', { kind: 'fin', index: 0, size: 3, typeLabel: 'Fin 3' }), 2);
});

test('generateRootWrapperSource sorts ids by code-point order compatible with Lean binary search', () => {
  const ids = [
    'M.a_b', 'M.aB', 'M.a.b', 'M.ab', 'M.A', 'M.a', 'M.Z_1', 'M.Z.2', 'M.«1»', 'M.中文',
  ];
  const entries = ids.map((id, i) => ({ id, batchTag: 'b0_w0', localRunIdx: i }));
  const src = generateRootWrapperSource(entries, '');
  const foundIds = [...src.matchAll(/  \("([^"]+)", RuleSandbox\.Batch_/g)].map((m) => m[1]);
  assert.equal(foundIds.length, ids.length);
  const expected = [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(foundIds, expected, 'allTableArr 必须按与 Lean < 一致的码元顺序排列');
  for (let i = 1; i < foundIds.length; i += 1) assert.ok(foundIds[i - 1] < foundIds[i]);
});

test('fn-expr 公式函数参数样本合法且校验器拒绝非法公式', () => {
  const params = [{
    index: 0, kind: 'fn-expr', name: 'f', typeLabel: '(Nat → FactStatus)',
    args: [{ name: 'arg', kind: 'int', typeLabel: 'Nat' }],
    ret: { name: 'item', kind: 'tri', typeLabel: 'FactStatus' },
  }];
  const spec = { id: 'm_fnexpr', params };
  const samples = generateSchemaSamples(spec, 8);
  assert.ok(samples.length >= 5);
  for (const sv of samples) {
    assert.equal(validateArgsAgainstSchema(params, sv.args), null, `合法公式样本应通过：${JSON.stringify(sv.args)}`);
  }
  assert.match(validateArgsAgainstSchema(params, [{ op: 'unknown-op' }]), /未知公式算子/);
  assert.match(validateArgsAgainstSchema(params, [{ op: 'arg', index: 5 }]), /arg index/);
  assert.match(validateArgsAgainstSchema(params, [{ op: 'var', name: 'nobody' }]), /未绑定变量/);
});

test('带证明字段的 struct/adt 合法样本池（sampleDomain/sampleFields）被样本与组合共同优先采用', () => {
  const sParams = [{
    index: 0, kind: 'struct', name: 'p0', typeLabel: 'struct',
    fields: [
      { name: 'den', kind: 'int', leanType: 'Nat', typeLabel: 'Nat' },
      { name: 'num', kind: 'int', leanType: 'Nat', typeLabel: 'Nat' },
    ],
    sampleDomain: [
      { den: 1, num: 3 },
      { den: 2, num: 5 },
      { den: 4, num: 1 },
    ],
  }, {
    index: 1, kind: 'adt', name: 'p1', typeLabel: 'U',
    cases: [
      { tag: 'okBranch', fields: [{ name: 'x', kind: 'int', leanType: 'Nat', typeLabel: 'Nat' }], sampleFields: [{ x: 7 }, { x: 9 }] },
      { tag: 'freeBranch', fields: [{ name: 'y', kind: 'bool', typeLabel: 'Bool' }] },
    ],
  }];
  const spec = { id: 'm_pool', params: sParams };
  const poolA = domainForParam(sParams[0]);
  assert.equal(poolA.length, 3, 'struct sampleDomain 直接作为参数值域');
  for (const sv of generateSchemaSamples(spec, 8)) {
    assert.equal(validateArgsAgainstSchema(sParams, sv.args), null);
    assert.ok(sParams[0].sampleDomain.some((o) => o.den === sv.args[0].den && o.num === sv.args[0].num), 'struct 样本参数必须来自 sampleDomain');
    if (sv.args[1].tag === 'okBranch') assert.ok(sv.args[1].fields.x === 7 || sv.args[1].fields.x === 9, 'okBranch 字段值必须来自 sampleFields');
  }
  const combos = generateInputCombinations(spec, 512, 32).combos;
  assert.ok(combos.length > 0);
  for (const row of combos) {
    assert.equal(validateArgsAgainstSchema(sParams, row), null);
    assert.ok(sParams[0].sampleDomain.some((o) => o.den === row[0].den && o.num === row[0].num));
  }
});

test('数值 Subtype allowedNumbers（含负数 Int）样本域与校验一致', () => {
  const params = [
    { index: 0, name: 'd', kind: 'int', leanType: 'Int', typeLabel: 'Int(受约束)', allowedNumbers: [-10, -1, 1, 2, 5] },
    { index: 1, name: 'n', kind: 'int', leanType: 'Nat', typeLabel: 'Nat(受约束)', allowedNumbers: [0, 2, 4] },
  ];
  assert.deepEqual(domainForParam(params[0]), params[0].allowedNumbers);
  assert.deepEqual(domainForParam(params[1]), params[1].allowedNumbers);
  const spec = { id: 'm_allowed_nums', params };
  for (const sv of generateSchemaSamples(spec, 8)) assert.equal(validateArgsAgainstSchema(params, sv.args), null);
  for (const row of generateInputCombinations(spec, 512, 32).combos) assert.equal(validateArgsAgainstSchema(params, row), null);
});
