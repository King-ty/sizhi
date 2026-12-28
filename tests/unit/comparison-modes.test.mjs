import test from 'node:test';
import assert from 'node:assert/strict';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { comparison, isConflict, runCollisionBatch } from '../../lib/collide/engine.ts';
import { planRuleBindings } from '../../lib/collide/candidates.ts';
import { simplifyConfirmed } from '../../lib/collide/minimize.ts';
import { buildReport, comparisonLine, renderMarkdownReport } from '../../lib/collide/report.ts';

const { bridge } = await getNodeRuntimeDeps();
const vars = ['x1', 'x2'].map(id => ({ id, type: 'tri', label: id }));
const rule = { vars, when: [{ kind: 'var', name: 'x1' }], unless: [], then: 'established' };
const mapping = {
  modelId: 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art41NationalEffect',
  bindings: vars.map(({ id }, argIndex) => ({ source: 'var', varId: id, argIndex })),
  resultExtract: { kind: 'direct' },
};

test('三值的九种关系与四种冲突口径逐一核对', () => {
  const tri = ['established', 'negated', 'undetermined'];
  const relations = [
    ['same', 'draft-yes-model-no', 'more-certain'],
    ['draft-no-model-yes', 'same', 'more-certain'],
    ['less-certain', 'less-certain', 'same'],
  ];
  for (const [i, draft] of tri.entries()) for (const [j, model] of tri.entries()) {
    assert.equal(comparison(draft, model), relations[i][j]);
    assert.equal(isConflict(draft, model, 'both-opposite'), i !== j && i < 2 && j < 2);
    assert.equal(isConflict(draft, model, 'draft-yes-model-no'), i === 0 && j === 1);
    assert.equal(isConflict(draft, model, 'draft-no-model-yes'), i === 1 && j === 0);
    assert.equal(isConflict(draft, model, 'strict-equivalence'), i !== j);
  }
});

test('第 41 条只看第一条件。9 组实算包含双方未定。默认、方向筛选与严格保留同一份分类', async () => {
  for (const [mode, expected] of [['both-opposite', 1], ['draft-yes-model-no', 1], ['draft-no-model-yes', 0], ['strict-equivalence', 3]]) {
    let invoked = 0;
    const counted = { getModelSpec: id => bridge.getModelSpec(id), run(id, args) { invoked++; return bridge.run(id, args); } };
    const s = await runCollisionBatch(rule, mapping, counted, planRuleBindings(rule), mode, { isExhaustive: true });
    assert.equal(invoked, 9);
    assert.equal(s.validCount, 9);
    assert.equal(s.unknownCount, 4);
    assert.equal(s.conflictCount, expected);
    assert.equal(s.differenceCount, 3);
    assert.deepEqual(s.relationCounts, { same: 6, 'draft-yes-model-no': 1, 'draft-no-model-yes': 0, 'more-certain': 1, 'less-certain': 1 });
    assert.equal(s.cases.length + s.otherDifferences.length, 3);
    for (const c of [...s.cases, ...s.otherDifferences]) {
      assert.equal(c.relation, comparison(c.draftConclusion, c.modelConclusion));
      assert.equal(isConflict(c.draftConclusion, c.modelConclusion, mode), s.cases.includes(c));
    }
    const report = buildReport({ summary: s, draftSummaryLines: [], mappingTextLines: [] });
    const md = renderMarkdownReport(report);
    assert.equal(report.conflictMode, mode);
    assert.ok(md.includes(comparisonLine(s)));
    assert.ok(md.includes('草案更确定 1 组，草案更不确定 1 组'));
    assert.match(md, /x1/);
    if (expected === 3) {
      const simplified = await simplifyConfirmed(rule, s, async input => {
        const match = s.cases.find(c => c.input.x1 === input.x1 && c.input.x2 === input.x2);
        return match ?? { kind: 'uncovered' };
      });
      assert.deepEqual(simplified.cases.map(c => c.relation), s.cases.map(c => c.relation));
    }
  }
});

test('严格模式的抽样和故障不表示等价，也不把失败当作确定性差异', async () => {
  const s = await runCollisionBatch(rule, mapping, bridge, [{ x1: 'negated', x2: 'negated' }], 'strict-equivalence');
  assert.equal(s.conflictCount, 0);
  assert.equal(s.exhaustive, false);
  assert.match(s.notes.join(' '), /不能.*等价/);
  const bad = await runCollisionBatch(rule, mapping, { getModelSpec: id => bridge.getModelSpec(id), run: () => ({ status: 'error' }) },
    planRuleBindings(rule), 'strict-equivalence', { isExhaustive: true });
  assert.equal(bad.executionFailureCount, 9);
  assert.equal(bad.differenceCount, 0);
  assert.equal(bad.exhaustive, false);
  assert.equal(bad.validCount, 0);
});
