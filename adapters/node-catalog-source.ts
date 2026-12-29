import path from 'node:path';
import fs from 'node:fs';
import { type ResourceSource, normalizeRelPath } from '../lib/bridge/resource-source.ts';
import { componentOf, inventoryPath, readInventory, type Inventory } from '../lib/resources/manifest.ts';
import { downloadRequest, type DownloadPrompt } from '../lib/resources/network.ts';
import { sharedLoad } from '../lib/bridge/shared-load.ts';
import { authorizeResource, isOffline } from './node-network.ts';
import { CachedHttpSource, sha256HexBytes } from './node-resource-sources.ts';
import { updateUsed } from '../lib/resources/updates.ts';
import { ResourceUsage, catalogKey, contentKey } from './node-resource-usage.ts';
import application from '../package.json' with { type: 'json' };
import { resourceFile } from './node-resource-inventory.ts';
import { type FetchLike } from './resource-sources.ts';
import upstream from '../config/upstream.json' with { type: 'json' };

export interface CatalogOptions {
  baseUrl: string;
  cacheDir: string;
  localDir?: string;
  offline?: boolean;
  prompt?: DownloadPrompt;
  fetchFn?: FetchLike;
  memoryOnly?: boolean;
  identity?: string;
  refresh?: boolean;
  importOnly?: boolean;
  target?: Inventory;
  trackUsage?: boolean;
  overlay?: (file: string) => Uint8Array | null;
}

export function resourceAddress(source: string) {
  const url = new URL(source);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('资源地址必须是无凭据、查询参数和片段的 HTTP(S) 目录。');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.href;
}

/** One operation uses one catalogue. Missing files may only come from that catalogue. */
export class CatalogSource implements ResourceSource {
  readonly name: string;
  readonly baseUrl: string;
  readonly offline: boolean;
  readonly localDir?: string;
  readonly cache: CachedHttpSource;
  readonly inventory: () => Promise<Inventory>;
  private readonly identity?: string;
  private target?: Inventory;
  private overlay?: CatalogOptions['overlay'];
  readonly usage: ResourceUsage;
  readonly importOnly: boolean;

  constructor(opts: CatalogOptions) {
    this.localDir = opts.localDir;
    this.overlay = opts.overlay;
    this.usage = new ResourceUsage(opts.memoryOnly || opts.trackUsage === false ? undefined : opts.cacheDir);
    this.importOnly = Boolean(opts.importOnly);
    this.identity = opts.identity;
    this.baseUrl = resourceAddress(opts.baseUrl);
    this.offline = isOffline(opts.offline);
    this.name = `catalog:${this.localDir ?? ''}:${this.baseUrl}:${opts.cacheDir}:${this.offline}`;
    this.cache = new CachedHttpSource({
      baseUrl: this.baseUrl, cacheDir: opts.cacheDir, offline: this.offline,
      fetchFn: opts.fetchFn, memoryOnly: opts.memoryOnly,
      keyFor: file => file === inventoryPath ? catalogKey(this.baseUrl) : contentKey(file, this.target?.hashes[file] ?? ''),
      permit: async (file) => {
        if (this.importOnly) throw new Error(`本地导入缺少 ${file}，不请求远程来源。`);
        const target = this.target;
        await authorizeResource(downloadRequest(this.baseUrl, file, target?.files[file]?.bytes,
          file === inventoryPath ? this.identity : target?.hashes[file]), this.offline, opts.prompt);
      },
      verify: (file, bytes) => {
        if (file === inventoryPath) this.parse(bytes);
        else this.verify(file, bytes);
      },
    });
    this.inventory = sharedLoad(async () => {
      const local = this.localDir && fs.existsSync(path.join(this.localDir, inventoryPath))
        ? fs.readFileSync(resourceFile(this.localDir, inventoryPath)) : null;
      const data = opts.target ? new TextEncoder().encode(JSON.stringify(opts.target))
        : local ?? await this.cache.readBytes(inventoryPath, opts.refresh);

      this.target = this.parse(data);
      this.usage.lifetime.pin(this.target);
      return this.target;
    });
  }

  /** parse() rejects any other commit. An independent SQLite install can work
   * even when the small package has not yet fetched its first inventory. */
  async upstreamCommit() {
    if (this.localDir) return (await this.inventory()).upstreamCommit;
    return this.target?.upstreamCommit ?? upstream.commit;
  }

  private parse(bytes: Uint8Array) {
    const raw = JSON.parse(new TextDecoder().decode(bytes));
    if (raw?.applicationVersion !== application.version) throw new Error('清单与程序版本不同，请更新程序或选择匹配的资源包。');
    return readInventory(raw, { upstreamCommit: upstream.commit, identity: this.identity });
  }

  private verify(file: string, bytes: Uint8Array) {
    if (!this.target || this.target.files[file]?.bytes !== bytes.byteLength || this.target.hashes[file] !== sha256HexBytes(bytes)) {
      throw new Error(`资源 SHA-256 校验失败（fail-closed）：${file}`);
    }
  }

  async readBytes(relPath: string): Promise<Uint8Array> {
    const file = normalizeRelPath(relPath);
    if (file !== inventoryPath) {
      componentOf(file);
      const installed = this.overlay?.(file);
      if (installed) return installed;
    }
    const target = await this.inventory();
    if (file === inventoryPath) return new TextEncoder().encode(JSON.stringify(target));
    if (!Object.hasOwn(target.files, file)) {
      const c = componentOf(file);
      throw new Error(`本版清单未提供 ${c} 资源 ${file}。请安装匹配的组件。`);
    }
    const bytes = await this.local(file, target) ?? await this.cache.readBytes(file);
    this.usage.record(target, file);
    return bytes;
  }

  private async local(file: string, target: Inventory) {
    if (!this.localDir || !fs.existsSync(path.join(this.localDir, file))) return null;
    const bytes = await fs.promises.readFile(resourceFile(this.localDir, file));
    if (bytes.length === target.files[file].bytes && sha256HexBytes(bytes) === target.hashes[file]) return bytes;
    return null;
  }

  async updateUsed(onProgress?: Parameters<typeof updateUsed>[4]) {
    const target = await this.inventory();
    const result = await updateUsed(target, this.usage.list(), async file => {
      let outcome: 'reused' | 'updated' = 'reused';
      if (!await this.cache.cachedFile(file)) {
        const local = await this.local(file, target);
        if (local) await this.cache.save(file, local);
        else await this.cache.readBytes(file);
        outcome = 'updated';
      }
      this.usage.record(target, file);
      return outcome;
    }, undefined, onProgress);
    if (this.importOnly && !result.failed.length) await this.cache.save(inventoryPath, new TextEncoder().encode(JSON.stringify(target)));
    return result;
  }

  release() { this.usage.lifetime.release(); }

  async readJson(file: string) {
    if (file === inventoryPath) return this.inventory();
    return JSON.parse(new TextDecoder().decode(await this.readBytes(file)));
  }
}
