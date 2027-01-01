import { completeMixed, intervalLogic, matchesPossibilities, possibleResults, type FormulaCoverage } from './interval-logic.ts';
import { bindShared, parseEvidence, parseVariables } from './shared-input.ts';
import { assessInterval, IntervalInputError, intervalReason, intervalSlot, type IntervalAssessment } from './interval-run.ts';
import { resolveFilingClocks, type ClockConversion } from '../bridge/filing-clock.ts';
import { calendarWarnings } from '../bridge/calendar.ts';
import { positionalArgs, type ModelArguments } from '../bridge/model-arguments.ts';
import { checkFields } from '../bridge/field-names.ts';
import { UnknownModelError } from '../bridge/index-model-bridge.ts';
import { FormulaInputError, inspectArgument, ModelInputError } from '../bridge/schema-validate.ts';
import { checkedStep, SelfCheckFailure } from './failure.ts';
import { canonicalKey } from '../bridge/json-key.ts';
import type { JsonValue, ModelSpec } from '../bridge/types.ts';
import { eliminateFacts } from './elimination.ts';
import { checkEvidence } from './evidence.ts';
import { checkLegalSources } from './sources.ts';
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

import { extractClaimTriValue, isObj, isTriStr, parseExtract } from './claim-value.ts';
import { analyzeLogic, prepareLogic } from './logic-validity.ts';
import { verificationRuns, type TriResult } from './verification-runs.ts';
export { extractClaimTriValue, parseTriValue } from './claim-value.ts';

type SubmittedClaim = Omit<SelfCheckClaimInput, 'args'> & { args: ModelArguments };
type SubmittedRequest = Omit<SelfCheckRequest, 'claims'> & { claims: SubmittedClaim[] };

export function validateSelfCheckRequest(raw: unknown): SubmittedRequest {
  if (!isObj(raw)) throw new Error('自证请求必须是 JSON 对象');
  checkFields(raw, ['format', 'claims', 'conclusion', 'logic', 'quotes', 'caseMaterials', 'variables'], '自证请求');
  if (raw.format !== undefined && typeof raw.format !== 'string') throw new Error('format 字段若提供必须是字符串');
  if (!isTriStr(raw.conclusion)) {
    throw new Error('conclusion 必须是三值字符串（established / negated / undetermined）');
  }
  if (!Array.isArray(raw.claims)) throw new Error('claims 必须是数组');
  const seenIds = new Set<string>();
  const claims: SubmittedClaim[] = raw.claims.map((c, i): SubmittedClaim => {
    if (!isObj(c)) throw new Error(`claims[${i}] 必须是对象`);
    checkFields(c, ['id', 'modelId', 'args', 'expectedResult', 'expectedConclusion', 'extract', 'evidence'], `claims[${i}]`);
    if (typeof c.id !== 'string' || !c.id.trim()) throw new Error(`claims[${i}].id 必须是非空字符串`);
    if (seenIds.has(c.id)) throw new Error(`claims 中存在重复论据 id：${c.id}`);
    seenIds.add(c.id);
    if (typeof c.modelId !== 'string' || !c.modelId.trim()) throw new Error(`claims[${i}].modelId 必须是非空字符串`);
    if (!Array.isArray(c.args) && !isObj(c.args)) throw new Error(`claims[${i}].args 必须是数组或具名对象`);
    const out: SubmittedClaim = {
      id: c.id,
      modelId: c.modelId,
      args: c.args as ModelArguments,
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
      out.evidence = c.evidence.map((e, j): ClaimEvidenceInput => parseEvidence(e, `claims[${i}].evidence[${j}]`));
    }
    return out;
  });

  if (!isObj(raw.logic) || typeof raw.logic.op !== 'string' || !raw.logic.op.trim()) {
    throw new Error('logic 必须是含字符串 op 字段的三值逻辑 AST 对象');
  }
  const submittedQuotes = raw.quotes === undefined ? [] : raw.quotes;
  if (!Array.isArray(submittedQuotes)) throw new Error('quotes 必须是数组（每项含 text 与 citation 或 lawTitle+article）');
  const quotes: QuoteInput[] = submittedQuotes.map((q, i): QuoteInput => {
    if (!isObj(q) || typeof q.text !== 'string' || !q.text.trim()) throw new Error(`quotes[${i}].text 必须是非空字符串`);
    checkFields(q, ['text', 'lawId', 'lawTitle', 'article', 'paragraph', 'edition', 'citation'], `quotes[${i}]`);
    const item: QuoteInput = { text: q.text };
    if (q.lawId !== undefined) { if (typeof q.lawId !== 'string') throw new Error(`quotes[${i}].lawId 须为字符串`); item.lawId = q.lawId; }
    if (q.lawTitle !== undefined) { if (typeof q.lawTitle !== 'string') throw new Error(`quotes[${i}].lawTitle 须为字符串`); item.lawTitle = q.lawTitle; }
    if (q.citation !== undefined) { if (typeof q.citation !== 'string') throw new Error(`quotes[${i}].citation 须为字符串`); item.citation = q.citation; }
    if (q.article !== undefined) {
      if (typeof q.article !== 'string' && typeof q.article !== 'number') throw new Error(`quotes[${i}].article 须为字符串或数字`);
      item.article = String(q.article);
    }
    if (q.paragraph !== undefined) {
      if (typeof q.paragraph !== 'string' && typeof q.paragraph !== 'number') throw new Error(`quotes[${i}].paragraph 须为字符串或数字`);
      item.paragraph = String(q.paragraph);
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
    ...(raw.variables !== undefined ? { variables: parseVariables(raw.variables) } : {}),
    claims,
    logic: raw.logic as JsonValue,
    quotes,
    caseMaterials,
  };
}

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
  const input = await checkedStep('input', 'request', checks, () => validateSelfCheckRequest(rawReq));
  const req: SelfCheckRequest = { ...input, claims: [] };
  const variables = new Map((input.variables ?? []).map(v => [v.id, { ...v, uses: 0 }]));
  const deps = await checkedStep('prepare', 'runtime', checks, () => typeof source === 'function' ? source() : source);
  const specs = new Map<string, ModelSpec>();
  const runs = verificationRuns(deps, checks);
  const upstreamCommit = deps.upstreamCommit || deps.corpus.upstreamCommit || 'unknown';
  const intervals = new Map<string, IntervalAssessment>();

  // ① 原版模型真值核对：所有论据用真实 Lean 模型重算，logic 代入也只使用真算输出。
  const blocked = new Set<string>();
  const clocks: (ClockConversion & { claimId: string; modelId: string })[] = [];
  const actualResults: Record<string, JsonValue> = Object.create(null);
  for (const [i, submitted] of input.claims.entries()) {
    const spec = specs.get(submitted.modelId) ?? await checkedStep('spec', 'spec-packs', checks, async () => {
      try {
        return await deps.bridge.getModelSpec(submitted.modelId);
      } catch (err) {
        if (err instanceof UnknownModelError) {
          throw new SelfCheckFailure('input', `claims[${i}].modelId`, checks, new Error('模型 ID 不在当前目录中'));
        }
        throw err;
      }
    });
    const { args, conversions, c } = await checkedStep('input', `claims[${i}].args`, checks, () => {
      const raw = { ...submitted, args: positionalArgs(spec.params, submitted.args).slice() };
      const bound = bindShared(raw, spec, variables, i);
      const resolved = resolveFilingClocks(spec.params, bound.args);
      return { ...resolved, c: { ...bound, args: resolved.args } };
    });
    for (const trace of conversions) clocks.push({ claimId: submitted.id, modelId: submitted.modelId, ...trace });
    req.claims.push(c);
    specs.set(c.modelId, spec);
    const label = `论据 ${c.id}（${spec.lawTitle || ''}第${spec.article || '?'}条 ${c.modelId.split('.').pop() || c.modelId}）`;

    const expectedBox: Record<string, JsonValue> = {};
    if (c.expectedResult !== undefined) expectedBox.expectedResult = c.expectedResult;
    if (c.expectedConclusion !== undefined) expectedBox.expectedConclusion = c.expectedConclusion;


    const { lawTitle, article, edition, editionLink, quoteVerbatim, sourceStatus, quoteLocation, quoteSourceFile, quoteFileSha256 } = spec;
    const modelSource = { lawTitle, article, edition, editionLink, quoteVerbatim, sourceStatus, quoteLocation, quoteSourceFile, quoteFileSha256 };
    const argPath = `claims[${i}].args`;
    let result: JsonValue;
    let range: IntervalAssessment | undefined;
    try {
      const slot = await checkedStep('input', argPath, checks, () => intervalSlot(spec, args, upstreamCommit, argPath, c.scales));
      for (const [index, p] of spec.params.entries()) {
        if (slot?.argIndex === index) continue;
        if (p.kind === 'tri' && typeof args[index] === 'boolean') continue;
        const issue = inspectArgument(p, args[index], `${argPath}[${index}]`);
        if (issue instanceof FormulaInputError) throw issue;
        if (issue) throw new SelfCheckFailure('input', argPath, checks, new Error(issue));
      }
      const warnings = calendarWarnings(c.modelId, spec.params, args, argPath);
      if (warnings.length) {
        blocked.add(c.id);
        for (const warning of warnings) checks.push({
          code: 'model-truth', title: '论据模型真值核对', modelSource, target: label, ok: false,
          actual: warning, expected: expectedBox, reason: warning.reason,
          help: '请更正原始日期后重算。该项未产生模型结论，引用它的计算将等待修正。',
        });
        continue;
      }
      if (slot) {
        range = await assessInterval(slot, c.modelId, c.args, runs, 'model');
        intervals.set(c.id, range);
        if (completeMixed(range)) {
          const ok = matchesPossibilities(c, range);
          // This real output is used for shape validation only. The formula
          // below is recomputed for every distinct certified joint output.
          actualResults[c.id] = range.samples[0].result;
          checks.push({ code: 'model-truth', title: '区间内的全部可能结果', modelSource, target: label,
            actual: range, expected: expectedBox, ok, reason: ok ? '已核对全部可能输出，单项结果随取值变化'
              : '区间内存在不同输出，单值声称或提交的结果集合与实算不符',
            help: '请用 expectedResult.possible 声明所有实际输出，不能将单项不确定性解释为唯一的三值。' });
          continue;
        }
        if (range.status !== 'uniform') {
          blocked.add(c.id);
          checks.push({ code: 'model-truth', title: '区间核验', modelSource, target: label, actual: range,
            expected: expectedBox, ok: false, reason: intervalReason(range),
            help: '请核对原文约束及模型参数，不能自行选取一个端点作为确定事实。' });
          continue;
        }
        result = range.samples[0].result;
      } else result = await runs.model(c.modelId, c.args, `claims[${i}].model`, 'model');
    } catch (error) {
      const cause = error instanceof SelfCheckFailure ? error.cause : error;
      if (!(cause instanceof FormulaInputError || cause instanceof ModelInputError)) throw error;
      blocked.add(c.id);
      const reason = cause instanceof ModelInputError
        ? argPath + ' 不满足模型声明的取值约束。' + (cause instanceof IntervalInputError ? cause.message : '') : cause.message.replace(/^公式 \$/, argPath);
      checks.push({
        code: 'model-truth', title: '论据模型真值核对', modelSource, target: label, ok: false,
        actual: { error: reason }, expected: expectedBox, reason,
        help: cause instanceof ModelInputError ? '请核对输入及字段间的约束。该项未产生模型结论，引用它的计算将等待修正。'
          : '请按模型签名修正函数参数。该项未产生模型结论，引用它的计算将等待修正。',
      });
      continue;
    }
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
        code: 'model-truth', modelSource,
        title: '论据模型真值核对',
        target: label,
        actual: range ?? result,
        expected: '至少提供 expectedResult 或 expectedConclusion 之一',
        ok: false,
        reason: '论据没有声明期望结果（expectedResult / expectedConclusion），无法核对 Agent 声称是否属实',
        help: `为该论据填上声称值，例如 expectedConclusion: "${String(extractClaimTriValue(result, c.extract) ?? 'established')}"（须与你想要证明的方向一致）或 expectedResult。`,
      });
    } else if (problems.length > 0) {
      checks.push({
        code: 'model-truth', modelSource,
        title: '论据模型真值核对',
        target: label,
        actual: range ?? result,
        expected: expectedBox,
        ok: false,
        reason: `声称与原版模型真算结果不一致：${problems.join('；')}`,
        help: `把 expectedResult / expectedConclusion 改为模型真实输出（见「实得」），或检查 args 参数是否填错；严禁只改报告不改论据。`,
      });
    } else {
      checks.push({
        code: 'model-truth', modelSource,
        title: '论据模型真值核对',
        target: label,
        actual: range ?? result,
        expected: expectedBox,
        ok: true,
        reason: range ? intervalReason(range) : 'Agent 声称与原版 Lean 模型实算结果一致',
        help: '该项已通过，无需修改。',
      });
    }
  }

  for (const [id, entry] of variables) {
    if (entry.uses === 0) throw new SelfCheckFailure('input', 'variables', checks, new Error('未使用的共享变量 ' + id));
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
  let computedConclusion: TriResult | null = null;
  const pending = [...intervals].find(([, row]) => row.status !== 'uniform' && !completeMixed(row));
  const plan = pending
    ? { ok: false as const, path: 'logic', reason: '论据 ' + pending[0] + ' 的区间没有已验证的唯一模型输出。',
      help: '请先核对区间内的差异或补充更精确的事实。' }
    : prepareLogic(req.logic, actualResults, blocked);
  const logicError = plan.ok ? '' : plan.reason;
  let coverage: FormulaCoverage | undefined;
  if (plan.ok) {
    coverage = await intervalLogic(req, intervals, actualResults, runs, 'logic');
    const first = coverage ? coverage.assignments[0].conclusion : await runs.logic(req.logic, actualResults, 'logic');
    computedConclusion = !coverage || coverage.status === 'uniform' ? first : null;
    checks.push(await analyzeLogic(plan, runs, first));
  } else {
    checks.push({ code: 'logic-validity', title: '逻辑有效性检查', target: plan.path,
      actual: plan.reason, expected: '有效的运算符、引用和三值提取路径', ok: false, reason: plan.reason, help: plan.help });
  }

  const logicOk = computedConclusion !== null && computedConclusion === req.conclusion && computedConclusion !== 'undetermined';
  let logicReason = '';
  let logicHelp = '';
  if (logicOk) {
    logicReason = coverage ? `Lean 已核对全部 ${coverage.assignments.length} 组不同的模型输出，组合结论均为 ${computedConclusion}，与 C 一致`
      : `连接公式在 Lean 编译代码中代入模型真值后得到 ${computedConclusion}，与结论 C 一致且为确定成立态`;
    logicHelp = '该项已通过，无需修改。';
  } else if (coverage && coverage.status !== 'uniform') {
    logicReason = coverage.status === 'mixed' ? '合法取值产生不同的组合结论，不能确认唯一结论' : '独立变量的输出组合尚未完整核对';
    logicHelp = '请检查各参数是否属于同一事实，独立事项不能合并。必要时请补充依据或拆分问题。';
  } else if (logicError) {
    logicReason = pending ? logicError : `连接公式未执行，结构或提取方式错误。${logicError}`;
    logicHelp = !plan.ok && pending ? plan.help : '检查 logic JSON AST：op 支持 var/claim、lit、not、and、or、implies、cmp；var 用 id 引用论据 id，论据输出为多字段结构体时在 var 节点加 extract: { "field": "三值字段名" }。';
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
    actual: coverage ?? computedConclusion ?? { error: logicError },
    expected: req.conclusion === 'undetermined' ? 'established 或 negated（且等于 C）' : req.conclusion,
    ok: logicOk,
    reason: logicReason,
    help: logicHelp,
  });

  // ③ Resolve the model declarations independently of the submitter's additional quotations.
  const sourceChecks = await checkedStep('quotes', 'corpus-packs', checks, () => checkLegalSources(req, specs, deps));
  checks.push(...sourceChecks);

  // ④ Keep verified spans separate from untrusted input, including extra or out-of-range excerpts.
  const verified = checkEvidence(req, specs, checks);

  const failedCount = checks.filter((c) => !c.ok).length;
  const passedCount = checks.length - failedCount;
  const overall: SelfCheckReport['overall'] = failedCount === 0 ? 'pass' : 'rejected';
  const keyFacts: SelfCheckReport['keyFacts'] = overall === 'pass' && computedConclusion !== null && plan.ok
    ? await eliminateFacts({ req, specs, verified, actualResults, computedConclusion, runs,
      orGroups: plan.alternativeGroups, jointBudget: deps.jointBudget, dependenceBudget: deps.dependenceBudget,
      dependenceProof: intervals.size ? undefined : deps.dependenceProof, upstreamCommit, intervals })
    : { irrelevant: [], critical: [] };

  const corpusContentHash = computeCorpusContentHash(deps.corpus);
  const reported = { ...actualResults };
  for (const [id, row] of intervals) if (completeMixed(row)) reported[id] = { possible: possibleResults(row) };
  const sharedBindings = req.claims.flatMap(c => Object.entries(c.shared ?? {}).map(([pos, variable]) => ({
    variable, claimId: c.id, modelId: c.modelId, argIndex: Number(pos), argument: c.args[Number(pos)],
    ...(c.scales?.[Number(pos)] ? { ratio: c.scales[Number(pos)] } : {}),
  })));
  const traces = { ...(coverage ? { intervalLogic: coverage } : {}),
    ...(req.variables?.length ? { variables: req.variables, sharedBindings } : {}), ...(clocks.length ? { clockConversions: clocks } : {}),
    ...(intervals.size ? { intervals: Object.fromEntries(intervals) } : {}) };
  const reproducibility = { upstreamCommit, corpusContentHash, modelOutputs: reported, ...traces };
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
    sourceChecks: sourceChecks.map(({ origin, quoteIndex, modelIds, actual }) => ({ origin, quoteIndex, modelIds, actual })),
    jointElimination: keyFacts.joint,
    modelOutputs: reproducibility.modelOutputs,
    ...traces,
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
      ...runs.stats,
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
