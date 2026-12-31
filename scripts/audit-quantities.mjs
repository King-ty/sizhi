// A build-time audit. Reads the actual signed-off table and production catalog,
// never a user case, specimen value, or guessed unit from a field name.
import fs from 'node:fs';
import path from 'node:path';
import { applyUnitRegistry } from './quantity-coverage.ts';
import { loadUnitRegistry } from './quantity-table.ts';

/** @param {string} file */
function read(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }

const args = process.argv.slice(2);
const fromBuild = args[0] === '--from-build';
if (fromBuild) args.shift();
if (args.length && (args.length !== 2 || args[0] !== '--previous')) {
  throw new Error('用法 npm run audit:quantities [-- [--from-build] [--previous 旧清册.json]]');
}
const previous = args.length ? read(args[1]) : undefined;
const { commit } = read('config/upstream.json');
const directory = path.resolve('.cache/bridge');

/** @returns {ReturnType<typeof applyUnitRegistry>} */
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
  return applyUnitRegistry(catalog.models, loadUnitRegistry(process.cwd()), commit, 'catalog');
}

const report = collect();
fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(path.join(directory, 'quantity-audit.json'), JSON.stringify(report, null, 2));
if (previous) {
  if (!Array.isArray(previous.slots)) throw new Error('原清册必须包含全部位置。');
  /** @typedef {typeof report.slots[number]} Row */
  /** @type {Map<string, Row>} */
  const prior = new Map();
  for (const slot of previous.slots) {
    if (!slot?.key || prior.has(slot.key)) throw new Error('原清册含缺失或重复的位置。');
    prior.set(slot.key, slot);
  }
  const changed = [], added = [];
  for (const current of report.slots) {
    const old = prior.get(current.key);
    prior.delete(current.key);
    if (!old) added.push(current);
    else if (old.signature !== current.signature || old.status !== current.status || old.unit !== current.unit
      || old.inputRule !== current.inputRule || old.basis !== current.basis || old.condition !== current.condition
      || JSON.stringify(old.selection) !== JSON.stringify(current.selection)) changed.push({ old, current });
  }
  const diff = { from: previous.upstreamCommit, to: commit, added, changed, removed: [...prior.values()] };
  fs.writeFileSync(path.join(directory, 'quantity-diff.json'), JSON.stringify(diff, null, 2));
  console.log('[units] 新增 %d，变化 %d，移除 %d。', added.length, changed.length, prior.size);
}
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
