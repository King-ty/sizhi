import path from 'node:path';
import { CatalogSource } from '../adapters/node-catalog-source.ts';
import { DEFAULT_PUBLIC_BASE_URL } from '../lib/bridge/defaults.ts';
import { installedRuntime } from './runtime-binding.mjs';
import { resourceCacheDir } from './node-runtime.mjs';

export function resourceOptions(args, allowed) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--offline' || flag === '--json') { options[flag.slice(2)] = true; continue; }
    if (!allowed.includes(flag) || !args[i + 1] || args[i + 1].startsWith('--') || Object.hasOwn(options, flag.slice(2))) {
      throw new Error(`未知、重复或缺少值的资源参数 ${flag}`);
    }
    options[flag.slice(2)] = args[++i];
  }
  return options;
}

export async function runResourcesCli(args) {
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
