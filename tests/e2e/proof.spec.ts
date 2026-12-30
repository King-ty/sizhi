import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import { chooseTarget } from './choose-target.ts';

const base = 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.';
const model = base + 'art41NationalEffect';
test.skip(!fs.existsSync('public/proof/index.json'), '可选证明组件需先运行 npm run build:proof');
test.setTimeout(240000);

async function setup(page: Page) {
  const id = (key: string) => page.getByTestId(key);
  await page.goto('/#workbench');
  await chooseTarget(page, model);
  await expect(id('add-when-btn')).toHaveCount(1);
  await id('add-when-btn').click();
  const report = async () => {
    await expect(id('proof-status')).toBeVisible({ timeout: 95000 });
    return JSON.parse(await id('report-json-text').inputValue());
  };
  const run = async () => {
    await id('proof-run').click();
    return report();
  };
  return { id, run, report };
}

test('真实模型、两种入口、严格口径、重放和断网复用', async ({ page, context }) => {
  const requests: string[] = [];
  page.on('request', r => { if (r.url().includes('/proof/')) requests.push(r.url()); });
  const { id, run, report } = await setup(page);
  expect(requests).toHaveLength(0);
  const missing = await run();
  expect(missing.kernel.status).toBe('unproved');
  expect(missing.search.conflictCount).toBe(1);
  expect(missing.kernel.obligations[0].witness.strategy).toBe('hit');
  const manifest = JSON.parse(fs.readFileSync('public/proof/index.json', 'utf8'));
  const entry = manifest.models.find(([id]: string[]) => id === model);
  const declarations = manifest.version === 2
    ? ['common.gz.bin', 'pack-' + entry[2] + '.gz.bin'] : ['declarations.gz'];
  const files = ['index.json', 'kernel.mjs', 'kernel.wasm', ...declarations];
  expect(requests.map(url => new URL(url).pathname.split('/').at(-1)).sort()).toEqual(files.sort());
  await page.setViewportSize({ width: 320, height: 768 });
  await id('conflict-mode').selectOption('strict-equivalence');
  await page.locator('.proof-controls summary').click();
  await id('proof-template').click();
  await id('proof-code').fill('def joinTwo (a b : FactStatus) : FactStatus := FactStatus.and a b\n'
    + 'def draft (x1 x2 : FactStatus) : FactStatus := joinTwo x1 x2');
  await context.setOffline(true);
  const strict = await run();
  expect(strict.kernel.status).toBe('proved');
  expect(strict.version).toBe(2);
  expect(strict.variables.map((v: { name: string }) => v.name)).toEqual(['x1', 'x2']);
  expect(strict.kernel.obligations[0].proposition).toContain('∀ (x1 : FactStatus) (x2 : FactStatus)');
  await expect(page.locator('.proof-result')).not.toContainText('x0');
  expect(strict.kernel.obligations[0].goal.mode).toBe(3);
  expect(strict.search).toBeUndefined();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);
  await id('proof-file').setInputFiles({ name: 'evidence.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(strict)) });
  // A warm kernel can replace the result before the first post-click poll.
  // Track the old node so the new status cannot be mistaken for stale output.
  const previous = await id('proof-status').evaluateHandle(node => node);
  await id('proof-replay').click();
  await page.waitForFunction(node => !node.isConnected, previous, { timeout: 15000 });
  await previous.dispose();
  const replayed = await report();
  expect(replayed.kernel.status).toBe('proved');
  expect(replayed.kernel.obligations).toEqual(strict.kernel.obligations);
  expect(requests).toHaveLength(files.length);
  await id('proof-code').fill('axiom injected : False\ndef draft (x1 x2 : FactStatus) : FactStatus := by sorry');
  await id('proof-run').click();
  await expect(id('run-error')).toBeVisible();
  await expect(id('proof-status')).toHaveCount(0);
  await context.setOffline(false);
});

test('取消、超时、损坏或版本不符均不可标记为已证明', async ({ page }) => {
  const { id, run, report } = await setup(page);
  await page.locator('.proof-controls summary').click();
  await id('proof-timeout').fill('1');
  const timeout = await run();
  expect(timeout.kernel.status).toBe('unproved');
  expect(timeout.kernel.message).toContain('超时');
  expect(timeout.search.conflictCount).toBe(1);
  await id('proof-timeout').fill('45000');
  await id('proof-run').click();
  await expect(id('progress-text')).toContainText('Lean 内核');
  await id('cancel-check-btn').click();
  const cancelled = await report();
  expect(cancelled.cancelled).toBe(true);
  expect(cancelled.kernel.status).toBe('cancelled');
  await page.evaluate(async () => { for (const key of await caches.keys()) await caches.delete(key); });
  await page.reload();
  await page.route('**/proof/index.json', route => route.fulfill({ json: { version: 99 } }));
  const mismatch = await run();
  expect(mismatch.kernel.status).toBe('unproved');
  expect(mismatch.kernel.obligations).toHaveLength(0);
});

test('数值分支需确认定义域，确认后核对工作日边界和实际例外条件', async ({ page }) => {
  await page.goto('/#workbench');
  const id = (key: string) => page.getByTestId(key);
  await chooseTarget(page, base + 'art42GeneralTimeLimit');
  const snap = JSON.parse(await id('backup-json-text').inputValue());
  expect(snap.selectedModelId).toBe(base + 'art42GeneralTimeLimit');
  snap.rule.vars = [{ id: 'days', label: '计期天数', type: 'int', unit: 'workday' }];
  snap.rule.when = [{ kind: 'cmp', op: '>', left: { kind: 'var', name: 'days' }, right: { kind: 'int', value: 20 } }];
  snap.rule.unless = [];
  snap.rule.then = 'established';
  snap.mapping.bindings = [{ source: 'var', varId: 'days', argIndex: 0 }, { source: 'const', constValue: 'negated', argIndex: 1 }];
  await id('import-json-text').fill(JSON.stringify(snap));
  await id('apply-import-btn').click();
  await expect(id('import-success')).toBeVisible();
  await expect(id('proof-run')).toBeDisabled();
  await id('proof-known').check();
  await id('proof-run').click();
  await expect(id('proof-status')).toHaveAttribute('data-state', 'proved', { timeout: 95000 });
  await expect(id('report-md-text')).toHaveValue(/工作日/);
  const proof = JSON.parse(await id('report-json-text').inputValue());
  expect(proof.kernel.obligations[0].goal.domains).toEqual(['nat']);
  expect(proof.kernel.obligations[0].goal.target.slice(2)).toEqual([['known', ['x', 0]], ['no']]);
});

test('组合目标只检查根结论，Z3 的候选逐组交回原版模型', async ({ page }) => {
  const id = (k: string) => page.getByTestId(k);
  await page.goto('/#builder');
  await id('builder-load-preset-1').click();
  await id('builder-param-m-pub2-0').selectOption('established');
  await expect(id('builder-root-summary')).toHaveAttribute('data-lean-value', 'negated');
  await id('nav-workbench').click();
  await id('target-mode').selectOption('combined');
  page.once('dialog', d => d.accept());
  await id('use-builder-targets').click();
  await expect(id('target-formula')).toContainText('implies');
  await id('join-and').click();
  await page.locator('.proof-controls summary').click();
  await id('proof-z3').check();
  await id('proof-run').click();
  await expect(id('proof-status')).toHaveAttribute('data-state', 'unproved', { timeout: 120000 });
  const result = JSON.parse(await id('report-json-text').inputValue());
  expect(result.solver.status).toBe('sampled');
  expect(result.kernel.obligations).toHaveLength(1);
  expect(result.kernel.obligations[0].goal.target[0]).toBe('both');
  expect(result.kernel.obligations[0].witness.strategy).toBe('hit');
  expect(result.search.root.conflictCount).toBe(9);
  expect(result.search.completedCount).toBe(9);
  expect(result.search.scenes[0].values).toEqual(['established', 'negated']);
});
