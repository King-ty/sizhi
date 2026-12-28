import { expect, test } from '@playwright/test';

test('取消、局部编辑、全部修改、表单与画布切换、显式保存和重载均保留引用', async ({ page }) => {
  await page.goto('/#builder');
  const id = (name: string) => page.getByTestId('builder-' + name);
  const graph = async () => JSON.parse(await id('graph-json-preview').inputValue());
  const badge = async (name: string, value: string) => {
    await expect(id('badge-' + name)).toHaveAttribute('data-lean-value', value);
  };
  const storage = () => page.evaluate(() => localStorage.getItem('sizhi.logic.v1'));
  await id('load-preset-2').click();
  await badge('入场', 'established');
  await expect(id('uses-凭证')).toContainText('2 处引用');
  await expect(id('uses-邀请函')).toContainText('2 处引用');
  const original = await graph();
  await id('remove-edge-invite').click();
  await expect(page.getByRole('dialog')).toContainText('普通通道');
  await expect(page.getByRole('dialog')).toContainText('快速通道');
  await page.getByTestId('reference-cancel').click();
  expect(await graph()).toEqual(original);
  await id('remove-edge-invite').click();
  await page.getByTestId('reference-use').selectOption('1');
  await page.getByTestId('reference-local').click();
  await badge('普通通道', 'established');
  await badge('快速通道', 'negated');
  await badge('入场', 'established');
  const local = await graph();
  expect(local.nodes).toHaveLength(original.nodes.length + 1);
  await id('show-form').click();
  await expect(id('form')).toBeVisible();
  expect(await graph()).toEqual(local);
  await id('show-canvas').click();
  expect(await graph()).toEqual(local);
  await page.getByTestId('nav-library').click();
  await page.getByTestId('nav-builder').click();
  expect(await graph()).toEqual(local);
  expect(await storage()).toBeNull();
  await page.getByText('保存和读取逻辑图', { exact: true }).click();
  await id('save').click();
  expect(JSON.parse((await storage())!)).toEqual(local);

  await page.reload();
  await page.getByText('保存和读取逻辑图', { exact: true }).click();
  page.once('dialog', d => d.accept());
  await id('restore').click();
  await badge('快速通道', 'negated');
  expect(await graph()).toEqual(local);
  await id('load-preset-2').click();
  await id('show-form').click();
  await id('const-邀请函').selectOption('negated');
  await page.getByTestId('reference-all').click();
  await badge('普通通道', 'negated');
  await badge('快速通道', 'negated');
  await badge('入场', 'negated');
  expect((await graph()).nodes).toHaveLength(original.nodes.length);
  expect(JSON.parse((await storage())!)).toEqual(local);
  page.once('dialog', d => d.accept());
  await id('clear').click();
  expect(await storage()).toBeNull();
});

test('修改被间接共享的叶子只复制当前路径，无法使用浏览器存储时仍可导出和恢复 JSON', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', {
    get() { throw new DOMException('disabled', 'SecurityError'); },
  }));
  await page.goto('/#builder');
  const id = (name: string) => page.getByTestId('builder-' + name);
  await id('load-preset-2').click();
  await id('const-邀请函').selectOption('negated');
  await page.getByTestId('reference-use').selectOption('1');
  await page.getByTestId('reference-local').click();
  await expect(id('badge-普通通道')).toHaveAttribute('data-lean-value', 'established');
  await expect(id('badge-快速通道')).toHaveAttribute('data-lean-value', 'negated');
  await page.getByText('保存和读取逻辑图', { exact: true }).click();
  await id('save').click();
  await expect(id('storage-status')).toContainText('本机存储不可用');
  const graph = await id('graph-json-preview').inputValue();
  await id('load-preset-0').click();
  await id('import-json').fill(graph);
  await id('import-btn').click();
  expect(JSON.parse(await id('graph-json-preview').inputValue())).toEqual(JSON.parse(graph));
  await expect(id('badge-普通通道')).toHaveAttribute('data-lean-value', 'established');
  await expect(id('badge-快速通道')).toHaveAttribute('data-lean-value', 'negated');
});
