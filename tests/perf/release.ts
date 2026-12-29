// End-to-end local or native CI run. Publish nothing. Optional export copies only the archives that ran.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { checkResources, digestFile, localInventory } from '../../adapters/node-resource-inventory.ts';
import { extensions } from '../../lib/resources/manifest.ts';
import { buildLocalPackages } from '../../scripts/package-local.mjs';
import { verifyPackagedExecutables } from '../../scripts/verify-exe.mjs';
import { verifyCdnMode } from '../../scripts/verify-cdn.mjs';
import { currentRelease } from '../../scripts/runtime-hashes.mjs';
import { budgets, budgetVersion, deliveryDiagnostic, DeliveryError, type ArchiveCheck, type Package } from '../../scripts/delivery.ts';
import { describe, environment } from './measure.ts';
import { forDelivery, type Report } from './report.ts';

const { values: flags } = parseArgs({ options: {
  out: { type: 'string' }, 'packages-dir': { type: 'string' }, 'platform-target': { type: 'string' },
  fixtures: { type: 'string' }, origin: { type: 'string' }, comparison: { type: 'string' },
} });
if (Boolean(flags.fixtures) !== Boolean(flags.origin)) throw new Error('跨系统复算需要样例目录与生成端的来源摘要。');
const target = flags['platform-target'] ?? process.platform + '-' + process.arch;
const expectedOS = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform;
if (![process.platform, expectedOS].some(os => target === os + '-' + process.arch)) {
  throw new Error('只能在实际目标平台及架构上验收。');
}
const measuredAt = new Date().toISOString();
const output = flags.out ?? path.join('.cache/perf', 'release-' + measuredAt.replaceAll(':', '-') + '.json');
const dest = flags['packages-dir'];
if (fs.existsSync(output) || dest && fs.existsSync(dest)) throw new Error('请使用新的输出位置，原有验收记录保留。');
const root = path.resolve(import.meta.dirname, '../..');
process.chdir(root);
const all: Package[] = ['small', 'standard', ...extensions, 'full'];
const files = new Map<ArchiveCheck, string>();
const checks: Record<string, unknown> = {};
const blocked = new Set<Package>();
const failures: { step: string; reason: string; diagnostic: string; affected: Package[] }[] = [];
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
const code = git('rev-parse', 'HEAD');
const dirty = Boolean(git('status', '--porcelain', '--untracked-files=no'));
const meta = localInventory('public', currentRelease);
const { os, arch, osRelease, node, cpu, cores, ramGiB } = environment();
const machine = { os, arch, osRelease, node, cpu, cores, ramGiB };
const untested = ['linux-x64', 'macos-arm64', 'windows-x64'].filter(name => name !== expectedOS + '-' + arch);
fs.mkdirSync('.cache/perf', { recursive: true });
const gate = flags.comparison ? forDelivery(JSON.parse(fs.readFileSync(flags.comparison, 'utf8')) as Report, describe(root))
  : { status: 'unmeasured', scope: 'paired', affected: [], blocked: [] };
const work = fs.mkdtempSync(path.resolve('.cache/perf/delivery-'));
const run = (...args: string[]) => execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', ...args], {
  encoding: 'utf8', stdio: 'pipe', timeout: 600_000, maxBuffer: 8 * 1024 * 1024,
});

async function step(name: string, scope: Package[], check: () => Promise<unknown> | unknown) {
  try {
    checks[name] = await check();
    console.log(`[release] ${name} 通过`);
  } catch (e) {
    const reason = e instanceof DeliveryError ? e.reason : 'verification';
    const affected = e instanceof DeliveryError ? [e.profile] : scope;
    for (const kind of affected) blocked.add(kind);
    const diagnostic = deliveryDiagnostic(e);
    failures.push({ step: name, reason, diagnostic, affected });
    // Do not print a nested command line, child output, install location or token.
    console.error(`[release] ${name} 失败。原因 ${reason}，影响 ${affected.join(', ')}。诊断 ${diagnostic}。`);
  }
}

async function verify(profile: 'standard' | 'full') {
  const core = profile === 'standard';
  const available = extensions.filter(id => !blocked.has(id));
  const withExtensions = core && available.length === extensions.length;
  const outDir = path.join(work, profile);
  const summary = await buildLocalPackages({ profile, platformTarget: target, outDir,
    stageRoot: path.join(work, 'build'), extensions: withExtensions, sqlite: core && available.includes('sqlite') });
  // The second build's incidental small archive is discarded. Never replace an
  // already verified archive with an untested, freshly linked executable.
  const report = await verifyPackagedExecutables({ packagesSummary: path.join(outDir, 'packages-summary.json'),
    profile: core ? undefined : 'full' });
  assert.equal(report.ok, true);
  const archives = report.checks.archives as ArchiveCheck[];
  assert.deepEqual(archives.map(a => a.profile), core ? ['small', 'standard', ...(withExtensions ? extensions : [])] : ['full']);
  for (const row of archives) {
    const src = row.profile === 'small' ? summary.smallTar : row.profile === profile ? summary.offlineTar
      : summary.extensions?.[row.profile as typeof extensions[number]];
    assert.ok(src && digestFile(src) === row.sha256);
    files.set(row, src);
    console.log(`[release] ${row.profile} 压缩 ${row.compressedBytes} 字节，展开 ${row.extractedBytes} 字节，${row.files} 个文件`);
  }
  return { archives, offlineOriginRequests: report.checks.offlineOriginRequests,
    installUpgrade: report.checks.installUpgrade, extensions: report.checks.extensions,
    cache: report.checks.onDemandCache, mcp: report.checks.mcpStdioOfflineCache,
    tasks: report.checks.offlineTasks, serving: report.checks.offlineServe, proof: report.checks.proof };
}

function snapshots() {
  const folder = flags.fixtures ?? path.join(work, 'fixtures');
  const anchor = flags.origin ?? run('scripts/verify-snapshot.mjs', 'create', folder).match(/^origin=([0-9a-f]{64})$/m)?.[1];
  assert.ok(anchor);
  const messages = run('scripts/verify-snapshot.mjs', 'check', folder, anchor);
  const count = messages.split('\n').filter(line => line.startsWith('[snapshot]')).length;
  assert.equal(count, 4);
  return { count, inputs: flags.fixtures ? 'independent' : 'local' };
}

try {
  for (const kind of ['standard', ...extensions, 'full'] as const) {
    await step('source.' + kind, [kind], () => checkResources('public', kind, currentRelease).identity);
  }
  if (!blocked.has('standard')) {
    await step('standard', ['standard', 'small', ...extensions], () => verify('standard'));
  }
  if (!blocked.has('full')) {
    await step('full', ['full'], () => verify('full'));
    await step('missingFiles', all, () => {
      const file = path.join(work, 'missing.json');
      run('scripts/verify-resources.mjs', '--full', '--report', file);
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    });
  }
  await step('cdn', ['small'], async () => {
    const result = await verifyCdnMode();
    assert.ok(result.ok);
    return true;
  });
  await step('cacheUpgrade', ['small', 'standard', 'full'], () => {
    run('--test', 'tests/unit/resource-updates.test.mjs', 'tests/unit/runtime-install.test.mjs');
    return true;
  });
  await step('replay', ['small', 'standard', 'full'], snapshots);
  const unmeasured = all.filter(p => ![...files.keys()].some(row => row.profile === p));
  const summary = { scope: 'delivery', status: failures.length || unmeasured.length ? 'block' : 'pass',
    affected: [...blocked], unmeasured, untested, performance: gate };
  const report = { schema: budgetVersion, measuredAt, code, dirty, machine, ...currentRelease, resources: meta.identity,
    size: meta.stats, budgets, checks, failures, summary };
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  if (summary.status === 'block' || gate.status === 'block') process.exitCode = 1;
  else if (gate.status === 'pending') process.exitCode = 2;
  else if (dest) {
    const ready = path.join(work, 'accepted');
    fs.mkdirSync(ready);
    for (const [row, src] of files) {
      const file = path.join(ready, path.basename(src));
      fs.copyFileSync(src, file, fs.constants.COPYFILE_EXCL);
      assert.equal(digestFile(file), row.sha256);
      fs.writeFileSync(file + '.sha256', row.sha256 + '  ' + path.basename(file) + '\n');
    }
    fs.mkdirSync(path.dirname(path.resolve(dest)), { recursive: true });
    fs.renameSync(ready, dest);
  }
  console.log(`[release] ${target} 交付 ${summary.status}，配对性能 ${gate.status}，未测 ${untested.join(', ') || '无'}。`);
} finally { fs.rmSync(work, { recursive: true, force: true }); }
