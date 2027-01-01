import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModelArgs, extractModelConclusion } from '../../lib/collide/mapping.ts';
import { generateTriCartesian, isConflict, runCollisionBatch } from '../../lib/collide/engine.ts';
import { minimizeBinding } from '../../lib/collide/minimize.ts';
import { buildReport, renderMarkdownReport } from '../../lib/collide/report.ts';
import { StaticRunner } from '../../lib/bridge/static-runner.ts';

const modelSpec = {
  id: 'demo.art1',
  module: 'Demo',
  name: 'art1',
  lawId: 'cn_99_999',
  edition: '2024-01-01',
  article: '1',
  paragraph: '1',
  quote: '示例引文，罚款二十元以内。',
  conclusion: '测试',
  precomputeMode: 'exhaustive',
  paramCount: 2,
  params: [
    { index: 0, name: 'p1', typeLabel: 'FactStatus', kind: 'tri' },
    { index: 1, name: 'p2', typeLabel: 'Nat', kind: 'int', unit: 'fen' },
  ],
  result: { typeLabel: 'FactStatus', kind: 'tri' },
  quoteVerified: true,
};

function makeFakeBridge() {
  return new StaticRunner({
    manifestUrl: './model-data/manifest.json',
    fetchJson: async (url) => {
      if (url.endsWith('manifest.json')) {
        return {
          format: 'rule-sandbox-manifest',
          upstreamCommit: 'abc123',
          lawFiles: [{ lawId: 'cn_99_999', file: 'cn_99_999.json', count: 1 }],
          models: [modelSpec],
        };
      }
      assert.equal(url, './model-data/cn_99_999.json');
      const entries = [];
      for (const tri of ['negated', 'undetermined', 'established']) {
        entries.push({ args: [tri, 1000], result: tri });
        entries.push({ args: [tri, 2000], result: tri === 'established' ? 'negated' : tri });
      }
      return {
        format: 'rule-sandbox-precompute',
        models: { 'demo.art1': { mode: 'exhaustive', exhaustive: false, entries } },
      };
    },
  });
}

test('mapping converts units, constants and extracts tuple/field results', () => {
  const mapping = {
    modelId: 'demo.art1',
    resultExtract: { kind: 'direct' },
    bindings: [
      { argIndex: 0, source: 'const', constValue: 'established' },
      { argIndex: 1, source: 'var', varId: 'amountYuan', factor: 100 },
    ],
  };
  assert.deepEqual(buildModelArgs(mapping, { amountYuan: 20 },
    [{ id: 'amountYuan', label: '金额', type: 'int', unit: 'yuan' }], modelSpec), ['established', 2000]);
  assert.equal(extractModelConclusion(['negated', 'established'], { kind: 'index', index: 0 }), 'negated');
  assert.equal(extractModelConclusion({ ok: true }, { kind: 'field', field: 'ok' }), 'established');
  assert.equal(extractModelConclusion({ bad: 1 }, { kind: 'field', field: 'missing' }), null);
});

test('StaticRunner + collision batch + minimization find real precomputed conflicts and report them', async () => {
  const bridge = makeFakeBridge();
  const r1 = await bridge.run('demo.art1', ['established', 1000]);
  assert.equal(r1.status, 'ok');
  assert.equal(r1.result, 'established');
  const r2 = await bridge.run('demo.art1', ['established', 999]);
  assert.equal(r2.status, 'not-in-precompute');

  const rule = {
    format: 'rule-sandbox-rule',
    id: 'r1',
    title: '超过十元测试',
    vars: [{ id: 'amountYuan', label: '金额', type: 'int', unit: 'yuan' }],
    when: [{ kind: 'cmp', op: '>', left: { kind: 'var', name: 'amountYuan' }, right: { kind: 'int', value: 10 } }],
    unless: [],
    then: 'established',
    effectKind: 'penalty',
  };
  const mapping = {
    modelId: 'demo.art1',
    resultExtract: { kind: 'direct' },
    bindings: [
      { argIndex: 0, source: 'const', constValue: 'established' },
      { argIndex: 1, source: 'var', varId: 'amountYuan', factor: 100 },
    ],
  };
  const candidates = [5, 10, 15, 20].map((amountYuan) => ({ amountYuan }));
  const summary = await runCollisionBatch(rule, mapping, bridge, candidates, 'both-opposite', { isExhaustive: true });
  // candidates include 5 and 10 where draft is negated and 1000/2000 mapping runs: 5->500 uncovered, 10->1000 model established (draft negated => conflict!)
  assert.ok(summary.conflictCount >= 1);
  const min = minimizeBinding(rule, summary.cases[0].input, (b) => {
    const d = b.amountYuan > 10 ? 'established' : 'negated';
    const modelVal = b.amountYuan === 20 ? 'negated' : 'established';
    return isConflict(d, modelVal, 'both-opposite');
  });
  assert.ok(min.amountYuan <= summary.cases[0].input.amountYuan);

  const report = buildReport({
    generatedAt: '2026-12-25T00:00:00.000Z',
    upstreamCommit: 'abc123',
    draftTitle: rule.title,
    draftSummaryLines: ['示例草案'],
    modelId: modelSpec.id,
    modelTitle: modelSpec.name,
    modelQuote: modelSpec.quote,
    mappingTextLines: ['金额(元) → 第2参数(分) ×100'],
    summary,
    methodLabel: '单元测试样本对撞',
    z3Used: false,
  });
  const md = renderMarkdownReport(report);
  assert.match(md, /证据等级/);
  assert.match(md, /上游 lean-cn-law/);
});

test('cartesian tri generator exhausts 3^n combinations', () => {
  const vars = [
    { id: 'a', label: 'A', type: 'tri' },
    { id: 'b', label: 'B', type: 'tri' },
  ];
  const r = generateTriCartesian(vars, 100);
  assert.equal(r.total, 9);
  assert.equal(r.exhaustive, true);
  assert.equal(r.bindings.length, 9);
});
