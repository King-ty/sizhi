import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { componentDetails, inventoryIdentity, inventoryPath } from '../../lib/resources/manifest.ts';

test('静态网页按目标内容复用，清单换版和缓存字节损坏后只重新取得对应资源', async ({ page }) => {
  const indexName = 'model-data/models-index.json';
  const manifest = JSON.parse(readFileSync('public/' + inventoryPath, 'utf8'));
  let bytes = readFileSync('public/' + indexName);
  let requests = 0;
  await page.route('**/' + inventoryPath, r => r.fulfill({ json: manifest }));
  await page.route('**/' + indexName, r => {
    requests++;
    return r.fulfill({ body: bytes, contentType: 'application/json' });
  });
  const check = async () => {
    await page.goto('/#library');
    await page.getByTestId('lib-model-item').first().click();
    await expect(page.getByTestId('lib-model-id')).not.toBeEmpty();
  };
  await check();
  expect(requests).toBe(1);
  await page.reload();
  await page.getByTestId('lib-model-item').first().click();
  await expect(page.getByTestId('lib-model-id')).not.toBeEmpty();
  expect(requests).toBe(1);

  // A byte-only change preserves the actual upstream legal data.
  bytes = Buffer.concat([bytes, Buffer.from('\n')]);
  manifest.files[indexName].bytes = bytes.length;
  manifest.hashes[indexName] = createHash('sha256').update(bytes).digest('hex');
  manifest.components = componentDetails(manifest.files);
  manifest.identity = inventoryIdentity(manifest);
  await page.reload();
  await page.getByTestId('lib-model-item').first().click();
  await expect(page.getByTestId('lib-model-id')).not.toBeEmpty();
  expect(requests).toBe(2);
  const record = await page.evaluate(async ({ hash, name }) => {
    const storage = await caches.open('sizhi-content-v2');
    const url = new URL('.sizhi/objects/v3/' + hash, document.baseURI).href;
    if (!await storage.match(url)) throw new Error('缺少缓存');
    await storage.put(url, new Response('corrupt'));
    return JSON.parse(localStorage.getItem('sizhi.resource.v2.' + name) || 'null');
  }, { hash: manifest.hashes[indexName], name: indexName });
  expect(Object.keys(record).sort()).toEqual(['digest', 'file', 'schema', 'upstreamCommit']);
  await page.reload();
  await page.getByTestId('lib-model-item').first().click();
  await expect(page.getByTestId('lib-model-id')).not.toBeEmpty();
  expect(requests).toBe(3);
});

test('两个版本并用时保留旧文件，退出旧页后等下次打开首页才回收', async ({ page, context }) => {
  const file = 'model-data/models-index.json';
  const prior = JSON.parse(readFileSync('public/' + inventoryPath, 'utf8'));
  const current = structuredClone(prior);
  const bytes = Buffer.concat([readFileSync('public/' + file), Buffer.from('\n')]);
  current.files[file].bytes = bytes.length;
  current.hashes[file] = createHash('sha256').update(bytes).digest('hex');
  current.components = componentDetails(current.files);
  current.identity = inventoryIdentity(current);
  const previous = await context.newPage();
  await previous.goto('/#library');
  await expect(previous.getByTestId('lib-model-item').first()).toBeVisible();
  let requests = 0;
  await page.route('**/' + inventoryPath, route => route.fulfill({ json: current }));
  await page.route('**/' + file, route => {
    requests++;
    return route.fulfill({ body: bytes, contentType: 'application/json' });
  });
  await page.goto('/#library');
  await expect(page.getByTestId('lib-model-item').first()).toBeVisible();
  const present = () => page.evaluate(async hashes => {
    const cache = await caches.open('sizhi-content-v2');
    const result = [];
    for (const digest of hashes) {
      result.push(!!await cache.match(new URL('.sizhi/objects/v3/' + digest, document.baseURI).href));
    }
    return result;
  }, [prior.hashes[file], current.hashes[file]]);
  expect(await present()).toEqual([true, true]);
  await previous.close();
  expect(await present()).toEqual([true, true]);
  await page.goto('/#home');
  await page.reload();
  await expect.poll(present).toEqual([false, true]);
  expect(requests).toBe(1);
});

test('浏览器不提供跨页协调时不清理旧副本，也不报卸载完成', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'locks', { value: undefined }); });
  await page.goto('/#home');
  await page.getByTestId('nav-components').click();
  const item = page.getByTestId('component-z3');
  await item.getByRole('button', { name: '安装' }).click();
  await expect(item).toContainText('已安装', { timeout: 60000 });
  page.once('dialog', dialog => dialog.accept());
  await item.getByRole('button', { name: '卸载' }).click();
  await expect(page.getByTestId('component-panel')).toContainText('无法确认占用情况');
  await expect(item).toContainText('已安装');
});
