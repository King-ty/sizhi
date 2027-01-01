// Only the pinned upstream and the generated catalog may contribute Lean names.
// Trial declarations are untrusted. Rebuild the successful subset without any
// failing declaration, audit its axioms and replay that module in leanchecker.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { intervalDomain, intervalSignature } from '../lib/selfcheck/interval-proof.ts';
import { writeResourceHashes } from './runtime-hashes.mjs';

/** @typedef {import('../lib/bridge/types.ts').ModelSpec} Model */
/** @typedef {import('../lib/bridge/types.ts').IntervalProof} Receipt */
/** @typedef {{model: string, unfold: string[], values: number[]}} Hints */
/** @typedef {{spec:Model, slot:number, i:number, domain:string}} Slot */
const namePattern = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_']+)+$/;
/** @param {string} name */
function name(name) {
  if (!namePattern.test(name)) throw new Error('非法 Lean 声明标识');
  return name;
}

/** @param {Slot} slot @param {Hints} hints */
function proposals({ spec, slot, i, domain }, hints) {
  const fixed = spec.params.map((_, j) => i === j ? '' : '(p' + j + ' : _)').join(' ');
  /** @param {string} x */
  const at = x => '(' + name(spec.id) + '.expected ' + spec.params.map((param, j) =>
    i !== j ? 'p' + j : param.kind === 'option-int' ? '(some ' + x + ')' : x).join(' ') + ')';
  const equal = spec.result.fromProp ? ' ↔ ' : ' = ';
  const prefix = 'SizhiIntervals.m' + slot + 'p' + i;
  const nums = hints.values.filter(v => Number.isSafeInteger(v) && v >= 0 && v < Number.MAX_SAFE_INTEGER);
  const cuts = [...new Set(nums.flatMap(v => domain === 'Int' ? [-v, -v + 1, v, v + 1] : [v, v + 1]))]
    .filter(v => domain === 'Int' || v > 0).sort((a, b) => a - b).slice(0, 24);
  const simp = '  simp [CnLaw.Organization.FactStatus.ofBool, ' + hints.unfold.map(name).join(', ') + '] at *\n  all_goals grind\n';
  const endpoints = ' ' + fixed + ' (a b x : ' + domain + ') (l : a ≤ x) (r : x ≤ b) (same : '
    + at('a') + equal + at('b') + ') : ' + at('x') + equal + at('a') + ' := by\n' + simp;
  const conditions = cuts.map((v, j) => ' (h' + j + ' : a < (' + v + ') ↔ b < (' + v + '))').join('');
  const cells = ' ' + fixed + ' (a b : ' + domain + ')' + conditions + ' : ' + at('a') + equal + at('b') + ' := by\n' + simp;
  return [{ id: prefix + 'Endpoints', body: endpoints }, { id: prefix + 'Cells', body: cells, cuts }];
}

/** Only core logical axioms. Trial output and the subsequent clean module must agree.
 * @param {string} log */
function validated(log) {
  const ok = new Set();
  for (const m of log.matchAll(/^'(SizhiIntervals\.\w+)' (?:does not depend on any axioms|depends on axioms: \[([^\]]+)\])\s*$/gm)) {
    if (!m[2] || m[2].split(',').every(v => ['propext', 'Classical.choice', 'Quot.sound'].includes(v.trim()))) ok.add(m[1]);
  }
  return ok;
}

/** @param {Model[]} models @param {string} upstream @param {string} [dir] */
export function certifyIntervals(models, upstream, dir = path.resolve('.cache/intervals')) {
  const cfg = JSON.parse(fs.readFileSync('config/upstream.json', 'utf8'));
  const rev = execFileSync('git', ['-C', cfg.submodulePath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (!upstream || upstream !== rev || upstream !== cfg.commit) throw new Error('区间证明与锁定版本不符');
  const prefix = execFileSync('lean', ['--print-prefix'], { encoding: 'utf8' }).trim();
  const env = { ...process.env, LEAN_PATH: [dir, path.resolve(cfg.submodulePath, '.lake/build/lib/lean')].join(path.delimiter) };
  const opts = { cwd: dir, env, maxBuffer: 128 << 20, encoding: /** @type {const} */ ('utf8') };
  fs.mkdirSync(dir, { recursive: true });
  /** @param {string} unit @param {string} source @param {boolean} [trial] */
  function compile(unit, source, trial = false) {
    fs.writeFileSync(path.join(dir, unit + '.lean'), source);
    const args = ['-j4', '-DmaxErrors=10000', ...(!trial ? ['-o', unit + '.olean'] : []), unit + '.lean'];
    const p = spawnSync(path.join(prefix, 'bin', 'lean'), args, opts);
    const log = String(p.stdout) + String(p.stderr);
    fs.writeFileSync(path.join(dir, unit + '.log'), log);
    if (p.error || (p.status !== 0 && !(trial && p.status === 1))) {
      throw new Error('Lean 检查失败 ' + unit + '\n' + log.slice(0, 1500), { cause: p.error });
    }
    return log;
  }
  /** @type {Slot[]} */
  const slots = [];
  let numeric = 0;
  for (const [slot, spec] of models.entries()) {
    delete spec.intervalProofs;
    for (const [i, param] of spec.params.entries()) {
      if (!['int', 'option-int'].includes(param.kind)) continue;
      numeric++;
      const domain = intervalDomain(spec, i);
      if (domain) slots.push({ spec, slot, i, domain });
    }
  }
  const imports = [...new Set(slots.map(x => 'import ' + name(x.spec.module)))].sort().join('\n');
  const names = [...new Set(slots.map(x => '`' + name(x.spec.id)))];
  const base = fs.readFileSync(new URL('../bridge/lean/IntervalHints.lean', import.meta.url), 'utf8');
  const hintsLog = compile('Hints', imports + '\n' + base + '\nset_option maxHeartbeats 0 in\nrun_meta do\n'
    + '  for n in #[' + names.join(',\n    ') + '] do\n    SizhiIntervalHints.hints n\n');
  /** @type {Map<string, Hints>} */
  const lookup = new Map();
  for (const row of hintsLog.split('\n').filter(row => row.startsWith('{'))) {
    const hints = JSON.parse(row);
    lookup.set(hints.model, hints);
  }
  if (lookup.size !== names.length) throw new Error('读取区间候选定义失败');
  const coverage = [];
  const batch = 84;
  for (let start = 0; start < slots.length; start += batch) {
    const part = slots.slice(start, start + batch);
    const head = 'import CnLaw.Kernel.Organization\n' + [...new Set(part.map(x => 'import ' + name(x.spec.module)))].sort().join('\n')
      + '\nset_option autoImplicit false\nset_option linter.all false\nset_option maxHeartbeats 70000\n';
    const rows = part.map(slot => {
      const hints = lookup.get(slot.spec.id);
      if (!hints) throw new Error('缺少区间候选');
      return { ...slot, candidates: proposals(slot, hints) };
    });
    const all = rows.flatMap(x => x.candidates).map(p => ({ id: p.id, text: 'theorem ' + p.id + p.body + '#print axioms ' + p.id + '\n' }));
    const log = compile('Trial' + start, head + all.map(t => t.text).join(''), true);
    if (log.includes('maximum number of errors') || all.some(t => !log.includes("'" + t.id + "' "))) {
      throw new Error('候选定理未完整检查，拒绝导出部分结果');
    }
    const trial = validated(log);
    const keep = all.filter(t => trial.has(t.id));
    if (keep.length) {
      const unit = 'VerifiedIntervals' + start;
      const checked = validated(compile(unit, head + keep.map(t => t.text).join('')));
      if (checked.size !== keep.length || keep.some(t => !checked.has(t.id))) throw new Error('区间证明公理检查失败');
      const replay = execFileSync(path.join(prefix, 'bin', 'leanchecker'), ['-v', unit], opts);
      fs.writeFileSync(path.join(dir, unit + '.replay.log'), replay);
    }
    for (const { spec, i, candidates: [a, b] } of rows) {
      /** @type {Omit<Receipt,'signature'>} */
      const info = { argIndex: i };
      if (trial.has(a.id)) info.endpoints = a.id;
      if (trial.has(b.id) && b.cuts) info.cells = { theorem: b.id, cuts: b.cuts };
      if (info.endpoints || info.cells) {
        (spec.intervalProofs ??= []).push({ ...info, signature: intervalSignature(spec, upstream, info) });
      }
      coverage.push({ model: spec.id, ...info });
    }
    console.log('[intervals] ' + coverage.length + '/' + slots.length + ' slots, ' + keep.length + ' checked theorems in batch');
  }
  const totals = { numeric, tried: slots.length, endpoints: coverage.filter(x => x.endpoints).length,
    cells: coverage.filter(x => x.cells).length, any: coverage.filter(x => x.cells || x.endpoints).length };
  fs.writeFileSync(path.join(dir, 'coverage.json'), JSON.stringify({ upstream, totals, coverage }) + '\n');
  console.log('[intervals]', totals);
  if (!totals.any) throw new Error('区间自动证明未产生可复验结果');
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const catalog = JSON.parse(fs.readFileSync('qa-data/catalog.json', 'utf8'));
  certifyIntervals(catalog.models, catalog.upstreamCommit);
  const index = new Map(catalog.models.map((/** @type {Model} */ m) => [m.id, m.intervalProofs]));
  const packs = 'public/model-data/spec-packs';
  for (const file of fs.readdirSync(packs)) {
    const target = path.join(packs, file);
    const data = JSON.parse(fs.readFileSync(target, 'utf8'));
    for (const [id, model] of Object.entries(data.models)) model.intervalProofs = index.get(id);
    fs.writeFileSync(target, JSON.stringify(data));
  }
  writeResourceHashes(path.resolve('public'));
}
