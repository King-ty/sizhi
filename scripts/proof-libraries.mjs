import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { defaultConcurrency, mapPool, portableSourceFlags, run } from './wasm-env.mjs';

// The kernel is C++. Parsing, replay, expression construction and checking use the matching Lean sources.
/** @param {import('./bridge-types.ts').KernelBuild} options */
export async function compileProofLibraries({ env, dir, prefix, kernel }) {
  const cache = path.resolve('.cache/wasm-build');
  const root = path.resolve(process.env.SIZHI_LEAN_KERNEL_SOURCE || path.join(dir, 'lean4'));
  if (!fs.existsSync(root)) {
    /** @param {string[]} args */
    const git = args => execFileSync('git', ['-C', root, ...args], { stdio: 'inherit' });
    fs.mkdirSync(root, { recursive: true });
    git(['init', '-q']);
    git(['sparse-checkout', 'init', '--cone']);
    git(['sparse-checkout', 'set', 'src/kernel', 'src/library', 'src/util', 'src/runtime', 'src/include', 'src/initialize']);
    git(['remote', 'add', 'origin', 'https://github.com/leanprover/lean4.git']);
    git(['fetch', '--depth=1', '--filter=blob:none', 'origin', kernel]);
    git(['checkout', '--detach', 'FETCH_HEAD']);
  }
  /** @param {string[]} args */
  const gitRead = args => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  if (gitRead(['rev-parse', 'HEAD']) !== kernel || gitRead(['status', '--porcelain', '--', 'src'])) {
    throw new Error('需要与当前 Lean 一致且未修改的内核源码。');
  }
  const src = path.join(root, 'src');
  const lean = path.join(prefix, 'src/lean');
  const runtime = path.join(cache, 'lib');
  if (!fs.readFileSync(path.join(runtime, 'libinit_wasm_leanems.stamp'), 'utf8').includes('portable file paths v1')) {
    throw new Error('请先重建模型 WASM。');
  }
  const common = [...portableSourceFlags(process.cwd(), prefix, root, env.EMSDK_ROOT),
    '-O1', '-DLEAN_EMSCRIPTEN', '-DNDEBUG', '-ffunction-sections', '-fdata-sections', '-Wno-attributes',
    `-I${cache}/include`, `-I${src}`, `-I${src}/runtime`, `-I${cache}/libuv-repo/include`];
  const cpp = [...common, '-fwasm-exceptions', '-std=c++20', '-Wno-deprecated-declarations', '-Wno-unused-parameter'];
  const util = ['name', 'escaped', 'init_module', 'timeit', 'name_generator', 'kvmap', 'options', 'option_declarations'];
  const sources = [...fs.readdirSync(path.join(src, 'kernel')).filter(f => f.endsWith('.cpp')).map(f => `kernel/${f}`),
    ...util.map(f => `util/${f}.cpp`), 'library/constants.cpp', 'library/util.cpp'].sort();
  const obj = path.join(dir, 'objects');
  fs.mkdirSync(obj, { recursive: true });
  const jobs = Math.min(5, defaultConcurrency());
  const kernelObjects = await mapPool(sources, jobs, async f => {
    const file = path.join(obj, f.replace('/', '_') + '.o');
    await run(env.EMXX, [...cpp, '-c', path.join(src, f), '-o', file], { env });
    return file;
  });

  const runtimeIO = path.join(obj, 'runtime-io.o');
  await run(env.EMXX, [...cpp, '-c', path.resolve('bridge/proof/RuntimeIO.cpp'), '-o', runtimeIO], { env });
  kernelObjects.push(runtimeIO);

  const mods = new Set(['Lean.Environment', 'LeanExport.Parse', 'Lean.Data.Json.Parser', 'Lean.Util.FoldConsts']);
  const files = [];
  for (const mod of mods) {
    const file = path.join(lean, mod.replaceAll('.', '/') + '.lean');
    if (!fs.existsSync(file)) continue;
    for (const m of fs.readFileSync(file, 'utf8').matchAll(/^(?:public\s+)?import\s+(?:all\s+)?([\w.]+)/gm)) mods.add(m[1]);
    if (!fs.existsSync(path.join(cache, 'init-c', mod.replaceAll('.', '_') + '.c'))) files.push({ mod, file });
  }
  console.log(`[proof] ${kernelObjects.length} 个内核对象，编译 ${files.length} 个 Lean 依赖`);
  const objects = await mapPool(files, jobs, async ({ mod, file }) => {
    const c = path.join(obj, mod + '.c');
    await run('lean', [`--root=${lean}`, '-c', c, file], { env });
    await run(env.EMCC, [...common, '-c', c, '-o', c + '.o'], { env });
    return c + '.o';
  });
  const archive = path.join(dir, 'libproof.a');
  fs.rmSync(archive, { force: true });
  await run(env.EMAR, ['rcs', archive, ...objects], { env });
  return { cpp, common, libs: [...kernelObjects, archive, path.join(runtime, 'libinit_wasm_leanems.a'),
    path.join(runtime, 'libleanrt_wasm.a')] };
}
