import { parseModelsIndex } from '../../lib/bridge/model-index.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { StaticRunner } from '../../lib/bridge/static-runner.ts';
import { IndexModelBridge } from '../../lib/bridge/index-model-bridge.ts';
import { exportRuntimeModelData, exportSpecSummaryFiles } from '../../scripts/build-model-data.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function fixtureModels() {
  return [
    {
      id: 'M.pkg.m0', module: 'M.pkg', name: 'M.pkg.m0', lawId: 'L1', lawTitle: '测试法', edition: '2024', article: '1', paragraph: '1',
      quote: '第一条原文', quoteVerbatim: true, conclusion: '口径一', scopeNote: '范围一', externalFacts: '事实甲、事实乙',
      externalFactsArr: ['事实甲', '事实乙'], assumptions: ['约定一'], supported: true, precomputeMode: 'exhaustive', paramCount: 1,
      params: [{ index: 0, kind: 'enum', values: ['a', 'b'], name: 'p0', typeLabel: 'E' }],
      result: { kind: 'tri', typeLabel: 'FactStatus' },
    },
    {
      id: 'M.pkg.m1', module: 'M.pkg', name: 'M.pkg.m1', lawId: 'L1', lawTitle: '测试法', edition: '2024', article: '2', paragraph: '1',
      quote: '第二条原文', quoteVerbatim: false, conclusion: '口径二', scopeNote: '范围二', externalFacts: '', externalFactsArr: [], assumptions: [],
      supported: true, precomputeMode: 'sample', paramCount: 1,
      params: [{ index: 0, kind: 'tri', name: 'p0', typeLabel: 'FactStatus' }],
      result: { kind: 'tri', typeLabel: 'FactStatus' },
    },
  ];
}

test('exportRuntimeModelData 输出精简 models-index.json + 含完整说明字段的 spec-packs，不输出 summary.json/fat manifest', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-idx-export-'));
  try {
    const models = fixtureModels();
    const info = exportRuntimeModelData(tmp, 'abc', models);
    assert.equal(info.specPackCount, 1);
    assert.equal(info.indexModelCount, 2);
    assert.ok(info.indexBytes > 0 && info.indexBytes <= 8 * 1024 * 1024);

    const idxRaw = parseModelsIndex(JSON.parse(fs.readFileSync(path.join(tmp, 'models-index.json'), 'utf8')));
    assert.equal(idxRaw.format, 'sizhi-models-index');
    assert.equal(idxRaw.upstreamCommit, 'abc');
    assert.equal(idxRaw.models.length, 2);
    for (const m of idxRaw.models) {
      assert.equal('params' in m, false);
      assert.equal('quote' in m, false);
      assert.equal(m.conclusion, models.find(item => item.id === m.id).conclusion);
      assert.equal('externalFacts' in m, false);
      assert.equal('scopeNote' in m, false);
      assert.equal(typeof m.specPackIndex, 'number');
    }

    const pack0 = JSON.parse(fs.readFileSync(path.join(tmp, 'spec-packs/spec-pack-0.json'), 'utf8'));
    assert.equal(pack0.models['M.pkg.m0'].params[0].kind, 'enum');
    assert.deepEqual(pack0.models['M.pkg.m0'].externalFactsArr, ['事实甲', '事实乙']);
    assert.deepEqual(pack0.models['M.pkg.m0'].assumptions, ['约定一']);
    assert.equal('factHint' in pack0.models['M.pkg.m0'].params[0], false);

    const compat = exportSpecSummaryFiles(path.join(tmp, 'compat'), { upstreamCommit: 'abc' }, models);
    assert.equal(compat.specPackCount, 1);
    assert.equal(fs.existsSync(path.join(tmp, 'summary.json')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('IndexModelBridge：listModels 只读 models-index.json、getModelSpec 按需读对应 spec-pack 并缓存，绝不碰 qa-data/胖清单', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-idx-bridge-'));
  try {
    const dataDir = path.join(tmp, 'model-data');
    fs.mkdirSync(dataDir, { recursive: true });
    exportRuntimeModelData(dataDir, 'deadbeef', fixtureModels());
    // 在同一目录放诱饵 QA 文件，断言桥从不读取它们
    fs.writeFileSync(path.join(dataDir, 'manifest.json'), JSON.stringify({ poison: true }));
    fs.writeFileSync(path.join(dataDir, 'catalog.json'), JSON.stringify({ poison: true }));

    const diskFiles = new Map();
    const collect = (dir, base = '') => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) collect(p, `${base}${e.name}/`);
        else diskFiles.set(`${base}${e.name}`, fs.readFileSync(p, 'utf8'));
      }
    };
    collect(dataDir, 'model-data/');

    const requested = [];
    const recordingSource = {
      name: 'recording-test',
      async readJson(rel) {
        requested.push(rel);
        if (rel.includes('manifest.json') || rel.includes('catalog.json') || rel.includes('precompute') || rel.includes('qa-data')) {
          throw new Error(`运行时桥不允许读取胖清单/QA 资源：${rel}`);
        }
        if (!diskFiles.has(rel)) throw new Error(`unexpected readJson: ${rel}`);
        return JSON.parse(diskFiles.get(rel));
      },
      async readBytes() { throw new Error('unexpected readBytes in metadata test'); },
    };

    let wasmCalls = 0;
    const bridge = new IndexModelBridge({
      source: recordingSource,
      dataBase: 'model-data',
      runFn: async (id, args) => {
        wasmCalls += 1;
        return { status: 'ok', result: { ran: id, args }, engine: 'wasm', exhaustive: false };
      },
    });

    const list = await bridge.listModels();
    assert.equal(list.length, 2);
    assert.deepEqual(requested, ['model-data/models-index.json'], 'listModels 只应读 models-index.json');

    const s0 = await bridge.getModelSpec('M.pkg.m0');
    assert.equal(s0.params[0].kind, 'enum');
    assert.equal(s0.conclusion, '口径一');
    assert.deepEqual(s0.assumptions, ['约定一']);
    assert.deepEqual(requested, ['model-data/models-index.json', 'model-data/spec-packs/spec-pack-0.json']);

    const s1 = await bridge.getModelSpec('M.pkg.m1');
    assert.equal(s1.conclusion, '口径二');
    await bridge.getModelSpec('M.pkg.m0');
    assert.deepEqual(requested, ['model-data/models-index.json', 'model-data/spec-packs/spec-pack-0.json'], '同包模型与重复取 spec 必须命中缓存');

    const found = await bridge.listModels({ lawId: 'L1' });
    assert.equal(found.length, 2);
    const filtered = await bridge.listModels({ text: 'm1' });
    assert.equal(filtered.length, 1);

    const r = await bridge.run('M.pkg.m0', ['a']);
    assert.equal(r.status, 'ok');
    assert.equal(r.engine, 'wasm');
    assert.equal(wasmCalls, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('IndexModelBridge 未绑定执行器时不回退预计算表（run 诚实报错）', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-idx-norun-'));
  try {
    exportRuntimeModelData(tmp, 'c1', fixtureModels());
    const bridge = new IndexModelBridge({
      source: {
        name: 'mem',
        async readJson(rel) { return JSON.parse(fs.readFileSync(path.join(tmp, rel), 'utf8')); },
        async readBytes() { throw new Error('none'); },
      },
    });
    const r = await bridge.run('M.pkg.m0', ['a']);
    assert.equal(r.status, 'error');
    assert.notEqual(r.engine, 'precompute');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('StaticRunner 完整 manifest 模式保持开发者兼容', async () => {
  const fullModels = fixtureModels();
  const manifestObj = { format: 'rule-sandbox-manifest', upstreamCommit: 'abc', lawFiles: [], supportedCount: 2, models: fullModels };
  const runnerFull = new StaticRunner({
    manifestUrl: './model-data/manifest.json',
    fetchJson: async () => manifestObj,
  });
  const fullSpec = await runnerFull.getModelSpec('M.pkg.m0');
  assert.deepEqual(fullSpec.params, fullModels[0].params);
});
