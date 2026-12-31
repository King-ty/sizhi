import { chooseTarget } from './choose-target.ts';
import { test, expect, type Page } from '@playwright/test';

const target = 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit';
const retired = 'Example.Fictional.removed';
const former = {
  format: 'rule-sandbox', version: 1, engine: 'wasm', selectedModelId: retired,
  rule: { format: 'rule-sandbox-rule', id: 'kept', title: '旧稿 · 虚构已下架模型', vars: [], when: [], unless: [], then: 'established', effectKind: 'permission' },
  mapping: { modelId: retired, bindings: [], resultExtract: { kind: 'direct' } },
};
async function importTo(page: Page, snapshot: unknown) {
  await page.getByTestId('import-json-text').fill(JSON.stringify(snapshot));
  await page.getByTestId('apply-import-btn').click();
}
async function startWithCurrent(page: Page) {
  await page.goto('/#workbench');
  await chooseTarget(page, target);
  await expect(page.getByTestId('run-check-btn')).toBeEnabled();
  const snapshot = JSON.parse(await page.getByTestId('backup-json-text').inputValue());
  expect(snapshot.target.modelId).toBe(target);
  return snapshot;
}

for (const first of [true, false]) test(`下架旧稿 · ${first ? '空浏览器读取旧存储' : '已有草案时导入'} · 拒绝迁移后原稿仍在`, async ({ page }) => {
  if (first) await page.addInitScript(raw => localStorage.setItem('rule-sandbox-workspace-v1', raw), JSON.stringify(former));
  await page.goto('/#workbench');
  if (!first) {
    await expect(page.getByTestId('run-check-btn')).toBeEnabled();
    await importTo(page, former);
  }
  await expect(page.getByTestId('target-problem')).toContainText('不在当前目录');
  await expect(page.getByTestId('workbench-model-select')).toHaveValue(retired);
  await expect(page.getByTestId('import-success')).toHaveCount(0);
  await expect(page.getByTestId('run-check-btn')).toBeDisabled();
  await expect(page.getByTestId('manual-run-btn')).toHaveCount(0);
  await expect(page.getByTestId('report-json-text')).toHaveCount(0);
  await expect(page.getByTestId('rule-title-input')).toHaveValue(former.rule.title);
  await page.getByTestId('decline-migration').click();
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
  await page.reload();
  await expect(page.getByTestId('workbench-model-select')).toHaveValue(retired);
  await expect(page.getByTestId('run-check-btn')).toBeDisabled();
  expect(JSON.parse(await page.getByTestId('backup-json-text').inputValue())).toMatchObject(former);
  await page.getByTestId('candidate-search').fill('art41NationalEffect');
  await page.getByTestId('find-candidate').click();
  await page.getByTestId('compare-candidate').first().click();
  await expect(page.getByTestId('candidate-diff')).toContainText('旧稿缺少');
  await page.getByTestId('confirm-migration').click();
  await expect(page.getByTestId('map-source-0')).toHaveValue('');
  await expect(page.getByTestId('run-check-btn')).toBeDisabled();
});

test('第 42 条多个候选 · 确认前不更改，确认只生成新副本，原稿可恢复', async ({ page }) => {
  const saved = await startWithCurrent(page);
  saved.selectedModelId = saved.mapping.modelId = saved.target.modelId = retired;
  saved.rule.title = '下架前的虚构草案';
  await importTo(page, saved);
  const original = await page.getByTestId('draft-select').inputValue();
  await expect(page.getByTestId('workbench-model-select')).toHaveValue(retired);
  await expect(page.getByTestId('compare-candidate').nth(1)).toBeVisible();
  const chosen = page.locator(`[data-testid="compare-candidate"][data-model-id="${target}"]`);
  await chosen.click();
  await expect(page.getByTestId('candidate-diff')).toContainText('模型 ID');
  await expect(page.getByTestId('workbench-model-select')).toHaveValue(retired);
  await expect(page.getByTestId('run-check-btn')).toBeDisabled();
  await page.getByTestId('confirm-migration').click();
  await expect(page.getByTestId('draft-select')).not.toHaveValue(original);
  await expect(page.getByTestId('workbench-model-select')).toHaveValue(target);
  await page.getByTestId('run-check-btn').click();
  expect(Number(await page.getByTestId('tested-count').innerText())).toBeGreaterThan(0);
  await page.getByTestId('draft-select').selectOption(original);
  await expect(page.getByTestId('workbench-model-select')).toHaveValue(retired);
  await expect(page.getByTestId('report-json-text')).toHaveCount(0);
  expect(JSON.parse(await page.getByTestId('backup-json-text').inputValue()).target).toEqual(saved.target);
});

test('同 ID 的单位和说明变化 · 不复用原位置，重新绑定后实算', async ({ page }) => {
  const saved = await startWithCurrent(page);
  saved.target.params[0].unit = 'month';
  saved.target.conclusion = '虚构的不同说明';
  await importTo(page, saved);
  await expect(page.getByTestId('target-problem')).toContainText('单位');
  await expect(page.getByTestId('target-problem')).toContainText('结论说明');
  await expect(page.getByTestId('run-check-btn')).toBeDisabled();
  await page.locator(`[data-testid="compare-candidate"][data-model-id="${target}"]`).click();
  const mapping = JSON.parse(await page.getByTestId('mapping-proposal').innerText());
  expect(mapping.bindings.map((b: { argIndex: number }) => b.argIndex)).toEqual([1]);
  await page.getByTestId('confirm-migration').click();
  await expect(page.getByTestId('map-source-0')).toHaveValue('');
  await expect(page.getByTestId('run-check-btn')).toBeDisabled();
  await page.getByTestId('map-source-0').selectOption('var');
  await page.getByTestId('run-check-btn').click();
  await expect(page.getByTestId('report-json-text')).toBeVisible();
});

test('首次手动导入同 ID 无目标签名的旧稿，不能用当前版本倒填旧资料', async ({ page }) => {
  await page.goto('/#workbench');
  await expect(page.getByTestId('run-check-btn')).toBeEnabled();
  const legacy = JSON.parse(await page.getByTestId('backup-json-text').inputValue());
  delete legacy.target;
  legacy.rule.title = '首次导入 · 旧稿未记录元数据';
  await importTo(page, legacy);
  await expect(page.getByTestId('target-problem')).toContainText('无法比较');
  await expect(page.getByTestId('import-success')).toHaveCount(0);
  await expect(page.getByTestId('run-check-btn')).toBeDisabled();
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
  await page.reload();
  await expect(page.getByTestId('target-problem')).toContainText('无法比较');
  expect(JSON.parse(await page.getByTestId('backup-json-text').inputValue()).target).toBeUndefined();
});
