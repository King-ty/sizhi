import { useRunGuard } from './useRunGuard.ts';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { JsonValue, ModelBridge } from '../lib/bridge/types.ts';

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
import { ThemeSwitcher } from './components/ThemeSwitcher.tsx';
import { WorkbenchPage } from './components/WorkbenchPage.tsx';
import { ReportPage } from './components/ReportPage.tsx';
import { SelfCheckDemoPage } from './components/SelfCheckDemoPage.tsx';
import { ModelCorpusPage } from './components/ModelCorpusPage.tsx';
import { LogicBuilderPage } from './components/LogicBuilderPage.tsx';

type TabKey = 'selfcheck' | 'workbench' | 'library' | 'builder';

function initialTab(): TabKey {
  const h = window.location.hash.replace(/^#/, '');
  if (h === 'workbench') return 'workbench';
  if (h === 'library') return 'library';
  if (h === 'builder') return 'builder';
  return 'selfcheck';
}

export function App() {
  const wasmBridge = useMemo(() => getWebWasmBridge(), []);
  const [wasmStatus, setWasmStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    let cancelled = false;
    wasmBridge.getPackModule(0)
      .then(() => {
        if (!cancelled) setWasmStatus('ready');
      })
      .catch(() => {
        if (!cancelled) setWasmStatus('error');
      });
    return () => { cancelled = true; };
  }, [wasmBridge]);

  const [tab, setTab] = useState<TabKey>(initialTab);
  const [workspace] = useState(() => new DraftWorkspace());
  const workspaceView = useSyncExternalStore(workspace.subscribe, workspace.snapshot);
  const active = workspaceView.entries.find(x => x.id === workspaceView.activeId);
  const selectedModelId = active?.snapshot.selectedModelId ?? '';
  useEffect(() => {
    if (tab === 'workbench') void workspace.start();
  }, [tab, workspace]);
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
  const [installCopyHint, setInstallCopyHint] = useState('');
  const [installCmdOpen, setInstallCmdOpen] = useState(false);

  useEffect(() => {
    wasmBridge.listModels()
      .then((list) => {
        setModelOptions(list.map((m) => ({
          id: m.id,
          title: `${m.lawTitle || m.lawId} 第${m.article}条 · ${m.name.split('.').pop()}`,
        })));
      })
      .catch(() => {});
  }, [wasmBridge]);

  const initStarterFor = useCallback(async (id: string, origin: 'new' | 'example' = 'example') => {
    const current = beginSelection();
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

  useEffect(() => {
    if (tab !== 'workbench' || !workspaceView.ready || !modelOptions.length || switchingTo || switchError) return;
    if (!selectedModelId) {
      const preferred = modelOptions.find(m => m.id.endsWith('art41NationalEffect')) ?? modelOptions[0];
      void initStarterFor(preferred.id);
    }
  }, [modelOptions, selectedModelId, initStarterFor, tab, switchingTo, switchError, workspaceView.ready]);

  useEffect(() => {
    window.location.hash = tab === 'selfcheck' ? '' : `#${tab}`;
  }, [tab]);

  const handleUseModel = (id: string) => {
    setTab('workbench');
    void initStarterFor(id);
  };

  const resetSelection = () => {
    beginSelection();
    setSwitchError('');
    setSwitchingTo('');
    onReport(null, '');
  };
  const handleImportSnapshot = (snap: WorkspaceSnapshot) => {
    resetSelection();
    return workspace.create(snap, 'import');
  };

  useEffect(() => {
    (window as unknown as Record<string, unknown>).__RS_BRIDGE__ = {
      runWasm: (id: string, args: JsonValue[]) => wasmBridge.run(id, args),
      listModels: () => wasmBridge.listModels(),
    };
  }, [wasmBridge]);

  const z3ClientRef = useRef<Z3WorkerClient | null>(null);
  const z3InitRef = useRef<boolean>(false);
  const activeBridge: ModelBridge = wasmBridge;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <h1>司直 Sizhi</h1>
          <span className="subtitle">AI 回答验真 · 法律人审阅试算 · 规则对撞与逻辑搭建</span>
        </div>
        <nav className="nav-tabs" aria-label="主导航">
          <button type="button" className={tab === 'selfcheck' ? 'active' : ''} data-testid="nav-selfcheck" onClick={() => setTab('selfcheck')}>Agent 自证演示</button>
          <button type="button" className={tab === 'workbench' ? 'active' : ''} data-testid="nav-workbench" onClick={() => setTab('workbench')}>草案对撞</button>
          <button type="button" className={tab === 'library' ? 'active' : ''} data-testid="nav-library" onClick={() => setTab('library')}>法条与模型库</button>
          <button type="button" className={tab === 'builder' ? 'active' : ''} data-testid="nav-builder" onClick={() => setTab('builder')}>逻辑搭建</button>
        </nav>
        <div className="engine-bar">
          <span className="tag" data-testid="wasm-status" data-status={wasmStatus}>
            {wasmStatus === 'ready' ? '本地 Lean 模型引擎已就绪' : wasmStatus === 'loading' ? '本地 Lean 模型引擎加载中' : '模型引擎加载失败'}
          </span>
          <ThemeSwitcher />
        </div>
      </header>

      <div className="privacy-banner" data-testid="privacy-banner">
        本地优先：论据与参数只在您的浏览器本地用原版 Lean WASM 与锁定语料核对，不上传服务器。引文核对为逐字文本核验，模型与公式由 Lean 真跑。
      </div>
      {wasmStatus === 'error' && (
        <div className="warn-banner" data-testid="wasm-error-banner">WASM 模型模块加载失败，模型现场直调暂不可用（法条原文核对仍可用）。</div>
      )}

      <main className="main-content">
        {tab === 'selfcheck' && (
          <section className="panel" data-testid="install-agent-card" style={{ marginBottom: 16 }}>
            <div className="row-between">
              <h2 style={{ marginBottom: 4 }}>司直：给 AI 法律回答「验真」的规则核验器</h2>
              <span className="tag">模型与公式 Lean 实算 · 法条原文逐字核对</span>
            </div>
            <p className="small" style={{ marginBottom: 4 }} data-testid="value-prop-3lines">
              ① 司直用原版 Lean 法律模型、纯 Lean 三值逻辑与哈希锁定法条原文核验 Agent 论据，只给「验证通过」或「打回重写」，不猜中文关键词。<br />
              ② 专业法律人也可以绕过 Agent：到「法条与模型库」按中文表单填参数试算并导出审阅单，或到「逻辑搭建」用连线组合多条规则看结论翻转。<br />
              ③ 给 Agent 接入有两种省事方式：下载单文件本地版一键配置 MCP/Skill，或在支持 Node 的沙箱里直接拉取本静态站的 WASM 模型远程自证。
            </p>
            <div className="toolbar no-print" style={{ marginTop: 10 }}>
              <a className="btn btn-primary" data-testid="releases-download-link" href="https://github.com/King-ty/sizhi/releases" target="_blank" rel="noreferrer">下载本地单文件版（GitHub Releases）</a>
              <button type="button" className="btn" data-testid="copy-install-cmd-btn" onClick={async () => {
                const text = './sizhi install --scope user --dry-run   # 先预览全局配置计划（确认后加 --yes 执行）\n./sizhi serve    # 启动本地网页+API+MCP HTTP 服务（仅本机回环，带 token）\n# 免装 exe 的 Node 沙箱直用静态站 WASM：node --experimental-strip-types client/index.mjs selfcheck <bundle.json> --base-url ' + window.location.origin + '/';
                try { await navigator.clipboard.writeText(text); setInstallCopyHint('已复制安装与接入命令'); } catch { setInstallCopyHint('浏览器未授权剪贴板，请查看下方命令文本'); }
                setInstallCmdOpen(true);
              }}>复制安装 / 接入命令</button>
              <button type="button" className="btn-small" data-testid="quick-go-library" onClick={() => setTab('library')}>直接试：中文表单与模型库</button>
              <button type="button" className="btn-small" data-testid="quick-go-builder" onClick={() => setTab('builder')}>直接试：逻辑搭建</button>
            </div>
            {installCopyHint && <div className="small muted" data-testid="copy-install-hint">{installCopyHint}</div>}
            <details open={installCmdOpen} onToggle={(e) => setInstallCmdOpen(e.currentTarget.open)} style={{ marginTop: 6 }}>
              <summary className="small muted">查看命令文本（安装、本地服务与免装 exe CDN 调用示例）</summary>
              <pre className="code-viewer mono small" data-testid="install-cmd-text">{'./sizhi install --scope user --dry-run    # 先预览 Agent 的 MCP + Skill 配置计划（确认后加 --yes 执行；也可加 --scope project 装到当前项目）\n./sizhi serve                    # 本地一体化服务（网页 + HTTP API + MCP Streamable HTTP，带 token）\n./sizhi selfcheck bundle.json --offline --cache-dir ~/.cache/sizhi/http-cache  # 小首包离线缓存复跑\nnode --experimental-strip-types client/index.mjs selfcheck bundle.json --base-url <本页地址> --memory  # 免装 exe 沙箱直用 WASM'}</pre>
            </details>
          </section>
        )}
        {tab === 'selfcheck' && <SelfCheckDemoPage wasmBridge={wasmBridge} wasmReady={wasmStatus === 'ready'} />}
        {tab === 'workbench' && switchError && <p role="alert" className="error-text">{switchError}</p>}
        {tab === 'workbench' && switchingTo && <p role="status" className="muted">正在载入模型及映射…</p>}
        {tab === 'workbench' && workspaceView.warning && <p role="alert" className="warn-text" data-testid="workspace-warning">{workspaceView.warning}</p>}
        {tab === 'workbench' && !workspaceView.ready && <p role="status">正在读取本机草案…</p>}
        {tab === 'workbench' && active && (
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
        {tab === 'library' && <ModelCorpusPage bridge={activeBridge} onUseModel={handleUseModel} />}
        {tab === 'builder' && <LogicBuilderPage bridge={activeBridge} logicEval={wasmBridge.logicEval()} />}
      </main>

      <footer className="footer">
        <span>司直 Sizhi · MITNC-1.1（署名 King-ty） · 模型与公式由 Lean 实算，引文逐字核对锁定语料；不把局部测试当作全域数学证明。</span>
      </footer>
    </div>
  );
}
