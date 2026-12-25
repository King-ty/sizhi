import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JsonValue, ModelBridge, ModelSummary } from '../lib/bridge/types.ts';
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
import { loadWasmBridgeModule, makeWasmCallFn } from './wasm-loader.ts';
import { ModelsPage } from './components/ModelsPage.tsx';
import { WorkbenchPage } from './components/WorkbenchPage.tsx';
import { ReportPage } from './components/ReportPage.tsx';
import { AgentVerifyPage } from './components/AgentVerifyPage.tsx';

type TabKey = 'models' | 'workbench' | 'report' | 'verify';

function initialTab(): TabKey {
  const h = window.location.hash.replace(/^#/, '');
  if (h === 'workbench' || h === 'report' || h === 'verify') return h;
  return 'models';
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
  const [wasmError, setWasmError] = useState('');

  useEffect(() => {
    let cancelled = false;
    loadWasmBridgeModule()
      .then((mod) => {
        if (cancelled) return;
        setWasmBridge(new WasmRunner(staticBridge, makeWasmCallFn(mod)));
        setWasmStatus('ready');
      })
      .catch((e) => {
        if (cancelled) return;
        setWasmError(String(e));
        setWasmStatus('error');
      });
    return () => { cancelled = true; };
  }, [staticBridge]);

  const savedRef = useRef<WorkspaceSnapshot | null>(loadLocalSnapshot());
  const [tab, setTab] = useState<TabKey>(initialTab);
  const [engine, setEngine] = useState<'precompute' | 'wasm'>(() => savedRef.current?.engine ?? 'wasm');
  const [selectedModelId, setSelectedModelId] = useState<string>(() => savedRef.current?.selectedModelId || '');
  const [draft, setDraft] = useState<DraftRule>(() => savedRef.current?.rule || {
    format: 'rule-sandbox-rule', id: 'init', title: '新草案', vars: [], when: [], unless: [], then: 'established', effectKind: 'permission',
  });
  const [mapping, setMapping] = useState<ModelInputMapping | null>(() => savedRef.current?.mapping ?? null);
  const [modelSummaries, setModelSummaries] = useState<ModelSummary[]>([]);
  const [modelOptions, setModelOptions] = useState<{ id: string; title: string }[]>([]);
  const [lastReport, setLastReport] = useState<CollisionReport | null>(null);
  const [lastMarkdown, setLastMarkdown] = useState('');

  const activeBridge: ModelBridge = engine === 'wasm' && wasmBridge ? wasmBridge : staticBridge;

  useEffect(() => {
    staticBridge.listModels().then((list) => {
      setModelSummaries(list);
      setModelOptions(list.map((m) => ({ id: m.id, title: `${m.lawTitle || m.lawId} 第${m.article}条（${m.precomputeMode === 'exhaustive' ? '穷举' : '样本'}）` })));
    }).catch(() => {});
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
      const pick = modelOptions[0].id;
      setSelectedModelId(pick);
      if (!savedRef.current) void initStarterFor(pick);
    }
  }, [modelOptions, modelSummaries, selectedModelId, initStarterFor]);

  // Save to localStorage automatically.
  useEffect(() => {
    if (!selectedModelId) return;
    saveLocalSnapshot(makeBackup({ selectedModelId, engine, rule: draft, mapping }));
  }, [selectedModelId, engine, draft, mapping]);

  useEffect(() => {
    window.location.hash = tab === 'models' ? '' : `#${tab}`;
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
    setEngine(snap.engine);
  };

  const switchTab = (t: TabKey) => {
    setTab(t);
  };

  const effectiveEngine: 'precompute' | 'wasm' = engine === 'wasm' && wasmBridge ? 'wasm' : 'precompute';

  useEffect(() => {
    (window as unknown as Record<string, unknown>).__RS_BRIDGE__ = {
      runWasm: wasmBridge ? (id: string, args: JsonValue[]) => wasmBridge.run(id, args) : null,
      runPrecompute: (id: string, args: JsonValue[]) => staticBridge.run(id, args),
      listModels: () => staticBridge.listModels(),
    };
  }, [wasmBridge, staticBridge]);
  const z3ClientRef = useRef<Z3WorkerClient | null>(null);
  const z3InitRef = useRef<boolean>(false);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <h1>规则对撞工作台</h1>
          <span className="subtitle">rule-sandbox · 草案 vs 上游法律模型</span>
        </div>
        <nav className="nav-tabs" aria-label="主导航">
          <button type="button" className={tab === 'models' ? 'active' : ''} data-testid="nav-models" onClick={() => switchTab('models')}>模型库</button>
          <button type="button" className={tab === 'workbench' ? 'active' : ''} data-testid="nav-workbench" onClick={() => switchTab('workbench')}>对撞工作台</button>
          <button type="button" className={tab === 'report' ? 'active' : ''} data-testid="nav-report" onClick={() => switchTab('report')}>报告与导出</button>
          <button type="button" className={tab === 'verify' ? 'active' : ''} data-testid="nav-verify" onClick={() => switchTab('verify')}>判断核验</button>
        </nav>
        <div className="engine-bar">
          <label htmlFor="engine-select">模型引擎</label>
          <select id="engine-select" data-testid="engine-select" value={effectiveEngine} onChange={(e) => setEngine(e.target.value as 'precompute' | 'wasm')}>
            <option value="wasm" disabled={wasmStatus !== 'ready'}>WASM 现场直调（{wasmStatus === 'ready' ? '就绪' : wasmStatus === 'loading' ? '加载中' : '不可用'}）</option>
            <option value="precompute">预计算表（StaticRunner）</option>
          </select>
          <span className="tag" data-testid="active-engine">{effectiveEngine}</span>
        </div>
      </header>

      <div className="privacy-banner" data-testid="privacy-banner">
        本地优先：草案与参数只在您的浏览器本地处理，不上传服务器。上游模型引文已逐字核对锁定语料。
      </div>
      {wasmStatus === 'error' && (
        <div className="warn-banner" data-testid="wasm-error-banner">WASM 模型模块尚未加载（{wasmError.slice(0, 120)}），当前自动使用预计算表引擎。</div>
      )}

      <main className="main-content">
        {tab === 'models' && <ModelsPage bridge={activeBridge} onUseModel={handleUseModel} />}
        {tab === 'workbench' && selectedModelId && (
          <WorkbenchPage
            bridge={activeBridge}
            engine={effectiveEngine}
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
        )}
        {tab === 'report' && (
          <ReportPage
            report={lastReport}
            markdown={lastReport ? (lastMarkdown || renderMarkdownReport(lastReport)) : ''}
          />
        )}
        {tab === 'verify' && (
          <AgentVerifyPage
            bridge={activeBridge}
            engine={effectiveEngine}
            modelOptions={modelOptions}
          />
        )}
      </main>

      <footer className="footer">
        <span>rule-sandbox · MITNC-1.1（署名 King-ty） · 证据等级请见报告说明，不把局部测试当作全域数学证明。</span>
      </footer>
    </div>
  );
}
