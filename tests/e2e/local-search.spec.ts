import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startSizhiServe } from '../../cli/serve.mjs';
import { localInventory } from '../../adapters/node-resource-inventory.ts';
import { inventoryPath, selectInventory } from '../../lib/resources/manifest.ts';

test.use({ trace: 'off', screenshot: 'off' });
test.setTimeout(150_000);

test('CLI 安装后 serve 共用检索偏好，版本失配只允许偏好回退，鉴权失败不转发', async ({ page }) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-local-search-'));
  const before = { config: process.env.SIZHI_CONFIG_DIR, sqlite: process.env.SIZHI_SEARCH_SQLITE_DIR };
  const sqlite = path.join(tmp, 'sqlite');
  const resourcesDir = path.join(tmp, 'standard');
  const pub = path.resolve('public');
  const inventory = selectInventory(localInventory(pub), 'standard');
  const id = (key: string) => page.getByTestId(key);
  let handle: Awaited<ReturnType<typeof startSizhiServe>> | undefined;
  try {
    fs.mkdirSync(path.join(resourcesDir, 'model-data'), { recursive: true });
    fs.writeFileSync(path.join(resourcesDir, inventoryPath), JSON.stringify(inventory));
    for (const [file, row] of Object.entries(inventory.files)) {
      if (!['scan', 'models', 'basis'].includes(row.component)) continue;
      const dest = path.join(resourcesDir, file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(pub, file), dest);
    }
    process.env.SIZHI_CONFIG_DIR = tmp;
    process.env.SIZHI_SEARCH_SQLITE_DIR = sqlite;
    const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, SIZHI_CACHE_DIR: tmp,
      SIZHI_RESOURCES_DIR: pub, SIZHI_OFFLINE: '1' };
    const cli = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ['cli/sizhi.mjs', ...args, '--json'],
      { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }));
    expect(cli('component', 'install', 'sqlite', '--yes', '--offline', '--set-default').ok).toBe(true);
    const host = await startSizhiServe({ port: 0, resourcesDir, sessionFile: path.join(tmp, 'session'),
      bridgeOpts: { cacheDir: tmp, offline: true } });
    handle = host;
    const url = new URL(host.url);
    const calls: { engine?: string; hasAuth: boolean }[] = [];
    const forbidden: string[] = [];
    page.on('request', request => {
      const target = new URL(request.url());
      if (target.pathname === '/api/search' && target.origin === url.origin) {
        const data = request.postDataJSON();
        calls.push({ engine: data.engine, hasAuth: request.headers().authorization === 'Bearer ' + host.token });
      }
      if ((target.protocol.startsWith('http') && target.origin !== url.origin)
        || /(?:search-sqlite|search-packs|law-basis|articles-text|models-text|sqlite3|\.sqlite\.gz)/i.test(target.pathname)) {
        forbidden.push(target.pathname);
      }
    });
    const search = async (engine = '') => {
      await id('ft-search-engine').selectOption(engine);
      await id('ft-search-input').fill('行政处罚法 第32条');
      const done = page.waitForResponse(r => new URL(r.url()).pathname === '/api/search');
      await id('ft-search-btn').click();
      return done;
    };
    expect((await fetch(host.url + '/api/search?query=example')).status).toBe(401);
    await page.goto(host.url + '/?token=' + host.token + '#library');
    await expect(id('local-search')).toBeVisible();
    expect(new URL(page.url()).search).toBe('');
    await expect(id('ft-idle-ms')).toHaveCount(0);
    expect((await search()).status()).toBe(200);
    await expect(id('ft-search-engine-badge')).toContainText('SQLite FTS5');
    await expect(id('ft-article-item').first()).toBeVisible();
    expect((await search('scan')).status()).toBe(200);
    await expect(id('ft-search-engine-badge')).toContainText('原文精确扫描');
    expect((await search()).status()).toBe(200);
    await expect(id('ft-search-engine-badge')).toContainText('SQLite FTS5');
    await id('local-search').getByRole('button').click();
    await expect(id('component-sqlite')).toContainText('已安装');
    await id('component-panel').getByText('关闭', { exact: true }).click();
    const file = path.join(sqlite, 'installed.json');
    const marker = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...marker, upstreamCommit: '0'.repeat(40) }));
    expect((await search()).status()).toBe(200);
    await expect(id('engine-fallback')).toContainText('版本');
    await expect(id('ft-search-engine-badge')).toContainText('原文精确扫描');
    expect((await search('sqlite-fts5')).ok()).toBe(false);
    await expect(id('ft-search-error')).toContainText('版本');
    await expect(id('ft-search-engine-badge')).toHaveCount(0);
    await expect(id('install-sqlite-btn')).toHaveCount(0);
    expect(calls.map(c => c.engine)).toEqual([undefined, 'scan', undefined, undefined, 'sqlite-fts5']);
    expect(calls.every(c => c.hasAuth)).toBe(true);
    expect(cli('component', 'status', 'sqlite').defaultEngine).toBe('sqlite-fts5');
    fs.renameSync(sqlite, sqlite + '-moved');
    const missing = await search('sqlite-fts5');
    expect(missing.ok()).toBe(false);
    expect((await missing.text()).includes(tmp)).toBe(false);
    await expect(id('ft-search-error')).toContainText('组件管理');
    await page.goto(host.url + '/?token=invalid#library');
    expect((await search()).status()).toBe(401);
    await expect(id('ft-search-error')).toContainText('未授权');
    await expect(id('ft-search-engine-badge')).toHaveCount(0);
    // Token removal makes a second navigation to the same hash a same-document
    // navigation. Reload to exercise the new session without credentials.
    expect(new URL(page.url()).search).toBe('');
    await page.reload();
    await id('ft-search-input').fill('行政处罚');
    await id('ft-search-btn').click();
    await expect(id('ft-search-error')).toContainText('未授权');
    expect(calls.length).toBe(7);
    // Do not forward the query to another origin on a redirect.
    await page.route('**/api/search', route => route.fulfill({ status: 307,
      headers: { location: 'http://localhost:' + url.port + '/moved' } }));
    await page.goto(host.url + '/?token=' + host.token + '#library');
    await id('ft-search-input').fill('行政处罚');
    await id('ft-search-btn').click();
    await expect(id('ft-search-error')).toBeVisible();
    await expect(id('ft-search-engine-badge')).toHaveCount(0);
    expect(calls.length).toBe(8);
    expect(forbidden).toEqual([]);
  } finally {
    if (handle) await handle.close();
    if (before.config === undefined) delete process.env.SIZHI_CONFIG_DIR;
    else process.env.SIZHI_CONFIG_DIR = before.config;
    if (before.sqlite === undefined) delete process.env.SIZHI_SEARCH_SQLITE_DIR;
    else process.env.SIZHI_SEARCH_SQLITE_DIR = before.sqlite;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
