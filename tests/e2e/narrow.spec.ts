import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

async function checkPage(page: Page, width: number) {
  const viewport = await page.evaluate(() => {
    const root = document.documentElement;
    return {
      width: root.clientWidth, scroll: root.scrollWidth,
      clipped: [root, document.body, document.querySelector('.app-shell')!, document.querySelector('main')!]
        .some(e => /^(hidden|clip)$/.test(getComputedStyle(e).overflowX)),
    };
  });
  expect(viewport).toEqual({ width, scroll: width, clipped: false });
}

for (const width of [320, 390, 1440]) {
  test.describe(`视口 ${width}${width < 600 ? ' 触屏' : ' 桌面'}`, () => {
    const touch = width < 600;
    test.use({ viewport: { width, height: touch ? 844 : 960 }, isMobile: touch, hasTouch: touch });

    test('审阅原话、下载、复制哈希、检索、试算、对撞与画布都只在局部滚动', async ({ page, browserName }) => {
      test.setTimeout(120_000);
      // WebKit authorizes writes on the actual click or tap. Its explicit write
      // permission is unsupported. Read the clipboard back in both engines.
      await page.context().grantPermissions(browserName === 'webkit'
        ? ['clipboard-read'] : ['clipboard-read', 'clipboard-write']);
      const id = (key: string) => page.getByTestId(key);
      const activate = async (key: string) => {
        if (touch) await id(key).tap(); else await id(key).click();
      };
      const verifyCopy = async (label: string, expected: string) => {
        const button = page.getByRole('button', { name: '复制' + label, exact: true });
        if (touch) await button.tap(); else await button.click();
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
      };
      await page.goto('/');
      await activate('skip-intro');
      await id('review-json-input').fill(readFileSync('skills/legal-verifier/examples/selfcheck.example.json', 'utf8'));
      await activate('review-run-btn');
      await expect(id('review-report-root')).toHaveAttribute('data-overall', 'pass');
      await expect(id('report-summary')).toBeVisible();
      await activate('review-report-tab-cards');
      await id('sc-source').first().locator('summary').click();
      await expect(id('sc-source').first().locator('pre')).not.toBeEmpty();
      await checkPage(page, width);
      const download = page.waitForEvent('download');
      await activate('review-report-dl-json');
      const report = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
      expect(report.overall).toBe('pass');
      expect(report.reportHash).toMatch(/^[a-f0-9]{64}$/);
      await verifyCopy('报告哈希', report.reportHash);
      await activate('review-report-tab-json');
      expect(JSON.parse(await id('review-report-json').inputValue())).toEqual(report);
      await checkPage(page, width);

      await id('home-query').fill('行政许可法 第42条');
      await activate('home-search');
      const item = id('ft-model-item').filter({ hasText: '.art42GeneralTimeLimit' }).first();
      const load = item.getByTestId('ft-load-model-btn');
      await load.click();
      await expect(id('lib-model-id')).toContainText('art42GeneralTimeLimit');
      await checkPage(page, width);
      if (touch) {
        await expect(id('lib-detail')).toBeInViewport();
        await activate('back-to-models');
        await expect(load).toBeInViewport();
        await load.tap();
        await expect(id('lib-detail')).toBeFocused();
      }
      await verifyCopy('模型 ID', 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit');
      if (touch) {
        await activate('jump-to-params');
        await expect(id('param-input-0')).toBeInViewport();
      }
      await id('param-input-0').fill('35');
      await id('param-input-1').selectOption('negated');
      await activate('run-model-trial-btn');
      await expect(id('trial-result')).toContainText('established');
      await expect(id('review-hash')).toContainText(/[0-9a-f]{64}/);
      const hash = (await id('review-hash').innerText()).split('：')[1];
      await verifyCopy('审阅哈希', hash);
      await checkPage(page, width);
      await activate('copy-review-md-btn');
      await expect(id('review-md-text')).not.toBeEmpty();
      await checkPage(page, width);

      await activate('use-model-btn');
      await activate('run-check-btn');
      await expect(id('report-article-status')).toBeVisible();
      await checkPage(page, width);
      const output = page.waitForEvent('download');
      await activate('download-json-btn');
      const collision = JSON.parse(readFileSync(await (await output).path(), 'utf8'));
      expect(collision.modelId).toContain('art42GeneralTimeLimit');
      expect(collision.completedCount).toBeGreaterThan(0);
      await activate('nav-builder');
      await expect(id('builder-root-summary')).toHaveAttribute('data-lean-value', 'established');
      await checkPage(page, width);
      if (touch) {
        const moved = await id('builder-canvas').evaluate(el => { el.scrollLeft = el.scrollWidth; return el.scrollLeft; });
        expect(moved).toBeGreaterThan(0);
        await checkPage(page, width);
      }
    });
  });
}
