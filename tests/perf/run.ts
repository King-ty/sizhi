import path from 'node:path';
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { minimumPairs } from './limits.ts';
import { createReport, record, type Report } from './report.ts';
import { review, writeReport } from './review.ts';
import { expand, formatReference, type Reference } from './reference.ts';
import { describe } from './measure.ts';

const { values: flags } = parseArgs({ options: {
  control: { type: 'string', multiple: true },
  baseline: { type: 'string' }, candidate: { type: 'string', default: '.' }, fixed: { type: 'string' },
  pairs: { type: 'string', default: String(minimumPairs) }, out: { type: 'string' },
  reference: { type: 'string' }, replay: { type: 'string' }, calibrate: { type: 'boolean' }, smoke: { type: 'boolean' },
} });
if ([flags.calibrate, flags.smoke, flags.replay, flags.baseline].filter(Boolean).length !== 1) {
  throw new Error('请选择 --smoke、--calibrate、--baseline DIR 或 --replay FILE。');
}

function main() {
  if (flags.reference && fs.existsSync(flags.reference)) throw new Error('基线已有记录，请使用新文件并审阅差异。');
  if (flags.reference && !flags.calibrate) throw new Error('--reference 只能配合 --calibrate 生成。');
  if (flags.fixed && !flags.baseline) throw new Error('--fixed 需要旧语料对照。');
  if (flags.control && !(flags.baseline || flags.replay)) throw new Error('--control 需要两版本比较或重放。');
  const controls: Report[] = (flags.control ?? []).map(file => JSON.parse(fs.readFileSync(file, 'utf8')));
  if (flags.replay) {
    const input: (Report & { controls?: Report[] }) | Reference = JSON.parse(fs.readFileSync(flags.replay, 'utf8'));
    const raw = 'calibration' in input ? expand(input) : input;
    const related = 'controls' in input && !flags.control ? input.controls ?? [] : controls;
    if (flags.out) return writeReport(flags.out, raw, related);
    const { summary, analysis } = review(raw, related);
    console.log(JSON.stringify({ ...summary, analysis }));
    return summary.status;
  }
  const pairs = flags.smoke ? 1 : Number(flags.pairs);
  if (!Number.isSafeInteger(pairs) || pairs < 1 || pairs > 100) throw new Error('--pairs 接受 1 到 100 的整数。');
  const report = createReport(pairs);
  const target = flags.out ?? path.resolve('.cache/perf', report.measuredAt.replaceAll(':', '-') + '.json');
  if (fs.existsSync(target)) throw new Error('记录文件已存在，禁止覆盖。');
  const b = path.resolve(flags.candidate);
  if (flags.smoke || flags.calibrate) record(report, flags.smoke ? 'smoke' : 'calibration', b, b);
  else {
    const a = path.resolve(flags.baseline!);
    const older = describe(a);
    const newer = describe(b);
    if (older.upstream !== newer.upstream) {
      if (!flags.fixed) throw new Error('升级语料请同时传入 --fixed DIR，即用候选代码和旧语料构建的检出。');
      const fixed = describe(flags.fixed);
      if (fixed.upstream !== older.upstream || fixed.program !== newer.program) throw new Error('旧语料对照的代码或语料版本不符。');
      record(report, 'fixed', a, flags.fixed);
      record(report, 'upgrade', flags.fixed, b);
    } else {
      if (flags.fixed) throw new Error('相同上游提交不需要 --fixed。');
      record(report, 'fixed', a, b);
    }
  }
  const status = writeReport(target, report, controls);
  if (flags.reference && status === 'pass') {
    fs.writeFileSync(flags.reference, formatReference(report), { flag: 'wx', mode: 0o600 });
  }
  return status;
}

const status = main();
if (status === 'block') process.exitCode = 1;
if (status === 'pending') process.exitCode = 2;
