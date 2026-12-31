import type { LogicEvalFn } from '../bridge/logic-eval.ts';
import type { JsonValue, ModelBridge, Tri } from '../bridge/types.ts';
import { isTri } from '../ir/eval.ts';
import { canonicalJson } from '../selfcheck/sha256.ts';
import type { BuilderReviewInput } from './review.ts';
import { graphToLogicAst, type LogicBuilderEdge, type LogicBuilderGraph, type LogicBuilderNode } from './graph.ts';

interface Runtime {
  bridge: ModelBridge;
  logicEval: LogicEvalFn;
  version: string;
}

interface Entry {
  signature: string;
  value?: Tri;
  error?: string;
}

export interface BuilderCache extends Runtime {
  entries: Map<string, Entry>;
  raw: Map<string, JsonValue>;
}

export interface BuilderResult extends Pick<BuilderReviewInput, 'runByNodeId' | 'leanValueByNodeId' | 'rootConclusion'> {
  nodeErrById: Record<string, string>;
  rootError: string;
  cache: BuilderCache;
  stats: { models: number; formulas: number; reused: number };
}

const rawKey = (node: Extract<LogicBuilderNode, { kind: 'model' }>) => canonicalJson([node.modelId, node.args]);

/** Compute a reverse dependency closure once. Layout and selection are deliberately absent from the keys. */
function plan(graph: LogicBuilderGraph, previous?: BuilderCache) {
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  const inputs = new Map<string, LogicBuilderEdge[]>(graph.nodes.map(n => [n.id, []]));
  const dependents = new Map<string, string[]>(graph.nodes.map(n => [n.id, []]));
  for (const e of graph.edges) {
    if (!byId.has(e.fromNodeId) || !byId.has(e.toNodeId)) throw new Error('连接引用了不存在的节点。');
    inputs.get(e.toNodeId)!.push(e);
    dependents.get(e.fromNodeId)!.push(e.toNodeId);
  }
  const signatures = new Map<string, string>();
  const dirty = new Set<string>();
  const waiting = new Map<string, number>();
  const order: LogicBuilderNode[] = [];
  for (const n of graph.nodes) {
    const links = inputs.get(n.id)!;
    const key = n.kind === 'model' ? [n.modelId, n.args, n.extract ?? null] : n.kind === 'logic' ? n.op : n.value;
    const signature = canonicalJson([n.kind, key, links.map(e => [e.toSlot, e.fromNodeId]).sort()]);
    signatures.set(n.id, signature);
    const prior = previous?.entries.get(n.id);
    if (!prior?.value || prior.signature !== signature) dirty.add(n.id);
    waiting.set(n.id, links.length);
    if (links.length === 0) order.push(n);
  }
  for (const n of order) {
    for (const next of dependents.get(n.id)!) {
      if (dirty.has(n.id)) dirty.add(next);
      const left = waiting.get(next)! - 1;
      waiting.set(next, left);
      if (left === 0) order.push(byId.get(next)!);
    }
  }
  if (order.length !== graph.nodes.length) throw new Error('逻辑图存在回路。');
  return { order, dirty, inputs, signatures };
}

/** The host only schedules. Lean evaluates every dirty badge, using already checked input values as literals. */
export async function evaluateBuilder(graph: LogicBuilderGraph, runtime: Runtime, signal: AbortSignal,
  last?: BuilderCache): Promise<BuilderResult> {
  signal.throwIfAborted();
  const { bridge, logicEval, version } = runtime;
  const previous = version && last?.version === version && last.bridge === bridge && last.logicEval === logicEval ? last : undefined;
  const { order, dirty, inputs, signatures } = plan(graph, previous);
  const entries = new Map<string, Entry>();
  const raw = new Map<string, JsonValue>();
  const stats = { models: 0, formulas: 0, reused: 0 };
  const runByNodeId: BuilderResult['runByNodeId'] = {};
  const leanValueByNodeId: Record<string, JsonValue> = {};
  const nodeErrById: Record<string, string> = {};
  const shape = new Map<string, { size: number; depth: number }>();

  let stepped = 0;
  for (const node of order) {
    // Leave a scheduling point even when the WASM instance is hot and all promises resolve immediately.
    if (++stepped % 24 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    signal.throwIfAborted();
    const id = node.id;
    const signature = signatures.get(id)!;
    const edges = inputs.get(id)!;
    let size = 1, depth = 0;
    const dependencies: LogicBuilderNode[] = [];
    let blocked = '';
    for (const edge of edges) {
      const source = edge.fromNodeId;
      const child = shape.get(source)!;
      size = Math.min(4097, size + child.size);
      depth = Math.max(depth, child.depth + 1);
      const value = entries.get(source)?.value;
      if (value) dependencies.push({ id: source, kind: 'const', value });
      else blocked = `输入「${source}」未得出有效结果。`;
    }
    shape.set(id, { size, depth });
    try {
      if (blocked) throw new Error(blocked);
      if (size > 4096 || depth > 64) throw new Error('公式展开超过 4096 项或 64 层。');
      const results: Record<string, JsonValue> = {};
      if (node.kind === 'model') {
        const key = rawKey(node);
        let result = raw.has(key) ? raw.get(key) : previous?.raw.get(key);
        if (result === undefined) {
          stats.models++;
          const run = await bridge.run(node.modelId, node.args);
          signal.throwIfAborted();
          if (run.status !== 'ok' || run.result === undefined) throw new Error(run.message || '模型未得出结果。');
          result = run.result;
        }
        raw.set(key, result);
        runByNodeId[id] = { status: 'ok', result };
        results[id] = result;
      }
      if (!dirty.has(id)) {
        const prior = previous!.entries.get(id)!;
        entries.set(id, prior);
        leanValueByNodeId[id] = prior.value!;
        stats.reused++;
        continue;
      }
      const ast = graphToLogicAst({ version: 1, nodes: [node, ...dependencies], edges, rootNodeId: id });
      if (!ast.ok) throw new Error(ast.error);
      stats.formulas++;
      const value = await logicEval(ast.ast, results);
      signal.throwIfAborted();
      if (!isTri(value)) throw new Error('Lean 没有返回合法的三值结果。');
      entries.set(id, { signature, value });
      leanValueByNodeId[id] = value;
    } catch (cause) {
      signal.throwIfAborted();
      const error = cause instanceof Error ? cause.message : String(cause);
      if (node.kind === 'model' && !runByNodeId[id]) runByNodeId[id] = { status: 'error', message: error };
      nodeErrById[id] = error;
      entries.set(id, { signature, error });
    }
  }
  const root = entries.get(graph.rootNodeId);
  return { cache: { ...runtime, entries, raw }, runByNodeId, leanValueByNodeId, nodeErrById, stats,
    rootConclusion: root?.value ?? null, rootError: root ? root.error ?? '' : '请先选择有效的根结论。' };
}
