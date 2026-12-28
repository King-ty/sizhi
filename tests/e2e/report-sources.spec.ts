import { chooseTarget } from './choose-target.ts';
import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const licensing = 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art41NationalEffect';
const periods = 'CnLaw.Semantics.AdministrativePenalty.ExecutionSafeguards.shortPeriods';
const old = 'CnLaw.Semantics.CrossReferenceRenumber.oldArt21Topic';

for (const [label, id, missing] of [
  ['原文已核实', licensing, false],
  ['模型说明与完整原文', periods, false],
  ['另一版条号', old, false],
  ['语料不可用', licensing, true],
] as const) {
  test(`对撞报告的页面、打印、Markdown 与 JSON 同步 · ${label}`, async ({ page }) => {
    if (missing) await page.route('**/corpus-packs/*.json', route => route.abort());
    await page.goto('/#workbench');
    await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });
    await chooseTarget(page, id);
    await expect(page.getByTestId('workbench-model-quote')).not.toBeEmpty();
    if (id === periods) {
      await page.getByTestId('add-int-var-btn').click();
      await page.getByTestId('result-extract').selectOption('0');
    }
    await page.getByTestId('run-check-btn').click();
    await expect(page.getByTestId('report-article-status')).toBeVisible();
    const download = page.waitForEvent('download');
    await page.getByTestId('download-json-btn').click();
    const r = JSON.parse(fs.readFileSync(await (await download).path(), 'utf8'));
    expect(r.modelId).toBe(id);
    expect(r.completedCount).toBeGreaterThan(0);
    const md = await page.getByTestId('report-md-text').inputValue();
    const { lockedArticle: a, modelNote } = r.sources;
    expect(md).toContain(r.modelQuote);
    expect(md).toContain(modelNote.status);
    expect(md).toContain(`完成 ${r.completedCount} 组`);
    expect(r.cancelled).toBe(false);
    if (id === old) {
      expect(r.sources.declaration).toMatchObject({ edition: '2013-01-01', article: '21' });
      expect(modelNote.status).toContain('2025-06-27 第 23 条');
    }
    if (id === periods) {
      expect(modelNote.kind).toBe('description');
      expect(r.modelQuote).not.toContain('工作日');
      expect(a.text).toContain('工作日，不含法定节假日');
    }
    if (id === old || missing) {
      expect(a.status).toBe('unavailable');
      expect(md).toContain(a.reason);
    } else {
      expect(a.status).toBe('verified');
      expect(md).toContain(a.fileSha256);
      expect(a.textSha256).toBe(createHash('sha256').update(a.text).digest('hex'));
      expect(md).toContain(a.text.trim().split('\n').pop());
    }
    for (const media of ['screen', 'print'] as const) {
      await page.emulateMedia({ media });
      await expect(page.getByTestId('report-quote')).toBeVisible();
      await expect(page.getByTestId('report-quote')).toHaveText(r.modelQuote);
      await expect(page.getByTestId('report-note-status')).toHaveText(modelNote.status);
      await expect(page.getByTestId('report-counts')).toContainText(`完成 ${r.completedCount} 组`);
      if (a.status === 'verified') {
        await expect(page.getByTestId('report-article')).toBeVisible();
        expect(await page.getByTestId('report-article').textContent()).toBe(a.text);
      } else {
        await expect(page.getByTestId('report-article')).toHaveCount(0);
        await expect(page.getByTestId('report-article-status')).toContainText(a.reason);
      }
    }
    await expect(page.getByTestId('workbench-page')).toBeHidden();
    await expect(page.getByTestId('report-json-text')).toBeHidden();
    expect((await page.pdf({ format: 'A4' })).length).toBeGreaterThan(1000);
  });
}
