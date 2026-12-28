import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createSearchSession } from '../../adapters/search-session.ts';
import { idleResource, searchIdleMs } from '../../adapters/search-lifetime.ts';
import { LocalFsSource } from '../../adapters/node-resource-sources.ts';
import { createSearchGraphRuntime } from '../../cli/search-graph-runtime.mjs';

const root = path.resolve(import.meta.dirname, '../..');
function clock() {
  let now = 0;
  const events = new Map();
  return {
    schedule: (delay, run) => {
      events.set(run, now + delay);
      return () => events.delete(run);
    },
    advance(ms) {
      now += ms;
      for (const [run, due] of events) {
        if (due <= now) { events.delete(run); run(); }
      }
    },
    count: () => events.size,
  };
}

class Resources extends LocalFsSource {
  reads = [];
  async readBytes(file) { this.reads.push(file); return super.readBytes(file); }
}

test('空闲从最后一个使用者完成时起算，过期回调和主动释放不打断进行中的查询', async () => {
  const timer = clock();
  const closed = [];
  let sequence = 0;
  let expire;
  const handle = idleResource(() => ({ id: ++sequence }), s => closed.push(s.id), 100,
    (delay, callback) => { expire = callback; return timer.schedule(delay, callback); });
  const id = async s => s.id;
  assert.equal(searchIdleMs(), 900000);
  for (const x of [-1, 3.1, 'x', 2147483648]) assert.throws(() => searchIdleMs(x));
  assert.equal(await handle.use(id), 1);
  const stale = expire;
  timer.advance(99);
  let resume;
  const long = handle.use(s => new Promise(resolve => { resume = () => resolve(s.id); }));
  assert.equal(await handle.use(id), 1);
  stale();
  timer.advance(10_000);
  assert.equal(timer.count(), 0);
  assert.deepEqual(closed, []);
  resume();
  assert.equal(await long, 1);
  timer.advance(99);
  assert.equal(await handle.use(id), 1);
  timer.advance(100);
  assert.deepEqual(closed, [1]);
  assert.equal(await handle.use(id), 2);
  handle.setIdleMs(0);
  timer.advance(10_000_000);
  assert.equal(await handle.use(id), 2);
  await handle.use(async () => {
    await handle.release();
    assert.deepEqual(closed, [1]);
  });
  assert.deepEqual(closed, [1, 2]);
  await handle.release();
  assert.deepEqual(closed, [1, 2]);
});

for (const engine of ['scan', 'sqlite-fts5']) {
  test(`${engine} 单范围、并行初始化合并、过期重载、磁盘保留和全量安装独立`, async t => {
    const resources = new Resources(path.join(root, 'public'));
    const timer = clock();
    const host = createSearchSession({ resources, schedule: timer.schedule });
    t.after(() => host.release());
    const count = kind => resources.reads.filter(name => name.includes('/' + kind + '-')).length;
    const query = scope => host.search({ query: '行政处罚法第32条', scope }, engine);
    assert.deepEqual(host.loaded(), { scan: false, sqlite: false });
    const [first, same] = await Promise.all([query('models'), query('models')]);
    assert.deepEqual(first, same);
    assert.ok(first.modelHits.length);
    assert.equal(count('models'), 1);
    assert.equal(count('articles'), 0);
    timer.advance(899_999);
    assert.deepEqual(first, await query('models'));
    timer.advance(1);
    assert.equal(count('models'), 1);
    timer.advance(899_999);
    assert.deepEqual(host.loaded(), { scan: false, sqlite: false });
    const second = await query('articles');
    assert.ok(second.articleHits.length);
    assert.equal(count('articles'), 1);
    assert.equal(count('models'), 1);
    await Promise.all([query('all'), query('articles')]);
    assert.equal(count('articles'), 1);
    assert.equal(count('models'), 2);
    if (engine === 'sqlite-fts5') {
      await host.verifySqlite();
      assert.equal(resources.reads.filter(file => file.endsWith('.wasm')).length, 2);
      assert.equal(count('models'), 2);
    }
    assert.deepEqual(first, await query('models'));
    await host.release();
    assert.equal(timer.count(), 0);
    assert.deepEqual(host.loaded(), { scan: false, sqlite: false });
    assert.deepEqual(await query('articles'), second);
  });
}

test('常驻 Node 宿主释放上层引用。同名来源隔离，一侧缺包不阻断另一侧，失败后可以重试', async t => {
  const resources = new Resources(path.join(root, 'public'));
  const timer = clock();
  const create = source => createSearchGraphRuntime({ root, resources: source, searchIdleMs: 50, schedule: timer.schedule });
  const host = create(resources);
  const bad = new Resources(path.join(root, 'public'));
  const badHost = create(bad);
  t.after(async () => { await host.releaseSearch(); await badHost.releaseSearch(); });
  const request = { scope: 'models', query: '哺乳', includeGuidance: false };
  const result = await host.runSearch(request);
  const read = bad.readBytes.bind(bad);
  bad.readBytes = file => file.includes('models-text') ? Promise.reject(new Error('缺模型')) : read(file);
  await assert.rejects(() => badHost.runSearch(request), /原文检索包/);
  assert.ok((await badHost.runSearch({ ...request, scope: 'articles' })).articleHits.length);
  bad.readBytes = read;
  assert.deepEqual(await badHost.runSearch(request), result);
  timer.advance(50);
  assert.deepEqual(host.loadedSearch(), { scan: false, sqlite: false });
  assert.deepEqual(await host.runSearch(request), result);
  assert.equal(resources.reads.filter(file => file.includes('models-text')).length, 2);
});
