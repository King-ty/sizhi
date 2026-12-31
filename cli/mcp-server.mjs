#!/usr/bin/env node
// MCP server exposing upstream model lookup/execution, selfcheck, fulltext search and graph gap check tools (6 read-only tools).
// Supports stdio (sizhi mcp / direct run) and Streamable HTTP (sizhi serve) via shared server factory.

import { z } from 'zod';
import { accessFailure, withAccess } from '../adapters/node-network.ts';
import { SelfCheckFailure } from '../lib/selfcheck/failure.ts';
import { buildInfo, currentRelease } from './build-info.mjs';
import path from 'node:path';
import { sharedLoad } from '../lib/bridge/shared-load.ts';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  listSchema, specSchema, runSchema, selfcheckSchema, searchSchema, gapsSchema, searchInput, gapsInput,
} from '../adapters/request-schema.ts';
import { runModelUseCase, selfCheckUseCase } from '../lib/app/usecases.ts';
import { createNodeRuntime, PARAM_FORMAT_HINT, REPO_ROOT } from './node-runtime.mjs';
import { createSearchGraphRuntime } from './search-graph-runtime.mjs';

const IS_BUNDLED = Boolean(globalThis.__SIZHI_BUNDLED__);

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

export function createVerifierMcpServer(engine = process.env.SIZHI_MODEL_ENGINE || 'wasm', opts = {}) {
  const modelEngine = engine === 'native' ? 'native' : 'wasm';
  const root = opts.root || REPO_ROOT;
  const bridgeOpts = opts.bridgeOpts || {};
  const ensureSearchGraphRt = opts.getSearchGraphRuntime || sharedLoad(() => createSearchGraphRuntime({
    root,
    bridgeOpts: opts.searchBridgeOpts || bridgeOpts,
    installDir: opts.installDir,
    resources: opts.resources,
  }));
  const runtime = createNodeRuntime(modelEngine, root, opts.resources ? { ...bridgeOpts, resources: opts.resources } : bridgeOpts);
  const ensureDeps = opts.getDeps || runtime.getDeps;
  const ensureModels = opts.getModels || opts.getDeps || runtime.getModels;

  const server = new McpServer({
    name: opts.name || 'sizhi-legal-verifier',
    version: globalThis.__SIZHI_VERSION__ || opts.version || currentRelease.applicationVersion,
  });

  server.registerResource('build-info', 'sizhi://build/info', {
    title: '程序版本与构建统计', mimeType: 'application/json',
  }, (uri) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(buildInfo()) }] }));

  const register = (name, config, call) => {
    const inputSchema = config.inputSchema.extend({
      downloadGrant: z.string().regex(/^[a-f0-9]{64}$/).optional().describe('仅在用户明确同意后原样回传本次缺失资源的授权标识。'),
    });
    server.registerTool(name, { ...config, inputSchema }, ({ downloadGrant, ...args }) =>
      withAccess({ grant: downloadGrant }, async () => {
        const result = await call(args);
        const waiting = accessFailure();
        return waiting ? textResult(waiting.toJSON(), true) : result;
      }));
  };

  register('legal_list_models', {
    title: '列出可算的上游法律模型',
    description: '列出已接入并可在本地用原版 Lean WASM 真算的上游 LegalModel 模型（默认只列可算项，含模型 ID、法律名称、条号、版次、原文、quoteVerbatim 是否逐字、sourceStatus 出处状态和 quoteLocation 实际命中位置，只有 verified 表示版次与条号也一致）。查不到时可设 includeUnsupported=true 搜索全库目录（含类型暂不支持或样本未通过的项及 skipReason）。凡需模型自证，先调它或 legal_get_model_spec 获取准确 modelId 与参数类型，不要凭记忆猜 modelId。',
    inputSchema: listSchema,
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ query, limit, includeUnsupported }) => {
    try {
      const deps = await ensureModels();
      const all = await deps.bridge.listModels({ text: query, includeUnsupported: Boolean(includeUnsupported) });
      const cap = limit || 50;
      const slice = all.slice(0, cap);
      const items = await Promise.all(slice.map(async (m) => {
        let spec = null;
        try { spec = await deps.bridge.getModelSpec(m.id); } catch { spec = null; }
        return {
          id: m.id,
          lawId: m.lawId,
          lawTitle: m.lawTitle,
          article: m.article,
          paragraph: m.paragraph,
          edition: m.edition,
          supported: m.supported,
          ...(m.skipReason ? { skipReason: m.skipReason } : {}),
          quoteVerbatim: Boolean(m.quoteVerbatim),
          sourceStatus: spec?.sourceStatus ?? m.sourceStatus ?? 'unverified',
          quoteLocation: spec?.quoteLocation ?? m.quoteLocation,
          quoteSourceFile: spec?.quoteSourceFile,
          quoteFileSha256: spec?.quoteFileSha256,
          paramCount: m.paramCount,
          precomputeMode: spec?.precomputeMode || m.precomputeMode || (m.supported ? 'sample' : 'unsupported'),
          conclusion: spec?.conclusion || '',
          quote: spec?.quote || '',
        };
      }));
      return textResult({ total: all.length, returned: items.length, models: items });
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  });

  register('legal_get_model_spec', {
    title: '读取模型参数签名与法源详情',
    description: `返回单个模型的完整参数列表（参数位置 index、兼容名 name（p0/p1）、Lean 原名 originalName、原类型 originalType、原名状态 nameStatus、类型 kind、typeLabel/leanType、单位 unit、结构体字段 fields（含字段名）与 Option/List/Tuple 子项）、返回类型 result（含 triField 提示）、quote 与 quoteVerbatim（false 表示模型自带引文非逐字原文，给用户展示原文时应以全语料核对器查到的原文为准），以及上游模型原文说明：conclusion 结论口径、externalFacts/externalFactsArr 需外部认定的事实（数组与拼接文本）、assumptions 建模约定数组、scopeNote 适用范围。理解参数含义时结合这些完整原文、参数类型/单位与字段名判断，不做逐参数片段硬贴。${PARAM_FORMAT_HINT}`,
    inputSchema: specSchema,
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ modelId }) => {
    try {
      const deps = await ensureModels();
      const spec = await deps.bridge.getModelSpec(modelId);
      return textResult({ ...spec, paramFormatHint: PARAM_FORMAT_HINT });
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  });

  register('legal_run_model', {
    title: '原版模型真值计算',
    description: '用原版 Lean 编译模型（本地 WASM 模块）真实计算给定参数下的输出。独立试算未核验锁定法源。若结果非单一三值（如结构体），可在自证 logic 的 var 节点用 extract 指定三值字段。',
    inputSchema: runSchema,
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ modelId, args }) => {
    try {
      const deps = await ensureModels();
      const r = await runModelUseCase(deps, modelId, args);
      let specInfo;
      try {
        const spec = await deps.bridge.getModelSpec(modelId);
        specInfo = { sourceStatus: spec.sourceStatus, quoteLocation: spec.quoteLocation, edition: spec.edition, lawTitle: spec.lawTitle, article: spec.article, quote: spec.quote, quoteVerbatim: spec.quoteVerbatim, result: spec.result };
      } catch { specInfo = undefined; }
      return textResult({ run: r, spec: specInfo });
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  });

  register('legal_selfcheck', {
    title: '论据自证核验（模型真值 + Lean 公式代入 + 引文/证据核对 + 消元）',
    description: [
      '提交结构化论据包自证你的法律结论，返回机器可读 JSON 报告（overall 只有 "pass" 或 "rejected" 两态，无 partial）与预排版 textDiagnostic（也可直接展示给用户），并附 reportHash 与 reproducibility 复现信息（用于核对同版本同输入实算一致，不证明法律解释正确）。',
      '硬指标（任一不符即 rejected 打回重写，每项给中文 reason 与精确 help）：① 每条论据原版 Lean 模型真算输出与 expectedResult/expectedConclusion 一致（logic 代入只使用模型实算输出）；② logic 须依赖模型输出，禁止空操作数和脱离模型仍恒定的结论。三值公式由纯 Lean 编译的 evalLogic 代入实算值求值 == conclusion 且不为 undetermined；③ 自动核验每个模型的主法条，能定位时可省略 quotes，无法定位时须补充对应原文。提交的每条引文都核验文字、法名、条号与版次；④ 非 undetermined/null 参数的证据摘录在卷宗原文逐字存在（去空白≥6字），数值参数的值出现在摘录数字（含中文数字）中。证据不足的参数显式填 undetermined/null 可豁免原话要求并进入消元。',
      '通过后报告 keyFacts.critical 关键前提及其原话。irrelevant 仅表示其余输入不变时单独缺少一项不影响结论。按 joint.alternatives 选择已实算组合，不得合并多个方案的省略项。说明 joint.requireOneOf 与未测范围。',
      '闭环要求：rejected 时按各失败项 help 修正论据/参数/公式/引文后自行决定是否重试（本工具不做自动重试、不调大模型）；pass 后给用户准确法律回答时必须如实说明关键前提及其原话出处，不得隐瞒关键前提打包票，也不得把卷宗原话命中夸大为事实已被法律证明。',
      '上位法核对流程义务：当答复依据包含行政法规、部门规章、地方性规定等非全国人大法律层模型时，先用 legal_search 读取 guidance（明文制定依据优先于场景通用建议）补查相关上位法，并把相关上位法模型与下位法模型放进同一个 legal_selfcheck 论据包自证；确实查不到相关上位法模型或判断本案不适用时可以不纳入，但必须在给用户的最终答复中明确声明「未核验适用上位法」，严禁硬凑模型刷 pass。本工具只对包内论据做四关判定，不自动补入上位法。',
    ].join('\n'),
    inputSchema: selfcheckSchema,
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ request }) => {
    try {
      const report = await selfCheckUseCase(ensureDeps, request);
      return textResult(report);
    } catch (e) {
      if (e instanceof SelfCheckFailure) return textResult(e.toJSON(), true);
      return textResult({ ok: false, error: '自证未完成，请检查运行环境。' }, true);
    }
  });

  register('legal_search', {
    title: '法律全文检索（法条正文与模型说明，默认原文精确扫描）',
    description: [
      '在锁定全语料法条正文与上游模型说明中做全文检索，帮助从案情口语/法律概念找到相关法条原文和候选 modelId（再配 legal_get_model_spec 看参数、legal_selfcheck 自证）。',
      '默认 engine="scan"：对锁定原文做内存精确子串扫描，支持中文条号数字归一化（“第四十二条”等价“第42条”）、空格分词 AND、透明打分与命中原因，零安装开箱即用。',
      '可选 engine="sqlite-fts5"：使用官方 SQLite FTS5 bm25 索引（需先通过 sizhi search-engine install sqlite 一键安装，或网页一键安装按钮）；未安装或索引版本不匹配时返回明确中文错误（isError=true），请按提示安装或改用 scan，不要反复盲试。',
      '注意：本工具只做文本检索找线索，不判断结论对错，也不改变 legal_selfcheck 的四关与 pass/rejected。',
      '上位法核对提示 guidance（includeGuidance 默认 true，传 false 关闭且响应不含 guidance 键）：按三类给出只读建议——statutory-basis（来源法规在上游行政法规库锁定表中明文登记的制定依据，附第一条原句 clause，可信优先）、scenario（处罚/许可/强制场景通用建议，非明文依据）、non-law-level（命中来源在上游登记为非全国人大法律层级的事实提醒）。',
      '补查与组包义务：guidance 项带 suggestedCall 时，可直接把 suggestedCall（{ query, lawTitle, exactLawTitle: true, scope }）展开再调一次 legal_search 查看目标母法候选条文与模型（本工具不会替你自动多跳检索或自动塞进论据包）。引用行政法规/规章等非全国人大法律层模型作答时，必须把查到的相关上位法模型与下位法模型一并放进同一个 legal_selfcheck 包自证；查不到或认为不适用时可以不纳入，但必须在最终答复中明确声明「未核验适用上位法」，严禁硬凑模型。',
    ].join('\n'),
    inputSchema: searchSchema,
    annotations: READ_ONLY_ANNOTATIONS,
  }, async (input) => {
    try {
      const { request, engine } = searchInput(input);
      const rt = await ensureSearchGraphRt();
      const res = await rt.runSearch(request, engine);
      return textResult({ ok: true, ...res });
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  });

  register('legal_check_gaps', {
    title: '关系图查漏（检查论据包是否遗漏上游显式支撑条文/相关条文模型）',
    description: [
      '给定一组已选 modelIds（或含 claims[].modelId 的草稿论据包 bundle），基于上游 Reading.supporting 显式支撑关系、模型说明条文提及与法条引用图检查可能遗漏的关联条文并给出候选补充模型。',
      '默认 strict=false：只返回关联缺漏提示报告（advisory），strictOk 返回 null 表示未作严格判定，不判失败。',
      'strict=true 时也只把「作者显式 supporting（model-supporting 边）且目标已映射到锁定语料法条节点」的未覆盖关联计入 strictGapCount，目录中不存在的 ID 列在 invalidModelIds，complete=false 时有效模型继续检查且严格模式 strictOk=false，只有 complete=true 且 strictGapCount=0 才严格通过；法条引用与说明提及即使 strict 也只提示。',
      '诚实边界：图关系只覆盖已知文本/法源关联，strictOk=true 或 strictGapCount=0 均不代表法律要件无遗漏，最终论据仍须通过 legal_selfcheck 四关核验。',
    ].join('\n'),
    inputSchema: gapsSchema,
    annotations: READ_ONLY_ANNOTATIONS,
  }, async (input) => {
    try {
      const request = gapsInput(input);
      const rt = await ensureSearchGraphRt();
      const res = await rt.runCheckGaps(request);
      return textResult(res);
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  });

  return server;
}

export async function startStdioMcp(opts = {}) {
  const server = createVerifierMcpServer(opts.engine || process.env.SIZHI_MODEL_ENGINE || 'wasm', opts);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  if (!opts.quiet) console.error('[sizhi-mcp] 论据自证 MCP 服务已启动（stdio，本地离线运行）');
  return { server, transport };
}

if (!IS_BUNDLED && process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  startStdioMcp().catch((e) => {
    console.error('[sizhi-mcp] 启动失败：', e);
    process.exit(1);
  });
}
