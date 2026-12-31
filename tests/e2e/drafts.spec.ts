import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';

async function open(page: Page) {
  await page.goto('/#workbench');
  await expect(page.getByTestId('rule-title-input')).toBeVisible({ timeout: 45_000 });
}
async function saved(page: Page) {
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
}
async function rename(page: Page, title: string) {
  await page.getByTestId('rule-title-input').fill(title);
  await saved(page);
}
async function backup(page: Page) {
  return JSON.parse(await page.getByTestId('backup-json-text').inputValue());
}

test('同一模型的三份稿分别保存，切换、刷新、复制、重新生成及导入互不覆盖', async ({ page }) => {
  await open(page);
  await rename(page, '虚构甲');
  const select = page.getByTestId('draft-select');
  const a = await select.inputValue();
  await page.getByTestId('add-when-btn').click();
  await page.getByTestId('map-var-0').selectOption('x2');
  await saved(page);
  const first = await backup(page);
  expect(first.rule.when).toHaveLength(1);
  await page.getByTestId('copy-draft').click();
  await rename(page, '虚构乙');
  const b = await select.inputValue();
  expect(b).not.toBe(a);
  await page.getByTestId('when-del-0').click();
  await page.getByTestId('map-var-0').selectOption('x1');
  await saved(page);
  await page.getByTestId('new-draft').click();
  await expect(select.locator('option')).toHaveCount(3);
  await rename(page, '虚构丙');
  const third = await backup(page);
  expect(third.selectedModelId).toEqual(first.selectedModelId);
  expect(third.rule.when).toHaveLength(0);
  for (const id of [a, b, a]) {
    await select.selectOption(id);
    await expect(page.getByTestId('rule-title-input')).toHaveValue(id === a ? '虚构甲' : '虚构乙');
    await expect(page.getByTestId('map-var-0')).toHaveValue(id === a ? 'x2' : 'x1');
  }
  await page.reload();
  await expect(select).toHaveValue(a);
  expect((await backup(page)).rule).toEqual(first.rule);
  expect((await backup(page)).mapping).toEqual(first.mapping);
  await page.getByTestId('regen-starter-btn').click();
  await expect(select.locator('option')).toHaveCount(4);
  await saved(page);
  await page.getByTestId('import-json-text').fill(JSON.stringify(first));
  await page.getByTestId('apply-import-btn').click();
  await expect(select.locator('option')).toHaveCount(5);
  expect(await select.inputValue()).not.toBe(a);
  await select.selectOption(a);
  expect((await backup(page)).rule).toEqual(first.rule);
  await page.getByTestId('delete-draft').click();
  await page.getByTestId('confirm-delete').click();
  await expect(select.locator('option')).toHaveCount(4);
  await expect(select).not.toHaveValue(a);
});

test('并行标签保存和删除同一稿，禁用跨页通知后仍按事务版本阻止覆盖与复活', async ({ page, context }) => {
  await context.addInitScript(() => Object.defineProperty(window, 'BroadcastChannel', { value: undefined }));
  await open(page);
  await rename(page, '起始版本');
  const id = await page.getByTestId('draft-select').inputValue();
  const other = await context.newPage();
  await open(other);
  await expect(other.getByTestId('draft-select')).toHaveValue(id);
  await rename(page, '先保存的版本');
  await other.getByTestId('rule-title-input').fill('并发版本');
  await expect(other.getByTestId('save-status')).toHaveAttribute('data-state', 'changed');
  expect((await backup(other)).rule.title).toEqual('并发版本');
  await other.getByTestId('conflict-copy').click();
  await saved(other);
  expect((await backup(other)).rule.title).toContain('并发版本');
  await other.getByTestId('draft-select').selectOption(id);
  await other.getByTestId('conflict-load').click();
  await expect(other.getByTestId('rule-title-input')).toHaveValue('先保存的版本');
  await page.getByTestId('delete-draft').click();
  await page.getByTestId('confirm-delete').click();
  await expect(page.getByTestId('draft-select')).not.toHaveValue(id);
  await other.getByTestId('rule-title-input').fill('不许恢复被删除的版本');
  await expect(other.getByTestId('save-status')).toHaveAttribute('data-state', 'removed');
  await other.getByTestId('conflict-copy').click();
  await saved(other);
  await other.reload();
  await expect(other.getByTestId('draft-select')).toBeVisible();
  await expect(other.getByTestId('draft-select').locator(`option[value="${id}"]`)).toHaveCount(0);
});

test('旧备份只迁移一次，旧数据保留，坏备份不能覆盖工作区', async ({ page }) => {
  await open(page);
  const raw = await backup(page);
  raw.rule.title = '虚构旧稿';
  const text = JSON.stringify(raw);
  const ctx = await page.context().browser()!.newContext();
  try {
    const fresh = await ctx.newPage();
    await fresh.addInitScript(raw => localStorage.setItem('rule-sandbox-workspace-v1', raw), text);
    await fresh.goto(page.url());
    await expect(fresh.getByTestId('rule-title-input')).toHaveValue('虚构旧稿');
    await expect(fresh.getByTestId('draft-meta')).toContainText('旧工作区');
    await rename(fresh, '已迁移');
    await fresh.reload();
    await expect(fresh.getByTestId('rule-title-input')).toHaveValue('已迁移');
    await expect(fresh.getByTestId('draft-select').locator('option')).toHaveCount(1);
    expect(await fresh.evaluate(() => localStorage.getItem('rule-sandbox-workspace-v1'))).toBe(text);
    await fresh.getByTestId('import-json-text').fill(JSON.stringify({ ...raw, mapping: { bindings: [null] } }));
    await fresh.getByTestId('apply-import-btn').click();
    await expect(fresh.getByTestId('import-error')).toBeVisible();
    await expect(fresh.getByTestId('rule-title-input')).toHaveValue('已迁移');
  } finally { await ctx.close(); }
});

test('旧格式损坏时保留原数据并告知', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('rule-sandbox-workspace-v1', '{broken'));
  await open(page);
  await expect(page.getByTestId('workspace-warning')).toContainText('旧工作区无法读取');
  expect(await page.evaluate(() => localStorage.getItem('rule-sandbox-workspace-v1'))).toEqual('{broken');
});

for (const fault of ['quota', 'disabled']) test(`浏览器存储故障 ${fault} 时显示未保存且可手工导出`, async ({ page }) => {
  await page.addInitScript(kind => {
    if (kind === 'disabled') Object.defineProperty(window, 'indexedDB', { get() { throw new DOMException('disabled', 'SecurityError'); } });
    else {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(...args) {
        if (this.name === 'drafts') throw new DOMException('test', 'QuotaExceededError');
        return put.apply(this, args);
      };
    }
  }, fault);
  await open(page);
  await page.getByTestId('rule-title-input').fill('内存中的虚构草稿');
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'failed');
  await expect(page.getByTestId('save-status')).toContainText('未保存');
  const download = page.waitForEvent('download');
  await page.getByTestId('export-backup-btn').click();
  const json = JSON.parse(fs.readFileSync(await (await download).path(), 'utf8'));
  expect(json.rule.title).toEqual('内存中的虚构草稿');
  expect(Object.keys(json)).not.toContain('drafts');
  expect(Object.keys(json)).not.toContain('selfcheck');
});

test('另一标签快速连续修改时只发送版本提醒，不替换本窗口内容', async ({ page, context }) => {
  await open(page);
  await rename(page, '未触碰的版本');
  const other = await context.newPage();
  await open(other);
  await expect(other.getByTestId('rule-title-input')).toHaveValue('未触碰的版本');
  await page.getByTestId('rule-title-input').evaluate(el => {
    const input = el as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    for (let i = 1; i <= 8; i++) {
      set.call(input, '连续保存-' + i);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await saved(page);
  await expect(other.getByTestId('save-status')).toHaveAttribute('data-state', 'changed');
  await expect(other.getByTestId('rule-title-input')).toHaveValue('未触碰的版本');
  await other.getByTestId('conflict-load').click();
  await expect(other.getByTestId('rule-title-input')).toHaveValue('连续保存-8');
});
