import type { ResultExtract } from './result-conversion.ts';
import { triToZh } from '../ir/print.ts';
import type { Tri } from '../ir/types.ts';
import type { CollisionCase, CollisionSummary } from './engine.ts';
import { sourceDescription } from '../verify/model-source.ts';
import type { JsonValue, ModelSource } from '../bridge/types.ts';

export interface CollisionReportInput extends ModelSource {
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

export interface CollisionReport extends ModelSource, Pick<CollisionSummary,
  'validCount' | 'unknownCount' | 'executionFailureCount' | 'extractionFailureCount' | 'failures'> {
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
  evidenceLevel: CollisionSummary['evidenceLevel'];
  methodLabel: string;
  z3Used: boolean;
  testedCount: number;
  conflictCount: number;
  uncoveredCount: number;
  cases: CollisionCase[];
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
    quoteSourceFile: input.quoteSourceFile,
    sourceStatus: input.sourceStatus,
    quoteLocation: input.quoteLocation,
    quoteVerbatim: input.quoteVerbatim,
    quoteFileSha256: input.quoteFileSha256,
    modelParamLines: input.modelParamLines ?? [],
    evidenceLevel: input.summary.evidenceLevel,
    methodLabel: input.methodLabel,
    z3Used: input.z3Used,
    testedCount: input.summary.testedCount,
    conversion: input.conversion,
    validCount: input.summary.validCount,
    unknownCount: input.summary.unknownCount,
    executionFailureCount: input.summary.executionFailureCount,
    extractionFailureCount: input.summary.extractionFailureCount,
    failures: input.summary.failures,
    conflictCount: input.summary.conflictCount,
    uncoveredCount: input.summary.uncoveredCount,
    cases: input.summary.cases,
    draftSummaryLines: input.draftSummaryLines,
    mappingTextLines: input.mappingTextLines,
    notes: [...new Set([...input.summary.notes, ...(input.notes ?? [])])],
  };
}

export function renderMarkdownReport(r: CollisionReport): string {
  const lines: string[] = [];
  lines.push(`# 草案 vs 上游模型对撞报告：${r.draftTitle}`);
  lines.push('');
  lines.push(`- 生成时间：${r.generatedAt}`);
  lines.push(`- 上游 lean-cn-law 固定版本：\`${r.upstreamCommit}\``);
  lines.push(`- 对照模型清单：\`${r.modelId}\`（${r.modelTitle}）`);
  if (r.quoteSourceFile) lines.push(`- 引文语料文件：\`${r.quoteSourceFile}\``);
  if (r.quoteFileSha256) lines.push(`- 语料文件 SHA-256：\`${r.quoteFileSha256}\``);
  lines.push(`- 对撞方法：${r.methodLabel}${r.z3Used ? '（含 Z3 辅助出题）' : ''}`);
  lines.push(`- 证据等级：**${LEVEL_ZH[r.evidenceLevel]}**`);
  lines.push(`- 测试输入数：${r.testedCount}；确认冲突数：${r.conflictCount}；超出覆盖未计入数：${r.uncoveredCount}`);
  lines.push('');
  lines.push(`- 有效比较 ${r.validCount} 组，其中含未确定值 ${r.unknownCount} 组。执行失败 ${r.executionFailureCount} 组，提取失败 ${r.extractionFailureCount} 组。`);
  if (r.conversion) lines.push(`- 结果转换 \`${JSON.stringify(r.conversion)}\``);
  for (const f of r.failures) lines.push(`- 输入 #${f.index} · ${f.reason}`);
  lines.push('');
  lines.push('## 上游模型自带引文');
  lines.push(r.quoteVerbatim ? `文字逐字命中。${sourceDescription(r)}` : '未确认逐字命中，仅供参考。');
  lines.push('');
  lines.push(`> ${r.modelQuote}`);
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
      lines.push(`### 反例 ${i + 1}`);
      lines.push('');
      lines.push('| 参数 | 取值 |');
      lines.push('| --- | --- |');
      for (const [k, v] of Object.entries(c.input)) {
        const val = typeof v === 'string' ? triToZh(v as Tri) : String(v);
        lines.push(`| ${k} | ${val} |`);
      }
      lines.push(`| 草案结论 | ${triToZh(c.draftConclusion)} |`);
      lines.push(`| 模型输出结论 | ${triToZh(c.modelConclusion)} |`);
      lines.push('');
    });
  }
  if (r.notes.length > 0) {
    lines.push('## 备注');
    lines.push('');
    for (const n of r.notes) lines.push(`- ${n}`);
  }
  return lines.join('\n') + '\n';
}
