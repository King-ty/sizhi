// The sole commit point is a same-directory rename of the ready executable.
// There is no separate current pointer that can get out of step with the code.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { checkResources, digestFile } from '../adapters/node-resource-inventory.ts';
import { CatalogSource } from '../adapters/node-catalog-source.ts';
import { pendingDownload } from '../lib/resources/network.ts';
import { inventoryPath } from '../lib/resources/manifest.ts';
import { DEFAULT_PUBLIC_BASE_URL, resourceCacheDir } from './node-runtime.ts';
import { resourceOptions } from './resources.ts';
import { buildInfo } from './build-info.ts';
import {
  alive, assertMatch, binaryName, collectRetired, managed, runtimeCatalog, runtimeRoot,
} from './runtime-binding.ts';

import type { BuildInfo, Distribution } from './contracts.ts';
import type { CatalogOptions } from '../adapters/node-catalog-source.ts';
import type { UpdateProgress } from '../lib/resources/updates.ts';
import type { DownloadPending } from '../lib/resources/network.ts';

type StageHook = (step: 'write' | 'verify' | 'before-switch' | 'after-switch') => void;
interface InstallRuntimeOptions {
  from: string;
  prefix: string;
  sourceOptions?: CatalogOptions;
  entry?: BuildInfo | Distribution;
  check?: (executable: string) => unknown;
  hook?: StageHook;
  running?: string;
}
interface Replenishment extends Partial<UpdateProgress> {
  recovery: string;
  interrupted?: boolean;
  authorization?: ReturnType<DownloadPending['toJSON']>;
}
interface InstallResult {
  ok: true;
  releaseId: string;
  profile: Distribution['profile'];
  upgraded: boolean;
  cleanupDeferred?: boolean;
  resources?: Replenishment;
}

function save(file: string, value: unknown) {
  const temp = `${file}.${randomUUID()}`;
  try {
    fs.writeFileSync(temp, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx', flush: true });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}

function exclusive(root: string, bin: string, nonce: string) {
  const lock = path.join(root, '.install.lock');
  const mine = `${lock}.${randomUUID()}`;
  fs.writeFileSync(mine, JSON.stringify({ pid: process.pid, nonce }), { flag: 'wx', mode: 0o600 });
  try {
    if (fs.existsSync(lock)) {
      const owner = JSON.parse(fs.readFileSync(lock, 'utf8'));
      if (alive(owner.pid) || !/^[a-f0-9-]{36}$/.test(owner.nonce)) throw new Error('locked');
      // Contend for the stale inode first. Never unlink a newer owner's lock.
      const stale = path.join(root, '.reclaim-' + owner.nonce);
      fs.linkSync(lock, stale);
      try {
        if (JSON.parse(fs.readFileSync(lock, 'utf8')).nonce !== owner.nonce) throw new Error('locked');
        const temp = path.join(bin, `.sizhi-${owner.nonce}-${binaryName}`);
        discard(path.join(root, '.stage-' + owner.nonce));
        discard(temp);
        if (fs.existsSync(path.join(bin, binaryName))) discard(temp + '.old');
        fs.unlinkSync(lock);
      } finally { fs.unlinkSync(stale); }
    }
    fs.linkSync(mine, lock);
  } catch { throw new Error('同一安装目录正在升级或不可写。'); }
  finally { fs.unlinkSync(mine); }
  return () => fs.rmSync(lock, { force: true });
}

function plainFile(root: string, name: string) {
  let file = root;
  for (const part of name.split('/')) {
    if (!/^[\w.-]+$/.test(part) || part === '..' || part === '.' || part.endsWith('.')) {
      throw new Error('安装清单路径无效。');
    }
    file = path.join(file, part);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink()) throw new Error(`安装清单文件缺失或为链接 ${name}`);
  }
  if (!fs.statSync(file).isFile()) throw new Error('安装清单只允许普通文件。');
  return file;
}

function copyVerified(from: string, stage: string, temporary: string, entry: Distribution, hook: StageHook) {
  const manifest = fs.readFileSync(plainFile(from, 'SHA256SUMS'), 'utf8');
  const members = new Map<string, string>();
  const allowed = new Set([binaryName, 'package-info.json', 'install.ps1', 'install.sh',
    'LICENSE', 'THIRD_PARTY_NOTICES.md', 'README-PACKAGE.txt']);
  if (entry.profile === 'small') allowed.add('runtime-index.json');
  for (const line of manifest.trimEnd().split(/\r?\n/)) {
    const [, hash, name] = /^([0-9a-f]{64})  ([\w./-]+)$/.exec(line) ?? [];
    if (!name || members.has(name) || !(allowed.has(name) || name.startsWith('web-ui/')
        || (entry.profile !== 'small' && name.startsWith('resources/')))) throw new Error('安装清单有重复或未知条目。');
    const original = plainFile(from, name);
    const dest = name === binaryName ? temporary : path.join(stage, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(original, dest, fs.constants.COPYFILE_EXCL);
    hook('write');
    if (digestFile(dest) !== hash) throw new Error(`安装包 SHA-256 校验失败 ${name}`);
    members.set(name, hash);
  }
  for (const file of [binaryName, 'web-ui/index.html', 'package-info.json']) {
    if (!members.has(file)) throw new Error(`安装清单不完整 ${file}`);
  }
  const html = fs.readFileSync(path.join(stage, 'web-ui/index.html'), 'utf8');
  const assets = [...html.matchAll(/(?:src|href)="\.?\/?(assets\/[\w.-]+)"/g)];
  if (!assets.length || assets.some(([, file]) => !members.has('web-ui/' + file))) throw new Error('网页缺少入口依赖。');
  fs.chmodSync(temporary, 0o755);
  const target = runtimeCatalog(stage, entry);
  if (entry.profile !== 'small') {
    checkResources(path.join(stage, 'resources'), entry.profile, { ...entry, identity: target.identity });
    const resources = new Set([inventoryPath, ...Object.keys(target.files)]);
    for (const name of members.keys()) {
      if (name.startsWith('resources/') && !resources.has(name.slice('resources/'.length))) throw new Error('多余的离线资源。');
    }
  }
  hook('verify');
  save(path.join(stage, '.managed.json'), { format: 'sizhi-managed-v1', releaseId: entry.releaseId,
    binaryDigest: members.get(binaryName) });
  return { target, members };
}

function probe(executable: string): unknown {
  try {
    return JSON.parse(execFileSync(executable, ['--version', '--json'], { encoding: 'utf8', timeout: 15000, stdio: 'pipe' }));
  } catch { throw new Error('安装程序启动自检失败。'); }
}

function sweep(root: string, current: string) {
  for (const id of fs.readdirSync(root)) {
    if (id === current) continue;
    const dir = path.join(root, id);
    if (!managed(dir)) continue;
    try {
      fs.writeFileSync(path.join(dir, '.retired'), '', { flag: 'ax', mode: 0o600 });
    } catch { /* Can already be retired. */ }
    collectRetired(dir);
  }
}

export async function replenish(dir: string, source: Pick<CatalogSource, 'updateUsed'>): Promise<Replenishment> {
  const state = path.join(dir, '.updates.json');
  const recovery = '下次使用缺失资源时自动补齐，需授权时先询问。也可运行 sizhi resources update 重试。';
  let latest: Replenishment | undefined;
  try {
    await source.updateUsed(progress => {
      latest = { ...progress, recovery };
      save(state, latest);
    });
  } catch (error) {
    return { ...latest, recovery, interrupted: true, authorization: pendingDownload(error)?.toJSON() };
  }
  return latest ?? { recovery, interrupted: true };
}

function discard(file: string) {
  try { fs.rmSync(file, { recursive: true, force: true }); }
  catch { /* Unreferenced staging data can be removed on the next install. */ }
}

export async function installRuntime({ from, prefix, sourceOptions, entry = buildInfo(),
  check = probe, hook = () => {}, running = process.execPath }: InstallRuntimeOptions) {
  assertMatch(entry, entry);
  const root = runtimeRoot(prefix);
  const bin = path.join(prefix, 'bin');
  const dest = path.join(bin, binaryName);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  fs.mkdirSync(bin, { recursive: true });
  const nonce = randomUUID();
  const unlock = exclusive(root, bin, nonce);
  const stage = path.join(root, '.stage-' + nonce);
  const temporary = path.join(bin, `.sizhi-${nonce}-${binaryName}`);
  const previous = temporary + '.old';
  const dir = path.join(root, entry.releaseId);
  let switched = false, confirmed = false, created = false;
  try {
    const old = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (old && !old.isFile()) throw new Error('现有入口不是普通文件，拒绝覆盖。');
    fs.mkdirSync(stage, { mode: 0o700 });
    const { target, members } = copyVerified(from, stage, temporary, entry, hook);
    if (members.get(binaryName) !== digestFile(running)) throw new Error('请从待安装发行包运行安装程序。');
    if (fs.existsSync(dir)) {
      if (!managed(dir)) throw new Error('目标版本目录已被占用。');
      for (const [file, hash] of members) {
        if (file !== binaryName && digestFile(plainFile(dir, file)) !== hash) throw new Error('同一版本存在不同的安装文件。');
      }
      fs.rmSync(path.join(dir, '.retired'), { force: true });
    } else {
      fs.renameSync(stage, dir);
      created = true;
    }
    assertMatch(check(temporary), entry);
    if (old) fs.copyFileSync(dest, previous, fs.constants.COPYFILE_EXCL);
    hook('before-switch');
    fs.renameSync(temporary, dest);
    switched = true;
    hook('after-switch');
    assertMatch(check(dest), entry);
    confirmed = true;
    const result: InstallResult = { ok: true, releaseId: entry.releaseId, profile: entry.profile, upgraded: Boolean(old) };
    try { sweep(root, entry.releaseId); } catch { result.cleanupDeferred = true; }
    if (old && entry.profile === 'small') {
      try {
        if (!sourceOptions) throw new Error('更新资源需要明确的来源和缓存目录。');
        result.resources = await replenish(dir, new CatalogSource({ ...sourceOptions, target }));
      }
      catch { result.resources = { interrupted: true, recovery: '运行 sizhi resources update 重试。' }; }
    }
    return result;
  } catch (error) {
    if (switched && !confirmed) {
      if (fs.existsSync(previous)) fs.renameSync(previous, dest);
      else fs.unlinkSync(dest);
      switched = false;
    }
    if (created && !switched) {
      fs.writeFileSync(path.join(dir, '.retired'), '', { flag: 'wx' });
      collectRetired(dir);
    }
    throw error;
  } finally {
    discard(stage);
    discard(temporary);
    if (!switched || confirmed) discard(previous);
    unlock();
  }
}

export async function runRuntimeCli(args: string[]) {
  const flags = resourceOptions(args.slice(1), ['--from', '--prefix', '--base-url', '--cache-dir']);
  if (args[0] !== 'install' || !flags.from || !flags.prefix) {
    throw new Error('用法 sizhi runtime install --from <发行包目录> --prefix <安装目录> [--offline] [--json]');
  }
  const result = await installRuntime({
    from: path.resolve(flags.from), prefix: path.resolve(flags.prefix),
    sourceOptions: {
      baseUrl: flags['base-url'] || process.env.SIZHI_BASE_URL || DEFAULT_PUBLIC_BASE_URL,
      cacheDir: resourceCacheDir(flags['cache-dir']), offline: flags.offline,
    },
  });
  if (flags.json) process.stdout.write(JSON.stringify(result) + '\n');
  else {
    process.stdout.write(`核心版本 ${result.releaseId} 已启用并自检通过。\n`);
    const status = result.resources;
    if (status) {
      const missing = [...status.remaining ?? [], ...status.unavailable ?? []];
      process.stdout.write(`已用资源 ${status.completed ?? 0}/${status.total ?? '?'}，缺项 ${missing.join('、') || '无'}。\n`);
      if (status.interrupted || missing.length) process.stdout.write(status.recovery + '\n');
      if (status.authorization) process.stderr.write(JSON.stringify(status.authorization) + '\n');
    }
  }
  return 0;
}
