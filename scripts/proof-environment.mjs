// Export declarations, never a table of pre-computed answers. A consumer replays every dependency.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { canonicalJson, sha256Hex } from '../lib/selfcheck/sha256.ts';
import { modelTarget } from '../lib/collide/model-target.ts';

/** @param {import('./bridge-types.ts').KernelBuild} options */
export function exportProofEnvironment({ dir, out, prefix, kernel }) {
  const config = JSON.parse(fs.readFileSync('config/upstream.json', 'utf8'));
  const actual = execFileSync('git', ['-C', config.submodulePath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  /** @type {import('./bridge-types.ts').Catalog} */
  const { models, upstreamCommit } = JSON.parse(fs.readFileSync('qa-data/catalog.json', 'utf8'));
  if (actual !== config.commit || upstreamCommit !== actual) throw new Error('请先同步锁定上游并重新构建模型。');
  const allowed = ['FactStatus', 'Bool', 'Option Nat', 'Nat', 'Int'];
  const subset = models.filter(m => ['FactStatus', 'Bool'].includes(m.result.typeLabel)
    && m.params.every(p => allowed.includes(p.typeLabel)));
  const modules = [...new Set(subset.map(m => m.module))].sort();
  const names = subset.map((_, i) => `SizhiModel.m${i}`);
  const lines = ['import SizhiProof', ...modules.map(m => `import ${m}`), 'open CnLaw.Organization'];
  for (const [i, m] of subset.entries()) {
    // Use only qualified identifiers from the locked catalog. No user text is elaborated.
    if (![m.module, m.id].every(s => /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_']+)+$/.test(s))) throw new Error('无法导出模型名称');
    const type = [...m.params.map(p => p.typeLabel), m.result.typeLabel].join(' → ');
    lines.push(`def ${names[i]} : ${type} := (${m.id}).expected`);
  }
  const support = path.resolve('bridge/proof/SizhiProof.lean');
  const upstream = path.resolve(config.submodulePath, '.lake/build/lib/lean');
  const env = { ...process.env, LEAN_PATH: [upstream, dir].join(path.delimiter) };
  /** @param {string[]} args */
  const invoke = (args) => execFileSync('lean', args, { cwd: dir, env, stdio: 'inherit' });
  invoke([`--root=${path.dirname(support)}`, '-o', 'SizhiProof.olean', support]);
  fs.writeFileSync(path.join(dir, 'All.lean'), lines.join('\n') + '\n');
  invoke(['-j2', '-o', 'All.olean', 'All.lean']);
  const helpers = [...fs.readFileSync(support, 'utf8').matchAll(/^(?:def|theorem) (\w+)/gm)]
    .map(m => `SizhiProof.${m[1]}`);
  const data = execFileSync(path.join(prefix, 'bin', 'leanexport'), ['All', '--', ...helpers, ...names],
    { env, cwd: dir, maxBuffer: 96 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] });
  const { meta } = JSON.parse(data.subarray(0, data.indexOf(10)).toString());
  if (meta.lean.githash !== kernel) throw new Error('内核与导出工具版本不一致');
  fs.writeFileSync(path.join(dir, 'declarations.ndjson'), data);
  fs.writeFileSync(path.join(out, 'declarations.gz'), gzipSync(data, { level: 7 }));
  console.log(`[proof] ${modules.length} 个模块，${names.length} 个模型，${data.length} 字节声明`);
  return {
    format: 'sizhi-proof-index', version: 1, upstreamCommit, kernel, lean: meta.lean.version,
    environmentBytes: data.length, environmentSha256: sha256Hex(data),
    models: subset.map(m => [m.id, sha256Hex(canonicalJson(modelTarget(m, upstreamCommit)))]),
  };
}
