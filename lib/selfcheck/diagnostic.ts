import { sourceDescription } from '../verify/model-source.ts';
import type { JsonValue } from '../bridge/types.ts';
import type { KeyFactItem, SelfCheckReport } from './types.ts';

function fmtVal(v: JsonValue): string {
  if (typeof v === 'string') return v;
  return JSON.stringify(v);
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
  const loc = `${f.claimId} 参数#${f.argIndex + 1}（${f.paramName}${f.originalName ? ` / ${f.originalName}` : ''}，${shortId(f.modelId)}）`;
  const sources = f.evidence.map(ev =>
    `原话「${ev.excerpt}」（出处 ${ev.materialId} [${ev.start}, ${ev.end})）`).join('，');
  const effect = kind === 'critical' ? `改未知后结论变为 ${String(f.variantConclusion)}` : '改为未知后结论不变';
  return `  - [${f.label}] ${loc} 当前值=${fmtVal(f.value)}（${effect}） ${sources}`;
}

export function formatDiagnosticText(report: Omit<SelfCheckReport, 'textDiagnostic'> | SelfCheckReport): string {
  const lines: string[] = [];
  const head = report.overall === 'pass' ? '验证通过' : '打回重写';
  lines.push(`司直论据核验报告 · ${head}`);
  lines.push(`结论 C：${report.conclusion} ｜ Lean 公式实算结果：${report.computedConclusion ?? '未得出'} ｜ 上游底座：${report.upstreamCommit.slice(0, 12)}`);
  lines.push(`检查统计：通过 ${report.stats.passed} 项 / 打回 ${report.stats.failed} 项（模型真跑 ${report.stats.modelRuns} 次，Lean 公式求值 ${report.stats.logicEvals} 次）`);
  lines.push('');

  report.checks.forEach((c, idx) => {
    const mark = c.ok ? '✓' : '✗';
    lines.push(`[${idx + 1}] ${mark} ${c.title} · ${c.target}`);
    lines.push(`  ↳ 实得：${displayCheckValue(c)}`);
    lines.push(`  ↳ 期望：${fmtVal(c.expected)}`);
    lines.push(`  ↳ ${c.reason}`);
    if (c.modelIds?.length) lines.push(`  对应模型 ${c.modelIds.join('、')}`);
    if (c.modelSource?.quoteVerbatim) lines.push(`  模型引文（${c.modelSource.edition}） ${sourceDescription(c.modelSource)}`);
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
    lines.push(`note: 无需核对的事实（改未知后结论不变，共 ${report.keyFacts.irrelevant.length} 项）：`);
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
