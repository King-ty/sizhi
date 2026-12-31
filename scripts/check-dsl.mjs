// Run through both compiled model bridges. A matching pair of wrong answers must fail as well.
import assert from 'node:assert/strict';
import { getNodeRuntimeDeps } from '../cli/node-runtime.mjs';
import { runSelfCheck } from '../lib/selfcheck/engine.ts';

/** @typedef {import('../lib/bridge/types.ts').JsonValue} JsonValue */
/** @param {JsonValue} value */
const lit = value => ({ op: 'lit', value });
/** @param {JsonValue} a @param {JsonValue} b @param {string} [cmpOp] */
const cmp = (a, b, cmpOp = '==') => ({ op: 'cmp', cmpOp, args: [a, b] });

const calendarId = 'CnLaw.Semantics.CivilCommercial.TrademarkLaw.ExaminationAndOpposition.art33OppositionStandingAndWindow';
const facts = {
  publicationDate: { year: 2025, month: 1, day: 1 },
  filingDate: { year: 2025, month: 4, day: 2 },
  filingClock: [660, 1440], isPriorRightHolderOrInterested: 'negated',
  assertsRelativeGround: 'negated', assertsAbsoluteGround: 'established',
};
const excerpts = [
  '模拟日历中2025年4月1日的性质尚未核实，其他日期按工作日处理',
  '2025年1月1日公告，2025年4月2日提出，提交时间为当日第660分钟，截止时间为当日第1440分钟，仅主张绝对事由，并非在先权利人或利害关系人',
];

/** @param {JsonValue} cond */
function calendar(cond) {
  return { op: 'if', cond, then: lit('unknown'), else: lit('workday') };
}

export async function checkDslParity() {
  const runtimes = await Promise.all(['native', 'wasm'].map(engine => getNodeRuntimeDeps(engine)));
  const date = { year: 2025, month: 4, day: 1 };
  const reversed = { day: 1, month: 4, year: 2025 };
  const changed = { ...date, day: 2 };
  for (const deps of runtimes) {
    /** @param {JsonValue} cond @param {boolean} expected */
    async function check(cond, expected) {
      const r = await deps.bridge.run(calendarId, [calendar(cond), facts]);
      assert.equal(r.status, 'ok', JSON.stringify(r));
      assert.equal(r.result, expected ? 'undetermined' : 'negated', JSON.stringify(cond));
    }
    const unselected = { op: 'if', cond: lit(false), then: lit('unknwon'), else: lit('workday') };
    const badField = { op: 'field', field: 'invalidDate', arg: { op: 'arg', index: 0 } };
    const missing = await deps.bridge.run(calendarId, [facts]);
    assert.equal(missing.status, 'error');
    assert.equal(missing.result, undefined);
    for (const value of ['unknown', 'workday']) {
      const run = await deps.bridge.run(calendarId, [lit(value), facts]);
      assert.equal(run.status, 'ok');
      assert.equal(run.result, value === 'workday' ? 'negated' : 'undetermined');
    }
    /** @type {JsonValue[]} */
    const invalid = [
      null, { op: 'lit' }, lit(null), lit('unknwon'), unselected, calendar(cmp(badField, lit(1))), calendar(lit('undetermined')),
      { op: 'not', arg: { op: 'not', arg: lit('workday') } },
    ];
    for (const expr of invalid) {
      const run = await deps.bridge.run(calendarId, [expr, facts]);
      assert.equal(run.status, 'error', JSON.stringify(expr));
      assert.equal(run.inputError, 'formula');
      assert.equal(run.result, undefined);
      assert.match(run.message || '', /公式 \$\[0\]/);
    }
    const claim = {
      modelId: calendarId, expectedConclusion: 'negated',
      evidence: excerpts.map((excerpt, argIndex) => ({ excerpt, argIndex, materialId: 'm' })),
    };
    for (const expr of [unselected, calendar(lit('undetermined'))]) {
      const rejected = await runSelfCheck({
        claims: [{ ...claim, id: 'A', args: [expr, facts] }, { ...claim, id: 'B', args: [lit('workday'), facts] }],
        conclusion: 'negated', logic: { op: 'var', id: 'A' },
        caseMaterials: [{ id: 'm', text: '虚构复核记录。' + excerpts.join('。') + '。' }],
      }, deps);
      assert.equal(rejected.overall, 'rejected');
      assert.deepEqual(rejected.checks.filter(c => c.code === 'model-truth').map(c => c.ok), [false, true]);
      assert.match(rejected.checks[0].reason, /claims\[0\]\.args\[0\]/);
      assert.match(rejected.checks.find(c => c.code === 'logic-validity')?.reason || '', /缺少模型输出/);
      assert.deepEqual(rejected.reproducibility.modelOutputs, { B: 'negated' });
      assert.deepEqual(rejected.keyFacts, { critical: [], irrelevant: [] });
    }
    const approval = 'CnLaw.Semantics.EthnicRegionalAutonomy.Organs.regional';
    /** @param {JsonValue} arg */
    const bool = arg => ({ op: 'toBool', arg });
    for (const expr of [bool(lit('undetermined')), { op: 'toTri', arg: bool(lit('undetermined')) },
      bool({ op: 'not', arg: lit('undetermined') }), bool({ op: 'and', args: [lit(true), lit('undetermined')] })]) {
      const invalid = await deps.bridge.run(approval, ['established', expr]);
      assert.equal(invalid.inputError, 'formula');
      assert.match(invalid.message || '', /toBool.*未确定/);
      const rejected = await runSelfCheck({
        claims: [{ id: 'approval', modelId: approval, args: ['established', expr], expectedConclusion: 'negated' }],
        conclusion: 'negated', logic: { op: 'var', id: 'approval' },
      }, deps);
      assert.equal(rejected.overall, 'rejected');
      assert.deepEqual(rejected.reproducibility.modelOutputs, {});
      assert.match(rejected.checks[0].reason, /claims\[0\]\.args\[1\].*toBool/);
    }
    /** @type {[JsonValue, string][]} */
    const legal = [
      [lit('undetermined'), 'undetermined'], [bool(lit('established')), 'established'],
      [bool(lit('negated')), 'negated'], [bool(lit(true)), 'established'], [bool(lit(false)), 'negated'],
      [bool(cmp(lit('undetermined'), lit('established'))), 'negated'],
      [bool({ op: 'and', args: [lit(false), lit('undetermined')] }), 'negated'],
      [bool({ op: 'or', args: [lit(true), lit('undetermined')] }), 'established'],
    ];
    for (const [expr, expected] of legal) {
      const valid = await deps.bridge.run(approval, ['established', expr]);
      assert.equal(valid.status, 'ok', valid.message);
      assert.equal(valid.result, expected);
    }
    const refund = 'CnLaw.Semantics.PropertyPrepayment.refundRunBinding';
    const ctx = { ended: true, ownerClaim: true, terminationDay: 10 };
    const segment = { startDay: 10, endDay: 20, advanceFen: 6000, provided: false, bar949: false, eligible950: false };
    /** @param {string} op @param {...JsonValue} terms */
    const calc = (op, ...terms) => ({ op, args: terms.map(t => typeof t === 'number' ? lit(t) : t) });
    /** @type {[JsonValue, number][]} */
    const arithmetic = [
      [calc('add', 1000, 2000, 3000), 6000], [calc('add', 1000, 2000, 100), 3100],
      [calc('add', calc('add', 1000, 2000), 3000), 6000], [calc('mul', 10, 20, 30), 6000],
      [calc('mul', calc('mul', 10, 20), 30), 6000], [calc('div', 6000, 3), 2000],
      [calc('sub', 100, 100), 0], [calc('div', 0, 10), 0], [calc('mul', 2, 3, 0), 0],
      [calc('add', 100, 200, { op: 'field', arg: { op: 'arg', index: 1 }, field: 'startDay' }), 310],
    ];
    for (const [expr, expected] of arithmetic) {
      const run = await deps.bridge.run(refund, [ctx, segment, expr]);
      assert.equal(run.status, 'ok', run.message);
      assert.equal(run.result, expected, JSON.stringify(expr));
    }
    for (const expr of [
      calc('add', 100, 200, { op: 'field', arg: { op: 'arg', index: 1 }, field: 'advanceFen' }),
      calc('div', 6000, { op: 'field', arg: { op: 'arg', index: 1 }, field: 'startDay' }),
      calc('div', 6000, 0), calc('div', 6000, calc('sub', 100, 100)), calc('sub', 6000, 2000, 1000),
      calc('div', 6000, 2, 3), calc('add'), calc('add', 1), calc('mul', 2), calc('sub', 2), calc('div', 2),
    ]) {
      const run = await deps.bridge.run(refund, [ctx, segment, expr]);
      assert.equal(run.inputError, 'formula', JSON.stringify(expr));
      assert.match(run.message || '', /\$\[2\]\.args/);
      assert.equal(run.result, undefined);
    }
    for (const order of ['012', '021', '102', '120', '201', '210']) {
      const day = Object.fromEntries([...order].map(i => Object.entries(date)[Number(i)]));
      const cond = cmp({ op: 'arg', index: 0 }, lit(day));
      await check(cond, true);
      const claim = {
        id: 'A', modelId: calendarId, args: [calendar(cond), facts], expectedConclusion: 'negated',
        evidence: excerpts.map((excerpt, argIndex) => ({ excerpt, argIndex, materialId: 'm' })),
      };
      const report = await runSelfCheck({
        claims: [claim], conclusion: 'negated', logic: { op: 'var', id: 'A' },
        caseMaterials: [{ id: 'm', text: '虚构复核记录。' + excerpts.join('。') + '。' }],
      }, deps);
      assert.equal(report.overall, 'rejected', order);
    }
    /** @type {[JsonValue, JsonValue, boolean][]} */
    const pairs = [
      [date, reversed, true], [date, changed, false],
      [{ date, items: [date, null] }, { items: [reversed, null], date: reversed }, true],
      [[1, 2], [2, 1], false], [[1], [1, 2], false], [{ x: null }, {}, false],
      [{ x: 1 }, { y: 1 }, false], [1, '1', false], [false, 0, false],
      [null, null, true], [[1, null, true], [1, null, true], true],
    ];
    for (const [a, b, equal] of pairs) {
      await check(cmp(lit(a), lit(b)), equal);
      await check(cmp(lit(a), lit(b), '!='), !equal);
    }
    for (const other of [reversed, changed]) {
      const merged = { op: 'if', cond: lit('undetermined'), then: lit(date), else: lit(other) };
      await check(cmp(merged, lit(date)), other === reversed);
    }
  }
  console.log('[parity] 两种引擎各通过 6 种日期排列的试算与自证、24 组结构比较。');
}
