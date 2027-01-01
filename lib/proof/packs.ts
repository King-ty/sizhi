import { sha256Hex } from '../selfcheck/sha256.ts';
import { proofKernel } from './version.ts';
import type { ProofIndex } from './resources.ts';

type Item = { file: string; bytes: number; sha256: string };
type Data = Item & { rawBytes: number; rawSha256: string };
export type Pack = Data & { models: number; environmentBytes: number; environmentSha256: string };
export type Manifest = {
  format: 'sizhi-proof-index'; version: 2; upstreamCommit: string; kernel: string; lean: string;
  unitScaling?: boolean;
  models: [string, string, number][]; files: Item[]; shared: Data; shards: Pack[];
};
const hash = (s: string) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const size = (n: number, max: number) => Number.isSafeInteger(n) && n > 0 && n <= max;
const part = (p: Data, file: string) => p && p.file === file && hash(p.sha256) && hash(p.rawSha256)
  && size(p.bytes, 32 << 20) && size(p.rawBytes, 96 << 20);
const bad = () => new Error('证明分包索引不兼容，版本或模型位置不完整。');

/** Keep slot numbers global. Selection affects only the files loaded into the
 * worker. A missing model cannot be substituted by the first pack. */
export function preparePacks(m: Manifest, upstream: string) {
  if (!m || !upstream || m.version !== 2 || m.format !== 'sizhi-proof-index' || m.kernel !== proofKernel
    || (m.unitScaling !== undefined && typeof m.unitScaling !== 'boolean')
    || m.lean !== '4.36.0' || m.upstreamCommit !== upstream || !Array.isArray(m.models) || !m.models.length
    || !Array.isArray(m.shards) || !size(m.shards.length, 4096) || !part(m.shared, 'common.gz.bin')
    || !Array.isArray(m.files) || m.files.length !== 2
    || !['kernel.mjs', 'kernel.wasm'].every((file, i) => m.files.some(p => p && p.file === file
      && hash(p.sha256) && size(p.bytes, (i ? 16 : 2) << 20)))) throw bad();
  const byId = new Map<string, number>(), counts = m.shards.map(() => 0);
  for (const row of m.models) {
    if (!Array.isArray(row) || row.length !== 3 || typeof row[0] !== 'string' || !row[0]
      || byId.has(row[0]) || !hash(row[1]) || !Number.isSafeInteger(row[2])
      || row[2] < 0 || row[2] >= m.shards.length) throw bad();
    byId.set(row[0], byId.size);
    counts[row[2]]++;
  }
  for (const [i, s] of m.shards.entries()) {
    if (!part(s, 'pack-' + i + '.gz.bin') || !counts[i] || s.models !== counts[i]
      || s.environmentBytes !== s.rawBytes + m.shared.rawBytes
      || !size(s.environmentBytes, 96 << 20) || !hash(s.environmentSha256)) throw bad();
  }
  const models = m.models.map(([id, signature]): [string, string] => [id, signature]);
  return (ids: readonly string[]): ProofIndex => {
    const selected = new Map<number, Set<number>>();
    for (const id of ids) {
      const slot = byId.get(id);
      if (slot === undefined) throw new Error('证明目录缺少目标模型。');
      const pack = m.models[slot][2];
      const entries = selected.get(pack) ?? new Set<number>();
      entries.add(slot);
      selected.set(pack, entries);
    }
    // A local expression with no models still needs the common vocabulary.
    if (!selected.size) selected.set(0, new Set());
    const keys = [...selected.keys()].sort((a, b) => a - b);
    const shards = keys.map(i => m.shards[i]);
    // Reuse complete small environments. Broad requests would otherwise retain
    // every model in the library in the same memory-limited WASM worker.
    const slots = keys.length > 2 ? keys.map(i => [...selected.get(i)!].sort((a, b) => a - b)) : undefined;
    const environmentBytes = shards.reduce((total, pack) => total + pack.environmentBytes, 0);
    const hashes = shards.map(s => s.environmentSha256);
    const environmentSha256 = sha256Hex(JSON.stringify(slots ? { hashes, slots } : hashes));
    return {
      format: m.format, version: 2, kernel: m.kernel, upstreamCommit: upstream, lean: m.lean,
      models, files: m.files, ...(m.unitScaling === true ? { unitScaling: true } : {}),
      environmentBytes, environmentSha256, packs: { shared: m.shared, shards, slots },
    };
  };
}
