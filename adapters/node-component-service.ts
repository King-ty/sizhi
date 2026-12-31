import fs from 'node:fs';
import path from 'node:path';
import { type Extension, inventoryPath, selectInventory } from '../lib/resources/manifest.ts';
import { compareExtension, extensionTarget } from '../lib/resources/extensions.ts';
import { resourceFile, localInventory, digestFile } from './node-resource-inventory.ts';
import { CatalogSource } from './node-catalog-source.ts';
import { readPreferences } from './node-network.ts';
import {
  type ComponentOptions, archiveFiles, fetchComponent, installedInfo, installPath, nodeExtensions,
  removeComponent, saveComponent,
} from './node-components.ts';
import { forgetDownload } from './node-cache-lifetime.ts';

function builtIn(source: CatalogSource, id: Extension) {
  const dir = source.localDir;
  if (!dir || !fs.existsSync(path.join(dir, inventoryPath))) return false;
  const target = nodeExtensions()[id];
  if (!target) return false;
  try {
    compareExtension(target, selectInventory(localInventory(dir), id));
    return Object.keys(target.files).every(file => digestFile(resourceFile(dir, file)) === target.hashes[file]);
  } catch { return false; }
}

export function describeComponent(source: CatalogSource, id: Extension, opts: ComponentOptions = {}) {
  const info = installedInfo(id, installPath(id, opts), true);
  const bundled = builtIn(source, id);
  return {
    id, installed: info.installed, broken: info.broken, bundled, available: info.available,
    sizeBytes: info.sizeBytes, version: info.applicationVersion, upstreamCommit: info.upstreamCommit,
    targetVersion: info.targetVersion, targetUpstream: info.targetUpstream, identity: info.identity,
    targetIdentity: info.targetIdentity, installedAt: info.installedAt,
    defaultEngine: readPreferences().searchEngine ?? 'scan',
    state: info.broken ? 'incompatible' : info.installed ? 'installed' : bundled ? 'bundled' : 'missing',
  } as const;
}

/** File and origin selection belong only to the local caller. No URL or filesystem path comes from HTTP. */
export async function installComponent(source: CatalogSource, id: Extension, opts: ComponentOptions = {}, archive?: Uint8Array) {
  const target = extensionTarget(nodeExtensions(), id);
  const root = installPath(id, opts);
  const files = archive ? archiveFiles(id, archive) : await fetchComponent(new CatalogSource({
    baseUrl: source.baseUrl, localDir: source.localDir, offline: source.offline,
    cacheDir: source.cache.cacheDir, target, trackUsage: false,
  }), id);
  const info = saveComponent(id, root, files);
  clearComponentDownloads(source, id);
  return info;
}

function clearComponentDownloads(source: CatalogSource, id: Extension) {
  const target = nodeExtensions()[id];
  if (!target) return;
  for (const file of Object.keys(target.files)) {
    try { forgetDownload(source.cache.cacheDir, file, target.hashes[file]); }
    catch { /* An active reader may hold this file until the next update. */ }
  }
}

export function uninstallComponent(source: CatalogSource, id: Extension, opts: ComponentOptions = {}) {
  const count = removeComponent(id, installPath(id, opts));
  clearComponentDownloads(source, id);
  return count;
}
