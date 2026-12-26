import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JsonValue, ModelBridge } from '../lib/bridge/types.ts';
import type { DraftRule } from '../lib/ir/types.ts';
import { StaticRunner } from '../lib/bridge/static-runner.ts';
import { WasmRunner } from '../lib/bridge/wasm-runner.ts';
import type { ModelInputMapping } from '../lib/collide/mapping.ts';
import type { CollisionReport } from '../lib/collide/report.ts';
import { renderMarkdownReport } from '../lib/collide/report.ts';
import type { Z3WorkerClient } from '../lib/z3/client.ts';
import type { WorkspaceSnapshot } from './state.ts';
import { loadLocalSnapshot, makeBackup, saveLocalSnapshot } from './state.ts';
import { buildStarterForModel } from './starter.ts';
import { loadWasmPackModule, makePackAwareWasmCallFn } from './wasm-loader.ts';
import { WorkbenchPage } from './components/WorkbenchPage.tsx';
import { ReportPage } from './components/ReportPage.tsx';
import { SelfCheckDemoPage } from './components/SelfCheckDemoPage.tsx';
import { ModelCorpusPage } from './components/ModelCorpusPage.tsx';

type TabKey = 'selfcheck' | 'workbench' | 'library';

function initialTab(): TabKey {
  const h = window.location.hash.replace(/^#/, '');
  if (h === 'workbench') return 'workbench';
  if (h === 'library') return 'library';
  return 'selfcheck';
}

export function App() {
  const staticBridge = useMemo<ModelBridge>(() => new StaticRunner({
    manifestUrl: `${import.meta.env.BASE_URL || './'}model-data/manifest.json`.replace(/([^:]\/)\/+/g, '$1'),
    fetchJson: async (url: string) => {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`加载模型数据失败（HTTP ${r.status}）`);
      return r.json();
    },
  }), []);

  const [wasmBridge, setWasmBridge] = useState<ModelBridge | null>(null);
  const [wasmStatus, setWasmStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    let cancelled = false;
    loadWasmPackModule(0)
      .then(() => {
        if (cancelled) return;
        setWasmBridge(new WasmRunner(staticBridge, makePackAwareWasmCallFn()));
        setWasmStatus('ready');
      })
      .catch(() => {
        if (cancelled) return;
        setWasmStatus('error');
      });
    return () => { cancelled = true; };
  }, [staticBridge]);

  const savedRef = useRef<WorkspaceSnapshot | null>(loadLocalSnapshot());
  const [tab, setTab] = useState<TabKey>(initialTab);
  const [selectedModelId, setSelectedModelId] = useState<string>(() => savedRef.current?.selectedModelId || '');
  const [draft, setDraft] = useState<DraftRule>(() => savedRef.current?.rule || {
    format: 'rule-sandbox-rule', id: 'init', title: '新草案', vars: [], when: [], unless: [], then: 'established', effectKind: 'permission',
  });
  const [mapping, setMapping] = useState<ModelInputMapping | null>(() => savedRef.current?.mapping ?? null);
  const [modelOptions, setModelOptions] = useState<{ id: string; title: string }[]>([]);
  const [lastReport, setLastReport] = useState<CollisionReport | null>(null);
  const [lastMarkdown, setLastMarkdown] = useState('');

  useEffect(() => {
    staticBridge.listModels()
      .then((list) => {
        setModelOptions(list.map((m) => ({
          id: m.id,
          title: `${m.lawTitle || m.lawId} 第${m.article}条 · ${m.name.split('.').pop()}`,
        })));
      })
      .catch(() => {});
  }, [staticBridge]);

  const initStarterFor = useCallback(async (id: string) => {
    const spec = await staticBridge.getModelSpec(id);
    const st = buildStarterForModel(spec);
    setDraft(st.rule);
    setMapping(st.mapping);
  }, [staticBridge]);

  useEffect(() => {
    if (modelOptions.length === 0) return;
    if (!selectedModelId || !modelOptions.some((m) => m.id === selectedModelId)) {
      const preferred = modelOptions.find((m) => m.id.endsWith('art41NationalEffect')) || modelOptions[0];
      setSelectedModelId(preferred.id);
      if (!savedRef.current) void initStarterFor(preferred.id);
    }
  }, [modelOptions, selectedModelId, initStarterFor]);

  useEffect(() => {
    if (!selectedModelId) return;
    saveLocalSnapshot(makeBackup({ selectedModelId, engine: wasmBridge ? 'wasm' : 'precompute', rule: draft, mapping }));
  }, [selectedModelId, draft, mapping, wasmBridge]);

  useEffect(() => {
    window.location.hash = tab === 'selfcheck' ? '' : `#${tab}`;
  }, [tab]);

  const handleUseModel = async (id: string) => {
    setSelectedModelId(id);
    await initStarterFor(id);
    setTab('workbench');
  };

  const handleSelectModelInWorkbench = async (id: string) => {
    setSelectedModelId(id);
    await initStarterFor(id);
  };

  const handleImportSnapshot = (snap: WorkspaceSnapshot) => {
    setSelectedModelId(snap.selectedModelId);
    setDraft(snap.rule);
    setMapping(snap.mapping);
  };

  useEffect(() => {
    (window as unknown as Record<string, unknown>).__RS_BRIDGE__ = {
      runWasm: wasmBridge ? (id: string, args: JsonValue[]) => wasmBridge.run(id, args) : null,
      runPrecompute: (id: string, args: JsonValue[]) => staticBridge.run(id, args),
      listModels: () => staticBridge.listModels(),
    };
  }, [wasmBridge, staticBridge]);

  const z3ClientRef = useRef<Z3WorkerClient | null>(null);
  const z3InitRef = useRef<boolean>(false);
  const activeBridge: ModelBridge = wasmBridge || staticBridge;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <h1>司直 Sizhi</h1>
          <span className="subtitle">Agent 法律论据自证 · 规则对撞工作台</span>
        </div>
        <nav className="nav-tabs" aria-label="主导航">
          <button type="button" className={tab === 'selfcheck' ? 'active' : ''} data-testid="nav-selfcheck" onClick={() => setTab('selfcheck')}>Agent 自证演示</button>
          <button type="button" className={tab === 'workbench' ? 'active' : ''} data-testid="nav-workbench" onClick={() => setTab('workbench')}>草案对撞</button>
          <button type="button" className={tab === 'library' ? 'active' : ''} data-testid="nav-library" onClick={() => setTab('library')}>法条与模型库</button>
        </nav>
        <div className="engine-bar">
          <span className="tag" data-testid="wasm-status" data-status={wasmStatus}>
            {wasmStatus === 'ready' ? '本地 Lean 模型引擎已就绪' : wasmStatus === 'loading' ? '本地 Lean 模型引擎加载中' : '模型引擎加载失败'}
          </span>
        </div>
      </header>

      <div className="privacy-banner" data-testid="privacy-banner">
        本地优先：论据与参数只在您的浏览器本地用原版 Lean WASM 与锁定语料核对，不上传服务器。引文核对为逐字文本核验，模型与公式由 Lean 真跑。
      </div>
      {wasmStatus === 'error' && (
        <div className="warn-banner" data-testid="wasm-error-banner">WASM 模型模块加载失败，模型现场直调暂不可用（法条原文核对仍可用）。</div>
      )}

      <main className="main-content">
        {tab === 'selfcheck' && <SelfCheckDemoPage wasmBridge={wasmBridge} wasmReady={wasmStatus === 'ready'} />}
        {tab === 'workbench' && selectedModelId && (
          <>
            <WorkbenchPage
              bridge={activeBridge}
              engine={wasmBridge ? 'wasm' : 'precompute'}
              selectedModelId={selectedModelId}
              onSelectModel={handleSelectModelInWorkbench}
              onImportSnapshot={handleImportSnapshot}
              draft={draft}
              setDraft={setDraft}
              mapping={mapping}
              setMapping={setMapping}
              onReport={(r, md) => {
                setLastReport(r);
                setLastMarkdown(md);
              }}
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
        {tab === 'library' && <ModelCorpusPage bridge={activeBridge} onUseModel={handleUseModel} />}
      </main>

      <footer className="footer">
        <span>司直 Sizhi · MITNC-1.1（署名 King-ty） · 模型与公式由 Lean 实算，引文逐字核对锁定语料；不把局部测试当作全域数学证明。</span>
      </footer>
    </div>
  );
}
