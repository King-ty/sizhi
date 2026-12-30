import { expect, test } from '@playwright/test';
import fs from 'node:fs';

const index = 'public/proof/index.json';
test.skip(!fs.existsSync(index) || JSON.parse(fs.readFileSync(index, 'utf8')).version !== 2,
  '需要全库版证明组件');
test.setTimeout(180000);

function example(active: boolean) {
  const fact = active ? '虚构记录，机关属于边防检查机关' : '虚构记录，机关并非边防检查机关';
  const fine = active ? '本次拟处罚款为人民币500.01元' : '本次拟处罚款为人民币500元';
  return JSON.stringify({
    conclusion: 'negated',
    claims: [{
      id: 'A',
      modelId: 'CnLaw.Semantics.Administrative.ExitEntryAndPassport.LegalLiabilityAndDefects.art86BorderOnSiteDecision',
      args: [active ? 'established' : 'negated', active ? 50001 : 50000],
      expectedConclusion: 'negated',
      evidence: [fact, fine].map((excerpt, argIndex) => ({ materialId: 'm', argIndex, excerpt })),
    }],
    logic: { op: 'var', id: 'A' }, caseMaterials: [{ id: 'm', text: fact + '。' + fine + '。' }],
  });
}

test('按需证明与四关核验分开，改变事实后清除旧结论，断网可复查', async ({ page, context }) => {
  const requests: string[] = [];
  page.on('request', r => {
    const file = new URL(r.url()).pathname;
    if (file.includes('/proof/')) requests.push(file);
  });
  await page.goto('/#home');
  const input = page.getByTestId('review-json-input');
  const proof = page.getByTestId('review-prove');
  const run = page.getByTestId('review-run-btn');
  const summary = page.getByTestId('dependence-summary');
  await expect(proof).not.toBeChecked();
  await input.fill(example(false));
  await run.click();
  await expect(summary).toContainText('未覆盖，保留', { timeout: 45000 });
  expect(requests).toHaveLength(0);
  await proof.check();
  await expect(summary).toHaveCount(0);
  await run.click();
  await expect(summary).toContainText('Lean 已证明可省略', { timeout: 75000 });
  await expect(summary).toContainText('必填参数和证据仍须提交');
  await expect(page.getByTestId('review-report-root')).toHaveAttribute('data-overall', 'pass');
  expect(requests.filter(r => /pack-\d+\.gz\.bin$/.test(r))).toHaveLength(1);
  const downloaded = requests.length;
  await context.setOffline(true);
  await input.fill(example(true));
  await expect(summary).toHaveCount(0);
  await run.click();
  await expect(summary).toContainText('Lean 未证明，保留', { timeout: 75000 });
  await expect(summary).not.toContainText('Lean 已证明可省略');
  await expect(page.getByTestId('review-report-root')).toHaveAttribute('data-overall', 'pass');
  expect(requests).toHaveLength(downloaded);
});
