import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBackupJson, makeBackup, validateSnapshot } from '../../web/state.ts';
import { buildStarterForModel } from '../../web/starter.ts';

test('backup roundtrip and validation rejects bad files cleanly', () => {
  const spec = {
    id: 'm1', module: 'Mod', name: 'm1', lawId: 'cn_01', edition: '2024-01-01', article: '1', paragraph: '1',
    quote: '测试', conclusion: '', precomputeMode: 'sample', paramCount: 2, quoteVerified: true,
    params: [
      { index: 0, name: 'p0', typeLabel: 'FactStatus', kind: 'tri' },
      { index: 1, name: 'p1', typeLabel: 'Nat', kind: 'int' },
    ],
    result: { typeLabel: 'FactStatus', kind: 'tri' },
  };
  const st = buildStarterForModel(spec);
  assert.equal(st.rule.vars.length, 2);
  assert.equal(st.mapping.bindings.length, 2);
  const snap = makeBackup({ selectedModelId: 'm1', engine: 'wasm', rule: st.rule, mapping: st.mapping });
  const restored = parseBackupJson(JSON.stringify(snap));
  assert.equal(restored.rule.title, st.rule.title);
  assert.throws(() => validateSnapshot({ format: 'other' }), /format/);
  assert.throws(() => parseBackupJson('{bad json'), /JSON/);
});

test('修订号只能沿当前版本提交，旧草案被删除后不能以原编号重建', async () => {
  const { checkRevision, DraftConflict, newDraft } = await import('../../web/draft-db.ts');
  const a = newDraft({}, 'new');
  const b = newDraft({}, 'copy');
  assert.notEqual(a.id, b.id);
  assert.equal(a.revision, 0);
  assert.doesNotThrow(() => checkRevision(undefined, 0));
  assert.doesNotThrow(() => checkRevision({ revision: 2 }, 2));
  for (const expected of [0, 1, 3]) {
    assert.throws(() => checkRevision({ revision: 2 }, expected), e => e instanceof DraftConflict && !e.removed);
  }
  assert.throws(() => checkRevision(undefined, 1), e => e instanceof DraftConflict && e.removed);
});

test('损坏的表达式、结果转换与未知模型选择无法破坏编辑器', () => {
  const spec = { id: 'm1', name: 'm1', params: [], result: { kind: 'tri' } };
  const valid = makeBackup({ selectedModelId: 'm1', engine: 'wasm', ...buildStarterForModel(spec) });
  const bad = [
    { selectedModelId: '' },
    { rule: { ...valid.rule, when: [{ kind: 'not', arg: null }] } },
    { mapping: { ...valid.mapping, resultExtract: { kind: 'compare', path: null } } },
    { mapping: { ...valid.mapping, resultExtract: { kind: 'or', args: [null] } } },
    { mapping: { ...valid.mapping, bindings: [null] } },
  ];
  for (const patch of bad) assert.throws(() => parseBackupJson(JSON.stringify({ ...valid, ...patch })));
});
