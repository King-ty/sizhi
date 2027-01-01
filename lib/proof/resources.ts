import { preparePacks, type Manifest } from './packs.ts';
import type { ResourceSource } from '../bridge/resource-source.ts';
import { sha256Hex } from '../selfcheck/sha256.ts';
import { proofKernel } from './version.ts';

export const proofIndexPath = 'proof/index.json';
export const z3Script = 'wasm-z3/z3_bridge.mjs';
export const z3Wasm = 'wasm-z3/z3_bridge.wasm';
export type Pins = Partial<Record<string, string>>;
export interface ProofIndex {
  format: 'sizhi-proof-index';
  version: 1 | 2;
  unitScaling?: boolean;
  packs?: Pick<Manifest, 'shared' | 'shards'> & { slots?: number[][] };
  upstreamCommit: string;
  kernel: string;
  lean: string;
  models: [string, string][];
  environmentBytes: number;
  environmentSha256: string;
  files: { file: string; bytes: number; sha256: string }[];
}

const max: Record<string, number> = { 'declarations.gz': 32 << 20, 'kernel.wasm': 16 << 20, 'kernel.mjs': 2 << 20 };
const hex = (s: string) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);

export function parseProofIndex(data: unknown, upstream: string, ids: readonly string[] = []): ProofIndex {
  if ((data as Manifest | undefined)?.version === 2) return preparePacks(data as Manifest, upstream)(ids);
  const m = data as ProofIndex;
  if (!m || !upstream || m.format !== 'sizhi-proof-index' || m.version !== 1 || m.kernel !== proofKernel
    || m.lean !== '4.36.0' || m.upstreamCommit !== upstream || !Array.isArray(m.models) || !m.models.length
    || m.models.some(x => !Array.isArray(x) || x.length !== 2 || typeof x[0] !== 'string' || !hex(x[1]))
    || new Set(m.models.map(x => x[0])).size !== m.models.length
    || !Number.isSafeInteger(m.environmentBytes) || m.environmentBytes <= 0 || m.environmentBytes > 96 << 20
    || !hex(m.environmentSha256) || !Array.isArray(m.files) || m.files.length !== 3
    || m.files.some(x => !x || !Object.hasOwn(max, x.file) || !hex(x.sha256)
      || !Number.isSafeInteger(x.bytes) || x.bytes <= 0 || x.bytes > max[x.file])
    || new Set(m.files.map(x => x.file)).size !== 3) {
    throw new Error('证明组件与当前工具链、上游或协议不兼容。');
  }
  return m;
}

/** Installation must inventory every declared file, including packs that
 * a single proof will never request. Validate the entire index first. */
export function proofFiles(data: unknown, upstream: string): ProofIndex['files'] {
  const checked = parseProofIndex(data, upstream);
  if (checked.version === 1) return checked.files;
  const all = data as Manifest;
  return [...checked.files, all.shared, ...all.shards];
}

export async function digest(bytes: Uint8Array) {
  if (!globalThis.crypto?.subtle) return sha256Hex(bytes);
  const sum = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(sum)].map(x => x.toString(16).padStart(2, '0')).join('');
}

/** The script and the model-to-declaration table must be bound to this application build. */
export async function pinned(source: ResourceSource, file: string, hash?: string, length?: number) {
  if (!hash || !hex(hash)) throw new Error('当前程序没有与此组件匹配的构建摘要。');
  const bytes = await source.readBytes(file);
  if ((length !== undefined && length !== bytes.byteLength) || await digest(bytes) !== hash) {
    throw new Error('扩展资源与程序构建摘要不同，已拒绝加载。');
  }
  return bytes;
}

// The selector belongs to one analysis. Repeated goals reuse the checked
// directory without retaining any case input across requests.
export async function proofDirectory(source: ResourceSource, pins: Pins, commit: string) {
  const bytes = await pinned(source, proofIndexPath, pins[proofIndexPath]);
  if (bytes.length > 8 << 20) throw new Error('证明索引过大。');
  const payload = JSON.parse(new TextDecoder().decode(bytes));
  if (payload?.version === 2) return preparePacks(payload as Manifest, commit);
  const legacy = parseProofIndex(payload, commit);
  return (_ids: readonly string[]) => legacy;
}

export async function loadIndex(source: ResourceSource, pins: Pins, commit: string, ids: readonly string[] = []) {
  return (await proofDirectory(source, pins, commit))(ids);
}

async function expand(data: Uint8Array, length: number) {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  const result = new Uint8Array(length);
  let cursor = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      result.set(value, cursor);
      cursor += value.byteLength;
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (cursor !== length) throw new Error('证明环境大小不同。');
  return result;
}

export async function proofBytes(source: ResourceSource, index: ProofIndex, signal: AbortSignal) {
  async function read(name: string) {
    signal.throwIfAborted();
    const item = index.files.find(x => x.file === name)!;
    return pinned(source, 'proof/' + name, item.sha256, item.bytes);
  }
  // Sequential requests keep single-resource offline prompts unambiguous.
  const script = await read('kernel.mjs');
  const wasm = await read('kernel.wasm');
  if (index.packs) {
    const { shared, shards } = index.packs;
    async function raw(item: typeof shared) {
      signal.throwIfAborted();
      const bytes = await pinned(source, 'proof/' + item.file, item.sha256, item.bytes);
      signal.throwIfAborted();
      const data = await expand(bytes, item.rawBytes);
      if (await digest(data) !== item.rawSha256) throw new Error('证明分包摘要不一致。');
      return data;
    }
    const prefix = await raw(shared);
    const getPack = async (i: number) => {
      const file = shards[i];
      const data = new Uint8Array(file.environmentBytes);
      data.set(prefix);
      data.set(await raw(file), prefix.byteLength);
      if (await digest(data) !== file.environmentSha256) throw new Error('证明环境重组失败。');
      signal.throwIfAborted();
      return data;
    };
    return { script, wasm, data: await getPack(0), getPack, count: shards.length };
  }
  const data = await expand(await read('declarations.gz'), index.environmentBytes);
  if (await digest(data) !== index.environmentSha256) throw new Error('上游声明摘要不一致。');
  signal.throwIfAborted();
  return { script, wasm, data, count: 1, getPack: undefined };
}
