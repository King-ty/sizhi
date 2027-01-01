import { modelQuoteLabel, primaryDescription, provisionLabel } from '../../lib/verify/primary-source.ts';
import { resolveFilingClocks } from '../../lib/bridge/filing-clock.ts';
import { calendarWarnings } from '../../lib/bridge/calendar.ts';
import { parseExactJson } from '../../lib/bridge/model-arguments.ts';
import { ProofControls, type ProofSettings } from './ProofControls.tsx';
import { runTargetSet } from '../../lib/collide/multi.ts';
import { multiHeadline, multiReport, renderMultiReport } from '../../lib/collide/multi-report.ts';
import type { TargetSet } from '../../lib/collide/target-set.ts';
import type { LogicEvalFn } from '../../lib/bridge/logic-eval.ts';
import { draftIssue } from '../../lib/ir/validate.ts';
import type { BuilderSession } from '../useBuilderGraph.ts';
import { TargetSetEditor } from './TargetSetEditor.tsx';
import { RuleBranches } from './RuleBranches.tsx';
import { ModelSelect, useModelPicker } from './ModelPicker.tsx';
import { modelTarget, targetIssue, type ModelTarget } from '../../lib/collide/model-target.ts';
import { UnknownModelError } from '../../lib/bridge/index-model-bridge.ts';
import { TargetReview } from './TargetReview.tsx';
import { articleForReport } from '../report-article.ts';
import { reportSources } from '../../lib/collide/report-sources.ts';
import { useRunGuard } from '../useRunGuard.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { JsonValue, ModelBridge, ModelSpec, ParamSpec } from '../../lib/bridge/types.ts';
import type { Binding, DraftRule, VarDecl } from '../../lib/ir/types.ts';
import { ruleToZhLines, triToZh, unitToZh } from '../../lib/ir/print.ts';
import type { ModelInputMapping, MappingBinding } from '../../lib/collide/mapping.ts';
import { ResultConversionEditor, UnitSelect } from './ResultConversionEditor.tsx';
import { describeConversion } from '../../lib/collide/result-conversion.ts';
import { mappingIssue } from '../../lib/collide/mapping.ts';
import { conflictLabels, relationLabels, cancelSummary, evaluateComparison, runCollisionBatch, type CollisionSummary, type ConflictMode } from '../../lib/collide/engine.ts';
import { planRuleBindings, type CandidatePlan } from '../../lib/collide/candidates.ts';
import { simplifyConfirmed } from '../../lib/collide/minimize.ts';
import { buildReport, comparisonLine, countLine, renderMarkdownReport } from '../../lib/collide/report.ts';
import { z3Targets, type Z3Target } from '../../lib/z3/smt-term.ts';
import { generateZ3Bindings } from '../../lib/z3/generate.ts';
import type { Z3WorkerClient } from '../../lib/z3/client.ts';
import { makeBackup, parseBackupJson } from '../state.ts';
import type { WorkspaceSnapshot } from '../state.ts';
import { bindingRatio, conversionLine } from '../../lib/collide/input-conversion.ts';
import { conversionText } from '../../lib/ir/unit-scale.ts';
import { ConversionExample, ParamMappingRow } from './ParamMappingRow.tsx';
import { defaultArgForParam } from '../../lib/bridge/param-defaults.ts';
import { ConditionEditor } from './ConditionEditor.tsx';
import { downloadTextFile, type WorkbenchReport } from './ReportPage.tsx';

interface Props {
  draftId: string;
  builder?: BuilderSession;
  logicEval: LogicEvalFn;
  targets?: TargetSet;
  setTargets: (next: TargetSet) => void;
  migrateTargets: (next: TargetSet) => void;
  target?: ModelTarget;
  onMigrate: (target: ModelTarget, mapping: ModelInputMapping) => void;
  bridge: ModelBridge;
  engine: 'precompute' | 'wasm';
  selectedModelId: string;
  switchingTo: string;
  onSelectModel: (id: string) => void;
  onImportSnapshot: (snap: WorkspaceSnapshot) => string;
  draft: DraftRule;
  setDraft: (d: DraftRule) => void;
  forkDraft: (draft: DraftRule) => void;
  mapping: ModelInputMapping | null;
  setMapping: (m: ModelInputMapping) => void;
  onReport: (r: WorkbenchReport | null, markdown: string) => void;
  z3ClientRef: { current: Z3WorkerClient | null };
  z3InitRef: { current: boolean };
}

const LEVEL_TEXT: Record<string, string> = {
  incomplete: '分析未完成',
  'no-valid-comparison': '本轮没有有效比较',
  exhaustive: '已穷举全域（该输入域全部组合均已验证）',
  'counterexample-confirmed': '反例已确认（存在具体冲突输入）',
  'no-conflict-found': '本轮未发现冲突',
};

export function WorkbenchPage(props: Props) {
  const { bridge, engine, selectedModelId, draft, setDraft, mapping, setMapping, z3ClientRef, z3InitRef } = props;
  const { switchingTo, onReport } = props;
  const picker = useModelPicker(bridge);
  const preview = useMemo(() => !draftIssue(draft) ? Array.from(planRuleBindings(draft, 1))[0] : undefined, [draft]);
  const [attempt, setAttempt] = useState(0);
  const [check, setCheck] = useState<{ id: string; attempt: number; loaded?: ModelSpec; actual?: ModelTarget; problem?: string }>();
  const checked = !switchingTo && check?.id === selectedModelId && check.attempt === attempt ? check : undefined;
  const review = checked?.problem ?? (checked?.actual ? targetIssue(props.target, checked.actual, mapping) : null);
  const spec = review ? null : checked?.loaded ?? null;
  const multi = props.targets && props.targets.mode !== 'single' ? props.targets : undefined;

  const issue = multi ? draftIssue(draft) || (multi.mode === 'combined' && !multi.formula ? '组合关系尚未选择。' : null)
    : spec && mapping ? mappingIssue(draft, mapping, spec) : '请先核对模型并完成映射。';
  const [runMode, setRunMode] = useState<'exhaustive' | 'sample' | 'z3'>('exhaustive');
  const [conflictMode, setConflictMode] = useState<ConflictMode>('both-opposite');
  const [z3Target, setZ3Target] = useState<Z3Target>('draft-any');
  const [z3Max, setZ3Max] = useState(120);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState('尚未运行');
  const [progressRatio, setProgressRatio] = useState<{ done: number; total: number } | null>(null);
  const [summary, setSummary] = useState<CollisionSummary | null>(null);
  const [z3UsedLast, setZ3UsedLast] = useState(false);
  const [runError, setRunError] = useState('');
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState('');
  const [importId, setImportId] = useState('');
  const cancelRef = useRef<AbortController | null>(null);
  const beginRun = useRunGuard();
  useLayoutEffect(() => {
    beginRun();
    setSummary(null);
    onReport(null, '');
    setRunning(false);
    setRunError('');
    setProgressRatio(null);
    setProgress('尚未运行');
    setZ3UsedLast(false);
    return () => cancelRef.current?.abort();
  }, [props.draftId, props.targets, checked, beginRun, onReport, switchingTo, selectedModelId, draft, mapping, runMode, conflictMode, z3Target, z3Max, bridge]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedModelId) return;
    const id = selectedModelId;
    Promise.all([bridge.getModelSpec(id), bridge.getUpstreamCommit?.()])
      .then(([loaded, commit]) => {
        if (!cancelled) setCheck({ id, attempt, loaded, actual: modelTarget(loaded, commit ?? 'unknown') });
      })
      .catch(error => {
        if (!cancelled) setCheck({ id, attempt, problem: error instanceof UnknownModelError
          ? '原目标不在当前目录中。' : '当前模型的规格或版本无法读取，请重试。' });
      });
    return () => { cancelled = true; };
  }, [bridge, selectedModelId, attempt]);

  const updateMappingBinding = (argIndex: number, next: MappingBinding) => {
    if (!mapping) return;
    const rest = mapping.bindings.filter((b) => b.argIndex !== argIndex);
    const merged = [...rest, next].sort((a, b) => a.argIndex - b.argIndex);
    setMapping({ ...mapping, bindings: merged });
  };

  const updateParamBindingFor = (argIndex: number): MappingBinding => {
    const found = mapping?.bindings.find((b) => b.argIndex === argIndex);
    return found || { argIndex, source: 'const' };
  };

  const addVar = (type: 'tri' | 'int') => {
    const n = draft.vars.length + 1;
    const id = `${type === 'tri' ? 't' : 'v'}${Date.now() % 100000}_${n}`;
    const v: VarDecl = type === 'tri' ? { id, label: `三值条件 ${n}`, type: 'tri' } : { id, label: `数值参数 ${n}`, type: 'int' };
    setDraft({ ...draft, vars: [...draft.vars, v] });
  };

  const cancelCheck = () => {
    cancelRef.current?.abort();
    setProgress('正在停止，整理已运行的结果…');
  };

  const runCheck = async (proof?: ProofSettings) => {
    const current = beginRun();
    setSummary(null);
    onReport(null, '');
    if (!proof?.replay && (issue || (!multi && (!mapping || !spec)))) {
      setRunError(issue || '请先选择模型并完成映射');
      return;
    }
    setRunning(true);
    setRunError('');
    const controller = new AbortController();
    cancelRef.current = controller;
    const shouldCancel = () => !current() || controller.signal.aborted;
    const yieldControl = () => new Promise<void>(resolve => setTimeout(resolve, 0));
    setProgress('准备输入场景…');
    setProgressRatio(null);
    const z3Used = runMode === 'z3';
    try {
      if (proof) {
        const [{ runProof, replayProof, recomputeProof }, { renderProof, proofHeadline }, { webProofHost }, { webResources }] = await Promise.all([
          import('../../lib/proof/run.ts'), import('../../lib/proof/report.ts'), import('../proof-host.ts'), import('../versioned-resources.ts'),
        ]);
        if (!current()) return;
        const options = {
          bridge, logicEval: props.logicEval, host: webProofHost(webResources()), signal: controller.signal,
          yieldControl, z3: proof.z3, limit: proof.limit, timeoutMs: proof.timeoutMs,
          progress: (s: string) => { if (!shouldCancel()) setProgress(s); },
          article: (model: ModelSpec, commit: string) => articleForReport(model, commit, controller.signal),
        };
        let saved;
        if (proof.replay) {
          saved = parseExactJson(await proof.replay.text(), '请提供有效的司直证明报告 JSON。');
          if (!current()) return;
        }
        const result = proof.replay ? await (proof.recompute ? recomputeProof : replayProof)(saved, options) : await runProof({
          rule: draft, targets: multi ?? {
            version: 1, mode: 'single', models: [{ id: 'm1', mapping: mapping!, target: props.target! }],
          }, mode: conflictMode, knownNat: proof.knownNat, lean: proof.lean,
        }, options);
        if (!current()) return;
        setProgress(proofHeadline(result));
        onReport(result, renderProof(result));
        return;
      }
      const upstreamCommit = await bridge.getUpstreamCommit?.().catch(() => 'unknown') ?? 'unknown';
      if (!current()) return;
      const article = spec && !multi ? articleForReport(spec, upstreamCommit, controller.signal) : null;
      let candidates: CandidatePlan | Binding[] = [];
      let isExhaustive = false;
      let methodLabel = '';
      if (runMode === 'z3') {
        methodLabel = `Z3 帮出题（${z3Targets[z3Target]}，整数范围 0 到 ${z3Max}，最多 60 组）+ 原版模型直调`;
        const disposeWorker = () => {
          z3ClientRef.current?.dispose();
          z3ClientRef.current = null;
          z3InitRef.current = false;
        };
        controller.signal.addEventListener('abort', disposeWorker, { once: true });
        try {
          const { Z3WorkerClient } = await import('../../lib/z3/client.ts');
          if (!shouldCancel()) {
            const client = z3ClientRef.current ??= new Z3WorkerClient();
            if (!z3InitRef.current) {
              setProgress('正在加载 Z3 WASM…');
              const { webResources } = await import('../versioned-resources.ts');
              const source = webResources();
              const glue = await source.readBytes('wasm-z3/z3_bridge.mjs');
              const binary = await source.readBytes('wasm-z3/z3_bridge.wasm');
              if (!shouldCancel()) await client.init(glue, binary);
              if (!shouldCancel()) z3InitRef.current = true;
            }
            if (!shouldCancel()) {
              setProgress('Z3 正在生成测试场景…');
              const numericBounds: Record<string, { lo: number; hi: number }> = {};
              for (const v of draft.vars) if (v.type === 'int') numericBounds[v.id] = { lo: 0, hi: z3Max };
              const gen = await generateZ3Bindings(draft, req => client.solve(req), { target: z3Target, count: 60, numericBounds, shouldCancel });
              candidates = gen.bindings;
            }
          }
        } catch (error) {
          if (!shouldCancel()) {
            disposeWorker();
            throw error;
          }
        } finally {
          controller.signal.removeEventListener('abort', disposeWorker);
        }
      } else {
        const plan = planRuleBindings(draft, runMode === 'sample' ? 3000 : 20_000);
        candidates = plan;
        isExhaustive = runMode === 'exhaustive' && plan.exhaustive;
        methodLabel = isExhaustive ? '三值输入全组合穷举' : '参数阶梯与阈值抽样';
      }

      if (!current()) return;
      const planned = Array.isArray(candidates) ? candidates.length : candidates.plannedCount;
      setProgress(`开始对撞 0 / ${planned}…`);
      setProgressRatio({ done: 0, total: Math.max(1, planned) });
      const options = {
        isExhaustive, maxCases: 200, shouldCancel, yieldControl,
        onProgress: (done: number, total: number) => {
          if (shouldCancel() || (done % 64 !== 0 && done !== total)) return;
          setProgress(`已运行 ${done} / ${total}`);
          setProgressRatio({ done, total: Math.max(1, total) });
        },
      };
      if (multi) {
        const result = await runTargetSet(draft, multi, bridge, props.logicEval, candidates, conflictMode, {
          ...options, simplify: true, article: (model, commit) => articleForReport(model, commit, controller.signal),
        });
        if (!current()) return;
        const report = multiReport(result, methodLabel, z3Used);
        props.onReport(report, renderMultiReport(report));
        setProgress(multiHeadline(report));
        return;
      }
      if (!mapping || !spec || !article) throw new Error('请核对模型与参数映射。');
      const rawSummary = await runCollisionBatch(draft, mapping, bridge, candidates, conflictMode, options);

      if (!current()) return;
      if (!shouldCancel() && rawSummary.cases.length) setProgress('正在复核简化的反例…');
      const simplified = await simplifyConfirmed(draft, rawSummary,
        input => evaluateComparison(draft, mapping, bridge, spec, input), { shouldCancel, yieldControl });
      const sources = reportSources(spec, await article);
      if (!current()) return;
      const finalSummary = shouldCancel() ? cancelSummary(simplified) : simplified;
      const report = buildReport({
        generatedAt: new Date().toISOString(),
        upstreamCommit,
        sources,
        draftTitle: draft.title,
        draftSummaryLines: ruleToZhLines(draft),
        modelId: spec.id,
        modelTitle: `${spec.lawTitle || spec.lawId} 第 ${spec.article} 条（${spec.edition}）`,
        sourceStatus: spec.sourceStatus,
        quoteLocation: spec.quoteLocation,
        quoteVerbatim: spec.quoteVerbatim,
        modelQuote: spec.quote,
        quoteSourceFile: spec.quoteSourceFile,
        quoteFileSha256: spec.quoteFileSha256,
        modelParamLines: spec.params.map((p) => `参数 ${p.index + 1}（${p.name}）：类型 ${p.typeLabel}${p.unit && p.unit !== 'none' ? `，单位 ${unitToZh(p.unit)}` : ''}`),
        conversion: mapping.resultExtract,
        mappingTextLines: [...mapping.bindings.map((b) => describeMappingLine(b, draft.vars, spec, mapping.bindings)),
          `结果判断为 ${describeConversion(mapping.resultExtract, draft.vars)}`],
        summary: finalSummary,
        methodLabel,
        z3Used,
      });
      if (!current()) return;
      const md = renderMarkdownReport(report);
      setSummary(finalSummary);
      setZ3UsedLast(z3Used);
      setProgress(`${finalSummary.cancelled ? '已取消，分析未完成' : '运行结束'}。已测 ${finalSummary.completedCount} 组，确认冲突 ${finalSummary.conflictCount} 处。`);
      props.onReport(report, md);
    } catch (e) {
      if (!current()) return;
      setRunError(e instanceof Error ? e.message : String(e));
      setProgress('运行失败');
    } finally {
      if (current()) {
        setRunning(false);
        setProgressRatio(null);
      }
    }
  };

  const currentSnapshot: WorkspaceSnapshot = makeBackup({
    selectedModelId,
    target: props.target,
    targets: props.targets,
    engine,
    rule: draft,
    mapping,
  });
  const backupJsonText = JSON.stringify(currentSnapshot, null, 2);

  const applyImportedText = (text: string) => {
    setImportError('');
    setImportId('');
    try {
      const snap = parseBackupJson(text);
      setImportId(props.onImportSnapshot(snap));
      setImportText(text);
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="workbench" data-testid="workbench-page">
      <div className="page-grid">
        <section className="panel">
          <h2>1. 上游模型与法源原文</h2>
          <div className="toolbar wrap">
            <label>对照方式
              <select value={props.targets?.mode ?? 'single'} data-testid="target-mode"
                onChange={e => {
                  const mode = e.target.value as TargetSet['mode'];
                  if (props.targets) props.setTargets({ ...props.targets, mode });
                  else if (checked?.actual && mapping) props.setTargets({ version: 1, mode, models: [
                    { id: 'm1', target: checked.actual, mapping: structuredClone(mapping) },
                  ] });
                }}>
                <option value="single">单模型</option>
                <option value="separate" disabled={!props.targets && (!spec || !mapping)}>逐模型对撞</option>
                <option value="combined" disabled={!props.targets && (!spec || !mapping)}>整体组合对撞</option>
              </select>
            </label>
          </div>
          {multi ? <>
            <TargetSetEditor key={props.draftId} draft={draft} bridge={bridge} builder={props.builder}
              targets={multi} change={props.setTargets} migrate={props.migrateTargets} />
            {issue && <p className="error-text" role="alert">{issue}</p>}
          </> : <>
            <div className="toolbar">
              <ModelSelect picker={picker} kind="workbench" selected={switchingTo || selectedModelId} onSelect={props.onSelectModel} />
              {spec && (
                <button type="button" className="btn" data-testid="regen-starter-btn" onClick={() => props.onSelectModel(spec.id)}>
                  另建此模型的示例草案
                </button>
              )}
            </div>
            {review && <TargetReview key={props.draftId} bridge={bridge} selectedId={selectedModelId}
              saved={props.target} mapping={mapping} reason={review} onConfirm={props.onMigrate} retry={() => setAttempt(n => n + 1)} />}
            {spec && (
              <>
                <div className="row-between">
                  <span className="mono small">{spec.id}</span>
                  <span className={spec.sourceStatus === 'verified' ? 'tag tag-ok' : 'tag tag-warn'} data-testid="workbench-quote-status">
                    {spec.sourceStatus === 'verified' ? '构建时引文与声明出处一致' : spec.quoteVerbatim ? '引文逐字 · 该版该条原文尚未核实' : modelQuoteLabel(spec)}
                  </span>
                </div>
                <p className="small">模型声明《{spec.lawTitle || spec.lawId}》{spec.edition} {provisionLabel(spec)}。{primaryDescription(spec.primarySource)}</p>
                <blockquote className="law-quote" id="workbench-law-quote" data-testid="workbench-model-quote">{spec.quote}</blockquote>
                <details>
                  <summary>作者结论口径与外部事实说明</summary>
                  <p>{spec.conclusion}</p>
                  {spec.externalFacts && <p className="muted">外部事实：{spec.externalFacts}</p>}
                  <p className="muted">预计算方式：{spec.precomputeMode === 'exhaustive' ? '全域穷举表' : '边界样本表'}；当前引擎：{engine === 'wasm' ? 'WASM 现场直调' : '预计算表'}</p>
                </details>
              </>
            )}

            <h3>2. 变量映射（草案变量 ↔ 模型参数）</h3>
            <p className="muted small">请核对变量和参数的含义。数值按两端声明的单位自动换算，不能精确表示的输入会列为未完成。</p>
            <div data-testid="mapping-list">
              {spec && mapping && spec.params.map((p) => (
                <div key={p.index}>
                  <ParamMappingRow param={p} pending={!mapping.bindings.some(b => b.argIndex === p.index)} binding={updateParamBindingFor(p.index)} draftVars={draft.vars} preview={preview} bindings={mapping.bindings} onChange={(next) => updateMappingBinding(p.index, next)} />
                  <div className="muted small param-hint">提示：{spec.conclusion.slice(0, 90)}…</div>
                </div>
              ))}
            </div>
            {mapping && spec && <ResultConversionEditor result={spec.result} vars={draft.vars} value={mapping.resultExtract}
              onChange={resultExtract => setMapping({ ...mapping, resultExtract })} />}
            {issue && spec && <p className="error-text" role="alert" data-testid="mapping-issue">{issue}</p>}
          </>}
        </section>

        <section className="panel">
          <h2>3. 规则草案（IR 编辑器）</h2>
          <label className="block-label">草案标题</label>
          <input type="text" className="full-width" data-testid="rule-title-input" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />

          <h4>草案变量</h4>
          <div data-testid="draft-vars">
            {draft.vars.map((v) => (
              <div className="var-row" key={v.id} data-testid="draft-var-row" data-var-id={v.id}>
                <code>{v.id}</code>
                <input
                  type="text"
                  data-testid={`var-label-${v.id}`}
                  value={v.label}
                  onChange={(e) => setDraft({ ...draft, vars: draft.vars.map((x) => x.id === v.id ? { ...x, label: e.target.value } : x) })}
                />
                {v.type === 'int' ? <UnitSelect label={`${v.label}单位`} value={v.unit ?? 'none'}
                  onChange={unit => setDraft({ ...draft, vars: draft.vars.map(x => x.id === v.id ? { ...x, unit } : x) })} />
                  : <span className="tag">三值</span>}
              </div>
            ))}
          </div>
          <div className="toolbar">
            <button type="button" className="btn-small" data-testid="add-tri-var-btn" onClick={() => addVar('tri')}>+ 三值变量</button>
            <button type="button" className="btn-small" data-testid="add-int-var-btn" onClick={() => addVar('int')}>+ 数值变量</button>
          </div>
          <RuleBranches rule={draft} change={setDraft} fork={props.forkDraft} />

          <ConditionEditor key={props.draftId} rule={draft} change={setDraft} />

          <details className="rule-preview">
            <summary>预览草案规则</summary>
            <div data-testid="rule-preview">{ruleToZhLines(draft).map((line, i) => <p className="small" key={i}>{line}</p>)}</div>
          </details>

          <h2>4. 检查草案</h2>
          <div className="toolbar">
            <label htmlFor="compare-proof">冲突口径</label>
            <select id="compare-proof" data-testid="conflict-mode" value={conflictMode} onChange={e => setConflictMode(e.target.value as ConflictMode)}>
              {Object.entries(conflictLabels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select>
          </div>
          <ProofControls key={"proof-" + props.draftId} rule={draft} running={running} disabled={!!issue} run={runCheck}
            invalidate={() => { onReport(null, ''); setSummary(null); setProgress('尚未运行'); setRunError(''); }} />
          <h3>普通对撞</h3>
          <p className="small">只比较选定场景的实算结果。没有发现冲突不能替代证明。</p>
          <div className="toolbar wrap">
            <label>模式：</label>
            <select data-testid="run-mode" value={runMode} onChange={(e) => setRunMode(e.target.value as typeof runMode)}>
              <option value="exhaustive">三值全穷举（全域精确）</option>
              <option value="sample">边界样本对撞</option>
              <option value="z3">Z3 帮出题 + 模型直调</option>
            </select>
            {runMode === 'z3' && (
              <>
                <label>Z3 目标：</label>
                <select data-testid="z3-target" value={z3Target} onChange={(e) => setZ3Target(e.target.value as typeof z3Target)}>
                  {Object.entries(z3Targets).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
                </select>
                <label>数值上限：</label>
                <input type="number" style={{ width: 80 }} data-testid="z3-max-input" value={z3Max} onChange={(e) => setZ3Max(Number(e.target.value))} />
              </>
            )}
          </div>
          <div className="toolbar">
            <button type="button" className="btn" data-testid="run-check-btn" disabled={running || !!issue} onClick={() => runCheck()}>
              {running ? '运行中…' : '运行普通对撞'}
            </button>
            <button type="button" className="btn" data-testid="cancel-check-btn" disabled={!running} onClick={cancelCheck}>取消</button>
          </div>
          <div className="progress-text" data-testid="progress-text">{progress}</div>
          {progressRatio && <progress data-testid="run-progress-bar" value={progressRatio.done} max={progressRatio.total} style={{ width: '100%' }} />}
          {runError && <div className="error-text" data-testid="run-error">{runError}</div>}

          {!multi && spec && <ManualDirectPanel key={props.draftId + spec.id} spec={spec} bridge={bridge} engine={engine} />}
        </section>
      </div>

      {summary && spec && (
        <section className="panel" data-testid="results-section" data-z3-used={z3UsedLast ? 'true' : 'false'} data-engine={engine}>
          <h2>对撞结果</h2>
          <ConversionExample summary={summary} />
          {summary.cancelled && <p role="status" className="warn-text">已取消，分析未完成</p>}
          <p data-testid="run-counts">{countLine(summary)}</p>
          <p data-testid="comparison-mode">{comparisonLine(summary)}</p>
          {summary.otherDifferences.length > 0 && <details data-testid="other-differences">
            <summary>未计入冲突的其他差异（{summary.differenceCount - summary.conflictCount} 组）</summary>
            {summary.otherDifferences.slice(0, 30).map((c, i) => <p key={i}>
              <strong>{relationLabels[c.relation]}</strong> · 草案{triToZh(c.draftConclusion)} · 模型{triToZh(c.modelConclusion)}
              <br /><code>{JSON.stringify(c.input)}</code>
            </p>)}
            {summary.otherDifferences.length > 30 && <p>页面预览前 30 组，更多示例见导出报告。</p>}
          </details>}
          <div className="summary-cards">
            <div className="stat-box" data-testid="evidence-level" data-level={summary.evidenceLevel}>{LEVEL_TEXT[summary.evidenceLevel]}</div>
            <div className="stat-box">冲突处数：<strong data-testid="conflict-count">{summary.conflictCount}</strong></div>
            <div className="stat-box">已测试输入：<strong data-testid="tested-count">{summary.testedCount}</strong></div>
            <div className="stat-box" data-testid="uncovered-count">超出覆盖未计：{summary.uncoveredCount}</div>
          </div>
          <p className="small" data-testid="comparison-counts">
            有效比较 {summary.validCount} 组，其中含未确定 {summary.unknownCount} 组。执行失败 {summary.executionFailureCount} 组，提取失败 {summary.extractionFailureCount} 组。
          </p>
          {summary.failures.length > 0 && <details data-testid="comparison-failures"><summary>查看未完成的输入示例</summary>
            <ul>{summary.failures.map(f => <li key={f.index}>输入 #{f.index} · {f.reason}</li>)}</ul>
          </details>}
          {z3UsedLast && !summary.cancelled && <div className="ok-text" data-testid="z3-status">Z3 WASM 出题与原版模型对撞已完成，报告已生成。</div>}
          <div className="conflict-cards" data-testid="conflict-cards">
            {summary.validCount > 0 && summary.cases.length === 0 && <div className="muted" data-testid="no-conflict-cards">该输入范围内未找到满足当前冲突口径的组合。</div>}
            {summary.cases.slice(0, 30).map((c, i) => (
              <article className="conflict-card" key={i} data-testid="conflict-card">
                <div className="row-between">
                  <strong>冲突场景 #{i + 1} · {relationLabels[c.relation]}</strong>
                  <span className="tag">草案：{triToZh(c.draftConclusion)} ｜ 模型：{triToZh(c.modelConclusion)}</span>
                </div>
                <table className="kv-table" data-testid="case-inputs" tabIndex={0} aria-label="场景输入">
                  <tbody>
                    {Object.entries(c.input).map(([k, v]) => (
                      <tr key={k}><th>{k}</th><td>{typeof v === 'number' ? String(v) : triToZh(v)}</td></tr>
                    ))}
                  </tbody>
                </table>
                {c.conversions?.map((item, j) => <p className="small loc-line" key={j}>{conversionLine(item)}</p>)}
                {c.simplified && <details><summary>经实算复核的简化输入</summary><pre>{JSON.stringify(c.simplified.input, null, 2)}</pre></details>}
                <details>
                  <summary>对应模型实际参数 JSON</summary>
                  <pre className="small mono">{JSON.stringify(c.modelArgs)}</pre>
                </details>
                <blockquote className="law-quote small-quote" data-testid="card-quote">{spec.quote}</blockquote>
                <details>
                  <summary>中文判定表（草案条件口径与两侧结论）</summary>
                  <table className="kv-table" tabIndex={0} aria-label="对撞结果">
                    <tbody>
                      {ruleToZhLines(draft).map((line, idx) => <tr key={idx}><th>草案规则 {idx + 1}</th><td>{line}</td></tr>)}
                      <tr><th>草案结论</th><td>{triToZh(c.draftConclusion)}</td></tr>
                      <tr><th>上游模型结论</th><td>{triToZh(c.modelConclusion)}</td></tr>
                    </tbody>
                  </table>
                </details>
                <button type="button" className="btn-small btn-ghost" data-testid="locate-quote-btn" onClick={() => document.getElementById('workbench-law-quote')?.scrollIntoView({ behavior: 'smooth' })}>
                  定位模型自带文字
                </button>
              </article>
            ))}
          </div>
        </section>
      )}

      <section className="panel" data-testid="backup-panel">
        <h2>草稿备份与恢复</h2>
        <p className="muted small">本机自动保存状态见工作区。备份包含当前草案、目标与映射，JSON 未加密。导入备份或多模型报告时另建一份，只恢复输入，结论需重新运行。</p>
        <div className="toolbar">
          <button type="button" className="btn" data-testid="export-backup-btn" disabled={!!switchingTo} onClick={() => downloadTextFile('rule-sandbox-backup.json', backupJsonText, 'application/json')}>下载备份 JSON</button>
        </div>
        <label className="block-label">当前备份 JSON（实时）</label>
        <textarea className="code-area" rows={4} readOnly data-testid="backup-json-text"
          data-model={switchingTo ? '' : selectedModelId} aria-busy={!!switchingTo} value={switchingTo ? '' : backupJsonText} />
        <label className="block-label">粘贴备份 JSON 以恢复</label>
        <textarea className="code-area" rows={4} data-testid="import-json-text" value={importText} onChange={(e) => setImportText(e.target.value)} placeholder='粘贴带 "format": "rule-sandbox" 标识的备份 JSON…' />
        <div className="toolbar">
          <button type="button" className="btn-primary" data-testid="apply-import-btn" onClick={() => applyImportedText(importText)}>应用导入</button>
          <input type="file" accept="application/json" data-testid="import-file-input" onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f) applyImportedText(await f.text());
          }} />
        </div>
        {importError && <div className="error-text" data-testid="import-error">{importError}</div>}
        {importId === props.draftId && spec && <div className="ok-text" data-testid="import-success">已作为独立草案读入。保存状态请看工作区，目标和映射请在运行前核对。</div>}
      </section>
    </div>
  );
}

function sampleJsonForParam(p: ParamSpec): JsonValue {
  return defaultArgForParam(p);
}

function ManualDirectPanel({ spec, bridge, engine }: { spec: ModelSpec; bridge: ModelBridge; engine: 'precompute' | 'wasm' }) {
  const [argsText, setArgsText] = useState(() => JSON.stringify(spec.params.map(sampleJsonForParam)));
  const [outText, setOutText] = useState('');
  const [errText, setErrText] = useState('');
  const [busy, setBusy] = useState(false);

  const beginManual = useRunGuard();
  useLayoutEffect(() => {
    beginManual();
    setBusy(false);
    setOutText('');
    setErrText('');
  }, [beginManual, argsText, spec]);
  const runManual = async () => {
    const current = beginManual();
    setOutText('');
    setBusy(true);
    setErrText('');
    try {
      const parsed = parseExactJson(argsText);
      if (!Array.isArray(parsed)) throw new Error('请输入 JSON 数组，每个元素对应一个上游模型参数');
      if (parsed.length !== spec.params.length) throw new Error(`参数个数须为 ${spec.params.length} 个，当前为 ${parsed.length} 个`);
      const { args, conversions } = resolveFilingClocks(spec.params, parsed as JsonValue[]);
      const r = await bridge.run(spec.id, args);
      if (!current()) return;
      if (r.status !== 'ok') {
        setOutText('');
        setErrText(r.message || '模型未返回结果（预计算模式下超出覆盖范围；可切换到 WASM 现场直调）');
      } else {
        setOutText([JSON.stringify(r.result, null, 2), ...conversions.map(c => c.calculation)].join('\n'));
        setErrText(calendarWarnings(spec.id, spec.params, args).map(w => w.reason).join(' '));
      }
    } catch (e) {
      if (!current()) return;
      setOutText('');
      setErrText(e instanceof Error ? e.message : String(e));
    } finally {
      if (current()) setBusy(false);
    }
  };

  return (
    <div className="manual-direct-box" data-testid="manual-direct-panel">
      <h4>手动填参直调原版模型（当前引擎：{engine === 'wasm' ? 'WASM 现场直调' : '预计算表'}）</h4>
      <p className="muted small">直接编辑参数 JSON 数组，不经过草案映射，立即调用上方模型本体。参数顺序：{spec.params.map((p) => `${p.index + 1}:${p.typeLabel}`).join('，') || '无参数'}。</p>
      <textarea className="code-area" rows={2} data-testid="manual-args-input" value={argsText} onChange={(e) => setArgsText(e.target.value)} />
      <div className="toolbar">
        <button type="button" className="btn-small btn-primary" data-testid="manual-run-btn" disabled={busy} onClick={runManual}>{busy ? '调用中…' : '直接调用模型'}</button>
      </div>
      {outText && <pre className="small mono manual-out" data-testid="manual-result">{outText}</pre>}
      {errText && <div className="error-text" data-testid="manual-error">{errText}</div>}
    </div>
  );
}

function describeMappingLine(b: MappingBinding, vars: VarDecl[], spec: ModelSpec, bindings: MappingBinding[]): string {
  if (b.source === 'const') return `模型参数 ${b.argIndex + 1} = 固定值 ${JSON.stringify(b.constValue ?? null)}`;
  const v = vars.find((x) => x.id === b.varId);
  const param = spec.params[b.argIndex];
  const ratio = param && v?.type === 'int' && !b.fieldPath?.length ? bindingRatio(param, v, b.factor, bindings) : undefined;
  const unit = ratio && typeof ratio !== 'string' ? '（' + conversionText(ratio) + '）' : '';
  return `模型参数 ${b.argIndex + 1} ← 草案变量「${v?.label || b.varId}」${unit}`;
}
