import { mappingIssue, buildModelArgs } from '../../lib/collide/mapping.ts';
import { resolvedUnit } from '../../lib/bridge/quantity.ts';
import test from 'node:test';
import path from 'node:path';
import { loadUnitRegistry } from '../../scripts/quantity-table.ts';
import assert from 'node:assert/strict';
import { applyUnitRegistry, numericSlots } from '../../scripts/quantity-coverage.ts';
import { matchNumber } from '../../lib/verify/numbers.ts';

const nat = name => ({ name, typeLabel: 'Nat', kind: 'int' });
const request = () => ({
  id: 'Sample.issue', lawId: 'sample', module: 'Sample', article: '1',
  externalFacts: '天气记录和核定金额',
  params: [{ index: 0, originalName: 'amount', originalType: 'Nat', ...nat('p0') }],
});
const review = model => ({ reviewedAt: 'v2', entries: [...numericSlots(model)].map(({ key, signature }) =>
  ({ key, signature, unit: 'fen', basis: 'Sample.issue, explicit cent amounts' })) });
const apply = (m, table) => applyUnitRegistry([m], table, 'v2');
const upstream = (m, unit) => {
  Object.assign(m.params[0], { unit, unitSource: { source: 'upstream', basis: 'sample annotation' } });
  return m;
};

test('numeric slots are exact, never guessed from the source or similarly named fields', () => {
  const m = request(), table = review(m);
  const report = apply(m, table);
  assert.equal(report.complete, true);
  assert.equal(m.params[0].unit, 'fen');
  for (const change of [
    m => { m.params[0].originalName = 'Amount'; }, m => { m.params[0].originalType = 'Int'; },
    m => { m.params.unshift({ ...nat('amount'), index: 0 }); }, m => { m.externalFacts += '天'; },
    m => { m.params[0].name = 'amountFen'; },
  ]) {
    const other = request();
    change(other);
    const updated = apply(other, table);
    assert.equal(updated.complete, false);
    assert.equal(updated.slots[0].status, 'stale');
    assert.equal(other.params[0].unit, undefined);
  }
  const empty = request();
  assert.equal(apply(empty, review({ ...empty, params: [] })).unresolved, 1);
  assert.equal(empty.params[0].unitStatus, 'missing');
  const renamed = apply({ ...request(), id: 'another' }, table);
  assert.deepEqual(renamed.obsolete, ['Sample.issue/0']);
  assert.equal(renamed.slots[0].status, 'missing');
  assert.equal(apply(request(), { ...table, entries: [...table.entries, ...table.entries] }).complete, false);
});

test('require a nonempty audit reviewed against this upstream revision', () => {
  const m = request(), table = review(m);
  assert.equal(applyUnitRegistry([], { reviewedAt: 'v2', entries: [] }, 'v2').complete, false);
  assert.equal(applyUnitRegistry([m], table, 'v3').complete, false);
  assert.equal(applyUnitRegistry([m], { ...table, reviewedAt: 'v3' }, 'v3').complete, true);
});

test('adopt an explicit upstream annotation, prune a redundant row and block conflicts', () => {
  const table = review(request()), m = request();
  const old = apply(m, table);
  const migrated = apply(upstream(request(), 'fen'), table);
  assert.deepEqual(migrated.redundant, [table.entries[0].key]);
  assert.equal(migrated.local, 0);
  assert.equal(migrated.upstream, 1);
  const clean = apply(upstream(request(), 'fen'), { ...table, entries: [] });
  assert.equal(clean.complete, true);
  assert.equal(clean.slots[0].unit, old.slots[0].unit);
  const conflict = apply(upstream(request(), 'day'), table);
  assert.equal(conflict.slots[0].status, 'conflict');
  assert.equal(conflict.local + conflict.upstream, 0);
  for (const text of ['拟处罚人民币30元', '拟处罚3000分钱', '记录3000天', '计期3000个工作日', '另一笔20元']) {
    const hit = matchNumber(text, 3000, clean.slots[0].unit);
    assert.equal(hit.ok, ['拟处罚人民币30元', '拟处罚3000分钱'].includes(text), text);
    assert.deepEqual(hit, matchNumber(text, 3000, old.slots[0].unit));
  }
});

test('walk every case and function position, with a separate result per table key', () => {
  const m = request();
  m.params = [
    { kind: 'adt', cases: ['a', 'b'].map(tag => ({ tag, fields: [nat('value')] })) },
    { kind: 'fn-expr', args: [nat('arg'), nat('arg')], ret: nat('result') },
    { kind: 'fun-table', domainKeys: ['x', 'y'], ret: nat('result') },
    { kind: 'tuple', items: [{ kind: 'list', element: { kind: 'option-int', item: nat('n') } }, nat('b')] },
    { kind: 'sum', left: { kind: 'option', item: nat('n') }, right: { kind: 'fin' } },
  ];
  const table = review(m);
  table.entries.find(r => r.key.endsWith('/key/y')).unit = 'day';
  const report = apply(m, table);
  assert.equal(report.total, 11);
  assert.equal(report.local, report.total);
  assert.equal(m.params[2].returnsByKey.x.unit, 'fen');
  assert.equal(m.params[2].returnsByKey.y.unit, 'day');
  assert.equal(m.params[3].items[0].element.item.unit, 'fen');
});

test('calendar keys, workday ordinals and day ordinals retain their own dimensions', () => {
  const examples = [
    ['日期编码为20210101', 'ymdKey', 20210101], ['日期序号为30', 'dayIndex', 30],
    ['累计工作日序号是30', 'workdayIndex', 30], ['30个工作日', 'workday', 30],
    ['分子为30', 'numerator', 30], ['分母为30', 'denominator', 30],
    ['30届', 'termCount', 30], ['时刻序号为30', 'instant', 30], ['状态码30', 'statusCode', 30],
    ['30出资或股份单位', 'holdingUnit', 30], ['30采伐限额单位', 'quotaUnit', 30],
    ['30网目刻度', 'meshUnit', 30], ['30统一时长单位', 'periodUnit', 30],
    ['坡度为30度', 'degree', 30], ['倾角30°', 'degree', 30],
    ['年折算日数减一为364', 'yearDaysMinusOne', 364], ['年折算单位数减一为364', 'yearScaleMinusOne', 364],
    ['30计息期间单位', 'interestPeriodUnit', 30],
    ['30户', 'household', 30], ['旁系3代', 'generation', 3], ['30个交易日', 'tradingDay', 30], ['30份基金份额', 'fundUnit', 30], ['30发行单位', 'issuanceUnit', 30],
    ['30交易量或金额单位', 'tradeUnit', 30], ['30表决单位', 'votingUnit', 30], ['30天', 'day', 30],
  ];
  for (const [text, tag, amount] of examples) for (const [, target] of examples) {
    assert.equal(matchNumber(text, amount, target).ok, tag === target, text + ' vs ' + target);
  }
  for (const text of ['气温30度', '气温30°C', '用电30度', '坡度30°F']) {
    assert.equal(matchNumber(text, 30, 'degree').ok, false);
  }
  assert.equal(matchNumber('日期编码为202101', 202101, 'ymdKey').ok, false);
});

test('object property order does not invalidate a review or expand non-numerical tables', () => {
  const m = request(), table = review(m);
  m.params[0] = Object.fromEntries(Object.entries(m.params[0]).reverse());
  assert.equal(apply(m, table).complete, true);
  m.params = [{ kind: 'fun-table', domainKeys: ['a', 'b'], ret: { kind: 'bool' } }];
  assert.equal([...numericSlots(m)].length, 0);
  assert.equal(m.params[0].returnsByKey, undefined);
});

test('a monetary convention does not apply to energy consumption within the same module', () => {
  const registry = loadUnitRegistry(path.resolve(import.meta.dirname, '../..'));
  const units = new Map(registry.entries.map(row => [row.key, row.unit]));
  const prefix = 'CnLaw.Semantics.EnergySaving.MarketUseAndQuotaLiability.';
  for (const arg of ['deadlineCandidate/1', 'deadlineCandidate/2', 'proposalAgreement/0', 'quotaProposal/1']) {
    for (const index of [0, 1]) {
      const unit = units.get(prefix + arg + '/field/figures/some/position/' + index);
      assert.equal(unit, 'energyUnit');
      assert.equal(matchNumber('实测为30统一能耗刻度', 30, unit).ok, true);
      assert.equal(matchNumber('罚款为0.30元', 30, unit).ok, false);
    }
  }
  for (const index of [2, 3]) {
    const unit = units.get(prefix + 'efficiencyMeasures/' + index);
    assert.equal(unit, 'fen');
    assert.equal(matchNumber('罚款为0.30元', 30, unit).ok, true);
    assert.equal(matchNumber('实测为30统一能耗刻度', 30, unit).ok, false);
  }
});

test('annuity reserve inputs keep integer hundredths of a fen without rounding the fee', () => {
  const registry = loadUnitRegistry(path.resolve(import.meta.dirname, '../..'));
  const prefix = 'CnLaw.Semantics.EnterpriseAnnuityFundReserve.';
  const refs = registry.entries.filter(r => r.key.startsWith(prefix));
  assert.equal(refs.filter(r => r.unit === 'centiFen').length, 5);
  assert.equal(refs.find(r => r.key === prefix + 'riskReserveExtraction/0').unit, 'fen');
  for (const text of ['0.0025元', '人民币0.25分', '25个百分之一分', '25百分之一分']) {
    assert.equal(matchNumber(text, 25, 'centiFen').ok, true, text);
    assert.equal(matchNumber(text, 25, 'fen').ok, false, text);
  }
  assert.equal(matchNumber('100个百分之一分', 1, 'fen').ok, true);
  assert.equal(matchNumber('0.00001元', 0, 'centiFen').ok, false);
  assert.equal(matchNumber('成绩25分', 2500, 'centiFen').ok, false);
  assert.equal(matchNumber('900719925475元', 9007199254750000, 'centiFen').ok, false);
});

test('branch selectors are complete, versioned and resolved from the actual input', () => {
  const m = request();
  m.params.push({ kind: 'enum', name: 'measure', index: 1, values: ['staff', 'assets'] });
  const table = review(m);
  const row = table.entries[0];
  row.unit = 'measureThreshold';
  row.condition = '按人数或万元';
  assert.equal(apply(m, table).complete, false);
  row.selection = { from: 1, units: { staff: 'person' } };
  assert.equal(apply(m, table).complete, false);
  row.selection.units.assets = 'tenThousandYuan';
  assert.equal(apply(m, table).complete, true);
  const spec = m.params[0];
  assert.equal(resolvedUnit(spec, [30, 'staff']), 'person');
  assert.equal(resolvedUnit(spec, [30, 'assets']), 'tenThousandYuan');
  assert.equal(resolvedUnit(spec, [30, 'toString']), undefined);
  assert.equal(resolvedUnit(spec, [30]), undefined);
  assert.equal(matchNumber('虚构规模为30万元', 30, resolvedUnit(spec, [30, 'assets'])).ok, true);
  assert.equal(matchNumber('虚构规模为300000元', 30, resolvedUnit(spec, [30, 'assets'])).ok, true);
  assert.equal(matchNumber('虚构规模为300001元', 30, resolvedUnit(spec, [30, 'assets'])).ok, false);
  assert.equal(matchNumber('虚构规模为30人', 30, resolvedUnit(spec, [30, 'assets'])).ok, false);
  assert.equal(matchNumber('虚构规模为30人', 30, resolvedUnit(spec, [30, 'staff'])).ok, true);
  assert.equal(matchNumber('虚构规模为30人', 30, resolvedUnit(spec, [30])).ok, false);
  spec.unitSource = { ...spec.unitSource, source: 'upstream', selection: { from: 1, units: { staff: 'vote', assets: 'yuan' } } };
  assert.equal(apply(m, table).slots[0].status, 'conflict');
});

test('actual policy and election mappings use their own selectors', () => {
  const registry = loadUnitRegistry(path.resolve(import.meta.dirname, '../..'));
  const read = key => registry.entries.find(e => e.key === key).selection;
  const policy = 'RuleGauge.Sources.Extern.Policy.ruleCK2046002/';
  assert.equal(read(policy + '4').from, 2);
  const sample = [{ m1: 'staff', m2: 'revenue' }, { m1: 'assets', m2: 'staff' }];
  for (const name of ['cap', 'mid', 'low']) {
    for (const suffix of [1, 2]) {
      const field = name + suffix;
      const spec = { unitSource: { selection: read(policy + '7/field/' + field) } };
      assert.equal(resolvedUnit(spec, [], sample, [0, field]), suffix === 1 ? 'person' : 'tenThousandYuan');
      assert.equal(resolvedUnit(spec, [], sample, [1, field]), suffix === 1 ? 'tenThousandYuan' : 'person');
    }
  }
  const election = 'CnLaw.Semantics.Constitutional.PlaElection.NominationAndVoting.art30Binding/';
  const spec = { unitSource: { selection: read(election + '8') } };
  assert.equal(resolvedUnit(spec, [...Array(6), true]), 'vote');
  assert.equal(resolvedUnit(spec, [...Array(6), false]), 'person');
});

test('gross tonnage and SDR are separate from mass and domestic currency', () => {
  const table = loadUnitRegistry(path.resolve(import.meta.dirname, '../..'));
  const read = key => table.entries.find(r => r.key === 'CnLaw.Semantics.Maritime.Limitation.' + key + '/0').unit;
  const gt = read('injuryCeiling'), sdr = read('offsetCeiling');
  assert.equal(gt, 'grossTonnage');
  assert.equal(sdr, 'sdr');
  assert.equal(matchNumber('虚构船只为500总吨', 500, gt).ok, true);
  assert.equal(matchNumber('虚构货物重500吨', 500, gt).ok, false);
  assert.equal(matchNumber('虚构赔偿额为500特别提款权', 500, sdr).ok, true);
  assert.equal(matchNumber('虚构赔偿额为500元', 500, sdr).ok, false);
});

test('two uses of the same history structure keep different date representations', () => {
  const registry = loadUnitRegistry(path.resolve(import.meta.dirname, '../..'));
  const key = 'RuleGauge.Sources.Deepen.ContestRules.ruleMOF94037/';
  const read = path => registry.entries.find(r => r.key === key + path).unit;
  assert.equal(read('0'), 'dayIndex');
  assert.equal(read('2/element/field/day'), 'dayIndex');
  assert.equal(read('7'), 'ymdKey');
  assert.equal(read('9/element/field/day'), 'ymdKey');
  assert.equal(matchNumber('虚构日期编码为20230401', 20230401, read('9/element/field/day')).ok, true);
  assert.equal(matchNumber('虚构日期编码为20230401', 20230401, read('2/element/field/day')).ok, false);
});

test('a longer quoted unit wins without changing the meaning of 80 名成员', () => {
  assert.equal(matchNumber('80 名成员', 80, 'person').ok, true);
  assert.equal(matchNumber('身高数据为1450毫米分子', 1450, 'heightNumerator').ok, true);
  assert.equal(matchNumber('身高数据为1450毫米分子', 1450, 'millimetre').ok, false);
  assert.equal(matchNumber('公布距离为1450毫米', 1450, 'millimetre').ok, true);
});

test('fractional fen and jiao stay exact for allowances and currency conversion', () => {
  assert.equal(matchNumber('虚构报酬为1元', 500, 'fifthFen').ok, true);
  assert.equal(matchNumber('虚构报酬为1元', 100, 'fifthFen').ok, false);
  assert.equal(matchNumber('虚构报酬为0.3元', 3, 'jiao').ok, true);
  assert.equal(matchNumber('虚构报酬为3角2分', 32, 'fen').ok, true);
  assert.equal(matchNumber('虚构报酬为3角2分', 3, 'jiao').ok, false);
  assert.equal(matchNumber('虚构报酬为3角2分', 2, 'fen').ok, false);
});

test('two identical measurement shapes in one signature have separate dimensions', () => {
  const { entries } = loadUnitRegistry(path.resolve(import.meta.dirname, '../..'));
  const measurements = entries.filter(row => row.key.includes('.surveyRequired/') && row.key.endsWith('/some/field/actual'));
  assert.deepEqual(measurements.map(row => row.unit), ['areaUnit', 'volumeUnit']);
});

test('heat readings use tenths of a degree Celsius and never silently round', () => {
  const { entries } = loadUnitRegistry(path.resolve(import.meta.dirname, '../..'));
  const fields = entries.filter(row => row.basis.includes('HeatBenefits#'));
  assert.ok(fields.length >= 7);
  for (const { unit } of fields) {
    assert.equal(unit, 'deciCelsius');
    assert.equal(matchNumber('虚构气温为35℃', 350, unit).ok, true);
    assert.equal(matchNumber('虚构气温为34.9摄氏度', 349, unit).ok, true);
    assert.equal(matchNumber('虚构气温为34.99°C', 350, unit).ok, false);
    assert.equal(matchNumber('虚构角度为35度', 350, unit).ok, false);
    assert.equal(matchNumber('虚构气温为35℃', 35, unit).ok, false);
  }
});

test('receipt and acceptance use separate clocks, and distinct price scales stay distinct', () => {
  const { entries } = loadUnitRegistry(path.resolve(import.meta.dirname, '../..'));
  const units = new Map(entries.map(row => [row.key, row.unit]));
  const ports = 'CnLaw.Semantics.Ports.PlanningOperation.decisionTimes/';
  assert.equal(matchNumber('收件后经过30天', 30, units.get(ports + '0')).ok, true);
  assert.equal(matchNumber('收件后经过30个工作日', 30, units.get(ports + '0')).ok, false);
  assert.equal(matchNumber('受理后经过20个工作日', 20, units.get(ports + '1')).ok, true);
  assert.equal(matchNumber('受理后经过20天', 20, units.get(ports + '1')).ok, false);
  assert.equal(units.get('RuleGauge.Sources.Scoring.ruleMOF87055/10'), 'adjustedPrice100');
  assert.equal(units.get('RuleGauge.Sources.Policy.Rank.ruleMOF87055/1'), 'adjustedPrice10000');
});

test('banking deadlines and technology transfer rewards follow the submitted category', () => {
  const { entries } = loadUnitRegistry(path.resolve(import.meta.dirname, '../..'));
  const read = key => ({ unitSource: entries.find(r => r.key === 'CnLaw.Semantics.' + key) });
  const deadline = read('BankingSupervision.Intervention.decision/2');
  const noMatter = resolvedUnit(deadline, ['established', null, 3]);
  assert.equal(noMatter, undefined);
  assert.equal(matchNumber('已计入3个月', 3, noMatter).ok, false);
  for (const matter of ['formation', 'change', 'director', 'executive']) {
    const unit = resolvedUnit(deadline, ['established', matter, 3]);
    const months = matter === 'formation' || matter === 'change';
    assert.equal(matchNumber('已计入3个月', 3, unit).ok, months, matter);
    assert.equal(matchNumber('已计入3天', 3, unit).ok, !months, matter);
    assert.equal(matchNumber('已计入3个工作日', 3, unit).ok, false);
  }
  const reward = read('TechnologyTransfer.Rewards.ratio/1/some/position/0');
  for (const [method, expected] of [['transferNet', true], ['annualProfit', true], ['shares', false], ['capital', false]]) {
    const unit = resolvedUnit(reward, [method, [3000, 300]]);
    assert.equal(matchNumber('模拟奖励基数为30元', 3000, unit).ok, expected, method);
    assert.equal(matchNumber('3000出资或股份单位', 3000, unit).ok, !expected, method);
  }
});

test('a numeral can begin a unit, and exact conversions keep the original unit', () => {
  for (const [text, unit, n, target, to] of [
    ['30千克', 'kilogram', 30, 'gram', 30000],
    ['三千克', 'kilogram', 3, 'gram', 3000],
    ['30十分之一摄氏度', 'deciCelsius', 30, 'celsius', 3],
    ['30五分之一分', 'fifthFen', 30, 'fen', 6],
    ['30千分比', 'permille', 30, 'permille', 30],
    ['30百分比', 'percent', 30, 'percent', 30],
    ['2吨', 'tonne', 2, 'kilogram', 2000],
    ['30厘米', 'centimetre', 30, 'millimetre', 300],
    ['3小时', 'hour', 3, 'second', 10800],
    ['2平方米', 'squareMetre', 2, 'centiSquareMetre', 200],
  ]) {
    assert.equal(matchNumber(text, n, unit).ok, true, text);
    const converted = matchNumber(text, to, target);
    assert.ok(converted.ok, text);
    assert.equal(converted.match.raw, text);
    assert.equal(converted.match.sourceUnit, unit);
    assert.equal(matchNumber(text, to + 1, target).ok, false, text);
  }
  for (const [text, target, value, ok] of [
    ['0.005千克', 'gram', 5, true], ['1.02米', 'centimetre', 102, true],
    ['1.021米', 'centimetre', 102, false], ['1.0001克', 'gram', 1, false],
    ['1.25小时', 'minute', 75, true], ['1天', 'hour', 24, false],
    ['2总吨', 'kilogram', 2000, false], ['3米', 'squareMetre', 3, false],
    ['3.5平方米', 'centiSquareMetre', 350, true], ['3.501平方米', 'centiSquareMetre', 350, false],
  ]) assert.equal(matchNumber(text, value, target).ok, ok, text);
});

test('a stale packaged catalog cannot be made current by silently reapplying the table', () => {
  const model = request(), table = review(model);
  assert.ok(apply(model, table).complete);
  const audit = () => applyUnitRegistry([structuredClone(model)], table, 'v2', 'catalog');
  assert.ok(audit().complete);
  table.entries[0].basis = 'changed source';
  assert.deepEqual(audit().outdated, ['Sample.issue/0']);
  assert.equal(audit().complete, false);
  assert.ok(apply(model, table).complete);
  assert.ok(audit().complete);
  delete model.params[0].unit;
  assert.equal(audit().complete, false);
});

test('collisions use the same units and do not infer a unit when the source needs review', () => {
  const m = request();
  m.result = { kind: 'tri' };
  const rule = {
    format: 'rule-sandbox-rule', id: 'sample', title: '虚构记录', then: 'established',
    vars: [{ id: 'cost', label: '金额', type: 'int', unit: 'yuan' }],
    when: [{ kind: 'cmp', op: '>', left: { kind: 'var', name: 'cost' }, right: { kind: 'int', value: 3 } }],
    unless: [],
  };
  const mapping = {
    modelId: m.id, resultExtract: { kind: 'direct' },
    bindings: [{ argIndex: 0, source: 'var', varId: 'cost', factor: 100 }],
  };
  const registry = review(m);
  apply(m, registry);
  assert.equal(mappingIssue(rule, mapping, m), null);
  assert.deepEqual(buildModelArgs(mapping, { cost: 30 }, rule.vars, m), [3000]);
  const conflict = apply(upstream(m, 'day'), registry);
  assert.equal(conflict.complete, false);
  assert.match(mappingIssue(rule, mapping, m), /尚未核定/);
  mapping.bindings = [{ argIndex: 0, source: 'const', constValue: 3000 }];
  assert.equal(mappingIssue(rule, mapping, m), null);
});
