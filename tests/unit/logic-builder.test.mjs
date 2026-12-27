import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canConnectEdge, connectEdge, computeTopologicalLayout, graphToLogicAst,
  removeNode, validateBuilderGraphDoc,
} from '../../lib/logic-builder/graph.ts';
import { LOGIC_PRESETS } from '../../lib/logic-builder/presets.ts';
import { buildBuilderReviewMarkdown } from '../../lib/logic-builder/review.ts';
import { getNodeBridge, getNodeLogicEval } from '../../cli/node-runtime.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const clone = (v) => JSON.parse(JSON.stringify(v));

test('图转 evalLogic AST：var/lit/and/or/not/implies 与 extract 精确对齐，不内联私有 DSL', () => {
  let g = {
    version: 1, rootNodeId: 'op',
    nodes: [
      { id: 'm', kind: 'model', modelId: 'M.x', args: [1], extract: { field: 'violated' } },
      { id: 'c', kind: 'const', value: 'negated' },
      { id: 'op', kind: 'logic', op: 'not' },
    ],
    edges: [{ id: 'e1', fromNodeId: 'm', toNodeId: 'op', toSlot: 'arg' }],
  };
  const r1 = graphToLogicAst(g);
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.ast, { op: 'not', arg: { op: 'var', id: 'm', extract: { field: 'violated' } } });

  // c 未接入 not，单 root 指定为 c 时输出 lit
  const rc = graphToLogicAst(g, 'c');
  assert.deepEqual(rc.ast, { op: 'lit', value: 'negated' });

  // 加 implies 组合 m 与 c
  const rAdd = connectEdge(g, { id: 'e-imp', fromNodeId: 'c', toNodeId: 'op', toSlot: 'x' });
  assert.equal(rAdd.ok, false, 'not 节点拒绝 arg 以外端口');

  g = {
    version: 1, rootNodeId: 'imp',
    nodes: [
      { id: 'a', kind: 'const', value: 'established' },
      { id: 'b', kind: 'const', value: 'undetermined' },
      { id: 'imp', kind: 'logic', op: 'implies' },
    ],
    edges: [],
  };
  assert.equal(graphToLogicAst(g).ok, false, '蕴含缺前件/后件时报错不瞎算');
  g = connectEdge(g, { id: 'e1', fromNodeId: 'a', toNodeId: 'imp', toSlot: 'a' }).graph;
  g = connectEdge(g, { id: 'e2', fromNodeId: 'b', toNodeId: 'imp', toSlot: 'b' }).graph;
  assert.deepEqual(graphToLogicAst(g).ast, { op: 'implies', a: { op: 'lit', value: 'established' }, b: { op: 'lit', value: 'undetermined' } });
});

test('防环与端口约束：自连、成环、重复占槽、非逻辑目标、空 and/or 均被拒绝', () => {
  const g0 = {
    version: 1, rootNodeId: 'and',
    nodes: [
      { id: 'm1', kind: 'model', modelId: 'M1', args: [] },
      { id: 'm2', kind: 'model', modelId: 'M2', args: [] },
      { id: 'n1', kind: 'logic', op: 'not' },
      { id: 'and', kind: 'logic', op: 'and' },
    ],
    edges: [],
  };
  assert.equal(canConnectEdge(g0, { fromNodeId: 'and', toNodeId: 'and', toSlot: 'args' }).ok, false, '自连拒绝');
  assert.equal(canConnectEdge(g0, { fromNodeId: 'm1', toNodeId: 'm2', toSlot: 'args' }).ok, false, '模型节点不接受逻辑连线');

  const g = connectEdge(g0, { id: 'e1', fromNodeId: 'and', toNodeId: 'n1', toSlot: 'arg' }).graph;
  const cyc = canConnectEdge(g, { fromNodeId: 'n1', toNodeId: 'and', toSlot: 'args' });
  assert.equal(cyc.ok, false);
  assert.match(cyc.reason, /回路|环/);

  // 非（not）重复占槽拒绝
  const occ = connectEdge(g, { id: 'e2', fromNodeId: 'm1', toNodeId: 'n1', toSlot: 'arg' });
  assert.equal(occ.ok, false);

  // 空 and 不给公式（防默认恒真误导）
  assert.equal(graphToLogicAst(g0, 'and').ok, false);

  // 拓扑布局保证依赖节点列层号严格小于下游节点
  let g2 = connectEdge(g0, { id: 'a1', fromNodeId: 'm1', toNodeId: 'and', toSlot: 'args' }).graph;
  g2 = connectEdge(g2, { id: 'a2', fromNodeId: 'and', toNodeId: 'n1', toSlot: 'arg' }).graph;
  const lay = computeTopologicalLayout(g2.nodes, g2.edges).positions;
  assert.ok(lay.m1.layer < lay.and.layer);
  assert.ok(lay.and.layer < lay.n1.layer);

  // 删除根节点自动切换合法 rootNodeId
  const removed = removeNode(g2, 'n1');
  assert.notEqual(removed.rootNodeId, 'n1');
});

test('画布 JSON 导入校验：version/坏 JSON/环/坏槽位拒绝，合法 roundtrip 通过', () => {
  const g = clone(LOGIC_PRESETS[1].graph);
  const ok = validateBuilderGraphDoc(JSON.parse(JSON.stringify(g)));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.graph, g);

  assert.equal(validateBuilderGraphDoc({ ...g, version: 2 }).ok, false);
  assert.equal(validateBuilderGraphDoc('not object').ok, false);
  const badEdge = clone(g);
  badEdge.edges.push({ id: 'cyc', fromNodeId: 'op-imp', toNodeId: 'm-sign', toSlot: 'args' }); // 目标为模型节点非法
  assert.equal(validateBuilderGraphDoc(badEdge).ok, false);
  const badRoot = clone(g);
  badRoot.rootNodeId = 'missing';
  assert.equal(validateBuilderGraphDoc(badRoot).ok, false);
});

test('预置组合与自定义图在真实 WASM 模型 + Lean evalLogic 上求值正确（TS 不算真值）', async () => {
  const bridge = await getNodeBridge('wasm', ROOT);
  const logicEval = getNodeLogicEval('wasm', ROOT);

  const evalGraphWithLean = async (g) => {
    const results = {};
    for (const n of g.nodes) {
      if (n.kind === 'model') {
        const spec = await bridge.getModelSpec(n.modelId);
        assert.equal(spec.supported, true, `预置模型必须可算：${n.modelId}`);
        const r = await bridge.run(n.modelId, n.args);
        assert.equal(r.status, 'ok', `预置模型实算失败：${r.message || ''}`);
        results[n.id] = r.result;
      }
    }
    const astRes = graphToLogicAst(g, g.rootNodeId);
    assert.equal(astRes.ok, true, astRes.error);
    return logicEval(astRes.ast, results);
  };

  // 预置 1：and(const established, publicationBar(['negated'])=established) => established；开关改 negated => negated
  const p1 = clone(LOGIC_PRESETS[0].graph);
  assert.equal(await evalGraphWithLean(p1), 'established');
  p1.nodes.find((n) => n.id === 'c-confirm').value = 'negated';
  assert.equal(await evalGraphWithLean(p1), 'negated');
  // 改模型参数也翻转：publicationBar(['established']) 实算为 negated
  const p1b = clone(LOGIC_PRESETS[0].graph);
  p1b.nodes.find((n) => n.id === 'm-pub').args = ['established'];
  assert.equal(await evalGraphWithLean(p1b), 'negated');

  // 预置 2：implies(officerMark=[negated,established]=>established, publicationBar(['negated'])=>established) => established
  const p2 = clone(LOGIC_PRESETS[1].graph);
  assert.equal(await evalGraphWithLean(p2), 'established');
  p2.nodes.find((n) => n.id === 'm-pub2').args = ['established'];
  assert.equal(await evalGraphWithLean(p2), 'negated', '蕴含前件成立、后件改为不成立后由 Lean 求值为 negated');

  // Markdown 审阅单导出包含出处、实算输出、总结论与非自证 pass 声明
  const md = buildBuilderReviewMarkdown({
    graph: LOGIC_PRESETS[1].graph,
    specsById: {},
    runByNodeId: { 'm-sign': { status: 'ok', result: 'established' }, 'm-pub2': { status: 'ok', result: 'established' } },
    leanValueByNodeId: { 'm-sign': 'established', 'm-pub2': 'established', 'op-imp': 'established' },
    rootNodeId: 'op-imp',
    rootConclusion: 'established',
    upstreamCommit: 'testcommit',
  });
  assert.ok(md.includes('op-imp') && md.includes('established') && md.includes('不冒充论据包自证'));
});
