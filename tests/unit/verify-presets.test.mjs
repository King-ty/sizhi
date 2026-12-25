import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyClaim } from '../../lib/verify/engine.ts';
import {
  FORM_PRESETS,
  PARAGRAPH_PRESETS,
  QUOTE_PRESETS,
  PRESET_MODEL_ID,
  buildFormVerifyRequest,
  buildJsonExample,
} from '../../lib/verify/presets.ts';
import { extractQuoteCandidates, matchQuoteText } from '../../lib/verify/quick.ts';
import { getNodeBridge, loadCorpusBundle } from '../../cli/node-runtime.mjs';

test('网页每个一键预设按钮用真实 WASM 模型跑出与标签承诺一致的 overall', async () => {
  const bridge = await getNodeBridge('wasm');
  const corpus = loadCorpusBundle();
  const spec = await bridge.getModelSpec(PRESET_MODEL_ID);
  const seen = new Set();
  for (const p of FORM_PRESETS) {
    const req = await buildFormVerifyRequest(spec, p.fields, bridge);
    const rep = await verifyClaim(req, { bridge, corpus });
    assert.equal(rep.overall, p.expectedOverall, `预设 ${p.key} 期望 ${p.expectedOverall}，实际 ${rep.overall}: ${JSON.stringify(rep.feedbackForAgent)}`);
    seen.add(p.expectedOverall);
  }
  assert.deepEqual([...seen].sort(), ['rejected', 'verified']);
});

test('法条速查预设与段落预设的标签承诺经真实锁定语料核验属实', () => {
  const corpus = loadCorpusBundle();
  assert.equal(matchQuoteText(QUOTE_PRESETS[0].text, corpus).status, 'hit');
  assert.notEqual(matchQuoteText(QUOTE_PRESETS[1].text, corpus).status, 'hit');
  assert.notEqual(matchQuoteText(QUOTE_PRESETS[2].text, corpus).status, 'hit');
  assert.equal(matchQuoteText(QUOTE_PRESETS[3].text, corpus).status, 'miss');

  const mixed = extractQuoteCandidates(PARAGRAPH_PRESETS[0].text).map((s) => matchQuoteText(s, corpus).status);
  assert.ok(mixed.includes('hit') && mixed.some((x) => x !== 'hit'), `mixed 应一真一假，实际 ${mixed}`);

  const allTrue = extractQuoteCandidates(PARAGRAPH_PRESETS[1].text).map((s) => matchQuoteText(s, corpus).status);
  assert.ok(allTrue.length >= 2 && allTrue.every((x) => x === 'hit'));

  const allFake = extractQuoteCandidates(PARAGRAPH_PRESETS[2].text).map((s) => matchQuoteText(s, corpus).status);
  assert.ok(allFake.length >= 2 && allFake.every((x) => x !== 'hit'));
});

test('JSON 一键预设 ok/bad-model/bad-quote 在真实 WASM 模型上分别 verified/rejected/rejected', async () => {
  const bridge = await getNodeBridge('wasm');
  const corpus = loadCorpusBundle();
  const spec = await bridge.getModelSpec(PRESET_MODEL_ID);
  const r = await bridge.run(PRESET_MODEL_ID, [25, 'negated']);
  assert.equal(r.status, 'ok');

  const ok = await verifyClaim(buildJsonExample(spec, r.result, 'ok'), { bridge, corpus });
  assert.equal(ok.overall, 'verified');

  const badM = await verifyClaim(buildJsonExample(spec, r.result, 'bad-model'), { bridge, corpus });
  assert.equal(badM.overall, 'rejected');

  const badQ = await verifyClaim(buildJsonExample(spec, r.result, 'bad-quote'), { bridge, corpus });
  assert.equal(badQ.overall, 'rejected');
});
