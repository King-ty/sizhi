import type { Release, Distribution } from '../cli/contracts.ts';
import type { BuildStats, Extension } from '../lib/resources/manifest.ts';

export type PackageId = Pick<Distribution, 'releaseId' | 'profile' | 'resourceIdentity'>;
export interface PackageOptions {
  profile?: string;
  platformTarget?: string;
  stageRoot?: string;
  outDir?: string;
  sqlite?: boolean;
  extensions?: boolean;
}

export interface PackageSummary extends Release {
  profile: 'standard' | 'full';
  resourceIdentity: string;
  stats: BuildStats;
  platformTarget: string;
  binName: string;
  bundleBytes: number;
  seaBinary: string;
  seaBytes: number;
  smallStageDir: string;
  offlineStageDir: string;
  smallTar: string;
  smallTarBytes: number;
  archiveHashes: Partial<Record<import('./delivery.ts').Package, string>>;
  offlineTar: string;
  offlineTarBytes: number;
  extensions?: Partial<Record<Extension, string>>;
  sqliteSearchPackTar?: string;
  sqliteSearchPackSha256?: string;
  sqliteSearchPackBytes?: number;
}

export interface PackageVerification {
  checks: Record<string, unknown>;
  timestampsNote: string;
  ok?: boolean;
  summaryMeta?: Pick<PackageSummary, 'seaBytes' | 'smallTarBytes' | 'offlineTarBytes'>;
}
export interface CheckContext {
  tmp: string;
  binName: string;
  summary: PackageSummary;
  report: PackageVerification;
}
export interface CommandOptions {
  timeoutMs?: number;
  cwd?: string;
  cleanCwd?: string;
  env?: Record<string, string>;
  homeDir?: string;
  tmpDir?: string;
}
export interface CommandResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error: string;
}

export interface SqliteInit {
  wasmBinary: Uint8Array;
  instantiateWasm(imports: WebAssembly.Imports, ready: (instance: WebAssembly.Instance) => void): WebAssembly.Exports;
  locateFile(): string;
}
