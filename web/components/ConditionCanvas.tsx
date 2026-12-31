import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { computeTopologicalLayout } from '../../lib/logic-builder/graph.ts';
import type { ConditionGraph } from '../../lib/ir/condition-graph.ts';

interface Props {
  graph: ConditionGraph;
  selected: string;
  focus: (id: string) => void;
  title: (id: string) => string;
  counts: Map<string, number>;
}

export function ConditionCanvas({ graph, selected, focus, title, counts }: Props) {
  const marker = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const viewport = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  const [fit, setFit] = useState(false);
  useLayoutEffect(() => {
    const el = viewport.current!;
    const resize = new ResizeObserver(() => setAvailable(el.clientWidth));
    resize.observe(el);
    return () => resize.disconnect();
  }, []);
  const { positions } = useMemo(() => computeTopologicalLayout(graph.nodes, graph.edges, 222, 90), [graph]);
  const width = Math.max(...Object.values(positions).map(p => p.x)) + 190;
  const height = Math.max(...Object.values(positions).map(p => p.y)) + 88;
  const scale = fit && available ? Math.min(1, available / width) : 1;
  return <>
    <div className="toolbar wrap">
      <button type="button" className="btn-small" data-testid="condition-fit" aria-pressed={fit}
        onClick={() => setFit(!fit)}>{fit ? '恢复原大小' : '适合宽度'}</button>
      <select aria-label="定位节点" value={selected} onChange={e => {
        focus(e.target.value);
        viewport.current?.querySelector<HTMLElement>(`[data-testid="condition-node-${e.target.value}"]`)?.scrollIntoView({ block: 'nearest', inline: 'center' });
      }}>
        {graph.nodes.map(n => <option key={n.id} value={n.id}>{n.id} · {title(n.id)}</option>)}
      </select>
    </div>
    <div ref={viewport} className="builder-canvas-scroll" tabIndex={0} role="region" aria-label="草案条件连线图" data-testid="condition-canvas">
    <div style={{ width: Math.floor(width * scale), height: Math.ceil(height * scale), overflow: 'hidden' }}>
    <div style={{ position: 'relative', width, height, transform: `scale(${scale})`, transformOrigin: 'top left' }}>
      <svg width={width} height={height} aria-hidden="true">
        <defs>
          <marker id={marker} markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto">
            <path d="M0,0 L0,6 L7,3 z" fill="var(--muted)" />
          </marker>
        </defs>
        {graph.edges.map(e => {
          const a = positions[e.fromNodeId], b = positions[e.toNodeId];
          const start = a.x + 158, end = b.x - 2;
          const y = a.y + 28, z = b.y + 28;
          const active = selected === e.fromNodeId || selected === e.toNodeId;
          return <g key={e.id} data-testid={`condition-edge-${e.id}`}>
            <path d={`M${start},${y} C${start + 42},${y} ${end - 42},${z} ${end},${z}`}
              fill="none" stroke={active ? 'var(--accent)' : 'var(--muted)'} strokeWidth={active ? 2 : 1.2} markerEnd={`url(#${marker})`} />
          </g>;
        })}
      </svg>
      {graph.nodes.map(n => {
        const { x, y } = positions[n.id];
        const count = counts.get(n.id) ?? 0;
        return <button type="button" className="condition-node" key={n.id} aria-pressed={selected === n.id} title={title(n.id)}
          style={{ left: x, top: y }} onClick={() => focus(n.id)} data-testid={`condition-node-${n.id}`}>
          <span>{title(n.id)}</span>
          <small>{n.id}{count > 1 ? ` · ${count} 处引用` : ''}</small>
        </button>;
      })}
    </div>
    </div>
    </div>
  </>;
}
