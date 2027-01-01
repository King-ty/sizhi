import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getNodeRuntimeDeps } from '../../cli/node-runtime.mjs';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { checkedIntervalProof } from '../../lib/selfcheck/interval-proof.ts';
import { matchInterval, numberIndex } from '../../lib/verify/numbers.ts';

const deps = await getNodeRuntimeDeps('wasm');
const prefix = 'CnLaw.Semantics.RoadTraffic.VehicleMeasures.';
const packet = (gte, lte, text, conclusion = 'established', model = 'spotAmount') => ({
  conclusion, logic: { op: 'var', id: 'A' }, caseMaterials: [{ id: 'record', text }],
  claims: [{ id: 'A', modelId: prefix + model, args: [{ interval: { gte, lte, unit: 'fen' } }],
    expectedConclusion: conclusion, evidence: [{ argIndex: 0, materialId: 'record', excerpt: text }] }],
});
const proof = r => r.reproducibility.intervals.A;
const current = await deps.bridge.getModelSpec(prefix + 'spotAmount');
const commit = deps.upstreamCommit ?? deps.corpus.upstreamCommit;

test('a closed interval requires a single complete occurrence with exact units', () => {
  for (const [s, ok] of [['180元至190元', true], ['180元到190元', true], ['180至190元', true],
    ['180 元 到 190 元', true], ['180元，另有190元', false], ['1180元至190元', false], ['180至190万元', false],
    ['180元至190日', false], ['180元至190.001元', false], ['180至190元至200元', false]]) {
    const text = '金额为' + s;
    assert.equal(matchInterval(numberIndex(text), { gte: 18000, lte: 19000, unit: 'fen' }, 0, text.length).ok, ok, s);
  }
});

test('endpoint witnesses suffice for disagreement, a missing or stale proof cannot certify equal endpoints', async () => {
  const r = await runSelfCheck(packet(18000, 22000, '虚构金额为180元到220元。'), deps);
  assert.equal(r.overall, 'rejected');
  assert.equal(proof(r).status, 'mixed');
  assert.deepEqual(proof(r).samples.slice(0, 2).map(p => p.result), ['established', 'negated']);
  const noReceipt = Object.create(deps.bridge);
  noReceipt.getModelSpec = async () => ({ ...current, intervalProofs: undefined });
  noReceipt.run = deps.bridge.run.bind(deps.bridge);
  const denied = await runSelfCheck(packet(18000, 19000, '虚构金额为180至190元。'), { ...deps, bridge: noReceipt });
  assert.equal(denied.overall, 'rejected');
  assert.equal(proof(denied).method, 'unverified');
  assert.equal(checkedIntervalProof(current, 0, 'another-version'), undefined);
  assert.equal(checkedIntervalProof({ ...current, params: [{ ...current.params[0], unit: 'yuan' }] }, 0, commit), undefined);
  const updated = structuredClone(current);
  if (updated.intervalProofs?.[0].cells) updated.intervalProofs[0].cells.cuts = [];
  assert.equal(checkedIntervalProof(updated, 0, commit), undefined);
});

test('real Lean receipts support both endpoint directions and a non-monotone counterexample', async () => {
  const input = packet(18000, 19000, '虚构金额为180至190元。');
  const yes = await runSelfCheck(input, deps);
  // Previous offline bundles remain readable but never acquire a proof from the caller.
  if (!current.intervalProofs) {
    assert.equal(yes.overall, 'rejected');
    assert.equal(proof(yes).method, 'unverified');
    return;
  }
  assert.equal(yes.overall, 'pass');
  assert.equal(proof(yes).method, 'endpoints');
  assert.equal(proof(yes).samples.length, 2);
  assert.equal(yes.keyFacts.critical[0].evidence[0].interval.raw, '180至190元');
  assert.equal((await runSelfCheck(structuredClone(input), deps)).reportHash, yes.reportHash);
  const no = await runSelfCheck(packet(21000, 22000, '虚构金额为210元至220元。', 'negated'), deps);
  assert.equal(no.overall, 'pass');
  assert.equal(proof(no).status, 'uniform');
  const inside = await runSelfCheck(packet(18000, 220000, '虚构金额为180元到2200元。', 'negated', 'equipmentFine'), deps);
  assert.equal(inside.overall, 'rejected');
  assert.equal(proof(inside).method, 'cells');
  assert.equal(proof(inside).status, 'mixed');
  assert.deepEqual(proof(inside).samples.slice(0, 2).map(p => p.result), ['negated', 'negated']);
  assert.ok(proof(inside).samples.some(p => p.result === 'established'));
  const large = await runSelfCheck(packet(21000, 900000000000, '虚构金额为210元至9000000000元。', 'negated'), deps);
  assert.equal(large.overall, 'pass');
  assert.equal(proof(large).samples.length, 2);
});

test('a real fixed guard stays fixed, unknown and invalid bounds cannot become a verified answer', async () => {
  const input = packet(18000, 19000, '虚构金额为180至190元。', 'established', 'spotFine');
  const claim = input.claims[0];
  claim.args.unshift('established', 'established');
  claim.evidence[0].argIndex = 2;
  for (const [argIndex, excerpt] of ['记录甲条件已经满足', '记录乙条件已经满足'].entries()) {
    input.caseMaterials[0].text += excerpt + '。';
    claim.evidence.push({ argIndex, excerpt, materialId: 'record' });
  }
  const r = await runSelfCheck(input, deps);
  const spec = await deps.bridge.getModelSpec(claim.modelId);
  if (spec.intervalProofs) {
    assert.equal(r.overall, 'pass');
    assert.equal(r.keyFacts.critical.length, 3);
  } else assert.equal(r.overall, 'rejected');
  claim.args[0] = 'negated';
  assert.equal((await runSelfCheck(input, deps)).overall, 'rejected');
  for (const [lo, hi] of [[0, 0], [2, 1], [-1, 5], [0, 1.5]]) {
    assert.equal((await runSelfCheck(packet(lo, hi, '登记金额为0元到0元。'), deps)).overall, 'rejected');
  }
  assert.equal((await runSelfCheck(packet(18000, 19000, '分别收到180元和190元。'), deps)).overall, 'rejected');
});
