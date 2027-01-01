// Build only from the locked catalog. No case input or proof supplied at runtime
// is interpreted as Lean source. Each native replay uses a separate environment.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { bridgeEntries, leanDeclarations, proofCatalog } from './proof-catalog.ts';

/** @param {Uint8Array} data */
function digest(data) { return createHash('sha256').update(data).digest('hex'); }

/** @param {import('./bridge-types.ts').KernelBuild} build */
export function exportProofPacks({ dir, out, prefix, kernel }) {
  const cfg = JSON.parse(fs.readFileSync('config/upstream.json', 'utf8'));
  const version = execFileSync('git', ['-C', cfg.submodulePath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const catalog = JSON.parse(fs.readFileSync('qa-data/catalog.json', 'utf8'));
  if (version !== cfg.commit || version !== catalog.upstreamCommit) throw new Error('证明目录与锁定版本不同');
  const { index, packs } = proofCatalog(catalog.models, version);
  const bridge = path.resolve('.cache/bridge');
  const entries = bridgeEntries(JSON.parse(fs.readFileSync(path.join(bridge, 'supported-models.json'), 'utf8')));
  if (entries.size !== index.length) throw new Error('桥接入口数量与证明模型数量不同');
  const env = { ...process.env, LEAN_PATH: [path.join(bridge, 'gen-olean'), path.resolve(cfg.submodulePath, '.lake/build/lib/lean'), dir].join(path.delimiter) };
  const support = path.resolve('bridge/proof/SizhiProof.lean');
  const lean = path.join(prefix, 'bin', 'lean');
  const opts = { cwd: dir, env, maxBuffer: 128 << 20 };
  fs.mkdirSync(out, { recursive: true });
  execFileSync(lean, ['--root=' + path.dirname(support), '-j2', '-o', 'SizhiProof.olean', support], opts);
  const helpers = [...fs.readFileSync(support, 'utf8').matchAll(/^(?:def|theorem) (\w+)/gm)].map(m => 'SizhiProof.' + m[1]);
  let leanVersion = '';
  const files = [];
  let common = Buffer.alloc(0);
  for (const [number, pack] of packs.entries()) {
    const unit = 'ModelPack' + String(number).padStart(3, '0');
    fs.writeFileSync(path.join(dir, unit + '.lean'), leanDeclarations(pack, entries));
    execFileSync(lean, ['-j2', '-o', unit + '.olean', unit + '.lean'], opts);
    const names = pack.bindings.map(b => 'SizhiModel.m' + b.slot);
    const calls = pack.bindings.map(b => 'SizhiModel.r' + b.slot);
    const data = execFileSync(path.join(prefix, 'bin', 'leanexport'), [unit, '--', ...helpers, ...names, ...calls], opts);
    const { meta } = JSON.parse(data.subarray(0, data.indexOf(10)).toString());
    if (meta.lean.githash !== kernel || meta.lean.version !== '4.36.0') throw new Error('Lean 导出工具和内核版本不同');
    leanVersion = meta.lean.version;
    const file = path.join(dir, unit + '.ndjson');
    fs.writeFileSync(file, data);
    files.push({ file, models: names.length, bytes: data.length, sha256: digest(data) });
    if (number === 0) common = Buffer.from(data);
    else {
      let end = 0;
      while (end < data.length && end < common.length && data[end] === common[end]) end++;
      common = common.subarray(0, common.lastIndexOf(10, end - 1) + 1);
    }
    console.log('[proof] ' + unit + ' ' + names.length + ' / ' + data.length);
  }
  // A shared prefix ends at a complete export record. Subsequent names and
  // expression IDs stay relative to exactly that prefix in every partition.
  if (!common.length) throw new Error('未找到公共环境');
  /** @param {string} file @param {Uint8Array} data */
  function write(file, data) {
    const bytes = gzipSync(data, { level: 5 });
    fs.writeFileSync(path.join(out, file), bytes);
    return { file, bytes: bytes.length, sha256: digest(bytes), rawBytes: data.length, rawSha256: digest(data) };
  }
  const shared = write('common.gz.bin', common);
  const shards = files.map((part, id) => {
    const data = fs.readFileSync(part.file);
    if (digest(data) !== part.sha256 || !data.subarray(0, common.length).equals(common)) throw new Error('声明重组失败');
    return { ...write('pack-' + id + '.gz.bin', data.subarray(common.length)), models: part.models,
      environmentBytes: part.bytes, environmentSha256: part.sha256 };
  });
  return { version: 2, unitScaling: true, lean: leanVersion, format: 'sizhi-proof-index', kernel, upstreamCommit: version, models: index, shared, shards };
}
