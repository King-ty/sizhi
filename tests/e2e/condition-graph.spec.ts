import { test, expect, type Page } from '@playwright/test';

async function fixture(page: Page) {
  const id = (name: string) => page.getByTestId(name);
  const backup = async () => JSON.parse(await id('backup-json-text').inputValue());
  const restore = async (snapshot: unknown) => {
    await id('import-json-text').fill(JSON.stringify(snapshot));
    await id('apply-import-btn').click();
    await expect(id('import-success')).toBeVisible();
    await expect(id('save-status')).toHaveAttribute('data-state', 'saved');
  };
  await page.goto('/#workbench');
  await expect(id('when-list')).toBeVisible();
  const initial = await backup();
  initial.rule.vars = ['会员卡', '邀请函', '已预约'].map((label, i) => ({ id: `x${i + 1}`, type: 'tri', label }));
  const value = (n: number) => ({ kind: 'var', name: `x${n}` });
  const either = { kind: 'or', args: [value(1), value(2)] };
  initial.rule.when = [{ kind: 'and', args: [either, value(3)] }];
  return { id, restore, backup, initial, either };
}

test('两轮嵌套表单、画布、预览和备份往返保留两个 OR 分支、共享输出与精确编辑范围', async ({ page }) => {
  const { id, restore, backup, initial, either } = await fixture(page);
  await restore(initial);
  await expect(id('when-join-0')).toHaveValue('and');
  await expect(id('when-join-0-0')).toHaveValue('or');
  await expect(id('when-trivar-0-0-1')).toHaveValue('x2');
  await id('condition-canvas-btn').click();
  await id('condition-fit').click();
  await expect.poll(() => id('condition-canvas').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await id('condition-node-unless').click();
  await id('condition-fit').click();
  await id('condition-link-unless').selectOption('c2');
  const shared = await backup();
  expect(shared.rule.when).toEqual(initial.rule.when);
  expect(shared.rule.unless).toEqual([either]);
  for (let pass = 0; pass < 2; pass++) {
    await id('condition-form-btn').click();
    await expect(id('unless-trivar-0-1')).toHaveValue('x2');
    await id('condition-canvas-btn').click();
    await expect(id('condition-node-c2')).toContainText('2 处引用');
    await id('condition-node-c4').click();
    await expect(id('node-trivar-c4')).toHaveValue('x2');
    const preview = page.getByText('预览草案规则', { exact: true });
    await preview.click();
    await expect(id('rule-preview')).toContainText('（（会员卡） 或 （邀请函）） 且 （已预约）');
    await preview.click();
    await restore(await backup());
    expect((await backup()).rule).toEqual(shared.rule);
    await id('condition-canvas-btn').click();
  }
  await page.reload();
  await id('unless-trivar-0-1').selectOption('x3');
  await expect(id('reference-use').locator('option:checked')).toContainText('unless');
  await id('reference-local').click();
  expect((await backup()).rule.when).toEqual(initial.rule.when);
  await expect(id('unless-trivar-0-1')).toHaveValue('x3');
  await expect(id('when-trivar-0-0-1')).toHaveValue('x2');
});

test('从表单构造新组和蕴含，在画布里连线，拦截回路并保留只读扩展', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const { id, restore, backup, initial } = await fixture(page);
  await id('add-when-btn').click();
  await id('when-wrap-0').selectOption('or');
  await id('when-trivar-0-1').selectOption('x2');
  await id('when-wrap-0').selectOption('implies');
  await id('when-wrap-0-1').selectOption('not');
  const wrapped = (await backup()).rule;
  expect(wrapped.when[0].left.kind).toBe('or');
  expect(wrapped.when[0].right.kind).toBe('not');
  await id('condition-canvas-btn').click();
  await id('condition-node-c4').click();
  await id('condition-link-c4').selectOption('c1');
  await expect(id('condition-error')).toContainText('回路');
  expect((await backup()).rule).toEqual(wrapped);
  await id('condition-link-c4').selectOption('c5');
  await expect(id('condition-error')).toHaveCount(0);
  expect((await backup()).rule.when[0].left.args[2]).toEqual(wrapped.when[0].right);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);
  initial.rule.when[0].legacyNote = '请保留来源';
  await restore(initial);
  await expect(id('when-list')).toContainText('只读');
  await expect(id('when-list')).toContainText('请保留来源');
  await id('add-unless-btn').click();
  expect((await backup()).rule.when).toEqual(initial.rule.when);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);
});

test('整数比较的两侧保留类型，拒绝不相容单位，旧稿不会被第一项变量覆盖', async ({ page }) => {
  const { id, restore, backup, initial } = await fixture(page);
  const vars = ['day', 'day', 'year'].map((unit, i) => ({ id: 'n' + i, type: 'int', label: '期限' + i, unit }));
  initial.rule.vars.push(...vars);
  initial.rule.when = [{ kind: 'cmp', op: '<=', left: { kind: 'int', value: -7 }, right: { kind: 'var', name: 'n1' } }];
  await restore(initial);
  await expect(id('when-left-val-0')).toHaveValue('-7');
  await expect(id('when-right-0')).toHaveValue('n1');
  await expect(id('when-var-0').locator('option[value=n2]')).toBeDisabled();
  await id('when-var-0').selectOption('n0');
  await id('when-op-0').selectOption('>');
  expect((await backup()).rule.when[0]).toEqual({ kind: 'cmp', left: { kind: 'var', name: 'n0' },
    op: '>', right: { kind: 'var', name: 'n1' } });
  await id('when-right-0').selectOption('');
  await id('when-val-0').fill('-20');
  const result = await backup();
  expect(result.rule.when[0].right).toEqual({ kind: 'int', value: -20 });
  await restore(result);
  await expect(id('when-val-0')).toHaveValue('-20');
});
