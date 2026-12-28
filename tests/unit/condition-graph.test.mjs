import test from 'node:test';
import assert from 'node:assert/strict';
import { conditionGraph, projectConditions } from '../../lib/ir/condition-graph.ts';
import { editCondition } from '../../lib/ir/condition-edit.ts';
import { references } from '../../lib/logic-builder/references.ts';
import { evalRule, TRI_ORDER } from '../../lib/ir/eval.ts';
import { draftIssue } from '../../lib/ir/validate.ts';
import { ruleToZhLines } from '../../lib/ir/print.ts';
import { makeBackup, parseBackupJson } from '../../web/state.ts';

const v = name => ({ kind: 'var', name });
const pass = { kind: 'or', args: [v('card'), v('invite')] };
const admission = { kind: 'and', args: [pass, v('book')] };
const rule = {
  format: 'rule-sandbox-rule', title: '虚构入场', id: 'gate', effectKind: 'permission',
  vars: ['card', 'invite', 'book'].map((id, i) => ({ id, type: 'tri', label: ['会员卡', '邀请函', '已预约'][i] })),
  when: [admission], unless: [], then: 'established', else: 'negated', exception: 'undetermined',
};
function save(draft) {
  return parseBackupJson(JSON.stringify(makeBackup({ rule: draft, selectedModelId: 'm', mapping: null, engine: 'wasm' }))).rule;
}
function edit(draft, id, action, use) {
  return editCondition(draft, conditionGraph(draft), id, action, use);
}

test('两次往返保留 OR 两个分支、AND 和 27 种取值，适用和例外单独核验', () => {
  for (const side of ['when', 'unless']) {
    const original = { ...rule, when: [], unless: [], [side]: [admission] };
    const graph = conditionGraph(original);
    const stored = save(save({ ...original, conditionGraph: graph }));
    assert.deepEqual(conditionGraph(stored), graph);
    assert.deepEqual(stored[side], [admission]);
    assert.equal(draftIssue(stored), null);
    let checked = 0;
    for (const card of TRI_ORDER) for (const invite of TRI_ORDER) for (const book of TRI_ORDER) {
      const binding = { card, invite, book };
      const rank = x => TRI_ORDER.indexOf(x);
      const input = Math.max(Math.min(rank(card), rank(invite)), rank(book));
      const expected = side === 'when' ? TRI_ORDER[input] : (input === 2 ? 'established' : 'undetermined');
      assert.deepEqual(evalRule(stored, binding), evalRule(original, binding));
      assert.equal(evalRule(stored, binding).conclusion, expected);
      checked++;
    }
    assert.equal(checked, 27);
    const changed = edit(stored, 'c4', { kind: 'value', expr: v('book') });
    assert.deepEqual(changed[side][0].args, [{ kind: 'or', args: [v('card'), v('book')] }, v('book')]);
    assert.deepEqual(stored[side], [admission]);
  }
  assert.match(ruleToZhLines({ ...rule, when: [pass, v('book')] }).join(''), /（（会员卡） 或 （邀请函）） 且 已预约/);
});

test('不同出口可复用、局部修改、同时修改及删除，重复文本不会自行建立引用', () => {
  const draft = edit(rule, 'unless', { kind: 'connect', from: 'c2' });
  const stored = save(save(draft));
  const uses = references(stored.conditionGraph, 'c4');
  assert.deepEqual(uses.map(u => u.output), ['when', 'unless']);
  const action = { kind: 'value', expr: v('book') };
  const local = save(edit(stored, 'c4', action, uses[1]));
  assert.deepEqual(local.when, rule.when);
  assert.deepEqual(local.unless[0].args, [v('card'), v('book')]);
  const both = save(edit(stored, 'c4', action));
  assert.deepEqual(both.when[0].args[0], local.unless[0]);
  assert.deepEqual(both.unless, local.unless);
  const cut = edit(stored, 'unless', { kind: 'remove', edge: uses[1].path.at(-1) });
  assert.deepEqual(cut.conditionGraph, conditionGraph(rule));
  const fresh = conditionGraph({ ...rule, unless: [pass] });
  assert.equal(references(fresh, 'c2').length, 1);
});

test('拒绝自环、错误连接、重复端口与图树不一致，保留旧稿扩展信息', () => {
  assert.throws(() => edit(rule, 'c2', { kind: 'connect', from: 'c2' }), /回路/);
  assert.throws(() => edit(rule, 'c2', { kind: 'connect', from: 'c1' }), /回路/);
  assert.throws(() => edit(rule, 'c1', { kind: 'connect', from: 'when' }), /出口/);
  const graph = conditionGraph(rule);
  assert.throws(() => save({ ...rule, when: [pass], conditionGraph: graph }), /不一致/);
  graph.edges[3].toSlot = '1';
  assert.throws(() => projectConditions(graph), /端口/);
  const old = { ...rule, when: [{ ...pass, annotation: '原始标记' }] };
  assert.equal(conditionGraph(old).nodes[2].kind, 'readonly');
  assert.throws(() => edit(old, 'c1', { kind: 'value', expr: v('book') }), /只读/);
  assert.deepEqual(save(edit(old, 'unless', { kind: 'add', expr: v('card') })).when, old.when);
});

test('包裹、蕴含的左右端口、非、整数与变量比较和替换输入', () => {
  const base = { ...rule, vars: [...rule.vars, { id: 'n', label: '天数', type: 'int', unit: 'day' }] };
  const cmp = { kind: 'cmp', op: '<', left: { kind: 'int', value: -4 }, right: v('n') };
  const wrap = edit(base, 'c1', { kind: 'wrap', op: 'implies', extra: cmp });
  assert.deepEqual(save(wrap).when, [{ kind: 'implies', left: admission, right: cmp }]);
  const neg = edit(wrap, 'c1', { kind: 'wrap', op: 'not', extra: null });
  assert.deepEqual(save(neg).when[0].arg, wrap.when[0]);
  const positive = edit(neg, 'c1', { kind: 'unwrap', edge: neg.conditionGraph.edges.at(-1).id });
  assert.deepEqual(save(positive).when, wrap.when);
  const rewired = edit(base, 'c1', { kind: 'connect', from: 'c4', edge: 'e5' });
  assert.deepEqual(save(rewired).when[0].args[1], v('invite'));
});
