import path from 'node:path';
import fs from 'node:fs';
import { type ResourceSource, normalizeRelPath } from '../lib/bridge/resource-source.ts';
import { componentOf, inventoryPath, readInventory, type Inventory } from '../lib/resources/manifest.ts';
import { downloadRequest, type DownloadPrompt } from '../lib/resources/network.ts';
import { sharedLoad } from '../lib/bridge/shared-load.ts';
import { authorizeResource, isOffline } from './node-network.ts';
import { CachedHttpSource, sha256HexBytes } from './node-resource-sources.ts';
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

  constructor(opts: CatalogOptions) {
    this.localDir = opts.localDir;
    this.identity = opts.identity;
    this.baseUrl = resourceAddress(opts.baseUrl);
    this.offline = isOffline(opts.offline);
    this.name = `catalog:${this.localDir ?? ''}:${this.baseUrl}:${opts.cacheDir}:${this.offline}`;
    this.cache = new CachedHttpSource({
      baseUrl: this.baseUrl, cacheDir: opts.cacheDir, offline: this.offline,
      fetchFn: opts.fetchFn, memoryOnly: opts.memoryOnly,
      permit: async (file) => {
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
      const data = local ?? await this.cache.readBytes(inventoryPath);
      this.target = this.parse(data);
      return this.target;
    });
  }

  private parse(bytes: Uint8Array) {
    const raw = JSON.parse(new TextDecoder().decode(bytes));
    return readInventory(raw, { upstreamCommit: upstream.commit, identity: this.identity });
  }

  private verify(file: string, bytes: Uint8Array) {
    if (!this.target || this.target.files[file]?.bytes !== bytes.byteLength || this.target.hashes[file] !== sha256HexBytes(bytes)) {
      throw new Error(`资源 SHA-256 校验失败（fail-closed）：${file}`);
    }
  }

  async readBytes(relPath: string): Promise<Uint8Array> {
    const file = normalizeRelPath(relPath);
    if (file !== inventoryPath) componentOf(file);
    const target = await this.inventory();
    if (file === inventoryPath) return new TextEncoder().encode(JSON.stringify(target));
    if (!Object.hasOwn(target.files, file)) {
      const c = componentOf(file);
      throw new Error(`本版清单未提供 ${c} 资源 ${file}。请安装匹配的组件。`);
    }
    if (this.localDir && fs.existsSync(path.join(this.localDir, file))) {
      const bytes = await fs.promises.readFile(resourceFile(this.localDir, file));
      if (bytes.length === target.files[file].bytes && sha256HexBytes(bytes) === target.hashes[file]) return bytes;
    }
    return this.cache.readBytes(file);
  }

  async readJson(file: string) {
    if (file === inventoryPath) return this.inventory();
    return JSON.parse(new TextDecoder().decode(await this.readBytes(file)));
  }
}
