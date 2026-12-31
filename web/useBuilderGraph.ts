import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isolateReference, referenceCounts, references, type Reference } from '../lib/logic-builder/references.ts';
import { validateBuilderGraphDoc, type LogicBuilderGraph, type LogicBuilderNode } from '../lib/logic-builder/graph.ts';
import { LOGIC_PRESETS } from '../lib/logic-builder/presets.ts';
import type { ScopePrompt } from './components/ReferenceDialog.tsx';

type Graph = LogicBuilderGraph;
export type BuilderSession = { current: Graph | null; mode?: { current: boolean } };
type Transform = (graph: Graph, nodeId: string, edgeId: (id: string) => string) => Graph;

export function useBuilderGraph(sessionRef?: BuilderSession) {
  const [graph, setGraph] = useState<Graph>(() => sessionRef?.current ?? structuredClone(LOGIC_PRESETS[0].graph));
  const [prompt, setPrompt] = useState<ScopePrompt | null>(null);
  const [connectError, setConnectError] = useState('');
  const revision = useRef(graph);
  useLayoutEffect(() => {
    revision.current = graph;
    if (sessionRef) sessionRef.current = graph;
  }, [graph, sessionRef]);
  const counts = useMemo(() => referenceCounts(graph), [graph]);

  function edit(nodeId: string, transform: Transform) {
    function confirm(use?: Reference) {
      setPrompt(null);
      if (revision.current !== graph) {
        setConnectError('图已改变，请重新选择修改范围。');
        return;
      }
      try {
        const scope = use ? isolateReference(graph, use) : { graph, nodeId, inputId: (id: string) => id };
        const next = transform(scope.graph, scope.nodeId, scope.inputId);
        if (next.nodes.length) {
          const checked = validateBuilderGraphDoc(next);
          if (!checked.ok) throw new Error(checked.error);
        }
        setConnectError('');
        setGraph(next);
      } catch (error) { setConnectError(String(error)); }
    }
    if ((counts.get(nodeId) ?? 0) < 2) return confirm();
    try {
      setPrompt({ graph, uses: references(graph, nodeId), confirm, cancel: () => setPrompt(null) });
    } catch (error) { setConnectError(String(error)); }
  }
  function update(node: LogicBuilderNode) {
    edit(node.id, (g, id) => ({ ...g, nodes: g.nodes.map(n => n.id === id ? { ...node, id } : n) }));
  }
  return { graph, setGraph, prompt, counts, edit, update, connectError, setConnectError, isCurrent: () => revision.current === graph };
}
