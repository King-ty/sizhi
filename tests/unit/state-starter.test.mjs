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
