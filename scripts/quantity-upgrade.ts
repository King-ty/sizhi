import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareSources, reviewSummary, type Coverage, type Reviewed, type Review } from './quantity-review.ts';

type Inventory = Coverage & { review?: Review };

export function writeComparison(directory: string, previous: Inventory, report: Reviewed) {
  if (!Array.isArray(previous.slots)) throw new Error('原清册必须包含全部位置。');
  const prior = new Map<string, Coverage['slots'][number]>();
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
  const review = compareSources(previous, report);
  const diff = { from: previous.upstreamCommit, to: report.upstreamCommit, added, changed, removed: [...prior.values()], review };
  const summary = reviewSummary(previous, report, review);
  writeFileSync(join(directory, 'quantity-review.md'), summary);
  if (review.status === 'missing-baseline') console.warn('[units] 旧清册缺少同版声明摘要，无法比较实现。请手工核对。');
  else console.log('[units] 实现复核候选 %d 组，涉及 %d 个位置。', review.groups.length, Object.keys(review.affected).length);
  writeFileSync(join(directory, 'quantity-diff.json'), JSON.stringify(diff, null, 2));
  console.log('[units] 新增 %d，变化 %d，移除 %d。', added.length, changed.length, prior.size);
}

function baseline(file: string, version: string): Inventory | undefined {
  if (!existsSync(file)) return;
  try {
    const prior = JSON.parse(readFileSync(file, 'utf8')) as Inventory;
    if (prior?.complete && prior.upstreamCommit === version && prior.reviewedAt === version
      && Array.isArray(prior.slots) && prior.slots.length === prior.total && prior.total > 0) return prior;
  } catch {
    // Never interpret an incomplete write as "nothing to review".
    console.warn('[units] 旧清册读取失败。');
  }
}

/** upstream:sync stops at the review gate. Keep the last signed-off inventory
 * across failed retries and write its comparison before returning that error. */
export function saveBuildReview(directory: string, report: Reviewed) {
  const file = join(directory, 'quantity-coverage.json');
  const saved = join(directory, 'quantity-previous.json');
  const upgrading = report.reviewedAt !== report.upstreamCommit;
  if (upgrading && baseline(file, report.reviewedAt)) copyFileSync(file, saved);
  writeFileSync(file, JSON.stringify(report, null, 2));
  if (!upgrading) return;
  const previous = baseline(saved, report.reviewedAt);
  if (previous) {
    writeComparison(directory, previous, report);
  } else {
    const review = { status: 'missing-baseline' as const, groups: [], affected: {} };
    const diff = { from: report.reviewedAt, to: report.upstreamCommit, added: null, removed: null, changed: null, review };
    writeFileSync(join(directory, 'quantity-diff.json'), JSON.stringify(diff, null, 2));
    writeFileSync(join(directory, 'quantity-review.md'), reviewSummary({ upstreamCommit: report.reviewedAt }, report, review));
    console.warn('[units] 未找到已复核版本清册，位置与实现均无法比较。请提供原清册。');
  }
  console.log('[units] 升级复核见 .cache/bridge/quantity-review.md 和 quantity-diff.json。');
}
