import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

test.describe('方案 A 人类中文表单、四段原文与审阅报告（100% 接入，无跳过）', () => {
  test('中文表单试算翻转、schema 内联提示禁用、四段原文与审阅卡 Markdown/打印样式', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });
    await expect(page.getByTestId('install-agent-card')).toBeVisible();
    await page.getByTestId('copy-install-cmd-btn').click();
    await expect(page.getByTestId('install-cmd-text')).toContainText('sizhi install');
    expect(await page.getByTestId('releases-download-link').getAttribute('href')).toContain('github.com/King-ty/sizhi/releases');
    await page.getByTestId('nav-library').click();

    await page.getByTestId('lib-search').fill('art42GeneralTimeLimit');
    const item = page.locator('[data-testid="lib-model-item"][data-model-id$="art42GeneralTimeLimit"]').first();
    await expect(item).toBeVisible({ timeout: 30_000 });
    await item.click();
    await expect(page.getByTestId('lib-model-id')).toHaveText('CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit');

    // 四段上游说明原文卡完整展示
    await expect(page.getByTestId('model-reading-notes')).toBeVisible();
    await expect(page.getByTestId('model-note-conclusion')).toBeVisible();
    await expect(page.getByTestId('model-note-conclusion')).not.toBeEmpty();
    await expect(page.getByTestId('model-note-external-facts')).toBeVisible();
    await expect(page.getByTestId('model-note-assumptions')).toBeVisible();
    await expect(page.getByTestId('model-note-scope')).toBeVisible();

    // schema 错误内联提示 + 禁用运行按钮（不依赖后端报错）
    await page.getByTestId('param-input-0').fill('abc');
    await expect(page.getByTestId('param-schema-error-0')).toBeVisible();
    await expect(page.getByTestId('run-model-trial-btn')).toBeDisabled();

    // 纯中文控件试算：35 日 / 未延长否定 -> established
    await page.getByTestId('param-input-0').fill('35');
    await expect(page.getByTestId('param-schema-error-0')).toHaveCount(0);
    await page.getByTestId('param-input-1').selectOption('negated');
    await expect(page.getByTestId('run-model-trial-btn')).toBeEnabled();
    await page.getByTestId('run-model-trial-btn').click();
    await expect(page.getByTestId('trial-result')).toHaveAttribute('data-status', 'ok', { timeout: 60_000 });
    await expect(page.getByTestId('trial-result')).toContainText('established');

    // 改数字参数翻转为 negated
    await page.getByTestId('param-input-0').fill('15');
    for (const id of ['trial-result', 'model-review-card', 'copy-review-md-btn', 'review-md-text', 'print-review-btn', 'review-hash']) {
      await expect(page.getByTestId(id)).toHaveCount(0);
    }
    await page.getByTestId('run-model-trial-btn').click();
    await expect(page.getByTestId('review-params-summary')).toContainText('p0=15');
    await expect(page.getByTestId('trial-result')).toContainText('negated', { timeout: 30_000 });
    await expect(page.getByTestId('review-result-line')).toContainText('negated');

    const hashText = await page.getByTestId('review-hash').innerText();
    expect(hashText).toMatch(/[0-9a-f]{64}/);

    await page.getByTestId('copy-review-md-btn').click();
    const md = await page.getByTestId('review-md-text').inputValue();
    expect(md).toContain('中华人民共和国行政许可法');
    expect(md).toContain('art42GeneralTimeLimit');
    expect(md).toContain('negated');
    expect(md).toContain(hashText.replace('reviewHash：', '').trim());
    expect(md).toContain('不等于该事实已在法律上被证明为真');

    // 打印样式：顶栏与参数表单在 print 媒体下隐藏，审阅卡可见
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.topbar')).toBeHidden();
    await expect(page.getByTestId('model-review-card')).toBeVisible();
    await expect(page.getByTestId('param-row-0')).toBeHidden();
    await page.emulateMedia({ media: 'screen' });
    await expect(page.getByTestId('run-model-trial-btn')).toBeVisible();
  });

  test('enum 下拉与 fn-expr 公式预设中文控件真实 WASM 试算成功（无跳过）', async ({ page }) => {
    const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'qa-data/manifest.json'), 'utf8')) as {
      models: Array<{ id: string; supported: boolean; params: Array<{ kind: string; values?: string[]; ret?: { kind?: string } }> }>;
    };
    const enumTarget = manifest.models.find((m) =>
      m.supported && m.params.length === 1 && m.params[0].kind === 'enum' && Array.isArray(m.params[0].values) && m.params[0].values.length > 0,
    );
    expect(enumTarget, '全库应含单参数 enum 可算模型').toBeTruthy();

    await page.goto('/');
    await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });
    await page.getByTestId('nav-library').click();
    await page.getByTestId('lib-search').fill(enumTarget!.id);
    const eItem = page.locator(`[data-testid="lib-model-item"][data-model-id="${enumTarget!.id}"]`);
    await expect(eItem).toBeVisible({ timeout: 20_000 });
    await eItem.click();
    await expect(page.getByTestId('lib-model-id')).toHaveText(enumTarget!.id);
    const enumSelect = page.getByTestId('param-input-0');
    const tagName = await enumSelect.evaluate((el) => el.tagName.toLowerCase());
    expect(tagName).toBe('select');
    await enumSelect.selectOption(enumTarget!.params[0].values![0]);
    await page.getByTestId('run-model-trial-btn').click();
    await expect(page.getByTestId('trial-result')).toHaveAttribute('data-status', 'ok', { timeout: 90_000 });

    // fn-expr：默认用公式预设下拉（非空白 JSON 输入框），预设可试算
    const fnTarget = manifest.models.find((m) =>
      m.supported && m.params.some((p) => p.kind === 'fn-expr' && p.ret && (p.ret.kind === 'tri' || p.ret.kind === 'int' || p.ret.kind === 'bool')),
    );
    expect(fnTarget, '全库应含 fn-expr 可算模型').toBeTruthy();
    await page.getByTestId('lib-search').fill(fnTarget!.id);
    const fItem = page.locator(`[data-testid="lib-model-item"][data-model-id="${fnTarget!.id}"]`);
    await expect(fItem).toBeVisible({ timeout: 20_000 });
    await fItem.click();
    await page.getByTestId('fill-sample-args').click();
    await expect(page.getByTestId('lib-model-id')).toHaveText(fnTarget!.id);
    const fnIdx = fnTarget!.params.findIndex((p) => p.kind === 'fn-expr');
    await expect(page.getByTestId(`param-funexpr-hint-${fnIdx}`)).toBeVisible();
    const presetSel = page.getByTestId(`param-input-${fnIdx}-preset`);
    await expect(presetSel).toBeVisible();
    // 选择一个恒定公式预设后运行
    const optVals = await presetSel.locator('option').evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
    const constPreset = optVals.find((v) => v.startsWith('const-'));
    expect(constPreset).toBeTruthy();
    await presetSel.selectOption(constPreset!);
    await page.getByTestId('run-model-trial-btn').click();
    await expect(page.getByTestId('trial-result')).toHaveAttribute('data-status', 'ok', { timeout: 90_000 });
  });
});

test('旧 WASM 任务在编辑后才完成，不能写回输出或审阅单，无效 JSON 也不能沿用旧值', async ({ page }) => {
  const id = 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit';
  const packs = JSON.parse(fs.readFileSync('public/wasm/wasm-packs.json', 'utf8'));
  const wasmUrl = '**/' + packs.packs[packs.modelToPack[id]].wasm;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.goto('/#library');
  await page.getByTestId('lib-search').fill('art42GeneralTimeLimit');
  await page.locator('[data-model-id="' + id + '"][data-testid="lib-model-item"]').click();
  await expect(page.getByTestId('lib-model-id')).toHaveText(id);
  await page.getByTestId('param-input-0').fill('35');
  await page.getByTestId('param-input-1').selectOption('negated');
  await page.route(wasmUrl, async (route) => { await held; await route.continue(); });
  const request = page.waitForRequest(wasmUrl);
  await page.getByTestId('run-model-trial-btn').click();
  await request;
  await page.getByTestId('param-input-0').fill('15');
  const response = page.waitForResponse(wasmUrl);
  release();
  await response;
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('trial-result')).toHaveCount(0);
  await expect(page.getByTestId('model-review-card')).toHaveCount(0);
  await page.getByTestId('run-model-trial-btn').click();
  await expect(page.getByTestId('trial-result')).toContainText('negated');
  await page.getByTestId('trial-json-details').locator('summary').click();
  await page.getByTestId('trial-args-json').fill('[');
  await expect(page.getByTestId('trial-json-error')).toBeVisible();
  await expect(page.getByTestId('model-review-card')).toHaveCount(0);
  await expect(page.getByTestId('run-model-trial-btn')).toBeDisabled();
});

test('快速切换模型时最新选择生效，旧详情晚到不能覆盖当前参数和法条', async ({ page }) => {
  await page.goto('/#library');
  await page.getByTestId('lib-model-item').first().click();
  await expect(page.getByTestId('lib-model-id')).not.toBeEmpty();
  const first = 'CnLaw.Semantics.FirstHireDoubleWage.firstHireRule';
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/spec-packs/*.json', async (route) => { await gate; await route.continue(); }, { times: 1 });
  const loading = page.waitForRequest('**/spec-packs/*.json');
  await page.getByTestId('lib-search').fill('firstHireRule');
  await page.locator('[data-testid="lib-model-item"][data-model-id="' + first + '"]').click();
  await loading;
  await page.getByTestId('lib-search').fill('art42GeneralTimeLimit');
  await page.locator('[data-testid="lib-model-item"][data-model-id$=".art42GeneralTimeLimit"]').first().click();
  await expect(page.getByTestId('lib-model-id')).toContainText('art42GeneralTimeLimit');
  release();
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('lib-model-id')).toContainText('art42GeneralTimeLimit');
  await expect(page.getByTestId('locked-article-text')).toContainText('二十日');
});

test('原始签名与具名 JSON 同步到位置表单；错误名字清除原结果', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-library').click();
  await page.getByTestId('lib-search').fill('art42GeneralTimeLimit');
  await page.locator('[data-testid="lib-model-item"][data-model-id$="art42GeneralTimeLimit"]').first().click();
  await expect(page.getByTestId('original-param-0')).toContainText('value : Option Nat');
  await expect(page.getByTestId('original-param-1')).toContainText('flag : CnLaw.Organization.FactStatus');
  await page.getByTestId('trial-json-details').locator('summary').click();
  const input = page.getByTestId('trial-args-json');
  const run = page.getByTestId('run-model-trial-btn');
  await input.fill('{"flag":"negated","value":35}');
  await run.click();
  await expect(page.getByTestId('trial-result')).toContainText('established');
  await input.fill('{"flag":"negated","Value":35}');
  await expect(run).toBeDisabled();
  await expect(page.getByTestId('trial-json-error')).toContainText('Value');
  await expect(page.getByTestId('trial-result')).toHaveCount(0);
  await input.fill('[15,"negated"]');
  await run.click();
  await expect(page.getByTestId('trial-result')).toContainText('negated');
});

test('旧版模型的相同文字可单独查阅，不代替主条原文', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-library').click();
  await page.getByTestId('lib-search').fill('oldArt21Topic');
  const item = page.getByTestId('lib-model-item').filter({ hasText: 'oldArt21Topic' });
  await expect(item).toContainText('第 23 条');
  await item.click();
  await expect(page.getByTestId('lib-source-status')).toContainText('该版该条原文尚未核实');
  const other = page.getByTestId('lib-other-source');
  await other.locator('summary').click();
  await expect(other.locator('pre')).toContainText('不执行行政拘留处罚');
  await expect(page.getByTestId('locked-article-text')).toHaveCount(0);
  await expect(page.getByTestId('locked-article-missing')).toContainText('该版该条原文尚未核实');
  await page.getByTestId('lib-search').fill('art42GeneralTimeLimit');
  await page.getByTestId('lib-model-item').filter({ hasText: 'art42GeneralTimeLimit' }).first().click();
  await expect(page.getByTestId('locked-article-text')).toContainText('二十日');
  await expect(other).toHaveCount(0);
});

test('模型库补查结论时标明来源，切回直接查询后清除提示，不因检索加载更多详情', async ({ page }) => {
  const packs: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/spec-packs/')) packs.push(request.url());
  });
  await page.goto('/#library');
  await page.getByTestId('lib-model-item').first().click();
  await expect(page.getByTestId('model-note-conclusion')).not.toBeEmpty();
  const previous = packs.length;
  await page.getByTestId('lib-search').fill('联合办理');
  await expect(page.getByTestId('lib-match-reason')).toContainText('上游结论');
  await expect(page.getByTestId('lib-model-item')).toHaveCount(1);
  await expect(page.getByTestId('lib-model-item')).toContainText('art42JointTimeLimit');
  await page.getByTestId('lib-search').fill('民法典');
  await expect(page.getByTestId('lib-count')).toContainText('509');
  await expect(page.getByTestId('lib-match-reason')).toHaveCount(0);
  expect(packs.length).toBe(previous);
});

test('同一锁定条文保留模型日期，并展示可核实的标准版次', async ({ page }) => {
  await page.goto('/#library');
  await page.getByTestId('lib-search').fill('DomesticViolence.Handling.policeResponse');
  const hit = page.locator('[data-testid="lib-model-item"][data-model-id$=".Handling.policeResponse"]');
  await expect(hit).toContainText('2015-12-27（模型日期 2016-03-01）');
  await hit.click();
  await expect(page.getByTestId('lib-model-id')).toContainText('Handling.policeResponse');
  await expect(page.getByRole('heading', { name: /模型声明条文.*2015-12-27.*2016-03-01/ })).toBeVisible();
});
