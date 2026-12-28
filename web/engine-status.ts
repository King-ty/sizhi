export type EngineStatus = 'idle' | 'loading' | 'ready' | 'error';
let status: EngineStatus = 'idle';
const changes = new Set<() => void>();

export function engineStatus() { return status; }
export function observeEngine(update: () => void) {
  changes.add(update);
  return () => { changes.delete(update); };
}
function publish(next: EngineStatus) {
  if (next === status) return;
  status = next;
  for (const update of changes) update();
}

let loading = 0;
let failed = false;

/** The status describes packs requested by a real task. It never initiates a fetch. */
export async function trackModule<T>(task: Promise<T>): Promise<T> {
  if (loading++ === 0) failed = false;
  publish('loading');
  try { return await task; }
  catch (e) { failed = true; throw e; }
  finally { if (!--loading) publish(failed ? 'error' : 'ready'); }
}
