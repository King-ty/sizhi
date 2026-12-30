import assert from 'node:assert/strict';
import test from 'node:test';
import { indexNumbers, matchNumber } from '../../lib/verify/numbers.ts';

test('连续时长只支持整段的精确总数，完整保留证据范围', () => {
  const text = '记录📝耗时48小时1分钟。';
  const full = matchNumber(text, 2881, 'minute');
  assert.equal(full.ok, true);
  assert.equal(full.match.raw, '48小时1分钟');
  assert.equal(text.slice(full.match.start, full.match.end), full.match.raw);
  assert.match(full.match.conversion, /48 × 60 \+ 1 = 2881分钟/);
  for (const v of [1, 2880]) assert.equal(matchNumber(text, v, 'minute').ok, false);
  assert.equal(matchNumber(text, 2880, 'minute', 0, text.indexOf('1分钟')).ok, false);
  assert.equal(matchNumber(text, 1, 'minute', text.indexOf('1分钟')).ok, false);
  const index = indexNumbers(text, 0, text.length, new Set(['minute', 'hour', 'second']));
  assert.deepEqual([...index.get('minute').keys()], [2881]);
  assert.equal(index.get('hour').size, 0);
  assert.equal(index.get('second').get(172860).raw, '48小时1分钟');
  assert.equal(
    indexNumbers(text, 0, text.indexOf('1分钟'), new Set(['minute'])).get('minute').size,
    0,
  );
});

test('组合时长只合并相邻且有序的小时、分钟和秒', () => {
  for (const [raw, n, unit] of [
    ['1 小时 30 分钟', 90, 'minute'],
    ['一小时三十分钟', 90, 'minute'],
    ['２小时 ０分钟 ５秒', 7205, 'second'],
    ['1小时 1秒', 3601, 'second'],
    ['2分钟60秒', 3, 'minute'],
    ['0.5小时30分钟', 1, 'hour'],
    ['48小时', 2880, 'minute'],
    ['1小时，另30分钟，共90分钟', 90, 'minute'],
  ])
    assert.equal(matchNumber(raw, n, unit).ok, true, raw);
  for (const [raw, n, unit = 'minute'] of [
    ['1小时30秒', 60],
    ['1小时30秒', 61],
    ['1小时，另30分钟', 90],
    ['１小时 至 ３０分钟', 90],
    ['1小时30分钟至2小时30分钟', 90],
    ['1小时30分钟至2小时30分钟', 150],
    ['约1小时30分钟', 90],
    ['1小时30分钟左右', 30],
    ['1小时1小时', 60],
    ['30分钟1小时', 90],
    ['1小时-30分钟', 30],
    ['12时30分钟', 30],
    ['2小时30分', 120],
    ['1小时半', 60],
    ['1小时又30分钟', 30],
    ['1小时又30分钟', 60],
    ['1小时30分钟以内', 90],
    ['1天2小时', 120],
    ['10时30分', 630],
    ['10:30', 630],
    ['1天2小时', 1560],
    ['1小时30分钟', 1, 'hour'],
    ['9007199254740991小时1分钟', 1],
    ['1小时30分钟', 30, 'fen'],
  ])
    assert.equal(matchNumber(raw, n, unit).ok, false, raw);
});
