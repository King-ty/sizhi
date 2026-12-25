import { test, expect } from '@playwright/test';

test.describe('Agent 判断核验页（预填 + 一键场景按钮）', () => {
  test('打开页面默认已预填内容，法条速查无需打字点按钮即出结果与差异高亮', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('nav-verify').click();
    await expect(page.getByTestId('agent-verify-page')).toBeVisible();
    await page.getByTestId('verify-sub-quote').click();

    // Pre-filled from first paint: immediately hit
    await expect(page.getByTestId('quick-quote-input')).not.toHaveValue('');
    await expect(page.getByTestId('quick-quote-result')).toHaveAttribute('data-status', 'hit');

    await page.getByTestId('q-preset-typo-num').click();
    await expect(page.getByTestId('quick-quote-result')).not.toHaveAttribute('data-status', 'hit');
    await expect(page.getByTestId('quick-quote-diff')).toBeVisible();

    await page.getByTestId('q-preset-drop-not').click();
    await expect(page.getByTestId('quick-quote-result')).not.toHaveAttribute('data-status', 'hit');
    expect((await page.getByTestId('quick-quote-diff').locator('ins.diff-add').allInnerTexts()).join('')).toContain('不');

    await page.getByTestId('q-preset-fabricated').click();
    await expect(page.getByTestId('quick-quote-result')).toHaveAttribute('data-status', 'miss');

    await page.getByTestId('q-preset-orig').click();
    await expect(page.getByTestId('quick-quote-result')).toHaveAttribute('data-status', 'hit');
  });

  test('段落自动挑引文：默认预填即一绿一红，预设按钮一键切换', async ({ page }) => {
    await page.goto('#verify');
    await page.getByTestId('verify-sub-extract').click();
    await expect(page.getByTestId('extract-input')).not.toHaveValue('');
    await expect(page.getByTestId('extract-results').locator('[data-status="hit"]').first()).toBeVisible();
    expect(await page.getByTestId('extract-results').locator('[data-status]:not([data-status="hit"])').count()).toBeGreaterThan(0);

    await page.getByTestId('p-preset-all-true').click();
    expect(await page.getByTestId('extract-results').locator('[data-status="hit"]').count()).toBeGreaterThanOrEqual(2);
    expect(await page.getByTestId('extract-results').locator('[data-status]:not([data-status="hit"])')).toHaveCount(0);

    await page.getByTestId('p-preset-all-fake').click();
    await expect(page.getByTestId('extract-results').locator('[data-status="hit"]')).toHaveCount(0);
  });

  test('打字填表页五个一键场景按钮：全绿/三类打回/稳健性反例全部一键即现', async ({ page }) => {
    await page.goto('#verify');
    await page.getByTestId('engine-select').selectOption('wasm');
    await expect(page.getByTestId('active-engine')).toHaveText('wasm', { timeout: 45_000 });
    await page.getByTestId('nav-verify').click();

    for (const [key, expected] of [
      ['ok-ontime', 'verified'],
      ['ok-overdue', 'verified'],
      ['bad-conclusion', 'rejected'],
      ['bad-evidence', 'rejected'],
      ['bad-robustness', 'rejected'],
    ] as const) {
      await page.getByTestId(`form-preset-${key}`).click();
      await expect(page.getByTestId('verify-report')).toHaveAttribute('data-overall', expected);
    }

    // Last preset is robustness counterexample: verify counterexample row is visible
    await expect(page.getByTestId('robustness-item')).toHaveAttribute('data-status', 'fail');
    await expect(page.getByTestId('verify-feedback')).toBeVisible();

    // Manual typing tweak on top of preset still works
    await page.getByTestId('form-preset-ok-overdue').click();
    await expect(page.getByTestId('verify-report')).toHaveAttribute('data-overall', 'verified');
    await page.getByTestId('v-expected-conclusion').selectOption('negated');
    await page.getByTestId('run-form-verify-btn').click();
    await expect(page.getByTestId('verify-report')).toHaveAttribute('data-overall', 'rejected');

    await page.getByTestId('copy-feedback-btn').click();
    await expect(page.getByTestId('copy-feedback-tip')).toBeVisible();
  });

  test('Agent JSON 模式：预填非空、三个一键预设按钮与 JSON 导入工作正常', async ({ page }) => {
    await page.goto('#verify');
    await page.getByTestId('verify-sub-json').click();
    await expect(page.getByTestId('verify-json-input')).not.toHaveValue('');

    await page.getByTestId('j-preset-ok').click();
    await expect(page.getByTestId('verify-report')).toHaveAttribute('data-overall', 'verified');

    await page.getByTestId('j-preset-bad-model').click();
    await expect(page.getByTestId('verify-report')).toHaveAttribute('data-overall', 'rejected');

    await page.getByTestId('j-preset-bad-quote').click();
    await expect(page.getByTestId('verify-report')).toHaveAttribute('data-overall', 'rejected');
  });

  test('卷宗原文与打字输入不写入 localStorage（隐私核查）', async ({ page }) => {
    await page.goto('#verify');
    await page.getByTestId('verify-sub-form').click();
    await expect(page.getByTestId('v-material-text')).toBeVisible();
    await page.getByTestId('v-material-text').fill('私密测试卷宗-不要持久化-998877');
    const keys = await page.evaluate(() => {
      const out: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i) || '';
        out.push(k + '=' + (localStorage.getItem(k) || ''));
      }
      return out;
    });
    expect(keys.join('\n')).not.toContain('998877');
  });
});
