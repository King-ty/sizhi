import { isolateReference, type Reference } from '../logic-builder/references.ts';
import { inputs, outputs, projectConditions, type ConditionGraph, type Leaf } from './condition-graph.ts';
import type { DraftRule } from './types.ts';
import type { LogicOpKind } from '../logic-builder/graph.ts';

export type EditCondition =
  | { kind: 'value'; expr: Leaf }
  | { kind: 'wrap'; op: LogicOpKind; extra: Leaf }
  | { kind: 'join'; op: 'and' | 'or' }
  | { kind: 'add'; expr: Leaf }
  | { kind: 'connect'; from: string; edge?: string }
  | { kind: 'remove'; edge: string }
  | { kind: 'unwrap'; edge: string };

function prune(graph: ConditionGraph) {
  const kept = new Set<string>();
  const stack: string[] = [...outputs];
  const inbound = new Map<string, string[]>();
  for (const edge of graph.edges) {
    const list = inbound.get(edge.toNodeId) ?? [];
    list.push(edge.fromNodeId);
    inbound.set(edge.toNodeId, list);
  }
  while (stack.length) {
    const id = stack.pop()!;
    if (kept.has(id)) continue;
    kept.add(id);
    stack.push(...inbound.get(id) ?? []);
  }
  graph.nodes = graph.nodes.filter(n => kept.has(n.id));
  graph.edges = graph.edges.filter(e => kept.has(e.toNodeId));
}

/** Commit one graph edit together with its IR projection. Never rewrite a graph from an expanded tree. */
export function editCondition(rule: DraftRule, source: ConditionGraph, id: string, action: EditCondition, use?: Reference): DraftRule {
  if (use && use.nodeId !== id) throw new Error('引用已改变。');
  const scope = use ? isolateReference(source, use) : { graph: source, nodeId: id, inputId: (key: string) => key };
  const graph = structuredClone(scope.graph);
  const target = scope.nodeId;
  const i = graph.nodes.findIndex(n => n.id === target);
  const node = graph.nodes[i];
  if (!node || node.kind === 'readonly') throw new Error('旧条件为只读，请保留原始 JSON。');
  const children = inputs(graph, target);
  const many = node.kind === 'when' || node.kind === 'unless' || node.kind === 'and' || node.kind === 'or';
  function fresh(prefix: string) {
    const ids = new Set([...graph.nodes, ...graph.edges].map(n => n.id));
    let index = 1;
    while (ids.has(prefix + index)) index++;
    return prefix + index;
  }
  function link(fromNodeId: string, slot: number) {
    graph.edges.push({ id: fresh('e'), fromNodeId, toNodeId: target, toSlot: String(slot) });
  }
  function value(expr: Leaf) {
    const key = fresh('c');
    graph.nodes.push({ id: key, kind: 'value', expr });
    return key;
  }
  function input(edge: string) {
    const found = children.find(e => e.id === scope.inputId(edge));
    if (!found) throw new Error('条件输入已改变。');
    return found;
  }
  switch (action.kind) {
    case 'value':
      if (node.kind !== 'value') throw new Error('请先选择要保留的子条件。');
      graph.nodes[i] = { ...node, expr: action.expr };
      break;
    case 'join':
      if (node.kind !== 'and' && node.kind !== 'or') throw new Error('只能切换且和或。');
      node.kind = action.op;
      break;
    case 'wrap': {
      if (node.kind === 'when' || node.kind === 'unless') throw new Error('请选择出口中的条件。');
      const child = fresh('c');
      graph.nodes.push({ ...node, id: child });
      graph.nodes[i] = { id: target, kind: action.op };
      for (const edge of children) edge.toNodeId = child;
      link(child, 1);
      if (action.op !== 'not') link(value(action.extra), 2);
      break;
    }
    case 'add':
      if (!many) throw new Error('此运算符不能再添加输入。');
      link(value(action.expr), children.length + 1);
      break;
    case 'connect':
      if (action.edge) input(action.edge).fromNodeId = action.from;
      else {
        if (!many) throw new Error('此运算符不能再添加输入。');
        link(action.from, children.length + 1);
      }
      break;
    case 'remove': {
      if (!many) throw new Error('此运算符不能删除输入。');
      const remove = input(action.edge);
      graph.edges = graph.edges.filter(e => e !== remove);
      inputs(graph, target).forEach((e, j) => { e.toSlot = String(j + 1); });
      break;
    }
    case 'unwrap': {
      if (node.kind === 'when' || node.kind === 'unless') throw new Error('不能移除出口。');
      const child = input(action.edge).fromNodeId;
      graph.edges.forEach(e => { if (e.fromNodeId === target) e.fromNodeId = child; });
      break;
    }
  }
  prune(graph);
  return { ...rule, conditionGraph: graph, ...projectConditions(graph) };
}
