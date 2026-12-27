import { useCallback, useEffect, useMemo, useState } from 'react';
import type { JsonValue, ModelBridge, ModelSpec, ModelSummary } from '../../lib/bridge/types.ts';
import { parseRawParamInput, sampleArgsForParams } from '../../lib/bridge/param-defaults.ts';
import type { CorpusBundle } from '../../lib/verify/types.ts';
import type { CorpusPackResolver } from '../../lib/verify/citation.ts';
import { articleMatchesFile, parseArticleNumber, resolveLawInRegistry } from '../../lib/verify/citation.ts';
import { runQuoteChecks } from '../../lib/verify/quote-check.ts';
import { getWebCorpusResolver, loadWebCorpusBundle } from '../corpus-loader.ts';
import { unitToZh } from '../../lib/ir/print.ts';

interface Props {
  bridge: ModelBridge;
  onUseModel: (modelId: string) => void;
}

interface LockedFileInfo {
  file: string;
  text: string;
  sha256: string;
  canonicalTitle: string;
}

export function ModelCorpusPage({ bridge, onUseModel }: Props) {
  const [search, setSearch] = useState('');
  const [includeUnsupported, setIncludeUnsupported] = useState(true);
  const [catalogAll, setCatalogAll] = useState<ModelSpec[]>([]);
  const [models, setModels] = useState<ModelSummary[]>([]);
  const [totalMatch, setTotalMatch] = useState(0);
  const [selected, setSelected] = useState<ModelSpec | null>(null);
  const [lockedArticle, setLockedArticle] = useState<LockedFileInfo | null>(null);
  const [lockedError, setLockedError] = useState('');
  const [paramInputs, setParamInputs] = useState<string[]>([]);
  const [trialRunning, setTrialRunning] = useState(false);
  const [trialResult, setTrialResult] = useState<{ status: string; result?: JsonValue; message?: string } | null>(null);
  const [trialInputError, setTrialInputError] = useState('');

  const [corpus, setCorpus] = useState<CorpusBundle | null>(null);
  const [resolver, setResolver] = useState<CorpusPackResolver | null>(null);
  const [quoteCitation, setQuoteCitation] = useState('《中华人民共和国行政许可法》第四十二条');
  const [quoteText, setQuoteText] = useState('');
  const [quoteChecking, setQuoteChecking] = useState(false);
  const [quoteResult, setQuoteResult] = useState<{ status: 'pass' | 'fail'; message: string; expectedText?: string; matchedText?: string; matchedFile?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([loadWebCorpusBundle(), getWebCorpusResolver()])
      .then(([b, r]) => { if (!cancelled) { setCorpus(b); setResolver(r); } })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const base = `${import.meta.env.BASE_URL || './'}model-data/`.replace(/([^:]\/)\/+/g, '$1');
    const url = new URL(`${base}catalog.json`, document.baseURI).href;
    fetch(url)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`catalog 加载失败 HTTP ${r.status}`))))
      .then((j: { models: ModelSpec[] }) => { if (!cancelled && Array.isArray(j.models)) setCatalogAll(j.models); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (catalogAll.length === 0) return;
    const q = search.trim().toLowerCase();
    const list = catalogAll.filter((m) => {
      if (!includeUnsupported && !m.supported) return false;
      if (!q) return true;
      return [m.id, m.name, m.lawTitle || '', String(m.article), m.quote, m.conclusion].join(' ').toLowerCase().includes(q);
    });
    setTotalMatch(list.length);
    setModels(list.slice(0, 200));
  }, [catalogAll, search, includeUnsupported]);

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

  const loadLockedArticle = useCallback(async (spec: ModelSpec) => {
    setLockedArticle(null);
    setLockedError('');
    if (!resolver) return;
    const reg = resolver.registry;
    let law = reg.laws.find((l) => l.lawIds.includes(spec.lawId) || l.key === spec.lawId);
    if (!law && spec.lawTitle) {
      const r = resolveLawInRegistry(reg, { lawTitle: spec.lawTitle });
      if (r.status === 'matched') law = r.laws[0];
    }
    if (!law) {
      setLockedError(`未在锁定语料注册表中定位到 lawId=${spec.lawId} 的法律目录（lawTitle=${spec.lawTitle}）。`);
      return;
    }
    const files = await resolver.loadPackFiles(law.pack);
    const art = parseArticleNumber(spec.article);
    const candidates = files.filter((f) => articleMatchesFile(art, f));
    const strict = candidates.find((f) => new RegExp(`^第0*${String(art).replace(/[^0-9].*$/, '')}条\\.md$`).test(f.file.split('/').pop() || '')) || candidates[0];
    if (!strict) {
      setLockedError(`已在《${law.canonicalTitle}》语料包中检索，但未找到第 ${spec.article} 条对应文件。`);
      return;
    }
    setLockedArticle({ file: strict.file, text: strict.text, sha256: strict.sha256, canonicalTitle: law.canonicalTitle });
  }, [resolver]);

  const selectModel = useCallback(async (id: string) => {
    const fromCatalog = catalogAll.find((m) => m.id === id);
    const spec = fromCatalog || await bridge.getModelSpec(id);
    setSelected(spec);
    setTrialResult(null);
    setTrialInputError('');
    setParamInputs(spec.params.map((p) => {
      const sample = sampleArgsForParams([p], 2)[0];
      return typeof sample === 'string' ? sample : JSON.stringify(sample);
    }));
    await loadLockedArticle(spec);
  }, [catalogAll, bridge, loadLockedArticle]);

  useEffect(() => {
    if (selected || catalogAll.length === 0) return;
    const pick = catalogAll.find((m) => m.supported && m.id.endsWith('DecisionAndTimeLimits.art42GeneralTimeLimit'))
      || catalogAll.find((m) => m.supported);
    if (pick) void selectModel(pick.id);
  }, [catalogAll, selected, selectModel]);

  const runTrial = async () => {
    if (!selected) return;
    setTrialInputError('');
    setTrialResult(null);
    let args: JsonValue[];
    try {
      args = selected.params.map((p, i) => parseRawParamInput(paramInputs[i] ?? '', { ...p, index: i }));
    } catch (e) {
      setTrialInputError(e instanceof Error ? e.message : String(e));
      return;
    }
    setTrialRunning(true);
    try {
      const r = await bridge.run(selected.id, args);
      setTrialResult(r);
    } catch (e) {
      setTrialResult({ status: 'error', message: e instanceof Error ? e.message : String(e) });
    } finally {
      setTrialRunning(false);
    }
  };

  const runQuote = async () => {
    if (!corpus || !resolver) return;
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
      setQuoteResult({
        status: st,
        message: item.status === 'pass' ? item.message : (res.feedback[0] || item.message),
        expectedText: item.expectedTextForTarget,
        matchedText,
        matchedFile: item.matchedFile,
      });
    } catch (e) {
      setQuoteResult({ status: 'fail', message: e instanceof Error ? e.message : String(e) });
    } finally {
      setQuoteChecking(false);
    }
  };

  const fillValidQuote = async () => {
    if (!resolver) return;
    const reg = resolver.registry;
    const law = reg.laws.find((l) => l.lawIds.includes('cn_04_043'));
    if (law) {
      const files = await resolver.loadPackFiles(law.pack);
      const f42 = files.find((f) => f.article === '42' && /第0*42条\.md$/.test(f.file));
      if (f42) {
        setQuoteCitation('《中华人民共和国行政许可法》第四十二条');
        const line = f42.text.split('\n').map((s) => s.trim()).filter((s) => s.length >= 20 && !s.startsWith('#'))[0] || f42.text.trim().slice(0, 80);
        setQuoteText(line);
        return;
      }
    }
    setQuoteText('');
  };

  const lawsCountLabel = useMemo(() => `匹配 ${totalMatch} 个模型${totalMatch > 200 ? '（列表显示前 200 个，可继续输入关键词缩小范围）' : ''}`, [totalMatch]);

  return (
    <div data-testid="library-page">
      <div className="page-grid">
        <section className="panel">
          <h2>法条与模型库</h2>
          <p className="muted small">
            模型来自上游 lean-cn-law 全库 LegalModel 扫描（非白名单）。「可算」模型可在本地用编译后的原版 Lean WASM 真算；其余模型保留在目录中并标明原因。给用户看的法条原文一律取自哈希锁定的上游语料，不拿非逐字 quote 冒充。
          </p>
          <div className="toolbar">
            <input
              type="search"
              placeholder="搜索法名、条号、模型名或结论（如 行政许可法、第四十二条）"
              data-testid="lib-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <label className="inline-label small">
            <input type="checkbox" data-testid="lib-include-unsupported" checked={includeUnsupported} onChange={(e) => setIncludeUnsupported(e.target.checked)} />
            同时显示暂不可算的全库目录模型
          </label>
          <div className="muted small" data-testid="lib-count">{lawsCountLabel}</div>
          <div className="model-list" data-testid="lib-model-list">
            {models.map((m) => (
              <div key={m.id} className="model-item" data-testid="lib-model-item" data-model-id={m.id} data-supported={String(m.supported)} onClick={() => selectModel(m.id)}>
                <div className="row-between">
                  <strong>{m.lawTitle || m.lawId} · 第 {m.article} 条</strong>
                  <span className="row-inline">
                    <span className={`tag ${m.supported ? 'tag-ok' : 'tag-warn'}`}>{m.supported ? '可算' : '暂不可算'}</span>
                    <span className={`tag ${m.quoteVerbatim ? 'tag-ok' : ''}`}>{m.quoteVerbatim ? '引文逐字' : '引文非逐字'}</span>
                  </span>
                </div>
                <div className="mono small">{m.id}</div>
                <div className="muted small quote-clamp">{m.conclusion || m.quote}</div>
              </div>
            ))}
          </div>
        </section>

        <section className="panel" data-testid="lib-detail">
          {selected ? (
            <>
              <div className="row-between">
                <h3>{selected.lawTitle || selected.lawId} · 第 {selected.article} 条</h3>
                <span className={`tag ${selected.supported ? 'tag-ok' : 'tag-warn'}`} data-testid="lib-supported-tag">
                  {selected.supported ? '可现场真算' : '暂不可算'}
                </span>
              </div>
              <div className="mono small muted" data-testid="lib-model-id">{selected.id}</div>
              <h4>锁定语料中的真实条文原文（哈希核验）</h4>
              {lockedArticle ? (
                <div data-testid="locked-article-box">
                  <div className="muted small">来源文件：<code data-testid="locked-article-file">{lockedArticle.file}</code> ｜ SHA-256 前 16 位：<code>{lockedArticle.sha256.slice(0, 16)}</code></div>
                  <pre className="law-quote pre-wrap" data-testid="locked-article-text">{lockedArticle.text.trim()}</pre>
                </div>
              ) : (
                <p className="muted small" data-testid="locked-article-missing">{lockedError || '正在读取锁定条文原文…'}</p>
              )}

              <h4>模型自带 quote（仅作参考，不冒充锁定原文）</h4>
              <div className="small muted">
                逐字核对标记：<code data-testid="quote-verbatim-flag">{String(Boolean(selected.quoteVerbatim))}</code>
                {selected.quoteVerbatim ? '（已逐字命中语料）' : '（模型自带摘要或非逐字引文，请以以上锁定语料原文为准）'}
              </div>
              <blockquote className="law-quote small-quote" data-testid="lib-model-quote">{selected.quote || '（无 quote）'}</blockquote>
              <p className="small" data-testid="model-conclusion">结论口径：{selected.conclusion || '—'}</p>
              {selected.scopeNote && <p className="muted small">适用范围：{selected.scopeNote}</p>}
              {selected.externalFacts && <p className="muted small">外部事实口径：{selected.externalFacts}</p>}

              {!selected.supported && (
                <div className="feedback-box small" data-testid="model-skip-reason">
                  暂未接入现场真算原因：{selected.skipReason || '类型暂不支持'}
                </div>
              )}

              <h4>手动填参 · 原版 Lean WASM 真值试算</h4>
              {selected.params.length === 0 && <p className="muted small">该模型为 0 参数常量模型，直接点击试算即可。</p>}
              {selected.params.map((p, i) => (
                <div className="form-param-row" key={i} data-testid={`param-row-${i}`}>
                  <label style={{ minWidth: 260 }}>
                    参数 {i + 1}：<code>{p.typeLabel}</code>
                    <span className="muted small">（{p.kind}{p.unit && p.unit !== 'none' ? `，单位 ${unitToZh(p.unit)}` : ''}）</span>
                    {p.factHint && <div className="muted small">{p.factHint}</div>}
                    {p.kind === 'enum' && p.values && (
                      <div className="muted small" data-testid={`param-enum-hint-${i}`}>可选枚举字符串：{p.values.join(' / ')}</div>
                    )}
                    {p.kind === 'fn-expr' && (
                      <div className="muted small" data-testid={`param-funexpr-hint-${i}`}>函数参数：填 JSON 公式对象（含 op 字段，支持 lit/arg/field/cmp/if/and/or/not 等算子），直接点试算由原版 Lean 模型现场验证</div>
                    )}
                    {p.kind === 'fun-table' && p.domainKeys && (
                      <div className="muted small">真值表 JSON 对象，须包含全部键：{p.domainKeys.join(', ')}</div>
                    )}
                  </label>
                  <input
                    type="text"
                    data-testid={`param-input-${i}`}
                    value={paramInputs[i] ?? ''}
                    onChange={(e) => setParamInputs((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))}
                  />
                </div>
              ))}
              {trialInputError && <div className="error-text" data-testid="trial-input-error">{trialInputError}</div>}
              <div className="toolbar">
                <button type="button" className="btn-primary" data-testid="run-model-trial-btn" disabled={!selected.supported || trialRunning} onClick={runTrial}>
                  {trialRunning ? '模型真算中…' : '用 WASM 真算模型'}
                </button>
                <button type="button" className="btn" data-testid="fill-sample-args" onClick={() => {
                  const args = sampleArgsForParams(selected.params, 4);
                  setParamInputs(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))));
                  setTrialInputError('');
                }}>填入另一组示例参数</button>
                {selected.supported && (
                  <button type="button" className="btn" data-testid="use-model-btn" onClick={() => onUseModel(selected.id)}>用此模型做草案对撞 →</button>
                )}
              </div>
              {trialResult && (
                <div className={`manual-out ${trialResult.status === 'ok' ? '' : 'error-text'}`} data-testid="trial-result" data-status={trialResult.status}>
                  {trialResult.status === 'ok'
                    ? `模型实算输出：${JSON.stringify(trialResult.result)}`
                    : `本次未算出：${trialResult.message || trialResult.status}`}
                </div>
              )}
            </>
          ) : (
            <p className="muted">正在加载模型详情…</p>
          )}
        </section>
      </div>

      <section className="panel">
        <h2>单句法条原文核对（对照全语料逐字核验）</h2>
        <p className="muted small">输入中文引文定位（《法名》第X条，支持中文数字条号）与引文文本，系统在本地加载该法全部分条语料逐字比对，并核对条号与版次。</p>
        <div className="form-param-row">
          <label>中文引文定位</label>
          <input type="text" data-testid="quote-citation-input" value={quoteCitation} onChange={(e) => setQuoteCitation(e.target.value)} style={{ flex: 1, minWidth: 260 }} />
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
