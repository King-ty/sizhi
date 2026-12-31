import type { DraftRule, Expr } from './types.ts';
import type { LogicBuilderEdge, LogicOpKind } from '../logic-builder/graph.ts';
import type { ReferenceGraph } from '../logic-builder/references.ts';

export const outputs = ['when', 'unless'] as const;
export type Output = (typeof outputs)[number];
export type Leaf = Extract<Expr, { kind: 'const' | 'var' | 'cmp' }>;
export type ConditionNode =
  | { id: string; kind: Output }
  | { id: string; kind: LogicOpKind }
  | { id: string; kind: 'value'; expr: Leaf }
  | { id: string; kind: 'readonly'; expr: Expr };

export interface ConditionGraph extends ReferenceGraph<ConditionNode> {
  version: 1;
  rootNodeId: 'when';
}

export function inputs(graph: ConditionGraph, id: string): LogicBuilderEdge[] {
  return graph.edges.filter(e => e.toNodeId === id).sort((a, b) => Number(a.toSlot) - Number(b.toSlot));
}

const knownKeys: Record<Expr['kind'], string[]> = {
  and: ['args'], or: ['args'], not: ['arg'], implies: ['left', 'right'],
  var: ['name'], const: ['value'], int: ['value'], cmp: ['op', 'left', 'right'],
};

function plain(expr: Expr): boolean {
  return Object.keys(expr).every(k => k === 'kind' || knownKeys[expr.kind]?.includes(k));
}

/** Preserve valid but opaque legacy metadata. Equal text alone never establishes a shared identity. */
export function conditionGraph(rule: DraftRule): ConditionGraph {
  if (rule.conditionGraph) return rule.conditionGraph;
  const graph: ConditionGraph = {
    version: 1, rootNodeId: 'when', nodes: outputs.map(kind => ({ id: kind, kind })), edges: [],
  };
  function visit(expr: Expr, parent: string, index: number) {
    const id = `c${graph.nodes.length - 1}`;
    graph.edges.push({ id: `e${graph.edges.length + 1}`, fromNodeId: id, toNodeId: parent, toSlot: String(index + 1) });
    if (!plain(expr) || expr.kind === 'int' || (expr.kind === 'cmp' && (!plain(expr.left) || !plain(expr.right)))) {
      graph.nodes.push({ id, kind: 'readonly', expr });
    } else if (expr.kind === 'var' || expr.kind === 'const' || expr.kind === 'cmp') {
      graph.nodes.push({ id, kind: 'value', expr });
    } else {
      graph.nodes.push({ id, kind: expr.kind });
      const children = expr.kind === 'not' ? [expr.arg] : expr.kind === 'implies' ? [expr.left, expr.right] : expr.args;
      children.forEach((child, i) => visit(child, id, i));
    }
  }
  for (const side of outputs) rule[side].forEach((expr, i) => visit(expr, side, i));
  return graph;
}

/** Bound expansion before traversing shared paths. The resulting tree is a projection for the IR consumers. */
export function projectConditions(graph: ConditionGraph): Pick<DraftRule, 'when' | 'unless'> {
  if (!graph || graph.version !== 1 || graph.rootNodeId !== 'when' || !Array.isArray(graph.nodes)
    || !Array.isArray(graph.edges) || graph.nodes.length > 4098 || graph.edges.length > 4096) {
    throw new Error('条件图格式无效或超过 4096 个条件。');
  }
  const nodes = new Map<string, ConditionNode>();
  const incoming = new Map<string, LogicBuilderEdge[]>();
  const ids = new Set<string>();
  function unique(id: string) {
    if (typeof id !== 'string' || !/^(?:when|unless|[ce]\d+(?:~\d+)*)$/.test(id) || ids.has(id)) {
      throw new Error('条件图编号无效或重复。');
    }
    ids.add(id);
  }
  for (const node of graph.nodes) {
    unique(node?.id);
    if ((node.kind === 'when' || node.kind === 'unless' || node.id === 'when' || node.id === 'unless')
      && node.kind !== node.id) throw new Error('条件图出口无效。');
    nodes.set(node.id, node);
    incoming.set(node.id, []);
  }
  for (const e of graph.edges) {
    unique(e?.id);
    const list = incoming.get(e.toNodeId);
    if (!list || !nodes.has(e.fromNodeId) || e.fromNodeId === 'when' || e.fromNodeId === 'unless') {
      throw new Error('条件图连接不存在或使用了出口作为输入。');
    }
    list.push(e);
  }
  for (const list of incoming.values()) {
    list.sort((a, b) => Number(a.toSlot) - Number(b.toSlot));
    if (list.some((e, i) => e.toSlot !== String(i + 1))) throw new Error('条件图端口缺失或重复。');
  }
  const seen = new Set<string>();
  const active = new Set<string>();
  let size = 0;
  function expand(id: string, depth: number): Expr {
    if (active.has(id)) throw new Error('条件图不能有回路。');
    if (depth > 64 || ++size > 4096) throw new Error('条件超过 64 层或 4096 个展开项。');
    active.add(id);
    seen.add(id);
    const node = nodes.get(id)!;
    const children = incoming.get(id)!.map(e => expand(e.fromNodeId, depth + 1));
    active.delete(id);
    if ((node.kind === 'and' || node.kind === 'or') && children.length) return { kind: node.kind, args: children };
    if (node.kind === 'not' && children.length === 1) return { kind: 'not', arg: children[0] };
    if (node.kind === 'implies' && children.length === 2) return { kind: 'implies', left: children[0], right: children[1] };
    if (!children.length && (node.kind === 'readonly' || (node.kind === 'value'
      && ['var', 'const', 'cmp'].includes(node.expr?.kind) && plain(node.expr)
      && (node.expr.kind !== 'cmp' || (plain(node.expr.left) && plain(node.expr.right)))))) return node.expr;
    throw new Error('条件节点类型或输入数不符。');
  }
  function group(side: Output) {
    if (nodes.get(side)?.kind !== side) throw new Error('条件图缺少适用或例外出口。');
    return incoming.get(side)!.map(e => expand(e.fromNodeId, 1));
  }
  const result = { when: group('when'), unless: group('unless') };
  if (seen.size + 2 !== graph.nodes.length) throw new Error('存在未连到适用或例外出口的条件。');
  return result;
}
