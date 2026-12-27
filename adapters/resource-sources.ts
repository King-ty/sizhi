import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import { normalizeRelPath } from '../lib/bridge/resource-source.ts';

export type FetchLike = (input: string, init?: Record<string, unknown>) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  arrayBuffer: () => Promise<ArrayBuffer>;
}>;

export function resolveHttpUrl(baseUrl: string, relPath: string): string {
  const norm = normalizeRelPath(relPath);
  const base = String(baseUrl || '').trim();
  if (!base) throw new Error('baseUrl 不能为空');
  if (/^https?:\/\//i.test(base)) {
    const withSlash = base.endsWith('/') ? base : `${base}/`;
    return new URL(norm, withSlash).href;
  }
  return `${base.replace(/\/+$/, '')}/${norm}`;
}

export interface FetchResourceSourceOptions {
  baseUrl: string;
  fetchFn?: FetchLike;
  name?: string;
}

export class FetchResourceSource implements ResourceSource {
  readonly name: string;
  readonly baseUrl: string;
  private readonly fetchFn: FetchLike;

  constructor(opts: FetchResourceSourceOptions) {
    this.baseUrl = opts.baseUrl;
    this.name = opts.name || `fetch:${opts.baseUrl}`;
    const rawFetch = opts.fetchFn || (typeof globalThis.fetch === 'function' ? globalThis.fetch : undefined);
    if (!rawFetch) throw new Error('当前环境没有可用 fetch，请通过 fetchFn 注入');
    // 浏览器原生 fetch 必须以 window/globalThis 为 this 调用（否则 Illegal invocation），且不能被当作本实例的方法调用
    this.fetchFn = (input, init) => rawFetch.call(globalThis, input, init);
  }

  urlFor(relPath: string): string {
    return resolveHttpUrl(this.baseUrl, relPath);
  }

  async readJson(relPath: string): Promise<unknown> {
    const url = this.urlFor(relPath);
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await this.fetchFn(url);
    } catch (e) {
      throw new Error(`读取资源网络异常 ${relPath}：${e instanceof Error ? e.message : String(e)}`);
    }
    if (!res.ok) throw new Error(`读取资源失败（HTTP ${res.status}）：${relPath}`);
    return res.json();
  }

  async readBytes(relPath: string): Promise<Uint8Array> {
    const url = this.urlFor(relPath);
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await this.fetchFn(url);
    } catch (e) {
      throw new Error(`读取资源字节网络异常 ${relPath}：${e instanceof Error ? e.message : String(e)}`);
    }
    if (!res.ok) throw new Error(`读取资源字节失败（HTTP ${res.status}）：${relPath}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

export { FetchResourceSource as BrowserFetchSource };

export interface MemoryCachedResourceSourceOptions {
  inner: ResourceSource;
  maxEntries?: number;
  name?: string;
}

export class MemoryCachedResourceSource implements ResourceSource {
  readonly name: string;
  private readonly inner: ResourceSource;
  private readonly maxEntries: number;
  private cache = new Map<string, Promise<unknown>>();

  constructor(opts: MemoryCachedResourceSourceOptions) {
    this.inner = opts.inner;
    this.maxEntries = opts.maxEntries ?? 256;
    this.name = opts.name || `memory-cache(${opts.inner.name})`;
  }

  private wrap<T>(key: string, load: () => Promise<T>): Promise<T> {
    const existing = this.cache.get(key);
    if (existing) {
      this.cache.delete(key);
      this.cache.set(key, existing);
      return existing as Promise<T>;
    }
    const p = load();
    this.cache.set(key, p);
    if (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined && oldest !== key) this.cache.delete(oldest);
    }
    p.catch(() => {
      if (this.cache.get(key) === p) this.cache.delete(key);
    });
    return p;
  }

  readJson(relPath: string): Promise<unknown> {
    const norm = normalizeRelPath(relPath);
    return this.wrap(`json:${norm}`, () => this.inner.readJson(norm));
  }

  readBytes(relPath: string): Promise<Uint8Array> {
    const norm = normalizeRelPath(relPath);
    return this.wrap(`bytes:${norm}`, () => this.inner.readBytes(norm));
  }
}
