import { parseModelsIndex } from '../../lib/bridge/model-index.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getNodeBridge } from '../../cli/node-runtime.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function hasFactHintDeep(v) {
  if (Array.isArray(v)) return v.some(hasFactHintDeep);
  if (v && typeof v === 'object') {
    if ('factHint' in v) return true;
    return Object.values(v).some(hasFactHintDeep);
  }
  return false;
}

test('全库 24,503 模型运行时元数据：models-index ≤8MB、参数名 pN、零 factHint、含 externalFactsArr 与 assumptions 数组', async () => {
  const idxPath = path.join(ROOT, 'public/model-data/models-index.json');
  const idxSize = fs.statSync(idxPath).size;
  assert.ok(idxSize <= 8 * 1024 * 1024, `models-index.json 必须 ≤8MB，实际 ${idxSize}`);
  const idx = parseModelsIndex(JSON.parse(fs.readFileSync(idxPath, 'utf8')));
  assert.equal(idx.models.length, 24503);
  assert.ok(idx.models.every((m) => m.supported === true), '24,503 模型 supported:true 不回退');

  let totalInPacks = 0;
  let withAssumptions = 0;
  let sampleAssumpModelId = '';
  for (const rel of idx.specPacks) {
    const pack = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/model-data', rel), 'utf8'));
    for (const [mid, m] of Object.entries(pack.models)) {
      totalInPacks += 1;
      assert.equal(Array.isArray(m.params), true, `${mid} 缺 params`);
      assert.equal(Array.isArray(m.externalFactsArr), true, `${mid} externalFactsArr 必须为数组`);
      assert.equal(Array.isArray(m.assumptions), true, `${mid} assumptions 必须为数组`);
      assert.equal(hasFactHintDeep(m.params), false, `${mid} params 不得残留旧逐参数字段`);
      m.params.forEach((p, j) => assert.equal(p.name, `p${j}`, `${mid} 顶层参数名须保持 p${j}，实际 ${p.name}`));
      if (m.assumptions.length > 0) {
        withAssumptions += 1;
        if (!sampleAssumpModelId) sampleAssumpModelId = mid;
      }
    }
  }
  assert.equal(totalInPacks, 24503);
  assert.ok(withAssumptions > 0, '至少存在带 assumptions 原文的模型');
  assert.ok(sampleAssumpModelId);

  const bridge = await getNodeBridge('wasm', ROOT);
  const spec = await bridge.getModelSpec(sampleAssumpModelId);
  assert.ok(Array.isArray(spec.assumptions) && spec.assumptions.length > 0, 'getModelSpec 返回 assumptions 原文数组');
  assert.ok(Array.isArray(spec.externalFactsArr), 'getModelSpec 返回 externalFactsArr 数组');
  assert.equal(hasFactHintDeep(spec.params), false, 'getModelSpec 参数不含旧逐参数字段');

  for (const rel of [
    'skills/legal-verifier/SKILL.md',
    'docs/bridge-mapping.md',
    'docs/STATUS.md',
    'docs/competitive-analysis.md',
    'cli/mcp-server.mjs',
    'web/components/ModelCorpusPage.tsx',
    'bridge/lean/BridgeMeta.lean',
  ]) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(text.includes('factHint'), false, `${rel} 不应再出现旧字段名字样`);
  }
});
