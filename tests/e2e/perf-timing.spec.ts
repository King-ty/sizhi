import { test, expect } from '@playwright/test';
import { startWebTiming } from '../perf/web-timing.ts';

test('网页计时从导航或实际点击开始，到控件可用的首帧停止，读取晚不改变结果', async ({ page }) => {
  await page.addInitScript(startWebTiming);
  await page.route('**/timing-sample', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `<span data-testid="wasm-status">就绪</span>
      <button data-testid="skip-intro">进入</button>
      <button data-testid="nav-library">目录</button>
      <button data-testid="lib-model-item" hidden>第一项</button>
      <button data-testid="nav-workbench">工作台</button>
      <select data-testid="workbench-model-select"><option disabled>等待</option></select>`,
  }));
  await page.goto('/timing-sample');
  const frames = () => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() =>
    requestAnimationFrame(() => resolve()))));
  const sample = () => page.evaluate(() => window.sizhiPerformance);
  await frames();
  const cold = await sample();
  expect(cold.start).toBe(0);
  expect(cold.ready.cold).toBeGreaterThan(0);
  expect(cold.ready.return).toBeUndefined();

  await page.getByTestId('nav-library').click();
  await frames();
  const waiting = await sample();
  expect(waiting.start).toBeGreaterThanOrEqual(cold.ready.cold!);
  expect(waiting.ready.library).toBeUndefined();
  await page.getByTestId('lib-model-item').evaluate(button => button.removeAttribute('hidden'));
  await frames();
  const library = await sample();
  expect(library.ready.library).toBeGreaterThan(0);
  await frames();
  expect((await sample()).ready.library).toBe(library.ready.library);

  await page.getByTestId('nav-workbench').click();
  await frames();
  const pending = await sample();
  expect(pending.start).toBeGreaterThan(waiting.start);
  expect(pending.ready.workbench).toBeUndefined();
  await page.getByTestId('workbench-model-select').evaluate(el => el.appendChild(new Option('目标')));
  await frames();
  expect((await sample()).ready.workbench).toBeGreaterThan(0);
});
