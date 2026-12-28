import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startSizhiServe } from '../../cli/serve.mjs';

const ART42 = 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit';

test.describe('sizhi serve 本地服务模式端到端（无跳过）', () => {
  test('serve 页面中文表单试算与自证成功、token 401、HTTP API 与官方 Streamable HTTP MCP 客户端全通', async ({ page }) => {
    const handle = await startSizhiServe({ port: 0, host: '127.0.0.1', root: process.cwd() });
    const authHeaders = { Authorization: `Bearer ${handle.token}` };
    try {
      expect((await fetch(`${handle.url}/api/models`)).status).toBe(401);
      expect((await fetch(`${handle.url}/mcp`, { method: 'POST' })).status).toBe(401);

      const apiRun = await (await fetch(`${handle.url}/api/run`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId: ART42, args: [35, 'negated'] }),
      })).json();
      expect(apiRun.status).toBe('ok');
      expect(apiRun.result).toBe('established');

      await page.goto(`${handle.url}/?token=${handle.token}`);
      await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'idle', { timeout: 60_000 });

      await page.getByTestId('nav-library').click();
      await page.getByTestId('lib-search').fill('art42GeneralTimeLimit');
      await page.locator('[data-testid="lib-model-item"][data-model-id$="art42GeneralTimeLimit"]').first().click();
      await page.getByTestId('param-input-0').fill('35');
      await page.getByTestId('param-input-1').selectOption('negated');
      await page.getByTestId('run-model-trial-btn').click();
      await expect(page.getByTestId('trial-result')).toHaveAttribute('data-status', 'ok', { timeout: 60_000 });
      await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'ready');
      await expect(page.getByTestId('trial-result')).toContainText('established');

      await page.getByTestId('nav-selfcheck').click();
      await page.getByTestId('manual-fill-pass').click();
      await page.getByTestId('manual-run-btn').click();
      await expect(page.getByTestId('manual-report-banner')).toContainText('验证通过', { timeout: 60_000 });

      await page.getByTestId('manual-fill-reject').click();
      await page.getByTestId('manual-run-btn').click();
      await expect(page.getByTestId('manual-report-banner')).toContainText('打回重写', { timeout: 60_000 });
      await expect(page.getByTestId('manual-report-root')).toHaveAttribute('data-overall', 'rejected');

      await page.getByTestId('nav-builder').click();
      await expect(page.getByTestId('builder-root-summary')).toHaveAttribute('data-lean-value', 'established', { timeout: 60_000 });

      const passExample = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'skills/legal-verifier/examples/selfcheck.example.json'), 'utf8'));
      const rejExample = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'skills/legal-verifier/examples/selfcheck.reject.example.json'), 'utf8'));

      const transport = new StreamableHTTPClientTransport(new URL(`${handle.url}/mcp`), { requestInit: { headers: authHeaders } });
      const client = new Client({ name: 'serve-e2e-client', version: '1.0.0' });
      await client.connect(transport);
      try {
        const tools = await client.listTools();
        expect(tools.tools.map((t) => t.name)).toContain('legal_selfcheck');
        expect(tools.tools.map((t) => t.name)).toContain('legal_search');
        expect(tools.tools.map((t) => t.name)).toContain('legal_check_gaps');

        const passRes = await client.callTool({ name: 'legal_selfcheck', arguments: { request: passExample } });
        expect(passRes.isError).not.toBe(true);
        const passContent = (passRes.content ?? []) as Array<{ type: string; text?: string }>;
        expect(JSON.parse(passContent[0].text || '{}').overall).toBe('pass');

        const rejRes = await client.callTool({ name: 'legal_selfcheck', arguments: { request: rejExample } });
        expect(rejRes.isError).not.toBe(true);
        const rejContent = (rejRes.content ?? []) as Array<{ type: string; text?: string }>;
        expect(JSON.parse(rejContent[0].text || '{}').overall).toBe('rejected');
      } finally {
        await client.close();
      }
    } finally {
      await handle.close();
    }
  });
});
