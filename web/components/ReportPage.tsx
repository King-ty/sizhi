import { ProofResult } from './ProofResult.tsx';
import type { ProofReport } from '../../lib/proof/run.ts';
import { MultiReportPanel } from './MultiReportPanel.tsx';
import type { MultiReport } from '../../lib/collide/multi-report.ts';
import { articleOrigin } from '../../lib/collide/report-sources.ts';
import { triToZh } from '../../lib/ir/print.ts';
import { relationLabels } from '../../lib/collide/engine.ts';
import { comparisonLine, countLine, type CollisionReport } from '../../lib/collide/report.ts';

export type WorkbenchReport = CollisionReport | MultiReport | ProofReport;

interface Props {
  report: WorkbenchReport | null;
  markdown: string;
}

export function downloadTextFile(filename: string, content: string, mime: string): void {
  downloadBlob(filename, new Blob([content], { type: mime }));
}

export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const LEVEL_LABEL: Record<string, string> = {
  incomplete: '分析未完成',
  'no-valid-comparison': '本轮没有有效比较',
  exhaustive: '已穷举全域',
  'counterexample-confirmed': '反例已确认',
  'no-conflict-found': '本轮未发现冲突',
};

export function ReportPage({ report, markdown }: Props) {
  if (!report) {
    return (
      <section className="panel" data-testid="report-page">
        <h2>对撞报告</h2>
        <p className="muted" data-testid="no-report">还没有生成报告。请先到「对撞工作台」运行一次检查。</p>
      </section>
    );
  }
  if (report.format === 'sizhi-proof-report') {
    return <section className="panel collision-report" data-testid="report-page">
      <ProofResult report={report} />
      <Downloads title={report.effectiveRule.title + (report.recomputedFrom ? '-v2-新版重算' : '-v2')} markdown={markdown} jsonText={JSON.stringify(report)} />
    </section>;
  }
  if (report.format === 'rule-sandbox-multi-report') {
    return <section className="panel collision-report" data-testid="report-page">
      <MultiReportPanel key={report.generatedAt} report={report} />
      <Downloads title={report.rule.title} markdown={markdown} jsonText={JSON.stringify(report)} />
    </section>;
  }
  const jsonText = JSON.stringify(report, null, 2);
  const article = report.sources?.lockedArticle;
  const note = report.sources?.modelNote;
  return (
    <section className="panel collision-report" data-testid="report-page">
      <div className="row-between">
        <h2>对撞报告：{report.draftTitle}</h2>
        <span className={report.evidenceLevel === 'exhaustive' ? 'tag tag-ok' : 'tag tag-warn'} data-testid="report-evidence-level" data-level={report.evidenceLevel}>
          {LEVEL_LABEL[report.evidenceLevel] || report.evidenceLevel}
        </span>
      </div>
      {report.cancelled && <p role="status" className="warn-text">已取消，分析未完成</p>}
      <p data-testid="report-counts">{countLine(report)}</p>
      <p data-testid="report-comparison">{comparisonLine(report)}</p>
      <div className="meta-grid">
        <div>上游固定版本：<code data-testid="report-commit">{report.upstreamCommit}</code></div>
        <div>对照模型：<code data-testid="report-model-id">{report.modelId}</code></div>
        <div>模型声明 · {report.modelTitle}</div>
        <div>测试方法：{report.methodLabel}{report.z3Used ? '（Z3 WASM 辅助出题）' : ''}</div>
        <div>已测 {report.testedCount} 组 · 冲突 {report.conflictCount} 处 · 超出覆盖 {report.uncoveredCount} 组</div>
        <div>有效比较 {report.validCount} 组 · 含未确定 {report.unknownCount} 组 · 执行失败 {report.executionFailureCount} 组 · 提取失败 {report.extractionFailureCount} 组</div>
      </div>
      <h3>声明条款的锁定原文</h3>
      <p data-testid="report-article-status">{article ? articleOrigin(article) : '本报告未核对原文。'}</p>
      {article?.status === 'verified' && <>
        <blockquote className="law-quote pre-wrap" data-testid="report-article">{article.text}</blockquote>
        <p className="small">锁定文件 SHA-256 <code>{article.fileSha256}</code><br />
          所列原文 SHA-256 <code>{article.textSha256}</code></p>
      </>}
      <h3>{note?.kind === 'quotation' ? '模型自带引文' : '模型说明'}</h3>
      <p data-testid="report-note-status">{note?.status ?? '未核对出处，仅供参考。'}</p>
      {report.modelQuote && <blockquote className="law-quote pre-wrap" data-testid="report-quote">{report.modelQuote}</blockquote>}
      {note?.textSha256 && <div className="small">模型文字 SHA-256 <code>{note.textSha256}</code></div>}
      {report.quoteSourceFile && <div className="small">文字命中文件 <code>{report.quoteSourceFile}</code></div>}
      {report.quoteFileSha256 && <div className="small">命中文件 SHA-256 <code data-testid="report-sha256">{report.quoteFileSha256}</code></div>}
      <div className="report-print">
        <h3>规则与映射</h3>
        {[...report.draftSummaryLines, ...report.mappingTextLines, ...report.modelParamLines].map((line, i) => <div key={i}>{line}</div>)}
        {report.cases.length > 0 && <h3>已确认的冲突</h3>}
        {report.cases.map((c, i) => <p key={i}>#{i + 1} · {relationLabels[c.relation]} · 草案{triToZh(c.draftConclusion)} · 模型{triToZh(c.modelConclusion)}<br />
          输入 {JSON.stringify(c.input)} {c.simplified && <> · 复核简化输入 {JSON.stringify(c.simplified.input)}</>}</p>)}
        {report.otherDifferences.length > 0 && <h3>未计入冲突的其他差异</h3>}
        {report.otherDifferences.map((c, i) => <p key={i}>{relationLabels[c.relation]} · 草案{triToZh(c.draftConclusion)} · 模型{triToZh(c.modelConclusion)} · 输入 {JSON.stringify(c.input)}</p>)}
        {report.failures.map(f => <p key={f.index}>输入 #{f.index} · {f.reason}</p>)}
      </div>
      {report.notes.map((line, i) => <p className="small" key={i}>{line}</p>)}
      <Downloads title={report.draftTitle} markdown={markdown} jsonText={jsonText} />
    </section>
  );
}

function Downloads({ title, markdown, jsonText }: { title: string; markdown: string; jsonText: string }) {
  return <>
      <div className="toolbar">
        <button type="button" className="btn-primary" data-testid="download-md-btn" onClick={() => downloadTextFile(`rule-sandbox-report-${title}.md`, markdown, 'text/markdown;charset=utf-8')}>
          下载 Markdown 报告
        </button>
        <button type="button" className="btn" data-testid="download-json-btn" onClick={() => downloadTextFile('rule-sandbox-report.json', jsonText, 'application/json')}>
          下载 JSON 报告
        </button>
      </div>
      <h3 className="no-print">Markdown 内容</h3>
      <textarea className="code-area" rows={16} readOnly data-testid="report-md-text" value={markdown} />
      <h3 className="no-print">JSON 数据</h3>
      <textarea className="code-area" rows={10} readOnly data-testid="report-json-text" value={jsonText} />
  </>;
}
