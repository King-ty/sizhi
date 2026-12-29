import type { BuilderSession } from './useBuilderGraph.ts';
import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react';
import type { JsonValue } from '../lib/bridge/types.ts';
import type { ReviewDraft } from './components/ManualSelfCheck.tsx';
import { ThemeSwitcher } from './components/ThemeSwitcher.tsx';
import { Introduction, TaskHome } from './components/Home.tsx';
import { TaskView } from './TaskView.tsx';
import { engineStatus, observeEngine } from './engine-status.ts';
import { defaultKey, entryPage, pageName, pages, readVisit, savePreference, visitKey, type PageName } from './entry-page.ts';

const ComponentPanel = lazy(() => import('./components/ComponentPanel.tsx'));
const navigation = ['selfcheck', 'workbench', 'library', 'builder'] as const;
const engineText = {
  idle: 'Lean 按需加载', loading: 'Lean 加载中', ready: 'Lean 已就绪', error: 'Lean 加载失败',
};

export function App() {
  const wasmStatus = useSyncExternalStore(observeEngine, engineStatus);
  const [visit] = useState(readVisit);
  const [preferred, setPreferred] = useState(visit.preferred);
  const [components, showComponents] = useState(false);
  const [saved, setSaved] = useState(true);
  const [{ tab, query }, navigate] = useState<{ tab: PageName; query?: string }>(() => ({
    tab: entryPage(window.location.hash, visit.preferred ?? null, visit.seen),
  }));
  const [opened, setOpened] = useState(tab === 'workbench');
  const [requested, setRequested] = useState<{ id: string } | null>(null);
  const [builder] = useState<BuilderSession>(() => ({ current: null, mode: { current: false } }));
  const [review, setReview] = useState<ReviewDraft>({ text: '' });

  const setTab = (next: PageName, text?: string) => {
    if (next === 'workbench') setOpened(true);
    // Never put a search term or user content in the URL, history state or storage.
    if (window.location.hash !== '#' + next) window.history.pushState(null, '', '#' + next);
    navigate({ tab: next, query: text?.trim() });
    window.scrollTo(0, 0);
  };
  const handleUseModel = (id: string) => {
    setRequested({ id });
    setTab('workbench');
  };
  useEffect(() => {
    try { localStorage.setItem(visitKey, '1'); } catch { /* Optional storage. */ }
    const sync = () => {
      const next = entryPage(window.location.hash, visit.preferred ?? null, visit.seen);
      if (next === 'workbench') setOpened(true);
      navigate({ tab: next });
    };
    const preference = (event: StorageEvent) => {
      if (event.key === defaultKey || event.key === null) setPreferred(pageName(event.newValue));
    };
    window.addEventListener('hashchange', sync);
    window.addEventListener('storage', preference);
    const getBridge = async () => (await import('./wasm-loader.ts')).getWebWasmBridge();
    const target = window as unknown as Record<string, unknown>;
    target.__RS_BRIDGE__ = {
      runWasm: async (id: string, args: JsonValue[]) => (await getBridge()).run(id, args),
      listModels: async () => (await getBridge()).listModels(),
    };
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('storage', preference);
      delete target.__RS_BRIDGE__;
    };
  }, [visit]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <h1 className="brand-title">
          <button className="brand-home" type="button" data-testid="nav-home" onClick={() => setTab('home')} aria-current={tab === 'home' ? 'page' : undefined}>
            <svg aria-hidden="true" width="30" height="30" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 6h23v21h-6M5 12h13M5 18h11v7H5z" />
              <path d="m17 16 3 3 6-8" stroke="#87dccc" strokeWidth="3" />
            </svg>司直<span className="brand-en">Sizhi</span><span className="brand-task">工作台</span>
          </button>
        </h1>
        <nav className="nav-tabs" aria-label="主导航">
          {navigation.map(name => <button key={name} type="button" aria-current={tab === name ? 'page' : undefined}
            className={tab === name ? 'active' : ''} data-testid={'nav-' + name} onClick={() => setTab(name)}>{pages[name]}</button>)}
        </nav>
        <div className="engine-bar">
          <span className="engine-label" data-testid="wasm-status" data-status={wasmStatus}>{engineText[wasmStatus]}</span>
          <ThemeSwitcher />
        </div>
      </header>
      <div className="privacy-banner" data-testid="privacy-banner">
        <span>论据与参数留在本机，模型与公式由 Lean 实算。</span>
        <div className="page-tools">
          <button className="text-action" type="button" onClick={() => setTab('start')}>产品介绍与接入</button>
          <button className="text-action" type="button" data-testid="nav-components"
            onClick={() => showComponents(true)}>组件管理</button>
          <label>默认首页
            <select data-testid="preferred-page" value={preferred ?? ''} onChange={event => {
              const page = pageName(event.target.value);
              const ok = savePreference(page);
              setSaved(ok);
              if (ok) setPreferred(page);
            }}>
              <option value="">自动（回访进工作台）</option>
              {Object.entries(pages).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
            </select>
          </label>
        </div>
        {!saved && <span role="alert">浏览器未能保存首页选择。仍可使用导航或收藏直达链接。</span>}
      </div>
      {components && <Suspense fallback={<div role="status">正在载入组件管理…</div>}>
        <ComponentPanel close={() => showComponents(false)} />
      </Suspense>}
      {wasmStatus === 'error' && (
        <div className="warn-banner" data-testid="wasm-error-banner">本次模型分包未加载成功。可在原页面重试，其他功能仍可使用。</div>
      )}
      <main className="main-content">
        {tab === 'start' && <Introduction open={setTab} />}
        {tab === 'home' && <TaskHome open={setTab}>
          <TaskView name="review" active requested={null} onUseModel={handleUseModel} review={{ draft: review, change: setReview }} />
        </TaskHome>}
        {tab !== 'home' && tab !== 'start' && tab !== 'workbench' && (
          <TaskView key={tab} name={tab} active requested={null} onUseModel={handleUseModel} query={query} builder={builder} onComponents={() => showComponents(true)} />
        )}
        {opened && <TaskView name="workbench" builder={builder} active={tab === 'workbench'} requested={requested} onUseModel={handleUseModel} />}
      </main>
      <footer className="footer">
        司直 Sizhi · MITNC-1.1（署名 King-ty） · 结果适用于给定模型和输入。事实与法律适用仍需人工核对。
      </footer>
    </div>
  );
}
