import { useEffect, useState } from 'react';
import type { ModelBridge, ModelSpec, ModelSummary } from '../../lib/bridge/types.ts';
import { unitToZh } from '../../lib/ir/print.ts';

interface Props {
  bridge: ModelBridge;
  onUseModel: (modelId: string) => void;
}

export function ModelsPage({ bridge, onUseModel }: Props) {
  const [models, setModels] = useState<ModelSummary[]>([]);
  const [search, setSearch] = useState('');
  const [lawFilter, setLawFilter] = useState('');
  const [selected, setSelected] = useState<ModelSpec | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    bridge.listModels({ text: search || undefined, lawId: lawFilter || undefined })
      .then((list) => {
        if (cancelled) return;
        setModels(list);
        setLoading(false);
        setError('');
      })
      .catch((e) => {
        if (cancelled) return;
        setError(String(e));
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [bridge, search, lawFilter]);

  const laws = Array.from(new Map(models.map((m) => [m.lawId, m.lawTitle || m.lawId])).entries());

  return (
    <div className="page-grid" data-testid="models-page">
      <section className="panel">
        <h2>上游法律模型库</h2>
        <p className="muted">下列模型均来自上游 <code>lean-cn-law</code> 固定版本编译提取，引文已逐字核对仓内官方语料。</p>
        <div className="toolbar">
          <input
            type="search"
            placeholder="搜索模型名、条文或引文…"
            data-testid="model-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select data-testid="law-filter" value={lawFilter} onChange={(e) => setLawFilter(e.target.value)}>
            <option value="">全部法律</option>
            {laws.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
          </select>
        </div>
        {loading && <div data-testid="models-loading">加载中…</div>}
        {error && <div className="error-text">{error}</div>}
        <div className="model-list" data-testid="model-list">
          {!loading && models.length === 0 && <div data-testid="models-empty" className="muted">没有匹配的模型。</div>}
          {models.map((m) => (
            <div
              key={m.id}
              className="model-item"
              data-testid="model-item"
              data-model-id={m.id}
              onClick={async () => setSelected(await bridge.getModelSpec(m.id))}
            >
              <div className="row-between">
                <strong>{m.lawTitle || m.lawId} · 第 {m.article} 条</strong>
                <span className={`tag ${m.precomputeMode === 'exhaustive' ? 'tag-ok' : 'tag-warn'}`}>
                  {m.precomputeMode === 'exhaustive' ? '全域穷举' : '边界样本'}
                </span>
              </div>
              <div className="mono small">{m.name}</div>
              <div className="muted small quote-clamp">{m.quote}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="panel" data-testid="model-detail">
        {selected ? (
          <>
            <div className="row-between">
              <h3>{selected.lawTitle || selected.lawId} · 第 {selected.article} 条{selected.paragraph && selected.paragraph !== '0' ? ` 第 ${selected.paragraph} 项/款` : ''}</h3>
              <span className="tag tag-ok" data-testid="model-quote-status">{selected.quoteVerified ? '引文已逐字核对 ✓' : '未核对'}</span>
            </div>
            <div className="mono small muted">{selected.id}</div>
            <blockquote className="law-quote" data-testid="model-quote">{selected.quote}</blockquote>
            <h4>作者说明的结论口径</h4>
            <p data-testid="model-conclusion">{selected.conclusion}</p>
            {selected.scopeNote && <p className="muted">适用范围说明：{selected.scopeNote}</p>}
            <h4>参数列表</h4>
            <ul data-testid="model-params-list">
              {selected.params.map((p) => (
                <li key={p.index}>
                  参数 {p.index + 1}：<code>{p.typeLabel}</code>（{p.kind}{p.unit && p.unit !== 'none' ? `，单位 ${unitToZh(p.unit)}` : ''}）
                </li>
              ))}
            </ul>
            <button type="button" className="btn-primary" data-testid="use-model-btn" onClick={() => onUseModel(selected.id)}>
              用此模型做草案对撞 →
            </button>
          </>
        ) : (
          <div className="muted">在左侧点击任意模型查看原文、参数与核验状态。</div>
        )}
      </section>
    </div>
  );
}
