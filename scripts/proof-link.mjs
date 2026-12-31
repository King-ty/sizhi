import path from 'node:path';
import fs from 'node:fs';
import { run } from './wasm-env.mjs';

// Retain upstream replay, constructor and recursor checks. Remove the elaborator-only error formatter
// and the compatibility shim so a worker does not need the entire Lean command interpreter.
/** @param {string} prefix */
function replaySource(prefix) {
  const source = fs.readFileSync(path.join(prefix, 'src/lean/Lean/Replay.lean'), 'utf8');
  const end = source.indexOf('end Kernel.Environment');
  if (end < 0) throw new Error('Lean replay 接口变更，请先审核内核适配。');
  const adapted = source.slice(0, end)
    .replace('import Lean.CoreM\npublic import Lean.AddDecl', [
      'public import Lean.Environment', 'import LeanExport.Parse', 'import Lean.Data.Json.Parser',
      'import Init.Data.Array.GetLit', 'import Init.Data.String.Legacy',
    ].join('\n'))
    .replace('namespace Lean.Kernel.Environment', 'namespace Lean.Kernel.BrowserReplay')
    .replace('def throwKernelException (ex : Kernel.Exception)', 'def throwKernelException (_ex : Kernel.Exception)')
    .replace('throw <| .userError <| (← ex.toMessageData {} |>.toString)', 'throw <| .userError "kernel rejected declaration"');
  return adapted + 'end Kernel.BrowserReplay\n\nend Lean\n\n' + fs.readFileSync('bridge/proof/Check.lean', 'utf8');
}

/**
 * @param {import('./bridge-types.ts').KernelBuild} options
 * @param {{cpp:string[],common:string[],libs:string[]}} libs
 */
export async function linkProof({ env, dir, prefix, out }, { cpp, common, libs }) {
  const opts = { cwd: dir, env };
  fs.writeFileSync(path.join(dir, 'KernelHarness.lean'), replaySource(prefix));
  await run('lean', ['-c', 'KernelHarness.c', 'KernelHarness.lean'], opts);
  await run('leanc', ['-O2', '-o', 'KernelHarness', 'KernelHarness.c', 'objects/LeanExport.Parse.c'], opts);
  await run(env.EMCC, [...common, '-fwasm-exceptions', '-Dmain=unused_native_main', '-c', 'KernelHarness.c', '-o', 'check.o'], opts);
  await run(env.EMXX, [...cpp, '-c', path.resolve('bridge/proof/Wrapper.cpp'), '-o', 'wrapper.o'], opts);
  const file = path.join(out, 'kernel.mjs');
  await run(env.EMXX, ['-O1', '-fwasm-exceptions', '--no-entry', 'wrapper.o', 'check.o', ...libs,
    '-sALLOW_MEMORY_GROWTH=1', '-sINITIAL_MEMORY=67108864', '-sSTACK_SIZE=8388608', '-sMAXIMUM_MEMORY=536870912',
    '-sENVIRONMENT=web,worker', '-sEXPORT_ES6=1', '-sEXPORT_NAME=createSizhiKernel', '-sMODULARIZE=1',
    '-Wl,--fatal-warnings', '-sEXPORTED_FUNCTIONS=["_load_declarations","_extend_declarations","_prove","_malloc","_free"]',
    '-sEXPORTED_RUNTIME_METHODS=["UTF8ToString"]', '-o', file], opts);
  fs.appendFileSync(file, '\n' + fs.readFileSync('bridge/proof/Worker.mjs', 'utf8'));
}
