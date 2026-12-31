import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { conditionGraph, inputs, outputs, type ConditionNode, type Output } from '../../lib/ir/condition-graph.ts';
import { editCondition, type EditCondition } from '../../lib/ir/condition-edit.ts';
import { exprToZh } from '../../lib/ir/print.ts';
import type { DraftRule } from '../../lib/ir/types.ts';
import { LOGIC_OPS, logicOpLabel, type LogicOpKind } from '../../lib/logic-builder/graph.ts';
import { references, referenceCounts, type Reference } from '../../lib/logic-builder/references.ts';
import { ConditionRow, firstLeaf } from './ConditionRow.tsx';
import { ConditionCanvas } from './ConditionCanvas.tsx';
import { ReferenceDialog, type ScopePrompt } from './ReferenceDialog.tsx';

const labels = { when: '适用条件 · 全部满足', unless: '例外条件 · 任一命中优先' };
const isOutput = (node: ConditionNode): node is { id: string; kind: Output } => node.kind === 'when' || node.kind === 'unless';

export function ConditionEditor({ rule, change }: { rule: DraftRule; change: (rule: DraftRule) => void }) {
  const graph = useMemo(() => conditionGraph(rule), [rule]);
  const counts = useMemo(() => referenceCounts(graph), [graph]);
  const nodes = useMemo(() => new Map(graph.nodes.map(n => [n.id, n])), [graph]);
  const [canvas, setCanvas] = useState(false);
  const [selected, setSelected] = useState('when');
  const [error, setError] = useState('');
  const [prompt, setPrompt] = useState<ScopePrompt>();
  const current = useRef(rule);
  useLayoutEffect(() => { current.current = rule; }, [rule]);
  const active = nodes.has(selected) ? selected : 'when';

  function apply(id: string, action: EditCondition, path: string[]) {
    function commit(use?: Reference) {
      setPrompt(undefined);
      try {
        if (current.current !== rule) throw new Error('草案已改变，请重新选择。');
        const next = editCondition(rule, graph, id, action, use);
        setError('');
        change(next);
      } catch (e) { setError(String(e)); }
    }
    if ((counts.get(id) ?? 0) < 2) return commit();
    const uses = references(graph, id);
    const preferred = uses.findIndex(u => u.path.length === path.length && u.path.every((key, i) => key === path[i]));
    setPrompt({ graph, uses, preferred: Math.max(preferred, 0), cancel: () => setPrompt(undefined), confirm: commit });
  }

  function title(id: string) {
    const n = nodes.get(id)!;
    if (isOutput(n)) return labels[n.kind];
    if (n.kind === 'readonly') return '旧条件（只读）';
    return n.kind === 'value' ? exprToZh(n.expr, rule.vars) : logicOpLabel(n.kind);
  }

  function render(id: string, prefix: string, index = '', path: string[] = [], deleteControl?: ReactNode): ReactNode {
    const node = nodes.get(id)!;
    const count = counts.get(id) ?? 0;
    const edges = inputs(graph, id);
    const output = isOutput(node);
    const group = node.kind === 'and' || node.kind === 'or';
    const act = (action: EditCondition) => apply(id, action, path);
    const test = (key: string) => `${prefix}-${key}-${index}`;
    const choices = (edge?: string) => <select value="" aria-label={edge ? '替换为已有节点' : '连接已有节点'}
      data-testid={`condition-link-${edge ?? id}`}
      onChange={e => { if (e.target.value) act({ kind: 'connect', from: e.target.value, edge }); }}>
      <option value="">{edge ? '替换连接…' : '引用已有条件…'}</option>
      {graph.nodes.filter(n => !isOutput(n) && n.id !== id).map(n =>
        <option key={n.id} value={n.id}>{n.id} · {title(n.id)}</option>)}
    </select>;
    return <div key={id} className={output ? 'condition-output' : 'condition-group'} data-node={id}
      data-testid={output ? `${id}-list` : `${prefix}-row`}>
      {output ? <h4>{labels[node.kind]} <code>{id}</code></h4> :
        <div className="cond-row">
          <code>{id}</code>
          {deleteControl}
          {count > 1 && <span className="tag">{count} 处引用</span>}
          {group ? <select aria-label="组内关系" value={node.kind} data-testid={test('join')}
            onChange={e => act({ kind: 'join', op: e.target.value as 'and' | 'or' })}>
            <option value="and">且 · AND</option><option value="or">或 · OR</option>
          </select> : node.kind !== 'value' && <strong>{title(id)}</strong>}
          {edges.length > 0 && <select aria-label="去掉此层" data-testid={test('unwrap')} value="" onChange={e => {
            const edge = edges.find(item => item.id === e.target.value);
            if (edge && (edges.length === 1 || window.confirm(`移除此层，只保留 ${edge.fromNodeId}，断开此层其他输入？`))) {
              act({ kind: 'unwrap', edge: edge.id });
            }
          }}>
            <option value="">去掉此层…</option>
            {edges.map(e => <option key={e.id} value={e.id}>保留 {e.fromNodeId} · {title(e.fromNodeId)}</option>)}
          </select>}
          {node.kind !== 'readonly' && <select aria-label="保留当前条件并分组" data-testid={test('wrap')} value=""
            onChange={e => { if (e.target.value) act({ kind: 'wrap', op: e.target.value as LogicOpKind, extra: firstLeaf(rule.vars) }); }}>
            <option value="">外加一层…</option>
            {LOGIC_OPS.map(op => <option key={op.op} value={op.op}>{op.label}</option>)}
          </select>}
        </div>}
      {node.kind === 'value' && <ConditionRow expr={node.expr} prefix={prefix} index={index} vars={rule.vars}
        onChange={expr => act({ kind: 'value', expr })} warn={setError} />}
      {node.kind === 'readonly' && <div>
        <p className="small">此条件含旧版扩展字段，保留为只读。可查看原始内容。</p>
        <pre className="code-block">{JSON.stringify(node.expr, null, 2)}</pre>
      </div>}
      {edges.map((edge, i) => {
        const key = index ? `${index}-${i}` : String(i);
        const from = edge.fromNodeId;
        const label = node.kind === 'implies' ? (i === 0 ? '前件' : '后件') : `输入 ${i + 1}`;
        const remove = (output || (group && edges.length > 1)) && <button type="button" className="btn-small btn-ghost"
          data-testid={`${prefix}-del-${key}`} onClick={() => act({ kind: 'remove', edge: edge.id })}>
          {canvas ? '断开' : '删除'}
        </button>;
        return <div key={edge.id} className="condition-input">
          {(canvas || node.kind === 'implies') && <div className="cond-row">
            {canvas ? <>
              <button className="btn-small" type="button" onClick={() => setSelected(from)}>{label} ← {from} · {title(from)}</button>
              {choices(edge.id)}
            </> : node.kind === 'implies' && <span className="small">{label}</span>}
            {canvas && remove}
          </div>}
          {!canvas && render(from, prefix, key, [edge.id, ...path], remove)}
        </div>;
      })}
      {(output || group) && <div className="cond-row">
        <button type="button" className="btn-small" data-testid={output ? `add-${id}-btn` : test('add')}
          onClick={() => act({ kind: 'add', expr: firstLeaf(rule.vars, id !== 'when') })}>
          {output ? id === 'when' ? '+ 添加适用条件' : '+ 添加例外' : '+ 添加子条件'}
        </button>
        {(canvas || output) && graph.nodes.length > 2 && choices()}
      </div>}
    </div>;
  }

  return <section className="condition-editor" aria-label="适用与例外">
    <div className="toolbar wrap">
      <button className="btn-small" type="button" data-testid="condition-form-btn" aria-pressed={!canvas} onClick={() => setCanvas(false)}>分组表单</button>
      <button className="btn-small" type="button" data-testid="condition-canvas-btn" aria-pressed={canvas} onClick={() => setCanvas(true)}>条件画布</button>
    </div>
    <p className="small muted">草案使用场景变量、常量或数值比较。模型结果由上方映射取得，独立参与对照。例外优先于适用条件。</p>
    {canvas ? <>
      <p className="small">箭头指向使用这个条件的节点。选中节点后在下方编辑，也可以连接已有条件。</p>
      <ConditionCanvas graph={graph} counts={counts} title={title} selected={active} focus={setSelected} />
      {render(active, 'node', active)}
    </> : outputs.map(side => render(side, side))}
    {error && <p role="alert" className="error-text" data-testid="condition-error">{error}</p>}
    {prompt && <ReferenceDialog {...prompt} />}
  </section>;
}
