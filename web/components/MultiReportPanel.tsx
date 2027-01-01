import { ConversionExample } from './ParamMappingRow.tsx';
import { useMemo, useState } from 'react';
import { multiHeadline, outcomeLabel, type MultiReport } from '../../lib/collide/multi-report.ts';
import { comparison, countsAsConflict, relationLabels } from '../../lib/collide/engine.ts';
import { formulaFor } from '../../lib/collide/target-set.ts';
import type { Outcome } from '../../lib/collide/multi.ts';
import { comparisonLine, countLine } from '../../lib/collide/report.ts';
import { articleOrigin } from '../../lib/collide/report-sources.ts';
import { isTri } from '../../lib/ir/eval.ts';
import { ruleToZhLines, triToZh } from '../../lib/ir/print.ts';

const size = 12;

export function MultiReportPanel({ report: r }: { report: MultiReport }) {
  const [filter, setFilter] = useState('all');
  const [offset, setOffset] = useState(0);
  const rows = useMemo(() => r.scenes.map((scene, index) => ({ scene, index })).filter(({ scene: s }) => {
    if (filter === 'all') return true;
    const values = s.root === undefined ? s.values : [s.root];
    return values.some(v => !isTri(v) ? filter === 'failed' : filter === 'different' ? v !== s.draft
      : filter === 'conflicts' && countsAsConflict(comparison(s.draft, v), r.conflictMode));
  }), [r, filter]);
  return <div className="multi-report" data-testid="multi-report">
    <h2>{r.rule.title} · {r.root ? '组合对撞' : '逐模型对撞'}</h2>
    <p data-testid="multi-headline">{multiHeadline(r)}</p>
    <p className="small">{r.methodLabel} · 上游 <code>{r.upstreamCommit}</code></p>
    {r.root && <div className="multi-root" data-testid="multi-root" data-conflicts={r.root.conflictCount}>
      <h3>组合根结论</h3>
      <p>{comparisonLine(r.root)}</p>
      <p>有效 {r.root.validCount} 组，未取得结果 {r.plannedCount - r.root.validCount} 组。</p>
      <pre className="multi-formula">{JSON.stringify(formulaFor(r.targets), null, 2)}</pre>
      {r.root.failures.map(f => <p key={f.index} className="warn-text">#{f.index} · {f.reason}</p>)}
    </div>}
    <h3>节点比较{r.root && '（仅供复查）'}</h3>
    {r.nodes.map((n, i) => {
      const { target, mapping } = r.targets.models[i];
      const article = n.sources?.lockedArticle;
      return <details key={n.id} className="multi-node-result" data-testid={`target-result-${n.id}`} data-conflicts={n.summary.conflictCount}>
        <summary>{n.id} · {target.lawTitle || target.lawId} 第 {target.article} 条 · 有效 {n.summary.validCount} 组 · 冲突 {n.summary.conflictCount} 组
          {n.problem || n.summary.validCount !== r.plannedCount ? ' · 未完成' : ''}</summary>
        {n.problem && <p className="error-text">{n.problem}</p>}
        <ConversionExample summary={n.summary} />
        <p>{countLine(n.summary)}{comparisonLine(n.summary)}</p>
        <p><code>{target.modelId}</code> · {target.edition}</p>
        <p>{article ? articleOrigin(article) : '未核对原文。'}</p>
        {article?.status === 'verified' && <>
          <blockquote className="law-quote">{article.text}</blockquote>
          <p className="small">锁定文件 {article.fileSha256} · 原文摘要 {article.textSha256}</p>
        </>}
        <p>{n.sources?.modelNote.status ?? '保存的模型文字，未核对。'}</p>
        <blockquote className="law-quote">{target.quote}</blockquote>
        <p>{target.conclusion}</p>
        <pre className="multi-formula">{JSON.stringify(mapping, null, 2)}</pre>
        {n.summary.failures.map(f => <p key={f.index} className="warn-text">#{f.index} · {f.reason}</p>)}
      </details>;
    })}
    <details>
      <summary>草案条件与分支</summary>
      {ruleToZhLines(r.rule).map((line, i) => <p key={i}>{line}</p>)}
    </details>
    <h3>场景明细</h3>
    <div className="toolbar wrap">
      <select aria-label="场景筛选" data-testid="scene-filter" value={filter} onChange={e => { setFilter(e.target.value); setOffset(0); }}>
        <option value="all">全部已开始的场景</option>
        <option value="conflicts">符合所选口径的冲突</option>
        <option value="different">全部三值差异</option>
        <option value="failed">未完成或失败</option>
      </select>
      <span className="small">匹配 {rows.length} 组</span>
      <button className="btn-small" type="button" disabled={!offset} onClick={() => setOffset(offset - size)}>上一页</button>
      <button className="btn-small" type="button" disabled={offset + size >= rows.length} onClick={() => setOffset(offset + size)}>下一页</button>
    </div>
    {rows.slice(offset, offset + size).map(({ scene: s, index }) => {
      const label = (value: Outcome) => outcomeLabel(value) + (isTri(value) ? ' · ' + relationLabels[comparison(s.draft, value)] : '');
      return <article key={index} className="multi-scene" data-testid="multi-scene">
        <strong>#{index} · 草案{triToZh(s.draft)}{s.root && ' · 组合' + label(s.root)}</strong>
        <p className="small"><code>{JSON.stringify(s.input)}</code></p>
        {s.values.map((value, i) => <div key={i}>{r.nodes[i].id} · {label(value)}</div>)}
      </article>;
    })}
  </div>;
}
