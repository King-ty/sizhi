// Seven read-only tools and a separate, explicitly confirmed snapshot request.
// Supports stdio (sizhi mcp / direct run) and Streamable HTTP (sizhi serve) via shared server factory.

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { RuntimeOptions, HostResources, BridgeOptions } from './contracts.ts';
import { z } from 'zod';
import { accessFailure, withAccess } from '../adapters/node-network.ts';
import { readReportSchema, reportSession } from './report-session.ts';
import { transientReceipts } from '../lib/selfcheck/proof-progress.ts';
import { projectReport } from '../lib/selfcheck/diagnostic.ts';
import { SelfCheckFailure } from '../lib/selfcheck/failure.ts';
import { buildInfo, currentRelease } from './build-info.ts';
import { sharedLoad } from '../lib/bridge/shared-load.ts';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { strictStdioInput } from './stdio-input.ts';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  listSchema, specSchema, runSchema, selfcheckSchema, searchSchema, gapsSchema, searchInput, gapsInput,
} from './request-schema.ts';
import { catalogDate } from '../adapters/catalog-date.ts';
import { modelPage } from '../lib/app/model-list.ts';
import { runModelUseCase, selfCheckUseCase } from '../lib/app/usecases.ts';
import { requestSnapshot } from './snapshot.ts';
import { createNodeRuntime, PARAM_FORMAT_HINT, REPO_ROOT, resolveNodeResourceSource } from './node-runtime.ts';
import { createSearchGraphRuntime } from './search-graph-runtime.ts';


const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

interface McpOptions extends RuntimeOptions {
  name?: string;
  version?: string;
  engine?: string;
  quiet?: boolean;
  resources?: HostResources;
  getSearchGraphRuntime?: () => Promise<ReturnType<typeof createSearchGraphRuntime>>;
  searchBridgeOpts?: BridgeOptions;
  launchConfirmation?: Parameters<typeof requestSnapshot>[4];
}

function textResult(obj: unknown, isError = false): CallToolResult {
  const payload = typeof obj === 'string' ? obj : JSON.stringify(obj);
  return isError ? { content: [{ type: 'text', text: payload }], isError: true } : { content: [{ type: 'text', text: payload }] };
}

function errText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

export function createVerifierMcpServer(engine = process.env.SIZHI_MODEL_ENGINE || 'wasm', opts: McpOptions = {}) {
  const modelEngine = engine === 'native' ? 'native' : 'wasm';
  const root = opts.root || REPO_ROOT;
  const bridgeOpts = opts.bridgeOpts || {};
  const ensureSearchGraphRt = opts.getSearchGraphRuntime || sharedLoad(() => createSearchGraphRuntime({
    root,
    bridgeOpts: opts.searchBridgeOpts || bridgeOpts, searchIdleMs: opts.searchIdleMs,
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

  const reports = reportSession();
  const receipts = transientReceipts();
  server.server.onclose = () => reports.clear();
  server.registerResource('build-info', 'sizhi://build/info', {
    title: '程序版本与构建统计', mimeType: 'application/json',
  }, (uri) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(buildInfo()) }] }));

  const grantSchema = {
    downloadGrant: z.string().regex(/^[a-f0-9]{64}$/).optional().describe('仅在用户明确同意后原样回传本次缺失资源的授权标识。'),
  };
  function granted(grant: string | undefined, call: () => Promise<CallToolResult>) {
    return withAccess({ grant }, async () => {
      const result = await call();
      const waiting = accessFailure();
      return waiting ? textResult(waiting.toJSON(), true) : result;
    });
  }

  server.registerTool('legal_list_models', {
    title: '列出可算的上游法律模型',
    description: '查询上游 Lean 模型目录。primarySource 说明主条可定位性和下一步，quoteVerbatim 只描述原始引文，两者分开核对。先按定位字段匹配，范围内无直接命中才补查结论。以 matchedFields 区分命中来源，用 nextCall 翻主列表，relatedNextCall 独立翻同条线索，关联项不算直接命中。edition 可指定日期或 all。basic 返回 ID、条号、版次及参数数等定位信息。默认 summary 再给上游结论。前两档仅读目录。full 另取模型引文及来源，只有 sourceStatus=verified 才表示版次与条号也一致。includeUnsupported=true 可查暂不支持项及原因。执行前用 legal_get_model_spec 取得准确参数。',
    inputSchema: listSchema.extend(grantSchema),
    annotations: READ_ONLY_ANNOTATIONS,
  }, ({ downloadGrant, ...args }) => granted(downloadGrant, async () => {
    try {
      const { bridge } = await ensureModels();
      return textResult(await modelPage(bridge, args, catalogDate()));
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  }));

  server.registerTool('legal_get_model_spec', {
    title: '读取模型参数签名与法源详情',
    description: `返回单个模型的完整参数列表（参数位置 index、兼容名 name（p0/p1）、Lean 原名 originalName、原类型 originalType、原名状态 nameStatus、类型 kind、typeLabel/leanType、单位 unit、结构体字段 fields（含字段名）与 Option/List/Tuple 子项）、返回类型 result（含 triField 提示）、quote 与 quoteVerbatim（false 表示模型自带引文非逐字原文，给用户展示原文时应以全语料核对器查到的原文为准），以及上游模型原文说明：conclusion 结论口径、externalFacts/externalFactsArr 需外部认定的事实（数组与拼接文本）、assumptions 建模约定数组、scopeNote 适用范围。理解参数含义时结合这些完整原文、参数类型/单位与字段名判断，不做逐参数片段硬贴。${PARAM_FORMAT_HINT}`,
    inputSchema: specSchema.extend(grantSchema),
    annotations: READ_ONLY_ANNOTATIONS,
  }, ({ downloadGrant, modelId }) => granted(downloadGrant, async () => {
    try {
      const deps = await ensureModels();
      const spec = await deps.bridge.getModelSpec(modelId);
      return textResult({ ...spec, paramFormatHint: PARAM_FORMAT_HINT });
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  }));

  server.registerTool('legal_run_model', {
    title: '原版模型真值计算',
    description: '用原版 Lean 编译模型（本地 WASM 模块）真实计算给定参数下的输出。独立试算未核验锁定法源。若结果非单一三值（如结构体），可在自证 logic 的 var 节点用 extract 指定三值字段。',
    inputSchema: runSchema.extend(grantSchema),
    annotations: READ_ONLY_ANNOTATIONS,
  }, ({ downloadGrant, modelId, args }) => granted(downloadGrant, async () => {
    try {
      const deps = await ensureModels();
      const r = await runModelUseCase(deps, modelId, args);
      let specInfo;
      try {
        const spec = await deps.bridge.getModelSpec(modelId);
        specInfo = { primarySource: spec.primarySource, sourceStatus: spec.sourceStatus, quoteLocation: spec.quoteLocation, edition: spec.edition, lawTitle: spec.lawTitle, article: spec.article, quote: spec.quote, quoteVerbatim: spec.quoteVerbatim, result: spec.result };
      } catch { specInfo = undefined; }
      return textResult({ run: r, spec: specInfo });
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  }));

  server.registerTool('legal_selfcheck', {
    title: '论据自证核验（模型真值 + Lean 公式代入 + 引文/证据核对 + 消元）',
    description: [
      '提交结构化论据包。默认返回确定性摘要，overall 为 pass 或 rejected。reportHash 仅用于复现。续跑后用新 reportId。请用 legal_read_report 和 nextCall 读取待处理项、关键前提和完整证明。要一次取回原格式请传 reportView=full。',
      '硬指标（任一不符即 rejected 打回重写，每项给中文 reason 与精确 help）：① 每条论据原版 Lean 模型真算输出与 expectedResult/expectedConclusion 一致（logic 代入只使用模型实算输出）；② logic 须依赖模型输出，禁止空操作数和脱离模型仍恒定的结论。三值公式由纯 Lean 编译的 evalLogic 代入实算值求值 == conclusion 且不为 undetermined；③ 自动核验每个模型的主法条，能定位时可省略 quotes，依 primarySource.next 核对缺口，缺少同版锁定正文时不能用补充引文代替。提交的每条引文都核验文字、法名、条号与版次；④ 非 undetermined/null 参数的证据摘录在卷宗原文逐字存在（去空白≥6字），数值参数的值出现在摘录数字（含中文数字）中。证据不足的参数显式填 undetermined/null 可豁免原话要求并进入消元。',
      '同一事实可在顶层 variables 用 id、value 或 interval、数值单位 unit 和 evidence 一次声明，args 中用 {"ref":"id"} 引用。不要猜测相同数值是同一事实。数值单位按来源精度声明，仅按已核定的固定比例自动换算，区间内每一个允许值都须无损。区间内单项有多种输出时，使用 expectedResult.possible 声明所有可能输出。',
      '整数参数可显式使用 {"interval":{"unit":"fen","gte":18000,"lte":19000}}，引同一处完整区间原话。可用 gt、gte、lt 或 lte，单边界不补另一端。固定其余输入，全区间须有证明，不能自行取端点当作确定值。',
      '同口径天数或日序须在 evidence[].period 中提供 unit（day 自然日或 workday 工作日）和 basis（计期依据的 materialId 与逐字 excerpt）。实际摘录须写明相应单位。同次核验混用自然日和工作日时，每条可选口径的 period 都须填 periodId。同一期限的标识和口径须一致，独立期限用不同标识。同一时间轴不能混用，不按起止日期推算。可选空值保持 null。固定单位不加 period。',
      '通过后报告 keyFacts.critical 关键前提及其原话。irrelevant 仅表示其余输入不变时单独缺少一项不影响结论。按 joint.alternatives 选择已实算组合，不得合并多个方案的省略项。说明 joint.requireOneOf 与未测范围。unavailable 记录替换后违反模型约束或无法提取三值的情况，不能据此省略事实。',
      '闭环要求：rejected 时按各失败项 help 修正论据/参数/公式/引文后自行决定是否重试（本工具不做自动重试、不调大模型）；pass 后给用户准确法律回答时必须如实说明关键前提及其原话出处，不得隐瞒关键前提打包票，也不得把卷宗原话命中夸大为事实已被法律证明。',
      '上位法核对流程义务：当答复依据包含行政法规、部门规章、地方性规定等非全国人大法律层模型时，先用 legal_search 读取 guidance（明文制定依据优先于场景通用建议）补查相关上位法，并把相关上位法模型与下位法模型放进同一个 legal_selfcheck 论据包自证；确实查不到相关上位法模型或判断本案不适用时可以不纳入，但必须在给用户的最终答复中明确声明「未核验适用上位法」，严禁硬凑模型刷 pass。本工具只对包内论据做四关判定，不自动补入上位法。',
    ].join('\n'),
    inputSchema: selfcheckSchema.extend({ ...grantSchema,
      reportView: z.enum(['summary', 'full']).optional().describe('默认摘要。显式指定旧参数 includeTextDiagnostic 时兼容完整报告。'),
    }),
    annotations: READ_ONLY_ANNOTATIONS,
  }, ({ downloadGrant, request, proveDependence, proofMode, proofResume, reportView, includeTextDiagnostic }, extra) => granted(downloadGrant, async () => {
    try {
      const report = await selfCheckUseCase(runtime.forRequest(ensureDeps, proveDependence,
        { mode: proofMode, resume: proofResume, signal: extra.signal, receipts }), request);
      const full = reportView === 'full' || (!reportView && includeTextDiagnostic !== undefined);
      return textResult(full ? projectReport(report, includeTextDiagnostic ?? true) : reports.remember(report, proofResume));
    } catch (e) {
      if (e instanceof SelfCheckFailure) return textResult(e.toJSON(), true);
      return textResult({ ok: false, error: '自证未完成，请检查运行环境。' }, true);
    }
  }));

  server.registerTool('legal_read_report', {
    title: '读取本会话核验结果',
    description: '原样传入摘要或清单的 nextCall。可按 category、status 查询，或用 itemId 直接读取 detail 或 proof。full 返回完整原报告，compact 为可还原的去重格式。仅限本会话，内存默认保留最近使用的四份，已授权保存的结果可从本机回读。',
    inputSchema: readReportSchema,
    annotations: READ_ONLY_ANNOTATIONS,
  }, input => {
    try { return textResult(reports.read(input)); }
    catch (error) { return textResult({ ok: false, error: errText(error) }, true); }
  });

  server.registerTool('legal_search', {
    title: '法律全文检索（法条正文与模型说明，默认原文精确扫描）',
    description: [
      '在锁定全语料法条正文与上游模型说明中做全文检索，帮助从案情口语/法律概念找到相关法条原文和候选 modelId（再配 legal_get_model_spec 看参数、legal_selfcheck 自证）。',
      '指定法条时先看 location、articleHits 和 modelHits。choose-law 要核对法名，related 和 crossArticleHints 仅为相关线索，不计入直接结果。',
      '省略 engine 时跟随本机设置。SQLite 偏好不可用时回退同版 Scan 并返回 engineFallback。初始 engine="scan"：对锁定原文做内存精确子串扫描，支持中文条号数字归一化（“第四十二条”等价“第42条”）、空格分词 AND、透明打分与命中原因，零安装开箱即用。',
      '单次指定 engine="sqlite-fts5"：使用官方 SQLite FTS5 bm25 索引（需先通过 sizhi search-engine install sqlite 一键安装，或网页一键安装按钮）；未安装或索引版本不匹配时返回明确中文错误（isError=true），请按提示安装或改用 scan，不要反复盲试。',
      '注意：本工具只做文本检索找线索，不判断结论对错，也不改变 legal_selfcheck 的四关与 pass/rejected。',
      '上位法核对提示 guidance（includeGuidance 默认 true，传 false 关闭且响应不含 guidance 键）：按三类给出只读建议——statutory-basis（来源法规在上游行政法规库锁定表中明文登记的制定依据，附第一条原句 clause，可信优先）、scenario（处罚/许可/强制场景通用建议，非明文依据）、non-law-level（命中来源在上游登记为非全国人大法律层级的事实提醒）。',
      '补查与组包义务：guidance 项带 suggestedCall 时，可直接把 suggestedCall（{ query, lawTitle, exactLawTitle: true, scope }）展开再调一次 legal_search 查看目标母法候选条文与模型（本工具不会替你自动多跳检索或自动塞进论据包）。引用行政法规/规章等非全国人大法律层模型作答时，必须把查到的相关上位法模型与下位法模型一并放进同一个 legal_selfcheck 包自证；查不到或认为不适用时可以不纳入，但必须在最终答复中明确声明「未核验适用上位法」，严禁硬凑模型。',
    ].join('\n'),
    inputSchema: searchSchema.extend(grantSchema),
    annotations: READ_ONLY_ANNOTATIONS,
  }, ({ downloadGrant, ...input }) => granted(downloadGrant, async () => {
    try {
      const { request, engine } = searchInput(input);
      const rt = await ensureSearchGraphRt();
      const res = await rt.runSearch(request, engine);
      return textResult({ ok: true, ...res });
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  }));

  server.registerTool('legal_check_gaps', {
    title: '关系图查漏（检查论据包是否遗漏上游显式支撑条文/相关条文模型）',
    description: [
      '给定一组已选 modelIds（或含 claims[].modelId 的草稿论据包 bundle），基于上游 Reading.supporting 显式支撑关系、模型说明条文提及与法条引用图检查可能遗漏的关联条文并给出候选补充模型。',
      '默认 strict=false：只返回关联缺漏提示报告（advisory），strictOk 返回 null 表示未作严格判定，不判失败。',
      'strict=true 时也只把「作者显式 supporting（model-supporting 边）且目标已映射到锁定语料法条节点」的未覆盖关联计入 strictGapCount，目录中不存在的 ID 列在 invalidModelIds，complete=false 时有效模型继续检查且严格模式 strictOk=false，只有 complete=true 且 strictGapCount=0 才严格通过；法条引用与说明提及即使 strict 也只提示。',
      '诚实边界：图关系只覆盖已知文本/法源关联，strictOk=true 或 strictGapCount=0 均不代表法律要件无遗漏，最终论据仍须通过 legal_selfcheck 四关核验。',
    ].join('\n'),
    inputSchema: gapsSchema.extend(grantSchema),
    annotations: READ_ONLY_ANNOTATIONS,
  }, ({ downloadGrant, ...input }) => granted(downloadGrant, async () => {
    try {
      const request = gapsInput(input);
      const rt = await ensureSearchGraphRt();
      const res = await rt.runCheckGaps(request);
      return textResult(res);
    } catch (e) {
      return textResult({ ok: false, error: errText(e) }, true);
    }
  }));

  // This tool is intentionally separate from the six read-only tools. There
  // is no agent-visible capability to choose the contents, path or password.
  server.registerTool('legal_request_snapshot', {
    title: '请求用户在本机保存一次核验',
    description: '仅在用户明确要求保存该次核验时调用。用户在本机确认范围、保存位置和加密。不接收密码或路径。拒绝、超时或无本机界面时停止，禁止自动重试。',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: z.strictObject({
      userRequested: z.literal(true).describe('用户已明确要求保存这次核验'),
      request: selfcheckSchema.shape.request,
      reportHash: z.string().regex(/^[a-f0-9]{64}$/).describe('本次 legal_selfcheck 返回的原报告指纹'),
    }),
  }, async ({ request, reportHash }, extra) => {
    try {
      const source = opts.resources || resolveNodeResourceSource(root, bridgeOpts);
      return textResult(await requestSnapshot(source, request, reportHash, extra.signal, opts.launchConfirmation));
    } catch {
      return textResult({ ok: false, message: '无法发起保存请求，请核对论据包与本地环境。' }, true);
    }
  });

  return server;
}

export async function startStdioMcp(opts: McpOptions = {}) {
  const server = createVerifierMcpServer(opts.engine || process.env.SIZHI_MODEL_ENGINE || 'wasm', opts);
  const input = strictStdioInput(message => {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message } }) + '\n');
  });
  const transport = new StdioServerTransport(input);
  await server.connect(transport);
  const close = transport.onclose;
  transport.onclose = () => {
    process.stdin.unpipe(input);
    input.destroy();
    close?.();
  };
  process.stdin.pipe(input);
  if (!opts.quiet) console.error('[sizhi-mcp] 论据自证 MCP 服务已启动（stdio，本地离线运行）');
  return { server, transport };
}
