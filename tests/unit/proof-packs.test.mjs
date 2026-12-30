import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { proofKernel } from '../../lib/proof/version.ts';
import { parseProofIndex, proofFiles, proofBytes } from '../../lib/proof/resources.ts';
import { bridgeEntries, leanDeclarations, proofCatalog } from '../../scripts/proof-catalog.ts';

const upstream = 'a'.repeat(40);
const digest = data => createHash('sha256').update(data).digest('hex');
function fixture() {
  const data = new Map(), reads = [];
  function file(name, bytes) {
    data.set('proof/' + name, bytes);
    return { file: name, bytes: bytes.length, sha256: digest(bytes) };
  }
  function part(name, bytes) {
    return { ...file(name, gzipSync(bytes)), rawBytes: bytes.length, rawSha256: digest(bytes) };
  }
  const prefix = Buffer.from('common\n');
  const shared = part('common.gz.bin', prefix);
  const shards = [0,1].map(i => {
    const raw = Buffer.from('part-' + i + '\n');
    const env = Buffer.concat([prefix, raw]);
    return { ...part('pack-' + i + '.gz.bin', raw), environmentBytes: env.length,
      environmentSha256: digest(env), models: 1 };
  });
  const files = [file('kernel.mjs', Buffer.from('script')), file('kernel.wasm', Buffer.from('wasm'))];
  const index = { format: 'sizhi-proof-index', lean: '4.36.0', kernel: proofKernel, version: 2, upstreamCommit: upstream,
    shared, shards, files, models: [['a', digest('a'), 1], ['b', digest('b'), 0]] };
  const source = { readBytes: async name => {
    reads.push(name);
    const item = data.get(name);
    if (!item) throw new Error('缺包');
    return item;
  }};
  return { data, reads, index, source };
}

test('安装登记全部声明，运行只读取所需的包，每包一次且不改变全库编号', async () => {
  const { index, reads, source } = fixture();
  assert.deepEqual(proofFiles(index, upstream).map(x => x.file),
    ['kernel.mjs','kernel.wasm','common.gz.bin','pack-0.gz.bin','pack-1.gz.bin']);
  const selected = parseProofIndex(index, upstream, ['a','a']);
  assert.deepEqual(selected.models.map(x => x[0]), ['a','b']);
  const bytes = await proofBytes(source, selected, new AbortController().signal);
  assert.equal(new TextDecoder().decode(bytes.data), 'common\npart-1\n');
  assert.deepEqual(reads, ['proof/kernel.mjs','proof/kernel.wasm','proof/common.gz.bin','proof/pack-1.gz.bin']);
  const both = parseProofIndex(index, upstream, ['a','b','b']);
  assert.deepEqual(both.packs.shards.map(x => x.file), ['pack-0.gz.bin','pack-1.gz.bin']);
  assert.throws(() => parseProofIndex(index, upstream, ['other']), /缺少/);
});

test('版本、编号、路径、模型数、原文及重组摘要不符都拒绝，缺包不回退', async () => {
  for (const change of [
    x => x.models.push(x.models[0]), x => x.models[0][2] = 2, x => x.shards[0].models++,
    x => x.shards[0].file = '../pack-0.gz.bin', x => x.shards[1].rawBytes++,
    x => x.shared.rawBytes = 0, x => x.kernel = 'old', x => x.upstreamCommit = 'different',
  ]) {
    const { index } = fixture();
    change(index);
    assert.throws(() => proofFiles(index, upstream), /不兼容/);
  }
  for (const change of [
    f => f.data.delete('proof/pack-1.gz.bin'), f => f.data.get('proof/common.gz.bin')[0] ^= 1,
    f => f.index.shards[1].rawSha256 = digest('different'),
    f => f.index.shards[1].environmentSha256 = digest('other'),
  ]) {
    const f = fixture();
    change(f);
    const selected = parseProofIndex(f.index, upstream, ['a']);
    await assert.rejects(proofBytes(f.source, selected, new AbortController().signal), /摘要|缺包|重组/);
  }
});

test('模板使用经验证的全限定名，拒绝重号、重复模型和目录外源码', () => {
  const model = { id: 'A.a', module: 'B.b', params: [], result: { kind: 'bool', typeLabel: 'Bool' } };
  assert.throws(() => proofCatalog([model,model], upstream), /重复/);
  assert.throws(() => proofCatalog([{...model, id:'A.a\n#eval 1'}], upstream), /无效/);
  const pack = { modules:['B.b'], bindings:[{...model,slot:0,signature:digest('a')}] };
  const row = { id: 'A.a', batchTag: 'b035_w3', localRunIdx: 12 };
  const dispatch = bridgeEntries([row]);
  assert.match(leanDeclarations(pack, dispatch), /SizhiModel.r0 := RuleSandbox\.Batch_b035_w3\.run_12/);
  assert.throws(() => bridgeEntries([row, { ...row, id: 'A.b' }]), /重复/);
  assert.throws(() => bridgeEntries([{ ...row, batchTag: 'x\n#eval 1' }]), /无效/);
  assert.throws(() => leanDeclarations(pack, new Map()), /缺少/);
  assert.throws(() => leanDeclarations({ ...pack, bindings: [...pack.bindings, ...pack.bindings] }, dispatch), /重复/);
  assert.match(leanDeclarations(pack, dispatch), /SizhiModel.m0 := @CnLaw.LegalModel.expected _ A.a/);
  assert.throws(() => leanDeclarations({...pack,modules:['C.c']}, dispatch), /非法/);
});

test('coverage identifies drift by ID and distinguishes absent inputs, fixed branches and result selections', async () => {
  const { catalogDifferences, proofCoverage } = await import('../../scripts/proof-coverage.ts');
  const models = [['a','sig',0],['b','sig',0],['c','sig',1]];
  assert.deepEqual(catalogDifferences(models, [['a','new',0], ['b','sig',1], ['b','sig',1], ['d','sig',1]]), [
    { id: 'a', reason: 'signature' }, { id: 'b', reason: 'position' },
    { id: 'b', reason: 'duplicate' }, { id: 'd', reason: 'extra' }, { id: 'c', reason: 'missing' },
  ]);
  const type = { kind: 'struct', fields: [
    { name: 'quantity', kind: 'int', typeLabel: 'Nat', sampleDomain: [0, 1] },
    { name: 'limit', kind: 'option', item: { kind: 'int', typeLabel: 'Int' } },
    { name: 'days', kind: 'fn-expr', args: [{ kind: 'string' }], ret: { kind: 'bool' } },
  ] };
  const specs = [{ id: 'a', params: [] }, { id: 'b', params: [type] }, { id: 'c', params: [type] }];
  const samples = [
    { modelId: 'a', sampleIndex: 0, args: [], result: 'established' },
    { modelId: 'b', sampleIndex: 0, args: [{}], result: { left: 'negated', right: true } },
    { modelId: 'c', sampleIndex: 0, args: [{}], result: [25] },
  ];
  const records = [...proofCoverage(specs, { models }, samples)];
  assert.deepEqual(records.map(r => r.dependence), ['no-arguments','quantifier-candidate','no-tri-in-samples']);
  assert.deepEqual(records[1].inputs.map(f => f.treatment), ['children','nat','omit','fixed','children','fixed','bool']);
  assert.deepEqual(records[1].outputs.map(r => r.select), [{ field: 'left' }, { field: 'right' }]);
  const later = [...proofCoverage(specs, { models }, [...samples, { modelId: 'c', sampleIndex: 1, args: [{}], result: [true] }])];
  assert.equal(later[2].outputs[0].sampleIndex, 1);
  assert.deepEqual(later[2].outputs[0].select, { index: 0 });
  assert.throws(() => [...proofCoverage(specs, { models }, samples.slice(1))], /缺失/);
  assert.throws(() => [...proofCoverage(specs, { models }, [...samples, samples[1]])], /重复/);
});

// Transport-only doubles exercise lifetime and cancellation. They can return
// "unsolved" but never a proof. verify:proof replays the real Lean kernels.
function transportFixture() {
  const { source, index } = fixture();
  const counters = { live: 0, created: 0, idle: 0 };
  const state = { stall: false, fail: undefined };
  const host = { source, pins: { 'proof/index.json': digest('initial') }, create() {
    let listener, closed = false;
    counters.live++;
    counters.created++;
    return {
      post(message) {
        if (message.query && state.stall) return;
        queueMicrotask(() => listener?.({ result: message.data ? 'ready' : 'unsolved', heap: 100 }));
      },
      listen(next, fail) {
        listener = next;
        state.fail = fail;
        return () => { listener = undefined; state.fail = undefined; };
      },
      idle(value) { counters.idle += value ? 1 : -1; },
      close() { if (!closed) counters.live--; closed = true; },
    };
  }};
  return { state, host, counters, load: id => parseProofIndex(index, upstream, [id]) };
}

test('idle proof workers are invalidated on a new pack, build, failed port or disposed owner', async () => {
  const { acquireKernel, disposeProofKernel } = await import('../../lib/proof/session.ts');
  const { host, state, counters, load } = transportFixture();
  const signal = new AbortController().signal;
  const claim = id => acquireKernel(host,load(id),signal);
  const original = await claim('a');
  original.release();
  assert.deepEqual(counters,{live:1,created:1,idle:1});
  await assert.rejects(original.check({},signal), /释放/);
  const next = await claim('a');
  const concurrent = await claim('a');
  assert.deepEqual(counters,{live:2,created:2,idle:0});
  concurrent.release();
  next.release();
  assert.deepEqual(counters,{live:1,created:2,idle:1});
  (await claim('b')).release();
  assert.deepEqual(counters,{live:1,created:3,idle:1});
  state.fail();
  assert.equal(counters.live,0);
  (await claim('a')).release();
  host.pins['proof/index.json'] = digest('updated');
  const changed = await claim('a');
  assert.deepEqual(counters,{live:1,created:5,idle:0});
  disposeProofKernel(host);
  changed.release();
  assert.equal(counters.live,0);
});

test('aborting or timing out a request discards the active worker and the next call starts clean', async () => {
  const { acquireKernel, disposeProofKernel } = await import('../../lib/proof/session.ts');
  const { budget } = await import('../../lib/proof/client.ts');
  const { host, state, counters, load } = transportFixture();
  const controller = new AbortController();
  const signal = new AbortController().signal;
  const goal = { kind:'all', domains:[], mode:3, draft:['yes'], target:['no'] };
  state.stall = true;
  const worker = await acquireKernel(host,load('a'),signal);
  const pending = worker.check(goal,controller.signal);
  await assert.rejects(worker.check(goal,signal),/其他请求/);
  controller.abort();
  await assert.rejects(pending, { name:'AbortError' });
  worker.release();
  assert.equal(counters.live,0);
  const second = await acquireKernel(host,load('a'),signal);
  await assert.rejects(budget(5,signal,stop => second.check(goal,stop)),/超时/);
  second.release();
  assert.equal(counters.live,0);
  state.stall = false;
  const third = await acquireKernel(host,load('a'),signal);
  assert.equal(await third.check(goal,signal),null);
  third.release();
  disposeProofKernel(host);
  assert.deepEqual(counters,{live:0,created:3,idle:0});
});

test('跨多个分包时依赖集合和缓存按全库编号区分，重复选择和顺序不改变身份', () => {
  const { index } = fixture();
  index.shards.push({ ...index.shards[0], file: 'pack-2.gz.bin', models: 2 });
  index.models.push(['c',digest('c'),2], ['d',digest('d'),2]);
  const get = ids => parseProofIndex(index, upstream, ids);
  const a = get(['c','b','a','c']);
  assert.deepEqual(a.packs.slots, [[1],[0],[2]]);
  assert.equal(a.environmentSha256, get(['a','c','b']).environmentSha256);
  assert.notEqual(a.environmentSha256, get(['a','d','b']).environmentSha256);
  assert.deepEqual(get(['d','b','a','c']).packs.slots, [[1],[0],[2,3]]);
  assert.equal(get(['d','a']).packs.slots, undefined);
});

test('分包线程故障和依赖被拒绝给出不同原因，失败后立即释放', async () => {
  const { openKernel } = await import('../../lib/proof/client.ts');
  for (const result of ['failed','invalid']) {
    const { index, source } = fixture();
    const both = parseProofIndex(index, upstream, ['a','b']);
    let reply, closed = 0, calls = 0;
    const host = { source, create: () => ({
      post: () => queueMicrotask(() => reply({ result: calls++ ? result : 'ready', heap: 100 })),
      listen: send => { reply = send; return () => {}; },
      close: () => closed++,
    }) };
    await assert.rejects(openKernel(host, both, new AbortController().signal),
      result === 'failed' ? /执行失败/ : /拒绝/);
    assert.equal(closed, 1);
  }
});
