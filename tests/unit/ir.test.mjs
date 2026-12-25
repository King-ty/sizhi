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
