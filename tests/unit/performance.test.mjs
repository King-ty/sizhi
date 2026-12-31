import { test } from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { assess, checkSmoke, compare, runTrial, stats } from '../perf/policy.ts';
import { limits, minimumPairs } from '../perf/limits.ts';
import { tasks } from '../perf/measure.ts';
import { comparable, createReport, forDelivery, verdict } from '../perf/report.ts';
import { review } from '../perf/review.ts';
import { coverageDiff, coverageIndex } from '../perf/coverage.ts';
import { expand, reference } from '../perf/reference.ts';

function sample(ms, changes = {}) {
  const metrics = {};
  for (const [key, limit] of Object.entries(limits('graph'))) {
    metrics[key] = limit.kind === 'equal' ? limit.value : 0;
  }
  return { metrics: { ...metrics, 'shared.ms': ms, ...changes }, facts: { test: 'fixed' } };
}
function trial(values, override = {}, count = minimumPairs) {
  let runs = 0, warned = 0;
  const result = runTrial('graph', count, side => side === 'A' ? sample(100)
    : sample(values[Math.floor(runs++ / count)], override), true, () => { warned++; });
  return { result, runs, warned };
}

test('配对性能取真实分位数，绝对差与相对差必须同时达到阈值，吞吐量方向相反', () => {
  assert.deepEqual(stats([1, 4, 2, 3, 19]), { count: 5, p50: 3, p95: 19, max: 19 });
  assert.throws(() => stats([NaN]));
  const one = (a, b, kind = 'higher') => compare('shared.ms', { kind, fraction: .5, floor: 40 }, [
    { order: 'AB', baseline: sample(a), candidate: sample(b) },
  ]);
  assert.equal(one(2, 32).breach, null);
  assert.equal(one(500, 560).breach, null);
  assert.equal(one(500, 200, 'lower').breach, 'variable');
  assert.equal(one(0, 4).fraction, null);
  const { result, runs, warned } = trial([110]);
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.affected, []);
  assert.equal(runs, minimumPairs);
  assert.equal(warned, 0);
  assert.equal(result.pairs[0][0].order, 'AB');
  assert.equal(result.pairs[0][1].order, 'BA');
});

test('一次慢样本保留为警告，连续慢两轮之后恢复也不能拦截', () => {
  for (const values of [[350, 100, 100], [350, 350, 100], [350, 100, 350]]) {
    const { result, runs, warned } = trial(values);
    assert.equal(result.status, 'warn');
    assert.equal(runs, minimumPairs * 3);
    assert.equal(warned, 1);
    assert.equal(result.rounds.length, 3);
    assert.equal(result.pairs[1][0].order, 'BA');
    assert.deepEqual(assess('graph', result.pairs), result);
  }
});

test('确定性指标一次超限即拦截，持续严重退化须同一指标再确认两轮', () => {
  const stable = trial([110], { 'layout.models': 1 });
  assert.equal(stable.runs, 1);
  assert.equal(stable.result.status, 'block');
  assert.deepEqual(stable.result.reasons, ['layout.models']);
  const repeated = trial([350, 325, 300]);
  assert.equal(repeated.result.status, 'block');
  assert.equal(repeated.runs, minimumPairs * 3);
  assert.deepEqual(repeated.result.reasons, ['shared.ms']);
  assert.equal(assess('graph', repeated.result.pairs.slice(0, 2)).status, 'pending');
  assert.equal(assess('graph', repeated.result.pairs, false).status, 'pending');
  assert.equal(trial([100], {}, minimumPairs - 1).result.status, 'pending');
  const different = repeated.result.pairs;
  for (const pair of different[2]) {
    pair.candidate.metrics['shared.ms'] = 100;
    pair.candidate.metrics['layout.ms'] = 200;
  }
  assert.equal(assess('graph', different).status, 'warn');
  different[0][1].order = 'AB';
  assert.equal(assess('graph', different).status, 'pending');
  delete different[0][0].candidate.metrics['shared.ms'];
  assert.throws(() => assess('graph', different));
});

function readingFor(task) {
  const metrics = Object.fromEntries(Object.entries(limits(task)).map(([key, limit]) =>
    [key, limit.kind === 'equal' ? limit.value : 0]));
  return { metrics, facts: task === 'web' ? { browser: 'fixture' } : { control: 'fixture' }, series: { calls: [3, 2, 1] } };
}

function paired() {
  const report = createReport(minimumPairs);
  const subject = { code: 'A', program: 'source', resources: 'data', fixture: 'fixed',
    dirty: false, upstream: 'v1', machine: report.machine, size: { models: 3 } };
  const row = { stage: 'fixed', baseline: subject, candidate: { ...subject, code: 'B' }, failures: [], runs: {} };
  for (const task of tasks) row.runs[task] = runTrial(task, minimumPairs, () => readingFor(task));
  report.comparisons.push(row);
  return report;
}

test('重算只读原始样本，忽略既有结论。阻止确定性越界，单独标记样本不足和环境差异', () => {
  const report = paired();
  const row = report.comparisons[0];
  const expected = row.candidate;
  assert.equal(forDelivery(report, expected).status, 'pass');
  assert.equal(forDelivery(report, { ...expected, resources: 'changed' }).status, 'pending');
  assert.equal(forDelivery(report, { ...expected, dirty: true }).status, 'pending');
  assert.equal(forDelivery({ ...report, driver: 'other' }, expected).status, 'pending');
  assert.equal(verdict({ ...report, pairs: 100 }).status, 'pending');
  assert.throws(() => verdict({ ...report, policy: 'another version' }), /版本/);
  row.candidate.machine = { ...report.machine, os: 'other' };
  assert.equal(verdict(report).status, 'pending');
  row.candidate.machine = report.machine;
  const browser = row.runs.web.pairs[0][0].candidate.facts;
  browser.browser = 'other';
  assert.equal(verdict(report).status, 'pending');
  browser.browser = 'fixture';
  const key = 'sqlite-fts5.models';
  row.runs[key].pairs[0][3].candidate.metrics.packReads = 2;
  assert.equal(row.runs[key].status, 'pass');
  assert.deepEqual(verdict(report).blocked, ['full', 'sqlite']);
  delete row.runs[key];
  assert.equal(verdict(report).status, 'pending');
  row.failures.push({ task: key, side: 'A' });
  assert.equal(verdict(report).status, 'pending');
  row.failures.push({ task: key, side: 'B' });
  assert.equal(verdict(report).status, 'block');
});

test('快速检查没有伪造的基线。首次原始记录能无损还原，拒绝将变更候选或失败轮设成基线', () => {
  const report = paired();
  const row = report.comparisons[0];
  assert.throws(() => reference(report));
  const smoke = { stage: 'smoke', candidate: row.candidate, failures: [],
    runs: Object.fromEntries(tasks.map(task => [task, checkSmoke(task, readingFor(task))])) };
  const fast = { ...report, pairs: 1, comparisons: [smoke] };
  assert.equal(verdict(fast).scope, 'deterministic');
  assert.equal(verdict(fast).status, 'pass');
  assert.equal(forDelivery(fast, smoke.candidate).status, 'pending');
  smoke.runs.web.candidate.metrics['cold.data'] = 1;
  assert.equal(verdict(fast).status, 'block');
  row.stage = 'calibration';
  assert.throws(() => reference(report));
  row.candidate = row.baseline;
  const raw = reference(report);
  assert.deepEqual(expand(JSON.parse(JSON.stringify(raw))), report);
  assert.equal(verdict(expand(raw)).status, 'pass');
  raw.samples.graph.metrics['layout.models'][1] = 10;
  assert.equal(verdict(expand(raw)).status, 'block');
  assert.throws(() => reference(expand(raw)));
});

test('升级语料保留两组对照，先固定数据比较代码，再固定候选程序比较新旧数据', () => {
  const report = paired();
  const row = report.comparisons[0];
  const upgrade = { ...structuredClone(row), stage: 'upgrade', baseline: row.candidate,
    candidate: { ...row.candidate, code: 'C', resources: 'new', upstream: 'v2', size: { models: 5 } } };
  assert.ok(!comparable('fixed', row.baseline, upgrade.candidate));
  assert.ok(comparable('upgrade', row.candidate, upgrade.candidate));
  assert.throws(() => verdict({ ...report, comparisons: [upgrade] }));
  report.comparisons.push(upgrade);
  assert.equal(verdict(report).status, 'pass');
  upgrade.candidate.program = 'wrong';
  assert.equal(verdict(report).status, 'pending');
  upgrade.baseline = row.baseline;
  assert.throws(() => verdict(report), /两个阶段/);
});

test('v1 同版校准保留每个场景的全部实测样本，按记录中的顺序重放', () => {
  const input = JSON.parse(fs.readFileSync(new URL('../perf/reference-v1.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(input.samples), [...tasks]);
  const full = expand(input);
  assert.equal(verdict(full).status, 'pass');
  assert.deepEqual(reference(full), input);
  for (const sample of Object.values(input.samples)) {
    for (const series of Object.values(sample.metrics)) assert.equal(series.length, minimumPairs * 2);
    assert.equal(sample.order.length, minimumPairs);
  }
});

function subset(key, subject, id = 'M', offset = 0) {
  const laws = [{ key, canonicalTitle: '示例法', edition: '2000' }];
  const articles = [0, 1].map(i => ({ ref: 'corpus/sample.md', article: '1', text: '不应写进报告',
    source: { lawKey: key, start: i + offset, end: i + offset + 1 } }));
  return coverageIndex(laws, articles, [id], subject, { bytes: 100, modelIndexBytes: 30, manifestBytes: 20 });
}

function sameCount() {
  const r = paired(), pair = r.comparisons[0];
  r.coverageVersion = 1;
  pair.baseline.size = pair.candidate.size = { laws: 1, articleRecords: 2, models: 1, corpusFiles: 1 };
  pair.candidate.resources = 'new';
  const first = subset('one', pair.baseline);
  pair.coverage = coverageDiff(first, subset('one', pair.candidate));
  return { r, pair, first };
}

test('同数量也逐项核对法律、同条不同位置与模型，报告不含原文', () => {
  const { r, pair, first } = sameCount();
  assert.equal(verdict(r).status, 'pass');
  pair.coverage = coverageDiff(first, subset('two', pair.candidate, 'N'));
  const diff = pair.coverage;
  assert.equal(diff.laws.removed[0].key, 'one');
  assert.equal(diff.laws.added[0].key, 'two');
  assert.deepEqual(diff.articles.removed.map(a => a.start), [0, 1]);
  assert.deepEqual(diff.models, { removed: ['M'], added: ['N'] });
  assert.ok(!JSON.stringify(diff).includes('不应写进报告'));
  const { analysis: [view], summary } = review(r);
  assert.equal(summary.status, 'pending');
  assert.equal(view.sameScale.issue, 'coverage');
  assert.equal(view.observation.delta.models, 0);
  assert.equal(view.observation.volume[1].bytes, 100);
  assert.equal(view.observation.initialLoad[0]['cold.bytes'].count, minimumPairs);
  assert.equal(view.observation.observationOnly, true);
  assert.equal(view.sameScale.needed.length, 2);
  assert.deepEqual(view.sameScale.needed[0].tasks, tasks);
  assert.equal(view.scenarios.length, tasks.length);
  pair.coverage = coverageDiff(first, subset('one', pair.candidate, 'M', 1));
  assert.equal(pair.coverage.articles.added.length, 1);
  assert.equal(pair.coverage.articles.removed.length, 1);
  assert.equal(verdict(r).status, 'pending');
});

test('报告缺失覆盖明细、资源串版或清单计数不守恒会被拒绝', () => {
  for (const change of [
    row => { delete row.coverage; },
    row => { row.coverage.baseline.resources = 'other'; },
    row => { row.coverage.models.added.push('N'); },
    row => { row.coverage.models = { added: ['M'], removed: ['M'] }; },
  ]) {
    const { r, pair } = sameCount();
    change(pair);
    assert.throws(() => review(r), /覆盖/);
  }
  const { pair } = sameCount();
  assert.throws(() => subset('one', { ...pair.baseline, size: { models: 2 } }), /覆盖/);
});

test('环境、输入与工作区异常优先于语料差异；只有图规模变化另列', () => {
  for (const [reason, change] of [
    ['fixture', row => { row.candidate.fixture = 'new'; }],
    ['machine', row => { row.candidate.machine = { ...row.candidate.machine, cores: 1.5 }; }],
    ['browser', row => { row.runs.web.pairs[0][0].candidate.facts.browser = 'other'; }],
    ['dirty', row => { row.candidate.dirty = true; }],
    ['identity', row => { delete row.candidate.resources; }],
    ['upstream', row => { row.candidate.upstream = 'new'; }],
    ['coverage', () => {}],
  ]) {
    const r = paired(), row = r.comparisons[0];
    row.candidate.size = { models: 5 };
    change(row);
    const { analysis: [result], summary } = review(r);
    assert.equal(summary.status, 'pending');
    assert.equal(result.sameScale.issue, reason);
    assert.equal(result.observation.delta.models, 2);
  }
  const r = paired();
  r.comparisons[0].candidate.size = { models: 3, linked: 1 };
  assert.equal(review(r).analysis[0].sameScale.issue, 'scale');
});

test('局部通过不会使首尾通过，控制组必须对应相同的实测端点、工具和运行环境', () => {
  const r = paired(), row = r.comparisons[0];
  row.candidate.size = { models: 5 };
  const control = paired();
  control.comparisons[0].candidate.code = 'partial';
  const invalid = [
    c => { c.comparisons[0].baseline.resources = 'x'; },
    c => { c.comparisons[0].candidate.dirty = true; },
    c => { c.driver = 'x'; },
    c => {
      for (const pair of c.comparisons[0].runs.web.pairs[0]) {
        pair.baseline.facts.browser = pair.candidate.facts.browser = 'other';
      }
    },
    c => { c.comparisons[0].candidate.fixture = 'x'; },
  ].map(f => { const c = structuredClone(control); f(c); return c; });
  const { analysis: [result], summary } = review(r, [control, ...invalid]);
  assert.deepEqual(result.sameScale.controls.map(x => x.accepted), [true, false, false, false, false, false]);
  assert.equal(result.sameScale.controls[0].verdict.status, 'pass');
  assert.equal(summary.status, 'pending');
  assert.equal(result.sameScale.status, 'pending');
  assert.deepEqual(review(r).analysis[0].sameScale.controls, []);
  assert.equal(review(r).analysis[0].sameScale.needed.length, 2);
});

test('重算阈值与复测次数，原始样本超标照常阻止交付，环境差异不掩盖其他场景退化', () => {
  const r = paired(), row = r.comparisons[0];
  row.runs.graph = trial([350, 350, 350]).result;
  row.runs.graph.status = 'pass';
  row.runs.web.pairs[0][0].candidate.facts.browser = 'other';
  const { analysis: [result], summary } = review(r);
  assert.equal(summary.status, 'block');
  const scenario = result.scenarios.find(s => s.task === 'graph');
  assert.equal(scenario.status, 'block');
  assert.deepEqual(scenario.rounds, [minimumPairs, minimumPairs, minimumPairs]);
  row.runs.graph.pairs.pop();
  assert.equal(review(r).summary.status, 'pending');
  row.candidate.size = { models: 5 };
  row.runs.web.pairs[0][1].candidate.metrics['cold.data'] = 1;
  assert.equal(review(r).summary.status, 'block');
});
