import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ModelBridge, ModelSpec } from '../lib/bridge/types.ts';
import type { LogicEvalFn } from '../lib/bridge/logic-eval.ts';
import type { LogicBuilderGraph } from '../lib/logic-builder/graph.ts';
import { evaluateBuilder, type BuilderCache, type BuilderResult } from '../lib/logic-builder/incremental.ts';
import type { BuilderSession } from './useBuilderGraph.ts';

type Phase = 'invalid' | 'waiting' | 'manual' | 'running' | 'stopped' | 'error' | 'done';
type State = { phase: Phase; error?: string; result?: BuilderResult; commit?: string };
const idle: State = { phase: 'waiting' };

/** Loading controls must not wait for a model execution, especially in manual mode. */
export function useBuilderSpecs(bridge: ModelBridge, graph: LogicBuilderGraph, commit: string) {
  const ids = JSON.stringify([...new Set(graph.nodes.flatMap(n => n.kind === 'model' ? [n.modelId] : []))].sort());
  const [specs, setSpecs] = useState<Record<string, ModelSpec | undefined>>({});
  const [attempt, retry] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    let disposed = false;
    const next: Record<string, ModelSpec> = Object.create(null);
    setError('');
    void (async () => {
      for (const id of JSON.parse(ids) as string[]) {
        if (disposed) return;
        try { next[id] = await bridge.getModelSpec(id); }
        catch { if (!disposed) setError('部分模型的参数说明加载失败，无法导出完整审阅单。'); }
      }
      if (!disposed) setSpecs(next);
    })();
    return () => { disposed = true; };
  }, [bridge, ids, commit, attempt]);
  return { specsById: specs, specError: error, retrySpecs: () => retry(n => n + 1) };
}

export function useBuilderExecution(graph: LogicBuilderGraph, bridge: ModelBridge, logicEval: LogicEvalFn,
  blocked: boolean, modeRef?: BuilderSession['mode']) {
  const [manual, setManual] = useState(modeRef?.current ?? false);
  const [state, setState] = useState<State>(idle);
  const cache = useRef<BuilderCache | undefined>(undefined);
  const current = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const [attempt, request] = useState(0);
  const requested = useRef<LogicBuilderGraph | null>(null);

  useLayoutEffect(() => {
    const seq = ++seqRef.current;
    if (modeRef) modeRef.current = manual;
    const force = requested.current === graph;
    requested.current = null;
    if (blocked || (manual && !force)) {
      setState({ phase: blocked ? 'invalid' : 'manual' });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    current.current = controller;
    setState(idle);
    const run = async () => {
      setState({ phase: 'running' });
      try {
        const commit = await bridge.getUpstreamCommit?.();
        signal.throwIfAborted();
        const catalog = await bridge.getCatalogVersion?.();
        signal.throwIfAborted();
        const version = (catalog || (commit && commit !== 'unknown')) ? JSON.stringify([commit, catalog]) : '';
        const result = await evaluateBuilder(graph, { bridge, logicEval, version }, signal, cache.current);
        if (signal.aborted || seqRef.current !== seq) return;
        cache.current = result.cache;
        setState({ result, commit, phase: result.rootError ? 'error' : 'done' });
      } catch (error) {
        if (!signal.aborted && seqRef.current === seq) setState({ phase: 'error', error: String(error) });
      }
    };
    const timer = window.setTimeout(() => { if (!signal.aborted) void run(); }, force ? 0 : 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      if (current.current === controller) current.current = null;
      seqRef.current = seq + 1;
    };
  }, [graph, bridge, logicEval, blocked, manual, attempt, modeRef]);

  function stop() {
    current.current?.abort();
    ++seqRef.current;
    setState({ phase: 'stopped' });
  }
  function start() {
    if (blocked) return;
    requested.current = graph;
    request(n => n + 1);
  }

  const { result, phase } = state;
  const evaluating = phase === 'running' || phase === 'waiting';
  const pendingText = {
    invalid: '参数尚未确认，请先完成编辑', manual: '待手动计算', waiting: '等待重算', running: '计算中…',
    stopped: '已停止，请重新计算', done: '', error: '',
  }[phase];
  return {
    seqRef, phase, evaluating, pendingText, manual, setManual, start, stop,
    rootError: state.error || result?.rootError || '', commit: state.commit,
    rootConclusion: result?.rootConclusion ?? null,
    stats: result?.stats, runByNodeId: result?.runByNodeId ?? {},
    leanValueByNodeId: result?.leanValueByNodeId ?? {}, nodeErrById: result?.nodeErrById ?? {},
  };
}

export function usePendingInputs(graph: LogicBuilderGraph) {
  const [pending, setPending] = useState(new Map<string, string>());
  const [inputsKey, reset] = useState(0);
  const invalid = [...pending.values()].some(id => graph.nodes.some(n => n.id === id));
  function mark(id: string, field: string, dirty: boolean) {
    setPending(before => {
      const key = JSON.stringify([id, field]);
      if (dirty === before.has(key)) return before;
      const next = new Map(before);
      if (dirty) next.set(key, id);
      else next.delete(key);
      return next;
    });
  }
  function discard() {
    setPending(new Map());
    reset(n => n + 1);
  }
  return { invalid, mark, discard, inputsKey };
}
