import { useRunGuard } from '../useRunGuard.ts';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ModelBridge } from '../../lib/bridge/types.ts';
import { SelfCheckFailure } from '../../lib/selfcheck/failure.ts';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import type { SelfCheckReport } from '../../lib/selfcheck/types.ts';
import type { DemoStory } from '../../lib/selfcheck/story-types.ts';
import type { CorpusBundle } from '../../lib/verify/types.ts';
import type { CorpusPackResolver } from '../../lib/verify/citation.ts';
import { getWebCorpusResolver, loadWebCorpusBundle } from '../corpus-loader.ts';
import { makeWebLogicEvalFn } from '../wasm-loader.ts';
import { SelfCheckReportView } from './SelfCheckReportView.tsx';
import { SELF_CHECK_STORIES } from '../selfcheck-demos.ts';

interface Props {
  wasmBridge: ModelBridge | null;
  wasmReady: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const STEP_TITLES_A = [
  '虚构案情与 Agent 初始回答',
  'Agent 提交论据包自证（被打回）',
  'Agent 按 help 修正论据与引文',
  '再次自证（验证通过与消元）',
  '给用户准确且如实说明前提的回答',
];

const STEP_TITLES_B = [
  '虚构案情与待判断的关键事实',
  '首次自证（验证通过并做参数消元）',
  '看消元结果：无需核对 vs 关键前提',
  '把无需核对参数改未知再自证',
  '只围绕关键前提给用户的稳妥回答',
];

export function SelfCheckDemoPage({ wasmBridge, wasmReady }: Props) {
  const [storyIdx, setStoryIdx] = useState(0);
  const story: DemoStory = SELF_CHECK_STORIES[storyIdx] || SELF_CHECK_STORIES[0];
  const [step, setStep] = useState(1);
  const [report, setReport] = useState<SelfCheckReport | null>(null);
  const [step4Report, setStep4Report] = useState<SelfCheckReport | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [runError, setRunError] = useState('');
  const [playing, setPlaying] = useState(false);
  const [playDone, setPlayDone] = useState(false);

  const [corpus, setCorpus] = useState<CorpusBundle | null>(null);
  const [resolver, setResolver] = useState<CorpusPackResolver | null>(null);
  const [manualJson, setManualJson] = useState(() => JSON.stringify((SELF_CHECK_STORIES[0]?.manualPassBundle ?? {}), null, 2));
  const [manualReport, setManualReport] = useState<SelfCheckReport | null>(null);
  const [manualLoading, setManualLoading] = useState(false);
  const [manualErr, setManualErr] = useState('');

  const cacheRef = useRef(new Map<string, SelfCheckReport>());
  const tokenRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([loadWebCorpusBundle(), getWebCorpusResolver()])
      .then(([b, r]) => { if (!cancelled) { setCorpus(b); setResolver(r); } })
      .catch((e) => { if (!cancelled) setRunError(String(e)); });
    return () => { cancelled = true; };
  }, []);

  const runForBundle = useCallback(async (key: string, bundle: unknown): Promise<SelfCheckReport> => {
    if (cacheRef.current.has(key)) return cacheRef.current.get(key)!;
    if (!wasmBridge || !corpus || !resolver) throw new Error('模型或语料引擎尚未就绪');
    const logicEval = makeWebLogicEvalFn();
    const rep = await runSelfCheck(bundle, { bridge: wasmBridge, logicEval, corpus, corpusResolver: resolver });
    cacheRef.current.set(key, rep);
    return rep;
  }, [wasmBridge, corpus, resolver]);

  const bundleForStep = useCallback((s: DemoStory, st: number): { key: string; bundle: unknown } | null => {
    if (s.kind === 'rejection-recovery') {
      if (st === 2) return { key: `${s.id}:b1`, bundle: s.storyBundle1 };
      if (st === 4) return { key: `${s.id}:b4`, bundle: s.storyBundle4 };
    } else {
      if (st === 2 || st === 3) return { key: `${s.id}:b1`, bundle: s.storyBundle1 };
      if (st === 4) return { key: `${s.id}:b4`, bundle: s.storyBundle4 };
    }
    return null;
  }, []);

  useEffect(() => {
    tokenRef.current += 1;
    setPlaying(false);
    setPlayDone(false);
    setReport(null);
    setStep4Report(null);
    setReportLoading(false);
    setRunError('');
  }, [storyIdx]);

  useEffect(() => {
    if (playing || !wasmReady || !wasmBridge) return;
    const myToken = tokenRef.current;
    const target = bundleForStep(story, step);
    if (!target) {
      if (step === 5) {
        setReport(cacheRef.current.get(`${story.id}:b4`) || cacheRef.current.get(`${story.id}:b1`) || null);
      } else {
        setReport(null);
      }
      setReportLoading(false);
      return;
    }
    const cached = cacheRef.current.get(target.key);
    if (cached) {
      setReport(cached);
      if (step === 4) setStep4Report(cached);
      setReportLoading(false);
      setRunError('');
      return;
    }
    let cancelled = false;
    setReportLoading(true);
    setReport(null);
    setRunError('');
    runForBundle(target.key, target.bundle)
      .then((r) => {
        if (cancelled || myToken !== tokenRef.current) return;
        setReport(r);
        if (step === 4) setStep4Report(r);
        setReportLoading(false);
      })
      .catch((e) => {
        if (cancelled || myToken !== tokenRef.current) return;
        setRunError(e instanceof Error ? e.message : String(e));
        setReportLoading(false);
      });
    return () => { cancelled = true; };
  }, [story, step, wasmBridge, wasmReady, playing, runForBundle, bundleForStep]);

  const switchStory = (i: number) => {
    tokenRef.current += 1;
    setStoryIdx(i);
    setStep(1);
    setPlaying(false);
    setPlayDone(false);
    setManualReport(null);
    setManualErr('');
    setManualJson(JSON.stringify(SELF_CHECK_STORIES[i]?.manualPassBundle ?? {}, null, 2));
  };

  const handlePlayAll = async () => {
    if (playing || !wasmReady || !wasmBridge || !corpus || !resolver) return;
    const myToken = ++tokenRef.current;
    setPlaying(true);
    setPlayDone(false);
    const s = story;
    try {
      setStep(1); setReport(null);
      await sleep(900);
      if (myToken !== tokenRef.current) return;
      setStep(2); setReportLoading(true);
      const r1 = await runForBundle(`${s.id}:b1`, s.storyBundle1);
      if (myToken !== tokenRef.current) return;
      setReport(r1); setReportLoading(false);
      await sleep(2600);
      if (myToken !== tokenRef.current) return;
      setStep(3); setReport(null);
      await sleep(1800);
      if (myToken !== tokenRef.current) return;
      setStep(4); setReportLoading(true);
      const r4 = await runForBundle(`${s.id}:b4`, s.storyBundle4);
      if (myToken !== tokenRef.current) return;
      setReport(r4); setStep4Report(r4); setReportLoading(false);
      await sleep(2600);
      if (myToken !== tokenRef.current) return;
      setStep(5);
      if (s.kind === 'elimination') setReport(r1);
      else setReport(r4);
      setPlayDone(true);
    } catch (e) {
      if (myToken === tokenRef.current) setRunError(e instanceof Error ? e.message : String(e));
    } finally {
      if (myToken === tokenRef.current) setPlaying(false);
    }
  };

  const beginManual = useRunGuard();
  useLayoutEffect(() => {
    beginManual();
    setManualReport(null);
    setManualErr('');
    setManualLoading(false);
  }, [manualJson, story.id, beginManual]);

  const handleManualRun = async () => {
    const current = beginManual();
    setManualErr('');
    setManualReport(null);
    if (!wasmBridge || !corpus || !resolver) {
      setManualErr('模型引擎尚未就绪，请稍候再试');
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(manualJson);
    } catch (e) {
      setManualErr(`JSON 格式错误：${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    setManualLoading(true);
    try {
      const rep = await runSelfCheck(parsed, {
        bridge: wasmBridge,
        logicEval: makeWebLogicEvalFn(),
        corpus,
        corpusResolver: resolver,
      });
      if (current()) setManualReport(rep);
    } catch (e) {
      if (current()) setManualErr(e instanceof SelfCheckFailure
        ? `${e.stage === 'input' ? '输入有误' : '运行异常'} · ${e.message} 已完成 ${e.completedChecks.length} 项检查，本次没有核验结论。`
        : '运行异常，本次没有核验结论。');
    } finally {
      if (current()) setManualLoading(false);
    }
  };

  const titles = story.kind === 'elimination' ? STEP_TITLES_B : STEP_TITLES_A;

  return (
    <div data-testid="selfcheck-demo-page">
      <section className="panel" style={{ marginBottom: 16 }}>
        <div className="row-between">
          <h2>Agent 自证演示：先拿证据自证，再给准确回答</h2>
          <span className="tag" data-testid="engine-ready-badge">{wasmReady ? '本地 Lean 引擎就绪' : '引擎加载中'}</span>
        </div>
        <p className="muted small">
          场景设定：你和 Agent 聊案情，Agent 可能算错或引错法条。司直不替 Agent 写中文，而是让 Agent 交出「结论 C + 模型论据 + 三值连接公式 + 法条引文 + 卷宗原话」论据包；系统用原版 Lean 模型真值、纯 Lean 公式求值器与全语料核对给报告。硬指标不过一律「打回重写」并附精确 help，全过后做参数消元告诉你哪些事实不用人核、哪些是必须核实的关键前提。
        </p>
        <div className="toolbar" role="tablist" aria-label="演示故事选择">
          {SELF_CHECK_STORIES.map((s, i) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={storyIdx === i}
              className={`btn ${storyIdx === i ? 'btn-primary' : ''}`}
              data-testid={`story-btn-${s.id}`}
              onClick={() => switchStory(i)}
            >
              {s.title}
            </button>
          ))}
        </div>
        <p className="small" data-testid="story-summary">{story.summary}</p>

        <div className="step-pills" data-testid="demo-step-indicator" data-step={String(step)} data-playing={String(playing)}>
          {titles.map((t, i) => (
            <button
              key={i}
              type="button"
              className={`step-pill ${step === i + 1 ? 'active' : ''}`}
              data-testid={`step-pill-${i + 1}`}
              onClick={() => { tokenRef.current += 1; setPlaying(false); setStep(i + 1); }}
            >
              {i + 1}. {t}
            </button>
          ))}
        </div>
        <div className="toolbar">
          <button type="button" className="btn" data-testid="demo-prev-btn" disabled={step === 1 || playing} onClick={() => { tokenRef.current += 1; setStep((s) => Math.max(1, s - 1)); }}>上一步</button>
          <button type="button" className="btn btn-primary" data-testid="demo-next-btn" disabled={step === 5 || playing || reportLoading} onClick={() => { tokenRef.current += 1; setStep((s) => Math.min(5, s + 1)); }}>下一步</button>
          <button type="button" className="btn" data-testid="demo-play-btn" disabled={playing || !wasmReady} onClick={handlePlayAll}>{playing ? '一键播放中…' : '一键播放 5 步'}</button>
          {playDone && <span className="ok-text" data-testid="demo-play-done" data-story-kind={story.kind}>一键播放完成（已到第 5 步）</span>}
          {!wasmReady && <span className="muted small">等待本地 WASM 模型模块加载完成后即可实算演示…</span>}
        </div>
      </section>

      {runError && <div className="warn-banner" data-testid="demo-run-error">实算演示运行出错：{runError}</div>}

      <div className="demo-step-grid">
        <section className="panel" data-testid="demo-story-panel" data-step={String(step)}>
          <h3 data-testid="demo-step-heading">{`第 ${step} 步 · ${titles[step - 1]}`}</h3>

          {step === 1 && (
            <div data-testid="demo-step-content-1">
              <h4>虚构案情卷宗（纯虚构测试材料）</h4>
              {story.caseMaterials.map((m) => (
                <div key={m.id} className="law-quote small-quote" data-testid={`case-material-${m.id}`}>
                  <div className="small muted">材料 {m.id}{m.title ? ` · ${m.title}` : ''}</div>
                  <div>{m.text}</div>
                </div>
              ))}
              <h4>{story.kind === 'elimination' ? '想搞清楚的问题' : 'Agent 最初给用户的回答'}</h4>
              <blockquote className={`law-quote ${story.kind === 'elimination' ? '' : 'quote-wrong'}`} data-testid="agent-initial-answer">{story.agentInitialAnswer}</blockquote>
              {story.kind === 'elimination' && <p className="small muted">注意：不凭感觉猜哪些事实重要，直接靠消元把每个参数改成未知再算一遍。</p>}
            </div>
          )}

          {step === 2 && (
            <div data-testid="demo-step-content-2">
              <h4>Agent 提交的论据包 JSON</h4>
              <pre className="code-viewer mono" data-testid="step-bundle-json">{JSON.stringify(story.storyBundle1, null, 2)}</pre>
              <p className="small muted">下方报告不是预录结果，而是点击/播放到这一步时在浏览器里现场调用 Lean WASM 模型与全语料算出来的。</p>
            </div>
          )}

          {step === 3 && story.kind === 'rejection-recovery' && (
            <div data-testid="demo-step-content-3">
              <h4>Agent 按报告 help 做了这些修改（重试由 Agent 自主决定）</h4>
              <ul data-testid="fix-notes-list">
                {story.fixNotes.map((n, i) => <li key={i} className="small" style={{ marginBottom: 6 }}>{n}</li>)}
              </ul>
              <h4>修正后的论据包</h4>
              <pre className="code-viewer mono" data-testid="fixed-bundle-json">{JSON.stringify(story.storyBundle4, null, 2)}</pre>
            </div>
          )}

          {step === 3 && story.kind === 'elimination' && (
            <div data-testid="demo-step-content-3">
              <h4>消元结果白话解读</h4>
              {report ? (
                <>
                  <div className="summary-cards">
                    <div className="stat-box"><strong data-testid="irrelevant-count">{report.keyFacts.irrelevant.length}</strong> 个参数无需人核（改未知后结论不变）</div>
                    <div className="stat-box"><strong data-testid="critical-count">{report.keyFacts.critical.length}</strong> 个参数是关键前提（改未知后结论会变）</div>
                  </div>
                  <p className="small">例如「无需核对」的参数，即使完全不确认它、直接标成未知，Lean 公式结论依然不变；而「关键前提」一旦改成未知，结论就变成未定或不成立，所以回复用户时绝不能假装它已被证实。</p>
                </>
              ) : <p className="muted small">正在计算消元结果…</p>}
            </div>
          )}

          {step === 4 && (
            <div data-testid="demo-step-content-4">
              <h4>{story.kind === 'elimination' ? '把「无需核对」参数真的改为未知后的论据包' : '重新提交修正后的论据包'}</h4>
              <pre className="code-viewer mono">{JSON.stringify(story.storyBundle4, null, 2)}</pre>
            </div>
          )}

          {step === 5 && (
            <div data-testid="demo-step-content-5">
              <h4>Agent 最终给用户的法律回应</h4>
              <blockquote className="law-quote final-answer" data-testid="final-answer-text">{story.finalAnswer}</blockquote>
              <div className="feedback-box">
                <strong>必须如实告知的关键前提说明：</strong>
                <p className="small" style={{ marginBottom: 0 }} data-testid="key-premise-note">{story.keyPremiseNote}</p>
              </div>
            </div>
          )}
        </section>

        <div>
          {(step === 2 || step === 4 || (step === 3 && story.kind === 'elimination') || step === 5) && (
            <SelfCheckReportView
              report={step === 5 ? (report || step4Report) : report}
              loading={reportLoading}
              testIdPrefix="story-report"
              emptyHint={wasmReady ? '当前步骤无需重复跑模型核验。' : 'WASM 模型引擎加载中…'}
            />
          )}
          {story.kind === 'elimination' && step === 4 && step4Report && (
            <div className="ok-text" data-testid="elim-unknown-pass-note" data-overall={step4Report.overall}>
              无需核对参数已全部改为未知，本次重新自证结论：{step4Report.overall === 'pass' ? '验证通过' : '打回重写'}
            </div>
          )}
        </div>
      </div>

      <section className="panel" style={{ marginTop: 16 }} data-testid="manual-selfcheck-panel">
        <h2>手动实测：粘贴或编辑论据包 JSON 现场自证</h2>
        <p className="muted small">可直接改数字参数、期望值、连接公式、引文或卷宗原话再点「开始自证」，观察通过或按 help 打回。</p>
        <div className="toolbar">
          <button type="button" className="btn" data-testid="manual-fill-pass" onClick={() => { setManualJson(JSON.stringify(story.manualPassBundle, null, 2)); setManualReport(null); setManualErr(''); }}>填入验证通过样例</button>
          <button type="button" className="btn" data-testid="manual-fill-reject" onClick={() => { setManualJson(JSON.stringify(story.manualRejectBundle, null, 2)); setManualReport(null); setManualErr(''); }}>填入打回重写样例</button>
          <button type="button" className="btn-primary btn" data-testid="manual-run-btn" disabled={manualLoading || !wasmReady} onClick={handleManualRun}>
            {manualLoading ? '正在真算核验…' : '开始自证'}
          </button>
          {!wasmReady && <span className="muted small">（WASM 加载中，稍候可点）</span>}
        </div>
        <textarea className="code-area" rows={14} data-testid="manual-json-input" value={manualJson} onChange={(e) => setManualJson(e.target.value)} />
        {manualErr && <div className="error-text" data-testid="manual-run-error">{manualErr}</div>}
        <div style={{ marginTop: 12 }}>
          <SelfCheckReportView report={manualReport} loading={manualLoading} testIdPrefix="manual-report" />
        </div>
      </section>
    </div>
  );
}
