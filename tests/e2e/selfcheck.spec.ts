import { test, expect } from '@playwright/test';

test.describe('司直新三画面：Agent 自证演示与法条模型库', () => {
  test('首页点击进入 Agent 自证演示，4 个中文导航，故事一 5 步完整闭环（答错打回→按 help 改→通过→最终回答）', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('quick-go-demo').click();
    await expect(page.getByTestId('selfcheck-demo-page')).toBeVisible();
    await expect(page.locator('.nav-tabs button')).toHaveCount(4);
    await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });
    await expect(page.getByTestId('story-btn-story-reject-fix')).toHaveAttribute('aria-selected', 'true');

    // Step 1
    await expect(page.getByTestId('demo-step-indicator')).toHaveAttribute('data-step', '1');
    await expect(page.getByTestId('demo-step-content-1')).toBeVisible();
    await expect(page.getByTestId('agent-initial-answer')).toContainText('35');

    // Step 2 -> real rejected report
    await page.getByTestId('demo-next-btn').click();
    await expect(page.getByTestId('demo-step-indicator')).toHaveAttribute('data-step', '2');
    await expect(page.getByTestId('story-report-root')).toHaveAttribute('data-overall', 'rejected', { timeout: 60_000 });
    await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'ready');
    await expect(page.getByTestId('story-report-banner')).toHaveText('打回重写');
    await page.getByTestId('story-report-tab-cards').click();
    expect(await page.getByTestId('sc-check-help').count()).toBeGreaterThanOrEqual(2);

    // Step 3 -> help-driven fixes
    await page.getByTestId('demo-next-btn').click();
    await expect(page.getByTestId('demo-step-content-3')).toBeVisible();
    expect(await page.locator('[data-testid="fix-notes-list"] li').count()).toBeGreaterThanOrEqual(3);

    // Step 4 -> real pass report
    await page.getByTestId('demo-next-btn').click();
    await expect(page.getByTestId('demo-step-indicator')).toHaveAttribute('data-step', '4');
    await expect(page.getByTestId('story-report-root')).toHaveAttribute('data-overall', 'pass', { timeout: 60_000 });
    await expect(page.getByTestId('story-report-banner')).toHaveText('验证通过');

    // Step 5 -> final accurate answer & premise note
    await page.getByTestId('demo-next-btn').click();
    await expect(page.getByTestId('demo-step-indicator')).toHaveAttribute('data-step', '5');
    await expect(page.getByTestId('final-answer-text')).toContainText('超期');
    await expect(page.getByTestId('key-premise-note')).not.toBeEmpty();
  });

  test('故事二消元演示：真实分出无需核对与关键前提，改未知后再次验证通过，一键播放走完全程', async ({ page }) => {
    await page.goto('/#selfcheck');
    await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });
    await page.getByTestId('story-btn-story-elimination').click();
    await expect(page.getByTestId('story-btn-story-elimination')).toHaveAttribute('aria-selected', 'true');

    await page.getByTestId('step-pill-3').click();
    await expect(page.getByTestId('story-report-root')).toHaveAttribute('data-overall', 'pass', { timeout: 60_000 });
    await page.getByTestId('story-report-tab-cards').click();
    expect(Number(await page.getByTestId('irrelevant-count').innerText())).toBeGreaterThanOrEqual(1);
    expect(Number(await page.getByTestId('critical-count').innerText())).toBeGreaterThanOrEqual(1);
    expect(await page.getByTestId('keyfact-critical').count()).toBeGreaterThanOrEqual(1);
    expect(await page.getByTestId('keyfact-irrelevant').count()).toBeGreaterThanOrEqual(1);
    const joint = page.getByTestId('joint-summary');
    await expect(joint).toContainText('已覆盖全部可消元组合');
    await joint.locator('summary').click();
    await expect(joint.locator('li')).toHaveCount(15);

    await page.getByTestId('step-pill-4').click();
    await expect(page.getByTestId('story-report-root')).toHaveAttribute('data-overall', 'pass', { timeout: 60_000 });
    await expect(page.getByTestId('elim-unknown-pass-note')).toHaveAttribute('data-overall', 'pass');

    // One-click playback of 5 steps on story A (fresh playback state).
    await page.getByTestId('story-btn-story-reject-fix').click();
    await page.getByTestId('demo-play-btn').click();
    await expect(page.getByTestId('demo-play-done')).toBeVisible({ timeout: 90_000 });
    await expect(page.getByTestId('demo-step-indicator')).toHaveAttribute('data-step', '5');
    await expect(page.getByTestId('final-answer-text')).toBeVisible();
  });

  test('手动 JSON 论据包自证：通过样例、打回样例与直接编辑 JSON 触发结论未定打回', async ({ page }) => {
    await page.goto('/#selfcheck');
    await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });
    await page.getByTestId('manual-selfcheck-panel').scrollIntoViewIfNeeded();

    await page.getByTestId('manual-fill-pass').click();
    await page.getByTestId('manual-run-btn').click();
    await expect(page.getByTestId('manual-report-root')).toHaveAttribute('data-overall', 'pass', { timeout: 60_000 });
    await expect(page.getByTestId('manual-report-banner')).toHaveText('验证通过');

    await page.getByTestId('manual-json-input').fill('{');
    await expect(page.getByTestId('manual-report-banner')).toHaveCount(0);
    await page.getByTestId('manual-run-btn').click();
    await expect(page.getByTestId('manual-report-banner')).toHaveCount(0);
    await page.getByTestId('manual-fill-reject').click();
    await page.getByTestId('manual-run-btn').click();
    await expect(page.getByTestId('manual-report-root')).toHaveAttribute('data-overall', 'rejected', { timeout: 60_000 });
    await expect(page.getByTestId('manual-report-banner')).toHaveText('打回重写');

    // User directly edits JSON in the text area.
    await page.getByTestId('manual-fill-pass').click();
    const raw = await page.getByTestId('manual-json-input').inputValue();
    const obj = JSON.parse(raw);
    obj.conclusion = 'undetermined';
    obj.logic = { op: 'lit', value: 'undetermined' };
    await page.getByTestId('manual-json-input').fill(JSON.stringify(obj, null, 2));
    await page.getByTestId('manual-run-btn').click();
    await expect(page.getByTestId('manual-report-root')).toHaveAttribute('data-overall', 'rejected', { timeout: 60_000 });
  });

  test('法条与模型库：锁定原文展示、手动 WASM 试算、单句全语料核对通过与打回、非逐字不冒充原文', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });
    await page.getByTestId('nav-library').click();
    await expect(page.getByTestId('library-page')).toBeVisible();

    await page.getByTestId('lib-search').fill('art42GeneralTimeLimit');
    const item = page.locator('[data-testid="lib-model-item"][data-model-id$="DecisionAndTimeLimits.art42GeneralTimeLimit"]').first();
    await expect(item).toBeVisible({ timeout: 30_000 });
    await item.click();
    await expect(page.getByTestId('lib-model-id')).toContainText('art42GeneralTimeLimit');
    await expect(page.getByTestId('locked-article-text')).toContainText('二十日', { timeout: 30_000 });
    await expect(page.getByTestId('quote-verbatim-flag')).toHaveText('true');

    // Manual WASM parameter run.
    await page.getByTestId('param-input-0').fill('35');
    await page.getByTestId('param-input-1').selectOption('negated');
    await page.getByTestId('run-model-trial-btn').click();
    await expect(page.getByTestId('trial-result')).toHaveAttribute('data-status', 'ok', { timeout: 45_000 });
    await expect(page.getByTestId('trial-result')).toContainText('established');

    // Full-corpus single statute quote verification: pass then fail.
    await page.getByTestId('quote-fill-valid').click();
    await expect(page.getByTestId('quote-text-input')).not.toHaveValue('');
    await page.getByTestId('quote-check-btn').click();
    await expect(page.getByTestId('quote-check-result')).toHaveAttribute('data-status', 'pass', { timeout: 45_000 });
    await expect(page.getByTestId('quote-check-banner')).toHaveText('验证通过');
    await expect(page.getByTestId('quote-matched-text')).not.toBeEmpty();

    await page.getByTestId('quote-fill-invalid').click();
    await expect(page.getByTestId('quote-check-result')).toHaveCount(0);
    await page.getByTestId('quote-check-btn').click();
    await expect(page.getByTestId('quote-check-result')).toHaveAttribute('data-status', 'fail', { timeout: 45_000 });
    await expect(page.getByTestId('quote-check-banner')).toHaveText('打回重写');
    await expect(page.getByTestId('quote-expected-text')).not.toBeEmpty();

    // Unsupported catalog toggle behavior (honest labels when present; empty false-set when 100% supported).
    const fs = await import('node:fs');
    const path = await import('node:path');
    const catalog = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'qa-data/catalog.json'), 'utf8'));
    const hasUnsupported = (catalog.models || []).some((m: { supported?: boolean }) => m.supported === false);
    if (hasUnsupported) {
      await page.getByTestId('lib-include-unsupported').check();
      await page.getByTestId('lib-search').fill('');
      await expect(page.locator('[data-testid="lib-model-item"][data-supported="false"]').first()).toBeVisible({ timeout: 20_000 });
      const supportedCountAfterToggle = await page.locator('[data-testid="lib-model-item"][data-supported="true"]').count();
      expect(supportedCountAfterToggle).toBeGreaterThan(0);
    } else {
      await expect(page.getByTestId('lib-include-unsupported')).toBeChecked();
      await page.getByTestId('lib-include-unsupported').uncheck();
      await expect(page.locator('[data-testid="lib-model-item"][data-supported="false"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="lib-model-item"][data-supported="true"]').first()).toBeVisible({ timeout: 20_000 });
    }
  });
});

test('模型库：含 enum 枚举参数的可算模型可填枚举字符串并用原版 WASM 真算成功', async ({ page }) => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const manifestPath = path.join(process.cwd(), 'qa-data/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const candidates = (manifest.models || []).filter((m: { supported?: boolean; params?: Array<{ kind?: string; values?: string[] }> }) =>
    m.supported === true && Array.isArray(m.params) && m.params.length === 1 && m.params[0].kind === 'enum' && Array.isArray(m.params[0].values) && m.params[0].values.length > 0,
  );
  test.skip(candidates.length === 0, '当前产物尚无单参数 enum 模型');
  const target = candidates[0] as { id: string; params: Array<{ values: string[] }> };
  const enumValue = target.params[0].values[0];

  await page.goto('/');
  await page.getByTestId('nav-library').click();
  await page.getByTestId('lib-search').fill(target.id);
  const item = page.locator(`[data-testid="lib-model-item"][data-model-id="${target.id}"]`);
  await expect(item).toBeVisible({ timeout: 20_000 });
  await item.click();
  await expect(page.getByTestId('lib-model-id')).toHaveText(target.id);
  await expect(page.getByTestId('lib-supported-tag')).toHaveText('可现场真算');
  await expect(page.getByTestId('param-enum-hint-0')).toBeVisible();

  await page.getByTestId('param-input-0').selectOption(enumValue);
  await page.getByTestId('run-model-trial-btn').click();
  await expect(page.getByTestId('trial-result')).toHaveAttribute('data-status', 'ok', { timeout: 90_000 });
});

test('模型库：含 fn-expr JSON 公式参数的可算模型可在页面填入公式并用原版 WASM 真算成功', async ({ page }) => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const manifestPath = path.join(process.cwd(), 'qa-data/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const candidates = (manifest.models || []).filter((m: { supported?: boolean; params?: Array<{ kind?: string; ret?: { kind?: string } }>; result?: { kind?: string } }) =>
    m.supported === true && Array.isArray(m.params) && m.params.some((p) => p.kind === 'fn-expr' && p.ret && (p.ret.kind === 'tri' || p.ret.kind === 'int' || p.ret.kind === 'bool')),
  );
  test.skip(candidates.length === 0, '当前产物尚无 fn-expr 模型');
  const target = (candidates.find((m: { params?: Array<{ kind?: string }> }) => (m.params || []).length <= 3) || candidates[0]) as {
    id: string;
    params: Array<{ kind: string; ret?: { kind?: string; values?: string[] } }>;
  };

  await page.goto('/');
  await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });
  await page.getByTestId('nav-library').click();
  await page.getByTestId('lib-search').fill(target.id);
  const item = page.locator(`[data-testid="lib-model-item"][data-model-id="${target.id}"]`);
  await expect(item).toBeVisible({ timeout: 20_000 });
  await item.click();
  await expect(page.getByTestId('lib-model-id')).toHaveText(target.id);
  await expect(page.getByTestId('lib-supported-tag')).toHaveText('可现场真算');

  await page.getByTestId('fill-sample-args').click();
  for (let i = 0; i < target.params.length; i += 1) {
    const p = target.params[i] as { kind: string; ret?: { kind?: string; values?: string[] } };
    if (p.kind === 'fn-expr') {
      await expect(page.getByTestId(`param-funexpr-hint-${i}`)).toBeVisible();
      const rk = p.ret && p.ret.kind;
      const litVal = rk === 'tri' ? 'established' : rk === 'bool' ? true : 1;
      await page.getByTestId(`param-input-${i}-preset`).selectOption('custom');
      await page.getByTestId(`param-input-${i}-json`).fill(JSON.stringify({ op: 'lit', value: litVal }));
    }
  }
  await page.getByTestId('run-model-trial-btn').click();
  await expect(page.getByTestId('trial-result')).toHaveAttribute('data-status', 'ok', { timeout: 90_000 });
});

test('修复语料后主动重试，保留草稿并成功自证', async ({ page }) => {
  let broken = true;
  let reads = 0;
  await page.route('**/corpus-registry.json', route => {
    reads++;
    return broken ? route.fulfill({ status: 503, body: '' }) : route.continue();
  });
  await page.goto('/#selfcheck');
  const retry = page.getByTestId('retry-corpus');
  await expect(retry).toBeVisible();
  await expect(page.getByTestId('manual-run-btn')).toBeDisabled();
  const draft = page.getByTestId('manual-json-input');
  const value = await draft.inputValue() + '  ';
  await draft.fill(value);
  expect(reads).toBe(1);
  broken = false;
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(draft).toHaveValue(value);
  await page.getByTestId('manual-run-btn').click();
  await expect(page.getByTestId('manual-report-root')).toHaveAttribute('data-overall', 'pass');
  expect(reads).toBe(2);
});

test('手动报告逐条显示已核实来源，混入假摘录后打回并移除关键前提', async ({ page }) => {
  await page.goto('/#selfcheck');
  const field = page.getByTestId('manual-json-input');
  const report = page.getByTestId('manual-report-root');
  const request = JSON.parse(await field.inputValue());
  const excerpt = '复核表另行核定了三十五个工作日';
  request.caseMaterials.push({ id: 'second-record', text: excerpt + '。' });
  request.claims[0].evidence.push({ argIndex: 0, excerpt });
  await field.fill(JSON.stringify(request));
  await page.getByTestId('manual-run-btn').click();
  await expect(report).toHaveAttribute('data-overall', 'pass');
  await page.getByTestId('manual-report-tab-cards').click();
  await expect(report.getByTestId('keyfact-critical').filter({ hasText: 'second-record' })).toContainText(excerpt);
  request.claims[0].evidence.push({ argIndex: 0, excerpt: '此份卷宗从未提及这条记录' });
  await field.fill(JSON.stringify(request));
  await page.getByTestId('manual-run-btn').click();
  await expect(report).toHaveAttribute('data-overall', 'rejected');
  await page.getByTestId('manual-report-tab-cards').click();
  await expect(report).toContainText('evidence[3]');
  await expect(report.getByTestId('keyfact-critical')).toHaveCount(0);
});

test('中文法条号和结构化条号矛盾时显示提交值、原文定位与修正字段', async ({ page }) => {
  await page.goto('/#selfcheck');
  const field = page.getByTestId('manual-json-input');
  const request = JSON.parse(await field.inputValue());
  request.quotes[0].article = '42';
  request.quotes[0].citation = '《行政许可法》第四十三条';
  await field.fill(JSON.stringify(request));
  await page.getByTestId('manual-run-btn').click();
  const report = page.getByTestId('manual-report-root');
  await expect(report).toHaveAttribute('data-overall', 'rejected');
  await page.getByTestId('manual-report-tab-cards').click();
  const failed = report.locator('[data-code="quote-verbatim"][data-ok="false"]');
  await expect(failed).toContainText('citation.article');
  await expect(failed).toContainText('填写“43”');
  await expect(failed).toContainText('定位为“42”');
});

test('未手交 quotes 时展示可展开的自动主条原文和模型', async ({ page }) => {
  await page.goto('/#selfcheck');
  const field = page.getByTestId('manual-json-input');
  const request = JSON.parse(await field.inputValue());
  delete request.quotes;
  await field.fill(JSON.stringify(request));
  await page.getByTestId('manual-run-btn').click();
  const report = page.getByTestId('manual-report-root');
  await expect(report).toHaveAttribute('data-overall', 'pass', { timeout: 30_000 });
  await page.getByTestId('manual-report-tab-cards').click();
  const card = report.locator('[data-code="quote-verbatim"]');
  await expect(card).toContainText(request.claims[0].modelId);
  await card.getByTestId('sc-source').locator('summary').click();
  await expect(card.locator('pre')).toContainText('二十日');
  await expect(card).toContainText('SHA-256');
});

test('正式自证显示使结论脱离模型的常量位置', async ({ page }) => {
  await page.goto('/#selfcheck');
  const field = page.getByTestId('manual-json-input');
  const request = JSON.parse(await field.inputValue());
  request.logic = { op: 'or', args: [request.logic, { op: 'lit', value: true }] };
  await field.fill(JSON.stringify(request));
  await page.getByTestId('manual-run-btn').click();
  const report = page.getByTestId('manual-report-root');
  await expect(report).toHaveAttribute('data-overall', 'rejected', { timeout: 30_000 });
  await page.getByTestId('manual-report-tab-cards').click();
  const validity = report.locator('[data-code="logic-validity"][data-ok="false"]');
  await expect(validity).toContainText('逻辑有效性检查');
  await expect(validity).toContainText('logic.args[1]');
  await expect(report.locator('[data-code="model-truth"]')).toHaveAttribute('data-ok', 'true');
});
