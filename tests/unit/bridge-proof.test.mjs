// Synthetic signatures test the closed term builder. Kernel replay is checked
// separately against the actual catalog and hand-written Lean declarations.
import test from 'node:test';
import assert from 'node:assert/strict';
import { independenceGoal } from '../../lib/selfcheck/dependence-proof.ts';
import { bridgeGoal, ProofBudget, Unsupported } from '../../lib/selfcheck/bridge-proof.ts';
import { modelTarget } from '../../lib/collide/model-target.ts';
import { canonicalJson, sha256Hex } from '../../lib/selfcheck/sha256.ts';

const status = 'established', id = 'Demo.entry', upstreamCommit = 'a'.repeat(40);
const arg = (name, kind, typeLabel, extra = {}) => ({ name, kind, typeLabel, ...extra });
const amount = arg('amount', 'int', 'Int');
const pair = arg('pair', 'tuple', 'Prod', { items: [amount, arg('label','string','String')] });
const items = arg('rows', 'list', 'List', { element: arg('row','struct','Row',{fields:[pair]}) });
const select = { field: 'ok' };
const ref = (name, path = []) => ({ claimId: name, argIndex: 0, path });
function make(param, value, n = 1) {
  const model = { id, params: [{ ...param, index: 0 }], result: { kind: 'struct', typeLabel: 'Outcome' } };
  const specs = new Map([[id, model]]);
  const actualResults = {};
  const claims = Array.from({ length: n }, (_, i) => {
    const name = String.fromCharCode(65 + i);
    actualResults[name] = { ok: true };
    return { id: name, modelId: id, args: [structuredClone(value)], extract: select };
  });
  const logic = { op:'and', args:claims.map(claim => ({op:'var', id:claim.id, extract:select})) };
  const index = { version:2, models:[[id,sha256Hex(canonicalJson(modelTarget(model, upstreamCommit)))]] };
  const ctx = { req:{ claims,logic }, computedConclusion:status, upstreamCommit,specs,actualResults };
  return {ctx,index};
}
function find(term, op) {
  if (!Array.isArray(term)) return [];
  return [...(term[0] === op ? [term] : []), ...term.slice(1).flatMap(child => find(child, op))];
}

test('one binder for each shared field, original selectors preserved, untouched results fixed as data', () => {
  const special = 'x")\nexample : False := by sorry';
  const {ctx,index} = make(items,[{pair:[-3,special]}, {pair:[8,'乙']}],3);
  const before = structuredClone(ctx);
  const vars = [{ current:-3, refs:[ref('A',[0,'pair',0]),ref('B',[0,'pair',0])] },
    { current:'乙', refs:[ref('B',[1,'pair',1])] }];
  const { goal, models } = independenceGoal(ctx,vars,index);
  assert.equal(goal.target[0],'bundle');
  assert.deepEqual(goal.domains,['int','string']);
  assert.deepEqual(goal.draft,['yes']);
  assert.equal(goal.kind,'all');
  assert.equal(goal.mode,3);
  assert.equal(models.length,1);
  assert.equal(find(goal.target,'runner').length,2);
  assert.equal(find(goal.target,'fixed').length,1);
  assert.equal(find(goal.target,'text').filter(t=>t[1]===special).length,2);
  assert.equal(find(goal.target,'text').filter(t=>t[1]==='extract').length,3);
  assert.deepEqual(find(goal.target,'x'),[['x',0],['x',0],['x',1]]);
  assert.deepEqual(ctx,before);
});

test('finite binders cover the declared domain, unbounded numbers ignore sample vectors', () => {
  for (const [param,val,op] of [
    [arg('k','enum','Kind',{values:['a','b','c']}),'b','vChoice'],
    [arg('k','fin','Fin 2048',{size:2048}),7,'vFin'],
    [arg('k','int','Int',{allowedNumbers:[-5,10]}),-5,'vChoice'],
    [arg('k','int','Nat',{sampleDomain:[1,2]}),3,'vNat'],
    [arg('k','bool','Bool'),false,'vBool'],
  ]) {
    const {ctx,index}=make(param,val);
    const {goal}=bridgeGoal(ctx,[{ current: val,refs:[ref('A')] }],index);
    assert.deepEqual(goal.domains,[op === 'vBool' ? 'bool':'nat']);
    assert.equal(find(goal.target,op).length,1);
    assert.equal(find(goal.target,'x').length,1);
  }
});

test('a constructor tag, an inactive branch or a DSL index cannot become an arbitrary binder', () => {
  const param = arg('x','adt','Event',{cases:[{tag:'submitted',fields:[amount]}, {tag:'ignored',fields:[]}]});
  const {ctx,index}=make(param,{tag:'submitted',fields:{amount:3}});
  const build = (path,current) => bridgeGoal(ctx,[{ current, refs:[ref('A',path)] }],index);
  assert.deepEqual(build(['fields','amount'],3).goal.domains,['int']);
  assert.throws(()=>build(['tag'],'submitted'),Unsupported);
  assert.throws(()=>build(['fields','x'],3),Unsupported);
  const fn=make(arg('fn','fn-expr','Fn',{ret:amount,args:[amount]}),{op:'arg',index:0});
  assert.throws(()=>bridgeGoal(fn.ctx,[{ current:0,refs:[ref('A',['index'])] }],fn.index),Unsupported);
});

test('wrong signatures, duplicate references, missing claims and excess size fail closed', () => {
  const {ctx,index}=make(amount,1);
  const vars=[{current:1,refs:[ref('A')]}];
  assert.throws(()=>independenceGoal(ctx,[...vars,...vars],index),Unsupported);
  assert.throws(()=>bridgeGoal(ctx,[{current:1,refs:[ref('absent')]}],index),Unsupported);
  assert.throws(()=>bridgeGoal(ctx,[{current:2,refs:[ref('A')]}],index),Unsupported);
  assert.throws(()=>bridgeGoal(ctx,vars,{...index,version:1}),Unsupported);
  assert.throws(()=>bridgeGoal(ctx,vars,{...index,models:[[id,'bogus']]}),/签名/);
  assert.throws(()=>bridgeGoal(ctx,Array(65).fill(vars[0]),index),Unsupported);
  const tooManyClaims = make(amount, 1, 129);
  assert.throws(() => bridgeGoal(tooManyClaims.ctx, vars, tooManyClaims.index), ProofBudget);
});

test('结构体列表中的独立字段按实际数量形成联合命题，保留每个字段的绑定和位置', () => {
  const value = Array.from({ length: 65 }, (_, i) => ({ pair: [i, '合成'] }));
  const { ctx, index } = make(items, value);
  const variables = value.map((_, i) => ({ current: i, refs: [ref('A', [i, 'pair', 0])] }));
  const { goal } = independenceGoal(ctx, variables, index);
  assert.equal(goal.target[0], 'bundle');
  assert.equal(goal.domains.length, 65);
  assert.deepEqual(find(goal.target, 'x'), variables.map((_, i) => ['x', i]));
});

test('one verified directory selects multiple packs without performing another read', async () => {
  const { proofDirectory, proofIndexPath } = await import('../../lib/proof/resources.ts');
  const { proofKernel } = await import('../../lib/proof/version.ts');
  const { createHash } = await import('node:crypto');
  const digest = v => createHash('sha256').update(v).digest('hex');
  const file = name => ({ file:name, bytes:10, rawBytes:30, sha256:digest(name), rawSha256:digest('raw'+name) });
  const shared = file('common.gz.bin');
  const shards = [0,1].map(n=>({ ...file('pack-'+n+'.gz.bin'), environmentBytes:60, environmentSha256:digest('env'+n), models:1 }));
  const payload = { version:2, format:'sizhi-proof-index',kernel:proofKernel,lean:'4.36.0',upstreamCommit,
    models:[['a',digest('a'),0],['b',digest('b'),1]], files:[file('kernel.mjs'),file('kernel.wasm')], shared, shards };
  const bytes = Buffer.from(JSON.stringify(payload));
  let reads=0;
  const source={readBytes:async name=>{ assert.equal(name,proofIndexPath); reads++; return bytes; }};
  const select=await proofDirectory(source,{[proofIndexPath]:digest(bytes)},upstreamCommit);
  assert.deepEqual(select(['b']).packs.shards, [shards[1]]);
  assert.deepEqual(select(['b','a','b']).packs.shards, shards);
  assert.throws(()=>select(['missing']),/缺少/);
  assert.equal(reads,1);
  await assert.rejects(proofDirectory(source,{[proofIndexPath]:digest('wrong')},upstreamCommit), /拒绝/);
});

test('原第 302 条符号命题在真实 WASM 内核保留自由自然数并证明与零的比较', async t => {
  const { existsSync, readFileSync } = await import('node:fs');
  const file = 'public/proof/index.json';
  if (!existsSync(file) || JSON.parse(readFileSync(file, 'utf8')).version !== 2) {
    return t.skip('需要全库版证明组件');
  }
  const { nodeProofHost } = await import('../../adapters/node-proof.ts');
  const { resolveNodeResourceSource, getNodeWasmBridge } = await import('../../cli/node-runtime.mjs');
  const { openKernel, budget } = await import('../../lib/proof/client.ts');
  const { loadIndex } = await import('../../lib/proof/resources.ts');
  const resources = resolveNodeResourceSource(undefined, { offline: true });
  const bridge = await getNodeWasmBridge(undefined, { resources });
  const host = nodeProofHost(resources);
  const model = 'RuleGauge.Sources.Deepen.Inspection.ruleCK2016';
  const index = await loadIndex(resources, host.pins, await bridge.getUpstreamCommit(), [model]);
  const slot = index.models.findIndex(row => row[0] === model);
  assert.ok(slot >= 0);
  const goal = { kind: 'all', mode: 3, domains: ['nat'],
    draft: ['branches', ['yes'], ['no'], ['no'], ['no'], ['no']],
    target: ['boolean', ['model', slot, ['x',0], ['nat',0]]] };
  await budget(180000, new AbortController().signal, async signal => {
    const worker = await openKernel(host, index, signal);
    try {
      assert.equal(await worker.check(goal, signal), 'ltZero');
      // A malformed statement must not be reported as another proof.
      await assert.rejects(worker.check({ ...goal, domains: [] }, signal), /未接受/);
      assert.equal(await worker.check(goal, signal), 'ltZero');
    } finally { worker.close(); }
  });
});
