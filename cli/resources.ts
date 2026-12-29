import path from 'node:path';
import { CatalogSource } from '../adapters/node-catalog-source.ts';
import { DEFAULT_PUBLIC_BASE_URL } from '../lib/bridge/defaults.ts';
import { installedRuntime } from './runtime-binding.ts';
import { resourceCacheDir } from './node-runtime.ts';

type NamedOption = 'from' | 'prefix' | 'from-dir' | 'identity' | 'base-url' | 'cache-dir';
type ResourceFlags = Partial<Record<NamedOption, string>> & { offline?: boolean; json?: boolean };

function namedOption(key: string, allowed: readonly string[]): key is NamedOption {
  return allowed.includes('--' + key);
}

export function resourceOptions(args: string[], allowed: readonly `--${NamedOption}`[]) {
  const options: ResourceFlags = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--offline') { options.offline = true; continue; }
    if (flag === '--json') { options.json = true; continue; }
    const name = flag.slice(2);
    if (!flag.startsWith('--') || !namedOption(name, allowed) || !args[i + 1]?.trim() ||
        args[i + 1].startsWith('--') || Object.hasOwn(options, name)) {
      throw new Error(`未知、重复或缺少值的资源参数 ${flag}`);
    }
    options[name] = args[++i];
  }
  return options;
}

export async function runResourcesCli(args: string[]) {
  if (args[0] !== 'update') throw new Error('请使用 sizhi resources update 更新已用资源。');
  const flags = resourceOptions(args.slice(1), ['--from-dir', '--base-url', '--cache-dir', '--identity']);
  const localDir = flags['from-dir'] && path.resolve(flags['from-dir']);
  const runtime = installedRuntime();
  const identity = flags.identity ?? runtime?.target.identity;
  if (runtime && identity !== runtime.target.identity) throw new Error('该资源清单不属于当前程序版本。');
  if ((localDir || identity) && !/^[a-f0-9]{64}$/.test(identity || '')) {
    throw new Error('导入请用 --identity 指定可信的目标清单摘要。');
  }
  const source = new CatalogSource({
    cacheDir: resourceCacheDir(flags['cache-dir']), localDir, identity, target: localDir ? undefined : runtime?.target,
    offline: Boolean(flags.offline), importOnly: Boolean(localDir), refresh: !localDir,
    baseUrl: flags['base-url'] || process.env.SIZHI_BASE_URL || DEFAULT_PUBLIC_BASE_URL,
  });
  const result = await source.updateUsed();
  const ok = !result.failed.length && !result.unavailable.length;
  if (flags.json) process.stdout.write(JSON.stringify({ ok, ...result }) + '\n');
  else {
    process.stdout.write(`已复用 ${result.reused.length}，已更新 ${result.updated.length}，缺失或失败 ${result.failed.length + result.unavailable.length}，跳过未选择扩展 ${result.skipped.length}。\n`);
    if (!ok) process.stdout.write(`未完成的资源 ${[...result.failed, ...result.unavailable].join('、')}。重新运行同一命令可补齐。\n`);
  }
  return ok ? 0 : 2;
}
