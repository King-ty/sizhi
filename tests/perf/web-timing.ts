// Runs inside the measured page. The first usable frame must be recorded even
// if the controller is busy or observes the locator much later.
export type WebStep = 'cold' | 'return' | 'library' | 'workbench';

interface BrowserSample {
  long: number;
  peak: number;
  start: number;
  ready: Partial<Record<WebStep, number>>;
}

declare global {
  interface Window { sizhiPerformance: BrowserSample }
}

export function startWebTiming() {
  const state: BrowserSample = { long: 0, peak: 0, start: 0, ready: {} };
  window.sizhiPerformance = state;
  const observer = new PerformanceObserver(entries => {
    for (const e of entries.getEntries()) {
      if (e.startTime >= state.start) state.long = Math.max(state.long, e.duration);
    }
  });
  observer.observe({ type: 'longtask', buffered: true });
  setInterval(() => {
    const memory = (performance as Performance & { memory: { usedJSHeapSize: number } }).memory;
    state.peak = Math.max(state.peak, memory.usedJSHeapSize);
  }, 25);

  function visible(id: string) {
    const el = document.querySelector<HTMLElement>('[data-testid="' + id + '"]');
    if (!el || !el.getClientRects().length || getComputedStyle(el).visibility !== 'visible'
      || el.matches(':disabled') || el.closest('[inert]')) return false;
    return !(el instanceof HTMLSelectElement) || !!el.querySelector('option:enabled');
  }

  let target: 'navigation' | 'library' | 'workbench' = 'navigation';
  let frame: number;
  function observe() {
    let ready: WebStep | undefined;
    if (target === 'navigation') {
      if (visible('wasm-status')) {
        if (visible('skip-intro')) ready = 'cold';
        else if (visible('review-json-input')) ready = 'return';
      }
    } else if (visible(target === 'library' ? 'lib-model-item' : 'workbench-model-select')) ready = target;
    if (ready) state.ready[ready] = performance.now() - state.start;
    else frame = requestAnimationFrame(observe);
  }
  frame = requestAnimationFrame(observe);
  window.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    const id = event.target.closest('[data-testid]')?.getAttribute('data-testid');
    if (id !== 'nav-library' && id !== 'nav-workbench') return;
    target = id === 'nav-library' ? 'library' : 'workbench';
    state.start = performance.now();
    state.long = 0;
    delete state.ready[target];
    performance.clearResourceTimings();
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(observe);
  }, true);
}
