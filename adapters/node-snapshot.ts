import { fileURLToPath } from 'node:url';
import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import type { PortableBuild, SnapshotHost } from '../lib/snapshot/format.ts';
import { sha256HexBytes } from './node-resource-sources.ts';
import { localInventory } from './node-resource-inventory.ts';
import { nodeProofHost } from './node-proof.ts';

declare global {
  var __SIZHI_PORTABLE__: PortableBuild | undefined;
}

let development: PortableBuild | undefined;
export async function portableProgram(): Promise<PortableBuild> {
  if (globalThis.__SIZHI_PORTABLE__) return globalThis.__SIZHI_PORTABLE__;
  if (!development) {
    const { portableBuild } = await import(new URL('../scripts/portable-build.mjs', import.meta.url).href);
    const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
    development = portableBuild(localInventory(publicDir)) as PortableBuild;
  }
  return development;
}

export async function nodeSnapshotHost(source: ResourceSource): Promise<SnapshotHost> {
  return { source, build: await portableProgram(), create: nodeProofHost(source).create, hash: sha256HexBytes };
}
