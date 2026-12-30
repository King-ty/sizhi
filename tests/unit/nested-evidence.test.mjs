import assert from 'node:assert/strict';
import test from 'node:test';
import { argumentFields, pathSuffix } from '../../lib/bridge/argument-tree.ts';
import { checkEvidence } from '../../lib/selfcheck/evidence.ts';
import { matchNumber } from '../../lib/verify/numbers.ts';

const count = { kind: 'int', name: 'count', unit: 'person' };
const amount = { kind: 'option-int', name: 'amount', unit: 'fen' };
const param = { name: 'record', kind: 'struct', fields: [
  { kind: 'list', name: 'rows', element: { kind: 'tuple', items: [count, amount] } },
] };
const text = '虚构记录中股东有八十名。核定金额人民币80元。另一笔费用为50元。';
const verify = (rows, excerpts = ['股东有八十名', '另一笔费用为50元', '核定金额人民币80元']) => {
  const checks = [];
  checkEvidence({ claims: [{ id: 'A', modelId: 'm', args: [{ rows }],
    evidence: excerpts.map(excerpt => ({ excerpt, materialId: 'case', argIndex: 0 })) }],
  caseMaterials: [{ id: 'case', text }] }, new Map([['m', { params: [param] }]]), checks);
  return checks;
};

test('an excerpt may support several fields and different excerpts may support siblings', () => {
  const checks = verify([[80, 8000], [80, null], [80, 5000]]);
  assert.ok(checks.every(c => c.ok), JSON.stringify(checks.filter(c => !c.ok)));
  const numbers = checks.filter(c => c.actual.numeric);
  assert.equal(numbers.length, 5);
  for (const { actual: { argIndex, numeric, path } } of numbers) {
    assert.equal(argIndex, 0);
    assert.equal(path[0], 'rows');
    assert.equal(text.slice(numeric.start, numeric.end), numeric.raw);
  }
  for (const [input, at] of [[[[35, 8000]], 0], [[[80, 3500]], 1]]) {
    const failed = verify(input).filter(c => !c.ok);
    assert.equal(failed.length, 1);
    assert.ok(failed[0].target.endsWith('.rows[0][' + at + ']'));
  }
  assert.ok(verify([[80, 8000]], ['核定金额人民币80元']).some(c => !c.ok));
  assert.ok(verify([[80, 8000]], ['股东有八十名', '核定金额人民币80']).some(c => !c.ok));
});

test('person counts do not match digit fragments, shifts or other units', () => {
  for (const s of ['80人', '八十名股东', '80 名成员']) assert.equal(matchNumber(s, 80, 'person').ok, true, s);
  for (const s of ['180人', '80天', '80人次', '80元', '80家', '第80名', '约80人', '80人左右']) {
    assert.equal(matchNumber(s, 80, 'person').ok, false, s);
  }
});

test('only active branches and typed values are traversed, never the DSL argument index', () => {
  const spec = { kind: 'adt', cases: [{ tag: 'one', fields: [{ kind: 'sum', name: 'pair', left: count, right: amount }] }] };
  const v = { tag: 'one', fields: { pair: { tag: 'inr', value: 5000 } } };
  const [field] = [...argumentFields(spec, v)];
  assert.equal(pathSuffix(field.path), '.fields.pair.value');
  assert.equal(field.spec.unit, 'fen');
  const table = { kind: 'fun-table', ret: amount, domainKeys: ['a.b'], returnsByKey: { 'a.b': count } };
  const [entry] = [...argumentFields(table, { 'a.b': 80 })];
  assert.equal(pathSuffix(entry.path), '["a.b"]');
  assert.equal(entry.spec.unit, 'person');
  const fn = { kind: 'fn-expr', ret: amount };
  assert.equal([...argumentFields(fn, { op: 'arg', index: 0 })].some(f => typeof f.value === 'number'), false);
  assert.equal([...argumentFields(fn, { op: 'lit', value: 0 })][0].value, 0);
});

test('each list item resolves sibling-dependent units against its own fields', () => {
  const threshold = { kind: 'int', name: 'threshold', unit: 'measureThreshold',
    unitSource: { selection: { from: 'kind', units: { staff: 'person', assets: 'tenThousandYuan' } } } };
  const items = { kind: 'list', name: 'rows', element: { kind: 'struct', fields: [
    { kind: 'enum', name: 'kind', values: ['staff', 'assets'] }, threshold,
  ] } };
  const check = text => {
    const checks = [];
    checkEvidence({ claims: [{ id: 'A', modelId: 'm', args: [[{ kind: 'staff', threshold: 80 }, { kind: 'assets', threshold: 80 }]],
      evidence: [{ excerpt: text, materialId: 'case', argIndex: 0 }] }], caseMaterials: [{ id: 'case', text }] },
    new Map([['m', { params: [items] }]]), checks);
    return checks;
  };
  assert.equal(check('虚构案例中有80人，资产80万元。').every(c => c.ok), true);
  assert.equal(check('虚构案例中有80人，资产80元。').every(c => c.ok), false);
  assert.equal(check('虚构案例中有80人，另有80人。').every(c => c.ok), false);
});

test('function return values follow branches and scoped aliases, ignoring conditions and indices', () => {
  const fn = { kind: 'fn-expr', ret: amount };
  const lit = value => ({ op: 'lit', value });
  const ref = { op: 'var', name: 'n' };
  const cond = { op: 'cmp', cmpOp: 'lt', args: [{ op: 'arg', index: 0 }, lit(17)] };
  const value = { op: 'let', name: 'n', value: lit(8000), body: { op: 'if', cond, then: ref, else: {
    op: 'let', name: 'n', value: lit(3500), body: { op: 'if', cond, then: ref, else: ref },
  } } };
  const rows = [...argumentFields(fn, value)];
  assert.deepEqual(rows.map(f => [pathSuffix(f.path), f.value]), [
    ['.body.else.value.value', 3500], ['.value.value', 8000],
  ]);
  const checks = [];
  checkEvidence({ claims: [{ id: 'A', modelId: 'm', args: [value],
    evidence: [{ excerpt: text, materialId: 'case', argIndex: 0 }] }],
  caseMaterials: [{ id: 'case', text }] }, new Map([['m', { params: [fn] }]]), checks);
  assert.deepEqual(checks.filter(c => !c.ok).map(c => c.actual.value), [3500]);
  assert.deepEqual([...argumentFields(fn, { op: 'let', name: 'n', value: lit(5000),
    body: { op: 'let', name: 'n', value: ref, body: ref } })].map(f => f.value), [5000]);
});
