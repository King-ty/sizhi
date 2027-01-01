import { conversionLine } from './input-conversion.ts';
import { ruleToZhLines, triToZh } from '../ir/print.ts';
import { conflictLabels, relationLabels, type CollisionSummary } from './engine.ts';
import { comparisonLine, countLine } from './report.ts';
import { articleOrigin } from './report-sources.ts';
import { describeConversion } from './result-conversion.ts';
import { formulaFor } from './target-set.ts';
import type { MultiResult, Outcome } from './multi.ts';

export interface MultiReport extends MultiResult {
  format: 'rule-sandbox-multi-report';
  version: 1;
  generatedAt: string;
  methodLabel: string;
  z3Used: boolean;
}

export function multiReport(result: MultiResult, methodLabel: string, z3Used: boolean): MultiReport {
  return { format: 'rule-sandbox-multi-report', version: 1, generatedAt: new Date().toISOString(),
    methodLabel, z3Used, ...result };
}

export function outcomeLabel(value: Outcome) {
  switch (value) {
    case 'execution': return '执行或核对失败';
    case 'extraction': return '结果转换失败';
    case 'uncovered': return '未覆盖';
    case 'not-run': return '未执行';
    default: return triToZh(value);
  }
}

export function multiHeadline(r: MultiResult) {
  const subjects = r.root ? [r.root] : r.nodes.map(n => n.summary);
  const incomplete = r.cancelled || subjects.some(s => !s.validCount || s.validCount !== r.plannedCount);
  return [r.mode === 'single' ? '单模型对撞' : r.mode === 'combined' ? '按组合根结论比较，节点差异仅供复查' : '逐模型比较，按节点与场景的配对计数',
    `计划 ${r.plannedCount} 组场景，开始 ${r.scenes.length} 组，完成 ${r.completedCount} 组`,
    `已确认 ${r.conflictCount} 处冲突`,
    r.cancelled ? '已取消，分析未完成' : incomplete ? '存在未完成的比较或没有有效输入' :
      subjects.every(s => s.exhaustive) ? '已穷举所列三值输入域' : '仅限已测输入，不能推出全域等价',
  ].join('。') + '。';
}

function detail(s: CollisionSummary) {
  const lines = [countLine(s), comparisonLine(s), `有效 ${s.validCount} 组，冲突 ${s.conflictCount} 组。`,
    ...s.notes, ...s.failures.map(f => `- 输入 #${f.index} · ${f.reason}`)];
  if (s.firstConversion) {
    lines.push('首个有效数值输入 #' + s.firstConversion.index, ...s.firstConversion.values.map(c => '- ' + conversionLine(c)));
  }
  for (const c of [...s.cases, ...s.otherDifferences]) {
    lines.push(`- ${relationLabels[c.relation]} · 草案${triToZh(c.draftConclusion)} · 目标${triToZh(c.modelConclusion)} · 输入 ${JSON.stringify(c.input)} · 参数 ${JSON.stringify(c.modelArgs)}`);
    for (const line of c.conversions ?? []) lines.push('  - ' + conversionLine(line));
    if (c.simplified) lines.push(`  - 简化后实算复核 ${JSON.stringify(c.simplified.input)}`);
  }
  return lines;
}

export function renderMultiReport(r: MultiReport): string {
  const lines = [`# ${r.rule.title} · ${r.root ? '整体组合' : r.mode === 'single' ? '单模型' : '逐模型'}对撞`,
    '', multiHeadline(r), '', `- 生成时间 ${r.generatedAt}`,
    `- 上游版本 ${r.upstreamCommit}`, `- 方法 ${r.methodLabel}`, `- 口径 ${conflictLabels[r.conflictMode]}`,
    '', '## 草案', ...ruleToZhLines(r.rule), ''];
  if (r.root) lines.push('## 组合根结论', `公式 ${JSON.stringify(formulaFor(r.targets))}`,
    '根结论由 Lean 对各节点转换后的三值求得。下列参数依照本报告节点顺序排列。', ...detail(r.root), '');
  for (const [i, n] of r.nodes.entries()) {
    const { target, mapping } = r.targets.models[i];
    lines.push(`## 节点 ${n.id} · ${target.lawTitle || target.lawId} 第 ${target.article} 条 · ${target.edition}`,
      `- 模型 ${target.modelId}`, `- 映射 ${JSON.stringify(mapping.bindings)}`,
      `- 结果转换 ${describeConversion(mapping.resultExtract, r.rule.vars)}`);
    if (n.problem) lines.push(`- 未通过核对。${n.problem}`);
    const article = n.sources?.lockedArticle;
    lines.push('', '### 声明条款的锁定原文', article ? articleOrigin(article) : '未完成法源核对。');
    if (article?.status === 'verified') lines.push(`文件摘要 ${article.fileSha256} · 原文摘要 ${article.textSha256}`,
      ...article.text.split(/\r?\n/).map(s => `> ${s}`));
    if (n.sources?.modelNote.textSha256) lines.push(`模型文字摘要 ${n.sources.modelNote.textSha256}`);
    lines.push('', '### 模型自带文字', n.sources?.modelNote.status ?? '本次未核对，以下为保存的模型文字。',
      ...target.quote.split(/\r?\n/).map(s => `> ${s}`), '', ...detail(n.summary), '');
  }
  lines.push('## 场景明细', '以下列出前 50 个场景，所有已开始的场景及其节点结果保存在 JSON 报告。');
  for (const [i, row] of r.scenes.slice(0, 50).entries()) {
    const nodes = row.values.map((value, j) => `${r.nodes[j].id} ${outcomeLabel(value)}`);
    lines.push(`- #${i} ${JSON.stringify(row.input)} · 草案${triToZh(row.draft)} · ${nodes.join(' · ')}${row.root ? ' · 组合' + outcomeLabel(row.root) : ''}`);
  }
  return lines.join('\n') + '\n';
}
