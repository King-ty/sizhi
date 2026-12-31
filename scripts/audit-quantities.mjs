// A build-time audit. Reads the actual signed-off table and production catalog,
// never a user case, specimen value, or guessed unit from a field name.
import fs from 'node:fs';
import path from 'node:path';
import { applyUnitRegistry } from './quantity-coverage.ts';
import { loadUnitRegistry } from './quantity-table.ts';
import { reportSources, reviewQuantities } from './quantity-review.ts';
import { writeComparison } from './quantity-upgrade.ts';

/** @param {string} file */
function read(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }

const args = process.argv.slice(2);
const fromBuild = args[0] === '--from-build';
if (fromBuild) args.shift();
if (args.length && (args.length !== 2 || args[0] !== '--previous')) {
  throw new Error('用法 npm run audit:quantities [-- [--from-build] [--previous 旧清册.json]]');
}
if (args.length && !fs.existsSync(args[1])) throw new Error('没有找到旧清册，缺少比较依据。');
const previous = args.length ? read(args[1]) : undefined;
const { commit, submodulePath } = read('config/upstream.json');
const directory = path.resolve('.cache/bridge');

/** @returns {import('./quantity-review.ts').Reviewed} */
function collect() {
  if (fromBuild) {
    // A failed build writes the inventory before refusing to publish a new
    // catalog. This lets an upgrade produce a diff even at that point.
    const failed = read(path.join(directory, 'quantity-coverage.json'));
    if (failed.upstreamCommit !== commit || !Array.isArray(failed.slots)) throw new Error('构建清册与当前版本不一致。');
    return failed;
  }
  const catalog = read('qa-data/catalog.json');
  if (catalog.upstreamCommit !== commit) throw new Error('目录版本与上游锁定版本不一致，请先重建模型。');
  const units = loadUnitRegistry(process.cwd());
  return reviewQuantities(applyUnitRegistry(catalog.models, units, commit, 'catalog'), units, path.resolve(submodulePath));
}

const report = collect();
reportSources(report);
fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(path.join(directory, 'quantity-audit.json'), JSON.stringify(report, null, 2));
if (previous) writeComparison(directory, previous, report);
else console.log('[units] 未提供旧清册，未比较实现。');
const counts = { missing: 0, stale: 0, conflict: 0 };
for (const row of report.slots) {
  if (row.status === 'missing' || row.status === 'stale' || row.status === 'conflict') counts[row.status]++;
}
console.log('[units] 共 %d 处，上游 %d，司直 %d，缺失 %d，失效 %d，冲突 %d，已删除 %d，重复 %d，待移除补丁 %d。',
  report.total, report.upstream, report.local, counts.missing, counts.stale, counts.conflict,
  report.obsolete.length, report.duplicate.length, report.redundant.length);
if (report.reviewedAt !== commit) console.error('[units] 尚未复核本次上游版本。');
if (report.outdated?.length) console.error('[units] 目录中 %d 处标注与当前单位表不符，请重新构建。', report.outdated.length);
if (!report.complete || report.reviewedAt !== commit || !report.total) {
  console.error('[units] 尚未达到当前锁定版本的全覆盖要求。详见 .cache/bridge/quantity-audit.json');
  process.exitCode = 1;
}
