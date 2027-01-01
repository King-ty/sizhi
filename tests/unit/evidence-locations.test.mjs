import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { runSelfCheck, validateSelfCheckRequest } from '../../lib/selfcheck/engine.ts';
import { checkPeriodBasis } from '../../lib/selfcheck/period.ts';
import { excerptSpans } from '../../lib/verify/text.ts';

const deps = await getNodeRuntimeDeps('wasm');
const request = text => {
  const r = JSON.parse(readFileSync('skills/legal-verifier/examples/selfcheck.example.json', 'utf8'));
  r.claims[0].evidence[0].excerpt = '35个工作日';
  r.caseMaterials[0].text = text + '。' + r.claims[0].evidence[1].excerpt;
  return r;
};
const run = r => runSelfCheck(r, deps);
const number = report => report.checks.find(c => c.actual?.numeric)?.actual;

test('skip truncated matches, preserve whitespace and UTF-16 offsets in either order', async () => {
  const ok = '🗒本次用了35 个工作日', bad = '前次用了135个工作日';
  for (const text of [bad + '，' + ok, ok + '，' + bad]) {
    const r = await run(request(text));
    assert.equal(r.overall, 'pass');
    assert.equal(number(r).start, text.indexOf('35 '));
    assert.equal(number(r).end, text.indexOf('35 ') + '35 个工作日'.length);
    assert.equal(number(r).numeric.value, 35);
    const wrong = request(text);
    const start = text.indexOf('135') + 1;
    wrong.claims[0].evidence[0].span = { start, end: start + 6 };
    assert.equal((await run(wrong)).overall, 'rejected');
  }
  assert.deepEqual([...excerptSpans('甲甲 甲甲甲甲甲', '甲甲甲甲甲甲')], [{ start: 0, end: 7 }, { start: 1, end: 8 }]);
});

test('require an exact range or a longer quote, including when materialId was omitted', async () => {
  const input = request('甲案用了35个工作日，乙案用了35个工作日');
  const ev = input.claims[0].evidence[0];
  const result = await run(input);
  assert.equal(result.overall, 'rejected');
  assert.ok(result.checks.some(c => !c.ok && c.help.includes('span')));
  ev.excerpt = '乙案用了35个工作日';
  assert.equal((await run(input)).overall, 'pass');
  ev.excerpt = '35个工作日';
  const start = input.caseMaterials[0].text.lastIndexOf(ev.excerpt);
  ev.span = { start, end: start + ev.excerpt.length };
  assert.equal(number(await run(input)).start, start);
  for (const span of [{ start: 0, end: 6 }, { start, end: 999 }]) {
    ev.span = span;
    assert.equal((await run(input)).overall, 'rejected');
  }
  for (const span of [{ start, end: start }, { start: -1, end: 2 }, { start: 1.5, end: 2 }, null, { start, end: 99, extra: 1 }]) {
    ev.span = span;
    assert.throws(() => validateSelfCheckRequest(input), /span/);
  }
  delete ev.materialId;
  ev.span = { start, end: start + ev.excerpt.length };
  assert.throws(() => validateSelfCheckRequest(input), /materialId/);
  delete ev.span;
  input.caseMaterials[0].text = input.caseMaterials[0].text.slice(start);
  input.caseMaterials.push({ id: 'copy', text: ev.excerpt });
  assert.equal((await run(input)).overall, 'rejected');
  ev.materialId = 'copy';
  assert.equal((await run(input)).overall, 'pass');
});

test('same short sentence in two cases remains distinct after disambiguation', async () => {
  const excerpt = '经核对为人民检察院';
  const claims = ['A', 'B'].map(id => ({ id,
    modelId: 'CnLaw.Semantics.Counterterrorism.PlacementEducation.decisionSupervisionDuty',
    args: ['established'], expectedConclusion: 'established', evidence: [{ argIndex: 0, materialId: 'm', excerpt }] }));
  const text = '甲案' + excerpt + '。乙案' + excerpt;
  const input = { claims, caseMaterials: [{ id: 'm', text }], conclusion: 'established',
    logic: { op: 'or', args: claims.map(c => ({ op: 'var', id: c.id })) } };
  assert.equal((await run(input)).overall, 'rejected');
  for (const [i, start] of [text.indexOf(excerpt), text.lastIndexOf(excerpt)].entries()) {
    claims[i].evidence[0].span = { start, end: start + excerpt.length };
  }
  const distinct = await run(input);
  assert.equal(distinct.overall, 'pass');
  assert.equal(distinct.keyFacts.joint.groups.length, 2);
  claims[1].evidence = structuredClone(claims[0].evidence);
  assert.equal((await run(input)).keyFacts.joint.groups.length, 1);
});

test('period basis checks each surrounding clause before resolving ambiguity', () => {
  const excerpt = '本次按工作日计算';
  const period = { unit: 'workday', basis: { materialId: 'm', excerpt } };
  const text = '不得' + excerpt + '。' + excerpt;
  assert.equal(checkPeriodBasis(period, text).hit.basis.start, text.lastIndexOf(excerpt));
  assert.equal(checkPeriodBasis(period, text + '。' + excerpt).ok, false);
  period.basis.span = { start: 2, end: 2 + excerpt.length };
  assert.equal(checkPeriodBasis(period, text).ok, false);
});
