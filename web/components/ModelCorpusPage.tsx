import type { Reconstruction } from '../../lib/verify/types.ts';
import { modelQuoteLabel, primaryDescription, provisionLabel, describeReconstruction } from '../../lib/verify/primary-source.ts';
import { resolveFilingClocks, type ClockConversion } from '../../lib/bridge/filing-clock.ts';
import { calendarWarnings } from '../../lib/bridge/calendar.ts';
import { CopyValue } from './CopyValue.tsx';
import { ModelPager, ModelSearch, useModelPicker } from './ModelPicker.tsx';
import { namingIssue, parseExactJson, positionalArgs } from '../../lib/bridge/model-arguments.ts';
import { useRunGuard } from '../useRunGuard.ts';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { JsonValue, ModelBridge, ModelSpec } from '../../lib/bridge/types.ts';
import { sampleArgsForParams } from '../../lib/bridge/param-defaults.ts';
import { draftJson, isFilled, trialErrors, type DraftValue } from '../trial-draft.ts';
import { buildModelReviewMarkdown, computeModelReviewHash, triToZhLabel } from '../../lib/selfcheck/review-export.ts';
import { ParamValueInput } from './ParamValueInput.tsx';
import { articleSections } from '../../lib/verify/citation.ts';
import { editionLabel } from '../../lib/verify/edition.ts';
import { resolvePrimary, locateModelSource, sourceDescription } from '../../lib/verify/model-source.ts';
import { runQuoteChecks } from '../../lib/verify/quote-check.ts';
import { getWebCorpusResolver, useWebCorpus } from '../corpus-loader.ts';
import { unitToZh } from '../../lib/ir/print.ts';
import { SearchAndGapsPanel } from './SearchAndGapsPanel.tsx';

interface Props {
  initialQuery?: string;
  onComponents?: () => void;
  trial?: boolean;
  bridge: ModelBridge;
  onUseModel: (modelId: string) => void;
}

interface LockedFileInfo {
  reconstruction?: Reconstruction;
  file: string;
  text: string;
  sha256: string;
  canonicalTitle: string;
}

function ArgsJsonPanel({ args, params, onApply, onInvalid }: {
  args?: DraftValue[];
  params: ModelSpec['params'];
  onApply: (next: JsonValue[]) => void;
  onInvalid: () => void;
}) {
  const [errText, setErrText] = useState('');
  return (
    <details className="no-print" data-testid="trial-json-details" style={{ marginTop: 8 }}>
      <summary className="small muted">JSON 模式查看 / 编辑整组参数</summary>
      <p className="muted small" data-testid="trial-names-help">{namingIssue(params) ||
        `可使用数组或具名对象。请使用原名 ${params.map(p => p.originalName).join('、')}。`}</p>
      <textarea className="code-area" rows={4} defaultValue={draftJson(args)}
        placeholder="请粘贴完整 JSON。表单填齐后，这里会显示整组参数。"
        data-testid="trial-args-json"
        onChange={(e) => {
          try {
            const values = positionalArgs(params, parseExactJson(e.target.value));
            setErrText('');
            onApply(values);
          } catch (err) {
            onInvalid();
            setErrText(`参数 JSON 错误：${err instanceof Error ? err.message : String(err)}`);
          }
        }}
      />
      {errText && <div className="error-text small" data-testid="trial-json-error">{errText}</div>}
    </details>
  );
}

export function ModelCorpusPage({ bridge, onUseModel, initialQuery, trial, onComponents }: Props) {
  const picker = useModelPicker(bridge, true, trial ? initialQuery : undefined);
  const models = picker.page?.models ?? [];
  const [selected, setSelected] = useState<ModelSpec | null>(null);
  const [lockedArticle, setLockedArticle] = useState<LockedFileInfo | null>(null);
  const [otherSource, setOtherSource] = useState<LockedFileInfo | null>(null);
  const [lockedError, setLockedError] = useState('');
  const [paramValues, setParamValues] = useState<DraftValue[]>([]);
  const [draftErrorMap, setDraftErrorMap] = useState<Record<string, boolean>>({});
  const [editorRevision, resetEditors] = useState(0);
  const [formRevision, setFormRevision] = useState(0);
  const [jsonInvalid, setJsonInvalid] = useState(false);
  const [requestedId, setRequestedId] = useState('');
  const detailRef = useRef<HTMLElement>(null);
  const fieldRef = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLHeadingElement>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  const focus = (element: HTMLElement | null) => {
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: 'start' });
  };
  const choose = (id: string, button: HTMLButtonElement) => {
    origin.current = button;
    setRequestedId(id);
    // Jump on the explicit action, never on completion of a late fetch.
    if (window.matchMedia('(max-width: 980px)').matches) focus(detailRef.current);
  };
  const [selectionError, setSelectionError] = useState('');
  const beginTrial = useRunGuard();
  const beginCopy = useRunGuard();
  const beginQuote = useRunGuard();
  const [trialRunning, setTrialRunning] = useState(false);
  const [trialResult, setTrialResult] = useState<{ status: string; result?: JsonValue; message?: string; warning?: string; clocks?: ClockConversion[] } | null>(null);
  const [trialInputError, setTrialInputError] = useState('');
  const [reviewMdOpen, setReviewMdOpen] = useState(false);
  const [copyHint, setCopyHint] = useState('');
  const { upstreamCommit } = picker;

  const [quoteCitation, setQuoteCitation] = useState('《中华人民共和国行政许可法》第四十二条');
  const [quoteText, setQuoteText] = useState('');
  const { corpus, resolver, corpusError, retryCorpus } = useWebCorpus(Boolean(requestedId || quoteText));
  const [selectionAttempt, setSelectionAttempt] = useState(0);
  const [quoteChecking, setQuoteChecking] = useState(false);
  const [quoteResult, setQuoteResult] = useState<{ status: 'pass' | 'fail'; message: string; expectedText?: string; matchedText?: string; matchedFile?: string } | null>(null);

  const findLockedFileByPath = async (lawTitle: string | undefined, lawId: string | undefined, filePath: string): Promise<LockedFileInfo | null> => {
    if (!resolver) return null;
    const reg = resolver.registry;
    const law = lawId
      ? reg.laws.find((l) => l.lawIds.includes(lawId) || l.key === lawId)
      : reg.laws.find((l) => l.canonicalTitle === lawTitle);
    if (!law) return null;
    const files = await resolver.loadPackFiles(law.pack);
    const f = files.find((x) => x.file === filePath);
    if (!f) return null;
    return { file: f.file, text: f.text, sha256: f.sha256, canonicalTitle: law.canonicalTitle };
  };

  useLayoutEffect(() => {
    beginTrial();
    beginCopy();
    setTrialRunning(false);
    setTrialInputError('');
    setTrialResult(null);
    setCopyHint('');
    setReviewMdOpen(false);
  }, [beginTrial, beginCopy, selected, paramValues, draftErrorMap, jsonInvalid]);

  useLayoutEffect(() => {
    beginQuote();
    setQuoteResult(null);
    setQuoteChecking(false);
  }, [beginQuote, quoteText, quoteCitation]);

  const loadLockedArticle = useCallback(async (spec: ModelSpec, current: () => boolean) => {
    setLockedArticle(null);
    setOtherSource(null);
    setLockedError('');
    if (!resolver) return;
    const { hit, info } = await resolvePrimary(spec, resolver);
    if (!current()) return;
    if (hit) {
      const { law, file, section } = hit;
      setLockedArticle({ file: file.file, reconstruction: file.reconstruction, text: file.text.slice(section.start, section.end),
        sha256: file.sha256, canonicalTitle: law.canonicalTitle });
    } else setLockedError('该版该条原文尚未核实。' + info.next);
    if (spec.sourceStatus !== 'different-source' || !spec.quoteLocation) return;
    const law = resolver.registry.laws.find(l => l.key === spec.quoteLocation?.lawKey);
    if (!law) return;
    const files = await resolver.loadPackFiles(law.pack);
    if (!current()) return;
    const file = files.find(f => f.file === spec.quoteSourceFile);
    if (!file) return;
    const actual = locateModelSource(spec, { law, file });
    if (actual.sourceStatus !== 'different-source' || actual.quoteLocation?.edition !== spec.quoteLocation.edition
      || actual.quoteLocation?.article !== spec.quoteLocation.article) return;
    const section = articleSections(file.text, file).find(s => s.article === spec.quoteLocation?.article);
    if (section) setOtherSource({ file: file.file, text: file.text.slice(section.start, section.end),
      sha256: file.sha256, canonicalTitle: law.canonicalTitle });
  }, [resolver]);

  useLayoutEffect(() => {
    if (!requestedId) return;
    let active = true;
    setSelected(null);
    setOtherSource(null);
    setLockedArticle(null);
    setLockedError('');
    setSelectionError('');
    setDraftErrorMap({});
    setJsonInvalid(false);
    bridge.getModelSpec(requestedId).then((spec) => {
      if (!active) return;
      setSelected(spec);
      setParamValues(spec.params.map(() => undefined));
    }).catch((err) => { if (active) setSelectionError(String(err)); });
    return () => { active = false; };
  }, [requestedId, bridge, selectionAttempt]);

  useEffect(() => {
    if (!selected) return;
    let active = true;
    loadLockedArticle(selected, () => active).catch((err) => {
      if (active) setLockedError(String(err));
    });
    return () => { active = false; };
  }, [selected, loadLockedArticle]);

  const paramSchemaErrors = useMemo(
    () => (selected ? trialErrors(selected.params, paramValues) : []),
    [selected, paramValues],
  );
  const hasDraftErrors = Object.values(draftErrorMap).some(Boolean);
  const hasAnyFormError = jsonInvalid || paramSchemaErrors.some(Boolean) || hasDraftErrors;

  const reviewInput = useMemo(() => {
    if (!selected || trialResult?.status !== 'ok' || hasAnyFormError || !paramValues.every(isFilled)) return null;
    const efArr = selected.externalFactsArr && selected.externalFactsArr.length > 0
      ? selected.externalFactsArr
      : (selected.externalFacts ? selected.externalFacts.split('；').filter(Boolean) : []);
    return {
      modelId: selected.id,
      lawId: selected.lawId,
      lawTitle: selected.lawTitle || selected.lawId,
      article: selected.article,
      paragraph: selected.paragraph,
      edition: selected.edition,
      reconstruction: lockedArticle?.reconstruction,
      lockedArticleText: lockedArticle ? lockedArticle.text : null,
      lockedArticleFile: lockedArticle ? lockedArticle.file : null,
      lockedArticleSha256: lockedArticle ? lockedArticle.sha256 : null,
      modelQuote: selected.quote,
      quoteVerbatim: Boolean(selected.quoteVerbatim),
      primarySource: selected.primarySource,
      sourceStatus: selected.sourceStatus,
      quoteLocation: selected.quoteLocation,
      quoteSourceFile: selected.quoteSourceFile,
      quoteFileSha256: selected.quoteFileSha256,
      conclusion: selected.conclusion,
      scopeNote: selected.scopeNote,
      externalFactsArr: efArr,
      assumptions: selected.assumptions || [],
      params: selected.params.map((p, i) => ({
        name: p.name,
        originalName: p.originalName,
        originalType: p.originalType,
        typeLabel: p.typeLabel,
        kind: p.kind,
        unit: p.unit,
        value: paramValues[i],
      })),
      runStatus: trialResult ? trialResult.status : 'not-run',
      clockConversions: trialResult?.clocks,
      runMessage: trialResult?.warning || trialResult?.message || '',
      modelResult: trialResult?.result,
      upstreamCommit,
    };
  }, [selected, lockedArticle, paramValues, trialResult, upstreamCommit, hasAnyFormError]);

  const reviewMarkdown = useMemo(() => (reviewInput ? buildModelReviewMarkdown(reviewInput) : ''), [reviewInput]);
  const reviewHash = useMemo(() => (reviewInput ? computeModelReviewHash(reviewInput) : ''), [reviewInput]);

  const replaceDraft = (values: DraftValue[]) => {
    setFormRevision(v => v + 1);
    setJsonInvalid(false);
    setParamValues(values);
    resetEditors(v => v + 1);
    setDraftErrorMap({});
    setTrialInputError('');
  };

  const runTrial = async () => {
    if (!selected) return;
    setTrialInputError('');
    if (hasAnyFormError || !paramValues.every(isFilled)) {
      setTrialInputError(paramSchemaErrors.filter(Boolean).join('；') || '请先修正参数输入格式');
      return;
    }
    const current = beginTrial();
    beginCopy();
    setCopyHint('');
    const input: JsonValue[] = paramValues.slice();
    setTrialResult(null);
    setTrialRunning(true);
    try {
      const { args, conversions } = resolveFilingClocks(selected.params, input);
      const r = await bridge.run(selected.id, args);
      const warning = calendarWarnings(selected.id, selected.params, args).map(w => w.reason).join(' ');
      if (current()) setTrialResult({ ...r, warning, clocks: conversions });
    } catch (e) {
      if (current()) setTrialResult({ status: 'error', message: e instanceof Error ? e.message : String(e) });
    } finally {
      if (current()) setTrialRunning(false);
    }
  };

  const copyReviewMarkdown = async () => {
    if (!reviewInput) return;
    const current = beginCopy();
    setReviewMdOpen(true);
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(reviewMarkdown);
        if (current()) setCopyHint('已复制 Markdown 审阅单到剪贴板（下方也可手动复制）');
        return;
      }
    } catch { /* fall through to manual textarea */ }
    if (current()) setCopyHint('已展开 Markdown 全文，可直接全选复制');
  };

  const runQuote = async () => {
    if (!corpus || !resolver) return;
    const current = beginQuote();
    setQuoteChecking(true);
    setQuoteResult(null);
    try {
      const q = { citation: quoteCitation.trim() || undefined, text: quoteText };
      const res = await runQuoteChecks([q], { bridge, corpus, corpusResolver: resolver });
      const item = res.items[0];
      const st: 'pass' | 'fail' = item.status === 'pass' ? 'pass' : 'fail';
      let matchedText: string | undefined;
      if (st === 'pass' && item.matchedFile) {
        const f = await findLockedFileByPath(item.matchedLawTitle, item.matchedLawId, item.matchedFile);
        if (f) matchedText = f.text;
      }
      if (current()) setQuoteResult({
        status: st,
        message: item.status === 'pass' ? item.message : (res.feedback[0] || item.message),
        expectedText: item.expectedTextForTarget,
        matchedText,
        matchedFile: item.matchedFile,
      });
    } catch (e) {
      if (current()) setQuoteResult({ status: 'fail', message: e instanceof Error ? e.message : String(e) });
    } finally {
      if (current()) setQuoteChecking(false);
    }
  };

  const fillValidQuote = async () => {
    const current = beginQuote();
    setQuoteResult(null);
    setQuoteChecking(true);
    try {
      const source = resolver ?? await getWebCorpusResolver();
      if (!current()) return;
      const law = source.registry.laws.find(l => l.lawIds.includes('cn_04_043'));
      const files = law ? await source.loadPackFiles(law.pack) : [];
      if (!current()) return;
      const f42 = files.find(f => f.article === '42' && /第0*42条\.md$/.test(f.file));
      if (!f42) throw new Error('样例条文暂不可用。');
      setQuoteCitation('《中华人民共和国行政许可法》第四十二条');
      const line = f42.text.split('\n').map(s => s.trim()).find(s => s.length >= 20 && !s.startsWith('#'));
      setQuoteText(line || f42.text.trim().slice(0, 80));
    } catch (error) {
      if (current()) setQuoteResult({ status: 'fail', message: String(error) });
    } finally {
      if (current()) setQuoteChecking(false);
    }
  };

  return (
    <div data-testid="library-page">
      {corpusError && <div className="warn-banner" role="alert">
        锁定语料未就绪，法源核验尚未完成。可继续查看模型和独立试算。
        <button className="btn" type="button" data-testid="retry-corpus" onClick={retryCorpus}>重新读取语料</button>
      </div>}
      {!trial && <SearchAndGapsPanel
        onComponents={onComponents}
        initialQuery={initialQuery}
        bridge={bridge}
        currentModelId={selected?.id || ''}
        onLoadModel={choose}
      />}
      <div className="page-grid">
        <section className="panel">
          <h2 ref={listRef} tabIndex={-1}>{trial ? '模型试算' : '法条与模型库'}</h2>
          <p className="muted small">
            模型来自上游 lean-cn-law 全库 LegalModel 扫描（非白名单）。「可算」模型可在本地用编译后的原版 Lean WASM 真算；其余模型保留在目录中并标明原因。给用户看的法条原文一律取自哈希锁定的上游语料，不拿非逐字 quote 冒充。
          </p>
          <div className="toolbar">
            <ModelSearch picker={picker} name="lib-search" />
          </div>
          <label className="inline-label small">
            <input type="checkbox" data-testid="lib-include-unsupported" checked={picker.includeUnsupported} onChange={e => picker.setSupport(e.target.checked)} />
            同时显示暂不可算的全库目录模型
          </label>
          <ModelPager picker={picker} prefix="lib" />
          <div className="model-list" key={picker.offset} data-testid="lib-model-list" aria-busy={picker.loading}>
            {models.map((m) => (
              <button type="button" key={m.id} aria-pressed={requestedId === m.id} className="model-item" data-testid="lib-model-item" data-model-id={m.id} data-supported={String(m.supported)} onClick={e => choose(m.id, e.currentTarget)}>
                <span className="row-between">
                  <strong>{m.lawTitle || m.lawId} · {provisionLabel(m)}</strong>
                  <span className="row-inline">
                    <span className={`tag ${m.supported ? 'tag-ok' : 'tag-warn'}`}>{m.supported ? '可算' : '暂不可算'}</span>
                    <span className={`tag ${m.sourceStatus === 'verified' ? 'tag-ok' : ''}`}>{modelQuoteLabel(m)}</span>
                  </span>
                </span>
                {m.primarySource && <span className="small" title={m.primarySource.next}>{m.primarySource.label}</span>}
                {m.matchedFields?.includes('conclusion') && <span className="small">{m.conclusion}</span>}
                {m.quoteVerbatim && <span className="small">{sourceDescription(m)}</span>}
                <span className="mono small">{m.id}</span>
                <span className="muted small quote-clamp">版次 {editionLabel(m)} · 参数 {m.paramCount} 个</span>
              </button>
            ))}
          </div>
        </section>

        <section className="panel" data-testid="lib-detail" ref={detailRef} tabIndex={-1} aria-label="模型与试算">
          {requestedId && <div className="toolbar no-print narrow-only">
            <button type="button" className="btn-small" data-testid="back-to-models"
              onClick={() => focus(origin.current?.isConnected ? origin.current : listRef.current)}>↑ 返回选择位置</button>
            {selected?.supported && <button type="button" className="btn-small" data-testid="jump-to-params"
              onClick={() => focus(fieldRef.current)}>跳到试算参数 ↓</button>}
          </div>}
          {selected ? (
            <>
              <div className="row-between">
                <h3>{selected.lawTitle || selected.lawId} · {provisionLabel(selected)}</h3>
                <span className={`tag ${selected.supported ? 'tag-ok' : 'tag-warn'}`} data-testid="lib-supported-tag">
                  {selected.supported ? '可现场真算' : '暂不可算'}
                </span>
              </div>
              <div className="mono small muted" data-testid="lib-model-id">{selected.id}</div>
              <CopyValue key={selected.id} value={selected.id} label="模型 ID" />
              <h4>模型声明条文 · 版次 {editionLabel(selected)}</h4>
              <p className="small" data-testid="lib-primary-source">
                <strong>{selected.primarySource?.label ?? '主条未登记'}</strong>。{selected.primarySource?.next ?? primaryDescription()}
              </p>
              {selected.quoteVerbatim && <p className="small" data-testid="lib-source-status">{sourceDescription(selected)}</p>}
              {lockedArticle ? (
                <div data-testid="locked-article-box">
                  <div className="muted small">来源文件：<code data-testid="locked-article-file">{lockedArticle.file}</code> ｜ SHA-256 前 16 位：<code>{lockedArticle.sha256.slice(0, 16)}</code></div>
                  {lockedArticle.reconstruction && <details className="small" data-testid="history-source">
                    <summary>查看历史重建底本、修正材料和摘要</summary>
                    <div style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{describeReconstruction(lockedArticle.reconstruction)}</div>
                  </details>}
                  <pre className="law-quote pre-wrap" data-testid="locked-article-text">{lockedArticle.text.trim()}</pre>
                </div>
              ) : (
                <p className="muted small" data-testid="locked-article-missing">{lockedError || (corpusError ? '锁定原文未加载' : '正在读取锁定条文原文…')}</p>
              )}

              {otherSource && <details data-testid="lib-other-source">
                <summary>查阅相同文字所在的第 {selected.quoteLocation?.article} 条</summary>
                <div className="small muted"><code>{otherSource.file}</code> · SHA-256 <code>{otherSource.sha256}</code></div>
                <pre className="law-quote pre-wrap">{otherSource.text.trim()}</pre>
              </details>}
              <h4>模型自带引文（仅供参考）</h4>
              <div className="small muted">
                原引文库逐字标记：<code data-testid="quote-verbatim-flag">{String(Boolean(selected.quoteVerbatim))}</code>
                （{modelQuoteLabel(selected)}，请核对上方锁定文本）
              </div>
              <blockquote className="law-quote small-quote" data-testid="lib-model-quote">{selected.quote || '（无 quote）'}</blockquote>
              <div className="model-notes-card" data-testid="model-reading-notes">
                <h4>模型说明原文（上游原文完整照搬，不拆句硬配）</h4>
                <p className="small" data-testid="model-conclusion">结论口径（conclusion）：<span data-testid="model-note-conclusion">{selected.conclusion || '（上游未列）'}</span></p>
                <div className="small" data-testid="model-note-external-facts">
                  需外部认定的事实（externalFacts）：
                  {(selected.externalFactsArr && selected.externalFactsArr.length > 0 ? selected.externalFactsArr : (selected.externalFacts ? selected.externalFacts.split('；').filter(Boolean) : [])).length > 0 ? (
                    <ul>
                      {(selected.externalFactsArr && selected.externalFactsArr.length > 0 ? selected.externalFactsArr : (selected.externalFacts || '').split('；').filter(Boolean)).map((s, idx) => <li key={idx}>{s}</li>)}
                    </ul>
                  ) : <span className="muted">（上游未列）</span>}
                </div>
                <div className="small" data-testid="model-note-assumptions">
                  建模约定（assumptions）：
                  {selected.assumptions && selected.assumptions.length > 0 ? (
                    <ul>
                      {selected.assumptions.map((s, idx) => <li key={idx}>{s}</li>)}
                    </ul>
                  ) : <span className="muted">（上游未列）</span>}
                </div>
                <p className="small muted" style={{ marginBottom: 0 }} data-testid="model-note-scope">适用范围（scopeNote）：{selected.scopeNote || '（上游未列）'}</p>
              </div>

              {!selected.supported && (
                <div className="feedback-box small" data-testid="model-skip-reason">
                  暂未接入现场真算原因：{selected.skipReason || '类型暂不支持'}
                </div>
              )}

              <h4 className="trial-heading" ref={fieldRef} tabIndex={-1}>填写参数，使用原版 Lean 模型试算</h4>
              {selected.params.length > 0 && (
                <div className="toolbar trial-actions no-print">
                  <span className="muted small" data-testid="trial-empty-help">
                    请填齐所有参数。留空不表示未知，也不会自动消元。示例会替换整组输入。
                  </span>
                  <button type="button" className="btn" data-testid="clear-trial-args"
                    onClick={() => replaceDraft(selected.params.map(() => undefined))}>清空参数</button>
                  <button type="button" className="btn" data-testid="fill-sample-args"
                    onClick={() => replaceDraft(sampleArgsForParams(selected.params, 4))}>填入示例参数</button>
                </div>
              )}
              {selected.params.length === 0 && <p className="muted small">该模型为 0 参数常量模型，直接点击试算即可。</p>}
              {selected.params.map((p, i) => (
                <div className="form-param-row" key={`${selected.id}:${editorRevision}:${i}`} data-testid={`param-row-${i}`}>
                  <label className="param-label">
                    参数 {i + 1}（<code>{p.name}</code>）<code>{p.typeLabel}</code>
                    {(p.originalName || p.originalType) && (
                      <div className="small" data-testid={`original-param-${i}`}>
                        Lean 原始签名 <code>{p.originalName || '_'} : {p.originalType ?? p.leanType ?? p.typeLabel}</code>
                      </div>
                    )}
                    <span className="muted small">（{p.kind}{p.unit && p.unit !== 'none' ? `，单位 ${unitToZh(p.unit)}` : ''}）</span>
                    {p.kind === 'enum' && p.values && (
                      <div className="muted small" data-testid={`param-enum-hint-${i}`}>可选枚举字符串：{p.values.join(' / ')}</div>
                    )}
                    {p.kind === 'fn-expr' && (
                      <div className="muted small" data-testid={`param-funexpr-hint-${i}`}>函数参数：请选择公式，也可选择「自定义 JSON 公式」填写完整表达式。</div>
                    )}
                    {p.kind === 'fun-table' && p.domainKeys && (
                      <div className="muted small">真值表：须为以下每个定义域键选择返回值：{p.domainKeys.join(', ')}</div>
                    )}
                  </label>
                  <div className="trial-field">
                    <ParamValueInput
                      spec={p}
                      value={paramValues[i]}
                      trial
                      onChange={(next) => { setFormRevision((v) => v + 1); setJsonInvalid(false); setParamValues((prev) => prev.map((x, j) => (j === i ? next : x))); }}
                      baseTestId={`param-input-${i}`}
                      onDraftError={(hasErr, field) => setDraftErrorMap((prev) => ({ ...prev, [field]: hasErr }))}
                    />
                    {paramSchemaErrors[i] && <div className="error-text small" data-testid={`param-schema-error-${i}`}>{paramSchemaErrors[i]}</div>}
                  </div>
                </div>
              ))}
              <ArgsJsonPanel key={String(formRevision) + (hasDraftErrors ? "-invalid" : "")} args={hasDraftErrors ? undefined : paramValues} params={selected.params}
                onInvalid={() => setJsonInvalid(true)}
                onApply={(next) => {
                  setJsonInvalid(false);
                  resetEditors(v => v + 1);
                  setDraftErrorMap({});
                  setParamValues(next);
                  setTrialInputError('');
                }}
              />
              {trialInputError && <div className="error-text" data-testid="trial-input-error">{trialInputError}</div>}
              <div className="toolbar no-print">
                <button type="button" className="btn-primary" data-testid="run-model-trial-btn" disabled={!selected.supported || trialRunning || hasAnyFormError} onClick={runTrial}>
                  {trialRunning ? '模型真算中…' : '用 WASM 真算模型'}
                </button>
                {selected.supported && (
                  <button type="button" className="btn" data-testid="use-model-btn" onClick={() => onUseModel(selected.id)}>用此模型做草案对撞 →</button>
                )}
              </div>
              {trialResult && (
                <div className={`manual-out ${trialResult.status === 'ok' ? '' : 'error-text'}`} data-testid="trial-result" data-status={trialResult.status}>
                  {trialResult.clocks?.map(c => <div key={c.calculation} className="small">{c.calculation}</div>)}
                  {trialResult.warning && <div role="alert" className="error-text" data-testid="trial-warning">
                    {trialResult.warning} 此结果仅供试算，相关自证须先更正日期。
                  </div>}
                  {trialResult.status === 'ok' && <div className="muted small">本次仅试算模型，未核验法源。</div>}
                  {trialResult.status === 'ok'
                    ? `模型实算输出：${JSON.stringify(trialResult.result)}${typeof trialResult.result === 'string' ? `（${triToZhLabel(trialResult.result)}）` : ''}`
                    : `本次未算出：${trialResult.message || trialResult.status}`}
                </div>
              )}

              {reviewInput && <div className="model-review-card" data-testid="model-review-card">
                <h4 style={{ marginTop: 0 }}>规则试算审阅报告卡</h4>
                <div className="mono small muted" data-testid="review-hash">reviewHash：{reviewHash}</div>
                <CopyValue key={reviewHash} value={reviewHash} label="审阅哈希" />
                <div className="small" data-testid="review-law-line">
                  规则出处：{selected.lawTitle || selected.lawId} {provisionLabel(selected)}{selected.paragraph && selected.article !== '0' ? ` 第 ${selected.paragraph} 款` : ''}（版次 {selected.edition || '—'}） · <code className="small">{selected.id}</code>
                </div>
                <div className="small" data-testid="review-quote-status">
                  {lockedArticle ? `法条原文：已加载锁定语料原文（${lockedArticle.file}，SHA-256 前 16 位 ${lockedArticle.sha256.slice(0, 16)}）` : '法条原文：尚未加载到锁定语料原文'}
                  ｜ {modelQuoteLabel(selected)}。{primaryDescription(selected.primarySource)}
                </div>
                <div className="small" data-testid="review-params-summary">
                  参数填入值摘要：{paramValues.length > 0 ? paramValues.map((v, i) => `${selected.params[i]?.name || `p${i}`}=${JSON.stringify(v)}`).join('；') : '（0 参数模型）'}
                </div>
                {trialResult?.clocks?.map(c => <div className="small" key={c.calculation}>
                  {c.calculation}，实际传入 <code>{JSON.stringify(c.minutes)}</code>
                </div>)}
                {trialResult?.warning && <div className="error-text">{trialResult.warning} 相关自证须先更正日期。</div>}
                <div className="small" data-testid="review-result-line" style={{ fontWeight: 600, marginTop: 4 }}>
                  模型实算结论：{trialResult ? (trialResult.status === 'ok' ? `${JSON.stringify(trialResult.result)}${typeof trialResult.result === 'string' ? `（${triToZhLabel(trialResult.result)}）` : ''}` : `未算出（${trialResult.message || trialResult.status}）`) : '尚未点击试算（点击上方「用 WASM 真算模型」）'}
                </div>
                <p className="muted small" style={{ marginBottom: 6 }}>
                  诚实说明：本卡证明「这组参数喂入该原版 Lean 模型得到上述实算输出」，不代替法条完整语义审查；任何卷宗原话核对仅确认文字在卷宗中出现，不等于该事实已在法律上被证明为真。
                </p>
                <div className="toolbar no-print">
                  <button type="button" className="btn-small btn-primary" data-testid="copy-review-md-btn" onClick={copyReviewMarkdown}>复制 Markdown 审阅单</button>
                  <button type="button" className="btn-small" data-testid="print-review-btn" onClick={() => window.print()}>打印审阅报告</button>
                  <span className="small muted" data-testid="review-copy-hint">{copyHint}</span>
                </div>
                <details className="no-print" open={reviewMdOpen} onToggle={(e) => setReviewMdOpen(e.currentTarget.open)}>
                  <summary className="small muted">查看 / 手动复制 Markdown 全文</summary>
                  <textarea className="code-area" rows={12} readOnly value={reviewMarkdown} data-testid="review-md-text" />
                </details>
              </div>}
            </>
          ) : (
            selectionError
              ? <p role="alert" className="error-text">{selectionError} <button type="button" className="btn" onClick={() => setSelectionAttempt(n => n + 1)}>重试模型加载</button></p>
              : <p role="status" className="muted">{requestedId ? '正在加载模型详情…' : '选择一个模型，查看条文、参数和试算表单。'}</p>
          )}
        </section>
      </div>

      <section className="panel">
        <h2>单句法条原文核对（对照全语料逐字核验）</h2>
        <p className="muted small">输入中文引文定位（《法名》第X条，支持中文数字条号）与引文文本，系统在本地加载该法全部分条语料逐字比对，并核对条号与版次。</p>
        <div className="form-param-row">
          <label>中文引文定位</label>
          <input type="text" data-testid="quote-citation-input" value={quoteCitation} onChange={(e) => setQuoteCitation(e.target.value)} style={{ flex: '1 1 260px' }} />
        </div>
        <div className="form-param-row">
          <label>引文原文</label>
          <textarea className="code-area" rows={3} data-testid="quote-text-input" value={quoteText} onChange={(e) => setQuoteText(e.target.value)} placeholder="粘贴你看到的法条引文句子…" />
        </div>
        <div className="toolbar">
          <button type="button" className="btn-primary" data-testid="quote-check-btn" disabled={quoteChecking || !corpus || !resolver} onClick={runQuote}>
            {quoteChecking ? '核对中…' : '核对法条原文'}
          </button>
          <button type="button" className="btn" data-testid="quote-fill-valid" onClick={fillValidQuote}>填入真原文样例</button>
          <button type="button" className="btn" data-testid="quote-fill-invalid" onClick={() => {
            setQuoteCitation('《中华人民共和国行政许可法》第四十二条');
            setQuoteText('行政机关应当自受理之日起九十日内作出许可决定，任何情况下不得延长。');
          }}>填入篡改样例</button>
        </div>
        {quoteResult && (
          <div className={`feedback-box ${quoteResult.status === 'pass' ? 'diag-ok-box' : ''}`} data-testid="quote-check-result" data-status={quoteResult.status}>
            <strong data-testid="quote-check-banner">{quoteResult.status === 'pass' ? '验证通过' : '打回重写'}</strong>
            <p className="small" style={{ marginBottom: 0 }}>{quoteResult.message}</p>
            {quoteResult.matchedFile && <div className="muted small">命中文件：<code data-testid="quote-matched-file">{quoteResult.matchedFile}</code></div>}
            {quoteResult.matchedText && <pre className="law-quote pre-wrap" data-testid="quote-matched-text">{quoteResult.matchedText.trim()}</pre>}
            {quoteResult.expectedText && <div><div className="small"><strong>该条锁定原文：</strong></div><pre className="law-quote pre-wrap" data-testid="quote-expected-text">{quoteResult.expectedText.trim()}</pre></div>}
          </div>
        )}
      </section>
    </div>
  );
}
