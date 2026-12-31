import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { browsersIn, mismatch, reasonFor, reasons, verdict, type Paired, type Report } from './report.ts';
import { assess, stats } from './policy.ts';
import { tasks, type Subject } from './measure.ts';

const dimensions = ['laws', 'corpusFiles', 'articleRecords', 'models', 'linked', 'wasmPacks'] as const;

function changes(a: Subject, b: Subject) {
  return Object.fromEntries(dimensions.map(key => {
    const start = a.size[key], end = b.size[key];
    return [key, start === undefined || end === undefined ? null : end - start];
  }));
}

function cold(row: Paired, side: 'baseline' | 'candidate') {
  const samples = row.runs.web?.pairs[0];
  if (!samples?.length) return null;
  return Object.fromEntries(['cold.bytes', 'cold.requests', 'cold.readyMs'].map(key => {
    const readings = samples.map(p => p[side].metrics[key]);
    return [key, readings.every(Number.isFinite) ? stats(readings) : null];
  }));
}

function scope(a: Subject, b: Subject) {
  return { from: a.code, to: b.code, resources: [a.resources, b.resources], size: [a.size, b.size] };
}

// Controls can locate a change, but can never stand in for the end-to-end
// verdict. Require an identical endpoint, including its built resources.
function control(report: Report, row: Paired, other: Report) {
  const pair = other.comparisons[0];
  if (pair?.stage !== 'fixed' || other.comparisons.length !== 1) return { accepted: false, reason: '需要单组固定语料对照' };
  const id = scope(pair.baseline, pair.candidate);
  const rejected = (reason: string) => ({ ...id, accepted: false, reason });
  if (!other.driver || other.driver !== report.driver || other.policy !== report.policy || other.schema !== report.schema
    || !isDeepStrictEqual(report.machine, other.machine) || !isDeepStrictEqual(browsersIn(row), browsersIn(pair))) return rejected('测量程序、判据或机器不同');
  const issue = reasonFor(other, pair);
  if (issue) return rejected(reasons[issue]);
  const matches = [pair.baseline, pair.candidate].filter(s =>
    isDeepStrictEqual(s, row.baseline) || isDeepStrictEqual(s, row.candidate));
  if (matches.length !== 1 || pair.baseline.code === pair.candidate.code) return rejected('需要共享一个完全相同的端点');
  return { ...id, accepted: true, endpoint: matches[0].code, verdict: verdict(other) };
}

function describePair(report: Report, row: Paired, controls: Report[]) {
  const { baseline: a, candidate: b } = row;
  const issue = reasonFor(report, row);
  const validInput = !mismatch(row.stage, a, b, row.coverage, report.machine);
  const scenarios = tasks.map(task => {
    const pairs = row.runs[task]?.pairs;
    if (!pairs) return { task, status: row.failures.some(f => f.task === task && f.side === 'B') ? 'block' : 'pending',
      reasons: ['缺少测量'], rounds: [] };
    const result = assess(task, pairs, validInput && pairs.every(r => r.length === report.pairs));
    return { task, rounds: pairs.map(r => r.length), status: result.status,
      reasons: issue && (issue !== 'browser' || task === 'web') && result.status === 'pending' ? [reasons[issue]] : result.reasons };
  });
  const observation = { ...scope(a, b), upstream: [a.upstream, b.upstream], delta: changes(a, b),
    initialLoad: [cold(row, 'baseline'), cold(row, 'candidate')],
    volume: row.coverage ? [row.coverage.baseline, row.coverage.candidate] : null,
    records: row.coverage ? 'comparisons[].coverage' : '历史记录仅有统计，逐项增删须用原构建核对',
    samples: 'comparisons[].runs[task].pairs', observationOnly: !!issue };
  if (row.stage === 'upgrade') return { stage: row.stage, observation, issue, scenarios };
  const details = issue === 'coverage' || issue === 'scale'
    ? [a, b].map((endpoint, i) => ({ keep: endpoint.code, compareProgram: (i ? a : b).program,
      upstream: endpoint.upstream, size: endpoint.size, tasks }))
    : [];
  const sameScale = {
    comparable: !issue, issue, reason: issue ? reasons[issue] : null,
    status: verdict({ ...report, comparisons: [row] }).status,
    controls: controls.map(other => control(report, row, other)),
    needed: details,
    next: details.length ? '用同一批法律、法条和模型对照两个端点的程序。可选任一端规模，局部对照不能替代整段。'
      : issue ? '修复不一致项并重新交替测量。' : null,
  };
  return { stage: row.stage, observation, scenarios, sameScale };
}

export function review(report: Report, controls: Report[] = []) {
  const summary = verdict(report);
  if (controls.length && report.comparisons[0].stage !== 'fixed') throw new Error('补充对照只适用于两版本比较。');
  const analysis = report.comparisons.flatMap(row => row.stage === 'fixed' || row.stage === 'upgrade'
    ? [describePair(report, row, row.stage === 'fixed' ? controls : [])] : []);
  return { summary, analysis };
}

export function writeReport(filename: string, report: Report, controls: Report[] = []) {
  const { summary, analysis } = review(report, controls);
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const data = { ...report, controls: controls.length ? controls : undefined, summary, analysis };
  fs.writeFileSync(filename, JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 });
  for (const entry of analysis) {
    const { from, to, delta, observationOnly } = entry.observation;
    console.log('[perf] ' + from.slice(0, 8) + ' → ' + to.slice(0, 8)
      + ' 实际增减 ' + JSON.stringify(delta) + (observationOnly ? ' 仅作观察' : ''));
    if (entry.observation.volume) {
      console.log('[perf] 两端资源字节', entry.observation.volume.map(side => side.bytes).join(' → '),
        '首载毫秒中位数', entry.observation.initialLoad.map(side => side?.['cold.readyMs']?.p50 ?? '未测').join(' → '));
    }
    if (entry.sameScale) {
      const { status, reason, next, controls: related } = entry.sameScale;
      console.log(['[perf] 同规模', status, reason, next].filter(Boolean).join(' '));
      for (const item of related) console.log('[perf] 局部对照', JSON.stringify(item));
    }
  }
  console.log('[perf]', summary.scope, summary.status, '涉及', summary.affected.join(', ') || '无', '未测', report.untested.join(', '));
  return summary.status;
}
