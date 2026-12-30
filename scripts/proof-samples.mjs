import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// Only build-time bridge fixtures are translated. This code is never included
// in the proof worker or offered as a way to run submitted Lean source.
/** @param {unknown} value @returns {string} */
function literal(value) {
  if (value === null) return '.null';
  if (typeof value === 'boolean') return '(.bool ' + value + ')';
  if (typeof value === 'number' && Number.isSafeInteger(value)) return '(.num (' + value + '))';
  if (typeof value === 'string') return '(.str ' + JSON.stringify(value) + ')';
  if (Array.isArray(value)) return '(.arr #[' + value.map(literal).join(', ') + '])';
  if (typeof value !== 'object') throw new Error('样本含有不可精确表示的量');
  return '(.obj [' + Object.entries(value).map(([k,v]) => '(' + JSON.stringify(k) + ', ' + literal(v) + ')').join(', ') + '])';
}

/** @param {string} dir */
function wrappers(dir) {
  /** @type {Map<string, {file:string, name:string}>} */
  const result = new Map();
  for (const file of fs.readdirSync(dir).filter(name => /^Batch_\w+\.lean$/.test(name))) {
    const code = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const body of code.split(/^def run_/m).slice(1)) {
      const index = body.match(/^(\d+) \(args : Array RuleSandbox.BJson.Val\)/);
      const ids = new Set(Array.from(body.matchAll(/\(([\w.']+)\)\.expected/g), m => m[1]));
      assert(index && ids.size === 1, file);
      const [id] = ids;
      assert(!result.has(id), id);
      result.set(id, {file: path.basename(file, '.lean'), name: 'run_' + index[1]});
    }
  }
  return result;
}

/**
 * @param {import('../lib/proof/packs.ts').Manifest} index
 * @param {import('./bridge-types.ts').TestVector[]} vectors
 * @param {string} dir
 * @param {string} bridge
 * @param {string} upstream
 */
export function checkSamples(index, vectors, dir, bridge, upstream) {
  const map = wrappers(path.join(bridge, 'gen-src'));
  const env = { ...process.env, LEAN_PATH: [dir, path.join(bridge, 'gen-olean'), upstream].join(path.delimiter) };
  const opts = { env, cwd: dir, timeout: 420000, maxBuffer: 64 << 20 };
  const support = path.resolve('tests/lean/ProofSample.lean');
  execFileSync('lean', ['--root=' + path.dirname(support), '-o', 'ProofSample.olean', support], opts);
  const fixtures = new Map(vectors.filter(v => v.sampleIndex === 0).map(v => [v.modelId, v]));
  assert.equal(map.size, index.models.length);
  assert.equal(fixtures.size, index.models.length);
  const parts = index.shards.map(() => ({imports: new Set(), lines: /** @type {string[]} */ ([])}));
  for (const [slot, [id,, pack]] of index.models.entries()) {
    const wrapper = map.get(id), vector = fixtures.get(id);
    assert(wrapper && vector, id);
    const target = parts[pack];
    target.imports.add(wrapper.file);
    const call = 'RuleSandbox.' + wrapper.file + '.' + wrapper.name;
    target.lines.push('theorem CheckAlias.t' + slot + ' : SizhiModel.m' + slot + ' = (' + id + ').expected := rfl');
    target.lines.push('theorem CheckBridge.t' + slot + ' : SizhiModel.r' + slot + ' = ' + call + ' := rfl');
    if (vector.result === null && vector.args.length === 1 && vector.args[0] === '') {
      target.lines.push('theorem CheckSample.t' + slot + ' : SizhiModel.m' + slot + ' "" = none := by',
        '  first', '  | change CnLaw.LegalModel.decodeCoveredClauses _ _ "" = none',
        '    unfold CnLaw.LegalModel.decodeCoveredClauses', '    rw [ProofSample.splitEmpty]',
        '    check_sample', '  | check_sample');
      continue;
    }
    target.lines.push('theorem CheckSample.t' + slot + ' : SizhiModel.r' + slot + ' #[' + vector.args.map(literal).join(', ') + '] = .ok ' + literal(vector.result) + ' := by check_sample');
  }
  for (const [id, part] of parts.entries()) {
    const name = String(id).padStart(3, '0');
    const file = 'Checked' + name + '.lean';
    const code = ['import ModelPack' + name, 'import ProofSample', ...[...part.imports].sort().map(s => 'import ' + s),
      'set_option autoImplicit false', 'set_option maxRecDepth 30000', 'set_option maxHeartbeats 1800000', ...part.lines];
    fs.writeFileSync(path.join(dir, file), code.join('\n') + '\n');
    const output = fs.openSync(path.join(dir, 'Checked' + name + '.log'), 'w');
    try {
      execFileSync('lean', ['-j2','-s65536','-o','Checked' + name + '.olean', file], {...opts, stdio: ['ignore', output, output]});
    } finally { fs.closeSync(output); }
    console.log('[proof] 分包 ' + name + ' 样本通过 ' + index.shards[id].models);
  }
}
