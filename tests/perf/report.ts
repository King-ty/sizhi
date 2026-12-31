import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checkCoverage, coverageDiff, readCoverage, type Coverage } from './coverage.ts';
import { confirmations, deliveries, limits, minimumPairs, version } from './limits.ts';
import { assess, checkSmoke, runTrial, type Outcome, type Trial } from './policy.ts';
import { describe, environment, measure, tasks, type Subject, type Task } from './measure.ts';

export const reasons = {
  identity: '缺少代码、资源、样例或环境标识',
  dirty: '工作区有未提交变更',
  fixture: '输入样例不一致',
  machine: '机器或运行环境不一致',
  browser: '浏览器版本缺失或不一致',
  calibration: '同版校准的两端不一致',
  upgrade: '升级对照要求程序相同且上游提交不同',
  upstream: '上游提交不同，需补充固定旧语料的对照',
  coverage: '同一上游的提取范围变化',
  scale: '图或运行资源规模不一致',
};

export type Stage = 'fixed' | 'upgrade' | 'calibration';
type Sample = ReturnType<typeof checkSmoke>;
type Failures = { task: Task; side: 'A' | 'B' }[];
export type Comparison = { candidate: Subject; failures: Failures } & (
  { stage: Stage; baseline: Subject; coverage?: Coverage; runs: Partial<Record<Task, Trial>> }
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
  coverageVersion?: 1;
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

export type Paired = Extract<Comparison, { baseline: Subject }>;

export function mismatch(stage: Stage, a: Subject, b: Subject, coverage?: Coverage, machine = a.machine) {
  if (coverage) checkCoverage(coverage, a, b);
  if (![a, b].every(s => s.code && s.program && s.resources && s.fixture && s.upstream && s.machine && s.size)) return 'identity';
  if (a.dirty || b.dirty) return 'dirty';
  if (a.fixture !== b.fixture) return 'fixture';
  if (!isDeepStrictEqual(a.machine, machine) || !isDeepStrictEqual(b.machine, machine)) return 'machine';
  if (stage === 'calibration') return isDeepStrictEqual(a, b) ? null : 'calibration';
  if (stage === 'upgrade') return a.program === b.program && a.upstream !== b.upstream ? null : 'upgrade';
  if (a.upstream !== b.upstream) return 'upstream';
  if ((['laws', 'articleRecords', 'corpusFiles', 'models'] as const).some(k => a.size[k] !== b.size[k])
    || coverage && [coverage.laws, coverage.articles, coverage.models].some(d => d.added.length || d.removed.length)) return 'coverage';
  return isDeepStrictEqual(a.size, b.size) ? null : 'scale';
}

export function comparable(stage: Stage, a: Subject, b: Subject, coverage?: Coverage) {
  return mismatch(stage, a, b, coverage) === null;
}

function inspect(a: string, b: string, row: Paired) {
  return coverageDiff(readCoverage(a, row.baseline), readCoverage(b, row.candidate));
}

export function browsersIn(row: Paired) {
  return new Set(row.runs.web?.pairs.flatMap(r => r.flatMap(p =>
    [p.baseline.facts.browser, p.candidate.facts.browser])));
}

export function reasonFor(report: Report, row: Paired) {
  const issue = mismatch(row.stage, row.baseline, row.candidate, row.coverage, report.machine);
  if (issue && issue !== 'coverage' && issue !== 'scale') return issue;
  const browsers = browsersIn(row);
  return browsers.size > 1 || [...browsers].some(value => !value) ? 'browser' : issue;
}

export function record(report: Report, stage: Stage | 'smoke', a: string, b: string) {
  const candidate = describe(b);
  const row: Comparison = stage === 'smoke' ? { stage, candidate, runs: {}, failures: [] }
    : { stage, baseline: a === b ? candidate : describe(a), candidate, runs: {}, failures: [] };
  if (row.stage === 'fixed' || row.stage === 'upgrade') row.coverage = inspect(a, b, row);
  if (row.stage === 'fixed' || row.stage === 'upgrade') report.coverageVersion = 1;
  report.comparisons.push(row);
  for (const task of tasks) {
    let side: 'A' | 'B' = 'B';
    try {
      if (row.stage === 'smoke') {
        row.runs[task] = checkSmoke(task, measure(b, task));
      } else {
        const issue = mismatch(row.stage, row.baseline, candidate, row.coverage, report.machine);
        row.runs[task] = runTrial(task, report.pairs, which => {
          side = which;
          return measure(which === 'A' ? a : b, task);
        }, !issue, names => {
          console.warn(`[perf] ${task} 首轮可能退化，自动复测两轮 ${names.join(', ')}`);
        });
        if (issue && row.runs[task]!.status === 'pending') row.runs[task]!.reasons = [reasons[issue]];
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
    || (row.stage !== 'smoke' && a !== b && !isDeepStrictEqual(row.baseline, describe(a)))
    || (row.stage !== 'smoke' && row.coverage && !isDeepStrictEqual(row.coverage, inspect(a, b, row)))) {
    throw new Error('测试期间代码、环境或资源发生变化，请在稳定检出中复测。');
  }
}

// Recompute from measured readings. Never trust a stored pass flag.
export function verdict(report: Report) {
  if (report.schema !== version || report.policy !== thresholdDigest() || !report.comparisons.length) throw new Error('性能记录缺失或格式版本不同。');
  if (report.coverageVersion !== undefined && (report.coverageVersion !== 1
    || report.comparisons.some(r => (r.stage === 'fixed' || r.stage === 'upgrade') && !r.coverage))) {
    throw new Error('性能记录的覆盖明细缺失或格式版本不同。');
  }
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
    const validInput = row.stage !== 'smoke' && !mismatch(row.stage, row.baseline, row.candidate, row.coverage, report.machine);
    for (const task of tasks) {
      let state: Outcome;
      if (!row.runs[task]) {
        state = row.failures.some(f => f.task === task && f.side === 'B') ? 'block' : 'pending';
      } else if (row.stage === 'smoke') {
        state = checkSmoke(task, row.runs[task]!.candidate).status;
      } else {
        const valid = validInput && row.runs[task]!.pairs.every(pairs => pairs.length === report.pairs);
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

/** A paired regression verdict only applies to the exact candidate that ran. */
export function forDelivery(input: Report, candidate: Subject) {
  if (input.comparisons[0]?.stage !== 'fixed' || input.driver !== createReport(1).driver
    || !isDeepStrictEqual(input.comparisons.at(-1)?.candidate, candidate) || candidate.dirty) {
    return { status: 'pending' as const, affected: [], blocked: [], scope: 'paired' };
  }
  return verdict(input);
}
