#!/usr/bin/env node
// MCP server exposing upstream model lookup/execution and legal claim verification tools.
// Runs locally over stdio. Never writes non-protocol data to stdout; model runs use WASM (or precompute).

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { verifyClaim } from '../lib/verify/engine.ts';
import { getNodeBridge, loadCorpusBundle, PARAM_FORMAT_HINT, REPO_ROOT } from './node-runtime.mjs';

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

export function createVerifierMcpServer(engine = process.env.SANDBOX_MODEL_ENGINE || 'wasm') {
  const server = new McpServer({
    name: 'rule-sandbox-legal-verifier',
    version: '0.1.0',
  });

  server.registerTool('legal_list_models', {
    title: '列出已接入的上游法律模型',
    description: '列出 rule-sandbox 当前接入并已逐字核对法源的上游 Lean 法律模型（含模型 ID、法律名称、条号、版次、预计算方式与原文）。断案 Agent 应先调用它或 legal_get_model_spec 获取准确 modelId 与 quote，不要凭记忆猜 modelId。',
    inputSchema: z.object({
      query: z.string().optional().describe('可选搜索词（匹配模型 ID、法律名、条号、引文、结论）'),
      limit: z.number().int().min(1).max(200).optional().describe('最多返回条数，默认 50'),
    }),
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ query, limit }) => {
    try {
      const bridge = await getNodeBridge('precompute', REPO_ROOT);
      const all = await bridge.listModels({ text: query });
      const cap = limit || 50;
      const items = all.slice(0, cap).map((m) => ({
        id: m.id, lawId: m.lawId, lawTitle: m.lawTitle, article: m.article, paragraph: m.paragraph,
        edition: m.edition, precomputeMode: m.precomputeMode, quote: m.quote,
      }));
      return textResult({ total: all.length, returned: items.length, models: items });
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  });

  server.registerTool('legal_get_model_spec', {
    title: '读取模型参数签名与法源详情',
    description: `返回单个模型的完整参数列表（名称、类型、单位、结构体字段）、返回类型、逐字引文、版次、conclusion 口径与 scopeNote 范围说明。调用模型前务必先看它理解参数含义与适用边界。${PARAM_FORMAT_HINT}`,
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
    description: '用原版 Lean 编译的模型（默认浏览器同源 WASM 模块在本地运行）真实计算给定参数下的输出，同时返回该模型逐字法条原文供引用核对。不执行自然语言，不做主观法律推理。',
    inputSchema: z.object({
      modelId: z.string(),
      args: z.array(z.unknown()).describe('参数 JSON 数组，顺序与 legal_get_model_spec 的 params 一致'),
    }),
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ modelId, args }) => {
    try {
      const bridge = await getNodeBridge(engine, REPO_ROOT);
      const r = await bridge.run(modelId, args);
      let quote;
      try { quote = (await bridge.getModelSpec(modelId)).quote; } catch { quote = undefined; }
      return textResult({ run: r, quote });
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  });

  server.registerTool('legal_verify_claim', {
    title: '核验断案 Agent 的完整判断包',
    description: '对断案 Agent 的判断 JSON 做四类独立核验：① 法条引文与版次是否逐字命中锁定语料；② 模型输出与原版模型真算结果是否一致（expectedResult 比完整输出，expectedConclusion 比三值结论）；③ 证据锚点摘录是否逐字存在于 caseMaterials 卷宗原文（至少 6 字）；④ 稳健性断言在给定 vary 参数取值下是否被模型真算反例推翻。请求 format 必须为 "rule-sandbox-verify"。返回 VerificationReport：overall 为 verified / partial / rejected；若 rejected，读取 feedbackForAgent 修正后由你自行决定是否重试（重试是 Agent 的责任，验证器不自动重试）。',
    inputSchema: z.object({
      request: z.record(z.string(), z.unknown()).describe('完整 VerifyClaimRequest JSON 对象'),
    }),
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ request }) => {
    try {
      const bridge = await getNodeBridge(engine, REPO_ROOT);
      const corpus = loadCorpusBundle(REPO_ROOT);
      const report = await verifyClaim(request, { bridge, corpus, upstreamCommit: corpus.upstreamCommit });
      return textResult(report);
    } catch (e) {
      return textResult({ ok: false, error: `请求校验失败：${errText(e)}` }, true);
    }
  });

  return server;
}

async function main() {
  const server = createVerifierMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[rule-sandbox-mcp] MCP 核验服务已启动（stdio，本地离线运行）');
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((e) => {
    console.error('[rule-sandbox-mcp] 启动失败：', e);
    process.exit(1);
  });
}
