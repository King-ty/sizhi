import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { createPlainStaticServer } from '../../scripts/serve-dist.mjs';

interface VectorItem {
  modelId: string;
  args: unknown[];
  result: unknown;
}

async function startPlainStaticServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createPlainStaticServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
      setTimeout(resolve, 500).unref();
    }),
  };
}

test.describe('司直草案对撞与模型库工作台（纯静态无后端）', () => {
  test('WASM 引擎就绪、抽样向量浏览器内 100% 对拍一致、表外新数值现场真算', async ({ page }) => {
    const resp = await page.request.get('/api/collision');
    expect(resp.status()).toBe(404);
    await page.goto('/');
    await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });

    const vecs: VectorItem[] = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'qa-data/verification-vectors.json'), 'utf8'));
    const stride = Math.max(1, Math.floor(vecs.length / 800));
    const sampled = vecs.filter((_, i) => i % stride === 0).slice(0, 800);
    const parity = await page.evaluate(async (sampled: VectorItem[]) => {
      const api = (window as unknown as {
        __RS_BRIDGE__: {
          runWasm: (id: string, args: unknown[]) => Promise<{ status: string; result?: unknown }>;
        };
      }).__RS_BRIDGE__;
      let mismatches = 0;
      for (const v of sampled) {
        const out = await api.runWasm(v.modelId, v.args);
        if (out.status !== 'ok' || JSON.stringify(out.result) !== JSON.stringify(v.result)) mismatches += 1;
      }
      const m42 = 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit';
      const r15 = await api.runWasm(m42, [15, 'negated']);
      const rFresh = await api.runWasm(m42, [654321, 'negated']);
      return { compared: sampled.length, mismatches, r15, rFresh };
    }, sampled);

    expect(parity.compared).toBeGreaterThan(100);
    await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'ready');
    expect(parity.mismatches).toBe(0);
    expect(parity.r15.status).toBe('ok');
    expect(parity.r15.result).toBe('negated');
    expect(parity.rFresh.status).toBe('ok');
    expect(parity.rFresh.result).toBe('established');
  });

  test('Z3 Worker WASM 帮出题并经 WASM 直调上游模型完成真实对撞', async ({ page }) => {
    await page.goto('/#workbench');
    await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });
    await expect(page.getByTestId('workbench-page')).toBeVisible();

    const m42 = 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit';
    await page.getByTestId('workbench-model-select').selectOption(m42);
    await expect(page.getByTestId('workbench-model-quote')).not.toBeEmpty();
    await page.getByTestId('run-mode').selectOption('z3');
    await page.getByTestId('z3-target').selectOption('draft-yes');
    await page.getByTestId('run-check-btn').click();
    await expect(page.getByTestId('z3-status')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('results-section')).toHaveAttribute('data-z3-used', 'true', { timeout: 60_000 });
    await expect(page.getByTestId('results-section')).toHaveAttribute('data-engine', 'wasm');
    expect(Number(await page.getByTestId('tested-count').innerText())).toBeGreaterThan(0);

    await page.getByTestId('manual-args-input').fill('[654321, "established"]');
    await page.getByTestId('manual-run-btn').click();
    await expect(page.getByTestId('manual-result')).not.toBeEmpty();
    await expect(page.getByTestId('manual-error')).toHaveCount(0);
  });

  test('完整流程：模型库检索→锁定原文→对撞找冲突→报告下载→草稿持久化→备份导入导出', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });
    await page.getByTestId('nav-library').click();
    await page.getByTestId('lib-search').fill('art41NationalEffect');
    const item = page.locator('[data-testid="lib-model-item"][data-model-id$="art41NationalEffect"]').first();
    await expect(item).toBeVisible({ timeout: 30_000 });
    await item.click();
    await expect(page.getByTestId('locked-article-text')).not.toBeEmpty({ timeout: 30_000 });
    await expect(page.getByTestId('quote-verbatim-flag')).toHaveText('true');
    await page.getByTestId('use-model-btn').click();

    await expect(page.getByTestId('workbench-page')).toBeVisible();
    await expect(page.getByTestId('workbench-model-quote')).not.toBeEmpty();
    await expect(page.getByTestId('mapping-row').first()).toBeVisible();

    await page.getByTestId('run-mode').selectOption('sample');
    await page.getByTestId('run-check-btn').click();
    await expect(page.getByTestId('run-check-btn')).toBeEnabled({ timeout: 60_000 });
    expect(Number(await page.getByTestId('tested-count').innerText())).toBeGreaterThan(0);

    const manifestQa = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'qa-data/manifest.json'), 'utf8')) as { models: Array<{ id: string; precomputeMode?: string; paramCount: number; result: { kind: string } }> };
    const exIds = manifestQa.models.filter((m) => m.precomputeMode === 'exhaustive' && m.result.kind === 'tri' && m.paramCount > 0).map((m) => m.id);
    expect(exIds.length).toBeGreaterThan(0);

    let foundConflict = false;
    for (const mid of exIds.slice(0, 15)) {
      await page.getByTestId('workbench-model-select').selectOption(mid);
      await expect(page.getByTestId('workbench-model-quote')).not.toBeEmpty();
      await page.getByTestId('run-mode').selectOption('exhaustive');
      await page.getByTestId('conflict-mode').selectOption('both-opposite');
      await page.getByTestId('run-check-btn').click();
      await expect(page.getByTestId('run-check-btn')).toBeEnabled({ timeout: 60_000 });
      const cc = Number(await page.getByTestId('conflict-count').innerText());
      if (cc === 0) {
        await page.getByTestId('toggle-then-btn').click();
        await page.getByTestId('run-check-btn').click();
        await expect(page.getByTestId('run-check-btn')).toBeEnabled({ timeout: 60_000 });
      }
      const cc2 = Number(await page.getByTestId('conflict-count').innerText());
      if (cc2 > 0) {
        foundConflict = true;
        break;
      }
    }
    expect(foundConflict).toBe(true);
    await expect(page.getByTestId('evidence-level')).toContainText('反例已确认');
    await expect(page.getByTestId('conflict-card').first()).toBeVisible();

    // Report is embedded in the workbench tab (no extra nav tab).
    await page.getByTestId('report-evidence-level').scrollIntoViewIfNeeded();
    await expect(page.getByTestId('report-evidence-level')).not.toBeEmpty();
    await expect(page.getByTestId('report-commit')).not.toBeEmpty();
    const mdText = await page.getByTestId('report-md-text').inputValue();
    expect(mdText).toContain('对撞报告');

    const dl1Promise = page.waitForEvent('download');
    await page.getByTestId('download-md-btn').click();
    const dl1 = await dl1Promise;
    expect(dl1.suggestedFilename().endsWith('.md')).toBe(true);
    const downloadedMd = fs.readFileSync((await dl1.path())!, 'utf8');
    expect(downloadedMd).toContain('证据等级');

    const dl2Promise = page.waitForEvent('download');
    await page.getByTestId('download-json-btn').click();
    const dl2 = await dl2Promise;
    const jsonObj = JSON.parse(fs.readFileSync((await dl2.path())!, 'utf8'));
    expect(jsonObj.format).toBe('rule-sandbox-report');
    await page.getByTestId('toggle-then-btn').click();
    await expect(page.getByTestId('download-json-btn')).toHaveCount(0);
    await expect(page.getByTestId('download-md-btn')).toHaveCount(0);
    await expect(page.getByTestId('report-md-text')).toHaveCount(0);
    await expect(page.getByTestId('conflict-card')).toHaveCount(0);

    // Draft persistence across reload.
    await page.getByTestId('rule-title-input').fill('对撞持久化标题-7788');
    await page.reload();
    await expect(page.getByTestId('nav-workbench')).toBeVisible();
    await expect(page.getByTestId('rule-title-input')).toHaveValue('对撞持久化标题-7788', { timeout: 30_000 });

    const backupText = await page.getByTestId('backup-json-text').inputValue();
    const parsed = JSON.parse(backupText);
    expect(parsed.rule.title).toBe('对撞持久化标题-7788');

    parsed.rule.title = '从备份恢复-9991';
    await page.getByTestId('import-json-text').fill(JSON.stringify(parsed));
    await page.getByTestId('apply-import-btn').click();
    await expect(page.getByTestId('import-success')).toBeVisible();
    await expect(page.getByTestId('rule-title-input')).toHaveValue('从备份恢复-9991');

    await page.getByTestId('import-json-text').fill('{"format":"bad"}');
    await page.getByTestId('apply-import-btn').click();
    await expect(page.getByTestId('import-error')).toBeVisible();

    const bkpDlPromise = page.waitForEvent('download');
    await page.getByTestId('export-backup-btn').click();
    const bkpDl = await bkpDlPromise;
    expect(bkpDl.suggestedFilename().endsWith('.json')).toBe(true);

    const restoredPayload = JSON.stringify({ ...parsed, rule: { ...parsed.rule, title: '文件导入标题-555' } });
    await page.getByTestId('import-file-input').setInputFiles({
      name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(restoredPayload),
    });
    await expect(page.getByTestId('rule-title-input')).toHaveValue('文件导入标题-555');
  });

  test('无后端 API 的普通静态 HTTP 服务器直接托管 dist-web 也工作正常', async ({ page }) => {
    const srv = await startPlainStaticServer();
    try {
      await page.goto(srv.url);
      await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });
      await page.getByTestId('nav-library').click();
      await expect(page.getByTestId('lib-model-item').first()).toBeVisible();
      await page.getByTestId('nav-workbench').click();
      await expect(page.getByTestId('workbench-model-quote')).not.toBeEmpty();
    } finally {
      await srv.close();
    }
  });
});

test('列表选择位置、数值变量、单位和方向。越界失败不宣称已穷举', async ({ page }) => {
  await page.goto('/#workbench');
  await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });
  await page.getByTestId('workbench-model-select').selectOption('CnLaw.Semantics.Administrative.ActiveOfficers.Service.direct3');
  await expect(page.getByTestId('mapping-issue')).toBeVisible();
  const run = page.getByTestId('run-check-btn');
  await expect(run).toBeDisabled();
  await page.getByTestId('add-int-var-btn').click();
  const row = page.getByTestId('draft-var-row').last();
  await row.locator('input').first().fill('实际年龄');
  await row.locator('select').selectOption('year');
  await page.getByTestId('result-extract').selectOption('0');
  await page.getByTestId('result-list-index').fill('1');
  await expect(page.getByTestId('result-expression')).toContainText('实际年龄 <= 返回值[1][1]（年）');
  await page.getByLabel('返回项单位').selectOption('day');
  await expect(run).toBeDisabled();
  await page.getByLabel('返回项单位').selectOption('year');
  await page.getByTestId('run-mode').selectOption('sample');
  await run.click();
  await expect(page.getByTestId('report-page')).toBeVisible({ timeout: 30_000 });
  const report = JSON.parse(await page.getByTestId('report-json-text').inputValue());
  expect(report.conversion.path).toEqual([1, 1]);
  expect(report.conflictCount).toBeGreaterThan(0);
  await page.getByTestId('result-list-index').fill('5');
  await run.click();
  await expect(page.getByTestId('evidence-level')).toHaveAttribute('data-level', 'no-valid-comparison');
  await expect(page.getByTestId('comparison-counts')).toContainText('有效比较 0 组');
  await expect(page.getByTestId('report-evidence-level')).toContainText('没有有效比较');
});

test('工作台计划 20,000 组，在 0、3、22 次真实返回时取消，导出与页面一致', async ({ page }) => {
  await page.goto('/#workbench');
  await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });
  await page.getByTestId('workbench-model-select').selectOption('CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit');
  await expect(page.getByTestId('run-check-btn')).toBeEnabled();
  for (let i = 0; i < 8; i++) await page.getByTestId('add-tri-var-btn').click();
  for (const at of [0, 3, 22]) {
    // Observe the existing WASM JSON response without substituting a model result or requiring a debug hook.
    await page.evaluate(at => {
      const run = document.querySelector<HTMLButtonElement>('[data-testid="run-check-btn"]')!;
      const cancel = document.querySelector<HTMLButtonElement>('[data-testid="cancel-check-btn"]')!;
      let done = 0;
      const parse = JSON.parse;
      if (at) JSON.parse = (...args: Parameters<typeof JSON.parse>) => {
        const v = parse(...args);
        if (v?.ok === true && typeof v.result === 'string' && ++done === at) {
          JSON.parse = parse;
          cancel.click();
        }
        return v;
      };
      run.click();
      if (!at) queueMicrotask(() => cancel.click());
    }, at);
    const line = `计划 20000 组，开始 ${at} 组，完成 ${at} 组，未执行 ${20000 - at} 组。`;
    await expect(page.getByTestId('run-counts')).toHaveText(line);
    await expect(page.getByTestId('report-counts')).toHaveText(line);
    await expect(page.getByTestId('report-page')).toContainText('已取消，分析未完成');
    const md = await page.getByTestId('report-md-text').inputValue();
    expect(md).toContain(line);
    expect(md).toContain('已取消，分析未完成');
    const file = page.waitForEvent('download');
    await page.getByTestId('download-json-btn').click();
    const report = JSON.parse(fs.readFileSync(await (await file).path(), 'utf8'));
    expect(report).toMatchObject({ plannedCount: 20000, completedCount: at, testedCount: at, cancelled: true, exhaustive: false });
    expect(report.cases.length).toBe(report.conflictCount);
    if (report.conflictCount) expect(md).toContain('反例 1');
  }
});

test('Z3 加载期间取消仍可导出，下一次使用新 Worker', async ({ page }) => {
  await page.goto('/#workbench');
  await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });
  await page.getByTestId('workbench-model-select').selectOption('CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit');
  await page.getByTestId('run-mode').selectOption('z3');
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const loading = page.waitForRequest('**/wasm-z3/**');
  await page.route('**/wasm-z3/**', async route => { await hold; await route.abort().catch(() => {}); }, { times: 1 });
  try {
    await page.getByTestId('run-check-btn').click();
    await loading;
    await page.getByTestId('cancel-check-btn').click();
  } finally { release(); }
  await expect(page.getByTestId('report-page')).toContainText('已取消，分析未完成');
  expect(JSON.parse(await page.getByTestId('report-json-text').inputValue())).toMatchObject({ completedCount: 0, cancelled: true });
  await page.unroute('**/wasm-z3/**');
  await page.getByTestId('run-check-btn').click();
  await expect(page.getByTestId('z3-status')).toBeVisible({ timeout: 60_000 });
});

test('行政许可第 41 条，对照只取第一条件的草案。方向、确定性、严格等价与 Z3 一致', async ({ page }) => {
  await page.goto('/#workbench');
  await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });
  await page.getByTestId('workbench-model-select').selectOption('CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art41NationalEffect');
  await page.getByTestId('add-when-btn').click();
  await expect(page.getByTestId('when-trivar-0')).toHaveValue('x1');
  for (const [mode, conflicts, useSolver] of [
    ['both-opposite', 1, false], ['draft-no-model-yes', 0, false], ['strict-equivalence', 3, false], ['strict-equivalence', 3, true],
  ] as const) {
    if (useSolver) {
      await page.getByTestId('run-mode').selectOption('z3');
      await expect(page.getByTestId('z3-target')).toHaveValue('draft-any');
    }
    await page.getByTestId('conflict-mode').selectOption(mode);
    await expect(page.getByTestId('report-json-text')).toHaveCount(0);
    await page.getByTestId('run-check-btn').click();
    await expect(page.getByTestId('conflict-count')).toHaveText(String(conflicts), { timeout: 60_000 });
    await expect(page.getByTestId('tested-count')).toHaveText('9');
    await expect(page.getByTestId('comparison-mode')).toContainText('相反 1 组，草案更确定 1 组，草案更不确定 1 组，相同 6 组');
    const r = JSON.parse(await page.getByTestId('report-json-text').inputValue());
    expect(r).toMatchObject({ conflictMode: mode, differenceCount: 3, oppositeCount: 1, conflictCount: conflicts, exhaustive: !useSolver });
    const md = await page.getByTestId('report-md-text').inputValue();
    expect(md).toContain(await page.getByTestId('report-comparison').innerText());
    if (conflicts === 1) {
      await page.getByTestId('other-differences').locator('summary').click();
      await expect(page.getByTestId('other-differences')).toContainText('草案更不确定');
      await expect(page.getByTestId('other-differences')).toContainText('undetermined');
    }
  }
});
