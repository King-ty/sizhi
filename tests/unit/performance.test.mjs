import { test } from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { assess, checkSmoke, compare, runTrial, stats } from '../perf/policy.ts';
import { limits, minimumPairs } from '../perf/limits.ts';
import { tasks } from '../perf/measure.ts';
import { comparable, createReport, forDelivery, verdict } from '../perf/report.ts';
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
