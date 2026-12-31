import { proofHeadline, scopeLines } from '../../lib/proof/report.ts';
import type { ProofReport } from '../../lib/proof/run.ts';
import { MultiReportPanel } from './MultiReportPanel.tsx';

export function ProofResult({ report: r }: { report: ProofReport }) {
  const k = r.kernel;
  return <div className="proof-result">
    <h2>{r.effectiveRule.title} · 自动证明</h2>
    <strong data-testid="proof-status" data-state={k.status}>{proofHeadline(r)}</strong>
    {k.message && <p>{k.message}</p>}
    <p>结论只覆盖本次形式化的条件和模型。请核对自然语言、事实与适用范围。</p>
    <h3>范围和前提</h3>
    {scopeLines(r).map((line, i) => <p key={i}>{line}</p>)}
    <h3>Lean 内核检查</h3>
    <p className="small">{k.version || '未载入'} · 上游 {r.upstreamCommit} · {k.elapsedMs} 毫秒</p>
    {k.obligations.map(c => <details key={c.id}>
      <summary>{c.id} · {c.strategy ? '内核通过' : '未证明'}{c.witness && ' · 已检查具体反例'}</summary>
      <pre className="multi-formula">{c.proposition}</pre>
      {c.witness && <p>反例输入 {JSON.stringify(c.witness.input)}</p>}
    </details>)}
    <h3>候选覆盖和反例</h3>
    {r.solver.status === 'unavailable' && <p>未能使用 Z3，已保留确定性候选。</p>}
    {r.solver.samples?.map(s => <p key={s.target}>{s.target} · {s.count} 组 · {s.status}</p>)}
    {r.search ? <MultiReportPanel report={r.search} /> : <p>未运行候选实算。</p>}
  </div>;
}
