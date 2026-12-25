import test from 'node:test';
import assert from 'node:assert/strict';
import { cartesian, generateInputCombinations } from '../../scripts/build-model-data.mjs';

test('cartesian respects limit without truncating tuple/field arity', () => {
  const combos = cartesian([[1, 2, 3], ['a', 'b'], [true, false], [10]], 10);
  assert.ok(combos.length === 10);
  for (const row of combos) assert.equal(row.length, 4);
});

test('struct param generator produces complete JSON objects with zero undefined fields', () => {
  const spec = {
    params: [{
      index: 0, kind: 'struct',
      fields: [
        { name: 'a', kind: 'tri' }, { name: 'b', kind: 'tri' },
        { name: 'c', kind: 'tri' }, { name: 'd', kind: 'tri' }, { name: 'e', kind: 'tri' },
      ],
    }],
  };
  const g = generateInputCombinations(spec, 20000, 2000);
  assert.ok(g.combos.length > 0);
  for (const row of g.combos) {
    assert.equal(row.length, 1);
    assert.equal(Object.keys(row[0]).length, 5);
    const serialized = JSON.stringify(row);
    assert.ok(!serialized.includes('null') && Object.values(row[0]).every((v) => v !== undefined));
  }
});
