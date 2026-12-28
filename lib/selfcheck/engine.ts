import { checkFields } from '../bridge/field-names.ts';
import { UnknownModelError } from '../bridge/index-model-bridge.ts';
import { validateParamValues } from '../bridge/schema-validate.ts';
import { checkedStep, SelfCheckFailure } from './failure.ts';
import { canonicalKey } from '../bridge/json-key.ts';
import type { JsonValue, ModelSpec } from '../bridge/types.ts';
import { matchNumber, type NumberMatch } from '../verify/numbers.ts';
import { runQuoteChecks } from '../verify/quote-check.ts';
import { normWs, findNormalizedSpan } from '../verify/text.ts';
import type { QuoteInput } from '../verify/types.ts';
import { formatDiagnosticText } from './diagnostic.ts';
import { canonicalJson, sha256Hex } from './sha256.ts';
import type {
  ClaimEvidenceInput,
  SelfCheckClaimInput,
  SelfCheckDeps,
  SelfCheckItem,
  SelfCheckReport,
  SelfCheckRequest,
} from './types.ts';

const MIN_EXCERPT_LEN = 6;
const TRI_VALUES = new Set(['established', 'negated', 'undetermined']);

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isTriStr(v: unknown): v is string {
  return typeof v === 'string' && TRI_VALUES.has(v);
}

export function parseTriValue(v: JsonValue | undefined): string | null {
  if (typeof v === 'string' && TRI_VALUES.has(v)) return v;
  if (typeof v === 'boolean') return v ? 'established' : 'negated';
  return null;
}

export function extractClaimTriValue(
  result: JsonValue,
  extract?: { field?: string; index?: number },
): string | null {
  let v: JsonValue | undefined = result;
  if (extract) {
    if (typeof extract.field === 'string') {
      v = isObj(v) ? (v[extract.field] as JsonValue | undefined) : undefined;
    } else if (typeof extract.index === 'number') {
      v = Array.isArray(v) ? v[extract.index] : undefined;
    }
  }
  if (v === undefined) return null;
  const direct = parseTriValue(v);
  if (direct) return direct;
  if (isObj(v)) {
    const rec = v as Record<string, JsonValue>;
    const fieldTri = (k: string) => parseTriValue(rec[k]);
    const vTri = fieldTri('violated');
    if (vTri) return vTri;
    const cTri = fieldTri('conclusion');
    if (cTri) return cTri;
    const triFields = Object.keys(rec).filter((k) => parseTriValue(rec[k]) !== null);
    if (triFields.length === 1) return parseTriValue(rec[triFields[0]]);
  }
  return null;
}

function parseExtract(v: unknown, claimLabel: string): { field?: string; index?: number } | undefined {
  if (v === undefined) return undefined;
  if (!isObj(v)) throw new Error(`${claimLabel} 的 extract 必须是对象 { field } 或 { index }`);
  checkFields(v, ['field', 'index'], `${claimLabel}.extract`);
  if ('field' in v && 'index' in v) throw new Error(`${claimLabel}.extract 只能指定 field 或 index 之一`);
  if (typeof v.field === 'string' && v.field.length > 0) return { field: v.field };
  if (Number.isInteger(v.index) && (v.index as number) >= 0) return { index: v.index as number };
  throw new Error(`${claimLabel} 的 extract 须含非空 field 字符串或非负整数 index`);
}

export function validateSelfCheckRequest(raw: unknown): SelfCheckRequest {
  if (!isObj(raw)) throw new Error('自证请求必须是 JSON 对象');
  checkFields(raw, ['format', 'claims', 'conclusion', 'logic', 'quotes', 'caseMaterials'], '自证请求');
  if (raw.format !== undefined && typeof raw.format !== 'string') throw new Error('format 字段若提供必须是字符串');
  if (!isTriStr(raw.conclusion)) {
    throw new Error('conclusion 必须是三值字符串（established / negated / undetermined）');
  }
  if (!Array.isArray(raw.claims)) throw new Error('claims 必须是数组');
  const seenIds = new Set<string>();
  const claims: SelfCheckClaimInput[] = raw.claims.map((c, i): SelfCheckClaimInput => {
    if (!isObj(c)) throw new Error(`claims[${i}] 必须是对象`);
    checkFields(c, ['id', 'modelId', 'args', 'expectedResult', 'expectedConclusion', 'extract', 'evidence'], `claims[${i}]`);
    if (typeof c.id !== 'string' || !c.id.trim()) throw new Error(`claims[${i}].id 必须是非空字符串`);
    if (seenIds.has(c.id)) throw new Error(`claims 中存在重复论据 id：${c.id}`);
    seenIds.add(c.id);
    if (typeof c.modelId !== 'string' || !c.modelId.trim()) throw new Error(`claims[${i}].modelId 必须是非空字符串`);
    if (!Array.isArray(c.args)) throw new Error(`claims[${i}].args 必须是数组`);
    const out: SelfCheckClaimInput = {
      id: c.id,
      modelId: c.modelId,
      args: c.args as JsonValue[],
    };
    if (c.expectedResult !== undefined) out.expectedResult = c.expectedResult as JsonValue;
    if (c.expectedConclusion !== undefined) {
      if (!isTriStr(c.expectedConclusion)) throw new Error(`claims[${i}].expectedConclusion 须为三值字符串`);
      out.expectedConclusion = c.expectedConclusion;
    }
    const ex = parseExtract(c.extract, `claims[${i}]`);
    if (ex) out.extract = ex;
    if (c.evidence !== undefined) {
      if (!Array.isArray(c.evidence)) throw new Error(`claims[${i}].evidence 必须是数组`);
      out.evidence = c.evidence.map((e, j): ClaimEvidenceInput => {
        if (!isObj(e) || !Number.isInteger(e.argIndex) || typeof e.excerpt !== 'string') {
          throw new Error(`claims[${i}].evidence[${j}] 须含整数 argIndex 与字符串 excerpt`);
        }
        checkFields(e, ['argIndex', 'materialId', 'excerpt'], `claims[${i}].evidence[${j}]`);
        const item: ClaimEvidenceInput = { argIndex: e.argIndex as number, excerpt: e.excerpt };
        if (e.materialId !== undefined) {
          if (typeof e.materialId !== 'string') throw new Error(`claims[${i}].evidence[${j}].materialId 须为字符串`);
          item.materialId = e.materialId;
        }
        return item;
      });
    }
    return out;
  });

  if (!isObj(raw.logic) || typeof raw.logic.op !== 'string' || !raw.logic.op.trim()) {
    throw new Error('logic 必须是含字符串 op 字段的三值逻辑 AST 对象');
  }
  if (!Array.isArray(raw.quotes)) throw new Error('quotes 必须是数组（每项含 text 与 citation 或 lawTitle+article）');
  const quotes: QuoteInput[] = raw.quotes.map((q, i): QuoteInput => {
    if (!isObj(q) || typeof q.text !== 'string' || !q.text.trim()) throw new Error(`quotes[${i}].text 必须是非空字符串`);
    checkFields(q, ['text', 'lawId', 'lawTitle', 'article', 'edition', 'citation'], `quotes[${i}]`);
    const item: QuoteInput = { text: q.text };
    if (q.lawId !== undefined) { if (typeof q.lawId !== 'string') throw new Error(`quotes[${i}].lawId 须为字符串`); item.lawId = q.lawId; }
    if (q.lawTitle !== undefined) { if (typeof q.lawTitle !== 'string') throw new Error(`quotes[${i}].lawTitle 须为字符串`); item.lawTitle = q.lawTitle; }
    if (q.citation !== undefined) { if (typeof q.citation !== 'string') throw new Error(`quotes[${i}].citation 须为字符串`); item.citation = q.citation; }
    if (q.article !== undefined) {
      if (typeof q.article !== 'string' && typeof q.article !== 'number') throw new Error(`quotes[${i}].article 须为字符串或数字`);
      item.article = String(q.article);
    }
    if (q.edition !== undefined) { if (typeof q.edition !== 'string') throw new Error(`quotes[${i}].edition 须为字符串`); item.edition = q.edition; }
    return item;
  });

  let caseMaterials: { id: string; title?: string; text: string }[] = [];
  if (raw.caseMaterials !== undefined) {
    if (!Array.isArray(raw.caseMaterials)) throw new Error('caseMaterials 必须是数组');
    caseMaterials = raw.caseMaterials.map((m, i) => {
      if (!isObj(m) || typeof m.id !== 'string' || typeof m.text !== 'string') {
        throw new Error(`caseMaterials[${i}] 须含字符串 id 与 text`);
      }
      checkFields(m, ['id', 'title', 'text'], `caseMaterials[${i}]`);
      if (m.title !== undefined && typeof m.title !== 'string') throw new Error(`caseMaterials[${i}].title 须为字符串`);
      return { id: m.id, title: typeof m.title === 'string' ? m.title : undefined, text: m.text };
    });
  }

  return {
    format: typeof raw.format === 'string' ? raw.format : 'sizhi-selfcheck-input',
    conclusion: raw.conclusion as string,
    claims,
    logic: raw.logic as JsonValue,
    quotes,
    caseMaterials,
  };
}

function unknownValueForKind(kind: string | undefined): { can: boolean; value: JsonValue } {
  if (kind === 'tri') return { can: true, value: 'undetermined' };
  if (kind === 'option-int' || kind === 'option') return { can: true, value: null };
  return { can: false, value: null };
}

const ANCHOR_HONEST_NOTE = '提示：卷宗原话核对仅确认该文字在卷宗材料中出现，不等于该事实已在法律上被证明为真。';
const corpusHashCache = new WeakMap<object, string>();

function computeCorpusContentHash(corpus: { upstreamCommit: string; files: { file: string; sha256: string }[] }): string {
  const cached = corpusHashCache.get(corpus as object);
  if (cached) return cached;
  const list = [...corpus.files]
    .map((f) => ({ file: f.file, sha256: f.sha256 }))
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const hex = sha256Hex(canonicalJson(list));
  corpusHashCache.set(corpus as object, hex);
  return hex;
}

export async function runSelfCheck(
  rawReq: unknown,
  source: SelfCheckDeps | (() => Promise<SelfCheckDeps>),
): Promise<SelfCheckReport> {
  const checks: SelfCheckItem[] = [];
  const req = await checkedStep('input', 'request', checks, () => validateSelfCheckRequest(rawReq));
  const deps = await checkedStep('prepare', 'runtime', checks, () => typeof source === 'function' ? source() : source);
  const specs = new Map<string, ModelSpec>();
  let modelRuns = 0;
  let logicEvals = 0;

  // ① 原版模型真值核对：所有论据用真实 Lean 模型重算，logic 代入也只使用真算输出。
  const actualResults: Record<string, JsonValue> = Object.create(null);
  for (const [i, c] of req.claims.entries()) {
    const spec = specs.get(c.modelId) ?? await checkedStep('spec', 'spec-packs', checks, async () => {
      try {
        return await deps.bridge.getModelSpec(c.modelId);
      } catch (err) {
        if (err instanceof UnknownModelError) {
          throw new SelfCheckFailure('input', `claims[${i}].modelId`, checks, new Error('模型 ID 不在当前目录中'));
        }
        throw err;
      }
    });
    specs.set(c.modelId, spec);
    const argErrors = validateParamValues(spec.params, c.args);
    const bad = argErrors.findIndex((err, index) => err &&
      !(spec.params[index].kind === 'tri' && typeof c.args[index] === 'boolean'));
    if (c.args.length !== spec.params.length || bad !== -1) {
      const reason = c.args.length !== spec.params.length ? `需要 ${spec.params.length} 个参数` : argErrors[bad]!;
      throw new SelfCheckFailure('input', `claims[${i}].args`, checks, new Error(reason));
    }
    const label = `论据 ${c.id}（${spec.lawTitle || ''}第${spec.article || '?'}条 ${c.modelId.split('.').pop() || c.modelId}）`;
    modelRuns += 1;
    const result = await checkedStep('model', `claims[${i}].model`, checks, async () => {
      const run = await deps.bridge.run(c.modelId, c.args);
      if (run.status !== 'ok' || run.result === undefined) throw new Error(run.message || run.status);
      return run.result;
    });

    const expectedBox: Record<string, JsonValue> = {};
    if (c.expectedResult !== undefined) expectedBox.expectedResult = c.expectedResult;
    if (c.expectedConclusion !== undefined) expectedBox.expectedConclusion = c.expectedConclusion;

    actualResults[c.id] = result;

    const hasExpect = c.expectedResult !== undefined || c.expectedConclusion !== undefined;
    const problems: string[] = [];
    if (c.expectedResult !== undefined && canonicalKey(result) !== canonicalKey(c.expectedResult)) {
      problems.push(`完整输出声称 ${JSON.stringify(c.expectedResult)}，实算为 ${JSON.stringify(result)}`);
    }
    if (c.expectedConclusion !== undefined) {
      const actualC = extractClaimTriValue(result, c.extract);
      if (actualC !== c.expectedConclusion) {
        problems.push(`三值结论声称 ${c.expectedConclusion}，从实算结果提取为 ${actualC ?? '无法提取（请指定 extract）'}`);
      }
    }
    if (!hasExpect) {
      checks.push({
        code: 'model-truth',
        title: '论据模型真值核对',
        target: label,
        actual: result,
        expected: '至少提供 expectedResult 或 expectedConclusion 之一',
        ok: false,
        reason: '论据没有声明期望结果（expectedResult / expectedConclusion），无法核对 Agent 声称是否属实',
        help: `为该论据填上声称值，例如 expectedConclusion: "${String(extractClaimTriValue(result, c.extract) ?? 'established')}"（须与你想要证明的方向一致）或 expectedResult。`,
      });
    } else if (problems.length > 0) {
      checks.push({
        code: 'model-truth',
        title: '论据模型真值核对',
        target: label,
        actual: result,
        expected: expectedBox,
        ok: false,
        reason: `声称与原版模型真算结果不一致：${problems.join('；')}`,
        help: `把 expectedResult / expectedConclusion 改为模型真实输出（见「实得」），或检查 args 参数是否填错；严禁只改报告不改论据。`,
      });
    } else {
      checks.push({
        code: 'model-truth',
        title: '论据模型真值核对',
        target: label,
        actual: result,
        expected: expectedBox,
        ok: true,
        reason: 'Agent 声称与原版 Lean 模型实算结果一致',
        help: '该项已通过，无需修改。',
      });
    }
  }

  if (req.claims.length === 0) {
    checks.push({
      code: 'model-truth',
      title: '论据模型真值核对',
      target: 'claims',
      actual: 0,
      expected: '≥1 条论据',
      ok: false,
      reason: '论据清单为空，没有任何上游模型参与证明',
      help: '在 claims 中加入至少一条 { id, modelId, args, expectedResult 或 expectedConclusion, evidence }。',
    });
  }

  // ② 连接公式由 Lean 编译代码求值，与 C 一致且不得为 undetermined。
  let computedConclusion: string | null = null;
  let logicError = '';
  if (req.claims.length > 0) {
    logicEvals += 1;
    computedConclusion = await checkedStep('logic', 'logic_eval', checks, async () => {
      const out = await deps.logicEval(req.logic, actualResults as JsonValue);
      if (!isTriStr(out)) throw new Error('Lean 公式未返回三值');
      return out;
    });
  } else {
    logicError = '论据为空，未执行公式代入';
  }

  const logicOk = computedConclusion !== null && computedConclusion === req.conclusion && computedConclusion !== 'undetermined';
  let logicReason = '';
  let logicHelp = '';
  if (logicOk) {
    logicReason = `连接公式在 Lean 编译代码中代入模型真值后得到 ${computedConclusion}，与结论 C 一致且为确定成立态`;
    logicHelp = '该项已通过，无需修改。';
  } else if (logicError) {
    logicReason = `连接公式在 Lean 中代入求值失败：${logicError}`;
    logicHelp = '检查 logic JSON AST：op 支持 var/claim、lit、not、and、or、implies、cmp；var 用 id 引用论据 id，论据输出为多字段结构体时在 var 节点加 extract: { "field": "三值字段名" }。';
  } else if (computedConclusion === 'undetermined') {
    logicReason = `连接公式实算结果为 undetermined（即使结论 C 也是 undetermined，未定结论不得算作成立）`;
    logicHelp = '关键事实标为未知导致公式未定：请补充能确定该事实的卷宗原话与参数取值，或调整 logic 结构使结论在现有证据下确定成立。';
  } else {
    logicReason = `连接公式实算结果 ${computedConclusion} 与声称结论 C=${req.conclusion} 不一致`;
    logicHelp = computedConclusion
      ? `若公式逻辑无误，把 conclusion 改为 "${computedConclusion}"；若你的法律判断结论确为 ${req.conclusion}，请检查各论据 modelId/args 是否选对、logic 的 and/or/not/implies 是否写反。`
      : '检查 logic 与结论后重新自证。';
  }
  checks.push({
    code: 'logic-entailment',
    title: '连接公式代入求值',
    target: 'logic（Lean evalLogic 编译代码执行）',
    actual: computedConclusion ?? { error: logicError },
    expected: req.conclusion === 'undetermined' ? 'established 或 negated（且等于 C）' : req.conclusion,
    ok: logicOk,
    reason: logicReason,
    help: logicHelp,
  });

  // ③ 法条引文逐字核对（明确为文本逐字核验，不冒充 Lean 证明）。
  if (req.quotes.length === 0) {
    checks.push({
      code: 'quote-verbatim',
      title: '法条引文逐字核对',
      target: 'quotes',
      actual: 0,
      expected: '≥1 条逐字命中的法条原文引文',
      ok: false,
      reason: '未提供任何法条原文引文，无法核对引文真实性',
      help: '在 quotes 中至少附一条 { citation: "《法律名》第X条", text: "条文原文（连续逐字）" } 或 { lawTitle, article, text }。',
    });
  } else {
    const qRes = await checkedStep('quotes', 'corpus-packs', checks, () => runQuoteChecks(req.quotes, {
      bridge: deps.bridge,
      corpus: deps.corpus,
      ...(deps.corpusResolver ? { corpusResolver: deps.corpusResolver } : {}),
    }));
    const feedbackQueue = [...qRes.feedback];
    req.quotes.forEach((q, i) => {
      const item = qRes.items[i];
      const target = q.citation || (q.lawTitle ? `《${q.lawTitle}》第${q.article || '?'}条` : `quotes[${i}]`);
      const fb = item.status !== 'pass' ? (feedbackQueue.shift() || '') : '';
      checks.push({
        code: 'quote-verbatim',
        title: '法条引文逐字核对',
        target,
        actual: item.message,
        expected: '逐字命中锁定语料且法律名称、条号与版次一致',
        ok: item.status === 'pass',
        reason: item.status === 'pass' ? item.message : (item.expectedTextForTarget ? `${item.message}。目标条锁定原文：「${item.expectedTextForTarget.trim().slice(0, 200)}」` : item.message),
        help: item.status === 'pass' ? '该项已通过，无需修改。' : (fb || '请按锁定原文逐字修正 text，或修正 lawTitle/citation 与 article 后重试。'),
      });
    });
  }

  // ④ 证据锚点核对：非 undetermined/null 参数必须有卷宗逐字摘录（去空白 ≥6 字），数值须命中摘录数字。
  for (const c of req.claims) {
    const spec = specs.get(c.modelId)!;
    c.args.forEach((val, argIndex) => {
      const pSpec = spec?.params[argIndex];
      const pName = pSpec?.name || `参数${argIndex + 1}`;
      const target = `论据 ${c.id} 参数#${argIndex + 1}（${pName}）`;
      const isUnknown = val === null || val === 'undetermined';
      if (isUnknown) {
        checks.push({
          code: 'evidence-anchor',
          title: '卷宗证据锚点核对',
          target,
          actual: val,
          expected: '显式未知值（undetermined / null）允许，进入消元判断',
          ok: true,
          reason: '该参数已显式标为未知，不强求原话证据；通过后由消元判断它是否影响结论',
          help: '若后续消元把它判为「关键前提」，给用户回复时必须说明该前提尚待核实，不能打包票。',
        });
        return;
      }

      const evs = (c.evidence || []).filter((e) => e.argIndex === argIndex);
      if (evs.length === 0) {
        checks.push({
          code: 'evidence-anchor',
          title: '卷宗证据锚点核对',
          target,
          actual: { value: val, evidenceCount: 0 },
          expected: '至少一条 ≥6 字卷宗逐字摘录（数值参数还须含该数值）',
          ok: false,
          reason: '非未知参数未附任何 evidence 证据摘录，无法核对参数值是否有卷宗依据',
          help: `在 claims 中 id=${c.id} 的 evidence 里添加 { argIndex: ${argIndex}, materialId: "材料id", excerpt: "卷宗连续原文" }；若无原话依据，把该参数改为 undetermined（Option 参数填 null）。`,
        });
        return;
      }

      const mats = req.caseMaterials || [];
      let bestPass: { excerpt: string; materialId: string; numeric?: NumberMatch } | null = null;
      const failReasons: string[] = [];
      const failHelps: string[] = [];

      for (const ev of evs) {
        const ne = normWs(ev.excerpt);
        if (ne.length < MIN_EXCERPT_LEN) {
          failReasons.push(`摘录「${ev.excerpt}」去空白后仅 ${ne.length} 字（不足 ${MIN_EXCERPT_LEN} 字）`);
          failHelps.push('摘录卷宗中连续完整的一句原话（去空白后至少 6 字）。');
          continue;
        }
        const candidates = ev.materialId ? mats.filter((m) => m.id === ev.materialId) : mats;
        if (ev.materialId && candidates.length === 0) {
          failReasons.push(`caseMaterials 中不存在 materialId=${ev.materialId}`);
          failHelps.push(`在 caseMaterials 中补充 id=${ev.materialId} 的材料，或修改 evidence.materialId。`);
          continue;
        }
        if (candidates.length === 0) {
          failReasons.push('未提供卷宗材料 caseMaterials，无从核对摘录');
          failHelps.push('在请求 caseMaterials 中附上卷宗原文文本（[{ id, text }]）。');
          continue;
        }
        const hit = candidates.find((m) => normWs(m.text).includes(ne));
        if (!hit) {
          failReasons.push(`摘录「${ev.excerpt.slice(0, 40)}」未在${ev.materialId ? `材料 ${ev.materialId}` : '卷宗原文'}中逐字找到`);
          failHelps.push('excerpt 必须是卷宗原文连续片段（不可凭记忆改写）；确实没有原话依据时请把参数标为 undetermined / null。');
          continue;
        }
        const span = findNormalizedSpan(hit.text, ne)!;
        const result = typeof val === 'number'
          ? matchNumber(hit.text, val, pSpec?.unit ?? (pSpec?.kind === 'fin' ? 'none' : undefined), span.start, span.end)
          : undefined;
        if (result && !result.ok) {
          failReasons.push(result.reason);
          failHelps.push(`请摘录完整数值与单位，按模型单位精确填写 ${val}。不确定时请标为未知。`);
          continue;
        }
        bestPass = { excerpt: ev.excerpt, materialId: hit.id, ...(result ? { numeric: result.match } : {}) };
        break;
      }

      if (bestPass) {
        checks.push({
          code: 'evidence-anchor',
          title: '卷宗证据锚点核对',
          target,
          actual: { ...bestPass, value: val },
          expected: '卷宗逐字命中且数值匹配',
          ok: true,
          reason: `证据原话在卷宗材料 ${bestPass.materialId} 中逐字命中${bestPass.numeric ? `，${bestPass.numeric.conversion}（原文位置 ${bestPass.numeric.start}–${bestPass.numeric.end}）` : ''}`,
          help: '该项已通过，无需修改。',
        });
      } else {
        checks.push({
          code: 'evidence-anchor',
          title: '卷宗证据锚点核对',
          target,
          actual: { value: val, excerpts: evs.map((e) => e.excerpt) },
          expected: '至少一条证据摘录满足：去空白≥6字 + 卷宗逐字命中 + 数值匹配',
          ok: false,
          reason: failReasons.join('；') || '证据摘录未通过核对',
          help: failHelps[0] || '请补充真实卷宗原话，或将参数标为 undetermined / null。',
        });
      }
    });
  }

  for (let i = 0; i < checks.length; i += 1) {
    const c = checks[i];
    if (c.code === 'evidence-anchor' && !c.help.includes(ANCHOR_HONEST_NOTE)) {
      checks[i] = { ...c, help: `${c.help} ${ANCHOR_HONEST_NOTE}` };
    }
  }

  const failedCount = checks.filter((c) => !c.ok).length;
  const passedCount = checks.length - failedCount;
  const overall: SelfCheckReport['overall'] = failedCount === 0 ? 'pass' : 'rejected';
  const keyFacts: SelfCheckReport['keyFacts'] = { irrelevant: [], critical: [] };

  // 通过后自动消元：逐个可把玩的参数改为未知，重跑原版模型与 Lean 连接公式。
  if (overall === 'pass' && computedConclusion !== null) {
    for (const c of req.claims) {
      const spec = specs.get(c.modelId)!;
      for (let argIndex = 0; argIndex < c.args.length; argIndex += 1) {
        const pSpec = spec?.params[argIndex];
        const origVal = c.args[argIndex];
        if (origVal === null || origVal === 'undetermined') continue;
        const unk = unknownValueForKind(pSpec?.kind || (isTriStr(origVal) ? 'tri' : origVal === null ? 'option-int' : undefined));
        if (!unk.can) continue;

        const newArgs = c.args.map((v, i) => (i === argIndex ? unk.value : v));
        modelRuns += 1;
        const variantC = await checkedStep('elimination', 'model', checks, async () => {
          const rr = await deps.bridge.run(c.modelId, newArgs);
          if (rr.status !== 'ok' || rr.result === undefined) throw new Error(rr.message || rr.status);
          const variantResults = { ...actualResults, [c.id]: rr.result };
          logicEvals += 1;
          return checkedStep('elimination', 'logic_eval', checks, async () => {
            const lc = await deps.logicEval(req.logic, variantResults as JsonValue);
            if (!isTriStr(lc)) throw new Error('消元公式未返回三值');
            return lc;
          });
        });

        const unchanged = variantC === computedConclusion;
        const ev = (c.evidence || []).find((e) => e.argIndex === argIndex);
        const base = {
          claimId: c.id,
          modelId: c.modelId,
          lawTitle: spec?.lawTitle,
          article: spec?.article,
          argIndex,
          paramName: pSpec?.name || `参数${argIndex + 1}`,
          value: origVal,
          unknownValue: unk.value,
          excerpt: ev?.excerpt || '',
          ...(ev?.materialId ? { materialId: ev.materialId } : {}),
        };
        if (unchanged) {
          keyFacts.irrelevant.push({
            ...base,
            label: '无需核对',
            reason: `把该参数改为未知（${JSON.stringify(unk.value)}）后，原版模型真值代入连接公式结论仍为 ${computedConclusion}，不影响结论成立`,
          });
        } else {
          keyFacts.critical.push({
            ...base,
            label: '关键前提',
            variantConclusion: variantC,
            reason: `把该参数改为未知后，结论由 ${computedConclusion} 变为 ${variantC}；该事实是结论成立的关键前提，须人工核对原话`,
          });
        }
      }
    }
  }

  const upstreamCommit = deps.upstreamCommit || deps.corpus.upstreamCommit || 'unknown';
  const corpusContentHash = computeCorpusContentHash(deps.corpus);
  const reproducibility = { upstreamCommit, corpusContentHash, modelOutputs: { ...actualResults } };
  const hashPayload = {
    upstreamCommit,
    corpusContentHash,
    input: {
      conclusion: req.conclusion,
      claims: req.claims,
      logic: req.logic,
      quotes: req.quotes,
      caseMaterials: req.caseMaterials,
    },
    modelOutputs: reproducibility.modelOutputs,
    overall,
    computedConclusion,
  };
  const reportHash = sha256Hex(canonicalJson(hashPayload));

  const reportWithoutText: Omit<SelfCheckReport, 'textDiagnostic'> = {
    format: 'sizhi-selfcheck',
    version: 1,
    overall,
    conclusion: req.conclusion,
    computedConclusion,
    upstreamCommit,
    reproducibility,
    reportHash,
    checks,
    keyFacts,
    stats: {
      passed: passedCount,
      failed: failedCount,
      modelRuns,
      logicEvals,
    },
    boundaryNotes: [
      '模型真值与消元重算均来自原版 Lean 模型编译代码执行；连接公式代入求值由纯 Lean 实现的 evalLogic 编译代码真跑（TS 只传 JSON 不计算公式）。',
      '法条引文核对属于文本逐字核验（去空白严格比对锁定语料并核对法名条号），不等同于 Lean 内核数学证明。',
      '证据摘录机器核验「原文逐字在卷宗中存在且数值一致」，不替代人类对语义证明力、证据合法性的判断；被标为关键前提的原话须如实向用户说明。',
      '本报告只对已提交的结论、论据与逻辑公式负责，不保证未提交的法律问题；本工具不自动重试，重试由调用方 Agent 决定。',
    ],
  };
  return { ...reportWithoutText, textDiagnostic: formatDiagnosticText(reportWithoutText) };
}
