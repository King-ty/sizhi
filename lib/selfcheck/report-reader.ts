import type { DependenceReport, FactPosition, SelfCheckReport } from './types.ts';
import { isObj } from './claim-value.ts';
import { packReport } from './report-codec.ts';

export const reportCategories = ['attention', 'failed', 'critical', 'dependent', 'joint', 'outside', 'checks',
  'irrelevant', 'attempts', 'alternatives', 'requireOneOf', 'unavailable', 'excluded', 'all'] as const;
export type ReportCategory = typeof reportCategories[number];
export const reportViews = ['summary', 'items', 'detail', 'proof', 'full', 'compact'] as const;
export interface ReportQuery {
  view: typeof reportViews[number];
  category?: ReportCategory;
  status?: string;
  start?: number;
  limit?: number;
  itemId?: string;
}

type DependenceStatus = DependenceReport['checks'][number]['status'];
export const resultLabels: Record<DependenceStatus, string> = {
  proved: '已证明', unproved: '未证出', pending: '待尝试', stopped: '已停止', skipped: '已跳过',
  unsupported: '未覆盖', limit: '超出结构限制', budget: '重算预算不足', fault: '执行故障',
  counterexample: '结论会改变', exhausted: '已穷尽合法值',
};
export const reportStatuses = [...Object.keys(resultLabels), 'passed', 'failed', 'critical', 'irrelevant',
  'outside', 'unknown-already-unknown', 'unknown-budget', 'unknown-unsupported', 'changed', 'unchanged',
  'constraint', 'no-tri', 'alternative', 'required'];
export type ReportRow = {
  id: string; category: ReportCategory; status: string; title: string; attention: boolean;
  ref?: FactPosition; variables?: number; hasProof?: boolean;
};

export function newReportId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
}

/** Index only addresses and small summaries. Expanding a row never invokes
 * a model, enumerates assignments or runs Lean. */
export function reportReader(report: SelfCheckReport, reportId = newReportId()) {
  const facts = report.keyFacts, dep = facts.dependence, batch = dep?.proofBatch, unknown = facts.joint;
  const groups = new Map(dep?.groups.map(g => [g.id, g]));
  const tasks = new Map(batch?.items.map(t => [t.varying.join(','), t]));
  const entries = new Map<string, { row: ReportRow; detail: () => unknown; proof?: () => unknown }>();
  const rows: ReportRow[] = [];
  const add = (row: ReportRow, detail: () => unknown, proof?: () => unknown) => {
    rows.push(row);
    entries.set(row.id, { row, detail, proof });
  };
  const anchors = new Map<string, number[]>();
  const position = (claim: string, index: number) => JSON.stringify([claim, index]);
  report.checks.forEach((check, i) => {
    if (check.ok && check.evidenceFor && isObj(check.actual) && typeof check.actual.argIndex === 'number') {
      const key = position(check.evidenceFor.claimId, check.actual.argIndex);
      const found = anchors.get(key) ?? [];
      found.push(i);
      anchors.set(key, found);
    }
    add({ id: 'v' + (i + 1), category: 'checks', status: check.ok ? 'passed' : 'failed',
      attention: !check.ok, title: check.title }, () => check);
  });
  const evidence = (ref: FactPosition) => {
    const checks = anchors.get(position(ref.claimId, ref.argIndex)) ?? [];
    return { ref, sources: checks.flatMap(i => {
      const check = report.checks[i];
      if (isObj(check.actual) && check.actual.path && JSON.stringify(check.actual.path) !== JSON.stringify(ref.path)) return [];
      return [{ check: 'v' + (i + 1), modelId: check.evidenceFor?.modelId, actual: check.actual }];
    }) };
  };
  for (const category of ['critical', 'irrelevant'] as const) facts[category].forEach((item, i) => {
    const { claimId, argIndex, path } = item;
    add({ id: (category === 'critical' ? 'c' : 'i') + (i + 1), category, status: category, title: item.label,
      ref: { claimId, argIndex, path }, attention: false }, () => item);
  });

  const joint = dep?.checks.find(c => c.varying.length > 1);
  const covered = new Set(joint?.varying);
  const singles = new Map(dep?.checks.flatMap((c, i) => c.varying.length === 1
    ? [[c.varying[0], { itemId: 'p' + (i + 1), status: c.status,
      reason: tasks.get(c.varying[0])?.reason ?? resultLabels[c.status] }] as const] : []));
  const byStatus: Partial<Record<DependenceStatus, number>> = {};
  let jointId: string | undefined;
  dep?.checks.forEach((check, i) => {
    const many = check.varying.length > 1;
    const task = tasks.get(check.varying.join(','));
    const first = groups.get(check.varying[0]);
    const id = 'p' + (i + 1);
    const { status, proof, ...rest } = check;
    byStatus[status] = (byStatus[status] ?? 0) + 1;
    if (many) jointId = id;
    add({ id, category: many ? 'joint' : 'dependent', status, variables: check.varying.length,
      title: (many ? '联合检查' : '单项检查') + ' · ' + resultLabels[status],
      ref: many ? undefined : first?.refs[0], attention: status !== 'proved' && status !== 'exhausted', hasProof: !!proof },
    () => ({
      ...rest, status, reason: task?.reason ?? resultLabels[status], attempted: task?.attempted, reused: task?.reused,
      ...(many ? { excluded: dep.groups.filter(g => !covered.has(g.id)).map(g => g.id),
        excludedReasons: dep.groups.filter(g => !covered.has(g.id)).map(g => ({ group: g.id, ...singles.get(g.id) })) }
        : { current: first?.current, evidence: first?.refs.map(evidence), inJoint: covered.has(check.varying[0]) }),
    }), proof ? () => ({ ...check, task }) : undefined);
  });
  dep?.beyondLimit?.forEach((item, i) => add({ id: 'b' + (i + 1), category: 'outside', status: 'outside',
    title: '普通重算范围外', ref: item.refs[0], attention: true }, () => ({ ...item, evidence: item.refs.map(evidence) })));
  unknown?.excluded.forEach((ref, i) => {
    const outside = ref.reason === 'budget';
    add({ id: 'u' + (i + 1), category: outside ? 'outside' : 'excluded', status: 'unknown-' + ref.reason, attention: outside,
      ref, title: outside ? '置未知范围外' : ref.reason === 'already-unknown' ? '原值已未知' : '不能直接置未知' },
    () => ({ ...ref, ...evidence(ref) }));
  });
  const unknownGroups = new Map(unknown?.groups.map(g => [g.id, g]));
  const positions = (ids: string[]) => ids.map(id => unknownGroups.get(id));
  unknown?.attempts.forEach((attempt, i) => add({ id: 'a' + (i + 1), category: 'attempts', attention: false,
    status: attempt.unchanged ? 'unchanged' : 'changed', title: '置未知重算', variables: attempt.unknown.length },
  () => ({ ...attempt, groups: positions(attempt.unknown) })));
  unknown?.unavailable?.forEach((row, i) => add({ id: 'm' + (i + 1), category: 'unavailable', attention: true,
    status: row.reason, title: '替换后无法判断', variables: row.unknown.length },
  () => ({ ...row, groups: positions(row.unknown) })));
  unknown?.alternatives.forEach((row, i) => add({ id: 's' + (i + 1), category: 'alternatives', attention: false,
    status: 'alternative', title: '经重算的省略方案' },
  () => ({ ...row, groups: positions([...row.retain, ...row.omit]) })));
  unknown?.requireOneOf.forEach((ids, i) => add({ id: 'r' + (i + 1), category: 'requireOneOf', attention: false,
    status: 'required', title: '至少保留一项' }, () => ({ ids, groups: positions(ids) })));

  const ordered = [...rows.filter(x => x.attention), ...rows.filter(x => !x.attention)];
  function select(category: ReportCategory) {
    if (category === 'all') return ordered;
    if (category === 'attention') return ordered.filter(x => x.attention);
    if (category === 'failed') return ordered.filter(x => x.status === 'failed');
    return ordered.filter(x => x.category === category);
  }
  const counts = Object.fromEntries(reportCategories.map(k => [k, select(k).length])) as Record<ReportCategory, number>;
  const preferred: ReportCategory = counts.attention ? 'attention' : counts.critical ? 'critical' : dep ? 'dependent' : 'checks';
  const summary = {
    format: 'sizhi-selfcheck-summary', version: 1, view: 'summary', reportId, reportHash: report.reportHash,
    upstreamCommit: report.upstreamCommit, overall: report.overall, conclusion: report.conclusion,
    computedConclusion: report.computedConclusion, stats: report.stats, counts, firstAttention: ordered.find(x => x.attention),
    criticalFacts: counts.critical, unknown: unknown ? { groups: unknown.groups.length, stop: unknown.stop,
      untestedSets: unknown.untestedSets, attempts: counts.attempts, outside: unknown.excluded.filter(e => e.reason === 'budget').length } : null,
    dependence: dep ? { groups: dep.groups.length, outside: dep.beyondLimit?.length ?? 0, byStatus, truncated: dep.truncated,
      joint: joint ? { id: jointId, status: joint.status, variables: joint.varying.length, hasProof: !!joint.proof,
        excluded: dep.groups.length - joint.varying.length, confirmed: joint.status === 'proved' || joint.status === 'exhausted' } : null } : null,
    proofBatch: batch ? { mode: batch.mode, status: batch.status, attempted: batch.attempted, reused: batch.reused,
      limit: batch.limit, counts: batch.counts, issue: batch.issue, continuation: batch.continuation } : null,
    nextCall: { reportId, view: 'items', category: preferred, start: 0 },
    note: '摘要仅显示本次范围。未通过或未检查的前提须保留，单项通过不能推出联合通过。',
  };

  function page(category?: ReportCategory, start = 0, limit = 20, status?: string) {
    if (status !== undefined && !reportStatuses.includes(status)) {
      throw new Error('未知报告状态，可用值为 ' + reportStatuses.join(', '));
    }
    category ??= status === undefined ? preferred : 'all';
    if (!reportCategories.includes(category) || !Number.isSafeInteger(start) || start < 0
      || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('无效的报告类别或分页参数。');
    const list = select(category).filter(x => status === undefined || x.status === status);
    if (start > list.length) throw new Error('报告页超出范围。');
    const end = Math.min(start + limit, list.length);
    return { reportId, view: 'items', category, status, start, total: list.length, items: list.slice(start, end),
      nextCall: end < list.length ? { reportId, view: 'items', category, status, start: end, limit } : null };
  }
  function item(itemId: string, view: 'proof' | 'detail') {
    const entry = entries.get(itemId);
    if (!entry || (view === 'proof' && !entry.proof)) throw new Error('找不到该项或该项未生成完整命题。');
    return { reportId, view, item: entry.row, value: view === 'proof' ? entry.proof!() : entry.detail() };
  }
  function read(query: ReportQuery) {
    switch (query.view) {
      case 'summary': return summary;
      case 'items': return page(query.category, query.start, query.limit, query.status);
      case 'proof': case 'detail': return item(query.itemId ?? '', query.view);
      case 'full': return report;
      case 'compact': return packReport(report);
      default: throw new Error('未知报告视图。');
    }
  }
  return { summary, page, item, read, preferred };
}
