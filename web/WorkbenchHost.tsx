import { useRunGuard } from './useRunGuard.ts';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ModelBridge } from '../lib/bridge/types.ts';

import type { CollisionReport } from '../lib/collide/report.ts';
import { renderMarkdownReport } from '../lib/collide/report.ts';
import type { Z3WorkerClient } from '../lib/z3/client.ts';
import type { WorkspaceSnapshot } from './state.ts';
import { makeBackup } from './state.ts';
import { modelTarget } from '../lib/collide/model-target.ts';
import { DraftWorkspace } from './draft-workspace.ts';
import { DraftBar } from './components/DraftBar.tsx';
import { buildStarterForModel } from './starter.ts';
import { getWebWasmBridge } from './wasm-loader.ts';
import { WorkbenchPage } from './components/WorkbenchPage.tsx';
import { ReportPage } from './components/ReportPage.tsx';
import type { TaskProps } from './TaskView.tsx';

export default function WorkbenchHost({ active: visible, requested }: TaskProps) {
  const wasmBridge = getWebWasmBridge();
  const [workspace] = useState(() => new DraftWorkspace());
  const workspaceView = useSyncExternalStore(workspace.subscribe, workspace.snapshot);
  const active = workspaceView.entries.find(x => x.id === workspaceView.activeId);
  const selectedModelId = active?.snapshot.selectedModelId ?? '';
  useEffect(() => {
    if (visible) void workspace.start();
  }, [visible, workspace]);
  useEffect(() => {
    const refresh = () => { void workspace.checkRemote(); };
    window.addEventListener('focus', refresh);
    return () => { window.removeEventListener('focus', refresh); workspace.close(); };
  }, [workspace]);
  const [modelOptions, setModelOptions] = useState<{ id: string; title: string }[]>([]);
  const [lastReport, setLastReport] = useState<CollisionReport | null>(null);
  const [lastMarkdown, setLastMarkdown] = useState('');
  const [switchError, setSwitchError] = useState('');
  const [switchingTo, setSwitchingTo] = useState('');
  const beginSelection = useRunGuard();
  const onReport = useCallback((report: CollisionReport | null, markdown: string) => {
    setLastReport(report);
    setLastMarkdown(markdown);
  }, []);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [catalogError, setCatalogError] = useState(false);
  useEffect(() => {
    let live = true;
    setCatalogError(false);
    wasmBridge.listModels()
      .then((list) => {
        if (!live) return;
        setModelOptions(list.map((m) => ({
          id: m.id,
          title: `${m.lawTitle || m.lawId} 第${m.article}条 · ${m.name.split('.').pop()}`,
        })));
      })
      .catch(() => { if (live) setCatalogError(true); });
    return () => { live = false; };
  }, [wasmBridge, catalogAttempt]);

  const pending = useRef<{ id: string; origin: 'new' | 'example' } | null>(null);
  const initStarterFor = useCallback(async (id: string, origin: 'new' | 'example' = 'example') => {
    const current = beginSelection();
    pending.current = { id, origin };
    setSwitchError('');
    setSwitchingTo(id);
    onReport(null, '');
    try {
      await workspace.start();
      if (!current()) return;
      const [spec, commit] = await Promise.all([wasmBridge.getModelSpec(id), wasmBridge.getUpstreamCommit()]);
      if (!current()) return;
      const st = buildStarterForModel(spec);
      const rule = origin === 'new' ? { ...st.rule, title: '新草案', when: [], unless: [], sourceNote: undefined } : st.rule;
      workspace.create(makeBackup({ target: modelTarget(spec, commit), selectedModelId: id, engine: 'wasm', rule, mapping: st.mapping }), origin);
    } catch (error) {
      if (current()) setSwitchError(String(error));
    } finally {
      if (current()) setSwitchingTo('');
    }
  }, [wasmBridge, onReport, beginSelection, workspace]);

  const handled = useRef<TaskProps['requested']>(null);
  useEffect(() => {
    if (!visible || !workspaceView.ready) return;
    if (requested && requested !== handled.current) {
      handled.current = requested;
      void initStarterFor(requested.id);
      return;
    }
    if (!modelOptions.length || switchingTo || switchError) return;
    if (!selectedModelId) {
      const preferred = modelOptions.find(m => m.id.endsWith('art41NationalEffect')) ?? modelOptions[0];
      void initStarterFor(preferred.id);
    }
  }, [modelOptions, selectedModelId, initStarterFor, visible, requested, switchingTo, switchError, workspaceView.ready]);

  const resetSelection = () => {
    beginSelection();
    pending.current = null;
    setSwitchError('');
    setSwitchingTo('');
    onReport(null, '');
  };
  const handleImportSnapshot = (snap: WorkspaceSnapshot) => {
    resetSelection();
    return workspace.create(snap, 'import');
  };

  const z3ClientRef = useRef<Z3WorkerClient | null>(null);
  const z3InitRef = useRef<boolean>(false);
  const activeBridge: ModelBridge = wasmBridge;

  if (!visible) return null;
  return (
    <>
        {!catalogError && !modelOptions.length && <p role="status">正在读取模型目录…</p>}
        {catalogError && <p role="alert">模型目录读取失败。<button type="button" className="btn" onClick={() => setCatalogAttempt(n => n + 1)}>重新加载目录</button></p>}
        {switchError && <button type="button" className="btn" onClick={() => {
          if (pending.current) void initStarterFor(pending.current.id, pending.current.origin);
        }}>重试模型加载</button>}
        {switchError && <p role="alert" className="error-text">{switchError}</p>}
        {switchingTo && <p role="status" className="muted">正在载入模型及映射…</p>}
        {workspaceView.warning && <p role="alert" className="warn-text" data-testid="workspace-warning">{workspaceView.warning}</p>}
        {!workspaceView.ready && <p role="status">正在读取本机草案…</p>}
        {active && (
          <>
            <DraftBar active={active} workspace={workspace} entries={workspaceView.entries} reset={resetSelection}
              onNew={() => void initStarterFor(selectedModelId, 'new')} />
            <WorkbenchPage
              draftId={active.id}
              target={active.snapshot.target}
              onMigrate={(target, mapping) => {
                resetSelection();
                const original = active.snapshot.rule;
                const rule = { ...original, title: `${original.title} · 迁移副本` };
                workspace.create(makeBackup({ selectedModelId: target.modelId, target, engine: 'wasm', rule, mapping }), 'migration');
              }}
              bridge={activeBridge}
              engine="wasm"
              selectedModelId={selectedModelId}
              onSelectModel={initStarterFor}
              switchingTo={switchingTo}
              onImportSnapshot={handleImportSnapshot}
              draft={active.snapshot.rule}
              setDraft={rule => workspace.change(active.id, { rule })}
              mapping={active.snapshot.mapping}
              setMapping={mapping => workspace.change(active.id, { mapping })}
              onReport={onReport}
              z3ClientRef={z3ClientRef}
              z3InitRef={z3InitRef}
              modelOptions={modelOptions}
            />
            <div style={{ marginTop: 16 }}>
              <ReportPage
                report={lastReport}
                markdown={lastReport ? (lastMarkdown || renderMarkdownReport(lastReport)) : ''}
              />
            </div>
          </>
        )}
    </>
  );
}
