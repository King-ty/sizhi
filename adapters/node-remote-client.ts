import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FetchResourceSource } from './resource-sources.ts';
import { CachedHttpSource } from './node-resource-sources.ts';
import { createRemoteRuntimeCore, HashVerifyingMemorySource, type RemoteRuntimeClient } from './remote-runtime.ts';

export interface NodeRemoteClientOptions {
  baseUrl: string;
  cacheDir?: string;
  useMemoryCache?: boolean;
  offline?: boolean;
}

export async function createNodeRemoteClient(opts: NodeRemoteClientOptions): Promise<RemoteRuntimeClient> {
  const baseUrl = (opts.baseUrl || '').trim();
  if (!baseUrl) throw new Error('远程客户端必须提供静态资源基 URL（baseUrl）');
  const useMemory = Boolean(opts.useMemoryCache) || (opts.useMemoryCache === undefined && !opts.cacheDir && !opts.offline);

  if (useMemory) {
    if (opts.offline) {
      throw new Error('纯内存缓存模式不跨进程持久化，不能使用 --offline；如需跨进程离线复跑请指定 --cache-dir');
    }
    const inner = new FetchResourceSource({ baseUrl, name: `remote-fetch:${baseUrl}` });
    const resources = new HashVerifyingMemorySource({ inner });
    return createRemoteRuntimeCore({
      resources,
      loadGlue: async (mjsRel) => {
        const bytes = await resources.readBytes(`wasm/${mjsRel}`);
        const dataUrl = `data:text/javascript;base64,${Buffer.from(bytes).toString('base64')}`;
        const mod = await import(dataUrl);
        return mod.default;
      },
    });
  }

  const cacheDir = path.resolve(opts.cacheDir || path.join(os.tmpdir(), 'sizhi-remote-cache'));
  const offline = Boolean(opts.offline);
  const resources: CachedHttpSource = new CachedHttpSource({
    baseUrl,
    cacheDir,
    offline,
    loadHashes: async (): Promise<Record<string, string>> => {
      try {
        const j = (await resources.readJson('model-data/resource-hashes.json')) as { hashes?: Record<string, string> };
        return j && j.hashes ? j.hashes : {};
      } catch {
        return {};
      }
    },
  });

  return createRemoteRuntimeCore({
    resources,
    loadGlue: async (mjsRel) => {
      const localPath = await resources.materializeFile(`wasm/${mjsRel}`);
      const mod = await import(pathToFileURL(localPath).href);
      return mod.default;
    },
  });
}
