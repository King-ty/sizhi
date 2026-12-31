import test from 'node:test';
import assert from 'node:assert/strict';
import { getNodeLogicEval } from '../../cli/node-runtime.mjs';
import { graphToLogicAst, removeEdge, validateBuilderGraphDoc } from '../../lib/logic-builder/graph.ts';
import { LOGIC_PRESETS } from '../../lib/logic-builder/presets.ts';
import { referenceCounts, references, isolateReference } from '../../lib/logic-builder/references.ts';

const graph = LOGIC_PRESETS.find(p => p.key === 'shared-pass').graph;
const useForFast = id => references(graph, id).find(u => u.path.includes('fast'));
async function results(g) {
  const logic = getNodeLogicEval('wasm', process.cwd());
  return Promise.all(['普通通道', '快速通道', '入场'].map(async id => {
    const result = graphToLogicAst(g, id);
    assert.ok(result.ok, result.error);
    return logic(result.ast, {});
  }));
}

test('只改快速通道保留普通通道，对全部位置修改则一同生效，保存后继续使用原图', async () => {
  const original = JSON.stringify(graph);
  assert.equal(referenceCounts(graph).get('凭证'), 2);
  assert.equal(referenceCounts(graph).get('邀请函'), 2);
  const scope = isolateReference(graph, useForFast('凭证'));
  assert.equal(scope.graph.nodes.length, graph.nodes.length + 1);
  const next = removeEdge(scope.graph, scope.inputId('invite'));
  const doc = validateBuilderGraphDoc(JSON.parse(JSON.stringify(next)));
  assert.ok(doc.ok);
  assert.deepEqual(doc.graph, next);
  assert.deepEqual(await results(doc.graph), ['established', 'negated', 'established']);
  assert.deepEqual(await results(removeEdge(graph, 'invite')), ['negated', 'negated', 'negated']);
  assert.equal(JSON.stringify(graph), original);
});

test('共享分支下的局部叶子修改只复制该路径，旁支和原始 ID 不变', async () => {
  const scope = isolateReference(graph, useForFast('邀请函'));
  assert.equal(scope.graph.nodes.length, graph.nodes.length + 2);
  const next = { ...scope.graph, nodes: scope.graph.nodes.map(n => n.id === scope.nodeId ? { ...n, value: 'negated' } : n) };
  assert.equal(next.edges.filter(e => e.fromNodeId === '会员卡').length, 2);
  assert.equal(next.nodes.filter(n => n.id.startsWith('会员卡')).length, 1);
  assert.equal(next.edges.find(e => e.id === 'normal').fromNodeId, '凭证');
  assert.deepEqual(await results(next), ['established', 'negated', 'established']);
  assert.throws(() => isolateReference(next, useForFast('邀请函')), /引用路径/);
});

test('根结论也作为输入时两处可独立修改，区分同一节点连到蕴含的两个端口', () => {
  const rootUse = { ...graph, rootNodeId: '凭证' };
  const root = references(rootUse, '凭证').find(r => !r.path.length);
  const local = isolateReference(rootUse, root);
  assert.notEqual(local.graph.rootNodeId, '凭证');
  assert.equal(local.graph.edges.find(e => e.id === 'fast').fromNodeId, '凭证');
  const imp = { version: 1, rootNodeId: 'p', nodes: [
    { id: 'v', kind: 'const', value: 'established' }, { id: 'p', kind: 'logic', op: 'implies' },
  ], edges: ['a', 'b'].map(toSlot => ({ id: toSlot, fromNodeId: 'v', toNodeId: 'p', toSlot })) };
  const modified = isolateReference(imp, references(imp, 'v')[1]);
  assert.deepEqual(modified.graph.edges.map(e => e.fromNodeId), ['v', modified.nodeId]);
  assert.ok(validateBuilderGraphDoc(modified.graph).ok);
  const self = { id: 'self', fromNodeId: 'p', toNodeId: 'p', toSlot: 'a' };
  assert.throws(() => referenceCounts({ ...imp, edges: [...imp.edges, self] }), /回路/);
  assert.equal(validateBuilderGraphDoc({ ...imp, edges: [self] }).ok, false);
  assert.equal(validateBuilderGraphDoc({ ...imp, edges: [{ ...imp.edges[0], toSlot: 'arg' }] }).ok, false);
});

test('反复引用同一子图不允许无限展开', () => {
  const g = { version: 1, rootNodeId: '0', nodes: [{ id: '0', kind: 'const', value: 'negated' }], edges: [] };
  for (let i = 1; i < 20; i++) {
    g.nodes.push({ id: String(i), kind: 'logic', op: 'implies' });
    for (const slot of ['a', 'b']) g.edges.push({ id: slot + i, fromNodeId: g.rootNodeId, toNodeId: String(i), toSlot: slot });
    g.rootNodeId = String(i);
  }
  assert.throws(() => references(g, '0'), /4096/);
  assert.match(graphToLogicAst(g).error, /4096/);
});
