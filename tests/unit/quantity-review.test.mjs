import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { leanEnv, leanPrefix } from '../../scripts/bridge-compile.mjs';
import { applyUnitRegistry, numericSlots } from '../../scripts/quantity-coverage.ts';
import { saveBuildReview } from '../../scripts/quantity-upgrade.ts';
import { compareSources, reviewQuantities, reviewSummary, sourceReferences } from '../../scripts/quantity-review.ts';

const moduleName = 'CnLaw.Amounts';
const basis = moduleName + '#Record.value + Record · 合成材料';
const keyA = 'Example.first/0', keyB = 'Example.second/0';

function table(root, source = basis) {
  const models = ['first', 'second'].map(name => ({
    id: 'Example.' + name, lawId: 'demo', module: moduleName,
    params: [{ index: 0, originalName: 'x', name: 'x', typeLabel: 'Nat', kind: 'int' }],
  }));
  const units = { reviewedAt: 'locked', entries: models.flatMap(model =>
    [...numericSlots(model)].map(({ key, signature }) => ({ key, signature, unit: 'fen', basis: source }))) };
  const built = applyUnitRegistry(models, units, 'locked');
  assert(built.complete);
  const catalog = applyUnitRegistry(models, units, 'locked', 'catalog');
  assert(catalog.complete);
  return reviewQuantities(catalog, units, root);
}

test('多个来源只在指定模块里查找，缩写只沿用当前模块，说明不变成定位符', () => {
  assert.deepEqual(sourceReferences(basis), ['CnLaw.Amounts#Record.value', 'CnLaw.Amounts#Record']);
  assert.deepEqual(sourceReferences('A#f + B#g + h · assumptions'), ['A#f', 'B#g', 'B#h']);
  for (const s of ['#a', 'a', 'A#', 'A#b#c', 'A#b + ', 'A#b + #c']) assert.deepEqual(sourceReferences(s), []);
});

test('真实 Lean 环境核对出处，汇总共同依赖及源码差异，拒绝拼错模块和同名冒用', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-unit-source-fixture-'));
  const library = path.join(root, '.lake/build/lib/lean');
  const extra = 'CnLaw.Other';
  const env = leanEnv({ LEAN_PATH: [library, path.join(leanPrefix(), 'lib/lean')].join(path.delimiter) });
  function compile(module, code) {
    const stem = module.replaceAll('.', '/');
    fs.mkdirSync(path.join(library, 'CnLaw'), { recursive: true });
    fs.mkdirSync(path.join(root, 'CnLaw'), { recursive: true });
    fs.writeFileSync(path.join(root, stem + '.lean'), code);
    execFileSync('lean', ['-o', path.join(library, stem + '.olean'), stem + '.lean'], { cwd: root, env });
  }
  const helper = value => 'def Example.limit : Nat := ' + value;
  const code = (limit, wider = false, unused = 0) => [
    'import CnLaw.Other',
    'namespace Example',
    'structure Record where', '  value : Nat',
    'def Left.same : Nat := 1', 'def Right.same : Nat := 2',
    'end Example', limit,
    'def Example.first (x : Nat) : Bool := decide (x ' + (wider ? '≤' : '<') + ' Example.limit)',
    'def Example.second (x : Nat) : Bool := Example.first x',
    'def Example.unrelated : Nat := ' + unused, '',
  ].join('\n');
  const sibling = 'def Other.onlyHere : Nat := 1\n';
  try {
    compile(extra, sibling);
    compile(moduleName, code(helper(50000)));
    const original = table(root);
    assert(original.complete);
    assert.equal(original.review.declarations['Example.Record.value'].owner, moduleName);
    assert.equal(compareSources(original, table(root)).groups.length, 0);
    assert.equal(compareSources({ ...original, review: undefined }, original).status, 'missing-baseline');

    for (const patch of [{ roots: {} }, { declarations: {} }, { matches: {} }, { toolchain: '' },
      { declarations: { ...original.review.declarations, 'Example.limit': undefined } }]) {
      const partial = { ...original, review: { ...original.review, ...patch } };
      assert.equal(compareSources(partial, original).status, 'missing-baseline');
    }

    const invalid = table(root, 'CnLaw.Amount#Record + CnLaw.Amounts#onlyHere + same + CnLaw.Other#onlyHere');
    assert.equal(invalid.complete, false);
    assert.deepEqual(invalid.review.problems.map(p => p.reason), ['missing', 'missing', 'ambiguous']);
    assert.deepEqual(invalid.review.problems[0].positions.map(p => p.key), [keyA, keyB]);
    assert.equal(invalid.review.problems[2].matches.length, 2);

    compile(moduleName, code(helper(50000), false, 7));
    assert.deepEqual(compareSources(original, table(root)).groups, []);
    compile(moduleName, code(helper(60000)));
    const changed = table(root);
    const result = compareSources(original, changed);
    assert.equal(result.groups.length, 1);
    const [group] = result.groups;
    assert.equal(group.reason, 'implementation');
    assert.equal(group.name, 'Example.limit');
    assert.match(group.before.code, /50000/);
    assert.match(group.after.code, /60000/);
    assert.deepEqual(group.keys, [keyA, keyB]);
    assert.equal(result.affected[keyB].after.unit, 'fen');
    assert.match(reviewSummary(original, changed, result), /1 组候选，涉及 2 个位置/);
    assert(changed.complete);

    // The first attempt stops before signing off. A retry still compares
    // against the previous approved version, never a failed build.
    const upgrade = { ...changed, complete: false, upstreamCommit: 'candidate',
      review: { ...changed.review, upstreamCommit: 'candidate' } };
    const file = name => path.join(root, 'quantity-' + name + '.json');
    const diff = () => JSON.parse(fs.readFileSync(file('diff'), 'utf8'));
    saveBuildReview(root, original);
    assert(!fs.existsSync(file('diff')));
    saveBuildReview(root, upgrade);
    assert.deepEqual(diff().review, JSON.parse(JSON.stringify(result)));
    const saved = fs.readFileSync(file('previous'), 'utf8');
    saveBuildReview(root, upgrade);
    assert.equal(fs.readFileSync(file('previous'), 'utf8'), saved);
    assert.deepEqual(diff().review, JSON.parse(JSON.stringify(result)));
    for (const other of [undefined, '{', JSON.stringify({ ...original, upstreamCommit: 'other' })]) {
      if (other === undefined) fs.rmSync(file('previous'));
      else fs.writeFileSync(file('previous'), other);
      saveBuildReview(root, upgrade);
      assert.equal(diff().review.status, 'missing-baseline');
      assert.equal(diff().changed, null);
    }

    compile(moduleName, code(helper(50000), true));
    const body = compareSources(original, table(root));
    assert.deepEqual(body.groups.map(g => g.name), ['Example.first']);
    assert.equal(body.groups[0].before.typeHash, body.groups[0].after.typeHash);
    compile(extra, sibling + helper(50000) + '\n');
    compile(moduleName, code(''));
    const moved = compareSources(original, table(root));
    assert.deepEqual(moved.groups.map(g => [g.name, g.reason]), [['Example.limit', 'moved']]);
    assert.equal(table(root, 'CnLaw.Amounts#limit').complete, false);
    assert.equal(table(root, 'CnLaw.Other#limit').complete, true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
