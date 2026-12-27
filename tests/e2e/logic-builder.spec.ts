import { test, expect } from '@playwright/test';

test.describe('可视化逻辑搭建器（真实 WASM 模型 + Lean evalLogic，无跳过）', () => {
  test('预置 1：Lean 角标与总结论、常量开关/模型参数翻转、Markdown 导出、防环与导入校验', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('wasm-status')).toHaveAttribute('data-status', 'ready', { timeout: 60_000 });
    await page.getByTestId('nav-builder').click();
    await expect(page.getByTestId('builder-page')).toBeVisible();

    // 默认加载预置 1：初始由 Lean 算得 established
    await expect(page.getByTestId('builder-root-summary')).toHaveAttribute('data-lean-value', 'established', { timeout: 60_000 });
    await expect(page.getByTestId('builder-badge-op-and')).toHaveAttribute('data-lean-value', 'established');
    await expect(page.getByTestId('builder-badge-m-pub')).toHaveAttribute('data-lean-value', 'established');

    // 改常量开关为不成立 -> Lean 重算翻转为 negated
    await page.getByTestId('builder-const-c-confirm').selectOption('negated');
    await expect(page.getByTestId('builder-root-summary')).toHaveAttribute('data-lean-value', 'negated', { timeout: 30_000 });
    await expect(page.getByTestId('builder-badge-op-and')).toHaveAttribute('data-lean-value', 'negated');
    await expect(page.getByTestId('builder-root-value')).toContainText('negated');

    // 重新加载预置 1，再改模型参数（publicationBar p0 从 negated 改 established 使模型实算变 negated）-> 根结论翻转
    await page.getByTestId('builder-load-preset-0').click();
    await expect(page.getByTestId('builder-root-summary')).toHaveAttribute('data-lean-value', 'established', { timeout: 30_000 });
    await page.getByTestId('builder-param-m-pub-0').selectOption('established');
    await expect(page.getByTestId('builder-model-out-m-pub')).toContainText('negated', { timeout: 30_000 });
    await expect(page.getByTestId('builder-root-summary')).toHaveAttribute('data-lean-value', 'negated', { timeout: 30_000 });

    // 导出 Markdown 组合审阅单与 logic AST JSON
    await page.getByTestId('builder-export-review-md').click();
    const md = await page.getByTestId('builder-review-md').inputValue();
    expect(md).toContain('publicationBar');
    expect(md).toContain('evalLogic');
    expect(md).toContain('不冒充论据包自证');
    expect(md).toContain('negated');

    const astRaw = await page.getByTestId('builder-logic-json-text').inputValue();
    const ast = JSON.parse(astRaw) as { op: string; args?: Array<{ op: string }> };
    expect(ast.op).toBe('and');
    expect(Array.isArray(ast.args) && ast.args.length >= 1).toBe(true);

    // 自连成环拒绝
    await page.getByTestId('builder-connect-from').selectOption('op-and');
    await page.getByTestId('builder-connect-to').selectOption('op-and');
    await page.getByTestId('builder-connect-btn').click();
    await expect(page.getByTestId('builder-connect-error')).toBeVisible();
    await expect(page.getByTestId('builder-connect-error')).toContainText('自身');

    // 两节点回路拒绝：新增 NOT 节点，op-and -> not 连线成功，not -> op-and 必须报回路拒绝
    const beforeCount = await page.locator('[data-testid="builder-canvas"] [data-node-kind]').count();
    await page.getByTestId('builder-add-op-not').click();
    await expect(page.locator('[data-testid="builder-canvas"] [data-node-kind]')).toHaveCount(beforeCount + 1);
    const preview = JSON.parse(await page.getByTestId('builder-graph-json-preview').inputValue()) as { nodes: Array<{ id: string; kind: string }> };
    const notNode = preview.nodes.find((n) => n.kind === 'logic' && n.id.startsWith('op-not'))!;
    expect(notNode).toBeTruthy();

    await page.getByTestId('builder-connect-from').selectOption('op-and');
    await page.getByTestId('builder-connect-to').selectOption(notNode.id);
    await page.getByTestId('builder-connect-btn').click();
    await expect(page.getByTestId('builder-connect-error')).toHaveCount(0);

    await page.getByTestId('builder-connect-from').selectOption(notNode.id);
    await page.getByTestId('builder-connect-to').selectOption('op-and');
    await page.getByTestId('builder-connect-btn').click();
    await expect(page.getByTestId('builder-connect-error')).toBeVisible();
    await expect(page.getByTestId('builder-connect-error')).toContainText(/回路|环/);

    // 目标为常量/模型节点连线拒绝
    await page.getByTestId('builder-connect-from').selectOption('op-and');
    await page.getByTestId('builder-connect-to').selectOption('c-confirm');
    await page.getByTestId('builder-connect-btn').click();
    await expect(page.getByTestId('builder-connect-error')).toContainText('逻辑节点');

    // 画布导出 JSON roundtrip 导入成功；坏 version 拒绝
    const goodJson = await page.getByTestId('builder-graph-json-preview').inputValue();
    await page.getByTestId('builder-import-json').fill(goodJson);
    await page.getByTestId('builder-import-btn').click();
    await expect(page.getByTestId('builder-import-ok')).toBeVisible();

    await page.getByTestId('builder-import-json').fill('{"version":2,"nodes":[],"edges":[]}');
    await page.getByTestId('builder-import-btn').click();
    await expect(page.getByTestId('builder-import-error')).toBeVisible();
    await expect(page.getByTestId('builder-import-error')).toContainText('version');
  });

  test('预置 2 蕴含（如果 A 则 B）后件翻转 + 增删节点与添加模型节点', async ({ page }) => {
    await page.goto('/#builder');
    await page.getByTestId('nav-builder').click();
    await page.getByTestId('builder-load-preset-1').click();

    await expect(page.getByTestId('builder-root-summary')).toHaveAttribute('data-lean-value', 'established', { timeout: 60_000 });
    await expect(page.getByTestId('builder-badge-op-imp')).toHaveAttribute('data-lean-value', 'established');

    // 后件 B 改为使模型实算 negated（前件仍为 established）-> 蕴含求值为 negated
    await page.getByTestId('builder-param-m-pub2-0').selectOption('established');
    await expect(page.getByTestId('builder-model-out-m-pub2')).toContainText('negated', { timeout: 30_000 });
    await expect(page.getByTestId('builder-root-summary')).toHaveAttribute('data-lean-value', 'negated', { timeout: 30_000 });
    await expect(page.getByTestId('builder-badge-op-imp')).toHaveAttribute('data-lean-value', 'negated');

    // 通过下拉添加并连接模型节点
    const beforeJson = JSON.parse(await page.getByTestId('builder-graph-json-preview').inputValue()) as { nodes: Array<{ id: string }> };
    await page.getByTestId('builder-model-search').fill('publicationBar');
    await expect.poll(async () => page.locator('[data-testid="builder-model-picker"] option').count(), { timeout: 15_000 }).toBeGreaterThan(0);
    const val = await page.locator('[data-testid="builder-model-picker"] option[value$=".publicationBar"]').first().getAttribute('value');
    expect(val).toBeTruthy();
    await page.getByTestId('builder-model-picker').selectOption(val!);
    await page.getByTestId('builder-add-model').click();
    await expect.poll(async () => {
      const j = JSON.parse(await page.getByTestId('builder-graph-json-preview').inputValue()) as { nodes: unknown[] };
      return j.nodes.length;
    }, { timeout: 15_000 }).toBe(beforeJson.nodes.length + 1);

    // 常量节点添加与删除
    await page.getByTestId('builder-add-const').click();
    const withConst = JSON.parse(await page.getByTestId('builder-graph-json-preview').inputValue()) as { nodes: Array<{ id: string; kind: string }> };
    const newConst = withConst.nodes.find((n) => !beforeJson.nodes.some((o) => o.id === n.id))!;
    expect(newConst).toBeTruthy();
    await page.getByTestId(`builder-remove-node-${newConst.id}`).click();
    await expect.poll(async () => {
      const j = JSON.parse(await page.getByTestId('builder-graph-json-preview').inputValue()) as { nodes: unknown[] };
      return j.nodes.length;
    }, { timeout: 15_000 }).toBe(beforeJson.nodes.length + 1);
  });
});
