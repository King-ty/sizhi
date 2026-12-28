import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { JsonValue, ModelBridge, ModelSpec, ModelSummary } from '../../lib/bridge/types.ts';
import type { LogicEvalFn } from '../../lib/bridge/logic-eval.ts';
import { defaultArgForParam } from '../../lib/bridge/param-defaults.ts';
import { triToZhLabel } from '../../lib/selfcheck/review-export.ts';
import {
  LOGIC_OPS, computeTopologicalLayout, connectEdge, findNode, graphToLogicAst,
  incomingEdges, logicOpLabel, nodeInputSlots, nodeTitle, removeEdge, removeNode, validateBuilderGraphDoc,
} from '../../lib/logic-builder/graph.ts';
import type { LogicBuilderGraph, LogicBuilderNode, LogicOpKind, TriConstValue } from '../../lib/logic-builder/graph.ts';
import { LOGIC_PRESETS } from '../../lib/logic-builder/presets.ts';
import { buildBuilderReviewMarkdown } from '../../lib/logic-builder/review.ts';
import { ParamValueInput } from './ParamValueInput.tsx';
import { downloadTextFile } from './ReportPage.tsx';

interface Props {
  bridge: ModelBridge;
  logicEval: LogicEvalFn;
}

interface ModelRunState {
  status: 'ok' | 'error' | 'not-run';
  result?: JsonValue;
  message?: string;
}

function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function fmtJson(v: JsonValue | undefined): string {
  return v === undefined ? '—' : JSON.stringify(v);
}

function defaultSlotForTarget(node: LogicBuilderNode | undefined, graph: LogicBuilderGraph): string {
  if (!node || node.kind !== 'logic') return 'args';
  if (node.op === 'not') return 'arg';
  if (node.op === 'implies') {
    const hasA = graph.edges.some((e) => e.toNodeId === node.id && e.toSlot === 'a');
    return hasA ? 'b' : 'a';
  }
  return 'args';
}

export function LogicBuilderPage({ bridge, logicEval }: Props) {
  const [graph, setGraph] = useState<LogicBuilderGraph>(() => deepClone(LOGIC_PRESETS[0].graph));
  const [specsById, setSpecsById] = useState<Record<string, ModelSpec | undefined>>({});
  const [runByNodeId, setRunByNodeId] = useState<Record<string, ModelRunState>>({});
  const [leanValueByNodeId, setLeanValueByNodeId] = useState<Record<string, JsonValue>>({});
  const [nodeErrById, setNodeErrById] = useState<Record<string, string>>({});
  const [rootConclusion, setRootConclusion] = useState<JsonValue | null>(null);
  const [rootError, setRootError] = useState('');
  const [evaluating, setEvaluating] = useState(false);
  const [upstreamCommit, setUpstreamCommit] = useState('');

  const [connectFrom, setConnectFrom] = useState('');
  const [connectTo, setConnectTo] = useState('');
  const [connectSlot, setConnectSlot] = useState('');
  const [connectError, setConnectError] = useState('');
  const [pendingFromId, setPendingFromId] = useState('');

  const [pickerAttempt, setPickerAttempt] = useState(0);
  const [pickerFailed, setPickerFailed] = useState(false);
  const [pickerSearch, setPickerSearch] = useState('');
  const [pickerList, setPickerList] = useState<ModelSummary[]>([]);
  const [selectedPickerId, setSelectedPickerId] = useState('');

  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState('');
  const [importOkMsg, setImportOkMsg] = useState('');
  const [copyHint, setCopyHint] = useState('');
  const [reviewMdOpen, setReviewMdOpen] = useState(true);

  const seqRef = useRef(0);
  const specCacheRef = useRef(new Map<string, ModelSpec>());
  const idCounterRef = useRef(100);

  const nextId = (prefix: string): string => {
    let n = idCounterRef.current;
    let candidate = `${prefix}-${n}`;
    while (graph.nodes.some((x) => x.id === candidate) || graph.edges.some((e) => e.id === candidate)) {
      n += 1;
      candidate = `${prefix}-${n}`;
    }
    idCounterRef.current = n + 1;
    return candidate;
  };

  useEffect(() => {
    let cancelled = false;
    const b = bridge as unknown as { getUpstreamCommit?: () => Promise<string> };
    if (typeof b.getUpstreamCommit === 'function') {
      b.getUpstreamCommit().then((c) => { if (!cancelled) setUpstreamCommit(c); }).catch(() => {});
    }
    return () => { cancelled = true; };
  }, [bridge, pickerAttempt]);

  useEffect(() => {
    let cancelled = false;
    setPickerFailed(false);
    bridge.listModels({ text: pickerSearch.trim() || undefined })
      .then((list) => {
        if (cancelled) return;
        const slice = list.slice(0, 40);
        setPickerList(slice);
        setSelectedPickerId((prev) => (prev && slice.some((m) => m.id === prev) ? prev : (slice[0]?.id || '')));
      })
      .catch(() => { if (!cancelled) setPickerFailed(true); });
    return () => { cancelled = true; };
  }, [bridge, pickerSearch, pickerAttempt]);

  useLayoutEffect(() => {
    let cancelled = false;
    const runSeq = ++seqRef.current;
    setRootConclusion(null);
    setRootError('');
    setRunByNodeId({});
    setLeanValueByNodeId({});
    setNodeErrById({});
    setCopyHint('');
    setEvaluating(true);

    const runAll = async () => {
      const nextSpecs: Record<string, ModelSpec | undefined> = {};
      const nextRuns: Record<string, ModelRunState> = {};
      const resultsMap: Record<string, JsonValue> = {};

      for (const n of graph.nodes) {
        if (n.kind !== 'model') continue;
        if (!nextSpecs[n.modelId]) {
          const cached = specCacheRef.current.get(n.modelId);
          if (cached) nextSpecs[n.modelId] = cached;
          else {
            try {
              const s = await bridge.getModelSpec(n.modelId);
              specCacheRef.current.set(n.modelId, s);
              nextSpecs[n.modelId] = s;
            } catch {
              nextSpecs[n.modelId] = undefined;
            }
          }
        }
        try {
          const r = await bridge.run(n.modelId, n.args);
          nextRuns[n.id] = r.status === 'ok' && r.result !== undefined
            ? { status: 'ok', result: r.result }
            : { status: 'error', message: r.message || '模型运行返回非成功状态' };
          if (r.status === 'ok' && r.result !== undefined) resultsMap[n.id] = r.result;
        } catch (e) {
          nextRuns[n.id] = { status: 'error', message: e instanceof Error ? e.message : String(e) };
        }
      }

      const nextLean: Record<string, JsonValue> = {};
      const nextErr: Record<string, string> = {};
      for (const n of graph.nodes) {
        if (n.kind === 'model' && nextRuns[n.id]?.status !== 'ok') {
          nextErr[n.id] = nextRuns[n.id]?.message || '模型未得出结果';
          continue;
        }
        const sub = graphToLogicAst(graph, n.id);
        if (!sub.ok) {
          nextErr[n.id] = sub.error;
          continue;
        }
        try {
          const v = await logicEval(sub.ast, resultsMap);
          nextLean[n.id] = v;
        } catch (e) {
          nextErr[n.id] = e instanceof Error ? e.message : String(e);
        }
      }

      const rootAstRes = graphToLogicAst(graph, graph.rootNodeId);
      let nextRoot: JsonValue | null = null;
      let nextRootErr = '';
      if (!rootAstRes.ok) {
        nextRootErr = rootAstRes.error;
      } else {
        try {
          nextRoot = await logicEval(rootAstRes.ast, resultsMap);
        } catch (e) {
          nextRootErr = e instanceof Error ? e.message : String(e);
        }
      }

      if (cancelled || runSeq !== seqRef.current) return;
      setSpecsById(nextSpecs);
      setRunByNodeId(nextRuns);
      setLeanValueByNodeId(nextLean);
      setNodeErrById(nextErr);
      setRootConclusion(nextRoot);
      setRootError(nextRootErr);
      setEvaluating(false);
    };

    runAll().catch((e) => {
      if (cancelled || runSeq !== seqRef.current) return;
      setRootError(e instanceof Error ? e.message : String(e));
      setEvaluating(false);
    });

    return () => { cancelled = true; };
  }, [graph, bridge, logicEval]);

  useEffect(() => {
    if (!graph.nodes.some((n) => n.id === connectFrom)) setConnectFrom(graph.nodes[0]?.id || '');
    if (!graph.nodes.some((n) => n.id === connectTo)) setConnectTo(graph.nodes[0]?.id || '');
  }, [graph, connectFrom, connectTo]);

  const targetForConnect = findNode(graph, connectTo);
  const availableSlots = targetForConnect ? nodeInputSlots(targetForConnect) : ['args'];
  const effectiveSlot = availableSlots.includes(connectSlot) ? connectSlot : (availableSlots[0] || 'args');

  const layout = useMemo(() => computeTopologicalLayout(graph.nodes, graph.edges, 380, 450).positions, [graph.nodes, graph.edges]);
  const maxX = Math.max(600, ...Object.values(layout).map((p) => p.x + 380));
  const maxY = Math.max(300, ...Object.values(layout).map((p) => p.y + 470));

  const rootAstRes = useMemo(() => graphToLogicAst(graph, graph.rootNodeId), [graph]);
  const rootAstText = useMemo(() => (rootAstRes.ok ? JSON.stringify(rootAstRes.ast, null, 2) : `公式生成失败：${rootAstRes.error}`), [rootAstRes]);

  const reviewMd = useMemo(() => evaluating || rootError || rootConclusion === null ? '' : buildBuilderReviewMarkdown({
    graph,
    specsById,
    runByNodeId,
    leanValueByNodeId,
    rootNodeId: graph.rootNodeId,
    rootConclusion,
    rootError,
    upstreamCommit,
  }), [evaluating, graph, specsById, runByNodeId, leanValueByNodeId, rootConclusion, rootError, upstreamCommit]);

  const applyGraph = (g: LogicBuilderGraph) => {
    setGraph(g);
    setConnectError('');
  };

  const doConnect = (fromId: string, toId: string, slot: string, edgeId?: string) => {
    const id = edgeId || nextId('e');
    const res = connectEdge(graph, { id, fromNodeId: fromId, toNodeId: toId, toSlot: slot });
    if (!res.ok) {
      setConnectError(res.reason);
      return false;
    }
    setConnectError('');
    setGraph(res.graph);
    return true;
  };

  const addModelNode = async () => {
    const modelId = selectedPickerId || pickerList[0]?.id;
    if (!modelId) return;
    let spec = specCacheRef.current.get(modelId);
    if (!spec) {
      try {
        spec = await bridge.getModelSpec(modelId);
        specCacheRef.current.set(modelId, spec);
      } catch { spec = undefined; }
    }
    const args = spec ? spec.params.map((p) => defaultArgForParam(p)) : [];
    const id = nextId('m');
    const nextNodes: LogicBuilderNode[] = [...graph.nodes, { id, kind: 'model', modelId, args }];
    setGraph({ ...graph, nodes: nextNodes, rootNodeId: graph.rootNodeId || id });
  };

  const addConstNode = () => {
    const id = nextId('c');
    const nextNodes: LogicBuilderNode[] = [...graph.nodes, { id, kind: 'const', value: 'established' }];
    setGraph({ ...graph, nodes: nextNodes, rootNodeId: graph.rootNodeId || id });
  };

  const addLogicNode = (op: LogicOpKind) => {
    const id = nextId(`op-${op}`);
    const nextNodes: LogicBuilderNode[] = [...graph.nodes, { id, kind: 'logic', op }];
    setGraph({ ...graph, nodes: nextNodes, rootNodeId: graph.rootNodeId || id });
  };

  const badgeText = (n: LogicBuilderNode): { text: string; val: string } => {
    if (n.kind === 'model' && runByNodeId[n.id]?.status === 'error') {
      return { text: '模型运行失败', val: 'error' };
    }
    const v = leanValueByNodeId[n.id];
    if (typeof v === 'string' && (v === 'established' || v === 'negated' || v === 'undetermined')) {
      return { text: triToZhLabel(v), val: v };
    }
    if (nodeErrById[n.id]) return { text: '未得出（查看下方提示）', val: 'error' };
    return { text: evaluating ? '计算中…' : '未连接完整', val: '' };
  };

  const posOf = (id: string) => layout[id] || { x: 20, y: 20, layer: 0 };
  const edgeAnchor = (fromId: string, toId: string) => {
    const a = posOf(fromId);
    const b = posOf(toId);
    return { x1: a.x + 320, y1: a.y + 24, x2: b.x, y2: b.y + 24 };
  };

  return (
    <div className="panel" data-testid="builder-page">
      <div className="row-between">
        <h2>可视化逻辑搭建器</h2>
        <span className="tag tag-ok" data-testid="builder-engine-tag">WASM 原版模型 + 纯 Lean evalLogic</span>
      </div>
      <p className="muted small">
        把上游原版模型组合成三值逻辑图：模型值由浏览器内 WASM 原版 Lean 模型真算，逻辑公式与每个节点的三值角标全部交给纯 Lean <code>evalLogic</code> 计算（页面脚本不自行算与/或/非/蕴含真值）。支持且、或、非、蕴含「如果 A 则 B」；自动拦截回路。本页是组合试算，不替代论据包四关自证。
      </p>

      <div className="toolbar no-print" data-testid="builder-presets-bar">
        {LOGIC_PRESETS.map((p, i) => (
          <button
            key={p.key}
            type="button"
            className="btn-small"
            data-testid={`builder-load-preset-${i}`}
            data-preset-key={p.key}
            title={p.description}
            onClick={() => {
              applyGraph(deepClone(p.graph));
              setImportError('');
              setImportOkMsg('');
              setPendingFromId('');
            }}
          >
            加载{p.title.split('：')[0]}（{p.title.split('：')[1] || p.title}）
          </button>
        ))}
      </div>

      <div className="logic-presets-desc small muted">
        {LOGIC_PRESETS.map((p) => <div key={p.key} data-testid={`builder-preset-desc-${p.key}`}><strong>{p.title}：</strong>{p.description}</div>)}
      </div>

      <div className="toolbar no-print builder-toolbar-block">
        <label className="small">添加模型节点：</label>
        <input type="search" placeholder="搜索法名/条号/模型名" data-testid="builder-model-search" value={pickerSearch} onChange={(e) => setPickerSearch(e.target.value)} style={{ width: 200 }} />
        {pickerFailed && <p role="alert">模型目录读取失败。<button type="button" className="btn" onClick={() => setPickerAttempt(n => n + 1)}>重新加载目录</button></p>}
        <select data-testid="builder-model-picker" value={selectedPickerId} onChange={(e) => setSelectedPickerId(e.target.value)} style={{ maxWidth: 320 }}>
          {pickerList.map((m) => <option key={m.id} value={m.id}>{m.lawTitle || m.lawId} 第{m.article}条 · {m.id.split('.').pop()}</option>)}
        </select>
        <button type="button" className="btn-small" data-testid="builder-add-model" onClick={addModelNode} disabled={!selectedPickerId && pickerList.length === 0}>+ 模型节点</button>
        <button type="button" className="btn-small" data-testid="builder-add-const" onClick={addConstNode}>+ 常量节点</button>
        {LOGIC_OPS.map((o) => (
          <button key={o.op} type="button" className="btn-small" data-testid={`builder-add-op-${o.op}`} onClick={() => addLogicNode(o.op)}>+ {o.label}</button>
        ))}
      </div>

      <div className="logic-connect-bar no-print" data-testid="builder-connect-bar">
        <strong className="small">连线：</strong>
        <select data-testid="builder-connect-from" value={connectFrom} onChange={(e) => setConnectFrom(e.target.value)}>
          {graph.nodes.map((n) => <option key={n.id} value={n.id}>{nodeTitle(n)} [{n.id}]</option>)}
        </select>
        <span>→</span>
        <select data-testid="builder-connect-to" value={connectTo} onChange={(e) => { setConnectTo(e.target.value); setConnectSlot(''); }}>
          {graph.nodes.map((n) => <option key={n.id} value={n.id}>{nodeTitle(n)} [{n.id}]</option>)}
        </select>
        <select data-testid="builder-connect-slot" value={effectiveSlot} onChange={(e) => setConnectSlot(e.target.value)}>
          {availableSlots.map((s) => <option key={s} value={s}>{s === 'a' ? '前件 A' : s === 'b' ? '后件 B' : s === 'arg' ? '输入 arg' : '输入项 args'}</option>)}
        </select>
        <button type="button" className="btn-small btn-primary" data-testid="builder-connect-btn" onClick={() => doConnect(connectFrom, connectTo, effectiveSlot)}>连接</button>
        {pendingFromId && (
          <span className="small" data-testid="builder-pending-from">
            已选起点 [{pendingFromId}]，点击目标节点「连到此处」完成连线
            <button type="button" className="btn-link small" onClick={() => setPendingFromId('')}>取消</button>
          </span>
        )}
      </div>
      {connectError && <div className="error-text" data-testid="builder-connect-error">{connectError}</div>}

      <div className="toolbar no-print" style={{ marginTop: 10 }}>
        <label className="small" htmlFor="builder-root-select">根结论节点：</label>
        <select
          id="builder-root-select"
          data-testid="builder-root-select"
          value={graph.rootNodeId}
          onChange={(e) => setGraph({ ...graph, rootNodeId: e.target.value })}
        >
          {graph.nodes.map((n) => <option key={n.id} value={n.id}>{nodeTitle(n)} [{n.id}]</option>)}
        </select>
        <button type="button" className="btn-small" data-testid="builder-auto-layout" onClick={() => setGraph({ ...graph })}>刷新视图</button>
      </div>

      <div className="builder-canvas-scroll" data-testid="builder-canvas">
        <div className="builder-canvas-inner" style={{ position: 'relative', width: maxX, height: maxY }}>
          <svg width={maxX} height={maxY} style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }} aria-hidden="true">
            {graph.edges.map((e) => {
              const a = edgeAnchor(e.fromNodeId, e.toNodeId);
              const mx = (a.x1 + a.x2) / 2;
              return (
                <g key={e.id} data-testid={`builder-edge-${e.id}`}>
                  <path
                    d={`M ${a.x1} ${a.y1} C ${mx} ${a.y1}, ${mx} ${a.y2}, ${a.x2} ${a.y2}`}
                    stroke="var(--accent)"
                    strokeWidth={2}
                    fill="none"
                  />
                  {e.toSlot !== 'args' && (
                    <text x={mx} y={(a.y1 + a.y2) / 2 - 4} fontSize="12" fill="var(--info)">{e.toSlot === 'a' ? 'A' : e.toSlot === 'b' ? 'B' : 'arg'}</text>
                  )}
                </g>
              );
            })}
          </svg>

          {graph.nodes.map((n) => {
            const p = posOf(n.id);
            const bd = badgeText(n);
            const spec = n.kind === 'model' ? specsById[n.modelId] : undefined;
            const run = n.kind === 'model' ? runByNodeId[n.id] : undefined;
            return (
              <div
                key={n.id}
                className={`builder-node-card ${graph.rootNodeId === n.id ? 'is-root' : ''}`}
                data-testid={`builder-node-${n.id}`}
                data-node-kind={n.kind}
                style={{ position: 'absolute', left: p.x, top: p.y, width: 320 }}
              >
                <div className="row-between">
                  <strong className="small">{nodeTitle(n)}</strong>
                  <span className={`tag ${bd.val === 'established' ? 'tag-ok' : bd.val === 'negated' ? 'tag-bad' : ''}`} data-testid={`builder-badge-${n.id}`} data-lean-value={bd.val}>
                    {bd.text}
                  </span>
                </div>
                <div className="mono tiny muted" style={{ fontSize: 11, margin: '4px 0' }}>{n.id}</div>

                {n.kind === 'const' && (
                  <select data-testid={`builder-const-${n.id}`} value={n.value} onChange={(e) => {
                    const val = e.target.value as TriConstValue;
                    setGraph({ ...graph, nodes: graph.nodes.map((x) => (x.id === n.id && x.kind === 'const' ? { ...x, value: val } : x)) });
                  }}>
                    <option value="established">成立（established）</option>
                    <option value="negated">不成立（negated）</option>
                    <option value="undetermined">未知（undetermined）</option>
                  </select>
                )}

                {n.kind === 'logic' && (
                  <div className="small muted">
                    <div>{logicOpLabel(n.op)}</div>
                    <div>输入：{incomingEdges(graph, n.id).map((e) => `${e.fromNodeId}${e.toSlot !== 'args' ? `(${e.toSlot})` : ''}`).join('、') || '尚未连接'}</div>
                  </div>
                )}

                {n.kind === 'model' && (
                  <div>
                    <div className="small">{spec ? `${spec.lawTitle || spec.lawId} 第 ${spec.article} 条` : '加载签名…'}</div>
                    <div className="mono small" style={{ wordBreak: 'break-all' }}>{n.modelId}</div>
                    <details style={{ marginTop: 6 }} open={n.id.startsWith('m-pub') || n.id.startsWith('m-sign')}>
                      <summary className="small muted no-print">参数编辑（{n.args.length} 个参数）</summary>
                      {spec ? (
                        spec.params.map((ps, idx) => (
                          <div key={idx} style={{ marginTop: 4 }} data-testid={`builder-param-row-${n.id}-${idx}`}>
                            <div className="small muted">参数 {idx + 1}（{ps.typeLabel}）</div>
                            <ParamValueInput
                              spec={ps}
                              value={n.args[idx] !== undefined ? n.args[idx] : defaultArgForParam(ps)}
                              onChange={(next) => setGraph({
                                ...graph,
                                nodes: graph.nodes.map((x) => (x.id === n.id && x.kind === 'model' ? { ...x, args: x.args.map((v, j) => (j === idx ? next : v)) } : x)),
                              })}
                              baseTestId={`builder-param-${n.id}-${idx}`}
                            />
                          </div>
                        ))
                      ) : <div className="small muted">正在加载参数 schema…</div>}
                      <ArgsJsonTextarea nodeId={n.id} args={n.args} onApply={(next) => setGraph({
                        ...graph,
                        nodes: graph.nodes.map((x) => (x.id === n.id && x.kind === 'model' ? { ...x, args: next } : x)),
                      })} />
                    </details>
                    {(spec && spec.result.kind !== 'tri' || n.extract) && (
                      <label className="small muted" style={{ display: 'block', marginTop: 4 }}>
                        三值字段提取 extract（可空，如字段名或数组下标数字）：
                        <input
                          type="text"
                          data-testid={`builder-extract-${n.id}`}
                          defaultValue={n.extract ? (n.extract.field ?? String(n.extract.index ?? '')) : ''}
                          onBlur={(e) => {
                            const t = e.target.value.trim();
                            let extract: { field?: string; index?: number } | undefined;
                            if (!t) extract = undefined;
                            else if (/^\d+$/.test(t)) extract = { index: Number(t) };
                            else extract = { field: t };
                            setGraph({ ...graph, nodes: graph.nodes.map((x) => (x.id === n.id && x.kind === 'model' ? { ...x, extract } : x)) });
                          }}
                        />
                      </label>
                    )}
                    <div className="small" data-testid={`builder-model-out-${n.id}`} style={{ marginTop: 4 }}>
                      模型实算：{run?.status === 'ok' ? fmtJson(run.result) : run?.status === 'error' ? `失败（${run.message}）` : '未运行'}
                    </div>
                      </div>
                )}
                {nodeErrById[n.id] && <div className="error-text tiny" data-testid={`builder-node-err-${n.id}`}>{nodeErrById[n.id]}</div>}

                <div className="builder-node-actions no-print" style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  <button type="button" className="btn-small" data-testid={`builder-pick-from-${n.id}`} onClick={() => { setPendingFromId(n.id); setConnectFrom(n.id); setConnectError(''); }}>从我开始连线</button>
                  <button
                    type="button"
                    className="btn-small"
                    data-testid={`builder-connect-into-${n.id}`}
                    onClick={() => {
                      const src = pendingFromId || connectFrom;
                      const ok = doConnect(src, n.id, defaultSlotForTarget(n, graph));
                      if (ok) setPendingFromId('');
                    }}
                  >连到此处</button>
                  <button type="button" className="btn-small" data-testid={`builder-set-root-${n.id}`} onClick={() => setGraph({ ...graph, rootNodeId: n.id })}>设为根结论</button>
                  <button type="button" className="btn-small" data-testid={`builder-remove-node-${n.id}`} onClick={() => applyGraph(removeNode(graph, n.id))}>删除</button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="builder-edges-panel no-print" style={{ marginTop: 10 }} data-testid="builder-edge-list">
        <div className="small muted">当前连线（{graph.edges.length} 条）：</div>
        {graph.edges.map((e) => (
          <span key={e.id} className="tag" style={{ margin: 2 }} data-testid={`builder-edge-item-${e.id}`}>
            {e.fromNodeId} → {e.toNodeId}{e.toSlot !== 'args' ? `(${e.toSlot})` : ''}
            <button type="button" className="btn-link small" data-testid={`builder-remove-edge-${e.id}`} onClick={() => applyGraph(removeEdge(graph, e.id))}>×</button>
          </span>
        ))}
      </div>

      <div className="builder-root-card" data-testid="builder-root-summary" data-status={rootError ? 'error' : (evaluating ? 'running' : 'done')} data-lean-value={typeof rootConclusion === 'string' ? rootConclusion : ''}>
        <h3 style={{ marginTop: 16 }}>
          Lean 组合求值总结论：
          <span data-testid="builder-root-value">
            {rootError ? '未得出有效结论' : (typeof rootConclusion === 'string' ? `${triToZhLabel(rootConclusion)}（${rootConclusion}）` : (evaluating ? '计算中…' : '—'))}
          </span>
        </h3>
        {rootError && <div className="error-text" data-testid="builder-root-error">{rootError}</div>}
      </div>

      <div className="builder-export-panel">
        <h4>导出与导入</h4>
        <div className="toolbar no-print">
          <button
            type="button"
            className="btn btn-primary"
            data-testid="builder-export-review-md"
            disabled={!reviewMd}
            onClick={async () => {
              const revision = seqRef.current;
              setReviewMdOpen(true);
              try {
                await navigator.clipboard.writeText(reviewMd);
                if (revision === seqRef.current) setCopyHint('已复制 Markdown 组合审阅单到剪贴板');
              } catch {
                if (revision === seqRef.current) setCopyHint('已展开下方 Markdown 全文，可手动复制');
              }
            }}
          >复制 Markdown 组合审阅单</button>
          <button type="button" className="btn" data-testid="builder-download-json" onClick={() => downloadTextFile('sizhi-logic-builder-graph.json', JSON.stringify(graph, null, 2), 'application/json')}>下载画布 JSON 文件</button>
          <span className="small muted" data-testid="builder-copy-hint">{copyHint}</span>
        </div>

        <details open={reviewMdOpen} onToggle={(e) => setReviewMdOpen(e.currentTarget.open)} style={{ marginBottom: 10 }}>
          <summary className="small muted">组合审阅单 Markdown 全文（含各模型出处、参数、实算值与 Lean 总结论）</summary>
          <textarea className="code-area" rows={12} readOnly value={reviewMd} data-testid="builder-review-md" />
        </details>

        <details style={{ marginBottom: 10 }}>
          <summary className="small muted">底层 logic AST JSON（可粘进 selfcheck logic 字段）</summary>
          <textarea className="code-area" rows={8} readOnly value={rootAstText} data-testid="builder-logic-json-text" />
          <button type="button" className="btn-small no-print" data-testid="builder-copy-logic" onClick={async () => {
            try { await navigator.clipboard.writeText(rootAstText); setCopyHint('已复制 logic JSON'); } catch { setCopyHint('请直接在文本框全选复制 logic JSON'); }
          }}>复制 logic JSON</button>
        </details>

        <div className="builder-io-grid">
          <div>
            <div className="small muted">当前画布 JSON（只读，可用于另存备份）：</div>
            <textarea className="code-area" rows={7} readOnly value={JSON.stringify(graph, null, 2)} data-testid="builder-graph-json-preview" />
          </div>
          <div>
            <div className="small muted">导入画布 JSON（粘贴后点击导入）：</div>
            <textarea className="code-area" rows={7} value={importText} onChange={(e) => setImportText(e.target.value)} placeholder='{"version":1,...}' data-testid="builder-import-json" />
            <div className="toolbar no-print">
              <button
                type="button"
                className="btn-small"
                data-testid="builder-import-btn"
                onClick={() => {
                  setImportError('');
                  setImportOkMsg('');
                  let parsed: unknown;
                  try {
                    parsed = JSON.parse(importText);
                  } catch (e) {
                    setImportError(`画布 JSON 解析失败：${e instanceof Error ? e.message : String(e)}`);
                    return;
                  }
                  const r = validateBuilderGraphDoc(parsed);
                  if (!r.ok) {
                    setImportError(r.error);
                    return;
                  }
                  applyGraph(deepClone(r.graph));
                  setImportOkMsg('画布导入成功（结构与回路校验通过）');
                }}
              >导入画布 JSON</button>
            </div>
            {importError && <div className="error-text" data-testid="builder-import-error">{importError}</div>}
            {importOkMsg && <div className="small" data-testid="builder-import-ok" style={{ color: 'var(--success)' }}>{importOkMsg}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}

function ArgsJsonTextarea({ nodeId, args, onApply }: { nodeId: string; args: JsonValue[]; onApply: (next: JsonValue[]) => void }) {
  const [err, setErr] = useState('');
  const key = JSON.stringify(args);
  return (
    <div className="no-print" style={{ marginTop: 6 }}>
      <div className="tiny muted">高级：整组 args JSON 数组</div>
      <textarea
        key={`${nodeId}-${key}`}
        className="code-area"
        rows={2}
        defaultValue={key}
        data-testid={`builder-args-json-${nodeId}`}
        onChange={(e) => {
          try {
            const v = JSON.parse(e.target.value) as unknown;
            if (!Array.isArray(v)) { setErr('须为 JSON 数组'); return; }
            setErr('');
            onApply(v as JsonValue[]);
          } catch (ex) {
            setErr(`JSON 语法错误：${ex instanceof Error ? ex.message : String(ex)}`);
          }
        }}
      />
      {err && <div className="error-text tiny">{err}</div>}
    </div>
  );
}
