import test from 'node:test';
import assert from 'node:assert/strict';
import { getNodeIndexBridge, getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { modelPage } from '../../lib/app/model-list.ts';
import { ModelCatalog, pageByArticle, CatalogChanged } from '../../lib/bridge/catalog.ts';
import { linkModelEditions } from '../../lib/verify/edition.ts';
import { runQuoteChecks } from '../../lib/verify/quote-check.ts';
import { startSizhiServe } from '../../cli/serve.mjs';

const bridge = getNodeIndexBridge();
const fake = rows => ({ async listModels() { return rows; } });
function row(n, extra = {}) {
  return { id: 'row' + String(n).padStart(4, '0'), lawId: 'fixture', lawTitle: '虚构法',
    article: '1', paragraph: '1', edition: '2020-01-01', supported: true, paramCount: 0, conclusion: '说明' + n, ...extra };
}

test('48 + 4 分两页，按自然顺序区分条之一和款，重复随机分组翻页不丢失不重复', () => {
  const initial = Array.from({ length: 52 }, (_, i) => row(i, { article: i < 48 ? '9' : '10' }));
  const catalog = new ModelCatalog(initial.reverse());
  const first = catalog.page({});
  assert.equal(first.returned, 48);
  assert.equal(first.nextOffset, 48);
  assert.equal(catalog.page({ offset: 48 }).returned, 4);
  const articles = ['10', '9之2', '9', '9之1', '2'];
  const small = new ModelCatalog(articles.map((article, i) => row(i, { article })));
  assert.deepEqual(small.page({}).models.map(x => x.article), ['2', '9', '9之1', '9之2', '10']);
  assert.equal(small.page({ article: '第九条之一' }).models[0].article, '9之1');
  assert.equal(small.page({ article: 9 }).total, 1);
  assert.equal(small.page({ paragraph: '第二款' }).total, 0);
  for (let i = 1; i <= 35; i++) {
    const limit = 1 + (i * 13) % 89;
    const groups = Array.from({ length: i + 4 }, (_, k) =>
      Array.from({ length: 1 + (k * 19 + i * 3) % 86 }, (_, n) => ({ group: String(k), n }))).flat();
    const joined = [];
    do {
      const page = pageByArticle(groups, joined.length, limit);
      assert.ok(page.returned && page.returned <= limit);
      joined.push(...page.items);
      assert.equal(page.nextOffset, joined.length < groups.length ? joined.length : null);
      if (page.remainingInGroup) assert.ok(page.splitGroup);
      if (page.hasMore && !page.splitGroup) assert.notEqual(joined.at(-1).group, groups[page.nextOffset].group);
    } while (joined.length < groups.length);
    assert.deepEqual(joined, groups);
  }
});

test('55 个同条候选，关联列表先同款，主列表后页的直接命中不会混入关联', async () => {
  const rows = Array.from({ length: 55 }, (_, n) => row(n, { paragraph: n % 3 ? '1' : '2', conclusion: n < 3 ? '命中' : '其他' }));
  const local = fake(rows);
  const first = await modelPage(local, { query: '命中', limit: 1, relatedLimit: 20 });
  assert.equal(first.total, 3);
  assert.equal(first.relatedTotal, 52);
  assert.equal(first.relatedRemaining, 32);
  assert.equal(first.remainingInGroup, 2);
  assert.equal(first.splitGroup, true);
  const related = [];
  let page = first;
  do {
    assert.equal(page.offset, 0);
    assert.deepEqual(page.models, first.models);
    related.push(...page.relatedModels);
    if (!page.relatedNextCall) break;
    page = await modelPage(local, page.relatedNextCall);
  } while (related.length <= 52);
  assert.equal(new Set(related.map(x => x.id)).size, 52);
  assert.ok(related.every(x => x.sameArticleTotal === 55 && x.conclusion === '其他'));
  assert.ok(related[0].sameParagraph);
  assert.ok(!related.at(-1).sameParagraph);
  const next = await modelPage(local, page.nextCall);
  assert.equal(next.offset, 1);
  assert.equal(next.relatedOffset, 0);
  await assert.rejects(modelPage(fake(rows.slice(1)), page.nextCall), CatalogChanged);
});

test('真实目录的同条线索、民法典 509 个模型和第 825 条四个模型能翻完', async () => {
  const joint = await modelPage(bridge, { query: '联合办理' });
  assert.match(joint.models[0].id, /art42JointTimeLimit$/);
  assert.equal(joint.relatedTotal, 1);
  assert.match(joint.relatedModels[0].id, /art42GeneralTimeLimit$/);
  assert.ok(joint.relatedModels[0].conclusion);
  assert.equal(joint.relatedModels[0].sameArticleTotal, 2);
  const collected = [];
  let args = { query: '民法典', detail: 'basic', limit: 50, edition: 'all' };
  do {
    const page = await modelPage(bridge, args);
    assert.equal(page.offset, collected.length);
    assert.equal(page.total, 509);
    assert.equal(page.detail, 'basic');
    assert.ok(page.returned > 0 && page.returned <= 50);
    collected.push(...page.models);
    args = page.nextCall;
  } while (args && collected.length <= 509);
  const byArticle = collected.filter(m => m.article === '825');
  assert.equal(collected.length, 509);
  assert.equal(new Set(collected.map(m => m.id)).size, 509);
  assert.equal(byArticle.length, 4);
  const narrow = await modelPage(bridge, { lawTitle: '民法典', article: 825, paragraph: 1 });
  assert.equal(narrow.total, 2);
  assert.equal(narrow.relatedTotal, 2);
  assert.ok(narrow.relatedModels.every(m => m.paragraph === '2'));
  assert.deepEqual(collected.map(m => m.id), (await modelPage(bridge, { query: '民法典', edition: 'all', all: true })).models.map(m => m.id));
});

test('18 组 105 项同一锁定条文的版次及生效日期归一，保留原始日期，跨条或异源不归一', async () => {
  const rows = await bridge.listModels();
  const groups = Object.values(Object.groupBy(rows, m => JSON.stringify([m.lawId, m.lawTitle, m.article])))
    .filter(group => new Set(group.map(m => m.edition)).size > 1 && group.every(m => m.sourceStatus === 'verified'));
  assert.equal(groups.length, 18);
  assert.equal(groups.flat().length, 105);
  for (const group of groups) {
    const specs = await Promise.all(group.map(m => bridge.getModelSpec(m.id)));
    assert.equal(new Set(specs.map(m => m.quoteFileSha256)).size, 1);
    assert.equal(new Set(specs.map(m => m.quoteSourceFile)).size, 1);
    assert.equal(new Set(group.map(m => m.editionLink.canonical)).size, 1);
    for (const model of group) assert.ok(model.editionLink.dates.includes(model.edition));
  }
  const anti = { lawTitle: '反家庭暴力法', article: 15 };
  const a = await modelPage(bridge, { ...anti, edition: '2016-03-01' });
  const b = await modelPage(bridge, { ...anti, edition: '2015-12-27' });
  assert.equal(a.total, 5);
  assert.deepEqual(a.models, b.models);
  assert.ok(a.models.every(m => m.canonicalEdition === '2015-12-27'));
  assert.equal(new Set(a.models.map(m => m.edition)).size, 2);
  const files = new Map();
  const changed = [];
  for (const n of [1, 2]) {
    const law = { key: 'fixture', edition: '2015-12-27', effective: '2016-03-01' };
    const file = { file: 'doc' + n, sha256: String(n).repeat(64) };
    files.set(file.file, { law, file });
    changed.push(row(n, { edition: n === 1 ? law.edition : law.effective, sourceStatus: 'verified',
      quoteSourceFile: file.file, quoteFileSha256: file.sha256, quoteLocation: { lawKey: law.key, article: '1', edition: law.edition } }));
  }
  linkModelEditions(changed, files);
  assert.ok(changed.every(m => !m.editionLink));
  const cross = { ...changed[0], article: '3' };
  linkModelEditions([cross], files);
  assert.ok(!cross.editionLink);
});

test('治安管理处罚法第 102 条保留多版，第 21 条记录原始日期、标准日期和核验摘要', async () => {
  const q = { lawTitle: '治安管理处罚法', article: 102 };
  const both = await modelPage(bridge, q);
  assert.equal(both.total, 3);
  assert.equal(both.editionPolicy.mode, 'unconfirmed');
  assert.equal(both.editionPolicy.unresolvedLaws, 1);
  assert.equal((await modelPage(bridge, { ...q, edition: '2013-01-01' })).total, 1);
  assert.equal((await modelPage(bridge, { ...q, edition: '2026-01-01' })).total, 2);
  const old = await modelPage(bridge, { modelId: both.models[0].id });
  assert.equal(old.relatedTotal, 0);
  const current = (await bridge.listModels({ text: 'newArt21Topic' }))[0];
  const spec = await bridge.getModelSpec(current.id);
  const submit = { text: spec.quote, article: '21', lawId: spec.lawId, edition: '2026-01-01' };
  const checks = await runQuoteChecks([submit, { ...submit, edition: '2013-01-01' },
    { ...submit, article: '23' }], await getNodeRuntimeDeps());
  assert.deepEqual(checks.items.map(item => item.status), ['pass', 'fail', 'fail']);
  assert.equal(checks.items[0].suppliedEdition, '2026-01-01');
  assert.equal(checks.items[0].matchedEdition, '2025-06-27');
  assert.equal(checks.items[0].matchedSha256, spec.quoteFileSha256);
});

test('仅依据当日唯一确认优先现行版，过期、冲突或明确 all 时不隐藏版本，换版拒绝混页', async t => {
  const asOf = '2026-06-08';
  const make = (i, edition, date) => row(i, { edition, sourceStatus: 'verified',
    editionLink: { canonical: edition, dates: [edition], current: { asOf: date, source: 'https://example.invalid/law' } } });
  const first = make(1, '2020-01-01', asOf), second = make(2, '2021-01-01', '2026-06-07');
  const local = fake([first, second]);
  const now = await modelPage(local, {}, asOf);
  assert.equal(now.total, 1);
  assert.equal(now.models[0].id, first.id);
  assert.equal(now.editionPolicy.hidden, 1);
  assert.equal((await modelPage(local, now.allEditionsCall, asOf)).total, 2);
  assert.equal((await modelPage(local, {}, '2026-06-09')).total, 2);
  assert.equal((await modelPage(fake([first, make(2, second.edition, asOf)]), {}, asOf)).total, 2);
  const server = await startSizhiServe({ port: 0 });
  t.after(() => server.close());
  const response = await fetch(server.url + '/api/models?catalogVersion=' + '0'.repeat(64), { headers: { Authorization: 'Bearer ' + server.token } });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'catalog_changed');
});
