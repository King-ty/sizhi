import { expect, test } from '@playwright/test';

test('试算拒绝整组、单项与自定义公式中的重复字段，修正后可实算', async ({ page }) => {
  const id = 'art33OppositionStandingAndWindow';
  const field = (name: string) => page.getByTestId(name);
  const calendar = { op: 'lit', value: 'unknown' };
  const facts = {
    publicationDate: { year: 2025, month: 1, day: 1 },
    filingDate: { year: 2025, month: 4, day: 2 },
    filingClock: [11, 0], isPriorRightHolderOrInterested: 'negated',
    assertsRelativeGround: 'negated', assertsAbsoluteGround: 'established',
  };
  await page.goto('/#library');
  await field('lib-search').fill(id);
  await page.locator(`[data-testid="lib-model-item"][data-model-id$="${id}"]`).first().click();
  const run = field('run-model-trial-btn');
  const whole = field('trial-args-json');
  await field('trial-json-details').locator('summary').click();
  const duplicates = [
    '{"op":"lit","value":"unknown","value":"workday"}',
    '{"op":"lit","value":"workday","value":"unknown"}',
    '{"op":"lit","value":"unknown","\\u0076alue":"unknown"}',
  ];
  await whole.fill('[' + duplicates[0] + ',' + JSON.stringify(facts) + ']');
  await expect(field('trial-json-error')).toContainText('$[0].value 重复赋值');
  await expect(run).toBeDisabled();
  await whole.fill(JSON.stringify([calendar, facts]));
  await field('param-input-0-preset').selectOption('custom');
  for (const raw of duplicates) {
    await field('param-input-0-json').fill(raw);
    await expect(field('param-input-0-json-error')).toContainText('$.value 重复赋值');
    await expect(run).toBeDisabled();
    await expect(field('trial-result')).toHaveCount(0);
  }
  await field('param-input-0-json').fill(JSON.stringify(calendar));
  await expect(run).toBeEnabled();
  await field('param-input-0-toggle-json').click();
  await field('param-input-0-raw-json').fill(duplicates[0]);
  await expect(field('param-input-0-raw-error')).toContainText('$.value 重复赋值');
  await expect(run).toBeDisabled();
  await field('param-input-0-raw-json').fill(JSON.stringify(calendar));
  // Correcting just one nested editor must leave the other duplicate visible and blocking.
  for (const name of ['publicationDate', 'filingDate']) {
    await field(`param-input-1-field-${name}-toggle-json`).click();
    await field(`param-input-1-field-${name}-raw-json`).fill('{"year":2025,"year":2026}');
  }
  await field('param-input-1-field-filingDate-raw-json').fill(JSON.stringify(facts.filingDate));
  await expect(run).toBeDisabled();
  await field('param-input-1-field-publicationDate-raw-json').fill(JSON.stringify(facts.publicationDate));
  await expect(run).toBeEnabled();
  await run.click();
  await expect(field('trial-result')).toContainText('undetermined');
});
