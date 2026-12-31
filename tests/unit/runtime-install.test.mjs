import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { digestFile, localInventory } from '../../adapters/node-resource-inventory.ts';
import { acquireRuntime, binaryName, runtimeRoot } from '../../cli/runtime-binding.mjs';
import { installRuntime } from '../../cli/runtime-install.mjs';

function environment(t) {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-switch-'));
  t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
  return { prefix, dest: path.join(prefix, 'bin', binaryName), runtime: runtimeRoot(prefix) };
}

function release(prefix) {
  const target = localInventory('public');
  const entry = { releaseId: randomUUID(), profile: 'small', resourceIdentity: target.identity,
    applicationVersion: target.applicationVersion, upstreamCommit: target.upstreamCommit };
  const from = path.join(prefix, entry.releaseId);
  const files = {
    [binaryName]: JSON.stringify(entry),
    'runtime-index.json': JSON.stringify(target),
    'package-info.json': JSON.stringify({ ...entry, format: 'sizhi-package', version: 1 }),
    'web-ui/index.html': '<script src="./assets/main.js"></script>',
    'web-ui/assets/main.js': 'export default 1',
  };
  const sums = Object.entries(files).map(([file, bytes]) => {
    const name = path.join(from, file);
    fs.mkdirSync(path.dirname(name), { recursive: true });
    fs.writeFileSync(name, bytes);
    return `${digestFile(name)}  ${file}`;
  });
  fs.writeFileSync(path.join(from, 'SHA256SUMS'), sums.join('\n') + '\n');
  return { from, prefix, entry, check: file => JSON.parse(fs.readFileSync(file, 'utf8')), running: path.join(from, binaryName),
    sourceOptions: { cacheDir: path.join(prefix, 'cache'), baseUrl: 'https://example.invalid/', offline: true } };
}

test('核心写入、校验、切换前后异常保持原入口与原配套目录，首次失败不产生半个入口', async t => {
  const { prefix, dest, runtime } = environment(t);
  const a = release(prefix), b = release(prefix);
  const interrupted = phase => { if (phase === 'after-switch') throw new Error('interrupted'); };
  await assert.rejects(installRuntime({ ...a, hook: interrupted }), /interrupted/);
  assert.equal(fs.existsSync(dest), false);
  await installRuntime(a);
  for (const step of ['write', 'verify', 'before-switch', 'after-switch']) {
    const hook = phase => { if (phase === step) throw new Error('interrupted'); };
    await assert.rejects(installRuntime({ ...b, hook }), /interrupted/);
    assert.deepEqual(a.check(dest), a.entry);
    assert.deepEqual(fs.readdirSync(runtime), [a.entry.releaseId]);
  }
  await assert.rejects(installRuntime({ ...b, check: file => file === dest ? a.entry : b.check(file) }), /版本不同/);
  assert.deepEqual(a.check(dest), a.entry);
});

test('升级绑定启动时的目录，活动进程退出后才清理，重装同版幂等', async t => {
  const { prefix, dest, runtime } = environment(t);
  const a = release(prefix), b = release(prefix);
  await installRuntime(a);
  const active = acquireRuntime(path.join(runtime, a.entry.releaseId), a.entry);
  await installRuntime(b);
  assert.deepEqual(b.check(dest), b.entry);
  assert.equal(fs.existsSync(path.join(active.dir, 'web-ui/index.html')), true);
  await installRuntime(b);
  assert.equal(fs.readdirSync(runtime).length, 2);
  active.release();
  assert.deepEqual(fs.readdirSync(runtime), [b.entry.releaseId]);
  assert.deepEqual(b.check(dest), b.entry);
});

test('缺依赖、坏摘要、路径越界、漏清单和跨程序混装均在切换前失败', async t => {
  const { prefix, dest } = environment(t);
  const a = release(prefix);
  await installRuntime(a);
  const b = release(prefix);
  await assert.rejects(installRuntime({ ...b, running: a.running }), /待安装发行包/);
  for (const name of ['web-ui/assets/main.js', 'runtime-index.json']) {
    const c = release(prefix);
    fs.rmSync(path.join(c.from, name));
    await assert.rejects(installRuntime(c), /文件缺失/);
  }
  const sums = path.join(b.from, 'SHA256SUMS');
  const original = fs.readFileSync(sums, 'utf8');
  for (const bad of [original.replace('assets/main.js', '../x'), original.repeat(2),
    original.replace(/^.*main.js\n/m, ''), original.replace(/^\w{64}/, '0'.repeat(64))]) {
    fs.writeFileSync(sums, bad);
    await assert.rejects(installRuntime(b), /安装清单|入口依赖|SHA-256/);
  }
  assert.deepEqual(a.check(dest), a.entry);
});

test('直接终止子进程，入口始终与一份完整目录对应，重试清理中断临时文件', async t => {
  for (const step of ['write', 'verify', 'before-switch', 'after-switch']) {
    const { prefix, dest, runtime } = environment(t);
    const a = release(prefix), b = release(prefix);
    await installRuntime(a);
    const child = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
      import { installRuntime } from './cli/runtime-install.mjs';
      import { readFileSync } from 'node:fs';
      const params = JSON.parse(readFileSync(0, 'utf8'));
      await installRuntime({ ...params, check: () => params.entry, hook: phase => {
        if (phase === ${JSON.stringify(step)}) process.exit(88);
      } });
    `], { input: JSON.stringify(b), encoding: 'utf8', timeout: 30000 });
    assert.equal(child.status, 88, child.stderr);
    const active = a.check(dest);
    assert.deepEqual(active, step === 'after-switch' ? b.entry : a.entry);
    acquireRuntime(path.join(runtime, active.releaseId), active).release();
    await installRuntime(b);
    assert.deepEqual(fs.readdirSync(runtime), [b.entry.releaseId]);
    assert.deepEqual(fs.readdirSync(path.dirname(dest)), [binaryName]);
  }
});
