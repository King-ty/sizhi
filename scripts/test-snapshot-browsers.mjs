// Isolate the macOS Firefox profile even when the host has no user profile.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/** @type {NodeJS.ProcessEnv} */
const env = { ...process.env, SIZHI_SNAPSHOT_BROWSERS: process.argv.includes('--web') ? 'web' : '1' };
const temp = process.platform === 'darwin' ? fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-firefox-')) : undefined;
try {
  if (temp) {
    // Pre-create the disposable folders. Finder-created Downloads special
    // folders may receive a delete-denying ACL even inside a temporary home.
    for (const name of ['profile', 'Downloads', 'Documents', 'Library/Application Support/Firefox/Profiles', 'Library/Caches/Firefox']) {
      fs.mkdirSync(path.join(temp, name), { recursive: true, mode: 0o700 });
    }
    env.SIZHI_TEST_FIREFOX_HOME = temp;
  }
  const cli = fileURLToPath(import.meta.resolve('@playwright/test/cli'));
  const targets = env.SIZHI_SNAPSHOT_BROWSERS === 'web'
    ? ['--project=firefox', '--project=webkit'] : ['snapshot.spec.ts'];
  const child = spawnSync(process.execPath, [cli, 'test', ...targets], { env, stdio: 'inherit' });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} finally {
  // macOS can finish creating the default Downloads directory during teardown.
  // Retry a fresh directory walk, including a possible ENOTEMPTY on the root.
  if (temp) await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
