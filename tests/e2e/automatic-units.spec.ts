import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { chooseTarget } from './choose-target.ts';

const amount = 'CnLaw.Semantics.RoadTraffic.VehicleMeasures.spotAmount';
const currency = 'CnLaw.Semantics.Economic.CentralBankAndBankingSupervision.PBOCCurrencyAndPolicy.rmbUnitsToFen';

async function snapshot(page: Page, id: string) {
  await page.goto('/#workbench');
  await expect(page.getByTestId('rule-title-input')).toBeVisible({ timeout: 45000 });
  await chooseTarget(page, id);
  const file = JSON.parse(await page.getByTestId('backup-json-text').inputValue());
  file.rule.title = '虚构金额的单位核对';
  return file;
}

async function load(page: Page, file: unknown) {
  await page.getByTestId('import-json-text').fill(JSON.stringify(file));
  await page.getByTestId('apply-import-btn').click();
  await expect(page.getByTestId('import-success')).toBeVisible();
}

async function capture(page: Page, info: TestInfo, name: string, testId: string) {
  await page.getByTestId(testId).scrollIntoViewIfNeeded();
  const path = info.outputPath(name + '.png');
  await page.screenshot({ path });
  await info.attach(name, { path, contentType: 'image/png' });
}

const threshold = (name: string, value: number) =>
  ({ kind: 'cmp', op: '>=', left: { kind: 'var', name }, right: { kind: 'int', value } });

test('元变量改绑为分变量后模型两次都收到 18000 分，旧系数不能沿用', async ({ page }, info) => {
  const file = await snapshot(page, amount);
  file.rule.vars = [{ id: 'yuanAmount', label: '整元金额', type: 'int', unit: 'yuan' },
    { id: 'fenAmount', label: '按分金额', type: 'int', unit: 'fen' }];
  file.rule.when = [threshold('yuanAmount', 180), threshold('fenAmount', 18000)];
  file.mapping.bindings = [{ argIndex: 0, source: 'var', varId: 'yuanAmount', factor: 100 }];
  await load(page, file);
  const id = (key: string) => page.getByTestId(key);
  await expect(id('map-factor-0')).toHaveCount(0);
  const run = async (label: string, raw: number, text: string) => {
    await expect(id('map-scale-0')).toContainText(text);
    await capture(page, info, label + '-mapping', 'map-scale-0');
    await id('run-check-btn').click();
    await expect(id('applied-conversion')).toContainText(text, { timeout: 45000 });
    const report = JSON.parse(await id('report-json-text').inputValue());
    expect(report.firstConversion.values[0]).toMatchObject({ raw, argument: 18000 });
    await capture(page, info, label + '-result', 'applied-conversion');
  };
  await run('yuan', 180, '180 元 × 100 → 18000 分');
  await id('map-var-0').selectOption('fenAmount');
  await run('fen', 18000, '18000 分（原值） → 18000 分');
  const updated = JSON.parse(await id('backup-json-text').inputValue());
  expect(updated.mapping.bindings[0]).not.toHaveProperty('factor');

  file.mapping.bindings[0].varId = 'fenAmount';
  await load(page, file);
  await expect(id('mapping-issue')).toContainText('旧换算系数');
  await expect(id('run-check-btn')).toBeDisabled();
  const preserved = JSON.parse(await id('backup-json-text').inputValue());
  expect(preserved.mapping.bindings).toEqual(file.mapping.bindings);
  await capture(page, info, 'legacy-mismatch', 'map-rebind-0');
  await id('map-rebind-0').click();
  await expect(id('mapping-issue')).toHaveCount(0);
  await expect(id('map-scale-0')).toContainText('18000 分（原值） → 18000 分');
});

test('只接受整元的模型不会把 18050 分取整', async ({ page }, info) => {
  const file = await snapshot(page, currency);
  const v = file.rule.vars[0];
  v.unit = 'fen';
  file.rule.when = [threshold(v.id, 18050)];
  await load(page, file);
  await expect(page.getByTestId('map-scale-0')).toContainText('换算结果不能精确表示');
  await capture(page, info, 'fractional-yuan', 'map-scale-0');
});
