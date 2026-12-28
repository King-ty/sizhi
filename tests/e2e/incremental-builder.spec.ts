import { test, expect, type Page } from '@playwright/test';

async function monitor(page: Page) {
  // A test-only wrapper counts calls at the real Emscripten boundary. It delegates every call unchanged.
  await page.addInitScript(() => {
    const create = URL.createObjectURL.bind(URL);
    Object.assign(window, { calls: { models: 0, formulas: 0 } });
    URL.createObjectURL = blob => {
      const url = create(blob);
      if (!(blob instanceof Blob) || blob.type !== 'text/javascript') return url;
      return create(new Blob([`
        import factory from ${JSON.stringify(url)};
        URL.revokeObjectURL(${JSON.stringify(url)});
        export default async function(options) {
          const mod = await factory(options);
          const call = mod.ccall.bind(mod);
          mod.ccall = (name, ...args) => {
            if (name === 'bridge_call_c') window.calls.models++;
            if (name === 'logic_eval_c') window.calls.formulas++;
            return call(name, ...args);
          };
          return mod;
        }
      `], { type: blob.type }));
    };
  });
  await page.goto('/#builder');
  const id = (key: string) => page.getByTestId('builder-' + key);
  const counts = () => page.evaluate(() => (window as unknown as { calls: { models: number; formulas: number } }).calls);
  const phase = (value: string) => expect(id('activity')).toHaveAttribute('data-phase', value);
  const done = async (models: number, formulas: number) => {
    await phase('done');
    expect(await counts()).toEqual({ models, formulas });
    await expect(id('export-review-md')).toBeEnabled();
  };
  return { id, counts, phase, done };
}

test('布局与视图零调用，连续修改仅一次，手动计算和无效输入期间禁用旧报告', async ({ page }) => {
  const { id, counts, phase, done } = await monitor(page);
  await done(1, 3);
  await id('auto-layout').click();
  await id('show-form').click();
  await id('review-md').evaluate(t => t.closest('details')?.removeAttribute('open'));
  await id('show-canvas').click();
  await page.waitForTimeout(400);
  await done(1, 3);
  const afterChange = await id('const-c-confirm').evaluate(async el => {
    for (const next of ['negated', 'undetermined', 'negated']) {
      (el as HTMLSelectElement).value = next;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await Promise.resolve();
    const field = (key: string) => document.querySelector<HTMLElement>(`[data-testid="builder-${key}"]`)!;
    return [field('root-summary').dataset.leanValue, (field('review-md') as HTMLTextAreaElement).value,
      (field('export-review-md') as HTMLButtonElement).disabled];
  });
  expect(afterChange).toEqual(['', '', true]);
  await done(1, 5);
  await id('run-mode').selectOption('manual');
  await id('load-preset-1').click();
  await phase('manual');
  await expect(id('param-m-pub2-0')).toBeVisible();
  await id('param-m-pub2-0').selectOption('established');
  await page.waitForTimeout(420);
  expect(await counts()).toEqual({ models: 1, formulas: 5 });
  await expect(id('export-review-md')).toBeDisabled();
  await id('run').click();
  await done(3, 8);
  await id('param-m-pub2-0').selectOption('negated');
  await phase('manual');
  await id('run').click();
  await done(4, 10);
  await id('args-json-m-pub2').fill('[');
  await phase('invalid');
  await expect(id('run')).toBeDisabled();
  await expect(id('export-review-md')).toBeDisabled();
  await expect(id('review-md')).toHaveValue('');
  await id('discard').click();
  await phase('manual');
  await id('run-mode').selectOption('auto');
  await done(4, 10);
  await expect(id('root-summary')).toHaveAttribute('data-lean-value', 'established');
});

test('旧模型晚到不能再提交或调度，手动模式跨页保持，修复实算错误后恢复', async ({ page }) => {
  let release!: () => void;
  let blocked = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/wasm/*.wasm*', async route => {
    blocked = true;
    await gate;
    await route.continue();
  }, { times: 1 });
  const { id, counts, phase, done } = await monitor(page);
  try {
    await expect.poll(() => blocked).toBe(true);
    await id('stop').click();
    await phase('stopped');
    await id('run-mode').selectOption('manual');
    await id('load-preset-2').click();
  } finally { release(); }
  await expect.poll(counts).toMatchObject({ models: 1 });
  await phase('manual');
  await expect(id('review-md')).toHaveValue('');
  await id('run').click();
  await done(1, 8);
  await page.getByTestId('nav-library').click();
  await page.getByTestId('nav-builder').click();
  await phase('manual');
  await id('load-preset-0').click();
  await id('args-json-m-pub').fill('[]');
  await id('run').click();
  await phase('error');
  await expect(id('root-error')).toBeVisible();
  await expect(id('export-review-md')).toBeDisabled();
  await id('args-json-m-pub').fill('["negated"]');
  await id('run').click();
  await phase('done');
  await expect(id('root-summary')).toHaveAttribute('data-lean-value', 'established');
});
