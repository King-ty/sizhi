import { expect, test } from '@playwright/test';
import { chooseTarget } from './choose-target.ts';

const last = 'CnLaw.Semantics.HeatBenefits.canCoolAtBest';
const suffix = 'canCoolAtBest';

test('同一目录只加载一次，按法条翻页，键盘选中末尾模型，换页不丢选择', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', r => requests.push(new URL(r.url()).pathname));
  const response = page.waitForResponse(r => r.url().endsWith('/models-index.json'));
  await page.goto('/#library');
  const items = page.getByTestId('lib-model-item');
  await expect(items.first()).toBeVisible();
  expect((await response).headers()['content-encoding']).toBe('gzip');
  await expect(page.getByTestId('lib-count')).toContainText('24503');
  const ids = () => items.evaluateAll(rows => rows.map(row => row.getAttribute('data-model-id')));
  const first = await ids();
  expect(first.length).toBeGreaterThan(0);
  expect(first.length).toBeLessThanOrEqual(40);
  await page.getByTestId('lib-next').click();
  await expect(page.getByTestId('lib-count')).toContainText(`第 ${first.length + 1}–`);
  expect((await ids()).some(id => first.includes(id))).toBe(false);
  await page.getByTestId('lib-previous').click();
  await expect(items.first()).toBeVisible();
  expect(await ids()).toEqual(first);
  const query = page.getByTestId('lib-search');
  for (const text of [last, suffix]) {
    await query.fill(text);
    await expect(items).toHaveCount(1);
    await expect(items.first()).toHaveAttribute('data-model-id', last);
  }
  expect(requests.filter(s => s.includes('/spec-packs/'))).toEqual([]);
  await items.first().focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('lib-model-id')).toHaveText(last);
  await query.clear();
  await page.getByTestId('lib-next').click();
  await expect(page.getByTestId('lib-model-id')).toHaveText(last);
  expect(requests.filter(s => s.includes('/spec-packs/'))).toHaveLength(1);
  await page.getByTestId('nav-workbench').click();
  await chooseTarget(page, last);
  await page.getByTestId('workbench-model-search').clear();
  await page.getByTestId('workbench-next').click();
  await expect(page.getByTestId('workbench-count')).toContainText(`第 ${first.length + 1}–`);
  await expect(page.getByTestId('workbench-model-select')).toHaveValue(last);
  expect(await page.getByTestId('workbench-model-select').locator('option').count()).toBeLessThanOrEqual(41);
  await page.getByTestId('nav-builder').click();
  const builder = page.getByTestId('builder-model-picker');
  await page.getByTestId('builder-model-search').fill(suffix);
  await builder.selectOption(last);
  await page.getByTestId('builder-model-search').clear();
  await page.getByTestId('builder-next').click();
  await expect(page.getByTestId('builder-count')).toContainText(`第 ${first.length + 1}–`);
  await expect(builder).toHaveValue(last);
  expect(await builder.locator('option').count()).toBeLessThanOrEqual(41);
  expect(requests.filter(s => s.endsWith('/models-index.json'))).toHaveLength(1);
  expect(requests.filter(s => s.includes('/spec-packs/')).length).toBeLessThan(10);
});

test.describe('触摸选择', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('触屏翻页后按模型名定位并选中', async ({ page }) => {
    await page.goto('/#library');
    await page.getByTestId('lib-next').tap();
    await page.getByTestId('lib-search').fill(suffix);
    await page.getByTestId('lib-model-item').filter({ hasText: last }).tap();
    await expect(page.getByTestId('lib-model-id')).toHaveText(last);
    await page.getByTestId('use-model-btn').tap();
    await expect(page.getByTestId('workbench-model-select')).toHaveValue(last);
  });
});
