import type { Reconstruction } from '../verify/types.ts';
import { primaryDescription, modelQuoteLabel, provisionLabel, describeReconstruction } from '../verify/primary-source.ts';
import type { ClockConversion } from '../bridge/filing-clock.ts';
import { sourceDescription } from '../verify/model-source.ts';
import type { JsonValue, ModelSource } from '../bridge/types.ts';
import { unitToZh } from '../ir/print.ts';
import type { UnitTag } from '../ir/types.ts';
import { canonicalJson, sha256Hex } from './sha256.ts';

export interface ReviewParamRow {
  name: string;
  originalName?: string;
  originalType?: string;
  typeLabel: string;
  kind?: string;
  unit?: string;
  value: JsonValue;
}

export interface ModelReviewInput extends ModelSource {
  modelId: string;
  lawId?: string;
  lawTitle?: string;
  article: string;
  paragraph?: string;
  edition?: string;
  reconstruction?: Reconstruction;
  lockedArticleText?: string | null;
  lockedArticleFile?: string | null;
  lockedArticleSha256?: string | null;
  modelQuote?: string;
  quoteVerbatim?: boolean;
  quoteSourceFile?: string;
  quoteFileSha256?: string;
  conclusion?: string;
  scopeNote?: string;
  externalFactsArr?: string[];
  externalFacts?: string;
  assumptions?: string[];
  params: ReviewParamRow[];
  runStatus: string;
  runMessage?: string;
  clockConversions?: ClockConversion[];
  modelResult?: JsonValue;
  upstreamCommit?: string;
}

export function triToZhLabel(v: string): string {
  if (v === 'established') return '成立';
  if (v === 'negated') return '不成立';
  if (v === 'undetermined') return '未知';
  return v;
}

function fmtVal(v: JsonValue): string {
  if (typeof v === 'string') return v;
  return JSON.stringify(v);
}

export function buildModelReviewPayload(input: ModelReviewInput) {
  const efArr = Array.isArray(input.externalFactsArr) && input.externalFactsArr.length > 0
    ? input.externalFactsArr
    : (input.externalFacts ? input.externalFacts.split('；').filter(Boolean) : []);
  return {
    kind: 'sizhi-model-review',
    ...(input.clockConversions?.length ? { clockConversions: input.clockConversions } : {}),
    version: 1,
    modelId: input.modelId,
    law: {
      lawId: input.lawId || '',
      lawTitle: input.lawTitle || input.lawId || '',
      article: input.article,
      paragraph: input.paragraph || '',
      edition: input.edition || '',
    },
    upstreamCommit: input.upstreamCommit || '',
    lockedQuote: {
      ...(input.reconstruction ? { reconstruction: input.reconstruction } : {}),
      text: input.lockedArticleText || null,
      file: input.lockedArticleFile || null,
      sha256: input.lockedArticleSha256 || null,
    },
    modelQuoteMeta: {
      quoteVerbatim: Boolean(input.quoteVerbatim),
      ...(input.primarySource ? { primarySource: input.primarySource } : {}),
      sourceStatus: input.sourceStatus,
      quoteLocation: input.quoteLocation,
      quoteSourceFile: input.quoteSourceFile || '',
      quoteFileSha256: input.quoteFileSha256 || '',
    },
    reading: {
      conclusion: input.conclusion || '',
      externalFactsArr: efArr,
      assumptions: input.assumptions || [],
      scopeNote: input.scopeNote || '',
    },
    params: input.params.map((p, i) => ({ index: i, name: p.name, originalName: p.originalName, originalType: p.originalType, typeLabel: p.typeLabel, unit: p.unit || 'none', value: p.value })),
    run: {
      status: input.runStatus,
      result: input.modelResult === undefined ? null : input.modelResult,
      message: input.runMessage || '',
    },
  };
}

export function computeModelReviewHash(input: ModelReviewInput): string {
  return sha256Hex(canonicalJson(buildModelReviewPayload(input)));
}

export function buildModelReviewMarkdown(input: ModelReviewInput): string {
  const payload = buildModelReviewPayload(input);
  const reviewHash = sha256Hex(canonicalJson(payload));
  const lawLabel = `${payload.law.lawTitle || payload.law.lawId} ${provisionLabel(input)}${payload.law.article !== '0' && payload.law.paragraph ? ` 第 ${payload.law.paragraph} 款` : ''}`;
  const lines: string[] = [];
  lines.push('# 法律规则模型试算审阅单');
  lines.push('');
  lines.push(`- 规则出处：**${lawLabel}**${payload.law.edition ? `（版次 ${payload.law.edition}）` : ''}`);
  lines.push(`- 上游模型 ID：\`${input.modelId}\``);
  lines.push(`- 上游底座版本 commit：\`${payload.upstreamCommit || '未提供'}\``);
  lines.push(`- 审阅内容指纹 reviewHash：\`${reviewHash}\`（同一上游版本与同一输入/实算输出可复算比对）`);
  lines.push('');
  lines.push('## 一、法条原文对照');
  if (input.primarySource) lines.push(primaryDescription(input.primarySource));
  if (input.lockedArticleText) {
    if (input.reconstruction) lines.push(describeReconstruction(input.reconstruction), '');
    lines.push(`来源（${input.reconstruction ? '历史重建稿' : '锁定语料逐字原文'}）：\`${input.lockedArticleFile || ''}\`${input.lockedArticleSha256 ? ` ｜ SHA-256 前 16 位 \`${input.lockedArticleSha256.slice(0, 16)}\`` : ''}`);
    lines.push('');
    lines.push('```text');
    lines.push(input.lockedArticleText.trim());
    lines.push('```');
  } else {
    lines.push('> 未能加载锁定语料条文原文，请以官方正式文本另行核对。');
  }
  lines.push('');
  lines.push(`模型自带 quote 逐字标记：\`${String(Boolean(input.quoteVerbatim))}\`${modelQuoteLabel(input)}`);
  if (input.quoteVerbatim) lines.push(sourceDescription(input));
  if (input.quoteFileSha256) lines.push(`逐字命中文件 SHA-256 \`${input.quoteFileSha256}\``);
  if (input.quoteSourceFile) lines.push(`模型逐字来源文件：\`${input.quoteSourceFile}\``);
  lines.push('');
  lines.push('## 二、上游模型说明原文（参数理解依据）');
  lines.push(`- **结论口径 conclusion**：${input.conclusion || '（无）'}`);
  lines.push('- **需外部认定的事实 externalFacts**：');
  if (payload.reading.externalFactsArr.length > 0) {
    for (const s of payload.reading.externalFactsArr) lines.push(`  - ${s}`);
  } else {
    lines.push('  - （上游未列）');
  }
  lines.push('- **建模约定 assumptions**：');
  if (payload.reading.assumptions.length > 0) {
    for (const s of payload.reading.assumptions) lines.push(`  - ${s}`);
  } else {
    lines.push('  - （上游未列）');
  }
  lines.push(`- **适用范围 scopeNote**：${input.scopeNote || '（上游未列）'}`);
  lines.push('');
  lines.push('## 三、参数说明与本次填入值');
  if (input.params.length === 0) {
    lines.push('（0 参数常量模型）');
  } else {
    lines.push('| 序号 | 参数名 | 类型 | 单位 | 填入值 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (let i = 0; i < input.params.length; i += 1) {
      const p = input.params[i];
      const u = p.unit && p.unit !== 'none' ? (unitToZh(p.unit as UnitTag) || p.unit) : '—';
      const key = p.originalName ? `${p.name} (${p.originalName})` : p.name;
      lines.push(`| ${i + 1} | ${key.replace(/\|/g, '\\|')} | ${(p.originalType || p.typeLabel).replace(/\|/g, '\\|')} | ${u} | ${fmtVal(p.value).replace(/\|/g, '\\|')} |`);
    }
  }
  lines.push('');
  for (const c of input.clockConversions ?? []) lines.push('- 钟点换算 ' + c.calculation + '，实际传入 ' + JSON.stringify(c.minutes));
  lines.push('## 四、原版 Lean 模型实算结论');
  if (input.runStatus === 'ok') {
    if (input.runMessage) lines.push(`- 输入警告：${input.runMessage}`);
    lines.push(`- 运行状态：成功（原版 Lean 模型 WASM 实算）`);
    lines.push(`- 实算输出：\`${JSON.stringify(input.modelResult)}\``);
    if (typeof input.modelResult === 'string') lines.push(`- 三值含义：${triToZhLabel(input.modelResult)}（${input.modelResult}）`);
  } else {
    lines.push(`- 运行状态：未算出有效结果（${input.runStatus}）：${input.runMessage || ''}`);
  }
  lines.push('');
  lines.push('## 边界与诚实说明');
  lines.push('- 本单证明「这组参数喂进该原版 Lean 模型代码后得到上述输出」，不证明上游模型已完整无误翻译中文法条的全部语义，也不构成正式法律意见书。');
  lines.push('- 参数对应的卷宗原话核对仅确认该文字在卷宗中出现，不等于该事实已在法律上被证明为真；事实认定仍须依法定证据规则判断。');
  return lines.join('\n');
}
