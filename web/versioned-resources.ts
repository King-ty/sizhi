import { type ResourceSource, normalizeRelPath } from '../lib/bridge/resource-source.ts';
import { extensionTarget, type ComponentFiles, verifyExtension } from '../lib/resources/extensions.ts';
import { localHost } from './local-host.ts';
import { type Component, type Extension, extensions, componentOf, inventoryPath, readInventory, type Inventory } from '../lib/resources/manifest.ts';
import { sharedLoad } from '../lib/bridge/shared-load.ts';
import { updateUsed, planUpdates } from '../lib/resources/updates.ts';
import { ResourceOwnership } from './resource-ownership.ts';
import { sha256Hex } from '../lib/selfcheck/sha256.ts';
import application from '../package.json';
import upstream from '../config/upstream.json';
import { resourceFetch, extensionFetch } from './resource-access.ts';

export const dataCacheName = 'sizhi-content-v2';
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

/** A page stays on the same inventory. Every disk and network hit must match that inventory. */
export class WebCatalog implements ResourceSource {
  readonly name: string;
  private readonly base: string;
  private readonly ownership: ResourceOwnership;
  private maintenance?: Promise<void>;
  private switched = false;
  private readonly pending = new Map<string, Promise<{ bytes: Uint8Array; reused: boolean }>>();
  private readonly cache = sharedLoad(async () => {
    try { return await caches.open(dataCacheName); } catch { return null; }
  });
  constructor(baseUrl: string) {
    this.base = baseUrl;
    this.ownership = new ResourceOwnership(baseUrl);
    this.name = `web-catalog:${baseUrl}`;
  }

  readonly inventory = sharedLoad(async () => {
    const res = await resourceFetch(new URL(inventoryPath, this.base).href);
    if (!res.ok) throw new Error(`无法核对资源清单，HTTP ${res.status}。`);
    const m = readInventory(await res.json(), { upstreamCommit: upstream.commit });
    if (m.applicationVersion !== application.version) throw new Error('资源与程序版本不同，请刷新或使用匹配的离线包。');
    if (res.headers.get('X-Sizhi-Network') !== 'offline') {
      this.maintenance = this.upgrade(m).catch(() => { /* Keep the last verified copy. */ });
    }
    return m;
  });

  private async upgrade(m: Inventory) {
    const history = this.ownership.used();
    const plan = planUpdates(m, history);
    if (plan.changed.length) {
      // Do not fetch unselected extensions or block unrelated model reads.
      const result = await this.update(m);
      if (result.failed.length) return;
      // A memory-only read (for instance when quota is exhausted) does not
      // complete a durable switch to the new generation.
      const storage = await this.cache();
      if (!storage || !await this.present(storage, m, plan.changed)) return;
    }
    this.switched = true;
    if (!localHost) await this.collect(m);
  }

  async settled() {
    await this.inventory();
    await this.maintenance;
  }

  private async collect(m: Inventory, remove?: Extension, installed?: Extension) {
    const storage = await this.cache();
    if (!storage || localHost || !navigator.locks?.request) return { deferred: true };
    const live = new Map(Object.entries(m.hashes));
    for (const target of Object.values(browserExtensions)) {
      if (!target) continue;
      for (const [file, digest] of Object.entries(target.hashes)) {
        if (live.has(file) && live.get(file) !== digest) return { deferred: true };
        live.set(file, digest);
      }
    }
    const ready = new Map<Component, Promise<boolean>>();
    return this.ownership.collect(storage, live, id => {
      const ext = id as Extension;
      if (!extensions.includes(ext)) return Promise.resolve(this.switched);
      if (id === installed) return Promise.resolve(true);
      if (!ready.has(id)) ready.set(id, this.hasComponent(ext));
      return ready.get(id)!;
    }, remove);
  }

  private async acquire(file: string, m: Inventory) {
    if (!Object.hasOwn(m.files, file)) throw new Error(`当前版本没有 ${file}。请检查组件安装。`);
    const cached = this.pending.get(file);
    if (cached) return cached;
    const p = this.load(file, m);
    this.pending.set(file, p);
    try { return await p; }
    finally { this.pending.delete(file); }
  }

  private async load(file: string, target: Inventory) {
    const digest = target.hashes[file];
    const isExtension = extensions.includes(target.files[file].component as Extension);
    const storage = localHost && isExtension ? null : await this.cache();
    const coordinated = !!storage && !localHost && await this.ownership.protect(digest);
    const hit = storage && await this.ownership.cached(storage, digest).catch(() => null);
    if (hit) {
      const bytes = new Uint8Array(await hit.arrayBuffer());
      if (await matches(bytes, file, target)) {
        this.ownership.remember(file, target, coordinated && this.ownership.managed(hit));
        return { bytes, reused: true };
      }
      // A failed refetch must not delete the previous response.
    }
    const component = target.files[file].component;
    const url = new URL(file, this.base).href;
    const res = component === 'sqlite' || component === 'proof' || component === 'z3'
      ? await extensionFetch(url, component) : await resourceFetch(url);
    if (!res.ok) throw new Error(`读取 ${file} 失败，HTTP ${res.status}。`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!await matches(bytes, file, target)) throw new Error(`资源 SHA-256 校验失败 ${file}`);
    if (storage) {
      try {
        await this.ownership.store(storage, bytes, digest, coordinated);
        this.ownership.remember(file, target, coordinated);
      } catch { /* Continue with verified memory only. */ }
    } else if (localHost) this.ownership.remember(file, target, false);
    return { bytes, reused: false };
  }

  async hasComponent(id: Extension) {
    const target = browserExtensions[id];
    const storage = await this.cache();
    if (!storage || !target || localHost) return false;
    return this.present(storage, target, Object.keys(target.files));
  }

  private async present(storage: Cache, target: Inventory, files: string[]) {
    for (const name of files) {
      const hit = await this.ownership.cached(storage, target.hashes[name]);
      if (!hit || !await matches(new Uint8Array(await hit.arrayBuffer()), name, target)) return false;
    }
    return true;
  }

  async installComponent(id: Extension, files?: ComponentFiles) {
    const target = extensionTarget(browserExtensions, id);
    const storage = await this.cache();
    if (!storage || localHost) throw new Error('当前浏览器无法持久缓存组件。请使用安全上下文或完整离线包。');
    await this.settled();
    if (files) {
      verifyExtension(target, files, sha256Hex);
      for (const [name, bytes] of files) {
        const digest = target.hashes[name];
        const protectedHere = await this.ownership.protect(digest);
        await this.ownership.store(storage, new Uint8Array(bytes), digest, protectedHere);
        this.ownership.remember(name, target, protectedHere);
      }
    } else {
      for (const name of Object.keys(target.files)) await this.acquire(name, target);
    }
    if (!await this.hasComponent(id)) throw new Error('组件缓存校验失败。请检查可用空间和浏览器权限。');
    try {
      this.ownership.restore(target);
      await this.collect(await this.inventory(), undefined, id);
    } catch { /* Cleanup can wait for the next visit. */ }
  }

  async removeComponent(id: Extension) {
    const target = extensionTarget(browserExtensions, id);
    if (localHost || !await this.cache()) throw new Error('无法访问浏览器缓存。');
    await this.settled();
    if (Object.keys(target.files).some(name => this.pending.has(name))) {
      throw new Error('本页正在读取组件，请在使用结束后卸载。');
    }
    return this.collect(await this.inventory(), id);
  }

  private update(target: Inventory) {
    return updateUsed(target, this.ownership.used(), async file => (await this.acquire(file, target)).reused ? 'reused' : 'updated');
  }

  async refresh() {
    await this.settled();
    return this.update(await this.inventory());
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
