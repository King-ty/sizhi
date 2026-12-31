import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { inventoryPath } from '../lib/resources/manifest.ts';
import { sharedLoad } from '../lib/bridge/shared-load.ts';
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
  keyFor?: (file: string) => string;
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
  private readonly hashes: () => Promise<Record<string, string>>;
  private readonly keyFor: (file: string) => string;
  private readonly pending = new Map<string, Promise<Uint8Array>>();

  constructor(opts: CachedHttpSourceOptions) {
    this.baseUrl = opts.baseUrl;
    this.cacheDir = path.resolve(opts.cacheDir);
    this.offline = Boolean(opts.offline);
    this.name = opts.name || `http-cache:${opts.baseUrl}${this.offline ? ':offline' : ''}`;
    this.fetchFn = opts.fetchFn;
    this.permit = opts.permit;
    this.verify = opts.verify;
    if (opts.memoryOnly) this.memory = new Map();
    this.keyFor = opts.keyFor ?? (file => file);
    this.hashes = sharedLoad(async () => ({ ...await opts.loadHashes?.(), ...opts.hashes }));
  }

  private async expectedHashFor(norm: string) {
    if (norm === inventoryPath) return undefined;
    return (await this.hashes())[norm];
  }

  private cachePaths(norm: string, legacy = false) {
    const dataPath = resolveSafeLocalPath(this.cacheDir, legacy ? norm : this.keyFor(norm));
    return { dataPath, metaPath: `${dataPath}.sizhi-meta.json` };
  }

  private readCachedVerified(norm: string, legacy = false): Uint8Array | null {
    const { dataPath, metaPath } = this.cachePaths(norm, legacy);
    try {
      if (!fs.lstatSync(dataPath, { throwIfNoEntry: false })?.isFile() || !fs.lstatSync(metaPath).isFile()) return null;
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (legacy && norm === inventoryPath && meta.url !== resolveHttpUrl(this.baseUrl, norm)) return null;
      if (meta.sourceId && !this.verify && meta.sourceId !== this.sourceId()) return null;
      const bytes = fs.readFileSync(dataPath);
      if (meta.size !== bytes.length || sha256HexBytes(bytes) !== meta.sha256) return null;
      return bytes;
    } catch { return null; }
  }

  private sourceId() { return sha256HexBytes(Buffer.from(this.baseUrl)); }

  async cachedFile(file: string): Promise<Uint8Array | null> {
    const norm = normalizeRelPath(file);
    const old = !this.memory && this.keyFor(norm) !== norm;
    const primary = this.memory ? this.memory.get(norm) : this.readCachedVerified(norm);
    const cached = primary ?? (old ? this.readCachedVerified(norm, true) : null);
    if (!cached) return null;
    const hash = await this.expectedHashFor(norm);
    if (hash && sha256HexBytes(cached) !== hash) return null;
    try { this.verify?.(norm, cached); } catch { return null; }
    if (!primary) await this.save(norm, cached);
    return cached;
  }

  async readBytes(relPath: string, fresh = false): Promise<Uint8Array> {
    const norm = normalizeRelPath(relPath);
    const key = `${norm}:${fresh}`;
    const existing = this.pending.get(key);
    if (existing) return existing;
    const pending = this.load(norm, fresh);
    this.pending.set(key, pending);
    try { return await pending; }
    finally { if (this.pending.get(key) === pending) this.pending.delete(key); }
  }

  private async load(norm: string, fresh: boolean) {
    const cached = fresh ? null : await this.cachedFile(norm);
    if (cached) return cached;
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
    return this.save(norm, bytes);
  }

  async save(file: string, bytes: Uint8Array) {
    const norm = normalizeRelPath(file);
    const { dataPath, metaPath } = this.cachePaths(norm);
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
    const tmpMeta = `${metaPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
    try {
      fs.writeFileSync(tmpData, bytes, { flag: 'wx', mode: 0o600 });
      fs.writeFileSync(tmpMeta, JSON.stringify({ sourceId: this.sourceId(), sha256: actualSha, size: bytes.byteLength }), { flag: 'wx', mode: 0o600 });
      fs.renameSync(tmpData, dataPath);
      fs.renameSync(tmpMeta, metaPath);
    } finally {
      fs.rmSync(tmpData, { force: true });
      fs.rmSync(tmpMeta, { force: true });
    }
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
