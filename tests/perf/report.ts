import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { confirmations, deliveries, limits, minimumPairs, version } from './limits.ts';
import { assess, checkSmoke, runTrial, type Outcome, type Trial } from './policy.ts';
import { describe, environment, measure, tasks, type Subject, type Task } from './measure.ts';

type Stage = 'fixed' | 'upgrade' | 'calibration';
type Sample = ReturnType<typeof checkSmoke>;
type Failures = { task: Task; side: 'A' | 'B' }[];
export type Comparison = { candidate: Subject; failures: Failures } & (
  { stage: Stage; baseline: Subject; runs: Partial<Record<Task, Trial>> }
  | { stage: 'smoke'; runs: Partial<Record<Task, Sample>> }
);
export interface Report {
  schema: number;
  driver: string;
  policy: string;
  measuredAt: string;
  machine: ReturnType<typeof environment>;
  pairs: number;
  comparisons: Comparison[];
  untested: string[];
}

export function thresholdDigest() {
  return createHash('sha256').update(JSON.stringify({
    version, minimumPairs, confirmations, rules: tasks.map(t => [t, limits(t), deliveries(t)]),
  })).digest('hex');
}

export function createReport(pairs: number): Report {
  const dir = import.meta.dirname;
  const digest = createHash('sha256');
  for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.ts')).sort()) {
    digest.update(name).update(fs.readFileSync(path.join(dir, name)));
  }
  return { schema: version, policy: thresholdDigest(), driver: digest.digest('hex'), measuredAt: new Date().toISOString(),
    machine: environment(), pairs, comparisons: [],
    untested: [...['darwin', 'win32', 'linux'].filter(name => name !== process.platform), 'Firefox', 'WebKit'] };
}

export function comparable(stage: Stage, a: Subject, b: Subject) {
  if (a.dirty || b.dirty || a.fixture !== b.fixture || !isDeepStrictEqual(a.machine, b.machine)) return false;
  if (stage === 'calibration') return isDeepStrictEqual(a, b);
  if (stage === 'upgrade') return a.program === b.program && a.upstream !== b.upstream;
  return a.upstream === b.upstream && isDeepStrictEqual(a.size, b.size);
}

export function record(report: Report, stage: Stage | 'smoke', a: string, b: string) {
  const candidate = describe(b);
  const row: Comparison = stage === 'smoke' ? { stage, candidate, runs: {}, failures: [] }
    : { stage, baseline: a === b ? candidate : describe(a), candidate, runs: {}, failures: [] };
  report.comparisons.push(row);
  for (const task of tasks) {
    let side: 'A' | 'B' = 'B';
    try {
      if (row.stage === 'smoke') {
        row.runs[task] = checkSmoke(task, measure(b, task));
      } else {
        const pairable = comparable(row.stage, row.baseline, candidate);
        row.runs[task] = runTrial(task, report.pairs, which => {
          side = which;
          return measure(which === 'A' ? a : b, task);
        }, pairable, names => {
          console.warn(`[perf] ${task} 首轮可能退化，自动复测两轮 ${names.join(', ')}`);
        });
      }
      const run = row.runs[task]!;
      console.log(`[perf] ${stage} ${task} ${run.status} ${run.reasons.join(', ')}`);
    } catch {
      // Command lines, home paths, protocol responses and raw examples stay out of reports.
      row.failures.push({ task, side });
      console.error(`[perf] ${stage} ${task} 无法完成 ${side} 侧的测量`);
    }
  }
  if (!isDeepStrictEqual(candidate, describe(b))
    || (row.stage !== 'smoke' && a !== b && !isDeepStrictEqual(row.baseline, describe(a)))) {
    throw new Error('测试期间代码、环境或资源发生变化，请在稳定检出中复测。');
  }
}

// Recompute from measured readings. Never trust a stored pass flag.
export function verdict(report: Report) {
  if (report.schema !== version || report.policy !== thresholdDigest() || !report.comparisons.length) throw new Error('性能记录缺失或格式版本不同。');
  const outcomes = new Set<Outcome>();
  const affected = new Set<string>();
  const blocked = new Set<string>();
  const stages = report.comparisons.map(c => c.stage).join(',');
  if (!['smoke', 'calibration', 'fixed', 'fixed,upgrade'].includes(stages)) throw new Error('对照阶段不完整。');
  if (stages === 'fixed,upgrade') {
    const [fixed, newer] = report.comparisons;
    if (newer.stage !== 'upgrade' || !isDeepStrictEqual(fixed.candidate, newer.baseline)) {
      throw new Error('旧语料对照必须在两个阶段相同。');
    }
  }
  for (const row of report.comparisons) {
    for (const task of tasks) {
      let state: Outcome;
      if (!row.runs[task]) {
        state = row.failures.some(f => f.task === task && f.side === 'B') ? 'block' : 'pending';
      } else if (row.stage === 'smoke') {
        state = checkSmoke(task, row.runs[task]!.candidate).status;
      } else {
        const valid = row.runs[task]!.pairs.every(pairs => pairs.length === report.pairs)
          && comparable(row.stage, row.baseline, row.candidate)
          && isDeepStrictEqual(row.candidate.machine, report.machine);
        state = assess(task, row.runs[task]!.pairs, valid).status;
      }
      outcomes.add(state);
      for (const target of deliveries(task)) {
        if (state !== 'pass') affected.add(target);
        if (state === 'block') blocked.add(target);
      }
    }
  }
  const status = (['block', 'pending', 'warn', 'pass'] as const).find(s => outcomes.has(s))!;
  return { status, affected: [...affected].sort(), blocked: [...blocked].sort(), scope: stages === 'smoke' ? 'deterministic' : 'paired' };
}

export function writeReport(filename: string, report: Report) {
  const summary = verdict(report);
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, JSON.stringify({ ...report, summary }) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(`[perf] ${summary.scope} ${summary.status}。涉及 ${summary.affected.join(', ') || '无'}。其他平台和浏览器 ${report.untested.join(', ')} 未测。`);
  return summary.status;
}

/** A paired regression verdict only applies to the exact candidate that ran. */
export function forDelivery(input: Report, candidate: Subject) {
  if (input.comparisons[0]?.stage !== 'fixed' || input.driver !== createReport(1).driver
    || !isDeepStrictEqual(input.comparisons.at(-1)?.candidate, candidate) || candidate.dirty) {
    return { status: 'pending' as const, affected: [], blocked: [], scope: 'paired' };
  }
  return verdict(input);
}
