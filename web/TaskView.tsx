import type { BuilderSession } from './useBuilderGraph.ts';
import type { ReviewSession } from './components/ManualSelfCheck.tsx';
import { Component, lazy, Suspense, useState, type ComponentType, type ReactNode } from 'react';

export type TaskName = 'workbench' | 'selfcheck' | 'library' | 'builder' | 'trial' | 'review';
export interface TaskProps {
  active: boolean;
  query?: string;
  onComponents?: () => void;
  review?: ReviewSession;
  builder?: BuilderSession;
  onUseModel: (id: string) => void;
  requested: { id: string } | null;
}

async function loadLibrary(trial: boolean) {
  const [{ ModelCorpusPage }, { getWebWasmBridge }] = await Promise.all([
    import('./components/ModelCorpusPage.tsx'), import('./wasm-loader.ts'),
  ]);
  return { default: ({ onUseModel, query, onComponents }: TaskProps) =>
    <ModelCorpusPage bridge={getWebWasmBridge()} onUseModel={onUseModel} trial={trial} initialQuery={query} onComponents={onComponents} /> };
}

const loaders = {
  workbench: () => import('./WorkbenchHost.tsx'),
  selfcheck: async () => {
    const [{ SelfCheckDemoPage }, { getWebWasmBridge }] = await Promise.all([
      import('./components/SelfCheckDemoPage.tsx'), import('./wasm-loader.ts'),
    ]);
    return { default: () => <SelfCheckDemoPage wasmBridge={getWebWasmBridge()} /> };
  },
  library: () => loadLibrary(false),
  trial: () => loadLibrary(true),
  review: () => import('./components/ReviewPage.tsx'),
  builder: async () => {
    const [{ LogicBuilderPage }, { getWebWasmBridge }] = await Promise.all([
      import('./components/LogicBuilderPage.tsx'), import('./wasm-loader.ts'),
    ]);
    return { default: ({ builder }: TaskProps) => <LogicBuilderPage session={builder} bridge={getWebWasmBridge()} logicEval={getWebWasmBridge().logicEval()} /> };
  },
};

const views: Record<TaskName, ComponentType<TaskProps>> = {
  selfcheck: lazy(loaders.selfcheck),
  library: lazy(loaders.library),
  trial: lazy(loaders.trial),
  review: lazy(loaders.review),
  builder: lazy(loaders.builder),
  workbench: lazy(loaders.workbench),
};

class TaskBoundary extends Component<{ retry: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <section role="alert" className="panel">
      <h2>这个页面暂时无法打开</h2>
      <p>请检查本地资源或网络连接，再重试。其他入口仍然可用。</p>
      <button type="button" className="btn" onClick={this.props.retry}>重新加载页面模块</button>
    </section>;
  }
}

export function TaskView({ name, ...props }: TaskProps & { name: TaskName }) {
  const [attempt, setAttempt] = useState(0);
  const Page = views[name];
  const retry = () => {
    views[name] = lazy<ComponentType<TaskProps>>(loaders[name]);
    setAttempt(n => n + 1);
  };
  return <div hidden={!props.active}>
    <TaskBoundary key={`${name}:${attempt}`} retry={retry}>
      <Suspense fallback={<div role="status" className="panel">正在载入功能页面…</div>}>
        <Page {...props} />
      </Suspense>
    </TaskBoundary>
  </div>;
}
