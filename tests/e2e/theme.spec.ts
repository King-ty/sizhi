import { expect, test, type Page } from '@playwright/test';

function theme(page: Page, name: '跟随系统' | '浅色' | '暗色') {
  return page.getByRole('group', { name: '外观' }).getByRole('button', { name, exact: true });
}

test('跟随系统、用户覆盖和跨标签同步，打印独立于屏幕外观', async ({ page, context }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  const root = page.locator('html');
  await expect(theme(page, '跟随系统')).toHaveAttribute('aria-pressed', 'true');
  await expect(root).toHaveCSS('color-scheme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(root).toHaveCSS('color-scheme', 'light');
  await theme(page, '暗色').focus();
  await page.keyboard.press('Enter');
  await expect(root).toHaveCSS('color-scheme', 'dark');
  await page.reload();
  await expect(theme(page, '暗色')).toHaveAttribute('aria-pressed', 'true');
  await expect(root).toHaveCSS('color-scheme', 'dark');
  await page.emulateMedia({ media: 'print' });
  await expect(root).toHaveCSS('color-scheme', 'light');
  await expect(page.locator('.topbar')).toBeHidden();
  await page.emulateMedia({ media: 'screen' });
  await expect(root).toHaveCSS('color-scheme', 'dark');

  const other = await context.newPage();
  await other.emulateMedia({ colorScheme: 'dark' });
  await other.goto('/');
  await theme(other, '浅色').click();
  await expect(theme(page, '浅色')).toHaveAttribute('aria-pressed', 'true');
  await expect(root).toHaveCSS('color-scheme', 'light');
  await theme(page, '跟随系统').click();
  await expect(other.locator('html')).toHaveCSS('color-scheme', 'dark');
  await expect(root).toHaveCSS('color-scheme', 'light');
});

test('禁用存储仍可切换，窄屏可访问，逻辑图配色随主题更新且计算结果不变', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() { throw new DOMException('disabled', 'SecurityError'); },
    });
  });
  await page.goto('/');
  await theme(page, '暗色').click();
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await expect(theme(page, '暗色')).toBeInViewport();
  await page.getByTestId('nav-builder').click();
  const result = page.getByTestId('builder-root-summary');
  await expect(result).toHaveAttribute('data-lean-value', 'established', { timeout: 60_000 });
  const wire = page.getByTestId('builder-canvas').locator('svg path').first();
  const stroke = await wire.evaluate((el) => getComputedStyle(el).stroke);
  await theme(page, '浅色').click();
  await expect(wire).not.toHaveCSS('stroke', stroke);
  await expect(result).toHaveAttribute('data-lean-value', 'established');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
