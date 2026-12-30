import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { resolvePrimary } from '../../lib/verify/model-source.ts';
import { primarySource, provisionLabel } from '../../lib/verify/primary-source.ts';
import { checkLegalSources } from '../../lib/selfcheck/sources.ts';

const hash = s => createHash('sha256').update(s).digest('hex');
const quote = '登记簿须保留纸质副本。';
const title = '示例登记办法';
const edition = '2024-02-29';
const model = { id: 'Example', lawId: 'demo', lawTitle: title, article: '0', edition, quote, quoteVerbatim: false };
const file = (text, name = 'example.txt') => ({ text, file: name, sha256: hash(text) });
function records(files, name = title, date = edition) {
  const law = { key: 'demo', lawIds: ['demo'], titles: [name], canonicalTitle: name,
    edition: date, pack: 'fixture', fileCount: files.length };
  return { registry: { upstreamCommit: 'locked', laws: [law] }, loadPackFiles: async () => files };
}
async function stage(spec, resolver) {
  const preview = (await resolvePrimary(spec, resolver)).info;
  const [live] = await checkLegalSources({ quotes: [] }, new Map([[spec.id, spec]]), {
    corpusResolver: resolver, upstreamCommit: 'locked', corpus: { upstreamCommit: 'locked' },
  });
  assert.equal(live.ok, preview.status === 'located');
  assert.equal(live.ok ? (live.actual.primaryKind ?? 'article') : live.actual.primarySource.kind, preview.kind);
  return preview.kind;
}

test('补文、异版、重复和回退均重验，不信任列表提示或逐字标记', async () => {
  const old = { ...model, primarySource: primarySource('article'), quoteVerbatim: true };
  const gap = { ...model, primarySource: primarySource('missing-law') };
  const source = file(quote);
  assert.equal(await stage(old, records([source], '同名以外办法')), 'missing-law');
  assert.equal(await stage(old, records([source], title, '2022-06-01')), 'missing-edition');
  assert.equal(await stage(gap, records([source])), 'unnumbered');
  assert.equal(await stage(old, records([file(quote + '\n' + quote)])), 'ambiguous');
  assert.equal(await stage(old, records([source, file(quote, 'other.txt')])), 'ambiguous');
  assert.equal(await stage(old, records([source], title, '2025-02-03')), 'missing-edition');
  assert.equal(await stage({ ...old, edition: '' }, records([source])), 'unknown-edition');
  assert.equal(await stage({ ...old, article: '1' }, records([file('第一条\n')])), 'empty-body');
  assert.equal(await stage({ ...old, quoteSourceFile: 'other.txt' }, records([source])), 'missing-article');
  assert.equal(await stage({ ...old, quoteFileSha256: hash('old') }, records([source])), 'missing-article');
  assert.equal(await stage({ ...old, article: '1' }, records([file('第一条 ' + quote)])), 'article');
  assert.equal(await stage(old, records([file('第一条 ' + quote)])), 'missing-article');
  assert.equal(await stage(old, records([file('# ' + quote)])), 'missing-article');
  assert.throws(() => primarySource('constructor'), /未知/);
});

test('决议必须明确批准同名附文，序言只认对应的整段', async () => {
  const lawTitle = '关于批准《示例登记办法》的决议';
  const annex = { ...model, lawTitle };
  const body = '第一条 ' + quote;
  const withDecision = s => records([file(lawTitle + '\n' + s + '\n' + body)], lawTitle);
  assert.equal(await stage(annex, withDecision(title)), 'attachment');
  assert.equal(await stage(annex, withDecision('其他办法')), 'missing-article');
  assert.equal(await stage(annex, withDecision(quote + '\n' + title)), 'ambiguous');
  const pre = records([file('序 言\n第一段。\n' + quote + '\n第一条 其他规定。')]);
  const paragraph = { ...model, paragraph: '2' };
  assert.equal(await stage(paragraph, pre), 'preamble');
  assert.equal(await stage({ ...model, paragraph: '1' }, pre), 'missing-article');
  assert.equal(await stage({ ...paragraph, quote: quote.slice(1) }, pre), 'missing-article');
  assert.equal(provisionLabel({ ...paragraph, primarySource: primarySource('preamble') }), '序言第 2 段');
});

test('对重建稿、修正案逐条比对原引文，并保留真实重建来源', async () => {
  const spec = { ...model, article: '1' };
  for (const flag of ['reconstruction', 'amendment']) {
    const resolver = records([{ ...file('第一条 ' + quote), [flag]: true }]);
    assert.equal(await stage({ ...spec, quote: '其他文字' }, resolver), 'missing-article');
    assert.equal(await stage(spec, resolver), flag === 'amendment' ? flag : 'reconstructed');
  }
  const deps = await getNodeRuntimeDeps();
  const all = await deps.bridge.listModels({ includeUnsupported: true });
  const years = new Map();
  for (const m of all.filter(m => m.primarySource?.kind === 'reconstructed')) {
    const list = years.get(m.edition.slice(0, 4)) ?? [];
    list.push(m);
    years.set(m.edition.slice(0, 4), list);
  }
  assert.deepEqual(Object.fromEntries([...years].map(([y, a]) => [y, a.length])), { 1979: 8, 1980: 6, 1988: 41, 1993: 44, 1999: 41 });
  const upstream = name => readFileSync('third_party/lean-cn-law/' + name);
  for (const [, [head]] of years) {
    const value = await deps.bridge.getModelSpec(head.id);
    const [check] = await checkLegalSources({ quotes: [] }, new Map([[value.id, value]]), deps);
    assert.equal(check.origin, 'automatic');
    const { reconstruction: r, matchedEdition, matchedSha256 } = check.actual;
    assert.equal(matchedEdition, value.edition);
    assert.equal(r.independentEdition, 'not-checked');
    assert.equal(r.amendments.at(-1).edition, matchedEdition);
    assert.equal(r.scriptSha256, hash(upstream('corpus/constitution-history/reconstruct.py')));
    for (const src of [r.base, ...r.amendments]) assert.equal(src.sha256, hash(upstream(src.file)));
    const { hit } = await resolvePrimary(value, deps.corpusResolver);
    assert.equal(matchedSha256, hash(hit.file.text));
  }
});
