import test from 'node:test';
import assert from 'node:assert/strict';
import { andTri, evalExpr, evalRule, impliesTri, notTri, orTri } from '../../lib/ir/eval.ts';
import { exprToZh, ruleToZhLines } from '../../lib/ir/print.ts';

test('Kleene three-valued truth tables never collapse unknown to false', () => {
  assert.equal(andTri(['established', 'undetermined']), 'undetermined');
  assert.equal(andTri(['undetermined', 'negated']), 'negated');
  assert.equal(orTri(['negated', 'undetermined']), 'undetermined');
  assert.equal(orTri(['undetermined', 'established']), 'established');
  assert.equal(notTri('undetermined'), 'undetermined');
  assert.equal(impliesTri('undetermined', 'established'), 'established');
  assert.equal(impliesTri('undetermined', 'negated'), 'undetermined');
});

test('draft rule evaluation enforces exception priority and missing info', () => {
  const rule = {
    format: 'rule-sandbox-rule',
    id: 'demo',
    title: '示例罚款规则',
    vars: [
      { id: 'days', label: '天数', type: 'int', unit: 'day' },
      { id: 'approved', label: '已获批准', type: 'tri' },
    ],
    when: [{ kind: 'cmp', op: '>', left: { kind: 'var', name: 'days' }, right: { kind: 'int', value: 20 } }],
    unless: [{ kind: 'var', name: 'approved' }],
    then: 'established',
    effectKind: 'penalty',
  };
  assert.equal(evalRule(rule, { days: 25, approved: 'negated' }).conclusion, 'established');
  assert.equal(evalRule(rule, { days: 25, approved: 'established' }).conclusion, 'negated');
  assert.equal(evalRule(rule, { days: 10, approved: 'negated' }).conclusion, 'negated');
  assert.equal(evalRule(rule, { approved: 'negated' }).conclusion, 'undetermined');
  assert.equal(evalRule(rule, { days: 25, approved: 'undetermined' }).conclusion, 'undetermined');
  assert.equal(evalExpr({ kind: 'cmp', op: '<=', left: { kind: 'var', name: 'x' }, right: { kind: 'int', value: 5 } }, {}).valueOf(), 'undetermined');
  assert.ok(ruleToZhLines(rule).length >= 4);
  assert.match(exprToZh(rule.when[0], rule.vars), /天数/);
});

const tri = ['negated', 'undetermined', 'established'];
const base = {
  format: 'rule-sandbox-rule', id: 'attendance', title: '虚构全勤奖', effectKind: 'permission',
  vars: [{ id: 'late', label: '迟到', type: 'tri' }, { id: 'failure', label: '打卡系统故障', type: 'tri' }],
  when: [{ kind: 'var', name: 'late' }],
  unless: [{ kind: 'var', name: 'failure' }], then: 'negated',
};

test('全勤奖的例外优先，未知只消去相同的分支结果', () => {
  const rule = { ...base, else: 'established', exception: 'undetermined' };
  const outcome = (late, failure = 'negated', r = rule) => evalRule(r, { late, failure }).conclusion;
  assert.equal(outcome('established'), 'negated');
  assert.equal(outcome('negated'), 'established');
  assert.equal(outcome('undetermined'), 'undetermined');
  for (const late of tri) {
    assert.equal(outcome(late, 'established'), 'undetermined');
    assert.equal(outcome(late, 'undetermined'), 'undetermined');
    assert.equal(outcome(late, 'undetermined', { ...base, else: 'negated', exception: 'negated' }), 'negated');
  }
  assert.equal(outcome('negated', 'established', { ...rule, exception: 'negated' }), 'negated');
  assert.match(ruleToZhLines(rule).join('\n'), /else.*成立[\s\S]+exception.*待核（信息不足）/);
});

test('枚举 27 种分支设置的 243 组输入，并独立对照 27 组旧规则语义', () => {
  const definite = value => value === 'undetermined' ? ['negated', 'established'] : [value];
  for (const then of tri) for (const late of tri) for (const failure of tri) {
    const legacy = { ...base, then };
    const expected = late === 'negated' || failure === 'established' ? 'negated'
      : late === 'established' && failure === 'negated' ? then : 'undetermined';
    assert.equal(evalRule(legacy, { late, failure }).conclusion, expected);
    for (const otherwise of tri) for (const exception of tri) {
      const rule = { ...legacy, else: otherwise, exception };
      const possibilities = new Set();
      for (const a of definite(late)) for (const b of definite(failure)) {
        possibilities.add(b === 'established' ? exception : a === 'established' ? then : otherwise);
      }
      assert.equal(evalRule(rule, { late, failure }).conclusion,
        possibilities.size === 1 ? [...possibilities][0] : 'undetermined');
    }
  }
});

test('备份版本记录分支语义，错误版本和残缺分支拒绝导入', async () => {
  const { makeBackup, parseBackupJson } = await import('../../web/state.ts');
  const one = makeBackup({ rule: base, selectedModelId: 'example', mapping: null, engine: 'wasm' });
  const two = makeBackup({ ...one, rule: { ...base, else: 'negated', exception: 'negated' } });
  const restore = item => parseBackupJson(JSON.stringify(item));
  assert.equal(one.version, 1);
  assert.equal(two.version, 2);
  assert.equal(evalRule(restore(one).rule, { failure: 'negated' }).conclusion, 'undetermined');
  assert.equal(evalRule(restore(two).rule, { failure: 'negated' }).conclusion, 'negated');
  assert.throws(() => restore({ ...one, version: 2 }), /版本/);
  assert.throws(() => restore({ ...two, version: 1 }), /版本/);
  for (const bad of [undefined, false, 'no', null]) {
    assert.throws(() => restore({ ...two, rule: { ...two.rule, exception: bad } }), /exception/);
  }
});
