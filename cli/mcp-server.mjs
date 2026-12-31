#!/usr/bin/env node
// MCP server exposing upstream model lookup/execution, selfcheck, fulltext search and graph gap check tools (6 read-only tools).
// Supports stdio (sizhi mcp / direct run) and Streamable HTTP (sizhi serve) via shared server factory.

import { SelfCheckFailure } from '../lib/selfcheck/failure.ts';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { selfCheckUseCase } from '../lib/app/usecases.ts';
import { getNodeRuntimeDeps, PARAM_FORMAT_HINT, REPO_ROOT } from './node-runtime.mjs';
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
  let cachedSearchGraphRtPromise = null;
  const ensureSearchGraphRt = () => {
    if (opts.getSearchGraphRuntime) return Promise.resolve(opts.getSearchGraphRuntime());
    if (!cachedSearchGraphRtPromise) {
      try {
        cachedSearchGraphRtPromise = Promise.resolve(createSearchGraphRuntime({
          root,
          bridgeOpts: opts.searchBridgeOpts || bridgeOpts,
          ...(opts.installDir ? { installDir: opts.installDir } : {}),
          ...(opts.resources ? { resources: opts.resources } : {}),
        }));
      } catch (e) {
        cachedSearchGraphRtPromise = Promise.reject(e);
        cachedSearchGraphRtPromise.catch(() => { cachedSearchGraphRtPromise = null; });
      }
    }
    return cachedSearchGraphRtPromise;
  };
  let cachedDepsPromise = null;
  const ensureDeps = () => {
    if (opts.getDeps) return opts.getDeps();
    if (!cachedDepsPromise) cachedDepsPromise = getNodeRuntimeDeps(modelEngine, root, bridgeOpts);
    return cachedDepsPromise;
  };

  const server = new McpServer({
    name: opts.name || 'sizhi-legal-verifier',
    version: globalThis.__SIZHI_VERSION__ || opts.version || '0.3.0',
  });

  server.registerTool('legal_list_models', {
    title: '列出可算的上游法律模型',
    description: '列出已接入并可在本地用原版 Lean WASM 真算的上游 LegalModel 模型（默认只列可算项，含模型 ID、法律名称、条号、版次、原文及 quoteVerbatim 是否逐字）。查不到时可设 includeUnsupported=true 搜索全库目录（含类型暂不支持或样本未通过的项及 skipReason）。凡需模型自证，先调它或 legal_get_model_spec 获取准确 modelId 与参数类型，不要凭记忆猜 modelId。',
    inputSchema: z.object({
      query: z.string().optional().describe('可选搜索词（法名、条号或模型名）'),
      limit: z.number().int().min(1).max(200).optional().describe('最多返回条数，默认 50'),
      includeUnsupported: z.boolean().optional().describe('是否同时返回暂不可算的全库目录模型，默认 false'),
    }),
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ query, limit, includeUnsupported }) => {
    try {
      const deps = await ensureDeps();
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

  server.registerTool('legal_get_model_spec', {
    title: '读取模型参数签名与法源详情',
    description: `返回单个模型的完整参数列表（参数位置 index、name（通常为 p0/p1）、类型 kind、typeLabel/leanType、单位 unit、结构体字段 fields（含字段名）与 Option/List/Tuple 子项）、返回类型 result（含 triField 提示）、quote 与 quoteVerbatim（false 表示模型自带引文非逐字原文，给用户展示原文时应以全语料核对器查到的原文为准），以及上游模型原文说明：conclusion 结论口径、externalFacts/externalFactsArr 需外部认定的事实（数组与拼接文本）、assumptions 建模约定数组、scopeNote 适用范围。理解参数含义时结合这些完整原文、参数类型/单位与字段名判断，不做逐参数片段硬贴。${PARAM_FORMAT_HINT}`,
    inputSchema: z.object({ modelId: z.string().describe('模型完整 ID，来自 legal_list_models') }),
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ modelId }) => {
    try {
      const deps = await ensureDeps();
      const spec = await deps.bridge.getModelSpec(modelId);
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
      const deps = await ensureDeps();
      const r = await deps.bridge.run(modelId, args);
      let specInfo;
      try {
        const spec = await deps.bridge.getModelSpec(modelId);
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
      '提交结构化论据包自证你的法律结论，返回机器可读 JSON 报告（overall 只有 "pass" 或 "rejected" 两态，无 partial）与预排版 textDiagnostic（也可直接展示给用户），并附 reportHash 与 reproducibility 复现信息（用于核对同版本同输入实算一致，不证明法律解释正确）。',
      '硬指标（任一不符即 rejected 打回重写，每项给中文 reason 与精确 help）：① 每条论据原版 Lean 模型真算输出与 expectedResult/expectedConclusion 一致（logic 代入只使用模型实算输出）；② logic 三值公式由纯 Lean 编译的 evalLogic 代入实算值求值 == conclusion 且不为 undetermined；③ quotes 法条引文逐字命中锁定全语料（中文 citation 或 lawTitle+article，核对条号与版次）；④ 非 undetermined/null 参数的证据摘录在卷宗原文逐字存在（去空白≥6字），数值参数的值出现在摘录数字（含中文数字）中。证据不足的参数显式填 undetermined/null 可豁免原话要求并进入消元。',
      '全部通过后自动消元：把每个可标未知的参数逐个改为未知重跑原版模型与公式，把参数分为 keyFacts.irrelevant（无需核对，改未知后结论不变）与 keyFacts.critical（关键前提，改未知后结论变化，附原话 excerpt 与 materialId）。',
      '闭环要求：rejected 时按各失败项 help 修正论据/参数/公式/引文后自行决定是否重试（本工具不做自动重试、不调大模型）；pass 后给用户准确法律回答时必须如实说明关键前提及其原话出处，不得隐瞒关键前提打包票，也不得把卷宗原话命中夸大为事实已被法律证明。',
      '上位法核对流程义务：当答复依据包含行政法规、部门规章、地方性规定等非全国人大法律层模型时，先用 legal_search 读取 guidance（明文制定依据优先于场景通用建议）补查相关上位法，并把相关上位法模型与下位法模型放进同一个 legal_selfcheck 论据包自证；确实查不到相关上位法模型或判断本案不适用时可以不纳入，但必须在给用户的最终答复中明确声明「未核验适用上位法」，严禁硬凑模型刷 pass。本工具只对包内论据做四关判定，不自动补入上位法。',
    ].join('\n'),
    inputSchema: z.object({
      request: z.record(z.string(), z.unknown()).describe('论据包 JSON：{ conclusion: "established"|"negated", claims: [{ id, modelId, args, expectedResult?/expectedConclusion?, extract?, evidence?: [{argIndex, excerpt, materialId?}] }], logic: {...}, quotes: [...], caseMaterials: [{id, text}] }'),
    }),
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

  server.registerTool('legal_search', {
    title: '法律全文检索（法条正文与模型说明，默认原文精确扫描）',
    description: [
      '在锁定全语料法条正文与上游模型说明中做全文检索，帮助从案情口语/法律概念找到相关法条原文和候选 modelId（再配 legal_get_model_spec 看参数、legal_selfcheck 自证）。',
      '默认 engine="scan"：对锁定原文做内存精确子串扫描，支持中文条号数字归一化（“第四十二条”等价“第42条”）、空格分词 AND、透明打分与命中原因，零安装开箱即用。',
      '可选 engine="sqlite-fts5"：使用官方 SQLite FTS5 bm25 索引（需先通过 sizhi search-engine install sqlite 一键安装，或网页一键安装按钮）；未安装或索引版本不匹配时返回明确中文错误（isError=true），请按提示安装或改用 scan，不要反复盲试。',
      '注意：本工具只做文本检索找线索，不判断结论对错，也不改变 legal_selfcheck 的四关与 pass/rejected。',
      '上位法核对提示 guidance（includeGuidance 默认 true，传 false 关闭且响应不含 guidance 键）：按三类给出只读建议——statutory-basis（来源法规在上游行政法规库锁定表中明文登记的制定依据，附第一条原句 clause，可信优先）、scenario（处罚/许可/强制场景通用建议，非明文依据）、non-law-level（命中来源在上游登记为非全国人大法律层级的事实提醒）。',
      '补查与组包义务：guidance 项带 suggestedCall 时，可直接把 suggestedCall（{ query, lawTitle, exactLawTitle: true, scope }）展开再调一次 legal_search 查看目标母法候选条文与模型（本工具不会替你自动多跳检索或自动塞进论据包）。引用行政法规/规章等非全国人大法律层模型作答时，必须把查到的相关上位法模型与下位法模型一并放进同一个 legal_selfcheck 包自证；查不到或认为不适用时可以不纳入，但必须在最终答复中明确声明「未核验适用上位法」，严禁硬凑模型。',
    ].join('\n'),
    inputSchema: z.object({
      query: z.string().describe('检索关键词（必填非空；空格分隔多个词表示同时命中；支持“第42条”或“第四十二条”）'),
      scope: z.enum(['all', 'models', 'articles']).optional().describe('检索范围：all 全部（默认）、models 仅模型说明、articles 仅法条正文'),
      engine: z.enum(['scan', 'sqlite-fts5']).optional().describe('检索引擎：scan 默认原文精确扫描；sqlite-fts5 可选 BM25 索引（需先一键安装）'),
      lawTitle: z.string().optional().describe('可选限定法律名称子串（如“劳动合同法”）'),
      exactLawTitle: z.boolean().optional().describe('为 true 时 lawTitle 按规范化全称精确匹配（不混入实施条例等子串，须同时传非空 lawTitle）；默认 false 子串匹配'),
      includeGuidance: z.boolean().optional().describe('是否返回上位法核对提示 guidance（默认 true；传 false 时响应不含 guidance 字段，不影响检索命中与统计）'),
      limit: z.number().int().min(1).max(200).optional().describe('每类最多返回条数，默认 20，最大 200'),
      offset: z.number().int().min(0).optional().describe('跳过前 N 条结果用于翻页，默认 0'),
    }),
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ query, scope, engine, lawTitle, limit, offset, includeGuidance, exactLawTitle }) => {
    try {
      if (typeof query !== 'string' || !query.trim()) throw new Error('搜索关键词不能为空（query 须为非空字符串）');
      const rt = await ensureSearchGraphRt();
      const res = await rt.runSearch({
        query,
        scope: scope || 'all',
        ...(lawTitle ? { lawTitle } : {}),
        ...(exactLawTitle !== undefined ? { exactLawTitle } : {}),
        ...(includeGuidance !== undefined ? { includeGuidance } : {}),
        limit: limit || 20,
        offset: offset || 0,
      }, engine || 'scan');
      return textResult({ ok: true, ...res });
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  });

  server.registerTool('legal_check_gaps', {
    title: '关系图查漏（检查论据包是否遗漏上游显式支撑条文/相关条文模型）',
    description: [
      '给定一组已选 modelIds（或含 claims[].modelId 的草稿论据包 bundle），基于上游 Reading.supporting 显式支撑关系、模型说明条文提及与法条引用图检查可能遗漏的关联条文并给出候选补充模型。',
      '默认 strict=false：只返回关联缺漏提示报告（advisory），strictOk 返回 null 表示未作严格判定，不判失败。',
      'strict=true 时也只把「作者显式 supporting（model-supporting 边）且目标已映射到锁定语料法条节点」的未覆盖关联计入 strictGapCount，目录中不存在的 ID 列在 invalidModelIds，complete=false 时有效模型继续检查且严格模式 strictOk=false，只有 complete=true 且 strictGapCount=0 才严格通过；法条引用与说明提及即使 strict 也只提示。',
      '诚实边界：图关系只覆盖已知文本/法源关联，strictOk=true 或 strictGapCount=0 均不代表法律要件无遗漏，最终论据仍须通过 legal_selfcheck 四关核验。',
    ].join('\n'),
    inputSchema: z.object({
      modelIds: z.array(z.string()).optional().describe('已选模型 ID 数组（与 bundle.claims[].modelId 合并去重，单次最多 200 个）'),
      bundle: z.record(z.string(), z.unknown()).optional().describe('可选草稿论据包 JSON，自动提取其中 claims[].modelId'),
      strict: z.boolean().optional().describe('是否启用严格口径判定，默认 false（仅提示）'),
      maxDepth: z.number().int().min(1).max(3).optional().describe('法条引用关系提示的最大跳数，默认 1'),
      limit: z.number().int().min(1).max(200).optional().describe('最多返回缺口条数，默认 30（strictGapCount/totalGaps 始终按未截断全量计算）'),
      perGapModelLimit: z.number().int().min(1).max(20).optional().describe('每个缺口最多列出候选补充模型数，默认 5'),
    }),
    annotations: READ_ONLY_ANNOTATIONS,
  }, async ({ modelIds, bundle, strict, maxDepth, limit, perGapModelLimit }) => {
    try {
      const merged = new Set((Array.isArray(modelIds) ? modelIds : []).filter((x) => typeof x === 'string' && x.trim()));
      if (bundle && typeof bundle === 'object' && Array.isArray(bundle.claims)) {
        for (const c of bundle.claims) {
          if (c && typeof c === 'object' && typeof c.modelId === 'string' && c.modelId.trim()) merged.add(c.modelId.trim());
        }
      }
      if (merged.size === 0) throw new Error('请提供非空 modelIds 或包含 claims[].modelId 的 bundle 参数');
      if (merged.size > 200) throw new Error(`单次查漏模型数量过多（${merged.size} > 200），请分批提交`);
      const rt = await ensureSearchGraphRt();
      const res = await rt.runCheckGaps({
        modelIds: [...merged],
        strict: Boolean(strict),
        maxDepth: maxDepth || 1,
        limit: limit || 30,
        perGapModelLimit: perGapModelLimit || 5,
      });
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
