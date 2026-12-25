import { useEffect, useMemo, useRef, useState } from 'react';
import type { ModelBridge, ModelSpec } from '../../lib/bridge/types.ts';
import { triToZh, unitToZh } from '../../lib/ir/print.ts';
import { verifyClaim } from '../../lib/verify/engine.ts';
import { verifyAgentAnswer } from '../../lib/verify/answer.ts';
import type { CorpusPackResolver } from '../../lib/verify/citation.ts';
import { getWebCorpusResolver } from '../corpus-loader.ts';
import {
  ANSWER_PRESETS,
  FORM_PRESETS,
  PARAGRAPH_PRESETS,
  PRESET_MODEL_ID,
  QUOTE_PRESETS,
  buildFormVerifyRequest,
  buildJsonExample,
  defaultFieldsForSpec,
  exampleArgsForSpec,
  type FormFields,
  type FormPreset,
  type JsonPresetKind,
} from '../../lib/verify/presets.ts';
import { diffChars, extractQuoteCandidates, matchQuoteText } from '../../lib/verify/quick.ts';
import type { CorpusBundle, VerifyReport } from '../../lib/verify/types.ts';

interface Props {
  bridge: ModelBridge;
  engine: 'precompute' | 'wasm';
  modelOptions: { id: string; title: string }[];
}

type SubTab = 'answer' | 'form' | 'quote' | 'extract' | 'json';

const JSON_PRESETS: { kind: JsonPresetKind; key: string; label: string }[] = [
  { kind: 'ok', key: 'ok', label: '✓ Agent 结论与引用都对（应全绿）' },
  { kind: 'bad-model', key: 'bad-model', label: '✗ Agent 结论与模型真值相反（应打回）' },
  { kind: 'bad-quote', key: 'bad-quote', label: '✗ Agent 编造法条原文（应打回）' },
];

export function AgentVerifyPage(props: Props) {
  const { bridge, engine, modelOptions } = props;
  const [subTab, setSubTab] = useState<SubTab>('answer');
  const [corpus, setCorpus] = useState<CorpusBundle | null>(null);
  const [corpusResolver, setCorpusResolver] = useState<CorpusPackResolver | null>(null);
  const [corpusError, setCorpusError] = useState('');

  useEffect(() => {
    let cancelled = false;
    getWebCorpusResolver()
      .then((r) => { if (!cancelled) setCorpusResolver(r); })
      .catch((e) => { if (!cancelled) setCorpusError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const url = `${import.meta.env.BASE_URL || './'}model-data/corpus-bundle.json`.replace(/([^:]\/)\/+/g, '$1');
    fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`语料包加载失败（HTTP ${r.status}）`);
        return r.json();
      })
      .then((j: CorpusBundle) => { if (!cancelled) setCorpus(j); })
      .catch((e) => { if (!cancelled) setCorpusError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, []);

  // Answer-level verification (whole natural-language answer)
  const [answerText, setAnswerText] = useState<string>(ANSWER_PRESETS[2].text);

  // A. Quote quick typing (pre-filled with real statute quote on first paint)
  const [quickText, setQuickText] = useState<string>(QUOTE_PRESETS[0].text);
  const [quickCitation, setQuickCitation] = useState('');
  const quickMatch = useMemo(
    () => (corpus ? matchQuoteText(quickText, corpus) : null),
    [quickText, corpus],
  );
  const quickDiff = useMemo(
    () => (quickMatch?.referenceSnippet && quickMatch.status !== 'hit' ? diffChars(quickText, quickMatch.referenceSnippet) : []),
    [quickMatch, quickText],
  );

  // B. Paragraph candidate extraction (pre-filled with mixed true/false example)
  const [extractText, setExtractText] = useState<string>(PARAGRAPH_PRESETS[0].text);
  const extractResults = useMemo(() => {
    if (!corpus || !extractText.trim()) return [];
    return extractQuoteCandidates(extractText).map((s) => ({ text: s, m: matchQuoteText(s, corpus) }));
  }, [extractText, corpus]);

  // C. Form-based verification (pre-filled with green preset)
  const defaultModelId = useMemo(() => {
    if (modelOptions.some((m) => m.id === PRESET_MODEL_ID)) return PRESET_MODEL_ID;
    return modelOptions[0]?.id || '';
  }, [modelOptions]);
  const [formModelId, setFormModelId] = useState('');
  const effectiveModelId = formModelId || defaultModelId;
  const [spec, setSpec] = useState<ModelSpec | null>(null);
  const [form, setForm] = useState<FormFields>(() => FORM_PRESETS[1].fields);
  const [presetHint, setPresetHint] = useState<string>(FORM_PRESETS[1].hint);
  const pendingFieldsRef = useRef<{ modelId: string; fields: FormFields } | null>({ modelId: PRESET_MODEL_ID, fields: FORM_PRESETS[1].fields });

  useEffect(() => {
    let cancelled = false;
    if (!effectiveModelId) return;
    bridge.getModelSpec(effectiveModelId)
      .then((s) => {
        if (cancelled) return;
        setSpec(s);
        const pending = pendingFieldsRef.current;
        if (pending && pending.modelId === s.id) {
          setForm(pending.fields);
          pendingFieldsRef.current = null;
        } else {
          setForm(defaultFieldsForSpec(s));
        }
      })
      .catch(() => { if (!cancelled) setSpec(null); });
    return () => { cancelled = true; };
  }, [bridge, effectiveModelId]);

  // Report & JSON mode state
  const [report, setReport] = useState<VerifyReport | null>(null);
  const [running, setRunning] = useState(false);
  const [runErr, setRunErr] = useState('');
  const [jsonText, setJsonText] = useState('');
  const [copiedTip, setCopiedTip] = useState('');
  const jsonPrefilledRef = useRef(false);

  const doVerify = async (req: unknown) => {
    if (!corpus) throw new Error(corpusError || '语料包尚未加载完成');
    setRunning(true);
    setRunErr('');
    try {
      const rep = await verifyClaim(req, { bridge, corpus, ...(corpusResolver ? { corpusResolver } : {}) });
      setReport(rep);
      setCopiedTip('');
      return rep;
    } finally {
      setRunning(false);
    }
  };

  const runAnswerVerify = async (textOverride?: string) => {
    if (!corpus) {
      setRunErr(corpusError || '语料包尚未加载完成');
      return;
    }
    const text = textOverride ?? answerText;
    setRunning(true);
    setRunErr('');
    try {
      const rep = await verifyAgentAnswer(text, { bridge, corpus, ...(corpusResolver ? { corpusResolver } : {}) });
      setReport(rep);
      setCopiedTip('');
      document.getElementById('verify-report-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (e) {
      setRunErr(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  const runDeepQuote = async () => {
    const req = {
      format: 'rule-sandbox-verify',
      quotes: [{ text: quickText, ...(quickCitation.trim() ? { citation: quickCitation.trim() } : {}) }],
    };
    try {
      await doVerify(req);
    } catch (e) {
      setRunErr(e instanceof Error ? e.message : String(e));
    }
  };

  const runForm = async () => {
    try {
      if (!spec) throw new Error('模型参数尚未加载完成');
      const req = await buildFormVerifyRequest(spec, form, bridge);
      await doVerify(req);
    } catch (e) {
      setRunErr(e instanceof Error ? e.message : String(e));
    }
  };

  const applyFormPreset = async (p: FormPreset) => {
    try {
      if (!corpus) throw new Error('语料包尚未加载完成');
      setRunErr('');
      setPresetHint(p.hint);
      pendingFieldsRef.current = { modelId: p.modelId, fields: p.fields };
      setForm(p.fields);
      setFormModelId(p.modelId);
      const s = await bridge.getModelSpec(p.modelId);
      const req = await buildFormVerifyRequest(s, p.fields, bridge);
      await doVerify(req);
      document.getElementById('verify-report-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (e) {
      setRunErr(e instanceof Error ? e.message : String(e));
    }
  };

  const runJson = async (overrideText?: string) => {
    const text = overrideText ?? jsonText;
    try {
      const parsed = JSON.parse(text);
      await doVerify(parsed);
    } catch (e) {
      setRunErr(e instanceof Error ? e.message : String(e));
      setReport(null);
    }
  };

  const applyJsonPreset = async (kind: JsonPresetKind) => {
    try {
      setRunErr('');
      const targetId = modelOptions.some((m) => m.id === PRESET_MODEL_ID) ? PRESET_MODEL_ID : defaultModelId;
      const s = await bridge.getModelSpec(targetId);
      const args = exampleArgsForSpec(s);
      const r = await bridge.run(s.id, args);
      const obj = buildJsonExample(s, r.result ?? null, kind);
      const text = JSON.stringify(obj, null, 2);
      setJsonText(text);
      setSubTab('json');
      await runJson(text);
      document.getElementById('verify-report-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (e) {
      setRunErr(e instanceof Error ? e.message : String(e));
    }
  };

  // Prefill JSON editor once modelOptions are ready (never overwrites later user edits).
  useEffect(() => {
    if (jsonPrefilledRef.current || modelOptions.length === 0) return;
    jsonPrefilledRef.current = true;
    void (async () => {
      try {
        const targetId = modelOptions.some((m) => m.id === PRESET_MODEL_ID) ? PRESET_MODEL_ID : modelOptions[0].id;
        const s = await bridge.getModelSpec(targetId);
        const r = await bridge.run(s.id, exampleArgsForSpec(s));
        const obj = buildJsonExample(s, r.result ?? null, 'ok');
        setJsonText(JSON.stringify(obj, null, 2));
      } catch {
        // Preset buttons still available once clicked.
      }
    })();
  }, [bridge, modelOptions]);

  return (
    <div className="agent-verify-page" data-testid="agent-verify-page">
      <section className="panel">
        <div className="row-between wrap">
          <div>
            <h2>判断核验（本地离线 · 点按钮即可测试）</h2>
            <p className="muted small">下面所有输入框都已预填好内容；直接点「一键测试场景」按钮，或随便改几个字再点核验。</p>
          </div>
          <span className="tag tag-ok">当前模型引擎：{engine === 'wasm' ? 'WASM 现场直调' : '预计算表'}</span>
        </div>
        <div className="warn-banner" data-testid="early-preview-banner">
          早期预览版说明：法条引文可核对上游全语料分包（中文法名/条号）；模型真值核验限 4 部法律的 28 个模型。证据锚点仅数值匹配计强通过、其余记 partial；稳健性仅三值完整域给全域通过；整段回答若含未机器核验的结论句最高只给 partial。结果仅供辅助核查参考，不构成正式法律意见。
        </div>
        <p className="muted small">隐私说明：所有核验都在你的浏览器内完成；输入的法条与卷宗文字只存在当前页面内存中，刷新即清空，不写 localStorage、不上传服务器。</p>
        {corpusError && <div className="error-text" data-testid="corpus-error">{corpusError}</div>}

        <div className="toolbar wrap verify-subtabs">
          <button type="button" className={`btn-small ${subTab === 'answer' ? 'btn-primary' : ''}`} data-testid="verify-sub-answer" onClick={() => setSubTab('answer')}>整段回答核验</button>
          <button type="button" className={`btn-small ${subTab === 'form' ? 'btn-primary' : ''}`} data-testid="verify-sub-form" onClick={() => setSubTab('form')}>打字填表核验</button>
          <button type="button" className={`btn-small ${subTab === 'quote' ? 'btn-primary' : ''}`} data-testid="verify-sub-quote" onClick={() => setSubTab('quote')}>法条打字速查</button>
          <button type="button" className={`btn-small ${subTab === 'extract' ? 'btn-primary' : ''}`} data-testid="verify-sub-extract" onClick={() => setSubTab('extract')}>段落自动挑引文</button>
          <button type="button" className={`btn-small ${subTab === 'json' ? 'btn-primary' : ''}`} data-testid="verify-sub-json" onClick={() => setSubTab('json')}>Agent JSON 模式</button>
        </div>

        {subTab === 'answer' && (
          <div data-testid="panel-answer">
            <div className="preset-panel">
              <div className="muted small"><strong>一键测试整段回答（点击填入并立即核验）</strong>——演示「真引文 / 编造引文 / 真引文夹带未核结论」三种典型情况：</div>
              <div className="toolbar wrap">
                {ANSWER_PRESETS.map((p) => (
                  <button type="button" key={p.key} className="btn-small" data-testid={`answer-preset-${p.key}`} disabled={running || !corpus} onClick={() => { setAnswerText(p.text); void runAnswerVerify(p.text); }}>{p.label}</button>
                ))}
              </div>
            </div>
            <label className="block-label">断案 Agent 的完整回答原文（直接打字或粘贴一整段，不用拆 JSON；附近带《法名》第X条时也会核对条号）</label>
            <textarea className="code-area" rows={6} data-testid="answer-text-input" value={answerText} onChange={(e) => setAnswerText(e.target.value)} />
            <div className="toolbar">
              <button type="button" className="btn-primary" data-testid="run-answer-verify-btn" disabled={running || !corpus} onClick={() => runAnswerVerify()}>{running ? '核验中…' : '核验整段回答'}</button>
            </div>
          </div>
        )}

        {subTab === 'quote' && (
          <div data-testid="panel-quote">
            <div className="muted small">一键测试场景（点击立即填入并出结果）：</div>
            <div className="toolbar wrap">
              {QUOTE_PRESETS.map((q) => (
                <button type="button" key={q.key} className="btn-small" data-testid={`q-preset-${q.key}`} onClick={() => setQuickText(q.text)}>{q.label}</button>
              ))}
            </div>
            <label className="block-label">法条文字（已预填，可直接改任意字/标点；空格换行忽略，文字标点严格比对）</label>
            <textarea className="code-area" rows={3} data-testid="quick-quote-input" value={quickText} onChange={(e) => setQuickText(e.target.value)} />
            <label className="block-label">可选：法名与条号（如「《劳动合同法》第十条」或「《行政许可法》第四十二条」——填了可按需加载上游全语料核对整条原文与条号）</label>
            <input type="text" className="full-width" data-testid="quick-citation-input" value={quickCitation} onChange={(e) => setQuickCitation(e.target.value)} placeholder="例如：《劳动合同法》第十条（不填则先查默认快查语料）" />
            <div className="toolbar wrap">
              <button type="button" className="btn-small btn-primary" data-testid="quick-deep-verify-btn" disabled={running || !corpus} onClick={runDeepQuote}>按上游全语料核验这句（支持中文法名条号）</button>
              <span className="muted small">上方即时比对为默认快查包（{corpus?.files.length ?? '加载中'} 个锚点）；点上方按钮走全语料分包核验。</span>
            </div>
            {quickMatch && quickMatch.status !== 'empty' && (
              <div className="quick-result" data-testid="quick-quote-result" data-status={quickMatch.status}>
                <div className={quickMatch.status === 'hit' ? 'tag tag-ok' : 'tag tag-bad'} data-testid="quick-quote-status">
                  {quickMatch.status === 'hit' ? '逐字命中锁定语料 ✓' : quickMatch.status === 'partial-hit' ? '核心片段命中，但非整句逐字一致' : '未逐字命中'}
                </div>
                <div className="small" data-testid="quick-quote-file">{quickMatch.message}{quickMatch.matchedFile ? `（文件：${quickMatch.matchedFile}）` : ''}</div>
                {quickDiff.length > 0 && quickMatch.referenceSnippet && (
                  <div className="diff-box" data-testid="quick-quote-diff">
                    <div className="muted small">差异对照（红删除线＝多写/写错的字；绿底＝原文有但你漏写的字）：</div>
                    <div className="diff-line">
                      {quickDiff.map((s, i) => (
                        s.type === 'same' ? <span key={i}>{s.text}</span> : s.type === 'del'
                          ? <del key={i} className="diff-del">{s.text}</del>
                          : <ins key={i} className="diff-add">{s.text}</ins>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {subTab === 'extract' && (
          <div data-testid="panel-extract">
            <div className="muted small">一键测试段落：</div>
            <div className="toolbar wrap">
              {PARAGRAPH_PRESETS.map((p) => (
                <button type="button" key={p.key} className="btn-small" data-testid={`p-preset-${p.key}`} onClick={() => setExtractText(p.text)}>{p.label}</button>
              ))}
            </div>
            <label className="block-label">中文法律分析段落（已预填，可直接编辑）</label>
            <textarea className="code-area" rows={5} data-testid="extract-input" value={extractText} onChange={(e) => setExtractText(e.target.value)} />
            <div className="muted small">共识别 {extractResults.length} 个候选片段（最多取前 20 个）：</div>
            <div data-testid="extract-results">
              {extractResults.map((item, i) => (
                <div className="extract-item" key={i} data-testid="extract-item" data-status={item.m.status}>
                  <span className={item.m.status === 'hit' ? 'tag tag-ok' : 'tag tag-bad'}>{item.m.status === 'hit' ? '逐字命中' : '非逐字/未命中'}</span>
                  <span className="extract-text">「{item.text}」</span>
                  <div className="muted small">{item.m.matchedFile ? `对应文件：${item.m.matchedFile}` : item.m.message}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {subTab === 'form' && (
          <div data-testid="panel-form">
            <div className="preset-panel" data-testid="form-presets">
              <div className="muted small"><strong>一键测试场景（点击自动填表并立即核验）</strong>——每个按钮的结果都已通过真实模型测试校验：</div>
              <div className="toolbar wrap">
                {FORM_PRESETS.map((p) => (
                  <button type="button" key={p.key} className="btn-small" data-testid={`form-preset-${p.key}`} disabled={running || !corpus} onClick={() => applyFormPreset(p)}>{p.label}</button>
                ))}
              </div>
              <div className="preset-hint" data-testid="preset-hint">{presetHint}</div>
            </div>

            {spec && (
              <>
                <div className="toolbar wrap">
                  <label>上游模型：</label>
                  <select data-testid="v-model-select" value={effectiveModelId} onChange={(e) => { pendingFieldsRef.current = null; setFormModelId(e.target.value); }}>
                    {modelOptions.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
                  </select>
                </div>
                <blockquote className="law-quote small-quote">{spec.quote}</blockquote>

                <h4>1. 事实参数（打字/点选，不用写 JSON）</h4>
                <div className="form-param-list">
                  {spec.params.map((p) => (
                    <div className="form-param-row" key={p.index}>
                      <div className="small"><strong>参数 {p.index + 1}</strong>（{p.typeLabel}{p.unit && p.unit !== 'none' ? ` · ${unitToZh(p.unit)}` : ''}）</div>
                      {p.kind === 'tri' ? (
                        <select data-testid={`v-param-${p.index}`} value={form.paramRaws[p.index] ?? 'negated'} onChange={(e) => setForm({ ...form, paramRaws: { ...form.paramRaws, [p.index]: e.target.value } })}>
                          <option value="established">成立 (established)</option>
                          <option value="negated">不成立 (negated)</option>
                          <option value="undetermined">不确定 (undetermined)</option>
                        </select>
                      ) : p.kind === 'option-int' ? (
                        <input type="number" data-testid={`v-param-${p.index}`} value={form.paramRaws[p.index] ?? ''} onChange={(e) => setForm({ ...form, paramRaws: { ...form.paramRaws, [p.index]: e.target.value } })} placeholder="数字；留空表示未知 null" />
                      ) : p.kind === 'int' ? (
                        <input type="number" data-testid={`v-param-${p.index}`} value={form.paramRaws[p.index] ?? ''} onChange={(e) => setForm({ ...form, paramRaws: { ...form.paramRaws, [p.index]: e.target.value } })} />
                      ) : p.kind === 'bool' ? (
                        <select data-testid={`v-param-${p.index}`} value={form.paramRaws[p.index] ?? 'true'} onChange={(e) => setForm({ ...form, paramRaws: { ...form.paramRaws, [p.index]: e.target.value } })}>
                          <option value="true">true</option>
                          <option value="false">false</option>
                        </select>
                      ) : (
                        <input type="text" className="const-input" data-testid={`v-param-${p.index}`} value={form.paramRaws[p.index] ?? ''} onChange={(e) => setForm({ ...form, paramRaws: { ...form.paramRaws, [p.index]: e.target.value } })} />
                      )}
                      <input
                        type="text"
                        className="evidence-inline-input"
                        data-testid={`v-evidence-${p.index}`}
                        value={form.evidenceRaws[p.index] ?? ''}
                        onChange={(e) => setForm({ ...form, evidenceRaws: { ...form.evidenceRaws, [p.index]: e.target.value } })}
                        placeholder="（可选）卷宗里支持该参数的原文摘录（≥6字）"
                      />
                    </div>
                  ))}
                </div>

                <h4>2. 我认为的结论</h4>
                <div className="toolbar wrap">
                  {spec.result.kind !== 'tri' && (
                    <select data-testid="v-extract" value={form.extractSel} onChange={(e) => setForm({ ...form, extractSel: e.target.value })}>
                      <option value="direct">整体（不提取三值）</option>
                      <option value="index:0">元组第 1 项</option>
                      <option value="index:1">元组第 2 项</option>
                      <option value="index:2">元组第 3 项</option>
                      {(spec.result.fields || []).map((f) => <option key={f} value={`field:${f}`}>字段 {f}</option>)}
                    </select>
                  )}
                  <select data-testid="v-expected-conclusion" value={form.expectedSel} onChange={(e) => setForm({ ...form, expectedSel: e.target.value })}>
                    <option value="established">我认为结论：成立</option>
                    <option value="negated">我认为结论：不成立</option>
                    <option value="undetermined">我认为结论：未定</option>
                    <option value="">只算给我看，不比对结论</option>
                  </select>
                </div>

                <h4>3. 卷宗原文（用于核对上方证据摘录）</h4>
                <textarea className="code-area" rows={3} data-testid="v-material-text" value={form.materialText} onChange={(e) => setForm({ ...form, materialText: e.target.value })} />

                <div className="rob-box">
                  <label className="inline-label">
                    <input type="checkbox" data-testid="v-rob-toggle" checked={form.robOn} onChange={(e) => setForm({ ...form, robOn: e.target.checked })} />
                    加测稳健性：以当前参数算出的结果为准，变动一个参数看结论会不会变
                  </label>
                  {form.robOn && (
                    <div className="toolbar wrap">
                      <label>变动参数：</label>
                      <select data-testid="v-rob-arg" value={form.robArg} onChange={(e) => setForm({ ...form, robArg: Number(e.target.value) })}>
                        {spec.params.map((p) => <option key={p.index} value={p.index}>参数 {p.index + 1}（{p.typeLabel}）</option>)}
                      </select>
                      <label>测试取值（逗号分隔）：</label>
                      <input type="text" data-testid="v-rob-cands" value={form.robCands} onChange={(e) => setForm({ ...form, robCands: e.target.value })} />
                    </div>
                  )}
                </div>

                <div className="toolbar">
                  <button type="button" className="btn-primary" data-testid="run-form-verify-btn" disabled={running || !corpus} onClick={runForm}>{running ? '核验中…' : '按当前表单核验'}</button>
                  <button type="button" className="btn" data-testid="form-to-json-btn" onClick={async () => {
                    try { setJsonText(JSON.stringify(await buildFormVerifyRequest(spec, form, bridge), null, 2)); setSubTab('json'); }
                    catch (e) { setRunErr(e instanceof Error ? e.message : String(e)); }
                  }}>转成 JSON 查看/微调</button>
                </div>
              </>
            )}
          </div>
        )}

        {subTab === 'json' && (
          <div data-testid="panel-json">
            <div className="muted small">一键测试 Agent 输出：</div>
            <div className="toolbar wrap">
              {JSON_PRESETS.map((jp) => (
                <button type="button" key={jp.key} className="btn-small" data-testid={`j-preset-${jp.key}`} disabled={running || !corpus} onClick={() => applyJsonPreset(jp.kind)}>{jp.label}</button>
              ))}
            </div>
            <label className="block-label">VerifyClaimRequest JSON（已预填，可编辑或粘贴 Agent 输出）</label>
            <textarea className="code-area" rows={12} data-testid="verify-json-input" value={jsonText} onChange={(e) => setJsonText(e.target.value)} />
            <div className="toolbar wrap">
              <button type="button" className="btn-primary" data-testid="run-json-verify-btn" disabled={running || !corpus || !jsonText.trim()} onClick={() => runJson()}>核验这段 JSON</button>
              <button type="button" className="btn" data-testid="v-fill-example" onClick={() => applyJsonPreset('ok')}>重置为全绿示例</button>
              <input type="file" accept="application/json" data-testid="verify-json-file" onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) {
                  const t = await f.text();
                  setJsonText(t);
                  await runJson(t);
                }
              }} />
            </div>
          </div>
        )}

        {runErr && <div className="error-text" data-testid="verify-run-error">{runErr}</div>}
      </section>

      <div id="verify-report-anchor" />
      {report && <VerifyReportView report={report} copiedTip={copiedTip} setCopiedTip={setCopiedTip} />}
    </div>
  );
}

function VerifyReportView({ report, copiedTip, setCopiedTip }: { report: VerifyReport; copiedTip: string; setCopiedTip: (s: string) => void }) {
  const overallText = report.overall === 'verified'
    ? '全部核验通过（本次提交的核验项均一致）'
    : report.overall === 'rejected'
      ? '存在核验未通过项（已打回，请按下方修正提示处理）'
      : '部分通过 / 有未核验项（不能表述为已全部证实）';
  const badgeClass = report.overall === 'verified' ? 'tag tag-ok' : report.overall === 'rejected' ? 'tag tag-bad' : 'tag tag-warn';

  const copyFeedback = async () => {
    const text = report.feedbackForAgent.join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTip('已复制到剪贴板，可直接粘贴给断案 Agent');
    } catch {
      setCopiedTip('剪贴板受限，请直接在下方文本框全选复制');
    }
  };

  return (
    <section className="panel verify-report" data-testid="verify-report" data-overall={report.overall}>
      <div className="row-between wrap">
        <h3>核验报告</h3>
        <span className={badgeClass} data-testid="verify-overall" data-status={report.overall}>{overallText}</span>
      </div>
      <div className="summary-cards">
        <div className="stat-box">通过：<strong data-testid="v-pass-count">{report.counts.pass}</strong></div>
        <div className="stat-box">失败：<strong data-testid="v-fail-count">{report.counts.fail}</strong></div>
        <div className="stat-box">未核验(skipped)：<strong>{report.counts.skipped}</strong></div>
        <div className="stat-box">部分完成(partial)：<strong>{report.counts.partial}</strong></div>
      </div>

      {report.temporalWarnings.length > 0 && (
        <div className="warn-banner" data-testid="temporal-warnings">
          {report.temporalWarnings.map((w, i) => <div key={i}>{w.message}（模型 {w.modelId}）</div>)}
        </div>
      )}

      {report.quoteChecks.length > 0 && (
        <div className="report-block">
          <h4>法条引文与版次核对</h4>
          {report.quoteChecks.map((q, i) => (
            <div className="verify-line" key={i} data-status={q.status}>
              <span className={q.status === 'pass' ? 'tag tag-ok' : 'tag tag-bad'}>{q.status === 'pass' ? '通过' : '未通过'}</span>
              <span>「{q.text}」—— {q.message}{q.matchedFile ? `（${q.matchedFile}）` : ''}</span>
            </div>
          ))}
        </div>
      )}

      {report.modelChecks.length > 0 && (
        <div className="report-block">
          <h4>模型真值核对</h4>
          {report.modelChecks.map((m, i) => (
            <div className="verify-line" key={i} data-status={m.status} data-testid="model-check-item">
              <span className={m.status === 'pass' ? 'tag tag-ok' : m.status === 'fail' ? 'tag tag-bad' : 'tag tag-warn'}>
                {m.status === 'pass' ? '一致' : m.status === 'fail' ? '不一致' : '参考结果'}
              </span>
              <div>
                <div>{m.message}</div>
                <code className="small">参数 {JSON.stringify(m.args)} → 模型输出 {JSON.stringify(m.actualResult)}{m.actualConclusion ? `（三值：${triToZh(m.actualConclusion)}）` : ''}</code>
              </div>
            </div>
          ))}
        </div>
      )}

      {report.evidenceChecks.length > 0 && (
        <div className="report-block">
          <h4>卷宗证据锚点核对（强通过需数值匹配）</h4>
          {report.evidenceChecks.map((e, i) => (
            <div className="verify-line" key={i} data-status={e.status} data-testid="evidence-check-item">
              <span className={e.status === 'pass' ? 'tag tag-ok' : e.status === 'fail' ? 'tag tag-bad' : 'tag tag-warn'}>
                {e.status === 'pass' ? '数值匹配锚点' : e.status === 'fail' ? '未命中/无效' : e.status === 'partial' ? '弱关联(partial)' : '未核验'}
              </span>
              <span>参数 #{e.argIndex + 1} 摘录「{e.excerpt}」：{e.message}</span>
            </div>
          ))}
        </div>
      )}

      {report.robustnessChecks.length > 0 && (
        <div className="report-block">
          <h4>稳健性反例核验（仅三值完整域给强通过）</h4>
          {report.robustnessChecks.map((r, i) => (
            <div className="verify-line" key={i} data-status={r.status} data-testid="robustness-item">
              <span className={r.status === 'pass-exhaustive' ? 'tag tag-ok' : r.status === 'fail' ? 'tag tag-bad' : 'tag tag-warn'}>
                {r.status === 'pass-exhaustive' ? '三值全域成立' : r.status === 'fail' ? '找到反例' : '非全域(partial)/未判定'}
              </span>
              <span>测试 {r.testedCount}/{r.totalCount} 组{r.verifierExpanded ? '（已自动补齐三值域）' : ''} —— {r.message}</span>
            </div>
          ))}
        </div>
      )}

      {report.answerSummary && (
        <div className="preset-panel" data-testid="answer-summary">
          <h4>整段回答核验摘要</h4>
          <div className="small">识别法条引文片段：{report.answerSummary.detectedQuoteCount} 处（通过 {report.answerSummary.verifiedQuoteCount}，未通过 {report.answerSummary.failedQuoteCount}）</div>
          <div className="small">未纳入机器模型核验的结论性句子（启发式估算）：<strong data-testid="unverified-claim-count">{report.answerSummary.estimatedUnverifiedClaimSentences}</strong> 句</div>
          {report.answerSummary.unverifiedClaimSentencesPreview.length > 0 && (
            <ul className="small" data-testid="unverified-claims-preview">
              {report.answerSummary.unverifiedClaimSentencesPreview.map((s, i) => <li key={i}>{s}</li>)}
            </ul>
          )}
        </div>
      )}

      {report.feedbackForAgent.length > 0 && (
        <div className="feedback-box" data-testid="verify-feedback">
          <div className="row-between">
            <h4>给 Agent 的修正提示（可粘贴回断案 Agent）</h4>
            <button type="button" className="btn-small" data-testid="copy-feedback-btn" onClick={copyFeedback}>一键复制修正反馈</button>
          </div>
          <textarea className="code-area" rows={4} readOnly data-testid="feedback-textarea" value={report.feedbackForAgent.join('\n')} />
          {copiedTip && <div className="muted small" data-testid="copy-feedback-tip">{copiedTip}</div>}
        </div>
      )}

      <ul className="muted small boundary-notes">
        {report.boundaryNotes.map((b, i) => <li key={i}>{b}</li>)}
      </ul>
    </section>
  );
}
