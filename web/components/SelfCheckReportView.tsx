import { dependenceSummary } from '../../lib/selfcheck/diagnostic.ts';
import { CopyValue } from './CopyValue.tsx';
import { editionLabel } from '../../lib/verify/edition.ts';
import { sourceDescription } from '../../lib/verify/model-source.ts';
import { displayCheckValue, jointSummary, sharedSummary } from '../../lib/selfcheck/diagnostic.ts';
import { useMemo, useState } from 'react';
import type { SelfCheckReport } from '../../lib/selfcheck/types.ts';
import { reportReader } from '../../lib/selfcheck/report-reader.ts';
import { ReportExplorer } from './ReportExplorer.tsx';
import { ReportDownloads } from './ReportDownloads.tsx';

interface Props {
  report: SelfCheckReport | null;
  loading?: boolean;
  emptyHint?: string;
  testIdPrefix?: string;
}

export function SelfCheckReportView({ report, loading, emptyHint, testIdPrefix = 'sc-report' }: Props) {
  const reader = useMemo(() => report ? reportReader(report) : undefined, [report]);
  if (loading) return <div className="panel muted" data-testid={`${testIdPrefix}-loading`}>正在用本地 Lean 模型与全语料实算核验…</div>;
  if (!report || !reader) {
    return <div className="panel muted" data-testid={`${testIdPrefix}-empty`}>{emptyHint || '提交论据包后，这里会显示核验报告（验证通过或打回重写，并附修改指令）。'}</div>;
  }
  return <ReportContent key={reader.summary.reportId} reader={reader} report={report} testIdPrefix={testIdPrefix} />;
}

function ReportContent({ report, testIdPrefix, reader }: {
  report: SelfCheckReport; testIdPrefix: string; reader: ReturnType<typeof reportReader>;
}) {
  const [tab, setTab] = useState<'summary' | 'cards' | 'text' | 'json'>('summary');
  const large = reader.summary.counts.all > 120 || report.textDiagnostic.length > 100_000;
  const pass = report.overall === 'pass';
  return (
    <section className={`panel diag-panel ${pass ? 'diag-pass' : 'diag-rejected'}`} data-testid={`${testIdPrefix}-root`} data-overall={report.overall}>
      <div className="row-between">
        <h2 data-testid={`${testIdPrefix}-banner`}>{pass ? '验证通过' : '打回重写'}</h2>
        <div className="toolbar">
          <span className={`tag ${pass ? 'tag-ok' : 'tag-bad'}`} data-testid={`${testIdPrefix}-overall-tag`}>
            {pass ? `通过 ${report.stats.passed} 项` : `需修改 ${report.stats.failed} 项`}
          </span>
          <ReportDownloads report={report} prefix={testIdPrefix} />
        </div>
      </div>
      <div className="muted small">
        结论 C：<code>{report.conclusion}</code> ｜ Lean 公式实算：<code data-testid={`${testIdPrefix}-computed`}>{report.computedConclusion ?? '未得出'}</code> ｜ 模型真跑 {report.stats.modelRuns} 次 · Lean 公式求值 {report.stats.logicEvals} 次
      </div>
      {report.reportHash && (
        <div className="muted small mono" data-testid={`${testIdPrefix}-report-hash`} title="同一上游版本、语料、输入与模型实算结果下复跑哈希相同；不证明法律解释正确">
          reportHash：{report.reportHash}
        </div>
      )}
      {report.reportHash && <CopyValue key={report.reportHash} value={report.reportHash} label="报告哈希" />}
      <div className="toolbar report-view-switch no-print">
        <button type="button" className={'btn-small ' + (tab === 'summary' ? 'btn-primary' : '')}
          data-testid={testIdPrefix + '-tab-summary'} onClick={() => setTab('summary')}>摘要与明细</button>
        {!large && <button type="button" className={`btn-small ${tab === 'cards' ? 'btn-primary' : ''}`} data-testid={`${testIdPrefix}-tab-cards`} onClick={() => setTab('cards')}>逐项卡片</button>}
        <button type="button" className={`btn-small ${tab === 'text' ? 'btn-primary' : ''}`} data-testid={`${testIdPrefix}-tab-text`} onClick={() => setTab('text')}>编译器风文本</button>
        <button type="button" className={`btn-small ${tab === 'json' ? 'btn-primary' : ''}`} data-testid={`${testIdPrefix}-tab-json`} onClick={() => setTab('json')}>{large ? '摘要 JSON' : '报告 JSON'}</button>
      </div>

      {tab === 'summary' && !!report.reproducibility.sharedBindings?.length && (
        <details className="small" data-testid={testIdPrefix + '-shared-bindings'}>
          <summary>共享变量与各模型实参（{report.reproducibility.sharedBindings.length} 处引用）</summary>
          {sharedSummary(report.reproducibility, 8).map((line, i) => <p className="loc-line" key={i}>{line}</p>)}
        </details>
      )}
      {tab === 'summary' && <ReportExplorer reader={reader} />}

      {tab === 'cards' && (
        <div data-testid={`${testIdPrefix}-checks`}>
          {report.checks.map((c, i) => (
            <div key={i} className={`check-card ${c.ok ? 'check-ok' : 'check-fail'}`} data-testid="sc-check-card" data-code={c.code} data-ok={String(c.ok)}>
              <div className="row-between">
                <strong><span className="mono">{c.ok ? '✓' : '✗'}</span> {c.title}</strong>
                <span className="muted small">{c.target}</span>
              </div>
              <div className="small mono loc-line">↳ 实得：{displayCheckValue(c)}</div>
              <div className="small mono loc-line">↳ 期望：{typeof c.expected === 'string' ? c.expected : JSON.stringify(c.expected)}</div>
              <div className="small reason-line">↳ {c.reason}</div>
              {c.origin && !!c.modelIds?.length && <div className="small muted">对应模型 {c.modelIds.join('、')}</div>}
              {c.origin && c.actual && typeof c.actual === 'object' && !Array.isArray(c.actual)
                && typeof c.actual.text === 'string' && <details data-testid="sc-source">
                <summary>{c.origin === 'automatic' ? '查阅自动核对的主条原文' : '查阅提交的引文'}</summary>
                <pre className="law-quote pre-wrap">{c.actual.text}</pre>
                {typeof c.actual.matchedSha256 === 'string' && <code>SHA-256 {c.actual.matchedSha256}</code>}
              </details>}
              {c.modelSource?.quoteVerbatim && <div className="small">模型引文（{editionLabel(c.modelSource)}） {sourceDescription(c.modelSource)}</div>}
              {!c.ok && (
                <>
                  <div className="caret-line mono">^</div>
                  <div className="help-line small" data-testid="sc-check-help"><strong>help：</strong>{c.help}</div>
                </>
              )}
            </div>
          ))}

          {report.overall === 'pass' ? (
            <div className="keyfacts-box">
              {report.keyFacts.dependence && (
                <section data-testid="dependence-summary">
                  <h3 className="note-title">参数取值与结论</h3>
                  {dependenceSummary(report.keyFacts.dependence).map((line, i) => <p className="small" key={i}>{line}</p>)}
                </section>
              )}
              {report.keyFacts.joint && (
                <section data-testid="joint-summary">
                  <h3 className="note-title">联合消元与替代关系</h3>
                  {jointSummary(report.keyFacts.joint).map((line, i) => <p key={i} className="small">{line}</p>)}
                  {report.keyFacts.joint.attempts.length > 0 && <details>
                    <summary>查看已实算的组合</summary>
                    <ul>{report.keyFacts.joint.attempts.map(row => (
                      <li key={row.unknown.join(',')}>{row.unknown.join('、')} 置为未知后得到 {row.conclusion}
                        （{row.unchanged ? '结论不变' : '结论变化'}）</li>
                    ))}</ul>
                  </details>}
                </section>
              )}
              <h3 className="note-title">关键前提（改未知后结论会变，须人工核对并如实说明）</h3>
              {report.keyFacts.critical.length === 0 && <p className="muted small">本次实算未发现改为未知后会改变结论的参数。未覆盖的事实须保留。</p>}
              {report.keyFacts.critical.map((f, i) => (
                <div key={`c-${i}`} className="fact-item fact-critical" data-testid="keyfact-critical" data-claim-id={f.claimId} data-arg-index={f.argIndex}>
                  <strong>关键前提 {f.factId}</strong> · 论据 <code>{f.claimId}</code> 参数#{f.argIndex + 1}（{f.paramName}{f.originalName && ` / ${f.originalName}`}）当前值 <code>{JSON.stringify(f.value)}</code>，改未知后结论变为 <code>{String(f.variantConclusion)}</code>
                  {f.evidence.map(ev => <div className="muted small" key={ev.evidenceIndex}>
                    原话「{ev.excerpt}」（出处 {ev.materialId} [{ev.start}, {ev.end})）
                  </div>)}
                </div>
              ))}
              <h3 className="note-title">其余输入不变时，单独缺少这一项不影响结论</h3>
              {report.keyFacts.irrelevant.length === 0 && <p className="muted small">本次没有「改未知后结论不变」的参数。</p>}
              {report.keyFacts.irrelevant.map((f, i) => (
                <div key={`i-${i}`} className="fact-item fact-irrelevant" data-testid="keyfact-irrelevant" data-claim-id={f.claimId} data-arg-index={f.argIndex}>
                  <strong>单项重算 {f.factId}</strong> · 论据 <code>{f.claimId}</code> 参数#{f.argIndex + 1}（{f.paramName}{f.originalName && ` / ${f.originalName}`}）当前值 <code>{JSON.stringify(f.value)}</code>，{f.reason}
                  {f.evidence.map(ev => <div className="muted small" key={ev.evidenceIndex}>
                    原话「{ev.excerpt}」（出处 {ev.materialId} [{ev.start}, {ev.end})）
                  </div>)}
                </div>
              ))}
            </div>
          ) : (
            <p className="muted small">note: 硬指标未全部通过，Agent 可按上面每项的 help 修改后自行决定重试。</p>
          )}
        </div>
      )}

      {tab === 'text' && <pre className="diag-text-pre mono" data-testid={`${testIdPrefix}-text`}>{report.textDiagnostic}</pre>}
      {tab === 'json' && <textarea className="code-area" rows={18} readOnly data-testid={`${testIdPrefix}-json`} value={JSON.stringify(large ? reader.summary : report, null, 2)} />}
    </section>
  );
}
