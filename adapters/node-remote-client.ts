import os from 'node:os';
import path from 'node:path';
import { CatalogSource } from './node-catalog-source.ts';
import { isOffline } from './node-network.ts';
import type { DownloadPrompt } from '../lib/resources/network.ts';
import { createRemoteRuntimeCore, type RemoteRuntimeClient } from './remote-runtime.ts';

export interface NodeRemoteClientOptions {
  baseUrl: string;
  cacheDir?: string;
  useMemoryCache?: boolean;
  offline?: boolean;
  prompt?: DownloadPrompt;
}

export async function createNodeRemoteClient(opts: NodeRemoteClientOptions): Promise<RemoteRuntimeClient> {
  const baseUrl = (opts.baseUrl || '').trim();
  if (!baseUrl) throw new Error('远程客户端必须提供静态资源基 URL（baseUrl）');
  const offline = isOffline(opts.offline);
  const memoryOnly = opts.useMemoryCache ?? (!opts.cacheDir && !offline);
  const cacheDir = path.resolve(opts.cacheDir || process.env.SIZHI_CACHE_DIR || path.join(os.homedir(), '.cache/sizhi/http-cache'));
  const resources = new CatalogSource({ baseUrl, cacheDir, offline, memoryOnly, prompt: opts.prompt });
  return createRemoteRuntimeCore({
    resources,
    loadGlue: async (mjsRel) => {
      const bytes = await resources.readBytes(`wasm/${mjsRel}`);
      const moduleUrl = `data:text/javascript;base64,${Buffer.from(bytes).toString('base64')}`;
      return (await import(moduleUrl)).default;
    },
  });
}
