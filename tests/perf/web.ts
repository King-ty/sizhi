import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from '@playwright/test';
import { load, reading } from './target.ts';
import { startWebTiming } from './web-timing.ts';

export async function web() {
  const { createPlainStaticServer } = await load('scripts/serve-dist.mjs');
  const server = createPlainStaticServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const origin = 'http://127.0.0.1:' + address.port;
    const { metrics, facts } = reading();
    const browser = await chromium.launch({ executablePath: process.env.SIZHI_BROWSER, args: ['--enable-precise-memory-info'] });
    try {
      const page = await browser.newPage({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 940 } });
      let external = 0;
      const errors: string[] = [];
      page.on('pageerror', err => errors.push(err.name));
      page.on('request', req => {
        if (req.url().startsWith('http') && new URL(req.url()).origin !== origin) external++;
      });
      await page.addInitScript(startWebTiming);
      for (const step of ['cold', 'return', 'library', 'workbench'] as const) {
        const navigation = step === 'cold' || step === 'return';
        if (navigation) await page.goto(origin + '/');
        else await page.getByTestId('nav-' + step).click();
        await page.waitForFunction(key => window.sizhiPerformance.ready[key] !== undefined, step);
        await page.waitForLoadState('networkidle');
        // A hash navigation may already be idle when its last paint is queued.
        await page.evaluate(() => new Promise<void>(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        const stat = await page.evaluate(includeDocument => {
          const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
          if (includeDocument) entries.push(...performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]);
          return {
            requests: entries.length,
            bytes: entries.reduce((n, item) => n + item.transferSize, 0),
            data: entries.filter(item => /\/(?:model-data|wasm|proof|wasm-z3)\//.test(item.name)).length,
            ...window.sizhiPerformance,
          };
        }, navigation);
        metrics[step + '.requests'] = stat.requests;
        metrics[step + '.bytes'] = stat.bytes;
        metrics[step + '.data'] = stat.data;
        const ready = stat.ready[step];
        assert.ok(ready !== undefined && ready > 0);
        metrics[step + '.readyMs'] = ready;
        metrics[step + '.longTaskMs'] = stat.long;
        metrics.peakJsBytes = Math.max(metrics.peakJsBytes || 0, stat.peak);
        if (!navigation) {
          const rows = step === 'library' ? page.getByTestId('lib-model-item')
            : page.getByTestId('workbench-model-select').locator('option');
          metrics[step + '.rows'] = await rows.count();
          assert.ok(metrics[step + '.rows'] > 0);
        }
      }
      assert.ok(metrics.peakJsBytes > 0 && metrics['cold.bytes'] > 0);
      metrics.external = external;
      metrics.errors = errors.length;
      facts.browser = browser.version();
      return { metrics, facts };
    } finally { await browser.close(); }
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
