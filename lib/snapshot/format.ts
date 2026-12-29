import type { ResourceSource } from '../bridge/resource-source.ts';
import type { WorkerPort } from '../proof/client.ts';
import type { SelfCheckReport } from '../selfcheck/types.ts';
import { sha256Hex, canonicalJson } from '../selfcheck/sha256.ts';
import { componentOf } from '../resources/manifest.ts';
import { parseExactJson } from '../bridge/model-arguments.ts';

export const maxArchiveBytes = 320 * 1024 * 1024;
export const maxExpandedBytes = 640 * 1024 * 1024;
export const maxJsonBytes = 32 * 1024 * 1024;
export const maxFiles = 1024;
export const maxFileBytes = 64 * 1024 * 1024;
export const encode = (text: string) => new TextEncoder().encode(text);
export const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
export const digest = (value: unknown) => sha256Hex(canonicalJson(value));
export const validHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export interface Origin {
  format: 'sizhi-portable-origin';
  version: 1;
  applicationVersion: string;
  upstreamCommit: string;
  program: string;
  files: Record<string, [number, string]>;
}
export interface PortableBuild {
  origin: Origin;
  program: string;
  trusted: string[];
}

export interface SnapshotHost extends ReplayHost {
  build: PortableBuild;
}

/** Offline verification needs only previously reviewed origins. */
export interface ReplayHost {
  build: Pick<PortableBuild, 'trusted'>;
  source: ResourceSource;
  create(script: Uint8Array): WorkerPort;
  hash(bytes: Uint8Array): string;
}
export type Members = Map<string, Uint8Array>;

export interface SnapshotManifest {
  format: 'sizhi-selfcheck-snapshot';
  version: 1;
  scope: 'environment' | 'full';
  origin: string;
  assets: string[];
  inputDigest: string;
  reportHash: string;
  reportDigest: string;
  checksDigest: string;
  factsDigest: string;
  versionsDigest: string;
}
export function summary(report: SelfCheckReport) {
  return {
    reportHash: report.reportHash, reportDigest: digest(report), checksDigest: digest(report.checks),
    factsDigest: digest(report.keyFacts), versionsDigest: digest({
      version: report.version, upstream: report.upstreamCommit, corpus: report.reproducibility.corpusContentHash,
    }),
  };
}

function readObject(data: Uint8Array, name: string) {
  if (!data?.byteLength || data.byteLength > maxJsonBytes) throw new Error(`快照的${name}缺失或过大。`);
  try { return parseExactJson(decode(data)); }
  catch { throw new Error(`无法读取快照的${name}。`); }
}

export function assetPath(path: string) {
  if (!['models', 'corpus', 'wasm'].includes(componentOf(path))) throw new Error('快照只能使用模型、语料及 Lean 运行资源。');
  return path;
}

export function verifyOrigin(origin: Origin, program: Uint8Array, host: ReplayHost) {
  if (origin?.format !== 'sizhi-portable-origin' || origin.version !== 1 || !host.build.trusted.includes(digest(origin))) {
    throw new Error('快照来源未受信任或运行时版本不兼容。请使用对应发行版的可信宿主。');
  }
  if (origin.program !== host.hash(program)) throw new Error('快照程序摘要不一致，拒绝执行。');
}

export function verifyAsset(file: string, bytes: Uint8Array, origin: Origin, host: ReplayHost) {
  const expected = origin.files[assetPath(file)];
  if (!expected || !bytes?.length || expected[0] !== bytes.byteLength || expected[1] !== host.hash(bytes)) {
    throw new Error(`运行资源与受信任版本不一致或缺件。${file}`);
  }
}

export function readSnapshot(files: Members, host: ReplayHost) {
  const get = (name: string) => {
    const bytes = files.get(name);
    if (!bytes) throw new Error(`快照缺少文件 ${name}。`);
    return bytes;
  };
  const manifest = readObject(get('snapshot.json'), '快照清单') as SnapshotManifest;
  if (manifest?.format !== 'sizhi-selfcheck-snapshot' || manifest.version !== 1
    || !['full', 'environment'].includes(manifest.scope) || !Array.isArray(manifest.assets)
    || manifest.assets.some(key => typeof key !== 'string')
    || manifest.assets.length !== new Set(manifest.assets).size || manifest.assets.length > maxFiles
    || ![manifest.origin, manifest.inputDigest, manifest.reportHash, manifest.reportDigest, manifest.factsDigest,
      manifest.checksDigest, manifest.versionsDigest].every(validHash)
    || Object.keys(manifest).length !== 11) throw new Error('快照清单格式或版本错误。');
  const program = get('runtime.mjs');
  const origin = readObject(get('origin.json'), '发行来源') as Origin;
  verifyOrigin(origin, program, host);
  if (manifest.origin !== digest(origin)) throw new Error('快照清单与发行来源不一致。');
  const assets = new Map<string, Uint8Array>();
  for (const file of manifest.assets) {
    const bytes = get('resources/' + file);
    verifyAsset(file, bytes, origin, host);
    assets.set(file, bytes);
  }
  const full = manifest.scope === 'full';
  const input = full ? readObject(get('case/input.json'), '原始论据包') : undefined;
  const report = full ? readObject(get('case/report.json'), '原始报告') as SelfCheckReport : undefined;
  if (files.size !== 3 + assets.size + (full ? 2 : 0)) throw new Error('快照包含清单以外的文件。');
  if (full && (digest(input) !== manifest.inputDigest || digest(report) !== manifest.reportDigest)) {
    throw new Error('快照内论据包或完整报告的摘要不一致。');
  }
  return { manifest, origin, program, assets, input, report };
}
