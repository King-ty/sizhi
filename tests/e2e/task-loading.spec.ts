import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startSizhiServe } from '../../cli/serve.mjs';

const resource = /\/(?:model-data|wasm(?:-z3)?|proof)\//;
const task = /(?:SelfCheckDemoPage|LogicBuilderPage|ModelCorpusPage|WorkbenchHost|wasm-loader|sqlite3-|z3-worker)/;

for (const site of ['static', 'serve']) {
  test(`${site} 介绍页无资源预取；演示和首个实算分别取得所需内容`, async ({ page }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-task-entry-'));
    const host = site === 'serve' ? await startSizhiServe({ root: process.cwd(), port: 0,
      sessionFile: path.join(dir, 'session.json') }) : null;
    try {
      const paths: string[] = [];
      page.on('request', req => paths.push(new URL(req.url()).pathname));
      await page.goto(host ? `${host.url}/?token=${host.token}` : '/');
      await expect(page.getByTestId('install-agent-card')).toBeVisible();
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => new Promise<void>(resolve => requestIdleCallback(() => resolve())));
      expect(paths.filter(file => resource.test(file) || task.test(file))).toEqual([]);
      await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle');
      await page.getByTestId('quick-go-demo').click();
      await expect(page.getByTestId('manual-run-btn')).toBeEnabled();
      expect(paths.filter(file => /\/(?:wasm(?:-z3)?|proof)\/|\/model-data\/(?:models-index|spec-packs|search-)/.test(file))).toEqual([]);
      await page.getByTestId('manual-run-btn').click();
      await expect(page.getByTestId('manual-report-root')).toHaveAttribute('data-overall', 'pass', { timeout: 60_000 });
      await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'ready');
      expect(paths.filter(file => file.endsWith('/models-index.json'))).toHaveLength(1);
      expect(paths.filter(file => file.endsWith('/wasm-packs.json'))).toHaveLength(1);
      const packs = paths.filter(file => file.endsWith('.wasm'));
      expect(packs.length).toBeGreaterThan(0);
      expect(packs.length).toBeLessThanOrEqual(2);
      expect(paths.filter(file => /(?:\/search-|sqlite|wasm-z3|\/proof\/|WorkbenchHost|LogicBuilderPage)/.test(file))).toEqual([]);
    } finally {
      await host?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('模型模块读取失败可重试，其他页面不受影响', async ({ page }) => {
  let blocked = true;
  await page.route('**/wasm/*.wasm', route => blocked ? route.abort() : route.continue());
  await page.goto('/#selfcheck');
  await page.getByTestId('manual-run-btn').click();
  await expect(page.getByTestId('wasm-error-banner')).toBeVisible();
  await expect(page.getByTestId('manual-report-root')).toHaveCount(0);
  blocked = false;
  await page.getByTestId('manual-run-btn').click();
  await expect(page.getByTestId('manual-report-root')).toHaveAttribute('data-overall', 'pass');
  await expect(page.getByTestId('wasm-error-banner')).toHaveCount(0);
  await page.getByTestId('nav-library').click();
  await expect(page.getByTestId('lib-model-item').first()).toBeVisible();
});

test('单个页面脚本不可用仍可打开其他功能，重试只加载目标模块', async ({ page }) => {
  await page.route('**/SelfCheckDemoPage-*.js', r => r.abort(), { times: 1 });
  await page.goto('/#selfcheck');
  await expect(page.getByRole('alert')).toContainText('这个页面暂时无法打开');
  await page.getByTestId('nav-library').click();
  await expect(page.getByTestId('lib-model-item').first()).toBeVisible();
  await page.getByTestId('nav-selfcheck').click();
  await page.getByRole('button', { name: '重新加载页面模块' }).click();
  await expect(page.getByTestId('manual-run-btn')).toBeEnabled();
});

test('打开模型库只取目录，用户选中之后才取详情，试算时才加载计算模块', async ({ page }) => {
  const paths: string[] = [];
  page.on('request', req => paths.push(new URL(req.url()).pathname));
  await page.goto('/#library');
  await expect(page.getByTestId('lib-model-item').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(paths.filter(file => resource.test(file) && !/\/(?:models-index|resource-hashes)\.json$/.test(file))).toEqual([]);
  await page.getByTestId('lib-search').fill('art42GeneralTimeLimit');
  await page.getByTestId('lib-model-item').filter({ hasText: '.art42GeneralTimeLimit' }).first().click();
  await expect(page.getByTestId('lib-model-id')).toContainText('art42GeneralTimeLimit');
  await page.waitForLoadState('networkidle');
  expect(paths.filter(file => file.includes('/spec-packs/'))).toHaveLength(1);
  expect(paths.filter(file => file.includes('/wasm/'))).toEqual([]);
  await page.getByTestId('fill-sample-args').click();
  await page.getByTestId('run-model-trial-btn').click();
  await expect(page.getByTestId('trial-result')).toHaveAttribute('data-status', 'ok');
  expect(paths.filter(file => file.endsWith('.wasm'))).toHaveLength(1);
});

test('目录与模型参数缺失可以分别重试，不把错误当作无匹配项', async ({ page }) => {
  await page.route('**/models-index.json', r => r.abort(), { times: 1 });
  await page.route('**/spec-packs/*.json', r => r.abort(), { times: 1 });
  await page.goto('/#library');
  await page.getByRole('button', { name: '重新加载目录' }).click();
  const item = page.getByTestId('lib-model-item').first();
  await item.click();
  const id = await item.getAttribute('data-model-id');
  await page.getByRole('button', { name: '重试模型加载' }).click();
  await expect(page.getByTestId('lib-model-id')).toHaveText(id!);
});
