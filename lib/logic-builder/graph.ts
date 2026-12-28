// Pure graph model for the visual logic builder.
// Produces ONLY the JSON AST understood by BridgeRuntime.lean `evalLogic` — no truth values computed here.

import type { JsonValue } from '../bridge/types.ts';

export type TriConstValue = 'established' | 'negated' | 'undetermined';
export type LogicOpKind = 'and' | 'or' | 'not' | 'implies';

export type LogicBuilderNode =
  | { id: string; kind: 'model'; modelId: string; args: JsonValue[]; extract?: { field?: string; index?: number } }
  | { id: string; kind: 'const'; value: TriConstValue }
  | { id: string; kind: 'logic'; op: LogicOpKind };

export interface LogicBuilderEdge {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  toSlot: string;
}

export interface LogicBuilderGraph {
  version: 1;
  nodes: LogicBuilderNode[];
  edges: LogicBuilderEdge[];
  rootNodeId: string;
}

export const LOGIC_OPS: { op: LogicOpKind; label: string }[] = [
  { op: 'and', label: '且（AND）' },
  { op: 'or', label: '或（OR）' },
  { op: 'not', label: '非（NOT）' },
  { op: 'implies', label: '蕴含：如果 A 则 B' },
];

export function logicOpLabel(op: LogicOpKind): string {
  return LOGIC_OPS.find((o) => o.op === op)?.label || op;
}

export function nodeInputSlots(node: LogicBuilderNode): string[] {
  if (node.kind !== 'logic') return [];
  if (node.op === 'not') return ['arg'];
  if (node.op === 'implies') return ['a', 'b'];
  return ['args'];
}

export function nodeTitle(node: LogicBuilderNode): string {
  if (node.kind === 'const') return `常量：${node.value === 'established' ? '成立' : node.value === 'negated' ? '不成立' : '未知'}`;
  if (node.kind === 'logic') return `逻辑：${logicOpLabel(node.op)}`;
  return `模型：${node.modelId.split('.').pop() || node.modelId}`;
}

export function findNode(graph: LogicBuilderGraph, id: string): LogicBuilderNode | undefined {
  return graph.nodes.find((n) => n.id === id);
}

export function incomingEdges(graph: LogicBuilderGraph, nodeId: string): LogicBuilderEdge[] {
  return graph.edges.filter((e) => e.toNodeId === nodeId);
}

export function hasPath(graph: LogicBuilderGraph, fromId: string, toId: string): boolean {
  if (fromId === toId) return true;
  const seen = new Set<string>([fromId]);
  const queue = [fromId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const e of graph.edges) {
      if (e.fromNodeId !== cur) continue;
      if (e.toNodeId === toId) return true;
      if (!seen.has(e.toNodeId)) {
        seen.add(e.toNodeId);
        queue.push(e.toNodeId);
      }
    }
  }
  return false;
}

export type ConnectCheck = { ok: true } | { ok: false; reason: string };

export function canConnectEdge(
  graph: LogicBuilderGraph,
  candidate: { fromNodeId: string; toNodeId: string; toSlot: string },
): ConnectCheck {
  const from = findNode(graph, candidate.fromNodeId);
  const to = findNode(graph, candidate.toNodeId);
  if (!from || !to) return { ok: false, reason: '连线的起点或终点节点不存在' };
  if (from.id === to.id) return { ok: false, reason: '不允许把节点连到自身（会形成回路）' };
  if (to.kind !== 'logic') {
    return { ok: false, reason: '只有逻辑节点（且/或/非/蕴含）接受逻辑连线；模型节点请在参数面板直接改参数' };
  }
  const slots = nodeInputSlots(to);
  if (!slots.includes(candidate.toSlot)) {
    return { ok: false, reason: `逻辑节点 ${to.op} 不接受端口 ${candidate.toSlot}（可用端口：${slots.join(', ')}）` };
  }
  for (const e of graph.edges) {
    if (e.fromNodeId === from.id && e.toNodeId === to.id && (e.toSlot === candidate.toSlot || to.op === 'and' || to.op === 'or')) {
      return { ok: false, reason: '这两个节点之间的连线已存在（无需重复连接）' };
    }
  }
  if (to.op === 'not' || to.op === 'implies') {
    const occupied = graph.edges.some((e) => e.toNodeId === to.id && e.toSlot === candidate.toSlot);
    if (occupied) {
      return { ok: false, reason: `${to.op === 'not' ? '非（NOT）' : '蕴含'}节点的输入位「${candidate.toSlot}」已有连线，请先删除原连线再改接` };
    }
  }
  if (hasPath(graph, to.id, from.id)) {
    return { ok: false, reason: '该连线会形成逻辑回路（环），已拒绝连接' };
  }
  return { ok: true };
}

export function connectEdge(
  graph: LogicBuilderGraph,
  edge: LogicBuilderEdge,
): { ok: true; graph: LogicBuilderGraph } | { ok: false; reason: string } {
  if (graph.edges.length >= 2048) return { ok: false, reason: '画布至多允许 2048 条边。' };
  if (!edge.id || findEdgeId(graph, edge.id)) return { ok: false, reason: '连线 id 为空或重复' };
  const check = canConnectEdge(graph, edge);
  if (!check.ok) return { ok: false, reason: check.reason };
  return { ok: true, graph: { ...graph, edges: [...graph.edges, { ...edge }] } };
}

function findEdgeId(graph: LogicBuilderGraph, id: string): LogicBuilderEdge | undefined {
  return graph.edges.find((e) => e.id === id);
}

export function removeNode(graph: LogicBuilderGraph, nodeId: string): LogicBuilderGraph {
  const nodes = graph.nodes.filter((n) => n.id !== nodeId);
  const edges = graph.edges.filter((e) => e.fromNodeId !== nodeId && e.toNodeId !== nodeId);
  const rootNodeId = graph.rootNodeId === nodeId ? (nodes[0]?.id || '') : graph.rootNodeId;
  return { ...graph, nodes, edges, rootNodeId };
}

export function removeEdge(graph: LogicBuilderGraph, edgeId: string): LogicBuilderGraph {
  return { ...graph, edges: graph.edges.filter((e) => e.id !== edgeId) };
}

export type AstResult = { ok: true; ast: JsonValue } | { ok: false; error: string };

export function graphToLogicAst(graph: LogicBuilderGraph, rootNodeId = graph.rootNodeId): AstResult {
  const targetRoot = findNode(graph, rootNodeId);
  if (!targetRoot) return { ok: false, error: '尚未指定有效的根结论节点（或根节点已被删除）' };

  let budget = 4096;
  const build = (nodeId: string, visiting: Set<string>, depth: number): AstResult => {
    if (--budget < 0) return { ok: false, error: '共享公式展开超过 4096 项，请拆分后再试。' };
    if (depth > 64) return { ok: false, error: '公式嵌套过深（超过 64 层）' };
    if (visiting.has(nodeId)) return { ok: false, error: '检测到逻辑回路（环），无法生成公式' };
    const node = findNode(graph, nodeId);
    if (!node) return { ok: false, error: `公式引用了不存在的节点：${nodeId}` };

    if (node.kind === 'const') return { ok: true, ast: { op: 'lit', value: node.value } };
    if (node.kind === 'model') {
      const vNode: Record<string, JsonValue> = { op: 'var', id: node.id };
      if (node.extract) {
        if (node.extract.field !== undefined) vNode.extract = { field: node.extract.field };
        else if (node.extract.index !== undefined) vNode.extract = { index: node.extract.index };
      }
      return { ok: true, ast: vNode };
    }

    const nextVisiting = new Set(visiting);
    nextVisiting.add(nodeId);
    const inc = incomingEdges(graph, node.id);

    if (node.op === 'not') {
      const e = inc.find((x) => x.toSlot === 'arg');
      if (!e) return { ok: false, error: `非（NOT）节点「${node.id}」尚未连接 1 个输入` };
      const sub = build(e.fromNodeId, nextVisiting, depth + 1);
      return sub.ok ? { ok: true, ast: { op: 'not', arg: sub.ast } } : sub;
    }
    if (node.op === 'implies') {
      const ea = inc.find((x) => x.toSlot === 'a');
      const eb = inc.find((x) => x.toSlot === 'b');
      if (!ea || !eb) return { ok: false, error: `蕴含节点「${node.id}」须同时连接前件 A 与后件 B` };
      const sa = build(ea.fromNodeId, nextVisiting, depth + 1);
      if (!sa.ok) return sa;
      const sb = build(eb.fromNodeId, nextVisiting, depth + 1);
      return sb.ok ? { ok: true, ast: { op: 'implies', a: sa.ast, b: sb.ast } } : sb;
    }

    const sorted = inc.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (sorted.length === 0) {
      return { ok: false, error: `逻辑节点「${node.id}」（${logicOpLabel(node.op)}）至少需要连接 1 个输入，不允许空输入恒真/恒假误导` };
    }
    const argsAst: JsonValue[] = [];
    for (const e of sorted) {
      const sub = build(e.fromNodeId, nextVisiting, depth + 1);
      if (!sub.ok) return sub;
      argsAst.push(sub.ast);
    }
    return { ok: true, ast: { op: node.op, args: argsAst } };
  };

  return build(rootNodeId, new Set(), 0);
}

export function listSubtrees(graph: LogicBuilderGraph): { nodeId: string; rootNodeId: string }[] {
  return graph.nodes.map((n) => ({ nodeId: n.id, rootNodeId: n.id }));
}

export function computeTopologicalLayout(
  nodes: LogicBuilderNode[],
  edges: LogicBuilderEdge[],
  colWidth = 320,
  rowHeight = 175,
): { positions: Record<string, { x: number; y: number; layer: number }> } {
  const ids = nodes.map((n) => n.id);
  const idSet = new Set(ids);
  const indeg = new Map<string, number>(ids.map((id) => [id, 0]));
  const succ = new Map<string, string[]>(ids.map((id) => [id, []]));

  for (const e of edges) {
    if (!idSet.has(e.fromNodeId) || !idSet.has(e.toNodeId)) continue;
    indeg.set(e.toNodeId, (indeg.get(e.toNodeId) || 0) + 1);
    succ.get(e.fromNodeId)!.push(e.toNodeId);
  }

  const layer = new Map<string, number>();
  const queue: string[] = [];
  for (const id of ids) {
    if (indeg.get(id) === 0) {
      layer.set(id, 0);
      queue.push(id);
    }
  }
  const order: string[] = [];
  const q = queue.slice();
  while (q.length > 0) {
    const cur = q.shift()!;
    order.push(cur);
    for (const nx of succ.get(cur) || []) {
      layer.set(nx, Math.max(layer.get(nx) ?? 0, (layer.get(cur) ?? 0) + 1));
      indeg.set(nx, (indeg.get(nx) || 0) - 1);
      if (indeg.get(nx) === 0) q.push(nx);
    }
  }
  for (const id of ids) if (!layer.has(id)) layer.set(id, 0);

  const byLayer = new Map<number, string[]>();
  for (const id of ids) {
    const l = layer.get(id) ?? 0;
    if (!byLayer.has(l)) byLayer.set(l, []);
    byLayer.get(l)!.push(id);
  }
  const positions: Record<string, { x: number; y: number; layer: number }> = {};
  for (const [l, arr] of [...byLayer.entries()].sort((a, b) => a[0] - b[0])) {
    arr.forEach((id, idx) => {
      positions[id] = { x: 30 + l * colWidth, y: 30 + idx * rowHeight, layer: l };
    });
  }
  return { positions };
}

export type ValidateGraphResult = { ok: true; graph: LogicBuilderGraph } | { ok: false; error: string };

export function validateBuilderGraphDoc(raw: unknown): ValidateGraphResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: '画布 JSON 必须是 JSON 对象' };
  const o = raw as Record<string, unknown>;
  if (o.version !== 1) return { ok: false, error: '画布 JSON version 必须为 1' };
  if (!Array.isArray(o.nodes)) return { ok: false, error: '画布 JSON 缺少 nodes 数组' };
  if (!Array.isArray(o.edges)) return { ok: false, error: '画布 JSON 缺少 edges 数组' };
  if (typeof o.rootNodeId !== 'string') return { ok: false, error: '画布 JSON 缺少 rootNodeId 字符串' };

  if (o.nodes.length > 512 || o.edges.length > 2048) return { ok: false, error: '画布过大，请拆分为至多 512 个节点、2048 条边的图。' };
  const nodes: LogicBuilderNode[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < o.nodes.length; i += 1) {
    const n = o.nodes[i];
    if (!n || typeof n !== 'object' || Array.isArray(n)) return { ok: false, error: `nodes[${i}] 不是对象` };
    const no = n as Record<string, unknown>;
    if (typeof no.id !== 'string' || !no.id.trim()) return { ok: false, error: `nodes[${i}].id 必须为非空字符串` };
    if (Object.hasOwn(Object.prototype, no.id)) return { ok: false, error: '节点 id 与保留字段冲突。' };
    if (seenIds.has(no.id)) return { ok: false, error: `节点 id 重复：${no.id}` };
    seenIds.add(no.id);
    if (no.kind === 'model') {
      if (typeof no.modelId !== 'string' || !no.modelId) return { ok: false, error: `模型节点 ${no.id} 缺少 modelId` };
      if (!Array.isArray(no.args)) return { ok: false, error: `模型节点 ${no.id} 的 args 必须为数组` };
      let extract: { field?: string; index?: number } | undefined;
      if (no.extract !== undefined) {
        if (!no.extract || typeof no.extract !== 'object' || Array.isArray(no.extract)) return { ok: false, error: `模型节点 ${no.id} 的 extract 格式不正确` };
        const ex = no.extract as Record<string, unknown>;
        if (typeof ex.field === 'string') extract = { field: ex.field };
        else if (typeof ex.index === 'number' && Number.isInteger(ex.index) && ex.index >= 0) extract = { index: ex.index };
        else return { ok: false, error: `模型节点 ${no.id} 的 extract 须为 { field: 字符串 } 或非负整数 { index }` };
      }
      nodes.push({ id: no.id, kind: 'model', modelId: no.modelId, args: no.args as JsonValue[], ...(extract ? { extract } : {}) });
    } else if (no.kind === 'const') {
      if (no.value !== 'established' && no.value !== 'negated' && no.value !== 'undetermined') {
        return { ok: false, error: `常量节点 ${no.id} 的 value 须为三值之一` };
      }
      nodes.push({ id: no.id, kind: 'const', value: no.value });
    } else if (no.kind === 'logic') {
      if (no.op !== 'and' && no.op !== 'or' && no.op !== 'not' && no.op !== 'implies') {
        return { ok: false, error: `逻辑节点 ${no.id} 的 op 不支持：${String(no.op)}` };
      }
      nodes.push({ id: no.id, kind: 'logic', op: no.op });
    } else {
      return { ok: false, error: `节点 ${no.id} 的 kind 非法：${String(no.kind)}` };
    }
  }

  let graph: LogicBuilderGraph = { version: 1, nodes, edges: [], rootNodeId: o.rootNodeId };
  if (!seenIds.has(graph.rootNodeId)) return { ok: false, error: `rootNodeId ${graph.rootNodeId} 不在 nodes 中` };

  for (let i = 0; i < o.edges.length; i += 1) {
    const e = o.edges[i];
    if (!e || typeof e !== 'object' || Array.isArray(e)) return { ok: false, error: `edges[${i}] 不是对象` };
    const eo = e as Record<string, unknown>;
    if (typeof eo.id !== 'string' || typeof eo.fromNodeId !== 'string' || typeof eo.toNodeId !== 'string' || typeof eo.toSlot !== 'string') {
      return { ok: false, error: `edges[${i}] 缺少 id/fromNodeId/toNodeId/toSlot 字符串字段` };
    }
    const r = connectEdge(graph, { id: eo.id, fromNodeId: eo.fromNodeId, toNodeId: eo.toNodeId, toSlot: eo.toSlot });
    if (!r.ok) return { ok: false, error: `第 ${i + 1} 条连线不合法：${r.reason}` };
    graph = r.graph;
  }
  return { ok: true, graph };
}
