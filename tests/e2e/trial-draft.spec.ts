import { expect, test, type Page } from '@playwright/test';

async function choose(page: Page, model: string) {
  await page.getByTestId('lib-search').fill(model);
  await page.locator('[data-testid="lib-model-item"][data-model-id$=".' + model + '"]').first().click();
  await expect(page.getByTestId('lib-model-id')).toContainText(model);
}

const calendar = 'art33OppositionStandingAndWindow';
const facts = {
  publicationDate: { year: 2025, month: 1, day: 1 },
  filingDate: { year: 2025, month: 4, day: 2 },
  filingClock: [660, 1440], isPriorRightHolderOrInterested: 'negated',
  assertsRelativeGround: 'negated', assertsAbsoluteGround: 'established',
};

test('日历首次进入和切换返回都留空，示例须主动选择，表单与 JSON 保持一致', async ({ page }) => {
  const field = (id: string) => page.getByTestId(id);
  await page.goto('/#library');
  await choose(page, calendar);
  const run = field('run-model-trial-btn');
  const preset = field('param-input-0-preset');
  const json = field('trial-args-json');
  await expect(preset).toHaveValue('');
  await expect(json).toHaveValue('');
  await expect(run).toBeDisabled();
  await field('param-input-1-toggle-json').click();
  await field('param-input-1-raw-json').fill(JSON.stringify(facts));
  await expect(field('param-schema-error-0')).toContainText('尚未填写');
  await expect(json).toHaveValue('');
  await expect(run).toBeDisabled();
  await preset.selectOption('custom');
  const formula = field('param-input-0-json');
  await expect(formula).toHaveValue('');
  const expr = { op: 'lit', value: 'unknown' };
  await formula.fill(JSON.stringify(expr));
  await expect(json).toHaveValue(JSON.stringify([expr, facts]));
  await run.click();
  await expect(field('trial-result')).toContainText('undetermined');
  await field('fill-sample-args').click();
  await expect(field('trial-result')).toHaveCount(0);
  await expect(json).toHaveValue(/workday/);
  await field('param-input-1-field-publicationDate-field-year').fill('2026');
  await expect(json).toHaveValue(/2026/);
  await field('param-input-1-field-publicationDate-field-year').clear();
  await expect(field('param-schema-error-1')).toContainText('publicationDate.year');
  await expect(run).toBeDisabled();
  await expect(json).toHaveValue('');
  await field('clear-trial-args').click();
  await expect(preset).toHaveValue('');
  await field('fill-sample-args').click();
  await choose(page, 'art42GeneralTimeLimit');
  await choose(page, calendar);
  await expect(preset).toHaveValue('');
  await expect(json).toHaveValue('');
  await expect(run).toBeDisabled();
});

test('显式的零、未知、空值、假、空字符串、空列表和零参数可以提交', async ({ page }) => {
  const field = (id: string) => page.getByTestId(id);
  const run = field('run-model-trial-btn');
  const value = field('param-input-0');
  const json = field('trial-args-json');
  await page.goto('/#library');
  await choose(page, 'art42GeneralTimeLimit');
  await expect(value).toHaveValue('');
  await expect(field('param-input-0-none')).not.toBeChecked();
  await field('param-input-1').selectOption('undetermined');
  await expect(run).toBeDisabled();
  await value.fill('0');
  await expect(json).toHaveValue('[0,"undetermined"]');
  await expect(run).toBeEnabled();
  await value.clear();
  await expect(run).toBeDisabled();
  await field('param-input-0-none').check();
  await expect(json).toHaveValue('[null,"undetermined"]');
  await expect(run).toBeEnabled();
  await field('param-input-0-none').uncheck();
  await expect(value).toHaveValue('');
  await expect(run).toBeDisabled();
  await choose(page, 'art17FraudPassportPenalty');
  await expect(value).toHaveValue('');
  await value.selectOption('false');
  await expect(json).toHaveValue('[false]');
  await expect(run).toBeEnabled();
  await choose(page, 'newArt21Topic');
  await expect(run).toBeDisabled();
  await field('param-input-0-empty').click();
  await expect(json).toHaveValue('[""]');
  await expect(run).toBeEnabled();
  await choose(page, 'apportionmentModel');
  await expect(run).toBeDisabled();
  await field('param-input-0-empty').click();
  await expect(json).toHaveValue('[[]]');
  await expect(run).toBeEnabled();
  await field('param-input-0-add').click();
  await expect(json).toHaveValue('');
  await expect(run).toBeDisabled();
  await choose(page, 'direct3');
  await expect(json).toHaveValue('[]');
  await run.click();
  await expect(field('trial-result')).toHaveAttribute('data-status', 'ok');
});

test('提交与截止同日，旧数组按分钟显示，缺填不补值，具名 JSON 和审阅单可追溯', async ({ page }) => {
  const field = (id: string) => page.getByTestId(id);
  await page.goto('/#library');
  await choose(page, calendar);
  const id = 'param-input-1-field-filingClock';
  const filing = field(id + '-submittedAt'), deadline = field(id + '-deadlineAt');
  const input = field('trial-args-json'), run = field('run-model-trial-btn');
  await expect(filing).toHaveValue('');
  await expect(deadline).toHaveValue('');
  await field('trial-json-details').locator('summary').click();
  await input.fill(JSON.stringify([{ op: 'lit', value: 'workday' },
    { ...facts, filingDate: { year: 2025, month: 4, day: 1 }, filingClock: [11, 0] }]));
  await expect(filing).toHaveValue('00:11');
  await expect(deadline).toHaveValue('00:00');
  await filing.fill('11:00');
  await deadline.clear();
  await expect(run).toBeDisabled();
  await deadline.fill('24:01');
  await expect(run).toBeDisabled();
  await deadline.fill('24:00');
  await expect(field(id + '-minutes')).toContainText('[660,1440]');
  await expect(input).toHaveValue(/"deadlineAt":"24:00"/);
  await run.click();
  await expect(field('trial-result')).toContainText('established');
  await expect(field('review-md-text')).toHaveValue(/11:00.*660.*24:00.*1440/);
  await deadline.fill('10:00');
  await expect(field('trial-result')).toHaveCount(0);
  await run.click();
  await expect(field('trial-result')).toContainText('negated');
  await field(id + '-none').check();
  await expect(input).toHaveValue(/"filingClock":null/);
  await field(id + '-none').uncheck();
  await expect(deadline).toHaveValue('');
  await expect(run).toBeDisabled();
});
