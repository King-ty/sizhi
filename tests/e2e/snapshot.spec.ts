import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { LocalFsSource } from '../../adapters/node-resource-sources.ts';
import { nodeSnapshotHost } from '../../adapters/node-snapshot.ts';
import { openSnapshot } from '../../lib/snapshot/archive.ts';
import { capture, replay } from '../../lib/snapshot/run.ts';
import { requestConfirmation } from '../../adapters/node-confirmation.ts';
import { packSnapshot } from '../../lib/snapshot/archive.ts';

test.use({ trace: 'off', screenshot: 'off' });
test.setTimeout(150_000);
const sample = fs.readFileSync('skills/legal-verifier/examples/selfcheck.example.json');
const input = JSON.parse(sample.toString('utf8'));
const host = () => nodeSnapshotHost(new LocalFsSource('public'));
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

async function download(page: Page, button: () => Promise<void>) {
  const [item] = await Promise.all([page.waitForEvent('download'), button()]);
  return fs.readFileSync(await item.path());
}

test.beforeEach(async ({ page }) => {
  // Test the common download path without interacting with native file pickers.
  await page.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined }); });
});

for (const full of [false, true]) {
  test(`${full ? '完整加密' : '默认环境明文'}快照在网页和 Node 间断网复算，换错文件清除旧结果`, async ({ page, context }) => {
    const id = (value: string) => page.getByTestId(value);
    const password = randomBytes(24).toString('hex');
    await page.goto('/#home');
    await id('review-file').setInputFiles({ name: 'sample.json', mimeType: 'application/json', buffer: sample });
    await id('review-run-btn').click();
    await expect(id('review-report-root')).toHaveAttribute('data-overall', 'pass', { timeout: 45000 });
    await id('snapshot-export').click();
    await expect(id('snapshot-full')).not.toBeChecked();
    if (full) {
      await id('snapshot-full').check();
      await id('snapshot-password').fill(password);
      await id('snapshot-repeat').fill(password);
    } else await id('snapshot-encrypt').uncheck();
    await id('snapshot-start').click();
    await expect(id('snapshot-prepared').or(id('snapshot-error'))).toBeVisible({ timeout: 60000 });
    expect(await id('snapshot-error').allTextContents()).toEqual([]);
    const bytes = await download(page, () => id('snapshot-download').click());
    const hash = (await download(page, () => id('snapshot-save-sha').click())).toString().trim();
    expect(hash).toBe(digest(bytes));
    const files = await openSnapshot(bytes, hash, full ? password : undefined);
    expect(files.has('case/input.json')).toBe(full);
    expect((await replay(await host(), files, { input })).report.overall).toBe('pass');
    await id('snapshot-panel').getByText('关闭', { exact: true }).click();
    await id('snapshot-replay').click();
    const archive = { name: full ? 'review.zip.age' : 'review.zip', mimeType: 'application/octet-stream', buffer: bytes };
    await id('snapshot-file').setInputFiles(archive);
    await id('snapshot-sha').fill(hash);
    if (!full) await id('snapshot-input').setInputFiles({ name: 'input.json', mimeType: 'application/json', buffer: sample });
    const network: string[] = [];
    page.on('request', request => { if (request.url().startsWith('http')) network.push(request.url()); });
    await context.setOffline(true);
    await id('snapshot-start').click();
    if (full) {
      await id('snapshot-password').fill(password);
      await id('snapshot-start').click();
    }
    await expect(id('snapshot-comparison').or(id('snapshot-error'))).toBeVisible({ timeout: 45000 });
    expect(await id('snapshot-error').allTextContents()).toEqual([]);
    await expect(id('snapshot-original-report-root')).toHaveAttribute('data-overall', 'pass');
    await id('snapshot-file').setInputFiles({ ...archive, buffer: Buffer.from('invalid') });
    await expect(id('snapshot-comparison')).toHaveCount(0);
    await id('snapshot-start').click();
    await expect(id('snapshot-error')).toContainText('外部文件摘要不符');
    await expect(id('review-report-root')).toHaveCount(0);
    await expect(id('snapshot-password')).toHaveCount(0);
    expect(network).toEqual([]);
  });
}

test('用户本机确认页仅在点击后生成，密码和目标位置不经本地服务传输，拒绝零准备', async ({ page }) => {
  const runtime = await host();
  const password = randomBytes(25).toString('hex');
  const posts: string[] = [];
  const bodies: number[] = [];
  page.on('request', r => {
    if (r.method() === 'POST') {
      posts.push(new URL(r.url()).pathname);
      bodies.push(r.postDataBuffer()?.length ?? 0);
    }
  });
  let count = 0;
  const confirm = () => requestConfirmation({
    input,
    launch: async url => { await page.goto(url); return true; },
    prepare: async includeCase => {
      count++;
      return packSnapshot((await capture(runtime, input, { includeCase })).files);
    },
    timeoutMs: 60_000,
  });
  const rejected = confirm();
  await page.locator('#cancel').click();
  expect(await rejected).toEqual('cancelled');
  expect(count).toBe(0);
  await page.goto('about:blank');
  const pending = confirm();
  await expect(page.locator('#prepare')).toBeEnabled();
  await page.locator('#password').fill(password);
  await page.locator('#again').fill(password);
  await page.locator('#prepare').click();
  await expect(page.locator('#save')).toBeVisible({ timeout: 35_000 });
  const bytes = await download(page, () => page.locator('#save').click());
  expect(await pending).toEqual('download_requested');
  expect(count).toBe(1);
  expect(posts).toContain('/environment');
  expect(posts).not.toContain('/full');
  expect(bodies.every(n => n === 0)).toBeTruthy();
  const files = await openSnapshot(bytes, digest(bytes), password);
  expect(files.has('case/input.json')).toBe(false);
  expect((await replay(runtime, files, { input })).matching).toBe(true);
});
