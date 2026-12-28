import { useEffect, useState } from 'react';
import type { ModelBridge } from '../../lib/bridge/types.ts';
import {
  modelTarget, proposeMapping, targetCandidates, targetDifferences, type ModelTarget,
} from '../../lib/collide/model-target.ts';
import type { ModelInputMapping } from '../../lib/collide/mapping.ts';

interface Props {
  bridge: ModelBridge;
  selectedId: string;
  saved?: ModelTarget;
  reason: string;
  mapping: ModelInputMapping | null;
  onConfirm: (target: ModelTarget, mapping: ModelInputMapping) => void;
  retry: () => void;
}

const pageSize = 8;

export function TargetReview({ bridge, selectedId, saved, mapping, reason, onConfirm, retry }: Props) {
  const [query, setQuery] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(0);
  const [results, setResults] = useState<ModelTarget[]>([]);
  const [count, setCount] = useState(0);
  const [choice, setChoice] = useState<ModelTarget | null>(null);
  const [message, setMessage] = useState('');
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    let active = true;
    if (closed) return;
    setChoice(null);
    setResults([]);
    setMessage('正在按法源、条号、版次和签名查找候选…');
    async function list() {
      const [catalog, commit] = await Promise.all([bridge.listModels(), bridge.getUpstreamCommit?.()]);
      if (!active) return;
      if (!commit || commit === 'unknown') throw new Error('missing version');
      const matches = targetCandidates(saved, selectedId, catalog, term);
      setCount(matches.length);
      const portion = matches.slice(page * pageSize, (page + 1) * pageSize);
      const candidates = await Promise.allSettled(portion.map(async entry => modelTarget(await bridge.getModelSpec(entry.id), commit)));
      if (!active) return;
      const found = candidates.flatMap(c => c.status === 'fulfilled' ? [c.value] : []);
      const score = (m: ModelTarget) => (m.modelId === selectedId ? 16 : 0)
        + (saved && m.article === saved.article ? 8 : 0) + (saved && m.edition === saved.edition ? 4 : 0)
        + (saved && !targetDifferences(saved, m).some(d => d.key === 'params' || d.key === 'result') ? 2 : 0);
      setResults(found.sort((a, b) => score(b) - score(a)));
      setMessage(!matches.length ? '没有匹配的候选，可输入模型 ID 或法律名称查找。'
        : found.length < portion.length ? '部分候选的签名加载失败，请重试。' : '');
    }
    void list().catch(() => { if (active) setMessage('当前目录或版本未能读取，无法核对候选。'); });
    return () => { active = false; };
  }, [bridge, selectedId, saved, page, term, closed]);

  const changes = choice && targetDifferences(saved, choice);
  const proposal = choice && proposeMapping(saved?.modelId === selectedId ? saved : undefined, choice, mapping);
  return <section className="target-review" data-testid="target-review">
    <h3>核对目标模型</h3>
    <p role="alert" className="error-text" data-testid="target-problem">{reason} 已暂停对撞，原稿可以导出。</p>
    <p>原稿目标 <code>{selectedId}</code>{saved && <> · 《{saved.lawTitle || saved.lawId}》{saved.edition} 第 {saved.article} 条</>}</p>
    <details><summary>原来的目标资料和映射</summary><pre className="code-viewer">{JSON.stringify({ saved, mapping }, null, 2)}</pre></details>
    <div className="toolbar">
      <button type="button" className="btn" data-testid="retry-target" onClick={retry}>重新核对</button>
      <button type="button" className="btn" data-testid="decline-migration" onClick={() => setClosed(!closed)}>
        {closed ? '查看迁移候选' : '暂不迁移，保留原稿'}
      </button>
    </div>
    {!closed && <>
      <form className="toolbar" onSubmit={e => { e.preventDefault(); setPage(0); setTerm(query.trim()); }}>
        <input aria-label="按模型 ID 或法律名称筛选候选" data-testid="candidate-search" value={query} onChange={e => setQuery(e.target.value)} />
        <button type="submit" className="btn" data-testid="find-candidate">查找模型</button>
      </form>
      {message && <p role="status">{message}</p>}
      {results.map(c => {
        const changed = targetDifferences(saved, c);
        const signature = saved ? changed.some(d => d.key === 'params' || d.key === 'result') ? '签名不同' : '签名相同' : '原签名未知';
        return <div className="target-candidate" key={c.modelId}>
          <strong>《{c.lawTitle || c.lawId}》{c.edition} 第 {c.article} 条 · {c.params.length} 项参数 · {signature}</strong>
          <code>{c.modelId}</code>
          <button type="button" className="btn-small" data-testid="compare-candidate" data-model-id={c.modelId}
            onClick={() => setChoice(c)}>对照差异</button>
        </div>;
      })}
      {count > pageSize && <div className="toolbar">
        <button type="button" className="btn" disabled={page === 0} onClick={() => setPage(page - 1)}>上一页</button>
        <span>{page + 1} / {Math.ceil(count / pageSize)} 页 · 共 {count} 个候选</span>
        <button type="button" className="btn" disabled={(page + 1) * pageSize >= count} onClick={() => setPage(page + 1)}>下一页</button>
      </div>}
      {choice && proposal && changes && <section data-testid="candidate-diff">
        <h4>准备迁移到 <code>{choice.modelId}</code></h4>
        {!saved && <p>旧稿缺少可核对的签名，不能沿用参数和结果转换。</p>}
        {changes.map(d => <details key={d.key}>
          <summary>{d.label}</summary>
          <p>原稿</p><pre className="code-viewer">{JSON.stringify(d.before, null, 2) ?? '未记录'}</pre>
          <p>候选</p><pre className="code-viewer">{JSON.stringify(d.after, null, 2) ?? '未提供'}</pre>
        </details>)}
        <p>仅提议复用同一版条款中原始名称唯一、类型和单位完全一致的参数。其余须重新指定。请核对以下映射和结果判断。</p>
        <pre className="code-viewer" data-testid="mapping-proposal">{JSON.stringify(proposal, null, 2)}</pre>
        <button type="button" className="btn-primary" data-testid="confirm-migration" onClick={() => onConfirm(choice, proposal)}>
          确认以上映射并另建迁移副本
        </button>
      </section>}
    </>}
  </section>;
}
