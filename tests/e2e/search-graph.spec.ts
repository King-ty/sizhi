import { test, expect } from '@playwright/test';

const GAPS_SEED_MODEL = 'CnLaw.Semantics.FirstHireDoubleWage.firstHireRule';

test.describe('双引擎全文检索与内存图关系查漏（本地真实分包）', () => {
  test('默认 scan 全文检索「哺乳」命中法条/模型，原 lib-search 仍兼容，模型卡片可载入表单试算', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });
    await page.getByTestId('nav-library').click();

    await page.getByTestId('ft-search-input').fill('哺乳');
    await page.getByTestId('ft-search-btn').click();

    await expect(page.getByTestId('ft-search-results')).toBeVisible();
    await expect(page.getByTestId('ft-search-engine-badge')).toHaveText('引擎：原文精确扫描');
    await expect(page.locator('[data-testid="ft-article-item"]').first()).toBeVisible();
    expect(await page.locator('[data-testid="ft-article-item"]', { hasText: '哺乳' }).count()).toBeGreaterThan(0);
    await expect(page.getByTestId('ft-search-fallback-notice')).toHaveCount(0);

    const firstModelCard = page.locator('[data-testid="ft-model-item"]').first();
    await expect(firstModelCard).toBeVisible();
    const modelId = await firstModelCard.getAttribute('data-model-id');
    expect(modelId).toBeTruthy();
    await firstModelCard.getByTestId('ft-load-model-btn').click();
    await expect(page.getByTestId('lib-model-id')).toHaveText(modelId!);

    // Original lib-search + lib-model-item unchanged
    await page.getByTestId('lib-search').fill('art42GeneralTimeLimit');
    await expect(page.locator('[data-testid="lib-model-item"]').first()).toBeVisible();
  });

  test('中文条号归一化：「第42条」命中第四十二条正文，组合词精确命中行政许可法第42条', async ({ page }) => {
    await page.goto('/#library');
    await page.getByTestId('ft-search-input').fill('第42条');
    await page.getByTestId('ft-search-btn').click();
    await expect(page.locator('[data-testid="ft-article-item"]').first()).toBeVisible();
    const allTexts = await page.locator('[data-testid="ft-article-item"]').allInnerTexts();
    expect(allTexts.some((t) => t.includes('42') || t.includes('第四十二'))).toBeTruthy();

    await page.getByTestId('ft-search-input').fill('第42条 行政许可');
    await page.getByTestId('ft-search-btn').click();
    await expect(page.locator('[data-testid="ft-article-item"]', { hasText: '行政许可' }).first()).toBeVisible();
    const licensingTexts = await page.locator('[data-testid="ft-article-item"]').allInnerTexts();
    expect(licensingTexts.some((t) => t.includes('行政许可') && (t.includes('42') || t.includes('第四十二')))).toBeTruthy();
  });

  test('上位法核对提示：默认展示明文制定依据卡与场景建议，一键补查精确限定母法且只出母法结果，取消勾选后不再显示', async ({ page }) => {
    await page.goto('/#library');
    await expect(page.getByTestId('search-guidance-checkbox')).toBeChecked();
    await page.getByTestId('ft-search-input').fill('道路交通安全法实施条例');
    await page.getByTestId('ft-search-btn').click();

    await expect(page.getByTestId('search-guidance-panel')).toBeVisible();
    const basisCard = page.locator('[data-testid="search-guidance-item"][data-kind="statutory-basis"]').first();
    await expect(basisCard).toBeVisible();
    await expect(basisCard).toContainText('明文制定依据');
    await expect(basisCard).toContainText('中华人民共和国道路交通安全法');
    await expect(basisCard).toContainText('制定依据原句');

    const btn = basisCard.getByTestId('guidance-followup-btn');
    const btnText = (await btn.innerText()).trim();
    expect(btnText).toContain('一键补查《中华人民共和国道路交通安全法》：');
    await btn.click();

    await expect(page.getByTestId('ft-law-filter-chip')).toBeVisible();
    await expect(page.getByTestId('ft-law-filter-chip')).toContainText('中华人民共和国道路交通安全法');
    const inputVal = await page.getByTestId('ft-search-input').inputValue();
    expect(btnText.endsWith(`：${inputVal}`)).toBeTruthy();

    await expect(page.locator('[data-testid="ft-article-item"]').first()).toBeVisible();
    const headings = await page.locator('[data-testid="ft-article-item"] strong').allInnerTexts();
    expect(headings.length).toBeGreaterThan(0);
    expect(headings.every((h) => h.includes('中华人民共和国道路交通安全法') && !h.includes('实施条例'))).toBeTruthy();

    await page.getByTestId('search-guidance-checkbox').uncheck();
    await page.getByTestId('ft-search-btn').click();
    await expect(page.getByTestId('search-guidance-panel')).toHaveCount(0);
  });

  test('关联查漏：默认非严格仅提示 strictOk=null，开启 strict 后显示严格判定与未覆盖缺口/候选模型', async ({ page }) => {
    await page.goto('/#library');
    const field = page.getByTestId('gaps-model-input');
    await page.getByTestId('lib-model-item').first().click();
    await expect(page.getByTestId('lib-model-id')).not.toBeEmpty();
    await expect(field).toHaveValue((await page.getByTestId('lib-model-id').innerText()).trim());
    await field.fill(GAPS_SEED_MODEL);
    await expect(field).toHaveValue(GAPS_SEED_MODEL);
    await expect(page.getByTestId('gaps-strict-checkbox')).not.toBeChecked();
    await page.getByTestId('run-gaps-btn').click();

    await expect(page.getByTestId('gaps-status')).toContainText('仅作关联缺漏提示（未启用严格判定）');
    await expect(page.getByTestId('gaps-checked-models')).toContainText(GAPS_SEED_MODEL);
    await expect(page.getByTestId('gaps-invalid')).toHaveCount(0);
    await expect(page.locator('[data-testid="gap-item"]').first()).toBeVisible();
    expect(await page.locator('[data-testid="gap-candidate"]').count()).toBeGreaterThan(0);

    await page.getByTestId('gaps-strict-checkbox').check();
    await page.getByTestId('run-gaps-btn').click();
    await expect(page.getByTestId('gaps-status')).toContainText('严格模式（strict=true）：strictOk = false');
  });

  test('网页一键安装启用 SQLite FTS5：按钮初始化就绪后用 sqlite-fts5 搜出结果', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/#library');
    await page.getByTestId('ft-search-engine').selectOption('sqlite-fts5');
    await expect(page.getByTestId('sqlite-install-panel')).toBeVisible();
    await page.getByTestId('install-sqlite-btn').click();
    await expect(page.getByTestId('sqlite-engine-status')).toContainText('SQLite FTS5 引擎已就绪（已缓存）', { timeout: 60_000 });
    await expect(page.getByTestId('sqlite-engine-error')).toHaveCount(0);

    await page.getByTestId('ft-search-input').fill('哺乳');
    await page.getByTestId('ft-search-btn').click();
    await expect(page.getByTestId('ft-search-engine-badge')).toHaveText('引擎：SQLite FTS5');
    expect(await page.locator('[data-testid="ft-article-item"]').count() + await page.locator('[data-testid="ft-model-item"]').count()).toBeGreaterThan(0);
  });

  test('旧站点未发布原文检索包时：scan 自动回退基础模型名检索并展示提示、不白屏', async ({ page }) => {
    await page.route('**/model-data/search-packs/**', (route) => route.abort());
    await page.goto('/#library');
    await page.getByTestId('ft-search-input').fill('art42GeneralTimeLimit');
    await page.getByTestId('ft-search-btn').click();
    await expect(page.getByTestId('ft-search-fallback-notice')).toBeVisible();
    await expect(page.locator('[data-testid="ft-model-item"]').first()).toBeVisible();
  });
});

test('查漏跟随所选模型，手动列表不被覆盖，可恢复自动跟随', async ({ page }) => {
  await page.goto('/#library');
  const field = page.getByTestId('gaps-model-input');
  const current = page.getByTestId('lib-model-id');
  await page.getByTestId('lib-model-item').first().click();
  await expect(current).not.toBeEmpty();
  await expect(field).toHaveValue((await current.innerText()).trim());
  const pick = async (name: string) => {
    await page.getByTestId('lib-search').fill(name);
    await page.locator('[data-testid="lib-model-item"][data-model-id$=".' + name + '"]').first().click();
    await expect(current).toContainText(name);
  };
  await pick('firstHireRule');
  await expect(field).toHaveValue(GAPS_SEED_MODEL);
  await page.getByTestId('run-gaps-btn').click();
  await expect(page.getByTestId('gaps-checked-models')).toContainText(GAPS_SEED_MODEL);

  const manual = GAPS_SEED_MODEL + ', ' + GAPS_SEED_MODEL + 'X';
  await field.fill(manual);
  await expect(page.getByTestId('gaps-status')).toHaveCount(0);
  await pick('art42GeneralTimeLimit');
  await expect(field).toHaveValue(manual);
  await page.getByTestId('gaps-strict-checkbox').check();
  await page.getByTestId('run-gaps-btn').click();
  await expect(page.getByTestId('gaps-invalid')).toContainText(GAPS_SEED_MODEL + 'X');
  await field.clear();
  await page.getByTestId('run-gaps-btn').click();
  await expect(page.getByTestId('gaps-error')).toBeVisible();
  await page.getByTestId('gaps-follow').click();
  await expect(field).toHaveValue((await current.innerText()).trim());
  await expect(page.getByTestId('gaps-invalid')).toHaveCount(0);
  await pick('firstHireRule');
  await expect(field).toHaveValue(GAPS_SEED_MODEL);
});

test('旧查漏请求晚到也不能恢复先前结果或覆盖新判据', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/graph-pack-index.json', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/#library');
  const field = page.getByTestId('gaps-model-input');
  await field.fill(GAPS_SEED_MODEL);
  const request = page.waitForRequest('**/graph-pack-index.json');
  await page.getByTestId('run-gaps-btn').click();
  await request;
  await field.fill(GAPS_SEED_MODEL + 'X');
  await page.getByTestId('gaps-strict-checkbox').check();
  await expect(page.getByTestId('run-gaps-btn')).toBeEnabled();
  await page.getByTestId('run-gaps-btn').click();
  release();
  await expect(page.getByTestId('gaps-invalid')).toContainText(GAPS_SEED_MODEL + 'X');
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('gaps-checked-models')).toHaveText('实际检查的模型：无');
  await expect(page.getByTestId('gaps-status')).toContainText('strictOk = false');
});

test('精确限定劳动合同法后分列跨条出处，移除限定后全库同条优先', async ({ page }) => {
  await page.goto('/#library');
  await page.getByTestId('ft-search-scope').selectOption('articles');
  await page.getByTestId('ft-law-title').fill('中华人民共和国劳动合同法');
  await page.getByTestId('ft-search-input').fill('试用期 竞业限制');
  await page.getByTestId('ft-search-btn').click();
  const hints = page.getByTestId('ft-cross-article');
  await expect(hints).toContainText('共 8 条');
  await expect(hints).toContainText('共 3 条');
  await expect(page.getByTestId('ft-article-item')).toHaveCount(0);
  await page.getByTestId('ft-clear-law-filter').click();
  await page.getByTestId('ft-search-btn').click();
  const direct = page.getByTestId('ft-article-item').filter({ hasText: '劳动人事争议仲裁办案规则' }).first();
  await expect(direct).toContainText('第50条');
  await expect(hints).toHaveCount(0);
  await direct.locator('summary').click();
  await expect(direct.locator('details')).toContainText(/SHA-256 [0-9a-f]{64}/);
});

for (const engine of ['scan', 'sqlite-fts5']) {
  test(`${engine} 三种写法直接定位行政处罚法第 32 条与模型，33 条仅列相关`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/#library');
    if (engine === 'sqlite-fts5') {
      await page.getByTestId('ft-search-engine').selectOption(engine);
      await page.getByTestId('install-sqlite-btn').click();
      await expect(page.getByTestId('sqlite-engine-status')).toBeVisible({ timeout: 60_000 });
    }
    for (const query of ['《行政处罚法》第三十二条', '行政处罚法第32条', '行政处罚法 第32条']) {
      await page.getByTestId('ft-search-input').fill(query);
      await page.getByTestId('ft-search-btn').click();
      await expect(page.getByTestId('ft-search-btn')).toBeEnabled();
      await expect(page.getByTestId('ft-location')).toContainText('已定位原文 1 条');
      await expect(page.getByTestId('ft-article-item')).toContainText('第32条');
      await expect(page.getByTestId('ft-model-item')).toHaveCount(1);
      await expect(page.getByTestId('ft-model-item')).toContainText('.mitigationRequired');
      await expect(page.getByTestId('ft-related')).toContainText('.disposition');
    }
  });
}

test('SQLite 只显示已确认下界，可选择完整计数并按有效命中往返翻页', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/#library');
  await page.getByTestId('ft-search-engine').selectOption('sqlite-fts5');
  await page.getByTestId('ft-search-scope').selectOption('articles');
  await page.getByTestId('ft-search-input').fill('赔偿 车');
  await page.getByTestId('ft-search-btn').click();
  const nav = page.getByTestId('search-pages');
  await expect(nav).toContainText('法条至少 21 条', { timeout: 60_000 });
  const hits = page.getByTestId('ft-article-item');
  await expect(hits).toHaveCount(20);
  const first = await hits.allTextContents();
  await nav.getByRole('button', { name: '统计完整匹配数' }).click();
  await expect(nav).toContainText('法条共 50 条');
  await nav.getByRole('button', { name: '下一页' }).click();
  await expect(nav).toContainText('第 2 页');
  await nav.getByRole('button', { name: '下一页' }).click();
  await expect(nav).toContainText('第 3 页');
  await expect(hits).toHaveCount(10);
  await expect(nav.getByRole('button', { name: '下一页' })).toBeDisabled();
  await nav.getByRole('button', { name: '上一页' }).click();
  await expect(nav).toContainText('第 2 页');
  await nav.getByRole('button', { name: '上一页' }).click();
  await expect(nav).toContainText('第 1 页');
  expect(await hits.allTextContents()).toEqual(first);
});

for (const engine of ['scan', 'sqlite-fts5']) {
  test(`${engine} 网页只查模型不碰法条包，缓存可在空闲释放后断网复用`, async ({ page, context }) => {
    test.setTimeout(120_000);
    const seen: string[] = [];
    page.on('request', req => {
      if (/search-(packs|sqlite)\//.test(req.url())) seen.push(req.url());
    });
    await page.clock.install();
    await page.goto('/#library');
    await page.getByTestId('ft-search-engine').selectOption(engine);
    await page.getByTestId('ft-search-scope').selectOption('models');
    await page.getByTestId('ft-search-input').fill('行政处罚法第32条');
    await page.getByTestId('ft-search-btn').click();
    await expect(page.getByTestId('ft-model-item')).toContainText('.mitigationRequired', { timeout: 60_000 });
    expect(seen.filter(name => name.includes('models-'))).toHaveLength(1);
    expect(seen.filter(name => name.includes('articles-'))).toHaveLength(0);
    await page.locator('summary', { hasText: '检索内存设置' }).click();
    const idle = page.getByTestId('ft-idle-ms');
    await expect(idle).toHaveValue('900000');
    await idle.selectOption('60000');
    await page.clock.fastForward(65_000);
    await context.setOffline(true);
    await page.getByTestId('ft-search-input').fill('行政处罚法第33条');
    await page.getByTestId('ft-search-btn').click();
    await expect(page.getByTestId('ft-model-item').filter({ hasText: '.disposition' })).toBeVisible();
    expect(seen.filter(name => name.includes('models-'))).toHaveLength(1);
  });
}
