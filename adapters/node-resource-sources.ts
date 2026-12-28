import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import { normalizeRelPath } from '../lib/bridge/resource-source.ts';
import { resolveHttpUrl, type FetchLike } from './resource-sources.ts';

export function sha256HexBytes(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function resolveSafeLocalPath(rootDir: string, relPath: string): string {
  const norm = normalizeRelPath(relPath);
  const rootAbs = path.resolve(rootDir);
  const full = path.resolve(rootAbs, norm);
  if (full !== rootAbs && !full.startsWith(rootAbs + path.sep)) {
    throw new Error(`资源路径越界（fail-closed）：${relPath}`);
  }
  return full;
}

export interface LocalFsSourceOptions {
  rootDir: string;
  name?: string;
}

export class LocalFsSource implements ResourceSource {
  readonly name: string;
  readonly rootDir: string;

  constructor(opts: LocalFsSourceOptions | string) {
    const rootDir = typeof opts === 'string' ? opts : opts.rootDir;
    this.rootDir = path.resolve(rootDir);
    this.name = typeof opts === 'string' ? `local:${rootDir}` : (opts.name || `local:${rootDir}`);
  }

  pathFor(relPath: string): string {
    return resolveSafeLocalPath(this.rootDir, relPath);
  }

  async materializeFile(relPath: string): Promise<string> {
    const p = this.pathFor(relPath);
    if (!fs.existsSync(p)) throw new Error(`本地资源不存在：${relPath}`);
    return p;
  }

  async readJson(relPath: string): Promise<unknown> {
    const p = this.pathFor(relPath);
    let text: string;
    try {
      text = await fs.promises.readFile(p, 'utf8');
    } catch (e) {
      throw new Error(`本地资源不存在或不可读 ${relPath}：${e instanceof Error ? e.message : String(e)}`);
    }
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new Error(`本地资源不是合法 JSON ${relPath}：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async readBytes(relPath: string): Promise<Uint8Array> {
    const p = this.pathFor(relPath);
    try {
      const buf = await fs.promises.readFile(p);
      return new Uint8Array(buf);
    } catch (e) {
      throw new Error(`本地资源字节不可读 ${relPath}：${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

export interface CachedHttpSourceOptions {
  baseUrl: string;
  cacheDir: string;
  offline?: boolean;
  fetchFn?: FetchLike;
  permit?: (file: string) => Promise<void>;
  verify?: (file: string, data: Uint8Array) => void;
  memoryOnly?: boolean;
  loadHashes?: () => Promise<Record<string, string>>;
  hashes?: Record<string, string>;
  name?: string;
}

export class CachedHttpSource implements ResourceSource {
  readonly name: string;
  readonly baseUrl: string;
  readonly cacheDir: string;
  readonly offline: boolean;
  private readonly fetchFn?: FetchLike;
  private readonly permit?: CachedHttpSourceOptions['permit'];
  private readonly verify?: CachedHttpSourceOptions['verify'];
  private readonly memory?: Map<string, Uint8Array>;
  private readonly loadHashesFn?: () => Promise<Record<string, string>>;
  private hashesMap: Record<string, string>;
  private hashesLoaded: boolean;

  constructor(opts: CachedHttpSourceOptions) {
    this.baseUrl = opts.baseUrl;
    this.cacheDir = path.resolve(opts.cacheDir);
    this.offline = Boolean(opts.offline);
    this.name = opts.name || `http-cache:${opts.baseUrl}${this.offline ? ':offline' : ''}`;
    this.fetchFn = opts.fetchFn;
    this.permit = opts.permit;
    this.verify = opts.verify;
    if (opts.memoryOnly) this.memory = new Map();
    this.loadHashesFn = opts.loadHashes;
    this.hashesMap = { ...opts.hashes };
    this.hashesLoaded = Boolean(opts.hashes);
  }

  private async expectedHashFor(norm: string): Promise<string | undefined> {
    if (!this.hashesLoaded && this.loadHashesFn) {
      this.hashesLoaded = true;
      try {
        const h = await this.loadHashesFn();
        this.hashesMap = { ...h, ...this.hashesMap };
      } catch {
        // 哈希清单本身尚未就绪时，不阻塞 models-index.json / resource-hashes.json 等引导文件拉取
      }
    }
    return this.hashesMap[norm];
  }

  private cachePaths(norm: string): { dataPath: string; metaPath: string } {
    const dataPath = resolveSafeLocalPath(this.cacheDir, norm);
    return { dataPath, metaPath: `${dataPath}.sizhi-meta.json` };
  }

  private readCachedVerified(norm: string): Uint8Array | null {
    const { dataPath, metaPath } = this.cachePaths(norm);
    if (!fs.existsSync(dataPath) || !fs.existsSync(metaPath)) return null;
    try {
      const bytes = new Uint8Array(fs.readFileSync(dataPath));
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as { sha256?: string; size?: number };
      if (typeof meta.size === 'number' && meta.size !== bytes.byteLength) return null;
      if (meta.sha256 && sha256HexBytes(bytes) !== meta.sha256) return null;
      return bytes;
    } catch {
      return null;
    }
  }

  async readBytes(relPath: string): Promise<Uint8Array> {
    const norm = normalizeRelPath(relPath);
    const { dataPath, metaPath } = this.cachePaths(norm);
    const cached = this.memory ? this.memory.get(norm) : this.readCachedVerified(norm);
    if (cached) {
      try {
        this.verify?.(norm, cached);
        return cached;
      } catch { /* A cached file matching its own metadata may still be the wrong version. */ }
    }
    if (this.permit) await this.permit(norm);
    else if (this.offline) {
      throw new Error(`离线模式（--offline）下本地缓存未命中：${norm}。请先在联网环境运行一次拉取，或导入全量离线包后再试。`);
    }

    const url = resolveHttpUrl(this.baseUrl, norm);
    const doFetch = this.fetchFn || (globalThis.fetch as unknown as FetchLike | undefined);
    if (!doFetch) throw new Error('当前环境没有可用 fetch，无法按需拉取资源');
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await doFetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
    } catch (e) {
      throw new Error(`按需拉取资源网络异常 ${norm}：${e instanceof Error ? e.message : String(e)}`);
    }
    if (!res.ok) throw new Error(`按需拉取资源失败（HTTP ${res.status}）：${norm}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const actualSha = sha256HexBytes(bytes);
    const expectedSha = await this.expectedHashFor(norm);
    if (expectedSha && actualSha !== expectedSha) {
      throw new Error(`资源 SHA-256 校验失败（fail-closed，拒绝使用与缓存）：${norm}，期望 ${expectedSha}，实际 ${actualSha}`);
    }

    this.verify?.(norm, bytes);
    if (this.memory) {
      if (this.memory.size >= 48) this.memory.delete(this.memory.keys().next().value as string);
      this.memory.set(norm, bytes);
      return bytes;
    }
    fs.mkdirSync(path.dirname(dataPath), { recursive: true });
    const tmpData = `${dataPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
    fs.writeFileSync(tmpData, bytes);
    fs.renameSync(tmpData, dataPath);
    const tmpMeta = `${metaPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
    fs.writeFileSync(tmpMeta, JSON.stringify({ url, sha256: actualSha, size: bytes.byteLength, savedAt: new Date().toISOString() }), 'utf8');
    fs.renameSync(tmpMeta, metaPath);
    return bytes;
  }

  async materializeFile(relPath: string): Promise<string> {
    await this.readBytes(relPath);
    const norm = normalizeRelPath(relPath);
    return this.cachePaths(norm).dataPath;
  }

  async readJson(relPath: string): Promise<unknown> {
    const norm = normalizeRelPath(relPath);
    const bytes = await this.readBytes(norm);
    const text = new TextDecoder('utf-8').decode(bytes);
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new Error(`HTTP 资源不是合法 JSON ${norm}：${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
