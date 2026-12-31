import path from 'node:path';
import { fileURLToPath } from 'node:url';
import application from '../package.json' with { type: 'json' };
import upstream from '../config/upstream.json' with { type: 'json' };
import { localInventory } from '../adapters/node-resource-inventory.ts';

export const currentRelease = { applicationVersion: application.version, upstreamCommit: upstream.commit };

// Diagnostics only. No HTTP, model runtime, QA data or filesystem paths in the response.
export function buildInfo(): import('./contracts.ts').BuildInfo {
  if (globalThis.__SIZHI_BUILD_INFO__) return globalThis.__SIZHI_BUILD_INFO__;
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
  try {
    const m = localInventory(dir, currentRelease);
    return { ...currentRelease, stats: m.stats, inventoryVersion: m.version };
  } catch {
    return { ...currentRelease, stats: null, inventoryVersion: null };
  }
}
