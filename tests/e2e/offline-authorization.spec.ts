import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startSizhiServe } from '../../cli/serve.mjs';
import { startRuntimeOnlyStaticServer } from '../../scripts/verify-exe.mjs';
import { inventoryPath } from '../../lib/resources/manifest.ts';

test('离线网页只在同意后补一个缺失的模型分包，并继续当前计算', async ({ page }) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-page-approval-'));
  const resourcesDir = path.join(temp, 'resources');
  const inventory = JSON.parse(fs.readFileSync(path.join('public', inventoryPath), 'utf8'));
  const missing = 'wasm/bridge_models.wasm';
  const mirror = await startRuntimeOnlyStaticServer();
  for (const file of [inventoryPath, ...Object.keys(inventory.files)]) {
    if (file === missing) continue;
    const to = path.join(resourcesDir, file);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join('public', file), to, fs.constants.COPYFILE_FICLONE);
  }
  const host = await startSizhiServe({
    port: 0, resourcesDir, bridgeOpts: { baseUrl: mirror.url, offline: true, cacheDir: path.join(temp, 'cache') },
  });
  try {
    const prompts: string[] = [];
    page.on('dialog', async d => {
      prompts.push(d.message());
      expect(mirror.requestedPaths).toHaveLength(0);
      await d.accept();
    });
    await page.goto(host.url + '/#builder');
    await expect(page.getByTestId('builder-root-summary')).toHaveAttribute('data-lean-value', 'established');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(mirror.url);
    expect(prompts[0]).toContain(String(inventory.files[missing].bytes));
    expect(mirror.requestedPaths).toEqual([missing]);
    await page.reload();
    await expect(page.getByTestId('builder-root-summary')).toHaveAttribute('data-lean-value', 'established');
    expect(prompts).toHaveLength(1);
    expect(mirror.requestedPaths).toEqual([missing]);
  } finally {
    await host.close();
    await mirror.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
