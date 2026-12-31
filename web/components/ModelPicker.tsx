import { useEffect, useMemo, useState } from 'react';
import { catalogFor, type ModelCatalog } from '../../lib/bridge/catalog.ts';
import type { ModelBridge, ModelSummary } from '../../lib/bridge/types.ts';
import { editionLabel } from '../../lib/verify/edition.ts';

const pageSize = 40;
type Page = ReturnType<ModelCatalog['page']>;
type Filter = { query: string; includeUnsupported: boolean; offsets: number[]; all: boolean };
type Response = { request: Filter; page?: Page };

export function useModelPicker(bridge: ModelBridge, includeAll = false, initialQuery = '') {
  const [request, setRequest] = useState<Filter>({ query: initialQuery, includeUnsupported: includeAll, offsets: [0], all: false });
  const [response, setResponse] = useState<Response>();
  const [upstreamCommit, setUpstreamCommit] = useState('');
  const [asOf] = useState(() => new Date().toISOString().slice(0, 10));
  const { query, includeUnsupported, offsets, all } = request;
  const offset = offsets[offsets.length - 1];
  // A changed filter must not expose the old page, even during an in-flight catalog load.
  const current = response?.request === request ? response : undefined;
  const page = current?.page;

  useEffect(() => {
    let live = true;
    const load = async () => {
      const catalog = await catalogFor(bridge);
      const commit = await bridge.getUpstreamCommit?.();
      if (!live) return;
      const result = catalog.page({
        query: query.trim(), includeUnsupported, edition: all ? 'all' : undefined, offset, limit: pageSize,
      }, asOf);
      setUpstreamCommit(commit ?? '');
      setResponse({ request, page: result });
    };
    void load().catch(() => { if (live) setResponse({ request }); });
    return () => { live = false; };
  }, [bridge, request, query, includeUnsupported, offset, all, asOf]);

  function change(fields: Partial<Filter>) {
    setRequest({ ...request, offsets: [0], ...fields });
  }
  return {
    query, includeUnsupported, all, page, offset, upstreamCommit, loading: !current, failed: Boolean(current && !page),
    setQuery: (value: string) => change({ query: value }),
    setSupport: (value: boolean) => change({ includeUnsupported: value }),
    toggleEditions: () => change({ all: !all }),
    retry: () => setRequest({ ...request }),
    previous: () => { if (offsets.length > 1) change({ offsets: offsets.slice(0, -1) }); },
    next: () => {
      // Same-article groups can make a page shorter than the limit.
      if (page?.nextOffset != null) change({ offsets: [...offsets, page.nextOffset] });
    },
  };
}

type Picker = ReturnType<typeof useModelPicker>;

export function ModelSearch({ picker, name }: { picker: Picker; name: string }) {
  return <input type="search" className="model-filter" aria-label="按法名、条号、模型 ID 或结论筛选"
    data-testid={name} value={picker.query} placeholder="搜索法名、条号、模型 ID 或结论"
    onChange={e => picker.setQuery(e.target.value)} />;
}

export function ModelPager({ picker, prefix }: { picker: Picker; prefix: string }) {
  const { page, offset } = picker;
  return <div className="model-pager">
    {picker.failed ? <p role="alert">模型目录读取失败。<button type="button" className="btn" onClick={picker.retry}>重新加载目录</button></p>
      : <span className="muted small" role="status" data-testid={prefix + '-count'}>
        {!page ? '正在读取模型目录…' : page.total === 0 ? '没有匹配的模型'
          : `匹配 ${page.total} 个模型 · 第 ${offset + 1}–${offset + page.returned} 个`}
      </span>}
    <button type="button" className="btn-small" disabled={!page || !offset} data-testid={prefix + '-previous'} onClick={picker.previous}>上一页</button>
    <button type="button" className="btn-small" disabled={!page?.hasMore} data-testid={prefix + '-next'} onClick={picker.next}>下一页</button>
    {(picker.all || Boolean(page?.editionPolicy.hidden)) &&
      <button type="button" className="btn-small" onClick={picker.toggleEditions}>{picker.all ? '恢复默认版次' : `显示其余 ${page?.editionPolicy.hidden} 个版次结果`}</button>}
    {page?.editionPolicy.notice && <span className="small muted">{page.editionPolicy.notice}</span>}
    {page?.splitGroup && <span className="small muted">本条模型分布在多页</span>}
    {page?.matchMode === 'conclusion' && page.total > 0 && <span className="small" role="status" data-testid={prefix + '-match-reason'}>目录字段没有直接命中，以下结果来自上游结论。</span>}
  </div>;
}

function title(m: ModelSummary) {
  return `${m.lawTitle || m.lawId} 第${m.article}条 · ${m.id.split('.').pop()} · ${editionLabel(m)}`;
}

interface OptionsProps {
  picker: Picker;
  kind: 'workbench' | 'builder' | 'target';
  selected: string;
  onSelect: (id: string) => void;
}

export function ModelSelect({ picker, kind, selected, onSelect }: OptionsProps) {
  const options = useMemo(() => picker.page?.models.map(m =>
    <option key={m.id} value={m.id} title={m.id}>{title(m)}</option>), [picker.page]);
  const pinned = selected && !picker.page?.models.some(m => m.id === selected);
  return <div className="model-select">
    <ModelSearch picker={picker} name={kind + '-model-search'} />
    <select data-testid={kind === 'builder' ? 'builder-model-picker' : kind + '-model-select'}
      aria-label={kind !== 'workbench' ? '选择待添加模型' : '选择对撞模型'} value={selected}
      onChange={e => onSelect(e.target.value)}>
      {!selected && <option value="" disabled>选择模型</option>}
      {pinned && <option value={selected}>当前选择 · {selected}</option>}
      {options}
    </select>
    <ModelPager picker={picker} prefix={kind} />
  </div>;
}
