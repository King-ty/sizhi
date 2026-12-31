import type { DispatchEntry } from './bridge-types.ts';
import type { ModelSpec } from '../lib/bridge/types.ts';
import { modelTarget } from '../lib/collide/model-target.ts';
import { canonicalJson, sha256Hex } from '../lib/selfcheck/sha256.ts';

type Source = ModelSpec & { module: string };
export type ModelBinding = { slot: number; id: string; module: string; signature: string };
export type DeclarationPack = { modules: string[]; bindings: ModelBinding[] };

const qualified = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_']+)+$/;

/** Give each model one kernel name across all packs. The compiler infers
 * the full expected type (including dependent arguments and defaults) in Lean.
 * Hash the bridge-visible signature, selection rules and premises separately. */
export function proofCatalog(models: Source[], upstreamCommit: string, target = 1650) {
  if (!Number.isSafeInteger(target) || target < 1 || !models.length) throw new Error('证明分包参数无效');
  const seen = new Set<string>();
  const modules = new Map<string, ModelBinding[]>();
  for (const [slot, model] of models.entries()) {
    const { id, module } = model;
    if (!qualified.test(module) || !qualified.test(id) || seen.has(id)) throw new Error('无效或重复的证明模型标识');
    if (!Array.isArray(model.params) || model.params.some((p, i) => p.index !== i) || !model.result) {
      throw new Error('证明模型参数或结果不完整 ' + id);
    }
    const signature = sha256Hex(canonicalJson(modelTarget(model, upstreamCommit)));
    const entries = modules.get(module) ?? [];
    entries.push({ slot, id, module, signature });
    modules.set(module, entries);
    seen.add(id);
  }
  const packs: DeclarationPack[] = [];
  for (const name of [...modules.keys()].sort()) {
    const items = modules.get(name)!;
    let pack = packs.at(-1);
    if (!pack || pack.bindings.length + items.length > target) {
      pack = { modules: [], bindings: [] };
      packs.push(pack);
    }
    pack.modules.push(name);
    pack.bindings.push(...items);
  }
  const index: [string, string, number][] = [];
  for (const [i, pack] of packs.entries()) {
    for (const b of pack.bindings) index[b.slot] = [b.id, b.signature, i];
  }
  return { index, packs };
}

/** The same dispatch metadata used to compile the native and WASM runners.
 * The proof build never parses documentation or guesses a wrapper from a name. */
export function bridgeEntries(rows: DispatchEntry[]) {
  const calls = new Map<string, { file: string; call: string }>();
  const names = new Set<string>();
  for (const r of rows) {
    const file = r.wrapperModule ?? 'Batch_' + r.batchTag;
    const ns = r.wrapperNamespace ?? 'RuleSandbox.Batch_' + r.batchTag;
    const fn = r.runFnName ?? 'run_' + r.localRunIdx;
    const call = ns + '.' + fn;
    if (!qualified.test(r.id) || !/^Batch_\w+$/.test(file) || ns !== 'RuleSandbox.' + file
      || !Number.isSafeInteger(r.localRunIdx) || r.localRunIdx < 0 || !/^run_\d+$/.test(fn)
      || calls.has(r.id) || names.has(call)) throw new Error('无效或重复的桥接入口 ' + r.id);
    calls.set(r.id, { file, call });
    names.add(call);
  }
  return calls;
}

export function leanDeclarations(pack: DeclarationPack, dispatch: ReturnType<typeof bridgeEntries>): string {
  if (pack.modules.some(m => !qualified.test(m)) || pack.bindings.some(b =>
    !qualified.test(b.id) || !Number.isSafeInteger(b.slot) || b.slot < 0 || !pack.modules.includes(b.module))) {
    throw new Error('非法的证明声明');
  }
  const files = new Set<string>();
  const slots = new Set<number>();
  const definitions = [];
  for (const { slot, id } of pack.bindings) {
    const r = dispatch.get(id);
    if (!r || !/^Batch_\w+$/.test(r.file) || !qualified.test(r.call)
      || !r.call.startsWith('RuleSandbox.' + r.file + '.')) throw new Error('缺少有效桥接入口 ' + id);
    if (slots.has(slot)) throw new Error('重复的证明位置 ' + slot);
    slots.add(slot);
    files.add(r.file);
    definitions.push(`noncomputable def SizhiModel.m${slot} := @CnLaw.LegalModel.expected _ ${id}`,
      `noncomputable def SizhiModel.r${slot} := ${r.call}`);
  }
  return ['import SizhiProof', ...pack.modules.map(m => 'import ' + m),
    ...[...files].sort().map(m => 'import ' + m), 'set_option autoImplicit false', ...definitions].join('\n') + '\n';
}
