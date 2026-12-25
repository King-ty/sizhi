import { useEffect, useMemo, useState } from 'react';
import type { JsonValue, ModelBridge, ModelSpec, ParamSpec } from '../../lib/bridge/types.ts';
import type { ResultExtract } from '../../lib/collide/mapping.ts';
import type { Tri } from '../../lib/ir/types.ts';
import { triToZh, unitToZh } from '../../lib/ir/print.ts';
import { verifyClaim } from '../../lib/verify/engine.ts';
import { diffChars, extractQuoteCandidates, matchQuoteText } from '../../lib/verify/quick.ts';
import type { CorpusBundle, VerifyClaimRequest, VerifyReport } from '../../lib/verify/types.ts';

interface Props {
  bridge: ModelBridge;
  engine: 'precompute' | 'wasm';
  modelOptions: { id: string; title: string }[];
}

type SubTab = 'form' | 'quote' | 'extract' | 'json';

function defaultParamRaw(p: ParamSpec): string {
  switch (p.kind) {
    case 'tri':
      return 'negated';
    case 'option-int':
      return '25';
    case 'int':
      return '20';
    case 'bool':
      return 'true';
    case 'struct': {
      const obj: Record<string, JsonValue> = {};
      for (const f of p.fields || []) {
        obj[f.name] = f.kind === 'tri' ? 'negated' : f.kind === 'bool' ? false : 0;
      }
      return JSON.stringify(obj);
    }
    default:
      return '';
  }
}

function parseParamRaw(p: ParamSpec, raw: string): JsonValue {
  const t = raw.trim();
  if (p.kind === 'tri') {
    if (t !== 'established' && t !== 'negated' && t !== 'undetermined') throw new Error(`参数 ${p.index + 1} 须为三值`);
    return t;
  }
  if (p.kind === 'option-int') {
    if (t === '' || t === 'null') return null;
    const n = Number(t);
    if (!Number.isFinite(n)) throw new Error(`参数 ${p.index + 1} 须为数字或留空（未知）`);
    return n;
  }
  if (p.kind === 'int') {
    const n = Number(t);
    if (t === '' || !Number.isFinite(n)) throw new Error(`参数 ${p.index + 1} 须为有效数字`);
    return n;
  }
  if (p.kind === 'bool') {
    return t === 'true';
  }
  try {
    return JSON.parse(t) as JsonValue;
  } catch {
    throw new Error(`参数 ${p.index + 1}（结构体）不是合法 JSON 对象`);
  }
}

function parseCandidates(raw: string, kind: ParamSpec['kind']): JsonValue[] {
  return raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean).map((tok) => {
    if (tok === 'null' || tok === '') return null;
    if (tok === 'established' || tok === 'negated' || tok === 'undetermined') return tok;
    if (tok === 'true') return true;
    if (tok === 'false') return false;
    const n = Number(tok);
    if (!Number.isNaN(n)) return n;
    throw new Error(`稳健性候选值「${tok}」无法识别（kind=${kind}）`);
  });
}

export function AgentVerifyPage(props: Props) {
  const { bridge, engine, modelOptions } = props;
  const [subTab, setSubTab] = useState<SubTab>('form');
  const [corpus, setCorpus] = useState<CorpusBundle | null>(null);
  const [corpusError, setCorpusError] = useState('');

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

  // A. Quote quick typing state
  const [quickText, setQuickText] = useState('');
  const quickMatch = useMemo(
    () => (corpus ? matchQuoteText(quickText, corpus) : null),
    [quickText, corpus],
  );
  const quickDiff = useMemo(
    () => (quickMatch?.referenceSnippet && quickMatch.status !== 'hit' ? diffChars(quickText, quickMatch.referenceSnippet) : []),
    [quickMatch, quickText],
  );

  // B. Paragraph candidate extraction state
  const [extractText, setExtractText] = useState('');
  const extractResults = useMemo(() => {
    if (!corpus || !extractText.trim()) return [];
    return extractQuoteCandidates(extractText).map((s) => ({ text: s, m: matchQuoteText(s, corpus) }));
  }, [extractText, corpus]);

  // C. Form-based verification state
  const defaultModelId = useMemo(() => {
    const known = modelOptions.find((m) => m.id.endsWith('art42GeneralTimeLimit'));
    return known?.id || modelOptions[0]?.id || '';
  }, [modelOptions]);
  const [formModelId, setFormModelId] = useState('');
  const effectiveModelId = formModelId || defaultModelId;
  const [spec, setSpec] = useState<ModelSpec | null>(null);
  const [paramRaws, setParamRaws] = useState<Record<number, string>>({});
  const [evidenceRaws, setEvidenceRaws] = useState<Record<number, string>>({});
  const [extractSel, setExtractSel] = useState('direct');
  const [expectedSel, setExpectedSel] = useState('established');
  const [materialText, setMaterialText] = useState('');
  const [robOn, setRobOn] = useState(false);
  const [robArg, setRobArg] = useState(0);
  const [robCands, setRobCands] = useState('negated,established');

  useEffect(() => {
    let cancelled = false;
    if (!effectiveModelId) return;
    bridge.getModelSpec(effectiveModelId)
      .then((s) => {
        if (cancelled) return;
        setSpec(s);
        const raws: Record<number, string> = {};
        for (const p of s.params) raws[p.index] = defaultParamRaw(p);
        setParamRaws(raws);
        setEvidenceRaws({});
        if (s.result.kind === 'tri') setExtractSel('direct');
        else if (s.result.kind === 'tuple-tri') setExtractSel('index:0');
        else if (s.result.fields?.length) setExtractSel(`field:${s.result.fields[0]}`);
        else setExtractSel('direct');
        setRobArg(s.params.find((p) => p.kind === 'tri')?.index ?? 0);
        setRobCands(s.params.some((p) => p.kind === 'tri') ? 'negated,undetermined,established' : '10,25,50');
      })
      .catch(() => { if (!cancelled) setSpec(null); });
    return () => { cancelled = true; };
  }, [bridge, effectiveModelId]);

  const parseExtractSel = (): ResultExtract => {
    if (extractSel.startsWith('index:')) return { kind: 'index', index: Number(extractSel.slice(6)) };
    if (extractSel.startsWith('field:')) return { kind: 'field', field: extractSel.slice(6) };
    return { kind: 'direct' };
  };

  const buildFormRequest = async (): Promise<VerifyClaimRequest> => {
    if (!spec) throw new Error('模型参数尚未加载完成');
    const args: JsonValue[] = spec.params.map((p) => parseParamRaw(p, paramRaws[p.index] ?? ''));
    const evList = Object.entries(evidenceRaws)
      .map(([k, v]) => ({ argIndex: Number(k), excerpt: v }))
      .filter((x) => x.excerpt.trim() !== '');
    const claim: NonNullable<VerifyClaimRequest['claims']>[number] = {
      modelId: spec.id,
      args,
    };
    if (expectedSel !== '') {
      claim.expectedConclusion = expectedSel as Tri;
      claim.resultExtract = parseExtractSel();
    }
    if (evList.length > 0) claim.evidence = evList;

    if (robOn) {
      const candidates = parseCandidates(robCands, spec.params[robArg]?.kind || 'tri');
      if (candidates.length === 0) throw new Error('稳健性候选值不能为空');
      const rb = await bridge.run(spec.id, args);
      if (rb.status !== 'ok' || rb.result === undefined) throw new Error(`无法计算稳健性基准结果：${rb.message || rb.status}`);
      claim.robustness = {
        expectedResult: rb.result,
        vary: [{ argIndex: robArg, candidates }],
      };
    }

    const req: VerifyClaimRequest = { format: 'rule-sandbox-verify', claims: [claim] };
    if (materialText.trim()) req.caseMaterials = [{ id: 'material-1', title: '用户输入卷宗材料', text: materialText }];
    return req;
  };

  // Report & JSON mode state
  const [report, setReport] = useState<VerifyReport | null>(null);
  const [running, setRunning] = useState(false);
  const [runErr, setRunErr] = useState('');
  const [jsonText, setJsonText] = useState('');
  const [copiedTip, setCopiedTip] = useState('');

  const doVerify = async (req: unknown) => {
    if (!corpus) throw new Error(corpusError || '语料包尚未加载完成');
    setRunning(true);
    setRunErr('');
    try {
      const rep = await verifyClaim(req, { bridge, corpus });
      setReport(rep);
      return rep;
    } finally {
      setRunning(false);
    }
  };

  const runForm = async () => {
    try {
      const req = await buildFormRequest();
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

  const fillExampleJson = async () => {
    try {
      const targetId = modelOptions.some((m) => m.id.endsWith('art42GeneralTimeLimit'))
        ? 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit'
        : defaultModelId;
      const s = await bridge.getModelSpec(targetId);
      const args = s.params.map((p) => (p.kind === 'tri' ? 'negated' : p.kind === 'option-int' ? 25 : 25));
      const runOnce = await bridge.run(s.id, args);
      const example: VerifyClaimRequest = {
        format: 'rule-sandbox-verify',
        quotes: [{ text: s.quote.slice(0, 30), lawId: s.lawId, article: s.article }],
        claims: [{
          modelId: s.id,
          args,
          ...(runOnce.status === 'ok' && runOnce.result !== undefined ? { expectedResult: runOnce.result } : {}),
        }],
      };
      setJsonText(JSON.stringify(example, null, 2));
      setSubTab('json');
    } catch (e) {
      setRunErr(e instanceof Error ? e.message : String(e));
    }
  };

  const fillQuoteDemo = () => {
    if (!corpus) return;
    const f = corpus.files[0];
    setQuickText(f.text.replace(/\s+/g, '').slice(0, 28) || f.text.slice(0, 28));
  };

  return (
    <div className="agent-verify-page" data-testid="agent-verify-page">
      <section className="panel">
        <div className="row-between wrap">
          <div>
            <h2>判断核验（本地离线）</h2>
            <p className="muted small">核验断案 Agent 或你自己的判断：法条是不是原文、模型真算结果是否一致、证据摘录是否真在卷宗里、结论对未定事实稳不稳。</p>
          </div>
          <span className="tag tag-ok">当前模型引擎：{engine === 'wasm' ? 'WASM 现场直调' : '预计算表'}</span>
        </div>
        <p className="muted small">隐私说明：所有核验都在你的浏览器内完成；输入的法条与卷宗文字只存在当前页面内存中，刷新即清空，不写 localStorage、不上传服务器。</p>
        {corpusError && <div className="error-text" data-testid="corpus-error">{corpusError}</div>}

        <div className="toolbar wrap verify-subtabs">
          <button type="button" className={`btn-small ${subTab === 'form' ? 'btn-primary' : ''}`} data-testid="verify-sub-form" onClick={() => setSubTab('form')}>打字填表核验</button>
          <button type="button" className={`btn-small ${subTab === 'quote' ? 'btn-primary' : ''}`} data-testid="verify-sub-quote" onClick={() => setSubTab('quote')}>法条打字速查</button>
          <button type="button" className={`btn-small ${subTab === 'extract' ? 'btn-primary' : ''}`} data-testid="verify-sub-extract" onClick={() => setSubTab('extract')}>段落自动挑引文</button>
          <button type="button" className={`btn-small ${subTab === 'json' ? 'btn-primary' : ''}`} data-testid="verify-sub-json" onClick={() => setSubTab('json')}>Agent JSON 模式</button>
        </div>

        {subTab === 'quote' && (
          <div data-testid="panel-quote">
            <label className="block-label">直接打字或粘贴一句法条（空格/换行忽略，文字和标点严格比对）</label>
            <textarea className="code-area" rows={3} data-testid="quick-quote-input" value={quickText} onChange={(e) => setQuickText(e.target.value)} placeholder="例如：行政机关应当自受理行政许可申请之日起二十日内作出行政许可决定" />
            <div className="toolbar">
              <button type="button" className="btn-small" data-testid="quick-quote-demo" onClick={fillQuoteDemo}>填入真实原文示例</button>
              <span className="muted small">已锁定语料文件：{corpus?.files.length ?? '加载中'} 个</span>
            </div>
            {quickMatch && quickMatch.status !== 'empty' && (
              <div className="quick-result" data-testid="quick-quote-result" data-status={quickMatch.status}>
                <div className={quickMatch.status === 'hit' ? 'tag tag-ok' : 'tag tag-bad'} data-testid="quick-quote-status">
                  {quickMatch.status === 'hit' ? '逐字命中锁定语料 ✓' : quickMatch.status === 'partial-hit' ? '核心片段命中，但非整句逐字一致' : '未逐字命中'}
                </div>
                <div className="small" data-testid="quick-quote-file">{quickMatch.message}{quickMatch.matchedFile ? `（文件：${quickMatch.matchedFile}）` : ''}</div>
                {quickDiff.length > 0 && quickMatch.referenceSnippet && (
                  <div className="diff-box" data-testid="quick-quote-diff">
                    <div className="muted small">差异对照（红删除线＝你多写/写错的字；绿底＝原文有但你漏写的字）：</div>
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
            <label className="block-label">输入或粘贴一段中文法律分析（自动挑出引号片段与带条号句子核对）</label>
            <textarea className="code-area" rows={5} data-testid="extract-input" value={extractText} onChange={(e) => setExtractText(e.target.value)} placeholder="例如：某文章称「行政机关应当自受理行政许可申请之日起二十日内作出行政许可决定」，还说「处罚期限一律不得超过十日」。" />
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

        {subTab === 'form' && spec && (
          <div data-testid="panel-form">
            <div className="toolbar wrap">
              <label>上游模型：</label>
              <select data-testid="v-model-select" value={effectiveModelId} onChange={(e) => setFormModelId(e.target.value)}>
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
                    <select data-testid={`v-param-${p.index}`} value={paramRaws[p.index] ?? 'negated'} onChange={(e) => setParamRaws({ ...paramRaws, [p.index]: e.target.value })}>
                      <option value="established">成立 (established)</option>
                      <option value="negated">不成立 (negated)</option>
                      <option value="undetermined">不确定 (undetermined)</option>
                    </select>
                  ) : p.kind === 'option-int' ? (
                    <input type="number" data-testid={`v-param-${p.index}`} value={paramRaws[p.index] ?? ''} onChange={(e) => setParamRaws({ ...paramRaws, [p.index]: e.target.value })} placeholder="数字；留空表示未知 null" />
                  ) : p.kind === 'int' ? (
                    <input type="number" data-testid={`v-param-${p.index}`} value={paramRaws[p.index] ?? ''} onChange={(e) => setParamRaws({ ...paramRaws, [p.index]: e.target.value })} />
                  ) : p.kind === 'bool' ? (
                    <select data-testid={`v-param-${p.index}`} value={paramRaws[p.index] ?? 'true'} onChange={(e) => setParamRaws({ ...paramRaws, [p.index]: e.target.value })}>
                      <option value="true">true</option>
                      <option value="false">false</option>
                    </select>
                  ) : (
                    <input type="text" className="const-input" data-testid={`v-param-${p.index}`} value={paramRaws[p.index] ?? ''} onChange={(e) => setParamRaws({ ...paramRaws, [p.index]: e.target.value })} />
                  )}
                  <input
                    type="text"
                    className="evidence-inline-input"
                    data-testid={`v-evidence-${p.index}`}
                    value={evidenceRaws[p.index] ?? ''}
                    onChange={(e) => setEvidenceRaws({ ...evidenceRaws, [p.index]: e.target.value })}
                    placeholder="（可选）卷宗里支持该参数的原文摘录（≥6字）"
                  />
                </div>
              ))}
            </div>

            <h4>2. 我认为的结论</h4>
            <div className="toolbar wrap">
              {spec.result.kind !== 'tri' && (
                <select data-testid="v-extract" value={extractSel} onChange={(e) => setExtractSel(e.target.value)}>
                  <option value="direct">整体（不提取三值）</option>
                  <option value="index:0">元组第 1 项</option>
                  <option value="index:1">元组第 2 项</option>
                  <option value="index:2">元组第 3 项</option>
                  {(spec.result.fields || []).map((f) => <option key={f} value={`field:${f}`}>字段 {f}</option>)}
                </select>
              )}
              <select data-testid="v-expected-conclusion" value={expectedSel} onChange={(e) => setExpectedSel(e.target.value)}>
                <option value="established">我认为结论：成立</option>
                <option value="negated">我认为结论：不成立</option>
                <option value="undetermined">我认为结论：未定</option>
                <option value="">只算给我看，不比对结论</option>
              </select>
            </div>

            <h4>3. 卷宗原文（可选，用于核对上方证据摘录）</h4>
            <textarea className="code-area" rows={3} data-testid="v-material-text" value={materialText} onChange={(e) => setMaterialText(e.target.value)} placeholder="粘贴或打字输入卷宗材料原文；不填则证据锚点标为未核验（skipped）。" />

            <div className="rob-box">
              <label className="inline-label">
                <input type="checkbox" data-testid="v-rob-toggle" checked={robOn} onChange={(e) => setRobOn(e.target.checked)} />
                加测稳健性：以当前参数算出的结果为准，变动一个参数看结论会不会变
              </label>
              {robOn && (
                <div className="toolbar wrap">
                  <label>变动参数：</label>
                  <select data-testid="v-rob-arg" value={robArg} onChange={(e) => setRobArg(Number(e.target.value))}>
                    {spec.params.map((p) => <option key={p.index} value={p.index}>参数 {p.index + 1}（{p.typeLabel}）</option>)}
                  </select>
                  <label>测试取值（逗号分隔）：</label>
                  <input type="text" data-testid="v-rob-cands" value={robCands} onChange={(e) => setRobCands(e.target.value)} placeholder="如 21,25,30 或 negated,established" />
                </div>
              )}
            </div>

            <div className="toolbar">
              <button type="button" className="btn-primary" data-testid="run-form-verify-btn" disabled={running || !corpus} onClick={runForm}>{running ? '核验中…' : '开始核验'}</button>
              <button type="button" className="btn" data-testid="form-to-json-btn" onClick={async () => {
                try { setJsonText(JSON.stringify(await buildFormRequest(), null, 2)); setSubTab('json'); }
                catch (e) { setRunErr(e instanceof Error ? e.message : String(e)); }
              }}>转成 JSON 查看/微调</button>
            </div>
          </div>
        )}

        {subTab === 'json' && (
          <div data-testid="panel-json">
            <label className="block-label">VerifyClaimRequest JSON（带 <code>format: &quot;rule-sandbox-verify&quot;</code>）</label>
            <textarea className="code-area" rows={12} data-testid="verify-json-input" value={jsonText} onChange={(e) => setJsonText(e.target.value)} placeholder='粘贴断案 Agent 输出的核验请求 JSON，或点击「填入示例」…' />
            <div className="toolbar wrap">
              <button type="button" className="btn-primary" data-testid="run-json-verify-btn" disabled={running || !corpus || !jsonText.trim()} onClick={() => runJson()}>核验这段 JSON</button>
              <button type="button" className="btn" data-testid="v-fill-example" onClick={fillExampleJson}>填入示例</button>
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
          <h4>卷宗证据锚点核对</h4>
          {report.evidenceChecks.map((e, i) => (
            <div className="verify-line" key={i} data-status={e.status}>
              <span className={e.status === 'pass' ? 'tag tag-ok' : e.status === 'fail' ? 'tag tag-bad' : 'tag tag-warn'}>{e.status === 'pass' ? '命中' : e.status === 'fail' ? '未命中' : '未核验'}</span>
              <span>参数 #{e.argIndex + 1} 摘录「{e.excerpt}」：{e.message}</span>
            </div>
          ))}
        </div>
      )}

      {report.robustnessChecks.length > 0 && (
        <div className="report-block">
          <h4>稳健性反例核验</h4>
          {report.robustnessChecks.map((r, i) => (
            <div className="verify-line" key={i} data-status={r.status} data-testid="robustness-item">
              <span className={r.status === 'pass-exhaustive' ? 'tag tag-ok' : r.status === 'fail' ? 'tag tag-bad' : 'tag tag-warn'}>
                {r.status === 'pass-exhaustive' ? '指定集合内全成立' : r.status === 'fail' ? '找到反例' : '未判定/抽样'}
              </span>
              <span>测试 {r.testedCount}/{r.totalCount} 组 —— {r.message}</span>
            </div>
          ))}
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
