import test from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';

const request = () => JSON.parse(fs.readFileSync('skills/legal-verifier/examples/selfcheck.example.json', 'utf8'));
const deps = await getNodeRuntimeDeps();
const evidence = report => report.checks.filter(c => c.code === 'evidence-anchor');
const excerpt2 = '复核表另行核定了三十五个工作日';
const id2 = 'review-copy';

test('同一参数一真一假时顺序无关，失败项能追溯到正确的数组位置', async () => {
  for (const first of [true, false]) {
    const input = request();
    const submitted = input.claims[0].evidence;
    const fake = { ...submitted[0], excerpt: '虚构记录声称三十五个工作日' };
    submitted.splice(first ? 0 : 1, 0, fake);
    const report = await runSelfCheck(input, deps);
    assert.equal(report.overall, 'rejected');
    const checks = evidence(report);
    assert.equal(checks.length, 3);
    assert.equal(checks.filter(c => !c.ok).length, 1);
    const failed = checks.find(c => !c.ok);
    assert.equal(failed.actual.evidenceIndex, first ? 0 : 1);
    assert.match(failed.target, first ? /evidence\[0\]/ : /evidence\[1\]/);
    assert.equal(report.keyFacts.critical.length, 0);
    assert.ok(checks.every(c => c.help.includes('卷宗原话核对仅确认文字在卷宗出现，不等于事实已在法律上被证明为真')));
  }
});

test('多份真实原话逐条保留命中来源、原文位置与数字，有序映射到关键前提', async () => {
  const input = request();
  input.caseMaterials.push({ id: id2, text: '甲。' + excerpt2 + '。' });
  input.claims[0].evidence.push({ argIndex: 0, excerpt: excerpt2 });
  const report = await runSelfCheck(input, deps);
  assert.equal(report.overall, 'pass');
  const fact = report.keyFacts.critical.find(f => f.argIndex === 0);
  assert.deepEqual(fact.evidence.map(e => e.evidenceIndex), [0, 2]);
  assert.equal(fact.evidence[1].materialId, id2);
  assert.equal(fact.excerpt, fact.evidence[0].excerpt);
  for (const ev of fact.evidence) {
    const mat = input.caseMaterials.find(m => m.id === ev.materialId);
    assert.equal(mat.text.slice(ev.start, ev.end), ev.excerpt);
    assert.equal(ev.numeric.value, 35);
    assert.ok(report.textDiagnostic.includes(ev.excerpt));
  }
});

test('错源、重复或空 ID、没有材料、越界编号及错误单位都有单独的打回理由', async () => {
  for (const [mutate, pattern] of [
    [r => { r.claims[0].evidence[0].materialId = 'missing'; }, /不存在指定材料/],
    [r => { r.claims[0].evidence[0].materialId = ''; }, /不存在指定材料/],
    [r => { r.claims[0].evidence[0].materialId = id2; }, /指定材料/],
    [r => r.caseMaterials.push({ ...r.caseMaterials[0] }), /重复/],
    [r => r.caseMaterials.push({ id: ' ', text: '' }), /不能为空/],
    [r => { r.caseMaterials = []; delete r.claims[0].evidence[0].materialId; }, /未提供/],
    [r => r.claims[0].evidence.push({ argIndex: -1, excerpt: excerpt2 }), /参数范围/],
    [r => r.claims[0].evidence.push({ argIndex: 2, excerpt: excerpt2 }), /参数范围/],
    [r => r.claims[0].evidence.push({ argIndex: 0, excerpt: '重新计算结果为35天', materialId: id2 }), /单位不符/],
  ]) {
    const input = request();
    input.caseMaterials.push({ id: id2, text: '重新计算结果为35天。' });
    mutate(input);
    const report = await runSelfCheck(input, deps);
    assert.equal(report.overall, 'rejected', String(pattern));
    assert.ok(evidence(report).some(c => !c.ok && pattern.test(c.reason)), String(pattern));
  }
});

test('未知参数可以不附摘录，若主动提交则仍须核对', async () => {
  for (const [index, value] of [[0, null], [1, 'undetermined']]) {
    const input = request();
    input.claims[0].args[index] = value;
    input.claims[0].evidence[index].excerpt = '这条记录并不在卷宗中';
    const report = await runSelfCheck(input, deps);
    assert.ok(evidence(report).some(c => !c.ok && c.actual.argIndex === index));
    input.claims[0].evidence.splice(index, 1);
    assert.ok(evidence(await runSelfCheck(input, deps)).every(c => c.ok));
  }
});
