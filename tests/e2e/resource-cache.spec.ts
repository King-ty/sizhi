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
    const url = new URL('.sizhi/objects/' + hash, document.baseURI).href;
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
