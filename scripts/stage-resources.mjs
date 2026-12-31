import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { exportRuntimeModelData, stripFactHintDeep } from './runtime-model-export.mjs';
import { currentRelease } from './runtime-hashes.mjs';
import {
  buildInventory, checkResources, copyResources, localInventory, saveInventory,
} from '../adapters/node-resource-inventory.ts';
import {
  inventoryPath, inventoryIdentity, profileName, selectInventory, componentDetails,
} from '../lib/resources/manifest.ts';

export const qaFiles = ['manifest.json', 'catalog.json', 'verification-vectors.json'];

/** @param {string} name */
function plain(name) {
  if (!fs.lstatSync(name, { throwIfNoEntry: false })?.isFile()) throw new Error(`缺少普通文件 ${path.basename(name)}`);
  return name;
}

/** @param {string} file */
function json(file) { return JSON.parse(fs.readFileSync(plain(file), 'utf8')); }

/**
 * @param {string} src
 * @param {string} to
 * @param {string} upstreamCommit
 */
function prepareQa(src, to, upstreamCommit) {
  fs.mkdirSync(to, { recursive: true });
  for (const file of [...qaFiles, ...fs.readdirSync(src).filter(n => /^precompute-[\w.-]+\.json$/.test(n))]) {
    const from = plain(path.join(src, file));
    if (['manifest.json', 'catalog.json'].includes(file)) {
      const info = json(from);
      if (info.upstreamCommit && info.upstreamCommit !== upstreamCommit) throw new Error('QA 上游提交不同。');
      if (Array.isArray(info.models)) info.models = stripFactHintDeep(info.models);
      fs.writeFileSync(path.join(to, file), JSON.stringify(info));
    } else fs.copyFileSync(from, path.join(to, file));
  }
}

/** Convert legacy fat input only inside the disposable stage. */
/**
 * @param {string} stage
 * @param {string} qa
 * @param {string} commit
 */
function convertLegacy(stage, qa, commit) {
  const model = path.join(stage, 'model-data');
  const manifest = path.join(qa, 'manifest.json');
  if (json(manifest).upstreamCommit !== commit) throw new Error('旧包上游提交不同（fail-closed）');
  const catalog = path.join(qa, 'catalog.json');
  /** @type {import('./bridge-types.ts').Catalog} */
  const raw = json(fs.existsSync(catalog) ? catalog : manifest);
  if (raw.upstreamCommit && raw.upstreamCommit !== commit) throw new Error('旧包目录上游提交不同（fail-closed）');
  exportRuntimeModelData(model, commit, stripFactHintDeep(raw.models || []));
}

// Roll back all completed renames if a destination is busy (notably on Windows).
/** @param {Array<[string, string]>} pairs */
export function switchStages(pairs, rename = fs.renameSync) {
  const backups = [];
  try {
    for (const [from, to] of pairs) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      const old = fs.lstatSync(to, { throwIfNoEntry: false });
      if (old?.isSymbolicLink()) throw new Error('拒绝切换符号链接目标。');
      const backup = old ? `${to}.backup-${randomUUID()}` : null;
      if (backup) rename(to, backup);
      const record = { to, backup, installed: false };
      backups.push(record);
      rename(from, to);
      record.installed = true;
    }
  } catch (cause) {
    for (const step of backups.reverse()) {
      if (step.installed) fs.rmSync(step.to, { recursive: true });
      if (step.backup) fs.renameSync(step.backup, step.to);
    }
    throw cause;
  }
  for (const step of backups) if (step.backup) fs.rmSync(step.backup, { recursive: true });
}

/**
 * @param {import('./bridge-types.ts').StageOptions} options
 * @returns {import('../lib/resources/manifest.ts').Inventory}
 */
export function installModelDataFromStage({
  stageDir, destDir, qaDir, includeQa = false, upstreamCommit, applicationVersion = currentRelease.applicationVersion,
  profile, trustedLegacy = false, identity,
}) {
  const models = path.join(stageDir, 'model-data');
  const qa = fs.existsSync(path.join(stageDir, 'qa-data')) ? path.join(stageDir, 'qa-data') : models;
  const input = path.join(models, 'models-index.json');
  const manifest = path.join(stageDir, inventoryPath);
  const converted = !fs.existsSync(input) && !fs.existsSync(manifest) && fs.existsSync(path.join(qa, 'manifest.json'));
  if (converted) {
    const stage = fs.mkdtempSync(path.join(path.dirname(stageDir), '.sizhi-convert-'));
    try {
      const data = path.join(stage, 'model-data');
      fs.mkdirSync(data);
      for (const file of ['corpus-bundle.json', 'corpus-registry.json']) fs.copyFileSync(plain(path.join(models, file)), path.join(data, file));
      if (fs.existsSync(path.join(models, 'corpus-packs'))) fs.cpSync(path.join(models, 'corpus-packs'), path.join(data, 'corpus-packs'), { recursive: true });
      convertLegacy(stage, qa, upstreamCommit);
      if (includeQa) prepareQa(qa, path.join(stage, 'qa-data'), upstreamCommit);
      saveInventory(stage, buildInventory(stage, { upstreamCommit, applicationVersion }, 'metadata'));
      return installModelDataFromStage({
        stageDir: stage, destDir, qaDir, includeQa, upstreamCommit, applicationVersion, identity, profile: profile ?? 'metadata',
      });
    } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  }
  if (fs.existsSync(input) && json(input).upstreamCommit !== upstreamCommit) throw new Error('产物包上游提交不一致（fail-closed）');
  const selection = profileName(profile ?? 'standard');
  if (selection === 'small') throw new Error('轻量版无运行资源需要导入。');
  const expected = { upstreamCommit, applicationVersion, identity };
  let inventory;
  const declared = fs.existsSync(manifest) ? json(manifest) : undefined;
  if (trustedLegacy && declared?.version === 1 && declared.format === 'sizhi-resource-hashes') {
    const candidate = buildInventory(stageDir, expected, selection);
    for (const [file, digest] of Object.entries(candidate.hashes)) {
      if (declared?.hashes?.[file] && declared.hashes[file] !== digest) throw new Error(`旧包文件摘要不匹配 ${file}`);
    }
    inventory = candidate;
  } else inventory = selectInventory(checkResources(stageDir, selection, expected), selection);

  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  const incoming = fs.mkdtempSync(path.join(path.dirname(destDir), '.sizhi-staging-'));
  try {
    copyResources(stageDir, incoming, inventory);
    checkResources(incoming, selection, { ...expected, identity: inventory.identity });
    /** @type {Array<[string,string]>} */
    const pairs = [];
    if (selection === 'proof' || selection === 'z3' || selection === 'sqlite') {
      const target = { sqlite: 'model-data/search-sqlite', z3: 'wasm-z3', proof: 'proof' }[selection];
      if (fs.existsSync(path.join(destDir, inventoryPath))) {
        const old = localInventory(destDir, { upstreamCommit, applicationVersion });
        for (const [file, row] of Object.entries(old.files)) {
          if (row.component === selection) continue;
          inventory.files[file] = row;
          inventory.hashes[file] = old.hashes[file];
        }
        inventory.components = componentDetails(inventory.files);
        inventory.stats = old.stats;
        inventory.identity = inventoryIdentity(inventory);
        saveInventory(incoming, inventory);
      }
      if (fs.lstatSync(path.join(destDir, 'model-data'), { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('拒绝链接目标。');
      for (const file of [target, inventoryPath]) pairs.push([path.join(incoming, file), path.join(destDir, file)]);
    } else {
      for (const dir of ['model-data', 'wasm', 'wasm-z3', 'proof']) {
        if (fs.existsSync(path.join(incoming, dir))) pairs.push([path.join(incoming, dir), path.join(destDir, dir)]);
      }
    }
    if (includeQa) {
      if (!qaDir?.trim()) throw new Error('导入开发者验收数据需要明确的独立目标目录。');
      prepareQa(qa, path.join(incoming, 'qa-data'), upstreamCommit);
      pairs.push([path.join(incoming, 'qa-data'), qaDir]);
    }
    switchStages(pairs);
    return inventory;
  } finally { fs.rmSync(incoming, { recursive: true, force: true }); }
}
