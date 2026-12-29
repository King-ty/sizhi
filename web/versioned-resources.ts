import { type ResourceSource, normalizeRelPath } from '../lib/bridge/resource-source.ts';
import { componentOf, inventoryPath, readInventory, type Inventory } from '../lib/resources/manifest.ts';
import { sharedLoad } from '../lib/bridge/shared-load.ts';
import { updateUsed, planUpdates, usageOf, validUsage, type ResourceUse } from '../lib/resources/updates.ts';
import { sha256Hex } from '../lib/selfcheck/sha256.ts';
import application from '../package.json';
import upstream from '../config/upstream.json';
import { resourceFetch, extensionFetch } from './resource-access.ts';

export const dataCacheName = 'sizhi-content-v2';
const ledgerPrefix = 'sizhi.resource.v2.';

async function matches(bytes: Uint8Array, file: string, target: Inventory) {
  if (target.files[file].bytes !== bytes.byteLength) return false;
  let hash: string;
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
    hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
  } else hash = sha256Hex(bytes);
  return hash === target.hashes[file];
}

function used(): ResourceUse[] {
  const items: ResourceUse[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(ledgerPrefix)) continue;
      const raw = JSON.parse(localStorage.getItem(key) || 'null');
      if (validUsage(raw) && key === ledgerPrefix + raw.file) items.push(raw);
    }
  } catch { /* Private browsing can disable storage. */ }
  return items;
}

/** A page stays on the same inventory. Every disk and network hit must match that inventory. */
export class WebCatalog implements ResourceSource {
  readonly name: string;
  private readonly base: string;
  private readonly pending = new Map<string, Promise<{ bytes: Uint8Array; reused: boolean }>>();
  private readonly cache = sharedLoad(async () => {
    try { return await caches.open(dataCacheName); } catch { return null; }
  });
  constructor(baseUrl: string) {
    this.base = baseUrl;
    this.name = `web-catalog:${baseUrl}`;
  }

  readonly inventory = sharedLoad(async () => {
    const res = await resourceFetch(new URL(inventoryPath, this.base).href);
    if (!res.ok) throw new Error(`无法核对资源清单，HTTP ${res.status}。`);
    const m = readInventory(await res.json(), { upstreamCommit: upstream.commit });
    if (m.applicationVersion !== application.version) throw new Error('资源与程序版本不同，请刷新或使用匹配的离线包。');
    if (res.headers.get('X-Sizhi-Network') !== 'offline') {
      const plan = planUpdates(m, used());
      if (plan.changed.length) {
        // Never fetch unused or unselected extensions merely because their version changed.
        setTimeout(() => { void this.refresh().catch(() => {}); }, 0);
      }
    }
    return m;
  });

  private async acquire(file: string, m: Inventory) {
    if (!Object.hasOwn(m.files, file)) throw new Error(`当前版本没有 ${file}。请检查组件安装。`);
    const cached = this.pending.get(file);
    if (cached) return cached;
    const p = this.load(file, m);
    this.pending.set(file, p);
    try {
      const result = await p;
      try { localStorage.setItem(ledgerPrefix + file, JSON.stringify(usageOf(m, file))); } catch { /* Optional usage record. */ }
      return result;
    } finally { this.pending.delete(file); }
  }

  private async load(file: string, target: Inventory) {
    const key = new URL(`.sizhi/objects/${target.hashes[file]}`, this.base).href;
    const storage = await this.cache();
    const hit = await storage?.match(key).catch(() => null);
    if (hit) {
      const bytes = new Uint8Array(await hit.arrayBuffer());
      if (await matches(bytes, file, target)) return { bytes, reused: true };
      await storage?.delete(key).catch(() => false);
    }
    const component = target.files[file].component;
    const url = new URL(file, this.base).href;
    const res = component === 'sqlite' || component === 'proof' || component === 'z3'
      ? await extensionFetch(url, component) : await resourceFetch(url);
    if (!res.ok) throw new Error(`读取 ${file} 失败，HTTP ${res.status}。`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!await matches(bytes, file, target)) throw new Error(`资源 SHA-256 校验失败 ${file}`);
    if (storage) {
      try { await storage.put(key, new Response(bytes)); } catch { /* Continue with verified memory only. */ }
    }
    return { bytes, reused: false };
  }

  async refresh() {
    const target = await this.inventory();
    return updateUsed(target, used(), async file => (await this.acquire(file, target)).reused ? 'reused' : 'updated');
  }

  async readBytes(rel: string): Promise<Uint8Array> {
    const file = normalizeRelPath(rel);
    if (file !== inventoryPath) componentOf(file);
    const target = await this.inventory();
    if (file === inventoryPath) return new TextEncoder().encode(JSON.stringify(target));
    return (await this.acquire(file, target)).bytes;
  }
  async readJson(file: string) {
    if (file === inventoryPath) return this.inventory();
    return JSON.parse(new TextDecoder().decode(await this.readBytes(file)));
  }
}

let catalog: WebCatalog | undefined;
export function webResources() {
  catalog ??= new WebCatalog(new URL(import.meta.env.BASE_URL || './', document.baseURI).href);
  return catalog;
}
