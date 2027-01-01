import { canonicalJson } from './sha256.ts';
import { conversionText } from '../ir/unit-scale.ts';
import { displayBounds, hasInterval } from '../verify/interval.ts';
import { pathSuffix } from '../bridge/argument-tree.ts';
import { editionLabel } from '../verify/edition.ts';
import { sourceDescription } from '../verify/model-source.ts';
import type { JsonValue } from '../bridge/types.ts';
import type { KeyFactItem, SelfCheckReport, JointElimination } from './types.ts';

function fmtVal(v: JsonValue): string {
  if (typeof v === 'string') return v;
  // Snapshots store canonical input. Keep embedded object text identical
  // after replay even when a caller supplied fields in a different order.
  return canonicalJson(v);
}

export function displayCheckValue(check: SelfCheckReport['checks'][number]): string {
  const { actual } = check;
  if (check.code !== 'quote-verbatim' || !actual || typeof actual !== 'object' || Array.isArray(actual)) return fmtVal(actual);
  const { matchedLawTitle, matchedArticle, matchedParagraph, matchedEdition, matchedFile } = actual;
  return [matchedLawTitle && `《${matchedLawTitle}》`, matchedArticle && `第 ${matchedArticle} 条`,
    matchedParagraph && `第 ${matchedParagraph} 款`, matchedEdition, matchedFile].filter(Boolean).join(' · ') || '未定位到唯一出处';
}

function shortId(id: string): string {
  const parts = id.split('.');
  return parts[parts.length - 1] || id;
}

function formatFactLine(f: KeyFactItem, kind: 'critical' | 'irrelevant'): string {
  const loc = `${f.factId ? f.factId + ' · ' : ''}${f.claimId} 参数#${f.argIndex + 1}（${f.paramName}${f.originalName ? ` / ${f.originalName}` : ''}，${shortId(f.modelId)}）`;
  const sources = f.evidence.map(ev =>
    `原话「${ev.excerpt}」（出处 ${ev.materialId} [${ev.start}, ${ev.end})）`).join('，');
  const effect = kind === 'critical' ? `改未知后结论变为 ${String(f.variantConclusion)}` : '其余输入不变时，单独缺少这一项不影响结论';
  return `  - [${f.label}] ${loc} 当前值=${fmtVal(f.value)}（${effect}） ${sources}`;
}

const unavailableReason = {
  constraint: '不满足模型的输入约束',
  'no-tri': '原提取方式无法得到唯一三值',
};

export function jointSummary(joint: JointElimination): string[] {
  const { groups, attempts, alternatives, requireOneOf, stop, untestedSets, excluded, unavailable = [] } = joint;
  const other = excluded.filter(p => p.reason === 'unsupported').length;
  const omitted = excluded.filter(p => p.reason === 'budget');
  const coverage = stop === 'complete' ? '已覆盖全部可消元组合。'
    : stop === 'incomplete' ? '部分组合无法得到结论。' : stop === 'budget'
    ? `联合计算达到预算，${untestedSets === null ? '还有' : `还有 ${untestedSets} 个`}未测组合。请勿推断未测组合的结果。`
    : '没有可消元的已知参数。';
  const names = new Map(groups.map(g => [g.id, g.refs.map(r => `${r.claimId} 参数#${r.argIndex + 1}${pathSuffix(r.path)}`).join('、')]));
  const describe = (id: string) => `${id}（${names.get(id)}）`;
  const lines = [
    `共 ${groups.length} 项事实，单项及联合重算 ${attempts.length} 组，联合预算 ${joint.jointBudget} 组。${coverage}`,
    `原本未知 ${excluded.length - other - omitted.length} 项，类型不支持置未知 ${other} 项。以下结论仅在其余输入不变时适用。`,
    ...(omitted.length ? [`单项预算未覆盖 ${omitted.length} 个位置。这些事实须保留。`] : []),
  ];
  if (unavailable.length) {
    lines.push(`另有 ${unavailable.length} 组无法判断，不能据此省略事实。`);
    for (const { unknown, reason } of unavailable.filter(row => row.unknown.length === 1)) {
      lines.push(`${describe(unknown[0])} 置为未知后${unavailableReason[reason]}，须保留。`);
    }
    for (const reason of ['constraint', 'no-tri'] as const) {
      const count = unavailable.filter(row => row.unknown.length > 1 && row.reason === reason).length;
      if (count) lines.push(`${count} 组联合替换后${unavailableReason[reason]}，详见 joint.unavailable。`);
    }
  }
  for (const group of requireOneOf) lines.push(`至少核实一项：${group.map(describe).join(' 或 ')}。`);
  if (alternatives.length) {
    const choices = alternatives.map(set => set.retain.length
      ? `保留 ${set.retain.map(describe).join(' 和 ')}` : omitted.length ? '只将本次已测的事实置为未知，保留预算外的位置' : '将所有可消元项置为未知');
    lines.push(`实算确认可以${choices.join('，或 ')}。${choices.length > 1 ? '请只选一组，不要合并各组可省略的项目。' : ''}`);
  }
  return lines;
}

export function projectReport(report: SelfCheckReport, includeTextDiagnostic: boolean) {
  if (includeTextDiagnostic) return report;
  const { textDiagnostic: _text, ...structured } = report;
  return structured;
}

export function sharedSummary(trace: SelfCheckReport['reproducibility'], limit = Infinity): string[] {
  const bindings = trace.sharedBindings ?? [];
  if (!bindings.length) return [];
  const original = new Map(trace.variables?.map(v => [v.id, v.value]));
  const lines = bindings.slice(0, limit).map(b => {
    const source = original.get(b.variable);
    const label = b.variable + ' → ' + b.claimId + ' 参数 #' + (b.argIndex + 1);
    if (!b.ratio || source === undefined) return label + ' · ' + fmtVal(b.argument);
    const rule = conversionText(b.ratio);
    if (!hasInterval(source)) return label + ' · ' + rule + ' · ' + fmtVal(source) + ' → ' + fmtVal(b.argument);
    const examples = trace.intervals?.[b.claimId]?.samples.slice(0, 3).map(s => s.value + ' → ' + s.argument);
    return label + ' · ' + rule + ' · 源区间 ' + displayBounds(source.interval)
      + (examples?.length ? ' · 实算示例 ' + examples.join('、') : '');
  });
  if (bindings.length > limit) lines.push('另有 ' + (bindings.length - limit) + ' 处引用，完整信息见导出报告。');
  return lines;
}

export function formatDiagnosticText(report: Omit<SelfCheckReport, 'textDiagnostic'> | SelfCheckReport): string {
  const lines: string[] = [];
  const head = report.overall === 'pass' ? '验证通过' : '打回重写';
  lines.push(`司直论据核验报告 · ${head}`);
  lines.push(`结论 C：${report.conclusion} ｜ Lean 公式实算结果：${report.computedConclusion ?? '未得出'} ｜ 上游底座：${report.upstreamCommit.slice(0, 12)}`);
  lines.push(`检查统计：通过 ${report.stats.passed} 项 / 打回 ${report.stats.failed} 项（模型真跑 ${report.stats.modelRuns} 次，Lean 公式求值 ${report.stats.logicEvals} 次）`);
  lines.push('');

  for (const line of sharedSummary(report.reproducibility)) lines.push('共享变量 ' + line);
  for (const clock of report.reproducibility.clockConversions ?? []) {
    lines.push('论据 ' + clock.claimId + ' 钟点换算 ' + clock.calculation + '，实际传入 ' + JSON.stringify(clock.minutes));
  }
  report.checks.forEach((c, idx) => {
    const mark = c.ok ? '✓' : '✗';
    lines.push(`[${idx + 1}] ${mark} ${c.title} · ${c.target}`);
    lines.push(`  ↳ 实得：${displayCheckValue(c)}`);
    lines.push(`  ↳ 期望：${fmtVal(c.expected)}`);
    lines.push(`  ↳ ${c.reason}`);
    if (c.modelIds?.length) lines.push(`  对应模型 ${c.modelIds.join('、')}`);
    if (c.modelSource?.quoteVerbatim) lines.push(`  模型引文（${editionLabel(c.modelSource)}） ${sourceDescription(c.modelSource)}`);
    if (!c.ok) {
      lines.push('  ^');
      lines.push(`  help: ${c.help}`);
    } else if (c.help) {
      lines.push(`  help: ${c.help}`);
    }
    lines.push('');
  });

  if (report.overall === 'pass') {
    lines.push(`note: 关键前提（改未知后结论会变，回复用户时必须如实说明并核对原话，共 ${report.keyFacts.critical.length} 项）：`);
    if (report.keyFacts.critical.length === 0) lines.push('  - 无');
    for (const f of report.keyFacts.critical) lines.push(formatFactLine(f, 'critical'));
    lines.push('');
    if (report.keyFacts.dependence) lines.push(...dependenceSummary(report.keyFacts.dependence));
    if (report.keyFacts.joint) lines.push('联合消元', ...jointSummary(report.keyFacts.joint));
    lines.push(`单独缺失不影响结论的事实（共 ${report.keyFacts.irrelevant.length} 项）：`);
    if (report.keyFacts.irrelevant.length === 0) lines.push('  - 无');
    for (const f of report.keyFacts.irrelevant) lines.push(formatFactLine(f, 'irrelevant'));
  } else {
    lines.push(`note: 存在 ${report.stats.failed} 项硬指标未过，按上面 help 修改论据包后重新自证（重试由调用方 Agent 自行决定）。`);
  }

  if (report.reportHash) {
    lines.push('');
    lines.push(`note: reportHash=${report.reportHash}（复现一致性内容指纹：同上游 commit、同语料哈希、同输入与同模型实算结果则相同，不证明法律解释本身正确）`);
  }

  lines.push('');
  lines.push('边界说明：');
  for (const n of report.boundaryNotes) lines.push(`  - ${n}`);
  return lines.join('\n');
}


export function dependenceSummary(d: NonNullable<SelfCheckReport['keyFacts']['dependence']>): string[] {
  const lines: string[] = [];
  lines.push('无法直接置为未知的参数。可省略仅指无需作为本次结论的必要前提。必填参数和证据仍须提交。每行单独判断，不可跨行合并。');
  const batch = d.proofBatch;
  if (batch) {
    lines.push(`可选消元证明 · ${batch.limit === null ? '尝试全部' : '首批最多 ' + batch.limit + ' 个'}，本轮实际尝试 ${batch.attempted} 个，复用 ${batch.reused} 个，已证明 ${batch.counts.proved} 个，尚未尝试 ${batch.counts.pending} 个。`);
    if (batch.issue) lines.push(batch.issue);
    if (batch.continuation) lines.push('仍有未完成项。可用本次报告中的续跑凭据继续。');
  }
  const titles = { exhausted: '全部合法值已穷尽，可省略', proved: 'Lean 已证明可省略',
    unproved: 'Lean 未证明，保留', unsupported: '未覆盖，保留', budget: '超过预算，保留',
    pending: '尚未尝试，保留', skipped: '已跳过，保留', stopped: '已停止，保留', limit: '超出支持范围，保留',
    fault: '执行故障，保留', counterexample: '存在改变结论的取值，保留' };
  const tasks = new Map(batch?.items.map(t => [t.varying.join(','), t]));
  const groups = new Map(d.groups.map(group => [group.id, group]));
  for (const row of d.checks) {
    const names = row.varying.map(v => groups.get(v)!.refs.map(ref =>
      ref.claimId + '.args[' + ref.argIndex + ']' + pathSuffix(ref.path)).join('、')).join(' ＋ ');
    const example = row.counterexample ? '。取值 ' + canonicalJson(row.counterexample.values)
      + ' 时结论为 ' + row.counterexample.conclusion : '';
    const missing = row.unavailable?.[0];
    const note = missing ? `。另有 ${row.unavailable!.length} 组无法判断，取值 ${canonicalJson(missing.values)} 时${unavailableReason[missing.reason]}` : '';
    const task = tasks.get(row.varying.join(','));
    const detail = task ? '。' + (task.reused ? '已复用' : task.attempted ? '已尝试' : '未尝试') + '。' + task.reason : '';
    lines.push('  - ' + (row.varying.length > 1 ? '联合检查 ' : '') + names + '　' + titles[row.status] + example + note + detail);
  }
  for (const group of d.beyondLimit ?? []) {
    const names = group.refs.map(ref => ref.claimId + '.args[' + ref.argIndex + ']' + pathSuffix(ref.path)).join('、');
    lines.push('  - ' + names + '　超过 256 个变量组，未检查，保留。');
  }
  if (d.truncated) lines.push('未覆盖的参数需要保留。没有通过联合检查时，不得将各项省略建议合并。');
  return lines;
}
