import { test, expect } from '@playwright/test';

test.describe('司直判断核验页（整段回答 / 打字 / 全语料 / 预设）', () => {
  test('默认整段回答核验：三个一键场景演示全绿、打回与 partial 封顶', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('nav-verify').click();
    await expect(page.getByTestId('panel-answer')).toBeVisible();

    await page.getByTestId('answer-preset-ok').click();
    await expect(page.getByTestId('verify-report')).toHaveAttribute('data-overall', 'verified');

    await page.getByTestId('answer-preset-fake-quote').click();
    await expect(page.getByTestId('verify-report')).toHaveAttribute('data-overall', 'rejected');

    await page.getByTestId('answer-preset-unverified-claim').click();
    await expect(page.getByTestId('verify-report')).toHaveAttribute('data-overall', 'partial');
    await expect(page.getByTestId('answer-summary')).toBeVisible();
    expect(Number(await page.getByTestId('unverified-claim-count').innerText())).toBeGreaterThan(0);
    await expect(page.getByTestId('unverified-claims-preview').first()).toBeVisible();
  });

  test('法条速查与全语料中文法名条号核验（含错条打回）', async ({ page }) => {
    await page.goto('#verify');
    await page.getByTestId('verify-sub-quote').click();
    await expect(page.getByTestId('quick-quote-result')).toHaveAttribute('data-status', 'hit');

    await page.getByTestId('q-preset-drop-not').click();
    await expect(page.getByTestId('quick-quote-result')).not.toHaveAttribute('data-status', 'hit');
    expect((await page.getByTestId('quick-quote-diff').locator('ins.diff-add').allInnerTexts()).join('')).toContain('不');

    await page.getByTestId('quick-quote-input').fill('建立劳动关系，应当订立书面劳动合同');
    await page.getByTestId('quick-citation-input').fill('《劳动合同法》第十条');
    await page.getByTestId('quick-deep-verify-btn').click();
    await expect(page.getByTestId('verify-report')).toHaveAttribute('data-overall', 'verified');

    await page.getByTestId('quick-citation-input').fill('《劳动合同法》第十一条');
    await page.getByTestId('quick-deep-verify-btn').click();
    await expect(page.getByTestId('verify-report')).toHaveAttribute('data-overall', 'rejected');
  });

  test('打字填表页六个一键场景全部一键即现（含三值自动补齐稳健全绿）', async ({ page }) => {
    await page.goto('#verify');
    await page.getByTestId('engine-select').selectOption('wasm');
    await expect(page.getByTestId('active-engine')).toHaveText('wasm', { timeout: 45_000 });
    await page.getByTestId('verify-sub-form').click();

    for (const [key, expected] of [
      ['ok-ontime', 'verified'],
      ['ok-overdue', 'verified'],
      ['ok-robust-35', 'verified'],
      ['bad-conclusion', 'rejected'],
      ['bad-evidence', 'rejected'],
      ['bad-robustness', 'rejected'],
    ] as const) {
      await page.getByTestId(`form-preset-${key}`).click();
      await expect(page.getByTestId('verify-report')).toHaveAttribute('data-overall', expected);
    }
  });

  test('段落挑引文与 Agent JSON 模式继续可用', async ({ page }) => {
    await page.goto('#verify');
    await page.getByTestId('verify-sub-extract').click();
    await page.getByTestId('p-preset-all-true').click();
    expect(await page.getByTestId('extract-results').locator('[data-status="hit"]').count()).toBeGreaterThanOrEqual(2);

    await page.getByTestId('verify-sub-json').click();
    await page.getByTestId('j-preset-ok').click();
    await expect(page.getByTestId('verify-report')).toHaveAttribute('data-overall', 'verified');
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
