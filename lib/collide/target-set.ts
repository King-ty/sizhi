import type { ModelSpec } from '../bridge/types.ts';
import { defaultExtractForSpec, type ModelInputMapping, type ResultExtract } from './mapping.ts';
import { modelTarget, validTarget, type ModelTarget } from './model-target.ts';
import { graphToLogicAst, validateBuilderGraphDoc, type LogicBuilderGraph, type LogicBuilderNode } from '../logic-builder/graph.ts';

export interface CollisionNode {
  id: string;
  target: ModelTarget;
  mapping: ModelInputMapping;
}

/** Formula model slots refer to CollisionNode.id. Only the mapping owns arguments and conversion. */
export type Formula = Pick<LogicBuilderGraph, 'rootNodeId' | 'edges'> & {
  nodes: Exclude<LogicBuilderNode, { kind: 'model' }>[];
};

export interface TargetSet {
  version: 1;
  mode: 'single' | 'separate' | 'combined';
  models: CollisionNode[];
  formula?: Formula;
}

export function asGraph(set: TargetSet): LogicBuilderGraph {
  return {
    version: 1,
    rootNodeId: set.formula?.rootNodeId ?? set.models[0]?.id,
    nodes: [...set.models.map(n => ({ id: n.id, kind: 'model' as const, modelId: n.target.modelId, args: [] })),
      ...set.formula?.nodes ?? []],
    edges: set.formula?.edges ?? [],
  };
}

export function formulaFor(set: TargetSet) {
  if (!set.formula) throw new Error('请明确选择组合关系，或载入逻辑搭建器的图。');
  const checked = validateBuilderGraphDoc(asGraph(set));
  if (!checked.ok) throw new Error(checked.error);
  const graph = checked.graph;
  const result = graphToLogicAst(graph);
  if (!result.ok) throw new Error(result.error);
  const active = new Set([graph.rootNodeId]);
  for (const id of active) for (const e of graph.edges) if (e.toNodeId === id) active.add(e.fromNodeId);
  const unused = graph.nodes.filter(n => !active.has(n.id));
  if (unused.length) throw new Error(`有节点未连接到根结论，请先核对 ${unused.map(n => n.id).join('、')}。`);
  return result.ast;
}

export function joinTargets(models: CollisionNode[], op: 'and' | 'or'): Formula {
  let id = 'root';
  while (models.some(n => n.id === id)) id += '-group';
  return {
    rootNodeId: id, nodes: [{ id, kind: 'logic', op }],
    edges: models.map((n, i) => ({ id: `input-${i + 1}`, fromNodeId: n.id, toNodeId: id, toSlot: 'args' })),
  };
}

export async function targetsFromGraph(input: unknown, getSpec: (id: string) => Promise<ModelSpec>, commit: string): Promise<TargetSet> {
  const checked = validateBuilderGraphDoc(input);
  if (!checked.ok) throw new Error(checked.error);
  const { nodes, edges, rootNodeId } = checked.graph;
  const models: CollisionNode[] = [];
  const formula: Formula = { nodes: [], edges, rootNodeId };
  for (const node of nodes) {
    if (node.kind !== 'model') { formula.nodes.push(node); continue; }
    const spec = await getSpec(node.modelId);
    if (spec.id !== node.modelId || node.args.length !== spec.params.length) throw new Error(`请核对 ${node.id} 的模型和参数个数。`);
    const resultExtract: ResultExtract = node.extract?.field !== undefined ? { kind: 'field', field: node.extract.field }
      : node.extract?.index !== undefined ? { kind: 'index', index: node.extract.index } : defaultExtractForSpec(spec);
    models.push({ id: node.id, target: modelTarget(spec, commit), mapping: {
      modelId: spec.id, resultExtract,
      bindings: node.args.map((constValue, argIndex) => ({ argIndex, source: 'const', constValue })),
    } });
  }
  if (!models.length) throw new Error('逻辑图至少需要一个上游模型节点。');
  const set: TargetSet = { version: 1, mode: 'combined', models, formula };
  formulaFor(set);
  return set;
}

export function readableMapping(value: ModelInputMapping) {
  return value && typeof value.modelId === 'string' && Array.isArray(value.bindings)
    && value.bindings.every(b => b && Number.isSafeInteger(b.argIndex) && ['var', 'const'].includes(b.source)
      && (b.varId === undefined || typeof b.varId === 'string')
      && (b.fieldPath === undefined || (Array.isArray(b.fieldPath) && b.fieldPath.every(k => typeof k === 'string'))))
    && readableConversion(value.resultExtract);
}

export function parseTargetSet(raw: unknown): TargetSet {
  const set = raw as TargetSet;
  if (!set || set.version !== 1 || !['single', 'separate', 'combined'].includes(set.mode)
    || !Array.isArray(set.models) || !set.models.length || set.models.length > 512
    || set.models.some(n => !n || !validTarget(n.target) || !readableMapping(n.mapping)
      || n.target.modelId !== n.mapping.modelId || !n.target.modelId)
    || (set.formula !== undefined && (!set.formula || typeof set.formula.rootNodeId !== 'string' || !Array.isArray(set.formula.nodes) || !Array.isArray(set.formula.edges)
      || set.formula.nodes.some(n => !n || !['const', 'logic'].includes(n.kind))))) {
    throw new Error('多模型工作区的节点、模型信息、映射或公式无效。');
  }
  const checked = validateBuilderGraphDoc(asGraph(set));
  if (!checked.ok) throw new Error(checked.error);
  if (set.formula) formulaFor(set);
  return set;
}

function readableConversion(value: ResultExtract, depth = 0): boolean {
  if (!value || depth > 24) return false;
  switch (value.kind) {
    case 'and': case 'or': return Array.isArray(value.args) && value.args.every(x => readableConversion(x, depth + 1));
    case 'not': return readableConversion(value.arg, depth + 1);
    case 'path': case 'compare':
      return Array.isArray(value.path) && value.path.every(k => typeof k === 'string' || Number.isSafeInteger(k))
        && (value.kind !== 'compare' || (typeof value.varId === 'string' && typeof value.op === 'string' && typeof value.unit === 'string'));
    case 'field': return typeof value.field === 'string';
    case 'index': return Number.isSafeInteger(value.index);
    case 'direct': case 'unset': return true;
    default: return false;
  }
}
