import { expect, type Page } from '@playwright/test';

export async function chooseTarget(page: Page, id: string) {
  await page.getByTestId('workbench-model-search').fill(id);
  const select = page.getByTestId('workbench-model-select');
  await select.selectOption(id);
  await expect(select).toHaveValue(id);
  await expect(page.getByTestId('backup-json-text')).toHaveAttribute('data-model', id);
}
