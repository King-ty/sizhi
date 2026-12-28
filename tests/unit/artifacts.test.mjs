import { parseModelsIndex } from '../../lib/bridge/model-index.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateArchiveEntriesList, installModelDataFromStage } from '../../scripts/fetch-artifacts.mjs';

test('产物压缩包成员路径白名单校验：拒绝绝对路径与 .. 穿越与非预期目录', () => {
  assert.doesNotThrow(() => validateArchiveEntriesList(['model-data/models-index.json', 'wasm/bridge_models.wasm', 'qa-data/manifest.json']));
  assert.throws(() => validateArchiveEntriesList(['../../evil.sh']), /fail-closed/);
  assert.throws(() => validateArchiveEntriesList(['/etc/passwd']), /fail-closed/);
  assert.throws(() => validateArchiveEntriesList(['model-data/../../evil']), /fail-closed/);
  assert.throws(() => validateArchiveEntriesList(['.github/workflows/evil.yml']), /fail-closed/);
  assert.throws(() => validateArchiveEntriesList([]), /为空/);
});

function writeFakeCorpus(modelDir) {
  fs.writeFileSync(path.join(modelDir, 'corpus-bundle.json'), JSON.stringify({ format: 'rule-sandbox-corpus-bundle', upstreamCommit: 'c1', files: [] }));
  fs.writeFileSync(path.join(modelDir, 'corpus-registry.json'), JSON.stringify({ format: 'sizhi-corpus-registry', version: 1, upstreamCommit: 'c1', laws: [] }));
  fs.mkdirSync(path.join(modelDir, 'corpus-packs'), { recursive: true });
  fs.writeFileSync(path.join(modelDir, 'corpus-packs', 'p0.json'), JSON.stringify({ format: 'sizhi-corpus-pack', key: 'k', files: [] }));
}

test('installModelDataFromStage 兼容旧格式包：转精简运行时资源、剔除 factHint、胖文件只进 qa-data 且默认不拉 QA', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-stage-legacy-'));
  try {
    const stageDir = path.join(root, 'stage');
    const modelDir = path.join(stageDir, 'model-data');
    fs.mkdirSync(modelDir, { recursive: true });
    writeFakeCorpus(modelDir);
    const m0 = {
      id: 'M.a', module: 'M', name: 'M.a', lawId: 'L1', lawTitle: '甲法', edition: '2024', article: '1', paragraph: '',
      quote: 'q', conclusion: 'c', scopeNote: 's', externalFacts: 'ef', supported: true, precomputeMode: 'sample', paramCount: 1,
      params: [{ index: 0, name: 'p0', kind: 'tri', typeLabel: 'FactStatus', factHint: '旧提示' }],
      result: { kind: 'tri', typeLabel: 'FactStatus' },
    };
    fs.writeFileSync(path.join(modelDir, 'manifest.json'), JSON.stringify({ format: 'rule-sandbox-manifest', upstreamCommit: 'c1', lawFiles: [{ lawId: 'L1', file: 'precompute-L1.json', count: 1 }], supportedCount: 1, models: [m0] }));
    fs.writeFileSync(path.join(modelDir, 'catalog.json'), JSON.stringify({ format: 'sizhi-model-catalog', upstreamCommit: 'c1', models: [m0] }));
    fs.writeFileSync(path.join(modelDir, 'verification-vectors.json'), JSON.stringify([{ modelId: 'M.a', args: ['established'], result: 'established' }]));
    fs.writeFileSync(path.join(modelDir, 'precompute-L1.json'), JSON.stringify({ format: 'rule-sandbox-precompute', models: {} }));
    fs.writeFileSync(path.join(modelDir, 'summary.json'), JSON.stringify({ upstreamCommit: 'c1', models: [] }));

    const publicDir = path.join(root, 'public');
    const qaDir = path.join(root, 'qa-data');

    installModelDataFromStage({ stageDir, destDir: publicDir, qaDir, includeQa: false, upstreamCommit: 'c1' });

    const pubModel = path.join(publicDir, 'model-data');
    assert.ok(fs.existsSync(path.join(pubModel, 'models-index.json')));
    assert.ok(fs.existsSync(path.join(pubModel, 'spec-packs/spec-pack-0.json')));
    for (const fat of ['manifest.json', 'catalog.json', 'summary.json', 'verification-vectors.json', 'precompute-L1.json']) {
      assert.equal(fs.existsSync(path.join(pubModel, fat)), false, `运行时目录不得含 ${fat}`);
    }
    assert.equal(fs.existsSync(qaDir), false, 'includeQa=false 时不得写入 qa-data');
    const idx = parseModelsIndex(JSON.parse(fs.readFileSync(path.join(pubModel, 'models-index.json'), 'utf8')));
    assert.equal(idx.models.length, 1);

    installModelDataFromStage({ stageDir, destDir: publicDir, qaDir, includeQa: true, upstreamCommit: 'c1' });
    assert.ok(fs.existsSync(path.join(qaDir, 'manifest.json')));
    assert.ok(fs.existsSync(path.join(qaDir, 'catalog.json')));
    assert.ok(fs.existsSync(path.join(qaDir, 'verification-vectors.json')));
    assert.ok(fs.existsSync(path.join(qaDir, 'precompute-L1.json')));
    const qaCat = JSON.parse(fs.readFileSync(path.join(qaDir, 'catalog.json'), 'utf8'));
    assert.equal('factHint' in qaCat.models[0].params[0], false, 'qa-data 中也不再保留旧 factHint');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('installModelDataFromStage 校验上游 commit 不一致时 fail-closed', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-stage-commit-'));
  try {
    const modelDir = path.join(root, 'stage/model-data');
    fs.mkdirSync(modelDir, { recursive: true });
    fs.writeFileSync(path.join(modelDir, 'models-index.json'), JSON.stringify({ format: 'sizhi-models-index', upstreamCommit: 'other' }));
    assert.throws(() => installModelDataFromStage({
      stageDir: path.join(root, 'stage'), destDir: path.join(root, 'public'), qaDir: path.join(root, 'qa'), includeQa: false, upstreamCommit: 'expected',
    }), /fail-closed/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
