import type { SearchEngineKind } from '../lib/search/types.ts';
import { extensions, type Extension } from '../lib/resources/manifest.ts';
import { extensionTarget } from '../lib/resources/extensions.ts';
import { importComponent, maxComponentBytes } from '../adapters/component-archive.ts';
import { localHost, localRequest } from './local-host.ts';
import { browserExtensions, webResources } from './versioned-resources.ts';

const prefKey = 'sizhi.search-engine.v1';
export const sqliteReadyKey = 'sizhi.webSqliteEngineReady';
type EngineReply = { defaultEngine: SearchEngineKind };
export type ComponentAction = 'install' | 'update' | 'import' | 'remove';
export interface ComponentStatus {
  id: Extension;
  installed: boolean;
  broken: boolean;
  bundled: boolean;
  available: boolean;
  targetVersion?: string;
  targetUpstream?: string;
  state: 'incompatible' | 'installed' | 'bundled' | 'missing';
}

export async function defaultEngine(): Promise<SearchEngineKind> {
  if (localHost) return (await localRequest<EngineReply>('/api/components/preference')).defaultEngine;
  try { return localStorage.getItem(prefKey) === 'sqlite-fts5' ? 'sqlite-fts5' : 'scan'; }
  catch { return 'scan'; }
}

export async function chooseEngine(engine: SearchEngineKind) {
  if (localHost) await localRequest('/api/components/preference', engine);
  else localStorage.setItem(prefKey, engine);
}

export async function componentList(): Promise<EngineReply & { components: ComponentStatus[] }> {
  if (localHost) return localRequest('/api/components');
  const components: ComponentStatus[] = [];
  for (const id of extensions) {
    const m = browserExtensions[id];
    const installed = await webResources().hasComponent(id);
    components.push({ id, installed, broken: false, bundled: false, available: !!m, targetVersion: m?.applicationVersion,
      targetUpstream: m?.upstreamCommit, state: installed ? 'installed' : 'missing' });
  }
  return { defaultEngine: await defaultEngine(), components };
}

export async function manageComponent(id: Extension, action: ComponentAction, archive?: Blob) {
  if (action === 'import' && (!archive?.size || archive.size > maxComponentBytes(id))) throw new Error('请选择大小不超过 ' + (maxComponentBytes(id) >> 20) + ' MiB 的组件包。');
  let deferred = false;
  if (localHost) {
    await localRequest(`/api/components/${id}/${action}`, archive ?? '', id);
  } else {
    if (action === 'remove') deferred = (await webResources().removeComponent(id)).deferred;
    else {
      const files = archive ? await importComponent(archive, extensionTarget(browserExtensions, id)) : undefined;
      await webResources().installComponent(id, files);
    }
    if (id === 'sqlite' && !deferred) {
      try {
        if (action === 'remove') localStorage.removeItem(sqliteReadyKey);
        else localStorage.setItem(sqliteReadyKey, '1');
      } catch { /* A cache entry and a saved preference are independent. */ }
    }
  }
  window.dispatchEvent(new CustomEvent('sizhi-component', { detail: { id, action } }));
  return { deferred };
}
