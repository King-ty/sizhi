import { expect, test } from '@playwright/test';
import fs from 'node:fs';

test.skip(!fs.existsSync('public/proof/index.json'), '可选证明组件需先运行 npm run build:proof');
test.setTimeout(240000);

test('首批给出待证联合项，继续只尝试联合命题', async ({ page }) => {
  const id = (suffix: string) => page.getByTestId('review-' + suffix);
  const fact = '合成记录，确认机关并非边防检查机关';
  const amount = '本次拟处罚款为人民币500元';
  const modelId = 'CnLaw.Semantics.Administrative.ExitEntryAndPassport.LegalLiabilityAndDefects.art86BorderOnSiteDecision';
  const caseMaterials = Array.from({ length: 32 }, (_, i) => ({ id: 'm' + i, text: fact + '。' + amount + '。' }));
  const claims = caseMaterials.map((m, i) => ({
    id: 'T' + i, modelId, args: ['negated', 50000], expectedConclusion: 'negated',
    evidence: [fact, amount].map((excerpt, argIndex) => ({ materialId: m.id, argIndex, excerpt })),
  }));
  const logic = { op: 'or', args: claims.map(c => ({ op: 'var', id: c.id })) };
  await page.goto('/#home');
  await id('json-input').fill(JSON.stringify({ caseMaterials, claims, logic, conclusion: 'negated' }));
  await id('prove').check();
  await id('run-btn').click();
  await expect(id('proof-tally')).toContainText('联合命题尚未尝试', { timeout: 120000 });
  await expect(id('proof-tally')).toContainText('已证明 32 个');
  const summary = page.getByTestId('report-summary');
  const first = await summary.getAttribute('data-report-id');
  expect(first).toBeTruthy();
  await expect(page.getByTestId('report-page')).toHaveCount(0);
  await page.getByTestId('report-show-dependent').click();
  await expect(page.getByTestId('report-row')).toHaveCount(20);
  await page.getByTestId('report-next').click();
  await expect(page.getByTestId('report-range')).toHaveText('21–32 / 32');
  await id('proof-resume').click();
  await expect(id('proof-tally')).toContainText('本轮已尝试 1 个，复用 32 个', { timeout: 90000 });
  await expect(id('proof-resume')).toHaveCount(0);
  await expect(page.getByTestId('dependence-summary')).toContainText('已证明 33 个');
  await expect(summary).not.toHaveAttribute('data-report-id', first!);
  await expect(page.getByTestId('report-page')).toHaveCount(0);
  await page.getByTestId('report-id').fill('p33');
  await page.getByTestId('report-jump-proof').click();
  expect(JSON.parse(await page.getByTestId('report-proof').innerText()).proof.goal.domains).toHaveLength(32);
});
