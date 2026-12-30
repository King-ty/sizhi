import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { checkResources, digestFile } from '../adapters/node-resource-inventory.ts';
import {
  extensions, filesFor, inventoryPath, profiles, readInventory, type Extension, type Inventory,
} from '../lib/resources/manifest.ts';
import type { PackageSummary } from './package-types.ts';
import { extractLocalArchive, inspectArchiveHeaders } from './portable-archive.mjs';

export type Package = 'small' | 'standard' | 'full' | Extension;
export const budgetVersion = 2;
const MiB = 1024 * 1024;
// Compressed archive, sum of regular files after extraction, both in MiB.
export const budgets: Record<Package, [number, number]> = {
  small: [64, 192], standard: [200, 768], full: [338, 824],
  sqlite: [40, 45], proof: [104, 108], z3: [14, 32],
};

// The sharded catalog replaces a single scalar-only declaration file. Give
// only the full archive the extra compressed allowance (104 - 12 MiB).
export function limitsFor(profile: Package, sharded: boolean): [number, number] {
  if (!sharded && profile === 'proof') return [12, 18];
  if (!sharded && profile === 'full') return [246, 824];
  return budgets[profile];
}
const violations = ['missing', 'unexpected', 'size', 'integrity', 'structure', 'qa'] as const;
export type Violation = typeof violations[number];
export class DeliveryError extends Error {
  declare profile: Package;
  declare reason: Violation;
  constructor(profile: Package, reason: Violation) {
    super(`交付检查失败，规格 ${profile}，原因 ${reason}。`);
    this.profile = profile;
    this.reason = reason;
  }
}

// Never copy exception messages, arbitrary error codes, arguments or raw
// stack traces into a CI log. Source lines refer to the recorded commit.
const systemCodes = new Set([
  'SERVICE_START', 'SERVICE_EXIT', 'ERR_ASSERTION', 'ENOENT', 'ENOSPC', 'EACCES', 'EPERM', 'EBUSY',
  'EADDRINUSE', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'ECONNREFUSED', 'UND_ERR_SOCKET', 'ABORT_ERR',
]);
const checkFiles = new Set([
  'delivery.ts', 'release.ts', 'verify-exe.mjs', 'verify-runtime.mjs', 'verify-cdn.mjs', 'package-local.mjs',
  'package-artifacts.mjs', 'portable-archive.mjs', 'fetch-artifacts.mjs', 'build-exe.mjs', 'release-privacy.mjs',
]);

export function deliveryDiagnostic(error: unknown): string {
  const codes = new Set<string>();
  const sites = new Set<string>();
  for (let i = 0; i < 3 && error instanceof Error; i++, error = error.cause) {
    if (error instanceof DeliveryError && typeof error.profile === 'string'
      && Object.hasOwn(budgets, error.profile) && violations.includes(error.reason)) {
      codes.add(error.profile + '.' + error.reason);
    }
    if ('code' in error && typeof error.code === 'string' && systemCodes.has(error.code)) codes.add(error.code);
    if (typeof error.stack !== 'string') continue;
    for (const frame of error.stack.split('\n').slice(1)) {
      if (sites.size === 3 || !frame.trimStart().startsWith('at ')) continue;
      const match = frame.match(/\/(?:scripts|tests\/perf)\/([a-z-]+\.(?:mjs|ts)):(\d{1,4}):\d+\)?$/);
      if (match && checkFiles.has(match[1])) sites.add(match[1] + ':' + match[2]);
    }
  }
  return [...codes, ...sites].join(' / ') || 'verification';
}

export interface ArchiveCheck {
  profile: Package;
  budgetVersion: number;
  maximumMiB: [number, number];
  compressedBytes: number;
  extractedBytes: number;
  sha256: string;
  files: number;
  resources: number;
  maximumJsonBytes: number;
  components: readonly string[];
}

function standalone(profile: Package): profile is Extension {
  return profile !== 'small' && profile !== 'standard' && profile !== 'full';
}

export function checkSize(profile: Package, compressed: number, expanded: number, sharded = true) {
  const [zip, raw] = limitsFor(profile, sharded);
  if (!Number.isSafeInteger(compressed) || !Number.isSafeInteger(expanded)
    || compressed <= 0 || expanded <= 0 || compressed > zip * MiB || expanded > raw * MiB) {
    throw new DeliveryError(profile, 'size');
  }
}

export function checkContents(profile: Package, files: Map<string, number>, inventory: Inventory, binary: string) {
  const optional = standalone(profile);
  const required = new Set(optional ? [] : [
    binary, 'package-info.json', 'install.sh', 'install.ps1', 'LICENSE',
    'README-PACKAGE.txt', 'THIRD_PARTY_NOTICES.md', 'web-ui/index.html', 'SHA256SUMS',
  ]);
  const prefix = optional ? '' : 'resources/';
  required.add(profile === 'small' ? 'runtime-index.json' : prefix + inventoryPath);
  const resources = filesFor(inventory, profile);
  for (const file of resources) {
    required.add(prefix + file);
    const size = files.get(prefix + file);
    if (size !== undefined && size !== inventory.files[file].bytes) throw new DeliveryError(profile, 'integrity');
  }
  let maximumJsonBytes = 0;
  for (const [name, bytes] of files) {
    if (/(?:^|\/)(?:qa-data|(?:manifest|catalog|verification-vectors)\.json|precompute-[^/]*)(?:\/|$)/i.test(name)) {
      throw new DeliveryError(profile, 'qa');
    }
    if (name.endsWith('.json')) maximumJsonBytes = Math.max(maximumJsonBytes, bytes);
    if (!required.delete(name) && (optional || !/^web-ui\/assets\/[\w.-]+\.(?:css|js)$/.test(name)
      || /sqlite3-(?:worker|opfs)/i.test(name))) throw new DeliveryError(profile, 'unexpected');
  }
  if (required.size || (!optional && ![...files.keys()].some(n => n.startsWith('web-ui/assets/') && n.endsWith('.js')))) {
    throw new DeliveryError(profile, 'missing');
  }
  if (maximumJsonBytes > 8 * MiB) throw new DeliveryError(profile, 'size');
  return { maximumJsonBytes, resources: resources.length, components: profiles[profile] };
}

function checkSums(dir: string, profile: Package, files: Map<string, number>) {
  const names = new Set(files.keys());
  names.delete('SHA256SUMS');
  for (const line of fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').trimEnd().split('\n')) {
    const match = /^([a-f0-9]{64})  (.+)$/.exec(line);
    if (!match || !names.delete(match[2]) || digestFile(path.join(dir, match[2])) !== match[1]) {
      throw new DeliveryError(profile, 'integrity');
    }
  }
  if (names.size) throw new DeliveryError(profile, 'missing');
}

// Only consume our own sealed build. The temporary directory is private and
// empty. No files from a build staging area are copied into it.
export async function extractDelivery(summary: PackageSummary, profile: Package, tmp: string, root: string) {
  const optional = standalone(profile);
  const src = optional ? summary.extensions?.[profile] : profile === 'small' ? summary.smallTar : summary.offlineTar;
  if (!src) throw new DeliveryError(profile, 'missing');
  const archive = path.resolve(root, src);
  const stat = fs.lstatSync(archive, { throwIfNoEntry: false });
  if (!stat?.isFile() || !fs.existsSync(archive + '.sha256')) throw new DeliveryError(profile, 'missing');
  if (stat.size > budgets[profile][0] * MiB) throw new DeliveryError(profile, 'size');
  const sha256 = digestFile(archive);
  if (summary.archiveHashes[profile] !== sha256
    || fs.readFileSync(archive + '.sha256', 'utf8').trimEnd() !== sha256 + '  ' + path.basename(archive)) {
    throw new DeliveryError(profile, 'integrity');
  }
  const layout = await inspectArchiveHeaders(archive, budgets[profile][1] * MiB);
  const base = optional ? '' : path.basename(archive, '.tar.gz');
  const files = new Map<string, number>();
  for (const [name, size] of layout.files) {
    if (base && !name.startsWith(base + '/')) throw new DeliveryError(profile, 'structure');
    files.set(base ? name.slice(base.length + 1) : name, size);
  }

  const prefix = optional ? '' : 'resources/';
  const sharded = files.has(prefix + 'proof/common.gz.bin') && files.has(prefix + 'proof/pack-0.gz.bin');
  checkSize(profile, stat.size, layout.bytes, sharded);
  const target = fs.mkdtempSync(path.join(tmp, profile + '-'));
  extractLocalArchive(archive, target);
  const dir = path.join(target, base);
  for (const [name, size] of files) {
    const item = fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false });
    if (!item?.isFile() || item.size !== size) throw new DeliveryError(profile, 'structure');
  }
  const expected = { applicationVersion: summary.applicationVersion, upstreamCommit: summary.upstreamCommit };
  const inventory = profile === 'small'
    ? readInventory(JSON.parse(fs.readFileSync(path.join(dir, 'runtime-index.json'), 'utf8')), expected)
    : checkResources(optional ? dir : path.join(dir, 'resources'), profile, expected);
  const content = checkContents(profile, files, inventory, summary.binName);
  if (profile === 'full' || profile === 'proof') {
    // Never infer eligibility for the larger allowance from filenames alone.
    const index = JSON.parse(fs.readFileSync(path.join(dir, prefix, 'proof/index.json'), 'utf8'));
    if (index.version !== (sharded ? 2 : 1)) throw new DeliveryError(profile, 'structure');
  }
  if (!optional) {
    checkSums(dir, profile, files);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'package-info.json'), 'utf8'));
    if (meta.format !== 'sizhi-package' || meta.version !== 1 || meta.profile !== profile
      || meta.applicationVersion !== expected.applicationVersion || meta.upstreamCommit !== expected.upstreamCommit
      || meta.resourceIdentity !== inventory.identity || !isDeepStrictEqual(meta.stats, summary.stats)
      || !isDeepStrictEqual(meta.components, profile === 'small' ? {} : inventory.components)
      || (profile !== 'small' && summary.resourceIdentity !== inventory.identity)) throw new DeliveryError(profile, 'integrity');
  }
  const check: ArchiveCheck = { profile, budgetVersion, maximumMiB: limitsFor(profile, sharded), compressedBytes: stat.size,
    extractedBytes: layout.bytes, sha256, files: files.size, ...content };
  return { dir, check };
}

export function targets(summary: PackageSummary, selected?: string): Package[] {
  if (!['standard', 'full'].includes(summary.profile)) throw new Error('未知构建规格。');
  if (!selected) return ['small', summary.profile, ...(summary.extensions ? extensions : [])];
  if (selected === 'small' || selected === summary.profile) return [selected];
  if (summary.extensions) for (const ext of extensions) if (selected === ext) return [ext];
  throw new Error('所选规格与打包产物不同。');
}
