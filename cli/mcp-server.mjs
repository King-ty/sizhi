#!/usr/bin/env node
// MCP server exposing upstream model lookup/execution and legal claim/answer verification tools.
// Runs locally over stdio. Never writes non-protocol data to stdout; model runs use WASM (or precompute).

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { verifyClaim } from '../lib/verify/engine.ts';
import { verifyAgentAnswer } from '../lib/verify/answer.ts';
import { getNodeBridge, loadCorpusBundle, loadNodeCorpusResolver, PARAM_FORMAT_HINT, REPO_ROOT } from './node-runtime.mjs';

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

export function createVerifierMcpServer(engine = process.env.SIZHI_MODEL_ENGINE || process.env.SANDBOX_MODEL_ENGINE || 'wasm') {
  const server = new McpServer({
    name: 'sizhi-legal-verifier',
    version: '0.2.0',
  });

  server.registerTool('legal_list_models', {
    title: '列出已接入的上游法律模型',
    description: '列出当前接入并已逐字核对法源的上游 Lean 法律模型（含模型 ID、法律名称、条号、版次、预计算方式与原文）。凡需模型真值核验，先调用它或 legal_get_model_spec 获取准确 modelId 与 quote，不要凭记忆猜 modelId。注意：全语料法条引文核验覆盖上游全部注册法律（数百部），不限于这些可算模型。',
    inputSchema: z.object({
      query: z.string().optional().describe('可选搜索词'),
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
    description: `返回单个模型的完整参数列表（名称、类型、单位、结构体字段）、返回类型、逐字引文、版次、conclusion 口径与 scopeNote 范围说明。${PARAM_FORMAT_HINT}`,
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
    description: '用原版 Lean 编译的模型（本地 WASM 模块）真实计算给定参数下的输出，同时返回该模型逐字法条原文供引用核对。不执行自然语言，不做主观法律推理。',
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
    title: '结构化核验断案判断 JSON',
    description: '对判断 JSON 做独立核验：① 法条引文与版次（支持中文 lawTitle 或 citation 如《劳动合同法》第十条，命中上游全语料分包，核对条号与版次）；② 模型输出与原版模型真算一致；③ 证据锚点：原文逐字在卷宗中存在且数值参数值在摘录数字中匹配才记 pass，其它原文定位只记 partial（防贴无关原话刷绿）；④ 稳健性：三值参数自动补齐完整三值域才给 pass-exhaustive，数值参数有限点集只记 partial，找到反例记 fail。overall 为 verified / partial / rejected；rejected 时读 feedbackForAgent 自行决定是否重试（验证器不自动重试）。',
    inputSchema: z.object({
      request: z.record(z.string(), z.unknown()).describe('完整 VerifyClaimRequest JSON（format 为 "rule-sandbox-verify"）'),
    }),
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ request }) => {
    try {
      const bridge = await getNodeBridge(engine, REPO_ROOT);
      const corpus = loadCorpusBundle(REPO_ROOT);
      const corpusResolver = loadNodeCorpusResolver(REPO_ROOT);
      const report = await verifyClaim(request, { bridge, corpus, corpusResolver, upstreamCommit: corpus.upstreamCommit });
      return textResult(report);
    } catch (e) {
      return textResult({ ok: false, error: `请求校验失败：${errText(e)}` }, true);
    }
  });

  server.registerTool('legal_verify_answer_text', {
    title: '整段自然语言断案回答核验（防选择性提交）',
    description: '直接传入你准备发给用户的一段完整中文法律/断案回答原文（无需拆成 JSON）。工具自动提取引号/条号引文片段并对照上游全语料逐字核验（附近带《法名》第X条时一并核对法名条号），并启发式列出其余疑似法律结论但未经机器模型核验的句子数与预览。为防止拿少量真引文给整段结论背书，只要还存在未机器核验的结论句，overall 最高只能为 partial（有编造引文则 rejected）。建议最终回复用户前必调一次，并在给用户回复时如实说明哪些句子未机器核验。',
    inputSchema: z.object({
      answerText: z.string().min(1).describe('完整的自然语言回答原文'),
    }),
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ answerText }) => {
    try {
      const bridge = await getNodeBridge(engine, REPO_ROOT);
      const corpus = loadCorpusBundle(REPO_ROOT);
      const corpusResolver = loadNodeCorpusResolver(REPO_ROOT);
      const report = await verifyAgentAnswer(answerText, { bridge, corpus, corpusResolver, upstreamCommit: corpus.upstreamCommit });
      return textResult(report);
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  });

  return server;
}

async function main() {
  const server = createVerifierMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[sizhi-mcp] MCP 核验服务已启动（stdio，本地离线运行）');
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((e) => {
    console.error('[sizhi-mcp] 启动失败：', e);
    process.exit(1);
  });
}
