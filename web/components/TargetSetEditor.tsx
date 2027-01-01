import { parseExactJson } from '../../lib/bridge/model-arguments.ts';
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import type { ModelBridge, ModelSpec } from '../../lib/bridge/types.ts';
import { defaultArgForParam } from '../../lib/bridge/param-defaults.ts';
import { defaultExtractForSpec, mappingIssue, type ModelInputMapping } from '../../lib/collide/mapping.ts';
import { modelTarget, targetIssue } from '../../lib/collide/model-target.ts';
import { formulaFor, joinTargets, targetsFromGraph, type CollisionNode, type TargetSet } from '../../lib/collide/target-set.ts';
import type { DraftRule } from '../../lib/ir/types.ts';
import type { BuilderSession } from '../useBuilderGraph.ts';
import { useRunGuard } from '../useRunGuard.ts';
import { ModelSelect, useModelPicker } from './ModelPicker.tsx';
import { planRuleBindings } from '../../lib/collide/candidates.ts';
import { draftIssue } from '../../lib/ir/validate.ts';
import { ParamMappingRow } from './ParamMappingRow.tsx';
import { ResultConversionEditor } from './ResultConversionEditor.tsx';
import { TargetReview } from './TargetReview.tsx';

interface Props {
  draft: DraftRule;
  bridge: ModelBridge;
  targets: TargetSet;
  builder?: BuilderSession;
  change: (next: TargetSet) => void;
  migrate: (next: TargetSet) => void;
}

function nextId(models: CollisionNode[]) {
  let i = models.length + 1;
  while (models.some(n => n.id === `m${i}`)) i++;
  return `m${i}`;
}

function NodeMapping({ draft, bridge, node, change, migrate }: Pick<Props, 'draft' | 'bridge'> & {
  node: CollisionNode; change: (mapping: ModelInputMapping) => void; migrate: (node: CollisionNode) => void;
}) {
  const { id, target, mapping } = node;
  const preview = useMemo(() => !draftIssue(draft) ? Array.from(planRuleBindings(draft, 1))[0] : undefined, [draft]);
  const [attempt, retry] = useState(0);
  const [spec, setSpec] = useState<ModelSpec>();
  const [commit, setCommit] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setSpec(undefined);
    setError('');
    Promise.all([bridge.getModelSpec(target.modelId), bridge.getUpstreamCommit?.()]).then(([value, version]) => {
      if (live) { setSpec(value); setCommit(version ?? 'unknown'); }
    }).catch(() => { if (live) setError('无法读取此模型或上游版本。'); });
    return () => { live = false; };
  }, [bridge, target.modelId, attempt]);
  const review = error || (spec && targetIssue(target, modelTarget(spec, commit), mapping));
  if (review) return <TargetReview bridge={bridge} selectedId={target.modelId} saved={target} mapping={mapping}
    reason={review} retry={() => retry(n => n + 1)} onConfirm={(next, m) => migrate({ id, target: next, mapping: m })} />;
  if (!spec) return <p role="status">正在读取模型…</p>;
  const issue = mappingIssue(draft, mapping, spec);

  return <div data-testid="multi-node-editor">
    <p><strong>{id}</strong> · {spec.lawTitle || spec.lawId} 第 {spec.article} 条 · {spec.edition}</p>
    <p className="mono small">{spec.id}</p>
    <details>
      <summary>模型自带文字与作者说明</summary>
      <blockquote className="law-quote">{spec.quote}</blockquote>
      <p>{spec.conclusion}</p>
      {spec.externalFacts && <p>{spec.externalFacts}</p>}
    </details>
    <h3>2. 此节点的参数与结果</h3>
    {spec.params.map(p => {
      const bindings = mapping.bindings.filter(b => b.argIndex === p.index);
      if (bindings.some(b => b.fieldPath?.length)) return <div key={p.index}>
        <p>参数 {p.index + 1} 有字段级映射，保留原值。可通过备份编辑。</p>
        <pre className="code-area">{JSON.stringify(bindings, null, 2)}</pre>
      </div>;
      return <ParamMappingRow key={p.index} param={p} pending={!bindings.length}
        binding={bindings[0] ?? { argIndex: p.index, source: 'const' }} draftVars={draft.vars} preview={preview} bindings={mapping.bindings}
        onChange={next => change({ ...mapping, bindings: [...mapping.bindings.filter(b => b.argIndex !== p.index), next]
          .sort((a, b) => a.argIndex - b.argIndex) })} />;
    })}
    <ResultConversionEditor result={spec.result} vars={draft.vars} value={mapping.resultExtract}
      onChange={resultExtract => change({ ...mapping, resultExtract })} />
    {issue && <p role="alert" className="error-text">{issue}</p>}
  </div>;
}

export function TargetSetEditor({ draft, bridge, targets, change, migrate, builder }: Props) {
  const picker = useModelPicker(bridge);
  const [selected, select] = useState(targets.models[0].id);
  const [candidate, choose] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const begin = useRunGuard();
  const { models } = targets;
  const active = models.find(n => n.id === selected) ?? models[0];
  const combined = targets.mode === 'combined';

  useLayoutEffect(() => { begin(); setBusy(false); setError(''); }, [begin, targets]);

  function replace(node: CollisionNode) {
    return { ...targets, models: models.map(n => n.id === node.id ? node : n) };
  }

  function updateNodes(next: CollisionNode[], id: string) {
    if (targets.formula && !window.confirm('调整目标列表会清除当前组合关系。继续后请重新选择关系。')) return;
    change({ version: 1, mode: targets.mode, models: next });
    select(id);
  }

  async function load(kind: 'model' | 'builder' | 'json') {
    const current = begin();
    setBusy(true);
    setError('');
    try {
      const commit = await bridge.getUpstreamCommit?.();
      if (!current()) return;
      if (!commit || commit === 'unknown') throw new Error('未能确认上游版本，请重试。');
      if (kind === 'model') {
        const spec = await bridge.getModelSpec(candidate);
        if (!current()) return;
        const id = nextId(models);
        const node: CollisionNode = { id, target: modelTarget(spec, commit), mapping: {
          modelId: spec.id, resultExtract: defaultExtractForSpec(spec),
          bindings: spec.params.map(p => ({ argIndex: p.index, source: 'const', constValue: defaultArgForParam(p) })),
        } };
        updateNodes([...models, node], id);
        choose('');
      } else {
        const input = kind === 'json' ? parseExactJson(text) : builder?.current;
        if (!input) throw new Error('请先到「逻辑搭建」创建图，或粘贴逻辑图 JSON。');
        const next = await targetsFromGraph(input, async id => {
          if (!current()) throw new Error('已切换配置。');
          return bridge.getModelSpec(id);
        }, commit);
        if (!current() || !window.confirm('用这张图替换当前多模型配置？原图参数作为固定值导入，请核对并按需绑定草案变量。')) return;
        change(next);
        select(next.models[0].id);
      }
    } catch (e) { if (current()) setError(String(e)); }
    finally { if (current()) setBusy(false); }
  }

  return <div className="multi-targets" data-testid="multi-targets">
    <p className="small">每个节点独立映射到同一组场景。新添加的模型使用固定示例值，请逐项核对并按需改为变量。</p>
    <div className="toolbar wrap">
      <button type="button" className="btn" data-testid="use-builder-targets" disabled={busy} onClick={() => load('builder')}>
        载入逻辑搭建器里的图
      </button>
      <details>
        <summary>粘贴逻辑图 JSON</summary>
        <textarea data-testid="target-graph-text" className="code-area" value={text} onChange={e => setText(e.target.value)} />
        <button type="button" className="btn" data-testid="apply-target-graph" disabled={busy || !text.trim()} onClick={() => load('json')}>载入为组合目标</button>
      </details>
    </div>
    {combined && <>
      <div className="toolbar wrap">
        <button type="button" className="btn" data-testid="join-and" disabled={models.length >= 512} onClick={() => change({ ...targets, formula: joinTargets(models, 'and') })}>全部满足（AND）</button>
        <button type="button" className="btn" data-testid="join-or" disabled={models.length >= 512} onClick={() => change({ ...targets, formula: joinTargets(models, 'or') })}>任一满足（OR）</button>
      </div>
      {targets.formula ? <details open>
        <summary>当前组合 · 根节点 {targets.formula.rootNodeId}</summary>
        <pre className="multi-formula" data-testid="target-formula">{JSON.stringify(formulaFor(targets), null, 2)}</pre>
      </details> : <p className="warn-text" data-testid="missing-formula">请明确选择关系，或载入一张已连线的图。系统不会自行合并。</p>}
    </>}
    <details>
      <summary>从模型库添加目标</summary>
      <ModelSelect picker={picker} selected={candidate} kind="target" onSelect={choose} />
      <button type="button" className="btn" disabled={busy || !candidate || models.length >= 512}
        data-testid="add-target" onClick={() => load('model')}>添加所选模型</button>
    </details>
    <div className="toolbar wrap">
      <label>编辑节点
        <select value={active.id} data-testid="target-node" onChange={e => select(e.target.value)}>
          {models.map(n => <option key={n.id} value={n.id}>{n.id} · {n.target.lawTitle || n.target.lawId} 第 {n.target.article} 条 · {n.target.modelId.split('.').at(-1)}</option>)}
        </select>
      </label>
      <button type="button" className="btn-small" disabled={models.length >= 512} data-testid="clone-target" onClick={() => {
        const id = nextId(models);
        updateNodes([...models, { ...structuredClone(active), id }], id);
      }}>复制此节点</button>
      <button type="button" className="btn-small" disabled={models.length < 2} data-testid="remove-target" onClick={() => {
        const next = models.filter(n => n.id !== active.id);
        updateNodes(next, next[0].id);
      }}>移除此节点</button>
    </div>
    {busy && <p role="status">正在核对模型与版本…</p>}
    {error && <p role="alert" className="error-text">{error}</p>}
    <NodeMapping key={active.id + ':' + active.target.modelId} draft={draft} bridge={bridge}
      node={active} change={mapping => change(replace({ ...active, mapping }))}
      migrate={node => migrate(replace(node))} />
  </div>;
}
