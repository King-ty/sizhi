import test from 'node:test';
import assert from 'node:assert/strict';
import { StaticRunner } from '../../lib/bridge/static-runner.ts';
import { exportSpecSummaryFiles } from '../../scripts/build-model-data.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('StaticRunner summary.json + spec-packs 懒加载：按需拉取分包、缓存复用且合并出完整 spec', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-spec-pack-'));
  try {
    const fullModels = [
      { id: 'm0', module: 'M', name: 'm0', lawId: 'L1', lawTitle: '测试法', edition: '2024', article: '1', paragraph: '1', quote: 'q', conclusion: 'c', supported: true, precomputeMode: 'sample', paramCount: 1, params: [{ index: 0, kind: 'enum', values: ['a', 'b'], name: 'p0', typeLabel: 'E' }], result: { kind: 'tri', typeLabel: 'FactStatus' } },
      { id: 'm1', module: 'M', name: 'm1', lawId: 'L1', lawTitle: '测试法', edition: '2024', article: '2', paragraph: '1', quote: 'q2', conclusion: 'c2', supported: true, precomputeMode: 'sample', paramCount: 1, params: [{ index: 0, kind: 'tri', name: 'p0', typeLabel: 'FactStatus' }], result: { kind: 'tri', typeLabel: 'FactStatus' } },
    ];
    const manifestObj = { format: 'rule-sandbox-manifest', upstreamCommit: 'abc', lawFiles: [], supportedCount: 2, models: fullModels };
    const info = exportSpecSummaryFiles(tmp, manifestObj, fullModels);
    assert.equal(info.specPackCount, 1);

    const files = new Map();
    const walk = (dir, base = '') => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, `${base}${e.name}/`);
        else files.set(`${base}${e.name}`, JSON.parse(fs.readFileSync(p, 'utf8')));
      }
    };
    walk(tmp);

    const requested = [];
    const runner = new StaticRunner({
      manifestUrl: './model-data/summary.json',
      fetchJson: async (url) => {
        const rel = url.replace(/^.*model-data\//, '');
        requested.push(rel);
        if (!files.has(rel)) throw new Error(`unexpected fetch: ${rel}`);
        return files.get(rel);
      },
    });

    const list = await runner.listModels();
    assert.equal(list.length, 2);
    assert.deepEqual(requested, ['summary.json'], 'listModels 只应请求 summary.json，不应拉取胖 manifest.json 或分包');

    const s0 = await runner.getModelSpec('m0');
    assert.equal(s0.params[0].kind, 'enum');
    assert.deepEqual(s0.params[0].values, ['a', 'b']);
    assert.equal(s0.lawTitle, '测试法');

    await runner.getModelSpec('m1');
    assert.deepEqual(requested, ['summary.json', 'spec-packs/spec-pack-0.json'], '同包第二个模型必须命中缓存，不重复请求分包');

    const runnerFull = new StaticRunner({
      manifestUrl: './model-data/manifest.json',
      fetchJson: async () => manifestObj,
    });
    const fullSpec = await runnerFull.getModelSpec('m0');
    assert.deepEqual(fullSpec.params, fullModels[0].params, '完整 manifest 模式保持兼容');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
