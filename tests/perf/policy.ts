import { isDeepStrictEqual } from 'node:util';
import type { Task } from './measure.ts';
import type { Reading } from './target.ts';
import { confirmations, deliveries, limits, minimumPairs, type Delivery, type Limit } from './limits.ts';

export interface Pair {
  order: 'AB' | 'BA';
  baseline: Reading;
  candidate: Reading;
}

export type Outcome = 'pass' | 'pending' | 'warn' | 'block';
export interface Stats { count: number; p50: number; p95: number; max: number }
export interface Difference {
  name: string;
  baseline: Stats;
  candidate: Stats;
  delta: number;
  fraction: number | null;
  limit: Limit;
  breach: 'stable' | 'variable' | null;
}
export interface Trial {
  task: Task;
  pairs: Pair[][];
  status: Outcome;
  affected: Delivery[];
  reasons: string[];
  rounds: Difference[][];
}

export function stats(samples: number[]): Stats {
  if (!samples.length || !samples.every(n => Number.isFinite(n) && n >= 0)) throw new Error('指标必须有非负有限样本。');
  const values = [...samples].sort((a, b) => a - b);
  const at = (q: number) => values[Math.ceil(q * values.length) - 1];
  return { count: samples.length, p50: at(0.5), p95: at(0.95), max: at(1) };
}

export function compare(name: string, limit: Limit, pairs: Pair[]): Difference {
  const baseline = stats(pairs.map(pair => pair.baseline.metrics[name]));
  const values = pairs.map(pair => pair.candidate.metrics[name]);
  const candidate = stats(values);
  const delta = candidate.p50 - baseline.p50;
  const fraction = baseline.p50 ? delta / baseline.p50 : null;
  let breach: Difference['breach'] = null;
  if (limit.kind === 'equal' || limit.kind === 'max') {
    if (values.some(v => limit.kind === 'equal' ? v !== limit.value : v > limit.value)) breach = 'stable';
  } else if ('floor' in limit) {
    const damage = limit.kind === 'higher' ? delta : -delta;
    if (damage >= limit.floor && damage >= baseline.p50 * limit.fraction) breach = 'variable';
  }
  return { name, baseline, candidate, delta, fraction, limit, breach };
}

export function checkSmoke(task: Task, candidate: Reading) {
  const reasons: string[] = [];
  for (const [name, limit] of Object.entries(limits(task))) {
    const value = candidate.metrics[name];
    if (!Number.isFinite(value) || value < 0 || (limit.kind === 'max' && value > limit.value)
      || (limit.kind === 'equal' && value !== limit.value)) reasons.push(name);
  }
  const status: 'block' | 'pass' = reasons.length ? 'block' : 'pass';
  return { candidate, reasons, status, affected: reasons.length ? deliveries(task) : [] };
}

function outcome(task: Task, pairs: Pair[][], rounds: Difference[][], status: Outcome, reasons: string[]): Trial {
  return { task, pairs, rounds, status, affected: status === 'pass' ? [] : deliveries(task), reasons };
}

export function assess(task: Task, batches: Pair[][], comparable = true): Trial {
  const rounds: Difference[][] = [];
  const result = (status: Outcome, ...reasons: string[]) => outcome(task, batches, rounds, status, reasons);
  if (!batches.length) return result('pending', '缺少样本');
  const variable: string[][] = [];
  for (const pairs of batches) {
    if (!pairs.length) return result('pending', '缺少样本');
    const row = Object.entries(limits(task)).map(([name, limit]) => compare(name, limit, pairs));
    rounds.push(row);
    const hard = row.filter(m => m.breach === 'stable');
    if (hard.length) return result('block', ...hard.map(m => m.name));
    if (comparable && task !== 'web' && pairs.some(p => !isDeepStrictEqual(p.baseline.facts, p.candidate.facts))) {
      return result('block', '结论、命中或输入范围不一致');
    }
    variable.push(row.filter(m => m.breach === 'variable').map(m => m.name));
  }
  const browsers = new Set(task === 'web' ? batches.flatMap(pairs => pairs.flatMap(
    p => [p.baseline.facts.browser, p.candidate.facts.browser])) : []);
  if (!comparable || task === 'web' && (browsers.size !== 1 || !batches[0][0].baseline.facts.browser)) {
    return result('pending', '环境或输入不匹配');
  }
  if (batches.some(pairs => pairs.length < minimumPairs)) return result('pending', '样本数不足');
  if (batches.some(pairs => pairs.some((p, i) => !['AB', 'BA'].includes(p.order) || i > 0 && p.order === pairs[i - 1].order))) {
    return result('pending', '缺少交替对照');
  }
  const first = variable[0];
  if (!first.length) return result('pass');
  if (rounds.length < confirmations + 1) return result('pending', ...first);
  const repeated = first.filter(name => variable.slice(1, confirmations + 1).every(row => row.includes(name)));
  return repeated.length ? result('block', ...repeated) : result('warn', ...first);
}

export function runTrial(task: Task, count: number, sample: (side: 'A' | 'B') => Reading, comparable = true,
  onWarning: (metrics: string[]) => void = () => {}) {
  const batches: Pair[][] = [];
  for (let round = 0; round <= confirmations; round++) {
    const pairs: Pair[] = [];
    batches.push(pairs);
    for (let i = 0; i < count; i++) {
      if ((i + round) % 2 === 0) pairs.push({ order: 'AB', baseline: sample('A'), candidate: sample('B') });
      else {
        const candidate = sample('B');
        pairs.push({ order: 'BA', baseline: sample('A'), candidate });
      }
      // A deterministic failure needs neither a full sample nor a timing retry.
      if (assess(task, [pairs.slice(-1)], comparable).status === 'block') return assess(task, batches, comparable);
    }
    const current = assess(task, batches, comparable);
    if (current.status !== 'pending' || count < minimumPairs || !comparable || current.reasons.includes('环境或输入不匹配')) return current;
    if (round === 0) onWarning(current.reasons);
  }
  return assess(task, batches, comparable);
}
