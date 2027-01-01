import { conversionLine } from './input-conversion.ts';
import type { ResultExtract } from './result-conversion.ts';
import { triToZh } from '../ir/print.ts';
import type { Tri } from '../ir/types.ts';
import { conflictLabels, relationLabels, type CollisionSummary } from './engine.ts';
import { articleOrigin, type ReportSources } from './report-sources.ts';
import type { JsonValue, ModelSource } from '../bridge/types.ts';

export interface CollisionReportInput extends ModelSource {
  sources?: ReportSources;
  quoteVerbatim?: boolean;
  generatedAt: string;
  upstreamCommit: string;
  draftTitle: string;
  draftSummaryLines: string[];
  modelId: string;
  modelTitle: string;
  modelQuote: string;
  quoteSourceFile?: string;
  quoteFileSha256?: string;
  modelParamLines?: string[];
  mappingTextLines: string[];
  conversion?: ResultExtract;
  summary: CollisionSummary;
  methodLabel: string;
  z3Used: boolean;
  rawSample?: JsonValue;
  notes?: string[];
}

export interface CollisionReport extends ModelSource, CollisionSummary {
  sources?: ReportSources;
  quoteVerbatim?: boolean;
  format: 'rule-sandbox-report';
  generatedAt: string;
  upstreamCommit: string;
  draftTitle: string;
  modelId: string;
  modelTitle: string;
  modelQuote: string;
  quoteSourceFile?: string;
  quoteFileSha256?: string;
  modelParamLines: string[];
  methodLabel: string;
  z3Used: boolean;
  draftSummaryLines: string[];
  mappingTextLines: string[];
  conversion?: ResultExtract;
  notes: string[];
}

const LEVEL_ZH: Record<CollisionSummary['evidenceLevel'], string> = {
  incomplete: '分析未完成',
  'no-valid-comparison': '本轮没有有效比较',
  exhaustive: '已穷举全域（该输入域全部组合均已验证）',
  'counterexample-confirmed': '反例已确认（存在具体冲突输入；不代表全域无冲突证明）',
  'no-conflict-found': '本轮未发现冲突（仅限已测试输入范围，非全域无冲突数学证明）',
};

export function buildReport(input: CollisionReportInput): CollisionReport {
  return {
    format: 'rule-sandbox-report',
    generatedAt: input.generatedAt,
    upstreamCommit: input.upstreamCommit,
    draftTitle: input.draftTitle,
    modelId: input.modelId,
    modelTitle: input.modelTitle,
    modelQuote: input.modelQuote,
    sources: input.sources,
    quoteSourceFile: input.quoteSourceFile,
    sourceStatus: input.sourceStatus,
    quoteLocation: input.quoteLocation,
    quoteVerbatim: input.quoteVerbatim,
    quoteFileSha256: input.quoteFileSha256,
    modelParamLines: input.modelParamLines ?? [],
    ...input.summary,
    methodLabel: input.methodLabel,
    z3Used: input.z3Used,
    conversion: input.conversion,
    draftSummaryLines: input.draftSummaryLines,
    mappingTextLines: input.mappingTextLines,
    notes: [...new Set([...input.summary.notes, ...(input.notes ?? [])])],
  };
}

export function comparisonLine(s: CollisionSummary): string {
  const c = s.relationCounts;
  return `${conflictLabels[s.conflictMode]}。相反 ${s.oppositeCount} 组，草案更确定 ${c['more-certain']} 组，草案更不确定 ${c['less-certain']} 组，相同 ${c.same} 组。`;
}

export function countLine(s: CollisionSummary): string {
  return `计划 ${s.plannedCount} 组，开始 ${s.startedCount} 组，完成 ${s.completedCount} 组，未执行 ${s.notRunCount} 组。`;
}

export function renderMarkdownReport(r: CollisionReport): string {
  const lines: string[] = [];
  lines.push(`# 草案 vs 上游模型对撞报告：${r.draftTitle}`);
  lines.push('');
  lines.push(`- 生成时间：${r.generatedAt}`);
  lines.push(`- 上游 lean-cn-law 固定版本：\`${r.upstreamCommit}\``);
  lines.push(`- 对照模型清单：\`${r.modelId}\`（${r.modelTitle}）`);
  lines.push(`- 对撞方法：${r.methodLabel}${r.z3Used ? '（含 Z3 辅助出题）' : ''}`);
  if (r.cancelled) lines.push('- **已取消，分析未完成**');
  lines.push(`- ${countLine(r)}`);
  lines.push(`- 比较口径 · ${comparisonLine(r)}`);
  lines.push(`- 证据等级：**${LEVEL_ZH[r.evidenceLevel]}**`);
  lines.push(`- 测试输入数：${r.testedCount}；确认冲突数：${r.conflictCount}；超出覆盖未计入数：${r.uncoveredCount}`);
  lines.push('');
  lines.push(`- 有效比较 ${r.validCount} 组，其中含未确定值 ${r.unknownCount} 组。执行失败 ${r.executionFailureCount} 组，提取失败 ${r.extractionFailureCount} 组。`);
  if (r.conversion) lines.push(`- 结果转换 \`${JSON.stringify(r.conversion)}\``);
  if (r.firstConversion) {
    lines.push('', '### 首个有效数值输入 #' + r.firstConversion.index, ...r.firstConversion.values.map(c => '- ' + conversionLine(c)), '');
  }
  for (const f of r.failures) lines.push(`- 输入 #${f.index} · ${f.reason}`);
  lines.push('');
  const article = r.sources?.lockedArticle;
  const note = r.sources?.modelNote;
  lines.push('## 声明条款的锁定原文', '', article ? articleOrigin(article) : '本报告未核对原文。');
  if (article?.status === 'verified') {
    lines.push(`- 锁定文件 SHA-256 ${article.fileSha256}`, `- 所列原文 SHA-256 ${article.textSha256}`, '');
    lines.push(...article.text.split(/\r?\n/).map(line => `> ${line}`));
  }
  lines.push('', note?.kind === 'quotation' ? '## 模型自带引文' : '## 模型说明', '',
    note?.status ?? '未核对出处，仅供参考。');
  if (note?.textSha256) lines.push(`- 模型文字 SHA-256 ${note.textSha256}`);
  if (r.quoteSourceFile) lines.push(`- 文字命中文件 ${r.quoteSourceFile}`);
  if (r.quoteFileSha256) lines.push(`- 命中文件 SHA-256 ${r.quoteFileSha256}`);
  if (r.modelQuote) lines.push('', ...r.modelQuote.split(/\r?\n/).map(line => `> ${line}`));
  lines.push('');
  lines.push('## 草案规则');
  lines.push('');
  for (const l of r.draftSummaryLines) lines.push(`- ${l}`);
  lines.push('');
  lines.push('## 变量映射');
  lines.push('');
  for (const l of r.mappingTextLines) lines.push(`- ${l}`);
  if (r.modelParamLines.length > 0) {
    lines.push('');
    lines.push('## 上游模型参数清单');
    lines.push('');
    for (const l of r.modelParamLines) lines.push(`- ${l}`);
  }
  if (r.cases.length > 0) {
    lines.push('');
    lines.push('## 冲突反例（具体输入参数）');
    lines.push('');
    r.cases.forEach((c, i) => {
      lines.push(`### 反例 ${i + 1} · ${relationLabels[c.relation]}`);
      lines.push('');
      lines.push('| 参数 | 取值 |');
      lines.push('| --- | --- |');
      for (const [k, v] of Object.entries(c.input)) {
        const val = typeof v === 'string' ? triToZh(v as Tri) : String(v);
        lines.push(`| ${k} | ${val} |`);
      }
      for (const item of c.conversions ?? []) lines.push('| 实际换算 | ' + conversionLine(item) + ' |');
      lines.push(`| 草案结论 | ${triToZh(c.draftConclusion)} |`);
      lines.push(`| 模型输出结论 | ${triToZh(c.modelConclusion)} |`);
      if (c.simplified) lines.push('', `经实算复核的简化输入 ${JSON.stringify(c.simplified.input)}`);
      lines.push('');
    });
  }
  if (r.otherDifferences.length) {
    lines.push('## 未计入冲突的其他差异', '');
    for (const c of r.otherDifferences) {
      lines.push(`- ${relationLabels[c.relation]} · 草案${triToZh(c.draftConclusion)} · 模型${triToZh(c.modelConclusion)} · 输入 ${JSON.stringify(c.input)}`);
    }
    lines.push('');
  }
  if (r.notes.length > 0) {
    lines.push('## 备注');
    lines.push('');
    for (const n of r.notes) lines.push(`- ${n}`);
  }
  return lines.join('\n') + '\n';
}
