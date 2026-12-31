import type { RuntimeDeps } from '../lib/app/usecases.ts';
import type { ModelBridge } from '../lib/bridge/types.ts';
import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import type { WasmModuleFactory } from '../lib/bridge/wasm-module.ts';
import type { CatalogOptions } from '../adapters/node-catalog-source.ts';
import type { BuildStats, Inventory, Profile } from '../lib/resources/manifest.ts';

export interface HostResources extends ResourceSource {
  materializeFile?(file: string): Promise<string>;
  inventory?(): Promise<Inventory>;
  upstreamCommit?(): Promise<string>;
  readonly offline?: boolean;
}

export type GlueRegistry = Readonly<Record<string, WasmModuleFactory>>;
export interface BridgeOptions extends Partial<Pick<CatalogOptions, 'baseUrl' | 'cacheDir' | 'offline' | 'identity' | 'prompt' | 'fetchFn'>> {
  dependenceProof?: boolean;
  resources?: HostResources;
  resourcesDir?: string;
  installDir?: string;
  forceHttp?: boolean;
  bypassCache?: boolean;
  cacheKey?: string;
  indexBridge?: ModelBridge;
  glueRegistry?: GlueRegistry;
  glueLoader?: (file: string) => Promise<WasmModuleFactory>;
  maxCachedPacks?: number;
}

export interface HostOptions {
  root?: string;
  bridgeOpts?: BridgeOptions;
  installDir?: string;
  searchIdleMs?: number;
}

export interface RuntimeOptions extends HostOptions {
  getModels?: () => Promise<Pick<RuntimeDeps, 'bridge' | 'upstreamCommit'>>;
  getDeps?: () => Promise<RuntimeDeps>;
}

export interface Release {
  applicationVersion: string;
  upstreamCommit: string;
}
export interface Distribution extends Release {
  profile: Extract<Profile, 'small' | 'standard' | 'full'>;
  resourceIdentity: string;
  releaseId: string;
}
export type BuildInfo = Release & Partial<Distribution> & {
  stats: BuildStats | null;
  inventoryVersion: Inventory['version'] | null;
};

export interface CliIO {
  root?: string;
  inStream?: NodeJS.ReadableStream & { isTTY?: boolean };
  outStream?: NodeJS.WritableStream & { isTTY?: boolean };
  errStream?: NodeJS.WritableStream;
  askFn?: (question: string) => string | Promise<string>;
  isTTY?: boolean;
}

declare global {
  var __SIZHI_BUILD_INFO__: BuildInfo | undefined;
  var __SIZHI_BUNDLED__: boolean | undefined;
  var __SIZHI_VERSION__: string | undefined;
  var __SIZHI_EMBEDDED_SKILL_MD__: string | undefined;
  var __SIZHI_EMBEDDED_SKILL_EXAMPLES__: Readonly<Record<string, string>> | undefined;
}
