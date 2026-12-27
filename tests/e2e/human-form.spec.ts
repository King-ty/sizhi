import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

test.describe('方案 A 人类中文表单、四段原文与审阅报告（100% 接入，无跳过）', () => {
  test('中文表单试算翻转、schema 内联提示禁用、四段原文与审阅卡 Markdown/打印样式', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'ready', { timeout: 60_000 });
    await expect(page.getByTestId('install-agent-card')).toBeVisible();
    await page.getByTestId('copy-install-cmd-btn').click();
    await expect(page.getByTestId('install-cmd-text')).toContainText('sizhi install');
    expect(await page.getByTestId('releases-download-link').getAttribute('href')).toContain('github.com/King-ty/sizhi/releases');
    await page.getByTestId('nav-library').click();

    await page.getByTestId('lib-search').fill('art42GeneralTimeLimit');
    const item = page.locator('[data-testid="lib-model-item"][data-model-id$="art42GeneralTimeLimit"]').first();
    await expect(item).toBeVisible({ timeout: 30_000 });
    await item.click();
    await expect(page.getByTestId('lib-model-id')).toHaveText('CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit');

    // 四段上游说明原文卡完整展示
    await expect(page.getByTestId('model-reading-notes')).toBeVisible();
    await expect(page.getByTestId('model-note-conclusion')).toBeVisible();
    await expect(page.getByTestId('model-note-conclusion')).not.toBeEmpty();
    await expect(page.getByTestId('model-note-external-facts')).toBeVisible();
    await expect(page.getByTestId('model-note-assumptions')).toBeVisible();
    await expect(page.getByTestId('model-note-scope')).toBeVisible();

    // schema 错误内联提示 + 禁用运行按钮（不依赖后端报错）
    await page.getByTestId('param-input-0').fill('abc');
    await expect(page.getByTestId('param-schema-error-0')).toBeVisible();
    await expect(page.getByTestId('run-model-trial-btn')).toBeDisabled();

    // 纯中文控件试算：35 日 / 未延长否定 -> established
    await page.getByTestId('param-input-0').fill('35');
    await expect(page.getByTestId('param-schema-error-0')).toHaveCount(0);
    await page.getByTestId('param-input-1').selectOption('negated');
    await expect(page.getByTestId('run-model-trial-btn')).toBeEnabled();
    await page.getByTestId('run-model-trial-btn').click();
    await expect(page.getByTestId('trial-result')).toHaveAttribute('data-status', 'ok', { timeout: 60_000 });
    await expect(page.getByTestId('trial-result')).toContainText('established');

    // 改数字参数翻转为 negated
    await page.getByTestId('param-input-0').fill('15');
    await page.getByTestId('run-model-trial-btn').click();
    await expect(page.getByTestId('trial-result')).toContainText('negated', { timeout: 30_000 });
    await expect(page.getByTestId('review-result-line')).toContainText('negated');

    const hashText = await page.getByTestId('review-hash').innerText();
    expect(hashText).toMatch(/[0-9a-f]{64}/);

    await page.getByTestId('copy-review-md-btn').click();
    const md = await page.getByTestId('review-md-text').inputValue();
    expect(md).toContain('中华人民共和国行政许可法');
    expect(md).toContain('art42GeneralTimeLimit');
    expect(md).toContain('negated');
    expect(md).toContain(hashText.replace('reviewHash：', '').trim());
    expect(md).toContain('不等于该事实已在法律上被证明为真');

    // 打印样式：顶栏与参数表单在 print 媒体下隐藏，审阅卡可见
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.topbar')).toBeHidden();
    await expect(page.getByTestId('model-review-card')).toBeVisible();
    await expect(page.getByTestId('param-row-0')).toBeHidden();
    await page.emulateMedia({ media: 'screen' });
    await expect(page.getByTestId('run-model-trial-btn')).toBeVisible();
  });

  test('enum 下拉与 fn-expr 公式预设中文控件真实 WASM 试算成功（无跳过）', async ({ page }) => {
    const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'qa-data/manifest.json'), 'utf8')) as {
      models: Array<{ id: string; supported: boolean; params: Array<{ kind: string; values?: string[]; ret?: { kind?: string } }> }>;
    };
    const enumTarget = manifest.models.find((m) =>
      m.supported && m.params.length === 1 && m.params[0].kind === 'enum' && Array.isArray(m.params[0].values) && m.params[0].values.length > 0,
    );
    expect(enumTarget, '全库应含单参数 enum 可算模型').toBeTruthy();

    await page.goto('/');
    await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'ready', { timeout: 60_000 });
    await page.getByTestId('nav-library').click();
    await page.getByTestId('lib-search').fill(enumTarget!.id);
    const eItem = page.locator(`[data-testid="lib-model-item"][data-model-id="${enumTarget!.id}"]`);
    await expect(eItem).toBeVisible({ timeout: 20_000 });
    await eItem.click();
    await expect(page.getByTestId('lib-model-id')).toHaveText(enumTarget!.id);
    const enumSelect = page.getByTestId('param-input-0');
    const tagName = await enumSelect.evaluate((el) => el.tagName.toLowerCase());
    expect(tagName).toBe('select');
    await enumSelect.selectOption(enumTarget!.params[0].values![0]);
    await page.getByTestId('run-model-trial-btn').click();
    await expect(page.getByTestId('trial-result')).toHaveAttribute('data-status', 'ok', { timeout: 90_000 });

    // fn-expr：默认用公式预设下拉（非空白 JSON 输入框），预设可试算
    const fnTarget = manifest.models.find((m) =>
      m.supported && m.params.some((p) => p.kind === 'fn-expr' && p.ret && (p.ret.kind === 'tri' || p.ret.kind === 'int' || p.ret.kind === 'bool')),
    );
    expect(fnTarget, '全库应含 fn-expr 可算模型').toBeTruthy();
    await page.getByTestId('lib-search').fill(fnTarget!.id);
    const fItem = page.locator(`[data-testid="lib-model-item"][data-model-id="${fnTarget!.id}"]`);
    await expect(fItem).toBeVisible({ timeout: 20_000 });
    await fItem.click();
    await expect(page.getByTestId('lib-model-id')).toHaveText(fnTarget!.id);
    const fnIdx = fnTarget!.params.findIndex((p) => p.kind === 'fn-expr');
    await expect(page.getByTestId(`param-funexpr-hint-${fnIdx}`)).toBeVisible();
    const presetSel = page.getByTestId(`param-input-${fnIdx}-preset`);
    await expect(presetSel).toBeVisible();
    // 选择一个恒定公式预设后运行
    const optVals = await presetSel.locator('option').evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
    const constPreset = optVals.find((v) => v.startsWith('const-'));
    expect(constPreset).toBeTruthy();
    await presetSel.selectOption(constPreset!);
    await page.getByTestId('run-model-trial-btn').click();
    await expect(page.getByTestId('trial-result')).toHaveAttribute('data-status', 'ok', { timeout: 90_000 });
  });
});
