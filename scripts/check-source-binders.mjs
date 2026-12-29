// Run after build:models. This touches only temporary Lean inputs and the compiled bridge.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { leanEnv, BRIDGE_ROOT } from './bridge-compile.mjs';
import { namingIssue, positionalArgs } from '../lib/bridge/model-arguments.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-binders-'));
try {
  const env = leanEnv({
    LEAN_PATH: ['.cache/bridge/gen-olean', 'third_party/lean-cn-law/.lake/build/lib/lean']
      .map(d => path.join(BRIDGE_ROOT, d)).join(path.delimiter),
  });
  /**
   * @param {string} binder
   * @returns {Array<import("../lib/bridge/types.ts").ParamSpec[]>}
   */
  function rebuild(binder) {
    const file = path.join(dir, 'ParamFixture.lean');
    fs.writeFileSync(file, `import BridgeMeta
open Lean Elab Command Term Meta RuleSandbox.BridgeMeta

def fixture (${binder} : Option Nat) (flag : Bool) := (${binder}, flag)
def unnamed : Nat → Nat := fun _ => 0
def shadow : Nat → Nat → Nat := fun x x => x

run_cmd Lean.Elab.Command.liftTermElabM do
  for n in [\`\`fixture, \`\`unnamed, \`\`shadow] do
    let raw ← sourceBinders (mkConst n)
    let fields := raw.mapIdx fun i _ => Json.mkObj (binderFields raw i)
    IO.println ("schema:" ++ (Json.arr fields).compress)
`);
    const output = execFileSync('lean', ['--root=' + dir, file], { env, encoding: 'utf8' });
    return output.split('\n').filter(l => l.startsWith('schema:')).map(l => JSON.parse(l.slice(7)));
  }
  const [original, anonymous, duplicate] = rebuild('days');
  const [changed] = rebuild('elapsed');
  assert.deepEqual(original.map(p => p.originalName), ['days', 'flag']);
  assert.ok(original[0].originalType?.includes('Nat'));
  assert.ok(namingIssue(anonymous));
  assert.ok(namingIssue(duplicate));
  const named = { flag: false, days: 35 };
  assert.deepEqual(positionalArgs(original, named), [35, false]);
  assert.throws(() => positionalArgs(changed, named), /days/);
  assert.deepEqual(positionalArgs(changed, [35, false]), [35, false]);
  assert.deepEqual(positionalArgs(changed, { elapsed: 35, flag: false }), [35, false]);
  console.log('[binders] 真实 Lean 重建更名、匿名、同名与位置兼容检查通过');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
