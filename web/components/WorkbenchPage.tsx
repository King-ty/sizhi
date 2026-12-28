import { useRunGuard } from '../useRunGuard.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { JsonValue, ModelBridge, ModelSpec, ParamSpec } from '../../lib/bridge/types.ts';
import type { DraftRule, Expr, Tri, VarDecl } from '../../lib/ir/types.ts';
import { evalRule } from '../../lib/ir/eval.ts';
import { ruleToZhLines, triToZh, unitToZh } from '../../lib/ir/print.ts';
import type { ModelInputMapping, MappingBinding } from '../../lib/collide/mapping.ts';
import { ResultConversionEditor, UnitSelect } from './ResultConversionEditor.tsx';
import { describeConversion } from '../../lib/collide/result-conversion.ts';
import { buildModelArgs, extractModelConclusion, mappingIssue } from '../../lib/collide/mapping.ts';
import { isConflict, runCollisionBatch, type CollisionSummary, type ConflictMode, type CollisionCase } from '../../lib/collide/engine.ts';
import { generateCandidateBindings } from '../../lib/collide/candidates.ts';
import { minimizeBindingAsync } from '../../lib/collide/minimize.ts';
import { buildReport, renderMarkdownReport, type CollisionReport } from '../../lib/collide/report.ts';
import { generateZ3Bindings } from '../../lib/z3/generate.ts';
import type { Z3WorkerClient } from '../../lib/z3/client.ts';
import { buildStarterForModel } from '../starter.ts';
import { makeBackup, parseBackupJson } from '../state.ts';
import type { WorkspaceSnapshot } from '../state.ts';
import { ParamMappingRow } from './ParamMappingRow.tsx';
import { defaultArgForParam } from '../../lib/bridge/param-defaults.ts';
import { ConditionRow } from './ConditionRow.tsx';
import { downloadTextFile } from './ReportPage.tsx';

interface Props {
  bridge: ModelBridge;
  engine: 'precompute' | 'wasm';
  selectedModelId: string;
  switchingTo: string;
  onSelectModel: (id: string) => void;
  onImportSnapshot: (snap: WorkspaceSnapshot) => void;
  draft: DraftRule;
  setDraft: (d: DraftRule) => void;
  mapping: ModelInputMapping | null;
  setMapping: (m: ModelInputMapping) => void;
  onReport: (r: CollisionReport | null, markdown: string) => void;
  z3ClientRef: { current: Z3WorkerClient | null };
  z3InitRef: { current: boolean };
  modelOptions: { id: string; title: string }[];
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
  const [loadedSpec, setSpec] = useState<ModelSpec | null>(null);
  const spec = !switchingTo && loadedSpec?.id === selectedModelId ? loadedSpec : null;
  const issue = spec && mapping ? mappingIssue(draft, mapping, spec) : '请先选择模型并完成映射。';
  const [runMode, setRunMode] = useState<'exhaustive' | 'sample' | 'z3'>('exhaustive');
  const [conflictMode, setConflictMode] = useState<ConflictMode>('both-opposite');
  const [z3Target, setZ3Target] = useState<'draft-yes' | 'draft-no'>('draft-yes');
  const [z3Max, setZ3Max] = useState(120);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState('尚未运行');
  const [progressRatio, setProgressRatio] = useState<{ done: number; total: number } | null>(null);
  const [summary, setSummary] = useState<CollisionSummary | null>(null);
  const [z3UsedLast, setZ3UsedLast] = useState(false);
  const [runError, setRunError] = useState('');
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState('');
  const [importOk, setImportOk] = useState(false);
  const cancelRef = useRef(false);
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
  }, [beginRun, onReport, switchingTo, selectedModelId, draft, mapping, runMode, conflictMode, z3Target, z3Max, bridge]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedModelId) return;
    bridge.getModelSpec(selectedModelId)
      .then((s) => { if (!cancelled) setSpec(s); })
      .catch(() => { if (!cancelled) setSpec(null); });
    return () => { cancelled = true; };
  }, [bridge, selectedModelId]);

  const applyStarter = (s: ModelSpec) => {
    const st = buildStarterForModel(s);
    setDraft(st.rule);
    setMapping(st.mapping);
  };

  const updateMappingBinding = (argIndex: number, next: MappingBinding) => {
    if (!mapping) return;
    const rest = mapping.bindings.filter((b) => b.argIndex !== argIndex);
    const merged = [...rest, next].sort((a, b) => a.argIndex - b.argIndex);
    setMapping({ ...mapping, bindings: merged });
  };

  const updateParamBindingFor = (argIndex: number): MappingBinding => {
    const found = mapping?.bindings.find((b) => b.argIndex === argIndex);
    return found || { argIndex, source: 'const', constValue: 'negated' };
  };

  const setExprList = (key: 'when' | 'unless', list: Expr[]) => setDraft({ ...draft, [key]: list });

  const addVar = (type: 'tri' | 'int') => {
    const n = draft.vars.length + 1;
    const id = `${type === 'tri' ? 't' : 'v'}${Date.now() % 100000}_${n}`;
    const v: VarDecl = type === 'tri' ? { id, label: `三值条件 ${n}`, type: 'tri' } : { id, label: `数值参数 ${n}`, type: 'int' };
    setDraft({ ...draft, vars: [...draft.vars, v] });
  };

  const asyncCollisionCheck = async (input: Record<string, Tri | number>): Promise<{ ok: boolean; draftC: Tri; modelC: Tri | null }> => {
    if (!mapping) return { ok: false, draftC: 'undetermined', modelC: null };
    const draftC = evalRule(draft, input).conclusion;
    if (draftC === 'undetermined') return { ok: false, draftC, modelC: null };
    const args = buildModelArgs(mapping, input);
    const r = await bridge.run(mapping.modelId, args);
    if (r.status !== 'ok' || r.result === undefined) return { ok: false, draftC, modelC: null };
    const modelC = extractModelConclusion(r.result, mapping.resultExtract, input, spec?.result);
    if (modelC === null) return { ok: false, draftC, modelC: null };
    const conflict = isConflict(draftC, modelC, conflictMode);
    return { ok: conflict, draftC, modelC };
  };

  const runCheck = async () => {
    const current = beginRun();
    setSummary(null);
    onReport(null, '');
    if (!mapping || !spec || issue) {
      setRunError(issue || '请先选择模型并完成映射');
      return;
    }
    setRunning(true);
    setRunError('');
    cancelRef.current = false;
    setProgress('准备输入场景…');
    setProgressRatio(null);
    let z3Used = false;
    try {
      let candidates: Record<string, Tri | number>[] = [];
      let isExhaustive = false;
      let methodLabel = '';

      if (runMode === 'z3') {
        z3Used = true;
        if (!z3ClientRef.current) z3ClientRef.current = new (await import('../../lib/z3/client.ts')).Z3WorkerClient();
        const client = z3ClientRef.current;
        const wasmBase = new URL(`${import.meta.env.BASE_URL || './'}wasm-z3/`.replace(/\/\.\//g, '/'), document.baseURI).href;
        if (!z3InitRef.current) {
          if (!current()) return;
          setProgress('正在加载 Z3 WASM…');
          await client.init(wasmBase);
          z3InitRef.current = true;
        }
        if (!current()) return;
        setProgress('Z3 正在生成测试场景…');
        const numericBounds: Record<string, { lo: number; hi: number }> = {};
        for (const v of draft.vars) if (v.type === 'int') numericBounds[v.id] = { lo: 0, hi: z3Max };
        const gen = await generateZ3Bindings(draft, (req) => client.solve(req), { target: z3Target, count: 60, numericBounds });
        candidates = gen.bindings;
        methodLabel = `Z3 帮出题（目标：草案结论 ${z3Target === 'draft-yes' ? '成立' : '不成立'}）+ 原版模型直调`;
      } else if (runMode === 'exhaustive') {
        const gen = generateCandidateBindings(draft.vars, 20_000);
        candidates = gen.bindings;
        isExhaustive = gen.exhaustive;
        methodLabel = isExhaustive ? '三值输入全组合穷举' : '混合参数边界枚举（非全组合穷举）';
      } else {
        const gen = generateCandidateBindings(draft.vars, 3000);
        candidates = gen.bindings;
        methodLabel = '预计算/参数阶梯样本对撞';
      }

      if (!current()) return;
      setProgress(`开始对撞 0 / ${candidates.length}…`);
      setProgressRatio({ done: 0, total: Math.max(1, candidates.length) });
      const rawSummary = await runCollisionBatch(draft, mapping, bridge, candidates, conflictMode, {
        isExhaustive,
        maxCases: 200,
        shouldCancel: () => !current() || cancelRef.current,
        onProgress: (done, total) => {
          if (!current()) return;
          setProgress(`已运行 ${done} / ${total}`);
          setProgressRatio({ done, total: Math.max(1, total) });
        },
      });

      // Minimize top few counterexamples using live bridge checks.
      if (!current()) return;
      const top: CollisionCase[] = rawSummary.cases.slice(0, 5);
      const minimized: CollisionCase[] = [];
      for (const c of top) {
        const minInput = await minimizeBindingAsync(draft, c.input, async (b) => (await asyncCollisionCheck(b)).ok);
        if (!current()) return;
        const chk = await asyncCollisionCheck(minInput);
        minimized.push({ input: minInput, modelArgs: buildModelArgs(mapping, minInput), draftConclusion: chk.draftC, modelConclusion: chk.modelC ?? c.modelConclusion });
      }
      const finalCases = [...minimized, ...rawSummary.cases.slice(top.length)];
      const finalSummary: CollisionSummary = { ...rawSummary, cases: finalCases, notes: [...rawSummary.notes, '前几条展示的反例已做参数最小化精简'] };

      const report = buildReport({
        generatedAt: new Date().toISOString(),
        upstreamCommit: await getUpstreamCommit(),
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
        mappingTextLines: [...mapping.bindings.map((b) => describeMappingLine(b, draft.vars)),
          `结果判断为 ${describeConversion(mapping.resultExtract, draft.vars)}`],
        summary: finalSummary,
        methodLabel,
        z3Used,
      });
      if (!current()) return;
      const md = renderMarkdownReport(report);
      setSummary(finalSummary);
      setZ3UsedLast(z3Used);
      setProgress(`完成：测试 ${finalSummary.testedCount} 组，确认冲突 ${finalSummary.conflictCount} 处`);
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
    engine,
    rule: draft,
    mapping,
  });
  const backupJsonText = JSON.stringify(currentSnapshot, null, 2);

  const applyImportedText = (text: string) => {
    setImportError('');
    setImportOk(false);
    try {
      const snap = parseBackupJson(text);
      props.onImportSnapshot(snap);
      setImportText(text);
      setImportOk(true);
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="workbench" data-testid="workbench-page">
      <div className="page-grid">
        <section className="panel">
          <h2>1. 上游模型与法源原文</h2>
          <div className="toolbar">
            <select data-testid="workbench-model-select" value={switchingTo || selectedModelId} onChange={(e) => props.onSelectModel(e.target.value)}>
              {props.modelOptions.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
            </select>
            {spec && (
              <button type="button" className="btn" data-testid="regen-starter-btn" onClick={() => applyStarter(spec)}>
                重新生成适配此模型的草案与映射
              </button>
            )}
          </div>
          {spec && (
            <>
              <div className="row-between">
                <span className="mono small">{spec.id}</span>
                <span className={spec.sourceStatus === 'verified' ? 'tag tag-ok' : 'tag tag-warn'} data-testid="workbench-quote-status">
                  {spec.sourceStatus === 'verified' ? '引文已逐字核对 ✓' : spec.quoteVerbatim ? '引文逐字 · 该版该条原文尚未核实' : '引文非逐字'}
                </span>
              </div>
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
          <p className="muted small">参数框旁的口径对应上方作者说明；数值可设 ×系数（如元→分填 100）。</p>
          <div data-testid="mapping-list">
            {spec && mapping && spec.params.map((p) => (
              <div key={p.index}>
                <ParamMappingRow param={p} binding={updateParamBindingFor(p.index)} draftVars={draft.vars} onChange={(next) => updateMappingBinding(p.index, next)} />
                <div className="muted small param-hint">提示：{spec.conclusion.slice(0, 90)}…</div>
              </div>
            ))}
          </div>
          {mapping && spec && <ResultConversionEditor result={spec.result} vars={draft.vars} value={mapping.resultExtract}
            onChange={resultExtract => setMapping({ ...mapping, resultExtract })} />}
          {issue && spec && <p className="error-text" role="alert" data-testid="mapping-issue">{issue}</p>}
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
            <button
              type="button"
              className="btn-small"
              data-testid="toggle-then-btn"
              onClick={() => setDraft({ ...draft, then: draft.then === 'established' ? 'negated' : 'established' })}
            >
              反转结论 then（当前：{triToZh(draft.then)}）
            </button>
          </div>

          <h4>适用条件 when</h4>
          <div data-testid="when-list">
            {draft.when.map((e, i) => (
              <ConditionRow key={i} expr={e} vars={draft.vars} index={i} prefix="when" onChange={(ne) => setExprList('when', draft.when.map((x, j) => (j === i ? ne : x)))} onRemove={() => setExprList('when', draft.when.filter((_, j) => j !== i))} />
            ))}
          </div>
          <button type="button" className="btn-small" data-testid="add-when-btn" onClick={() => {
            const iv = draft.vars.find((v) => v.type === 'int');
            const tv = draft.vars.find((v) => v.type === 'tri');
            if (iv) setExprList('when', [...draft.when, { kind: 'cmp', op: '>=', left: { kind: 'var', name: iv.id }, right: { kind: 'int', value: 20 } }]);
            else if (tv) setExprList('when', [...draft.when, { kind: 'var', name: tv.id }]);
          }}>+ 添加适用条件</button>

          <h4>例外条件 unless（优先于一般规则）</h4>
          <div data-testid="unless-list">
            {draft.unless.map((e, i) => (
              <ConditionRow key={i} expr={e} vars={draft.vars} index={i} prefix="unless" onChange={(ne) => setExprList('unless', draft.unless.map((x, j) => (j === i ? ne : x)))} onRemove={() => setExprList('unless', draft.unless.filter((_, j) => j !== i))} />
            ))}
          </div>
          <button type="button" className="btn-small" data-testid="add-unless-btn" onClick={() => {
            const tv = draft.vars.find((v) => v.type === 'tri');
            if (tv) setExprList('unless', [...draft.unless, { kind: 'var', name: tv.id }]);
          }}>+ 添加例外</button>

          <h2>4. 运行对撞</h2>
          <div className="toolbar wrap">
            <label>模式：</label>
            <select data-testid="run-mode" value={runMode} onChange={(e) => setRunMode(e.target.value as typeof runMode)}>
              <option value="exhaustive">三值全穷举（全域精确）</option>
              <option value="sample">边界样本对撞</option>
              <option value="z3">Z3 帮出题 + 模型直调</option>
            </select>
            <label>冲突口径：</label>
            <select data-testid="conflict-mode" value={conflictMode} onChange={(e) => setConflictMode(e.target.value as ConflictMode)}>
              <option value="both-opposite">双向相反即冲突</option>
              <option value="draft-yes-model-no">草案成立而模型否定</option>
              <option value="draft-no-model-yes">草案否定而模型成立</option>
            </select>
            {runMode === 'z3' && (
              <>
                <label>Z3 目标：</label>
                <select data-testid="z3-target" value={z3Target} onChange={(e) => setZ3Target(e.target.value as typeof z3Target)}>
                  <option value="draft-yes">草案结论成立</option>
                  <option value="draft-no">草案结论不成立</option>
                </select>
                <label>数值上限：</label>
                <input type="number" style={{ width: 80 }} data-testid="z3-max-input" value={z3Max} onChange={(e) => setZ3Max(Number(e.target.value) || 100)} />
              </>
            )}
          </div>
          <div className="toolbar">
            <button type="button" className="btn-primary" data-testid="run-check-btn" disabled={running || !!issue} onClick={runCheck}>
              {running ? '运行中…' : '开始检查'}
            </button>
            <button type="button" className="btn" data-testid="cancel-check-btn" disabled={!running} onClick={() => { cancelRef.current = true; }}>取消</button>
          </div>
          <div className="progress-text" data-testid="progress-text">{progress}</div>
          {progressRatio && <progress data-testid="run-progress-bar" value={progressRatio.done} max={progressRatio.total} style={{ width: '100%' }} />}
          {runError && <div className="error-text" data-testid="run-error">{runError}</div>}

          {spec && <ManualDirectPanel key={spec.id} spec={spec} bridge={bridge} engine={engine} />}
        </section>
      </div>

      {summary && spec && (
        <section className="panel" data-testid="results-section" data-z3-used={z3UsedLast ? 'true' : 'false'} data-engine={engine}>
          <h2>对撞结果</h2>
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
          {z3UsedLast && <div className="ok-text" data-testid="z3-status">Z3 WASM 出题与原版模型对撞已完成，报告已生成。</div>}
          <div className="conflict-cards" data-testid="conflict-cards">
            {summary.validCount > 0 && summary.cases.length === 0 && <div className="muted" data-testid="no-conflict-cards">该输入范围内未找到满足当前冲突口径的组合。</div>}
            {summary.cases.slice(0, 30).map((c, i) => (
              <article className="conflict-card" key={i} data-testid="conflict-card">
                <div className="row-between">
                  <strong>冲突场景 #{i + 1}</strong>
                  <span className="tag">草案：{triToZh(c.draftConclusion)} ｜ 模型：{triToZh(c.modelConclusion)}</span>
                </div>
                <table className="kv-table" data-testid="case-inputs">
                  <tbody>
                    {Object.entries(c.input).map(([k, v]) => (
                      <tr key={k}><th>{k}</th><td>{typeof v === 'number' ? String(v) : triToZh(v)}</td></tr>
                    ))}
                  </tbody>
                </table>
                <details>
                  <summary>对应模型实际参数 JSON</summary>
                  <pre className="small mono">{JSON.stringify(c.modelArgs)}</pre>
                </details>
                <blockquote className="law-quote small-quote" data-testid="card-quote">{spec.quote}</blockquote>
                <details>
                  <summary>中文判定表（草案条件口径与两侧结论）</summary>
                  <table className="kv-table">
                    <tbody>
                      {ruleToZhLines(draft).map((line, idx) => <tr key={idx}><th>草案规则 {idx + 1}</th><td>{line}</td></tr>)}
                      <tr><th>草案结论</th><td>{triToZh(c.draftConclusion)}</td></tr>
                      <tr><th>上游模型结论</th><td>{triToZh(c.modelConclusion)}</td></tr>
                    </tbody>
                  </table>
                </details>
                <button type="button" className="btn-small btn-ghost" data-testid="locate-quote-btn" onClick={() => document.getElementById('workbench-law-quote')?.scrollIntoView({ behavior: 'smooth' })}>
                  定位上方上位法原文
                </button>
              </article>
            ))}
          </div>
        </section>
      )}

      <section className="panel" data-testid="backup-panel">
        <h2>草稿备份与恢复</h2>
        <p className="muted small">草稿已自动保存在本浏览器 localStorage（不上传）。也可导出 JSON 备份或粘贴备份内容恢复。</p>
        <div className="toolbar">
          <button type="button" className="btn" data-testid="export-backup-btn" onClick={() => downloadTextFile('rule-sandbox-backup.json', backupJsonText, 'application/json')}>下载备份 JSON</button>
        </div>
        <label className="block-label">当前备份 JSON（实时）</label>
        <textarea className="code-area" rows={4} readOnly data-testid="backup-json-text" value={backupJsonText} />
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
        {importOk && <div className="ok-text" data-testid="import-success">导入成功，草案与映射已更新并保存到本机浏览器。</div>}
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
      const parsed = JSON.parse(argsText) as unknown;
      if (!Array.isArray(parsed)) throw new Error('请输入 JSON 数组，每个元素对应一个上游模型参数');
      if (parsed.length !== spec.params.length) throw new Error(`参数个数须为 ${spec.params.length} 个，当前为 ${parsed.length} 个`);
      const r = await bridge.run(spec.id, parsed as JsonValue[]);
      if (!current()) return;
      if (r.status !== 'ok') {
        setOutText('');
        setErrText(r.message || '模型未返回结果（预计算模式下超出覆盖范围；可切换到 WASM 现场直调）');
      } else {
        setOutText(JSON.stringify(r.result, null, 2));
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

function describeMappingLine(b: MappingBinding, vars: VarDecl[]): string {
  if (b.source === 'const') return `模型参数 ${b.argIndex + 1} = 固定值 ${JSON.stringify(b.constValue ?? null)}`;
  const v = vars.find((x) => x.id === b.varId);
  return `模型参数 ${b.argIndex + 1} ← 草案变量「${v?.label || b.varId}」${b.factor && b.factor !== 1 ? `（×${b.factor}）` : ''}`;
}

async function getUpstreamCommit(): Promise<string> {
  // Read from manifest fetch through StaticRunner source or fallback marker fetched from static manifest.
  try {
    const resp = await fetch(`${import.meta.env.BASE_URL || './'}model-data/models-index.json`.replace(/([^:]\/)\/+/g, '$1'));
    const j = await resp.json();
    return String(j.upstreamCommit || 'unknown');
  } catch {
    return 'unknown';
  }
}
