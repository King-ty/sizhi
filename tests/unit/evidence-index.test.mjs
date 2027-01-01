import test from 'node:test';
import assert from 'node:assert/strict';
import { indexText, normWs } from '../../lib/verify/text.ts';
import { matchNumber, numberIndex, indexNumbers } from '../../lib/verify/numbers.ts';
import { checkEvidence } from '../../lib/selfcheck/evidence.ts';

test('out-of-order and repeated excerpts agree with cold scans, including truncations and clocks', () => {
  const text = '📝甲项135个工作日。\n乙项 35 个工作日。末日提交 11:00，截止 24:00。另有1,035元和1小时20分钟。';
  const values = numberIndex(text), material = indexText(text);
  const units = new Set(['minuteOfDay', 'workday', 'fen', 'minute']);
  for (const [raw, unit, n] of [
    ['末日提交 11:00', 'minuteOfDay', 660], ['1小时20分钟', 'minute', 80], ['35个工作日', 'workday', 35],
    ['1,035', 'yuan', 1035], ['24:0', 'minuteOfDay', 1440], ['11:00，截止 24:00', 'minuteOfDay', 1440],
    ['📝甲项135个工作日', 'workday', 135], ['乙项 35 个工作日', 'workday', 35], ['分钟', 'minute', 20],
  ]) {
    const spans = [...material.spans(normWs(raw))];
    assert.ok(spans.length);
    for (const { start, end } of spans) {
      assert.equal(normWs(text.slice(start, end)), normWs(raw));
      assert.deepEqual(matchNumber(values, n, unit, start, end), matchNumber(text, n, unit, start, end));
      assert.deepEqual(indexNumbers(values, start, end, units), indexNumbers(text, start, end, units));
    }
  }
});

test('one request cannot supply another request with a cached record under the same id', () => {
  const specs = new Map([['model', { params: [{ kind: 'int', unit: 'workday' }] }]]);
  const excerpt = '本项用时35个工作日';
  const claims = [{ modelId: 'model', id: 'A', args: [35], evidence: [{ materialId: 'm', argIndex: 0, excerpt }] }];
  for (const text of [excerpt, '本项用时135个工作日', '其他记录。' + excerpt]) {
    const checks = [];
    checkEvidence({ claims, caseMaterials: [{ id: 'm', text }] }, specs, checks);
    assert.equal(checks[0].ok, text.includes(excerpt));
    if (checks[0].ok) assert.equal(checks[0].actual.start, text.indexOf(excerpt));
  }
});
