import { canonicalJson, sha256Hex } from '../selfcheck/sha256.ts';

export const inventoryPath = 'model-data/resource-hashes.json';
export const baseComponents = ['models', 'corpus', 'wasm', 'scan', 'graph', 'basis'] as const;
export const extensions = ['sqlite', 'z3', 'proof'] as const;
export type Extension = typeof extensions[number];
export type Component = typeof baseComponents[number] | Extension;

export const profiles = {
  small: [],
  standard: baseComponents,
  full: [...baseComponents, ...extensions],
  sqlite: ['sqlite'], z3: ['z3'], proof: ['proof'],
  developer: [...baseComponents, 'sqlite', 'z3'],
  legacy: ['models', 'corpus', 'wasm'],
  metadata: ['models', 'corpus'],
} as const satisfies Record<string, readonly Component[]>;
export type Profile = keyof typeof profiles;

export const anchors: Record<Component, string[]> = {
  models: ['model-data/models-index.json'],
  corpus: ['model-data/corpus-registry.json', 'model-data/corpus-bundle.json'],
  wasm: ['wasm/wasm-packs.json'],
  scan: ['model-data/search-packs/articles-text.json.gz', 'model-data/search-packs/models-text.json.gz'],
  graph: ['model-data/graph-pack-index.json'],
  basis: ['model-data/law-basis.json'],
  sqlite: ['model-data/search-sqlite/pack-index.json'],
  z3: ['wasm-z3/z3_bridge.mjs', 'wasm-z3/z3_bridge.wasm'],
  proof: ['proof/index.json'],
};
export const dependencies: Record<Component, Component[]> = {
  models: [], corpus: [], wasm: ['models'], scan: ['models', 'corpus'], graph: ['models', 'corpus'],
  basis: ['corpus'], sqlite: ['scan'], z3: ['wasm'], proof: ['wasm'],
};

export function profileName(input: string): Profile {
  if (!Object.hasOwn(profiles, input)) throw new Error(`未知发行规格 ${input}`);
  return input as Profile;
}

export function componentOf(file: string): Component {
  if (!/^[a-zA-Z0-9._/-]+$/.test(file) || file.split('/').some(s => !s || s === '.' || s === '..')) {
    throw new Error('非法资源相对路径。');
  }
  for (const [component, roots] of Object.entries(anchors)) {
    if (roots.includes(file)) return component as Component;
  }
  if (/^model-data\/spec-packs\/[^/]+\.json$/.test(file)) return 'models';
  if (/^model-data\/corpus-packs\/[^/]+\.json$/.test(file)) return 'corpus';
  if (/^model-data\/graph-packs\/[^/]+\.bin$/.test(file)) return 'graph';
  if (/^model-data\/search-sqlite\/[^/]+\.(?:wasm|sqlite\.gz|mjs)$/.test(file)) return 'sqlite';
  if (/^wasm\/[^/]+\.(?:wasm|mjs)$/.test(file)) return 'wasm';
  if (/^proof\/[\w./-]+\.(?:wasm|json|mjs|gz|bin)$/.test(file)) return 'proof';
  throw new Error(`未声明的资源类型 ${file}`);
}

export interface ResourceEntry {
  component: Component;
  bytes: number;
  schema: number;
}
export interface BuildStats {
  models: number;
  laws: number;
  corpusFiles: number;
  articleRecords?: number;
  wasmPacks: number;
  linked?: number;
}
export interface Inventory {
  format: 'sizhi-resource-hashes';
  version: 2;
  applicationVersion: string;
  upstreamCommit: string;
  stats: BuildStats;
  files: Record<string, ResourceEntry>;
  hashes: Record<string, string>;
  components: Partial<Record<Component, { requires: Component[]; files: number; bytes: number }>>;
  identity: string;
}

export function inventoryIdentity(inventory: Inventory) {
  return sha256Hex(canonicalJson({ ...inventory, identity: undefined }));
}

export function readInventory(raw: unknown, expected?: { identity?: string; upstreamCommit?: string }): Inventory {
  const m = raw as Inventory;
  if (!m || m.format !== 'sizhi-resource-hashes' || m.version !== 2 || !m.applicationVersion || !m.upstreamCommit
    || !m.files || !m.hashes || !m.components || !m.stats) throw new Error('资源清单版本或内容不完整。');
  if (m.identity !== inventoryIdentity(m) || (expected?.identity && m.identity !== expected.identity)) throw new Error('资源清单摘要不匹配。');
  if (expected?.upstreamCommit && m.upstreamCommit !== expected.upstreamCommit) throw new Error('资源清单与预期上游版本不同。');
  if (Object.keys(m.files).length !== Object.keys(m.hashes).length) throw new Error('校验摘要与资源数量不一致。');
  if (![m.stats.models, m.stats.laws, m.stats.corpusFiles, m.stats.wasmPacks, m.stats.linked ?? 0, m.stats.articleRecords ?? 0]
    .every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('资源统计无效。');
  const actual = componentDetails(m.files);
  if (canonicalJson(actual) !== canonicalJson(m.components)) throw new Error('组件声明与实际清单不同。');
  for (const [file, row] of Object.entries(m.files)) {
    if (!row || row.component !== componentOf(file) || !Number.isSafeInteger(row.bytes) || row.bytes <= 0
      || row.schema !== 1 || !/^[a-f0-9]{64}$/.test(m.hashes[file])) throw new Error(`无效资源描述 ${file}`);
  }
  return m;
}

export function componentDetails(files: Inventory['files']): Inventory['components'] {
  const details: Inventory['components'] = {};
  for (const [name, row] of Object.entries(files)) {
    const c = componentOf(name);
    const info = details[c] ??= { requires: dependencies[c], files: 0, bytes: 0 };
    info.files++;
    info.bytes += row.bytes;
  }
  return details;
}

export function filesFor(m: Inventory, profile: Profile): string[] {
  const required = new Set<Component>(profiles[profile]);
  const list = Object.keys(m.files).filter(file => required.has(m.files[file].component));
  const missing = [...required].flatMap(c => anchors[c]).filter(file => !m.files[file]);
  if (missing.length) throw new Error(`${profile} 清单缺少必需项 ${missing.join('、')}`);
  return list.sort();
}

export function selectInventory(m: Inventory, profile: Profile): Inventory {
  const files: Inventory['files'] = {}, hashes: Inventory['hashes'] = {};
  for (const file of filesFor(m, profile)) {
    files[file] = m.files[file];
    hashes[file] = m.hashes[file];
  }
  const next = { ...m, files, hashes, components: componentDetails(files), identity: '' };
  next.identity = inventoryIdentity(next);
  return next;
}

/** A package can offer a component which has not been installed or instantiated. */
export function componentStatus(m: Inventory, installed: ReadonlySet<string>, loaded: ReadonlySet<Component> = new Set()) {
  return [...baseComponents, ...extensions].map(component => {
    const files = Object.keys(m.files).filter(f => m.files[f].component === component);
    const offered = anchors[component].every(f => m.files[f]);
    const local = offered && files.every(f => installed.has(f));
    return { component, offered, installed: local, loaded: loaded.has(component), requires: dependencies[component] };
  });
}
