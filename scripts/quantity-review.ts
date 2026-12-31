import type { applyUnitRegistry, UnitRegistry } from './quantity-coverage.ts';
import { leanSourceIndex, type SourceIndex } from './quantity-lean.ts';

export type Coverage = ReturnType<typeof applyUnitRegistry>;
type Slot = Coverage['slots'][number];
type Issue = {
  reference: string; reason: 'syntax' | 'missing' | 'ambiguous' | 'wrong-owner' | 'model-mismatch';
  matches: string[]; positions: { key: string; basis?: string }[];
};
export type Review = SourceIndex & {
  format: 'sizhi-unit-review-v1'; upstreamCommit: string; problems: Issue[];
  roots: Record<string, string[]>;
};
export type Reviewed = Coverage & { review: Review };

/** A basis can have several explicit links. A short helper after + inherits
 * only the preceding module. Explanatory notes never become lookup keys. */
export function sourceReferences(basis: string): string[] {
  let module = '';
  const refs: string[] = [];
  for (const item of basis.split(' · ', 1)[0].split(' + ')) {
    const parts = item.split('#');
    if (parts.length === 2) module = parts[0];
    const name = parts.at(-1)!;
    if (!module || !name || parts.length > 2 || /\s/.test(module + name)) return [];
    refs.push(module + '#' + name);
  }
  return refs;
}

function requested(coverage: Coverage, units: UnitRegistry) {
  const keys = new Set<string>();
  for (const slot of coverage.slots) keys.add(slot.module + '#' + slot.modelId);
  const byBasis = new Map<string, string[]>();
  for (const row of units.entries) {
    if (byBasis.has(row.basis)) continue;
    const refs = sourceReferences(row.basis);
    byBasis.set(row.basis, refs);
    for (const ref of refs) keys.add(ref);
  }
  return { keys: [...keys].sort(), byBasis };
}

export function reviewQuantities(coverage: Coverage, units: UnitRegistry, upstream: string,
  inspect: (upstream: string, keys: string[]) => SourceIndex = leanSourceIndex): Reviewed {
  const { keys, byBasis } = requested(coverage, units);
  const data = inspect(upstream, keys);
  const roots: Review['roots'] = Object.create(null);
  const issues = new Map<string, Issue>();
  function bind(key: string, basis: string | undefined, ref: string, model?: string) {
    const names = data.matches[ref] ?? [];
    const declaration = data.declarations[names[0]];
    const reason = !ref ? 'syntax' : names.length > 1 ? 'ambiguous' : !declaration ? 'missing'
      : declaration.owner !== ref.split('#')[0] ? 'wrong-owner'
      : model && names[0] !== model ? 'model-mismatch' : undefined;
    if (reason) {
      const id = reason + '/' + (ref || basis);
      const issue: Issue = issues.get(id) ?? { reference: ref || basis || '', reason, matches: names, positions: [] };
      issue.positions.push({ key, basis });
      issues.set(id, issue);
    } else {
      const row = roots[key] ??= [];
      if (!row.includes(names[0])) row.push(names[0]);
    }
  }
  // The binding table is checked even during a failed upgrade: stale slots
  // and upstream overrides must not silently skip provenance validation.
  for (const slot of coverage.slots) bind(slot.key, slot.basis, slot.module + '#' + slot.modelId, slot.modelId);
  for (const row of units.entries) {
    const refs = byBasis.get(row.basis)!;
    if (!refs.length) bind(row.key, row.basis, '');
    for (const ref of refs) bind(row.key, row.basis, ref);
  }
  const problems = [...issues.values()];
  const review: Review = { format: 'sizhi-unit-review-v1', upstreamCommit: coverage.upstreamCommit, ...data, roots, problems };
  return { ...coverage, complete: coverage.complete && !problems.length, review };
}

export function reportSources(report: Reviewed) {
  const review = report.review;
  if (review?.format !== 'sizhi-unit-review-v1' || review.upstreamCommit !== report.upstreamCommit) {
    throw new Error('本次构建缺少同版 Lean 出处核对记录，请重新构建。');
  }
  if (report.complete && !comparable(report)) throw new Error('本次构建的 Lean 依赖清册不完整，请重新构建。');
  console.log('[units] Lean 核对 %d 个位置，%d 个声明，%d 组出处异常。',
    Object.keys(review.roots).length, Object.keys(review.declarations).length, review.problems.length);
  for (const issue of review.problems.slice(0, 12)) {
    console.error('[units] %s %s，影响 %d 处，例如 %s。', issue.reason, issue.reference,
      issue.positions.length, issue.positions[0].key);
  }
}

function positionsByDeclaration(review: Review) {
  const parents = new Map<string, Set<string>>();
  const roots = new Map<string, string[]>();
  for (const [caller, declaration] of Object.entries(review.declarations)) {
    for (const ref of declaration.refs) {
      const set = parents.get(ref) ?? new Set();
      set.add(caller);
      parents.set(ref, set);
    }
  }
  for (const [key, names] of Object.entries(review.roots)) for (const name of names) {
    const group = roots.get(name) ?? [];
    group.push(key);
    roots.set(name, group);
  }
  return (changed: string) => {
    const reachable = new Set([changed]);
    const positions = new Set<string>();
    for (const name of reachable) {
      for (const key of roots.get(name) ?? []) positions.add(key);
      for (const caller of parents.get(name) ?? []) reachable.add(caller);
    }
    return positions;
  };
}

function mapping(row: Slot | undefined) {
  if (!row) return null;
  const { unit, status, basis, condition, selection, inputRule } = row;
  return { unit, status, basis, condition, selection, inputRule };
}

// An incomplete graph cannot establish that no dependency changed. Old or
// truncated inventories must trigger review instead of a misleading empty diff.
function comparable(report: Coverage & { review?: Review }): report is Reviewed {
  const r = report.review;
  if (!report.complete || !Array.isArray(report.slots) || !report.total || report.total !== report.slots.length
    || r?.format !== 'sizhi-unit-review-v1' || r.upstreamCommit !== report.upstreamCommit
    || !r.toolchain || !r.declarations || !r.roots || !r.matches || !Array.isArray(r.problems) || r.problems.length) return false;
  const known = (name: string) => Object.hasOwn(r.declarations, name);
  for (const d of Object.values(r.declarations)) {
    if (!d?.digest || !d.owner || !Array.isArray(d.refs) || !d.refs.every(known)) return false;
  }
  for (const slot of report.slots) {
    const names = r.roots[slot.key];
    if (!Array.isArray(names) || !names.includes(slot.modelId) || !names.every(known)) return false;
    if (slot.status === 'sizhi') {
      const refs = sourceReferences(slot.basis ?? '');
      if (!refs.length || refs.some(ref => r.matches[ref]?.length !== 1 || !names.includes(r.matches[ref][0]))) return false;
    }
  }
  return true;
}

export function compareSources(previous: Coverage & { review?: Review }, current: Reviewed) {
  if (!comparable(previous)) {
    return { status: 'missing-baseline' as const, groups: [], affected: {} };
  }
  const before = previous.review, after = current.review;
  const oldMap = new Map(previous.slots.map(row => [row.key, row]));
  const newMap = new Map(current.slots.map(row => [row.key, row]));
  const all = new Set([...Object.keys(before.declarations), ...Object.keys(after.declarations)]);
  const changed = [...all].filter(n => before.declarations[n]?.digest !== after.declarations[n]?.digest).sort();
  const positions = new Set<string>();
  const oldUsage = positionsByDeclaration(before), newUsage = positionsByDeclaration(after);
  const groups = changed.map(name => {
    const old = before.declarations[name], fresh = after.declarations[name];
    const reason = !old ? 'added' : !fresh ? 'removed' : old.owner !== fresh.owner ? 'moved'
      : old.typeHash !== fresh.typeHash ? 'signature' : 'implementation';
    const keys = [...new Set([...oldUsage(name), ...newUsage(name)])].sort();
    for (const key of keys) positions.add(key);
    return { name, reason, before: old ?? null, after: fresh ?? null, keys };
  });
  // Each declaration is listed once, and each old/new mapping is stored once
  // even when several changed dependencies affect the same model.
  const affected = Object.fromEntries([...positions].sort().map(key => [key, {
    before: mapping(oldMap.get(key)), after: mapping(newMap.get(key)),
  }]));
  return { status: 'compared' as const, fromToolchain: before.toolchain, toToolchain: after.toolchain, groups, affected };
}

/** A compact, developer-facing companion to the machine-readable diff. */
export function reviewSummary(previous: Pick<Coverage, 'upstreamCommit'>, current: Reviewed, diff: ReturnType<typeof compareSources>) {
  const lines = ['# 单位来源复核', '', '上游版本 ' + previous.upstreamCommit + ' → ' + current.upstreamCommit, ''];
  if (current.review.problems.length) {
    lines.push('**出处失效，构建已阻止。** 先修正出处并重建。', '');
    for (const issue of current.review.problems) {
      lines.push('- ' + issue.reference + '（' + issue.reason + '）涉及 ' + issue.positions.length + ' 个位置');
    }
    lines.push('');
  }
  if (diff.status === 'missing-baseline') {
    lines.push('旧清册缺少可比的声明摘要，无法判断实现是否变化。请逐项核对，并为下次升级保留本版完整清册。');
  } else {
    lines.push('Lean 工具链 ' + diff.fromToolchain + ' → ' + diff.toToolchain, '',
      '共有 ' + diff.groups.length + ' 组候选，涉及 ' + Object.keys(diff.affected).length + ' 个位置。' +
      (diff.groups.length ? '请对照声明、调用关系和单位使用条件复核。变化本身不能证明计量单位改变。'
        : '未发现需要复核的实现变化。位置增删与映射变化见差异文件。'), '',
      '同目录 quantity-diff.json 的 review.groups 给出前后声明、源码片段和位置键。' +
      'review.affected 按位置键列出原、新映射。生成声明可能仅有表达式摘要及生成定义线索。', '');
    const reasons: Record<string, string> = {
      added: '新增引用', removed: '移出引用', moved: '模块变动', signature: '签名变化', implementation: '实现或依据变化',
    };
    const where = (d: SourceIndex['declarations'][string] | null) => !d ? '无'
      : d.owner + (d.line ? ' 第 ' + d.line + ' 行' : '（生成声明）');
    for (const [i, group] of diff.groups.entries()) {
      lines.push('## ' + (i + 1) + '　' + group.name, '', reasons[group.reason] + '　' + where(group.before) +
        ' → ' + where(group.after), '', '涉及 ' + group.keys.length + ' 个位置。' +
        (group.keys.length ? '首个位置为 ' + group.keys[0] + '。' : ''), '');
    }
  }
  return lines.join('\n') + '\n';
}
