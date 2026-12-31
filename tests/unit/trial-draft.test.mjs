import assert from 'node:assert/strict';
import test from 'node:test';
import { draftJson, isFilled, missingPath, trialErrors } from '../../web/trial-draft.ts';

test('unfilled parameters cannot become null in model input or review', () => {
  for (const value of [undefined, [undefined], Array(3), { field: undefined }, { tag: 'inr', value: [undefined] }]) {
    assert.equal(isFilled(value), false);
    assert.equal(draftJson(value), '');
  }
  assert.equal(missingPath([{ row: [false, undefined] }], '$'), '$[0].row[1]');
  const filled = [false, 0, '', null, 'undetermined', [], {}, { field: [null, false] }];
  assert.equal(isFilled(filled), true);
  assert.deepEqual(JSON.parse(draftJson(filled)), filled);
  assert.deepEqual(trialErrors([], []), []);
});

test('an explicit unknown is different from an omitted or malformed field', () => {
  const tri = { kind: 'tri', name: 'approved', typeLabel: 'FactStatus' };
  const fact = { kind: 'struct', name: 'case', typeLabel: 'Fact', fields: [tri] };
  assert.match(trialErrors([fact], [{ approved: undefined }])[0], /参数 1.*\.approved.*尚未填写/);
  assert.match(trialErrors([fact], [{}])[0], /缺少字段 approved/);
  assert.match(trialErrors([fact], [{ approved: null }])[0], /三值/);
  assert.deepEqual(trialErrors([fact], [{ approved: 'undetermined' }]), [null]);
});
