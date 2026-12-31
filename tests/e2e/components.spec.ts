import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startSizhiServe } from '../../cli/serve.mjs';
import { localInventory, copyResources } from '../../adapters/node-resource-inventory.ts';
import { inventoryPath, selectInventory } from '../../lib/resources/manifest.ts';

test.use({ trace: 'off', screenshot: 'off' });
test.setTimeout(150_000);

async function openManager(page: Page) {
  await page.getByTestId('nav-components').click();
  await expect(page.getByTestId('component-engine')).toBeVisible();
  await expect(page.getByTestId('component-panel')).toContainText('BM25');
}

test('静态站缓存扩展、安装后询问，跨页面保持偏好，卸载后回退，不探测服务', async ({ page }) => {
  const visits: string[] = [];
  page.on('request', r => { if (new URL(r.url()).pathname.startsWith('/api/')) visits.push(r.url()); });
  const id = (key: string) => page.getByTestId(key);
  await page.goto('/#library');
  await page.setViewportSize({ width: 320, height: 740 });
  await openManager(page);
  const item = id('component-sqlite');
  await expect(id('component-engine')).toHaveValue('scan');
  await item.getByRole('button', { name: '安装' }).click();
  await expect(id('component-ask')).toBeVisible({ timeout: 60_000 });
  await expect(id('component-engine')).toHaveValue('scan');
  await id('component-ask').getByText('设为默认', { exact: true }).click();
  await expect(id('component-engine')).toHaveValue('sqlite-fts5');
  expect(await id('component-panel').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  await id('component-panel').getByText('关闭', { exact: true }).click();
  await page.reload();
  const search = async (engine: RegExp) => {
    await id('ft-search-input').fill('哺乳');
    await id('ft-search-btn').click();
    await expect(id('ft-search-engine-badge')).toHaveText(engine, { timeout: 45_000 });
  };
  await search(/SQLite/);
  await id('ft-search-engine').selectOption('scan');
  await search(/原文精确扫描/);
  await openManager(page);
  await expect(item).toContainText('已安装');
  page.once('dialog', dialog => dialog.accept());
  await item.getByRole('button', { name: '卸载' }).click();
  await expect(item).toContainText('未安装');
  await expect(id('component-engine')).toHaveValue('sqlite-fts5');
  await id('component-panel').getByText('关闭', { exact: true }).click();
  await id('ft-search-engine').selectOption('');
  await search(/原文精确扫描/);
  await expect(id('engine-fallback')).toContainText('原偏好保留');
  expect(visits).toHaveLength(0);
});

test('本地组件管理只用当前服务的令牌，导入、修改偏好和卸载同步到 CLI，页面不保存令牌', async ({ page }) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-web-components-'));
  const old = { config: process.env.SIZHI_CONFIG_DIR, dir: process.env.SIZHI_SEARCH_SQLITE_DIR };
  process.env.SIZHI_CONFIG_DIR = tmp;
  process.env.SIZHI_SEARCH_SQLITE_DIR = path.join(tmp, 'sqlite');
  const resourcesDir = path.join(tmp, 'resources');
  const pub = path.resolve('public');
  const inventory = localInventory(pub);
  fs.mkdirSync(path.join(resourcesDir, 'model-data'), { recursive: true });
  fs.writeFileSync(path.join(resourcesDir, inventoryPath), JSON.stringify(selectInventory(inventory, 'standard')));
  const stage = path.join(tmp, 'stage');
  copyResources(pub, stage, selectInventory(inventory, 'sqlite'));
  const archive = path.join(tmp, 'sqlite.tar.gz');
  execFileSync(process.execPath, ['--input-type=module', '-e',
    "import { portableArchive } from './scripts/portable-archive.mjs'; await portableArchive(process.argv[1],process.argv[2],['model-data']);", archive, stage]);
  const host = await startSizhiServe({ port: 0, resourcesDir, sessionFile: path.join(tmp, 'state'),
    bridgeOpts: { cacheDir: tmp, offline: true } });
  const status = () => JSON.parse(execFileSync(process.execPath, ['cli/sizhi.mjs', 'component', 'status', 'sqlite', '--json'],
    { env: { ...process.env, HOME: tmp, SIZHI_CACHE_DIR: tmp, SIZHI_CONFIG_DIR: tmp, SIZHI_RESOURCES_DIR: resourcesDir }, encoding: 'utf8' }));
  try {
    await page.goto(host.url);
    await page.getByTestId('nav-components').click();
    await expect(page.getByRole('alert')).toContainText('未授权');
    await page.goto(host.url + '/?token=' + host.token);
    await openManager(page);
    expect(new URL(page.url()).search).toBe('');
    expect(await page.evaluate(key => [localStorage, sessionStorage].some(area =>
      Object.values(area).some(value => String(value).includes(key))), host.token)).toBe(false);
    const item = page.getByTestId('component-sqlite');
    await expect(item).toContainText('未安装');
    await item.locator('input[type=file]').setInputFiles(archive);
    await expect(page.getByTestId('component-ask')).toBeVisible({ timeout: 60_000 });
    await expect(item).toContainText('已安装');
    await page.getByTestId('component-ask').getByText('设为默认', { exact: true }).click();
    await expect(page.getByTestId('component-engine')).toHaveValue('sqlite-fts5');
    expect(status()).toMatchObject({ defaultEngine: 'sqlite-fts5', components: [{ installed: true }] });
    page.once('dialog', d => d.accept());
    await item.getByRole('button', { name: '卸载' }).click();
    await expect(item).toContainText('未安装');
    expect(status().components[0].installed).toBe(false);
    await page.goto('/#start');
    await openManager(page);
    await expect(page.getByTestId('component-engine')).toHaveValue('scan');
    await page.getByTestId('component-sqlite').locator('input[type=file]').setInputFiles(archive);
    await expect(page.getByTestId('component-ask')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('component-sqlite')).toContainText('已安装');
  } finally {
    await host.close();
    if (old.config) process.env.SIZHI_CONFIG_DIR = old.config;
    else delete process.env.SIZHI_CONFIG_DIR;
    if (old.dir) process.env.SIZHI_SEARCH_SQLITE_DIR = old.dir;
    else delete process.env.SIZHI_SEARCH_SQLITE_DIR;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
