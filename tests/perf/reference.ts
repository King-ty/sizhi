import { isDeepStrictEqual } from 'node:util';
import { tasks, type Subject, type Task } from './measure.ts';
import { assess, type Pair } from './policy.ts';
import { type Comparison, type Report, verdict } from './report.ts';
import type { Reading } from './target.ts';

interface Raw {
  order: Pair['order'][];
  facts: Reading['facts'];
  metrics: Record<string, number[]>;
  series?: Record<string, number[][]>;
}

export interface Reference extends Omit<Report, 'comparisons'> {
  calibration: Subject;
  samples: Partial<Record<Task, Raw>>;
}

// Store all measurements without repeating identical labels, facts and policy
// output 14 times. Only a passing, single-round, same-code calibration qualifies.
export function reference(report: Report): Reference {
  const { comparisons, ...header } = report;
  const trial = comparisons[0];
  if (trial?.stage !== 'calibration' || verdict(report).status !== 'pass') {
    throw new Error('只有同版校准一次通过的记录可以建立基线。');
  }
  const samples: Reference['samples'] = {};
  for (const task of tasks) {
    const rows = trial.runs[task]!.pairs;
    if (rows.length !== 1 || rows[0].length !== header.pairs) throw new Error('校准轮次或样本数不符。');
    const data = rows[0].flatMap(pair => [pair.baseline, pair.candidate]);
    const { facts, metrics, series } = data[0];
    const sample: Raw = {
      order: rows[0].map(pair => pair.order), facts,
      metrics: Object.fromEntries(Object.keys(metrics).map(k => [k, data.map(r => r.metrics[k])])),
    };
    if (series) sample.series = Object.fromEntries(Object.keys(series).map(k => [k, data.map(r => r.series![k])]));
    samples[task] = sample;
  }
  const result = { ...header, calibration: trial.candidate, samples };
  const copy = expand(result).comparisons[0];
  for (const task of tasks) {
    if (copy.stage !== 'calibration' || !isDeepStrictEqual(copy.runs[task]?.pairs, trial.runs[task]?.pairs)) {
      throw new Error('校准原始样本无法无损还原。');
    }
  }
  return result;
}

export function expand(input: Reference): Report {
  const { samples, calibration, ...header } = input;
  const row: Comparison = { stage: 'calibration', candidate: calibration, baseline: calibration, runs: {}, failures: [] };
  for (const task of tasks) {
    const sample = samples[task];
    if (!sample || sample.order.length !== header.pairs) throw new Error('原始样本数不符。');
    const at = (i: number) => {
      const value: Reading = { facts: sample.facts,
        metrics: Object.fromEntries(Object.entries(sample.metrics).map(([k, a]) => [k, a[i]])) };
      if (sample.series) value.series = Object.fromEntries(Object.entries(sample.series).map(([k, a]) => [k, a[i]]));
      return value;
    };
    const pairs = sample.order.map((order, i) => ({ order, baseline: at(i * 2), candidate: at(i * 2 + 1) }));
    row.runs[task] = assess(task, [pairs]);
  }
  return { ...header, comparisons: [row] };
}

// Keep each numeric series on a single line for reviewing changes to a baseline.
export function formatReference(report: Report) {
  const raw = reference(report);
  const json = JSON.stringify(raw, null, 2).replace(/\[\s*[-+\d.eE,\s]+\]/g, values => values.replaceAll(/\s+/g, ''));
  if (!isDeepStrictEqual(raw, JSON.parse(json))) throw new Error('压缩记录内容发生变化。');
  return json + '\n';
}
