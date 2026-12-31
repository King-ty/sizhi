import type { ArticleNodeInfo, LawGraphEngine, ModelOutLink } from './types.ts';
import { decodeArticleBucket, decodeModelBucket, hashBucketKey } from './codec.ts';
import { joinRelPath } from '../bridge/resource-source.ts';

export interface GraphPackManifest {
  format: 'sizhi-law-graph-packs';
  version: 2;
  upstreamCommit: string;
  corpusContentHash?: string;
  bucketCount: number;
  modelBuckets: Record<string, { file: string; sha256: string; bytes: number }>;
  articleBuckets: Record<string, { file: string; sha256: string; bytes: number }>;
  stats?: Record<string, number>;
}

export interface ByteSourceWithHash {
  readBytes(relPath: string): Promise<Uint8Array>;
}

export function hashGraphPackForCheck(bytes: Uint8Array, expectedSha: string, shaFn: (b: Uint8Array) => string): void {
  const actual = shaFn(bytes);
  if (actual !== expectedSha) {
    throw new Error(`图分片 SHA-256 校验失败（fail-closed）：期望 ${expectedSha.slice(0, 12)}…，实得 ${actual.slice(0, 12)}…`);
  }
}

export class ShardedLawGraphEngine implements LawGraphEngine {
  private readonly modelCache = new Map<number, Promise<Map<string, ModelOutLink[]>>>();
  private readonly articleCache = new Map<number, Promise<Map<string, ArticleNodeInfo>>>();
  private readonly bucketCount: number;
  private readonly resources: ByteSourceWithHash;
  private readonly manifest: GraphPackManifest;
  private readonly shaFn: (b: Uint8Array) => string;
  private readonly dataBase: string;

  constructor(opts: { resources: ByteSourceWithHash; manifest: GraphPackManifest; sha256HexFn: (b: Uint8Array) => string; dataBase?: string }) {
    this.resources = opts.resources;
    this.manifest = opts.manifest;
    this.bucketCount = opts.manifest.bucketCount || 64;
    this.shaFn = opts.sha256HexFn;
    this.dataBase = opts.dataBase ?? 'model-data';
  }

  private async fetchVerified(file: string, expectedSha: string): Promise<Uint8Array> {
    const bytes = await this.resources.readBytes(joinRelPath(this.dataBase, file));
    hashGraphPackForCheck(bytes, expectedSha, this.shaFn);
    return bytes;
  }

  private loadModelBucket(bucketIdx: number): Promise<Map<string, ModelOutLink[]>> {
    let p = this.modelCache.get(bucketIdx);
    if (!p) {
      p = (async () => {
        const entry = this.manifest.modelBuckets[String(bucketIdx)];
        if (!entry) return new Map<string, ModelOutLink[]>();
        const bytes = await this.fetchVerified(entry.file, entry.sha256);
        const decoded = decodeModelBucket(bytes);
        const map = new Map<string, ModelOutLink[]>();
        for (const item of decoded) map.set(item.modelId, item.links);
        return map;
      })();
      this.modelCache.set(bucketIdx, p);
      p.catch(() => { if (this.modelCache.get(bucketIdx) === p) this.modelCache.delete(bucketIdx); });
    }
    return p;
  }

  private loadArticleBucket(bucketIdx: number): Promise<Map<string, ArticleNodeInfo>> {
    let p = this.articleCache.get(bucketIdx);
    if (!p) {
      p = (async () => {
        const entry = this.manifest.articleBuckets[String(bucketIdx)];
        if (!entry) return new Map<string, ArticleNodeInfo>();
        const bytes = await this.fetchVerified(entry.file, entry.sha256);
        const decoded = decodeArticleBucket(bytes);
        const map = new Map<string, ArticleNodeInfo>();
        for (const item of decoded) map.set(item.articleKey, item);
        return map;
      })();
      this.articleCache.set(bucketIdx, p);
      p.catch(() => { if (this.articleCache.get(bucketIdx) === p) this.articleCache.delete(bucketIdx); });
    }
    return p;
  }

  async getModelLinks(modelIds: string[]): Promise<Map<string, ModelOutLink[]>> {
    const out = new Map<string, ModelOutLink[]>();
    const neededBuckets = new Set<number>();
    for (const id of modelIds) neededBuckets.add(hashBucketKey(id, this.bucketCount));
    await Promise.all([...neededBuckets].map((b) => this.loadModelBucket(b)));
    for (const id of modelIds) {
      const bucket = hashBucketKey(id, this.bucketCount);
      const m = this.modelCache.get(bucket) ? await this.modelCache.get(bucket)! : undefined;
      out.set(id, m?.get(id) ? [...m.get(id)!] : []);
    }
    return out;
  }

  async getArticleNodes(articleKeys: string[]): Promise<Map<string, ArticleNodeInfo>> {
    const out = new Map<string, ArticleNodeInfo>();
    const neededBuckets = new Set<number>();
    for (const k of articleKeys) {
      if (k.startsWith('external:')) continue;
      neededBuckets.add(hashBucketKey(k, this.bucketCount));
    }
    await Promise.all([...neededBuckets].map((b) => this.loadArticleBucket(b)));
    for (const k of articleKeys) {
      if (k.startsWith('external:')) continue;
      const bucket = hashBucketKey(k, this.bucketCount);
      const m = this.articleCache.get(bucket) ? await this.articleCache.get(bucket)! : undefined;
      const node = m?.get(k);
      if (node) out.set(k, { ...node, mainModelIds: [...node.mainModelIds], citesOut: node.citesOut.map((c) => ({ ...c })), citedBy: node.citedBy.map((c) => ({ ...c })) });
    }
    return out;
  }

  async findArticlePaths(fromArticleKeys: string[], maxDepth: number, limit = 500): Promise<Array<{ fromArticleKey: string; toArticleKey: string; pathKeys: string[] }>> {
    const { MultiDirectedGraph } = await import('graphology');
    const depthCap = Math.min(Math.max(1, Math.floor(maxDepth)), 5);
    const startSet = [...new Set(fromArticleKeys.filter((k) => k && !k.startsWith('external:')))];
    if (startSet.length === 0) return [];
    // Pre-fetch reachable article nodes up to depthCap to build a graphology subgraph for path queries
    const toFetch = new Set<string>(startSet);
    let frontier = startSet;
    for (let d = 0; d < depthCap; d++) {
      const nodesMap = await this.getArticleNodes(frontier);
      const next: string[] = [];
      for (const k of frontier) {
        for (const c of nodesMap.get(k)?.citesOut || []) {
          const nx = c.articleKey;
          if (!toFetch.has(nx)) { toFetch.add(nx); next.push(nx); }
        }
      }
      frontier = next;
      if (frontier.length === 0 || toFetch.size > 20000) break;
    }
    const allNodes = await this.getArticleNodes([...toFetch]);
    const g = new MultiDirectedGraph();
    for (const key of allNodes.keys()) {
      if (!g.hasNode(key)) g.addNode(key);
    }
    const seenPair = new Set<string>();
    for (const [key, node] of allNodes) {
      for (const c of node.citesOut) {
        const nx = c.articleKey;
        const pk = `${key}::${nx}`;
        if (allNodes.has(nx) && !seenPair.has(pk)) {
          seenPair.add(pk);
          g.addDirectedEdge(key, nx, { kind: 'cites' });
        }
      }
    }

    const results: Array<{ fromArticleKey: string; toArticleKey: string; pathKeys: string[] }> = [];
    for (const start of startSet) {
      if (!g.hasNode(start)) continue;
      const queue: string[][] = [[start]];
      while (queue.length > 0 && results.length < limit) {
        const path = queue.shift()!;
        const cur = path[path.length - 1];
        if (path.length - 1 >= depthCap) continue;
        for (const nx of g.outNeighbors(cur)) {
          if (results.length >= limit) break;
          if (path.includes(nx)) continue;
          const nextPath = [...path, nx];
          results.push({ fromArticleKey: start, toArticleKey: nx, pathKeys: nextPath });
          queue.push(nextPath);
        }
      }
    }
    return results;
  }
}

export function parseGraphPackManifest(raw: unknown): GraphPackManifest {
  if (!raw || typeof raw !== 'object') throw new Error('图分包清单格式非法');
  const m = raw as Partial<GraphPackManifest>;
  if (m.format !== 'sizhi-law-graph-packs' || m.version !== 2) throw new Error('图分包清单 format/version 不受支持，请更新或重建已核对法条版次的图资源。');
  if (typeof m.bucketCount !== 'number' || m.bucketCount < 1) throw new Error('图分包清单缺少有效 bucketCount');
  if (!m.modelBuckets || typeof m.modelBuckets !== 'object' || !m.articleBuckets || typeof m.articleBuckets !== 'object') {
    throw new Error('图分包清单缺少分桶索引');
  }
  return m as GraphPackManifest;
}

export async function loadGraphPackManifest(resources: ByteSourceWithHash & { readJson?: (rel: string) => Promise<unknown> }, dataBase = 'model-data'): Promise<GraphPackManifest> {
  const rel = joinRelPath(dataBase, 'graph-pack-index.json');
  let raw: unknown;
  if (resources.readJson) {
    raw = await resources.readJson(rel);
  } else {
    raw = JSON.parse(new TextDecoder('utf-8').decode(await resources.readBytes(rel)));
  }
  return parseGraphPackManifest(raw);
}

export async function createShardedLawGraphEngine(opts: {
  resources: ByteSourceWithHash & { readJson?: (rel: string) => Promise<unknown> };
  sha256HexFn: (b: Uint8Array) => string;
  dataBase?: string;
}): Promise<ShardedLawGraphEngine> {
  const dataBase = opts.dataBase ?? 'model-data';
  const manifest = await loadGraphPackManifest(opts.resources, dataBase);
  return new ShardedLawGraphEngine({ resources: opts.resources, manifest, sha256HexFn: opts.sha256HexFn, dataBase });
}
