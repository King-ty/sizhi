import { useEffect, useState, useSyncExternalStore } from 'react';
import type { JsonValue } from '../lib/bridge/types.ts';
import { ThemeSwitcher } from './components/ThemeSwitcher.tsx';
import { TaskView, type TaskName } from './TaskView.tsx';
import { engineStatus, observeEngine } from './engine-status.ts';

type TabKey = 'start' | TaskName;

function initialTab(): TabKey {
  const h = window.location.hash.slice(1);
  return h === 'selfcheck' || h === 'workbench' || h === 'library' || h === 'builder' ? h : 'start';
}

export function App() {
  const wasmStatus = useSyncExternalStore(observeEngine, engineStatus);
  const [tab, changeTab] = useState<TabKey>(initialTab);
  const [opened, setOpened] = useState(tab === 'workbench');
  const [requested, setRequested] = useState<{ id: string } | null>(null);
  const [installCopyHint, setInstallCopyHint] = useState('');
  const [installCmdOpen, setInstallCmdOpen] = useState(false);

  const setTab = (next: TabKey) => {
    if (next === 'workbench') setOpened(true);
    changeTab(next);
    window.location.hash = next === 'start' ? '' : next;
  };
  const handleUseModel = (id: string) => {
    setRequested({ id });
    setTab('workbench');
  };
  useEffect(() => {
    const sync = () => {
      const next = initialTab();
      if (next === 'workbench') setOpened(true);
      changeTab(next);
    };
    window.addEventListener('hashchange', sync);
    const getBridge = async () => (await import('./wasm-loader.ts')).getWebWasmBridge();
    const target = window as unknown as Record<string, unknown>;
    target.__RS_BRIDGE__ = {
      runWasm: async (id: string, args: JsonValue[]) => (await getBridge()).run(id, args),
      listModels: async () => (await getBridge()).listModels(),
    };
    return () => { window.removeEventListener('hashchange', sync); delete target.__RS_BRIDGE__; };
  }, []);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <h1><button className="brand-home" type="button" onClick={() => setTab('start')}>司直 Sizhi</button></h1>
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
            {wasmStatus === 'idle' ? 'Lean 模型按需加载' : wasmStatus === 'ready' ? '本地 Lean 模型引擎已就绪' : wasmStatus === 'loading' ? '本地 Lean 模型引擎加载中' : '模型引擎加载失败'}
          </span>
          <ThemeSwitcher />
        </div>
      </header>

      <div className="privacy-banner" data-testid="privacy-banner">
        本地优先：论据与参数只在您的浏览器本地用原版 Lean WASM 与锁定语料核对，不上传服务器。引文核对为逐字文本核验，模型与公式由 Lean 真跑。
      </div>
      {wasmStatus === 'error' && (
        <div className="warn-banner" data-testid="wasm-error-banner">本次模型分包未加载成功。可在原页面重试，其他功能仍可使用。</div>
      )}

      <main className="main-content">
        {tab === 'start' && (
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
              <button type="button" className="btn btn-primary" data-testid="quick-go-demo" onClick={() => setTab('selfcheck')}>打开虚构案例演示</button>
              <a className="btn" data-testid="releases-download-link" href="https://github.com/King-ty/sizhi/releases" target="_blank" rel="noreferrer">下载本地单文件版（GitHub Releases）</a>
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
        {tab !== 'start' && tab !== 'workbench' && (
          <TaskView name={tab} active requested={null} onUseModel={handleUseModel} />
        )}
        {opened && <TaskView name="workbench" active={tab === 'workbench'} requested={requested} onUseModel={handleUseModel} />}
      </main>

      <footer className="footer">
        <span>司直 Sizhi · MITNC-1.1（署名 King-ty） · 模型与公式由 Lean 实算，引文逐字核对锁定语料；不把局部测试当作全域数学证明。</span>
      </footer>
    </div>
  );
}
