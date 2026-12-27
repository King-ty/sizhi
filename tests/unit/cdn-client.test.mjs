import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyCdnMode } from '../../scripts/verify-cdn.mjs';

test('Agent 免装 exe CDN 模式：干净目录 + 仅运行时资源 HTTP 源完成检索/spec/run/selfcheck/法条核验，缓存复用且不碰 qa-data', async () => {
  const r = await verifyCdnMode();
  assert.equal(r.ok, true);
  assert.equal(r.checks.selfCheck.pass, 'pass');
  assert.equal(r.checks.selfCheck.rejected, 'rejected');
  assert.equal(r.checks.verifyQuote.invalidFail, 1);
  assert.equal(r.checks.diskCacheReuse.wasmDownloadsFirst, r.checks.diskCacheReuse.wasmDownloadsAfter5Runs);
  assert.equal(r.checks.memoryCacheMode.filesWrittenInCwd, 0);
  assert.equal(r.checks.noQaDataAccess.forbiddenRequests, 0);
}, { timeout: 180_000 });
