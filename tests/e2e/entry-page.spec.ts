import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { defaultKey, visitKey } from '../../web/entry-page.ts';

test('首次进入可跳过，回访展示审阅工作台，空白工作台没有模型或语料请求', async ({ page }) => {
  const fetched: string[] = [];
  page.on('request', r => { if (/\/(?:model-data|wasm|proof)\//.test(r.url())) fetched.push(new URL(r.url()).pathname); });
  await page.goto('/');
  await page.getByTestId('skip-intro').click();
  await expect(page.getByTestId('review-json-input')).toHaveValue('');
  await page.goBack();
  await expect(page.getByTestId('skip-intro')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('review-json-input')).toHaveValue('');
  await page.waitForLoadState('networkidle');
  expect(fetched).toEqual([]);
  expect(await page.evaluate(k => localStorage.getItem(k), visitKey)).toBe('1');
  expect(await page.evaluate(k => localStorage.getItem(k), defaultKey)).toBeNull();
});

test('默认页选择与清除，所有原有链接都优先于设置，未知设置回退', async ({ page }) => {
  await page.goto('/');
  const pref = page.getByTestId('preferred-page');
  await pref.selectOption('trial');
  await page.reload();
  await expect(page.getByTestId('lib-search')).toBeVisible();
  await expect(page.getByTestId('fulltext-search-card')).toHaveCount(0);
  await pref.selectOption('start');
  await page.reload();
  await expect(page.getByTestId('install-agent-card')).toBeVisible();
  for (const [route, marker] of [
    ['workbench', 'workbench-page'], ['library', 'fulltext-search-card'],
    ['builder', 'builder-model-search'], ['selfcheck', 'manual-json-input'],
  ]) {
    await page.goto('/#' + route);
    await expect(page.getByTestId(marker)).toBeVisible();
    await expect(pref).toHaveValue('start');
  }
  await pref.selectOption('');
  expect(await page.evaluate(k => localStorage.getItem(k), defaultKey)).toBeNull();
  await page.goto('/');
  await expect(page.getByTestId('task-home')).toBeVisible();
  await page.evaluate(k => localStorage.setItem(k, '__proto__'), defaultKey);
  await page.reload();
  await expect(page.getByTestId('task-home')).toBeVisible();
});

test('演示与实际审阅隔离，临时保存输入和真实报告，刷新后清除', async ({ page }) => {
  const bytes = readFileSync('skills/legal-verifier/examples/selfcheck.example.json');
  await page.goto('/#home');
  await page.getByTestId('review-file').setInputFiles({ name: 'fictional.json', mimeType: 'application/json', buffer: bytes });
  await page.getByTestId('review-run-btn').click();
  await expect(page.getByTestId('review-report-root')).toHaveAttribute('data-overall', 'pass');
  await page.getByTestId('nav-selfcheck').click();
  await page.getByTestId('manual-fill-reject').click();
  await page.getByTestId('manual-run-btn').click();
  await expect(page.getByTestId('manual-report-root')).toHaveAttribute('data-overall', 'rejected');
  await page.getByTestId('nav-home').click();
  await expect(page.getByTestId('review-report-root')).toHaveAttribute('data-overall', 'pass');
  await expect(page.getByTestId('review-json-input')).toHaveValue(bytes.toString());
  const marker = 'fictional-temporary-input';
  await page.getByTestId('review-json-input').fill(marker);
  await expect(page.getByTestId('review-report-root')).toHaveCount(0);
  await page.getByTestId('nav-builder').click();
  await page.getByTestId('nav-home').click();
  await expect(page.getByTestId('review-json-input')).toHaveValue(marker);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, history.state, location.hash]))).not.toContain(marker);
  await page.reload();
  await expect(page.getByTestId('review-json-input')).toHaveValue('');
  await expect(page.getByTestId('review-report-root')).toHaveCount(0);
});

test('工作台可直接检索法条和定位试算，查询不进地址或历史状态', async ({ page }) => {
  await page.goto('/#home');
  await page.getByTestId('home-query').fill('行政处罚法 第32条');
  await page.getByTestId('home-search').click();
  await expect(page.getByTestId('ft-article-item')).toContainText('第32条');
  await expect(page).toHaveURL(/\/#library$/);
  await page.getByTestId('nav-home').click();
  await page.getByTestId('home-query').fill('art42GeneralTimeLimit');
  await page.getByTestId('home-trial').click();
  await expect(page.getByTestId('lib-search')).toHaveValue('art42GeneralTimeLimit');
  await page.getByTestId('lib-model-item').filter({ hasText: 'art42GeneralTimeLimit' }).first().click();
  await page.getByTestId('fill-sample-args').click();
  await page.getByTestId('run-model-trial-btn').click();
  await expect(page.getByTestId('trial-result')).toHaveAttribute('data-status', 'ok');
  await expect(page).toHaveURL(/\/#trial$/);
  expect(await page.evaluate(() => history.state)).toBeNull();
});

test('禁止持久化时说明设置未保存，手动切换和直达仍能使用', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get: () => { throw new DOMException('disabled', 'SecurityError'); } });
  });
  await page.goto('/');
  await page.getByTestId('preferred-page').selectOption('library');
  await expect(page.getByRole('alert')).toContainText('未能保存');
  await page.getByTestId('skip-intro').click();
  await expect(page.getByTestId('review-json-input')).toBeVisible();
  await page.goto('/#library');
  await expect(page.getByTestId('lib-model-item').first()).toBeVisible();
  await page.goto('/');
  await expect(page.getByTestId('skip-intro')).toBeVisible();
});
