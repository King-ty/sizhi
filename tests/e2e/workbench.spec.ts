import { test, expect } from '@playwright/test';
import fs from 'node:fs';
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

test.describe('rule-sandbox 纯静态 Web 工作台', () => {
  test('WASM 引擎就绪、任意新数值现场直调与原生结果一致、抽样向量 100% 对拍一致', async ({ page }) => {
    const resp = await page.request.get('/api/collision');
    expect(resp.status()).toBe(404);
    await page.goto('/');
    await page.getByTestId('engine-select').selectOption('wasm');
    await expect(page.getByTestId('active-engine')).toHaveText('wasm', { timeout: 45_000 });

    const vectors: VectorItem[] = await page.evaluate(async () => {
      const r = await fetch('model-data/verification-vectors.json');
      return r.json();
    });
    expect(vectors.length).toBeGreaterThan(10);

    const parityResult = await page.evaluate(async (vecs: VectorItem[]) => {
      const api = (window as unknown as {
        __RS_BRIDGE__: {
          runWasm: (id: string, args: unknown[]) => Promise<{ status: string; result?: unknown }>;
          runPrecompute: (id: string, args: unknown[]) => Promise<{ status: string; result?: unknown }>;
        };
      }).__RS_BRIDGE__;
      let compared = 0;
      let mismatches = 0;
      for (const v of vecs) {
        const r = await api.runWasm(v.modelId, v.args);
        compared += 1;
        if (r.status !== 'ok' || JSON.stringify(r.result) !== JSON.stringify(v.result)) mismatches += 1;
      }
      // Find a numeric vector NOT in precomputed table and verify WASM still computes native value.
      let outsideTableChecked = 0;
      let outsideTableMatches = 0;
      for (const v of vecs) {
        const pre = await api.runPrecompute(v.modelId, v.args);
        if (pre.status === 'not-in-precompute') {
          const w = await api.runWasm(v.modelId, v.args);
          outsideTableChecked += 1;
          if (w.status === 'ok' && JSON.stringify(w.result) === JSON.stringify(v.result)) outsideTableMatches += 1;
        }
      }
      return { compared, mismatches, outsideTableChecked, outsideTableMatches };
    }, vectors);

    expect(parityResult.compared).toBeGreaterThan(10);
    expect(parityResult.mismatches).toBe(0);
    expect(parityResult.outsideTableChecked).toBeGreaterThan(0);
    expect(parityResult.outsideTableMatches).toBe(parityResult.outsideTableChecked);
  });

  test('Z3 Worker WASM 帮出题并经 WasmRunner 直调上游模型完成真实对撞', async ({ page }) => {
    await page.goto('#workbench');
    await page.getByTestId('engine-select').selectOption('wasm');
    await expect(page.getByTestId('active-engine')).toHaveText('wasm', { timeout: 45_000 });

    // Ensure we are on a model with numeric or tri parameters (workbench already auto-selects a model).
    await expect(page.getByTestId('workbench-model-quote')).not.toBeEmpty();
    await page.getByTestId('run-mode').selectOption('z3');
    await page.getByTestId('z3-target').selectOption('draft-yes');
    await page.getByTestId('run-check-btn').click();
    await expect(page.getByTestId('z3-status')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('results-section')).toHaveAttribute('data-z3-used', 'true');
    await expect(page.getByTestId('results-section')).toHaveAttribute('data-engine', 'wasm');
    expect(Number(await page.getByTestId('tested-count').innerText())).toBeGreaterThan(0);
    const evidence = await page.getByTestId('evidence-level').innerText();
    expect(evidence.length).toBeGreaterThan(0);

    // Manual parameter direct call on WASM engine with a fresh numeric value.
    await page.getByTestId('workbench-model-select').selectOption('CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit');
    await expect(page.getByTestId('workbench-model-quote')).not.toBeEmpty();
    await page.getByTestId('manual-args-input').fill('[654321, "established"]');
    await page.getByTestId('manual-run-btn').click();
    await expect(page.getByTestId('manual-result')).not.toBeEmpty();
    await expect(page.getByTestId('manual-error')).toHaveCount(0);
  });

  test('完整用户流程：搜索模型→引文核对→草案对撞→报告下载→草稿持久化→JSON 备份导入导出', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('model-search').fill('行政许可法');
    await expect(page.getByTestId('model-item').first()).toBeVisible();
    await page.getByTestId('model-item').first().click();
    await expect(page.getByTestId('model-quote')).not.toBeEmpty();
    await expect(page.getByTestId('model-quote-status')).toContainText('已逐字核对');
    await page.getByTestId('use-model-btn').click();

    await expect(page.getByTestId('workbench-page')).toBeVisible();
    await expect(page.getByTestId('workbench-model-quote')).not.toBeEmpty();
    await expect(page.getByTestId('mapping-row').first()).toBeVisible();

    // Interact with mapping/result-extract control and run sample-mode collision once.
    await page.getByTestId('result-extract').selectOption('index:0');
    await page.getByTestId('result-extract').selectOption('direct');
    await page.getByTestId('run-mode').selectOption('sample');
    await page.getByTestId('run-check-btn').click();
    await expect(page.getByTestId('run-check-btn')).toBeEnabled({ timeout: 60_000 });
    expect(Number(await page.getByTestId('tested-count').innerText())).toBeGreaterThan(0);

    // Find an exhaustive model where conflicts occur (flip then if needed).
    const models = await page.evaluate(async () => {
      const api = (window as unknown as { __RS_BRIDGE__: { listModels: () => Promise<{ id: string; precomputeMode: string }[]> } }).__RS_BRIDGE__;
      return api.listModels();
    });
    const exIds = models.filter((m) => m.precomputeMode === 'exhaustive').map((m) => m.id);
    expect(exIds.length).toBeGreaterThan(0);

    let foundConflict = false;
    for (const mid of exIds.slice(0, 12)) {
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
    await expect(page.getByTestId('card-quote').first()).not.toBeEmpty();

    await page.getByTestId('nav-report').click();
    await expect(page.getByTestId('report-evidence-level')).not.toBeEmpty();
    await expect(page.getByTestId('report-commit')).not.toBeEmpty();
    await expect(page.getByTestId('report-sha256')).not.toBeEmpty();
    const mdText = await page.getByTestId('report-md-text').inputValue();
    expect(mdText).toContain('对撞报告');
    expect(mdText).toContain('SHA-256');

    const dl1Promise = page.waitForEvent('download');
    await page.getByTestId('download-md-btn').click();
    const dl1 = await dl1Promise;
    expect(dl1.suggestedFilename().endsWith('.md')).toBe(true);
    const dl1Path = await dl1.path();
    const downloadedMd = fs.readFileSync(dl1Path!, 'utf8');
    expect(downloadedMd).toContain('证据等级');

    const dl2Promise = page.waitForEvent('download');
    await page.getByTestId('download-json-btn').click();
    const dl2 = await dl2Promise;
    const jsonObj = JSON.parse(fs.readFileSync((await dl2.path())!, 'utf8'));
    expect(jsonObj.format).toBe('rule-sandbox-report');

    // Draft persistence across reload.
    await page.getByTestId('nav-workbench').click();
    await page.getByTestId('rule-title-input').fill('对撞持久化标题-7788');
    await page.reload();
    await page.getByTestId('nav-workbench').click();
    await expect(page.getByTestId('rule-title-input')).toHaveValue('对撞持久化标题-7788');

    // Backup export/import roundtrip via JSON text and via download event.
    const backupText = await page.getByTestId('backup-json-text').inputValue();
    const parsed = JSON.parse(backupText);
    expect(parsed.format).toBe('rule-sandbox');
    expect(parsed.rule.title).toBe('对撞持久化标题-7788');

    parsed.rule.title = '从备份恢复-9991';
    await page.getByTestId('import-json-text').fill(JSON.stringify(parsed));
    await page.getByTestId('apply-import-btn').click();
    await expect(page.getByTestId('import-success')).toBeVisible();
    await expect(page.getByTestId('rule-title-input')).toHaveValue('从备份恢复-9991');

    // Invalid backup rejected with error.
    await page.getByTestId('import-json-text').fill('{"format":"bad"}');
    await page.getByTestId('apply-import-btn').click();
    await expect(page.getByTestId('import-error')).toBeVisible();

    // Download backup file and import via file input.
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
      await page.getByTestId('nav-models').click();
      await expect(page.getByTestId('model-item').first()).toBeVisible();
      await page.getByTestId('engine-select').selectOption('wasm');
      await expect(page.getByTestId('active-engine')).toHaveText('wasm', { timeout: 45_000 });
      await page.getByTestId('nav-workbench').click();
      await expect(page.getByTestId('workbench-model-quote')).not.toBeEmpty();
    } finally {
      await srv.close();
    }
  });
});
