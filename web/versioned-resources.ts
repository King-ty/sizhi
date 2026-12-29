import { type ResourceSource, normalizeRelPath } from '../lib/bridge/resource-source.ts';
import { extensionTarget, type ComponentFiles, verifyExtension } from '../lib/resources/extensions.ts';
import { localHost } from './local-host.ts';
import { type Extension, extensions, componentOf, inventoryPath, readInventory, type Inventory } from '../lib/resources/manifest.ts';
import { sharedLoad } from '../lib/bridge/shared-load.ts';
import { updateUsed, planUpdates, usageOf, validUsage, type ResourceUse } from '../lib/resources/updates.ts';
import { sha256Hex } from '../lib/selfcheck/sha256.ts';
import application from '../package.json';
import upstream from '../config/upstream.json';
import { resourceFetch, extensionFetch } from './resource-access.ts';

export const dataCacheName = 'sizhi-content-v2';
const ledgerPrefix = 'sizhi.resource.v2.';
export const browserExtensions = globalThis.__SIZHI_EXTENSIONS__ ?? {};

function pinned(file: string) {
  const component = componentOf(file) as Extension;
  return extensions.includes(component) ? extensionTarget(browserExtensions, component) : undefined;
}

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
      await this.remember(file, m);
      return result;
    } finally { this.pending.delete(file); }
  }

  private objectKey(digest: string) {
    return new URL(`.sizhi/objects/${digest}`, this.base).href;
  }

  private async remember(file: string, m: Inventory) {
    try {
      const key = ledgerPrefix + file;
      const prior = JSON.parse(localStorage.getItem(key) || 'null');
      const next = usageOf(m, file);
      localStorage.setItem(key, JSON.stringify(next));
      if (validUsage(prior) && prior.file === file && prior.digest !== next.digest && !used().some(u => u.digest === prior.digest)) {
        await (await this.cache())?.delete(this.objectKey(prior.digest));
      }
    } catch { /* Private browsing or a read-only origin. */ }
  }

  private async load(file: string, target: Inventory) {
    const key = this.objectKey(target.hashes[file]);
    const isExtension = extensions.includes(target.files[file].component as Extension);
    const storage = localHost && isExtension ? null : await this.cache();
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

  async hasComponent(id: Extension) {
    const target = browserExtensions[id];
    const storage = await this.cache();
    if (!storage || !target || localHost) return false;
    for (const name of Object.keys(target.files)) {
      const hit = await storage.match(this.objectKey(target.hashes[name]));
      if (!hit || !await matches(new Uint8Array(await hit.arrayBuffer()), name, target)) return false;
    }
    return true;
  }

  async installComponent(id: Extension, files?: ComponentFiles) {
    const target = extensionTarget(browserExtensions, id);
    const storage = await this.cache();
    if (!storage || localHost) throw new Error('当前浏览器无法持久缓存组件。请使用安全上下文或完整离线包。');
    if (files) {
      verifyExtension(target, files, sha256Hex);
      for (const [name, bytes] of files) {
        await storage.put(this.objectKey(target.hashes[name]), new Response(new Uint8Array(bytes)));
        await this.remember(name, target);
      }
    } else {
      for (const name of Object.keys(target.files)) await this.acquire(name, target);
    }
    if (!await this.hasComponent(id)) throw new Error('组件缓存校验失败。请检查可用空间和浏览器权限。');
  }

  async removeComponent(id: Extension) {
    const target = extensionTarget(browserExtensions, id);
    const storage = await this.cache();
    if (!storage || localHost) throw new Error('无法访问浏览器缓存。');
    for (const file of Object.keys(target.files)) {
      await storage.delete(this.objectKey(target.hashes[file]));
      localStorage.removeItem(ledgerPrefix + file);
    }
  }

  async refresh() {
    const target = await this.inventory();
    return updateUsed(target, used(), async file => (await this.acquire(file, target)).reused ? 'reused' : 'updated');
  }

  async readBytes(rel: string): Promise<Uint8Array> {
    const file = normalizeRelPath(rel);
    if (file === inventoryPath) return new TextEncoder().encode(JSON.stringify(await this.inventory()));
    const target = pinned(file) ?? await this.inventory();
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
