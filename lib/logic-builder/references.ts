import type { LogicBuilderEdge as Edge } from './graph.ts';

export interface ReferenceGraph<Node extends { id: string }> {
  nodes: Node[];
  edges: Edge[];
  rootNodeId: string;
}

/** A use follows a value outward through its consumers to a visible result. */
export interface Reference {
  nodeId: string;
  path: string[];
  output: string;
}

const maxPaths = 4096;

function consumers<Node extends { id: string }>(graph: ReferenceGraph<Node>) {
  const out = new Map<string, Edge[]>(graph.nodes.map(n => [n.id, []]));
  for (const edge of graph.edges) {
    const list = out.get(edge.fromNodeId);
    if (!list || !out.has(edge.toNodeId)) throw new Error('引用的节点不存在。');
    list.push(edge);
  }
  return out;
}

/** Count indirect uses as well, including an output that is itself used as an input. */
export function referenceCounts<Node extends { id: string }>(graph: ReferenceGraph<Node>) {
  const uses = consumers(graph);
  const count = new Map<string, number>();
  const seen = new Set<string>();
  function visit(id: string): number {
    const result = count.get(id);
    if (result !== undefined) return result;
    if (seen.has(id)) throw new Error('引用存在回路。');
    seen.add(id);
    const next = uses.get(id) ?? [];
    let n = !next.length || graph.rootNodeId === id ? 1 : 0;
    for (const e of next) n = Math.min(maxPaths + 1, n + visit(e.toNodeId));
    seen.delete(id);
    count.set(id, n);
    return n;
  }
  for (const n of graph.nodes) visit(n.id);
  return count;
}

export function references<Node extends { id: string }>(graph: ReferenceGraph<Node>, nodeId: string): Reference[] {
  const uses = consumers(graph);
  const count = referenceCounts(graph).get(nodeId);
  if (!count) throw new Error('未找到要修改的节点。');
  if (count > maxPaths) throw new Error('引用超过 4096 处，请先在上层拆分公共条件。');
  const paths: Reference[] = [];
  const path: string[] = [];
  function walk(id: string) {
    const next = uses.get(id) ?? [];
    if (!next.length || graph.rootNodeId === id) paths.push({ nodeId, output: id, path: [...path] });
    for (const edge of next) {
      path.push(edge.id);
      walk(edge.toNodeId);
      path.pop();
    }
  }
  walk(nodeId);
  return paths;
}

export function referenceLabel(graph: Pick<ReferenceGraph<{ id: string }>, 'edges'>, use: Reference) {
  const route = use.path.map(id => {
    const edge = graph.edges.find(e => e.id === id);
    return edge ? `${edge.toNodeId}（${edge.toSlot}）` : '?';
  });
  return route.length ? route.join(' → ') : `根结论 ${use.output}`;
}

/** Clone down from the first shared ancestor. Sibling inputs stay attached to their original nodes. */
export function isolateReference<Node extends { id: string }, Graph extends ReferenceGraph<Node>>(graph: Graph, use: Reference) {
  const nodes = [...graph.nodes];
  let edges = [...graph.edges];
  let rootNodeId = graph.rootNodeId;
  const counts = referenceCounts(graph);
  const ids = new Set([...nodes, ...edges].map(item => item.id));
  const fresh = (base: string) => {
    let n = 2;
    while (ids.has(`${base}~${n}`)) n++;
    const name = `${base}~${n}`;
    ids.add(name);
    return name;
  };

  // The reversed path keeps track of the exact edge to rewire, including implication ports.
  let source = use.output;
  let link: string | undefined;
  const copiedEdges = new Map<string, string>();
  if (!counts.has(source) || (source !== rootNodeId && graph.edges.some(e => e.fromNodeId === source))) {
    throw new Error('引用终点无效，请重新选择。');
  }
  for (let i = use.path.length - 1; i >= -1; i--) {
    const edge = i >= 0 ? graph.edges.find(e => e.id === use.path[i]) : undefined;
    if (i >= 0 ? !edge || edge.toNodeId !== source : source !== use.nodeId) throw new Error('引用路径已改变。');
    let id = source;
    if ((counts.get(source) ?? 0) > 1) {
      const original = graph.nodes.find(n => n.id === source);
      if (!original) throw new Error('节点已移除。');
      id = fresh(source);
      nodes.push({ ...original, id });
      if (link === undefined) rootNodeId = id;
      else edges = edges.map(e => e.id === link ? { ...e, fromNodeId: id } : e);
      for (const input of graph.edges) {
        if (input.toNodeId !== source) continue;
        const copied = fresh(input.id);
        edges.push({ ...input, id: copied, toNodeId: id });
        copiedEdges.set(input.id, copied);
      }
    }
    if (!edge) {
      return { graph: { ...graph, nodes, edges, rootNodeId }, nodeId: id,
        inputId: (key: string) => copiedEdges.get(key) ?? key };
    }
    link = copiedEdges.get(edge.id) ?? edge.id;
    source = edge.fromNodeId;
  }
  throw new Error('引用路径为空。');
}
