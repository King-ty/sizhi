import type { ArticleNodeInfo, CiteRef, EdgeKind, ModelOutLink, SupportRoleName } from './types.ts';

// Compact deterministic binary bucket codec (v2): string pool + LEB128 varints, multi-role lists and article-level cite refs.
// Header: magic 'SZGB' (4B), version u8 (3), bucketKind u8 (1=model, 2=article), stringCount varuint, strings...
const MAGIC = [0x53, 0x5a, 0x47, 0x42];
const CODEC_VERSION = 3;

const EDGE_KIND_TO_CODE: Record<EdgeKind, number> = { 'model-main': 0, 'model-supporting': 1, 'scope-note-mention': 2, 'article-cites': 3 };
const CODE_TO_EDGE_KIND: Record<number, EdgeKind> = { 0: 'model-main', 1: 'model-supporting', 2: 'scope-note-mention', 3: 'article-cites' };
const ROLE_TO_CODE: Record<SupportRoleName, number> = { none: 0, relatedProvision: 1, companionNorm: 2, authoritativeInterpretation: 3, historicalText: 4 };
const CODE_TO_ROLE: Record<number, SupportRoleName> = { 0: 'none', 1: 'relatedProvision', 2: 'companionNorm', 3: 'authoritativeInterpretation', 4: 'historicalText' };

export function hashBucketKey(key: string, bucketCount: number): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i) & 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
    h ^= (key.charCodeAt(i) >>> 8) & 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % bucketCount;
}

class BinWriter {
  private buf = new Uint8Array(4096);
  private len = 0;
  private utf8 = new TextEncoder();

  private ensure(extra: number) {
    if (this.len + extra <= this.buf.length) return;
    let next = this.buf.length * 2;
    while (next < this.len + extra) next *= 2;
    const nb = new Uint8Array(next);
    nb.set(this.buf.subarray(0, this.len));
    this.buf = nb;
  }

  u8(v: number) {
    this.ensure(1);
    this.buf[this.len++] = v & 0xff;
  }

  varuint(v: number) {
    let x = Math.max(0, Math.floor(v)) >>> 0;
    while (x >= 0x80) {
      this.u8((x & 0x7f) | 0x80);
      x >>>= 7;
    }
    this.u8(x);
  }

  bytes(b: Uint8Array) {
    this.ensure(b.length);
    this.buf.set(b, this.len);
    this.len += b.length;
  }

  string(s: string) {
    const b = this.utf8.encode(s);
    this.varuint(b.length);
    this.bytes(b);
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

class BinReader {
  private pos = 0;
  private utf8 = new TextDecoder('utf-8', { fatal: true });
  private buf: Uint8Array;
  constructor(buf: Uint8Array) { this.buf = buf; }

  u8(): number {
    if (this.pos >= this.buf.length) throw new Error('图分片二进制意外截断（u8 越界）');
    return this.buf[this.pos++];
  }

  varuint(): number {
    let result = 0;
    let shift = 0;
    for (let i = 0; i < 5; i++) {
      const b = this.u8();
      result |= (b & 0x7f) << shift;
      if (!(b & 0x80)) return result >>> 0;
      shift += 7;
    }
    throw new Error('图分片 varuint 编码非法');
  }

  string(): string {
    const len = this.varuint();
    if (this.pos + len > this.buf.length) throw new Error('图分片字符串长度越界');
    const s = this.utf8.decode(this.buf.subarray(this.pos, this.pos + len));
    this.pos += len;
    return s;
  }

  done(): boolean {
    return this.pos >= this.buf.length;
  }
}

function writeStringPool(w: BinWriter, pool: string[]) {
  w.varuint(pool.length);
  for (const s of pool) w.string(s);
}

function readStringPool(r: BinReader): string[] {
  const n = r.varuint();
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(r.string());
  return out;
}

class PoolBuilder {
  private map = new Map<string, number>();
  list: string[] = [];
  idx(s: string): number {
    const hit = this.map.get(s);
    if (hit !== undefined) return hit;
    const i = this.list.length;
    this.map.set(s, i);
    this.list.push(s);
    return i;
  }
}

export interface ModelBucketEntry { modelId: string; links: ModelOutLink[] }

export function encodeModelBucket(items: ModelBucketEntry[]): Uint8Array {
  const pool = new PoolBuilder();
  const prepared = [...items].sort((a, b) => a.modelId.localeCompare(b.modelId, 'en')).map((item) => {
    const modelIdx = pool.idx(item.modelId);
    const links = item.links.map((l) => {
      const roles = Array.isArray(l.roles) && l.roles.length > 0 ? l.roles : [l.role || 'none'];
      return {
        code: EDGE_KIND_TO_CODE[l.edgeKind] ?? 0,
        targetIdx: pool.idx(l.targetArticleKey),
        titleIdx: pool.idx(l.targetLawTitle),
        artIdx: pool.idx(l.targetArticle),
        roleCodes: roles.map((r) => ROLE_TO_CODE[r] ?? 0),
        evIdx: pool.idx(l.evidence || ''),
      };
    }).sort((a, b) => a.targetIdx - b.targetIdx || a.code - b.code);
    return { modelIdx, links };
  });
  const w = new BinWriter();
  for (const m of MAGIC) w.u8(m);
  w.u8(CODEC_VERSION);
  w.u8(1);
  writeStringPool(w, pool.list);
  w.varuint(prepared.length);
  for (const p of prepared) {
    w.varuint(p.modelIdx);
    w.varuint(p.links.length);
    for (const l of p.links) {
      w.varuint(l.code);
      w.varuint(l.targetIdx);
      w.varuint(l.titleIdx);
      w.varuint(l.artIdx);
      w.varuint(l.roleCodes.length);
      for (const rc of l.roleCodes) w.varuint(rc);
      w.varuint(l.evIdx);
    }
  }
  return w.finish();
}

export function decodeModelBucket(bytes: Uint8Array): ModelBucketEntry[] {
  const r = new BinReader(bytes);
  for (const m of MAGIC) { if (r.u8() !== m) throw new Error('图模型分片 magic 不匹配'); }
  if (r.u8() !== CODEC_VERSION) throw new Error('图分片编码版本不支持（需 codec v2）');
  if (r.u8() !== 1) throw new Error('图分片类型应为模型分桶');
  const pool = readStringPool(r);
  const count = r.varuint();
  const out: ModelBucketEntry[] = [];
  for (let i = 0; i < count; i++) {
    const modelIdx = r.varuint();
    const linkCount = r.varuint();
    const links: ModelOutLink[] = [];
    for (let j = 0; j < linkCount; j++) {
      const code = r.varuint();
      const targetIdx = r.varuint();
      const titleIdx = r.varuint();
      const artIdx = r.varuint();
      const rcLen = r.varuint();
      const roleCodes: number[] = [];
      for (let k = 0; k < rcLen; k++) roleCodes.push(r.varuint());
      const evIdx = r.varuint();
      const roles = (roleCodes.length > 0 ? roleCodes : [0]).map((rc) => CODE_TO_ROLE[rc] || 'none');
      links.push({
        edgeKind: CODE_TO_EDGE_KIND[code] || 'scope-note-mention',
        targetArticleKey: pool[targetIdx] ?? '',
        targetLawTitle: pool[titleIdx] ?? '',
        targetArticle: pool[artIdx] ?? '',
        role: roles.find((x) => x !== 'none') || roles[0] || 'none',
        roles,
        evidence: pool[evIdx] ?? '',
      });
    }
    out.push({ modelId: pool[modelIdx] ?? '', links });
  }
  if (!r.done()) throw new Error('图模型分片存在多余尾部字节');
  return out;
}

export type ArticleBucketItem = ArticleNodeInfo;

function encodeCiteRefs(list: CiteRef[], pool: PoolBuilder): Array<{ keyIdx: number; artIdx: number; srcArtIdx: number }> {
  return [...list]
    .sort((a, b) => a.articleKey.localeCompare(b.articleKey, 'en') || a.article.localeCompare(b.article, 'en') || (a.srcArticle || '').localeCompare(b.srcArticle || '', 'en'))
    .map((c) => ({ keyIdx: pool.idx(c.articleKey), artIdx: pool.idx(c.article || ''), srcArtIdx: pool.idx(c.srcArticle || '') }));
}

export function encodeArticleBucket(items: ArticleBucketItem[]): Uint8Array {
  const pool = new PoolBuilder();
  const prepared = [...items].sort((a, b) => a.articleKey.localeCompare(b.articleKey, 'en')).map((it) => ({
    keyIdx: pool.idx(it.articleKey),
    titleIdx: pool.idx(it.lawTitle),
    artIdx: pool.idx(it.article),
    models: [...it.mainModelIds].sort((a, b) => a.localeCompare(b, 'en')).map((m) => pool.idx(m)),
    citesOut: encodeCiteRefs(it.citesOut, pool),
    citedBy: encodeCiteRefs(it.citedBy, pool),
  }));
  const w = new BinWriter();
  for (const m of MAGIC) w.u8(m);
  w.u8(CODEC_VERSION);
  w.u8(2);
  writeStringPool(w, pool.list);
  w.varuint(prepared.length);
  for (const p of prepared) {
    w.varuint(p.keyIdx);
    w.varuint(p.titleIdx);
    w.varuint(p.artIdx);
    w.varuint(p.models.length);
    for (const m of p.models) w.varuint(m);
    w.varuint(p.citesOut.length);
    for (const c of p.citesOut) { w.varuint(c.keyIdx); w.varuint(c.artIdx); w.varuint(c.srcArtIdx); }
    w.varuint(p.citedBy.length);
    for (const c of p.citedBy) { w.varuint(c.keyIdx); w.varuint(c.artIdx); w.varuint(c.srcArtIdx); }
  }
  return w.finish();
}

export function decodeArticleBucket(bytes: Uint8Array): ArticleBucketItem[] {
  const r = new BinReader(bytes);
  for (const m of MAGIC) { if (r.u8() !== m) throw new Error('图法条分片 magic 不匹配'); }
  if (r.u8() !== CODEC_VERSION) throw new Error('图分片编码版本不支持（需 codec v3）');
  if (r.u8() !== 2) throw new Error('图分片类型应为法条分桶');
  const pool = readStringPool(r);
  const count = r.varuint();
  const out: ArticleBucketItem[] = [];
  for (let i = 0; i < count; i++) {
    const keyIdx = r.varuint();
    const titleIdx = r.varuint();
    const artIdx = r.varuint();
    const mc = r.varuint();
    const mainModelIds: string[] = [];
    for (let j = 0; j < mc; j++) mainModelIds.push(pool[r.varuint()] ?? '');
    const co = r.varuint();
    const citesOut: CiteRef[] = [];
    for (let j = 0; j < co; j++) {
      const ak = pool[r.varuint()] ?? '', a = pool[r.varuint()] ?? '', sa = pool[r.varuint()] ?? '';
      citesOut.push(sa ? { articleKey: ak, article: a, srcArticle: sa } : { articleKey: ak, article: a });
    }
    const cb = r.varuint();
    const citedBy: CiteRef[] = [];
    for (let j = 0; j < cb; j++) {
      const ak = pool[r.varuint()] ?? '', a = pool[r.varuint()] ?? '', sa = pool[r.varuint()] ?? '';
      citedBy.push(sa ? { articleKey: ak, article: a, srcArticle: sa } : { articleKey: ak, article: a });
    }
    out.push({ articleKey: pool[keyIdx] ?? '', lawTitle: pool[titleIdx] ?? '', article: pool[artIdx] ?? '', mainModelIds, citesOut, citedBy });
  }
  if (!r.done()) throw new Error('图法条分片存在多余尾部字节');
  return out;
}
