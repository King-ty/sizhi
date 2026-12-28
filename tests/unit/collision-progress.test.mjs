import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateCandidateBindings, planRuleBindings } from '../../lib/collide/candidates.ts';
import { runCollisionBatch } from '../../lib/collide/engine.ts';
import { simplifyConfirmed } from '../../lib/collide/minimize.ts';
import { buildReport, countLine, renderMarkdownReport } from '../../lib/collide/report.ts';
import { generateZ3Bindings } from '../../lib/z3/generate.ts';

const vars = [{ id: 'age', type: 'int' }, { id: 'a', type: 'tri' }];
const rule = { vars, when: [], unless: [], then: 'established' };
const model = { id: 'demo', params: [], result: { kind: 'tri' } };
const mapping = { modelId: model.id, bindings: [], resultExtract: { kind: 'direct' } };
const result = { status: 'ok', result: 'negated' };
const bridge = { getModelSpec: async () => model, run: async () => result };
const batch = (rule, inputs, opts, live = bridge) => runCollisionBatch(rule, mapping, live, inputs, 'both-opposite', opts);

function accounting(s) {
  assert.equal(s.plannedCount, s.startedCount + s.notRunCount);
  assert.equal(s.startedCount, s.completedCount);
  assert.equal(s.completedCount, s.testedCount);
  assert.equal(s.completedCount, s.validCount + s.uncoveredCount + s.executionFailureCount + s.extractionFailureCount);
  assert.ok(s.unknownCount <= s.validCount);
  assert.ok(s.conflictCount <= s.validCount);
}

test('同一输入只实算一次。14 × 3 产生 42 组，阈值单独取相邻值。抽样与有限全域区分', async () => {
  const inputs = generateCandidateBindings(vars);
  assert.equal(inputs.bindings.length, 42);
  assert.equal(inputs.exhaustive, false);
  assert.equal(generateCandidateBindings(vars, 20_000, [2, 2, 1, 1]).total, 6);
  assert.deepEqual(generateCandidateBindings([], 0).bindings, []);
  const withEdge = planRuleBindings({ ...rule, unless: [{ kind: 'not', arg: {
    kind: 'cmp', op: '<=', left: { kind: 'var', name: 'age' }, right: { kind: 'int', value: 37 },
  } }] });
  assert.deepEqual([...new Set(Array.from(withEdge, x => x.age))].slice(0, 3), [37, 36, 38]);
  let calls = 0;
  const s = await batch(rule, [...inputs.bindings, { a: 'negated', age: 0 }], { isExhaustive: true },
    { ...bridge, run: async () => { calls++; return result; } });
  assert.equal(calls, 42);
  assert.equal(s.plannedCount, 42);
  assert.equal(s.exhaustive, false);
  const triRule = { ...rule, vars: [vars[1]] };
  const tri = planRuleBindings(triRule);
  for (const isExhaustive of [true, false]) assert.equal((await batch(triRule, tri, { isExhaustive })).exhaustive, isExhaustive);
  assert.equal((await batch(triRule, [{ a: 'negated' }, { a: 'negated' }, { a: 'established' }], { isExhaustive: true })).exhaustive, false);
});

for (const at of [0, 3, 22]) test(`计划 20,000，完成 ${at} 组时取消，页面、Markdown、JSON 保留实算结果`, async () => {
  const big = { ...rule, vars: Array.from({ length: 10 }, (_, i) => ({ id: 'v' + i, type: 'tri' })) };
  const plan = planRuleBindings(big);
  let generated = 0, calls = 0, done = 0;
  const source = { ...plan, *[Symbol.iterator]() { for (const input of plan) { generated++; yield input; } } };
  const s = await batch(big, source, {
    shouldCancel: () => done === at, onProgress: (n, total) => { assert.equal(total, 20000); done = n; },
  }, { ...bridge, run: async () => {
    calls++;
    switch (calls % 5) {
      case 0: throw new Error('test');
      case 2: return { status: 'ok', result: 'undetermined' };
      case 3: return { status: 'ok', result: [] };
      case 4: return { status: 'not-in-precompute' };
      default: return result;
    }
  } });
  assert.equal(calls, at);
  assert.equal(generated, at);
  assert.equal(s.plannedCount, 20000);
  assert.equal(s.completedCount, at);
  assert.equal(s.cases.length, Math.ceil(at / 5));
  assert.equal(s.exhaustive, false);
  assert.equal(s.cancelled, true);
  accounting(s);
  const r = buildReport({ summary: s, draftSummaryLines: [], mappingTextLines: [], modelQuote: '示例' });
  const json = JSON.parse(JSON.stringify(r));
  accounting(json);
  assert.deepEqual(json.cases, s.cases);
  assert.equal(json.cancelled, true);
  assert.equal(json.completedCount, at);
  const md = renderMarkdownReport(r);
  assert.ok(md.includes(countLine(s)));
  assert.match(md, /已取消，分析未完成/);
  assert.doesNotMatch(md, /已穷举全域/);
  if (at) assert.match(md, /反例 1/);
});

test('简化失败、中途取消或结果改变，保留原反例与两侧原结论，成功只附加已复核输入', async () => {
  const s = await batch(rule, [{ age: 35, a: 'negated' }]);
  const original = s.cases[0];
  for (const f of [() => { throw Error('test'); }, () => ({ kind: 'uncovered' }),
    input => ({ ...original, input, modelConclusion: 'undetermined' })]) {
    const failed = await simplifyConfirmed(rule, s, f);
    assert.deepEqual(failed.cases, s.cases);
  }
  let calls = 0;
  const cancelled = await simplifyConfirmed(rule, s, input => { calls++; return { ...original, input }; }, { shouldCancel: () => calls >= 2 });
  assert.equal(cancelled.cancelled, true);
  assert.equal(calls, 2);
  assert.deepEqual(cancelled.cases, s.cases);
  const ok = await simplifyConfirmed(rule, s, input => ({ ...original, input }));
  assert.equal(ok.cases[0].input.age, 35);
  assert.equal(ok.cases[0].simplified.input.age, 0);
  assert.equal(ok.completedCount, 1);
});

test('求解器取消已发出的请求，不再生成下一组', async () => {
  let calls = 0;
  const solving = await generateZ3Bindings(rule, async () => { calls++; throw Error('cancel'); },
    { target: 'draft-yes', count: 60, shouldCancel: () => calls > 0 });
  assert.equal(calls, 1);
  assert.deepEqual(solving, { bindings: [], exhausted: false });
});
