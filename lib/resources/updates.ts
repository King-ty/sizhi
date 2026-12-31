import { componentOf, extensions, type Extension, type Inventory } from './manifest.ts';
import { pendingDownload } from './network.ts';

export interface ResourceUse {
  file: string;
  digest: string;
  upstreamCommit: string;
  schema: number;
}

export function usageOf(target: Inventory, file: string): ResourceUse {
  return { file, digest: target.hashes[file], upstreamCommit: target.upstreamCommit, schema: target.files[file].schema };
}

export function validUsage(data: unknown): data is ResourceUse {
  const u = data as ResourceUse;
  try { componentOf(u.file); } catch { return false; }
  return typeof u.file === 'string' && /^[a-f0-9]{64}$/.test(u.digest)
    && typeof u.upstreamCommit === 'string' && Number.isSafeInteger(u.schema);
}

/** Only observed identifiers are considered. Do not infer use from the full release list. */
export function planUpdates(target: Inventory, history: readonly ResourceUse[], installed: readonly Extension[] = []) {
  const plan = { same: [] as string[], changed: [] as string[], unavailable: [] as string[], skipped: [] as string[] };
  const observed = new Map(history.filter(validUsage).map(item => [item.file, item]));
  for (const [file, used] of observed) {
    const current = target.files[file];
    if (!current) plan.unavailable.push(file);
    else if (extensions.includes(current.component as Extension) && !installed.includes(current.component as Extension)) plan.skipped.push(file);
    else if (used.digest === target.hashes[file] && used.schema === current.schema) plan.same.push(file);
    else plan.changed.push(file);
  }
  return plan;
}

export interface UpdateProgress {
  total: number;
  completed: number;
  remaining: string[];
  unavailable: string[];
}
export async function updateUsed(
  target: Inventory, history: readonly ResourceUse[],
  acquire: (file: string) => Promise<'reused' | 'updated'>,
  installed?: readonly Extension[],
  onProgress?: (state: UpdateProgress) => void,
) {
  const plan = planUpdates(target, history, installed);
  const reused: string[] = [];
  const updated: string[] = [];
  const failed: string[] = [];
  const todo = [...plan.same, ...plan.changed];
  const remaining = new Set(todo);
  const report = () => onProgress?.({ total: todo.length, completed: reused.length + updated.length,
    remaining: [...remaining], unavailable: plan.unavailable });
  report();
  for (const file of todo) {
    try {
      // Even unchanged content must still exist and pass verification.
      const result = await acquire(file);
      (result === 'reused' ? reused : updated).push(file);
      remaining.delete(file);
    } catch (e) {
      if (pendingDownload(e)) throw e;
      failed.push(file);
    }
    report();
  }
  return { target: target.identity, reused, updated, failed, skipped: plan.skipped, unavailable: plan.unavailable };
}
