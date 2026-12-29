import type { IncomingMessage } from 'node:http';
import { maxComponentBytes } from '../adapters/component-archive.ts';
import { describeComponent, installComponent, uninstallComponent } from '../adapters/node-component-service.ts';
import type { CatalogSource } from '../adapters/node-catalog-source.ts';
import { readPreferences, setSearchEngine } from '../adapters/node-network.ts';
import { RequestInputError } from '../adapters/request-schema.ts';
import { extensions } from '../lib/resources/manifest.ts';
import { asExtension } from '../lib/resources/extensions.ts';
import type { ComponentOptions } from '../adapters/node-components.ts';

async function body(req: IncomingMessage, limit: number) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw new RequestInputError('组件请求大小超出限制。');
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}

export async function componentRequest(req: IncomingMessage, path: string, source: CatalogSource, opts: ComponentOptions) {
  const endpoint = '/api/components';
  const preference = () => ({ ok: true, defaultEngine: readPreferences().searchEngine ?? 'scan' });
  if (req.method === 'GET' && path === endpoint) {
    return { ...preference(), components: extensions.map(id => describeComponent(source, id, opts)) };
  }
  if (path === endpoint + '/preference' && req.method === 'GET') return preference();
  if (req.method !== 'POST' || req.headers['x-sizhi-confirm'] !== 'component') {
    throw new RequestInputError('请在本地组件管理页确认操作。');
  }
  if (path === endpoint + '/preference') {
    const value = (await body(req, 32)).toString('utf8');
    if (value !== 'scan' && value !== 'sqlite-fts5') throw new RequestInputError('检索偏好取值无效。');
    setSearchEngine(value);
    return preference();
  }
  const match = /^\/api\/components\/(sqlite|proof|z3)\/(install|update|import|remove)$/.exec(path);
  if (!match || match[1] !== req.headers['x-sizhi-selected-extension']) throw new RequestInputError('组件选择或操作不匹配。');
  const id = asExtension(match[1]);
  const action = match[2];
  if (action === 'import') {
    const archive = await body(req, maxComponentBytes);
    await installComponent(source, id, opts, archive);
  } else {
    await body(req, 0);
    if (action === 'remove') uninstallComponent(source, id, opts);
    else await installComponent(source, id, opts);
  }
  return { ...preference(), item: describeComponent(source, id, opts) };
}
