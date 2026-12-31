import { useEffect, useRef, useState } from 'react';
import { isObj } from '../../lib/selfcheck/claim-value.ts';
import { reportCategories, resultLabels, type reportReader, type ReportCategory, type ReportRow } from '../../lib/selfcheck/report-reader.ts';
import { pathSuffix } from '../../lib/bridge/argument-tree.ts';

type Reader = ReturnType<typeof reportReader>;
const labels: Record<ReportCategory, string> = {
  attention: '需处理', failed: '核验失败', critical: '关键前提', dependent: '单项取值', joint: '联合取值',
  outside: '范围外', checks: '核验记录', irrelevant: '单独缺失不影响', attempts: '置未知重算',
  alternatives: '可选省略方案', requireOneOf: '至少保留一项', unavailable: '无法重算',
  excluded: '未纳入置未知', all: '全部记录',
};
const pageSize = 20;

function ItemDetail({ result, open }: {
  result: ReturnType<Reader['item']>; open: (id: string, proof?: boolean) => void;
}) {
  const { item, value, view } = result;
  const fields = isObj(value) ? value : {};
  const evidence = Array.isArray(fields.evidence) ? fields.evidence : [];
  const variableIds = Array.isArray(fields.varying) ? fields.varying : [];
  const omitted = Array.isArray(fields.excludedReasons) ? fields.excludedReasons : [];
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    section.current?.scrollIntoView({ block: 'nearest' });
  }, [result]);
  return <section ref={section} className="report-detail" data-testid="report-detail" aria-live="polite">
    <div className="row-between">
      <strong>{item.id} · {view === 'proof' ? '完整命题及核验记录' : item.title}</strong>
      {item.hasProof && <button className="btn-small" type="button" data-testid="report-view-proof"
        onClick={() => open(item.id, view !== 'proof')}>{view === 'proof' ? '返回明细' : '查看完整命题'}</button>}
    </div>
    {view === 'detail' && <>
      {typeof fields.target === 'string' && <p>{fields.target}</p>}
      {typeof fields.reason === 'string' && <p>{fields.reason}</p>}
      {typeof fields.help === 'string' && <p className="help-line">{fields.help}</p>}
      {('current' in fields || 'value' in fields) && <p>当前值 <code>{JSON.stringify('current' in fields ? fields.current : fields.value)}</code></p>}
      {typeof fields.inJoint === 'boolean' && <p>{fields.inJoint ? '已纳入联合检查' : '未纳入联合检查'}</p>}
      {variableIds.length > 1 && <p>纳入 {variableIds.length} 组 · {variableIds.join('、')}</p>}
      {omitted.length > 0 && <div className="warn-text">本次联合检查未纳入
        {omitted.map(({ group, itemId, reason }) => <p key={group}>
          {group} · {reason || '未进行单项检查'}
          {itemId && <button type="button" className="btn-small" onClick={() => open(itemId)}>查看 {itemId}</button>}
        </p>)}
      </div>}
      {evidence.map((ev, i) => <div key={i}>
        {ev.ref && <strong>{ev.ref.claimId} · 参数 {ev.ref.argIndex + 1}{pathSuffix(ev.ref.path)}</strong>}
        {(ev.sources || [{ actual: ev }]).map(({ actual }: { actual: unknown }, j: number) =>
          isObj(actual) && typeof actual.excerpt === 'string' && <blockquote key={j}>
            {actual.excerpt}<br /><small>{String(actual.materialId)} · [{String(actual.start)}, {String(actual.end)})</small>
          </blockquote>)}
      </div>)}
    </>}
    {view === 'proof'
      ? <pre className="code-viewer mono" data-testid="report-proof">{JSON.stringify(value)}</pre>
      : <details><summary>查看本项数据</summary><pre className="code-viewer mono">{JSON.stringify(value, null, 2)}</pre></details>}
  </section>;
}

export function ReportExplorer({ reader }: { reader: Reader }) {
  const { counts, dependence, proofBatch: batch, unknown, firstAttention } = reader.summary;
  const [category, setCategory] = useState<ReportCategory>();
  const [status, setStatus] = useState('');
  const [start, setStart] = useState(0);
  const [input, setInput] = useState('');
  const [result, setResult] = useState<ReturnType<Reader['item']>>();
  const [error, setError] = useState('');
  const page = category && reader.page(category, start, pageSize, status || undefined);
  function show(next: ReportCategory, filter = '') {
    setStart(0); setResult(undefined); setError(''); setStatus(filter); setCategory(next);
  }
  function open(id: string, proof = false) {
    setInput(id);
    try { setResult(reader.item(id, proof ? 'proof' : 'detail')); setError(''); }
    catch { setError('没有找到该编号或该项没有完整命题。'); setResult(undefined); }
  }
  function rowButton(row: ReportRow) {
    const ref = row.ref;
    return <button key={row.id} type="button" className="report-row" data-testid="report-row" onClick={() => open(row.id)}>
      <code>{row.id}</code><span>{row.title}</span>
      <small>{ref ? ref.claimId + ' · 参数 ' + (ref.argIndex + 1) + pathSuffix(ref.path) : row.variables ? row.variables + ' 组' : ''}</small>
      <span aria-hidden="true">›</span>
    </button>;
  }
  const joint = dependence?.joint;
  return <section className="report-explorer" data-testid="report-summary" data-report-id={reader.summary.reportId}>
    <div className="report-stats">
      {(['attention', 'critical', 'dependent', 'outside'] as const).map(key =>
        <button key={key} type="button" onClick={() => show(key)} aria-pressed={category === key} data-testid={'report-show-' + key}>
          <span>{labels[key]}</span><strong>{counts[key]}</strong></button>)}
    </div>
    {counts.failed > 0 && <p className="error-text">核验未通过 · {counts.failed} 项需要修改。展开失败记录可查看修正建议。</p>}
    {firstAttention && <div className="toolbar">
      <button className="btn-small" type="button" onClick={() => open(firstAttention.id)} data-testid="report-first">
        先看 {firstAttention.id} · {firstAttention.title}</button>
    </div>}
    {dependence && <section data-testid="dependence-summary">
      <h3>参数取值与结论</h3>
      {batch && <p>本轮尝试 {batch.attempted} 个，复用 {batch.reused} 个，已证明 {batch.counts.proved} 个命题。
        {joint?.status === 'proved' && '其中 1 个是联合命题。'}</p>}
      <div className="toolbar">{Object.entries(dependence.byStatus).map(([key, n]) => {
        const title = key === 'proved' ? 'Lean 已证明可省略' : key === 'unproved' ? 'Lean 未证明，保留'
          : key === 'unsupported' ? '未覆盖，保留' : resultLabels[key as keyof typeof resultLabels];
        return <button type="button" key={key} className="btn-small" onClick={() => show('all', key)}>{title} · {n} 项</button>;
      })}</div>
      <div className="report-joint" data-testid="report-joint">
        {joint ? <>
          <strong>联合检查 · {resultLabels[joint.status]}</strong>
          <span>纳入 {joint.variables} / {dependence.groups} 组{joint.excluded > 0 && '，另有 ' + joint.excluded + ' 组未纳入'}</span>
          <button type="button" className="btn-small" onClick={() => open(joint.id!)}>核对范围 · {joint.id}</button>
        </> : <strong>本次未形成联合检查</strong>}
      </div>
      {dependence.outside > 0 && <p>另有 {dependence.outside} 组超出普通取值重算范围。</p>}
      <p className="small muted">每项仅在所列范围内有效。必填参数和证据仍须提交。单项通过不能推出联合通过。</p>
    </section>}
    {unknown && <p className="small">置未知重算 {unknown.attempts} 次，涉及 {unknown.groups} 组。
      {unknown.outside > 0 && '另有 ' + unknown.outside + ' 处超出置未知范围。'}
      {unknown.stop === 'budget' && '仍有组合未经重算。'}{unknown.stop === 'incomplete' && '部分组合无法判断。'}</p>}
    <div className="toolbar">
      <button className="btn btn-primary" type="button" data-testid="report-list" onClick={() => show(reader.preferred)}>查看清单</button>
      <label>按编号查看 <input className="report-lookup" data-testid="report-id" placeholder="如 p1" value={input}
        onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') open(input.trim()); }} /></label>
      <button type="button" className="btn-small" onClick={() => open(input.trim())} data-testid="report-jump">明细</button>
      <button type="button" className="btn-small" onClick={() => open(input.trim(), true)} data-testid="report-jump-proof">命题</button>
    </div>
    {error && <p className="error-text" role="alert">{error}</p>}
    {result && <ItemDetail result={result} open={open} />}
    {page && <section data-testid="report-page">
      <div className="toolbar">
        <select aria-label="记录类别" data-testid="report-category" value={category}
          onChange={e => show(e.target.value as ReportCategory)}>
          {reportCategories.map(key => <option key={key} value={key}>{labels[key]} · {counts[key]}</option>)}
        </select>
        <select aria-label="检查状态" data-testid="report-status" value={status} onChange={e => show(page.category, e.target.value)}>
          <option value="">所有状态</option>
          {Object.entries(resultLabels).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
        <button type="button" className="btn-small" onClick={() => { setCategory(undefined); setResult(undefined); }}>收起清单</button>
      </div>
      <div className="toolbar report-pager">
        <button className="btn-small" type="button" disabled={!start} onClick={() => { setStart(start - pageSize); setResult(undefined); }}>上一页</button>
        <span className="small" data-testid="report-range">{page.total ? start + 1 : 0}–{start + page.items.length} / {page.total}</span>
        <button className="btn-small" type="button" data-testid="report-next" disabled={!page.nextCall}
          onClick={() => { setStart(start + pageSize); setResult(undefined); }}>下一页</button>
      </div>
      {page.items.length === 0 && <p className="muted small">没有符合条件的记录。</p>}
      {page.items.map(rowButton)}
    </section>}
    <p className="muted small">当前为摘要和按需读取的记录。下载可取得完整报告。</p>
  </section>;
}
