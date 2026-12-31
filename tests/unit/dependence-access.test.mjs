import assert from 'node:assert/strict';
import test from 'node:test';
import { withAccess, withProofAccess, authorizeResource, accessFailure } from '../../adapters/node-network.ts';
import { DownloadPending, downloadRequest } from '../../lib/resources/network.ts';

const request = file => downloadRequest('https://example.invalid/resources', file, 120);
const pack = request('proof/pack-001.gz.bin');
const next = request('proof/pack-002.gz.bin');
const other = request('wasm-z3/z3_bridge.wasm');
const ask = r => authorizeResource(r, true);

test('proof selection is temporary and does not authorize a download or select other components', async () => {
  await withAccess({}, async () => {
    await assert.rejects(authorizeResource(pack, false), /未安装/);
    await withProofAccess(async () => {
      await authorizeResource(pack, false);
      await assert.rejects(authorizeResource(other, false), /未安装/);
      await assert.rejects(ask(pack), e => e instanceof DownloadPending && e.request === pack && !e.denied);
    });
    assert.equal(accessFailure().request, pack);
    await assert.rejects(authorizeResource(pack, false), /未安装/);
  });
  assert.equal(accessFailure(), undefined);
});

test('offline grants are scoped to one proof resource and the current request', async () => {
  assert.equal(pack.taskGrant, undefined);
  await withAccess({ grant: pack.grant }, async () => {
    await withProofAccess(() => ask(pack));
    await assert.rejects(withProofAccess(() => ask(next)), e => e instanceof DownloadPending && e.request === next);
  });
  await assert.rejects(withProofAccess(() => ask(pack)), DownloadPending);
  const base = request('wasm/bridge.wasm');
  await withAccess({ grant: base.taskGrant }, async () => {
    await ask(base);
    await assert.rejects(withProofAccess(() => ask(pack)), DownloadPending);
  });
});

test('concurrent requests share a prompt only inside the same authorization context', async () => {
  const seen = [];
  const run = allow => withAccess({ prompt: async r => {
    seen.push([r.file, allow]);
    return allow;
  } }, () => withProofAccess(async () => {
    const calls = await Promise.allSettled([ask(pack), ask(pack)]);
    for (const result of calls) {
      assert.equal(result.status, allow ? 'fulfilled' : 'rejected');
      if (!allow) assert(result.reason instanceof DownloadPending && result.reason.denied);
    }
  }));
  await Promise.all([run(true), run(false)]);
  assert.deepEqual(seen.map(([, allowed]) => allowed).sort(), [false, true]);
});
