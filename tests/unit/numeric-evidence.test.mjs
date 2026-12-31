import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { matchNumber, extractNumbersFromText, chineseToInt } from '../../lib/verify/numbers.ts';
import { validateValueAgainstParam } from '../../lib/bridge/schema-validate.ts';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';

test('整段数字、中文金额、精确元分和数量级换算均保留原文', () => {
  for (const [raw, amount, unit = 'yuan'] of [
    ['1,035 元', 1035], ['1.5 万元', 15000], ['一万五千元', 15000], ['壹万伍仟圆', 15000],
    ['５，０００元', 5000], ['一亿零三万五千元', 100035000], ['一点五万元', 15000],
    ['1.25元', 125, 'fen'], ['人民币12500分', 125], ['一元零五分', 105, 'fen'],
    ['贰佰叁拾肆元叁角壹分', 23431, 'fen'], ['0.29元', 29, 'fen'], ['负十元', -10],
    ['-12.03元', -1203, 'fen'], ['35 个工作日', 35, 'workday'], ['三十五个计期工作日', 35, 'workday'],
    ['10自然日', 10, 'day'], ['两个月', 2, 'month'], ['零小时', 0, 'hour'], ['35', 35, 'none'],
  ]) {
    const text = '台账原文记载' + raw + '。';
    const hit = matchNumber(text, amount, unit);
    assert.ok(hit.ok, raw + ' ' + hit.reason);
    assert.equal(hit.match.value, amount);
    assert.equal(text.slice(hit.match.start, hit.match.end), hit.match.raw);
    assert.ok(hit.match.conversion.includes(String(amount)));
  }
  assert.deepEqual(extractNumbersFromText('先支付1,035 元，此后支付1.5万元。'), [1035, 15000]);
  assert.equal(chineseToInt('一百零三'), 103);
  assert.equal(chineseToInt('二〇二六'), 2026);
  assert.equal(chineseToInt('三十五'), 35);
});

test('拒绝残片、歧义单位、不精确换算和越界整数', () => {
  for (const [raw, amount, unit = 'yuan'] of [
    ['1,035 元', 35], ['1.5万元', 5], ['1,03,035元', 35], ['1, 035元', 35], ['1,35元', 35],
    ['1,,035元', 35], ['1.2.35元', 35], ['35万元', 35], ['1e35元', 35], ['-35元', 35],
    ['一百二元', 120], ['一万五元', 15000], ['-1.09元', 109, 'fen'], ['1.001元', 100, 'fen'],
    ['1元5角', 1], ['1元5角', 5, 'fen'], ['人民币199分', 1], ['35分钟', 35, 'fen'],
    ['35分', 35, 'fen'], ['35元/天', 35], ['35元左右', 35], ['约35元', 35], ['35美元', 35],
    ['35日', 35, 'workday'], ['35个工作日', 35, 'day'], ['35', 35, 'workday'], ['35元', 35, 'none'],
    ['35%', 35, 'none'], ['35个', 35, 'none'], ['第35条', 35, 'none'], ['9007199254740993元', 9007199254740992],
  ]) assert.equal(matchNumber(raw, amount, unit).ok, false, raw);
  assert.equal(matchNumber('核定值为35', 35, undefined).ok, false);
  assert.match(validateValueAgainstParam({ kind: 'int', name: 'x' }, Number.MAX_SAFE_INTEGER + 1), /精度/);
  const original = '记载已支付1,035元支付款';
  assert.equal(matchNumber(original, 35, 'yuan', original.indexOf('35')).ok, false);
  assert.equal(matchNumber('35 个工作日', 35, 'none', 0, 2).ok, false);
});

test('自证按材料原文位置命中完整数字，无法把 1,035 中的 35 截出作为工作日', async () => {
  const deps = await getNodeRuntimeDeps();
  const run = async (text, excerpt = text) => {
    const request = JSON.parse(fs.readFileSync('skills/legal-verifier/examples/selfcheck.example.json', 'utf8'));
    request.claims[0].evidence[0].excerpt = excerpt;
    request.caseMaterials[0].text = text + '。' + request.claims[0].evidence[1].excerpt;
    return runSelfCheck(request, deps);
  };
  const text = '日历共 42 日，扣除后核定为 35 个工作日';
  const report = await run(text, '核定为35个工作日');
  assert.equal(report.overall, 'pass');
  const check = report.checks.find(c => c.actual?.numeric);
  assert.equal(check.actual.numeric.start, text.indexOf('35'));
  assert.equal(check.actual.numeric.raw, '35 个工作日');
  assert.ok(report.textDiagnostic.includes(check.actual.numeric.conversion));
  for (const [source, excerpt] of [
    ['卷宗记载已过35个自然日'], ['卷宗记载已过1,035个工作日'],
    ['卷宗记载已过1,035个工作日', '35个工作日'], ['卷宗记载已过35个工作日', '卷宗记载已过35'],
  ]) {
    const result = await run(source, excerpt);
    assert.equal(result.overall, 'rejected', source);
    assert.ok(result.checks.some(c => !c.ok && c.code === 'evidence-anchor' && c.reason.includes('数值')));
  }
});
