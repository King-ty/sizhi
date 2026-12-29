import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The same driver exercises both checkouts. Only the worker's cwd changes.
interface Modules {
  'cli/node-runtime.mjs': typeof import('../../cli/node-runtime.mjs');
  'scripts/serve-dist.mjs': typeof import('../../scripts/serve-dist.mjs');
  'lib/logic-builder/presets.ts': typeof import('../../lib/logic-builder/presets.ts');
  'lib/logic-builder/incremental.ts': typeof import('../../lib/logic-builder/incremental.ts');
  'lib/collide/multi.ts': typeof import('../../lib/collide/multi.ts');
  'lib/collide/target-set.ts': typeof import('../../lib/collide/target-set.ts');
  'lib/collide/model-target.ts': typeof import('../../lib/collide/model-target.ts');
  'lib/collide/candidates.ts': typeof import('../../lib/collide/candidates.ts');
  'adapters/search-session.ts': typeof import('../../adapters/search-session.ts');
  'adapters/node-resource-sources.ts': typeof import('../../adapters/node-resource-sources.ts');
}

export function load<K extends keyof Modules>(file: K): Promise<Modules[K]> {
  return import(pathToFileURL(path.resolve(file)).href);
}

export interface Reading {
  series?: Record<string, number[]>;
  metrics: Record<string, number>;
  facts: Record<string, string>;
}

export function reading(): Reading {
  return { metrics: {}, facts: {} };
}

export async function settle() {
  await new Promise<void>(resolve => setImmediate(resolve));
  if (!global.gc) throw new Error('性能测量需要 --expose-gc');
  global.gc();
  // V8 reports reclaimed external buffers on the next collection.
  await new Promise<void>(resolve => setImmediate(resolve));
  global.gc();
  return process.memoryUsage();
}

export function elapsed(start: number) {
  return performance.now() - start;
}

export function peak() {
  return process.resourceUsage().maxRSS * 1024;
}
