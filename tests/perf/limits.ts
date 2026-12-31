import type { Task } from './measure.ts';

export const version = 1;
// v1 calibration included 14 fresh processes per scenario. Two independent
// rechecks guard against transient load. Values and examples in docs/performance.md.
export const minimumPairs = 7;
export const confirmations = 2;
export type Delivery = 'web' | 'small' | 'standard' | 'sqlite' | 'proof' | 'z3' | 'full';
export type Limit = { kind: 'max' | 'equal'; value: number }
  | { kind: 'higher' | 'lower'; fraction: number; floor: number };
type Limits = Record<string, Limit>;

const MiB = 1024 ** 2;
const max = (value: number): Limit => ({ kind: 'max', value });
const equal = (value: number): Limit => ({ kind: 'equal', value });
const higher = (fraction: number, floor: number): Limit => ({ kind: 'higher', fraction, floor });
const lower = (fraction: number, floor: number): Limit => ({ kind: 'lower', fraction, floor });
const peak = higher(0.35, 64 * MiB);

export function deliveries(task: Task): Delivery[] {
  if (task === 'web') return ['web'];
  if (task.startsWith('sqlite-fts5.')) return ['sqlite', 'full'];
  if (task === 'agents') return ['small', 'standard', 'full'];
  return ['web', 'small', 'standard', 'full'];
}

const web: Limits = { peakJsBytes: higher(0.4, 24 * MiB), external: equal(0), errors: equal(0) };
for (const [step, requests, bytes, data] of [
  ['cold', 5, 384 * 1024, 0], ['return', 20, 640 * 1024, 0],
  ['library', 12, 3 * MiB, 3], ['workbench', 8, MiB, 3],
] as const) {
  web[step + '.requests'] = max(requests);
  web[step + '.bytes'] = max(bytes);
  web[step + '.data'] = max(data);
  web[step + '.readyMs'] = higher(0.5, step === 'cold' ? 100 : 220);
  web[step + '.longTaskMs'] = higher(0.8, 160);
}
web['library.rows'] = max(40);
web['workbench.rows'] = max(41);

const agents: Limits = {
  'mcp.startMs': higher(0.5, 160), 'mcp.warmMs': higher(0.7, 5),
  'mcp.batchMs': higher(0.5, 180), 'mcp.peakBytes': peak, 'mcp.growthBytes': higher(0.6, 24 * MiB),
  'mcp.warmBytes': peak, 'mcp.longBytes': peak,
  'mcp.bytes': max(96 * 1024), identical: equal(16),
};
for (const [name, kib] of [['start', 12], ['pass', 24], ['reject', 24], ['batch', 176]] as const) {
  agents[name + '.peakBytes'] = peak;
  agents[name + '.ms'] = higher(0.5, name === 'start' ? 120 : 200);
  agents[name + '.bytes'] = max(kib * 1024);
}

const graph: Limits = { peakBytes: peak };
for (const [step, models, formulas] of [
  ['shared', 0, 8], ['constant', 0, 5], ['pair', 2, 3], ['parameter', 1, 2], ['layout', 0, 0],
] as const) {
  graph[step + '.models'] = equal(models);
  graph[step + '.formulas'] = equal(formulas);
  graph[step + '.ms'] = higher(0.6, step === 'shared' ? 100 : 4);
}

const collision: Limits = { peakBytes: peak, cancelMs: higher(0.8, 8) };
for (const [step, valid] of [['tri', 9], ['mixed', 42], ['combined', 378], ['cancelled', 64]] as const) {
  collision[step + '.valid'] = equal(valid);
  collision[step + '.errors'] = equal(0);
  collision[step + '.duplicates'] = equal(0);
  collision[step + '.ms'] = higher(0.6, step === 'tri' || step === 'mixed' ? 80 : 20);
  collision[step + '.perSecond'] = lower(0.5, valid * 2);
}

export function limits(task: Task): Limits {
  if (task === 'web') return web;
  if (task === 'agents') return agents;
  if (task === 'graph') return graph;
  if (task === 'collision') return collision;
  const sqlite = task.startsWith('sqlite-fts5.');
  const both = task.endsWith('.all');
  return {
    queriesMatched: equal(6), repeatReads: equal(0), packReads: equal(both ? 2 : 1),
    readBytes: max((sqlite ? (both ? 35 : 20) : (both ? 10 : 6)) * MiB),
    coldMs: higher(0.55, 200), hotMs: higher(0.75, 4), peakBytes: peak,
    liveRssBytes: peak, idleRssBytes: peak, liveMemoryBytes: peak,
    idleMemoryBytes: higher(0.5, 24 * MiB), heldBytes: higher(0.5, 24 * MiB),
    liveWasmBytes: peak, idleWasmBytes: higher(0.5, 8 * MiB),
  };
}
