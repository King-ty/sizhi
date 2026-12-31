import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { chromium } from '@playwright/test';
import { readInventory } from '../../lib/resources/manifest.ts';
import type { Reading } from './target.ts';

export const tasks = [
  'web', 'agents', 'graph', 'collision',
  'scan.articles', 'scan.models', 'scan.all',
  'sqlite-fts5.articles', 'sqlite-fts5.models', 'sqlite-fts5.all',
] as const;
export type Task = typeof tasks[number];

export function environment() {
  return {
    os: process.platform, arch: process.arch, osRelease: os.release(), node: process.version,
    cpu: os.cpus()[0]?.model.trim(), cores: os.cpus().length, ramGiB: Math.round(os.totalmem() / 2 ** 30),
    timezone: 'Asia/Shanghai', viewport: '1440x940', locale: 'zh-CN',
    cache: 'fresh process per task, one browser context per sample, local files, OS page cache retained',
  };
}

export function describe(cwd: string) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  const file = (name: string) => fs.readFileSync(path.join(cwd, name));
  const publicInventory = file('public/model-data/resource-hashes.json');
  if (!publicInventory.equals(file('dist-web/model-data/resource-hashes.json'))) {
    throw new Error('静态与本机资源清单不同，请重新构建静态网页。');
  }
  const inventory = readInventory(JSON.parse(publicInventory.toString('utf8')));
  const upstream = JSON.parse(file('config/upstream.json').toString('utf8')).commit;
  if (upstream !== inventory.upstreamCommit) throw new Error('资源提交不匹配。');
  const program = ['cli', 'lib', 'web', 'adapters', 'client', 'scripts', 'bridge',
    'package-lock.json', 'package.json', 'vite.config.ts'];
  // The lock and submodule change between two corpus builds. The actual
  // application, build tools and dependency tree must stay the same.
  const source = git('ls-tree', 'HEAD', '--', ...program);
  const dist = createHash('sha256').update(file('dist-web/index.html'));
  for (const name of fs.readdirSync(path.join(cwd, 'dist-web/assets')).sort()) {
    dist.update(name).update(file('dist-web/assets/' + name));
  }
  const fixture = createHash('sha256');
  for (const name of ['selfcheck.example.json', 'selfcheck.reject.example.json']) {
    fixture.update(fs.readFileSync(new URL('../../skills/legal-verifier/examples/' + name, import.meta.url)));
  }
  return {
    code: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain', '--', ...program, 'config', 'tests/perf') !== '',
    program: createHash('sha256').update(source).digest('hex'), staticAssets: dist.digest('hex'),
    machine: environment(),
    upstream: inventory.upstreamCommit, resources: inventory.identity, size: inventory.stats,
    application: inventory.applicationVersion, dependencies: createHash('sha256').update(file('package-lock.json')).digest('hex'),
    fixture: fixture.digest('hex'),
  };
}

export type Subject = ReturnType<typeof describe>;

export function measure(cwd: string, task: Task): Reading {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-perf-'));
  try {
    const env: NodeJS.ProcessEnv = {
      HOME: home, USERPROFILE: home, SIZHI_OFFLINE: '1', SIZHI_CACHE_DIR: path.join(home, 'cache'),
      SIZHI_CONFIG_DIR: path.join(home, 'config'), TZ: 'Asia/Shanghai', LANG: 'en_US.UTF-8',
      SIZHI_BROWSER: chromium.executablePath(),
    };
    for (const key of ['PATH', 'SYSTEMROOT', 'SystemRoot', 'TMP', 'TEMP', 'TMPDIR', 'LD_LIBRARY_PATH']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const args = ['--no-warnings', '--expose-gc', '--experimental-strip-types',
      fileURLToPath(new URL('./worker.ts', import.meta.url)), task];
    const result = execFileSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 180_000, env, stdio: 'pipe' });
    return JSON.parse(result);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}
