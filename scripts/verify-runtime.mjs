// Exercise the real extracted package, not the source CLI or a developer data tree.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { binaryName, runtimeRoot, readJson, record } from '../cli/runtime-binding.mjs';
import { inventoryPath } from '../lib/resources/manifest.ts';

/**
 * @param {import('node:child_process').ChildProcessWithoutNullStreams} child
 * @returns {Promise<string>}
 */
function ready(child) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('serve 未启动')), 20000);
    child.stderr.on('data', data => {
      const address = String(data).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (address) { clearTimeout(timeout); resolve(address); }
    });
    child.on('exit', () => { clearTimeout(timeout); reject(new Error('serve 启动时退出')); });
  });
}

/** @param {import('./package-types.ts').PackageSummary} summary */
export async function verifyInstall(summary) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-install-'));
  const prefix = path.join(home, 'isolated install');
  const dest = path.join(prefix, 'bin', binaryName);
  const small = path.resolve(summary.smallStageDir);
  const offline = path.resolve(summary.offlineStageDir);
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, HOME: home, USERPROFILE: home, SIZHI_CACHE_DIR: path.join(home, 'cache'),
    SIZHI_CONFIG_DIR: path.join(home, 'config'), TMPDIR: home, TEMP: home, TMP: home,
    SIZHI_OFFLINE: '1', SIZHI_BASE_URL: 'http://127.0.0.1:1/' };
  delete env.SIZHI_RESOURCES_DIR;
  /** @satisfies {import('node:child_process').ExecFileSyncOptionsWithStringEncoding} */
  const options = { env, cwd: home, stdio: 'pipe', encoding: 'utf8', timeout: 120000 };
  /** @param {string} dir */
  const install = dir => process.platform === 'win32'
    ? execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'install.ps1'),
      '-Prefix', prefix, '-Offline', '-NoPath'], options)
    : execFileSync('bash', [path.join(dir, 'install.sh'), '--prefix', prefix, '--offline'], options);
  const info = () => JSON.parse(execFileSync(dest, ['--version', '--json'], options));
  /** @type {import('node:child_process').ChildProcessWithoutNullStreams | undefined} */
  let server;
  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode) return;
    const done = once(server, 'exit');
    server.kill();
    await done;
  }
  try {
    install(offline);
    const initial = info();
    assert.equal(initial.profile, summary.profile);
    const input = fileURLToPath(new URL('../skills/legal-verifier/examples/selfcheck.example.json', import.meta.url));
    const report = JSON.parse(execFileSync(dest, ['selfcheck', input, '--compact', '--offline'], options));
    assert.equal(report.overall, 'pass');
    server = spawn(dest, ['serve', '--port', '0', '--offline'], { ...options, timeout: 0 });
    const address = await ready(server);
    const index = await fetch(address);
    assert.equal(index.status, 200);
    assert.match(await index.text(), /assets\//);
    const original = path.join(runtimeRoot(prefix), initial.releaseId);
    // Windows can deny replacing an active executable. A refusal must keep
    // the exact previous entry until the caller retries after closing it.
    let busy = false;
    try { install(small); }
    catch (error) {
      if (process.platform !== 'win32') throw error;
      assert.deepEqual(info(), initial);
      busy = true;
    }
    assert.ok(fs.existsSync(original));
    assert.equal((await (await fetch(address + '/' + inventoryPath)).json()).identity, initial.resourceIdentity);
    assert.ok((await fetch(address + '/model-data/models-index.json')).ok);
    await stop();
    if (busy) install(small);
    assert.equal(info().profile, 'small');
    assert.notEqual(info().releaseId, initial.releaseId);
    install(small);
    assert.ok(!fs.existsSync(original));
    const meta = readJson(path.join(small, 'package-info.json'));
    assert.ok(record(meta));
    assert.equal(meta.releaseId, info().releaseId);
    return { installed: true, activeServicePinned: true, retriedBusy: busy, cleanup: true };
  } finally {
    await stop();
    fs.rmSync(home, { recursive: true, force: true });
  }
}
