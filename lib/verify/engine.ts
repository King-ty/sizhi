import { canonicalKey } from '../bridge/json-key.ts';
import type { JsonValue, ModelBridge } from '../bridge/types.ts';
import { defaultExtractForSpec, extractModelConclusion, type ResultExtract } from '../collide/mapping.ts';
import type { Tri } from '../ir/types.ts';
import type { CorpusPackResolver } from './citation.ts';
import { extractNumbersFromText } from './numbers.ts';
import { runQuoteChecks } from './quote-check.ts';
import { normWs } from './text.ts';
import type {
  CaseMaterial,
  CorpusBundle,
  EvidenceReportItem,
  ModelClaimInput,
  ModelReportItem,
  QuoteInput,
  RobustnessInput,
  RobustnessReportItem,
  RobustnessVary,
  TemporalWarning,
  VerifyClaimRequest,
  VerifyReport,
} from './types.ts';

const MIN_EXCERPT_NORM_LEN = 6;
const DEFAULT_MAX_COMBOS = 2000;
const HARD_MAX_COMBOS = 20000;

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isTriStr(v: unknown): v is Tri {
  return v === 'established' || v === 'negated' || v === 'undetermined';
}

function parseResultExtract(v: unknown): ResultExtract | undefined {
  if (v === undefined) return undefined;
  if (!isObj(v)) throw new Error('resultExtract 必须是对象');
  if (v.kind === 'direct') return { kind: 'direct' };
  if (v.kind === 'index' && Number.isInteger(v.index) && (v.index as number) >= 0) return { kind: 'index', index: v.index as number };
  if (v.kind === 'field' && typeof v.field === 'string' && v.field.length > 0) return { kind: 'field', field: v.field };
  throw new Error('resultExtract 格式不合法（支持 direct / {kind:"index",index} / {kind:"field",field}）');
}

function normalizeCaseDate(raw: string): string {
  const t = raw.trim();
  if (/^\d{8}$/.test(t)) return `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  throw new Error(`caseDate 格式须为 YYYY-MM-DD 或 YYYYMMDD：${raw}`);
}

export function validateVerifyRequest(raw: unknown): VerifyClaimRequest {
  if (!isObj(raw)) throw new Error('核验请求必须是 JSON 对象');
  if (raw.format !== 'rule-sandbox-verify') {
    throw new Error('请求 format 必须为 "rule-sandbox-verify"');
  }
  const out: VerifyClaimRequest = { format: 'rule-sandbox-verify', version: 1 };

  if (raw.caseDate !== undefined) {
    if (typeof raw.caseDate !== 'string') throw new Error('caseDate 必须是字符串');
    normalizeCaseDate(raw.caseDate);
    out.caseDate = raw.caseDate;
  }

  if (raw.caseMaterials !== undefined) {
    if (!Array.isArray(raw.caseMaterials)) throw new Error('caseMaterials 必须是数组');
    out.caseMaterials = raw.caseMaterials.map((m, i): CaseMaterial => {
      if (!isObj(m) || typeof m.id !== 'string' || typeof m.text !== 'string') {
        throw new Error(`caseMaterials[${i}] 必须含字符串 id 与 text`);
      }
      return { id: m.id, title: typeof m.title === 'string' ? m.title : undefined, text: m.text };
    });
  }

  if (raw.quotes !== undefined) {
    if (!Array.isArray(raw.quotes)) throw new Error('quotes 必须是数组');
    out.quotes = raw.quotes.map((q, i): QuoteInput => {
      if (!isObj(q) || typeof q.text !== 'string' || q.text.trim() === '') {
        throw new Error(`quotes[${i}].text 必须是非空字符串`);
      }
      return {
        text: q.text,
        lawId: typeof q.lawId === 'string' ? q.lawId : undefined,
        lawTitle: typeof q.lawTitle === 'string' ? q.lawTitle : undefined,
        citation: typeof q.citation === 'string' ? q.citation : undefined,
        article: typeof q.article === 'string' || typeof q.article === 'number' ? String(q.article) : undefined,
        edition: typeof q.edition === 'string' ? q.edition : undefined,
      };
    });
  }

  if (raw.claims !== undefined) {
    if (!Array.isArray(raw.claims)) throw new Error('claims 必须是数组');
    out.claims = raw.claims.map((c, i): ModelClaimInput => {
      if (!isObj(c) || typeof c.modelId !== 'string' || !Array.isArray(c.args)) {
        throw new Error(`claims[${i}] 必须含字符串 modelId 与数组 args`);
      }
      const item: ModelClaimInput = { modelId: c.modelId, args: c.args as JsonValue[] };
      if (c.expectedResult !== undefined) item.expectedResult = c.expectedResult as JsonValue;
      if (c.expectedConclusion !== undefined) {
        if (!isTriStr(c.expectedConclusion)) throw new Error(`claims[${i}].expectedConclusion 必须是三值字符串`);
        item.expectedConclusion = c.expectedConclusion;
      }
      const extract = parseResultExtract(c.resultExtract);
      if (extract) item.resultExtract = extract;

      if (c.evidence !== undefined) {
        if (!Array.isArray(c.evidence)) throw new Error(`claims[${i}].evidence 必须是数组`);
        item.evidence = c.evidence.map((e, j) => {
          if (!isObj(e) || !Number.isInteger(e.argIndex) || typeof e.excerpt !== 'string') {
            throw new Error(`claims[${i}].evidence[${j}] 须含整数 argIndex 与字符串 excerpt`);
          }
          const idx = e.argIndex as number;
          if (idx < 0 || idx >= item.args.length) {
            throw new Error(`claims[${i}].evidence[${j}].argIndex=${idx} 超出 args 范围`);
          }
          return {
            argIndex: idx,
            excerpt: e.excerpt,
            materialId: typeof e.materialId === 'string' ? e.materialId : undefined,
          };
        });
      }

      if (c.robustness !== undefined) {
        const rb = c.robustness;
        if (!isObj(rb) || rb.expectedResult === undefined || !Array.isArray(rb.vary)) {
          throw new Error(`claims[${i}].robustness 须含 expectedResult 与 vary 数组`);
        }
        const vary: RobustnessVary[] = rb.vary.map((v, j) => {
          if (!isObj(v) || !Number.isInteger(v.argIndex) || !Array.isArray(v.candidates) || v.candidates.length === 0) {
            throw new Error(`claims[${i}].robustness.vary[${j}] 须含整数 argIndex 与非空 candidates`);
          }
          const idx = v.argIndex as number;
          if (idx < 0 || idx >= item.args.length) {
            throw new Error(`claims[${i}].robustness.vary[${j}].argIndex=${idx} 超出 args 范围`);
          }
          return { argIndex: idx, candidates: v.candidates as JsonValue[] };
        });
        let maxCombos: number | undefined;
        if (rb.maxCombos !== undefined) {
          if (!Number.isInteger(rb.maxCombos) || (rb.maxCombos as number) <= 0) {
            throw new Error(`claims[${i}].robustness.maxCombos 必须是正整数`);
          }
          maxCombos = Math.min(rb.maxCombos as number, HARD_MAX_COMBOS);
        }
        item.robustness = { expectedResult: rb.expectedResult as JsonValue, vary, maxCombos } as RobustnessInput;
      }
      return item;
    });
  }

  if ((!out.quotes || out.quotes.length === 0) && (!out.claims || out.claims.length === 0)) {
    throw new Error('quotes 与 claims 至少提供一项非空内容');
  }
  return out;
}

export interface VerifyDeps {
  bridge: ModelBridge;
  corpus: CorpusBundle;
  corpusResolver?: CorpusPackResolver;
  upstreamCommit?: string;
}

function cartesianLimited<T>(domains: T[][], limit: number): T[][] {
  let combos: T[][] = [[]];
  for (const d of domains) {
    const next: T[][] = [];
    for (const prefix of combos) {
      for (const v of d) {
        next.push([...prefix, v]);
        if (next.length >= limit) break;
      }
      if (next.length >= limit) break;
    }
    combos = next;
  }
  return combos;
}

function inferParamKind(spec: import('../bridge/types.ts').ModelSpec | null, argIndex: number, sample: JsonValue): string {
  const pk = spec?.params.find((p) => p.index === argIndex)?.kind;
  if (pk) return pk;
  if (sample === null) return 'option-int';
  if (isTriStr(sample)) return 'tri';
  if (typeof sample === 'number') return 'int';
  return 'other';
}

function dedupeJson(arr: readonly JsonValue[]): JsonValue[] {
  const seen = new Set<string>();
  const out: JsonValue[] = [];
  for (const v of arr) {
    const k = canonicalKey(v);
    if (!seen.has(k)) { seen.add(k); out.push(v); }
  }
  return out;
}

export async function verifyClaim(rawReq: unknown, deps: VerifyDeps): Promise<VerifyReport> {
  const req = validateVerifyRequest(rawReq);
  const { bridge } = deps;
  const upstreamCommit = deps.upstreamCommit || deps.corpus.upstreamCommit || 'unknown';

  const counts = { pass: 0, fail: 0, skipped: 0, partial: 0 };
  const bump = (k: keyof typeof counts, n = 1) => { counts[k] += n; };
  const feedback: string[] = [];
  const temporalWarnings: TemporalWarning[] = [];
  const caseDateNorm = req.caseDate ? normalizeCaseDate(req.caseDate) : undefined;

  // 1. Quote checks (legacy fast-only mode keeps legacy fail/skip behavior without resolver).
  const qRes = await runQuoteChecks(req.quotes || [], deps);
  for (const f of qRes.feedback) feedback.push(f);
  bump('pass', qRes.passCount);
  bump('fail', qRes.failCount);

  // 2-4. Model truth, evidence anchors, robustness checks.
  const modelChecks: ModelReportItem[] = [];
  const evidenceChecks: EvidenceReportItem[] = [];
  const robustnessChecks: RobustnessReportItem[] = [];
  const checkedModelsForTemporal = new Set<string>();

  for (const claim of req.claims || []) {
    let spec = null;
    try {
      spec = await bridge.getModelSpec(claim.modelId);
    } catch {
      spec = null;
    }
    if (spec) checkedModelsForTemporal.add(spec.id);

    const r = await bridge.run(claim.modelId, claim.args);
    const item: ModelReportItem = {
      modelId: claim.modelId,
      args: claim.args,
      status: 'skipped',
      modelStatus: r.status,
      message: '',
    };
    if (r.status === 'ok') item.actualResult = r.result;
    if (claim.expectedResult !== undefined) item.expectedResult = claim.expectedResult;
    if (claim.expectedConclusion !== undefined) item.expectedConclusion = claim.expectedConclusion;

    const hasExpectation = claim.expectedResult !== undefined || claim.expectedConclusion !== undefined;
    if (r.status !== 'ok') {
      item.status = 'partial';
      item.message = r.message || `当前引擎未返回模型真值（状态 ${r.status}）`;
      bump('partial');
      feedback.push(`模型 ${claim.modelId} 本次未算出真值（${item.message}）。若使用预计算引擎超出覆盖，请改用 WASM 现场直调或调整参数。`);
    } else if (hasExpectation) {
      const failures: string[] = [];
      if (claim.expectedResult !== undefined && canonicalKey(r.result!) !== canonicalKey(claim.expectedResult)) {
        failures.push(`完整输出声称 ${JSON.stringify(claim.expectedResult)}，模型实际返回 ${JSON.stringify(r.result)}`);
      }
      if (claim.expectedConclusion !== undefined) {
        const extract = claim.resultExtract || (spec ? defaultExtractForSpec(spec) : { kind: 'direct' as const });
        const actualC = extractModelConclusion(r.result!, extract);
        item.actualConclusion = actualC;
        if (actualC !== claim.expectedConclusion) {
          failures.push(`结论声称「${claim.expectedConclusion}」，模型实际结论为「${actualC ?? '无法提取三值结论'}」`);
        }
      }
      if (failures.length > 0) {
        item.status = 'fail';
        item.message = failures.join('；');
        bump('fail');
        feedback.push(`模型结论核验未通过（${claim.modelId}）：${item.message}。请按模型真值修正 Agent 结论，或检查事实参数是否填错。`);
      } else {
        item.status = 'pass';
        item.message = 'Agent 声称结论与原版模型真算结果一致';
        bump('pass');
      }
    } else {
      item.status = 'skipped';
      item.message = '已算出模型参考结果（未提供 expectedResult 或 expectedConclusion 进行比对）';
      bump('skipped');
    }
    modelChecks.push(item);

    // Evidence anchors: anti-gaming rules (only value-matched numeric anchors count as strong pass).
    for (const ev of claim.evidence || []) {
      const evItem: EvidenceReportItem = {
        modelId: claim.modelId,
        argIndex: ev.argIndex,
        status: 'skipped',
        excerpt: ev.excerpt,
        materialId: ev.materialId,
        message: '',
      };
      const ne = normWs(ev.excerpt);
      const mats = req.caseMaterials || [];
      if (mats.length === 0) {
        evItem.message = '未提供 caseMaterials 卷宗原文，证据锚点未核验';
        bump('skipped');
        evidenceChecks.push(evItem);
        feedback.push(`模型 ${claim.modelId} 参数 #${ev.argIndex + 1} 附带了证据摘录，但请求中缺少 caseMaterials 卷宗原文，未能核验。`);
        continue;
      }
      if (ne.length < MIN_EXCERPT_NORM_LEN) {
        evItem.status = 'fail';
        evItem.foundInMaterial = false;
        evItem.message = `证据摘录去空白后不足 ${MIN_EXCERPT_NORM_LEN} 字，不能作为有效锚点`;
        bump('fail');
        feedback.push(`模型 ${claim.modelId} 参数 #${ev.argIndex + 1} 的证据摘录过短：「${ev.excerpt}」。请摘录卷宗中连续完整的原文语句。`);
        evidenceChecks.push(evItem);
        continue;
      }
      const candidates = ev.materialId ? mats.filter((m) => m.id === ev.materialId) : mats;
      if (ev.materialId && candidates.length === 0) {
        evItem.status = 'fail';
        evItem.foundInMaterial = false;
        evItem.message = `caseMaterials 中不存在 id=${ev.materialId} 的材料`;
        bump('fail');
        feedback.push(`证据材料编号不存在：caseMaterials 中没有 id=${ev.materialId}。`);
        evidenceChecks.push(evItem);
        continue;
      }
      const found = candidates.find((m) => normWs(m.text).includes(ne));
      if (!found) {
        evItem.status = 'fail';
        evItem.foundInMaterial = false;
        evItem.message = '证据摘录未在对应卷宗原文中逐字找到（可能系改写或编造）';
        bump('fail');
        feedback.push(`证据锚点未命中（模型 ${claim.modelId} 参数 #${ev.argIndex + 1}）：摘录「${ev.excerpt}」在所给卷宗原文中找不到。请改为卷宗连续原文，或将该参数标为 undetermined / null（未定/待查）。`);
        evidenceChecks.push(evItem);
        continue;
      }

      evItem.foundInMaterial = true;
      evItem.matchedMaterialId = found.id;
      const argVal = claim.args[ev.argIndex];
      if (typeof argVal === 'number' && Number.isFinite(argVal)) {
        const nums = extractNumbersFromText(ev.excerpt);
        evItem.numbersFound = nums;
        if (nums.includes(argVal)) {
          evItem.status = 'pass';
          evItem.anchorStrength = 'value-matched';
          evItem.message = `证据原文在材料中命中，且摘录数值包含该参数值（${argVal}）`;
          bump('pass');
        } else if (nums.length === 0) {
          evItem.status = 'partial';
          evItem.anchorStrength = 'no-number-in-excerpt';
          evItem.message = `原文已在材料中定位，但摘录未含数字参数值 ${argVal}，无法机器确认关联（记 partial，不计入全绿）`;
          bump('partial');
          feedback.push(`证据锚点为弱关联（参数 #${ev.argIndex + 1}）：原文存在于卷宗，但摘录中未出现该参数数值 ${argVal}，本项按 partial 处理。请摘录直接载明该数值的句子。`);
        } else {
          evItem.status = 'partial';
          evItem.anchorStrength = 'number-mismatch';
          evItem.message = `原文已在材料中定位，但摘录数字 [${nums.join(', ')}] 与该参数值 ${argVal} 均不一致（记 partial）`;
          bump('partial');
          feedback.push(`证据数值不符（参数 #${ev.argIndex + 1}）：参数值为 ${argVal}，但所附摘录中的数字为 [${nums.join(', ')}]。原文虽存在但不能据此确认该数值参数，请核对摘录或参数值。`);
        }
      } else {
        evItem.status = 'partial';
        evItem.anchorStrength = 'text-present-only';
        evItem.message = `原文已在材料中定位，但非数值参数（${JSON.stringify(argVal)}）与摘录的语义关联未机器核验（记 partial，不计入全绿）`;
        bump('partial');
        feedback.push(`证据锚点仅完成原文定位（参数 #${ev.argIndex + 1}，参数值 ${JSON.stringify(argVal)}）：文字确实在卷宗里，但机器未核验这句话是否支持该三值/结构判断，按 partial 记录（不刷成强通过）。`);
      }
      evidenceChecks.push(evItem);
    }

    // Robustness via real model execution (tri params expanded to full 3-value domain; numeric sets are samples).
    if (claim.robustness) {
      const rb: RobustnessInput = claim.robustness;
      const rbItem: RobustnessReportItem = {
        modelId: claim.modelId,
        status: 'partial',
        testedCount: 0,
        totalCount: 0,
        exhaustive: false,
        message: '',
      };
      if (rb.vary.length === 0) {
        rbItem.message = 'robustness.vary 为空，单点重复不构成稳健性对照检验（不计通过）';
        bump('partial');
        feedback.push(`稳健性检验无效（${claim.modelId}）：vary 为空数组，请指定要变动的参数与对照取值。`);
        robustnessChecks.push(rbItem);
        continue;
      }

      let verifierExpanded = false;
      let allTri = true;
      const effVary: { argIndex: number; kind: string; candidates: JsonValue[] }[] = [];
      for (const v of rb.vary) {
        const kind = inferParamKind(spec, v.argIndex, claim.args[v.argIndex] ?? null);
        if (kind === 'tri') {
          effVary.push({ argIndex: v.argIndex, kind, candidates: ['negated', 'undetermined', 'established'] });
          const userSet = new Set(v.candidates.map((x) => canonicalKey(x)));
          if (userSet.size !== 3 || !['negated', 'undetermined', 'established'].every((t) => userSet.has(canonicalKey(t)))) {
            verifierExpanded = true;
          }
        } else {
          allTri = false;
          effVary.push({ argIndex: v.argIndex, kind, candidates: dedupeJson(v.candidates) });
        }
      }
      rbItem.verifierExpanded = verifierExpanded || undefined;
      rbItem.effectiveCandidates = Object.fromEntries(effVary.map((v) => [String(v.argIndex), v.candidates]));

      const insufficient = effVary.some((v) => v.kind !== 'tri' && v.candidates.length < 2);
      if (insufficient) {
        rbItem.message = '存在候选取值去重后不足 2 个的非三值参数，不构成有效对照检验（不计通过）';
        bump('partial');
        feedback.push(`稳健性候选集过窄（${claim.modelId}）：请为非三值参数提供至少 2 个不同候选取值做对照，或直接做穷举。`);
        robustnessChecks.push(rbItem);
        continue;
      }

      const domains = effVary.map((v) => v.candidates);
      let totalCount = 1;
      for (const d of domains) totalCount *= d.length;
      rbItem.totalCount = totalCount;
      const maxCombos = Math.min(rb.maxCombos ?? DEFAULT_MAX_COMBOS, HARD_MAX_COMBOS);
      const combos = cartesianLimited(domains, maxCombos);

      for (const vals of combos) {
        const trialArgs = [...claim.args];
        effVary.forEach((v, vi) => { trialArgs[v.argIndex] = vals[vi]; });
        const rr = await bridge.run(claim.modelId, trialArgs);
        if (rr.status !== 'ok' || rr.result === undefined) {
          rbItem.status = 'skipped';
          rbItem.message = `第 ${rbItem.testedCount + 1} 组补全输入超出当前引擎覆盖（${rr.message || rr.status}），稳健性未判定完成`;
          bump('skipped');
          feedback.push(`稳健性核验中止（${claim.modelId}）：输入组合 ${JSON.stringify(trialArgs)} 在当前引擎下未返回结果。建议切换到 WASM 现场直调再核验。`);
          break;
        }
        rbItem.testedCount += 1;
        if (canonicalKey(rr.result) !== canonicalKey(rb.expectedResult)) {
          rbItem.status = 'fail';
          rbItem.counterexample = { args: trialArgs, actualResult: rr.result };
          rbItem.message = `发现反例：输入 ${JSON.stringify(trialArgs)} 时模型真值为 ${JSON.stringify(rr.result)}，与声称稳健结果 ${JSON.stringify(rb.expectedResult)} 不符`;
          bump('fail');
          feedback.push(`稳健性断言被反例推翻（${claim.modelId}）：并非所有补全都得到 ${JSON.stringify(rb.expectedResult)}。具体反例输入为 ${JSON.stringify(trialArgs)}，模型真算结果为 ${JSON.stringify(rr.result)}。`);
          break;
        }
      }

      if (rbItem.testedCount === totalCount && rbItem.status !== 'fail' && rbItem.status !== 'skipped') {
        if (allTri) {
          rbItem.status = 'pass-exhaustive';
          rbItem.exhaustive = true;
          rbItem.message = `三值参数已由核验器按完整三值域检验：全部 ${totalCount} 组组合真跑原版模型结果一致`;
          bump('pass');
        } else {
          rbItem.status = 'partial';
          rbItem.exhaustive = false;
          rbItem.message = `所列 ${totalCount} 组候选取值真跑模型结果均一致，但包含数值/非三值参数，有限点集通过不等于全域稳健（记 partial）`;
          bump('partial');
          feedback.push(`稳健性为有限点集通过（${claim.modelId}）：所给候选组合均已验证一致，但数值域无有限全集，不计入全绿 verified。`);
        }
      } else if (rbItem.status !== 'fail' && rbItem.status !== 'skipped') {
        rbItem.status = 'partial';
        rbItem.message = `已达单次组合上限 ${maxCombos}（总组合 ${totalCount}），抽样测试 ${rbItem.testedCount} 组未找到反例（非全域证明）`;
        bump('partial');
        feedback.push(`稳健性核验仅完成抽样（${claim.modelId}）：测试 ${rbItem.testedCount}/${totalCount} 组未发现反例，仍非全域稳健证明；如需全检请缩小 vary 候选集。`);
      }
      robustnessChecks.push(rbItem);
    }
  }

  if (caseDateNorm) {
    for (const mid of checkedModelsForTemporal) {
      try {
        const spec = await bridge.getModelSpec(mid);
        if (spec.edition && /^\d{4}-\d{2}-\d{2}/.test(spec.edition)) {
          const edDay = spec.edition.slice(0, 10);
          if (caseDateNorm < edDay) {
            temporalWarnings.push({
              caseDate: caseDateNorm,
              modelId: mid,
              edition: spec.edition,
              message: `案件日期 ${caseDateNorm} 早于模型语料版次日期 ${spec.edition}，请人工核对行为发生时适用的历史版本与溯及力规则`,
            });
          }
        }
      } catch {
        // Best-effort advisory.
      }
    }
  }

  let overall: VerifyReport['overall'] = 'partial';
  if (counts.fail > 0) overall = 'rejected';
  else if (counts.pass > 0 && counts.skipped === 0 && counts.partial === 0) overall = 'verified';

  return {
    format: 'rule-sandbox-verification',
    version: 1,
    upstreamCommit,
    overall,
    counts,
    corpusScope: {
      lockedFileCount: deps.corpusResolver ? deps.corpusResolver.registry.laws.length : deps.corpus.files.length,
      upstreamCommit,
    },
    temporalWarnings,
    quoteChecks: qRes.items,
    modelChecks,
    evidenceChecks,
    robustnessChecks,
    feedbackForAgent: feedback,
    boundaryNotes: [
      '本核验只证明与已接入 Lean 模型及锁定语料的逻辑/文本一致性，不证明模型与法条现实语义完全等价。',
      '证据锚点只有「原文存在且数值参数值在摘录中匹配」才计 pass；仅找到无关原文或未核对语义关联的摘录一律记 partial。',
      '稳健性 pass-exhaustive 仅限三值参数完整三值域（核验器自动补齐）；数值参数有限候选集通过只记 partial，不代表全域无反例。',
      '标为 partial/skipped 的检查不计入通过；本工具不替代律师或司法人员的证据效力与法律适用判断。',
    ],
  };
}
