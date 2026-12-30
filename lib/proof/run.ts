import type { ModelBridge } from '../bridge/types.ts';
import type { LogicEvalFn } from '../bridge/logic-eval.ts';
import type { Binding, DraftRule } from '../ir/types.ts';
import { draftIssue } from '../ir/validate.ts';
import { planRuleBindings, uniqueCandidates } from '../collide/candidates.ts';
import { type ArticleLookup, runTargetSet } from '../collide/multi.ts';
import { type MultiReport, multiReport } from '../collide/multi-report.ts';
import { canonicalJson, sha256Hex } from '../selfcheck/sha256.ts';
import { proofVariables, type ProofVariable } from './names.ts';
import { importV1Template, parseLeanDraft } from './template.ts';
import { checkRequest, compileGoals, type ProofRequest } from './compile.ts';
import { draftTerm, instantiate, leanTemplate, proposition, type Goal } from './terms.ts';
import { proofAxioms, proofKernel } from './version.ts';
import { budget, type KernelClient, type ProofHost, type Strategy } from './client.ts';
import { acquireKernel, type KernelLease } from './session.ts';
import { loadIndex, proofIndexPath } from './resources.ts';
import { solverSamples, type SolverSample } from './solver.ts';

export interface Certificate {
  id: string;
  goal: Goal;
  proposition: string;
  strategy: Strategy | null;
  witness?: { input: Binding; goal: Goal; strategy: 'hit' };
}
export interface Limits {
  limit: number;
  timeoutMs: number;
  z3: boolean;
}
export const proofReportVersion = 2;
export interface ProofReport {
  format: 'sizhi-proof-report';
  version: typeof proofReportVersion;
  variables: ProofVariable[];
  recomputedFrom?: { version: 1; taskSha256: string; reportSha256: string };
  request: ProofRequest;
  effectiveRule: DraftRule;
  taskSha256: string;
  upstreamCommit: string;
  limits: Limits;
  kernel: {
    status: 'proved' | 'unproved' | 'cancelled';
    version?: string;
    revision: string;
    indexSha256?: string;
    environmentSha256?: string;
    allowedAxioms: readonly string[];
    models?: { name: string; id: string }[];
    obligations: Certificate[];
    elapsedMs: number;
    heapBytes?: number;
    message?: string;
  };
  solver: { status: 'not-needed' | 'disabled' | 'sampled' | 'unavailable'; samples?: SolverSample[] };
  search?: MultiReport;
  cancelled: boolean;
}
export interface RunOptions extends Partial<Limits> {
  host: ProofHost;
  bridge: ModelBridge;
  logicEval: LogicEvalFn;
  signal: AbortSignal;
  article?: ArticleLookup;
  progress?: (step: string) => void;
  yieldControl?: () => Promise<void>;
}

export const taskDigest = (request: ProofRequest) => sha256Hex(canonicalJson(request));

function optionsOf(o: RunOptions): Limits {
  const { limit = 256, timeoutMs = 45000, z3 = false } = o;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20000
    || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 180000 || typeof z3 !== 'boolean') {
    throw new Error('候选预算为 1 至 20000 组，组件时限为 1 至 180000 毫秒。');
  }
  return { limit, timeoutMs, z3 };
}

async function candidates(report: ProofReport, opts: RunOptions) {
  const { effectiveRule: rule, limits } = report;
  const { host, signal, progress } = opts;
  const plan = planRuleBindings(rule, limits.limit);
  let inputs: Binding[] = [];
  if (limits.z3) {
    progress?.('Z3 正在为三种草案结论生成候选输入');
    try {
      const result = await budget(limits.timeoutMs, signal, s => solverSamples(rule, host, s, limits.limit));
      report.solver = { status: 'sampled', samples: result.samples };
      inputs = result.inputs;
    } catch { report.solver = { status: 'unavailable' }; }
  } else report.solver = { status: 'disabled' };
  // Preserve the first threshold and its neighbours even when the solver fills the budget.
  if (!inputs.length) return { inputs: plan, exhaustive: plan.exhaustive };
  const boundary = Array.from(plan);
  const ordered = [...boundary.slice(0, 3), ...inputs, ...boundary.slice(3)];
  return { inputs: uniqueCandidates(ordered).slice(0, limits.limit), exhaustive: plan.exhaustive };
}

async function search(report: ProofReport, opts: RunOptions, client?: KernelClient) {
  const { effectiveRule, request: { targets, mode }, limits } = report;
  const { signal, bridge, logicEval, progress, yieldControl, article } = opts;
  const { inputs, exhaustive } = await candidates(report, opts);
  if (signal.aborted) return;
  progress?.('逐组复算草案和上游模型，核实差异');
  const checked = await runTargetSet(effectiveRule, targets, bridge, logicEval, inputs, mode, {
    article, simplify: true, yieldControl, shouldCancel: () => signal.aborted, isExhaustive: exhaustive,
  });
  report.search = multiReport(checked, exhaustive ? '三值全域' : `阈值与确定性候选，最多 ${limits.limit} 组`,
    report.solver.status === 'sampled');
  if (!client || checked.cancelled || signal.aborted || checked.conflictCount === 0) return;
  try {
    await budget(limits.timeoutMs, signal, async stop => {
      for (const cert of report.kernel.obligations) {
        const summary = checked.root ?? checked.nodes.find(n => n.id === cert.id)?.summary;
        const example = summary?.cases[0];
        if (!example) continue;
        if (cert.strategy) {
          cert.strategy = null;
          report.kernel.message = '内核命题与实算出现差异，请复核映射和形式化。';
          continue;
        }
        const goal = instantiate(cert.goal, effectiveRule, example.input);
        if (await client.check(goal, stop) === 'hit') cert.witness = { input: example.input, goal, strategy: 'hit' };
      }
    });
  } catch { report.kernel.message = '实算反例已保留，内核未完成全部反例复核。'; }
}

export async function runProof(input: ProofRequest, opts: RunOptions): Promise<ProofReport> {
  const request = structuredClone(input);
  checkRequest(request);
  const { rule, lean } = request;
  const issue = draftIssue(rule);
  if (issue) throw new Error(issue);
  // An invalid submitted function must not silently turn into a proof about the form instead.
  const effectiveRule = lean === undefined ? rule : parseLeanDraft(rule, lean);
  const { host, signal, bridge, progress } = opts;
  const limits = optionsOf(opts);
  const kernel: ProofReport['kernel'] = {
    status: 'unproved', revision: proofKernel, allowedAxioms: proofAxioms, obligations: [], elapsedMs: 0,
  };
  const report: ProofReport = {
    format: 'sizhi-proof-report', version: proofReportVersion, variables: proofVariables(effectiveRule),
    request, taskSha256: taskDigest(request), effectiveRule,
    upstreamCommit: await bridge.getUpstreamCommit?.().catch(() => 'unknown') ?? 'unknown', kernel, limits,
    solver: { status: 'not-needed' }, cancelled: false,
  };
  const started = performance.now();
  const session: { client?: KernelLease } = {};
  try {
    try {
      await budget(limits.timeoutMs, signal, async stop => {
        progress?.('核对模型版本、变量域、单位和前提');
        const index = await loadIndex(host.source, host.pins, report.upstreamCommit,
          request.targets.models.map(m => m.target.modelId));
        stop.throwIfAborted();
        const pending = await compileGoals({ ...request, rule: effectiveRule }, bridge, index, stop);
        stop.throwIfAborted();
        kernel.version = index.lean;
        kernel.environmentSha256 = index.environmentSha256;
        kernel.indexSha256 = host.pins[proofIndexPath];
        kernel.models = request.targets.models.map(({ target: { modelId: id } }) => ({
          name: `SizhiModel.m${index.models.findIndex(x => x[0] === id)}`, id,
        }));
        kernel.obligations = pending.map(({ id, goal }) => ({ id, goal, proposition: proposition(goal, report.variables), strategy: null }));
        progress?.('Lean 内核正在检查上游声明和依赖公理');
        const client = await acquireKernel(host, index, stop);
        if (stop.aborted) { client.close(); stop.throwIfAborted(); }
        session.client = client;
        for (const [i, cert] of kernel.obligations.entries()) {
          progress?.(`Lean 正在检查命题 ${i + 1} / ${pending.length}`);
          cert.strategy = await client.check(cert.goal, stop);
        }
        if (pending.length && kernel.obligations.every(t => t.strategy)) kernel.status = 'proved';
        else kernel.message = '当前策略未能证明所有命题。';
      });
    } catch (e) {
      session.client?.close();
      session.client = undefined;
      kernel.message = e instanceof Error && !/[\\/]|https?:/i.test(e.message)
        ? e.message.slice(0, 180) : '证明组件不可用，未完成内核检查。';
    }
    kernel.elapsedMs = Math.round(performance.now() - started);
    if (!signal.aborted && kernel.status !== 'proved') await search(report, opts, session.client);
  } finally {
    kernel.heapBytes = session.client?.heap;
    if (signal.aborted) session.client?.close();
    else session.client?.release();
    report.cancelled = signal.aborted || Boolean(report.search?.cancelled);
    if (report.cancelled) {
      kernel.status = 'cancelled';
      kernel.message = '已取消，已完成的检查和实算证据仍保留。';
    }
  }
  return report;
}

type PriorFormat = { format?: unknown; version?: unknown };
export function requireProofVersion(input: unknown, required: 1 | 2 = proofReportVersion) {
  const header = input as PriorFormat;
  if (header?.format !== 'sizhi-proof-report' || !Number.isSafeInteger(header.version)) {
    throw new Error('请提供带格式版本的司直对撞证明报告。');
  }
  if (header.version === required) return;
  if (required === 1) throw new Error('新版重算只接受 v1 证明报告。当前版本报告可直接重放。');
  const help = header.version === 1 ? '也可单独选择新版重算，保留原报告。' : '';
  throw new Error('当前对撞证明报告格式为 v' + proofReportVersion + '。重放此文件需使用支持 v'
    + header.version + ' 的程序和对应证明资源。' + help);
}

/** Import only the original inputs. Neither the reported effective rule nor a
 * supplied proof term is a source of executable input. */
export async function recomputeProof(input: unknown, opts: RunOptions): Promise<ProofReport> {
  requireProofVersion(input, 1);
  const old = input as Pick<ProofReport, 'request' | 'taskSha256'>;
  if (!old.request || old.taskSha256 !== taskDigest(old.request)) throw new Error('旧报告中的任务输入已变化。');
  const request = structuredClone(old.request);
  checkRequest(request);
  const issue = draftIssue(request.rule);
  if (issue) throw new Error(issue);
  if (request.lean !== undefined) {
    const imported = importV1Template(request.rule, request.lean);
    request.lean = leanTemplate(imported);
    // Reparse with the new binder checks before accepting the imported draft.
    const current = parseLeanDraft(request.rule, request.lean);
    if (canonicalJson(draftTerm(imported)) !== canonicalJson(draftTerm(current))) {
      throw new Error('模板转换前后的表达式不同，未执行重算。');
    }
  }
  const fresh = await runProof(request, opts);
  fresh.recomputedFrom = { version: 1, taskSha256: old.taskSha256, reportSha256: sha256Hex(canonicalJson(input)) };
  return fresh;
}

function provenance(value: ProofReport['recomputedFrom']) {
  if (value === undefined) return;
  if (value?.version !== 1 || ![value.taskSha256, value.reportSha256].every(s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s))) {
    throw new Error('新版重算标记无效。');
  }
  return { version: 1 as const, taskSha256: value.taskSha256, reportSha256: value.reportSha256 };
}

/** Replay reconstructs goals from the inputs, rechecks the current build, and never executes a supplied term. */
export async function replayProof(input: unknown, opts: RunOptions): Promise<ProofReport> {
  requireProofVersion(input);
  const raw = input as ProofReport;
  if (!raw.request || raw.taskSha256 !== taskDigest(raw.request)
    || raw.kernel?.revision !== proofKernel || raw.kernel.indexSha256 !== opts.host.pins[proofIndexPath]) {
    throw new Error('不能重放，任务输入、工具链或构建摘要已变化。');
  }
  const origin = provenance(raw.recomputedFrom);
  const fresh = await runProof(raw.request, opts);
  if (origin) fresh.recomputedFrom = origin;
  const statement = (r: ProofReport) => canonicalJson({
    effective: r.effectiveRule, variables: r.variables, commit: r.upstreamCommit, axioms: r.kernel.allowedAxioms,
    models: r.kernel.models, environment: r.kernel.environmentSha256, lean: r.kernel.version,
    goals: r.kernel.obligations.map(c => ({ id: c.id, goal: c.goal, proposition: c.proposition })),
  });
  if (!fresh.cancelled && statement(fresh) !== statement(raw)) throw new Error('重放命题不一致或组件不可用。');
  return fresh;
}
