#!/usr/bin/env node
// MCP server exposing upstream model lookup/execution and legal argument selfcheck tools.
// Runs locally over stdio. Never writes non-protocol data to stdout; model runs use WASM by default.

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { runSelfCheck } from '../lib/selfcheck/engine.ts';
import {
  getNodeBridge, getNodeLogicEval, listCatalogModels, loadCorpusBundle, loadNodeCorpusResolver, PARAM_FORMAT_HINT, REPO_ROOT,
} from './node-runtime.mjs';

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

function textResult(obj, isError = false) {
  const payload = typeof obj === 'string' ? obj : JSON.stringify(obj);
  return isError ? { content: [{ type: 'text', text: payload }], isError: true } : { content: [{ type: 'text', text: payload }] };
}

function errText(e) {
  return e instanceof Error ? e.message : String(e);
}

export function createVerifierMcpServer(engine = process.env.SIZHI_MODEL_ENGINE || 'wasm') {
  const modelEngine = engine === 'native' ? 'native' : 'wasm';
  const server = new McpServer({
    name: 'sizhi-legal-verifier',
    version: '0.2.0',
  });

  server.registerTool('legal_list_models', {
    title: '列出可算的上游法律模型',
    description: '列出已接入并可在本地用原版 Lean WASM 真算的上游 LegalModel 模型（默认只列可算项，含模型 ID、法律名称、条号、版次、原文及 quoteVerbatim 是否逐字）。查不到时可设 includeUnsupported=true 搜索全库目录（含类型暂不支持或样本未通过的项及 skipReason）。凡需模型自证，先调它或 legal_get_model_spec 获取准确 modelId 与参数类型，不要凭记忆猜 modelId。',
    inputSchema: z.object({
      query: z.string().optional().describe('可选搜索词（法名、条号、模型名、结论描述）'),
      limit: z.number().int().min(1).max(200).optional().describe('最多返回条数，默认 50'),
      includeUnsupported: z.boolean().optional().describe('是否同时返回暂不可算的全库目录模型，默认 false'),
    }),
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ query, limit, includeUnsupported }) => {
    try {
      const all = await listCatalogModels({ text: query, includeUnsupported: Boolean(includeUnsupported) }, REPO_ROOT);
      const cap = limit || 50;
      const items = all.slice(0, cap).map((m) => ({
        id: m.id,
        lawId: m.lawId,
        lawTitle: m.lawTitle,
        article: m.article,
        paragraph: m.paragraph,
        edition: m.edition,
        supported: m.supported,
        ...(m.skipReason ? { skipReason: m.skipReason } : {}),
        quoteVerbatim: Boolean(m.quoteVerbatim),
        paramCount: m.paramCount,
        precomputeMode: m.precomputeMode,
        conclusion: m.conclusion,
        quote: m.quote,
      }));
      return textResult({ total: all.length, returned: items.length, models: items });
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  });

  server.registerTool('legal_get_model_spec', {
    title: '读取模型参数签名与法源详情',
    description: `返回单个模型的完整参数列表（参数位置 index、类型 kind、leanType、单位 unit、结构体字段 fields、factHint 中文事实提示、Option/List/Tuple 子项）、返回类型 result（含 triField 提示）、quote 与 quoteVerbatim（false 表示模型自带引文非逐字原文，给用户展示原文时应以全语料核对器查到的原文为准）、conclusion 口径与 scopeNote 范围说明。${PARAM_FORMAT_HINT}`,
    inputSchema: z.object({ modelId: z.string().describe('模型完整 ID，来自 legal_list_models') }),
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ modelId }) => {
    try {
      const bridge = await getNodeBridge('precompute', REPO_ROOT);
      const spec = await bridge.getModelSpec(modelId);
      return textResult({ ...spec, paramFormatHint: PARAM_FORMAT_HINT });
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  });

  server.registerTool('legal_run_model', {
    title: '原版模型真值计算',
    description: '用原版 Lean 编译模型（本地 WASM 模块）真实计算给定参数下的输出。不执行自然语言，不做主观法律推理。若结果非单一三值（如结构体），可在自证 logic 的 var 节点用 extract 指定三值字段。',
    inputSchema: z.object({
      modelId: z.string(),
      args: z.array(z.unknown()).describe('参数 JSON 数组，顺序与 legal_get_model_spec 的 params 一致'),
    }),
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ modelId, args }) => {
    try {
      const bridge = await getNodeBridge(modelEngine, REPO_ROOT);
      const r = await bridge.run(modelId, args);
      let specInfo;
      try {
        const spec = await bridge.getModelSpec(modelId);
        specInfo = { lawTitle: spec.lawTitle, article: spec.article, quote: spec.quote, quoteVerbatim: spec.quoteVerbatim, result: spec.result };
      } catch { specInfo = undefined; }
      return textResult({ run: r, spec: specInfo });
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  });

  server.registerTool('legal_selfcheck', {
    title: '论据自证核验（模型真值 + Lean 公式代入 + 引文/证据核对 + 消元）',
    description: [
      '提交结构化论据包自证你的法律结论，返回机器可读 JSON 报告（overall 只有 "pass" 或 "rejected" 两态，无 partial）与预排版 textDiagnostic（也可直接展示给用户）。',
      '硬指标（任一不符即 rejected 打回重写，每项给中文 reason 与精确 help）：① 每条论据原版 Lean 模型真算输出与 expectedResult/expectedConclusion 一致（logic 代入只使用模型实算输出）；② logic 三值公式由纯 Lean 编译的 evalLogic 代入实算值求值 == conclusion 且不为 undetermined；③ quotes 法条引文逐字命中锁定全语料（中文 citation 或 lawTitle+article，核对条号与版次）；④ 非 undetermined/null 参数的证据摘录在卷宗原文逐字存在（去空白≥6字），数值参数的值出现在摘录数字（含中文数字）中。证据不足的参数显式填 undetermined/null 可豁免原话要求并进入消元。',
      '全部通过后自动消元：把每个可标未知的参数逐个改为未知重跑原版模型与公式，把参数分为 keyFacts.irrelevant（无需核对，改未知后结论不变）与 keyFacts.critical（关键前提，改未知后结论变化，附原话 excerpt 与 materialId）。',
      '闭环要求：rejected 时按各失败项 help 修正论据/参数/公式/引文后自行决定是否重试（本工具不做自动重试、不调大模型）；pass 后给用户准确法律回答时必须如实说明关键前提及其原话出处，不得隐瞒关键前提打包票。',
    ].join('\n'),
    inputSchema: z.object({
      request: z.record(z.string(), z.unknown()).describe('论据包 JSON：{ conclusion: "established"|"negated", claims: [{ id, modelId, args, expectedResult?/expectedConclusion?, extract?, evidence?: [{argIndex, excerpt, materialId?}] }], logic: {...}, quotes: [...], caseMaterials: [{id, text}] }'),
    }),
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ request }) => {
    try {
      const bridge = await getNodeBridge(modelEngine, REPO_ROOT);
      const logicEval = await getNodeLogicEval(modelEngine, REPO_ROOT);
      const corpus = loadCorpusBundle(REPO_ROOT);
      const corpusResolver = loadNodeCorpusResolver(REPO_ROOT);
      const report = await runSelfCheck(request, { bridge, logicEval, corpus, corpusResolver, upstreamCommit: corpus.upstreamCommit });
      return textResult(report);
    } catch (e) {
      return textResult({ ok: false, error: `请求格式或执行错误：${errText(e)}` }, true);
    }
  });

  return server;
}

async function main() {
  const server = createVerifierMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[sizhi-mcp] 论据自证 MCP 服务已启动（stdio，本地离线运行）');
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((e) => {
    console.error('[sizhi-mcp] 启动失败：', e);
    process.exit(1);
  });
}
