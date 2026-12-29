// Exercise the real extracted package, not the source CLI or a developer data tree.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { binaryName, runtimeRoot, readJson, record } from '../cli/runtime-binding.mjs';
import { inventoryPath } from '../lib/resources/manifest.ts';

/**
 * Wait for one complete message from our isolated serve process. Stderr
 * chunks may split a port or the token at any byte. Never echo this line.
 * @param {import('node:child_process').ChildProcess} child
 * @param {number} timeoutMs
 * @returns {Promise<{address:string,token:string}>}
 */
export function readyService(child, timeoutMs) {
  const stderr = child.stderr;
  if (!stderr || child.exitCode !== null || child.signalCode !== null) {
    return Promise.reject(Object.assign(new Error('本机服务已退出'), { code: 'SERVICE_EXIT' }));
  }
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: stderr, crlfDelay: Infinity });
    const timer = setTimeout(() => fail('ETIMEDOUT'), timeoutMs);
    const exited = () => fail('SERVICE_EXIT');
    const failed = () => fail('SERVICE_START');
    function cleanup() {
      clearTimeout(timer);
      child.off('exit', exited);
      child.off('error', failed);
      lines.off('line', read);
      lines.close();
      stderr?.resume();
    }
    /** @param {string} code */
    function fail(code) {
      cleanup();
      reject(Object.assign(new Error('本机服务启动失败'), { code }));
    }
    /** @param {string} line */
    function read(line) {
      if (!line.startsWith('[sizhi-serve] ')) return;
      const hit = line.match(/(http:\/\/127\.0\.0\.1:([1-9]\d{0,4}))\/\?token=([a-f0-9]{48})$/);
      if (!hit || Number(hit[2]) > 65535) return;
      cleanup();
      resolve({ address: hit[1], token: hit[3] });
    }
    child.once('exit', exited);
    child.once('error', failed);
    lines.on('line', read);
  });
}

/**
 * The child may have failed before readiness. Do not wait for an exit
 * event that has already fired or for a process that never spawned.
 * @param {import('node:child_process').ChildProcess | undefined} child
 * @param {NodeJS.Signals} [signal]
 */
export async function stopService(child, signal = 'SIGTERM') {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const done = once(child, 'exit');
  child.kill(signal);
  await done;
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
  delete env.SIZHI_SERVE_TOKEN;
  delete env.SIZHI_SERVE_HOST;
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
  try {
    install(offline);
    const initial = info();
    assert.equal(initial.profile, summary.profile);
    const input = fileURLToPath(new URL('../skills/legal-verifier/examples/selfcheck.example.json', import.meta.url));
    const report = JSON.parse(execFileSync(dest, ['selfcheck', input, '--compact', '--offline'], options));
    assert.equal(report.overall, 'pass');
    server = spawn(dest, ['serve', '--port', '0', '--offline'], { ...options, timeout: 0 });
    const { address } = await readyService(server, 20_000);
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
    await stopService(server);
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
    await stopService(server);
    fs.rmSync(home, { recursive: true, force: true });
  }
}
