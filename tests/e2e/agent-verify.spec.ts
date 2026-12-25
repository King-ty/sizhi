import { test, expect } from '@playwright/test';

test.describe('Agent 判断核验页（纯本地打字与 JSON 核验）', () => {
  test('法条打字速查：输入原文命中、打错天数显示差异高亮', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('nav-verify').click();
    await expect(page.getByTestId('agent-verify-page')).toBeVisible();
    await page.getByTestId('verify-sub-quote').click();

    await page.getByTestId('quick-quote-input').fill('行政机关应当自受理行政许可申请之日起二十日内作出行政许可决定');
    await expect(page.getByTestId('quick-quote-result')).toHaveAttribute('data-status', 'hit');
    await expect(page.getByTestId('quick-quote-status')).toContainText('逐字命中');

    await page.getByTestId('quick-quote-input').fill('行政机关应当自受理行政许可申请之日起三十日内作出行政许可决定');
    await expect(page.getByTestId('quick-quote-result')).not.toHaveAttribute('data-status', 'hit');
    await expect(page.getByTestId('quick-quote-diff')).toBeVisible();
    expect((await page.getByTestId('quick-quote-diff').locator('del.diff-del').allInnerTexts()).join('')).toContain('三');
    expect((await page.getByTestId('quick-quote-diff').locator('ins.diff-add').allInnerTexts()).join('')).toContain('二');
  });

  test('中文段落自动挑引文：真引文命中、编造引文标红', async ({ page }) => {
    await page.goto('#verify');
    await page.getByTestId('verify-sub-extract').click();
    await page.getByTestId('extract-input').fill('某文章称「行政机关应当自受理行政许可申请之日起二十日内作出行政许可决定」，但又说「所有许可一律应当在十分钟内办完不得延长」。');
    await expect(page.getByTestId('extract-item').first()).toBeVisible();
    await expect(page.getByTestId('extract-results').locator('[data-status="hit"]').first()).toBeVisible();
    const badCount = await page.getByTestId('extract-results').locator('[data-status]:not([data-status="hit"])').count();
    expect(badCount).toBeGreaterThan(0);
  });

  test('打字填表核验：真值一致全绿、改错结论打回并给修正反馈；JSON 示例与导入一致', async ({ page }) => {
    await page.goto('#verify');
    await page.getByTestId('engine-select').selectOption('wasm');
    await expect(page.getByTestId('active-engine')).toHaveText('wasm', { timeout: 45_000 });
    await page.getByTestId('nav-verify').click();

    await page.getByTestId('v-model-select').selectOption('CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit');
    await expect(page.getByTestId('v-param-0')).toBeVisible();
    await page.getByTestId('v-param-0').fill('25');
    await page.getByTestId('v-param-1').selectOption('negated');
    await page.getByTestId('v-expected-conclusion').selectOption('established');

    const materialSentence = '虚构卷宗记载该申请于周一受理，办理天数已达二十五天，且未有负责人签字批准延长。';
    await page.getByTestId('v-material-text').fill(materialSentence);
    await page.getByTestId('v-evidence-0').fill('办理天数已达二十五天');

    await page.getByTestId('v-rob-toggle').check();
    await page.getByTestId('v-rob-arg').selectOption('0');
    await page.getByTestId('v-rob-cands').fill('21,25,30');

    await page.getByTestId('run-form-verify-btn').click();
    await expect(page.getByTestId('verify-report')).toHaveAttribute('data-overall', 'verified');
    await expect(page.getByTestId('verify-overall')).toContainText('全部核验通过');
    await expect(page.getByTestId('robustness-item')).toHaveAttribute('data-status', 'pass-exhaustive');

    // 改错结论后打回
    await page.getByTestId('v-expected-conclusion').selectOption('negated');
    await page.getByTestId('run-form-verify-btn').click();
    await expect(page.getByTestId('verify-report')).toHaveAttribute('data-overall', 'rejected');
    await expect(page.getByTestId('verify-feedback')).toBeVisible();
    const fbVal = await page.getByTestId('feedback-textarea').inputValue();
    expect(fbVal).toContain('模型结论核验未通过');

    // 点击复制按钮不报错并给出提示
    await page.getByTestId('copy-feedback-btn').click();
    await expect(page.getByTestId('copy-feedback-tip')).toBeVisible();

    // 表单转 JSON 与 JSON 示例核验
    await page.getByTestId('v-expected-conclusion').selectOption('established');
    await page.getByTestId('form-to-json-btn').click();
    expect(await page.getByTestId('verify-json-input').inputValue()).toContain('rule-sandbox-verify');
    await page.getByTestId('v-fill-example').click();
    await page.getByTestId('run-json-verify-btn').click();
    await expect(page.getByTestId('verify-report')).toHaveAttribute('data-overall', 'verified');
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
