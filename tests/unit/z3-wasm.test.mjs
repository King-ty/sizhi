import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  buildZ3SmtLibScript,
  buildZ3SolveRequest,
  remapSmtValues,
  smtTermToSmtLib,
} from '../../lib/z3/smt-term.ts';
import { generateZ3Bindings } from '../../lib/z3/generate.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const Z3_DIR = path.join(ROOT, 'public', 'wasm-z3');

async function loadZ3() {
  const mjs = path.join(Z3_DIR, 'z3_bridge.mjs');
  assert.ok(fs.existsSync(mjs), '缺少 public/wasm-z3/z3_bridge.mjs，请先运行 npm run build:z3-wasm');
  const factory = (await import(pathToFileURL(mjs).href)).default;
  const mod = await factory({ locateFile: (file) => path.join(Z3_DIR, file) });
  return (req) => {
    const { script, smtNames } = buildZ3SmtLibScript(req);
    const ptr = Number(mod.ccall('zs_solve', 'number', ['string', 'string', 'number'], [script, smtNames.join(','), 10_000]));
    assert.ok(ptr > 0, 'zs_solve 返回空指针');
    try {
      const parsed = JSON.parse(mod.UTF8ToString(ptr));
      if (parsed.status === 'sat') return { status: 'sat', values: remapSmtValues(parsed.values, smtNames, req.vars) };
      if (parsed.status === 'unsat') return { status: 'unsat' };
      return { status: 'unknown', reason: parsed.reason };
    } finally {
      mod._zs_free(ptr);
    }
  };
}

test('smtTermToSmtLib 生成合法 SMT-LIB 语法（负数/ite/cmp/逻辑运算）', () => {
  const term = {
    k: 'if',
    c: { k: 'cmp', op: '>=', a: { k: 'numVar', name: '天数' }, b: { k: 'int', v: 45 } },
    t: { k: 'int', v: 2 },
    f: { k: 'not', a: { k: 'and', as: [{ k: 'cmp', op: '<', a: { k: 'int', v: -3 }, b: { k: 'int', v: 0 } }] } },
  };
  const s = smtTermToSmtLib(term, (n) => (n === '天数' ? 'x0' : n));
  assert.equal(s, '(ite (>= x0 45) 2 (not (< (- 3) 0)))');
});

test('buildZ3SmtLibScript 与 remapSmtValues 映射变量名且隔离同名冲突', () => {
  const req = {
    vars: [{ name: 'a', sort: 'tri', lo: 0, hi: 2 }, { name: 'b', sort: 'int', lo: 0, hi: 100 }],
    assertions: [{ k: 'cmp', op: '==', a: { k: 'numVar', name: 'a' }, b: { k: 'numVar', name: 'b' } }],
  };
  const { script, smtNames } = buildZ3SmtLibScript(req);
  assert.deepEqual(smtNames, ['x0', 'x1']);
  assert.ok(script.includes('(declare-const x0 Int)'));
  assert.ok(script.includes('(assert (= x0 x1))'));
  assert.deepEqual(remapSmtValues({ x0: 2, x1: 2 }, smtNames, req.vars), { a: 2, b: 2 });
});

test('单线程 Z3 WASM 真实求解 sat/unsat、支持多轮 blocking 且不污染上下文', async () => {
  const solve = await loadZ3();
  const r1 = await solve({
    vars: [{ name: 'n', sort: 'int', lo: 10, hi: 30 }],
    assertions: [{ k: 'cmp', op: '==', a: { k: 'numVar', name: 'n' }, b: { k: 'int', v: 27 } }],
  });
  assert.deepEqual(r1, { status: 'sat', values: { n: 27 } });

  const r2 = await solve({
    vars: [{ name: 'n', sort: 'int', lo: 10, hi: 30 }],
    assertions: [
      { k: 'cmp', op: '>', a: { k: 'numVar', name: 'n' }, b: { k: 'int', v: 40 } },
    ],
  });
  assert.equal(r2.status, 'unsat');

  const rule = {
    format: 'rule-sandbox-rule', id: 'r', title: '虚构草案',
    vars: [{ id: 'd', label: '天数', type: 'int' }],
    when: [{ kind: 'cmp', op: '>', left: { kind: 'var', name: 'd' }, right: { kind: 'int', value: 20 } }],
    unless: [], then: 'established', effectKind: 'permission',
  };
  const req = buildZ3SolveRequest(rule, [], 'draft-yes');
  const gen = await generateZ3Bindings(rule, (q) => solve(q), { target: 'draft-yes', count: 5, numericBounds: { d: { lo: 0, hi: 60 } } });
  assert.equal(gen.bindings.length, 5);
  for (const b of gen.bindings) {
    assert.ok(typeof b.d === 'number' && b.d > 20 && b.d <= 60);
  }
  assert.ok(req.vars.length >= 1);
});

test('Z3 不限结论时保留 9 组，未确定可单独选取，数值范围不会被旧默认值截断', async () => {
  const solve = await loadZ3();
  const rule = { vars: ['x1', 'x2'].map(id => ({ id, type: 'tri' })), when: [{ kind: 'var', name: 'x1' }], unless: [], then: 'established' };
  const any = await generateZ3Bindings(rule, solve, { target: 'draft-any', count: 12 });
  assert.equal(any.bindings.length, 9);
  assert.equal(any.exhausted, true);
  const unknown = await generateZ3Bindings(rule, solve, { target: 'draft-unknown', count: 12 });
  assert.equal(unknown.bindings.length, 3);
  assert.ok(unknown.bindings.every(b => b.x1 === 'undetermined'));
  const ints = await generateZ3Bindings({ ...rule, vars: [{ id: 'n', type: 'int' }], when: [] },
    solve, { target: 'draft-any', numericBounds: { n: { lo: 3000, hi: 3000 } }, count: 2 });
  assert.deepEqual(ints.bindings, [{ n: 3000 }]);
});

test('真实 Z3 WASM 与旧版和三分支解释器在 270 组上逐项一致', async () => {
  const { draftConclusionTerm, triToSmtInt } = await import('../../lib/z3/smt-term.ts');
  const { evalRule, TRI_ORDER } = await import('../../lib/ir/eval.ts');
  const solve = await loadZ3();
  const names = ['condition', 'exception'];
  const eq = (a, t) => ({ k: 'cmp', op: '==', a, b: { k: 'int', v: triToSmtInt(t) } });
  let count = 0;
  for (const then of TRI_ORDER) {
    const legacy = {
      format: 'rule-sandbox-rule', id: 'test', title: '对拍', effectKind: 'duty',
      vars: names.map(id => ({ id, label: id, type: 'tri' })), then,
      when: [{ kind: 'var', name: names[0] }], unless: [{ kind: 'var', name: names[1] }],
    };
    const rules = [legacy, ...TRI_ORDER.flatMap(other => TRI_ORDER.map(exception => ({ ...legacy, else: other, exception })))];
    for (const rule of rules) {
      const term = draftConclusionTerm(rule);
      const differences = [];
      for (const condition of TRI_ORDER) for (const exception of TRI_ORDER) {
        const answer = evalRule(rule, { condition, exception }).conclusion;
        differences.push({ k: 'and', as: [
          eq({ k: 'numVar', name: names[0] }, condition), eq({ k: 'numVar', name: names[1] }, exception),
          { k: 'not', a: eq(term, answer) },
        ] });
        count++;
      }
      const result = await solve(buildZ3SolveRequest(rule, [{ k: 'or', as: differences }], 'draft-any'));
      assert.equal(result.status, 'unsat', JSON.stringify({ rule, result }));
    }
  }
  assert.equal(count, 270);
});

test('深层否定仅生成线性数量的局部绑定，真实 Z3 能回答相反的两个目标', async () => {
  const solve = await loadZ3();
  let term = { kind: 'var', name: 'local1' };
  for (let i = 0; i < 60; i++) term = { kind: 'not', arg: term };
  const rule = {
    vars: [{ id: 'local1', type: 'tri' }], then: 'established', else: 'negated',
    exception: 'undetermined', when: [term], unless: [],
  };
  const forced = { k: 'cmp', op: '==', a: { k: 'numVar', name: 'local1' }, b: { k: 'int', v: 2 } };
  for (const [target, expected] of [['draft-yes', 'sat'], ['draft-no', 'unsat']]) {
    const req = buildZ3SolveRequest(rule, [forced], target);
    const { script } = buildZ3SmtLibScript(req);
    assert.ok(script.length < 6000);
    assert.match(script, /let \(\(local1 /);
    assert.equal((await solve(req)).status, expected);
  }
});
