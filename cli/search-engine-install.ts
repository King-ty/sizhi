// Keep the original SQLite entry points on the shared component store.
import type { ComponentOptions } from '../adapters/node-components.ts';
import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import type { HostOptions } from './contracts.ts';
import path from 'node:path';
import { installedInfo, installPath, fetchComponent, saveComponent } from '../adapters/node-components.ts';

export function defaultSqliteInstallDir(bridgeOpts: ComponentOptions = {}) {
  return installPath('sqlite', bridgeOpts);
}

export function resolveTargetInstallDir(opts: HostOptions = {}) {
  const explicit = opts.installDir || opts.bridgeOpts?.installDir || process.env.SIZHI_SEARCH_SQLITE_DIR || '';
  if (explicit) return { installDir: path.resolve(explicit), explicit: true };
  return { installDir: defaultSqliteInstallDir(opts.bridgeOpts || {}), explicit: false };
}

export function getInstalledSqliteInfo(installRoot: string) {
  return installedInfo('sqlite', path.resolve(installRoot));
}

export async function installSqliteFromSource({ installRoot, source }: { installRoot: string; source: ResourceSource }) {
  const payload = await fetchComponent(source, 'sqlite');
  return { ok: true, ...saveComponent('sqlite', path.resolve(installRoot), payload) };
}
