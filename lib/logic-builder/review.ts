import { sourceDescription } from '../verify/model-source.ts';
import type { JsonValue, ModelSpec } from '../bridge/types.ts';
import { canonicalJson, sha256Hex } from '../selfcheck/sha256.ts';
import { triToZhLabel } from '../selfcheck/review-export.ts';
import { findNode, graphToLogicAst, logicOpLabel, nodeTitle } from './graph.ts';
import type { LogicBuilderGraph, LogicBuilderNode } from './graph.ts';

export interface BuilderReviewNodeInfo {
  node: LogicBuilderNode;
  spec?: ModelSpec;
  runStatus?: 'ok' | 'error' | 'not-run';
  runMessage?: string;
  modelResult?: JsonValue;
  leanValue?: JsonValue;
}

export interface BuilderReviewInput {
  graph: LogicBuilderGraph;
  specsById: Record<string, ModelSpec | undefined>;
  runByNodeId: Record<string, { status: 'ok' | 'error' | 'not-run'; result?: JsonValue; message?: string }>;
  leanValueByNodeId: Record<string, JsonValue>;
  rootNodeId: string;
  rootConclusion: JsonValue | null;
  rootError?: string;
  upstreamCommit?: string;
}

export function buildBuilderReviewMarkdown(input: BuilderReviewInput): string {
  const rootNode = findNode(input.graph, input.rootNodeId);
  const astRes = rootNode ? graphToLogicAst(input.graph, input.rootNodeId) : { ok: false as const, error: '根节点不存在' };
  const payload = {
    kind: 'sizhi-logic-builder-review',
    version: 1,
    upstreamCommit: input.upstreamCommit || '',
    rootNodeId: input.rootNodeId,
    ast: astRes.ok ? astRes.ast : null,
    modelRuns: input.graph.nodes.filter((n) => n.kind === 'model').map((n) => ({
      nodeId: n.id,
      modelId: (n as Extract<LogicBuilderNode, { kind: 'model' }>).modelId,
      args: n.args,
      modelResult: input.runByNodeId[n.id]?.result ?? null,
      leanTriValue: input.leanValueByNodeId[n.id] ?? null,
    })),
    rootConclusion: input.rootConclusion,
    rootError: input.rootError || '',
  };
  const hash = sha256Hex(canonicalJson(payload));

  const lines: string[] = [];
  lines.push('# 司直逻辑搭建组合试算审阅单');
  lines.push('');
  lines.push('- 说明：本单为多个规则模型与三值逻辑连接的可视化组合**试算记录**，不冒充论据包自证 `pass`（论据包自证仍需法条引文逐字核对与卷宗原话证据四关全过）。');
  lines.push(`- 上游底座版本 commit：\`${input.upstreamCommit || '未提供'}\``);
  lines.push(`- 组合内容指纹：\`${hash}\``);
  lines.push(`- 根结论节点：\`${input.rootNodeId}\`${rootNode ? `（${nodeTitle(rootNode)}）` : ''}`);
  if (input.rootError) {
    lines.push(`- 根结论状态：**未完成求值**：${input.rootError}`);
  } else {
    const cv = typeof input.rootConclusion === 'string' ? input.rootConclusion : JSON.stringify(input.rootConclusion);
    lines.push(`- **Lean 组合求值总结论**：**${cv}**${typeof input.rootConclusion === 'string' ? `（${triToZhLabel(input.rootConclusion)}）` : ''}（由纯 Lean ` + '`evalLogic`' + ` 实算）`);
  }
  lines.push('');

  const nodeLine = (nid: string): string => {
    const node = findNode(input.graph, nid);
    if (!node) return `- 节点 \`${nid}\`（不存在）`;
    const leanVal = input.leanValueByNodeId[nid];
    const leanStr = leanVal !== undefined && leanVal !== null
      ? `Lean 子公式求值：\`${typeof leanVal === 'string' ? leanVal : JSON.stringify(leanVal)}\``
      : 'Lean 子公式求值：未得出';
    if (node.kind === 'const') {
      return `- 节点 \`${nid}\` [常量]：设定值 \`${node.value}\`（${triToZhLabel(node.value)}）｜ ${leanStr}`;
    }
    if (node.kind === 'logic') {
      const incoming = input.graph.edges.filter((e) => e.toNodeId === node.id).map((e) => e.toSlot === 'args' ? e.fromNodeId : `${e.toSlot}←${e.fromNodeId}`);
      return `- 节点 \`${nid}\` [${logicOpLabel(node.op)}]：输入来源 ${incoming.join('、') || '（未连接）'} ｜ ${leanStr}`;
    }
    const spec = input.specsById[node.modelId];
    const run = input.runByNodeId[nid];
    const cite = spec
      ? `${spec.lawTitle || spec.lawId} 第 ${spec.article} 条${spec.paragraph ? ` 第 ${spec.paragraph} 款` : ''}（版次 ${spec.edition || '—'}）`
      : '参数签名未加载';
    return [
      `- 节点 \`${nid}\` [模型]：\`${node.modelId}\`（${cite}）`,
      `  - 填入参数：\`${JSON.stringify(node.args)}\`${node.extract ? `；三值提取 extract：\`${JSON.stringify(node.extract)}\`` : ''}`,
      `  - 原版模型实算输出：\`${run && run.status === 'ok' ? JSON.stringify(run.result) : `未算出（${run?.message || run?.status || '未运行'}）`}\` ｜ ${leanStr}`,
      `  - 上游结论口径：${spec?.conclusion || '—'}；适用范围：${spec?.scopeNote || '—'}`,
      ...(spec?.quoteVerbatim ? [`  - ${sourceDescription(spec)}`] : []),
      `  - 模型引文逐字标记 quoteVerbatim：\`${String(Boolean(spec?.quoteVerbatim))}\`${spec?.quoteVerbatim ? `；逐字命中来源文件 \`${spec.quoteSourceFile || ''}\`` : '（非逐字 quote 不在此冒充法条原文；如需核对原文请到「法条与模型库」页查看锁定原文）'}`,
    ].join('\n');
  };

  lines.push('## 各节点实算与求值明细（按节点列表）');
  for (const n of input.graph.nodes) lines.push(nodeLine(n.id));
  lines.push('');
  lines.push('## 组合公式 JSON（交给 Lean `evalLogic` 的 AST）');
  lines.push('```json');
  lines.push(astRes.ok ? JSON.stringify(astRes.ast, null, 2) : `生成失败：${astRes.error}`);
  lines.push('```');
  lines.push('');
  lines.push('## 边界说明');
  lines.push('- 模型真值来自 WASM 原版 Lean 模型代码现场执行，逻辑公式真值来自纯 Lean `evalLogic`（K3 三值逻辑）执行；TS 不自行计算与/或/非/蕴含真值。');
  lines.push('- 组合试算仅核对「给定参数与连接方式下规则算得什么」，不证明各参数取值在真实案件中已被证据证实；涉及卷宗原话时，原话核对不等于事实证明。');
  return lines.join('\n');
}
