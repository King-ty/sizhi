// Keep the original SQLite entry points on the shared component store.
import path from 'node:path';
import { installedInfo, installPath, fetchComponent, saveComponent } from '../adapters/node-components.ts';

export function defaultSqliteInstallDir(bridgeOpts = {}) {
  return installPath('sqlite', bridgeOpts);
}

export function resolveTargetInstallDir(opts = {}) {
  const explicit = opts.installDir || opts.bridgeOpts?.installDir || process.env.SIZHI_SEARCH_SQLITE_DIR || '';
  if (explicit) return { installDir: path.resolve(explicit), explicit: true };
  return { installDir: defaultSqliteInstallDir(opts.bridgeOpts || {}), explicit: false };
}

export function getInstalledSqliteInfo(installRoot) {
  return installedInfo('sqlite', path.resolve(installRoot));
}

export async function installSqliteFromSource({ installRoot, source }) {
  const payload = await fetchComponent(source, 'sqlite');
  return { ok: true, ...saveComponent('sqlite', path.resolve(installRoot), payload) };
}
